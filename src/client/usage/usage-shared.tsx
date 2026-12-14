import { resetInterval, windowTone } from '../../shared/formatters.ts'
import css from './UsagePill.module.css'
import { useCallback, useEffect, useSyncExternalStore } from 'react'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import {
  type AnalyticsExport,
  type AnalyticsQuery,
  type AnalyticsReport,
  type GoSessionAccount,
  type UsageWindow,
} from '../../shared/contracts.ts'
import type { OpencodeGoSettings } from '../settings/controller.ts'
import type { SharedUsageStore } from './usage-store.ts'
import type { SharedModelCatalog } from '../models/model-catalog-store.ts'
import { formatDateTime } from '../format.ts'
import type { Translate } from '../i18n/index.ts'
import type { SidebarQuotaPlacement } from './sidebar-quota-placement.ts'

export type SidebarCredentialReader = (
  refs: readonly string[],
) => Promise<Readonly<Record<string, { configured?: boolean } | undefined>>>

export interface QuotaSurfaceSharedProps {
  hostScheme?: import('../theme/host-scheme.ts').HostScheme
  settings: ConfigForm<OpencodeGoSettings>
  usageStore: SharedUsageStore
  catalog?: SharedModelCatalog
  readAnalytics?: (query: AnalyticsQuery, signal?: AbortSignal) => Promise<AnalyticsReport>
  exportAnalytics?: (query: AnalyticsQuery, signal?: AbortSignal) => Promise<AnalyticsExport>
  analyticsReady?: SnapshotStore<boolean>
  t: (key: string, params?: Record<string, unknown>) => string
  getLocale?: () => string
  selectAccount?: (ref: string) => Promise<boolean>
  sessionId?: string
  sessionAccount?: GoSessionAccount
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

export function useUsageSnapshot(store?: SharedUsageStore, ref?: string) {
  const read = useCallback(() => store?.getSnapshot(ref), [store, ref])
  return useSyncExternalStore(store?.subscribe ?? noSubscription, read, read)
}

export function useUsageRevision(store?: SharedUsageStore) {
  const read = store?.getRevision ?? unchanged
  return useSyncExternalStore(store?.subscribe ?? noSubscription, read, read)
}

export function useQuotaPolling(store: SharedUsageStore, ref: string | undefined, retainPreviousOnError: boolean) {
  const snapshot = useUsageSnapshot(store, ref)!
  const revision = useUsageRevision(store)
  const read = useCallback((force: boolean) => {
    if (document.visibilityState === 'hidden' && !force) return
    const request = ref ? store.readAccount(ref, force) : store.readActive(force)
    void request.catch(() => {}) // The store publishes both failures and recoveries.
  }, [store, ref])
  useEffect(() => {
    const run = () => read(false)
    run()
    const timer = setInterval(run, 60_000)
    document.addEventListener('visibilitychange', run)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', run)
    }
  }, [read, revision])

  const current = snapshot.failure && !retainPreviousOnError ? undefined : snapshot.reading
  return {
    current, usage: current?.usage, failure: snapshot.failure, stale: snapshot.stale,
    refreshing: snapshot.refreshing, refresh: () => read(true),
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
  const { unit, value } = resetInterval(resetsAt, Date.now())
  switch (unit) {
    case 'unknown': return t(compact ? 'usageResetCompactUnknown' : 'usageResetUnknown')
    case 'due': return t(compact ? 'usageResetCompactDue' : 'usageResetDue')
    case 'minutes': return t(compact ? 'usageResetCompactMinutes' : 'usageResetMinutes', { minutes: value })
    case 'hours': return t(compact ? 'usageResetCompactHours' : 'usageResetHours', { hours: value })
    case 'days': return t(compact ? 'usageResetCompactDays' : 'usageResetDays', { days: value })
  }
}

export function quotaLevel(window: UsageWindow): 'ok' | 'high' | 'limited' {
  const tone = windowTone(window)
  return tone === 'normal' ? 'ok' : tone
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
