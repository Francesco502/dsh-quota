/**
 * Risk-track provider tests (0.4.1 contract §2/§3/§4).
 *
 * Covers the six high-risk providers: codex, cursor, antigravity, opencode_go,
 * custom_api, openai_billing. Every provider gets a normal fixture, a missing
 * field fixture and a 401/429 fixture, asserting that no percentage is ever
 * fabricated for unknown/balance/liveness data and that the AbortSignal reaches
 * the outbound fetch.
 *
 * `globalThis.fetch` is monkey-patched per test (fetchWithProxy with
 * `proxyMode: 'direct'` uses the global fetch) and always restored afterwards.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import { CodexProvider } from '../src/providers/codex.ts'
import { CursorProvider } from '../src/providers/cursor.ts'
import { decodeCursorSafeStorage } from '../src/providers/cursor-auth.ts'
import { AntigravityProvider } from '../src/providers/antigravity.ts'
import {
  AgyCliError,
  agyCliCandidates,
  buildAgyCliEnv,
  defaultAgyCachePath,
  expandHomePath,
  extractVerificationUrl,
  parseAgyPowertoolsCache,
  parseAgyUsageOutput,
  redactSensitiveText,
  runAgyUsageCli,
} from '../src/providers/antigravity-cli.ts'
import { OpenCodeGoProvider } from '../src/providers/opencode-go.ts'
import { CustomApiProvider } from '../src/providers/custom-api.ts'
import { OpenAIBillingProvider } from '../src/providers/openai-billing.ts'

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

const JSON_HEADERS = { 'content-type': 'application/json' }

test('cursor safe-storage envelope decrypts Electron v10 AES-GCM payloads', async () => {
  const crypto = await import('node:crypto')
  const key = Buffer.alloc(32, 7)
  const nonce = Buffer.alloc(12, 3)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce)
  const ciphertext = Buffer.concat([cipher.update('cursor-access-token', 'utf8'), cipher.final()])
  const payload = Buffer.concat([Buffer.from('v10'), nonce, ciphertext, cipher.getAuthTag()]).toString('base64')
  assert.equal(decodeCursorSafeStorage(`cursor-safe-storage:v1:${payload}`, key), 'cursor-access-token')
  assert.equal(decodeCursorSafeStorage('plain-token', key), 'plain-token')
})

function baseConfig(extra = {}) {
  // `direct` keeps fetchWithProxy on globalThis.fetch (no env proxy, no undici).
  return { proxyMode: 'direct', alarmThresholdPercent: 15, ...extra }
}

/**
 * Run `fn` with a stubbed fetch. `routes` is a list of
 * `{ match, status?, body?, headers?, networkError? }`; the first `match`
 * substring wins. Returns whatever `fn(calls)` returns.
 */
async function withFetch(routes, fn) {
  const original = globalThis.fetch
  const calls = []
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : (input?.url ?? String(input))
    calls.push({ url, init })
    const route = routes.find((r) => url.includes(r.match))
    if (!route) throw new Error(`unstubbed fetch: ${url}`)
    if (route.networkError) throw new TypeError(route.networkError)
    const raw = typeof route.body === 'function' ? route.body(url, init) : route.body
    const body = raw === undefined ? '' : (typeof raw === 'string' ? raw : JSON.stringify(raw))
    return new Response(body, { status: route.status ?? 200, headers: route.headers ?? JSON_HEADERS })
  }
  try {
    return await fn(calls)
  } finally {
    globalThis.fetch = original
  }
}

function windowsOf(card) {
  return card.groups.flatMap((g) => g.windows)
}

/** A window may only carry percentages when it declares `quotaKind: 'usage'`. */
function assertNoPercent(win, label) {
  assert.equal(win.usedPercent, undefined, `${label}: usedPercent must be absent`)
  assert.equal(win.remainingPercent, undefined, `${label}: remainingPercent must be absent`)
  assert.notEqual(win.quotaKind, 'usage', `${label}: must not claim a quota ratio`)
}

function assertSignalsWired(calls, controller) {
  assert.ok(calls.length > 0, 'provider made at least one request')
  for (const call of calls) {
    assert.ok(call.init?.signal, `signal forwarded to ${call.url}`)
  }
  controller.abort()
  for (const call of calls) {
    assert.equal(call.init.signal.aborted, true, `signal propagates abort to ${call.url}`)
  }
}

// ---------------------------------------------------------------------------
// codex
// ---------------------------------------------------------------------------

test('codex: dual window parses real used_percent and credits', async () => {
  const controller = new AbortController()
  const { card, calls } = await withFetch(
    [{
      match: 'chatgpt.com/backend-api/wham/usage',
      body: {
        plan_type: 'plus',
        email: 'codex@example.com',
        rate_limit: {
          primary_window: { used_percent: 40, reset_at: 1790000000, limit_window_seconds: 18000 },
          secondary_window: { used_percent: 10, reset_at: 1795000000, limit_window_seconds: 604800 },
        },
        credits: { has_credits: true, balance: 12.5 },
      },
    }],
    async (calls) => {
      const res = await new CodexProvider().fetchCard(
        baseConfig(),
        { id: 'codex-1', provider: 'codex', oauth: { accessToken: 'codex-token', accountId: 'acct' } },
        controller.signal,
      )
      return { card: res.card, calls }
    },
  )

  const windows = windowsOf(card)
  const primary = windows.find((w) => w.id === 'codex-5h')
  assert.ok(primary)
  assert.equal(primary.quotaKind, 'usage')
  assert.equal(primary.usedPercent, 40)
  assert.equal(primary.remainingPercent, 60)
  assert.equal(primary.windowKind, '5h')
  assert.equal(new Date(primary.resetAt).getUTCFullYear(), 2026)

  const weekly = windows.find((w) => w.id === 'codex-weekly')
  assert.equal(weekly.usedPercent, 10)
  assert.equal(weekly.remainingPercent, 90)

  const credits = windows.find((w) => w.id === 'codex-credits')
  assert.ok(credits)
  assert.equal(credits.quotaKind, 'balance')
  assert.equal(credits.amountText, '$12.50')
  assertNoPercent(credits, 'codex credits')

  assert.equal(card.status, 'ok')
  assertSignalsWired(calls, controller)
})

test('codex: window without used_percent is unknown, never 0%/100%', async () => {
  const card = await withFetch(
    [{
      match: 'chatgpt.com/backend-api/wham/usage',
      body: {
        plan_type: 'plus',
        rate_limit: { primary_window: { reset_at: 1790000000 } },
      },
    }],
    async () => {
      const res = await new CodexProvider().fetchCard(
        baseConfig(),
        { id: 'codex-1', provider: 'codex', oauth: { accessToken: 'codex-token' } },
      )
      return res.card
    },
  )

  const windows = windowsOf(card)
  assert.equal(windows.length, 1)
  const win = windows[0]
  assert.equal(win.quotaKind, 'unknown')
  assertNoPercent(win, 'codex missing used_percent')
  assert.equal(win.status, 'unknown')
  assert.equal(win.subtitle, '额度状态未知')
  assert.equal(card.status, 'ok')
})

test('codex: 429 yields an error card (not a fabricated quota)', async () => {
  const card = await withFetch(
    [{ match: 'chatgpt.com/backend-api/wham/usage', status: 429, body: '{"error":"rate_limited"}' }],
    async () => {
      const res = await new CodexProvider().fetchCard(
        baseConfig(),
        { id: 'codex-1', provider: 'codex', oauth: { accessToken: 'codex-token' } },
      )
      return res.card
    },
  )
  assert.equal(card.status, 'error')
  assert.deepEqual(card.groups, [])
  assert.match(card.error, /429|限流|错误|失效/)
})

// ---------------------------------------------------------------------------
// cursor
// ---------------------------------------------------------------------------

test('cursor: plan windows parse percentages and second-based reset', async () => {
  const controller = new AbortController()
  const { card, calls } = await withFetch(
    [
      {
        match: 'cursor.com/api/usage-summary',
        body: {
          individualUsage: { plan: { enabled: true, autoPercentUsed: 20, apiPercentUsed: 60, totalPercentUsed: 20 } },
          startOfMonth: '2026-11-01T00:00:00.000Z',
        },
      },
      { match: 'cursor.com/api/auth/stripe', body: { membershipType: 'pro', currentPeriodEnd: 1798761600 } },
    ],
    async (calls) => {
      const res = await new CursorProvider().fetchCard(
        baseConfig(),
        { id: 'cursor-1', provider: 'cursor', sessionToken: 'WorkosCursorSessionToken=cookie' },
        controller.signal,
      )
      return { card: res.card, calls }
    },
  )

  const windows = windowsOf(card)
  const auto = windows.find((w) => w.id === 'cursor-auto')
  const api = windows.find((w) => w.id === 'cursor-named')
  assert.equal(auto.quotaKind, 'usage')
  assert.equal(auto.usedPercent, 20)
  assert.equal(auto.remainingPercent, 80)
  assert.equal(api.quotaKind, 'usage')
  assert.equal(api.usedPercent, 60)
  assert.equal(api.remainingPercent, 40)

  // currentPeriodEnd seconds must land in 2026/2027, not year 50000.
  assert.ok(auto.resetAt)
  assert.ok(new Date(auto.resetAt).getUTCFullYear() >= 2026)
  assert.ok(new Date(auto.resetAt).getUTCFullYear() < 2100)

  // No hardcoded "$20 API allowance" copy anywhere.
  for (const win of windows) assert.ok(!(win.subtitle ?? '').includes('$20'))

  assert.equal(card.status, 'ok')
  assertSignalsWired(calls, controller)
})

test('cursor: null percentage field stays unknown for that window only', async () => {
  const card = await withFetch(
    [
      {
        match: 'cursor.com/api/usage-summary',
        body: { individualUsage: { plan: { enabled: true, autoPercentUsed: null, apiPercentUsed: 60 } } },
      },
      { match: 'cursor.com/api/auth/stripe', status: 500, body: 'boom' },
    ],
    async () => {
      const res = await new CursorProvider().fetchCard(
        baseConfig(),
        { id: 'cursor-1', provider: 'cursor', sessionToken: 'cookie' },
      )
      return res.card
    },
  )

  const auto = windowsOf(card).find((w) => w.id === 'cursor-auto')
  const api = windowsOf(card).find((w) => w.id === 'cursor-named')
  assert.equal(auto.quotaKind, 'unknown')
  assertNoPercent(auto, 'cursor null autoPercentUsed')
  assert.equal(auto.status, 'unknown')
  assert.equal(api.remainingPercent, 40)
  // A failed stripe endpoint must not hide real usage data.
  assert.equal(card.status, 'ok')
})

test('cursor: missing plan is disabled, not error', async () => {
  const card = await withFetch(
    [
      { match: 'cursor.com/api/usage-summary', body: { individualUsage: {} } },
      { match: 'cursor.com/api/auth/stripe', body: {} },
    ],
    async () => {
      const res = await new CursorProvider().fetchCard(
        baseConfig(),
        { id: 'cursor-1', provider: 'cursor', sessionToken: 'cookie' },
      )
      return res.card
    },
  )
  assert.equal(card.status, 'disabled')
  assert.deepEqual(card.groups, [])
  assert.ok(card.error)
})

test('cursor: card warn tracks the worse of auto/api windows', async () => {
  const card = await withFetch(
    [
      {
        match: 'cursor.com/api/usage-summary',
        body: { individualUsage: { plan: { enabled: true, autoPercentUsed: 10, apiPercentUsed: 95 } } },
      },
      { match: 'cursor.com/api/auth/stripe', body: {} },
    ],
    async () => {
      const res = await new CursorProvider().fetchCard(
        baseConfig(),
        { id: 'cursor-1', provider: 'cursor', sessionToken: 'cookie' },
      )
      return res.card
    },
  )
  const api = windowsOf(card).find((w) => w.id === 'cursor-named')
  assert.equal(api.remainingPercent, 5)
  assert.equal(card.status, 'warn')
})

test('cursor: 401 yields an error card', async () => {
  const card = await withFetch(
    [
      { match: 'cursor.com/api/usage-summary', status: 401, body: '{"error":"unauthorized"}' },
      { match: 'cursor.com/api/auth/stripe', status: 401, body: '{}' },
    ],
    async () => {
      const res = await new CursorProvider().fetchCard(
        baseConfig(),
        { id: 'cursor-1', provider: 'cursor', sessionToken: 'cookie' },
      )
      return res.card
    },
  )
  assert.equal(card.status, 'error')
  assert.deepEqual(card.groups, [])
})

// ---------------------------------------------------------------------------
// antigravity (official agy CLI + agy-powertools local cache)
// ---------------------------------------------------------------------------

test('antigravity (cli): parses 3p-* Claude, Argon, null fraction, and ignores Argon in description', async () => {
  const payload = {
    status: 'SUCCESS',
    command: {
      name: 'usage',
      data: {
        plan_name: 'Ultra',
        groups: [
          {
            name: 'Gemini Models',
            description: 'Models within this group: Gemini 4 Neon, Orchestrator (Argon)',
            buckets: [
              { id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.92, reset_time: '2026-12-08T06:22:17Z', disabled: false },
              { id: 'gemini-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 0.94, reset_time: '2026-12-02T06:59:50Z', disabled: false },
            ],
          },
          {
            name: 'Claude and GPT models',
            buckets: [
              { id: '3p-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.79, reset_time: '2026-12-02T07:28:02Z', disabled: false },
              { id: '3p-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 0.88, reset_time: '2026-12-02T06:59:02Z', disabled: false },
            ],
          },
          {
            name: 'Gemini 4 Argon',
            buckets: [
              { id: 'gemini-argon-wtu-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: null },
            ],
          },
        ],
      },
    },
  }

  const provider = new AntigravityProvider({
    resolveCliPath: () => '/usr/local/bin/agy',
    runCli: async () => ({ usage: parseAgyUsageOutput(payload), raw: payload }),
  })

  const { card } = await provider.fetchCard(baseConfig(), { id: 'ag-1', provider: 'antigravity' })
  assert.equal(card.status, 'ok')
  assert.equal(card.plan, 'Ultra')
  assert.equal(card.sourceProvenance.method, 'official-cli')
  assert.equal(card.sourceProvenance.host, 'agy-cli')
  assert.equal(card.sourceProvenance.partial, false)

  const geminiGroup = card.groups.find((g) => g.title === 'Gemini Models')
  assert.equal(geminiGroup.poolType, 'gemini', 'group.description mentioning Argon must not reclassify Gemini Models')
  assert.equal(geminiGroup.windows.find((w) => w.id === 'gemini-weekly')?.remainingPercent, 92)

  const claudeGroup = card.groups.find((g) => g.poolType === 'claude_gpt')
  assert.equal(claudeGroup.windows.find((w) => w.id === '3p-weekly')?.remainingPercent, 79)
  assert.equal(claudeGroup.windows.find((w) => w.id === '3p-5h')?.remainingPercent, 88)

  const argonWin = card.groups.find((g) => g.poolType === 'argon')?.windows[0]
  assert.equal(argonWin.quotaKind, 'unknown')
  assert.equal(argonWin.status, 'unknown')
  assertNoPercent(argonWin, 'antigravity cli null remaining_fraction')
})

test('antigravity (cli): empty groups returns partial ok card (A26)', async () => {
  const payload = { status: 'SUCCESS', command: { name: 'usage', data: { groups: [] } } }
  const provider = new AntigravityProvider({
    resolveCliPath: () => '/usr/local/bin/agy',
    runCli: async () => ({ usage: parseAgyUsageOutput(payload), raw: payload }),
  })

  const { card } = await provider.fetchCard(baseConfig(), { id: 'ag-1', provider: 'antigravity', source: 'cli' })
  assert.equal(card.status, 'ok')
  assert.equal(card.sourceProvenance.method, 'official-cli')
  assert.equal(card.sourceProvenance.partial, true)
  const windows = windowsOf(card)
  assert.equal(windows.length, 1)
  assert.equal(windows[0].quotaKind, 'unknown')
  assertNoPercent(windows[0], 'antigravity cli empty groups')
})

test('antigravity (cli): missing binary yields error card with install guide (never disabled)', async () => {
  const provider = new AntigravityProvider({
    resolveCliPath: () => undefined,
    readCache: () => null,
  })
  const { card } = await provider.fetchCard(baseConfig())
  assert.equal(card.status, 'error')
  assert.notEqual(card.status, 'disabled')
  assert.match(card.error, /agy CLI/)
  assert.match(card.error, /6\(a\)/)
})

test('antigravity (cli): early-aborts on interactive auth prompt and redacts secrets', async () => {
  const { mkdtempSync, writeFileSync, chmodSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const dir = mkdtempSync(join(tmpdir(), 'agy-cli-stub-'))
  try {
    const started = Date.now()
    const authStub = join(dir, 'agy-auth-stub.mjs')
    writeFileSync(
      authStub,
      `#!${process.execPath}
process.stderr.write('Authentication required. Please visit the URL to log in:\\n');
process.stderr.write('  https://accounts.google.com/o/oauth2/auth?code_challenge=SECRET_CHAL_999&state=SECRET_STATE_888\\n');
process.stderr.write('Waiting for authentication (timeout 60s)...\\n');
setTimeout(() => {}, 10000);
`,
      'utf8',
    )
    chmodSync(authStub, 0o755)

    let caught
    try {
      await runAgyUsageCli({ cliPath: authStub, timeoutMs: 10_000 })
    } catch (err) {
      caught = err
    }
    const elapsed = Date.now() - started
    assert.ok(caught instanceof AgyCliError)
    assert.equal(caught.code, 'not-logged-in')
    assert.ok(elapsed < 4000, `must early-abort instead of waiting 60s (elapsed=${elapsed}ms)`)
    assert.ok(!caught.message.includes('SECRET_CHAL_999'))
    assert.ok(!caught.message.includes('SECRET_STATE_888'))

    const glogSuccessStub = join(dir, 'agy-glog-ok.mjs')
    writeFileSync(
      glogSuccessStub,
      `#!${process.execPath}
process.stderr.write('W1202 10:52:49.058601 23 cache.go:269] Cache(userInfo): Singleflight refresh failed: error getting token source: You are not logged into Antigravity.\\n');
process.stdout.write(JSON.stringify({
  status: 'SUCCESS',
  command: {
    name: 'usage',
    data: {
      groups: [{ name: 'Gemini Models', buckets: [{ id: 'gemini-5h', window: '5h', remaining_fraction: 0.75 }] }]
    }
  }
}));
`,
      'utf8',
    )
    chmodSync(glogSuccessStub, 0o755)

    const okRes = await runAgyUsageCli({ cliPath: glogSuccessStub, timeoutMs: 5_000 })
    assert.equal(okRes.usage.groups.length, 1)
    assert.equal(okRes.usage.groups[0].windows[0].remainingPercent, 75)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('antigravity (cli): redacts secrets and extracts only allowlisted VALIDATION_REQUIRED URL', async () => {
  const redacted = redactSensitiveText(
    'https://user:pass123@proxy.local?code_challenge=abc&state=xyz Bearer tok_1234567890 {"refresh_token":"1//secret"}',
  )
  assert.ok(!redacted.includes('pass123'))
  assert.ok(!redacted.includes('abc'))
  assert.ok(!redacted.includes('xyz'))
  assert.ok(!redacted.includes('tok_1234567890'))
  assert.ok(!redacted.includes('1//secret'))

  const validUrl =
    'https://accounts.google.com/v3/signin/continue?continue=https%3A%2F%2Fdevelopers.google.com%2Fgemini-code-assist%2Fauth%2Fauth_success_gemini&dsh=1'
  assert.equal(extractVerificationUrl(`403 VALIDATION_REQUIRED: verify your account at ${validUrl}`), validUrl)
  assert.equal(
    extractVerificationUrl('403 VALIDATION_REQUIRED: https://evil.example/signin?continue=https://developers.google.com/gemini-code-assist/auth/auth_success_gemini'),
    undefined,
  )

  const provider = new AntigravityProvider({
    resolveCliPath: () => '/usr/local/bin/agy',
    runCli: async () => {
      throw new AgyCliError('verification-required', 'Google 要求验证账号', validUrl)
    },
    readCache: () => null,
  })
  const { card } = await provider.fetchCard(baseConfig())
  assert.equal(card.status, 'error')
  assert.ok(card.error.includes(validUrl))
})

test('antigravity (cache): parses agy-powertools quota-samples.json with latest cycle & Argon/3p', async () => {
  const now = 1796180000000
  const samples = [
    { id: 'user@example.com::gemini-weekly', resetTimeMs: 1795872300000, active: true, lastAt: 1795417517896 },
    {
      id: 'user@example.com::gemini-weekly',
      resetTimeMs: 1796286332000,
      active: true,
      lastAt: 1796179700000,
      checkpoints: [{ atMs: 1796179600000, fraction: 0.6 }],
      pendingCheckpoint: { atMs: 1796179700000, fraction: 0.55 },
    },
    {
      id: 'user@example.com::3p-weekly',
      resetTimeMs: 1796196482000,
      active: true,
      lastAt: 1796179797185,
      checkpoints: [{ atMs: 1796179797185, fraction: 0.25 }],
    },
    {
      id: 'user@example.com::gemini-argon-wtu-weekly',
      resetTimeMs: 1796300000000,
      active: true,
      lastAt: 1796179790000,
      checkpoints: [{ atMs: 1796179790000, fraction: 0.87 }],
    },
  ]

  const parsed = parseAgyPowertoolsCache(samples, { now, cachePath: '/tmp/quota-samples.json' })
  assert.ok(parsed)
  assert.equal(parsed.accountEmail, 'user@example.com')
  assert.equal(parsed.stale, false)

  const provider = new AntigravityProvider({
    readCache: () => parsed,
  })
  const { card } = await provider.fetchCard(baseConfig({ antigravity: { source: 'cache' } }))
  assert.equal(card.status, 'ok')
  assert.equal(card.account, 'user@example.com')
  assert.equal(card.sourceProvenance.method, 'local-cache')
  assert.equal(card.sourceProvenance.host, 'agy-powertools')
  assert.equal(card.sourceProvenance.partial, true)
  const wins = windowsOf(card)
  assert.equal(wins.find((w) => w.id === 'gemini-weekly')?.remainingPercent, 55)
  assert.equal(wins.find((w) => w.id === '3p-weekly')?.remainingPercent, 25)
  assert.equal(wins.find((w) => w.id === 'gemini-argon-wtu-weekly')?.remainingPercent, 87)
})

test('antigravity (auto): falls back to local cache on CLI failure, respects cli-only & abort', async () => {
  const cached = {
    groups: [
      {
        id: 'antigravity-pool-gemini',
        title: 'Gemini Models',
        poolType: 'gemini',
        windows: [{ id: 'gemini-5h', label: '5-Hour Limit', quotaKind: 'usage', status: 'active', remainingPercent: 80, usedPercent: 20 }],
      },
    ],
    accountEmail: 'fallback@example.com',
    updatedAtMs: Date.now(),
    stale: false,
    cachePath: '/tmp/quota-samples.json',
  }

  let cacheReads = 0
  const provider = new AntigravityProvider({
    resolveCliPath: () => '/usr/local/bin/agy',
    runCli: async () => {
      throw new AgyCliError('not-logged-in', '未登录')
    },
    readCache: () => {
      cacheReads += 1
      return cached
    },
  })

  const autoRes = await provider.fetchCard(baseConfig({ antigravity: { source: 'auto' } }))
  assert.equal(autoRes.card.status, 'ok')
  assert.equal(autoRes.card.sourceProvenance.method, 'local-cache')
  assert.equal(cacheReads, 1)

  const cliOnlyRes = await provider.fetchCard(baseConfig({ antigravity: { source: 'cli' } }))
  assert.equal(cliOnlyRes.card.status, 'error')
  assert.equal(cacheReads, 1, 'source: cli must not fall back to cache')

  const aborted = new AbortController()
  aborted.abort()
  const abortedRes = await provider.fetchCard(baseConfig({ antigravity: { source: 'auto' } }), undefined, aborted.signal)
  assert.equal(abortedRes.card.status, 'error')
  assert.equal(cacheReads, 1, 'aborted call must not fall back to cache')
})

test('antigravity: buildAgyCliEnv sets multi-account isolation and respects proxyMode', () => {
  const isolated = buildAgyCliEnv({
    parentEnv: { PATH: '/usr/bin', HTTPS_PROXY: 'http://127.0.0.1:7897' },
    platform: 'darwin',
    homeDir: '/tmp/agy-acc-2',
    proxyMode: 'direct',
  })
  assert.equal(isolated.HOME, '/tmp/agy-acc-2')
  assert.equal(isolated.GEMINI_CLI_HOME, '/tmp/agy-acc-2/.gemini')
  assert.equal(isolated.ANTIGRAVITY_GEMINI_DIR, '/tmp/agy-acc-2/.gemini')
  assert.equal(isolated.ANTIGRAVITY_APP_DATA_DIR, '/tmp/agy-acc-2/.gemini/antigravity-cli')
  assert.equal(isolated.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, '1')
  assert.equal(isolated.HTTPS_PROXY, undefined, 'proxyMode: direct must strip ambient proxy vars')

  const proxied = buildAgyCliEnv({
    parentEnv: { PATH: '/usr/bin', NO_PROXY: 'corp.internal' },
    platform: 'darwin',
    httpProxy: 'http://127.0.0.1:8080',
    proxyMode: 'proxy-required',
  })
  assert.equal(proxied.HTTPS_PROXY, 'http://127.0.0.1:8080')
  assert.match(proxied.NO_PROXY, /corp\.internal/)
  assert.match(proxied.NO_PROXY, /127\.0\.0\.1/)
})

test('antigravity: static ToS §6(a) compliance guard (no cloudcode-pa / hub UA / OAuth secrets)', () => {
  const files = [
    'src/providers/antigravity.ts',
    'src/providers/antigravity-cli.ts',
    'src/core/oauth.ts',
  ]
  const forbidden = [
    'cloudcode-pa',
    'retrieveUserQuotaSummary',
    'fetchAvailableModels',
    'buildHubUserAgent',
    'oauth2.googleapis.com/token',
    '1071006060591',
    'GOCSPX',
  ]
  for (const rel of files) {
    const content = readFileSync(join(REPO_ROOT, rel), 'utf8')
    for (const token of forbidden) {
      assert.equal(content.includes(token), false, `${rel} must not contain "${token}"`)
    }
  }
})

test('antigravity: cleared accountConfig cliPath/homeDir do not fall back to saved config paths', async () => {
  const seen = []
  const provider = new AntigravityProvider({
    resolveCliPath: ({ explicitPath } = {}) => {
      seen.push({ phase: 'resolve', explicitPath })
      return explicitPath ?? '/auto/bin/agy'
    },
    runCli: async (opts) => {
      seen.push({ phase: 'run', cliPath: opts.cliPath, homeDir: opts.homeDir })
      return {
        usage: parseAgyUsageOutput({
          status: 'SUCCESS',
          command: {
            name: 'usage',
            data: {
              groups: [{ name: 'Gemini Models', buckets: [{ id: 'gemini-5h', window: '5h', remaining_fraction: 0.9 }] }],
            },
          },
        }),
        raw: {},
      }
    },
  })

  const cfg = baseConfig({
    antigravity: {
      enabled: true,
      source: 'cli',
      cliPath: '/saved/bin/agy',
      homeDir: '/saved/home',
    },
  })

  // Explicit empty strings (drawer inputs cleared before saving) must override saved paths.
  const clearedRes = await provider.testConnection(cfg, {
    id: 'antigravity',
    provider: 'antigravity',
    source: 'cli',
    cliPath: '',
    homeDir: '',
  })
  assert.equal(clearedRes.ok, true)
  assert.deepEqual(seen, [
    { phase: 'resolve', explicitPath: undefined },
    { phase: 'run', cliPath: '/auto/bin/agy', homeDir: undefined },
  ])

  seen.length = 0
  // Omitted fields on accountConfig inherit from config.antigravity.
  const inherited = await provider.fetchCard(cfg, {
    id: 'antigravity',
    provider: 'antigravity',
    source: 'cli',
  })
  assert.equal(inherited.card.status, 'ok')
  assert.deepEqual(seen, [
    { phase: 'resolve', explicitPath: '/saved/bin/agy' },
    { phase: 'run', cliPath: '/saved/bin/agy', homeDir: '/saved/home' },
  ])
})

test('antigravity: tilde expansion, Linux keyring env gating, and AGY_CLI_BIN diagnostic', async () => {
  assert.equal(expandHomePath('~', '/Users/alice', 'darwin'), '/Users/alice')
  assert.equal(expandHomePath('~/.local/bin/agy', '/Users/alice', 'darwin'), '/Users/alice/.local/bin/agy')
  assert.equal(expandHomePath('~\\agy.exe', 'C:\\Users\\alice', 'win32'), 'C:\\Users\\alice\\agy.exe')
  assert.equal(expandHomePath('/usr/local/bin/agy', '/Users/alice', 'darwin'), '/usr/local/bin/agy')
  assert.equal(expandHomePath('   ', '/Users/alice', 'darwin'), undefined)

  assert.deepEqual(
    agyCliCandidates({}, '/Users/alice', '~/.local/bin/agy', 'darwin'),
    ['/Users/alice/.local/bin/agy'],
  )
  assert.equal(
    defaultAgyCachePath('~/agy-home'),
    join(expandHomePath('~/agy-home'), '.gemini', 'antigravity', 'plugin_data', 'agy-powertools', 'quota-samples.json'),
  )

  const defaultSessionEnv = buildAgyCliEnv({
    parentEnv: {
      PATH: '/usr/bin',
      HOME: '/home/bob',
      DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus',
      XDG_RUNTIME_DIR: '/run/user/1000',
    },
    platform: 'linux',
  })
  assert.equal(defaultSessionEnv.DBUS_SESSION_BUS_ADDRESS, 'unix:path=/run/user/1000/bus')
  assert.equal(defaultSessionEnv.XDG_RUNTIME_DIR, '/run/user/1000')

  const tildeIsolatedEnv = buildAgyCliEnv({
    parentEnv: {
      PATH: '/usr/bin',
      HOME: '/home/bob',
      DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus',
      XDG_RUNTIME_DIR: '/run/user/1000',
    },
    platform: 'linux',
    homeDir: '~/agy-acc-2',
  })
  assert.equal(tildeIsolatedEnv.HOME, '/home/bob/agy-acc-2')
  assert.equal(tildeIsolatedEnv.DBUS_SESSION_BUS_ADDRESS, undefined, 'isolated account must not inherit host keyring')
  assert.equal(tildeIsolatedEnv.XDG_RUNTIME_DIR, undefined)

  const prevBin = process.env.AGY_CLI_BIN
  process.env.AGY_CLI_BIN = '/nonexistent/custom-agy-bin'
  try {
    const provider = new AntigravityProvider({
      resolveCliPath: () => undefined,
      readCache: () => null,
    })
    const { card } = await provider.fetchCard(baseConfig({ antigravity: { enabled: true, source: 'cli' } }))
    assert.equal(card.status, 'error')
    assert.match(card.error, /AGY_CLI_BIN/)
    assert.match(card.error, /\/nonexistent\/custom-agy-bin/)
  } finally {
    if (prevBin === undefined) delete process.env.AGY_CLI_BIN
    else process.env.AGY_CLI_BIN = prevBin
  }
})

// ---------------------------------------------------------------------------
// custom_api
// ---------------------------------------------------------------------------

const CUSTOM_BASE = 'http://127.0.0.1:8787'
const customAccount = (extra = {}) => ({ id: 'relay-1', provider: 'custom_api', apiKey: 'relay-key', baseUrl: CUSTOM_BASE, ...extra })

test('custom_api: billing ratio uses the granted total as denominator', async () => {
  const controller = new AbortController()
  const { card, calls } = await withFetch(
    [
      { match: '/v1/models', body: { data: [] } },
      { match: '/v1/dashboard/billing/subscription', body: { hard_limit_usd: 100, total_usage: 25 } },
      { match: '/api/user/self', status: 404, body: '{}' },
    ],
    async (calls) => {
      const res = await new CustomApiProvider().fetchCard(baseConfig(), customAccount(), controller.signal)
      return { card: res.card, calls }
    },
  )

  const win = windowsOf(card)[0]
  assert.equal(win.quotaKind, 'usage')
  assert.equal(win.usedPercent, 25)
  assert.equal(win.remainingPercent, 75)
  assert.equal(card.balance.total, 100)
  assert.equal(card.balance.remaining, 75)
  assert.equal(card.status, 'ok')
  assertSignalsWired(calls, controller)
})

test('custom_api: OneAPI data.quota is remaining; used_quota reconstructs the total', async () => {
  const card = await withFetch(
    [
      { match: '/v1/models', body: { data: [] } },
      { match: '/v1/dashboard/billing/subscription', status: 404, body: '{}' },
      { match: '/api/user/self', body: { data: { quota: 250000, used_quota: 250000 } } },
    ],
    async () => {
      const res = await new CustomApiProvider().fetchCard(baseConfig(), customAccount())
      return res.card
    },
  )

  const win = windowsOf(card)[0]
  assert.equal(win.quotaKind, 'usage')
  assert.equal(win.usedPercent, 50)
  assert.equal(win.remainingPercent, 50)
  assert.equal(card.balance.total, 1)
  assert.equal(card.balance.remaining, 0.5)
})

test('custom_api: zero balance is 0%, never a fallback to 100%', async () => {
  const card = await withFetch(
    [
      { match: '/v1/models', body: { data: [] } },
      { match: '/v1/dashboard/billing/subscription', status: 404, body: '{}' },
      { match: '/api/user/self', body: { data: { quota: 0, used_quota: 500000 } } },
    ],
    async () => {
      const res = await new CustomApiProvider().fetchCard(baseConfig(), customAccount())
      return res.card
    },
  )

  const win = windowsOf(card)[0]
  assert.equal(win.quotaKind, 'usage')
  assert.equal(win.remainingPercent, 0)
  assert.equal(win.usedPercent, 100)
  assert.equal(win.status, 'exhausted')
  assert.equal(card.status, 'warn')
  assert.equal(card.balance.remaining, 0)
})

test('custom_api: remaining amount without a total is balance-only (no percentage)', async () => {
  const card = await withFetch(
    [
      { match: '/v1/models', body: { data: [] } },
      { match: '/v1/dashboard/billing/subscription', status: 404, body: '{}' },
      { match: '/api/user/self', body: { data: { quota: 100000 } } },
    ],
    async () => {
      const res = await new CustomApiProvider().fetchCard(baseConfig(), customAccount())
      return res.card
    },
  )

  const win = windowsOf(card)[0]
  assert.equal(win.quotaKind, 'balance')
  assert.equal(win.amountText, '$0.20')
  assertNoPercent(win, 'custom_api balance-only')
  assert.equal(card.balance.remaining, 0.2)
  assert.equal(card.balance.total, undefined)
})

test('custom_api: no billing endpoint yields liveness, never 0/100%', async () => {
  const card = await withFetch(
    [
      { match: '/v1/models', body: { data: [] } },
      { match: '/v1/dashboard/billing/subscription', status: 404, body: '{}' },
      { match: '/api/user/self', status: 404, body: '{}' },
    ],
    async () => {
      const res = await new CustomApiProvider().fetchCard(baseConfig(), customAccount())
      return res.card
    },
  )

  const win = windowsOf(card)[0]
  assert.equal(win.quotaKind, 'liveness')
  assertNoPercent(win, 'custom_api liveness')
  assert.match(win.subtitle, /未提供额度/)
  assert.equal(card.status, 'ok')
})

test('custom_api: unsafe base URL is rejected before any request', async () => {
  const { card, calls } = await withFetch([], async (calls) => {
    const res = await new CustomApiProvider().fetchCard(
      baseConfig(),
      customAccount({ baseUrl: 'http://169.254.169.254' }),
    )
    return { card: res.card, calls }
  })

  assert.equal(calls.length, 0, 'no outbound request for a blocked URL')
  assert.equal(card.status, 'error')
  assert.match(card.error, /安全策略/)
})

test('custom_api: 401 on /v1/models yields an error card', async () => {
  const card = await withFetch(
    [
      { match: '/v1/models', status: 401, body: '{"error":"bad key"}' },
      { match: '/v1/dashboard/billing/subscription', status: 401, body: '{}' },
      { match: '/api/user/self', status: 401, body: '{}' },
    ],
    async () => {
      const res = await new CustomApiProvider().fetchCard(baseConfig(), customAccount())
      return res.card
    },
  )
  assert.equal(card.status, 'error')
  assert.match(card.error, /401/)
})

// ---------------------------------------------------------------------------
// openai_billing
// ---------------------------------------------------------------------------

const OPENAI_BASE = 'http://127.0.0.1:8788'
const openaiAccount = (extra = {}) => ({ id: 'oai-1', provider: 'openai_billing', apiKey: 'sk-test', baseUrl: OPENAI_BASE, ...extra })

test('openai_billing: organization costs produce a real usage ratio', async () => {
  const controller = new AbortController()
  const { card, calls } = await withFetch(
    [
      { match: '/v1/models', body: { data: [] } },
      { match: '/v1/dashboard/billing/subscription', body: { hard_limit_usd: 100 } },
      { match: '/v1/organization/costs', body: { data: [{ results: [{ amount: { value: 25, currency: 'usd' } }] }] } },
      { match: '/v1/dashboard/billing/usage', body: { total_usage: 2500 } },
    ],
    async (calls) => {
      const res = await new OpenAIBillingProvider().fetchCard(baseConfig(), openaiAccount(), controller.signal)
      return { card: res.card, calls }
    },
  )

  const win = windowsOf(card)[0]
  assert.equal(win.quotaKind, 'usage')
  assert.equal(win.usedPercent, 25)
  assert.equal(win.remainingPercent, 75)
  assert.equal(card.balance.total, 100)
  assert.equal(card.balance.remaining, 75)
  assert.equal(card.sourceProvenance.partial, false)
  assertSignalsWired(calls, controller)
})

test('openai_billing: dashboard usage (cents) is used when organization costs fail', async () => {
  const card = await withFetch(
    [
      { match: '/v1/models', body: { data: [] } },
      { match: '/v1/dashboard/billing/subscription', body: { hard_limit_usd: 100 } },
      { match: '/v1/organization/costs', status: 404, body: '{}' },
      { match: '/v1/dashboard/billing/usage', body: { total_usage: 1234 } },
    ],
    async () => {
      const res = await new OpenAIBillingProvider().fetchCard(baseConfig(), openaiAccount())
      return res.card
    },
  )

  const win = windowsOf(card)[0]
  assert.equal(win.quotaKind, 'usage')
  assert.equal(win.usedPercent, 12)
  assert.equal(win.remainingPercent, 88)
  assert.equal(card.balance.used, 12.34)
  assert.equal(card.balance.remaining, 87.66)
  assert.equal(card.sourceProvenance.partial, false)
})

test('openai_billing: unreadable usage is unknown; remaining must not equal hardLimit', async () => {
  const card = await withFetch(
    [
      { match: '/v1/models', body: { data: [] } },
      { match: '/v1/dashboard/billing/subscription', body: { hard_limit_usd: 100 } },
      { match: '/v1/organization/costs', status: 403, body: '{"error":"admin key required"}' },
      { match: '/v1/dashboard/billing/usage', status: 403, body: '{"error":"forbidden"}' },
    ],
    async () => {
      const res = await new OpenAIBillingProvider().fetchCard(baseConfig(), openaiAccount())
      return res.card
    },
  )

  const win = windowsOf(card)[0]
  assert.equal(win.quotaKind, 'unknown')
  assertNoPercent(win, 'openai_billing unknown usage')
  assert.equal(win.status, 'unknown')
  assert.match(win.subtitle, /无法获取用量/)
  assert.equal(card.status, 'ok')
  assert.equal(card.balance.total, 100)
  // The old bug reported `remaining === hardLimit` (100) forever.
  assert.notEqual(card.balance.remaining, 100)
  assert.equal(card.balance.remaining, undefined)
  assert.equal(card.sourceProvenance.partial, true)
})

test('openai_billing: 401 on /v1/models yields an error card', async () => {
  const card = await withFetch(
    [
      { match: '/v1/models', status: 401, body: '{"error":"invalid key"}' },
      { match: '/v1/dashboard/billing/subscription', status: 401, body: '{}' },
      { match: '/v1/organization/costs', status: 401, body: '{}' },
      { match: '/v1/dashboard/billing/usage', status: 401, body: '{}' },
    ],
    async () => {
      const res = await new OpenAIBillingProvider().fetchCard(baseConfig(), openaiAccount())
      return res.card
    },
  )
  assert.equal(card.status, 'error')
  assert.deepEqual(card.groups, [])
})

// ---------------------------------------------------------------------------
// opencode_go
// ---------------------------------------------------------------------------

const OPENCODE_BASE = 'http://127.0.0.1:8789'
const opencodeAccount = (extra = {}) => ({ id: 'oc-1', provider: 'opencode_go', apiKey: 'oc-key', baseUrl: OPENCODE_BASE, ...extra })

test('opencode_go: rolling/weekly/monthly windows with second-based reset', async () => {
  const controller = new AbortController()
  const { card, calls } = await withFetch(
    [{
      match: '/zen/go/v1/usage',
      body: {
        usage: {
          rolling: { percent: 30, resetsAt: 1790000000 },
          weekly: { percent: 10, resetsAt: '2027-01-01T00:00:00.000Z' },
          monthly: { percent: 5 },
        },
      },
    }],
    async (calls) => {
      const res = await new OpenCodeGoProvider().fetchCard(baseConfig(), opencodeAccount(), controller.signal)
      return { card: res.card, calls }
    },
  )

  const windows = windowsOf(card)
  const rolling = windows.find((w) => w.id === 'opencode-rolling')
  const weekly = windows.find((w) => w.id === 'opencode-weekly')
  const monthly = windows.find((w) => w.id === 'opencode-monthly')

  assert.equal(rolling.quotaKind, 'usage')
  assert.equal(rolling.usedPercent, 30)
  assert.equal(rolling.remainingPercent, 70)
  assert.equal(rolling.windowKind, 'sliding')
  assert.equal(new Date(rolling.resetAt).getUTCFullYear(), 2026)
  assert.equal(weekly.remainingPercent, 90)
  assert.equal(new Date(weekly.resetAt).toISOString(), '2027-01-01T00:00:00.000Z')
  assert.equal(monthly.remainingPercent, 95)
  assert.equal(monthly.resetAt, undefined)

  assert.equal(card.status, 'ok')
  assert.equal(card.sourceProvenance.partial, false)
  assertSignalsWired(calls, controller)
})

test('opencode_go: missing percent is unknown, never 0%/100%', async () => {
  const card = await withFetch(
    [{ match: '/zen/go/v1/usage', body: { usage: { rolling: { resetsAt: 1790000000 } } } }],
    async () => {
      const res = await new OpenCodeGoProvider().fetchCard(baseConfig(), opencodeAccount())
      return res.card
    },
  )

  const windows = windowsOf(card)
  assert.equal(windows.length, 1)
  assert.equal(windows[0].quotaKind, 'unknown')
  assertNoPercent(windows[0], 'opencode missing percent')
  assert.equal(windows[0].status, 'unknown')
  assert.equal(card.status, 'ok')
  assert.equal(card.sourceProvenance.partial, true)
})

test('opencode_go: 429 yields an error card with a clear message', async () => {
  const card = await withFetch(
    [{ match: '/zen/go/v1/usage', status: 429, body: '{"error":"rate limited"}' }],
    async () => {
      const res = await new OpenCodeGoProvider().fetchCard(baseConfig(), opencodeAccount())
      return res.card
    },
  )
  assert.equal(card.status, 'error')
  assert.deepEqual(card.groups, [])
  assert.match(card.error, /429|限流/)
})
