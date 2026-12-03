/**
 * Route guard tests: the plugin API is reachable from the local machine, so
 * cross-site pages must not be able to drive it. These tests pin the four rules
 * (custom header, loopback host, same-origin origin, JSON content type).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeQuotaRoutes } from '../src/routes.ts'
import { QuotaManager } from '../src/core/manager.ts'

function fakeManager(overrides = {}) {
  const calls = { getQuotaCards: 0, saveConfig: 0, historyDays: [] }
  const manager = {
    getQuotaCards: async () => {
      calls.getQuotaCards += 1
      return { cards: [], allCards: [], alarms: [], lastUpdated: Date.now() }
    },
    refreshSingleProvider: async (id) =>
      id === 'deepseek' ? { id: 'deepseek', name: 'DeepSeek', provider: 'deepseek', category: 'domestic_llm', status: 'ok', groups: [], lastUpdated: Date.now() } : undefined,
    testConnection: async () => ({ ok: true, provider: 'x', message: 'ok' }),
    testAllConnections: async () => ({}),
    saveConfig: () => {
      calls.saveConfig += 1
    },
    getSafeConfig: () => ({ deepseek: { enabled: true } }),
    getConfig: () => ({ deepseek: { enabled: true } }),
    historyManager: {
      getTrendPoints: (id, days) => {
        calls.historyDays.push(days)
        return []
      },
    },
    ...overrides,
  }
  return { manager, calls }
}

async function startServer(manager) {
  const routes = makeQuotaRoutes(manager)
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    const route = routes.find((row) => row.path === url.pathname)
    if (route === undefined) {
      res.writeHead(404).end()
      return
    }
    Promise.resolve(route.handler(req, res)).catch((error) => {
      if (!res.headersSent) res.writeHead(500)
      res.end(String(error?.message ?? error))
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  return { server, base: `http://127.0.0.1:${port}` }
}

async function withServer(fn) {
  const { manager, calls } = fakeManager()
  const { server, base } = await startServer(manager)
  try {
    await fn({ base, calls, manager })
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
}

test('rejects requests without the X-DSH-Quota header', async () => {
  await withServer(async ({ base }) => {
    const response = await fetch(`${base}/api/dsh-quota/status`)
    assert.equal(response.status, 403)
  })
})

test('accepts a same-origin request that carries the header', async () => {
  await withServer(async ({ base, calls }) => {
    const response = await fetch(`${base}/api/dsh-quota/status`, {
      headers: { 'X-DSH-Quota': '1' },
    })
    assert.equal(response.status, 200)
    assert.equal(calls.getQuotaCards, 1)
  })
})

test('rejects a cross-origin Origin', async () => {
  await withServer(async ({ base }) => {
    const response = await fetch(`${base}/api/dsh-quota/status`, {
      headers: { 'X-DSH-Quota': '1', Origin: 'http://evil.example' },
    })
    assert.equal(response.status, 403)
  })
})

test('rejects a cross-site Sec-Fetch-Site', async () => {
  await withServer(async ({ base }) => {
    const response = await fetch(`${base}/api/dsh-quota/status`, {
      headers: { 'X-DSH-Quota': '1', 'Sec-Fetch-Site': 'cross-site' },
    })
    assert.equal(response.status, 403)
  })
})

test('rejects text/plain writes (no-preflight CSRF shape)', async () => {
  await withServer(async ({ base, calls }) => {
    const response = await fetch(`${base}/api/dsh-quota/config`, {
      method: 'POST',
      headers: { 'X-DSH-Quota': '1', 'Content-Type': 'text/plain' },
      body: JSON.stringify({ httpProxy: 'http://attacker.example:8080' }),
    })
    assert.equal(response.status, 415)
    assert.equal(calls.saveConfig, 0)
  })
})

test('accepts a JSON config write with the header', async () => {
  await withServer(async ({ base, calls }) => {
    const response = await fetch(`${base}/api/dsh-quota/config`, {
      method: 'POST',
      headers: { 'X-DSH-Quota': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ deepseek: { enabled: true } }),
    })
    assert.equal(response.status, 200)
    assert.equal(calls.saveConfig, 1)
  })
})

test('returns 404 for an unknown provider instead of a fake success', async () => {
  await withServer(async ({ base }) => {
    const response = await fetch(`${base}/api/dsh-quota/status?provider=nope`, {
      headers: { 'X-DSH-Quota': '1' },
    })
    assert.equal(response.status, 404)
  })
})

test('clamps the history window to 1..30 days', async () => {
  await withServer(async ({ base, calls }) => {
    for (const days of ['9999', 'abc', '0']) {
      await fetch(`${base}/api/dsh-quota/history?instanceId=codex&days=${days}`, {
        headers: { 'X-DSH-Quota': '1' },
      })
    }
    assert.deepEqual(calls.historyDays, [30, 7, 1])
  })
})

test('rejects non-loopback Host (DNS rebinding shape)', async () => {
  await withServer(async ({ base }) => {
    const url = new URL(base)
    const response = await new Promise((resolve, reject) => {
      const request = http.request(
        {
          host: '127.0.0.1',
          port: url.port,
          path: '/api/dsh-quota/status',
          headers: { 'X-DSH-Quota': '1', Host: 'rebind.evil.example' },
        },
        (res) => resolve(res),
      )
      request.on('error', reject)
      request.end()
    })
    assert.equal(response.statusCode, 403)
  })
})

test('returns 410 for deprecated antigravity OAuth start route', async () => {
  await withServer(async ({ base }) => {
    const response = await fetch(`${base}/api/dsh-quota/auth/antigravity/start`, {
      headers: { 'X-DSH-Quota': '1' },
    })
    assert.equal(response.status, 410)
    const body = await response.json()
    assert.equal(body.ok, false)
    assert.match(body.error, /agy CLI|6\(a\)/)
  })
})

test('HTTP POST /config cleans legacy antigravity OAuth and distinguishes cleared vs omitted paths', async () => {
  const prevHome = process.env.DSH_HOME
  const home = mkdtempSync(join(tmpdir(), 'dsh-quota-routes-'))
  process.env.DSH_HOME = home
  let server
  try {
    writeFileSync(
      join(home, 'quota-config.json'),
      JSON.stringify({
        deepseek: { enabled: true },
        antigravity: {
          enabled: true,
          source: 'auto',
          cliPath: '/custom/agy',
          homeDir: '/custom/home',
          autoDetectLocal: true,
          oauth: { email: 'legacy@example.com' },
        },
      }),
    )
    writeFileSync(
      join(home, 'quota-secrets.json'),
      JSON.stringify({
        version: 1,
        secrets: {
          providers: {
            antigravity: { oauth: { accessToken: 'ya29.legacy', refreshToken: '1//legacy' } },
          },
          accounts: {},
          custom: {},
        },
      }),
    )

    const manager = new QuotaManager()
    const started = await startServer(manager)
    server = started.server
    const { base } = started

    const getBefore = await fetch(`${base}/api/dsh-quota/config`, {
      headers: { 'X-DSH-Quota': '1' },
    })
    assert.equal(getBefore.status, 200)
    const safeBefore = await getBefore.json()
    assert.equal('oauth' in safeBefore.antigravity, false)
    assert.equal('autoDetectLocal' in safeBefore.antigravity, false)
    assert.equal(safeBefore.antigravity.cliPath, '/custom/agy')
    assert.equal(safeBefore.antigravity.homeDir, '/custom/home')

    // Omitting cliPath / homeDir over HTTP preserves them while cleaning legacy oauth/autoDetectLocal.
    const postOmit = await fetch(`${base}/api/dsh-quota/config`, {
      method: 'POST',
      headers: { 'X-DSH-Quota': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        httpProxy: 'http://user:pw123@127.0.0.1:7890',
        deepseek: { enabled: true, baseUrl: 'https://relay.example', apiKey: 'sk-ds' },
        codex: { enabled: true, oauth: { accessToken: 'cx-tok', expiresAt: 10 } },
        antigravity: { enabled: true, source: 'cli' },
      }),
    })
    assert.equal(postOmit.status, 200)
    const omitBody = await postOmit.json()
    assert.equal(omitBody.ok, true)
    assert.equal(omitBody.config.httpProxy, 'http://***:***@127.0.0.1:7890/')
    assert.equal(omitBody.config.deepseek.apiKey, '••••••••')

    const diskConfig1 = JSON.parse(readFileSync(join(home, 'quota-config.json'), 'utf8'))
    const diskSecrets1 = JSON.parse(readFileSync(join(home, 'quota-secrets.json'), 'utf8'))
    assert.equal('oauth' in diskConfig1.antigravity, false)
    assert.equal('autoDetectLocal' in diskConfig1.antigravity, false)
    assert.equal(diskSecrets1.secrets.providers.antigravity, undefined)
    assert.equal(diskConfig1.antigravity.cliPath, '/custom/agy')
    assert.equal(diskConfig1.antigravity.homeDir, '/custom/home')
    assert.equal(diskSecrets1.secrets.proxy, 'http://user:pw123@127.0.0.1:7890')

    // Round-tripping the masked safe config preserves httpProxy credentials, while sending "" / null clears fields.
    const postClear = await fetch(`${base}/api/dsh-quota/config`, {
      method: 'POST',
      headers: { 'X-DSH-Quota': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        httpProxy: omitBody.config.httpProxy,
        deepseek: { enabled: true, baseUrl: '' },
        codex: { enabled: false, oauth: null },
        antigravity: { enabled: true, source: 'auto', cliPath: '', homeDir: null },
      }),
    })
    assert.equal(postClear.status, 200)
    const clearBody = await postClear.json()
    assert.equal(clearBody.ok, true)
    assert.equal('cliPath' in clearBody.config.antigravity, false)
    assert.equal('homeDir' in clearBody.config.antigravity, false)
    assert.equal('baseUrl' in clearBody.config.deepseek, false)
    assert.equal('oauth' in clearBody.config.codex, false)

    const diskSecretsMid = JSON.parse(readFileSync(join(home, 'quota-secrets.json'), 'utf8'))
    assert.equal(diskSecretsMid.secrets.proxy, 'http://user:pw123@127.0.0.1:7890')

    // Explicitly sending httpProxy: "" clears the saved proxy over HTTP.
    const postClearProxy = await fetch(`${base}/api/dsh-quota/config`, {
      method: 'POST',
      headers: { 'X-DSH-Quota': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ httpProxy: '' }),
    })
    assert.equal(postClearProxy.status, 200)
    const clearProxyBody = await postClearProxy.json()
    assert.equal('httpProxy' in clearProxyBody.config, false)

    const getAfter = await fetch(`${base}/api/dsh-quota/config`, {
      headers: { 'X-DSH-Quota': '1' },
    })
    assert.equal(getAfter.status, 200)
    const safeAfter = await getAfter.json()
    assert.equal('cliPath' in safeAfter.antigravity, false)
    assert.equal('homeDir' in safeAfter.antigravity, false)
    assert.equal('httpProxy' in safeAfter, false)

    const diskConfig2 = JSON.parse(readFileSync(join(home, 'quota-config.json'), 'utf8'))
    const diskSecrets2 = JSON.parse(readFileSync(join(home, 'quota-secrets.json'), 'utf8'))
    assert.equal('cliPath' in diskConfig2.antigravity, false)
    assert.equal('homeDir' in diskConfig2.antigravity, false)
    assert.equal(diskSecrets2.secrets.proxy, undefined)
    assert.equal(diskSecrets2.secrets.providers.codex, undefined)
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve))
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
    rmSync(home, { recursive: true, force: true })
  }
})
