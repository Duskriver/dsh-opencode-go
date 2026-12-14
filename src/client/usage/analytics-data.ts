import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type {
  AnalyticsExport,
  AnalyticsQuery,
  AnalyticsRange,
  AnalyticsReport,
  GoAccount,
  OpencodeGoTheme,
} from '../../shared/contracts.ts'
import type { SharedUsageStore } from './usage-store.ts'
import { useUsageRevision, useUsageSnapshot } from './usage-shared.tsx'
import type { Translate } from '../i18n/index.ts'

export type AnalyticsMetric = 'tokens' | 'requests' | 'costMicroCents'

function errorDetails(error: unknown): Record<string, unknown> {
  return error &&
    typeof error === 'object' &&
    'code' in error &&
    error.code === 'opencode-go/analytics-unavailable' &&
    'details' in error &&
    error.details &&
    typeof error.details === 'object'
    ? (error.details as Record<string, unknown>)
    : {}
}

export function errorText(error: unknown, t: Translate): string {
  const reason = errorDetails(error).reason
  if (reason === 'permission-denied') return t('analyticsPermission')
  if (reason === 'missing-credential' || reason === 'credential-unavailable' || reason === 'unknown-account')
    return t('analyticsCredentials')
  if (reason === 'unsupported-gateway') return t('analyticsUnsupported')
  if (reason === 'invalid-response') return t('analyticsInvalid')
  return t('analyticsFailed')
}

export interface AnalyticsDashboardDataProps {
  readAnalytics: (query: AnalyticsQuery, signal?: AbortSignal) => Promise<AnalyticsReport>
  analyticsReady?: SnapshotStore<boolean>
  exportAnalytics?: (query: AnalyticsQuery, signal?: AbortSignal) => Promise<AnalyticsExport>
  usageStore?: SharedUsageStore
  accounts: readonly GoAccount[]
  activeRef: string
  t: Translate
  getLocale?: () => string
  theme?: OpencodeGoTheme
}

const noAvailabilitySubscription = () => () => {}
const available = () => true

export function useAnalyticsReady(store?: SnapshotStore<boolean>): boolean {
  const read = store?.getSnapshot ?? available
  return useSyncExternalStore(store?.subscribe ?? noAvailabilitySubscription, read, read)
}

export function useAnalyticsData(props: AnalyticsDashboardDataProps) {
  const { activeRef, accounts, readAnalytics, exportAnalytics, usageStore } = props
  const ready = useAnalyticsReady(props.analyticsReady)
  const [selected, setSelected] = useState(activeRef)
  const accountRef = accounts.some(a => a.apiKeyEnv === selected)
    ? selected
    : (accounts.find(a => a.apiKeyEnv === activeRef)?.apiKeyEnv ?? accounts[0]?.apiKeyEnv ?? '')
  const [range, setRange] = useState<AnalyticsRange>('30d')
  const [revision, setRevision] = useState(0)
  const [snapshot, setSnapshot] = useState<{ key: string; value: AnalyticsReport } | null>(null)
  const [failure, setFailure] = useState<{ key: string; error: unknown } | null>(null)
  const [loading, setLoading] = useState(false)
  const quota = useUsageSnapshot(usageStore, accountRef)
  const identity = useUsageRevision(usageStore)
  const [exportState, setExportState] = useState<'idle' | 'busy' | 'done' | 'failed'>('idle')
  const force = useRef(false)
  const exporter = useRef<AbortController | null>(null)
  const exportTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const readers = useRef({ readAnalytics, exportAnalytics })
  readers.current = { readAnalytics, exportAnalytics }
  const key = JSON.stringify([identity, accountRef, range])
  const report = snapshot?.key === key ? snapshot.value : null
  const error = failure?.key === key ? failure.error : null

  useEffect(() => {
    if (!accountRef || !ready) {
      setLoading(false)
      setSnapshot(null)
      setFailure(null)
      return
    }
    const controller = new AbortController()
    const query: AnalyticsQuery = { accountRef, range, ...(force.current ? { refresh: true } : {}) }
    force.current = false
    setLoading(true)
    setFailure(null)
    void readers.current
      .readAnalytics(query, controller.signal)
      .then(next => {
        if (controller.signal.aborted) return
        if (next.accountRef !== accountRef || next.period !== range) throw new Error('History identity mismatch')
        setSnapshot({ key, value: next })
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return
        const details = errorDetails(reason)
        setSnapshot(previous =>
          details.retryable === true &&
          details.retainPrevious === true &&
          previous?.key === key &&
          previous.value.source === details.source
            ? previous
            : null,
        )
        setFailure({ key, error: reason })
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [accountRef, range, revision, key, ready])
  useEffect(() => {
    if (accountRef && ready) void usageStore?.readAccount(accountRef).catch(() => {})
  }, [accountRef, identity, usageStore, ready])
  useEffect(() => {
    setExportState('idle')
    if (exportTimer.current !== undefined) clearTimeout(exportTimer.current)
    return () => {
      exporter.current?.abort()
      if (exportTimer.current !== undefined) clearTimeout(exportTimer.current)
    }
  }, [identity, accountRef, range, ready])
  const refresh = (): void => {
    force.current = true
    setRevision(value => value + 1)
    if (accountRef) void usageStore?.readAccount(accountRef, true).catch(() => {})
  }
  const download = async (): Promise<void> => {
    if (!readers.current.exportAnalytics || exportState === 'busy' || !accountRef || !ready || !report) return
    const controller = new AbortController()
    exporter.current = controller
    setExportState('busy')
    if (exportTimer.current !== undefined) clearTimeout(exportTimer.current)
    try {
      const result = await readers.current.exportAnalytics({ accountRef, range }, controller.signal)
      if (controller.signal.aborted) return
      const url = URL.createObjectURL(new Blob([result.csv], { type: 'text/csv;charset=utf-8' }))
      const anchor = document.createElement('a')
      try {
        anchor.href = url
        anchor.download = result.filename
        document.body.append(anchor)
        anchor.click()
      } finally {
        anchor.remove()
        setTimeout(() => {
          URL.revokeObjectURL(url)
        }, 1000)
      }
      setExportState('done')
      if (exportTimer.current !== undefined) clearTimeout(exportTimer.current)
      exportTimer.current = setTimeout(() => {
        setExportState('idle')
      }, 2500)
    } catch {
      if (!controller.signal.aborted) setExportState('failed')
    }
  }
  return {
    accountRef,
    setSelected,
    range,
    setRange,
    ready,
    key,
    report,
    error,
    quota,
    loading,
    refresh,
    exportState,
    download,
  }
}
