import { cacheHitRateOf } from '../../shared/formatters.ts'
import type { Context } from '@deepseek-ai/cordis'
import { remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import type { GoAnalyticsService } from '../analytics.ts'
import type { OpencodeGoConfig } from '../config.ts'
import {
  previewRefOf,
  visibleAccounts,
  type AnalyticsDayRow,
  type AnalyticsFailureReason,
  type AnalyticsRange,
  type AnalyticsReport,
} from '../../shared/contracts.ts'
import {
  COPY,
  cleanAccountName,
  clockLabel,
  eventString,
  failedReading,
  formatMoney,
  formatNumber,
  type KeyValueRow,
  type Locale,
  type NoticeStyle,
  type PanelOptions,
  type PanelHandlers,
  type PanelNode,
  type PanelView,
  isScope,
  language,
  noticeStyle,
  panelActions,
  panelCache,
  panelScopes,
  sessionSubscriptions,
  watchPanelInputs,
  type Caps,
  type DshGoBridge,
  type Scope,
  type SelectOption,
} from './shared.ts'

const USAGE_TTL_MS = 60_000
const USAGE_TABLE_ROWS = 8
const USAGE_CHART_MAX_POINTS = 60
const USAGE_COPY_MODELS = 5
type UsageAction = 'usage-account' | 'usage-range' | 'usage-refresh' | 'usage-copy' | 'usage-open-accounts'

interface UsageState {
  range: AnalyticsRange
  accountId?: string
}

const freshState = (): UsageState => ({ range: '7d' })
type UsageError = AnalyticsFailureReason | 'unknown'
interface Listener { scope: Scope; emit: (data: UsageData) => void; locale: Locale }

interface UsageChartData {
  categories: string[]
  series: Array<{ name: string; values: number[] }>
  unit: string
  caption: string
}

interface UsageData {
  loading: boolean
  error: string
  notice: string
  accountId: string
  accountOptions: SelectOption[]
  accountLabel: string
  range: AnalyticsRange
  rangeOptions: SelectOption[]
  noticeStyle: NoticeStyle
  totals: { requests: string; tokens: string; cacheHit: string; cost: string; dailyAvg: string }
  chart: UsageChartData
  tokenBreakdown: KeyValueRow[]
  rows: string[][]
  generated: string
}

function parseBigIntSafe(value: string): bigint {
  try { return BigInt(value) } catch { return 0n }
}

function rangeDays(range: AnalyticsRange): number {
  switch (range) {
    case 'today': return 1
    case '7d': return 7
    case '30d': return 30
    case '90d': return 90
  }
}

function rangeLabel(range: AnalyticsRange, locale: Locale): string {
  const t = COPY[locale]
  switch (range) {
    case 'today': return t.usageRangeToday
    case '7d': return t.usageRange7d
    case '30d': return t.usageRange30d
    case '90d': return t.usageRange90d
  }
}

function buildDailyChart(days: readonly AnalyticsDayRow[] | undefined, locale: Locale): UsageChartData {
  const t = COPY[locale]
  if (!days || days.length === 0) {
    return { categories: [], series: [], unit: '', caption: t.usageDailyChart }
  }
  const stride = days.length > USAGE_CHART_MAX_POINTS ? Math.ceil(days.length / USAGE_CHART_MAX_POINTS) : 1
  const buckets: Array<{ label: string; tokens: bigint }> = []
  for (let i = 0; i < days.length; i += stride) {
    let sum = 0n
    for (let j = i; j < Math.min(days.length, i + stride); j++) {
      sum += parseBigIntSafe(days[j].tokens)
    }
    const label = days[i].day.length >= 10 ? days[i].day.slice(5) : days[i].day
    buckets.push({ label, tokens: sum })
  }
  let peak = 0n
  for (const bucket of buckets) {
    if (bucket.tokens > peak) peak = bucket.tokens
  }
  if (peak <= 0n) {
    return { categories: [], series: [], unit: '', caption: t.usageDailyChart }
  }
  const divisor = peak >= 10_000_000n ? 1_000_000 : peak >= 10_000n ? 1_000 : 1
  const unit = divisor === 1_000_000 ? 'M' : divisor === 1_000 ? 'K' : ''
  const values = buckets.map(bucket => Math.round((Number(bucket.tokens) / divisor) * 10) / 10)
  const peakText = formatNumber(peak.toString(), locale, true)
  const title = stride > 1 ? t.usageBucketChart(stride) : t.usageDailyChart
  const peakLabel = stride > 1 ? t.usageBucketPeak(stride, peakText) : t.usagePeak(peakText)
  return {
    categories: buckets.map(bucket => bucket.label),
    series: [{ name: stride > 1 ? title : t.usageTokens, values }],
    unit,
    caption: `${title} · ${peakLabel}`,
  }
}

function buildUsageSummary(
  accountName: string,
  range: AnalyticsRange,
  report: AnalyticsReport,
  locale: Locale,
): string {
  const t = COPY[locale]
  const label = cleanAccountName(accountName) || t.defaultAccount
  const lines = [
    `OpenCode Go · ${label} (${rangeLabel(range, locale)})`,
    `${t.usageSpend}: ${formatMoney(report.totals.costMicroCents, locale)} | ${t.usageTokens}: ${formatNumber(report.totals.tokens, locale, true)} | ${t.usageRequests}: ${formatNumber(report.totals.requests, locale)} | ${t.usageCacheHit}: ${cacheHitRateOf(report.totals).toFixed(1)}%`,
    `${t.usageInputOutput}: ${formatNumber(report.totals.inputTokens, locale, true)} / ${formatNumber(report.totals.outputTokens, locale, true)} | ${t.usageCacheReadWrite}: ${formatNumber(report.totals.cacheReadTokens, locale, true)} / ${formatNumber(report.totals.cacheWriteTokens, locale, true)}`,
  ]
  const topModels = report.byModel.slice(0, USAGE_COPY_MODELS)
  if (topModels.length > 0) {
    lines.push(`${t.usageByModel}:`)
    for (const row of topModels) {
      lines.push(`- ${row.model || row.provider}: ${formatNumber(row.requests, locale)} / ${formatNumber(row.tokens, locale, true)} / ${formatMoney(row.costMicroCents, locale)}`)
    }
  }
  lines.push(`${t.usageGenerated} · ${t.usageUpdated(clockLabel(report.generatedAt, locale))}`)
  return lines.join('\n')
}

function errorText(reason: UsageError, locale: Locale): string {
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
    case 'unsupported-gateway': return t.usageErrorUnsupported
    default: return t.usageErrorUnknown
  }
}

export function installDshGoUsage(ctx: Context, options: PanelOptions): void {
  ctx.inject(['dshGo', 'opencodeGoAnalytics'], ready => {
    const bridge = ready.get('dshGo') as DshGoBridge
    const analytics = ready.get('opencodeGoAnalytics') as Pick<GoAnalyticsService, 'read'>
    const now = options.now ?? (() => Date.now())
    const { listeners, stateFor, subscribe, notify } = panelScopes<UsageState, Listener>(
      ready, freshState, ({ emit, scope, locale }) => emit(build(scope, locale)),
    )
    const config = (): OpencodeGoConfig => options.current()
    const sessionRef = (scope: Scope): string | undefined => {
      if (typeof scope.sessionId !== 'string' || scope.sessionId.length === 0) return undefined
      try { return options.accountManager.sessionAccount(scope.sessionId).ref } catch { return undefined }
    }
    const activeRef = (scope: Scope): string => sessionRef(scope) ?? previewRefOf(config())
    const selectedAccount = (scope: Scope) => {
      const accounts = visibleAccounts(config())
      const state = stateFor(scope)
      const explicit = state.accountId ? accounts.find(account => account.id === state.accountId) : undefined
      if (explicit) return explicit
      const enabled = accounts.filter(account => account.enabled !== false)
      return enabled.find(account => account.apiKeyEnv === activeRef(scope))
        ?? enabled[0]
        ?? accounts.find(account => account.apiKeyEnv === activeRef(scope))
        ?? accounts[0]
    }
    const cacheKey = (ref: string, range: AnalyticsRange): string => `${ref}\u0000${range}`

    const history = panelCache<AnalyticsReport, UsageError>(ready, {
      ttl: USAGE_TTL_MS, now, notify, notifyLoading: true,
      failure(error, previous) {
        const failure = remoteErrorOf(error)
        const details = failure?.code === 'opencode-go/analytics-unavailable' ? failure.details : undefined
        return failedReading(previous, details?.reason ?? 'unknown', details)
      },
    })
    const load = (scope: Scope, force = false) => {
      const selected = selectedAccount(scope)
      if (!selected) return
      const accountRef = selected.apiKeyEnv
      const { range } = stateFor(scope)
      void history.load(cacheKey(accountRef, range), force, signal =>
        analytics.read({ accountRef, range, includeDays: true, ...(force ? { refresh: true } : {}) }, signal))
    }
    const refresh = (scope: Scope) => {
      notify(scope)
      load(scope)
    }

    function build(scope: Scope, locale: Locale): UsageData {
      const t = COPY[locale]
      const state = stateFor(scope)
      const accounts = visibleAccounts(config())
      const selected = selectedAccount(scope)
      const cached = selected && history.get(cacheKey(selected.apiKeyEnv, state.range))
      const report = cached?.value
      const missing = accounts.length === 0
      const error = missing ? t.usageErrorMissing : cached?.error ? errorText(cached.error, locale) : ''
      const loading = !missing && (!!cached?.pending || (!report && !error))
      const empty = !missing && !loading && !error && (!report || report.totals.requests === '0')
      const accountOptions: SelectOption[] = accounts.map(account => {
        const name = cleanAccountName(account.name ?? '') || t.defaultAccount
        return {
          label: account.enabled === false ? `${name} (${t.poolDisabled})` : name,
          value: account.id,
        }
      })
      const rangeOptions: SelectOption[] = [
        { label: t.usageRangeToday, value: 'today' },
        { label: t.usageRange7d, value: '7d' },
        { label: t.usageRange30d, value: '30d' },
        { label: t.usageRange90d, value: '90d' },
      ]
      const spanDays = rangeDays(state.range)
      const dailyAvg = report && spanDays > 1
        ? t.usageDailyAvg(formatMoney((parseBigIntSafe(report.totals.costMicroCents) / BigInt(spanDays)).toString(), locale))
        : 'USD'
      const totals = report ? {
        requests: formatNumber(report.totals.requests, locale),
        tokens: formatNumber(report.totals.tokens, locale, true),
        cacheHit: `${cacheHitRateOf(report.totals).toFixed(1)}%`,
        cost: formatMoney(report.totals.costMicroCents, locale),
        dailyAvg,
      } : { requests: '—', tokens: '—', cacheHit: '—', cost: '—', dailyAvg: 'USD' }
      const chart = buildDailyChart(report?.byDay, locale)
      const tokenBreakdown: KeyValueRow[] = report ? [
        [t.usageInputOutput, `${formatNumber(report.totals.inputTokens, locale, true)} / ${formatNumber(report.totals.outputTokens, locale, true)}`],
        [t.usageCacheReadWrite, `${formatNumber(report.totals.cacheReadTokens, locale, true)} / ${formatNumber(report.totals.cacheWriteTokens, locale, true)}`],
      ] : [
        [t.usageInputOutput, '— / —'],
        [t.usageCacheReadWrite, '— / —'],
      ]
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
        notice,
        noticeStyle: noticeStyle(noticeColor),
        accountId: selected ? selected.id : '',
        accountOptions,
        accountLabel: cleanAccountName(selected?.name ?? '') || t.defaultAccount,
        range: state.range,
        rangeOptions,
        totals,
        chart,
        tokenBreakdown,
        rows,
        generated: updatedAt ? `${t.usageGenerated} · ${updatedAt}` : t.usageGenerated,
      }
    }

    const view = (_scope: unknown, caps?: Caps): PanelView<UsageAction> => {
      const count = visibleAccounts(config()).length
      const t = COPY[language(caps?.locale)]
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
        { type: 'metric', label: t.usageSpend, value: { $: 'data.totals.cost' }, caption: { $: 'data.totals.dailyAvg' } },
        { type: 'metric', label: t.usageTokens, value: { $: 'data.totals.tokens' } },
        { type: 'metric', label: t.usageRequests, value: { $: 'data.totals.requests' } },
        { type: 'metric', label: t.usageCacheHit, value: { $: 'data.totals.cacheHit' } },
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
              { type: 'segmented', label: t.usageRange, bind: 'data.range', options: { $: 'data.rangeOptions' }, onChange: 'usage-range' },
              { type: 'text', text: { $: 'data.notice' }, tone: 'muted', style: { $: 'data.noticeStyle' } },
            ],
          },
          {
            type: 'stack',
            style: { card: 'surface', padding: 'M', gap: 'S' },
            children: [
              { type: 'grid', columns: 2, children: metrics },
              { type: 'divider' },
              {
                type: 'chart',
                kind: 'bar',
                categories: { $: 'data.chart.categories' },
                series: { $: 'data.chart.series' },
                unit: { $: 'data.chart.unit' },
                caption: { $: 'data.chart.caption' },
              },
              { type: 'divider' },
              { type: 'keyValue', items: { $: 'data.tokenBreakdown' } },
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
            { label: t.usageCopy, action: 'usage-copy', icon: 'copy' },
          ] },
        ],
      }
    }

    const actions = panelActions({
      'usage-account': (scope, event) => {
        const state = stateFor(scope)
        const id = eventString(event, 'value')
        if (id && visibleAccounts(config()).some(account => account.id === id)) state.accountId = id
        refresh(scope)
      },
      'usage-range': (scope, event) => {
        const state = stateFor(scope)
        const value = eventString(event, 'value')
        if (value === 'today' || value === '7d' || value === '30d' || value === '90d') {
          state.range = value
          refresh(scope)
        }
      },
      'usage-refresh': (scope, event) => {
        load(scope, true)
        return { refresh: true, toast: COPY[language(event.locale)].refreshStarted }
      },
      'usage-copy': (scope, event) => {
        const locale = language(event.locale)
        const t = COPY[locale]
        const selected = selectedAccount(scope)
        const state = stateFor(scope)
        const report = selected ? history.get(cacheKey(selected.apiKeyEnv, state.range))?.value : undefined
        if (!selected || !report || report.totals.requests === '0') return { toast: t.usageCopyEmpty }
        const text = buildUsageSummary(selected.name ?? '', state.range, report, locale)
        return [
          { type: 'copy', text },
          { type: 'toast', text: t.usageCopied },
        ]
      },
      'usage-open-accounts': () => ({ open: 'panel:go-accounts' }),
    } satisfies PanelHandlers<UsageAction>)

    const watchSession = sessionSubscriptions(ready, options.accountManager, refresh)
    const data = (scope: unknown, emit: (data: UsageData) => void, caps?: Caps): (() => void) => {
      const normalized: Scope = isScope(scope) ? scope : {}
      const locale = language(caps?.locale)
      const release = watchSession(normalized)
      const unsubscribe = subscribe({ scope: normalized, emit, locale })
      load(normalized)
      return () => { release(); unsubscribe() }
    }

    watchPanelInputs(ready, config, (networkChanged, changed) => {
      history.invalidate(key => networkChanged || changed.has(key.split('\u0000')[0]))
      notify()
      for (const { scope } of listeners) load(scope)
    })
    bridge.panel('go-usage', { view, data, actions })
  })
}
