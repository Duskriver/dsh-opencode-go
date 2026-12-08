/**
 * DSH Go native usage history panel.
 *
 * Reads the same official Console export as the Web usage page through
 * `opencodeGoAnalytics`; the app only receives aggregates (no credential, no
 * account ref). The panel is read-only and never blocks the quota console.
 */
import type { Context } from '@deepseek-ai/cordis'
import { remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import type { GoAccountManager } from './accounts.ts'
import type { GoAnalyticsService } from './analytics.ts'
import type { OpencodeGoConfig } from './config.ts'
import {
  accountPlanOf,
  accountRefOf,
  accountsOf,
  type AnalyticsDayRow,
  type AnalyticsRange,
  type AnalyticsReport,
} from './contracts.ts'
import {
  COPY,
  cacheHitRate,
  clockLabel,
  dayLabel,
  eventString,
  formatMoney,
  formatNumber,
  hasComponents,
  isScope,
  language,
  planLabel,
  type Caps,
  type DshGoBridge,
  type Event,
  type Scope,
  type SelectOption,
} from './dsh-go-shared.ts'

const USAGE_TTL_MS = 60_000
const USAGE_TABLE_ROWS = 8
const USAGE_CHART_POINTS = 30
const V2_COMPONENTS = ['select', 'chips'] as const
type UsageMetric = 'tokens' | 'requests' | 'cost'

type AnalyticsRemote = Pick<GoAnalyticsService, 'read' | 'exportCsv'>

interface UsageState {
  range: AnalyticsRange
  metric: UsageMetric
  accountId?: string
}
interface UsageCache {
  report?: AnalyticsReport
  at: number
  error?: string
  loading?: boolean
}
interface Listener { scope: Scope; emit: (data: UsageData) => void; locale: 'zh' | 'en' }

interface UsageData {
  loading: boolean
  error: string
  empty: boolean
  notice: string
  noticeColor: 'amber' | 'red' | 'gray'
  accountId: string
  accountOptions: SelectOption[]
  accountLabel: string
  range: AnalyticsRange
  rangeOptions: SelectOption[]
  metric: UsageMetric
  metricOptions: SelectOption[]
  totals: { requests: string; tokens: string; cacheHit: string; cost: string }
  summary: string
  chart: { categories: string[]; series: { name: string; values: number[] }[]; unit: string }
  rows: string[][]
  updated: string
  generated: string
}

export interface DshGoUsageOptions {
  current: () => OpencodeGoConfig
  accountManager: GoAccountManager
  now?: () => number
}

const accountIdOf = (account: { id: string }): string => account.id.startsWith('legacy:') ? 'legacy' : account.id

function errorText(error: unknown, locale: 'zh' | 'en'): string {
  const t = COPY[locale]
  const failure = remoteErrorOf(error) as { code?: string; details?: { reason?: string } } | undefined
  switch (failure?.details?.reason) {
    case 'missing-credential': return t.usageErrorMissing
    case 'credential-unavailable': return t.usageErrorCredential
    case 'invalid-proxy': return t.usageErrorProxy
    case 'permission-denied': return t.usageErrorPermission
    case 'upstream': return t.usageErrorUpstream
    case 'network': return t.usageErrorNetwork
    case 'timeout': return t.usageErrorTimeout
    case 'invalid-response': return t.usageErrorInvalid
    case 'unsupported-gateway': return t.usageErrorUpstream
    default: return t.usageErrorUnknown
  }
}

/** Sum a day range into at most 30 chart buckets while keeping token exactness as Number. */
function chartDaya(days: readonly AnalyticsDayRow[], metric: UsageMetric): { labels: string[]; values: number[] } {
  const step = Math.max(1, Math.ceil(days.length / USAGE_CHART_POINTS))
  const labels: string[] = []
  const values: number[] = []
  for (let start = 0; start < days.length; start += step) {
    const bucket = days.slice(start, start + step)
    labels.push(dayLabel(bucket[0]!.day))
    if (metric === 'cost') {
      values.push(bucket.reduce((sum, day) => sum + Number(day.costMicroCents), 0) / 100_000_000)
    } else if (metric === 'requests') {
      values.push(bucket.reduce((sum, day) => sum + Number(day.requests), 0))
    } else {
      values.push(bucket.reduce((sum, day) => sum + Number(day.tokens), 0))
    }
  }
  return { labels, values }
}

export function installDshGoUsage(ctx: Context, options: DshGoUsageOptions): void {
  ctx.inject(['dshGo', 'opencodeGoAnalytics'], ready => {
    const bridge = ready.get('dshGo') as DshGoBridge
    const analytics = ready.get('opencodeGoAnalytics') as AnalyticsRemote
    const now = options.now ?? (() => Date.now())
    const state: UsageState = { range: '7d', metric: 'tokens' }
    const listeners = new Set<Listener>()
    const cache = new Map<string, UsageCache>()
    const inflight = new Map<string, Promise<void>>()

    const config = (): OpencodeGoConfig => options.current()
    const sessionRef = (scope: Scope): string | undefined => {
      if (typeof scope.sessionId !== 'string' || scope.sessionId.length === 0) return undefined
      try { return options.accountManager.sessionAccount(scope.sessionId).ref } catch { return undefined }
    }
    const activeRef = (scope: Scope): string => sessionRef(scope) ?? accountRefOf(config())
    const selectedAccount = (scope: Scope) => {
      const accounts = accountsOf(config())
      return accounts.find(account => accountIdOf(account) === state.accountId)
        ?? accounts.find(account => account.apiKeyEnv === activeRef(scope))
        ?? accounts[0]
    }
    const cacheKey = (ref: string, range: AnalyticsRange): string => `${ref}\u0000${range}`

    const notify = (): void => {
      for (const listener of listeners) {
        try { listener.emit(build(listener.scope, listener.locale)) } catch { /* one subscriber must not break the rest */ }
      }
    }

    const load = (ref: string, range: AnalyticsRange, force = false): Promise<void> => {
      const key = cacheKey(ref, range)
      const cached = cache.get(key)
      if (!force && cached?.report && now() - cached.at < USAGE_TTL_MS) return Promise.resolve()
      const running = inflight.get(key)
      if (running) return running
      cache.set(key, { ...(cached?.report ? { report: cached.report } : {}), at: cached?.at ?? 0, loading: true })
      notify()
      const task = (async () => {
        try {
          const report = await analytics.read({ accountRef: ref, range, ...(force ? { refresh: true } : {}) })
          cache.set(key, { report, at: now() })
        } catch (error: unknown) {
          cache.set(key, {
            ...(cached?.report ? { report: cached.report } : {}),
            at: cached?.at ?? 0,
            error: errorText(error, listenerLocale()),
          })
        } finally {
          inflight.delete(key)
          notify()
        }
      })()
      inflight.set(key, task)
      return task
    }

    /** Locale used for a background failure: the first active subscriber wins; zh is the host default. */
    const listenerLocale = (): 'zh' | 'en' => {
      const first = listeners.values().next()
      return first.done ? 'zh' : first.value.locale
    }

    const build = (scope: Scope, locale: 'zh' | 'en'): UsageData => {
      const t = COPY[locale]
      const accounts = accountsOf(config())
      const selected = selectedAccount(scope)
      if (selected) state.accountId = accountIdOf(selected)
      const ref = selected?.apiKeyEnv ?? ''
      const key = ref ? cacheKey(ref, state.range) : ''
      const cached = key ? cache.get(key) : undefined
      const report = cached?.report
      const missing = accounts.length === 0
      const error = missing ? t.usageErrorMissing : cached?.error ?? ''
      const loading = !missing && (cached?.loading === true || (!report && !error))
      const empty = !missing && !loading && !error && (!report || report.totals.requests === '0')
      const accountOptions: SelectOption[] = accounts.map(account => ({
        label: t.accountOption(account.name?.trim() || t.defaultAccount, planLabel(accountPlanOf(account, config().goPlan))),
        value: accountIdOf(account),
      }))
      const rangeOptions: SelectOption[] = [
        { label: t.usageRangeToday, value: 'today' },
        { label: t.usageRange7d, value: '7d' },
        { label: t.usageRange30d, value: '30d' },
        { label: t.usageRange90d, value: '90d' },
      ]
      const metricOptions: SelectOption[] = [
        { label: t.usageMetricTokens, value: 'tokens' },
        { label: t.usageMetricRequests, value: 'requests' },
        { label: t.usageMetricCost, value: 'cost' },
      ]
      const totals = report ? {
        requests: formatNumber(report.totals.requests, locale),
        tokens: formatNumber(report.totals.tokens, locale, true),
        cacheHit: `${cacheHitRate(report.totals).toFixed(1)}%`,
        cost: formatMoney(report.totals.costMicroCents, locale),
      } : { requests: '—', tokens: '—', cacheHit: '—', cost: '—' }
      const chart = report
        ? chartDaya(report.byDay, state.metric)
        : { labels: [] as string[], values: [] as number[] }
      const seriesName = state.metric === 'cost' ? t.usageSpend : state.metric === 'requests' ? t.usageRequests : t.usageTokens
      const unit = state.metric === 'cost' ? 'USD' : ''
      const rows = (report?.byModel ?? []).slice(0, USAGE_TABLE_ROWS).map(row => [
        row.model || row.provider,
        formatNumber(row.requests, locale),
        formatNumber(row.tokens, locale, true),
        formatMoney(row.costMicroCents, locale),
      ])
      const notice = error || (empty ? t.usageEmpty : loading ? t.usageLoading : report ? t.usageUpdated(clockLabel(report.generatedAt, locale)) : '')
      return {
        loading,
        error,
        empty,
        notice,
        noticeColor: error ? 'red' : empty ? 'amber' : 'gray',
        accountId: selected ? accountIdOf(selected) : '',
        accountOptions,
        accountLabel: selected?.name?.trim() || t.defaultAccount,
        range: state.range,
        rangeOptions,
        metric: state.metric,
        metricOptions,
        totals,
        summary: report
          ? `${t.usageDays(report.byDay.length)} · ${formatNumber(report.totals.requests, locale)} ${t.usageRequests} · ${formatNumber(report.totals.tokens, locale, true)} ${t.usageTokens}`
          : '',
        chart: {
          categories: chart.labels,
          series: [{ name: seriesName, values: chart.values }],
          unit,
        },
        rows,
        updated: report ? t.usageUpdated(clockLabel(report.generatedAt, locale)) : '',
        generated: t.usageGenerated,
      }
    }

    const usageV2 = (caps?: Caps): object => {
      const t = COPY[language(caps?.locale)]
      return {
        v: 2,
        type: 'stack',
        accent: 'app',
        style: { gap: 'S' },
        children: [
          { type: 'select', label: t.usageAccount, bind: 'data.accountId', options: { $: 'data.accountOptions' }, onChange: 'usage-account' },
          { type: 'chips', label: t.usageRange, bind: 'data.range', options: { $: 'data.rangeOptions' }, onChange: 'usage-range' },
          { type: 'chips', label: t.usageMetric, bind: 'data.metric', options: { $: 'data.metricOptions' }, onChange: 'usage-metric' },
          { type: 'text', text: { $: 'data.notice' }, style: { size: 'caption', color: { $: 'data.noticeColor' } } },
          { type: 'row', children: [
            { type: 'metric', label: t.usageRequests, value: { $: 'data.totals.requests' } },
            { type: 'metric', label: t.usageTokens, value: { $: 'data.totals.tokens' } },
            { type: 'metric', label: t.usageCacheHit, value: { $: 'data.totals.cacheHit' } },
            { type: 'metric', label: t.usageSpend, value: { $: 'data.totals.cost' }, caption: 'USD' },
          ] },
          { type: 'text', text: { $: 'data.summary' }, style: { size: 'caption', color: 'gray' } },
          { type: 'text', text: t.usageByDay, style: { size: 'subtitle', weight: 'semibold' } },
          { type: 'chart', kind: 'bar', categories: { $: 'data.chart.categories' }, series: { $: 'data.chart.series' }, unit: { $: 'data.chart.unit' } },
          { type: 'text', text: t.usageByModel, style: { size: 'subtitle', weight: 'semibold' } },
          { type: 'table', columns: [t.usageModel, t.usageRequests, t.usageTokens, t.usageSpend], rows: { $: 'data.rows' } },
          { type: 'text', text: { $: 'data.generated' }, style: { size: 'caption', color: 'gray' } },
          { type: 'actions', items: [
            { label: t.usageRefresh, action: 'usage-refresh', icon: 'refresh' },
            { label: t.usageExport, action: 'usage-export', icon: 'download' },
          ] },
        ],
      }
    }

    const usageV1 = (caps?: Caps): object => {
      const t = COPY[language(caps?.locale)]
      return {
        type: 'stack',
        children: [
          { type: 'keyValue', items: [
            [t.usageAccount, { $: 'data.accountLabel' }],
            [t.usageRequests, { $: 'data.totals.requests' }],
            [t.usageTokens, { $: 'data.totals.tokens' }],
            [t.usageCacheHit, { $: 'data.totals.cacheHit' }],
            [t.usageSpend, { $: 'data.totals.cost' }],
            [t.usageRange, { $: 'data.range' }],
          ] },
          { type: 'text', text: { $: 'data.notice' }, tone: 'muted' },
          { type: 'text', text: t.usageByModel, tone: 'muted' },
          { type: 'table', columns: [t.usageModel, t.usageRequests, t.usageTokens, t.usageSpend], rows: { $: 'data.rows' } },
          { type: 'actions', items: [{ label: t.usageRefresh, action: 'usage-refresh', icon: 'refresh' }] },
        ],
      }
    }

    const view = (_scope: unknown, caps?: Caps): object => {
      const canV2 = hasComponents(caps, V2_COMPONENTS)
      return canV2 ? usageV2(caps) : usageV1(caps)
    }

    const actions: Record<string, (scope: unknown, event: Event) => unknown> = {
      'usage-account': (scope, event) => {
        const normalized: Scope = isScope(scope) ? scope : {}
        const id = eventString(event, 'value')
        if (id && accountsOf(config()).some(account => accountIdOf(account) === id)) state.accountId = id
        const selected = selectedAccount(normalized)
        notify()
        if (selected) void load(selected.apiKeyEnv, state.range)
        return undefined
      },
      'usage-range': (_scope, event) => {
        const value = eventString(event, 'value')
        if (value === 'today' || value === '7d' || value === '30d' || value === '90d') {
          state.range = value
          notify()
          const accounts = accountsOf(config())
          const selected = accounts.find(account => accountIdOf(account) === state.accountId) ?? accounts[0]
          if (selected) void load(selected.apiKeyEnv, state.range)
        }
        return undefined
      },
      'usage-metric': (_scope, event) => {
        const value = eventString(event, 'value')
        if (value === 'tokens' || value === 'requests' || value === 'cost') {
          state.metric = value
          notify()
        }
        return undefined
      },
      'usage-refresh': (scope, event) => {
        const normalized: Scope = isScope(scope) ? scope : {}
        const selected = selectedAccount(normalized)
        if (selected) void load(selected.apiKeyEnv, state.range, true)
        return { toast: COPY[language(event.locale)].refreshStarted }
      },
      'usage-export': (scope, event) => {
        const normalized: Scope = isScope(scope) ? scope : {}
        const locale = language(event.locale)
        const t = COPY[locale]
        const selected = selectedAccount(normalized)
        const range = state.range
        if (!selected) return { toast: t.usageErrorMissing }
        return {
          pending: { label: locale === 'zh' ? '正在导出…' : 'Exporting…', timeoutMs: 30_000 },
          result: async () => {
            try {
              const result = await analytics.exportCsv({ accountRef: selected.apiKeyEnv, range })
              return result.csv.length <= 8_000
                ? { copy: result.csv, toast: t.usageExported }
                : { toast: t.usageTooLarge }
            } catch (error: unknown) {
              return { toast: errorText(error, locale) }
            }
          },
        }
      },
    }

    const data = (scope: unknown, emit: (data: UsageData) => void, caps?: Caps): (() => void) => {
      const normalized: Scope = isScope(scope) ? scope : {}
      const locale = language(caps?.locale)
      const first = listeners.size === 0
      const listener: Listener = { scope: normalized, emit, locale }
      listeners.add(listener)
      if (first) state.accountId = undefined
      try { emit(build(normalized, locale)) } catch { /* one failed snapshot must not break the subscription */ }
      const selected = selectedAccount(normalized)
      if (selected) void load(selected.apiKeyEnv, state.range)
      return () => { listeners.delete(listener) }
    }

    bridge.panel('go-usage', { view, data, actions })
  })
}
