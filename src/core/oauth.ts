import http from 'node:http'
import net from 'node:net'
import { randomBytes, createHash } from 'node:crypto'
import { fetchWithProxy } from './fetch.ts'

function base64UrlEncode(buffer: Buffer): string {
  return buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function sha256(str: string): Buffer {
  return createHash('sha256').update(str).digest()
}

function escapeHtml(str?: string): string {
  if (!str) return ''
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * Safely find an open and available port on host without throwing or crashing
 */
async function findAvailablePort(preferredPorts: number[], host = '127.0.0.1'): Promise<number> {
  for (const port of preferredPorts) {
    if (port === 0) continue
    const isAvailable = await new Promise<boolean>((resolve) => {
      const probe = net.createServer()
      probe.once('error', () => {
        probe.removeAllListeners()
        resolve(false)
      })
      probe.listen(port, host, () => {
        probe.removeAllListeners()
        probe.close(() => resolve(true))
      })
    })
    if (isAvailable) return port
  }

  // Fallback to dynamic OS port allocation
  return new Promise<number>((resolve, reject) => {
    const probe = net.createServer()
    probe.once('error', (err) => {
      probe.removeAllListeners()
      reject(err)
    })
    probe.listen(0, host, () => {
      const addr = probe.address() as net.AddressInfo
      const port = addr.port
      probe.removeAllListeners()
      probe.close(() => resolve(port))
    })
  })
}

export class OAuthManager {
  private activeCodexServer: http.Server | null = null
  private codexAutoCloseTimer: any = null

  private codexVerifier: string | null = null
  private codexState: string | null = null
  private codexAuthUrl: string | null = null

  public dispose(): void {
    if (this.codexAutoCloseTimer) {
      clearTimeout(this.codexAutoCloseTimer)
      this.codexAutoCloseTimer = null
    }
    if (this.activeCodexServer) {
      try {
        this.activeCodexServer.removeAllListeners()
        this.activeCodexServer.close()
      } catch {}
      this.activeCodexServer = null
      this.codexAuthUrl = null
    }
  }

  // --- CODEX (ChatGPT OAuth) ---
  async startCodexLogin(
    onSuccess: (tokens: { accessToken: string; refreshToken?: string; accountId?: string; expiresAt?: number }) => void,
    proxyUrl?: string,
    proxyMode?: any
  ): Promise<{ authUrl: string }> {
    // Single-flight: a second click must not tear down the callback server that is
    // already waiting for the browser redirect.
    if (this.activeCodexServer !== null && this.codexAuthUrl !== null) {
      return { authUrl: this.codexAuthUrl }
    }

    if (this.codexAutoCloseTimer) {
      clearTimeout(this.codexAutoCloseTimer)
      this.codexAutoCloseTimer = null
    }
    if (this.activeCodexServer) {
      try {
        this.activeCodexServer.removeAllListeners()
        this.activeCodexServer.close()
      } catch {}
      this.activeCodexServer = null
    }

    this.codexVerifier = base64UrlEncode(randomBytes(32))
    this.codexState = base64UrlEncode(randomBytes(16))
    const codeChallenge = base64UrlEncode(sha256(this.codexVerifier))

    const clientId = 'app_EMoamEEZ73f0CkXaXp7hrann'
    // The redirect URI must name the port the callback server actually binds.
    // OpenAI's client only accepts its registered loopback callback, so a busy
    // 1455 is reported to the user instead of silently switching to 1456.
    const codexPort = await findAvailablePort([1455], '127.0.0.1')
    if (codexPort !== 1455) {
      throw new Error('Codex 登录需要本机 1455 端口，当前已被其他进程占用。请释放该端口后重试。')
    }
    const redirectUri = `http://localhost:${codexPort}/auth/callback`

    const params = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: 'openid profile email offline_access',
      state: this.codexState,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
    })

    const authUrl = `https://auth.openai.com/oauth/authorize?${params.toString()}`

    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url || '/', `http://localhost:${codexPort}`)
      if (url.pathname === '/auth/callback') {
        const code = url.searchParams.get('code')
        const state = url.searchParams.get('state')

        if (code && state === this.codexState) {
          try {
            const tokenRes = await fetchWithProxy('https://auth.openai.com/oauth/token', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                'Accept': 'application/json',
              },
              body: new URLSearchParams({
                grant_type: 'authorization_code',
                client_id: clientId,
                code,
                redirect_uri: redirectUri,
                code_verifier: this.codexVerifier!,
              }),
            }, proxyUrl, 20000, proxyMode)

            if (!tokenRes.ok) {
              const errBody = await tokenRes.text()
              let errMsg = `Token exchange failed (${tokenRes.status})`
              try {
                const j = JSON.parse(errBody)
                if (j.error?.message) errMsg += `: ${j.error.message}`
              } catch {
                errMsg += `: ${errBody.slice(0, 100)}`
              }
              throw new Error(errMsg)
            }

            const tokenData = await tokenRes.json() as any
            const accessToken = tokenData.access_token
            const refreshToken = tokenData.refresh_token
            const expiresIn = tokenData.expires_in || 3600
            const expiresAt = Date.now() + expiresIn * 1000

            let accountId: string | undefined
            try {
              const payload = JSON.parse(Buffer.from(accessToken.split('.')[1], 'base64').toString('utf8'))
              accountId = payload['https://api.openai.com/auth']?.account_id || payload.account_id
            } catch {}

            onSuccess({ accessToken, refreshToken, accountId, expiresAt })

            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
            res.end('<!DOCTYPE html><html><body style="font-family:sans-serif;padding:40px;text-align:center;"><h2>✅ Codex 授权成功！</h2><p>凭据已自动同步至 DSH 额度监控，您可以关闭此网页并返回 DSH 页面。</p></body></html>')
          } catch (err: any) {
            res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' })
            res.end(`<!DOCTYPE html><html><body style="font-family:sans-serif;padding:30px;line-height:1.6;"><h2>❌ 授权换取令牌失败</h2><p style="color:#d32f2f;font-weight:600;">${escapeHtml(err.message)}</p><p style="font-size:13px;color:#666;">原因说明：OpenAI 官方授权接口严格检测 IP 地区。若当前宿主直连被拦截，请在「额度监控 -> 设置」中填写代理地址（如 http://127.0.0.1:7890），或直接粘贴 ~/.codex/auth.json 中的 access_token。</p></body></html>`)
          }
        } else {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' })
          res.end('<h2>❌ 非法请求或 State 校验失败</h2>')
        }

        setTimeout(() => {
          if (this.activeCodexServer) {
            try {
              this.activeCodexServer.removeAllListeners()
              this.activeCodexServer.close()
            } catch {}
            this.activeCodexServer = null
          }
        }, 2000)
      } else {
        res.writeHead(404)
        res.end()
      }
    })

    server.on('error', (err) => {
      console.warn('[dsh-quota] Codex OAuth server error:', err?.message || err)
    })

    this.activeCodexServer = server
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(codexPort, '127.0.0.1', () => resolve())
    })

    // Auto close server after 5 minutes if user abandons
    this.codexAutoCloseTimer = setTimeout(() => {
      if (this.activeCodexServer) {
        try {
          this.activeCodexServer.removeAllListeners()
          this.activeCodexServer.close()
        } catch {}
        this.activeCodexServer = null
      }
    }, 300_000)

    return { authUrl }
  }
}
