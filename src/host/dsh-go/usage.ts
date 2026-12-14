import { cacheHitRateOf } from '../../shared/formatters.ts'
import type { Context } from '@deepseek-ai/cordis'
import { remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import type { GoAccountManager } from '../accounts/index.ts'
import type { GoAnalyticsService } from '../analytics.ts'
import type { OpencodeGoConfig } from '../config.ts'
import {
  accountPlanOf,
  previewRefOf,
  accountsOf,
  type AnalyticsFailureReason,
  type AnalyticsDayRow,
  type AnalyticsRange,
  type AnalyticsReport,
} from '../../shared/contracts.ts'
import {
  COPY,
  clockLabel,
  dayLabel,
  eventString,
  formatMoney,
  formatNumber,
  type PanelHandlers,
  type PanelNode,
  type PanelView,
  isScope,
  language,
  noticeStyle,
  panelActions,
  planLabel,
  scopeKey,
  sessionSubscriptions,
  trendPoints,
  watchPanelInputs,
  type Caps,
  type DshGoBridge,
  type Scope,
  type SelectOption,
} from './shared.ts'

const USAGE_TTL_MS = 60_000
const USAGE_TABLE_ROWS = 8
const USAGE_CHART_POINTS = 30
type UsageAction =
  | 'usage-account' | 'usage-range' | 'usage-metric' | 'usage-refresh'
  | 'usage-open-accounts' | 'usage-export'

type UsageMetric = 'tokens' | 'requests' | 'cost'

type AnalyticsRemote = Pick<GoAnalyticsService, 'read' | 'exportCsv'>

interface UsageState {
  range: AnalyticsRange
  metric: UsageMetric
  accountId?: string
  exporting?: { ref: string; range: AnalyticsRange; controller: AbortController }
}

function cancelExport(state: UsageState | undefined): void {
  state?.exporting?.controller.abort()
  if (state) state.exporting = undefined
}

const freshState = (): UsageState => ({ range: '7d', metric: 'tokens' })
interface UsageCache {
  report?: AnalyticsReport
  at: number
  error?: AnalyticsFailureReason | 'unknown'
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
  noticeStyle: { size: 'caption'; color?: 'green' | 'amber' | 'red' }
  totals: { requests: string; tokens: string; cacheHit: string; cost: string }
  trends: { tokens?: number[]; requests?: number[]; cost?: number[] }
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

function errorDetails(error: unknown) {
  const failure = remoteErrorOf(error)
  return failure?.code === 'opencode-go/analytics-unavailable' ? failure.details : undefined
}

function errorText(reason: UsageCache['error'], locale: 'zh' | 'en'): string {
  const t = COPY[locale]
  switch (reason) {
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

function chartData(days: readonly AnalyticsDayRow[], metric: UsageMetric): { labels: string[]; values: number[] } {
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
    const states = new Map<string, UsageState>()
    const stateFor = (scope: Scope): UsageState => {
      const key = scopeKey(scope)
      let state = states.get(key)
      if (!state) { state = freshState(); states.set(key, state) }
      return state
    }
    const listeners = new Set<Listener>()
    const cache = new Map<string, UsageCache>()
    const inflight = new Map<string, { task: Promise<void>; controller: AbortController }>()
    ready.effect(() => () => {
      listeners.clear()
      for (const state of states.values()) cancelExport(state)
      for (const request of inflight.values()) request.controller.abort()
      states.clear()
      inflight.clear()
      cache.clear()
    })

    const config = (): OpencodeGoConfig => options.current()
    const sessionRef = (scope: Scope): string | undefined => {
      if (typeof scope.sessionId !== 'string' || scope.sessionId.length === 0) return undefined
      try { return options.accountManager.sessionAccount(scope.sessionId).ref } catch { return undefined }
    }
    const activeRef = (scope: Scope): string => sessionRef(scope) ?? previewRefOf(config())
    const selectedAccount = (scope: Scope) => {
      const accounts = accountsOf(config())
      const state = stateFor(scope)
      return accounts.find(account => account.id === state.accountId)
        ?? accounts.find(account => account.apiKeyEnv === activeRef(scope))
        ?? accounts[0]
    }
    const cacheKey = (ref: string, range: AnalyticsRange): string => `${ref}\u0000${range}`

    const notify = (only?: Scope): void => {
      const key = only ? scopeKey(only) : undefined
      for (const listener of listeners) {
        if (key !== undefined && scopeKey(listener.scope) !== key) continue
        const state = stateFor(listener.scope)
        const task = state.exporting
        if (task && (task.range !== state.range || task.ref !== selectedAccount(listener.scope)?.apiKeyEnv)) cancelExport(state)
        try { listener.emit(build(listener.scope, listener.locale)) } catch {}
      }
    }

    const load = (ref: string, range: AnalyticsRange, force = false): Promise<void> => {
      const key = cacheKey(ref, range)
      const cached = cache.get(key)
      if (!force && cached?.report && now() - cached.at < USAGE_TTL_MS) return Promise.resolve()
      const running = inflight.get(key)
      if (running) return running.task
      cache.set(key, { ...(cached?.report ? { report: cached.report } : {}), at: cached?.at ?? 0, loading: true })
      notify()
      const controller = new AbortController()
      const query = { accountRef: ref, range, ...(force ? { refresh: true } : {}) }
      const task = analytics.read(query, controller.signal).then(report => {
        if (inflight.get(key)?.task === task) cache.set(key, { report, at: now() })
      }, error => {
        if (inflight.get(key)?.task !== task) return
        const details = errorDetails(error)
        const retain = details?.retainPrevious && details.source && details.source === cached?.report?.source
        cache.set(key, {
          ...(retain ? { report: cached.report } : {}),
          at: retain ? cached.at : 0,
          error: details?.reason ?? 'unknown',
        })
      }).finally(() => {
        if (inflight.get(key)?.task !== task) return
        inflight.delete(key)
        notify()
      })
      inflight.set(key, { controller, task })
      return task
    }

    const build = (scope: Scope, locale: 'zh' | 'en'): UsageData => {
      const t = COPY[locale]
      const state = stateFor(scope)
      const accounts = accountsOf(config())
      const selected = selectedAccount(scope)
      const ref = selected?.apiKeyEnv ?? ''
      const key = ref ? cacheKey(ref, state.range) : ''
      const cached = key ? cache.get(key) : undefined
      const report = cached?.report
      const missing = accounts.length === 0
      const error = missing ? t.usageErrorMissing : cached?.error ? errorText(cached.error, locale) : ''
      const loading = !missing && (cached?.loading === true || (!report && !error))
      const empty = !missing && !loading && !error && (!report || report.totals.requests === '0')
      const accountOptions: SelectOption[] = accounts.map(account => ({
        label: t.accountOption(account.name?.trim() || t.defaultAccount, planLabel(accountPlanOf(account, config().goPlan))),
        value: account.id,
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
        cacheHit: `${cacheHitRateOf(report.totals).toFixed(1)}%`,
        cost: formatMoney(report.totals.costMicroCents, locale),
      } : { requests: '—', tokens: '—', cacheHit: '—', cost: '—' }
      const chart = report
        ? chartData(report.byDay, state.metric)
        : { labels: [] as string[], values: [] as number[] }
      const trends = report
        ? {
            tokens: trendPoints(chartData(report.byDay, 'tokens').values),
            requests: trendPoints(chartData(report.byDay, 'requests').values),
            cost: trendPoints(chartData(report.byDay, 'cost').values),
          }
        : {}
      const seriesName = state.metric === 'cost' ? t.usageSpend : state.metric === 'requests' ? t.usageRequests : t.usageTokens
      const unit = state.metric === 'cost' ? 'USD' : ''
      const rows = (report?.byModel ?? []).slice(0, USAGE_TABLE_ROWS).map(row => [
        row.model || row.provider,
        formatNumber(row.requests, locale),
        formatNumber(row.tokens, locale, true),
        formatMoney(row.costMicroCents, locale),
      ])
      const updatedAt = report ? t.usageUpdated(clockLabel(report.generatedAt, locale)) : ''
      const notice = error || (empty ? t.usageEmpty : loading ? t.usageLoading : updatedAt || t.usageGenerated)
      const noticeColor = error ? 'red' : empty ? 'amber' : 'gray'
      return {
        loading,
        error,
        empty,
        notice,
        noticeColor,
        noticeStyle: noticeStyle(noticeColor),
        accountId: selected ? selected.id : '',
        accountOptions,
        accountLabel: selected?.name?.trim() || t.defaultAccount,
        range: state.range,
        rangeOptions,
        metric: state.metric,
        metricOptions,
        totals,
        trends,
        summary: report
          ? `${t.usageDays(report.byDay.length)} · ${formatNumber(report.totals.requests, locale)} ${t.usageRequests} · ${formatNumber(report.totals.tokens, locale, true)} ${t.usageTokens}`
          : '',
        chart: {
          categories: chart.labels,
          series: [{ name: seriesName, values: chart.values }],
          unit,
        },
        rows,
        updated: updatedAt,
        generated: updatedAt ? `${t.usageGenerated} · ${updatedAt}` : t.usageGenerated,
      }
    }

    const view = (_scope: unknown, caps?: Caps): PanelView<UsageAction> => {
      const count = accountsOf(config()).length
      const t = COPY[language(caps?.locale)]
      const choice = (label: string, bind: string, options: object, action: UsageAction): PanelNode<UsageAction> => ({
        type: 'segmented',
        label,
        bind,
        options,
        onChange: action,
      })
      if (count === 0) {
        return {
          v: 2,
          type: 'stack',
          accent: 'app',
          style: { gap: 'S' },
          children: [
            {
              type: 'emptyState',
              icon: 'chart',
              title: t.usageNoAccountsTitle,
              message: t.usageNoAccountsMessage,
              action: { label: t.usageGoAccounts, action: 'usage-open-accounts', icon: 'account' },
            },
            {
              type: 'actions',
              items: [
                { label: t.usageRefresh, action: 'usage-refresh', icon: 'refresh' },
              ],
            },
          ],
        }
      }
      const metrics: PanelNode<UsageAction>[] = [
        { type: 'metric', label: t.usageRequests, value: { $: 'data.totals.requests' }, trend: { $: 'data.trends.requests' } },
        { type: 'metric', label: t.usageTokens, value: { $: 'data.totals.tokens' }, trend: { $: 'data.trends.tokens' } },
        { type: 'metric', label: t.usageCacheHit, value: { $: 'data.totals.cacheHit' } },
        { type: 'metric', label: t.usageSpend, value: { $: 'data.totals.cost' }, caption: 'USD', trend: { $: 'data.trends.cost' } },
      ]
      return {
        v: 2,
        type: 'stack',
        accent: 'app',
        style: { gap: 'S' },
        children: [
          {
            type: 'stack',
            style: { card: 'tinted', padding: 'M', gap: 'S' },
            children: [
              ...count > 1
                ? [{ type: 'select', label: t.usageAccount, bind: 'data.accountId', options: { $: 'data.accountOptions' }, onChange: 'usage-account' as const }]
                : [
                    { type: 'text', text: t.usageAccount, tone: 'muted', style: { size: 'caption' } },
                    { type: 'text', text: { $: 'data.accountLabel' }, style: { size: 'body', weight: 'semibold' } },
                  ],
              choice(t.usageRange, 'data.range', { $: 'data.rangeOptions' }, 'usage-range'),
              choice(t.usageMetric, 'data.metric', { $: 'data.metricOptions' }, 'usage-metric'),
              { type: 'text', text: { $: 'data.notice' }, tone: 'muted', style: { $: 'data.noticeStyle' } },
            ],
          },
          {
            type: 'stack',
            style: { card: 'surface', padding: 'M', gap: 'S' },
            children: [{ type: 'grid', columns: 2, children: metrics }],
          },
          {
            type: 'stack',
            style: { card: 'surface', padding: 'M', gap: 'S' },
            children: [
              { type: 'text', text: t.usageByDay, style: { size: 'subtitle', weight: 'semibold' } },
              { type: 'chart', kind: 'bar', categories: { $: 'data.chart.categories' }, series: { $: 'data.chart.series' }, unit: { $: 'data.chart.unit' } },
              { type: 'text', text: { $: 'data.summary' }, tone: 'muted', style: { size: 'caption' } },
            ],
          },
          {
            type: 'stack',
            style: { card: 'surface', padding: 'M', gap: 'S' },
            children: [
              { type: 'text', text: t.usageByModel, style: { size: 'subtitle', weight: 'semibold' } },
              { type: 'table', columns: [t.usageModel, t.usageRequests, t.usageTokens, t.usageSpend], rows: { $: 'data.rows' } },
              { type: 'text', text: { $: 'data.generated' }, tone: 'muted', style: { size: 'caption' } },
            ],
          },
          { type: 'actions', items: [
            { label: t.usageRefresh, action: 'usage-refresh', icon: 'refresh' },
            { label: t.usageExport, action: 'usage-export', icon: 'download' },
          ] },
        ],
      }
    }

    const actions = panelActions({
      'usage-account': (scope, event) => {
        const state = stateFor(scope)
        const id = eventString(event, 'value')
        if (id && accountsOf(config()).some(account => account.id === id)) state.accountId = id
        const selected = selectedAccount(scope)
        notify(scope)
        if (selected) void load(selected.apiKeyEnv, state.range)
        return undefined
      },
      'usage-range': (scope, event) => {
        const state = stateFor(scope)
        const value = eventString(event, 'value')
        if (value === 'today' || value === '7d' || value === '30d' || value === '90d') {
          state.range = value
          notify(scope)
          const selected = selectedAccount(scope)
          if (selected) void load(selected.apiKeyEnv, state.range)
        }
        return undefined
      },
      'usage-metric': (scope, event) => {
        const state = stateFor(scope)
        const value = eventString(event, 'value')
        if (value === 'tokens' || value === 'requests' || value === 'cost') {
          state.metric = value
          notify(scope)
        }
        return undefined
      },
      'usage-refresh': (scope, event) => {
        const state = stateFor(scope)
        const selected = selectedAccount(scope)
        if (selected) void load(selected.apiKeyEnv, state.range, true)
        return { refresh: true, toast: COPY[language(event.locale)].refreshStarted }
      },
      'usage-open-accounts': () => ({ open: 'panel:go-accounts' }),
      'usage-export': (scope, event) => {
        const state = stateFor(scope)
        const locale = language(event.locale)
        const t = COPY[locale]
        const selected = selectedAccount(scope)
        const range = state.range
        if (!selected) return { toast: t.usageErrorMissing }
        cancelExport(state)
        const controller = new AbortController()
        const { signal } = controller
        state.exporting = { ref: selected.apiKeyEnv, range, controller }
        return {
          pending: { label: locale === 'zh' ? '正在导出…' : 'Exporting…', timeoutMs: 30_000 },
          result: async () => {
            try {
              signal.throwIfAborted()
              const result = await analytics.exportCsv({ accountRef: selected.apiKeyEnv, range }, signal)
              signal.throwIfAborted()
              return result.csv.length <= 8_000
                ? { copy: result.csv, toast: t.usageExported }
                : { toast: t.usageTooLarge }
            } catch (error: unknown) {
              return { toast: signal.aborted ? t.usageExportCancelled : errorText(errorDetails(error)?.reason, locale) }
            } finally {
              if (state.exporting?.controller === controller) state.exporting = undefined
            }
          },
        }
      },
    } satisfies PanelHandlers<UsageAction>)

    const watchSession = sessionSubscriptions(ready, options.accountManager, scope => {
      notify(scope)
      const selected = selectedAccount(scope)
      if (selected) void load(selected.apiKeyEnv, stateFor(scope).range)
    })

    const data = (scope: unknown, emit: (data: UsageData) => void, caps?: Caps): (() => void) => {
      const normalized: Scope = isScope(scope) ? scope : {}
      const locale = language(caps?.locale)
      const key = scopeKey(normalized)
      const first = ![...listeners].some(listener => scopeKey(listener.scope) === key)
      const listener: Listener = { scope: normalized, emit, locale }
      const release = watchSession(normalized)
      listeners.add(listener)
      if (first) {
        cancelExport(states.get(key))
        states.set(key, freshState())
      }
      const state = stateFor(normalized)
      try { emit(build(normalized, locale)) } catch {}
      const selected = selectedAccount(normalized)
      if (selected) void load(selected.apiKeyEnv, state.range)
      return () => {
        release()
        listeners.delete(listener)
        if (![...listeners].some(entry => scopeKey(entry.scope) === key)) {
          cancelExport(states.get(key))
          states.delete(key)
        }
      }
    }

    watchPanelInputs(ready, config, (networkChanged, changed) => {
      for (const state of states.values()) {
        if (state.exporting && (networkChanged || changed.has(state.exporting.ref))) cancelExport(state)
      }
      for (const key of cache.keys()) {
        if (!networkChanged && !changed.has(key.split('\u0000')[0])) continue
        cache.delete(key)
        inflight.get(key)?.controller.abort()
        inflight.delete(key)
      }
      notify()
      for (const { scope } of listeners) {
        const selected = selectedAccount(scope)
        if (selected) void load(selected.apiKeyEnv, stateFor(scope).range)
      }
    })
    bridge.panel('go-usage', { view, data, actions })
  })
}
