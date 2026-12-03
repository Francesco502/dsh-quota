import type {
  AccountConfigItem,
  AntigravitySource,
  AuthCardItem,
  IQuotaProvider,
  MetricGroup,
  ProviderResult,
  QuotaConfig,
  TestConnectionResult,
} from '../core/types.ts'
import { isQuantified } from '../core/types.ts'
import {
  AgyCliError,
  readAgyPowertoolsCache,
  resolveAgyCliPath,
  runAgyUsageCli,
  type AgyCacheResult,
  type AgyUsageRunResult,
} from './antigravity-cli.ts'

export interface AntigravityProviderDeps {
  resolveCliPath?: typeof resolveAgyCliPath
  runCli?: typeof runAgyUsageCli
  readCache?: typeof readAgyPowertoolsCache
}

export function normalizeAntigravitySource(value?: unknown): AntigravitySource {
  if (value === 'cli' || value === 'cache' || value === 'auto') return value
  return 'auto'
}

interface ResolvedOptions {
  source: AntigravitySource
  cliPath?: string
  homeDir?: string
  cachePath?: string
  emailHint?: string
}

function resolveOptionalPath(
  accountConfig: AccountConfigItem | undefined,
  field: 'cliPath' | 'homeDir',
  fallback?: string,
): string | undefined {
  if (
    accountConfig &&
    Object.prototype.hasOwnProperty.call(accountConfig, field) &&
    (accountConfig as any)[field] !== undefined
  ) {
    const raw = (accountConfig as any)[field]
    return typeof raw === 'string' ? raw.trim() || undefined : undefined
  }
  return fallback?.trim() || undefined
}

function resolveOptions(config: QuotaConfig, accountConfig?: AccountConfigItem): ResolvedOptions {
  const source = normalizeAntigravitySource(accountConfig?.source ?? config.antigravity?.source)
  const cliPath = resolveOptionalPath(accountConfig, 'cliPath', config.antigravity?.cliPath)
  const homeDir = resolveOptionalPath(accountConfig, 'homeDir', config.antigravity?.homeDir)
  const extraCachePath =
    typeof accountConfig?.extra?.cachePath === 'string' ? accountConfig.extra.cachePath.trim() : ''
  const cachePath = extraCachePath || config.antigravity?.cachePath?.trim() || undefined
  const extraEmail =
    typeof accountConfig?.extra?.email === 'string' ? accountConfig.extra.email.trim() : ''
  const emailHint = extraEmail || undefined
  return { source, cliPath, homeDir, cachePath, emailHint }
}

function formatCliError(err: AgyCliError): string {
  if (err.code === 'verification-required' && err.verificationUrl) {
    return `${err.message}\n验证链接: ${err.verificationUrl}`
  }
  return err.message
}

function buildMissingCliError(explicitPath?: string, envOverride?: string): AgyCliError {
  if (explicitPath) {
    return new AgyCliError(
      'cli-missing',
      `未找到可执行的官方 agy CLI (${explicitPath})。请检查路径配置或重新安装官方 agy CLI 并运行 agy 登录`,
    )
  }
  if (envOverride) {
    return new AgyCliError(
      'cli-missing',
      `环境变量 AGY_CLI_BIN 指向的官方 agy CLI 不存在或不可执行 (${envOverride})。请检查 AGY_CLI_BIN 配置或清空以自动探测 PATH`,
    )
  }
  return new AgyCliError(
    'cli-missing',
    '未检测到官方 agy CLI。为遵守 Google Antigravity 服务条款 §6(a)，请安装官方 agy CLI 并在终端运行 agy 登录；如使用 IDE 本地缓存，可在设置中切换数据源为本地缓存',
  )
}

function computeUsageStatus(groups: MetricGroup[], thresholdPercent: number): 'ok' | 'warn' {
  const quantified = groups.flatMap((g) => g.windows).filter(isQuantified)
  return quantified.some((w) => w.remainingPercent <= thresholdPercent) ? 'warn' : 'ok'
}

export class AntigravityProvider implements IQuotaProvider {
  name = 'antigravity'
  category = 'ide' as const
  private readonly deps: AntigravityProviderDeps

  constructor(deps: AntigravityProviderDeps = {}) {
    this.deps = deps
  }

  private async queryCli(
    config: QuotaConfig,
    opts: ResolvedOptions,
    signal?: AbortSignal,
  ): Promise<AgyUsageRunResult> {
    const resolvePath = this.deps.resolveCliPath ?? resolveAgyCliPath
    const runCli = this.deps.runCli ?? runAgyUsageCli

    const resolvedPath = resolvePath({ explicitPath: opts.cliPath })
    if (!resolvedPath) {
      const envOverride = !opts.cliPath ? process.env.AGY_CLI_BIN?.trim() || undefined : undefined
      throw buildMissingCliError(opts.cliPath, envOverride)
    }

    return runCli({
      cliPath: resolvedPath,
      homeDir: opts.homeDir,
      httpProxy: config.httpProxy,
      proxyMode: config.proxyMode,
      signal,
    })
  }

  private queryCache(opts: ResolvedOptions): AgyCacheResult | null {
    const readCache = this.deps.readCache ?? readAgyPowertoolsCache
    return readCache({
      cachePath: opts.cachePath,
      homeDir: opts.homeDir,
      emailHint: opts.emailHint,
    })
  }

  private buildCardFromCli(
    cardId: string,
    cardName: string,
    accountLabel: string | undefined,
    thresholdPercent: number,
    result: AgyUsageRunResult,
  ): AuthCardItem {
    const groups = result.usage.groups
    if (groups.length === 0) {
      // A successful CLI response with empty groups is a data gap (A26), not a blank ok.
      return {
        id: cardId,
        name: cardName,
        provider: 'antigravity',
        category: this.category,
        status: 'ok',
        plan: result.usage.plan,
        account: accountLabel,
        groups: [
          {
            id: 'antigravity-no-data',
            title: '额度数据不可用',
            hasInfoIcon: true,
            poolType: 'general',
            windows: [
              {
                id: 'antigravity-unknown',
                label: '额度数据',
                subtitle: '官方 CLI 未返回任何额度分组，无法量化',
                quotaKind: 'unknown',
                status: 'unknown',
                barType: 'circle',
              },
            ],
          },
        ],
        lastUpdated: Date.now(),
        sourceProvenance: {
          endpoint: 'agy --output-format json --print /usage',
          method: 'official-cli',
          timestamp: Date.now(),
          partial: true,
          host: 'agy-cli',
        },
      }
    }

    return {
      id: cardId,
      name: cardName,
      provider: 'antigravity',
      category: this.category,
      status: computeUsageStatus(groups, thresholdPercent),
      plan: result.usage.plan,
      account: accountLabel,
      groups,
      lastUpdated: Date.now(),
      sourceProvenance: {
        endpoint: 'agy --output-format json --print /usage',
        method: 'official-cli',
        timestamp: Date.now(),
        partial: false,
        host: 'agy-cli',
      },
    }
  }

  private buildCardFromCache(
    cardId: string,
    cardName: string,
    accountLabel: string | undefined,
    thresholdPercent: number,
    cache: AgyCacheResult,
  ): AuthCardItem {
    return {
      id: cardId,
      name: cardName,
      provider: 'antigravity',
      category: this.category,
      status: computeUsageStatus(cache.groups, thresholdPercent),
      account: cache.accountEmail || accountLabel,
      groups: cache.groups,
      lastUpdated: Date.now(),
      stale: cache.stale,
      sourceProvenance: {
        endpoint: cache.cachePath,
        method: 'local-cache',
        timestamp: cache.updatedAtMs,
        partial: true,
        host: 'agy-powertools',
      },
    }
  }

  async testConnection(
    config: QuotaConfig,
    accountConfig?: AccountConfigItem,
    signal?: AbortSignal,
  ): Promise<TestConnectionResult> {
    const start = Date.now()
    const opts = resolveOptions(config, accountConfig)
    const accountLabel = opts.emailHint || (opts.homeDir ? '隔离账号' : undefined)

    if (opts.source === 'cache') {
      const cache = this.queryCache(opts)
      const latencyMs = Date.now() - start
      if (!cache) {
        return {
          ok: false,
          provider: 'antigravity',
          latencyMs,
          message: '未找到可用的本地缓存 (agy-powertools quota-samples.json)，请确认已在 Antigravity IDE 中运行 agy-powertools',
        }
      }
      return {
        ok: true,
        provider: 'antigravity',
        latencyMs,
        account: cache.accountEmail || accountLabel || '本地缓存',
        message: `本地缓存读取成功 (${cache.groups.length} 个额度分组${cache.stale ? '，数据可能较旧' : ''})`,
      }
    }

    let cliError: AgyCliError | undefined
    try {
      const res = await this.queryCli(config, opts, signal)
      const latencyMs = Date.now() - start
      const groups = res.usage.groups
      if (groups.length === 0) {
        return {
          ok: false,
          provider: 'antigravity',
          latencyMs,
          account: accountLabel || 'agy CLI',
          message: '官方 agy CLI 在线，但未返回任何额度分组',
        }
      }
      const hasArgon = groups.some((g) => g.poolType === 'argon' || /argon/i.test(g.title))
      const poolSummary = hasArgon
        ? '已获取全部额度池 (包含 Gemini 4 Argon)'
        : `已连接 (${groups.length} 个额度分组)`
      return {
        ok: true,
        provider: 'antigravity',
        latencyMs,
        account: accountLabel || 'agy CLI',
        message: `官方 agy CLI 连接成功 (耗时: ${latencyMs}ms, ${poolSummary})`,
      }
    } catch (err: any) {
      cliError =
        err instanceof AgyCliError
          ? err
          : new AgyCliError('exec-failed', err?.message ?? String(err))
    }

    if (opts.source === 'auto' && !signal?.aborted && cliError.code !== 'aborted') {
      const cache = this.queryCache(opts)
      if (cache) {
        const latencyMs = Date.now() - start
        return {
          ok: true,
          provider: 'antigravity',
          latencyMs,
          account: cache.accountEmail || accountLabel || '本地缓存',
          message: `官方 agy CLI 不可用，已回退到本地缓存 (${cache.groups.length} 个额度分组${cache.stale ? '，数据可能较旧' : ''})`,
        }
      }
    }

    return {
      ok: false,
      provider: 'antigravity',
      latencyMs: Date.now() - start,
      account: accountLabel,
      message: formatCliError(cliError),
    }
  }

  async fetchCard(
    config: QuotaConfig,
    accountConfig?: AccountConfigItem,
    signal?: AbortSignal,
  ): Promise<ProviderResult> {
    const cardId = accountConfig?.id || 'antigravity'
    const cardName =
      accountConfig?.name ||
      config.customNames?.[cardId] ||
      config.customNames?.antigravity ||
      config.antigravity?.name ||
      'Google Antigravity'
    const opts = resolveOptions(config, accountConfig)
    const threshold = config.alarmThresholdPercent ?? 15
    const accountLabel = opts.emailHint || (opts.homeDir ? '隔离账号' : undefined)

    if (opts.source === 'cache') {
      const cache = this.queryCache(opts)
      if (cache) {
        return { card: this.buildCardFromCache(cardId, cardName, accountLabel, threshold, cache) }
      }
      return {
        card: {
          id: cardId,
          name: cardName,
          provider: 'antigravity',
          category: this.category,
          status: 'error',
          account: accountLabel,
          error:
            '未找到可用的本地缓存 (agy-powertools quota-samples.json)，请确认已在 Antigravity IDE 中运行 agy-powertools，或在设置中切换为官方 agy CLI',
          groups: [],
          lastUpdated: Date.now(),
        },
      }
    }

    let cliError: AgyCliError | undefined
    try {
      const cliResult = await this.queryCli(config, opts, signal)
      return {
        card: this.buildCardFromCli(cardId, cardName, accountLabel, threshold, cliResult),
      }
    } catch (err: any) {
      cliError =
        err instanceof AgyCliError
          ? err
          : new AgyCliError('exec-failed', err?.message ?? String(err))
    }

    if (opts.source === 'auto' && !signal?.aborted && cliError.code !== 'aborted') {
      const cache = this.queryCache(opts)
      if (cache) {
        return {
          card: this.buildCardFromCache(cardId, cardName, accountLabel, threshold, cache),
        }
      }
    }

    // Never return status: 'disabled' when CLI is missing or unauthenticated;
    // QuotaManager filters out disabled cards, which would hide setup guidance.
    return {
      card: {
        id: cardId,
        name: cardName,
        provider: 'antigravity',
        category: this.category,
        status: 'error',
        account: accountLabel,
        error: formatCliError(cliError),
        groups: [],
        lastUpdated: Date.now(),
      },
    }
  }
}
