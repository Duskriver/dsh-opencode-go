/** Shared quota polling, formatting, severity helpers and compact SVG glyphs. */
import css from './UsagePill.module.css'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import {
  parseAccountSwitch,
  type AnalyticsExport,
  type AnalyticsQuery,
  type AnalyticsReport,
  type GoAccountSwitch,
  type GoModelCatalog,
  type GoSessionAccount,
  type GoUsage,
  type UsageWindow,
} from '../contracts.ts'
import type { OpencodeGoSettings } from './controller.ts'
import type { SharedModelCatalog } from './model-catalog-store.ts'
import { formatDateTime } from './presentation.ts'
import type { SidebarQuotaPlacement } from './sidebar-quota-placement.ts'

/** Batch credential-state reader shared by both sidebar quota mount points. */
export type SidebarCredentialReader = (
  refs: readonly string[],
) => Promise<Readonly<Record<string, { configured?: boolean } | undefined>>>

/** Common props shared by the composer pill and sidebar quota surfaces. */
export interface QuotaSurfaceSharedProps {
  settings: ConfigForm<OpencodeGoSettings>
  readUsage: (force?: boolean) => Promise<GoUsage>
  readAccountUsage?: (ref: string, force?: boolean) => Promise<GoUsage>
  readModels?: () => Promise<GoModelCatalog>
  /** Shared client-side model catalog cache; falls back to `readModels` when omitted. */
  catalog?: SharedModelCatalog
  /** Optional so an embedded/test render can omit the dashboard. */
  readAnalytics?: (query: AnalyticsQuery, signal?: AbortSignal) => Promise<AnalyticsReport>
  exportAnalytics?: (query: AnalyticsQuery, signal?: AbortSignal) => Promise<AnalyticsExport>
  analyticsReady?: SnapshotStore<boolean>
  t: (key: string, params?: Record<string, unknown>) => string
  getLocale?: () => string
  credentialChanges?: SnapshotStore<number>
  selectAccount?: (ref: string) => Promise<boolean>
  sessionId?: string
  sessionAccount?: GoSessionAccount
  /**
   * Open the console page instead of the in-place dialog. Set by the client
   * registration once the host declares a sidebar panel; omitted hosts (and
   * tests) keep the self-contained dialog. Returns whether navigation happened,
   * so a page withdrawn since the face was built still opens the dialog.
   */
  openUsagePage?: (accountRef?: string) => boolean
  /** Batch credential-state reader; omitted embedded faces keep their old usage-only behaviour. */
  describeCredentials?: SidebarCredentialReader
  /** Bring the reader to Settings → OpenCode Go; false means navigation was unavailable. */
  openSettings?: () => boolean | Promise<boolean>
  /** Shared local dock/floating state; omitted surfaces stay docked and never float. */
  placement?: SidebarQuotaPlacement
}

const unchanged = () => 0
const noSubscription = () => () => {}

/** Subscribe to a class-shaped Host ConfigForm while preserving its receiver. */
export function useSettingsSnapshot(settings: ConfigForm<OpencodeGoSettings>) {
  const read = useCallback(() => settings.getSnapshot(), [settings])
  const subscribe = useCallback((listener: () => void) => settings.subscribe(listener), [settings])
  return useSyncExternalStore(subscribe, read, read)
}

/** Subscribe to an optional credential-revision counter store. */
export function useCredentialRevision(credentialChanges?: SnapshotStore<number>): number {
  const read = useCallback(() => credentialChanges?.getSnapshot() ?? unchanged(), [credentialChanges])
  const subscribe = useCallback(
    (listener: () => void) => credentialChanges?.subscribe(listener) ?? noSubscription(),
    [credentialChanges],
  )
  return useSyncExternalStore(subscribe, read, read)
}

export interface UsageFailure {
  message?: string
  retainPrevious: boolean
  source?: string
  lastSwitch?: GoAccountSwitch
}

/** Only the Host's domain failure message is approved for display. */
export function usageFailure(error: unknown): UsageFailure {
  if (error && typeof error === 'object' && 'code' in error && error.code === 'opencode-go/usage-unavailable'
    && 'details' in error && error.details && typeof error.details === 'object') {
    const details = error.details as Record<string, unknown>
    let lastSwitch: GoAccountSwitch | undefined
    try { if (details.lastSwitch) lastSwitch = parseAccountSwitch(details.lastSwitch) } catch { /* Ignore malformed notices. */ }
    return {
      ...('message' in error && typeof error.message === 'string' ? { message: error.message } : {}),
      retainPrevious: details.retryable === true && details.retainPrevious === true,
      ...(typeof details.source === 'string' ? { source: details.source } : {}),
      ...(lastSwitch ? { lastSwitch } : {}),
    }
  }
  return { retainPrevious: false }
}

/**
 * A hung readUsage must not hold the refresh latch forever: after this long the
 * cycle gives up, keeping the last reading but flagging it stale, so the minute
 * timer and visibility refreshes regain their turn.
 */
const usageRefreshTimeoutMs = 30_000
const refreshTimedOut = Symbol('usage-refresh-timed-out')

function withRefreshTimeout(read: () => Promise<GoUsage>): Promise<GoUsage> {
  return new Promise<GoUsage>((resolve, reject) => {
    const timeout = setTimeout(() => reject(refreshTimedOut), usageRefreshTimeoutMs)
    read().then(
      value => { clearTimeout(timeout); resolve(value) },
      error => { clearTimeout(timeout); reject(error) },
    )
  })
}

export interface QuotaPollState {
  current: { reader: (force?: boolean) => Promise<GoUsage>; usage: GoUsage; updatedAt: number } | null
  usage: GoUsage | undefined
  failure: UsageFailure | null
  stale: boolean
  refreshing: boolean
  refresh: () => void
}

/** Poll one quota reader every minute and on document visibility, with hung-read protection. */
export function useQuotaPolling(
  readUsage: (force?: boolean) => Promise<GoUsage>,
  retainPreviousOnError: boolean,
): QuotaPollState {
  const [snapshot, setSnapshot] = useState<{ reader: typeof readUsage; usage: GoUsage; updatedAt: number } | null>(null)
  const [failed, setFailed] = useState<{ reader: typeof readUsage; failure: UsageFailure } | null>(null)
  const [stale, setStale] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const retryRef = useRef<() => void>(() => {})

  useEffect(() => {
    let alive = true
    let busy = false
    setSnapshot(null)
    setFailed(null)
    setStale(false)
    setRefreshing(false)
    const run = async (manual = false) => {
      if (busy || (!manual && document.visibilityState === 'hidden')) return
      busy = true
      setRefreshing(true)
      try {
        const value = await withRefreshTimeout(() => (manual ? readUsage(true) : readUsage()))
        if (alive) {
          setSnapshot({ reader: readUsage, usage: value, updatedAt: Date.now() })
          setFailed(null)
          setStale(false)
        }
      } catch (error: unknown) {
        if (alive) {
          if (error === refreshTimedOut) {
            setStale(true)
          } else {
            const parsed = usageFailure(error)
            setFailed({ reader: readUsage, failure: parsed })
            setSnapshot(previous => retainPreviousOnError && previous?.reader === readUsage && parsed.retainPrevious
              && typeof previous.usage.source === 'string' && previous.usage.source.length > 0
              && previous.usage.source === parsed.source ? previous : null)
            setStale(false)
          }
        }
      } finally {
        busy = false
        if (alive) setRefreshing(false)
      }
    }
    retryRef.current = () => { void run(true) }
    void run()
    const timer = setInterval(() => { void run() }, 60_000)
    const visible = () => { void run() }
    document.addEventListener('visibilitychange', visible)
    return () => {
      alive = false
      retryRef.current = () => {}
      clearInterval(timer)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [readUsage, retainPreviousOnError])

  const current = snapshot?.reader === readUsage ? snapshot : null
  const refresh = useCallback(() => { retryRef.current() }, [])
  return {
    current,
    usage: current?.usage,
    failure: failed?.reader === readUsage ? failed.failure : null,
    stale,
    refreshing,
    refresh,
  }
}

/** Panel timestamps keep the date and minutes: seconds only add noise at this size. */
export function panelDateTime(value: string | number, locale?: string): string {
  return formatDateTime(value, locale, {
    year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
  })
}

/**
 * The footer timestamp in a 320px popover only has room for the clock. The full
 * date stays available through the title tooltip, so the minutes never truncate.
 */
export function panelClock(value: string | number, locale?: string): string {
  return formatDateTime(value, locale, { hour: '2-digit', minute: '2-digit' })
}

/** Compact countdown for a quota reset, matching the overview's own wording. */
export function resetCountdown(resetsAt: string, t: (key: string, params?: Record<string, unknown>) => string): string {
  const remaining = Date.parse(resetsAt) - Date.now()
  if (!Number.isFinite(remaining)) return t('usageResetUnknown')
  if (remaining <= 0) return t('usageResetDue')
  const minutes = Math.max(1, Math.round(remaining / 60_000))
  if (minutes < 60) return t('usageResetMinutes', { minutes })
  const hours = Math.round(minutes / 60)
  if (hours < 24) return t('usageResetHours', { hours })
  return t('usageResetDays', { days: Math.round(hours / 24) })
}

/** Clamp quota percentage into [0, 100] for SVG arcs and progress elements. */
export function clampPercent(value: number): number {
  return Math.min(100, Math.max(0, value))
}

/** Semantic severity tone for rings, fills and bars. */
export function windowTone(window: UsageWindow): 'normal' | 'high' | 'limited' {
  if (window.status === 'rate-limited' || window.percent >= 100) return 'limited'
  return window.percent >= 80 ? 'high' : 'normal'
}

/** The most severe tone across every visible window, for one status dot. */
export function worstTone(...windows: (UsageWindow | undefined)[]): 'normal' | 'high' | 'limited' {
  let worst = 0
  for (const window of windows) {
    if (window === undefined) continue
    const tone = windowTone(window)
    const rank = tone === 'limited' ? 2 : tone === 'high' ? 1 : 0
    if (rank > worst) worst = rank
  }
  return worst === 2 ? 'limited' : worst === 1 ? 'high' : 'normal'
}

/** Bars turn amber near the limit and red once the window is exhausted. */
export function usageLevel(window: UsageWindow): string | undefined {
  const tone = windowTone(window)
  return tone === 'limited' ? css.limited : tone === 'high' ? css.high : undefined
}

export function formatTranslated(
  t: (key: string, params?: Record<string, unknown>) => string,
  key: string,
  params: Record<string, unknown>,
): string {
  let text = t(key, params)
  for (const [name, value] of Object.entries(params)) {
    text = text.replaceAll(`{${name}}`, String(value))
  }
  return text
}

/** Compact self-contained glyphs shared across composer and sidebar quota surfaces. */
export function ChevronLeft() {
  return <svg className={css.icon} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><path d="M10 4 6 8l4 4" /></svg>
}

export function ReturnIcon() {
  return <svg className={css.icon} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M13 4.5v3A2.5 2.5 0 0 1 10.5 10H4.5" /><path d="m7 6.5-3 3.5 3 3.5" /></svg>
}

export function ChevronRight() {
  return <svg className={css.icon} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><path d="M6 4l4 4-4 4" /></svg>
}

export function ChevronDown() {
  return <svg className={css.icon} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><path d="M4 6l4 4 4-4" /></svg>
}

export function ChartIcon() {
  return <svg className={css.icon} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><path d="M2.5 13.5h11M4.5 11V8M8 11V4M11.5 11V6" /></svg>
}

export function Tick() {
  return <svg className={css.tick} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="M3.5 8.5 6.5 11.5 12.5 4.5" /></svg>
}

export function RefreshIcon() {
  return <svg className={css.icon} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M13 7.5A5 5 0 1 1 11.2 4" /><path d="M13 3v3.5H9.5" /></svg>
}

export function FloatIcon() {
  return <svg className={css.icon} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="2.5" y="2.5" width="7" height="7" rx="1" /><path d="M6.5 13.5h6a1 1 0 0 0 1-1v-6" /></svg>
}

export function DockIcon() {
  return <svg className={css.icon} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="2.5" y="2.5" width="11" height="11" rx="1.5" /><path d="M2.5 10.5h11M6 6l2 2 2-2" /></svg>
}

export function CollapseIcon() {
  return <svg className={css.icon} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 10 8 6l4 4" /></svg>
}

export function ExpandIcon() {
  return <svg className={css.icon} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 6l4 4 4-4" /></svg>
}
