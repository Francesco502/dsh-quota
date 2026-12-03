import { spawn } from 'node:child_process'
import { accessSync, constants, existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, posix, win32 } from 'node:path'
import type { MetricGroup, MetricWindow, ProxyMode } from '../core/types.ts'
import { formatQuotaResetText } from '../core/types.ts'

export const AGY_CLI_TIMEOUT_MS = 30_000
const MAX_STDOUT_BYTES = 512 * 1024
const MAX_STDERR_BYTES = 32 * 1024
const MAX_VERIFICATION_TEXT = 8192
const CACHE_STALE_THRESHOLD_MS = 30 * 60_000

const VERIFICATION_CONTINUE = 'https://developers.google.com/gemini-code-assist/auth/auth_success_gemini'
const VERIFICATION_URL_RE = /https:\/\/accounts\.google\.com\/v3\/signin\/continue\?[^\s"'<>]+/g

/**
 * Interactive login prompt lines printed by `agy` when no session exists and it
 * waits up to 60s for manual authorization. Note: glog startup lines (`I.../W.../E...`)
 * such as `Cache(userInfo): ... You are not logged into Antigravity.` are stripped
 * before matching this during streaming so valid sessions are never killed early.
 */
const CLI_INTERACTIVE_AUTH_PROMPT_RE =
  /Authentication required\.?|Please visit the URL to log in|Waiting for authentication|paste the authorization code/i

const CLI_POST_EXIT_AUTH_RE =
  /Authentication required\.?|Please visit the URL to log in|Waiting for authentication|paste the authorization code|not logged (?:in|into)|authentication failed/i

const SENSITIVE_QUERY_KEYS = [
  'access_token',
  'api_key',
  'apikey',
  'client_secret',
  'code',
  'code_challenge',
  'code_verifier',
  'id_token',
  'password',
  'refresh_token',
  'secret',
  'state',
  'token',
]

const SENSITIVE_KEY_ALT = SENSITIVE_QUERY_KEYS.join('|')
const URL_USERINFO_RE = /([a-z][a-z0-9+.-]*:\/\/)[^/\s@]+@/gi
const SENSITIVE_QUERY_PARAM_RE = new RegExp(`([?&;](?:${SENSITIVE_KEY_ALT})=)([^&#\\s"']*)`, 'gi')
const BARE_SENSITIVE_PAIR_RE = new RegExp(`\\b(${SENSITIVE_KEY_ALT})(\\s*[:=]\\s*)("[^"]*"|'[^']*'|[^\\s,;&)"']+)`, 'gi')
const QUOTED_SENSITIVE_PAIR_RE = new RegExp(
  `(["'](?:${SENSITIVE_KEY_ALT})["']\\s*:\\s*)("(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*'|[^\\s,}\\]]+)`,
  'gi',
)
const BEARER_TOKEN_RE = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi
const MASK = '***'

const FORWARD_SYSTEM_KEYS = [
  'PATH',
  'HOME',
  'USER',
  'USERNAME',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'LOCALAPPDATA',
  'APPDATA',
  'TEMP',
  'TMP',
  'TMPDIR',
  'SystemRoot',
  'SYSTEMROOT',
  'SystemDrive',
  'windir',
  'WINDIR',
  'COMSPEC',
  'ComSpec',
  'PATHEXT',
  'LANG',
  'LC_ALL',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
] as const

const DEFAULT_SYSTEM_KEYRING_KEYS = [
  'DBUS_SESSION_BUS_ADDRESS',
  'XDG_RUNTIME_DIR',
] as const

const AMBIENT_PROXY_KEYS = [
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'all_proxy',
  'no_proxy',
] as const

export type AgyCliErrorCode =
  | 'cli-missing'
  | 'not-logged-in'
  | 'verification-required'
  | 'timeout'
  | 'bad-output'
  | 'exec-failed'
  | 'aborted'

export class AgyCliError extends Error {
  readonly code: AgyCliErrorCode
  readonly verificationUrl?: string

  constructor(code: AgyCliErrorCode, message: string, verificationUrl?: string) {
    super(redactSensitiveText(message))
    this.name = 'AgyCliError'
    this.code = code
    this.verificationUrl = verificationUrl
  }
}

export interface ParsedAgyUsage {
  plan?: string
  groups: MetricGroup[]
}

export interface AgyUsageRunResult {
  usage: ParsedAgyUsage
  raw: unknown
}

export interface RunAgyUsageOptions {
  cliPath: string
  homeDir?: string
  httpProxy?: string
  proxyMode?: ProxyMode
  timeoutMs?: number
  signal?: AbortSignal
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
}

export interface AgyCacheResult {
  groups: MetricGroup[]
  accountEmail?: string
  updatedAtMs: number
  stale: boolean
  cachePath: string
}

export function redactSensitiveText(text: string): string {
  if (typeof text !== 'string' || text.length === 0) return ''
  return text
    .replace(URL_USERINFO_RE, `$1${MASK}@`)
    .replace(QUOTED_SENSITIVE_PAIR_RE, `$1"${MASK}"`)
    .replace(SENSITIVE_QUERY_PARAM_RE, `$1${MASK}`)
    .replace(BARE_SENSITIVE_PAIR_RE, `$1$2${MASK}`)
    .replace(BEARER_TOKEN_RE, `$1${MASK}`)
}

export function extractVerificationUrl(text: string): string | undefined {
  if (typeof text !== 'string' || text.length === 0) return undefined
  const bounded = text.length > MAX_VERIFICATION_TEXT ? text.slice(-MAX_VERIFICATION_TEXT) : text
  if (!/verify your account|VALIDATION_REQUIRED/i.test(bounded)) return undefined
  const matches = bounded.match(VERIFICATION_URL_RE)
  if (!matches) return undefined
  for (const raw of matches) {
    const cleaned = raw.replace(/[).,;]+$/, '')
    try {
      const parsed = new URL(cleaned)
      if (parsed.protocol !== 'https:' || parsed.hostname !== 'accounts.google.com') continue
      if (parsed.pathname !== '/v3/signin/continue') continue
      if (parsed.searchParams.get('continue') !== VERIFICATION_CONTINUE) continue
      return parsed.toString()
    } catch {
      continue
    }
  }
  return undefined
}

export function stripGlogLines(text: string): string {
  if (!text) return ''
  return text
    .split(/\r?\n/)
    .filter((line) => !/^[IWEF]\d{4}\s/.test(line))
    .join('\n')
}

export function expandHomePath(
  rawPath: string | undefined,
  home: string = homedir(),
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  if (typeof rawPath !== 'string') return undefined
  const trimmed = rawPath.trim()
  if (trimmed.length === 0) return undefined
  if (trimmed === '~') return home
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    const pathApi = platform === 'win32' ? win32 : posix
    return pathApi.join(home, trimmed.slice(2))
  }
  return trimmed
}

export function agyCliCandidates(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
  explicitPath?: string,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const override = expandHomePath(explicitPath, home, platform) || expandHomePath(env.AGY_CLI_BIN, home, platform)
  if (override) return [override]

  const pathApi = platform === 'win32' ? win32 : posix
  const executable = platform === 'win32' ? 'agy.exe' : 'agy'
  const searchPath = Object.entries(env).find(([key]) =>
    platform === 'win32' ? key.toLowerCase() === 'path' : key === 'PATH',
  )?.[1]

  const fromPath = (searchPath ?? '')
    .split(pathApi.delimiter)
    .map((entry) => entry.trim().replace(/^"(.*)"$/, '$1'))
    .filter((entry) => entry.length > 0 && pathApi.isAbsolute(entry))
    .map((entry) => pathApi.join(entry, executable))

  const localAppData = env.LOCALAPPDATA?.trim()
  const defaults =
    platform === 'win32'
      ? [
          ...(localAppData ? [win32.join(localAppData, 'agy', 'bin', 'agy.exe')] : []),
          win32.join(home, 'AppData', 'Local', 'agy', 'bin', 'agy.exe'),
        ]
      : [
          posix.join(home, '.local', 'bin', 'agy'),
          posix.join(home, 'bin', 'agy'),
          '/opt/homebrew/bin/agy',
          '/usr/local/bin/agy',
        ]

  return [...new Set([...fromPath, ...defaults])]
}

function isExecutableFile(candidate: string, platform: NodeJS.Platform): boolean {
  try {
    const stat = statSync(candidate)
    if (!stat.isFile()) return false
    if (platform !== 'win32') {
      accessSync(candidate, constants.X_OK)
    }
    return true
  } catch {
    return false
  }
}

export function resolveAgyCliPath(options?: {
  env?: NodeJS.ProcessEnv
  home?: string
  explicitPath?: string
  platform?: NodeJS.Platform
}): string | undefined {
  const env = options?.env ?? process.env
  const home = options?.home ?? homedir()
  const platform = options?.platform ?? process.platform
  const explicitPath = options?.explicitPath

  for (const candidate of agyCliCandidates(env, home, explicitPath, platform)) {
    if (isExecutableFile(candidate, platform)) return candidate
  }
  return undefined
}

function mergeNoProxy(existing?: string): string {
  const entries = (existing ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
  for (const loopback of ['127.0.0.1', 'localhost', '::1']) {
    if (!entries.includes(loopback)) entries.push(loopback)
  }
  return entries.join(',')
}

export function buildAgyCliEnv(options: {
  parentEnv?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  homeDir?: string
  httpProxy?: string
  proxyMode?: ProxyMode
} = {}): Record<string, string> {
  const parentEnv = options.parentEnv ?? process.env
  const platform = options.platform ?? process.platform
  const pathApi = platform === 'win32' ? win32 : posix
  const env: Record<string, string> = {}

  for (const key of FORWARD_SYSTEM_KEYS) {
    const value = parentEnv[key]
    if (typeof value === 'string' && value !== '') {
      env[key] = value
    }
  }

  if (platform === 'win32' && !env.SystemRoot && !env.SYSTEMROOT) {
    env.SystemRoot = 'C:\\Windows'
  }

  const baseHome =
    (platform === 'win32'
      ? parentEnv.USERPROFILE || parentEnv.HOME
      : parentEnv.HOME || parentEnv.USERPROFILE) || homedir()
  const trimmedHome = expandHomePath(options.homeDir, baseHome, platform)
  if (!trimmedHome) {
    for (const key of DEFAULT_SYSTEM_KEYRING_KEYS) {
      const value = parentEnv[key]
      if (typeof value === 'string' && value !== '') {
        env[key] = value
      }
    }
  }
  if (trimmedHome) {
    const geminiDir = pathApi.join(trimmedHome, '.gemini')
    env.HOME = trimmedHome
    env.GEMINI_CLI_HOME = geminiDir
    env.ANTIGRAVITY_GEMINI_DIR = geminiDir
    env.ANTIGRAVITY_APP_DATA_DIR = pathApi.join(geminiDir, 'antigravity-cli')
    env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE = '1'
    if (platform === 'win32') {
      env.USERPROFILE = trimmedHome
      const match = /^([A-Za-z]:)(.*)$/.exec(trimmedHome)
      if (match) {
        env.HOMEDRIVE = match[1]!
        env.HOMEPATH = match[2]! || '\\'
      }
    }
  }

  if (platform === 'win32') {
    env.AGY_CLI_DISABLE_AUTO_UPDATE = 'true'
  }

  if (options.proxyMode !== 'direct') {
    const customProxy = options.httpProxy?.trim()
    if (customProxy) {
      env.HTTP_PROXY = customProxy
      env.HTTPS_PROXY = customProxy
      env.ALL_PROXY = customProxy
      env.http_proxy = customProxy
      env.https_proxy = customProxy
      env.all_proxy = customProxy
      const noProxy = mergeNoProxy(parentEnv.NO_PROXY || parentEnv.no_proxy)
      env.NO_PROXY = noProxy
      env.no_proxy = noProxy
    } else {
      for (const key of AMBIENT_PROXY_KEYS) {
        const value = parentEnv[key]
        if (typeof value === 'string' && value !== '') {
          env[key] = value
        }
      }
    }
  }

  return env
}

function asRecord(value: unknown): Record<string, any> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, any>)
    : {}
}

function firstNonEmptyString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string') {
      const trimmed = value.trim()
      if (trimmed.length > 0) return trimmed
    }
  }
  return undefined
}

function parseFinite(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : undefined
  }
  return undefined
}

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)))
}

function normalizeResetAt(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (value <= 0) return undefined
    const ms = value < 1e11 ? value * 1000 : value
    const date = new Date(ms)
    return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
  }
  if (typeof value === 'string') {
    const parsed = parseFinite(value)
    if (parsed !== undefined) return normalizeResetAt(parsed)
    const date = new Date(value)
    return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
  }
  return undefined
}

function classifyAntigravityPool(
  groupName: string,
  groupId: string | undefined,
  bucketIds: string[],
): 'gemini' | 'argon' | 'claude_gpt' | 'general' {
  const nameLower = groupName.toLowerCase()
  const idLower = (groupId ?? '').toLowerCase()
  const joinedBucketIds = bucketIds.map((id) => id.toLowerCase())

  // Never inspect group.description: Gemini Models' description lists "Orchestrator (Argon)"
  // even when its buckets are gemini-weekly / gemini-5h.
  const isArgon =
    nameLower.includes('argon') ||
    idLower.includes('argon') ||
    joinedBucketIds.some((id) => id.includes('argon'))
  if (isArgon) return 'argon'

  const isClaude =
    nameLower.includes('claude') ||
    nameLower.includes('gpt') ||
    idLower.includes('claude') ||
    idLower.includes('gpt') ||
    idLower.includes('3p') ||
    joinedBucketIds.some((id) => /^(3p[-_]|claude)/.test(id))
  if (isClaude) return 'claude_gpt'

  const isGemini =
    nameLower.includes('gemini') ||
    idLower.includes('gemini') ||
    joinedBucketIds.some((id) => /^gemini[-_]/.test(id))
  if (isGemini) return 'gemini'

  return 'general'
}

export function parseAgyUsageOutput(payload: unknown): ParsedAgyUsage {
  const root = asRecord(payload)
  const command = asRecord(root.command)
  const data = asRecord(command.data)

  if (root.status !== 'SUCCESS' || command.name !== 'usage') {
    throw new AgyCliError('bad-output', '官方 agy /usage 未返回成功的额度报告')
  }

  const plan = firstNonEmptyString(data.plan_name, data.planName, data.tier, data.plan)
  const rawGroups = Array.isArray(data.groups)
    ? data.groups
    : Array.isArray(data.quota_groups)
      ? data.quota_groups
      : []

  const groups: MetricGroup[] = []

  for (const rawGroup of rawGroups) {
    const g = asRecord(rawGroup)
    const groupId = firstNonEmptyString(g.id, g.group_id, g.groupId)
    const groupName = firstNonEmptyString(g.name, g.display_name, g.displayName) ?? ''
    const rawBuckets = Array.isArray(g.buckets) ? g.buckets : []
    const bucketIds = rawBuckets
      .map((entry) => firstNonEmptyString(asRecord(entry).id, asRecord(entry).bucket_id, asRecord(entry).bucketId) ?? '')
      .filter(Boolean)

    const poolType = classifyAntigravityPool(groupName, groupId, bucketIds)
    const isArgon = poolType === 'argon'
    const isGemini = poolType === 'gemini'
    const isClaude = poolType === 'claude_gpt'

    const windows: MetricWindow[] = []

    for (const rawBucket of rawBuckets) {
      const b = asRecord(rawBucket)
      const bucketId = firstNonEmptyString(b.id, b.bucket_id, b.bucketId)
      const bucketName = firstNonEmptyString(b.name, b.display_name, b.displayName)
      const windowRaw = firstNonEmptyString(b.window)

      const winLower = (windowRaw ?? '').toLowerCase()
      const idLower = (bucketId ?? '').toLowerCase()
      const nameLower = (bucketName ?? '').toLowerCase()

      const isWeekly =
        winLower === 'weekly' ||
        winLower === 'window_weekly' ||
        idLower.includes('weekly') ||
        nameLower.includes('weekly')
      const is5Hour =
        winLower === '5h' ||
        winLower === 'window_5h' ||
        winLower === 'window_5_hour' ||
        idLower.includes('5h') ||
        nameLower.includes('5h') ||
        nameLower.includes('five hour') ||
        nameLower.includes('five-hour')
      const windowKind = isWeekly ? 'weekly' : is5Hour ? '5h' : 'unknown'

      const frac = parseFinite(b.remaining_fraction ?? b.remainingFraction)
      const hasFrac = frac !== undefined
      const rem = hasFrac ? clampPercent(frac * 100) : undefined
      const resetAt = normalizeResetAt(b.reset_time ?? b.resetTime)
      const disabled = b.disabled === true

      const winId =
        bucketId ||
        (isArgon
          ? is5Hour
            ? 'argon-5h'
            : 'argon-weekly'
          : isGemini
            ? isWeekly
              ? 'gemini-weekly'
              : 'gemini-5h'
            : isClaude
              ? isWeekly
                ? '3p-weekly'
                : '3p-5h'
              : isWeekly
                ? 'weekly'
                : '5h')

      const label = isWeekly
        ? isArgon
          ? 'Weekly Limit (Argon)'
          : 'Weekly Limit'
        : is5Hour
          ? '5-Hour Limit'
          : bucketName || 'Quota Limit'

      const subtitle =
        disabled && !hasFrac
          ? '该额度池当前已禁用'
          : hasFrac
            ? formatQuotaResetText(resetAt, 100 - rem!, Boolean(isWeekly))
            : '额度状态未知'

      const status: MetricWindow['status'] =
        disabled ? 'disabled' : !hasFrac ? 'unknown' : rem! <= 0 ? 'exhausted' : 'active'

      if (!windows.some((w) => w.id === winId)) {
        windows.push({
          id: winId,
          label,
          subtitle,
          ...(hasFrac
            ? { usedPercent: 100 - rem!, remainingPercent: rem!, quotaKind: 'usage' as const }
            : { quotaKind: 'unknown' as const }),
          resetAt,
          barType: 'circle',
          status,
          rawFraction: frac,
          windowKind,
          bucketId,
          modelFamily: isArgon ? 'gemini-4-argon' : isGemini ? 'gemini' : isClaude ? 'claude' : undefined,
        })
      }
    }

    if (windows.length > 0) {
      const title =
        groupName ||
        (isArgon
          ? 'Gemini 4 Argon'
          : isGemini
            ? 'Gemini Models'
            : isClaude
              ? 'Claude and GPT models'
              : 'Model Quotas')

      groups.push({
        id: `antigravity-pool-${poolType}`,
        title,
        hasInfoIcon: true,
        poolType,
        windows,
      })
    }
  }

  return {
    ...(plan ? { plan } : {}),
    groups,
  }
}

export async function runAgyUsageCli(options: RunAgyUsageOptions): Promise<AgyUsageRunResult> {
  if (options.signal?.aborted) {
    throw new AgyCliError('aborted', '请求已取消')
  }

  const platform = options.platform ?? process.platform
  const env = buildAgyCliEnv({
    parentEnv: options.env ?? process.env,
    platform,
    homeDir: options.homeDir,
    httpProxy: options.httpProxy,
    proxyMode: options.proxyMode,
  })
  const args =
    platform === 'win32'
      ? ['--output-format', 'json', '--print', '/usage']
      : ['--log-file', '/dev/null', '--output-format', 'json', '--print', '/usage']

  const timeoutMs = options.timeoutMs ?? AGY_CLI_TIMEOUT_MS

  return new Promise<AgyUsageRunResult>((resolve, reject) => {
    let settled = false
    let authAborted = false
    let timedOut = false
    let externalAborted = false
    let killEscalationTimer: ReturnType<typeof setTimeout> | undefined

    const stdoutChunks: Buffer[] = []
    let stdoutBytes = 0
    const stderrChunks: Buffer[] = []
    let stderrBytes = 0
    let stderrText = ''

    let child: ReturnType<typeof spawn>
    try {
      child = spawn(options.cliPath, args, {
        shell: false,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      })
    } catch (err: any) {
      reject(new AgyCliError('exec-failed', `启动官方 agy CLI 失败: ${err?.message ?? String(err)}`))
      return
    }

    const terminateChild = (): void => {
      try {
        child.kill('SIGTERM')
      } catch {}
      if (!killEscalationTimer) {
        killEscalationTimer = setTimeout(() => {
          try {
            child.kill('SIGKILL')
          } catch {}
        }, 1500)
        killEscalationTimer.unref?.()
      }
    }

    const cleanup = (): void => {
      clearTimeout(timeoutTimer)
      if (killEscalationTimer) clearTimeout(killEscalationTimer)
      if (options.signal) options.signal.removeEventListener('abort', onExternalAbort)
    }

    const fail = (err: AgyCliError): void => {
      if (settled) return
      settled = true
      cleanup()
      reject(err)
    }

    const succeed = (result: AgyUsageRunResult): void => {
      if (settled) return
      settled = true
      cleanup()
      resolve(result)
    }

    const onExternalAbort = (): void => {
      externalAborted = true
      terminateChild()
    }

    if (options.signal) {
      options.signal.addEventListener('abort', onExternalAbort, { once: true })
    }

    const timeoutTimer = setTimeout(() => {
      timedOut = true
      terminateChild()
    }, timeoutMs)
    timeoutTimer.unref?.()

    child.stdout?.on('data', (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      if (stdoutBytes < MAX_STDOUT_BYTES) {
        const slice = buf.subarray(0, MAX_STDOUT_BYTES - stdoutBytes)
        stdoutChunks.push(slice)
        stdoutBytes += slice.length
      }
    })

    child.stderr?.on('data', (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      if (stderrBytes < MAX_STDERR_BYTES) {
        const slice = buf.subarray(0, MAX_STDERR_BYTES - stderrBytes)
        stderrChunks.push(slice)
        stderrBytes += slice.length
        stderrText = Buffer.concat(stderrChunks).toString('utf8')
      }

      if (!authAborted && !externalAborted && !timedOut) {
        const nonGlog = stripGlogLines(stderrText)
        if (CLI_INTERACTIVE_AUTH_PROMPT_RE.test(nonGlog)) {
          authAborted = true
          terminateChild()
        }
      }
    })

    child.on('error', (err: any) => {
      if (externalAborted) {
        fail(new AgyCliError('aborted', '请求已取消'))
      } else if (authAborted) {
        fail(new AgyCliError('not-logged-in', '官方 agy CLI 尚未登录或登录态已失效，请在终端运行 agy 完成登录'))
      } else {
        fail(new AgyCliError('exec-failed', `启动官方 agy CLI 失败: ${err?.message ?? String(err)}`))
      }
    })

    child.on('close', (exitCode) => {
      if (settled) return
      const stdoutText = Buffer.concat(stdoutChunks).toString('utf8')

      if (externalAborted) {
        fail(new AgyCliError('aborted', '请求已取消'))
        return
      }
      if (authAborted) {
        fail(new AgyCliError('not-logged-in', '官方 agy CLI 尚未登录或登录态已失效，请在终端运行 agy 完成登录'))
        return
      }
      if (timedOut) {
        fail(new AgyCliError('timeout', `调用官方 agy /usage 超时（>${Math.round(timeoutMs / 1000)}s），请检查本地代理或网络后重试`))
        return
      }

      if (exitCode === 0 && stdoutText.trim() !== '') {
        try {
          const parsed = JSON.parse(stdoutText)
          const usage = parseAgyUsageOutput(parsed)
          succeed({ usage, raw: parsed })
          return
        } catch {
          // Fall through to structured error diagnostics below.
        }
      }

      const rawCombined = `${stdoutText}\n${stderrText}`
      const verificationUrl = extractVerificationUrl(rawCombined)
      if (verificationUrl) {
        fail(
          new AgyCliError(
            'verification-required',
            'Google 要求完成账号安全验证后才能继续使用 Antigravity',
            verificationUrl,
          ),
        )
        return
      }

      const nonGlog = stripGlogLines(stderrText)
      const redactedCombined = redactSensitiveText(rawCombined)
      if (CLI_INTERACTIVE_AUTH_PROMPT_RE.test(nonGlog) || CLI_POST_EXIT_AUTH_RE.test(redactedCombined)) {
        fail(new AgyCliError('not-logged-in', '官方 agy CLI 未登录或登录态已失效，请在终端运行 agy 完成登录'))
        return
      }

      if (exitCode !== 0) {
        const tail = redactSensitiveText(stderrText || stdoutText).trim().slice(-300)
        fail(
          new AgyCliError(
            'exec-failed',
            `官方 agy /usage 执行失败 (退出码 ${exitCode ?? 'unknown'})${tail ? `: ${tail}` : ''}`,
          ),
        )
        return
      }

      fail(new AgyCliError('bad-output', '官方 agy /usage 返回内容无法解析为有效的额度 JSON'))
    })
  })
}

export function defaultAgyCachePath(homeDir?: string): string {
  const baseHome = expandHomePath(homeDir) || homedir()
  return join(baseHome, '.gemini', 'antigravity', 'plugin_data', 'agy-powertools', 'quota-samples.json')
}

interface RawPowertoolsCheckpoint {
  atMs?: unknown
  fraction?: unknown
}

interface RawPowertoolsSample {
  id?: unknown
  resetTimeMs?: unknown
  active?: unknown
  lastAt?: unknown
  checkpoints?: unknown
  pendingCheckpoint?: unknown
}

function extractLatestCheckpoint(entry: RawPowertoolsSample): { atMs: number; fraction: number } | undefined {
  const candidates: Array<{ atMs: number; fraction: number }> = []

  if (Array.isArray(entry.checkpoints)) {
    for (let i = 0; i < entry.checkpoints.length; i += 1) {
      const cp = entry.checkpoints[i] as RawPowertoolsCheckpoint | undefined
      const fraction = parseFinite(cp?.fraction)
      if (fraction === undefined) continue
      const atMs = parseFinite(cp?.atMs) ?? i
      candidates.push({ atMs, fraction })
    }
  }

  if (entry.pendingCheckpoint && typeof entry.pendingCheckpoint === 'object') {
    const pending = entry.pendingCheckpoint as RawPowertoolsCheckpoint
    const fraction = parseFinite(pending.fraction)
    if (fraction !== undefined) {
      const atMs = parseFinite(pending.atMs) ?? Number.MAX_SAFE_INTEGER
      candidates.push({ atMs, fraction })
    }
  }

  if (candidates.length === 0) return undefined
  candidates.sort((a, b) => a.atMs - b.atMs)
  return candidates[candidates.length - 1]
}

export function parseAgyPowertoolsCache(
  rawJson: unknown,
  options?: { emailHint?: string; now?: number; cachePath?: string },
): AgyCacheResult | null {
  if (!Array.isArray(rawJson) || rawJson.length === 0) return null

  const now = options?.now ?? Date.now()
  const emailHint = options?.emailHint?.trim().toLowerCase()
  const cachePath = options?.cachePath ?? defaultAgyCachePath()

  interface ParsedEntry {
    email?: string
    bucketId: string
    resetTimeMs?: number
    lastAt: number
    checkpoint?: { atMs: number; fraction: number }
    effectiveAtMs: number
  }

  const parsedEntries: ParsedEntry[] = []

  for (const item of rawJson) {
    const raw = item as RawPowertoolsSample
    if (typeof raw?.id !== 'string' || raw.id.trim() === '') continue
    const sep = raw.id.indexOf('::')
    const email = sep > 0 ? raw.id.slice(0, sep).trim() : undefined
    const bucketId = (sep >= 0 ? raw.id.slice(sep + 2) : raw.id).trim()
    if (!bucketId) continue

    const checkpoint = extractLatestCheckpoint(raw)
    const lastAt = parseFinite(raw.lastAt) ?? 0
    const resetTimeMs = parseFinite(raw.resetTimeMs)
    const effectiveAtMs = Math.max(lastAt, checkpoint?.atMs ?? 0)

    parsedEntries.push({
      email,
      bucketId,
      resetTimeMs,
      lastAt,
      checkpoint,
      effectiveAtMs,
    })
  }

  if (parsedEntries.length === 0) return null

  let targetEmail: string | undefined
  if (emailHint) {
    const matched = parsedEntries.find((e) => e.email?.toLowerCase() === emailHint)
    if (matched) targetEmail = matched.email
  }

  if (!targetEmail) {
    const emailLatest = new Map<string, number>()
    for (const entry of parsedEntries) {
      if (!entry.email) continue
      const prev = emailLatest.get(entry.email) ?? -1
      const score = entry.checkpoint ? entry.effectiveAtMs : Math.min(entry.effectiveAtMs, 1)
      if (score > prev) emailLatest.set(entry.email, score)
    }
    let bestScore = -1
    for (const [email, score] of emailLatest.entries()) {
      if (score > bestScore) {
        bestScore = score
        targetEmail = email
      }
    }
  }

  const scopedEntries = targetEmail
    ? parsedEntries.filter((e) => e.email === targetEmail)
    : parsedEntries

  // Pick the latest cycle per bucketId, preferring entries with finite checkpoints on ties.
  const latestByBucket = new Map<string, ParsedEntry>()
  for (const entry of scopedEntries) {
    const prev = latestByBucket.get(entry.bucketId)
    if (!prev) {
      latestByBucket.set(entry.bucketId, entry)
      continue
    }
    const entryOrder = entry.effectiveAtMs || entry.resetTimeMs || 0
    const prevOrder = prev.effectiveAtMs || prev.resetTimeMs || 0
    if (entryOrder > prevOrder || (entryOrder === prevOrder && entry.checkpoint && !prev.checkpoint)) {
      latestByBucket.set(entry.bucketId, entry)
    }
  }

  const selectedEntries = [...latestByBucket.values()].filter((e) => e.checkpoint !== undefined)
  if (selectedEntries.length === 0) return null

  let updatedAtMs = 0
  let anyResetExpired = false

  const poolBuckets = new Map<'gemini' | 'argon' | 'claude_gpt' | 'general', MetricWindow[]>()

  for (const entry of selectedEntries) {
    if (entry.effectiveAtMs > updatedAtMs) updatedAtMs = entry.effectiveAtMs
    if (entry.resetTimeMs !== undefined && entry.resetTimeMs > 0 && entry.resetTimeMs < now) {
      anyResetExpired = true
    }

    const idLower = entry.bucketId.toLowerCase()
    const isArgon = idLower.includes('argon')
    const isClaude = !isArgon && (idLower.startsWith('3p') || idLower.includes('claude') || idLower.includes('gpt'))
    const isGemini = !isArgon && !isClaude && idLower.startsWith('gemini')
    const poolType: 'gemini' | 'argon' | 'claude_gpt' | 'general' = isArgon
      ? 'argon'
      : isGemini
        ? 'gemini'
        : isClaude
          ? 'claude_gpt'
          : 'general'

    const isWeekly = idLower.includes('weekly')
    const is5Hour = idLower.includes('5h')
    const windowKind = isWeekly ? 'weekly' : is5Hour ? '5h' : 'unknown'
    const frac = entry.checkpoint!.fraction
    const rem = clampPercent(frac * 100)
    const resetAt = normalizeResetAt(entry.resetTimeMs)

    const label = isWeekly
      ? isArgon
        ? 'Weekly Limit (Argon)'
        : 'Weekly Limit'
      : is5Hour
        ? isArgon
          ? '5-Hour Limit (Argon)'
          : '5-Hour Limit'
        : entry.bucketId

    const list = poolBuckets.get(poolType) ?? []
    list.push({
      id: entry.bucketId,
      label,
      subtitle: formatQuotaResetText(resetAt, 100 - rem, Boolean(isWeekly)),
      usedPercent: 100 - rem,
      remainingPercent: rem,
      quotaKind: 'usage',
      resetAt,
      barType: 'circle',
      status: rem <= 0 ? 'exhausted' : 'active',
      rawFraction: frac,
      windowKind,
      bucketId: entry.bucketId,
      modelFamily: isArgon ? 'gemini-4-argon' : isGemini ? 'gemini' : isClaude ? 'claude' : undefined,
    })
    poolBuckets.set(poolType, list)
  }

  const groupMeta: Record<'gemini' | 'argon' | 'claude_gpt' | 'general', string> = {
    gemini: 'Gemini Models',
    argon: 'Gemini 4 Argon',
    claude_gpt: 'Claude and GPT models',
    general: 'Model Quotas',
  }

  const groups: MetricGroup[] = []
  for (const poolType of ['gemini', 'argon', 'claude_gpt', 'general'] as const) {
    const windows = poolBuckets.get(poolType)
    if (!windows || windows.length === 0) continue
    windows.sort((a, b) => {
      const rank = (w: MetricWindow) => (w.windowKind === 'weekly' ? 0 : w.windowKind === '5h' ? 1 : 2)
      return rank(a) - rank(b)
    })
    groups.push({
      id: `antigravity-pool-${poolType}`,
      title: groupMeta[poolType],
      hasInfoIcon: true,
      poolType,
      windows,
    })
  }

  if (groups.length === 0) return null

  const stale = updatedAtMs <= 0 || now - updatedAtMs > CACHE_STALE_THRESHOLD_MS || anyResetExpired

  return {
    groups,
    accountEmail: targetEmail,
    updatedAtMs: updatedAtMs || now,
    stale,
    cachePath,
  }
}

export function readAgyPowertoolsCache(options?: {
  cachePath?: string
  homeDir?: string
  emailHint?: string
  now?: number
}): AgyCacheResult | null {
  const cachePath = expandHomePath(options?.cachePath) || defaultAgyCachePath(options?.homeDir)
  if (!existsSync(cachePath)) return null
  try {
    const rawText = readFileSync(cachePath, 'utf8')
    const parsed = JSON.parse(rawText)
    return parseAgyPowertoolsCache(parsed, {
      emailHint: options?.emailHint,
      now: options?.now,
      cachePath,
    })
  } catch {
    return null
  }
}
