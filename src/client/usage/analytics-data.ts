import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type {
  AnalyticsQuery,
  AnalyticsRange,
  AnalyticsReport,
  GoAccount,
  OpencodeGoTheme,
} from '../../shared/contracts.ts'
import type { SharedUsageStore } from './usage-store.ts'
import { useUsageRevision, useUsageSnapshot } from './usage-shared.tsx'
import type { en, Translate } from '../i18n/index.ts'

export type AnalyticsMetric = 'tokens' | 'requests' | 'costMicroCents'

export const TOKEN_PARTS = ['inputTokens', 'outputTokens', 'cacheWriteTokens', 'cacheReadTokens'] as const
export type TokenPart = typeof TOKEN_PARTS[number]

export const TOKEN_PART_LABELS = {
  inputTokens: 'analyticsInput',
  outputTokens: 'analyticsOutput',
  cacheWriteTokens: 'analyticsCacheWrite',
  cacheReadTokens: 'analyticsCacheRead',
} as const satisfies Record<TokenPart, keyof typeof en>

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
  const { activeRef, accounts, readAnalytics, usageStore } = props
  const ready = useAnalyticsReady(props.analyticsReady)
  const [selection, setSelection] = useState<{ ref: string; allowDisabled: boolean }>(() => ({
    ref: activeRef,
    allowDisabled: false,
  }))
  const enabled = accounts.filter(a => a.enabled !== false)
  const preferredRef = enabled.find(a => a.apiKeyEnv === activeRef)?.apiKeyEnv
    ?? enabled[0]?.apiKeyEnv
    ?? accounts.find(a => a.apiKeyEnv === activeRef)?.apiKeyEnv
    ?? accounts[0]?.apiKeyEnv
    ?? ''
  const chosen = accounts.find(a => a.apiKeyEnv === selection.ref)
  const account = chosen && (chosen.enabled !== false || selection.allowDisabled || enabled.length === 0)
    ? chosen
    : accounts.find(a => a.apiKeyEnv === preferredRef)
  const accountRef = account?.apiKeyEnv ?? ''
  const accountName = account?.name || props.t('accountDefault')
  const accountEnabled = account?.enabled !== false
  const setSelected = (nextRef: string): void => {
    const target = accounts.find(a => a.apiKeyEnv === nextRef)
    setSelection({ ref: nextRef, allowDisabled: target?.enabled === false })
  }
  const [range, setRange] = useState<AnalyticsRange>('30d')
  const [revision, setRevision] = useState(0)
  const [snapshot, setSnapshot] = useState<{ key: string; value: AnalyticsReport } | null>(null)
  const [failure, setFailure] = useState<{ key: string; error: unknown } | null>(null)
  const [loading, setLoading] = useState(false)
  const quota = useUsageSnapshot(usageStore, accountRef)
  const identity = useUsageRevision(usageStore)
  const force = useRef(false)
  const reader = useRef(readAnalytics)
  reader.current = readAnalytics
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
    const query: AnalyticsQuery = { accountRef, range, includeDays: true, ...(force.current ? { refresh: true } : {}) }
    force.current = false
    setLoading(true)
    setFailure(null)
    void reader.current(query, controller.signal)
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
    if (accountRef && accountEnabled && ready) void usageStore?.readAccount(accountRef).catch(() => {})
  }, [accountRef, accountEnabled, identity, usageStore, ready])
  const refresh = (): void => {
    force.current = true
    setRevision(value => value + 1)
    if (accountRef && accountEnabled) void usageStore?.readAccount(accountRef, true).catch(() => {})
  }
  return {
    accountRef,
    accountName,
    accountEnabled,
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
  }
}
