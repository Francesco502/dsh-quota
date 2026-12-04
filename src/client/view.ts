import type { QuotaController } from './controller.ts'
import type { AuthCardItem, QuotaConfig, MetricWindow, ProviderCategory, QuotaSparklinePoint, AccountConfigItem, CustomCompatibleEndpoint } from './api.ts'
import {
  makeHudMetricKey,
  isQuantified,
  windowQuotaKind,
  getRefreshIntervalSeconds,
  getProviderRefreshIntervalSeconds,
} from './api.ts'
import { PLUGIN_VERSION } from '../core/types.ts'

interface ProviderMeta {
  id: string
  name: string
  category: ProviderCategory
  keyLabel?: string
  keyPlaceholder?: string
  defaultBaseUrl?: string
  hasBaseUrl?: boolean
  isOauth?: boolean
  oauthProvider?: 'codex'
  hasLocalDetect?: boolean
  localDetectLabel?: string
  hasGroupId?: boolean
}

const PROVIDER_METAS: Record<string, ProviderMeta> = {
  deepseek: {
    id: 'deepseek',
    name: 'DeepSeek',
    category: 'domestic_llm',
    keyLabel: 'API Key',
    keyPlaceholder: 'sk-...',
    defaultBaseUrl: 'https://api.deepseek.com',
    hasBaseUrl: true,
  },
  cursor: {
    id: 'cursor',
    name: 'Cursor',
    category: 'ide',
    keyLabel: 'Session Token (可选)',
    keyPlaceholder: 'WorkosCursorSessionToken (从浏览器 Cookie 复制)',
    hasLocalDetect: true,
    localDetectLabel: '自动探测本地 state.vscdb (推荐)',
  },
  antigravity: {
    id: 'antigravity',
    name: 'Google Antigravity',
    category: 'official_cloud',
  },
  codex: {
    id: 'codex',
    name: 'Codex (ChatGPT)',
    category: 'official_cloud',
    isOauth: true,
    oauthProvider: 'codex',
    keyLabel: 'Access Token (可选手动填入)',
    keyPlaceholder: 'access_token',
    hasLocalDetect: true,
    localDetectLabel: '自动探测本地 ~/.codex/auth.json',
  },
  github_copilot: {
    id: 'github_copilot',
    name: 'GitHub Copilot',
    category: 'ide',
    keyLabel: 'GitHub Token (可选)',
    keyPlaceholder: 'gho_... / ghp_...',
    hasLocalDetect: true,
    localDetectLabel: '自动探测本地 VS Code Copilot 登录态',
  },
  openai_billing: {
    id: 'openai_billing',
    name: 'OpenAI Platform',
    category: 'official_cloud',
    keyLabel: 'API Key',
    keyPlaceholder: 'sk-...',
    defaultBaseUrl: 'https://api.openai.com',
    hasBaseUrl: true,
  },
  claude: {
    id: 'claude',
    name: 'Anthropic Claude',
    category: 'official_cloud',
    keyLabel: 'API Key',
    keyPlaceholder: 'sk-ant-...',
    defaultBaseUrl: 'https://api.anthropic.com',
    hasBaseUrl: true,
  },
  kimi: {
    id: 'kimi',
    name: 'Moonshot Kimi',
    category: 'domestic_llm',
    keyLabel: 'API Key',
    keyPlaceholder: 'sk-...',
    defaultBaseUrl: 'https://api.moonshot.cn',
    hasBaseUrl: true,
  },
  glm: {
    id: 'glm',
    name: '智谱清言 (GLM)',
    category: 'domestic_llm',
    keyLabel: 'API Key',
    keyPlaceholder: 'id.secret',
    defaultBaseUrl: 'https://open.bigmodel.cn',
    hasBaseUrl: true,
  },
  minimax: {
    id: 'minimax',
    name: 'MiniMax (海螺)',
    category: 'domestic_llm',
    keyLabel: 'API Key',
    keyPlaceholder: 'API Key',
    defaultBaseUrl: 'https://api.minimax.chat',
    hasBaseUrl: true,
    hasGroupId: true,
  },
  qwen: {
    id: 'qwen',
    name: '阿里通义千问',
    category: 'domestic_llm',
    keyLabel: 'API Key',
    keyPlaceholder: 'sk-...',
    defaultBaseUrl: 'https://dashscope.aliyuncs.com',
    hasBaseUrl: true,
  },
  volcengine: {
    id: 'volcengine',
    name: '火山方舟 (豆包)',
    category: 'domestic_llm',
    keyLabel: 'API Key',
    keyPlaceholder: 'ark api key',
    defaultBaseUrl: 'https://ark.cn-beijing.volces.com',
    hasBaseUrl: true,
  },
  siliconflow: {
    id: 'siliconflow',
    name: '硅基流动 (SiliconFlow)',
    category: 'domestic_llm',
    keyLabel: 'API Key',
    keyPlaceholder: 'sk-...',
    defaultBaseUrl: 'https://api.siliconflow.cn',
    hasBaseUrl: true,
  },
  openrouter: {
    id: 'openrouter',
    name: 'OpenRouter',
    category: 'official_cloud',
    keyLabel: 'API Key',
    keyPlaceholder: 'sk-or-v1-...',
    defaultBaseUrl: 'https://openrouter.ai/api',
    hasBaseUrl: true,
  },
  opencode_go: {
    id: 'opencode_go',
    name: 'OpenCode Go',
    category: 'official_cloud',
    keyLabel: 'API Key',
    keyPlaceholder: 'sk-...',
    defaultBaseUrl: 'https://opencode.cc',
    hasBaseUrl: true,
  },
}

const REFRESH_INTERVAL_OPTIONS = [
  { value: '', label: '跟随全局' },
  { value: '10', label: '每 10 秒' },
  { value: '30', label: '每 30 秒' },
  { value: '60', label: '每 1 分钟' },
  { value: '120', label: '每 2 分钟' },
  { value: '300', label: '每 5 分钟' },
  { value: '600', label: '每 10 分钟' },
  { value: '0', label: '关闭自动刷新' },
]

function refreshOverrideValue(cfg: QuotaConfig, id: string): string {
  const overrides = cfg.providerRefreshIntervals
  if (!overrides || !Object.prototype.hasOwnProperty.call(overrides, id)) return ''
  return String(overrides[id] <= 0 ? 0 : overrides[id])
}

function refreshScheduleOptions(cfg: QuotaConfig, id: string): string {
  const selected = refreshOverrideValue(cfg, id)
  const options = selected !== '' && !REFRESH_INTERVAL_OPTIONS.some(option => option.value === selected)
    ? [{ value: selected, label: `每 ${selected} 秒` }, ...REFRESH_INTERVAL_OPTIONS]
    : REFRESH_INTERVAL_OPTIONS
  return options.map(option =>
    `<option value="${option.value}" ${option.value === selected ? 'selected' : ''}>${option.label}</option>`,
  ).join('')
}

export interface HeaderRefreshStatus {
  mode: 'manual' | 'mixed' | 'interval'
  /** Shortest positive interval for mixed schedules, otherwise the active interval. */
  seconds?: number
}

/** Summarize the effective background schedules of the currently enabled services. */
export function getHeaderRefreshStatus(
  config: QuotaConfig | undefined,
  cards: AuthCardItem[],
): HeaderRefreshStatus {
  const enabledProviders = Array.isArray(config?.enabledProviders)
    ? new Set(config.enabledProviders)
    : null
  const overrides = config?.providerRefreshIntervals
  const intervals = new Set<number>()

  for (const card of cards) {
    if (card.status === 'disabled') continue
    if (enabledProviders !== null && !enabledProviders.has(card.id) && !enabledProviders.has(card.provider)) {
      continue
    }
    const intervalKey = overrides && Object.prototype.hasOwnProperty.call(overrides, card.id)
      ? card.id
      : card.provider
    intervals.add(getProviderRefreshIntervalSeconds(config, intervalKey))
  }

  if (intervals.size === 0) {
    if (enabledProviders !== null && enabledProviders.size === 0) return { mode: 'manual', seconds: 0 }
    intervals.add(getRefreshIntervalSeconds(config))
  }

  const values = Array.from(intervals)
  if (values.length === 1) {
    const seconds = values[0] ?? 0
    return seconds <= 0 ? { mode: 'manual', seconds: 0 } : { mode: 'interval', seconds }
  }

  const positive = values.filter(seconds => seconds > 0)
  return {
    mode: 'mixed',
    seconds: positive.length > 0 ? Math.min(...positive) : 0,
  }
}

const CATEGORY_NAMES: Record<ProviderCategory | 'all', string> = {
  all: '全部服务',
  domestic_llm: '国内大模型',
  ide: 'IDE 编程助手',
  official_cloud: '海外官方',
  custom_api: '自定义中转',
}

/** Escape a value before it is interpolated into markup or an attribute. */
function esc(value: unknown): string {
  if (value === undefined || value === null) return ''
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** Human relative time in Chinese, used for the header freshness line. */
export function formatRelativeTime(timestamp: number, now: number = Date.now()): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return ''
  const diffMs = now - timestamp
  if (diffMs < 45 * 1000) return '刚刚'
  if (diffMs < 60 * 60 * 1000) return `${Math.max(1, Math.round(diffMs / 60000))} 分钟前`
  if (diffMs < 24 * 60 * 60 * 1000) return `${Math.max(1, Math.round(diffMs / 3600000))} 小时前`
  return `${Math.max(1, Math.round(diffMs / 86400000))} 天前`
}

/** One chip describing where the numbers came from (official / local / estimate). */
function renderProvenanceBadge(card: AuthCardItem): string {
  const provenance = card.sourceProvenance
  if (!provenance) return ''
  const labels: Record<string, string> = {
    'official-cli': 'CLI',
    'local-cache': '本地缓存',
    'official-summary': '官方',
    'model-fallback': '模型',
    'local-state': '本地',
    'oauth-api': 'OAuth',
    'user-balance': '余额',
  }
  const label = labels[provenance.method ?? ''] ?? '估算'
  const parts = [label]
  if (provenance.host) parts.push(provenance.host)
  if (provenance.endpoint) parts.push(provenance.endpoint)
  if (provenance.timestamp) parts.push(new Date(provenance.timestamp).toLocaleString())
  if (provenance.partial) parts.push('部分数据')
  return `<span class="quota-provenance" title="${esc(parts.join(' · '))}">${label}</span>`
}

/** Persist one daily summary snapshot so tomorrow can show a "vs yesterday" delta. */
function recordDailySummary(summary: { total: number; ok: number; warn: number; error: number }): { total?: number; ok?: number; warn?: number; error?: number } {
  if (typeof localStorage === 'undefined') return {}
  const key = 'dsh_quota_summary_daily'
  const dayKey = (date: Date): string => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
  try {
    const stored = JSON.parse(localStorage.getItem(key) || '{}') as Record<string, any>
    const today = dayKey(new Date())
    const yesterday = dayKey(new Date(Date.now() - 86400000))
    stored[today] = { ...summary, at: Date.now() }
    const keys = Object.keys(stored).sort()
    for (const stale of keys.slice(0, Math.max(0, keys.length - 8))) delete stored[stale]
    localStorage.setItem(key, JSON.stringify(stored))
    return stored[yesterday] ?? {}
  } catch {
    return {}
  }
}

/** Small delta line: lower alarms are good, so the colour flips for warn/error. */
function renderSummaryDelta(current: number, previous: number | undefined, positiveIsBad: boolean): string {
  if (previous === undefined || !Number.isFinite(previous)) return '<span class="trend-flat">· 较昨日 —</span>'
  const delta = current - previous
  if (delta === 0) return '<span class="trend-flat">· 较昨日 持平</span>'
  const bad = positiveIsBad ? delta > 0 : delta < 0
  const cls = bad ? 'trend-up' : 'trend-down'
  return `<span class="${cls}">· 较昨日 ${delta > 0 ? '+' : ''}${delta}</span>`
}

function getQuotaStatusColor(remainingPercent: number): string {
  if (remainingPercent <= 15) return 'var(--q-error)'
  if (remainingPercent <= 35) return 'var(--q-warn)'
  return 'var(--q-success)'
}

function renderHelp(text: string): string {
  return `
    <span class="quota-help-tip" data-tooltip="${text}" title="${text}" tabindex="0">
      <svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor">
        <path d="M8 15A7 7 0 1 1 8 1a7 7 0 0 1 0 14zm0 1A8 8 0 1 0 8 0a8 8 0 0 0 0 16z"/>
        <path d="M5.255 5.786a.237.237 0 0 0 .241.247h.825c.138 0 .248-.113.266-.25.09-.656.54-1.134 1.342-1.134.686 0 1.314.343 1.314 1.168 0 .635-.374.927-.965 1.371-.673.489-1.206 1.06-1.168 1.987l.003.217a.25.25 0 0 0 .25.246h.811a.25.25 0 0 0 .25-.25v-.105c0-.718.273-.927 1.01-1.486.609-.463 1.244-.977 1.244-2.056 0-1.511-1.276-2.241-2.673-2.241-1.267 0-2.655.59-2.75 2.286zm1.557 5.763c0 .533.425.927 1.01.927.609 0 1.028-.394 1.028-.927 0-.552-.42-.94-1.029-.94-.584 0-1.009.388-1.009.94z"/>
      </svg>
    </span>
  `
}

/**
 * Subtitle rule shared by cards and the HUD. Never fabricates a ratio: only a
 * `usage` window with both percentages gets a percentage sentence, `balance`
 * shows the truthful amount, `liveness` says connectivity only and `unknown`
 * stays unknown.
 */
export function formatWindowSubtitle(win: MetricWindow, now: number = Date.now()): string {
  const kind = windowQuotaKind(win)
  const subtitle = typeof win.subtitle === 'string' && win.subtitle.trim() !== '' ? win.subtitle : ''

  if (kind === 'usage' && isQuantified(win)) {
    const rem = Math.max(0, Math.min(100, Math.round(win.remainingPercent)))
    const used = Math.max(0, Math.min(100, Math.round(win.usedPercent)))

    if (rem >= 100 || used <= 0) return '已用 0% · 额度充足'

    if (win.resetAt) {
      const resetDate = new Date(win.resetAt)
      if (!isNaN(resetDate.getTime())) {
        const diffMs = resetDate.getTime() - now
        if (diffMs > 0) {
          const totalMinutes = Math.ceil(diffMs / (60 * 1000))
          const days = Math.floor(totalMinutes / (24 * 60))
          const hours = Math.floor((totalMinutes % (24 * 60)) / 60)
          const minutes = totalMinutes % 60
          const m = resetDate.getMonth() + 1
          const d = resetDate.getDate()
          const hh = String(resetDate.getHours()).padStart(2, '0')
          const mm = String(resetDate.getMinutes()).padStart(2, '0')
          const dateStr = `${m}/${d}`
          const timeStr = `${hh}:${mm}`
          const fullTimeStr = days > 0 ? `${dateStr} ${timeStr}` : timeStr

          let countdown = ''
          if (days > 0) countdown = `${days} 天${hours > 0 ? ` ${hours} 小时` : ''}后`
          else if (hours > 0) countdown = `${hours} 小时${minutes > 0 ? ` ${minutes} 分钟` : ''}后`
          else countdown = `${minutes} 分钟后`

          return `已用 ${used}% · 预计 ${countdown}重置 (${fullTimeStr})`
        }
        return `已用 ${used}% · 即将重置`
      }
    }

    return subtitle || `已用 ${used}%`
  }

  if (kind === 'balance') {
    if (subtitle) return subtitle
    const amountText = typeof win.amountText === 'string' ? win.amountText.trim() : ''
    return amountText !== '' ? `余额 ${amountText}` : '—'
  }

  if (kind === 'liveness') return subtitle || '已连接 · 未提供额度接口'

  // `unknown`, and malformed `usage` windows without two finite percentages.
  return subtitle || '额度状态未知'
}

/** `hh:mm` clock for the "last updated" header, or '' when unknown. */
export function formatClockTime(timestamp: number): string {
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp) || timestamp <= 0) return ''
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) return ''
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  return `${hh}:${mm}`
}

/** Known English window labels -> concise zh-CN labels; anything else passes through. */
function qZhLabel(label: string): string {
  const map: Record<string, string> = {
    'Weekly Limit': '周限额',
    '5-Hour Limit': '5 小时限额',
    '5-Hour Rolling Limit': '5 小时限额',
    'Monthly Limit': '月限额',
    'Daily Limit': '日限额',
    'Codex Credits': 'Codex 余额',
  }
  return map[String(label ?? '').trim()] ?? label
}

/**
 * Order windows by length so every service lists them the same way
 * (5h -> day -> week -> month -> balance) instead of by API response order.
 */
function qWindowRank(win: MetricWindow): number {
  if (windowQuotaKind(win) === 'balance') return 90
  const text = `${win.windowKind ?? ''} ${win.id ?? ''} ${win.label ?? ''}`.toLowerCase()
  if (/5h|5-hour|hour/.test(text)) return 10
  if (/daily|day|日/.test(text)) return 20
  if (/week|周/.test(text)) return 30
  if (/month|月/.test(text)) return 40
  return 50
}

function qSortWindows(windows: MetricWindow[]): MetricWindow[] {
  return windows
    .map((win, index) => ({ win, index }))
    .sort((a, b) => qWindowRank(a.win) - qWindowRank(b.win) || a.index - b.index)
    .map(item => item.win)
}

/**
 * Seven-day relative-usage bars. The series is normalised per window by the
 * collector, so this is a shape, not money: no line is fabricated before two
 * samples exist, and each bar carries its own dated tooltip.
 */
function renderSparklineSvg(points?: QuotaSparklinePoint[]): string {
  const valid = Array.isArray(points)
    ? points.filter((point) => point !== null && point !== undefined && typeof point.r === 'number' && Number.isFinite(point.r))
    : []
  if (valid.length < 2) {
    return ''
  }
  const recent = valid.slice(-7)
  if (recent.every((point) => Math.round(point.r) <= 0)) {
    return ''
  }
  const barLabel = (point: QuotaSparklinePoint): string => {
    const date = new Date(point.t)
    const day = `${date.getMonth() + 1}/${date.getDate()}`
    return `${day} 相对用量 ${Math.round(Math.max(0, Math.min(100, point.r)))}%`
  }
  const bars = recent.map((point, index) => {
    const value = Math.max(0, Math.min(100, point.r))
    const height = Math.max(2, Math.round((value / 100) * 22))
    const last = index === recent.length - 1
    return `<span class="spark-bar${last ? ' is-last' : ''}" style="height: ${height}px;" title="${esc(barLabel(point))}"></span>`
  }).join('')
  return `<span class="spark-wrap quota-sparkline-wrap" role="img" aria-label="近 7 天相对用量柱状图" title="近 7 天相对用量（按窗口自身归一化）">${bars}</span>`
}

const REFRESH_ICON_SVG = '<svg class="q-refresh-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M23 4v6h-6"/><path d="M1 20v-6h6"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10"/><path d="M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>'

function showToast(message: string, type: 'success' | 'error' | 'info' = 'success'): void {
  if (typeof document === 'undefined') return
  let toastEl = document.getElementById('dsh-quota-toast')
  if (!toastEl) {
    toastEl = document.createElement('div')
    toastEl.id = 'dsh-quota-toast'
    toastEl.className = 'dsh-quota-toast'
    document.body.appendChild(toastEl)
  }
  toastEl.textContent = message
  toastEl.className = `dsh-quota-toast show ${type}`
  clearTimeout((toastEl as any)._timer)
  ;(toastEl as any)._timer = setTimeout(() => {
    if (toastEl) toastEl.className = 'dsh-quota-toast'
  }, 2600)
}

/**
 * Put an action button into a visible busy state (disabled + inline spinner +
 * optional label) for the duration of an async action, then restore it. Without
 * this, a button whose handler awaits a save gives no sign it was pressed.
 */
function setButtonBusy(btn: HTMLButtonElement | null, busy: boolean, busyLabel?: string): void {
  if (!btn) return
  if (busy) {
    if (btn.dataset.busy === '1') return
    btn.dataset.busy = '1'
    btn.dataset.prevHtml = btn.innerHTML
    btn.disabled = true
    btn.classList.add('is-busy')
    const label = busyLabel ?? (btn.textContent || '').trim()
    btn.innerHTML = `<span class="q-btn-spinner" aria-hidden="true"></span><span>${esc(label)}</span>`
  } else {
    if (btn.dataset.busy !== '1') return
    btn.dataset.busy = ''
    btn.disabled = false
    btn.classList.remove('is-busy')
    if (btn.dataset.prevHtml !== undefined) btn.innerHTML = btn.dataset.prevHtml
  }
}

function showConfirmModal(opts: {
  title: string
  content: string
  confirmText?: string
  onConfirm: () => void | Promise<void>
}, onOpen?: (overlay: HTMLElement) => void): void {
  if (typeof document === 'undefined') return
  const overlay = document.createElement('div')
  overlay.className = 'dsh-quota-modal-overlay'
  overlay.innerHTML = `
    <div class="dsh-quota-modal">
      <div class="dsh-quota-modal-title">${opts.title}</div>
      <div class="dsh-quota-modal-body">${opts.content}</div>
      <div class="dsh-quota-modal-footer">
        <button type="button" class="quota-btn secondary btn-modal-cancel">取消</button>
        <button type="button" class="quota-btn danger btn-modal-confirm">${opts.confirmText || '确认删除'}</button>
      </div>
    </div>
  `
  onOpen?.(overlay)
  document.body.appendChild(overlay)
  const close = () => overlay.remove()
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close()
  })
  overlay.querySelector('.btn-modal-cancel')?.addEventListener('click', close)
  const confirmBtn = overlay.querySelector('.btn-modal-confirm') as HTMLButtonElement | null
  confirmBtn?.addEventListener('click', async () => {
    if (!confirmBtn || confirmBtn.disabled) return
    setButtonBusy(confirmBtn, true, '处理中…')
    try {
      await opts.onConfirm()
    } catch {
      // onConfirm handlers already show their own failure toast.
    } finally {
      setButtonBusy(confirmBtn, false)
      close()
    }
  })
}

function downloadJsonFile(filename: string, data: any): void {
  if (typeof document === 'undefined') return
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

function sanitizeConfigForExport(cfg: QuotaConfig): QuotaConfig {
  const copy: any = JSON.parse(JSON.stringify(cfg || {}))
  const keyProps = ['apiKey', 'sessionToken', 'token']
  for (const [, v] of Object.entries(copy)) {
    if (v && typeof v === 'object') {
      for (const kp of keyProps) {
        if ((v as any)[kp]) (v as any)[kp] = '***'
      }
      if ((v as any).oauth?.accessToken) (v as any).oauth.accessToken = '***'
      if ((v as any).oauth?.refreshToken) (v as any).oauth.refreshToken = '***'
    }
  }
  if (Array.isArray(copy.custom_compatible)) {
    copy.custom_compatible = copy.custom_compatible.map((item: any) => ({
      ...item,
      apiKey: item.apiKey ? '***' : '',
    }))
  }
  if (Array.isArray(copy.accounts)) {
    copy.accounts = copy.accounts.map((item: any) => ({
      ...item,
      apiKey: item.apiKey ? '***' : undefined,
      sessionToken: item.sessionToken ? '***' : undefined,
      oauth: item.oauth ? {
        ...item.oauth,
        accessToken: item.oauth.accessToken ? '***' : undefined,
        refreshToken: item.oauth.refreshToken ? '***' : undefined,
      } : undefined,
    }))
  }
  return copy
}

function maskSecret(str?: string): string {
  if (!str) return ''
  const trimmed = str.trim()
  if (trimmed.length <= 8) return '••••••••'
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`
}

function getCredentialInfo(id: string, cfg: QuotaConfig): { isConfigured: boolean; displayValue: string } {
  if (!cfg) return { isConfigured: false, displayValue: '未配置' }

  if (Array.isArray(cfg.custom_compatible)) {
    const cust = cfg.custom_compatible.find(c => c.id === id)
    if (cust) {
      const hasKey = Boolean(cust.apiKey?.trim())
      return {
        isConfigured: hasKey,
        displayValue: hasKey ? maskSecret(cust.apiKey) : '未配置',
      }
    }
  }

  switch (id) {
    case 'deepseek': {
      const k = cfg.deepseek?.apiKey?.trim()
      return { isConfigured: Boolean(k), displayValue: k ? maskSecret(k) : '未配置' }
    }
    case 'cursor': {
      const token = cfg.cursor?.sessionToken?.trim()
      const auto = cfg.cursor?.autoDetectLocal !== false && cfg.cursor?.enabled !== false
      if (token) return { isConfigured: true, displayValue: maskSecret(token) }
      if (auto) return { isConfigured: true, displayValue: '本地探测 (state.vscdb)' }
      return { isConfigured: false, displayValue: '未配置' }
    }
    case 'antigravity': {
      if (cfg.antigravity?.enabled === false) return { isConfigured: false, displayValue: '未启用' }
      const source = cfg.antigravity?.source ?? 'auto'
      if (source === 'cli') return { isConfigured: true, displayValue: '官方 agy CLI' }
      if (source === 'cache') return { isConfigured: true, displayValue: '本地缓存 (agy-powertools)' }
      return { isConfigured: true, displayValue: '自动 (CLI → 本地缓存)' }
    }
    case 'codex': {
      const authed = Boolean(cfg.codex?.oauth?.accessToken)
      const auto = cfg.codex?.autoDetectLocal !== false && cfg.codex?.enabled !== false
      if (authed) return { isConfigured: true, displayValue: 'OAuth Token' }
      if (auto) return { isConfigured: true, displayValue: '本地凭据 (auth.json)' }
      return { isConfigured: false, displayValue: '未配置' }
    }
    case 'github_copilot': {
      const token = cfg.github_copilot?.token?.trim()
      const auto = cfg.github_copilot?.autoDetectLocal !== false && cfg.github_copilot?.enabled === true
      if (token) return { isConfigured: true, displayValue: maskSecret(token) }
      if (auto) return { isConfigured: true, displayValue: '本地凭据 (VS Code)' }
      return { isConfigured: false, displayValue: '未配置' }
    }
    default: {
      const provConf = (cfg as any)[id]
      const key = provConf?.apiKey?.trim()
      return { isConfigured: Boolean(key), displayValue: key ? maskSecret(key) : '未配置' }
    }
  }
}

function getServiceDisplayName(id: string, cfg: QuotaConfig, defaultName: string): string {
  if (cfg.customNames && cfg.customNames[id]) {
    return cfg.customNames[id]
  }
  const provConf = (cfg as any)[id]
  if (provConf && provConf.name) {
    return provConf.name
  }
  if (Array.isArray(cfg.custom_compatible)) {
    const cust = cfg.custom_compatible.find(c => c.id === id)
    if (cust && cust.name) return cust.name
  }
  return defaultName
}

type DrawerTarget =
  | { kind: 'provider'; id: string }
  | { kind: 'custom'; endpoint: CustomCompatibleEndpoint; index: number }
  | { kind: 'new_custom' }

function getAvailableHudMetricsForTarget(target: DrawerTarget, cards: AuthCardItem[]): Array<{ key: string; label: string }> {
  const provId = target.kind === 'custom' ? target.endpoint.id : (target.kind === 'new_custom' ? 'custom' : target.id)
  const card = cards.find(c => c.id === provId || c.provider === provId)

  const dynamicItems: Array<{ key: string; label: string }> = []
  if (card && card.groups && card.groups.length > 0) {
    for (const g of card.groups) {
      for (const w of g.windows) {
        let label = `${g.title} · ${w.label}`
        if (card.provider === 'antigravity') {
          const wLower = w.id.toLowerCase()
          if (wLower === 'gemini-weekly') label = 'Gemini 模型 · 周限额 (周用量)'
          else if (wLower === 'gemini-5h') label = 'Gemini 模型 · 5小时限额'
          else if (wLower === 'claude-weekly' || wLower === '3p-weekly') label = 'Claude & GPT 模型 · 周限额 (周用量)'
          else if (wLower === 'claude-5h' || wLower === '3p-5h') label = 'Claude & GPT 模型 · 5小时限额'
          else if (wLower.includes('argon') && wLower.includes('weekly')) label = 'Gemini 4 Argon · 周限额 (周用量)'
          else if (wLower.includes('argon') && wLower.includes('5h')) label = 'Gemini 4 Argon · 5小时限额'
        } else if (card.provider === 'cursor') {
          if (w.id === 'cursor-auto') label = 'Fast Requests (核心高速请求)'
          else if (w.id === 'cursor-named') label = 'Other Models (其他通用模型)'
        }
        dynamicItems.push({
          key: makeHudMetricKey(card.provider, g.title, w.id),
          label,
        })
      }
    }
  }

  if (dynamicItems.length > 0) return dynamicItems

  // Fallback defaults by provider
  if (target.kind === 'provider') {
    const prov = target.id
    if (prov === 'antigravity') {
      return [
        { key: makeHudMetricKey('antigravity', 'Gemini Models', 'gemini-weekly'), label: 'Gemini 模型 · 周限额 (周用量)' },
        { key: makeHudMetricKey('antigravity', 'Gemini Models', 'gemini-5h'), label: 'Gemini 模型 · 5小时限额' },
        { key: makeHudMetricKey('antigravity', 'Claude and GPT models', '3p-weekly'), label: 'Claude & GPT 模型 · 周限额 (周用量)' },
        { key: makeHudMetricKey('antigravity', 'Claude and GPT models', '3p-5h'), label: 'Claude & GPT 模型 · 5小时限额' },
      ]
    }
    if (prov === 'cursor') {
      return [
        { key: makeHudMetricKey('cursor', 'Cursor Plan Usage', 'cursor-auto'), label: 'Fast Requests (核心高速请求)' },
        { key: makeHudMetricKey('cursor', 'Cursor Plan Usage', 'cursor-named'), label: 'Other Models (其他通用模型)' },
      ]
    }
    if (prov === 'codex') {
      return [
        { key: makeHudMetricKey('codex', 'Codex 额度', 'codex-weekly'), label: 'Codex / ChatGPT 周限额 (Weekly Limit)' },
      ]
    }
    if (prov === 'github_copilot') {
      return [
        { key: makeHudMetricKey('github_copilot', 'Copilot 订阅与状态', 'copilot-access'), label: 'GitHub Copilot 订阅配额' },
      ]
    }
    if (prov === 'deepseek') {
      return [
        { key: makeHudMetricKey('deepseek', 'Balance', 'deepseek'), label: 'DeepSeek 可用余额' },
      ]
    }
    if (prov === 'kimi') {
      return [
        { key: makeHudMetricKey('kimi', 'Balance', 'kimi'), label: 'Kimi 可用余额' },
      ]
    }
    if (prov === 'glm') {
      return [
        { key: makeHudMetricKey('glm', 'Balance', 'glm'), label: '智谱 GLM 可用余额' },
      ]
    }
    if (prov === 'minimax') {
      return [
        { key: makeHudMetricKey('minimax', 'Balance', 'minimax'), label: 'MiniMax 可用余额' },
      ]
    }
    if (prov === 'qwen') {
      return [
        { key: makeHudMetricKey('qwen', 'Balance', 'qwen'), label: '通义千问可用余额' },
      ]
    }
    if (prov === 'volcengine') {
      return [
        { key: makeHudMetricKey('volcengine', 'Balance', 'volcengine'), label: '火山方舟可用余额' },
      ]
    }
    if (prov === 'siliconflow') {
      return [
        { key: makeHudMetricKey('siliconflow', '硅基流动账户配额', 'siliconflow-balance'), label: '硅基流动可用余额' },
      ]
    }
    if (prov === 'openrouter') {
      return [
        { key: makeHudMetricKey('openrouter', 'OpenRouter 配额状态', 'openrouter-limit'), label: 'OpenRouter 配额状态' },
      ]
    }
    if (prov === 'openai_billing') {
      return [
        { key: makeHudMetricKey('openai_billing', 'OpenAI 账单额度', 'openai-usage'), label: 'OpenAI 月度账单用量' },
      ]
    }
    if (prov === 'claude') {
      return [
        { key: makeHudMetricKey('claude', 'API 额度', 'claude-rate'), label: 'Claude API 连通与配额' },
      ]
    }
    if (prov === 'opencode_go') {
      return [
        { key: makeHudMetricKey('opencode_go', 'Balance', 'opencode_go'), label: 'OpenCode 可用额度' },
      ]
    }
  }

  return [
    { key: makeHudMetricKey(provId, 'Balance', provId), label: '中转站可用余额' },
  ]
}

export interface QuotaViewOptions {
  /**
   * `overlay` keeps the legacy conversation-column takeover; `panel` renders
   * into the host's `main` keyed slot and is visible whenever the host selects
   * the panel, so it must never depend on `panelOpen` or the active attribute.
   */
  mode?: 'overlay' | 'panel'
}

export function renderQuotaApp(
  container: HTMLElement,
  controller: QuotaController,
  options: QuotaViewOptions = {},
): () => void {
  const mode = options.mode === 'panel' ? 'panel' : 'overlay'
  // Both mount paths (legacy conversation overlay and the official slot host)
  // need the view marker: the shared stylesheet and the scroll container rules
  // key off it. The mode attribute scopes the positioning rules below.
  container.setAttribute('data-dsh-quota-view', '')
  container.setAttribute('data-dsh-quota-mode', mode)
  container.setAttribute('data-dsh-plugin', 'quota')

  const styleEl = document.createElement('style')
  styleEl.textContent = `
    [data-pane='conversation'], [class*='centerCol'] {
      position: relative;
    }
    [data-dsh-quota-view] {
      background: var(--dsw-alias-bg-base, #ffffff);
      color: var(--dsw-alias-label-primary, var(--q-fg));
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", Roboto, sans-serif;
      -webkit-font-smoothing: antialiased;
      -moz-osx-font-smoothing: grayscale;
      text-rendering: optimizeLegibility;
    }
    [data-dsh-quota-view][data-dsh-quota-mode='overlay'] {
      position: absolute;
      inset: 0;
      display: none;
      z-index: 60;
      overflow-y: auto;
    }
    [data-dsh-quota-view][data-dsh-quota-mode='panel'] {
      position: relative;
      inset: auto;
      display: block;
      height: 100%;
      overflow-y: auto;
    }
    .dsh-quota-slot-panel {
      height: 100%;
      min-height: 0;
    }
    html[data-dsh-quota-active]:not([data-dsh-taskboard-active]):not([data-dsh-ssh-active]) [data-dsh-quota-view][data-dsh-quota-mode='overlay'] {
      display: block;
    }
    html[data-dsh-quota-active]:not([data-dsh-taskboard-active]):not([data-dsh-ssh-active]) [data-pane='conversation'] > :not([data-dsh-quota-mode='overlay']),
    html[data-dsh-quota-active]:not([data-dsh-taskboard-active]):not([data-dsh-ssh-active]) [class*='centerCol'] > :not([data-dsh-quota-mode='overlay']) {
      display: none !important;
    }

    /* Container & Layout */
    .quota-container {
      max-width: 820px;
      margin: 0 auto;
      padding: 24px 20px 64px;
      display: flex;
      flex-direction: column;
      gap: 18px;
    }
    .quota-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(0,0,0,0.1));
      padding-bottom: 14px;
    }
    .quota-title {
      font-size: 17.5px;
      font-weight: 700;
      color: var(--dsw-alias-label-primary, #111);
      display: flex;
      align-items: center;
      gap: 8px;
      letter-spacing: -0.2px;
    }
    .quota-version-tag {
      font-size: 11px;
      font-weight: 600;
      color: var(--dsw-alias-brand-primary, var(--q-brand));
      background: var(--dsw-alias-bg-layer-2, rgba(0,0,0,0.04));
      padding: 2px 6px;
      border-radius: 4px;
      font-family: ui-monospace, SFMono-Regular, monospace;
    }
    .quota-tabs {
      display: flex;
      background: var(--dsw-alias-bg-layer-1, rgba(0, 0, 0, 0.04));
      border-radius: 8px;
      padding: 3px;
      gap: 2px;
    }
    .quota-tab-btn {
      padding: 5px 14px;
      font-size: 13px;
      font-weight: 600;
      border: none;
      background: transparent;
      color: var(--dsw-alias-label-secondary, var(--q-fg-2));
      border-radius: 6px;
      cursor: pointer;
      transition: all 0.16s ease;
    }
    .quota-tab-btn:hover {
      color: var(--dsw-alias-label-primary, var(--q-fg));
    }
    .quota-tab-btn.active {
      background: var(--dsw-alias-bg-base, #ffffff);
      color: var(--dsw-alias-label-primary, var(--q-fg));
      box-shadow: 0 1px 3px rgba(0, 0, 0, 0.08);
    }

    /* Overview Grid & Badges */
    .dashboard-summary-grid {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 12px;
    }
    .summary-card {
      padding: 14px;
      border-radius: 8px;
      border: 1px solid var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.08));
      background: var(--dsw-alias-bg-layer-1, rgba(0, 0, 0, 0.015));
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .summary-card-label {
      font-size: 11.5px;
      color: var(--dsw-alias-label-secondary, var(--q-fg-2));
      font-weight: 500;
    }
    .summary-card-val {
      font-size: 20px;
      font-weight: 700;
      color: var(--dsw-alias-label-primary, #111);
      letter-spacing: -0.4px;
    }
    .category-filter-bar {
      display: flex;
      gap: 6px;
      overflow-x: auto;
      padding-bottom: 2px;
    }
    .category-chip {
      padding: 4px 11px;
      font-size: 12px;
      font-weight: 500;
      border-radius: 14px;
      border: 1px solid var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.08));
      background: transparent;
      color: var(--dsw-alias-label-secondary, var(--q-fg-2));
      cursor: pointer;
      white-space: nowrap;
      transition: all 0.15s ease;
    }
    .category-chip:hover {
      background: var(--dsw-alias-bg-layer-1, rgba(0, 0, 0, 0.04));
    }
    .category-chip.active {
      background: var(--q-success);
      color: var(--q-on-solid);
      border-color: var(--q-success);
      font-weight: 600;
    }

    /* Section Card in Overview */
    .quota-section {
      border: 1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.1));
      border-radius: 10px;
      background: var(--dsw-alias-bg-base, #ffffff);
      padding: 16px 18px;
      display: flex;
      flex-direction: column;
      gap: 12px;
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.03);
    }
    .auth-title-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
    }
    .auth-section-title {
      font-size: 14.5px;
      font-weight: 700;
      color: var(--dsw-alias-label-primary, #111);
    }
    .btn-card-refresh {
      background: transparent;
      border: none;
      font-size: 14px;
      cursor: pointer;
      color: var(--dsw-alias-label-secondary, var(--q-fg-2));
      padding: 2px 4px;
      border-radius: 4px;
      transition: color 0.15s ease;
    }
    .btn-card-refresh:hover {
      color: var(--dsw-alias-label-primary, #111);
    }
    .btn-card-refresh.spinning svg {
      animation: spin 0.75s linear infinite;
    }
    /* Symmetric SVG so the rotation pivot sits on the visual centre of the glyph
       (the old text "↻" spun around an asymmetric font bounding box). */
    .q-refresh-icon {
      display: block;
      flex: none;
      transform-origin: center;
    }
    .btn-card-refresh.spinning .q-refresh-icon,
    .btn-row-test.spinning svg,
    #btn-refresh.spinning .q-refresh-icon {
      animation: spin 0.75s linear infinite;
    }
    .q-btn-spinner {
      width: 12px;
      height: 12px;
      border: 2px solid currentColor;
      border-right-color: transparent;
      border-radius: 50%;
      display: inline-block;
      animation: spin 0.7s linear infinite;
    }
    .quota-btn.is-busy { opacity: 0.9; cursor: progress; }
    @keyframes spin {
      from { transform: rotate(0deg); }
      to { transform: rotate(360deg); }
    }
    .official-long-card {
      display: flex;
      flex-direction: column;
      border-radius: 6px;
      background: var(--dsw-alias-bg-layer-1, rgba(0, 0, 0, 0.02));
      border: 1px solid var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.05));
    }
    .card-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 10px 14px;
      border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.04));
    }
    .card-row:last-child {
      border-bottom: none;
    }
    .row-left-content {
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .row-main-label {
      font-size: 13px;
      font-weight: 600;
      color: var(--dsw-alias-label-primary, #111);
    }
    .row-sub-label {
      font-size: 11.5px;
      color: var(--dsw-alias-label-secondary, var(--q-fg-2));
    }
    .row-right-metric {
      display: flex;
      align-items: center;
      gap: 12px;
    }
    .row-percent-number {
      font-size: 13.5px;
      font-weight: 700;
      min-width: 42px;
      text-align: right;
    }
    .row-percent-number.is-unknown {
      color: var(--dsw-alias-label-tertiary, #888);
    }
    .row-amount-number {
      font-size: 15.5px;
      font-weight: 700;
      letter-spacing: -0.3px;
      font-variant-numeric: tabular-nums;
    }
    .row-metric-caption {
      font-size: 11px;
      color: var(--dsw-alias-label-secondary, var(--q-fg-2));
      font-weight: 500;
    }
    .quota-kind-badge {
      font-size: 11px;
      font-weight: 600;
      color: var(--dsw-alias-label-secondary, var(--q-fg-2));
      background: var(--dsw-alias-bg-layer-2, rgba(0, 0, 0, 0.05));
      border: 1px solid var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.08));
      border-radius: 999px;
      padding: 2px 8px;
      white-space: nowrap;
    }
    .quota-updated-tag {
      font-size: 11px;
      font-weight: 500;
      color: var(--dsw-alias-label-tertiary, #888);
      margin-left: 8px;
    }
    .quota-error-banner {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 9px 14px;
      border-radius: 8px;
      border: 1px solid color-mix(in srgb, var(--q-error) 35%, transparent);
      background: color-mix(in srgb, var(--q-error) 8%, transparent);
      color: var(--dsw-alias-label-error, var(--q-error));
      font-size: 12.5px;
    }
    .quota-error-banner .quota-error-text {
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .quota-error-banner .quota-error-time {
      flex: none;
      opacity: 0.8;
      font-size: 11.5px;
    }
    .group-header-title {
      font-size: 12px;
      font-weight: 600;
      color: var(--dsw-alias-label-secondary, var(--q-fg-2));
      padding: 4px 2px;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: space-between;
      user-select: none;
    }

    /* Standard Buttons */
    .quota-btn {
      padding: 6px 14px;
      font-size: 12.5px;
      font-weight: 600;
      border-radius: 6px;
      border: 1px solid var(--q-success);
      background: var(--q-success);
      color: var(--q-on-solid);
      cursor: pointer;
      transition: all 0.15s ease;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      justify-content: center;
    }
    .quota-btn:hover {
      background: #336350;
      border-color: #336350;
    }
    .quota-btn.secondary {
      background: var(--dsw-alias-bg-layer-1, rgba(0, 0, 0, 0.04));
      border-color: var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.12));
      color: var(--dsw-alias-label-primary, var(--q-fg));
    }
    .quota-btn.secondary:hover {
      background: var(--dsw-alias-bg-layer-2, rgba(0, 0, 0, 0.08));
    }
    .quota-btn.danger {
      background: rgba(176, 74, 70, 0.1);
      border-color: rgba(176, 74, 70, 0.3);
      color: var(--q-error);
    }
    .quota-btn.danger:hover {
      background: var(--q-error);
      color: var(--q-on-solid);
      border-color: var(--q-error);
    }
    .quota-btn.action {
      padding: 4px 10px;
      font-size: 12px;
    }
    .quota-btn:disabled {
      opacity: 0.4;
      cursor: not-allowed;
    }

    /* Icon Buttons (Monochrome, Hoverable, Minimalist) */
    .quota-icon-btn {
      width: 28px;
      height: 28px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      background: transparent;
      border: none;
      border-radius: 6px;
      color: var(--dsw-alias-label-secondary, var(--q-fg-2));
      cursor: pointer;
      transition: all 0.15s ease;
      padding: 0;
      flex: none;
    }
    .quota-icon-btn:hover {
      background: var(--dsw-alias-bg-layer-2, rgba(0, 0, 0, 0.06));
      color: var(--dsw-alias-label-primary, var(--q-fg));
    }
    .quota-icon-btn.danger:hover {
      background: rgba(176, 74, 70, 0.12);
      color: var(--q-error);
    }
    .quota-icon-btn.spinning svg {
      animation: spin 0.75s linear infinite;
    }

    /* Text Inputs */
    .quota-input {
      width: 100%;
      box-sizing: border-box;
      padding: 7px 10px;
      font-size: 12.5px;
      border-radius: 6px;
      border: 1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.12));
      background: var(--dsw-alias-bg-base, #ffffff);
      color: var(--dsw-alias-label-primary, var(--q-fg));
      outline: none;
      transition: border-color 0.15s ease;
      font-family: inherit;
    }
    .quota-input:focus {
      border-color: var(--q-success);
      box-shadow: 0 0 0 2px rgba(63, 122, 99, 0.15);
    }

    /* Segmented Control (Sub-tabs) */
    .quota-settings-nav {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 12px;
    }
    .quota-segmented {
      display: inline-flex;
      background: var(--dsw-alias-bg-layer-1, rgba(0, 0, 0, 0.04));
      border-radius: 8px;
      padding: 3px;
      gap: 3px;
      border: 1px solid var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.06));
    }
    .quota-segmented-btn {
      padding: 5px 14px;
      font-size: 12.5px;
      font-weight: 600;
      border: none;
      background: transparent;
      color: var(--dsw-alias-label-secondary, var(--q-fg-2));
      border-radius: 6px;
      cursor: pointer;
      transition: all 0.15s ease;
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .quota-segmented-btn.active {
      background: var(--dsw-alias-bg-base, #ffffff);
      color: var(--dsw-alias-label-primary, var(--q-fg));
      box-shadow: 0 1px 3px rgba(0, 0, 0, 0.08);
    }
    .quota-count-pill {
      font-size: 10.5px;
      background: rgba(63, 122, 99, 0.12);
      color: var(--q-success);
      padding: 0 6px;
      border-radius: 10px;
      font-weight: 700;
    }

    /* Switch Component */
    .quota-switch {
      position: relative;
      display: inline-block;
      width: 34px;
      height: 18px;
      cursor: pointer;
      flex: none;
      user-select: none;
    }
    .quota-switch input {
      opacity: 0;
      width: 0;
      height: 0;
    }
    .quota-switch-slider {
      position: absolute;
      inset: 0;
      background-color: var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.18));
      border-radius: 18px;
      transition: background-color 0.18s ease;
    }
    .quota-switch-slider:before {
      position: absolute;
      content: "";
      height: 14px;
      width: 14px;
      left: 2px;
      bottom: 2px;
      background-color: var(--q-on-solid);
      border-radius: 50%;
      transition: transform 0.18s cubic-bezier(0.16, 1, 0.3, 1);
      box-shadow: 0 1px 3px rgba(0, 0, 0, 0.22);
    }
    .quota-switch input:checked + .quota-switch-slider {
      background-color: var(--q-success);
    }
    .quota-switch input:checked + .quota-switch-slider:before {
      transform: translateX(16px);
    }
    .quota-switch input:disabled + .quota-switch-slider {
      opacity: 0.35;
      cursor: not-allowed;
    }

    /* Service Table (Clean, Non-wrapping, Minimalist) */
    .quota-table-wrap {
      border: 1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.08));
      border-radius: 8px;
      overflow: hidden;
      background: var(--dsw-alias-bg-base, #ffffff);
      box-shadow: 0 1px 3px rgba(0, 0, 0, 0.02);
    }
    .quota-table {
      width: 100%;
      border-collapse: collapse;
      text-align: left;
    }
    .quota-table th {
      padding: 10px 14px;
      background: var(--dsw-alias-bg-layer-1, rgba(0, 0, 0, 0.02));
      color: var(--dsw-alias-label-secondary, var(--q-fg-2));
      font-weight: 600;
      font-size: 12px;
      border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.06));
      white-space: nowrap;
    }
    .quota-table td {
      padding: 11px 14px;
      border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.04));
      vertical-align: middle;
      font-size: 13px;
    }
    .quota-table-row:last-child td {
      border-bottom: none;
    }
    .quota-table-row {
      transition: background 0.12s ease;
      cursor: grab;
    }
    .quota-table-row:hover {
      background: var(--dsw-alias-bg-layer-1, rgba(0, 0, 0, 0.025));
    }
    .quota-table-row.dragging {
      opacity: 0.3;
      background: var(--dsw-alias-bg-layer-2, rgba(0, 0, 0, 0.08));
    }
    .quota-table-row.drag-over-top td {
      border-top: 2px solid var(--dsw-alias-brand-primary, var(--q-brand));
    }
    .quota-table-row.drag-over-bottom td {
      border-bottom: 2px solid var(--dsw-alias-brand-primary, var(--q-brand));
    }
    .sort-drag-handle {
      color: var(--dsw-alias-label-tertiary, var(--q-fg-3));
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: grab;
      opacity: 0.6;
    }
    .quota-table-row:hover .sort-drag-handle {
      opacity: 1;
      color: var(--dsw-alias-label-primary, var(--q-fg));
    }
    .service-name-cell {
      font-weight: 600;
      color: var(--dsw-alias-label-primary, #111);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      display: flex;
      align-items: center;
      gap: 8px;
      cursor: pointer;
      user-select: none;
    }
    .service-name-cell:hover span:first-child {
      text-decoration: underline;
      color: var(--q-success);
    }

    /* Detailed Settings Modal Component */
    .dsh-quota-modal.dsh-details-modal {
      width: 92%;
      max-width: 520px;
      max-height: 88vh;
      padding: 0;
      gap: 0;
      border-radius: 12px;
      overflow: hidden;
      display: flex;
      flex-direction: column;
    }
    .dsh-modal-header {
      padding: 16px 20px;
      border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.08));
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex: none;
    }
    .dsh-drawer-title-wrap {
      display: flex;
      align-items: baseline;
      gap: 8px;
    }
    .dsh-drawer-title {
      font-size: 16px;
      font-weight: 700;
      color: var(--dsw-alias-label-primary, #111);
    }
    .btn-drawer-close {
      background: transparent;
      border: none;
      font-size: 18px;
      color: var(--dsw-alias-label-secondary, var(--q-fg-2));
      cursor: pointer;
      padding: 4px 8px;
      border-radius: 4px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }
    .btn-drawer-close:hover {
      background: var(--dsw-alias-bg-layer-1, rgba(0, 0, 0, 0.05));
      color: var(--dsw-alias-label-primary, #111);
    }
    .dsh-drawer-body {
      flex: 1;
      padding: 18px 20px;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 16px;
    }
    .dsh-drawer-footer {
      padding: 13px 20px;
      border-top: 1px solid var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.08));
      display: flex;
      align-items: center;
      justify-content: space-between;
      background: var(--dsw-alias-bg-layer-1, rgba(0, 0, 0, 0.015));
      flex: none;
    }
    .quota-input-affix-wrap {
      position: relative;
      display: flex;
      align-items: center;
    }
    .btn-toggle-eye {
      position: absolute;
      right: 8px;
      background: transparent;
      border: none;
      color: var(--dsw-alias-label-tertiary, var(--q-fg-3));
      cursor: pointer;
      padding: 3px 5px;
      border-radius: 4px;
      display: inline-flex;
      align-items: center;
    }
    .btn-toggle-eye:hover {
      color: var(--dsw-alias-label-primary, var(--q-fg));
    }
    .drawer-info-card {
      background: var(--dsw-alias-bg-layer-1, rgba(0, 0, 0, 0.02));
      border: 1px solid var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.06));
      border-radius: 8px;
      padding: 12px 14px;
      display: flex;
      flex-direction: column;
      gap: 8px;
      font-size: 12.5px;
    }
    .drawer-info-row {
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .drawer-info-label {
      color: var(--dsw-alias-label-secondary, var(--q-fg-2));
      font-weight: 500;
    }
    .drawer-info-val {
      font-weight: 600;
      color: var(--dsw-alias-label-primary, var(--q-fg));
    }
    .drawer-test-row {
      display: flex;
      align-items: center;
      gap: 12px;
      padding-top: 4px;
    }
    .drawer-test-result {
      font-size: 12px;
      font-weight: 500;
      display: none;
    }
    .drawer-test-result.ok {
      display: inline-block;
      color: var(--q-success);
    }
    .drawer-test-result.err {
      display: inline-block;
      color: var(--q-error);
    }

    /* Drawer HUD Metrics List */
    .drawer-hud-section {
      display: flex;
      flex-direction: column;
      gap: 8px;
      border-top: 1px solid var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.06));
      padding-top: 12px;
    }
    .drawer-hud-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
    }
    .drawer-hud-list {
      display: flex;
      flex-direction: column;
      gap: 8px;
      background: var(--dsw-alias-bg-layer-1, rgba(0, 0, 0, 0.02));
      border: 1px solid var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.06));
      border-radius: 8px;
      padding: 10px 12px;
    }
    .hud-metric-checkbox-row {
      display: flex;
      align-items: center;
      gap: 8px;
      cursor: pointer;
      user-select: none;
      font-size: 12.5px;
      color: var(--dsw-alias-label-primary, var(--q-fg));
    }
    .hud-metric-checkbox-row input[type="checkbox"] {
      cursor: pointer;
      accent-color: var(--q-success);
      width: 15px;
      height: 15px;
    }

    /* Add Service Selector Modal */
    .add-service-modal {
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      gap: 10px;
      max-height: 380px;
      overflow-y: auto;
      padding: 4px 0;
    }
    .add-service-option {
      padding: 10px 12px;
      border-radius: 8px;
      border: 1px solid var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.08));
      background: var(--dsw-alias-bg-base, #ffffff);
      cursor: pointer;
      transition: all 0.14s ease;
      display: flex;
      align-items: center;
      justify-content: space-between;
    }
    .add-service-option:hover {
      border-color: var(--q-success);
      background: rgba(63, 122, 99, 0.04);
      transform: translateY(-1px);
    }
    .add-service-option-name {
      font-size: 13px;
      font-weight: 600;
      color: var(--dsw-alias-label-primary, #111);
    }

    /* Preferences Grouped Cards */
    .quota-pref-card {
      border: 1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.08));
      border-radius: 8px;
      padding: 16px 18px;
      background: var(--dsw-alias-bg-base, #ffffff);
      display: flex;
      flex-direction: column;
      gap: 14px;
      box-shadow: 0 1px 3px rgba(0, 0, 0, 0.02);
    }
    .pref-card-header {
      font-size: 13.5px;
      font-weight: 700;
      color: var(--dsw-alias-label-primary, #111);
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding-bottom: 6px;
      border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.05));
    }
    .pref-card-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }

    /* Modal & Toast */
    .dsh-quota-modal-overlay {
      position: fixed;
      inset: 0;
      background: rgba(0, 0, 0, 0.45);
      backdrop-filter: blur(2px);
      z-index: 99999;
      display: flex;
      align-items: center;
      justify-content: center;
      animation: dshModalFadeIn 0.15s ease-out;
    }
    @keyframes dshModalFadeIn {
      from { opacity: 0; }
      to { opacity: 1; }
    }
    .dsh-quota-modal {
      background: var(--dsw-alias-bg-base, #ffffff);
      color: var(--dsw-alias-label-primary, var(--q-fg));
      border: 1px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.15));
      border-radius: 12px;
      padding: 20px 24px;
      width: 90%;
      max-width: 440px;
      box-shadow: 0 12px 36px rgba(0, 0, 0, 0.24);
      display: flex;
      flex-direction: column;
      gap: 14px;
      animation: dshModalScaleIn 0.15s cubic-bezier(0.16, 1, 0.3, 1);
    }
    @keyframes dshModalScaleIn {
      from { transform: scale(0.94); opacity: 0; }
      to { transform: scale(1); opacity: 1; }
    }
    .dsh-quota-modal-title {
      font-size: 16px;
      font-weight: 700;
      color: var(--dsw-alias-label-primary, var(--q-fg));
    }
    .dsh-quota-modal-body {
      font-size: 13.5px;
      color: var(--dsw-alias-label-secondary, var(--q-fg-2));
      line-height: 1.5;
    }
    .dsh-quota-modal-footer {
      display: flex;
      justify-content: flex-end;
      gap: 10px;
      margin-top: 6px;
    }
    .dsh-quota-toast {
      position: fixed;
      top: 24px;
      left: 50%;
      transform: translateX(-50%) translateY(-20px) scale(0.95);
      background: var(--dsw-alias-label-primary, var(--q-fg));
      color: var(--q-on-solid);
      padding: 9px 20px;
      border-radius: 20px;
      font-size: 13px;
      font-weight: 500;
      z-index: 100000;
      opacity: 0;
      pointer-events: none;
      transition: transform 0.22s cubic-bezier(0.16, 1, 0.3, 1), opacity 0.2s ease;
      box-shadow: 0 6px 20px rgba(0, 0, 0, 0.22);
      display: flex;
      align-items: center;
      gap: 8px;
      white-space: nowrap;
    }
    .dsh-quota-toast.show {
      opacity: 1;
      transform: translateX(-50%) translateY(0) scale(1);
      pointer-events: auto;
    }
    .dsh-quota-toast.success {
      background: var(--q-success);
    }
    .dsh-quota-toast.error {
      background: var(--q-error);
    }

    /* ============================================================
       0.4.1 visual system: theme tokens, type scale, responsive
       ============================================================ */
    [data-dsh-quota-view] {
      --q-bg-fb: #ffffff;
      --q-bg-1-fb: rgba(0, 0, 0, 0.04);
      --q-bg-2-fb: rgba(0, 0, 0, 0.06);
      --q-fg-fb: #1f2328;
      --q-fg-2-fb: #57606a;
      --q-fg-3-fb: #8c959f;
      --q-border-fb: rgba(0, 0, 0, 0.1);
      --q-border-1-fb: rgba(0, 0, 0, 0.08);
      --q-track-fb: rgba(0, 0, 0, 0.14);

      --q-bg: var(--dsw-alias-bg-base, var(--q-bg-fb));
      --q-bg-1: var(--dsw-alias-bg-layer-1, var(--q-bg-1-fb));
      --q-bg-2: var(--dsw-alias-bg-layer-2, var(--q-bg-2-fb));
      --q-fg: var(--dsw-alias-label-primary, var(--q-fg-fb));
      --q-fg-2: var(--dsw-alias-label-secondary, var(--q-fg-2-fb));
      --q-fg-3: var(--dsw-alias-label-tertiary, var(--q-fg-3-fb));
      --q-border: var(--dsw-alias-border-l2, var(--q-border-fb));
      --q-border-1: var(--dsw-alias-border-l1, var(--q-border-1-fb));
      --q-track: var(--dsw-alias-border-l1, var(--q-track-fb));

      --q-brand: var(--dsw-alias-brand-primary, #0969da);
      /* Original muted palette (青绿 / 赭黄 / 砖红). The host state tokens are
         noticeably brighter in the light theme, and the muted trio is what the
         plugin shipped with. Dark mode gets a lighter tint of the same hue below
         so small labels stay legible without changing the identity. */
      --q-btn: #3F7A63;
      --q-btn-hover: #336350;
      --q-btn-fg: #ffffff;
      --q-success: #3F7A63;
      --q-warn: #BA8137;
      --q-error: #B04A46;
      --q-on-solid: var(--dsw-alias-label-primary-foreground, #ffffff);

      --q-radius-sm: 6px;
      --q-radius: 8px;
      --q-radius-lg: 12px;
      --q-font-xs: 11px;
      --q-font-sm: 12px;
      --q-font: 13px;
      --q-font-lg: 14px;
      --q-font-xl: 17.5px;
      --q-gap: 12px;
      --q-gap-sm: 8px;
    }
    @media (prefers-color-scheme: dark) {
      [data-dsh-quota-view] {
        --q-bg-fb: #17181b;
        --q-bg-1-fb: #1e1f23;
        --q-bg-2-fb: #26272c;
        --q-fg-fb: #e8e8e8;
        --q-fg-2-fb: #9aa0a6;
        --q-fg-3-fb: #7d838a;
        --q-border-fb: #33353a;
        --q-border-1-fb: #2a2c31;
        --q-track-fb: #3a3d43;
        --q-success: #6fa78f;
        --q-warn: #d0a25f;
        --q-error: #cf827d;
        --q-btn: #5c9880;
        --q-btn-hover: #6aa88b;
        --q-btn-fg: #101114;
      }
    }

    /* Type scale: one family of sizes instead of ten near-duplicates. */
    .quota-container { font-size: var(--q-font); }
    .quota-title { font-size: var(--q-font-xl); }
    .summary-card-label,
    .summary-sub,
    .row-metric-caption,
    .quota-updated-tag { font-size: var(--q-font-xs); }
    .summary-card-val { font-size: 20px; }
    .auth-section-title { font-size: var(--q-font-lg); }
    .row-main-label { font-size: var(--q-font); }
    .row-sub-label { font-size: var(--q-font-sm); }
    .category-chip,
    .quota-tab-btn,
    .quota-segmented-btn { font-size: var(--q-font-sm); }

    /* Radii: 6 / 8 / 12 only. */
    .quota-section,
    .summary-card,
    .quota-pref-card,
    .quota-table-wrap,
    .official-long-card,
    .dsh-quota-modal { border-radius: var(--q-radius); }
    .quota-tab-btn,
    .quota-segmented-btn { border-radius: var(--q-radius-sm); }
    .auth-group-block { border-radius: var(--q-radius); }

    /* Primary actions use the host button token; green stays semantic. */
    .btn-add-service,
    .quota-btn.action,
    .btn-drawer-save { background: var(--q-btn); border-color: var(--q-btn); color: var(--q-btn-fg); }
    .btn-add-service:hover,
    .quota-btn.action:hover,
    .btn-drawer-save:hover { background: var(--q-btn-hover); border-color: var(--q-btn-hover); }
    .quota-btn.secondary { background: transparent; color: var(--q-fg); border-color: var(--q-border); }
    .quota-btn.secondary:hover { background: var(--q-bg-1); }

    /* Active tab/chip: neutral inversion, theme-aware in light and dark. */
    .quota-tab-btn.active,
    .quota-segmented-btn.active { background: var(--q-bg); color: var(--q-fg); box-shadow: 0 1px 2px rgba(0, 0, 0, 0.12); }
    .category-chip.active { background: var(--q-fg); border-color: var(--q-fg); color: var(--q-bg); font-weight: 600; }
    .category-chip { color: var(--q-fg-2); border-color: var(--q-border-1); }

    /* Toast: neutral uses the inverse surface so dark mode stays readable. */
    .dsh-quota-toast { background: var(--q-fg); color: var(--q-bg); }
    .dsh-quota-toast.success,
    .dsh-quota-toast.error,
    .dsh-quota-toast.info { color: var(--q-on-solid); }

    /* Header: title line + secondary status line; actions keep their own row. */
    .quota-header { flex-wrap: wrap; row-gap: 10px; gap: 12px; }
    .quota-title { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; row-gap: 4px; min-width: 0; }
    .quota-header-actions { display: flex; gap: 10px; align-items: center; margin-left: auto; }
    .quota-updated-tag { color: var(--q-fg-3); font-weight: 500; white-space: nowrap; }
    .quota-updated-tag.is-stale { color: var(--q-warn); font-weight: 600; }
    .quota-refresh-interval { color: var(--q-fg-3); font-size: var(--q-font-xs); white-space: nowrap; cursor: pointer; }
    .quota-refresh-interval:hover { color: var(--q-fg-2); }

    /* Summary: four mutually exclusive buckets + a sub-line per tile. */
    .dashboard-summary-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); gap: var(--q-gap); }
    .summary-card { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
    .summary-card .summary-card-val { line-height: 1.1; }
    .summary-sub { color: var(--q-fg-3); line-height: 1.3; }
    .summary-sub .trend-up { color: var(--q-error); }
    .summary-sub .trend-down { color: var(--q-success); }
    .summary-sub .trend-flat { color: var(--q-fg-3); }

    /* Category chips: scrollable strip with edge fade and arrow affordance. */
    .category-filter-wrap { position: relative; }
    .category-filter-bar { scroll-behavior: smooth; scrollbar-width: none; padding: 0 2px 2px; }
    .category-filter-bar::-webkit-scrollbar { display: none; }
    .category-filter-wrap::before,
    .category-filter-wrap::after {
      content: ''; position: absolute; top: 0; bottom: 2px; width: 24px; pointer-events: none; z-index: 1;
      opacity: 0; transition: opacity 0.15s ease;
    }
    .category-filter-wrap::before { left: 0; background: linear-gradient(90deg, var(--q-bg), transparent); }
    .category-filter-wrap::after { right: 0; background: linear-gradient(270deg, var(--q-bg), transparent); }
    .category-filter-wrap.can-scroll-left::before,
    .category-filter-wrap.can-scroll-right::after { opacity: 1; }
    .category-scroll-btn {
      position: absolute; top: 50%; transform: translateY(-50%); z-index: 2;
      width: 22px; height: 22px; padding: 0; border-radius: 50%;
      border: 1px solid var(--q-border); background: var(--q-bg); color: var(--q-fg-2);
      display: none; align-items: center; justify-content: center; cursor: pointer;
      box-shadow: 0 1px 3px rgba(0, 0, 0, 0.12); font-size: 11px; line-height: 1;
    }
    .category-filter-wrap.can-scroll-left .category-scroll-btn.prev,
    .category-filter-wrap.can-scroll-right .category-scroll-btn.next { display: flex; }
    .category-scroll-btn.prev { left: -6px; }
    .category-scroll-btn.next { right: -6px; }

    /* Cards: long names and hosts ellipsize instead of pushing the row open. */
    .auth-title-row { gap: var(--q-gap-sm); align-items: flex-start; }
    .auth-title-main { display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1 1 auto; }
    .auth-section-title { min-width: 0; display: flex; align-items: center; gap: 6px; }
    .auth-section-title > .service-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .auth-card-meta { display: flex; gap: 8px; align-items: center; flex: none; }
    .auth-host { max-width: 220px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--q-fg-2); font-size: var(--q-font-sm); }
    .btn-card-refresh { width: 28px; height: 28px; padding: 0; font-size: 14px; display: inline-flex; align-items: center; justify-content: center; }
    .quota-icon-btn { width: 28px; height: 28px; display: inline-flex; align-items: center; justify-content: center; }
    .quota-icon-btn.danger:hover { color: var(--q-error); background: color-mix(in srgb, var(--q-error) 12%, transparent); }

    /* Right-hand metric column for balance / connectivity / unknown windows. */
    .row-right-metric { display: flex; align-items: center; gap: 10px; flex: none; }

    /* Sparkline: bars, baseline, last point emphasised; no fabricated line. */
    .spark-wrap { width: 84px; height: 26px; display: inline-flex; align-items: flex-end; gap: 2px; position: relative; }
    .spark-wrap::after { content: ''; position: absolute; left: 0; right: 0; bottom: 0; border-top: 1px dashed var(--q-border-1); }
    .spark-bar { flex: 1; border-radius: 2px 2px 0 0; background: color-mix(in srgb, var(--q-fg-3) 45%, transparent); min-height: 2px; }
    .spark-bar.is-last { background: var(--q-fg-2); }

    /* Provenance badge: official / local / estimate, with full source on hover. */
    .quota-provenance {
      font-size: 10px; font-weight: 600; padding: 1px 5px; border-radius: 4px;
      border: 1px solid var(--q-border-1); color: var(--q-fg-3); background: transparent; white-space: nowrap;
    }

    /* Error card: inline retry plus collapsible detail. */
    .error-actions { display: flex; align-items: center; gap: 8px; flex: none; }
    .error-detail { margin-top: 6px; font-size: var(--q-font-sm); color: var(--q-fg-2); }
    .error-detail summary { cursor: pointer; color: var(--q-fg-3); }
    .error-detail pre { margin: 6px 0 0; white-space: pre-wrap; word-break: break-word; font-size: var(--q-font-xs); color: var(--q-fg-2); }

    /* Single-window groups have nothing to collapse: hide the toggle entirely. */
    .auth-group-block .group-header-title.single-window { cursor: default; }
    .auth-group-block .group-header-title.single-window .group-toggle { display: none; }

    /* Skeleton: three placeholder cards while the first load is in flight. */
    .quota-skeleton { border: 1px solid var(--q-border); border-radius: var(--q-radius); padding: 16px 18px; display: flex; flex-direction: column; gap: 12px; }
    .skeleton-line { height: 12px; border-radius: 6px; background: linear-gradient(90deg, var(--q-bg-1) 25%, var(--q-bg-2) 37%, var(--q-bg-1) 63%); background-size: 400% 100%; animation: q-shimmer 1.4s ease infinite; }
    .skeleton-line.w40 { width: 40%; } .skeleton-line.w70 { width: 70%; } .skeleton-line.w55 { width: 55%; }
    @keyframes q-shimmer { 0% { background-position: 100% 0; } 100% { background-position: 0 0; } }

    /* Settings table: sticky header, hover, readable icon targets. */
    .quota-table thead th { position: sticky; top: 0; z-index: 1; background: var(--q-bg); border-bottom: 1px solid var(--q-border); }
    .quota-table-row:hover { background: var(--q-bg-1); }
    .quota-table-row { border-bottom: 1px solid var(--q-border-1); }
    .quota-switch { vertical-align: middle; }

    /* Drawer: grouped fields and an inline test result. */
    .drawer-section { display: flex; flex-direction: column; gap: 10px; padding: 12px 0; border-top: 1px solid var(--q-border-1); }
    .drawer-section:first-of-type { border-top: none; padding-top: 0; }
    .drawer-section-title { font-size: var(--q-font-sm); font-weight: 700; color: var(--q-fg-2); letter-spacing: 0.02em; }
    .drawer-test-result { font-size: var(--q-font-sm); color: var(--q-fg-2); min-height: 18px; max-width: 100%; white-space: normal; overflow-wrap: anywhere; }
    .drawer-test-result:empty { display: none; }
    .drawer-test-result.ok, .drawer-test-result.err { font-weight: 600; }

    /* Accessibility: visible focus, reduced motion. */
    [data-dsh-quota-view] button:focus-visible,
    [data-dsh-quota-view] input:focus-visible,
    [data-dsh-quota-view] select:focus-visible,
    [data-dsh-quota-view] summary:focus-visible {
      outline: 2px solid var(--q-brand); outline-offset: 2px; border-radius: 4px;
    }
    @media (prefers-reduced-motion: reduce) {
      [data-dsh-quota-view] * { animation-duration: 0.001ms !important; animation-iteration-count: 1 !important; transition-duration: 0.001ms !important; }
    }

    /* Responsive: 1024 -> 2x2 summary, 720 -> compact header/table/rows. */
    /* Spacing: keep the container on a 4px rhythm. */
    .quota-container { gap: 16px; }
    .quota-section { padding: 16px; gap: 10px; }
    .summary-card { padding: 14px 16px; }
    .category-filter-bar { gap: 8px; }
    .auth-title-row { padding-bottom: 2px; }

    @media (prefers-color-scheme: dark) {
      .quota-section,
      .summary-card,
      .quota-pref-card { box-shadow: none; }
      .quota-section,
      .quota-table-row { border-color: var(--q-border-1); }
    }

    @media (max-width: 1024px) {
      .dashboard-summary-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    }
    @media (max-width: 720px) {
      .quota-container { padding: 16px 14px 56px; gap: 14px; }
      .quota-header { align-items: flex-start; }
      .quota-header-actions { width: 100%; justify-content: space-between; margin-left: 0; }
      #btn-refresh { padding: 5px 10px; white-space: nowrap; }
      .auth-title-row { flex-wrap: wrap; }
      .auth-card-meta { width: 100%; justify-content: flex-start; flex-wrap: wrap; row-gap: 4px; }
      .auth-host { max-width: 100%; }
      .quota-table thead { display: none; }
      .quota-table, .quota-table tbody, .quota-table tr, .quota-table td { display: block; width: auto !important; }
      .quota-table tr { padding: 8px 12px; border-bottom: 1px solid var(--q-border-1); }
      .quota-table td { padding: 3px 0; border: none; text-align: left !important; }
      .quota-table td[data-label] { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
      .quota-table td[data-label]::before { content: attr(data-label); color: var(--q-fg-2); font-size: var(--q-font-sm); }
      .quota-table td[data-label='操作'] > div { justify-content: flex-end; }
      .quota-table td[data-label='排序'] { display: none; }
      .quota-table tr { padding: 10px 12px; }
      .quota-table td[data-label] { min-height: 30px; }
      .quota-table td[data-label='服务'] { font-weight: 600; font-size: var(--q-font); }
      .row-sub-label { white-space: normal; overflow: visible; }
    }
    @media (max-width: 480px) {
      .dashboard-summary-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
      .summary-card { padding: 10px 12px; }
      .summary-card-val { font-size: 18px; }
      .quota-title { font-size: 16px; }
      #btn-refresh { font-size: 12px; }
    }

    /* ---- Window tiles: label + large remainder + bar + reset time ---- */
    .official-long-card.q-win-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(230px, 1fr));
      gap: 10px;
      padding: 0;
      border: 0;
      background: transparent;
    }
    .q-win-grid > .card-row {
      display: flex;
      flex-direction: column;
      align-items: stretch;
      gap: 9px;
      min-width: 0;
      padding: 12px 14px;
      border: 1px solid var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.05));
      border-radius: 10px;
      background: var(--dsw-alias-bg-layer-2, rgba(0, 0, 0, 0.04));
      border-bottom-width: 1px;
    }
    .q-win-head {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 10px;
      min-width: 0;
    }
    .q-win-head .row-main-label {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .q-win-pct {
      display: inline-flex;
      align-items: baseline;
      gap: 1px;
      flex: none;
      white-space: nowrap;
      font-variant-numeric: tabular-nums;
    }
    .q-win-pct b {
      font-size: 24px;
      font-weight: 700;
      line-height: 1;
      letter-spacing: -0.02em;
    }
    .q-win-pct i {
      font-style: normal;
      font-size: 12px;
      font-weight: 700;
    }
    .q-win-pct em {
      margin-left: 5px;
      font-style: normal;
      font-size: 11px;
      font-weight: 500;
      color: var(--dsw-alias-label-tertiary, var(--q-fg-3));
    }
    .q-win-bar {
      height: 6px;
      border-radius: 999px;
      background: var(--q-track, rgba(0, 0, 0, 0.08));
      overflow: hidden;
    }
    .q-win-bar > span {
      display: block;
      height: 100%;
      border-radius: inherit;
      transition: width 0.3s ease;
    }
    .q-win-foot {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      min-width: 0;
    }
    .q-win-foot .row-sub-label {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: var(--dsw-alias-label-tertiary, var(--q-fg-3));
      font-size: 11.5px;
    }
    .q-win-grid > .card-row:not(.q-win) {
      flex-direction: row;
      align-items: center;
      justify-content: space-between;
    }
    @media (prefers-reduced-motion: reduce) {
      .q-win-bar > span { transition: none; }
    }
  `
  document.head.appendChild(styleEl)

  // Local UI state
  let settingsSubTab: 'services' | 'preferences' = 'services'
  let activeDrawerTarget: DrawerTarget | null = null
  let isDrawerOpen = false
  let isAddServiceModalOpen = false
  // True while the user has unsaved edits in the panel: background polling must
  // not rebuild the content area and wipe them.
  let settingsDirty = false
  // Nodes appended to document.body by this view (confirm overlays, toast).
  const externalNodes = new Set<HTMLElement>()

  function isEditingInsideContainer(): boolean {
    if (typeof document === 'undefined') return false
    const active = document.activeElement as HTMLElement | null
    if (active === null || !container.contains(active)) return false
    const tag = active.tagName
    return tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA'
  }

  function confirmModal(opts: Parameters<typeof showConfirmModal>[0]): void {
    showConfirmModal(opts, overlay => externalNodes.add(overlay))
  }

  function closeDrawer() {
    isDrawerOpen = false
    activeDrawerTarget = null
    update()
  }

  function openDrawer(target: DrawerTarget) {
    activeDrawerTarget = target
    isDrawerOpen = true
    isAddServiceModalOpen = false
    update()
  }

  function renderDrawerBody(target: DrawerTarget | null, cfg: QuotaConfig, cards: AuthCardItem[]): string {
    if (!target) return ''

    const testRes = target.kind === 'provider' ? controller.getSnapshot().testResults[target.id] : undefined
    const hudMetrics = getAvailableHudMetricsForTarget(target, cards)
    const provId = target.kind === 'custom' ? target.endpoint.id : (target.kind === 'new_custom' ? '' : target.id)
    const selectedMetrics = cfg.floatingHudMetrics
    const hasCustomSelection = Array.isArray(selectedMetrics) && selectedMetrics.some(k => typeof k === 'string' && (k.startsWith(`${provId}::`) || (target.kind === 'provider' && k.startsWith(`${target.id}::`))))

    const isMetricChecked = (key: string): boolean => {
      if (!hasCustomSelection) return true
      if (!Array.isArray(selectedMetrics)) return true
      if (selectedMetrics.includes(`${provId}::__none__`) || (target.kind === 'provider' && selectedMetrics.includes(`${target.id}::__none__`))) return false
      if (selectedMetrics.includes(key)) return true
      if (provId === 'antigravity') {
        const lowerKey = key.toLowerCase()
        const isWeekly = lowerKey.includes('weekly')
        const isArgon = lowerKey.includes('argon')
        const isGemini = !isArgon && lowerKey.includes('gemini')
        const isClaude = lowerKey.includes('claude') || lowerKey.includes('gpt') || lowerKey.includes('3p')
        return selectedMetrics.some(sel => {
          if (typeof sel !== 'string' || !sel.startsWith('antigravity::')) return false
          if (sel.includes('__none__')) return false
          const l = decodeURIComponent(sel).toLowerCase()
          const selWeekly = l.includes('weekly') || l.includes('周')
          const sel5h = l.includes('5h') || l.includes('5-hour') || l.includes('five') || l.includes('5小时')
          const selArgon = l.includes('argon')
          const selGemini = !selArgon && l.includes('gemini')
          const selClaude = l.includes('claude') || l.includes('gpt') || l.includes('3p')

          if (isArgon && selArgon && ((isWeekly && selWeekly) || (!isWeekly && sel5h))) return true
          if (isGemini && selGemini && ((isWeekly && selWeekly) || (!isWeekly && sel5h))) return true
          if (isClaude && selClaude && ((isWeekly && selWeekly) || (!isWeekly && sel5h))) return true
          if (!selArgon && !selGemini && !selClaude && ((isWeekly && selWeekly) || (!isWeekly && sel5h))) return true
          return false
        })
      }
      return false
    }

    const hudMetricsHtml = hudMetrics.length > 0 ? `
      <div class="drawer-hud-section">
        <div class="drawer-hud-header">
          <span style="font-size: 12.5px; font-weight: 600;">悬浮球轮播显示项</span>
          <span style="font-size: 11px; color: var(--dsw-alias-label-tertiary);">勾选需在悬浮球中轮播的指标项</span>
        </div>
        <div class="drawer-hud-list">
          ${hudMetrics.map(m => {
            const isChecked = isMetricChecked(m.key)
            return `
              <label class="hud-metric-checkbox-row">
                <input type="checkbox" class="cb-hud-metric" data-key="${m.key}" ${isChecked ? 'checked' : ''} />
                <span>${m.label}</span>
              </label>
            `
          }).join('')}
        </div>
      </div>
    ` : ''

    const refreshScheduleHtml = provId ? `
      <div class="drawer-refresh-row" style="display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 10px; padding-top: 10px; border-top: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,0.05));">
        <div>
          <span style="font-size: 12.5px; font-weight: 600;">自动刷新</span>
          ${renderHelp('为此服务单独设置后台刷新频率。选择关闭后仍可手动刷新。')}
        </div>
        <select id="drawer-refresh-select" class="quota-input" style="width: 150px;">
          ${refreshScheduleOptions(cfg, provId)}
        </select>
      </div>
    ` : ''

    if (target.kind === 'new_custom' || target.kind === 'custom') {
      const ep = target.kind === 'custom' ? target.endpoint : { id: '', name: '', baseUrl: 'https://api.openai.com', apiKey: '' }
      return `
        <div class="drawer-section">
          <div class="drawer-section-title">连接</div>
        <div style="display: flex; flex-direction: column; gap: 6px;">
          <label style="font-size: 12.5px; font-weight: 600;">显示名称 (自定义) <span style="color: var(--q-error);">*</span></label>
          <input type="text" id="drawer-custom-name-input" class="quota-input" placeholder="例如：NewAPI 分发站 / OneAPI 主池" value="${esc(ep.name || '')}" />
        </div>
        <div style="display: flex; flex-direction: column; gap: 6px;">
          <label style="font-size: 12.5px; font-weight: 600;">Base URL <span style="color: var(--q-error);">*</span></label>
          <input type="text" id="drawer-cust-base" class="quota-input" placeholder="https://api.my-oneapi.com" value="${esc(ep.baseUrl || '')}" />
        </div>
        <div style="display: flex; flex-direction: column; gap: 6px;">
          <label style="font-size: 12.5px; font-weight: 600;">API Key <span style="color: var(--q-error);">*</span></label>
          <div class="quota-input-affix-wrap">
            <input type="password" id="drawer-cust-key" class="quota-input" placeholder="sk-... / Key" value="${esc(ep.apiKey || '')}" />
            <button type="button" class="btn-toggle-eye" data-target="#drawer-cust-key" aria-label="切换密钥显隐" title="切换显隐">👁</button>
          </div>
        </div>
        <div class="drawer-test-row">
          <button type="button" class="quota-btn secondary action btn-drawer-test-cust">测试连接</button>
          <span class="drawer-test-result" id="drawer-test-result" role="status" aria-live="polite"></span>
        </div>
        </div>
        ${refreshScheduleHtml}
        ${hudMetricsHtml}
      `
    }

    const prov = target.id
    const meta = PROVIDER_METAS[prov]
    if (!meta) return ''

    const provConf = (cfg as any)[prov] || {}
    const credInfo = getCredentialInfo(prov, cfg)
    const currentCustomName = cfg.customNames?.[prov] || provConf.name || ''

    let customFieldsHtml = ''

    if (prov === 'cursor') {
      customFieldsHtml = `
        <div style="display: flex; align-items: center; justify-content: space-between; padding: 6px 0;">
          <div>
            <span style="font-size: 12.5px; font-weight: 600;">自动探测本地 state.vscdb</span>
            ${renderHelp('自动读取本地 Cursor 本地数据库免密获取状态')}
          </div>
          <label class="quota-switch">
            <input type="checkbox" id="drawer-cursor-auto" ${provConf.autoDetectLocal !== false ? 'checked' : ''} />
            <span class="quota-switch-slider"></span>
          </label>
        </div>
        <div style="display: flex; flex-direction: column; gap: 6px;">
          <label style="font-size: 12.5px; font-weight: 600;">Session Token (WorkosCursorSessionToken)</label>
          <div class="quota-input-affix-wrap">
            <input type="password" id="drawer-key-input" class="quota-input" placeholder="从浏览器 Cookie 复制 WorkosCursorSessionToken" value="${esc(provConf.sessionToken || '')}" />
            <button type="button" class="btn-toggle-eye" data-target="#drawer-key-input" aria-label="切换密钥显隐" title="切换显隐">👁</button>
          </div>
          <button type="button" class="quota-btn secondary action btn-connect-cursor" style="align-self: flex-start; margin-top: 4px;">从本地 Cursor 提取登录态</button>
        </div>
      `
    } else if (prov === 'antigravity') {
      const agySource = provConf.source === 'cli' || provConf.source === 'cache' ? provConf.source : 'auto'
      customFieldsHtml = `
        <div style="display: flex; flex-direction: column; gap: 6px;">
          <label style="font-size: 12.5px; font-weight: 600;" for="drawer-antigravity-source">数据来源</label>
          <select id="drawer-antigravity-source" class="quota-input">
            <option value="auto" ${agySource === 'auto' ? 'selected' : ''}>自动 (官方 agy CLI 优先，失败回退本地缓存)</option>
            <option value="cli" ${agySource === 'cli' ? 'selected' : ''}>仅官方 agy CLI (推荐)</option>
            <option value="cache" ${agySource === 'cache' ? 'selected' : ''}>仅本地缓存 (agy-powertools)</option>
          </select>
        </div>
        <div style="display: flex; flex-direction: column; gap: 6px;">
          <label style="font-size: 12.5px; font-weight: 600;" for="drawer-antigravity-cli-path">官方 agy CLI 路径 (可选)</label>
          <input type="text" id="drawer-antigravity-cli-path" class="quota-input" placeholder="留空自动探测 PATH / ~/.local/bin/agy" value="${esc(provConf.cliPath || '')}" />
        </div>
        <div style="display: flex; flex-direction: column; gap: 6px;">
          <label style="font-size: 12.5px; font-weight: 600;" for="drawer-antigravity-home-dir">隔离配置目录 HOME (多账号可选)</label>
          <input type="text" id="drawer-antigravity-home-dir" class="quota-input" placeholder="留空使用默认系统登录态" value="${esc(provConf.homeDir || '')}" />
        </div>
        <div style="font-size: 12px; color: var(--dsw-alias-label-secondary); line-height: 1.55; padding: 8px 10px; border-radius: 6px; background: var(--dsw-alias-bg-layer-1, rgba(0,0,0,0.03));">
          为遵守 Google Antigravity 服务条款 §6(a)，本插件不再直连内部接口或保存 Google OAuth 凭据。请先在终端安装官方 <code>agy</code> CLI 并运行 <code>agy</code> 完成登录；未安装 CLI 时可配合 IDE <code>agy-powertools</code> 本地缓存使用。
        </div>
      `
    } else if (prov === 'codex') {
      const isAuthed = Boolean(provConf.oauth?.accessToken)
      customFieldsHtml = `
        <div style="display: flex; align-items: center; justify-content: space-between; padding: 6px 0;">
          <div>
            <span style="font-size: 12.5px; font-weight: 600;">自动探测本地 auth.json</span>
          </div>
          <label class="quota-switch">
            <input type="checkbox" id="drawer-codex-auto" ${provConf.autoDetectLocal !== false ? 'checked' : ''} />
            <span class="quota-switch-slider"></span>
          </label>
        </div>
        <div style="display: flex; align-items: center; gap: 10px; margin-top: 4px;">
          <button type="button" class="quota-btn secondary action btn-login-codex">ChatGPT 授权登录</button>
          <span style="font-size: 12px; color: ${isAuthed ? 'var(--q-success)' : 'var(--dsw-alias-label-tertiary)'}; font-weight: 600;">
            ${isAuthed ? '✓ 已获得授权 Token' : '未登录'}
          </span>
        </div>
        <div style="display: flex; flex-direction: column; gap: 6px; margin-top: 8px;">
          <label style="font-size: 12.5px; font-weight: 600;">手动填入 Access Token (可选)</label>
          <div class="quota-input-affix-wrap">
            <input type="password" id="drawer-key-input" class="quota-input" placeholder="access_token" value="${esc(provConf.oauth?.accessToken || '')}" />
            <button type="button" class="btn-toggle-eye" data-target="#drawer-key-input" aria-label="切换密钥显隐" title="切换显隐">👁</button>
          </div>
        </div>
      `
    } else if (prov === 'github_copilot') {
      customFieldsHtml = `
        <div style="display: flex; align-items: center; justify-content: space-between; padding: 6px 0;">
          <div>
            <span style="font-size: 12.5px; font-weight: 600;">自动探测本地 VS Code 凭据</span>
          </div>
          <label class="quota-switch">
            <input type="checkbox" id="drawer-copilot-auto" ${provConf.autoDetectLocal !== false ? 'checked' : ''} />
            <span class="quota-switch-slider"></span>
          </label>
        </div>
        <div style="display: flex; flex-direction: column; gap: 6px; margin-top: 4px;">
          <label style="font-size: 12.5px; font-weight: 600;">GitHub Token (可选手动填入)</label>
          <div class="quota-input-affix-wrap">
            <input type="password" id="drawer-key-input" class="quota-input" placeholder="gho_... / ghp_..." value="${esc(provConf.token || '')}" />
            <button type="button" class="btn-toggle-eye" data-target="#drawer-key-input" aria-label="切换密钥显隐" title="切换显隐">👁</button>
          </div>
        </div>
      `
    } else {
      customFieldsHtml = `
        <div style="display: flex; flex-direction: column; gap: 6px;">
          <label style="font-size: 12.5px; font-weight: 600;">${meta.keyLabel || 'API Key'} <span style="color: var(--q-error);">*</span></label>
          <div class="quota-input-affix-wrap">
            <input type="password" id="drawer-key-input" class="quota-input" placeholder="${meta.keyPlaceholder || 'API Key'}" value="${esc(provConf.apiKey || '')}" />
            <button type="button" class="btn-toggle-eye" data-target="#drawer-key-input" aria-label="切换密钥显隐" title="切换显隐">👁</button>
          </div>
        </div>
        ${meta.hasGroupId ? `
          <div style="display: flex; flex-direction: column; gap: 6px;">
            <label style="font-size: 12.5px; font-weight: 600;">Group ID</label>
            <input type="text" id="drawer-group-input" class="quota-input" placeholder="Group ID" value="${esc(provConf.groupId || '')}" />
          </div>
        ` : ''}
        ${meta.hasBaseUrl ? `
          <div style="display: flex; flex-direction: column; gap: 6px;">
            <label style="font-size: 12.5px; font-weight: 600;">Base URL (选填)</label>
            <input type="text" id="drawer-base-input" class="quota-input" placeholder="默认: ${meta.defaultBaseUrl || ''}" value="${esc(provConf.baseUrl || '')}" />
          </div>
        ` : ''}
      `
    }

    return `
      <div class="drawer-section">
      <div class="drawer-section-title">连接与凭据</div>
      <div style="display: flex; flex-direction: column; gap: 6px;">
        <label style="font-size: 12.5px; font-weight: 600;">自定义显示名称 (选填)</label>
        <input type="text" id="drawer-custom-name-input" class="quota-input" placeholder="默认: ${meta.name}" value="${esc(currentCustomName)}" />
      </div>

      ${credInfo.isConfigured ? `
        <div class="drawer-info-card">
          <div class="drawer-info-row">
            <span class="drawer-info-label">凭据状态</span>
            <span class="drawer-info-val" style="color: var(--q-success);">● ${credInfo.displayValue}</span>
          </div>
          <div class="drawer-info-row">
            <span class="drawer-info-label">连接测活</span>
            <span class="drawer-info-val" style="color: ${testRes?.ok ? 'var(--q-success)' : (testRes ? 'var(--q-error)' : 'var(--dsw-alias-label-tertiary)')};">
              ${testRes ? (testRes.ok ? `正常 · ${testRes.latencyMs ?? 0}ms` : `异常 · ${testRes.message || '连接失败'}`) : '未测活'}
            </span>
          </div>
        </div>
      ` : ''}

      ${customFieldsHtml}

      ${refreshScheduleHtml}

      <div class="drawer-test-row">
        <button type="button" class="quota-btn secondary action btn-drawer-test">测试连接</button>
        <span class="drawer-test-result" id="drawer-test-result" role="status" aria-live="polite"></span>
      </div>
      </div>

      ${hudMetricsHtml}
    `
  }

  function update() {
    const state = controller.getSnapshot()
    // The overlay only exists while the legacy panel state is open; the host's
    // main slot has no such state and must render as soon as React mounts it.
    if (mode === 'overlay' && !state.panelOpen) return

    // Prevent background polling from destroying active modal and wiping user input
    const modalAlreadyRendered = container.querySelector('#dsh-details-modal-overlay') || container.querySelector('#dsh-add-service-modal-overlay')
    if (modalAlreadyRendered && (isDrawerOpen || isAddServiceModalOpen)) {
      return
    }

    // Polling / focus refresh must not rebuild the content area while the user is
    // editing a field or has unsaved changes: the rebuild resets scroll and inputs.
    if (settingsDirty || isEditingInsideContainer()) {
      return
    }

    // innerHTML replaces the whole subtree, so remember the scroll offset and
    // restore it after the rebuild (the container itself is the scroll box).
    const previousScrollTop = container.scrollTop

    const cfg = state.config || {}
    let contentHtml = ''

    if (state.activeTab === 'overview') {
      // 1. Summary Grid — mutually exclusive buckets, so ok + warn + error = total.
      const totalServices = state.cards.length
      const okServices = state.cards.filter(c => c.status === 'ok').length
      const warnServices = state.cards.filter(c => c.status === 'warn').length
      const errorServices = state.cards.filter(c => c.status === 'error' || c.status === 'disabled').length
      const alarmCount = state.alarms.length
      const disabledCount = state.allCards.filter(c => c.status === 'disabled').length
      const refreshSec = state.config?.refreshIntervalSeconds ?? 60
      const refreshText = refreshSec < 60 ? `${refreshSec} 秒` : `${Math.round(refreshSec / 60)} 分钟`
      const previousDay = totalServices > 0
        ? recordDailySummary({ total: totalServices, ok: okServices, warn: warnServices, error: errorServices })
        : {}

      const summaryGridHtml = `
        <div class="dashboard-summary-grid">
          <div class="summary-card" title="已配置并在看板展示的服务数">
            <span class="summary-card-label">已监控服务</span>
            <span class="summary-card-val">${totalServices}</span>
            <span class="summary-sub">${disabledCount > 0 ? `另有 ${disabledCount} 个未配置` : `每 ${refreshText}刷新`}</span>
          </div>
          <div class="summary-card" title="状态正常且没有告警的服务">
            <span class="summary-card-label">正常运行</span>
            <span class="summary-card-val" style="color: var(--q-success);">${okServices}</span>
            <span class="summary-sub">${renderSummaryDelta(okServices, previousDay.ok, false)}</span>
          </div>
          <div class="summary-card" title="额度低于阈值或窗口耗尽">
            <span class="summary-card-label">告警</span>
            <span class="summary-card-val" style="color: ${warnServices > 0 ? 'var(--q-warn)' : 'var(--q-fg-2)'};">${warnServices}</span>
            <span class="summary-sub">${alarmCount} 条告警 ${renderSummaryDelta(warnServices, previousDay.warn, true)}</span>
          </div>
          <div class="summary-card" title="凭据或网络异常的服务">
            <span class="summary-card-label">异常</span>
            <span class="summary-card-val" style="color: ${errorServices > 0 ? 'var(--q-error)' : 'var(--q-fg-2)'};">${errorServices}</span>
            <span class="summary-sub">${renderSummaryDelta(errorServices, previousDay.error, true)}</span>
          </div>
        </div>
      `

      // 2. Category tabs
      const categories: Array<'all' | ProviderCategory> = ['all', 'domestic_llm', 'ide', 'official_cloud', 'custom_api']
      const categoryTabsHtml = `
        <div class="category-filter-wrap" data-category-wrap>
          <button type="button" class="category-scroll-btn prev" data-scroll="-1" aria-label="向左滚动分类">‹</button>
          <div class="category-filter-bar" role="tablist" aria-label="服务分类">
            ${categories.map(cat => `
              <button class="category-chip ${state.activeCategory === cat ? 'active' : ''}" data-cat="${cat}" role="tab" aria-selected="${state.activeCategory === cat}">
                ${CATEGORY_NAMES[cat]}
              </button>
            `).join('')}
          </div>
          <button type="button" class="category-scroll-btn next" data-scroll="1" aria-label="向右滚动分类">›</button>
        </div>
      `

      // 3. Sections list — skeleton first, then empty state, then cards.
      const skeletonHtml = `
        <div class="quota-skeleton" aria-hidden="true">
          <div class="skeleton-line w40"></div>
          <div class="skeleton-line w70"></div>
          <div class="skeleton-line w55"></div>
        </div>
        <div class="quota-skeleton" aria-hidden="true">
          <div class="skeleton-line w40"></div>
          <div class="skeleton-line w70"></div>
          <div class="skeleton-line w55"></div>
        </div>
        <div class="quota-skeleton" aria-hidden="true">
          <div class="skeleton-line w40"></div>
          <div class="skeleton-line w70"></div>
          <div class="skeleton-line w55"></div>
        </div>
      `
      const sectionsHtml = (state.cards.length === 0 && state.loading)
        ? skeletonHtml
        : state.cards.length === 0
        ? `
          <div style="text-align: center; color: var(--dsw-alias-label-tertiary, #888); padding: 56px 20px; display: flex; flex-direction: column; align-items: center; gap: 10px;">
            <span style="font-size: 15px; font-weight: 600; color: var(--dsw-alias-label-secondary);">暂无可展示的服务</span>
            <span style="font-size: 12.5px; max-width: 400px; line-height: 1.5;">请在「设置」中添加服务并保存凭据，开启「看板」开关后即可在此展示</span>
            <button type="button" class="quota-btn secondary btn-goto-settings" style="margin-top: 8px; padding: 5px 14px; font-size: 12.5px;">前往服务管理</button>
          </div>
        `
        : state.cards.map((card) => {
            const isErr = card.status === 'error' || card.status === 'disabled'
            const isRefreshing = state.refreshingProviders.has(card.id) || state.refreshingProviders.has(card.provider)

            let actionBtn = ''
            if (card.provider === 'codex' && isErr) {
              actionBtn = '<button class="quota-btn action btn-login-codex">登录 OpenAI</button>'
            } else if (card.provider === 'cursor' && isErr) {
              actionBtn = '<button class="quota-btn action btn-login-cursor">连接 Cursor</button>'
            } else if (card.provider === 'antigravity' && isErr) {
              actionBtn = `<button type="button" class="quota-btn action btn-open-drawer" data-id="${esc(card.provider)}" data-custom="false">配置数据源</button>`
            }

            let bodyHtml = ''
            if (isErr) {
              bodyHtml = `
                <div class="official-long-card">
                  <div class="card-row">
                    <div class="row-left-content">
                      <span class="row-main-label" style="color: var(--q-error);">连接失败</span>
                      <span class="row-sub-label">请在设置中检查凭据或网络配置</span>
                      <details class="error-detail">
                        <summary>错误详情</summary>
                        <pre>${esc(card.error || '未返回错误信息')}</pre>
                      </details>
                    </div>
                    <div class="error-actions">
                      <button type="button" class="quota-btn secondary btn-card-retry" data-retry-id="${card.id}" aria-label="重试 ${esc(card.name)}">重试</button>
                      ${actionBtn}
                    </div>
                  </div>
                </div>
              `
            } else {
              bodyHtml = card.groups.map((group, gIdx) => {
                const groupKey = `${card.id}::${group.title}::${gIdx}`
                const isCollapsed = state.collapsedGroups.has(groupKey)

                const rowsHtml = qSortWindows(group.windows).map(win => {
                  const kind = windowQuotaKind(win)
                  const quantified = isQuantified(win)
                  const subText = formatWindowSubtitle(win)

                  // Balance-only windows: show the truthful amount, never a ratio.
                  if (kind === 'balance') {
                    const amountText = typeof win.amountText === 'string' && win.amountText.trim() !== ''
                      ? win.amountText.trim()
                      : '—'
                    const amountColor = amountText === '—'
                      ? 'var(--dsw-alias-label-tertiary, #888)'
                      : 'var(--dsw-alias-label-primary, var(--q-fg))'
                    return `
                      <div class="card-row">
                        <div class="row-left-content">
                          <span class="row-main-label" title="${win.label}">${qZhLabel(win.label)}</span>
                          <span class="row-sub-label" title="${subText}">${subText}</span>
                        </div>
                        <div class="row-right-metric">
                          <div style="display: flex; flex-direction: column; align-items: flex-end; gap: 1px;">
                            <span class="row-amount-number" style="color: ${amountColor};">${amountText}</span>
                            <span class="row-metric-caption">余额</span>
                          </div>
                        </div>
                      </div>
                    `
                  }

                  // Connectivity-only window: no ring, no percentage, no "额度充足".
                  if (kind === 'liveness') {
                    return `
                      <div class="card-row">
                        <div class="row-left-content">
                          <span class="row-main-label" title="${win.label}">${win.label}</span>
                          <span class="row-sub-label" title="${subText}">${subText}</span>
                        </div>
                        <div class="row-right-metric">
                          <span class="quota-kind-badge">仅连通性</span>
                        </div>
                      </div>
                    `
                  }

                  // `unknown`, or a malformed `usage` window without two finite percentages.
                  if (!quantified) {
                    return `
                      <div class="card-row">
                        <div class="row-left-content">
                          <span class="row-main-label" title="${win.label}">${win.label}</span>
                          <span class="row-sub-label" title="${subText}">${subText}</span>
                        </div>
                        <div class="row-right-metric">
                          <span class="row-percent-number is-unknown">—</span>
                        </div>
                      </div>
                    `
                  }

                  const rem = Math.max(0, Math.min(100, Math.round(win.remainingPercent)))
                  const qColor = getQuotaStatusColor(rem)
                  const qLabel = qZhLabel(win.label)
                  // The subtitle already leads with "已用 N%"; the tile shows the
                  // remainder, so drop the duplicated prefix and keep the reset time.
                  const qFoot = String(subText ?? '').replace(/^已用\s*\d+%\s*·\s*/, '')
                  return `
                    <div class="card-row q-win">
                      <div class="q-win-head">
                        <span class="row-main-label" title="${win.label}">${qLabel}</span>
                        <span class="q-win-pct" style="color: ${qColor};"><b>${rem}</b><i>%</i><em>剩余</em></span>
                      </div>
                      <div class="q-win-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${rem}" aria-label="${qLabel} 剩余 ${rem}%">
                        <span style="width: ${rem}%; background: ${qColor};"></span>
                      </div>
                      <div class="q-win-foot">
                        <span class="row-sub-label" title="${subText}">${qFoot}</span>
                        ${renderSparklineSvg(card.sparkline)}
                      </div>
                    </div>
                  `
                }).join('')

                const collapsible = group.windows.length > 1
                return `
                  <div class="auth-group-block">
                    <div class="group-header-title${collapsible ? '' : ' single-window'}"
                      ${collapsible ? `data-group-toggle="${groupKey}" role="button" tabindex="0" aria-expanded="${!isCollapsed}"` : ''}>
                      <span>${esc(group.title)} (${group.windows.length})</span>
                      <span class="group-toggle" style="font-size: 11px; opacity: 0.7;">${isCollapsed ? '展开 ▸' : '收起 ▾'}</span>
                    </div>
                    <div class="official-long-card q-win-grid" style="display: ${isCollapsed ? 'none' : 'grid'};">
                      ${rowsHtml}
                    </div>
                  </div>
                `
              }).join('')
            }

            // Burn rate is derived from percentages, so it only makes sense when at
            // least one window actually carries a real ratio.
            const hasQuantifiedWindow = card.groups.some(g => g.windows.some(w => isQuantified(w)))
            let rateBadge = ''
            if (hasQuantifiedWindow && card.burnRatePerHour && card.burnRatePerHour > 0) {
              rateBadge = `<span style="font-size: 11.5px; color: var(--dsw-alias-label-tertiary);">消耗: ${card.burnRatePerHour}%/h${card.estimatedHoursLeft ? ` · 余约 ${card.estimatedHoursLeft}h` : ''}</span>`
            }
            const staleBadge = card.stale || card.sourceProvenance?.partial
              ? '<span class="quota-kind-badge" title="数据可能已过期或仅部分窗口可用">缓存</span>'
              : ''
            const provenanceBadge = renderProvenanceBadge(card)

            return `
              <div class="quota-section" data-card-id="${card.id}">
                <div class="auth-title-row">
                  <div class="auth-title-main">
                    <div class="auth-section-title">
                      <span class="service-title" title="${esc(card.name)}">${card.name}</span>
                      ${provenanceBadge}
                      ${staleBadge}
                    </div>
                  </div>
                  <div class="auth-card-meta">
                    ${rateBadge}
                    ${card.account ? `<span class="auth-host" title="${esc(card.account)}">${esc(card.account)}</span>` : ''}
                    <button class="btn-card-refresh ${isRefreshing ? 'spinning' : ''}" data-refresh-id="${card.id}" aria-label="刷新 ${esc(card.name)}" title="刷新此服务">${REFRESH_ICON_SVG}</button>
                    ${actionBtn}
                  </div>
                </div>
                ${bodyHtml}
              </div>
            `
          }).join('')

      contentHtml = `
        ${summaryGridHtml}
        ${categoryTabsHtml}
        ${sectionsHtml}
      `
    } else {
      // Settings Tab
      const orderList = cfg.providerOrder && cfg.providerOrder.length > 0 ? cfg.providerOrder : Object.keys(PROVIDER_METAS)
      const enabledProviders = new Set(cfg.enabledProviders || [])
      const hudProviders = new Set(cfg.floatingHudProviders || cfg.enabledProviders || [])

      // Filter only configured items for display
      interface ServiceRowItem {
        id: string
        name: string
        isCustom: boolean
        customIndex?: number
        displayValue: string
      }

      const configuredItems: ServiceRowItem[] = []

      // Custom endpoints
      if (Array.isArray(cfg.custom_compatible)) {
        cfg.custom_compatible.forEach((cust, idx) => {
          const info = getCredentialInfo(cust.id, cfg)
          if (info.isConfigured) {
            configuredItems.push({
              id: cust.id,
              name: getServiceDisplayName(cust.id, cfg, cust.name || `中转站 #${idx + 1}`),
              isCustom: true,
              customIndex: idx,
              displayValue: info.displayValue,
            })
          }
        })
      }

      // Builtin providers
      for (const [id, meta] of Object.entries(PROVIDER_METAS)) {
        const info = getCredentialInfo(id, cfg)
        if (info.isConfigured) {
          configuredItems.push({
            id,
            name: getServiceDisplayName(id, cfg, meta.name),
            isCustom: false,
            displayValue: info.displayValue,
          })
        }
      }

      // Sort items: Chosen for dashboard on top, unchosen at bottom; then by providerOrder
      configuredItems.sort((a, b) => {
        const aChosen = enabledProviders.has(a.id)
        const bChosen = enabledProviders.has(b.id)
        if (aChosen && !bChosen) return -1
        if (!aChosen && bChosen) return 1
        const idxA = orderList.indexOf(a.id)
        const idxB = orderList.indexOf(b.id)
        return (idxA === -1 ? 999 : idxA) - (idxB === -1 ? 999 : idxB)
      })

      if (settingsSubTab === 'services') {
        let tableBodyContent = ''
        if (configuredItems.length === 0) {
          tableBodyContent = `
            <tr>
              <td colspan="6" style="text-align: center; color: var(--dsw-alias-label-tertiary); padding: 42px 14px;">
                暂无已添加的服务，请点击右上角「+ 添加服务」开始接入平台
              </td>
            </tr>
          `
        } else {
          tableBodyContent = configuredItems.map((item) => {
            const isDashOn = enabledProviders.has(item.id)
            const isHudOn = hudProviders.has(item.id)

            return `
              <tr class="quota-table-row" data-service-id="${item.id}">
                <td style="width: 28px; text-align: center;" data-label="排序">
                  <span class="sort-drag-handle" draggable="true" title="按住拖动排序">
                    <svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor" style="pointer-events: none;">
                      <path d="M5 4a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0zm6 0a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0zm-6 4a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0zm6 0a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0zm-6 4a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0zm6 0a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0z"/>
                    </svg>
                  </span>
                </td>
                <td data-label="服务">
                  <div class="service-name-cell" data-id="${item.id}" data-custom="${item.isCustom ? 'true' : 'false'}" data-idx="${item.customIndex ?? ''}" title="点击打开详细设置">
                    <span>${item.name}</span>
                    ${item.isCustom ? '<span style="font-size: 10px; background: var(--q-bg-1); color: var(--q-fg-2); border: 1px solid var(--q-border-1); padding: 1px 5px; border-radius: 4px; font-weight: 500;">中转</span>' : ''}
                  </div>
                </td>
                <td style="width: 72px; text-align: center;" data-label="看板">
                  <label class="quota-switch" title="在监控看板中展示">
                    <input type="checkbox" class="switch-dashboard cb-show-dashboard" data-id="${item.id}" aria-label="在监控看板展示 ${esc(item.name)}" ${isDashOn ? 'checked' : ''} />
                    <span class="quota-switch-slider"></span>
                  </label>
                </td>
                <td style="width: 72px; text-align: center;" data-label="悬浮球">
                  <label class="quota-switch" title="在桌面悬浮球轮播中展示">
                    <input type="checkbox" class="switch-hud cb-show-hud" data-id="${item.id}" aria-label="在悬浮球展示 ${esc(item.name)}" ${isHudOn ? 'checked' : ''} />
                    <span class="quota-switch-slider"></span>
                  </label>
                </td>
                <td style="width: 138px; text-align: center;" data-label="自动刷新">
                  <select class="quota-input service-refresh-select" data-id="${item.id}" aria-label="${esc(item.name)}自动刷新" style="width: 128px; padding: 4px 6px;">
                    ${refreshScheduleOptions(cfg, item.id)}
                  </select>
                </td>
                <td style="width: 108px; text-align: right;" data-label="操作">
                  <div style="display: inline-flex; align-items: center; gap: 4px;">
                    <!-- Small colorless lightning icon for test connection -->
                    <button type="button" class="quota-icon-btn btn-row-test" data-id="${item.id}" aria-label="测试连接 ${esc(item.name)}" title="测试连接">
                      <svg width="13.5" height="13.5" viewBox="0 0 16 16" fill="currentColor" style="pointer-events: none;">
                        <path d="M8.5 1.5a.5.5 0 0 0-.915-.294l-5 7a.5.5 0 0 0 .415.794h3.75l-1.25 5.5a.5.5 0 0 0 .915.294l5-7a.5.5 0 0 0-.415-.794H7.25l1.25-5.5z"/>
                      </svg>
                    </button>
                    <!-- Small gear icon for edit & details -->
                    <button type="button" class="quota-icon-btn btn-open-drawer" data-id="${item.id}" data-custom="${item.isCustom ? 'true' : 'false'}" data-idx="${item.customIndex ?? ''}" aria-label="详细设置 ${esc(item.name)}" title="详细设置">
                      <svg width="13.5" height="13.5" viewBox="0 0 16 16" fill="currentColor" style="pointer-events: none;">
                        <path d="M9.405 1.05c-.413-1.4-2.397-1.4-2.81 0l-.1.34a1.464 1.464 0 0 1-2.105.872l-.31-.17c-1.283-.698-2.686.705-1.987 1.987l.169.311c.446.82.023 1.841-.872 2.105l-.34.1c-1.4.413-1.4 2.397 0 2.81l.34.1a1.464 1.464 0 0 1 .872 2.105l-.17.31c-.698 1.283.705 2.686 1.987 1.987l.311-.169a1.464 1.464 0 0 1 2.105.872l.1.34c.413 1.4 2.397 1.4 2.81 0l.1-.34a1.464 1.464 0 0 1 2.105-.872l.31.17c1.283.698 2.686-.705 1.987-1.987l-.169-.311a1.464 1.464 0 0 1 .872-2.105l.34-.1c1.4-.413 1.4-2.397 0-2.81l-.34-.1a1.464 1.464 0 0 1-.872-2.105l.17-.31c.698-1.283-.705-2.686-1.987-1.987l-.311.169a1.464 1.464 0 0 1-2.105-.872l-.1-.34zM8 10.93a2.929 2.929 0 1 1 0-5.86 2.929 2.929 0 0 1 0 5.858z"/>
                      </svg>
                    </button>
                    <!-- Small trash icon for delete -->
                    <button type="button" class="quota-icon-btn danger btn-row-delete" data-id="${item.id}" data-custom="${item.isCustom ? 'true' : 'false'}" data-idx="${item.customIndex ?? ''}" aria-label="删除 ${esc(item.name)}" title="删除凭据">
                      <svg width="13.5" height="13.5" viewBox="0 0 16 16" fill="currentColor" style="pointer-events: none;">
                        <path d="M5.5 5.5A.5.5 0 0 1 6 6v6a.5.5 0 0 1-1 0V6a.5.5 0 0 1 .5-.5zm2.5 0a.5.5 0 0 1 .5.5v6a.5.5 0 0 1-1 0V6a.5.5 0 0 1 .5-.5zm3 .5a.5.5 0 0 0-1 0v6a.5.5 0 0 0 1 0V6z"/>
                        <path fill-rule="evenodd" d="M14.5 3a1 1 0 0 1-1 1H13v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V4h-.5a1 1 0 0 1-1-1V2a1 1 0 0 1 1-1H6a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1h3.5a1 1 0 0 1 1 1v1zM4.118 4 4 4.059V13a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1V4.059L11.882 4H4.118zM2.5 3V2h11v1h-11z"/>
                      </svg>
                    </button>
                  </div>
                </td>
              </tr>
            `
          }).join('')
        }

        contentHtml = `
          <div class="quota-settings-nav">
            <div class="quota-segmented">
              <button type="button" class="quota-segmented-btn active" data-subtab="services">
                已添加服务
                <span class="quota-count-pill">${configuredItems.length}</span>
              </button>
              <button type="button" class="quota-segmented-btn" data-subtab="preferences">
                偏好与告警设置
              </button>
            </div>
            <div style="display: flex; gap: 8px; align-items: center;">
              <button type="button" class="quota-btn action btn-add-service">+ 添加服务</button>
              <button type="button" class="quota-btn secondary action btn-test-all" ${state.testingAll ? 'disabled' : ''}>
                ${state.testingAll ? '<span class="q-btn-spinner" aria-hidden="true"></span><span>测活中…</span>' : '一键全部测活'}
              </button>
            </div>
          </div>

          <div class="quota-table-wrap">
            <table class="quota-table">
              <thead>
                <tr>
                  <th style="width: 28px;"></th>
                  <th>服务名称</th>
                  <th style="width: 72px; text-align: center;">看板</th>
                  <th style="width: 72px; text-align: center;">悬浮球</th>
                  <th style="width: 138px; text-align: center;">自动刷新</th>
                  <th style="width: 108px; text-align: right;">操作</th>
                </tr>
              </thead>
              <tbody>
                ${tableBodyContent}
              </tbody>
            </table>
          </div>
        `
      } else {
        // Preferences & Alerts Sub-tab
        const showHud = cfg.showFloatingHud !== false
        const enableNotify = cfg.enableNotification !== false
        const alarmThreshold = cfg.alarmThresholdPercent ?? 15
        const selectedSec = cfg.refreshIntervalSeconds ?? 60

        contentHtml = `
          <div class="quota-settings-nav">
            <div class="quota-segmented">
              <button type="button" class="quota-segmented-btn" data-subtab="services">
                已添加服务
                <span class="quota-count-pill">${configuredItems.length}</span>
              </button>
              <button type="button" class="quota-segmented-btn active" data-subtab="preferences">
                偏好与告警设置
              </button>
            </div>
          </div>

          <form id="quota-pref-form" style="display: flex; flex-direction: column; gap: 14px;">
            <!-- HUD Card -->
            <div class="quota-pref-card">
              <div class="pref-card-header">
                <span>桌面悬浮环 (HUD)</span>
                <label class="quota-switch">
                  <input type="checkbox" id="pref-hud-switch" ${showHud ? 'checked' : ''} />
                  <span class="quota-switch-slider"></span>
                </label>
              </div>
              <span style="font-size: 12px; color: var(--dsw-alias-label-secondary); line-height: 1.5;">
                在界面右侧显示可拖动的环形额度指示器，支持实时轮播速览各模型余量并自动贴边吸附。
              </span>
            </div>

            <!-- Alerts Card -->
            <div class="quota-pref-card">
              <div class="pref-card-header">
                <span>告警与通知 (Notification)</span>
                <label class="quota-switch">
                  <input type="checkbox" id="pref-notify-switch" ${enableNotify ? 'checked' : ''} />
                  <span class="quota-switch-slider"></span>
                </label>
              </div>
              <span style="font-size: 12px; color: var(--dsw-alias-label-secondary); line-height: 1.5;">
                当模型额度低于警戒阈值或连接失效时触发系统级桌面气泡通知。
              </span>
              <div class="pref-card-row" style="border-top: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,0.05)); padding-top: 10px;">
                <div>
                  <span style="font-size: 12.5px; font-weight: 600;">低额度警戒阈值</span>
                  ${renderHelp('当剩余额度百分比低于此数值时触发警告徽章与系统通知')}
                </div>
                <div style="display: flex; align-items: center; gap: 10px;">
                  <input type="range" id="pref-alarm-slider" min="5" max="50" step="5" value="${esc(alarmThreshold)}" style="width: 140px; cursor: pointer;" />
                  <span id="pref-alarm-val" style="font-size: 13px; font-weight: 700; color: var(--q-success); min-width: 36px;">${alarmThreshold}%</span>
                </div>
              </div>
            </div>

            <!-- Network & Refresh Card -->
            <div class="quota-pref-card">
              <div class="pref-card-header">
                <span>网络代理与自动刷新</span>
              </div>
              <div class="pref-card-row">
                <div>
                  <span style="font-size: 12.5px; font-weight: 600;">定时自动刷新频率</span>
                </div>
                <select id="pref-refresh-select" class="quota-input" style="width: 160px;">
                  <option value="10" ${selectedSec === 10 ? 'selected' : ''}>每 10 秒</option>
                  <option value="30" ${selectedSec === 30 ? 'selected' : ''}>每 30 秒</option>
                  <option value="60" ${selectedSec === 60 ? 'selected' : ''}>每 1 分钟 (推荐)</option>
                  <option value="120" ${selectedSec === 120 ? 'selected' : ''}>每 2 分钟</option>
                  <option value="300" ${selectedSec === 300 ? 'selected' : ''}>每 5 分钟</option>
                  <option value="600" ${selectedSec === 600 ? 'selected' : ''}>每 10 分钟</option>
                </select>
              </div>
              <div style="display: flex; flex-direction: column; gap: 6px; border-top: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,0.05)); padding-top: 10px;">
                <span style="font-size: 12.5px; font-weight: 600;">网络代理 (HTTP Proxy)</span>
                <input type="text" id="pref-proxy-input" class="quota-input" placeholder="例如: http://127.0.0.1:7890 (留空直连)" value="${esc(cfg.httpProxy || '')}" />
              </div>
            </div>

            <!-- Backup & Restore Card -->
            <div class="quota-pref-card">
              <div class="pref-card-header">
                <span>配置备份与跨机迁移</span>
              </div>
              <span style="font-size: 12px; color: var(--dsw-alias-label-secondary); line-height: 1.5;">
                支持将当前所有 Provider 凭据、偏好设置及自定义中转站导出为 JSON 文件，或从已有备份中快速导入恢复。
              </span>
              <div style="display: flex; gap: 8px; flex-wrap: wrap; margin-top: 10px; padding-top: 10px; border-top: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,0.05));">
                <button type="button" class="quota-btn secondary" id="btn-export-safe">导出脱敏备份</button>
                <button type="button" class="quota-btn secondary" id="btn-export-full">导出完整结构 (凭据仍脱敏)</button>
                <button type="button" class="quota-btn secondary" id="btn-import-config">导入配置文件</button>
                <input type="file" id="input-import-file" accept=".json" style="display: none;" />
              </div>
            </div>

            <div style="display: flex; justify-content: flex-end; margin-top: 4px;">
              <button type="submit" class="quota-btn">保存偏好设置</button>
            </div>
          </form>
        `
      }
    }

    // Drawer Title
    let drawerTitle = '配置凭据'
    let isDrawerTargetConfigured = false
    if (activeDrawerTarget) {
      if (activeDrawerTarget.kind === 'new_custom') {
        drawerTitle = '添加自定义中转站'
      } else if (activeDrawerTarget.kind === 'custom') {
        drawerTitle = `编辑 · ${activeDrawerTarget.endpoint.name}`
        isDrawerTargetConfigured = true
      } else {
        const meta = PROVIDER_METAS[activeDrawerTarget.id]
        if (meta) {
          const currentCustomName = cfg.customNames?.[activeDrawerTarget.id] || (cfg as any)[activeDrawerTarget.id]?.name
          drawerTitle = currentCustomName || meta.name
          isDrawerTargetConfigured = getCredentialInfo(activeDrawerTarget.id, state.config || {}).isConfigured
        }
      }
    }

    // Add service modal content (unconfigured providers)
    let addServiceModalHtml = ''
    if (isAddServiceModalOpen) {
      const unconfigured = Object.entries(PROVIDER_METAS).filter(([id]) => !getCredentialInfo(id, state.config || {}).isConfigured)
      const optionsHtml = unconfigured.map(([id, meta]) => `
        <div class="add-service-option" data-id="${id}">
          <span class="add-service-option-name">${meta.name}</span>
          <span style="font-size: 11px; color: var(--q-success); font-weight: 600;">+ 配置</span>
        </div>
      `).join('')

      addServiceModalHtml = `
        <div id="dsh-add-service-overlay" class="dsh-quota-modal-overlay">
          <div class="dsh-quota-modal" style="max-width: 460px;">
            <div style="display: flex; justify-content: space-between; align-items: center;">
              <div class="dsh-quota-modal-title">选择要添加的服务</div>
              <button type="button" class="btn-drawer-close btn-close-add-modal" aria-label="关闭添加服务" style="font-size: 16px;">✕</button>
            </div>
            <div class="add-service-modal">
              ${optionsHtml || '<div style="grid-column: span 2; text-align: center; color: var(--dsw-alias-label-tertiary); padding: 20px 0;">已添加所有支持的官方服务</div>'}
            </div>
            <div style="border-top: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,0.06)); padding-top: 10px; display: flex; justify-content: space-between; align-items: center;">
              <button type="button" class="quota-btn secondary action btn-modal-add-custom">+ 自定义 OneAPI / NewAPI 中转</button>
              <button type="button" class="quota-btn secondary action btn-close-add-modal">取消</button>
            </div>
          </div>
        </div>
      `
    }

    // Detailed settings modal content
    let detailsModalHtml = ''
    if (isDrawerOpen && activeDrawerTarget) {
      const cards = state.allCards && state.allCards.length > 0 ? state.allCards : state.cards
      detailsModalHtml = `
        <div id="dsh-details-modal-overlay" class="dsh-quota-modal-overlay">
          <div class="dsh-quota-modal dsh-details-modal">
            <div class="dsh-modal-header">
              <div class="dsh-drawer-title-wrap">
                <span class="dsh-drawer-title">${drawerTitle}</span>
                <span style="font-size: 11.5px; color: var(--dsw-alias-label-secondary); margin-left: 2px;">详细设置</span>
              </div>
              <button type="button" class="btn-drawer-close btn-close-details-modal" aria-label="关闭设置抽屉" title="关闭 (Esc)">✕</button>
            </div>
            <div class="dsh-drawer-body">
              ${renderDrawerBody(activeDrawerTarget, cfg, cards)}
            </div>
            <div class="dsh-drawer-footer">
              <button type="button" class="quota-btn danger btn-drawer-delete" style="display: ${isDrawerTargetConfigured ? 'inline-block' : 'none'};">删除凭据</button>
              <div style="display: flex; gap: 8px; margin-left: auto;">
                <button type="button" class="quota-btn secondary btn-drawer-cancel">取消</button>
                <button type="button" class="quota-btn btn-drawer-save">保存并生效</button>
              </div>
            </div>
          </div>
        </div>
      `
    }

    const lastUpdatedClock = formatClockTime(state.lastUpdated)
    const headerRefresh = getHeaderRefreshStatus(
      state.config,
      state.allCards.length > 0 ? state.allCards : state.cards,
    )
    const headerRefreshSec = headerRefresh.seconds && headerRefresh.seconds > 0
      ? headerRefresh.seconds
      : 60
    const dataAgeMs = state.lastUpdated > 0 ? Date.now() - state.lastUpdated : 0
    const dataIsStale = headerRefresh.mode !== 'manual'
      && state.lastUpdated > 0
      && dataAgeMs > Math.max(120000, headerRefreshSec * 2000)
    const relativeUpdated = formatRelativeTime(state.lastUpdated)
    const lastUpdatedLabel = lastUpdatedClock !== ''
      ? `最后更新 ${lastUpdatedClock}${relativeUpdated !== '' ? `（${relativeUpdated}）` : ''}`
      : '尚未更新'
    const headerRefreshLabel = headerRefreshSec < 60 ? `${headerRefreshSec} 秒` : `${Math.round(headerRefreshSec / 60)} 分钟`
    const headerRefreshText = headerRefresh.mode === 'manual'
      ? '手动刷新 · 打开时更新'
      : headerRefresh.mode === 'mixed'
        ? '按服务设置刷新'
        : `每 ${headerRefreshLabel}刷新`
    const errorBannerHtml = state.error
      ? `
        <div class="quota-error-banner" role="alert">
          <span style="flex: none; font-weight: 600;">⚠ 刷新失败</span>
          <span class="quota-error-text" title="${esc(state.error)}">${esc(state.error)}</span>
          ${lastUpdatedClock !== '' ? `<span class="quota-error-time">显示 ${lastUpdatedClock} 的缓存数据</span>` : ''}
          <button type="button" class="quota-btn secondary btn-retry-refresh" style="flex: none; padding: 3px 10px; font-size: 11.5px;">重试</button>
        </div>
      `
      : ''

    container.innerHTML = `
      <div class="quota-container">
        <div class="quota-header">
          <div class="quota-title">
            <span>AI 额度监控</span>
            <span class="quota-version-tag">v${PLUGIN_VERSION}</span>
            <span class="quota-updated-tag${dataIsStale ? ' is-stale' : ''}" role="status"
              title="${dataIsStale ? '数据超过两个刷新周期未更新，可能已过期' : '数据最后更新时间'}">${lastUpdatedLabel}${dataIsStale ? ' · 可能已过期' : ''}</span>
            <span class="quota-refresh-interval" data-goto-prefs role="button" tabindex="0" title="前往偏好设置">${headerRefreshText}</span>
            ${state.loading ? '<span class="quota-refresh-interval" role="status">正在刷新…</span>' : ''}
          </div>
          <div class="quota-header-actions">
            <div class="quota-tabs" role="tablist" aria-label="监控面板切换">
              <button id="tab-overview" role="tab" aria-selected="${state.activeTab === 'overview'}" class="quota-tab-btn ${state.activeTab === 'overview' ? 'active' : ''}">监控看板</button>
              <button id="tab-settings" role="tab" aria-selected="${state.activeTab === 'settings'}" class="quota-tab-btn ${state.activeTab === 'settings' ? 'active' : ''}">设置</button>
            </div>
            <button id="btn-refresh" class="quota-btn secondary ${state.loading ? 'spinning' : ''}" aria-label="${state.loading ? '刷新中' : '全部刷新'}" title="全部刷新" aria-busy="${state.loading}" ${state.loading ? 'disabled' : ''}>
              ${REFRESH_ICON_SVG}<span class="btn-label">${state.loading ? '刷新中…' : '全部刷新'}</span>
            </button>
          </div>
        </div>
        ${errorBannerHtml}
        ${contentHtml}
      </div>

      ${addServiceModalHtml}
      ${detailsModalHtml}
    `

    // Restore the scroll offset the user had before this (polling-driven) rebuild.
    if (previousScrollTop > 0) container.scrollTop = previousScrollTop

    // Navigation events
    container.querySelector('#tab-overview')?.addEventListener('click', () => controller.setTab('overview'))
    container.querySelector('#tab-settings')?.addEventListener('click', () => controller.setTab('settings'))
    const announceRefresh = (): void => {
      const err = controller.getSnapshot().error
      showToast(err ? `刷新失败：${err}` : '刷新完成', err ? 'error' : 'success')
    }
    container.querySelector('#btn-refresh')?.addEventListener('click', async () => {
      await controller.refresh(true)
      announceRefresh()
    })
    container.querySelector('.btn-retry-refresh')?.addEventListener('click', async () => {
      await controller.refresh(true)
      announceRefresh()
    })
    container.querySelector('.btn-goto-settings')?.addEventListener('click', () => controller.setTab('settings'))

    // Overview: Category chips & Accordions
    container.querySelectorAll('.category-chip').forEach(chip => {
      chip.addEventListener('click', () => {
        const cat = chip.getAttribute('data-cat') as any
        if (cat) controller.setCategory(cat)
      })
    })
    container.querySelectorAll('[data-group-toggle]').forEach(el => {
      el.addEventListener('click', () => {
        const key = el.getAttribute('data-group-toggle')
        if (key) controller.toggleGroupCollapse(key)
      })
    })
    container.querySelectorAll('.btn-card-refresh').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation()
        const id = btn.getAttribute('data-refresh-id')
        if (!id) return
        await controller.refreshSingle(id)
        announceRefresh()
      })
    })
    container.querySelectorAll('.btn-card-retry').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation()
        const id = btn.getAttribute('data-retry-id')
        if (!id) return
        await controller.refreshSingle(id)
        announceRefresh()
      })
    })
    container.querySelectorAll('[data-group-toggle]').forEach(el => {
      el.addEventListener('keydown', (event: Event) => {
        const keyboard = event as KeyboardEvent
        if (keyboard.key !== 'Enter' && keyboard.key !== ' ') return
        keyboard.preventDefault()
        const key = el.getAttribute('data-group-toggle')
        if (key) controller.toggleGroupCollapse(key)
      })
    })
    const gotoPrefs = (): void => {
      controller.setTab('settings')
    }
    container.querySelectorAll('[data-goto-prefs]').forEach(el => {
      el.addEventListener('click', gotoPrefs)
      el.addEventListener('keydown', (event: Event) => {
        const keyboard = event as KeyboardEvent
        if (keyboard.key !== 'Enter' && keyboard.key !== ' ') return
        keyboard.preventDefault()
        gotoPrefs()
      })
    })
    // Category strip: keep the edge fades and arrows in sync with the scroll box.
    const categoryWrap = container.querySelector('[data-category-wrap]') as HTMLElement | null
    const categoryBar = categoryWrap?.querySelector('.category-filter-bar') as HTMLElement | null
    if (categoryWrap !== null && categoryBar !== null) {
      const syncCategoryEdges = (): void => {
        const overflow = categoryBar.scrollWidth - categoryBar.clientWidth > 2
        categoryWrap.classList.toggle('can-scroll-left', overflow && categoryBar.scrollLeft > 2)
        categoryWrap.classList.toggle('can-scroll-right', overflow && categoryBar.scrollLeft + categoryBar.clientWidth < categoryBar.scrollWidth - 2)
      }
      categoryWrap.querySelectorAll('.category-scroll-btn').forEach(btn => {
        btn.addEventListener('click', (event) => {
          event.stopPropagation()
          const direction = Number(btn.getAttribute('data-scroll') || '1')
          categoryBar.scrollBy({ left: direction * Math.max(120, categoryBar.clientWidth * 0.6), behavior: 'smooth' })
        })
      })
      categoryBar.addEventListener('scroll', syncCategoryEdges, { passive: true })
      window.setTimeout(syncCategoryEdges, 0)
    }

    // Settings Sub-tab switching
    container.querySelectorAll('.quota-segmented-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const sub = btn.getAttribute('data-subtab') as any
        if (sub && sub !== settingsSubTab) {
          settingsSubTab = sub
          update()
        }
      })
    })

    // Add Service Modal trigger & handlers
    container.querySelector('.btn-add-service')?.addEventListener('click', () => {
      isAddServiceModalOpen = true
      update()
    })
    container.querySelectorAll('.btn-close-add-modal').forEach(btn => {
      btn.addEventListener('click', () => {
        isAddServiceModalOpen = false
        update()
      })
    })
    container.querySelector('#dsh-add-service-overlay')?.addEventListener('click', (e) => {
      if (e.target === container.querySelector('#dsh-add-service-overlay')) {
        isAddServiceModalOpen = false
        update()
      }
    })
    container.querySelectorAll('.add-service-option').forEach(opt => {
      opt.addEventListener('click', () => {
        const id = opt.getAttribute('data-id')
        if (id) openDrawer({ kind: 'provider', id })
      })
    })
    container.querySelector('.btn-modal-add-custom')?.addEventListener('click', () => {
      openDrawer({ kind: 'new_custom' })
    })

    // Services Table: Open Detailed Settings (on gear icon OR clicking service name)
    container.querySelectorAll('.btn-open-drawer, .service-name-cell').forEach(el => {
      el.addEventListener('click', (e) => {
        e.stopPropagation()
        const isCustom = el.getAttribute('data-custom') === 'true' || el.closest('[data-custom]')?.getAttribute('data-custom') === 'true'
        const id = el.getAttribute('data-id') || el.closest('[data-id]')?.getAttribute('data-id')
        const currentCfg = controller.getSnapshot().config || {}
        if (isCustom) {
          const idxRaw = el.getAttribute('data-idx') || el.closest('[data-idx]')?.getAttribute('data-idx')
          const idx = Number(idxRaw)
          const ep = currentCfg.custom_compatible?.[idx]
          if (ep) openDrawer({ kind: 'custom', endpoint: ep, index: idx })
        } else if (id) {
          openDrawer({ kind: 'provider', id })
        }
      })
    })

    // Services Table: Single row Test button with Toast & spinning animation (Monochrome lightning bolt)
    container.querySelectorAll('.btn-row-test').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation()
        const id = btn.getAttribute('data-id')
        if (!id) return
        btn.classList.add('spinning')
        try {
          const isCustom = id.startsWith('custom_')
          let res
          if (isCustom) {
            const ep = (controller.getSnapshot().config?.custom_compatible || []).find(c => c.id === id)
            const accountConfig: AccountConfigItem | undefined = ep === undefined ? undefined : {
              id: ep.id,
              provider: 'custom_api',
              name: ep.name,
              apiKey: ep.apiKey,
              baseUrl: ep.baseUrl,
              extra: { balancePath: ep.balancePath },
            }
            res = await controller.testConnection('custom_api', accountConfig)
          } else {
            res = await controller.testConnection(id)
          }
          const targetName = getServiceDisplayName(id, controller.getSnapshot().config || {}, PROVIDER_METAS[id]?.name || id)
          showToast(res.ok ? `${targetName}: 连接成功 (${res.latencyMs ?? 0}ms)` : `${targetName}: 连接失败 (${res.message})`, res.ok ? 'success' : 'error')
        } finally {
          btn.classList.remove('spinning')
        }
      })
    })

    // Services Table: Single row Delete button
    container.querySelectorAll('.btn-row-delete').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation()
        const isCustom = btn.getAttribute('data-custom') === 'true'
        const id = btn.getAttribute('data-id')
        const currentCfg = controller.getSnapshot().config || {}
        if (isCustom) {
          const idx = Number(btn.getAttribute('data-idx'))
          const ep = currentCfg.custom_compatible?.[idx]
          if (!ep) return
          confirmModal({
            title: '确认删除中转站',
            content: `确定要删除「${ep.name}」吗？删除后将从列表中彻底移除。`,
            confirmText: '确认删除',
            onConfirm: async () => {
              const endpoints = [...(currentCfg.custom_compatible || [])]
              endpoints.splice(idx, 1)
              const enabledProviders = (currentCfg.enabledProviders || []).filter(x => x !== ep.id)
              const floatingHudProviders = (currentCfg.floatingHudProviders || []).filter(x => x !== ep.id)
              const providerOrder = (currentCfg.providerOrder || []).filter(x => x !== ep.id)
              try {
                await controller.saveConfig({
                  ...currentCfg,
                  custom_compatible: endpoints,
                  enabledProviders,
                  floatingHudProviders,
                  providerOrder,
                })
                showToast('中转站已删除', 'success')
              } catch (err: any) {
                showToast(`删除失败: ${err.message}`, 'error')
              }
            },
          })
        } else if (id) {
          const meta = PROVIDER_METAS[id]
          const displayName = getServiceDisplayName(id, currentCfg, meta?.name || id)
          confirmModal({
            title: '确认清除凭据',
            content: `确定要清除「${displayName}」的凭据吗？删除后该服务将从列表中移除。`,
            confirmText: '确认清除',
            onConfirm: async () => {
              const enabledProviders = (currentCfg.enabledProviders || []).filter(x => x !== id)
              const floatingHudProviders = (currentCfg.floatingHudProviders || []).filter(x => x !== id)
              const clearObj: Record<string, any> = { enabled: false }
              if (id === 'cursor') { clearObj.sessionToken = ''; clearObj.autoDetectLocal = false }
              else if (id === 'antigravity') {
                clearObj.source = 'auto'
                clearObj.cliPath = ''
                clearObj.homeDir = ''
                clearObj.cachePath = ''
              }
              else if (id === 'codex') { clearObj.oauth = null; clearObj.autoDetectLocal = false }
              else if (id === 'github_copilot') { clearObj.token = ''; clearObj.autoDetectLocal = false }
              else { clearObj.apiKey = ''; clearObj.baseUrl = '' }

              const prevProvCfg =
                id === 'antigravity'
                  ? (() => {
                      const { oauth: _oauth, autoDetectLocal: _auto, ...rest } = ((currentCfg as any)[id] || {}) as Record<string, any>
                      return rest
                    })()
                  : (currentCfg as any)[id]

              try {
                await controller.saveConfig({
                  ...currentCfg,
                  enabledProviders,
                  floatingHudProviders,
                  [id]: {
                    ...prevProvCfg,
                    ...clearObj,
                  },
                })
                showToast(`「${displayName}」凭据已清除`, 'success')
              } catch (err: any) {
                showToast(`清除失败: ${err.message}`, 'error')
              }
            },
          })
        }
      })
    })

    // Services Table: Dashboard Switch (with automatic sinking of unchosen services to bottom)
    container.querySelectorAll('.switch-dashboard').forEach(sw => {
      sw.addEventListener('change', async (e) => {
        e.stopPropagation()
        const currentCfg = controller.getSnapshot().config || {}
        const id = sw.getAttribute('data-id')
        if (!id) return
        const isChecked = (sw as HTMLInputElement).checked
        const enabledSet = new Set(currentCfg.enabledProviders || Object.keys(PROVIDER_METAS))
        
        const customEndpoints = (currentCfg.custom_compatible || []).map(c => c.id)
        const allIds = [...customEndpoints, ...Object.keys(PROVIDER_METAS)]
        let order = currentCfg.providerOrder && currentCfg.providerOrder.length > 0
          ? [...currentCfg.providerOrder]
          : allIds

        for (const provId of allIds) {
          if (!order.includes(provId)) order.push(provId)
        }

        if (isChecked) {
          enabledSet.add(id)
          // Move to the active section
          order = order.filter(x => x !== id)
          const firstUnchosenIdx = order.findIndex(x => !enabledSet.has(x))
          if (firstUnchosenIdx === -1) order.push(id)
          else order.splice(firstUnchosenIdx, 0, id)
        } else {
          enabledSet.delete(id)
          // Move unchosen service to the bottom
          order = order.filter(x => x !== id)
          order.push(id)
        }

        try {
          await controller.saveConfig({
            ...currentCfg,
            enabledProviders: Array.from(enabledSet),
            providerOrder: order,
          })
          showToast(isChecked ? '已添加到看板' : '已从看板移至底部', 'info')
        } catch (err: any) {
          showToast(`更新失败: ${err.message}`, 'error')
        }
      })
    })

    // Services Table: HUD Switch
    container.querySelectorAll('.switch-hud').forEach(sw => {
      sw.addEventListener('change', async (e) => {
        e.stopPropagation()
        const currentCfg = controller.getSnapshot().config || {}
        const id = sw.getAttribute('data-id')
        if (!id) return
        const isChecked = (sw as HTMLInputElement).checked
        const hudSet = new Set(currentCfg.floatingHudProviders || currentCfg.enabledProviders || Object.keys(PROVIDER_METAS))
        if (isChecked) hudSet.add(id)
        else hudSet.delete(id)

        try {
          await controller.saveConfig({ ...currentCfg, floatingHudProviders: Array.from(hudSet) })
          showToast(isChecked ? '已添加到悬浮球轮播' : '已从悬浮球轮播移除', 'info')
        } catch (err: any) {
          showToast(`更新失败: ${err.message}`, 'error')
        }
      })
    })

    // Services Table: independent background refresh schedule.
    container.querySelectorAll('.service-refresh-select').forEach(select => {
      select.addEventListener('change', async (event) => {
        event.stopPropagation()
        const id = select.getAttribute('data-id')
        if (!id) return
        const value = (select as HTMLSelectElement).value
        const currentCfg = controller.getSnapshot().config || {}
        const providerRefreshIntervals = { ...(currentCfg.providerRefreshIntervals || {}) }
        if (value === '') {
          delete providerRefreshIntervals[id]
        } else {
          const seconds = Number(value)
          if (!Number.isFinite(seconds) || seconds < 0) return
          providerRefreshIntervals[id] = seconds
        }
        try {
          await controller.saveConfig({ ...currentCfg, providerRefreshIntervals })
          showToast(value === '0' ? '已关闭此服务的自动刷新' : '此服务的刷新频率已更新', 'info')
        } catch (err: any) {
          showToast(`更新失败: ${err.message}`, 'error')
        }
      })
    })

    // Services Table: Drag & Drop Sorting (Draggable ONLY on the handle icon to avoid blocking button clicks)
    let draggedId: string | null = null
    container.querySelectorAll('.sort-drag-handle').forEach(handleEl => {
      const handle = handleEl as HTMLElement
      const row = handle.closest('.quota-table-row') as HTMLElement | null
      if (!row) return

      handle.addEventListener('dragstart', (e) => {
        draggedId = row.getAttribute('data-service-id')
        row.classList.add('dragging')
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'move'
          e.dataTransfer.setData('text/plain', draggedId || '')
        }
      })

      handle.addEventListener('dragend', () => {
        row.classList.remove('dragging')
        container.querySelectorAll('.quota-table-row').forEach(r => r.classList.remove('drag-over-top', 'drag-over-bottom'))
        draggedId = null
      })
    })

    container.querySelectorAll('.quota-table-row').forEach(rowEl => {
      const row = rowEl as HTMLElement
      row.addEventListener('dragover', (e) => {
        e.preventDefault()
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
        const rect = row.getBoundingClientRect()
        const midY = rect.top + rect.height / 2
        if (e.clientY < midY) {
          row.classList.add('drag-over-top')
          row.classList.remove('drag-over-bottom')
        } else {
          row.classList.add('drag-over-bottom')
          row.classList.remove('drag-over-top')
        }
      })

      row.addEventListener('dragleave', () => {
        row.classList.remove('drag-over-top', 'drag-over-bottom')
      })

      row.addEventListener('drop', async (e) => {
        e.preventDefault()
        row.classList.remove('drag-over-top', 'drag-over-bottom')
        const targetId = row.getAttribute('data-service-id')
        if (!draggedId || !targetId || draggedId === targetId) return

        const currentCfg = controller.getSnapshot().config || {}
        const customEndpoints = (currentCfg.custom_compatible || []).map(c => c.id)
        const allIds = [...customEndpoints, ...Object.keys(PROVIDER_METAS)]
        const order = currentCfg.providerOrder && currentCfg.providerOrder.length > 0
          ? [...currentCfg.providerOrder]
          : allIds

        for (const id of allIds) {
          if (!order.includes(id)) order.push(id)
        }

        const fromIdx = order.indexOf(draggedId)
        const toIdx = order.indexOf(targetId)
        if (fromIdx === -1 || toIdx === -1) return

        const rect = row.getBoundingClientRect()
        const insertAfter = e.clientY >= rect.top + rect.height / 2

        order.splice(fromIdx, 1)
        const newTargetIdx = order.indexOf(targetId)
        const finalIdx = insertAfter ? newTargetIdx + 1 : newTargetIdx
        order.splice(finalIdx, 0, draggedId)

        try {
          await controller.saveConfig({ ...currentCfg, providerOrder: order })
          showToast('排序已更新', 'info')
        } catch (err: any) {
          showToast(`排序保存失败: ${err.message}`, 'error')
        }
      })
    })

    // Test All connections
    container.querySelector('.btn-test-all')?.addEventListener('click', async () => {
      try {
        await controller.testAllConnections()
        showToast('一键全部测活完成！', 'info')
      } catch (err: any) {
        showToast('测活失败: ' + err.message, 'error')
      }
    })

    // Preferences Tab: Sliders & Form
    const alarmSlider = container.querySelector('#pref-alarm-slider') as HTMLInputElement | null
    const alarmVal = container.querySelector('#pref-alarm-val') as HTMLElement | null
    alarmSlider?.addEventListener('input', () => {
      if (alarmVal) alarmVal.textContent = `${alarmSlider.value}%`
    })

    const prefForm = container.querySelector('#quota-pref-form')
    prefForm?.addEventListener('submit', async (e) => {
      e.preventDefault()
      const showFloatingHud = (container.querySelector('#pref-hud-switch') as HTMLInputElement)?.checked ?? true
      const enableNotification = (container.querySelector('#pref-notify-switch') as HTMLInputElement)?.checked ?? true
      const alarmThresholdPercent = parseInt((container.querySelector('#pref-alarm-slider') as HTMLInputElement)?.value || '15', 10)
      const refreshIntervalSeconds = parseInt((container.querySelector('#pref-refresh-select') as HTMLSelectElement)?.value || '60', 10)
      const proxyInput = container.querySelector('#pref-proxy-input') as HTMLInputElement | null

      const currentCfg = controller.getSnapshot().config || {}
      const submitBtn = prefForm?.querySelector('button[type="submit"]') as HTMLButtonElement | null
      setButtonBusy(submitBtn, true, '保存中…')
      try {
        await controller.saveConfig({
          ...currentCfg,
          showFloatingHud,
          enableNotification,
          alarmThresholdPercent,
          refreshIntervalSeconds,
          ...(proxyInput ? { httpProxy: proxyInput.value.trim() } : {}),
        })
        showToast('偏好设置已保存！', 'success')
      } catch (err: any) {
        showToast(`保存失败: ${err.message}`, 'error')
      } finally {
        setButtonBusy(submitBtn, false)
      }
    })

    // Backup & Restore event bindings
    container.querySelector('#btn-export-safe')?.addEventListener('click', () => {
      const cfg = controller.getSnapshot().config || {}
      const safeCfg = sanitizeConfigForExport(cfg)
      downloadJsonFile(`dsh-quota-config-safe-${new Date().toISOString().slice(0, 10)}.json`, safeCfg)
      showToast('已导出安全脱敏配置文件', 'success')
    })

    container.querySelector('#btn-export-full')?.addEventListener('click', () => {
      const cfg = controller.getSnapshot().config || {}
      // The browser only ever receives the masked DTO (GET /config), so this export can
      // never contain live secrets; say so instead of promising a credential backup.
      downloadJsonFile(`dsh-quota-config-backup-${new Date().toISOString().slice(0, 10)}.json`, cfg)
      showToast('已导出完整配置结构（凭据已脱敏，不能用于恢复密钥）', 'info')
    })

    container.querySelector('#btn-import-config')?.addEventListener('click', () => {
      (container.querySelector('#input-import-file') as HTMLInputElement)?.click()
    })

    container.querySelector('#input-import-file')?.addEventListener('change', (e: any) => {
      const file = e.target?.files?.[0]
      if (!file) return
      const reader = new FileReader()
      reader.onload = (event) => {
        try {
          const parsed = JSON.parse(event.target?.result as string)
          if (typeof parsed !== 'object' || parsed === null) {
            throw new Error('配置文件非有效 JSON 对象')
          }
          confirmModal({
            title: '导入配置确认',
            content: '确认导入该配置文件吗？导入后现有配置将被覆盖并即刻生效。',
            confirmText: '立即导入',
            onConfirm: async () => {
              try {
                await controller.saveConfig(parsed)
                showToast('配置导入成功并已即刻生效！', 'success')
              } catch (err: any) {
                showToast(`导入失败: ${err.message}`, 'error')
              }
            },
          })
        } catch (err: any) {
          showToast(`导入失败: ${err.message}`, 'error')
        }
      }
      reader.readAsText(file)
      e.target.value = ''
    })

    // Detailed Settings Modal event bindings
    if (isDrawerOpen && activeDrawerTarget) {
      container.querySelector('#dsh-details-modal-overlay')?.addEventListener('click', (e) => {
        if (e.target === container.querySelector('#dsh-details-modal-overlay')) {
          closeDrawer()
        }
      })
      container.querySelector('.btn-close-details-modal')?.addEventListener('click', closeDrawer)
      container.querySelector('.btn-drawer-cancel')?.addEventListener('click', closeDrawer)

      container.querySelectorAll('.btn-toggle-eye').forEach(btn => {
        btn.addEventListener('click', () => {
          const targetSel = btn.getAttribute('data-target')
          if (!targetSel) return
          const input = container.querySelector(targetSel) as HTMLInputElement | null
          if (input) {
            const isPwd = input.type === 'password'
            input.type = isPwd ? 'text' : 'password'
            btn.textContent = isPwd ? '🔒' : '👁'
          }
        })
      })

      container.querySelector('.btn-drawer-save')?.addEventListener('click', async () => {
        if (!activeDrawerTarget) return
        const currentCfg = controller.getSnapshot().config || {}
        const customNameInput = container.querySelector('#drawer-custom-name-input') as HTMLInputElement | null
        const refreshSelect = container.querySelector('#drawer-refresh-select') as HTMLSelectElement | null
        const refreshProviderId = activeDrawerTarget.kind === 'custom'
          ? activeDrawerTarget.endpoint.id
          : (activeDrawerTarget.kind === 'new_custom' ? '' : activeDrawerTarget.id)
        const providerRefreshIntervals = { ...(currentCfg.providerRefreshIntervals || {}) }
        if (refreshSelect && refreshProviderId) {
          if (refreshSelect.value === '') delete providerRefreshIntervals[refreshProviderId]
          else providerRefreshIntervals[refreshProviderId] = Number(refreshSelect.value)
        }

        const metricCbs = container.querySelectorAll<HTMLInputElement>('.cb-hud-metric')
        const targetProvId = activeDrawerTarget.kind === 'custom'
          ? activeDrawerTarget.endpoint.id
          : (activeDrawerTarget.kind === 'new_custom' ? '' : activeDrawerTarget.id)

        let updatedFloatingMetrics = currentCfg.floatingHudMetrics
        if (metricCbs.length > 0 && targetProvId) {
          let baseList = (currentCfg.floatingHudMetrics || []).filter(k => typeof k === 'string' && !k.startsWith(`${targetProvId}::`))
          let checkedCount = 0
          metricCbs.forEach(cb => {
            if (cb.checked) {
              checkedCount++
              const k = cb.getAttribute('data-key')
              if (k) baseList.push(k)
            }
          })
          if (checkedCount === 0) {
            baseList.push(`${targetProvId}::__none__`)
          }
          updatedFloatingMetrics = baseList
        }

        if (activeDrawerTarget.kind === 'new_custom' || activeDrawerTarget.kind === 'custom') {
          const baseInput = container.querySelector('#drawer-cust-base') as HTMLInputElement | null
          const keyInput = container.querySelector('#drawer-cust-key') as HTMLInputElement | null

          const name = customNameInput?.value.trim() || '自定义中转站'
          const baseUrl = baseInput?.value.trim() || 'https://api.openai.com'
          const apiKey = keyInput?.value.trim() || ''

          if (!apiKey) {
            showToast('请输入中转站 API Key', 'error')
            return
          }

          const endpoints = [...(currentCfg.custom_compatible || [])]
          let targetId = ''

          if (activeDrawerTarget.kind === 'new_custom') {
            targetId = `custom_${Date.now()}`
            endpoints.push({ id: targetId, name, baseUrl, apiKey, enabled: true })
          } else {
            targetId = activeDrawerTarget.endpoint.id
            endpoints[activeDrawerTarget.index] = { id: targetId, name, baseUrl, apiKey, enabled: true }
          }

          const enabledProviders = Array.isArray(currentCfg.enabledProviders) ? [...currentCfg.enabledProviders] : [...Object.keys(PROVIDER_METAS)]
          if (!enabledProviders.includes(targetId)) enabledProviders.push(targetId)
          const floatingHudProviders = Array.isArray(currentCfg.floatingHudProviders) ? [...currentCfg.floatingHudProviders] : [...enabledProviders]
          if (!floatingHudProviders.includes(targetId)) floatingHudProviders.push(targetId)
          const providerOrder = Array.isArray(currentCfg.providerOrder) ? [...currentCfg.providerOrder] : [...Object.keys(PROVIDER_METAS)]
          if (!providerOrder.includes(targetId)) providerOrder.push(targetId)

          const drawerSaveBtn = container.querySelector('.btn-drawer-save') as HTMLButtonElement | null
          setButtonBusy(drawerSaveBtn, true, '保存中…')
          try {
            await controller.saveConfig({
              ...currentCfg,
              custom_compatible: endpoints,
              enabledProviders,
              floatingHudProviders,
              floatingHudMetrics: updatedFloatingMetrics,
              providerRefreshIntervals,
              providerOrder,
              customNames: {
                ...(currentCfg.customNames || {}),
                [targetId]: name,
              },
            })
            showToast(`中转站「${name}」配置已保存！`, 'success')
            closeDrawer()
          } catch (err: any) {
            showToast(`保存失败: ${err.message}`, 'error')
          } finally {
            setButtonBusy(drawerSaveBtn, false)
          }
          return
        }

        // Builtin Provider Save
        const prov = activeDrawerTarget.id
        const meta = PROVIDER_METAS[prov]
        const keyInput = container.querySelector('#drawer-key-input') as HTMLInputElement | null
        const baseInput = container.querySelector('#drawer-base-input') as HTMLInputElement | null
        const groupInput = container.querySelector('#drawer-group-input') as HTMLInputElement | null
        const customName = customNameInput?.value.trim() || undefined

        const provUpdate: Record<string, any> = { enabled: true }
        if (customName) provUpdate.name = customName
        if (keyInput) {
          const val = keyInput.value.trim()
          if (prov === 'cursor') provUpdate.sessionToken = val
          else if (prov === 'codex') provUpdate.oauth = val ? { accessToken: val } : currentCfg.codex?.oauth
          else if (prov === 'github_copilot') provUpdate.token = val
          else provUpdate.apiKey = val
        }
        if (baseInput) provUpdate.baseUrl = baseInput.value.trim()
        if (groupInput) provUpdate.groupId = groupInput.value.trim()

        if (prov === 'cursor') {
          const autoDetect = (container.querySelector('#drawer-cursor-auto') as HTMLInputElement | null)?.checked ?? true
          provUpdate.autoDetectLocal = autoDetect
        } else if (prov === 'antigravity') {
          const srcVal = (container.querySelector('#drawer-antigravity-source') as HTMLSelectElement | null)?.value
          provUpdate.source = srcVal === 'cli' || srcVal === 'cache' ? srcVal : 'auto'
          const cliPathInput = container.querySelector('#drawer-antigravity-cli-path') as HTMLInputElement | null
          const homeDirInput = container.querySelector('#drawer-antigravity-home-dir') as HTMLInputElement | null
          if (cliPathInput) provUpdate.cliPath = cliPathInput.value.trim()
          if (homeDirInput) provUpdate.homeDir = homeDirInput.value.trim()
        } else if (prov === 'codex') {
          const autoDetect = (container.querySelector('#drawer-codex-auto') as HTMLInputElement | null)?.checked ?? true
          provUpdate.autoDetectLocal = autoDetect
        } else if (prov === 'github_copilot') {
          const autoDetect = (container.querySelector('#drawer-copilot-auto') as HTMLInputElement | null)?.checked ?? true
          provUpdate.autoDetectLocal = autoDetect
        }

        const keyRequiredList = ['deepseek', 'openai_billing', 'claude', 'kimi', 'glm', 'qwen', 'volcengine', 'minimax', 'opencode_go']
        if (keyRequiredList.includes(prov) && !provUpdate.apiKey) {
          showToast('请输入 API Key 后再保存', 'error')
          return
        }

        const enabledProviders = Array.isArray(currentCfg.enabledProviders) ? [...currentCfg.enabledProviders] : [...Object.keys(PROVIDER_METAS)]
        if (!enabledProviders.includes(prov)) enabledProviders.push(prov)
        const floatingHudProviders = Array.isArray(currentCfg.floatingHudProviders) ? [...currentCfg.floatingHudProviders] : [...enabledProviders]
        if (!floatingHudProviders.includes(prov)) floatingHudProviders.push(prov)
        const providerOrder = Array.isArray(currentCfg.providerOrder) ? [...currentCfg.providerOrder] : [...Object.keys(PROVIDER_METAS)]
        if (!providerOrder.includes(prov)) providerOrder.push(prov)

        const updatedCustomNames = {
          ...(currentCfg.customNames || {}),
          [prov]: customName || '',
        }

        const prevProvCfg =
          prov === 'antigravity'
            ? (() => {
                const { oauth: _oauth, autoDetectLocal: _auto, ...rest } = ((currentCfg as any)[prov] || {}) as Record<string, any>
                return rest
              })()
            : (currentCfg as any)[prov]

        const drawerSaveBtn = container.querySelector('.btn-drawer-save') as HTMLButtonElement | null
        setButtonBusy(drawerSaveBtn, true, '保存中…')
        try {
          await controller.saveConfig({
            ...currentCfg,
            enabledProviders,
            floatingHudProviders,
            floatingHudMetrics: updatedFloatingMetrics,
            providerRefreshIntervals,
            providerOrder,
            customNames: updatedCustomNames,
            [prov]: {
              ...prevProvCfg,
              ...provUpdate,
            },
          })
          showToast(`「${customName || meta?.name || prov}」配置已保存生效！`, 'success')
          closeDrawer()
        } catch (err: any) {
          showToast(`保存失败: ${err.message}`, 'error')
        } finally {
          setButtonBusy(drawerSaveBtn, false)
        }
      })

      container.querySelector('.btn-drawer-delete')?.addEventListener('click', () => {
        if (!activeDrawerTarget) return
        const currentCfg = controller.getSnapshot().config || {}

        const drawerTarget = activeDrawerTarget
        if (drawerTarget.kind === 'custom') {
          const targetEp = drawerTarget.endpoint
          confirmModal({
            title: '确认删除中转站',
            content: `确定要删除中转端点「${targetEp.name}」吗？删除后将从列表中彻底移除。`,
            confirmText: '确认删除',
            onConfirm: async () => {
              const endpoints = [...(currentCfg.custom_compatible || [])]
              endpoints.splice(drawerTarget.index, 1)
              const enabledProviders = (currentCfg.enabledProviders || []).filter(id => id !== targetEp.id)
              const floatingHudProviders = (currentCfg.floatingHudProviders || []).filter(id => id !== targetEp.id)
              const providerOrder = (currentCfg.providerOrder || []).filter(id => id !== targetEp.id)
              try {
                await controller.saveConfig({
                  ...currentCfg,
                  custom_compatible: endpoints,
                  enabledProviders,
                  floatingHudProviders,
                  providerOrder,
                })
                showToast('中转站已删除', 'success')
                closeDrawer()
              } catch (err: any) {
                showToast(`删除失败: ${err.message}`, 'error')
              }
            },
          })
          return
        }

        if (activeDrawerTarget.kind === 'provider') {
          const prov = activeDrawerTarget.id
          const meta = PROVIDER_METAS[prov]
          confirmModal({
            title: '确认删除凭据',
            content: `确定要删除「${meta?.name || prov}」的登录凭据吗？删除后该服务将从列表中移除。`,
            confirmText: '确认删除',
            onConfirm: async () => {
              const enabledProviders = (currentCfg.enabledProviders || []).filter(id => id !== prov)
              const floatingHudProviders = (currentCfg.floatingHudProviders || []).filter(id => id !== prov)
              const clearObj: Record<string, any> = { enabled: false }
              if (prov === 'cursor') { clearObj.sessionToken = ''; clearObj.autoDetectLocal = false }
              else if (prov === 'antigravity') {
                clearObj.source = 'auto'
                clearObj.cliPath = ''
                clearObj.homeDir = ''
                clearObj.cachePath = ''
              }
              else if (prov === 'codex') { clearObj.oauth = null; clearObj.autoDetectLocal = false }
              else if (prov === 'github_copilot') { clearObj.token = ''; clearObj.autoDetectLocal = false }
              else { clearObj.apiKey = ''; clearObj.baseUrl = '' }

              const prevProvCfg =
                prov === 'antigravity'
                  ? (() => {
                      const { oauth: _oauth, autoDetectLocal: _auto, ...rest } = ((currentCfg as any)[prov] || {}) as Record<string, any>
                      return rest
                    })()
                  : (currentCfg as any)[prov]

              try {
                await controller.saveConfig({
                  ...currentCfg,
                  enabledProviders,
                  floatingHudProviders,
                  [prov]: {
                    ...prevProvCfg,
                    ...clearObj,
                  },
                })
                showToast(`「${meta?.name || prov}」凭据已删除`, 'success')
                closeDrawer()
              } catch (err: any) {
                showToast(`删除失败: ${err.message}`, 'error')
              }
            },
          })
        }
      })

      container.querySelector('.btn-drawer-test')?.addEventListener('click', async () => {
        if (!activeDrawerTarget || activeDrawerTarget.kind !== 'provider') return
        const prov = activeDrawerTarget.id
        const fbEl = container.querySelector('#drawer-test-result') as HTMLElement | null
        if (fbEl) {
          fbEl.className = 'drawer-test-result ok'
          fbEl.textContent = '测试中...'
        }
        const keyInput = container.querySelector('#drawer-key-input') as HTMLInputElement | null
        const baseInput = container.querySelector('#drawer-base-input') as HTMLInputElement | null
        let accConfig: AccountConfigItem | undefined
        if (prov === 'antigravity') {
          const srcVal = (container.querySelector('#drawer-antigravity-source') as HTMLSelectElement | null)?.value
          const cliPathInput = container.querySelector('#drawer-antigravity-cli-path') as HTMLInputElement | null
          const homeDirInput = container.querySelector('#drawer-antigravity-home-dir') as HTMLInputElement | null
          accConfig = {
            id: prov,
            provider: prov,
            source: srcVal === 'cli' || srcVal === 'cache' ? srcVal : 'auto',
            ...(cliPathInput ? { cliPath: cliPathInput.value.trim() } : {}),
            ...(homeDirInput ? { homeDir: homeDirInput.value.trim() } : {}),
          }
        } else {
          const keyVal = keyInput?.value.trim() || ''
          const baseVal = baseInput?.value.trim() || ''
          accConfig = keyVal ? { id: prov, provider: prov, apiKey: keyVal, sessionToken: keyVal, baseUrl: baseVal || undefined } : undefined
        }

        const res = await controller.testConnection(prov, accConfig)
        if (fbEl) {
          if (res.ok) {
            fbEl.className = 'drawer-test-result ok'
            fbEl.textContent = `✓ 连接成功 · ${res.latencyMs ?? 0}ms`
          } else {
            fbEl.className = 'drawer-test-result err'
            fbEl.textContent = `✗ ${res.message || '连接失败'}`
            fbEl.title = `✗ ${res.message || '连接失败'}`
          }
        }
      })

      container.querySelector('.btn-drawer-test-cust')?.addEventListener('click', async () => {
        const fbEl = container.querySelector('#drawer-test-result') as HTMLElement | null
        const customNameInput = container.querySelector('#drawer-custom-name-input') as HTMLInputElement | null
        const name = customNameInput?.value.trim() || '中转站'
        const baseUrl = (container.querySelector('#drawer-cust-base') as HTMLInputElement)?.value.trim() || 'https://api.openai.com'
        const apiKey = (container.querySelector('#drawer-cust-key') as HTMLInputElement)?.value.trim() || ''

        if (!apiKey) {
          showToast('请输入 API Key 后再测活', 'error')
          return
        }
        if (fbEl) {
          fbEl.className = 'drawer-test-result ok'
          fbEl.textContent = '测试中...'
        }
        const res = await controller.testConnection('custom_api', {
          id: 'test_cust',
          provider: 'custom_api',
          name,
          baseUrl,
          apiKey,
        })
        if (fbEl) {
          if (res.ok) {
            fbEl.className = 'drawer-test-result ok'
            fbEl.textContent = `✓ 连接成功 · ${res.latencyMs ?? 0}ms`
          } else {
            fbEl.className = 'drawer-test-result err'
            fbEl.textContent = `✗ ${res.message || '连接失败'}`
            fbEl.title = `✗ ${res.message || '连接失败'}`
          }
        }
      })

      container.querySelector('.btn-login-codex')?.addEventListener('click', async () => {
        try {
          const authUrl = await controller.startCodexLogin()
          window.open(authUrl, '_blank')
          setTimeout(() => controller.refresh(true), 4000)
        } catch (err: any) {
          showToast('启动 Codex 登录失败: ' + err.message, 'error')
        }
      })

      container.querySelector('.btn-connect-cursor')?.addEventListener('click', async () => {
        try {
          await controller.connectCursor()
          showToast('已从本地 Cursor 同步登录凭据！', 'success')
          await controller.refresh(true)
          closeDrawer()
        } catch (err: any) {
          showToast('连接 Cursor 失败: ' + err.message, 'error')
        }
      })
    }
  }

  // Keyboard shortcuts
  function handleKeyDown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      settingsDirty = false
      if (isDrawerOpen) closeDrawer()
      else if (isAddServiceModalOpen) {
        isAddServiceModalOpen = false
        update()
      }
    }
  }
  document.addEventListener('keydown', handleKeyDown)

  // Track unsaved edits so background polling skips the content rebuild.
  function markDirty(event: Event): void {
    const target = event.target as HTMLElement | null
    if (target === null) return
    if (target.tagName === 'INPUT') {
      const type = (target as HTMLInputElement).type
      if (type === 'checkbox' || type === 'radio' || type === 'file' || type === 'button' || type === 'submit') return
    }
    if (target.tagName === 'BUTTON') return
    settingsDirty = true
  }

  function clearDirtyOnAction(event: Event): void {
    const target = event.target as HTMLElement | null
    if (target === null) return
    if (target.closest('.quota-tab-btn, .category-chip, [data-group-toggle], .btn-card-refresh, #btn-refresh, .quota-segmented-btn, .btn-add-service, .btn-drawer-save, .btn-drawer-cancel, .btn-drawer-close, .btn-drawer-delete, .btn-close-add-modal, .btn-goto-settings, .btn-retry-refresh, button[type="submit"]') !== null
      || target.matches('#dsh-details-modal-overlay, #dsh-add-service-overlay')) {
      settingsDirty = false
    }
  }

  const clearDirtyOnSubmit = (): void => { settingsDirty = false }
  container.addEventListener('input', markDirty, true)
  container.addEventListener('change', markDirty, true)
  container.addEventListener('click', clearDirtyOnAction, true)
  container.addEventListener('submit', clearDirtyOnSubmit, true)

  const unsubscribe = controller.subscribe(update)
  update()

  return () => {
    unsubscribe()
    document.removeEventListener('keydown', handleKeyDown)
    container.removeEventListener('input', markDirty, true)
    container.removeEventListener('change', markDirty, true)
    container.removeEventListener('click', clearDirtyOnAction, true)
    container.removeEventListener('submit', clearDirtyOnSubmit, true)
    // Overlays/confirm boxes are appended to document.body, so the container
    // teardown cannot remove them; drop them explicitly (HMR / plugin disable).
    for (const node of externalNodes) node.remove()
    externalNodes.clear()
    const toast = document.getElementById('dsh-quota-toast')
    if (toast !== null) {
      clearTimeout((toast as any)._timer)
      toast.remove()
    }
    styleEl.remove()
  }
}
