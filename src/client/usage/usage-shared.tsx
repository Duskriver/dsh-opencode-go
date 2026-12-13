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
  type SessionUsageReport,
  type UsageWindow,
} from '../../shared/contracts.ts'
import type { OpencodeGoSettings } from '../settings/controller.ts'
import type { SharedModelCatalog } from '../models/model-catalog-store.ts'
import { formatDateTime, type Translate } from '../presentation.ts'
import type { SidebarQuotaPlacement } from './sidebar-quota-placement.ts'

export type SidebarCredentialReader = (
  refs: readonly string[],
) => Promise<Readonly<Record<string, { configured?: boolean } | undefined>>>

export interface QuotaSurfaceSharedProps {
  settings: ConfigForm<OpencodeGoSettings>
  readUsage: (force?: boolean) => Promise<GoUsage>
  readAccountUsage?: (ref: string, force?: boolean) => Promise<GoUsage>
  readModels?: () => Promise<GoModelCatalog>
  catalog?: SharedModelCatalog
  readAnalytics?: (query: AnalyticsQuery, signal?: AbortSignal) => Promise<AnalyticsReport>
  exportAnalytics?: (query: AnalyticsQuery, signal?: AbortSignal) => Promise<AnalyticsExport>
  analyticsReady?: SnapshotStore<boolean>
  t: (key: string, params?: Record<string, unknown>) => string
  getLocale?: () => string
  credentialChanges?: SnapshotStore<number>
  selectAccount?: (ref: string) => Promise<boolean>
  sessionId?: string
  sessionAccount?: GoSessionAccount
  readSessionUsage?: (sessionId: string) => Promise<SessionUsageReport>
  openUsagePage?: (accountRef?: string) => boolean
  describeCredentials?: SidebarCredentialReader
  openSettings?: () => boolean | Promise<boolean>
  placement?: SidebarQuotaPlacement
}

const unchanged = () => 0
const noSubscription = () => () => {}

export function useSettingsSnapshot(settings: ConfigForm<OpencodeGoSettings>) {
  const read = useCallback(() => settings.getSnapshot(), [settings])
  const subscribe = useCallback((listener: () => void) => settings.subscribe(listener), [settings])
  return useSyncExternalStore(subscribe, read, read)
}

export function useCredentialRevision(credentialChanges?: SnapshotStore<number>): number {
  const read = useCallback(() => credentialChanges?.getSnapshot() ?? unchanged(), [credentialChanges])
  const subscribe = useCallback(
    (listener: () => void) => credentialChanges?.subscribe(listener) ?? noSubscription(),
    [credentialChanges],
  )
  return useSyncExternalStore(subscribe, read, read)
}

export type SidebarCredentialState =
  | { status: 'idle' | 'loading' | 'unconfigured' | 'failed' }
  | { status: 'ready'; configured: readonly string[] }

const credentialRefreshTimeoutMs = 15_000
const credentialTimedOut = Symbol('sidebar-credential-timeout')

function candidateRefsOf(accounts: readonly { apiKeyEnv: string }[]): string[] {
  return [...new Set(accounts.map(account => account.apiKeyEnv))]
}

export function useSidebarCredentials(
  active: boolean,
  accounts: readonly { apiKeyEnv: string }[],
  credentialRevision: number,
  describe: SidebarCredentialReader | undefined,
  retryToken: number,
): SidebarCredentialState {
  const refsKey = candidateRefsOf(accounts).sort().join('\n')
  const key = JSON.stringify([active, refsKey, credentialRevision, retryToken])
  const [snapshot, setSnapshot] = useState<{ key: string; state: SidebarCredentialState }>()
  const generation = useRef(0)
  useEffect(() => {
    const setState = (state: SidebarCredentialState) => setSnapshot({ key, state })
    const generationId = ++generation.current
    const refs = refsKey.length === 0 ? [] : refsKey.split('\n')
    if (!active) {
      setState({ status: 'idle' })
      return
    }
    if (refs.length === 0) {
      setState({ status: 'unconfigured' })
      return
    }
    if (describe === undefined) {
      setState({ status: 'ready', configured: refs })
      return
    }
    setState({ status: 'loading' })
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => { reject(credentialTimedOut) }, credentialRefreshTimeoutMs)
    })
    Promise.race([describe(refs), timeout]).then(
      value => {
        if (generation.current !== generationId) return
        const configured = refs.filter(ref => value[ref]?.configured === true)
        setState(configured.length > 0 ? { status: 'ready', configured } : { status: 'unconfigured' })
      },
      () => {
        if (generation.current === generationId) setState({ status: 'failed' })
      },
    ).finally(() => { if (timer !== undefined) clearTimeout(timer) })
    return () => {
      if (generation.current === generationId) generation.current++
      if (timer !== undefined) clearTimeout(timer)
    }
  }, [active, refsKey, key, describe])
  // Do not let children start requests with a previous credential's ready state.
  return snapshot?.key === key ? snapshot.state : { status: active ? 'loading' : 'idle' }
}

export interface UsageFailure {
  message?: string
  retainPrevious: boolean
  source?: string
  lastSwitch?: GoAccountSwitch
}

export function usageFailure(error: unknown): UsageFailure {
  if (error && typeof error === 'object' && 'code' in error && error.code === 'opencode-go/usage-unavailable'
    && 'details' in error && error.details && typeof error.details === 'object') {
    const details = error.details as Record<string, unknown>
    let lastSwitch: GoAccountSwitch | undefined
    try { if (details.lastSwitch) lastSwitch = parseAccountSwitch(details.lastSwitch) } catch {}
    return {
      ...('message' in error && typeof error.message === 'string' ? { message: error.message } : {}),
      retainPrevious: details.retryable === true && details.retainPrevious === true,
      ...(typeof details.source === 'string' ? { source: details.source } : {}),
      ...(lastSwitch ? { lastSwitch } : {}),
    }
  }
  return { retainPrevious: false }
}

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

export function panelDateTime(value: string | number, locale?: string): string {
  return formatDateTime(value, locale, {
    year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
  })
}

export function panelClock(value: string | number, locale?: string): string {
  return formatDateTime(value, locale, { hour: '2-digit', minute: '2-digit' })
}

export function resetCountdown(resetsAt: string, t: Translate, compact = false): string {
  const remaining = Date.parse(resetsAt) - Date.now()
  if (!Number.isFinite(remaining)) return t(compact ? 'usageResetCompactUnknown' : 'usageResetUnknown')
  if (remaining <= 0) return t(compact ? 'usageResetCompactDue' : 'usageResetDue')
  const minutes = Math.max(1, Math.round(remaining / 60_000))
  if (minutes < 60) return t(compact ? 'usageResetCompactMinutes' : 'usageResetMinutes', { minutes })
  const hours = Math.round(minutes / 60)
  if (hours < 24) return t(compact ? 'usageResetCompactHours' : 'usageResetHours', { hours })
  return t(compact ? 'usageResetCompactDays' : 'usageResetDays', { days: Math.round(hours / 24) })
}

export function clampPercent(value: number): number {
  return Math.min(100, Math.max(0, value))
}

export function windowTone(window: UsageWindow): 'normal' | 'high' | 'limited' {
  if (window.status === 'rate-limited' || window.percent >= 100) return 'limited'
  return window.percent >= 80 ? 'high' : 'normal'
}

export function quotaLevel(window: UsageWindow): 'ok' | 'high' | 'limited' {
  const tone = windowTone(window)
  return tone === 'normal' ? 'ok' : tone
}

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

function iconClass(extra?: string): string {
  return extra ? `${css.icon} ${extra}` : css.icon
}

export function ChevronLeft({ className }: { className?: string } = {}) {
  return <svg className={iconClass(className)} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><path d="M10 4 6 8l4 4" /></svg>
}

export function ReturnIcon({ className }: { className?: string } = {}) {
  return <svg className={iconClass(className)} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M13 4.5v3A2.5 2.5 0 0 1 10.5 10H4.5" /><path d="m7 6.5-3 3.5 3 3.5" /></svg>
}

export function ChevronRight({ className }: { className?: string } = {}) {
  return <svg className={iconClass(className)} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><path d="M6 4l4 4-4 4" /></svg>
}

export function ChevronDown({ className }: { className?: string } = {}) {
  return <svg className={iconClass(className)} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><path d="M4 6l4 4 4-4" /></svg>
}

export function ChartIcon({ className }: { className?: string } = {}) {
  return <svg className={iconClass(className)} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><path d="M2.5 13.5h11M4.5 11V8M8 11V4M11.5 11V6" /></svg>
}

export function Tick({ className }: { className?: string } = {}) {
  return <svg className={className ? `${css.tick} ${className}` : css.tick} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="M3.5 8.5 6.5 11.5 12.5 4.5" /></svg>
}

export function RefreshIcon({ className }: { className?: string } = {}) {
  return <svg className={iconClass(className)} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M13 7.5A5 5 0 1 1 11.2 4" /><path d="M13 3v3.5H9.5" /></svg>
}

export function FloatIcon({ className }: { className?: string } = {}) {
  return <svg className={iconClass(className)} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="2.5" y="2.5" width="7" height="7" rx="1" /><path d="M6.5 13.5h6a1 1 0 0 0 1-1v-6" /></svg>
}

export function DockIcon({ className }: { className?: string } = {}) {
  return <svg className={iconClass(className)} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="2.5" y="2.5" width="11" height="11" rx="1.5" /><path d="M2.5 10.5h11M6 6l2 2 2-2" /></svg>
}

export function CollapseIcon({ className }: { className?: string } = {}) {
  return <svg className={iconClass(className)} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 10 8 6l4 4" /></svg>
}
