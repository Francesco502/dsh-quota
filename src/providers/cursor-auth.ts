import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { platform } from 'node:os'
import { createDecipheriv } from 'node:crypto'

const SAFE_STORAGE_PREFIX = 'cursor-safe-storage:v1:'
const POWERSHELL_COMMANDS = ['powershell.exe', 'pwsh.exe']

export interface CursorLocalAuth {
  accessToken: string
  userId: string
  email?: string
  membershipType?: string
}

interface CachedValue<T> {
  fingerprint: string
  value: T | null
}

const dpapiCache = new Map<string, CachedValue<Buffer>>()
const authFileCache = new Map<string, CachedValue<CursorLocalAuth>>()
const masterKeyCache = new Map<string, CachedValue<Buffer>>()

function fingerprint(path: string): string {
  try {
    const stat = statSync(path)
    return `${stat.size}:${stat.mtimeMs}`
  } catch {
    return 'missing'
  }
}

function decodeBase64Url(value: string): string | undefined {
  try {
    return Buffer.from(value.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')
  } catch {
    return undefined
  }
}

function userIdFromJwt(token: string): string | undefined {
  const payload = token.split('.')[1]
  if (!payload) return undefined
  try {
    const parsed = JSON.parse(decodeBase64Url(payload) || '') as { sub?: unknown }
    return typeof parsed.sub === 'string' && parsed.sub.trim() !== '' ? parsed.sub.trim() : undefined
  } catch {
    return undefined
  }
}

/** Decode a Windows DPAPI blob through the platform's built-in PowerShell API. */
function decryptDpapiBase64(encoded: string): Buffer | undefined {
  if (platform() !== 'win32' || encoded.trim() === '') return undefined
  const script = [
    'Add-Type -AssemblyName System.Security',
    `$bytes=[Convert]::FromBase64String('${encoded}')`,
    '$plain=[System.Security.Cryptography.ProtectedData]::Unprotect($bytes,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '[Console]::Write([Convert]::ToBase64String($plain))',
  ].join('\n')
  const encodedCommand = Buffer.from(script, 'utf16le').toString('base64')

  for (const command of POWERSHELL_COMMANDS) {
    try {
      const result = spawnSync(command, [
        '-NoProfile',
        '-NonInteractive',
        '-EncodedCommand',
        encodedCommand,
      ], { encoding: 'utf8', maxBuffer: 2 * 1024 * 1024 })
      if (result.status !== 0 || result.error || result.stdout.trim() === '') continue
      return Buffer.from(result.stdout.trim(), 'base64')
    } catch {}
  }
  return undefined
}

function readDpapiFile(path: string): Buffer | undefined {
  const key = path
  const currentFingerprint = fingerprint(path)
  const cached = dpapiCache.get(key)
  if (cached?.fingerprint === currentFingerprint) return cached.value || undefined

  let value: Buffer | undefined
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as { dpapi?: unknown }
    if (typeof parsed.dpapi === 'string') value = decryptDpapiBase64(parsed.dpapi)
  } catch {}
  dpapiCache.set(key, { fingerprint: currentFingerprint, value: value || null })
  return value
}

function readCursorAuthFile(path: string): CursorLocalAuth | undefined {
  const currentFingerprint = fingerprint(path)
  const cached = authFileCache.get(path)
  if (cached?.fingerprint === currentFingerprint) return cached.value || undefined

  let value: CursorLocalAuth | undefined
  const plaintext = readDpapiFile(path)
  if (plaintext) {
    try {
      const parsed = JSON.parse(plaintext.toString('utf8')) as { accessToken?: unknown; refreshToken?: unknown }
      const accessToken = typeof parsed.accessToken === 'string' ? parsed.accessToken.trim() : ''
      const userId = userIdFromJwt(accessToken)
      if (accessToken && userId) value = { accessToken, userId }
    } catch {}
  }
  authFileCache.set(path, { fingerprint: currentFingerprint, value: value || null })
  return value
}

function readWindowsMasterKey(path: string): Buffer | undefined {
  const currentFingerprint = fingerprint(path)
  const cached = masterKeyCache.get(path)
  if (cached?.fingerprint === currentFingerprint) return cached.value || undefined

  let value: Buffer | undefined
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as { os_crypt?: { encrypted_key?: unknown } }
    const encryptedKey = parsed.os_crypt?.encrypted_key
    if (typeof encryptedKey === 'string') {
      const wrapped = Buffer.from(encryptedKey, 'base64')
      const dpapiPayload = wrapped.subarray(wrapped.subarray(0, 5).toString('ascii') === 'DPAPI' ? 5 : 0)
      value = decryptDpapiBase64(dpapiPayload.toString('base64'))
    }
  } catch {}
  masterKeyCache.set(path, { fingerprint: currentFingerprint, value: value || null })
  return value
}

/**
 * Decode Cursor's Electron Safe Storage envelope. The envelope uses Chromium's
 * AES-256-GCM layout: version (3 bytes), nonce (12 bytes), ciphertext and tag.
 */
export function decodeCursorSafeStorage(value: string, masterKey?: Buffer): string | undefined {
  if (!value.startsWith(SAFE_STORAGE_PREFIX)) return value
  if (!masterKey) return undefined
  try {
    const payload = Buffer.from(value.slice(SAFE_STORAGE_PREFIX.length), 'base64')
    if (payload.length < 3 + 12 + 16) return undefined
    const nonce = payload.subarray(3, 15)
    const ciphertext = payload.subarray(15, -16)
    const tag = payload.subarray(-16)
    const decipher = createDecipheriv('aes-256-gcm', masterKey, nonce)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
  } catch {
    return undefined
  }
}

function localAuthFromRows(
  rows: Array<{ key: string; value: string }>,
  localStatePath: string,
): CursorLocalAuth | undefined {
  const masterKey = readWindowsMasterKey(localStatePath)
  const values = new Map<string, string>()
  for (const row of rows) {
    const decoded = decodeCursorSafeStorage(row.value, masterKey)
    if (decoded !== undefined) values.set(row.key, decoded)
  }
  const accessToken = values.get('cursorAuth/accessToken')?.trim()
  const userId = values.get('cursorAuth/stripeMembershipAuthId')?.trim() || (accessToken ? userIdFromJwt(accessToken) : undefined)
  if (!accessToken || !userId) return undefined
  return {
    accessToken,
    userId,
    email: values.get('cursorAuth/cachedEmail'),
    membershipType: values.get('cursorAuth/stripeMembershipType'),
  }
}

export function readCursorLocalAuth(
  authPaths: string[],
  statePath: string,
  localStatePath: string,
  rows: Array<{ key: string; value: string }>,
): CursorLocalAuth | undefined {
  if (rows.length > 0 && existsSync(statePath)) {
    const auth = localAuthFromRows(rows, localStatePath)
    if (auth) return auth
  }
  for (const path of authPaths) {
    if (existsSync(path)) {
      const auth = readCursorAuthFile(path)
      if (auth) return auth
    }
  }
  if (existsSync(statePath) && rows.length > 0) return localAuthFromRows(rows, localStatePath)
  return undefined
}

