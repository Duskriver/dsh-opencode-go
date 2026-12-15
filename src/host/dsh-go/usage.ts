import { cacheHitRateOf } from '../../shared/formatters.ts'
import type { Context } from '@deepseek-ai/cordis'
import { remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import type { GoAnalyticsService } from '../analytics.ts'
import type { OpencodeGoConfig } from '../config.ts'
import {
  previewRefOf,
  accountsOf,
  type AnalyticsFailureReason,
  type AnalyticsRange,
  type AnalyticsReport,
} from '../../shared/contracts.ts'
import {
  COPY,
  clockLabel,
  eventString,
  failedReading,
  formatMoney,
  formatNumber,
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
type UsageAction = 'usage-account' | 'usage-range' | 'usage-refresh' | 'usage-open-accounts'

interface UsageState {
  range: AnalyticsRange
  accountId?: string
}

const freshState = (): UsageState => ({ range: '7d' })
type UsageError = AnalyticsFailureReason | 'unknown'
interface Listener { scope: Scope; emit: (data: UsageData) => void; locale: Locale }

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
  totals: { requests: string; tokens: string; cacheHit: string; cost: string }
  rows: string[][]
  generated: string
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
    case 'unsupported-gateway': return t.usageErrorUpstream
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
      const accounts = accountsOf(config())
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
        analytics.read({ accountRef, range, ...(force ? { refresh: true } : {}) }, signal))
    }
    const refresh = (scope: Scope) => {
      notify(scope)
      load(scope)
    }

    function build(scope: Scope, locale: Locale): UsageData {
      const t = COPY[locale]
      const state = stateFor(scope)
      const accounts = accountsOf(config())
      const selected = selectedAccount(scope)
      const cached = selected && history.get(cacheKey(selected.apiKeyEnv, state.range))
      const report = cached?.value
      const missing = accounts.length === 0
      const error = missing ? t.usageErrorMissing : cached?.error ? errorText(cached.error, locale) : ''
      const loading = !missing && (!!cached?.pending || (!report && !error))
      const empty = !missing && !loading && !error && (!report || report.totals.requests === '0')
      const accountOptions: SelectOption[] = accounts.map(account => {
        const name = account.name?.trim() || t.defaultAccount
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
      const totals = report ? {
        requests: formatNumber(report.totals.requests, locale),
        tokens: formatNumber(report.totals.tokens, locale, true),
        cacheHit: `${cacheHitRateOf(report.totals).toFixed(1)}%`,
        cost: formatMoney(report.totals.costMicroCents, locale),
      } : { requests: '—', tokens: '—', cacheHit: '—', cost: '—' }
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
        accountLabel: selected?.name?.trim() || t.defaultAccount,
        range: state.range,
        rangeOptions,
        totals,
        rows,
        generated: updatedAt ? `${t.usageGenerated} · ${updatedAt}` : t.usageGenerated,
      }
    }

    const view = (_scope: unknown, caps?: Caps): PanelView<UsageAction> => {
      const count = accountsOf(config()).length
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
        { type: 'metric', label: t.usageRequests, value: { $: 'data.totals.requests' } },
        { type: 'metric', label: t.usageTokens, value: { $: 'data.totals.tokens' } },
        { type: 'metric', label: t.usageCacheHit, value: { $: 'data.totals.cacheHit' } },
        { type: 'metric', label: t.usageSpend, value: { $: 'data.totals.cost' }, caption: 'USD' },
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
            children: [{ type: 'grid', columns: 2, children: metrics }],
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
          ] },
        ],
      }
    }

    const actions = panelActions({
      'usage-account': (scope, event) => {
        const state = stateFor(scope)
        const id = eventString(event, 'value')
        if (id && accountsOf(config()).some(account => account.id === id)) state.accountId = id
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
