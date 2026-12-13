import { Fragment, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent } from 'react'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import { DEFAULT_OPENCODE_GO_THEME, USAGE_WINDOWS, type AnalyticsDayRow, type AnalyticsExport, type AnalyticsModelRow, type AnalyticsQuery, type AnalyticsRange, type AnalyticsReport, type AnalyticsTotals, type GoAccount, type GoUsage, type OpencodeGoTheme } from '../../shared/contracts.ts'
import { formatTranslated, quotaLevel, resetCountdown } from './usage-shared.tsx'
import { formatDateTime, themeStyle, useGoThemeTokens, type en } from '../presentation.ts'
import css from './AnalyticsDialog.module.css'

type Metric = 'tokens' | 'requests' | 'costMicroCents'
type TokenPart = typeof PARTS[number]
type SortField = keyof AnalyticsTotals | 'cacheHitRate' | 'share'
type AnalyticsTranslate = (key: keyof typeof en, params?: Record<string, unknown>) => string

const RANGES: AnalyticsRange[] = ['today', '7d', '30d', '90d']
const RANGE_LABELS = {
  today: 'analyticsRangeToday',
  '7d': 'analyticsRange7d',
  '30d': 'analyticsRange30d',
  '90d': 'analyticsRange90d',
} as const satisfies Record<AnalyticsRange, keyof typeof en>
const RANGE_SUMMARY_LABELS = {
  today: 'analyticsRangeSummary_today',
  '7d': 'analyticsRangeSummary_7d',
  '30d': 'analyticsRangeSummary_30d',
  '90d': 'analyticsRangeSummary_90d',
} as const satisfies Record<AnalyticsRange, keyof typeof en>
const PARTS = ['inputTokens', 'outputTokens', 'cacheWriteTokens', 'cacheReadTokens'] as const
const LABELS = {
  inputTokens: 'analyticsInput',
  outputTokens: 'analyticsOutput',
  cacheWriteTokens: 'analyticsCacheWrite',
  cacheReadTokens: 'analyticsCacheRead',
} as const satisfies Record<TokenPart, keyof typeof en>
const MODEL_COLOR_VARS = [
  'var(--go-model-0)',
  'var(--go-model-1)',
  'var(--go-model-2)',
  'var(--go-model-3)',
  'var(--go-model-4)',
  'var(--go-model-5)',
] as const

const numberFormatters = new Map<string, Intl.NumberFormat>()

function getNumberFormat(locale?: string, compact = false): Intl.NumberFormat {
  const key = `${locale ?? ''}:${compact ? 'compact' : 'standard'}`
  let fmt = numberFormatters.get(key)
  if (!fmt) {
    fmt = new Intl.NumberFormat(locale, compact ? { notation: 'compact', maximumFractionDigits: 1 } : {})
    numberFormatters.set(key, fmt)
  }
  return fmt
}

function getMoneyFormat(locale?: string, digits = 2): Intl.NumberFormat {
  const key = `${locale ?? ''}:money:${digits}`
  let fmt = numberFormatters.get(key)
  if (!fmt) {
    fmt = new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD', minimumFractionDigits: digits, maximumFractionDigits: digits })
    numberFormatters.set(key, fmt)
  }
  return fmt
}

export function historyNumber(value: string, locale?: string, compact = false): string {
  return getNumberFormat(locale, compact).format(BigInt(value))
}

function historyMoneyParts(value: string, locale?: string): Intl.NumberFormatPart[] {
  const raw = BigInt(value), digits = raw < 10_000_000n ? 4 : 2
  const unit = 10n ** BigInt(8 - digits), base = 10n ** BigInt(digits)
  const rounded = (raw + unit / 2n) / unit
  const fraction = String(rounded % base).padStart(digits, '0')
  return getMoneyFormat(locale, digits)
    .formatToParts(rounded / base)
    .map(part => part.type === 'fraction' ? { ...part, value: fraction } : part)
}

export function historyMoney(value: string, locale?: string): string {
  return historyMoneyParts(value, locale).map(part => part.value).join('')
}

function historyCompactParts(value: string, locale?: string): { num: string; unit: string } {
  const parts = getNumberFormat(locale, true).formatToParts(BigInt(value))
  let num = ''
  let unit = ''
  for (const part of parts) {
    if (part.type === 'compact') unit += part.value
    else num += part.value
  }
  return { num, unit }
}

export function percentOf(part: bigint | string, total: bigint | string): number {
  const denominator = BigInt(total)
  return denominator === 0n ? 0 : Number(BigInt(part) * 100_000n / denominator) / 1000
}

export function cacheHitRateOf(row: AnalyticsTotals): number {
  const input = BigInt(row.inputTokens) + BigInt(row.cacheReadTokens) + BigInt(row.cacheWriteTokens)
  return percentOf(row.cacheReadTokens, input)
}

function formatShare(pct: number): string {
  return pct > 0 && pct < 0.1 ? '<0.1%' : `${pct.toFixed(1)}%`
}

function niceCeilingBigInt(val: bigint): bigint {
  if (val <= 0n) return 0n
  if (val < 12n) return val <= 3n ? 3n : ((val + 2n) / 3n) * 3n
  const target = (val * 106n + 99n) / 100n
  const digits = String(target).length
  const mag = 10n ** BigInt(digits - 1)
  const scaled10 = (target * 10n + mag - 1n) / mag
  const steps = [12n, 15n, 18n, 21n, 24n, 30n, 33n, 36n, 45n, 60n, 75n, 90n, 105n, 120n] as const
  const chosen = steps.find(step => step >= scaled10) ?? ((scaled10 + 2n) / 3n) * 3n
  return (chosen * mag) / 10n
}

export function dayText(day: string, locale?: string): string {
  return formatDateTime(day + 'T00:00:00Z', locale, { month: 'short', day: 'numeric', timeZone: 'UTC' })
}

function dayAxisText(day: string, dense: boolean, locale?: string): string {
  return dense
    ? formatDateTime(day + 'T00:00:00Z', locale, { month: 'numeric', day: 'numeric', timeZone: 'UTC' })
    : dayText(day, locale)
}

function translateParam(t: AnalyticsTranslate, key: keyof typeof en, params: Record<string, unknown>): string {
  return formatTranslated((k, p) => t(k as keyof typeof en, p), key, params)
}

function errorDetails(error: unknown): Record<string, unknown> {
  return error && typeof error === 'object' && 'code' in error && error.code === 'opencode-go/analytics-unavailable' && 'details' in error && error.details && typeof error.details === 'object' ? error.details as Record<string, unknown> : {}
}

function errorText(error: unknown, t: AnalyticsTranslate): string {
  const reason = errorDetails(error).reason
  if (reason === 'permission-denied') return t('analyticsPermission')
  if (reason === 'missing-credential' || reason === 'credential-unavailable' || reason === 'unknown-account') return t('analyticsCredentials')
  if (reason === 'unsupported-gateway') return t('analyticsUnsupported')
  if (reason === 'invalid-response') return t('analyticsInvalid')
  return t('analyticsFailed')
}

function Icon({ name }: { name: 'close' | 'refresh' | 'download' | 'chart' | 'chevronDown' | 'chevronRight' | 'filter' }) {
  return <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {name === 'close' ? <path d="m5 5 10 10M15 5 5 15" />
      : name === 'refresh' ? <><path d="M16.5 9A6.5 6.5 0 1 1 14 4.8" /><path d="M16.5 3v4h-4" /></>
        : name === 'download' ? <path d="M10 3v9m-3-3 3 3 3-3M4 13v4h12v-4" />
          : name === 'chevronDown' ? <path d="m6 8 4 4 4-4" />
            : name === 'chevronRight' ? <path d="m8 6 4 4-4 4" />
              : name === 'filter' ? <path d="M3 5h14M6 10h8M8.5 15h3" />
                : <path d="M3 3v14h14M6 13V9m4 4V5m4 8V7" />}
  </svg>
}

interface AnalyticsDashboardDataProps {
  readAnalytics: (query: AnalyticsQuery, signal?: AbortSignal) => Promise<AnalyticsReport>
  analyticsReady?: SnapshotStore<boolean>
  exportAnalytics?: (query: AnalyticsQuery, signal?: AbortSignal) => Promise<AnalyticsExport>
  readQuota?: (ref: string) => Promise<GoUsage>
  accounts: readonly GoAccount[]; activeRef: string
  t: AnalyticsTranslate; getLocale?: () => string
  theme?: OpencodeGoTheme
}

const noAvailabilitySubscription = () => () => {}
const available = () => true

export function useAnalyticsReady(store?: SnapshotStore<boolean>): boolean {
  const read = store?.getSnapshot ?? available
  return useSyncExternalStore(store?.subscribe ?? noAvailabilitySubscription, read, read)
}

export interface AnalyticsDashboardProps extends AnalyticsDashboardDataProps {
  variant?: 'dialog' | 'page'
  onClose?: () => void
}

export interface AnalyticsDialogProps extends AnalyticsDashboardDataProps {
  open: boolean; onClose: () => void; contextKey?: string | number
}

export function AnalyticsDialog(props: AnalyticsDialogProps) {
  const { open, onClose, contextKey, ...dashboard } = props
  return <Modal open={open} onClose={onClose} title={props.t('analyticsTitle')} headless className={css.shell}>{open ? <AnalyticsDashboard key={contextKey} {...dashboard} variant="dialog" onClose={onClose} /> : null}</Modal>
}

export function AnalyticsDashboard(props: AnalyticsDashboardProps) {
  const { activeRef, accounts, readAnalytics, exportAnalytics, readQuota, onClose, t, getLocale, theme = DEFAULT_OPENCODE_GO_THEME, variant = 'dialog' } = props
  const ready = useAnalyticsReady(props.analyticsReady)
  const [selected, setSelected] = useState(activeRef)
  const accountRef = accounts.some(a => a.apiKeyEnv === selected) ? selected : accounts.find(a => a.apiKeyEnv === activeRef)?.apiKeyEnv ?? accounts[0]?.apiKeyEnv ?? ''
  const selectedAccount = accounts.find(a => a.apiKeyEnv === accountRef)
  const accountDisplayName = selectedAccount?.name || t('accountDefault')
  const [range, setRange] = useState<AnalyticsRange>('30d'), [revision, setRevision] = useState(0)
  const [snapshot, setSnapshot] = useState<{ key: string; value: AnalyticsReport } | null>(null)
  const [failure, setFailure] = useState<{ key: string; error: unknown } | null>(null)
  const [loading, setLoading] = useState(false)
  const [quota, setQuota] = useState<{ ref: string; value: GoUsage } | null>(null), [quotaFailed, setQuotaFailed] = useState(false)
  const [exporting, setExporting] = useState(false), [exported, setExported] = useState(false), [exportFailed, setExportFailed] = useState(false)
  const force = useRef(false), exporter = useRef<AbortController | null>(null)
  const exportTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const readers = useRef({ readAnalytics, readQuota, exportAnalytics }); readers.current = { readAnalytics, readQuota, exportAnalytics }
  const tokens = useGoThemeTokens(theme), locale = getLocale?.()
  const key = JSON.stringify([accountRef, range]), report = snapshot?.key === key ? snapshot.value : null, error = failure?.key === key ? failure.error : null

  useEffect(() => {
    if (!accountRef || !ready) { setLoading(false); setSnapshot(null); setFailure(null); return }
    const controller = new AbortController(); let stopped = false
    const query: AnalyticsQuery = { accountRef, range, ...(force.current ? { refresh: true } : {}) }; force.current = false
    setLoading(true); setFailure(null)
    void readers.current.readAnalytics(query, controller.signal).then(next => {
      if (stopped) return
      if (next.accountRef !== accountRef || next.period !== range) throw new Error('History identity mismatch')
      setSnapshot({ key, value: next })
    }).catch((reason: unknown) => {
      if (stopped || controller.signal.aborted) return
      const details = errorDetails(reason)
      setSnapshot(previous => details.retryable === true && details.retainPrevious === true && previous?.key === key && previous.value.source === details.source ? previous : null)
      setFailure({ key, error: reason })
    }).finally(() => { if (!stopped) setLoading(false) })
    return () => { stopped = true; controller.abort() }
  }, [accountRef, range, revision, key, ready])

  useEffect(() => {
    setQuota(null); setQuotaFailed(false)
    if (!accountRef || !readers.current.readQuota) return
    let stopped = false
    void readers.current.readQuota(accountRef).then(value => { if (!stopped) setQuota({ ref: accountRef, value }) }, () => { if (!stopped) setQuotaFailed(true) })
    return () => { stopped = true }
  }, [accountRef, revision])

  useEffect(() => {
    setExporting(false)
    setExported(false)
    setExportFailed(false)
    if (exportTimer.current !== undefined) clearTimeout(exportTimer.current)
    return () => {
      exporter.current?.abort()
      if (exportTimer.current !== undefined) clearTimeout(exportTimer.current)
    }
  }, [accountRef, range, ready])

  const refresh = (): void => { force.current = true; setRevision(value => value + 1) }

  const download = async (): Promise<void> => {
    if (!readers.current.exportAnalytics || exporting || !accountRef) return
    const controller = new AbortController(); exporter.current = controller; setExporting(true); setExported(false); setExportFailed(false)
    try {
      const result = await readers.current.exportAnalytics({ accountRef, range }, controller.signal)
      if (controller.signal.aborted) return
      const url = URL.createObjectURL(new Blob([result.csv], { type: 'text/csv;charset=utf-8' })), anchor = document.createElement('a')
      anchor.href = url; anchor.download = result.filename; document.body.append(anchor); anchor.click(); anchor.remove()
      setTimeout(() => { URL.revokeObjectURL(url) }, 1000)
      setExported(true)
      if (exportTimer.current !== undefined) clearTimeout(exportTimer.current)
      exportTimer.current = setTimeout(() => { setExported(false) }, 2500)
    } catch { if (!controller.signal.aborted) setExportFailed(true) }
    finally { if (!controller.signal.aborted) setExporting(false) }
  }

  const HeadingTag = variant === 'page' ? 'h2' : 'h1'
  const currentQuota = quota?.ref === accountRef ? quota.value : null
  const showQuotaSlot = currentQuota !== null || quotaFailed
  const statusText = report
    ? `${t('analyticsRefreshed')} ${formatDateTime(report.generatedAt, locale, { timeZone: 'UTC', hour: '2-digit', minute: '2-digit' })} UTC`
    : ''

  return <div className={css.dashboard} style={themeStyle(tokens)} aria-busy={loading} data-variant={variant}>
    <header className={css.header}>
      <div className={css.brand}>
        <span className={css.brandIcon}><Icon name="chart" /></span>
        <span>{t('titleLabel')}</span>
      </div>
      {onClose ? <button type="button" className={css.iconButton} onClick={onClose} aria-label={t('analyticsClose')}><Icon name="close" /></button> : null}
    </header>
    <div className={css.heading}>
      <div>
        <HeadingTag className={css.headingTitle}>{t('analyticsTitle')}</HeadingTag>
        <p>{t('analyticsSubtitle')}</p>
      </div>
      <span className={css.source}><i />{t('analyticsKicker')}</span>
    </div>

    {/* Single-row Control Ribbon */}
    <div className={css.toolbar}>
      <div className={css.toolbarLeft}>
        <label className={css.accountSelect}>
          <span className={css.accountLabel}>{t('analyticsAccountShort')}</span>
          <span className={css.accountSep} aria-hidden="true" />
          <select aria-label={t('analyticsAccount')} value={accountRef} onChange={event => { setSelected(event.target.value) }} disabled={!accounts.length}>
            {accounts.map(a => <option key={a.apiKeyEnv} value={a.apiKeyEnv}>{a.name || t('accountDefault')}</option>)}
          </select>
          <span className={css.accountChevron} aria-hidden="true"><Icon name="chevronDown" /></span>
        </label>
        <div className={css.statusStamp} aria-live="polite">
          {statusText ? <span>{statusText}</span> : null}
          {loading && report ? <span>{t('analyticsRefreshing')}</span> : null}
        </div>
      </div>

      <div className={css.toolbarRight}>
        <div className={css.rangeGroup} role="group" aria-label={t('analyticsRange')}>
          {RANGES.map(value => <button type="button" key={value} aria-pressed={value === range} onClick={() => { setRange(value) }}>{t(RANGE_LABELS[value])}</button>)}
        </div>
        <span className={css.utc}>UTC</span>
        <div className={css.toolbarActions}>
          <button type="button" className={css.iconButton} data-loading={loading ? 'true' : undefined} onClick={refresh} disabled={!ready || loading || !accountRef} aria-label={t('analyticsRefresh')} title={t('analyticsRefresh')}>
            <Icon name="refresh" />
          </button>
          {exportAnalytics ? <button type="button" className={css.exportButton} data-exported={exported ? 'true' : undefined} onClick={() => { void download() }} disabled={!ready || exporting || !report} title={t('analyticsExportHint')}>
            <Icon name="download" />
            <span>{exporting ? t('analyticsExporting') : exported ? t('analyticsExported') : t('analyticsExport')}</span>
          </button> : null}
        </div>
      </div>
    </div>

    {exportFailed ? <p className={css.notice} role="alert">{t('analyticsExportFailed')}</p> : null}
    {!accountRef ? <div className={css.state}><Icon name="chart" /><p>{t('analyticsNoAccounts')}</p></div> : null}
    {accountRef && !ready ? <div className={css.state} role="status"><p>{t('analyticsUnavailable')}</p></div> : null}
    {error ? <div className={css.notice} role="alert"><span>{report ? t('analyticsStale') : errorText(error, t)}</span><button type="button" onClick={refresh} disabled={loading}>{t('analyticsRetry')}</button></div> : null}
    {loading && !report && accountRef ? <div className={css.state} role="status"><span className={css.spinner} /><p>{t('analyticsLoading')}</p></div> : null}

    {report ? <OverviewBand
      report={report}
      range={range}
      quota={currentQuota}
      quotaFailed={quotaFailed}
      showQuotaSlot={showQuotaSlot}
      accountName={accountDisplayName}
      t={t}
      locale={locale}
    /> : showQuotaSlot ? <section className={css.quotaStandalone} aria-label={t('analyticsQuota')}>
      <QuotaPanel quota={currentQuota} quotaFailed={quotaFailed} accountName={accountDisplayName} t={t} locale={locale} />
    </section> : null}

    {report ? <>
      {report.totals.requests === '0'
        ? <div className={css.empty}><Icon name="chart" /><p>{t('analyticsEmpty')}</p></div>
        : <>
          <Trend key={key} days={report.byDay} t={t} locale={locale} />
          <Models key={`${key}:models`} rows={report.byModel} totals={report.totals} t={t} locale={locale} />
        </>}</> : null}

    <footer className={css.footer}>
      <span>{t('analyticsKicker')} · {t('analyticsLagHint')}</span>
      <span>{t('analyticsAmountHint')}</span>
    </footer>
  </div>
}

function OverviewBand({
  report, range, quota, quotaFailed, showQuotaSlot, accountName, t, locale,
}: {
  report: AnalyticsReport
  range: AnalyticsRange
  quota: GoUsage | null
  quotaFailed: boolean
  showQuotaSlot: boolean
  accountName: string
  t: AnalyticsTranslate
  locale?: string
}) {
  const c = report.totals
  const days = Math.max(1, report.byDay.length)
  const activeDays = report.byDay.filter(d => d.requests !== '0').length
  const totalTokens = BigInt(c.tokens)
  const nonCache = BigInt(c.inputTokens) + BigInt(c.outputTokens)
  const dateRangeText = report.byDay.length > 1
    ? `${dayText(report.byDay[0]!.day, locale)} – ${dayText(report.byDay.at(-1)!.day, locale)}`
    : report.byDay[0] ? dayText(report.byDay[0].day, locale) : ''
  const activeDaysText = report.byDay.length > 1
    ? translateParam(t, 'analyticsActiveDaysRatio', { active: activeDays, total: report.byDay.length })
    : c.requests === '0' ? t('analyticsNoActivityToday') : t('analyticsActiveToday')
  const compactTok = historyCompactParts(c.tokens, locale)
  const moneyParts = historyMoneyParts(c.costMicroCents, locale)
  const mixParts = PARTS.map(part => {
    const val = BigInt(c[part])
    return { part, value: c[part], pct: percentOf(val, totalTokens) }
  })

  return <section className={css.overviewBand} data-solo={!showQuotaSlot ? 'true' : undefined} aria-label={t('analyticsSubtitle')}>
    <div className={css.overviewHistory}>
      <div className={css.bandKicker}>
        <span className={css.bandKickerLeft}>
          <span className={css.bandKickerTitle}>{t(RANGE_SUMMARY_LABELS[range])}</span>
          {dateRangeText ? <span className={css.bandKickerMono}>{dateRangeText}</span> : null}
        </span>
        <span className={css.bandKickerMono}>{activeDaysText}</span>
      </div>

      <div className={css.kpis}>
        <div className={css.amountKpi}>
          <span>{t('analyticsSpend')}</span>
          <strong>
            {moneyParts.map((part, index) => part.type === 'currency'
              ? <span key={index} className={css.kpiUnitPrefix}>{part.value}</span>
              : <Fragment key={index}>{part.value}</Fragment>)}
          </strong>
          <small>
            {days > 1
              ? `${t('analyticsDailyAverage')} ${historyMoney(String(BigInt(c.costMicroCents) / BigInt(days)), locale)}`
              : `${report.byModel.length} ${t('analyticsModels')}`}
          </small>
        </div>

        <div>
          <span>{t('analyticsTotalTokens')}</span>
          <strong title={historyNumber(c.tokens, locale)}>
            {compactTok.num}{compactTok.unit ? <span className={css.kpiUnitSuffix}>{compactTok.unit}</span> : null}
          </strong>
          <small>
            {days > 1
              ? `${t('analyticsDailyAverage')} ${historyNumber(String(totalTokens / BigInt(days)), locale, true)}`
              : `${t('analyticsNonCache')} ${historyNumber(String(nonCache), locale, true)}`}
          </small>
        </div>

        <div>
          <span>{t('analyticsRequests')}</span>
          <strong>{historyNumber(c.requests, locale)}</strong>
          <small>
            {days > 1
              ? `${t('analyticsDailyAverage')} ${historyNumber(String(BigInt(c.requests) / BigInt(days)), locale)} / ${t('analyticsPerDay')}`
              : `${t('analyticsAvgPerReq')} ${historyNumber(String(BigInt(c.requests) > 0n ? totalTokens / BigInt(c.requests) : 0n), locale, true)}`}
          </small>
        </div>

        <div>
          <span>{t('analyticsCacheHit')}</span>
          <strong>
            <span>{cacheHitRateOf(c).toFixed(1)}</span>
            <em>%</em>
          </strong>
          <small>{t('analyticsCacheRead')} {historyNumber(c.cacheReadTokens, locale, true)}</small>
        </div>
      </div>

      <div className={css.mixFooter} aria-label={t('analyticsTokenMix')}>
        <div className={css.mixBar} aria-hidden="true">
          {mixParts.map(({ part, pct }) => pct > 0
            ? <span key={part} className={css.mixSeg} data-part={part} style={{ flex: `${Math.max(0.8, pct)} 0 0` }} />
            : null)}
        </div>
        <div className={css.mixLegend}>
          {mixParts.map(({ part, value, pct }) => <span key={part} className={css.mixItem}>
            <i data-part={part} />
            <span>{t(LABELS[part])}</span>
            <b className={css.mixVal}>{historyNumber(value, locale, true)}</b>
            <span className={css.mixPct}>{formatShare(pct)}</span>
          </span>)}
        </div>
      </div>
    </div>

    {showQuotaSlot ? <aside className={css.overviewQuota} aria-label={t('analyticsQuota')}>
      <QuotaPanel quota={quota} quotaFailed={quotaFailed} accountName={accountName} t={t} locale={locale} />
    </aside> : null}
  </section>
}

function QuotaPanel({
  quota, quotaFailed, accountName, t, locale,
}: {
  quota: GoUsage | null
  quotaFailed: boolean
  accountName: string
  t: AnalyticsTranslate
  locale?: string
}) {
  const dateTimeOpts: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }
  const formatReset = (resetsAt: string): string => resetCountdown(resetsAt, (k, p) => p ? translateParam(t, k, p) : t(k))
  return <>
    <div className={css.quotaHead}>
      <span className={css.quotaTitle}>{t('analyticsQuota')}</span>
      <span className={css.quotaScope} title={accountName}>{accountName}</span>
    </div>
    {quota === null ? <p className={css.quotaUnavailable}>{quotaFailed ? t('analyticsQuotaFailed') : ''}</p>
      : <div className={css.quotaRows}>
        {USAGE_WINDOWS.map(winKey => {
          const item = quota[winKey]
          const date = new Date(item.resetsAt)
          const localTime = formatDateTime(date, locale, dateTimeOpts)
          const utcTime = formatDateTime(date, locale, { ...dateTimeOpts, timeZone: 'UTC' })
          const tooltip = localTime === utcTime
            ? `${t('usageResets')} ${utcTime} UTC`
            : `${t('usageResets')} ${localTime} (${utcTime} UTC)`
          const label = t(`usage_${winKey}`)
          const resetLabel = item.percent === 0 && item.status === 'ok'
            ? t('analyticsQuotaIdle')
            : formatReset(item.resetsAt)
          return <div key={winKey} className={css.quotaWindow} data-level={quotaLevel(item)} title={tooltip}>
            <div className={css.quotaMeta}>
              <span className={css.quotaName}>{label}</span>
              <span className={css.quotaReset}>{resetLabel}</span>
              <b>{item.percent}%</b>
            </div>
            <progress max={100} value={item.percent} aria-label={label} />
          </div>
        })}
      </div>}
  </>
}

function Trend({ days, t, locale }: { days: AnalyticsDayRow[]; t: AnalyticsTranslate; locale?: string }) {
  const [mode, setMode] = useState<Metric>('tokens')
  const [active, setActive] = useState<number | null>(null)
  const [pinned, setPinned] = useState<number | null>(null)
  const [hiddenParts, setHiddenParts] = useState<ReadonlySet<TokenPart>>(() => new Set())
  const [tooltipLeft, setTooltipLeft] = useState<number>(16)
  const buttons = useRef<(HTMLButtonElement | null)[]>([])
  const chartBodyRef = useRef<HTMLDivElement | null>(null)

  const visibleParts = useMemo(() => PARTS.filter(part => !hiddenParts.has(part)), [hiddenParts])
  const onlyCacheReadHidden = hiddenParts.size === 1 && hiddenParts.has('cacheReadTokens')

  const togglePart = (part: TokenPart): void => {
    setHiddenParts(previous => {
      const next = new Set(previous)
      if (next.has(part)) {
        next.delete(part)
      } else if (next.size + 1 >= PARTS.length) {
        next.clear()
      } else {
        next.add(part)
      }
      return next
    })
  }

  const toggleExcludeCacheRead = (): void => {
    setHiddenParts(previous => previous.size === 1 && previous.has('cacheReadTokens')
      ? new Set()
      : new Set<TokenPart>(['cacheReadTokens']))
  }

  const dayValues = useMemo(() => days.map(day => {
    if (mode !== 'tokens') return BigInt(day[mode])
    return visibleParts.reduce((sum, part) => sum + BigInt(day[part]), 0n)
  }), [days, mode, visibleParts])

  const { rawMax, peakIndex } = useMemo(() => {
    let max = 0n
    let idx = 0
    dayValues.forEach((val, i) => {
      if (val > max) { max = val; idx = i }
    })
    return { rawMax: max, peakIndex: idx }
  }, [dayValues])

  const ceiling = useMemo(() => niceCeilingBigInt(rawMax), [rawMax])
  const inspectedIndex = active ?? pinned
  const inspectedDay = inspectedIndex === null ? undefined : days[inspectedIndex]
  const pinnedDay = pinned === null ? undefined : days[pinned]

  const positionTooltip = useCallback((index: number): void => {
    const body = chartBodyRef.current
    const bar = buttons.current[index]
    if (!body || !bar) return
    const bodyRect = body.getBoundingClientRect()
    const barRect = bar.getBoundingClientRect()
    if (bodyRect.width <= 0) return
    const ttWidth = 216
    const gap = 12
    const center = barRect.left - bodyRect.left + barRect.width / 2
    let left = center + gap
    if (left + ttWidth > bodyRect.width - 12) {
      left = Math.max(12, center - ttWidth - gap)
    }
    setTooltipLeft(Math.round(left))
  }, [])

  const selectActive = (index: number): void => {
    setActive(index)
    positionTooltip(index)
  }

  const focusDay = (index: number): void => {
    const next = Math.max(0, Math.min(days.length - 1, index))
    selectActive(next)
    buttons.current[next]?.focus()
  }

  const keyboard = (event: KeyboardEvent, index: number): void => {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); focusDay(index + (event.key === 'ArrowLeft' ? -1 : 1)) }
    if (event.key === 'Home' || event.key === 'End') { event.preventDefault(); focusDay(event.key === 'Home' ? 0 : days.length - 1) }
    if (event.key === 'Escape' && (pinned !== null || active !== null)) { event.stopPropagation(); setPinned(null); setActive(null) }
  }

  const formatAxis = (val: bigint): string => mode === 'costMicroCents'
    ? historyMoney(String(val), locale)
    : historyNumber(String(val), locale, true)

  const dayLabels = useMemo(() => days.map(day =>
    `${day.day} · ${historyNumber(day.requests, locale)} ${t('analyticsRequests')} · ${historyNumber(day.tokens, locale)} ${t('analyticsTokens')} · ${historyMoney(day.costMicroCents, locale)}`,
  ), [days, locale, t])

  const xTicks = useMemo(() => {
    if (days.length === 0) return ['—']
    if (days.length === 1) return [dayText(days[0]!.day, locale)]
    const count = Math.min(days.length, days.length <= 7 ? days.length : 6)
    const dense = days.length > 7
    const labels: string[] = []
    for (let i = 0; i < count; i += 1) {
      const idx = Math.round((i * (days.length - 1)) / (count - 1))
      labels.push(dayAxisText(days[idx]!.day, dense, locale))
    }
    return labels
  }, [days, locale])

  const yTicks: bigint[] = ceiling > 0n
    ? [ceiling, (ceiling * 2n) / 3n, ceiling / 3n, 0n]
    : [0n, 0n, 0n, 0n]

  const peakMeta = rawMax > 0n && days[peakIndex]
    ? translateParam(t, 'analyticsPeak', { value: formatAxis(rawMax), day: dayText(days[peakIndex]!.day, locale) })
    : ''

  return <section className={css.trend}>
    <div className={css.sectionHead}>
      <div className={css.sectionTitleGroup}>
        <h2>{t('analyticsByDay')}</h2>
        {peakMeta ? <span className={css.sectionMeta}>{peakMeta}</span> : null}
      </div>
      <div className={css.segmented} role="group" aria-label={t('analyticsByDay')}>
        <button type="button" aria-pressed={mode === 'tokens'} onClick={() => { setMode('tokens') }}>{t('analyticsTokensMode')}</button>
        <button type="button" aria-pressed={mode === 'requests'} onClick={() => { setMode('requests') }}>{t('analyticsRequestsMode')}</button>
        <button type="button" aria-pressed={mode === 'costMicroCents'} onClick={() => { setMode('costMicroCents') }}>{t('analyticsSpendMode')}</button>
      </div>
    </div>

    <div className={css.chartSubbar}>
      <div className={css.legend} title={mode === 'tokens' ? t('analyticsLegendHint') : undefined}>
        {mode === 'tokens'
          ? PARTS.map(part => {
            const visible = !hiddenParts.has(part)
            return <button key={part} type="button" className={css.legendBtn} aria-pressed={visible}
              data-hidden={!visible ? 'true' : undefined}
              onClick={() => { togglePart(part) }}>
              <i data-part={part} />{t(LABELS[part])}
            </button>
          })
          : mode === 'requests'
            ? <span><i data-part="requests" />{t('analyticsRequests')}</span>
            : <span><i data-part="costMicroCents" />{t('analyticsSpend')}</span>}
      </div>

      <div className={css.chartSubbarRight}>
        {pinnedDay ? <div className={css.pinnedPill} role="status" aria-live="polite">
          <span>{t('analyticsPinned')} {dayText(pinnedDay.day, locale)}</span>
          <b className={css.pinnedVal}>
            {historyNumber(pinnedDay.requests, locale)} · {historyNumber(pinnedDay.tokens, locale, true)} · {historyMoney(pinnedDay.costMicroCents, locale)}
          </b>
          <button type="button" className={css.pinnedClear} aria-label={t('analyticsClearPin')} title={t('analyticsClearPin')}
            onClick={() => { setPinned(null); setActive(null) }}>
            <Icon name="close" />
          </button>
        </div> : null}

        {mode === 'tokens' ? <button type="button" className={css.quickFilterBtn}
          aria-pressed={onlyCacheReadHidden}
          title={t('analyticsExcludeCacheReadHint')}
          onClick={toggleExcludeCacheRead}>
          <Icon name="filter" />
          <span>{t('analyticsExcludeCacheRead')}</span>
        </button> : null}
      </div>
    </div>

    <div className={css.chartBody} ref={chartBodyRef}>
      <div className={css.chartScroll}>
        <div className={css.chart} style={{ minWidth: days.length > 45 ? `${days.length * 10}px` : '380px' }}>
          <div className={css.yAxis} aria-hidden="true">
            {yTicks.map((tick, index) => <span key={index}>
              {index === yTicks.length - 1 ? (mode === 'costMicroCents' ? historyMoney('0', locale) : '0') : formatAxis(tick)}
            </span>)}
          </div>
          <div className={css.plot} role="group" aria-label={t('analyticsChartHelp')}
            data-has-hover={inspectedIndex !== null ? 'true' : undefined}
            style={{ gridTemplateColumns: `repeat(${Math.max(1, days.length)}, minmax(3px, 1fr))` }}
            onPointerLeave={() => { setActive(null) }}>
            <div className={css.gridlines} aria-hidden="true"><i /><i /><i /><i /></div>
            {days.map((day, index) => {
              const value = dayValues[index] ?? 0n
              const valueStr = String(value)
              const heightPct = value === 0n || ceiling === 0n ? 0 : Math.min(100, Math.max(1.2, percentOf(valueStr, ceiling)))
              const isSelected = inspectedIndex === index
              const isPinned = pinned === index
              return <button type="button" key={day.day} ref={node => { buttons.current[index] = node }}
                className={css.dayBar} data-day={day.day}
                data-selected={isSelected || undefined}
                data-pinned={isPinned || undefined}
                aria-pressed={isPinned}
                tabIndex={index === (active ?? pinned ?? days.length - 1) ? 0 : -1}
                aria-label={dayLabels[index]}
                onPointerEnter={() => { selectActive(index) }}
                onFocus={() => { selectActive(index) }}
                onBlur={() => { setActive(null) }}
                onKeyDown={event => { keyboard(event, index) }}
                onClick={() => {
                  const nextPin = pinned === index ? null : index
                  setPinned(nextPin)
                  selectActive(index)
                }}>
                <span className={css.barStack} style={{ height: `${heightPct}%` }}>
                  {value > 0n
                    ? mode === 'requests' ? <i data-part="requests" style={{ flex: 1 }} />
                      : mode === 'costMicroCents' ? <i data-part="costMicroCents" style={{ flex: 1 }} />
                        : visibleParts.map(part => {
                          const partPct = percentOf(day[part], valueStr)
                          return partPct > 0 ? <i key={part} data-part={part} style={{ flex: partPct }} /> : null
                        })
                    : null}
                </span>
                {value === 0n ? <span className={css.zeroDot} aria-hidden="true" /> : null}
              </button>
            })}
          </div>
          <div className={css.xAxis} aria-hidden="true">
            {xTicks.map((label, index) => <span key={index}>{label}</span>)}
          </div>
        </div>
      </div>

      {/* Floating crosshair detail card when hovering/focusing a bar */}
      <div className={css.chartTooltip}
        role="status"
        aria-live={pinned === null ? 'off' : 'polite'}
        data-visible={active !== null && inspectedDay !== undefined ? 'true' : 'false'}
        style={{ insetInlineStart: `${tooltipLeft}px` }}>
        {inspectedDay ? <>
          <div className={css.ttHead}>
            <strong>{dayText(inspectedDay.day, locale)}</strong>
            <small>{pinned === inspectedIndex ? `${t('analyticsPinned')} · ` : ''}UTC</small>
          </div>
          <div className={css.ttRows}>
            <div className={css.ttRow}>
              <span>{t('analyticsRequests')}</span>
              <b>{historyNumber(inspectedDay.requests, locale)}</b>
            </div>
            <div className={css.ttRow}>
              <span>{t('analyticsSpend')}</span>
              <b>{historyMoney(inspectedDay.costMicroCents, locale)}</b>
            </div>
            <div className={css.ttSep} />
            {PARTS.map(part => <div key={part} className={css.ttRow} data-dimmed={mode === 'tokens' && hiddenParts.has(part) ? 'true' : undefined}>
              <span className={css.ttLabel}><i data-part={part} />{t(LABELS[part])}</span>
              <b>{historyNumber(inspectedDay[part], locale, true)}</b>
            </div>)}
            <div className={css.ttSep} />
            <div className={css.ttRow}>
              <span>{t('analyticsCacheHit')}</span>
              <b>{cacheHitRateOf(inspectedDay).toFixed(1)}%</b>
            </div>
          </div>
        </> : null}
      </div>
    </div>
  </section>
}

function compareModels(a: AnalyticsModelRow, b: AnalyticsModelRow, field: Exclude<SortField, 'share'>, asc = false): number {
  if (field === 'cacheHitRate') {
    const left = cacheHitRateOf(a), right = cacheHitRateOf(b)
    return (left === right ? a.model.localeCompare(b.model) || a.provider.localeCompare(b.provider) : left > right ? -1 : 1) * (asc ? -1 : 1)
  }
  const left = BigInt(a[field]), right = BigInt(b[field])
  return (left === right ? a.model.localeCompare(b.model) || a.provider.localeCompare(b.provider) : left > right ? -1 : 1) * (asc ? -1 : 1)
}

function Models({ rows, totals, t, locale }: { rows: AnalyticsModelRow[]; totals: AnalyticsTotals; t: AnalyticsTranslate; locale?: string }) {
  const [metric, setMetric] = useState<Metric>('tokens')
  const [sort, setSort] = useState<{ field: SortField; ascending: boolean }>({ field: 'tokens', ascending: false })
  const [fullColumns, setFullColumns] = useState(false)
  const [expandedKey, setExpandedKey] = useState<string | null>(null)
  const [focusedKey, setFocusedKey] = useState<string | null>(null)
  const [scrollEdge, setScrollEdge] = useState<{ left: boolean; right: boolean }>({ left: false, right: false })
  const tableScrollRef = useRef<HTMLDivElement | null>(null)

  const updateScrollEdges = useCallback((): void => {
    const el = tableScrollRef.current
    if (!el) return
    const left = el.scrollLeft > 1
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1
    setScrollEdge(previous => previous.left === left && previous.right === right ? previous : { left, right })
  }, [])

  useEffect(() => {
    updateScrollEdges()
    const el = tableScrollRef.current
    if (!el) return
    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(updateScrollEdges)
      observer.observe(el)
      return () => { observer.disconnect() }
    }
    window.addEventListener('resize', updateScrollEdges)
    return () => { window.removeEventListener('resize', updateScrollEdges) }
  }, [updateScrollEdges, rows.length, fullColumns])

  const ranked = useMemo(() => [...rows].sort((a, b) => compareModels(a, b, metric)), [rows, metric])
  const colorMap = useMemo(() => {
    const map = new Map<string, string>()
    ranked.forEach((row, index) => {
      map.set(JSON.stringify([row.provider, row.model]), MODEL_COLOR_VARS[index % MODEL_COLOR_VARS.length]!)
    })
    return map
  }, [ranked])

  const sortedRows = useMemo(() => {
    const effectiveField: Exclude<SortField, 'share'> = sort.field === 'share' ? metric : sort.field
    if (effectiveField === metric && !sort.ascending) return ranked
    return [...rows].sort((a, b) => compareModels(a, b, effectiveField, sort.ascending))
  }, [rows, sort.field, sort.ascending, metric, ranked])

  const METRIC_LABELS = {
    tokens: 'analyticsTokens',
    requests: 'analyticsRequests',
    costMicroCents: 'analyticsSpend',
  } as const satisfies Record<Metric, keyof typeof en>

  const toggleSort = (field: SortField): void => {
    setSort(previous => ({ field, ascending: previous.field === field ? !previous.ascending : false }))
  }

  const toggleExpanded = (rowKey: string): void => {
    setExpandedKey(current => current === rowKey ? null : rowKey)
  }

  const sortIndicator = (field: SortField): string => (sort.field === field ? (sort.ascending ? ' ↑' : ' ↓') : '')
  const ariaSort = (field: SortField): 'ascending' | 'descending' | 'none' => (
    sort.field === field ? (sort.ascending ? 'ascending' : 'descending') : 'none'
  )

  const colSpan = fullColumns ? 10 : 6
  const topChips = ranked.slice(0, 5)

  return <section className={css.models} aria-label={t('analyticsByModel')}>
    <div className={css.sectionHead}>
      <div className={css.sectionTitleGroup}>
        <h2>{t('analyticsByModel')}</h2>
        <span className={css.sectionMeta}>{rows.length} {t('analyticsModels')} · {t('analyticsClickRowHint')}</span>
      </div>
      <div className={css.sectionActions}>
        <div className={css.segmented} role="group" aria-label={t('analyticsByModel')}>
          {(['tokens', 'requests', 'costMicroCents'] as const).map(value => (
            <button type="button" key={value} aria-pressed={metric === value} onClick={() => {
              setMetric(value)
              setSort({ field: value, ascending: false })
            }}>{t(METRIC_LABELS[value])}</button>
          ))}
        </div>
        <button type="button" className={css.densityButton} aria-pressed={fullColumns} onClick={() => { setFullColumns(value => !value) }}>
          {fullColumns ? t('analyticsCompactFields') : t('analyticsAllFields')}
        </button>
      </div>
    </div>

    {/* Compact Proportional Share Strip (replaces redundant separate ranking card) */}
    <div className={css.distStrip}>
      <div className={css.distBar} data-has-focus={focusedKey !== null ? 'true' : undefined}
        onPointerLeave={() => { setFocusedKey(null) }}>
        {ranked.map(row => {
          const rowKey = JSON.stringify([row.provider, row.model])
          const pct = percentOf(row[metric], totals[metric])
          if (pct <= 0) return null
          const color = colorMap.get(rowKey)!
          return <button type="button" key={rowKey} className={css.distSeg}
            data-focused={focusedKey === rowKey ? 'true' : undefined}
            aria-pressed={expandedKey === rowKey}
            aria-label={`${row.model} ${formatShare(pct)}`}
            title={`${row.model} (${row.provider}): ${formatShare(pct)}`}
            style={{ flex: `${Math.max(0.6, pct)} 0 0`, background: color }}
            onPointerEnter={() => { setFocusedKey(rowKey) }}
            onClick={() => { toggleExpanded(rowKey) }} />
        })}
      </div>
      <div className={css.distSummary} onPointerLeave={() => { setFocusedKey(null) }}>
        {topChips.map(row => {
          const rowKey = JSON.stringify([row.provider, row.model])
          const pct = percentOf(row[metric], totals[metric])
          const color = colorMap.get(rowKey)!
          return <button type="button" key={rowKey} className={css.distChip}
            data-focused={focusedKey === rowKey ? 'true' : undefined}
            aria-pressed={expandedKey === rowKey}
            onPointerEnter={() => { setFocusedKey(rowKey) }}
            onClick={() => { toggleExpanded(rowKey) }}>
            <i style={{ background: color }} />
            <span>{row.model}</span>
            <small>{formatShare(pct)}</small>
          </button>
        })}
      </div>
    </div>

    {/* Unified Sortable Model Table */}
    <div className={css.tableWrap} data-scroll-left={scrollEdge.left ? 'true' : undefined} data-scroll-right={scrollEdge.right ? 'true' : undefined}>
      <div ref={tableScrollRef} className={css.tableScroll} tabIndex={0} role="region" aria-label={t('analyticsDetails')} onScroll={updateScrollEdges}>
        <table className={css.modelTable} data-dense={fullColumns ? 'full' : 'compact'}>
          <caption className={css.srOnly}>{t('analyticsDetails')}</caption>
          <thead>
            <tr>
              <th scope="col" className={css.stickyCol}>{t('analyticsModel')}</th>
              {!fullColumns ? <th scope="col" aria-sort={ariaSort('share')}>
                <button type="button" onClick={() => { toggleSort('share') }}>{t('analyticsModelShare')}{sortIndicator('share')}</button>
              </th> : null}
              <th scope="col" aria-sort={ariaSort('requests')}>
                <button type="button" onClick={() => { toggleSort('requests') }}>{t('analyticsRequests')}{sortIndicator('requests')}</button>
              </th>
              <th scope="col" aria-sort={ariaSort('tokens')}>
                <button type="button" onClick={() => { toggleSort('tokens') }}>{t('analyticsTotalTokens')}{sortIndicator('tokens')}</button>
              </th>
              {fullColumns ? <>
                <th scope="col" aria-sort={ariaSort('inputTokens')}>
                  <button type="button" onClick={() => { toggleSort('inputTokens') }}>{t('analyticsInput')}{sortIndicator('inputTokens')}</button>
                </th>
                <th scope="col" aria-sort={ariaSort('outputTokens')}>
                  <button type="button" onClick={() => { toggleSort('outputTokens') }}>{t('analyticsOutput')}{sortIndicator('outputTokens')}</button>
                </th>
                <th scope="col" aria-sort={ariaSort('cacheReadTokens')}>
                  <button type="button" onClick={() => { toggleSort('cacheReadTokens') }}>{t('analyticsCacheRead')}{sortIndicator('cacheReadTokens')}</button>
                </th>
                <th scope="col" aria-sort={ariaSort('cacheWriteTokens')}>
                  <button type="button" onClick={() => { toggleSort('cacheWriteTokens') }}>{t('analyticsCacheWrite')}{sortIndicator('cacheWriteTokens')}</button>
                </th>
              </> : null}
              <th scope="col" aria-sort={ariaSort('cacheHitRate')}>
                <button type="button" onClick={() => { toggleSort('cacheHitRate') }}>{t('analyticsCacheHit')}{sortIndicator('cacheHitRate')}</button>
              </th>
              <th scope="col" aria-sort={ariaSort('costMicroCents')}>
                <button type="button" onClick={() => { toggleSort('costMicroCents') }}>{t('analyticsSpend')}{sortIndicator('costMicroCents')}</button>
              </th>
              {fullColumns ? <th scope="col" aria-sort={ariaSort('share')}>
                <button type="button" onClick={() => { toggleSort('share') }}>{t('analyticsModelShare')}{sortIndicator('share')}</button>
              </th> : null}
            </tr>
          </thead>
          <tbody onPointerLeave={() => { setFocusedKey(null) }}>
            {sortedRows.map(row => {
              const rowKey = JSON.stringify([row.provider, row.model])
              const pct = percentOf(row[metric], totals[metric])
              const color = colorMap.get(rowKey)!
              const isExpanded = expandedKey === rowKey
              const isFocused = focusedKey === rowKey
              const reqs = BigInt(row.requests)
              const avgTokens = reqs > 0n ? BigInt(row.tokens) / reqs : 0n
              const swatchStyle = { '--go-swatch': color } as CSSProperties

              return <Fragment key={rowKey}>
                <tr className={css.modelRow}
                  data-highlighted={isExpanded ? 'true' : undefined}
                  data-focused={isFocused ? 'true' : undefined}
                  tabIndex={0}
                  aria-expanded={isExpanded}
                  onPointerEnter={() => { setFocusedKey(rowKey) }}
                  onClick={() => { toggleExpanded(rowKey) }}
                  onKeyDown={event => {
                    if (event.key !== 'Enter' && event.key !== ' ') return
                    event.preventDefault()
                    toggleExpanded(rowKey)
                  }}>
                  <th scope="row" className={css.stickyCol}>
                    <div className={css.modelCell} style={swatchStyle}>
                      <span className={css.rowChevron} aria-hidden="true"><Icon name="chevronRight" /></span>
                      <span className={css.modelSwatch} aria-hidden="true" />
                      <div className={css.modelIdentity}>
                        <strong>{row.model}</strong>
                        <small>{row.provider}</small>
                      </div>
                    </div>
                  </th>
                  {!fullColumns ? <td>
                    <span className={css.shareCell}>
                      <span className={css.rankTrack} aria-hidden="true">
                        <i style={{ width: `${Math.max(pct > 0 ? 2 : 0, Math.min(100, pct))}%`, background: color }} />
                      </span>
                      <span className={css.sharePct}>{formatShare(pct)}</span>
                    </span>
                  </td> : null}
                  <td className={metric === 'requests' ? css.cellPrimary : undefined} title={historyNumber(row.requests, locale)}>
                    {historyNumber(row.requests, locale)}
                  </td>
                  <td className={metric === 'tokens' ? css.cellPrimary : undefined} title={historyNumber(row.tokens, locale)}>
                    {historyNumber(row.tokens, locale, true)}
                  </td>
                  {fullColumns ? <>
                    <td title={historyNumber(row.inputTokens, locale)}>{historyNumber(row.inputTokens, locale, true)}</td>
                    <td title={historyNumber(row.outputTokens, locale)}>{historyNumber(row.outputTokens, locale, true)}</td>
                    <td title={historyNumber(row.cacheReadTokens, locale)}>{historyNumber(row.cacheReadTokens, locale, true)}</td>
                    <td title={historyNumber(row.cacheWriteTokens, locale)}>{historyNumber(row.cacheWriteTokens, locale, true)}</td>
                  </> : null}
                  <td>{cacheHitRateOf(row).toFixed(1)}%</td>
                  <td className={metric === 'costMicroCents' ? css.cellPrimary : undefined}>{historyMoney(row.costMicroCents, locale)}</td>
                  {fullColumns ? <td><span className={css.sharePct}>{formatShare(pct)}</span></td> : null}
                </tr>

                {isExpanded ? <tr className={css.drawerRow}>
                  <td colSpan={colSpan}>
                    <div className={css.drawerInner}>
                      {PARTS.map(part => <div key={part} className={css.drawerStat}>
                        <span className={css.drawerLabel}><i data-part={part} />{t(LABELS[part])}</span>
                        <b title={historyNumber(row[part], locale)}>{historyNumber(row[part], locale, true)}</b>
                      </div>)}
                      <div className={css.drawerStat}>
                        <span className={css.drawerLabel}>{t('analyticsAvgPerReq')}</span>
                        <b>{historyNumber(String(avgTokens), locale, true)}</b>
                      </div>
                    </div>
                  </td>
                </tr> : null}
              </Fragment>
            })}
          </tbody>
        </table>
      </div>
    </div>
  </section>
}
