import type { QuotaController } from './controller.ts'
import type { AuthCardItem, MetricWindow, QuotaConfig } from './api.ts'
import { makeHudMetricKey, isQuantified, windowQuotaKind } from './api.ts'
import type { QuotaKind } from './api.ts'

interface HudMetric {
  key: string
  provider: string
  /** Stable card identity so multi-account cards never collapse into one section. */
  cardId: string
  /** Full `service · group · window` text; escaped once at the controller boundary. */
  name: string
  /** Service display name for a popover row (ellipsised when the row is too narrow). */
  service: string
  /** Model or quota group (e.g. `Gemini Models`); empty for plain balance cards. */
  model: string
  /** Short metric label: 余额 / 连通 / 5h / 周 / 月 / 请求 / 模型 / 配额 / 状态. */
  shortLabel: string
  tag: string
  kind: QuotaKind
  remainingPercent?: number
  amountText?: string
}

type StatusTone = 'ok' | 'warn' | 'error'
type FocusTarget = 'host' | 'pause' | 'panel' | null

const HUD_SIZE = 46
/** Below this viewport width the popover shrinks and always opens away from the right edge. */
const NARROW_BREAKPOINT = 640
const NARROW_POPOVER_WIDTH = 300
const POPOVER_VIEWPORT_GUTTER = 24
const POSITION_STORAGE_KEY = 'dsh_quota_hud_pos'
/** sessionStorage key required by the HUD contract; survives re-mounts in the same tab. */
const PAUSED_STORAGE_KEY = 'dsh_quota_hud_paused'
const CAROUSEL_INTERVAL_MS = 4500
const ERROR_THRESHOLD_PERCENT = 15
const WARN_THRESHOLD_PERCENT = 35
const HOVER_HIDE_DELAY_MS = 140

const PAUSE_ICON = `<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" focusable="false"><rect x="4" y="3" width="3" height="10" rx="1" fill="currentColor"></rect><rect x="9" y="3" width="3" height="10" rx="1" fill="currentColor"></rect></svg>`
const PLAY_ICON = `<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" focusable="false"><path d="M5 3.4 12.2 8 5 12.6Z" fill="currentColor"></path></svg>`

function isQuantifiedMetric(metric: HudMetric): boolean {
  return metric.kind === 'usage'
    && typeof metric.remainingPercent === 'number'
    && Number.isFinite(metric.remainingPercent)
}

function metricValueText(metric: HudMetric): string {
  if (isQuantifiedMetric(metric)) return `${Math.round(metric.remainingPercent!)}% 剩余`
  if (metric.kind === 'balance') return metric.amountText || '—'
  if (metric.kind === 'liveness') return '正常'
  return '未知'
}

function compactScaled(value: number): string {
  const text = Math.abs(value) >= 100 ? value.toFixed(0) : value.toFixed(1)
  return text.replace(/\.0$/, '')
}

/**
 * Keep the dial's centre label inside the ring. Percentages are already short;
 * balance amounts can be arbitrary strings (`¥1234.56`, `9.99GB`, `余额 …`), so
 * large plain numbers are scaled (K/M/B) and anything else is ellipsised. The
 * CSS side caps the label width and also ellipsises as a last resort.
 */
export function compactHudAmount(text: string): string {
  const raw = typeof text === 'string' ? text.trim() : ''
  if (raw === '') return raw

  const match = /^([^0-9+\-]*)([+\-]?\d[\d,]*(?:\.\d+)?)(.*)$/.exec(raw)
  if (match !== null) {
    const prefix = match[1] ?? ''
    const digits = match[2] ?? ''
    const suffix = match[3] ?? ''
    const value = Number(digits.replace(/,/g, ''))
    if (Number.isFinite(value) && suffix === '') {
      const abs = Math.abs(value)
      if (abs >= 1e9) return `${prefix}${compactScaled(value / 1e9)}B`
      if (abs >= 1e6) return `${prefix}${compactScaled(value / 1e6)}M`
      if (abs >= 1e3) return `${prefix}${compactScaled(value / 1e3)}K`
    }
  }

  if (raw.length <= 8) return raw
  return `${raw.slice(0, 7)}…`
}

/**
 * Condense a window into one of the six labels the popover row shows next to the
 * service name. `quotaKind` wins, then the declared `windowKind`, then the raw
 * label/id so legacy windows (no `windowKind`) still land on the right bucket.
 */
function inferMetricShortLabel(window: MetricWindow): string {
  const kind = windowQuotaKind(window)
  if (kind === 'balance') return '余额'
  if (kind === 'liveness') return '连通'

  // A window can be structurally "sliding" and still name its length
  // (OpenCode Go's `5-Hour Rolling Limit`). The length is what a user can act
  // on, so the text hint wins over the storage enum; the generic 「滚动」 only
  // remains for a sliding window that never says how long it is.
  const text = `${window.label || ''} ${window.id || ''}`.toLowerCase()
  if (/(^|[^0-9])5\s*[- ]?h|5\s*小时|five[\s-]?hour/.test(text)) return '5h'
  if (/weekly|week|周/.test(text)) return '周'
  if (/monthly|month|月度|月/.test(text)) return '月'
  if (/daily|24\s*h|day|日/.test(text)) return '日'

  switch (window.windowKind) {
    case '5h': return '5h'
    case 'weekly': return '周'
    case 'monthly': return '月'
    case 'sliding': return '近期'
    default: break
  }

  if (/request|请求/.test(text)) return '请求'
  if (/model|模型/.test(text)) return '模型'
  if (/balance|余额/.test(text)) return '余额'
  return kind === 'unknown' ? '状态' : '配额'
}

/** True when the row's model text already states what the pill would repeat. */
function pillRedundant(model: string, shortLabel: string): boolean {
  const text = model.toLowerCase()
  switch (shortLabel) {
    case '5h': return /5\s*[- ]?h|5-hour/.test(text)
    case '周': return /weekly|week|周/.test(text)
    case '月': return /monthly|month|月/.test(text)
    case '请求': return /request|请求/.test(text)
    case '模型': return /model|模型/.test(text)
    default: return false
  }
}

function statusTone(remainingPercent: number): StatusTone {
  if (remainingPercent <= ERROR_THRESHOLD_PERCENT) return 'error'
  if (remainingPercent <= WARN_THRESHOLD_PERCENT) return 'warn'
  return 'ok'
}

/** Text for an element carrying escaped card text back out of an HTML attribute. */
const HTML_ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
}

function decodeHudText(value: string): string {
  return value.replace(/&(amp|lt|gt|quot|#39);/g, entity => HTML_ENTITIES[entity] ?? entity)
}

function metricAriaText(metric: HudMetric): string {
  const service = decodeHudText(metric.service)
  const model = typeof metric.model === 'string' && metric.model !== '' ? ` ${decodeHudText(metric.model)}` : ''
  const subject = `${service}${model}`
  const label = metric.shortLabel === '量' || (metric.model !== '' && pillRedundant(metric.model, metric.shortLabel)) ? '' : `${metric.shortLabel} `
  if (isQuantifiedMetric(metric)) {
    const percent = Math.round(metric.remainingPercent!)
    if (percent <= 0) return `${subject} ${label}剩余 0%，额度已耗尽`
    return `${subject} ${label}剩余 ${percent}%`
  }
  if (metric.kind === 'balance') return `${subject} 余额 ${decodeHudText(metric.amountText || '未知')}`
  if (metric.kind === 'liveness') return `${subject} 仅连通性，未提供额度接口`
  return `${subject} 额度状态未知`
}

interface HudPosition {
  x: number
  y: number
}

interface PopoverPlacement {
  vertical: 'pop-top' | 'pop-bottom'
  horizontal: 'pop-left' | 'pop-right'
}

/**
 * Pick where the hover card opens. Desktop keeps the historical side rule; narrow
 * viewports prefer opening leftwards (right edge anchored to the ball) so the card
 * never pokes past the right edge, falling back when the left side has no room.
 */
function computePopoverPlacement(position: HudPosition, viewportWidth: number): PopoverPlacement {
  const vertical: PopoverPlacement['vertical'] = position.y < 200 ? 'pop-bottom' : 'pop-top'
  if (viewportWidth >= NARROW_BREAKPOINT) {
    return {
      vertical,
      horizontal: position.x > viewportWidth / 2 ? 'pop-right' : 'pop-left',
    }
  }

  const cardWidth = Math.min(NARROW_POPOVER_WIDTH, viewportWidth - POPOVER_VIEWPORT_GUTTER)
  const roomLeft = position.x + HUD_SIZE - 8
  const roomRight = viewportWidth - position.x - 8
  if (roomLeft >= cardWidth) return { vertical, horizontal: 'pop-right' }
  if (roomRight >= cardWidth) return { vertical, horizontal: 'pop-left' }
  return { vertical, horizontal: roomRight >= roomLeft ? 'pop-left' : 'pop-right' }
}

/** True when the ball is parked against a viewport edge (the docked/micro state). */
function isDockedPosition(position: HudPosition): boolean {
  return position.x <= 24 || position.x + HUD_SIZE >= window.innerWidth - 24
}

function neutralRingSvg(): string {
  return `
    <svg class="dsh-hud-svg" viewBox="0 0 46 46" aria-hidden="true" focusable="false">
      <circle class="dsh-hud-ring-track" cx="23" cy="23" r="18"></circle>
    </svg>
  `
}

function getSavedPosition(): HudPosition {
  try {
    const raw = localStorage.getItem(POSITION_STORAGE_KEY)
    if (raw) {
      const pos = JSON.parse(raw)
      if (typeof pos.x === 'number' && typeof pos.y === 'number') {
        const maxX = Math.max(10, window.innerWidth - 60)
        const maxY = Math.max(10, window.innerHeight - 60)
        return {
          x: Math.min(Math.max(12, pos.x), maxX),
          y: Math.min(Math.max(12, pos.y), maxY),
        }
      }
    }
  } catch {}
  return { x: Math.max(12, window.innerWidth - 64), y: Math.max(60, window.innerHeight - 160) }
}

function savePosition(pos: HudPosition): void {
  try {
    localStorage.setItem(POSITION_STORAGE_KEY, JSON.stringify(pos))
  } catch {}
}

function readPausedState(): boolean {
  try {
    return sessionStorage.getItem(PAUSED_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

function savePausedState(paused: boolean): void {
  try {
    sessionStorage.setItem(PAUSED_STORAGE_KEY, paused ? '1' : '0')
  } catch {}
}

export interface HudMountOptions {
  /**
   * Slot hosts own panel selection. When provided, the ball click and the
   * popover's "打开面板" action select the qualified main panel instead of
   * toggling the legacy overlay state (which is not mounted in slot mode).
   */
  openPanel?: () => void
}

export function mountQuotaHud(controller: QuotaController, options: HudMountOptions = {}): () => void {
  const hudEl = document.createElement('div')
  hudEl.setAttribute('data-dsh-quota-hud', '')
  hudEl.setAttribute('role', 'button')
  hudEl.setAttribute('tabindex', '0')
  hudEl.setAttribute('aria-haspopup', 'true')
  hudEl.setAttribute('aria-expanded', 'false')
  hudEl.style.cssText = `
    position: fixed;
    z-index: 990;
    width: 46px;
    height: 46px;
    cursor: grab;
    user-select: none;
    touch-action: none;
    transition: transform 0.16s ease, opacity 0.16s ease;
  `

  const styleEl = document.createElement('style')
  styleEl.textContent = `
    [data-dsh-quota-hud] {
      /* Dashboard semantic palette: the dial is brand-coloured, status colour is
         reserved for the small dot/label accents. Keep the tokens in sync with
         the dashboard's --q-* block in view.ts. */
      --q-brand: var(--dsw-alias-brand-primary, #0969da);
      --q-fg: var(--dsw-alias-label-primary, #1f2328);
      --q-fg-2: var(--dsw-alias-label-secondary, #57606a);
      --q-bg: var(--dsw-alias-bg-base, #fff);
      --q-border: var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.12));
      --q-track: var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.14));
      --q-success: #3F7A63;
      --q-warn: #BA8137;
      --q-error: #B04A46;
      /* The raw border token is a hairline; on dark surfaces it disappears.
         Mixing it toward the label colour keeps the dial ring legible in both themes. */
      --q-track-on-surface: color-mix(in srgb, var(--q-track) 70%, var(--q-fg) 30%);
      --q-shadow: color-mix(in srgb, #000 24%, transparent);
      --q-scrim: color-mix(in srgb, var(--q-fg) 9%, transparent);
      --q-card-width: 240px;
      /* The circle shrinks while docked to an edge; every font size below scales
         from this one variable, so the 46px and docked sizes stay proportional. */
      --hud-size: 46px;
      display: flex;
      align-items: center;
      justify-content: center;
      font-family: inherit;
    }
    @media (prefers-color-scheme: dark) {
      [data-dsh-quota-hud] {
        --q-bg: var(--dsw-alias-bg-base, #17181b);
        --q-fg: var(--dsw-alias-label-primary, #e6edf3);
        --q-fg-2: var(--dsw-alias-label-secondary, #9aa4b2);
        --q-border: var(--dsw-alias-border-l2, rgba(255, 255, 255, 0.18));
        --q-track: var(--dsw-alias-border-l1, rgba(255, 255, 255, 0.3));
        --q-success: #6fa78f;
        --q-warn: #d0a25f;
        --q-error: #cf827d;
      }
    }
    @keyframes q-dot-pulse {
      0%, 100% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--q-error) 45%, transparent); }
      50% { box-shadow: 0 0 0 3px transparent; }
    }
    @media (prefers-reduced-motion: reduce) {
      [data-dsh-quota-hud],
      [data-dsh-quota-hud] * {
        animation: none !important;
        transition: none !important;
        scroll-behavior: auto !important;
      }
    }
    [data-dsh-quota-hud]:focus-visible {
      outline: 2px solid var(--q-fg);
      outline-offset: 3px;
      border-radius: 50%;
    }
    [data-dsh-quota-hud] .dsh-hud-circle {
      position: relative;
      width: var(--hud-size);
      height: var(--hud-size);
      border-radius: 50%;
      background: var(--q-bg);
      border: 1px solid var(--q-border);
      box-shadow: 0 4px 14px var(--q-shadow);
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      overflow: visible;
      transition: width 0.18s ease, height 0.18s ease, transform 0.15s ease, box-shadow 0.15s ease, opacity 0.2s ease;
    }
    [data-dsh-quota-hud] .dsh-hud-circle:hover {
      transform: scale(1.06);
      box-shadow: 0 6px 18px var(--q-shadow);
    }
    [data-dsh-quota-hud] .dsh-hud-circle.docked {
      --hud-size: 38px;
      opacity: 0.72;
    }
    [data-dsh-quota-hud] .dsh-hud-circle.docked:hover,
    [data-dsh-quota-hud].is-hovered .dsh-hud-circle.docked,
    [data-dsh-quota-hud].is-open .dsh-hud-circle.docked {
      --hud-size: 46px;
      opacity: 1;
      transform: none;
    }
    [data-dsh-quota-hud] .dsh-hud-circle.is-exhausted {
      /* A thin border is a small accent; the old full-ball pulse read as an
         alarm and is replaced by the dot animation below. */
      border-color: color-mix(in srgb, var(--q-error) 55%, var(--q-border));
    }
    [data-dsh-quota-hud] .dsh-hud-svg {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      transform: rotate(-90deg);
      pointer-events: none;
    }
    [data-dsh-quota-hud] .dsh-hud-ring-track {
      fill: none;
      stroke: var(--q-track-on-surface, var(--q-track));
      stroke-width: 3;
    }
    [data-dsh-quota-hud] .dsh-hud-ring-value {
      fill: none;
      stroke: var(--q-brand);
      stroke-width: 3;
      stroke-linecap: round;
      transition: stroke-dashoffset 0.4s ease, stroke 0.3s ease;
    }
    [data-dsh-quota-hud] .dsh-hud-content {
      position: relative;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      width: 100%;
      line-height: 1;
      pointer-events: none;
    }
    [data-dsh-quota-hud] .dsh-hud-percent {
      display: block;
      width: calc(var(--hud-size) - 12px);
      margin: 0 auto;
      text-align: center;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      /* Percentage, amount and tag scale with the ball diameter; the fixed
         ceilings keep the 46px ball at the historical type size. */
      font-size: clamp(7.5px, calc(var(--hud-size) * 0.232), 11px);
      font-weight: 700;
      color: var(--q-fg);
      letter-spacing: -0.2px;
      font-variant-numeric: tabular-nums;
    }
    [data-dsh-quota-hud] .dsh-hud-percent.is-empty {
      color: var(--q-error);
    }
    [data-dsh-quota-hud] .dsh-hud-percent-amount {
      font-size: clamp(6.5px, calc(var(--hud-size) * 0.192), 9.3px);
    }
    [data-dsh-quota-hud] .dsh-hud-percent-liveness {
      font-size: clamp(8px, calc(var(--hud-size) * 0.217), 10px);
    }
    [data-dsh-quota-hud] .dsh-hud-tag {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      max-width: calc(var(--hud-size) - 10px);
      overflow: hidden;
      white-space: nowrap;
      text-overflow: ellipsis;
      font-size: clamp(6.5px, calc(var(--hud-size) * 0.185), 8.5px);
      font-weight: 600;
      color: var(--q-fg-2);
      margin-top: 1.5px;
      text-transform: uppercase;
      letter-spacing: 0.2px;
    }
    [data-dsh-quota-hud] .dsh-hud-tag.is-compact {
      font-size: clamp(6px, calc(var(--hud-size) * 0.16), 7.6px);
      letter-spacing: 0;
    }
    [data-dsh-quota-hud] .dsh-hud-status-dot {
      flex: none;
      width: 5px;
      height: 5px;
      border-radius: 50%;
      background: var(--q-warn);
    }
    [data-dsh-quota-hud] .dsh-hud-status-dot.is-warn { background: var(--q-warn); }
    [data-dsh-quota-hud] .dsh-hud-status-dot.is-error {
      background: var(--q-error);
      animation: q-dot-pulse 1.8s ease-in-out infinite;
    }
    [data-dsh-quota-hud] .dsh-hud-popover {
      position: absolute;
      width: var(--q-card-width);
      max-height: min(60vh, 420px);
      overflow-y: auto;
      overscroll-behavior: contain;
      background: var(--q-bg);
      border: 1px solid var(--q-border);
      border-radius: 10px;
      box-shadow: 0 8px 24px var(--q-shadow);
      padding: 9px 10px;
      display: none;
      flex-direction: column;
      gap: 6px;
      pointer-events: none;
      z-index: 1000;
      font-family: inherit;
    }
    [data-dsh-quota-hud].is-hovered .dsh-hud-popover,
    [data-dsh-quota-hud].is-open .dsh-hud-popover {
      display: flex;
      pointer-events: auto;
    }
    [data-dsh-quota-hud] .dsh-hud-popover.pop-top {
      bottom: calc(100% + 8px);
    }
    [data-dsh-quota-hud] .dsh-hud-popover.pop-bottom {
      top: calc(100% + 8px);
    }
    [data-dsh-quota-hud] .dsh-hud-popover.pop-right {
      right: 0;
    }
    [data-dsh-quota-hud] .dsh-hud-popover.pop-left {
      left: 0;
    }
    [data-dsh-quota-hud].is-narrow .dsh-hud-popover {
      width: min(220px, calc(100vw - 24px));
      max-height: min(320px, calc(100vh - 32px));
    }
    [data-dsh-quota-hud] .dsh-hud-popover-title {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 11.5px;
      font-weight: 700;
      color: var(--q-fg);
      border-bottom: 1px solid var(--q-border);
      padding-bottom: 5px;
    }
    [data-dsh-quota-hud] .dsh-hud-popover-title-text {
      flex: 1 1 auto;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    [data-dsh-quota-hud] .dsh-hud-popover-count {
      flex: none;
      font-size: 10px;
      font-weight: 600;
      color: var(--q-fg-2);
      font-variant-numeric: tabular-nums;
    }
    [data-dsh-quota-hud] .dsh-hud-icon-button {
      flex: none;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 20px;
      height: 20px;
      padding: 0;
      border: 1px solid var(--q-border);
      border-radius: 6px;
      background: transparent;
      color: var(--q-fg-2);
      cursor: pointer;
      pointer-events: auto;
    }
    [data-dsh-quota-hud] .dsh-hud-icon-button:hover {
      color: var(--q-fg);
      background: var(--q-scrim);
    }
    [data-dsh-quota-hud] .dsh-hud-icon-button:focus-visible {
      outline: 2px solid var(--q-fg);
      outline-offset: 1px;
    }
    /* Rows are rendered as pill | bar | value sections; see .dsh-hud-item. */
    [data-dsh-quota-hud] .dsh-hud-popover-empty {
      font-size: 11px;
      color: var(--q-fg-2);
    }
    [data-dsh-quota-hud] .dsh-hud-popover-action {
      width: 100%;
      padding: 4px 6px;
      border: 1px solid var(--q-border);
      border-radius: 6px;
      background: transparent;
      color: var(--q-fg-2);
      font: inherit;
      font-size: 10.5px;
      cursor: pointer;
      pointer-events: auto;
    }
    [data-dsh-quota-hud] .dsh-hud-popover-action:hover {
      color: var(--q-fg);
      background: var(--q-scrim);
    }
    [data-dsh-quota-hud] .dsh-hud-popover-action:focus-visible {
      outline: 2px solid var(--q-fg);
      outline-offset: 1px;
    }

    /* ---- Popover: one card per service/model, aligned pill | bar | value ---- */
    [data-dsh-quota-hud] {
      --qh-surface: var(--dsw-alias-bg-layer-1, #1e1f23);
      --qh-tile: var(--dsw-alias-bg-layer-2, #26272c);
      --qh-line: var(--dsw-alias-border-l1, rgba(255, 255, 255, 0.06));
      --qh-line-2: var(--dsw-alias-border-l2, rgba(255, 255, 255, 0.12));
      --qh-fg: var(--dsw-alias-label-primary, #e8e8e8);
      --qh-fg-2: var(--dsw-alias-label-secondary, #9aa0a6);
      --qh-track: var(--q-track, rgba(255, 255, 255, 0.08));
      --qh-ok: var(--q-success, #6fa78f);
      --qh-warn: var(--q-warn, #d0a25f);
      --qh-err: var(--q-error, #cf827d);
    }
    @media (prefers-color-scheme: light) {
      [data-dsh-quota-hud] {
        --qh-surface: var(--dsw-alias-bg-layer-1, #ffffff);
        --qh-tile: var(--dsw-alias-bg-layer-2, #f5f6f7);
        --qh-line: var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.06));
        --qh-line-2: var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.1));
        --qh-fg: var(--dsw-alias-label-primary, #1f2328);
        --qh-fg-2: var(--dsw-alias-label-secondary, #5f6368);
        --qh-track: var(--q-track, rgba(0, 0, 0, 0.07));
        --qh-ok: var(--q-success, #3f7a63);
        --qh-warn: var(--q-warn, #a87526);
        --qh-err: var(--q-error, #b04a46);
      }
    }
    [data-dsh-quota-hud] .dsh-hud-popover {
      width: 340px;
      max-width: calc(100vw - 24px);
      max-height: min(70vh, 520px);
      padding: 12px;
      gap: 10px;
      border-radius: 14px;
      border-color: var(--qh-line-2);
      background: var(--qh-surface);
      box-shadow: 0 16px 40px rgba(0, 0, 0, 0.35), 0 2px 6px rgba(0, 0, 0, 0.2);
    }
    [data-dsh-quota-hud].is-narrow .dsh-hud-popover {
      width: min(${NARROW_POPOVER_WIDTH}px, calc(100vw - ${POPOVER_VIEWPORT_GUTTER}px));
      max-height: min(320px, calc(100vh - 32px));
    }
    [data-dsh-quota-hud] .dsh-hud-popover-title {
      font-size: 13px;
      border-bottom: 0;
      padding: 0 2px;
    }
    [data-dsh-quota-hud] .dsh-hud-popover-count {
      padding: 1px 8px;
      border-radius: 999px;
      background: var(--qh-tile);
      font-size: 10.5px;
    }
    [data-dsh-quota-hud] .dsh-hud-grid {
      display: grid;
      grid-template-columns: 1fr;
      gap: 8px;
    }
    [data-dsh-quota-hud] .dsh-hud-sec {
      display: flex;
      flex-direction: column;
      gap: 7px;
      min-width: 0;
      padding: 10px 12px;
      border: 1px solid var(--qh-line);
      border-radius: 10px;
      background: var(--qh-tile);
    }
    [data-dsh-quota-hud] .dsh-hud-grphead {
      display: flex;
      align-items: center;
      gap: 7px;
      min-width: 0;
    }
    [data-dsh-quota-hud] .dsh-hud-svc {
      flex: none;
      padding: 1px 6px;
      border: 1px solid var(--qh-line-2);
      border-radius: 5px;
      background: var(--qh-surface);
      color: var(--qh-fg-2);
      font-size: 9.5px;
      font-weight: 800;
      letter-spacing: 0.06em;
      text-transform: uppercase;
    }
    [data-dsh-quota-hud] .dsh-hud-grp {
      flex: 1 1 auto;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: var(--qh-fg);
      font-size: 12.5px;
      font-weight: 600;
    }
    [data-dsh-quota-hud] .dsh-hud-item {
      display: grid;
      grid-template-columns: 38px minmax(0, 1fr) minmax(0, 76px);
      align-items: center;
      gap: 10px;
      padding: 3px 6px;
      margin: 0 -6px;
      border-radius: 7px;
      transition: background-color 0.15s ease;
    }
    [data-dsh-quota-hud] .dsh-hud-item.is-active {
      background: var(--qh-surface);
    }
    [data-dsh-quota-hud] .dsh-hud-pill {
      justify-self: start;
      padding: 0 7px;
      border: 1px solid var(--qh-line-2);
      border-radius: 999px;
      color: var(--qh-fg-2);
      font-size: 10.5px;
      font-weight: 600;
      line-height: 1.75;
      white-space: nowrap;
    }
    [data-dsh-quota-hud] .dsh-hud-track {
      height: 6px;
      border-radius: 999px;
      background: var(--qh-track);
      overflow: hidden;
    }
    [data-dsh-quota-hud] .dsh-hud-track.is-none {
      background: transparent;
    }
    [data-dsh-quota-hud] .dsh-hud-fill {
      display: block;
      height: 100%;
      border-radius: inherit;
      background: var(--qh-ok);
      transition: width 0.25s ease;
    }
    [data-dsh-quota-hud] .dsh-hud-fill.is-warn { background: var(--qh-warn); }
    [data-dsh-quota-hud] .dsh-hud-fill.is-error { background: var(--qh-err); }
    [data-dsh-quota-hud] .dsh-hud-amt {
      min-width: 0;
      max-width: 100%;
      overflow: hidden;
      text-overflow: ellipsis;
      justify-self: end;
      color: var(--qh-fg);
      font-size: 12.5px;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    [data-dsh-quota-hud] .dsh-hud-amt.is-warn { color: var(--qh-warn); }
    [data-dsh-quota-hud] .dsh-hud-amt.is-error { color: var(--qh-err); }
    [data-dsh-quota-hud] .dsh-hud-popover-action {
      padding: 7px 10px;
      border-color: var(--qh-line-2);
      border-radius: 9px;
      color: var(--qh-fg);
      font-size: 12px;
      font-weight: 600;
    }
    @media (prefers-reduced-motion: reduce) {
      [data-dsh-quota-hud] .dsh-hud-fill,
      [data-dsh-quota-hud] .dsh-hud-item { transition: none; }
    }
  `
  document.head.appendChild(styleEl)
  document.body.appendChild(hudEl)

  let pos = getSavedPosition()
  hudEl.style.left = `${pos.x}px`
  hudEl.style.top = `${pos.y}px`

  // Drag interaction
  let isDragging = false
  let startX = 0
  let startY = 0
  let initialLeft = 0
  let initialTop = 0
  let moved = false
  let isPointerOver = false
  let isHoverCardVisible = false
  let isPinned = false
  let paused = readPausedState()
  let hoverHideTimer: ReturnType<typeof setTimeout> | null = null

  const motionQuery = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : null
  let prefersReducedMotion = motionQuery?.matches === true

  // Distinguishes a touch tap from a mouse click on hybrid devices so only touch
  // pins the card open while a mouse keeps the historical tap-to-open-panel action.
  let lastInteractionWasTouch = false

  function bindDragEndListeners(): void {
    window.addEventListener('mousemove', onPointerMove)
    window.addEventListener('mouseup', onPointerUp)
    window.addEventListener('touchmove', onPointerMove, { passive: false })
    window.addEventListener('touchend', onPointerUp)
    // Release paths that a plain mouseup/touchend can miss: pointer cancellation
    // (mobile gestures), a window blur while dragging outside, or a system
    // interruption. Without these `isDragging` stayed true and froze the carousel.
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerUp)
    window.addEventListener('touchcancel', onPointerUp)
    window.addEventListener('blur', onPointerUp)
  }

  function unbindDragEndListeners(): void {
    window.removeEventListener('mousemove', onPointerMove)
    window.removeEventListener('mouseup', onPointerUp)
    window.removeEventListener('touchmove', onPointerMove)
    window.removeEventListener('touchend', onPointerUp)
    window.removeEventListener('pointerup', onPointerUp)
    window.removeEventListener('pointercancel', onPointerUp)
    window.removeEventListener('touchcancel', onPointerUp)
    window.removeEventListener('blur', onPointerUp)
  }

  function isHudButtonTarget(target: EventTarget | null): boolean {
    const el = target as Element | null
    if (!el || typeof el.closest !== 'function') return false
    return el.closest('.dsh-hud-popover') !== null
  }

  function onPointerDown(e: MouseEvent | TouchEvent) {
    // Clicks inside the hover card (pause / open panel) are real controls: never
    // start a drag from there or the follow-up "tap" would toggle the panel.
    if (isHudButtonTarget(e.target)) return

    isDragging = true
    moved = false
    lastInteractionWasTouch = 'touches' in e
    hudEl.style.cursor = 'grabbing'
    hudEl.style.transition = 'none'

    const clientX = 'touches' in e ? e.touches[0]!.clientX : e.clientX
    const clientY = 'touches' in e ? e.touches[0]!.clientY : e.clientY
    startX = clientX
    startY = clientY
    initialLeft = hudEl.offsetLeft
    initialTop = hudEl.offsetTop

    bindDragEndListeners()
  }

  function onPointerMove(e: MouseEvent | TouchEvent) {
    if (!isDragging) return
    const clientX = 'touches' in e ? e.touches[0]!.clientX : e.clientX
    const clientY = 'touches' in e ? e.touches[0]!.clientY : e.clientY
    const dx = clientX - startX
    const dy = clientY - startY

    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
      moved = true
      if ('touches' in e && e.cancelable) e.preventDefault()
    }

    const newX = Math.max(8, Math.min(window.innerWidth - 54, initialLeft + dx))
    const newY = Math.max(8, Math.min(window.innerHeight - 54, initialTop + dy))
    hudEl.style.left = `${newX}px`
    hudEl.style.top = `${newY}px`
  }

  function onPointerUp() {
    if (!isDragging) return
    isDragging = false
    hudEl.style.cursor = 'grab'
    hudEl.style.transition = 'transform 0.16s ease, left 0.2s ease, top 0.2s ease'

    unbindDragEndListeners()

    if (!moved) {
      // Touch has no hover: a tap opens the pinned card (pause button included)
      // instead of jumping straight into the panel. The card's footer still
      // reaches the panel, and desktop keeps its historical tap-to-open behaviour.
      if (lastInteractionWasTouch) setPinned(!isPinned)
      else openDashboard()
      return
    }

    // Snap to left or right
    const currentLeft = hudEl.offsetLeft
    const currentTop = hudEl.offsetTop
    const snapLeft = currentLeft < window.innerWidth / 2 ? 14 : window.innerWidth - 60
    const clampedTop = Math.max(14, Math.min(window.innerHeight - 60, currentTop))

    pos = { x: snapLeft, y: clampedTop }
    hudEl.style.left = `${pos.x}px`
    hudEl.style.top = `${pos.y}px`
    savePosition(pos)
    render()
  }

  hudEl.addEventListener('mousedown', onPointerDown)
  hudEl.addEventListener('touchstart', onPointerDown, { passive: false })

  function cancelHoverHide(): void {
    if (hoverHideTimer !== null) {
      clearTimeout(hoverHideTimer)
      hoverHideTimer = null
    }
  }

  function showHoverCard(): void {
    cancelHoverHide()
    if (isHoverCardVisible) return
    isHoverCardVisible = true
    hudEl.classList.add('is-hovered')
  }

  function hideHoverCardSoon(): void {
    if (isPinned) return
    cancelHoverHide()
    // A short grace period lets the pointer cross the 8px gap into the card
    // without the card unmounting mid-way (the gap is outside hudEl's box).
    hoverHideTimer = setTimeout(() => {
      hoverHideTimer = null
      if (isPointerOver || isPinned) return
      isHoverCardVisible = false
      hudEl.classList.remove('is-hovered')
    }, HOVER_HIDE_DELAY_MS)
  }

  hudEl.addEventListener('pointerenter', (event: PointerEvent) => {
    if (event.pointerType !== 'mouse') return
    isPointerOver = true
    showHoverCard()
  })
  hudEl.addEventListener('pointerleave', (event: PointerEvent) => {
    if (event.pointerType !== 'mouse') return
    isPointerOver = false
    hideHoverCardSoon()
  })

  function setPinned(value: boolean, options: { focusHud?: boolean } = {}): void {
    if (isPinned === value) return
    isPinned = value
    hudEl.classList.toggle('is-open', isPinned)
    hudEl.setAttribute('aria-expanded', isPinned ? 'true' : 'false')
    render()
    if (isPinned) {
      cancelHoverHide()
      hudEl.classList.add('is-hovered')
    } else if (!isPointerOver) {
      // Explicit close (tap again / Esc / open panel): hide now instead of waiting
      // out the pointer-traversal grace period.
      cancelHoverHide()
      isHoverCardVisible = false
      hudEl.classList.remove('is-hovered')
      if (options.focusHud) hudEl.focus({ preventScroll: true })
    } else if (options.focusHud) {
      hudEl.focus({ preventScroll: true })
    }
  }

  function togglePaused(): void {
    paused = !paused
    savePausedState(paused)
    render()
  }

  // The legacy overlay path toggles controller state; slot hosts select the
  // registered main panel through layout. Keep the fallback in one place.
  function openDashboard(): void {
    if (typeof options.openPanel === 'function') {
      try {
        options.openPanel()
      } catch (error) {
        console.warn('[dsh-quota] panel selection failed:', (error as Error)?.message ?? error)
      }
      return
    }
    controller.toggle()
  }

  function onHudClick(event: MouseEvent): void {
    const target = event.target as Element | null
    if (!target || typeof target.closest !== 'function') return

    if (target.closest('.dsh-hud-pause')) {
      event.preventDefault()
      event.stopPropagation()
      togglePaused()
      return
    }
    if (target.closest('.dsh-hud-open-panel')) {
      event.preventDefault()
      event.stopPropagation()
      setPinned(false)
      openDashboard()
    }
  }

  function onHudKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      if (!isPinned) return
      event.preventDefault()
      setPinned(false, { focusHud: true })
      return
    }
    if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'Spacebar') return
    // Enter/Space on the pause button keeps its native button behaviour.
    if (event.target !== hudEl) return
    event.preventDefault()
    setPinned(!isPinned)
  }

  hudEl.addEventListener('click', onHudClick)
  hudEl.addEventListener('keydown', onHudKeyDown)

  // Window resize / monitor change: re-clamp so the HUD cannot end up off-screen.
  function clampHudPosition(): void {
    const maxX = Math.max(8, window.innerWidth - 54)
    const maxY = Math.max(8, window.innerHeight - 54)
    const currentLeft = Number.parseFloat(hudEl.style.left)
    const currentTop = Number.parseFloat(hudEl.style.top)
    const sourceX = Number.isFinite(currentLeft) ? currentLeft : pos.x
    const sourceY = Number.isFinite(currentTop) ? currentTop : pos.y
    const x = Math.min(Math.max(8, sourceX), maxX)
    const y = Math.min(Math.max(8, sourceY), maxY)
    if (x !== pos.x || y !== pos.y) {
      pos = { x, y }
      savePosition(pos)
    }
    hudEl.style.left = `${pos.x}px`
    hudEl.style.top = `${pos.y}px`
  }

  const onWindowResize = (): void => {
    clampHudPosition()
    if (typeof document !== 'undefined' && document.hidden) return
    render()
  }
  window.addEventListener('resize', onWindowResize)

  const onMotionPreferenceChange = (event: MediaQueryListEvent): void => {
    prefersReducedMotion = event.matches
    render()
  }
  if (motionQuery && typeof motionQuery.addEventListener === 'function') {
    motionQuery.addEventListener('change', onMotionPreferenceChange)
  }

  // Tag helper: the provider tag alone cannot tell Antigravity's Gemini quota
  // from its Claude/GPT quota, so a group-aware tag wins where one exists.
  function getProviderTag(provider: string): string {
    const map: Record<string, string> = {
      deepseek: 'DSK',
      antigravity: 'AGY',
      cursor: 'CUR',
      codex: 'CDX',
      github_copilot: 'COP',
      openai_billing: 'OAI',
      claude: 'CLD',
      kimi: 'KMI',
      glm: 'GLM',
      minimax: 'MMX',
      qwen: 'QWN',
      volcengine: 'ARK',
      opencode_go: 'OPN',
      custom_api: 'API',
    }
    return map[provider] || provider.slice(0, 3).toUpperCase()
  }

  /**
   * Dial tag for one metric. The provider tag stays the fallback; a group or
   * window that names a model wins so the carousel's single line identifies
   * which model's quota is on screen (`GEM`, `CLD`, `FAST`, `AGNT`).
   */
  function getModelTag(provider: string, groupTitle: string, window: MetricWindow): string {
    const group = groupTitle.toLowerCase()
    const windowId = (window.id || '').toLowerCase()
    if (provider === 'antigravity') {
      if (group.includes('gemini') || windowId.includes('gemini') || windowId.includes('argon')) return 'GEM'
      if (group.includes('claude') || group.includes('gpt') || windowId.includes('claude') || windowId.includes('3p')) return 'CLD'
    }
    if (provider === 'cursor') {
      if (windowId === 'cursor-auto') return 'FAST'
      if (windowId === 'cursor-named') return 'AGNT'
    }
    return getProviderTag(provider)
  }

  function isMetricSelected(cardProvider: string, cardId: string, groupTitle: string, windowId: string, selectedMetrics?: string[]): boolean {
    if (!Array.isArray(selectedMetrics)) return true
    const hasCustomSelection = selectedMetrics.some(k => typeof k === 'string' && (k.startsWith(`${cardProvider}::`) || k.startsWith(`${cardId}::`)))
    if (!hasCustomSelection) return true
    if (selectedMetrics.includes(`${cardProvider}::__none__`) || selectedMetrics.includes(`${cardId}::__none__`)) return false

    const exactKey = makeHudMetricKey(cardProvider, groupTitle, windowId)
    if (selectedMetrics.includes(exactKey)) return true

    // Flexible match for antigravity weekly / 5h
    if (cardProvider === 'antigravity') {
      const isWeekly = windowId.toLowerCase().includes('weekly')
      const isArgon = groupTitle.toLowerCase().includes('argon') || windowId.toLowerCase().includes('argon')
      const isGemini = !isArgon && (groupTitle.toLowerCase().includes('gemini') || windowId.toLowerCase().includes('gemini'))
      const isClaude = groupTitle.toLowerCase().includes('claude') || groupTitle.toLowerCase().includes('gpt') || windowId.toLowerCase().includes('claude') || windowId.toLowerCase().includes('3p')
      for (const sel of selectedMetrics) {
        if (typeof sel !== 'string' || !sel.startsWith('antigravity::')) continue
        if (sel.includes('__none__')) return false
        const lower = decodeURIComponent(sel).toLowerCase()
        const selWeekly = lower.includes('weekly') || lower.includes('周')
        const sel5h = lower.includes('5h') || lower.includes('5-hour') || lower.includes('five') || lower.includes('5小时')
        const selArgon = lower.includes('argon')
        const selGemini = !selArgon && lower.includes('gemini')
        const selClaude = lower.includes('claude') || lower.includes('gpt') || lower.includes('3p')

        if (isArgon && selArgon && ((isWeekly && selWeekly) || (!isWeekly && sel5h))) return true
        if (isGemini && selGemini && ((isWeekly && selWeekly) || (!isWeekly && sel5h))) return true
        if (isClaude && selClaude && ((isWeekly && selWeekly) || (!isWeekly && sel5h))) return true
        if (!selArgon && !selGemini && !selClaude && ((isWeekly && selWeekly) || (!isWeekly && sel5h))) return true
      }
    }

    // Flexible match for Balance cards
    if (groupTitle === 'Balance' || windowId === cardId || windowId.endsWith('-balance')) {
      for (const sel of selectedMetrics) {
        if (typeof sel === 'string' && (sel.startsWith(`${cardProvider}::`) || sel.startsWith(`${cardId}::`))) {
          const lower = decodeURIComponent(sel).toLowerCase()
          if (lower.includes('balance') || lower.includes('余额') || lower.includes('额度')) return true
        }
      }
    }

    return false
  }

  /** Drop trailing parentheticals so a window label can name a row: `Fast Requests (Cursor 核心模型)` → `Fast Requests`. */
  function compactWindowLabel(label: string): string {
    const text = typeof label === 'string' ? label.trim() : ''
    if (text === '') return text
    return text.replace(/\s*[（(][^）)]*[）)]\s*/g, ' ').trim()
  }

  /**
   * Drop a leading service name from a group title so the model column keeps
   * the words that differ between rows: `Cursor Plan Usage` reads `Plan Usage`
   * and `OpenCode Go Plan Limits` reads `Plan Limits`, while
   * `Gemini Models` / `Claude and GPT models` stay untouched.
   */
  function compactModelLabel(model: string, service: string): string {
    const text = model.trim()
    const name = service.trim()
    if (text === '' || name === '') return text
    if (text.toLowerCase().startsWith(`${name.toLowerCase()} `)) {
      const rest = text.slice(name.length + 1).trim()
      if (rest !== '') return rest
    }
    return text
  }

  /** `Claude and GPT models` reads better as `Claude/GPT Models` in a narrow HUD row. */
  function normalizeModelText(text: string): string {
    return text.replace(/claude\s+and\s+gpt\s+models/i, 'Claude/GPT Models')
  }

  /** Window name used when a group title is too generic to name its rows. */
  function windowDisplayName(window: MetricWindow): string {
    const text = compactWindowLabel(window.label)
    const lower = text.toLowerCase()
    if (/(^|[^0-9])5\s*[- ]?h|5\s*小时|five[\s-]?hour/.test(lower)) return '5h Limits'
    if (/weekly|week|周/.test(lower)) return 'Weekly Limits'
    if (/monthly|month|月度|月/.test(lower)) return 'Monthly Limits'
    return text
  }

  /** `Plan Usage` / `Plan Limits` say nothing about which window a row is. */
  function isGenericGroup(text: string): boolean {
    return /^plan\b/i.test(text.trim())
  }

  function formatBalanceAmount(card: AuthCardItem): string | undefined {
    const balance = card.balance
    if (!balance || typeof balance.remaining !== 'number' || !Number.isFinite(balance.remaining)) return undefined
    const currency = balance.currency
    const symbol = currency === 'USD' ? '$' : (currency === 'TOKEN' || currency === 'COUNT' ? '' : '¥')
    const digits = currency === 'TOKEN' || currency === 'COUNT' ? 0 : 2
    return `${symbol}${balance.remaining.toFixed(digits)}`
  }

  function getMetricsList(cards: AuthCardItem[], config?: QuotaConfig): HudMetric[] {
    const list: HudMetric[] = []

    const hudProviders = config?.floatingHudProviders
    const selectedMetrics = config?.floatingHudMetrics

    const toMetric = (card: AuthCardItem, groupTitle: string, window: MetricWindow, model: string = groupTitle): HudMetric => {
      const kind = windowQuotaKind(window)
      const quantified = isQuantified(window)
      const amountText = typeof window.amountText === 'string' ? window.amountText.trim() : ''
      return {
        key: makeHudMetricKey(card.provider, groupTitle, window.id),
        provider: card.provider,
        cardId: card.id,
        name: `${card.name} · ${groupTitle} · ${window.label}`,
        service: card.name,
        model,
        shortLabel: inferMetricShortLabel(window),
        tag: getModelTag(card.provider, groupTitle, window),
        kind,
        remainingPercent: quantified ? Math.max(0, Math.min(100, Math.round(window.remainingPercent))) : undefined,
        amountText: kind === 'balance' ? (amountText !== '' ? amountText : formatBalanceAmount(card)) : undefined,
      }
    }

    for (const card of cards) {
      if (card.status !== 'ok' && card.status !== 'warn') continue

      // Filter by floatingHudProviders if configured
      if (Array.isArray(hudProviders)) {
        if (!hudProviders.includes(card.id) && !hudProviders.includes(card.provider)) {
          continue
        }
      }

      const tag = getProviderTag(card.provider)

      // Balance-only card: show the amount, never derive a percentage from it.
      if (card.groups.length === 0) {
        if (card.balance === undefined) continue
        const key = makeHudMetricKey(card.provider, 'Balance', card.id)
        if (!isMetricSelected(card.provider, card.id, 'Balance', card.id, selectedMetrics)) {
          continue
        }
        list.push({
          key,
          provider: card.provider,
          cardId: card.id,
          name: `${card.name} · 账户余额`,
          service: card.name,
          model: '',
          shortLabel: '余额',
          tag,
          kind: 'balance',
          amountText: formatBalanceAmount(card),
        })
        continue
      }

      const cardStartIndex = list.length
      for (const group of card.groups) {
        // Two windows of one group can share a pill (Cursor's two monthly
        // windows). Then the group title cannot name the row, so the window's
        // own label does: `Fast Requests` / `Other Models`.
        const pills = group.windows.map(window => inferMetricShortLabel(window))
        const pillsCollide = new Set(pills).size < pills.length
        // Keep maximum pills for the model selection below; this is about the
        // group's own name being generic, independent of the window count.
        const groupModel = compactModelLabel(group.title, card.name)
        const useWindowName = isGenericGroup(groupModel) || pillsCollide
        for (const window of group.windows) {
          // Connectivity-only windows carry no quota; they do not belong in a
          // quota carousel (`CLD 连通 正常` was noise, not a number).
          if (windowQuotaKind(window) === 'liveness') continue
          if (!isMetricSelected(card.provider, card.id, group.title, window.id, selectedMetrics)) {
            continue
          }
          const model = normalizeModelText(useWindowName ? windowDisplayName(window) : group.title)
          list.push(toMetric(card, group.title, window, model))
        }
      }

      // If card was selected for HUD, not explicitly muted with __none__, but zero metrics matched (e.g. key drift), fallback to include all card windows
      const hasExplicitNone = Array.isArray(selectedMetrics) && selectedMetrics.some(k => k === `${card.provider}::__none__` || k === `${card.id}::__none__`)
      if (list.length === cardStartIndex && !hasExplicitNone && card.groups.length > 0) {
        for (const group of card.groups) {
          const pills = group.windows.map(window => inferMetricShortLabel(window))
          const pillsCollide = new Set(pills).size < pills.length
          const groupModel = compactModelLabel(group.title, card.name)
          const useWindowName = isGenericGroup(groupModel) || pillsCollide
          for (const window of group.windows) {
            if (windowQuotaKind(window) === 'liveness') continue
            const model = normalizeModelText(useWindowName ? windowDisplayName(window) : group.title)
            list.push(toMetric(card, group.title, window, model))
          }
        }
      }
    }

    return list
  }

  let activeIndex = 0
  let intervalTimer: ReturnType<typeof setInterval> | null = null

  function captureFocusTarget(): FocusTarget {
    if (typeof document === 'undefined') return null
    const active = document.activeElement
    if (!active) return null
    if (active === hudEl) return 'host'
    if (typeof active.closest === 'function') {
      if (active.closest('.dsh-hud-pause')) return 'pause'
      if (active.closest('.dsh-hud-open-panel')) return 'panel'
    }
    return null
  }

  function restoreFocusTarget(target: FocusTarget): void {
    if (target === null) return
    if (target === 'host') {
      hudEl.focus({ preventScroll: true })
      return
    }
    const selector = target === 'pause' ? '.dsh-hud-pause' : '.dsh-hud-open-panel'
    const el = hudEl.querySelector<HTMLElement>(selector)
    el?.focus({ preventScroll: true })
  }

  function setHudAriaLabel(label: string): void {
    hudEl.setAttribute('aria-label', label)
  }

  function pauseButtonHtml(): string {
    const label = paused ? '继续轮播' : '暂停轮播'
    const icon = paused ? PLAY_ICON : PAUSE_ICON
    return `<button type="button" class="dsh-hud-icon-button dsh-hud-pause" aria-label="${label}" aria-pressed="${paused ? 'true' : 'false'}" title="${label}">${icon}</button>`
  }

  function render() {
    const state = controller.getSnapshot()
    const isEnabled = state.config?.showFloatingHud !== false

    if (!isEnabled) {
      hudEl.style.display = 'none'
      return
    }
    hudEl.style.display = 'flex'

    const metrics = getMetricsList(state.cards, state.config)
    const focusTarget = captureFocusTarget()
    const docked = isDockedPosition(pos)
    const circleClass = `dsh-hud-circle${docked ? ' docked' : ''}`

    hudEl.classList.toggle('is-narrow', window.innerWidth < NARROW_BREAKPOINT)
    const placement = computePopoverPlacement(pos, window.innerWidth)
    const popoverClass = `dsh-hud-popover ${placement.vertical} ${placement.horizontal}`

    if (metrics.length === 0) {
      const hasMetricSelection = Array.isArray(state.config?.floatingHudMetrics)
      // A connected service that only reports liveness is not a connection
      // problem: say there is no quota to show instead of "未连接服务".
      const hasCards = Array.isArray(state.cards)
        && state.cards.some(card => card.status === 'ok' || card.status === 'warn')
      const emptyTitle = hasMetricSelection ? '未选择额度' : hasCards ? '暂无可展示额度' : '未连接服务'
      const emptyHint = hasMetricSelection
        ? '请在设置中选择要显示的额度窗口'
        : hasCards ? '当前服务只提供连通性或不含额度数据' : '点击打开面板完成服务连接'
      setHudAriaLabel(`额度监控：${emptyTitle}。按 Enter 展开提示`)
      hudEl.innerHTML = `
        <div class="${circleClass}">
          ${neutralRingSvg()}
          <div class="dsh-hud-content">
            <span class="dsh-hud-percent">--</span>
            <span class="dsh-hud-tag">AI</span>
          </div>
        </div>
        <div class="${popoverClass}" role="group" aria-label="额度状态">
          <div class="dsh-hud-popover-title">
            <span class="dsh-hud-popover-title-text">AI 额度监控</span>
            <span class="dsh-hud-popover-count">${emptyTitle}</span>
          </div>
          <div class="dsh-hud-popover-empty">${emptyHint}</div>
          <button type="button" class="dsh-hud-popover-action dsh-hud-open-panel" aria-label="打开额度面板">打开面板</button>
        </div>
      `
      restoreFocusTarget(focusTarget)
      return
    }

    if (activeIndex >= metrics.length) activeIndex = 0
    const current = metrics[activeIndex]!
    const quantified = isQuantifiedMetric(current)
    const percent = quantified ? Math.round(current.remainingPercent!) : undefined
    const exhausted = percent !== undefined && percent <= 0
    const tone = percent !== undefined ? statusTone(percent) : undefined

    // The dial's tag line names the model group and the window it belongs to,
    // so a four-metric Antigravity carousel reads as GEM·5h / GEM·周 / CLD·5h /
    // CLD·周 instead of the same provider acronym four times.
    // Only a short provider tag leaves room for the window suffix; a four-letter
    // tag (FAST / AGNT) already tells the two Cursor windows apart on its own.
    const showWindow = current.kind === 'usage'
      && current.tag.length <= 3
      && current.shortLabel !== '余额'
      && current.shortLabel !== '连通'
      && current.shortLabel !== '状态'
    const ballTag = showWindow ? `${current.tag}·${current.shortLabel}` : current.tag

    const ariaText = metricAriaText(current)
    setHudAriaLabel(
      isPinned
        ? `额度监控：${ariaText}。已展开明细，按 Esc 收起`
        : `额度监控：${ariaText}。按 Enter 展开明细`,
    )

    // Group by service + model so each provider block reads as its own card,
    // then order the windows inside a block (5h -> day -> week -> month -> balance)
    // so every service lists them the same way instead of by API response order.
    const popoverRows = (() => {
      const rank = (m: HudMetric): number => {
        const label = String(m.shortLabel ?? '')
        if (m.kind === 'balance' || label === '余额') return 90
        if (/5h|时/.test(label)) return 10
        if (/日/.test(label)) return 20
        if (/周/.test(label)) return 30
        if (/月/.test(label)) return 40
        return 50
      }
      const groups: Array<{ provider: string; service: string; model: string; items: Array<{ m: HudMetric; i: number }> }> = []
      const byKey = new Map<string, (typeof groups)[number]>()
      metrics.forEach((m, i) => {
        // Account/card id belongs in the grouping key. Two accounts of the same
        // provider can otherwise share a model name and collapse into one card.
        const key = `${m.provider}||${m.cardId}||${m.model ?? ''}`
        let group = byKey.get(key)
        if (group === undefined) {
          group = { provider: m.provider, service: m.service, model: m.model ?? '', items: [] }
          byKey.set(key, group)
          groups.push(group)
        }
        group.items.push({ m, i })
      })
      for (const group of groups) group.items.sort((a, b) => rank(a.m) - rank(b.m) || a.i - b.i)
      const sections = groups.map(group => {
        const groupName = group.model === '' ? group.service : `${group.service} · ${group.model}`
        const head = `<div class="dsh-hud-grphead"><span class="dsh-hud-svc">${getProviderTag(group.provider)}</span><span class="dsh-hud-grp" title="${groupName}">${groupName}</span></div>`
        const rows = group.items.map(({ m, i }) => {
          const quantifiedRow = isQuantifiedMetric(m)
          const rowTone = quantifiedRow ? statusTone(m.remainingPercent!) : ''
          const fillClass = rowTone === '' ? '' : ` is-${rowTone}`
          const activeClass = i === activeIndex ? ' is-active' : ''
          const remainder = quantifiedRow
            ? Math.max(0, Math.min(100, Math.round(m.remainingPercent!)))
            : 0
          // A ratio gets a bar; balance / liveness keep the slot empty so the
          // three columns still line up row to row.
          const track = quantifiedRow
            ? `<span class="dsh-hud-track"><i class="dsh-hud-fill${fillClass}" style="width:${remainder}%"></i></span>`
            : '<span class="dsh-hud-track is-none"></span>'
          const value = quantifiedRow ? `${remainder}%` : metricValueText(m)
          return `<div class="dsh-hud-item${activeClass}" title="${m.name}"><span class="dsh-hud-pill">${m.shortLabel}</span>${track}<span class="dsh-hud-amt${fillClass}" title="${value}">${value}</span></div>`
        }).join('')
        return `<div class="dsh-hud-sec">${head}${rows}</div>`
      }).join('')
      return `<div class="dsh-hud-grid">${sections}</div>`
    })()

    // A percentage ring is only legitimate for `usage` windows; balance/liveness/
    // unknown render a neutral dial instead of a fabricated full/empty ring.
    // The ring itself always uses the dashboard brand colour; status is a small
    // dot next to the provider tag (and the popover value text), never a
    // whole-ball green/yellow/red flood.
    let ringHtml = ''
    let centerHtml = ''
    let statusDotHtml = ''
    if (quantified) {
      const radius = 18
      const circumference = 2 * Math.PI * radius
      const offset = circumference - (percent! / 100) * circumference
      ringHtml = `
        <svg class="dsh-hud-svg" viewBox="0 0 46 46" aria-hidden="true" focusable="false">
          <circle class="dsh-hud-ring-track" cx="23" cy="23" r="${radius}"></circle>
          <circle class="dsh-hud-ring-value" cx="23" cy="23" r="${radius}"
            stroke-dasharray="${circumference}" stroke-dashoffset="${offset}"></circle>
        </svg>
      `
      centerHtml = `<span class="dsh-hud-percent${exhausted ? ' is-empty' : ''}">${percent}%</span>`
      if (tone === 'warn' || tone === 'error') {
        statusDotHtml = `<span class="dsh-hud-status-dot is-${tone}" aria-hidden="true"></span>`
      }
    } else if (current.kind === 'balance') {
      ringHtml = neutralRingSvg()
      centerHtml = `<span class="dsh-hud-percent dsh-hud-percent-amount">${compactHudAmount(current.amountText || '—')}</span>`
    } else if (current.kind === 'liveness') {
      centerHtml = `<span class="dsh-hud-percent dsh-hud-percent-liveness">✓</span>`
    } else {
      centerHtml = `<span class="dsh-hud-percent">--</span>`
    }

    hudEl.innerHTML = `
      <div class="${circleClass}${exhausted ? ' is-exhausted' : ''}">
        ${ringHtml}
        <div class="dsh-hud-content">
          ${centerHtml}
          <span class="dsh-hud-tag${ballTag.length > 4 ? ' is-compact' : ''}" title="${current.name}">${ballTag}${statusDotHtml}</span>
        </div>
      </div>
      <div class="${popoverClass}" role="group" aria-label="额度明细">
        <div class="dsh-hud-popover-title">
          <span class="dsh-hud-popover-title-text">AI 额度监控</span>
          <span class="dsh-hud-popover-count">${activeIndex + 1}/${metrics.length}</span>
          ${pauseButtonHtml()}
        </div>
        ${popoverRows}
        <button type="button" class="dsh-hud-popover-action dsh-hud-open-panel" aria-label="打开额度面板">打开面板</button>
      </div>
    `
    restoreFocusTarget(focusTarget)
  }

  function shouldAdvanceCarousel(): boolean {
    // Pause the 4.5s carousel while the tab/window is hidden, while the user reads
    // the card, drags the ball, or when the OS asks for reduced motion.
    if (typeof document !== 'undefined' && document.hidden) return false
    if (prefersReducedMotion) return false
    if (paused || isPinned || isHoverCardVisible || isDragging) return false
    if (typeof document !== 'undefined' && document.activeElement === hudEl) return false
    return true
  }

  intervalTimer = setInterval(() => {
    if (!shouldAdvanceCarousel()) return
    const state = controller.getSnapshot()
    const metrics = getMetricsList(state.cards, state.config)
    if (metrics.length > 1) {
      activeIndex = (activeIndex + 1) % metrics.length
      render()
    }
  }, CAROUSEL_INTERVAL_MS)

  const unsubscribe = controller.subscribe(render)
  render()

  return () => {
    if (intervalTimer !== null) clearInterval(intervalTimer)
    cancelHoverHide()
    unbindDragEndListeners()
    window.removeEventListener('resize', onWindowResize)
    if (motionQuery && typeof motionQuery.removeEventListener === 'function') {
      motionQuery.removeEventListener('change', onMotionPreferenceChange)
    }
    unsubscribe()
    hudEl.remove()
    styleEl.remove()
  }
}
