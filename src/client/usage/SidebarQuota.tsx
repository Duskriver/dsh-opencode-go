import css from './UsagePill.module.css'
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { KeyboardEvent, RefObject } from 'react'
import { createPortal } from 'react-dom'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import {
  accountsOf,
  accountRefOf,
  DEFAULT_OPENCODE_GO_THEME,
  DEFAULT_SHOW_SIDEBAR_QUOTA,
  resolveSidebarQuotaStyle,
  USAGE_WINDOWS,
  type AnalyticsRange,
  type AnalyticsReport,
  type GoAccount,
  type GoSessionAccount,
  type GoUsage,
  type OpencodeGoTheme,
  type SidebarQuotaStyle,
} from '../../shared/contracts.ts'
import { useAccountHistory, utcToday } from './use-account-history.ts'
import { AnalyticsDialog, dayText, historyMoney, historyNumber, useAnalyticsReady } from './AnalyticsDialog.tsx'
import { formatDateTime, themeStyle, useGoThemeTokens, type GoThemeTokens } from '../presentation.ts'
import {
  fitsFloatingChrome,
  isSidebarQuotaFloating,
  SIDEBAR_QUOTA_VIEWPORT_MARGIN,
  sidebarQuotaTopMargin,
  sidebarQuotaViewport,
} from './sidebar-quota-placement.ts'
import {
  SidebarCollapseToggle,
  SidebarFloatingFrame,
  SidebarPlacementTitle,
  SidebarPlacementToggle,
  type SidebarPlacementChrome,
} from './SidebarFloatingFrame.tsx'
import {
  ChartIcon,
  ChevronDown,
  ChevronRight,
  clampPercent,
  formatTranslated,
  RefreshIcon,
  resetCountdown,
  ReturnIcon,
  Tick,
  usageLevel,
  useCredentialRevision,
  useQuotaPolling,
  useSettingsSnapshot,
  useSidebarCredentials,
  windowTone,
  worstTone,
  type QuotaSurfaceSharedProps,
} from './usage-shared.tsx'

export type SidebarQuotaProps = QuotaSurfaceSharedProps & {
  wide: boolean
  activeConversation?: SnapshotStore<{ id: string; account?: GoSessionAccount } | undefined>
  surface?: 'docked' | 'overlay'
}

export type SidebarQuotaOverlayProps = Omit<SidebarQuotaProps, 'wide' | 'surface'>

type SidebarVariant = 'sidebar' | 'sidebar-icon'

const noConversation = () => undefined
const noSubscription = () => () => {}

function usePlacementFocusHandoff(
  focusToken: number,
  active: boolean,
  targetRef: RefObject<HTMLElement>,
): void {
  const lastToken = useRef(focusToken)
  useLayoutEffect(() => {
    if (focusToken === lastToken.current) return
    lastToken.current = focusToken
    if (!active) return
    const target = targetRef.current
    if (target === null) return
    const timer = setTimeout(() => {
      if (target.isConnected) target.focus()
    }, 0)
    return () => { clearTimeout(timer) }
  }, [focusToken, active, targetRef])
}

function dragSurfaceProps(chrome: SidebarPlacementChrome | undefined, t: QuotaSurfaceSharedProps['t']) {
  if (chrome === undefined || !chrome.floating) return {}
  return {
    ...chrome.dragHandlers,
    'data-draggable': '',
    'data-dragging': chrome.dragging ? '' : undefined,
    tabIndex: 0,
    title: t('sidebarQuotaDragHandle'),
  }
}

type SidebarPage = 'quota' | 'trend'
type TrendMetric = 'tokens' | 'requests' | 'costMicroCents'

const QUOTA_FORECAST_STORAGE_KEY = 'dsh-opencode-go:quota-period:v2'

interface ForecastBaseline {
  account: string
  reset: string
  start?: string
}

interface MonthlyForecast {
  percent: number
  resetsAt: string
  projected?: number
  pace?: number
  daysToLimit?: number
}

function readForecastBaselines(): Record<string, ForecastBaseline> {
  try {
    if (typeof localStorage === 'undefined') return {}
    const parsed = JSON.parse(localStorage.getItem(QUOTA_FORECAST_STORAGE_KEY) ?? '{}') as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const result: Record<string, ForecastBaseline> = Object.create(null)
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue
      const row = value as Record<string, unknown>
      if (typeof row.reset !== 'string' || !Number.isFinite(Date.parse(row.reset))) continue
      if (row.start !== undefined && (typeof row.start !== 'string' || !Number.isFinite(Date.parse(row.start)))) continue
      if (typeof row.account !== 'string') continue
      result[key] = { account: row.account, reset: row.reset, ...(row.start === undefined ? {} : { start: row.start }) }
    }
    return result
  } catch { return {} }
}

const forecastSources = new Map<string, string>()

export function forgetQuotaPeriod(ref: string): void {
  const saved = readForecastBaselines()
  forecastSources.delete(ref)
  if (!Object.hasOwn(saved, ref)) return
  delete saved[ref]
  try { localStorage.setItem(QUOTA_FORECAST_STORAGE_KEY, JSON.stringify(saved)) } catch {}
}

const dayMs = 86_400_000

export function nextPeriod(previous: ForecastBaseline | undefined, account: string, reset: string, now: number): ForecastBaseline {
  const end = Date.parse(reset)
  if (!previous || previous.account !== account) return { account, reset }
  const start = Date.parse(previous.reset)
  if (end === start) return previous
  // A new reset date before the old boundary is a correction, not a renewal.
  const days = (end - start) / dayMs
  return start <= now && now < end && days >= 27 && days <= 32
    ? { account, reset, start: previous.reset } : { account, reset }
}

function useMonthlyForecast(usage: GoUsage | undefined, ref: string, account: string): MonthlyForecast | undefined {
  const [baseline, setBaseline] = useState<ForecastBaseline>()
  const reset = usage?.monthly.resetsAt
  const source = usage?.source
  useEffect(() => {
    if (!reset || !Number.isFinite(Date.parse(reset))) return
    const saved = readForecastBaselines()
    // source is an opaque, per-host UUID. Never persist keys or proxy URLs.
    const known = forecastSources.get(ref)
    const previous = known && known !== source ? undefined : saved[ref]
    if (source) forecastSources.set(ref, source)
    const next = nextPeriod(previous, account, reset, Date.now())
    setBaseline(next)
    if (saved[ref] !== next) {
      saved[ref] = next
      try { localStorage.setItem(QUOTA_FORECAST_STORAGE_KEY, JSON.stringify(saved)) } catch {}
    }
  }, [account, ref, reset, source])
  if (usage === undefined) return undefined
  const monthly = usage.monthly
  const end = Date.parse(monthly.resetsAt)
  const start = baseline?.account === account && Date.parse(baseline.reset) === end && baseline.start
    ? Date.parse(baseline.start) : NaN
  const now = Date.now()
  const elapsed = now - start
  const total = end - start
  if (!Number.isFinite(elapsed) || !Number.isFinite(total) || total < 27 * dayMs || total > 32 * dayMs || elapsed < dayMs
    || now >= end || monthly.percent <= 0) {
    return { percent: monthly.percent, resetsAt: monthly.resetsAt }
  }
  const elapsedDays = elapsed / dayMs
  const totalDays = total / dayMs
  const pace = monthly.percent / elapsedDays
  const projected = pace * totalDays
  const daysToLimit = projected > 100 ? Math.max(0, (100 - monthly.percent) / pace) : undefined
  return {
    percent: monthly.percent,
    resetsAt: monthly.resetsAt,
    projected,
    pace,
    ...(daysToLimit === undefined ? {} : { daysToLimit }),
  }
}

function QuotaIcon() {
  return <svg className={css.icon} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"
    strokeLinecap="round" aria-hidden="true"><path d="M3 13V8m5 5V3m5 10V6" /></svg>
}

function TrendIcon() {
  return <svg className={css.icon} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2.5 12.5 6 8l3 2.5L13.5 4" /><path d="M10.5 4h3v3" /></svg>
}

function ForecastSpark({ state, percent, projected }: {
  state: 'ok' | 'risk' | 'limited' | 'pending'
  percent: number
  projected?: number
}) {
  const clampedNow = clampPercent(percent)
  const capY = state === 'risk' || state === 'limited' ? 9 : 6
  const baseY = 25
  const spanY = baseY - capY
  const midX = 32
  const currentY = Math.max(3, baseY - (clampedNow / 100) * spanY)
  const midY = (baseY + currentY) / 2
  const endY = projected === undefined
    ? Math.max(capY + 4, currentY - 3)
    : Math.max(2, Math.min(baseY - 1, baseY - (Math.min(135, Math.max(0, projected)) / 100) * spanY))
  const toneClass = state === 'limited' ? css.sidebarForecastSparkLimited
    : state === 'risk' ? css.sidebarForecastSparkRisk
      : state === 'pending' ? css.sidebarForecastSparkPending : css.sidebarForecastSparkOk
  return <svg className={`${css.sidebarForecastSpark} ${toneClass}`} viewBox="0 0 64 28" fill="none" aria-hidden="true">
    <line className={css.sidebarForecastCap} x1="0" y1={capY} x2="64" y2={capY} strokeDasharray="2 2" strokeWidth="1" />
    <path className={css.sidebarForecastActual} d={`M2 ${baseY} L17 ${midY.toFixed(1)} L${midX} ${currentY.toFixed(1)}`}
      strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    <path className={css.sidebarForecastProjected} d={`M${midX} ${currentY.toFixed(1)} L61 ${endY.toFixed(1)}`}
      strokeWidth="1.4" strokeDasharray="2.5 2.5" strokeLinecap="round" />
    <circle className={css.sidebarForecastDot} cx={midX} cy={currentY.toFixed(1)} r="2.3" />
  </svg>
}

function moveSidebarTab(event: KeyboardEvent<HTMLSpanElement>): void {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
  const tabs = event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')
  const index = event.key === 'Home' ? 0 : event.key === 'End' ? 1 : tabs[0]?.getAttribute('aria-selected') === 'true' ? 1 : 0
  event.preventDefault()
  event.stopPropagation()
  tabs[index]?.focus()
  tabs[index]?.click()
}

function SidebarPageTabs({ page, onChange, t, bottom = false }: {
  page: SidebarPage
  onChange: (page: SidebarPage) => void
  t: QuotaSurfaceSharedProps['t']
  bottom?: boolean
}) {
  return <span className={bottom ? css.sidebarBottomNav : css.sidebarTabs} role="tablist" onKeyDown={moveSidebarTab}
    aria-label={t('sidebarQuotaQuickNav')}>
    <button type="button" role="tab" aria-selected={page === 'quota'} tabIndex={page === 'quota' ? 0 : -1}
      onClick={() => { onChange('quota') }}>
      <QuotaIcon /><span>{t('sidebarQuotaTabQuota')}</span>
    </button>
    <button type="button" role="tab" aria-selected={page === 'trend'} tabIndex={page === 'trend' ? 0 : -1}
      onClick={() => { onChange('trend') }}>
      <TrendIcon /><span>{t('sidebarQuotaTabTrend')}</span>
    </button>
  </span>
}

function SidebarQuickTabs({ page, onChange, t }: {
  page: SidebarPage
  onChange: (page: SidebarPage) => void
  t: QuotaSurfaceSharedProps['t']
}) {
  return <span className={css.sidebarQuickTabs} role="tablist" onKeyDown={moveSidebarTab} aria-label={t('sidebarQuotaQuickNav')}>
    <button type="button" role="tab" aria-selected={page === 'quota'} tabIndex={page === 'quota' ? 0 : -1}
      aria-label={t('sidebarQuotaTabQuota')} title={t('sidebarQuotaTabQuota')} onClick={() => { onChange('quota') }}>
      <QuotaIcon />
    </button>
    <button type="button" role="tab" aria-selected={page === 'trend'} tabIndex={page === 'trend' ? 0 : -1}
      aria-label={t('sidebarQuotaTabTrend')} title={t('sidebarQuotaTabTrend')} onClick={() => { onChange('trend') }}>
      <TrendIcon />
    </button>
  </span>
}

function ForecastPanel({ forecast, t, compact = false }: {
  forecast: MonthlyForecast | undefined
  t: QuotaSurfaceSharedProps['t']
  compact?: boolean
}) {
  if (forecast === undefined) return null
  const reset = resetCountdown(forecast.resetsAt, t, true)
  const reached = forecast.percent >= 100
  const risk = reached || forecast.daysToLimit !== undefined
  const state: 'ok' | 'risk' | 'limited' | 'pending' = reached ? 'limited'
    : risk ? 'risk' : forecast.projected === undefined ? 'pending' : 'ok'
  return <span className={[css.sidebarForecast, compact ? css.sidebarForecastCompact : undefined].filter(Boolean).join(' ')}
    data-state={state} data-risk={risk ? '' : undefined}>
    <span className={css.sidebarForecastCopy}>
      <span className={css.sidebarForecastTop}>
        <span className={css.sidebarForecastTitle}>{t('sidebarQuotaForecastTitle')}</span>
        {reached ? <strong>{t('usageLimited')}</strong>
          : forecast.projected === undefined ? <strong>{t('sidebarQuotaForecastPending')}</strong>
            : <strong>{Math.round(forecast.projected)}%</strong>}
      </span>
      <small>{reached ? reset
        : forecast.projected === undefined
          ? formatTranslated(t, 'sidebarQuotaForecastPendingHint', { percent: forecast.percent, reset })
          : risk
            ? formatTranslated(t, 'sidebarQuotaForecastHit', { days: Math.max(1, Math.ceil(forecast.daysToLimit!)) })
            : formatTranslated(t, 'sidebarQuotaForecastWithin', {
              pace: (forecast.pace ?? 0).toFixed(1), total: Math.round(forecast.projected),
            })}</small>
    </span>
    <ForecastSpark state={state} percent={forecast.percent} projected={forecast.projected} />
  </span>
}

function sidebarTrendValues(report: AnalyticsReport, metric: TrendMetric): bigint[] {
  return report.byDay.map(day => metric === 'costMicroCents' ? BigInt(day.costMicroCents)
    : metric === 'tokens' ? BigInt(day.tokens) : BigInt(day.requests))
}

function trendRatio(value: bigint, maximum: bigint): number {
  if (maximum <= 0n) return 0
  return Number(value * 10_000n / maximum) / 100
}

function trendText(value: bigint, metric: TrendMetric, locale?: string): string {
  return metric === 'costMicroCents' ? historyMoney(String(value), locale) : historyNumber(String(value), locale, true)
}

function SidebarTrendChart({ report, metric, style, locale, activeIndex, onActiveIndex }: {
  report: AnalyticsReport
  metric: TrendMetric
  style: SidebarQuotaStyle
  locale?: string
  activeIndex: number | null
  onActiveIndex: (index: number | null) => void
}) {
  const gradId = useId()
  const values = sidebarTrendValues(report, metric)
  const maximum = values.reduce((max, value) => value > max ? value : max, 0n)
  if (style === 'segmented') {
    return <span className={css.sidebarTrendBars} role="img" aria-label={trendText(values.at(-1) ?? 0n, metric, locale)}
      onPointerLeave={() => { onActiveIndex(null) }}>
      {values.map((value, index) => {
        const label = `${dayText(report.byDay[index]!.day, locale)} · ${trendText(value, metric, locale)}`
        return <button key={report.byDay[index]!.day} type="button" className={css.sidebarTrendBar}
          title={label} aria-label={label}
          data-latest={index === values.length - 1 ? '' : undefined}
          data-active={activeIndex === index ? '' : undefined}
          onPointerEnter={() => { onActiveIndex(index) }}
          onFocus={() => { onActiveIndex(index) }}
          onBlur={() => { onActiveIndex(null) }}>
          {value === 0n
            ? <em className={css.sidebarTrendZero} aria-hidden="true" />
            : <i style={{ height: `${Math.max(4, trendRatio(value, maximum))}%` }} />}
        </button>
      })}
    </span>
  }
  const points = values.map((value, index) => {
    const x = values.length <= 1 ? 50 : 3 + index * 94 / (values.length - 1)
    const y = 36 - trendRatio(value, maximum) * 30 / 100
    return [x, y] as const
  })
  const line = points.map(([x, y], index) => `${index === 0 ? 'M' : 'L'}${x.toFixed(2)} ${y.toFixed(2)}`).join(' ')
  const focusedPoint = points.length > 0
    ? points[activeIndex !== null && activeIndex < points.length ? activeIndex : points.length - 1]!
    : undefined
  return <span className={css.sidebarTrendPlot} role="img" aria-label={trendText(values.at(-1) ?? 0n, metric, locale)}
    onPointerLeave={() => { onActiveIndex(null) }}>
    <svg viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true">
      {style === 'gauge' ? <>
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--go-accent)" stopOpacity="0.24" />
            <stop offset="100%" stopColor="var(--go-accent)" stopOpacity="0.01" />
          </linearGradient>
        </defs>
        <path className={css.sidebarTrendArea} d={`${line} L97 38 L3 38 Z`} fill={`url(#${gradId})`} />
      </> : null}
      <path className={css.sidebarTrendLine} d={line} />
    </svg>
    {focusedPoint !== undefined
      ? <span className={css.sidebarTrendDot}
        style={{ left: `${focusedPoint[0].toFixed(2)}%`, top: `${(focusedPoint[1] / 40 * 100).toFixed(2)}%` }}
        aria-hidden="true" />
      : null}
    <span className={css.sidebarTrendHits}>
      {values.map((value, index) => {
        const label = `${dayText(report.byDay[index]!.day, locale)} · ${trendText(value, metric, locale)}`
        return <button key={report.byDay[index]!.day} type="button" title={label} aria-label={label}
          onPointerEnter={() => { onActiveIndex(index) }}
          onFocus={() => { onActiveIndex(index) }}
          onBlur={() => { onActiveIndex(null) }} />
      })}
    </span>
  </span>
}

function SidebarTrend({ report, failure, loading, range, metric, onRange, onMetric, onRetry, style, t, locale }: {
  report: AnalyticsReport | null
  failure: unknown
  loading: boolean
  range: AnalyticsRange
  metric: TrendMetric
  onRange: (range: AnalyticsRange) => void
  onMetric: (metric: TrendMetric) => void
  onRetry: () => void
  style: SidebarQuotaStyle
  t: QuotaSurfaceSharedProps['t']
  locale?: string
}) {
  const [activeIndex, setActiveIndex] = useState<number | null>(null)
  useEffect(() => { setActiveIndex(null) }, [report, range, metric])
  const values = report ? sidebarTrendValues(report, metric) : []
  const today = report?.byDay.find(row => row.day === utcToday())
  const last = today ? BigInt(today[metric]) : undefined
  const average = values.length === 0 ? 0n : values.reduce((sum, value) => sum + value, 0n) / BigInt(values.length)
  const inspected = activeIndex !== null && report && report.byDay[activeIndex] !== undefined
    ? { day: dayText(report.byDay[activeIndex]!.day, locale), value: trendText(values[activeIndex]!, metric, locale) }
    : undefined
  return <span className={css.sidebarTrend}>
    <span className={css.sidebarTrendHead}>
      <strong>{t('sidebarQuotaTabTrend')} <small>{t('sidebarQuotaTrendUtc')}</small></strong>
      <span className={css.sidebarTrendRanges} role="group" aria-label={t('sidebarQuotaTabTrend')}>
        <button type="button" aria-pressed={range === '7d'} onClick={() => { onRange('7d') }}>{t('sidebarQuotaTrendRange7d')}</button>
        <button type="button" aria-pressed={range === '30d'} onClick={() => { onRange('30d') }}>{t('sidebarQuotaTrendRange30d')}</button>
      </span>
    </span>
    <span className={css.sidebarTrendMetrics} role="group" aria-label={t('sidebarQuotaTabTrend')}>
      {(['tokens', 'requests', 'costMicroCents'] as const).map(value => <button key={value} type="button"
        aria-pressed={metric === value} onClick={() => { onMetric(value) }}>
        <span>{t(value === 'tokens' ? 'sidebarQuotaTrendMetricTokens'
          : value === 'requests' ? 'sidebarQuotaTrendMetricRequests' : 'sidebarQuotaTrendMetricSpend')}</span>
        <strong>{today ? trendText(BigInt(today[value]), value, locale) : '—'}</strong>
      </button>)}
    </span>
    {failure ? <span className={css.sidebarTrendState} role="alert">
      <span>{t('sidebarQuotaTrendUnavailable')}</span>
      <button type="button" onClick={onRetry}>{t('sidebarQuotaTrendRetry')}</button>
    </span> : loading && !report ? <span className={css.sidebarTrendState} role="status">{t('sidebarQuotaTrendLoading')}</span>
      : report && values.every(value => value === 0n)
        ? <span className={css.sidebarTrendState}>{t('sidebarQuotaTrendEmpty')}</span>
        : report ? <>
          <span className={css.sidebarTrendFoot}>
            <span>{inspected
              ? <>{inspected.day} · <strong>{inspected.value}</strong></>
              : <>{t('sidebarQuotaTrendToday')} <strong>{last === undefined ? '—' : trendText(last, metric, locale)}</strong></>}</span>
            <span>{t('sidebarQuotaTrendAverage')} {trendText(average, metric, locale)}</span>
          </span>
          <SidebarTrendChart report={report} metric={metric} style={style} locale={locale}
            activeIndex={activeIndex} onActiveIndex={setActiveIndex} />
          <span className={css.sidebarTrendAxis}>
            <span>{dayText(report.byDay[0]!.day, locale)}</span>
            <span>{report.byDay.length > 2 ? dayText(report.byDay[Math.floor(report.byDay.length / 2)]!.day, locale) : ''}</span>
            <span>{dayText(report.byDay.at(-1)!.day, locale)}</span>
          </span>
        </> : <span className={css.sidebarTrendState}>{t('sidebarQuotaTrendUnavailable')}</span>}
  </span>
}

function SidebarSetup({
  state, variant, t, appearanceTheme, openSettings, retry, navigationFailed, openPending, chrome, iconRef, rootRef,
}: {
  state: 'loading' | 'unconfigured' | 'failed'
  variant: SidebarVariant
  t: QuotaSurfaceSharedProps['t']
  appearanceTheme: OpencodeGoTheme
  openSettings?: () => void
  retry: () => void
  navigationFailed: boolean
  openPending: boolean
  chrome?: SidebarPlacementChrome
  iconRef: RefObject<HTMLButtonElement>
  rootRef: RefObject<HTMLSpanElement>
}) {
  const tokens = useGoThemeTokens(appearanceTheme)
  if (variant === 'sidebar-icon') {
    if (state === 'loading') {
      return <span ref={rootRef} className={css.root} style={themeStyle(tokens)}>
        <span className={[css.sidebarIcon, css.sidebarIconIdle].join(' ')} role="img"
          aria-label={t('sidebarCredentialChecking')} aria-busy="true"><ChartIcon /></span>
      </span>
    }
    const label = state === 'failed' ? t('sidebarCredentialRetry')
      : navigationFailed ? t('settingsNavigationUnavailable') : t('sidebarQuotaConfigure')
    return <span ref={rootRef} className={css.root} style={themeStyle(tokens)}>
      <button ref={iconRef} type="button" className={css.sidebarIcon} aria-label={label} title={label}
        disabled={openPending} onClick={state === 'failed' ? retry : openSettings}>
        {state === 'failed' ? <RefreshIcon /> : <ChartIcon />}
      </button>
    </span>
  }
  if (chrome?.floating && chrome.collapsed) {
    return <span ref={rootRef} className={[css.root, css.sidebarRoot].join(' ')} data-wide="true" style={themeStyle(tokens)}>
      <div className={css.sidebarCompactPill} role="group" aria-label={t('usageTitle')} aria-busy={state === 'loading'}
        {...dragSurfaceProps(chrome, t)}>
        <span className={css.pillStatus} data-warning="" aria-hidden="true" />
        <strong className={css.sidebarCompactTitle}>OpenCode Go</strong>
        {state === 'loading' ? <span className={css.sidebarCompactMuted} role="status">{t('sidebarCredentialChecking')}</span> : null}
        {state === 'unconfigured' ? <button type="button" className={css.sidebarCompactAction} disabled={openPending}
          onClick={openSettings}>{t(openPending ? 'sidebarQuotaOpeningSettings' : 'sidebarQuotaConfigure')}</button> : null}
        {state === 'failed' ? <button type="button" className={css.sidebarCompactAction}
          onClick={retry}>{t('sidebarCredentialRetry')}</button> : null}
        <span className={css.sidebarCompactActions}>
          <SidebarCollapseToggle chrome={chrome} t={t} />
          <SidebarPlacementToggle chrome={chrome} t={t} />
        </span>
      </div>
    </span>
  }
  return <span ref={rootRef} className={[css.root, css.sidebarRoot].filter(Boolean).join(' ')} data-wide="true" style={themeStyle(tokens)}>
    <div className={css.sidebarCard} data-floating={chrome?.floating ? '' : undefined}
      role="group" aria-label={t('usageTitle')} aria-busy={state === 'loading'}>
      <span className={css.sidebarHead} {...dragSurfaceProps(chrome, t)}>
        <SidebarPlacementTitle />
        <span className={css.sidebarHeadRight}>
          <SidebarCollapseToggle chrome={chrome} t={t} />
          <SidebarPlacementToggle chrome={chrome} t={t} />
        </span>
      </span>
      <div className={css.sidebarCardBody}>
        {state === 'loading' ? <p className={css.sidebarSetupText} role="status">{t('sidebarCredentialChecking')}</p> : null}
        {state === 'unconfigured' ? <>
          <p className={css.sidebarSetupText}>{t('sidebarQuotaSetupHint')}</p>
          <button type="button" className={css.sidebarSetupAction} disabled={openPending}
            onClick={openSettings}>{t(openPending ? 'sidebarQuotaOpeningSettings' : 'sidebarQuotaConfigure')}</button>
        </> : null}
        {state === 'failed' ? <>
          <p className={css.sidebarSetupText} role="alert">{t('sidebarCredentialFailed')}</p>
          <button type="button" className={css.sidebarSetupAction} onClick={retry}>{t('sidebarCredentialRetry')}</button>
        </> : null}
        {navigationFailed ? <p className={css.sidebarSetupStatus} role="status">{t('settingsNavigationUnavailable')}</p> : null}
      </div>
    </div>
  </span>
}

function SidebarAccountPicker({ accounts, activeRef, callingRef, accountName, t, fixed, tokens, onSelect, onReturnToMain }: {
  accounts: readonly GoAccount[]
  activeRef: string
  callingRef: string
  accountName: string
  t: QuotaSurfaceSharedProps['t']
  fixed: boolean
  tokens: GoThemeTokens
  onSelect: (account: GoAccount) => void
  onReturnToMain?: () => void
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const trigger = useRef<HTMLButtonElement>(null)
  const picker = useRef<HTMLSpanElement>(null)
  const menu = useRef<HTMLSpanElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const id = useId()
  const close = (restore: boolean) => {
    setOpen(false)
    if (restore) trigger.current?.focus({ preventScroll: true })
  }
  const toggle = (): void => {
    setQuery('')
    setOpen(!open)
  }
  useLayoutEffect(() => {
    const anchor = picker.current
    const popup = menu.current
    if (!open || !anchor || !popup) return
    const position = () => {
      const { width, height } = popup.getBoundingClientRect()
      const bounds = anchor.getBoundingClientRect()
      const viewport = sidebarQuotaViewport()
      const margin = SIDEBAR_QUOTA_VIEWPORT_MARGIN
      const gap = 5
      const above = bounds.top - gap - margin
      const below = viewport.height - margin - bounds.bottom - gap
      const rightAligned = bounds.right - width
      const left = Math.max(margin, Math.min(viewport.width - margin - width,
        rightAligned >= margin ? rightAligned : bounds.left))
      const preferredTop = height <= above || below < above ? bounds.top - gap - height : bounds.bottom + gap
      const top = Math.max(margin, Math.min(viewport.height - margin - height, preferredTop))
      if (fixed) {
        popup.style.left = `${left}px`
        popup.style.top = `${top}px`
        popup.style.transform = ''
      } else {
        popup.style.left = ''
        popup.style.top = ''
        popup.style.transform = `translate(${left - bounds.left}px, ${top - bounds.top}px)`
      }
    }
    position()
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(position) : undefined
    observer?.observe(anchor)
    observer?.observe(popup)
    window.addEventListener('resize', position)
    const onScroll = (event: Event) => {
      if (fixed || !(event.target instanceof Node && popup.contains(event.target))) position()
    }
    window.addEventListener('scroll', onScroll, true)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', position)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [open, fixed])
  useEffect(() => {
    if (!open) return
    search.current?.focus({ preventScroll: fixed })
    const outside = (event: Event) => {
      const target = event.target as Node
      if (!picker.current?.contains(target) && !menu.current?.contains(target)) setOpen(false)
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
    }
  }, [open])
  useEffect(() => { setOpen(false) }, [callingRef])
  const options = accounts.map((account, index) => ({
    account, index, name: account.name || t('accountDefault'),
  })).filter(({ name }) => name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  const following = activeRef === callingRef
  const menuContent = open ? <span role="group" className={css.sidebarPickerMenu} id={id} ref={menu}
    data-fixed={fixed ? '' : undefined} aria-label={t('sidebarChooseAccount')} style={themeStyle(tokens)}>
    <input ref={search} type="search" aria-label={t('sidebarSearchAccounts')} placeholder={t('sidebarSearchAccounts')}
      value={query} onChange={event => { setQuery(event.target.value) }} />
    <span className={css.sidebarPickerOptions}>
      {options.map(({ account, index, name }) => <button key={account.id} type="button"
        aria-pressed={account.apiKeyEnv === activeRef} onClick={() => { onSelect(account); close(true) }}>
        <span className={css.sidebarPickerRank} aria-hidden="true">#{index + 1}</span>
        <span className={css.sidebarBadgeText} title={name}>{name}</span>
        {account.apiKeyEnv === callingRef ? <span className={css.sidebarPickerMain}>{t('accountSessionMain')}</span> : <span />}
        {account.apiKeyEnv === activeRef ? <Tick /> : <span />}
      </button>)}
      {!options.length ? <span className={css.sidebarNoAccounts}>{t('sidebarNoMatchingAccounts')}</span> : null}
    </span>
  </span> : null
  return <span className={css.sidebarPicker} ref={picker} data-no-drag="" onKeyDown={event => {
    if (!open) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close(true)
      return
    }
    const buttons = Array.from(menu.current?.querySelectorAll<HTMLButtonElement>('[aria-pressed]') ?? [])
    if (event.key === 'Enter' && event.target === search.current && buttons[0]) {
      event.preventDefault()
      buttons[0].click()
    }
    if (!buttons.length || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return
    event.preventDefault()
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
    const next = event.key === 'ArrowDown' ? (index + 1) % buttons.length : index <= 0 ? buttons.length - 1 : index - 1
    buttons[next]?.focus()
  }}>
    <span className={css.sidebarAccountGroup} data-split={following ? undefined : ''}>
      <button type="button" className={`${css.sidebarBadge} ${css.sidebarAccountButton}`} ref={trigger}
        aria-label={`${t('sidebarChooseAccount')}: ${accountName}`} aria-expanded={open} aria-controls={open ? id : undefined}
        title={accountName} onClick={toggle}>
        <span className={css.sidebarBadgeText}>{accountName}</span>
        {following ? <span className={css.sidebarBadgeTag}>{t('accountSessionMain')}</span> : null}
        <ChevronDown />
      </button>
      {!following && onReturnToMain ? <button type="button" className={css.sidebarReturn}
        aria-label={t('sidebarReturnToMain')} title={t('sidebarReturnToMain')}
        onClick={() => { setOpen(false); onReturnToMain(); trigger.current?.focus({ preventScroll: true }) }}>
        <ReturnIcon />
      </button> : null}
    </span>
    {fixed && menuContent !== null && typeof document !== 'undefined'
      ? createPortal(menuContent, document.body)
      : menuContent}
  </span>
}

function SidebarQuotaCard({
  readUsage, readAnalytics, analyticsReady, t, getLocale, accounts, activeRef, callingRef, analyticsOpen, onAnalyticsOpenChange,
  onViewAccount, variant, appearanceTheme, quotaStyle, defaultPlan, placementChrome, iconRef, rootRef,
}: {
  readUsage: (force?: boolean) => Promise<GoUsage>
  readAnalytics?: QuotaSurfaceSharedProps['readAnalytics']
  analyticsReady?: QuotaSurfaceSharedProps['analyticsReady']
  t: QuotaSurfaceSharedProps['t']
  getLocale?: () => string
  accounts: readonly GoAccount[]
  activeRef: string
  callingRef: string
  analyticsOpen: boolean
  onAnalyticsOpenChange: (open: boolean) => void
  onViewAccount?: (account?: GoAccount) => void
  variant: SidebarVariant
  appearanceTheme: OpencodeGoTheme
  quotaStyle: SidebarQuotaStyle
  defaultPlan?: string
  placementChrome?: SidebarPlacementChrome
  iconRef: RefObject<HTMLButtonElement>
  rootRef: RefObject<HTMLSpanElement>
}) {
  const { current, usage, failure, stale, refreshing, refresh } = useQuotaPolling(readUsage, false)
  const tokens = useGoThemeTokens(appearanceTheme)
  const locale = getLocale?.()
  const accountName = accounts.find(account => account.apiKeyEnv === activeRef)?.name || t('accountDefault')
  const staleUpdated = stale && !failure && current
    ? ` · ${t('usageLastUpdated')} ${formatDateTime(current.updatedAt, locale, { hour: '2-digit', minute: '2-digit' })}`
    : ''
  const label = usage
    ? `${t('usageRollingShort')} ${usage.rolling.percent}% · ${t('usageWeekShort')} ${usage.weekly.percent}% · ${t('usage_monthly')} ${usage.monthly.percent}%${failure || stale ? ` · ${t('usageStaleShort')}` : ''}${staleUpdated}${accounts.length > 0 ? ` · ${accountName}` : ''}`
    : `${failure ? t('usageUnavailable') : '…'}${accounts.length > 0 ? ` · ${accountName}` : ''}`
  const account = accounts.find(item => item.apiKeyEnv === activeRef)
  const forecast = useMonthlyForecast(stale ? undefined : usage, activeRef,
    JSON.stringify([activeRef, account?.id, account?.plan ?? defaultPlan]))
  const [page, setPage] = useState<SidebarPage>('quota')
  const [range, setRange] = useState<AnalyticsRange>('7d')
  const [metric, setMetric] = useState<TrendMetric>('tokens')
  const available = useAnalyticsReady(analyticsReady)
  const { report, failure: trendError, loading: trendLoading, refresh: refreshTrend } = useAccountHistory(
    page === 'trend' && variant === 'sidebar' && !placementChrome?.collapsed && available,
    activeRef, range, readAnalytics,
  )
  const refreshAll = (): void => {
    refresh()
    if (page === 'trend') refreshTrend()
  }

  const historyButton = readAnalytics ? <button type="button" className={css.sidebarHistory}
    aria-label={t('sidebarAnalytics')} aria-haspopup="dialog"
    onClick={() => { onAnalyticsOpenChange(true) }}>
    <ChartIcon /><span>{t('analyticsOpen')}</span><ChevronRight />
  </button> : null

  const status = <>
    {failure ? <span className={css.sidebarStatus} role="status" title={failure.message}>{t('usageUnavailable')}</span> : null}
    {!failure && stale && current ? <span className={css.sidebarStatus} data-stale="">{t('usageStaleShort')}</span> : null}
  </>

  const quotaLine = (key: typeof USAGE_WINDOWS[number], compact = false) => <span className={css.sidebarQuotaLine} key={key}>
    <span className={css.sidebarQuotaLineHead}>
      <span className={css.sidebarWindowLabel}>{t(`usage_${key}`)}</span>
      {!compact && usage ? <small className={css.sidebarResetText}>{resetCountdown(usage[key].resetsAt, t, true)}</small> : null}
      <strong className={css.sidebarQuotaPercent} data-level={usage ? windowTone(usage[key]) : undefined}>
        {usage ? `${usage[key].percent}%` : failure ? '—' : '…'}
      </strong>
    </span>
    <progress aria-label={t(`usage_${key}`)} max={100} value={usage ? clampPercent(usage[key].percent) : 0}
      className={[key === 'rolling' ? css.progressRolling : key === 'weekly' ? css.progressWeekly : css.progressMonthly,
        usage ? usageLevel(usage[key]) : undefined].filter(Boolean).join(' ')} />
  </span>

  const compactRow = (key: typeof USAGE_WINDOWS[number]) => <span className={css.sidebarCompactRow} key={key}>
    <span className={css.sidebarWindowLabel}>{t(`usage_${key}`)}</span>
    <progress aria-label={t(`usage_${key}`)} max={100} value={usage ? clampPercent(usage[key].percent) : 0}
      className={[key === 'rolling' ? css.progressRolling : key === 'weekly' ? css.progressWeekly : css.progressMonthly,
        usage ? usageLevel(usage[key]) : undefined].filter(Boolean).join(' ')} />
    <b data-level={usage ? windowTone(usage[key]) : undefined}>{usage ? `${usage[key].percent}%` : failure ? '—' : '…'}</b>
    <small>{usage ? resetCountdown(usage[key].resetsAt, t, true) : ''}</small>
  </span>

  if (variant === 'sidebar' && placementChrome?.floating && placementChrome.collapsed) {
    const monthlyTone = usage ? windowTone(usage.monthly) : 'normal'
    const tone = worstTone(usage?.rolling, usage?.weekly, usage?.monthly)
    const warning = Boolean(failure || stale || tone !== 'normal')
    return <span className={[css.root, css.sidebarRoot].join(' ')} data-wide="true" ref={rootRef} style={themeStyle(tokens)}>
      <div className={css.sidebarCompactPill} role="group"
        aria-label={`${t('usageTitle')}: ${label}`}
        data-stale={failure || stale ? '' : undefined}
        {...dragSurfaceProps(placementChrome, t)}>
        <span className={css.pillStatus} data-warning={warning ? '' : undefined} data-level={failure || tone === 'limited' ? 'limited' : undefined} aria-hidden="true" />
        {usage ? <span className={css.sidebarCompactReading}>
          <span className={css.unit}>{t('usageRollingShort')} </span>
          <span className={css.valTone} data-level={windowTone(usage.rolling)}>{usage.rolling.percent}%</span>
          <span className={css.sep}> · </span>
          <span className={css.unit}>{t('usageWeekShort')} </span>
          <span className={css.valTone} data-level={windowTone(usage.weekly)}>{usage.weekly.percent}%</span>
          {monthlyTone !== 'normal' ? <span className={css.monthAlert} data-level={monthlyTone}>
            {' · '}{t('usageMonthShort')} {usage.monthly.percent}%
          </span> : null}
          {!failure && stale && current ? <span className={css.stale}> · {t('usageStaleShort')}</span> : null}
        </span> : <span className={css.sidebarCompactMuted}>
          {failure ? t('usageUnavailable') : '…'}
        </span>}
        {accounts.length > 1 ? <span className={css.sidebarCompactAccount} title={accountName}>{accountName}</span> : null}
        <span className={css.sidebarCompactActions}>
          <SidebarCollapseToggle chrome={placementChrome} t={t} />
          <SidebarPlacementToggle chrome={placementChrome} t={t} />
        </span>
      </div>
    </span>
  }

  const iconOpensHistory = variant === 'sidebar-icon' && readAnalytics !== undefined
  const Trigger = iconOpensHistory ? 'button' : 'span'
  return <span className={[css.root, css.sidebarRoot].join(' ')}
    data-wide={String(variant === 'sidebar')} ref={rootRef} style={themeStyle(tokens)}>
    <Trigger type={iconOpensHistory ? 'button' : undefined} role={!iconOpensHistory ? 'group' : undefined}
      ref={iconOpensHistory ? iconRef : undefined}
      className={variant === 'sidebar' ? css.sidebarCard : css.sidebarIcon}
      data-floating={placementChrome?.floating ? '' : undefined}
      data-quota-style={variant === 'sidebar' ? quotaStyle : undefined}
      aria-expanded={iconOpensHistory ? analyticsOpen : undefined}
      aria-haspopup={iconOpensHistory ? 'dialog' : undefined}
      data-stale={failure || stale ? '' : undefined}
      aria-label={iconOpensHistory ? t('sidebarAnalytics') : `${t('usageTitle')}: ${label}`} title={label}
      onClick={iconOpensHistory ? () => { onAnalyticsOpenChange(true) } : undefined}>
      {variant === 'sidebar' ? <>
        <span className={css.sidebarHead} {...dragSurfaceProps(placementChrome, t)}>
          <SidebarPlacementTitle />
          <span className={css.sidebarHeadRight}>
            {quotaStyle === 'compact' ? <SidebarQuickTabs page={page} onChange={setPage} t={t} /> : null}
            {onViewAccount ? <SidebarAccountPicker accounts={accounts} activeRef={activeRef} callingRef={callingRef}
              accountName={accountName} fixed={placementChrome?.floating !== true} tokens={tokens}
              onSelect={onViewAccount} onReturnToMain={() => onViewAccount()} t={t} />
              : <span className={css.sidebarBadge} title={accountName}>{accounts.length ? accountName : 'Go'}</span>}
            <button type="button" className={css.sidebarRefresh} disabled={refreshing}
              aria-label={t(refreshing ? 'usageRefreshing' : 'usageRefresh')}
              title={t(refreshing ? 'usageRefreshing' : 'usageRefresh')}
              onClick={refreshAll}>
              <RefreshIcon />
            </button>
            <SidebarCollapseToggle chrome={placementChrome} t={t} />
            <SidebarPlacementToggle chrome={placementChrome} t={t} />
          </span>
        </span>
        <span className={css.sidebarCardBody} data-quota-body={quotaStyle}>
          {quotaStyle === 'segmented' ? <>
            <SidebarPageTabs page={page} onChange={setPage} t={t} />
            {page === 'quota' ? <span className={css.sidebarQuotaPage}>
              {USAGE_WINDOWS.map(key => quotaLine(key))}
              {status}
              <ForecastPanel forecast={forecast} t={t} />
              {historyButton}
            </span> : <span className={css.sidebarTrendPage}>
              <SidebarTrend report={report} failure={trendError} loading={trendLoading}
                range={range} metric={metric} onRange={setRange} onMetric={setMetric}
                onRetry={refreshTrend} style={quotaStyle}
                t={t} locale={locale} />
              {historyButton}
            </span>}
          </> : quotaStyle === 'gauge' ? <>
            {page === 'quota' ? <>
              <span className={css.sidebarGaugeArea}>
                {(() => {
                  const monthlyPercent = usage ? clampPercent(usage.monthly.percent) : 0
                  const monthlyTone = usage ? windowTone(usage.monthly) : 'normal'
                  const circumference = 2 * Math.PI * 38
                  const dash = usage && (monthlyPercent > 0 || usage.monthly.status === 'rate-limited')
                    ? Math.max(circumference * 0.04, (monthlyPercent / 100) * circumference) : 0
                  return <span className={css.sidebarGaugeRing} data-level={monthlyTone}>
                    <svg className={css.sidebarGaugeSvg} viewBox="0 0 92 92" aria-hidden="true">
                      <circle cx="46" cy="46" r="38" className={css.sidebarGaugeTrack} />
                      {dash > 0 ? <circle cx="46" cy="46" r="38" className={css.sidebarGaugeArc}
                        data-level={monthlyTone}
                        strokeDasharray={circumference.toFixed(2)}
                        strokeDashoffset={(circumference - dash).toFixed(2)} /> : null}
                    </svg>
                    <span className={css.sidebarGaugeCenter}>
                      <small>{t('sidebarQuotaMonthlyPlan')}</small>
                      <strong data-level={monthlyTone}>{usage ? `${usage.monthly.percent}%` : failure ? '—' : '…'}</strong>
                    </span>
                  </span>
                })()}
                <span className={css.sidebarGaugeRows}>
                  {USAGE_WINDOWS.slice(0, 2).map(key => quotaLine(key, true))}
                  <small className={css.sidebarCycleText}>{usage
                    ? formatTranslated(t, 'sidebarQuotaCycleRemaining', { time: resetCountdown(usage.monthly.resetsAt, t, true) })
                    : ''}</small>
                </span>
              </span>
              {status}
              <ForecastPanel forecast={forecast} t={t} />
              <progress className={css.srOnly} aria-label={t('usage_monthly')} max={100}
                value={usage ? usage.monthly.percent : 0} />
            </> : <SidebarTrend report={report} failure={trendError} loading={trendLoading}
              range={range} metric={metric} onRange={setRange} onMetric={setMetric}
              onRetry={refreshTrend} style={quotaStyle}
              t={t} locale={locale} />}
            <SidebarPageTabs page={page} onChange={setPage} t={t} bottom />
            {historyButton}
          </> : <>
            {page === 'quota' ? <>
              <span className={css.sidebarCompactRows}>
                {USAGE_WINDOWS.map(key => compactRow(key))}
              </span>
              {status}
              <ForecastPanel forecast={forecast} t={t} compact />
            </> : <SidebarTrend report={report} failure={trendError} loading={trendLoading}
              range={range} metric={metric} onRange={setRange} onMetric={setMetric}
              onRetry={refreshTrend} style={quotaStyle}
              t={t} locale={locale} />}
            {historyButton}
          </>}
        </span>
      </> : <ChartIcon />}
    </Trigger>
  </span>
}

function SidebarQuotaBoard({
  settings, credentialChanges, readAccountUsage, openUsagePage, sessionId, sessionAccount,
  describeCredentials, openSettings, placement, variant, surface, ...props
}: QuotaSurfaceSharedProps & {
  variant: SidebarVariant
  surface: 'docked' | 'overlay'
}) {
  const config = useSettingsSnapshot(settings)
  const credentialRevision = useCredentialRevision(credentialChanges)
  const readPlacement = useCallback(() => placement?.getSnapshot(), [placement])
  const subscribePlacement = useCallback((listener: () => void) => placement?.subscribe(listener) ?? noSubscription(), [placement])
  const placementSnapshot = useSyncExternalStore(subscribePlacement, readPlacement, readPlacement)

  const [analyticsOpen, setAnalyticsOpen] = useState(false)
  const [view, setView] = useState<{ id: string; context: string }>()
  const [credentialRetry, setCredentialRetry] = useState(0)
  const [navigationFailed, setNavigationFailed] = useState(false)
  const [settingsPending, setSettingsPending] = useState(false)
  const [localCollapsed, setLocalCollapsed] = useState(false)

  const rootRef = useRef<HTMLSpanElement>(null)
  const toggleRef = useRef<HTMLButtonElement>(null)
  const collapseRef = useRef<HTMLButtonElement>(null)
  const iconRef = useRef<HTMLButtonElement>(null)

  const appearanceTheme = config.value?.appearanceTheme ?? DEFAULT_OPENCODE_GO_THEME
  const quotaStyle = resolveSidebarQuotaStyle(config.value?.sidebarQuotaStyle)
  const visible = config.status === 'ready' && config.value?.enabled !== false
    && (config.value?.showSidebarQuota ?? DEFAULT_SHOW_SIDEBAR_QUOTA)
  const overlayFloating = placementSnapshot !== undefined && isSidebarQuotaFloating(placementSnapshot)
  const viewport = sidebarQuotaViewport()
  const frameTop = surface === 'overlay' ? sidebarQuotaTopMargin() : SIDEBAR_QUOTA_VIEWPORT_MARGIN
  const hasFloatingRoom = surface !== 'overlay' || fitsFloatingChrome(viewport, frameTop)

  useLayoutEffect(() => {
    if (surface === 'overlay' && overlayFloating && !hasFloatingRoom) placement?.setMode('docked')
  }, [surface, overlayFloating, hasFloatingRoom, placement])

  const shouldRender = surface === 'overlay'
    ? hasFloatingRoom && (placement === undefined || overlayFloating)
    : !(placement !== undefined && overlayFloating)
  const renderable = visible && shouldRender

  const accounts = accountsOf(config.value ?? {})
  const defaultRef = accountRefOf(config.value ?? {})
  const credentialState = useSidebarCredentials(
    visible, accounts, credentialRevision, describeCredentials, credentialRetry,
  )
  const configured = credentialState.status === 'ready'
    ? new Set(credentialState.configured) : undefined
  const displayAccounts = configured === undefined ? accounts : accounts.filter(account => configured.has(account.apiKeyEnv))
  const sessionCallingRef = sessionAccount && accounts.some(account => account.apiKeyEnv === sessionAccount.ref)
    ? sessionAccount.ref : defaultRef
  const callingRef = configured === undefined ? sessionCallingRef
    : displayAccounts.some(account => account.apiKeyEnv === sessionCallingRef) ? sessionCallingRef
      : displayAccounts.some(account => account.apiKeyEnv === defaultRef) ? defaultRef
        : displayAccounts[0]?.apiKeyEnv ?? sessionCallingRef
  const viewContext = JSON.stringify([sessionId, callingRef, config.value?.baseURL, config.value?.proxyURL])
  const viewedAccount = variant === 'sidebar' && readAccountUsage && view?.context === viewContext
    ? displayAccounts.find(account => account.id === view.id) : undefined
  const activeRef = viewedAccount?.apiKeyEnv ?? callingRef

  useEffect(() => {
    setView(previous => previous?.context === viewContext ? previous : undefined)
  }, [viewContext])
  useEffect(() => { setNavigationFailed(false) }, [openSettings])

  const explicitRef = displayAccounts.length ? activeRef : undefined
  const readSurfaceUsage = useCallback((force?: boolean) => explicitRef && readAccountUsage
    ? (force ? readAccountUsage(explicitRef, true) : readAccountUsage(explicitRef))
    : (force ? props.readUsage(true) : props.readUsage()), [explicitRef, readAccountUsage, props.readUsage])

  const openAnalytics = useCallback((next: boolean): void => {
    if (next && openUsagePage?.(activeRef) === true) return
    setAnalyticsOpen(next)
  }, [activeRef, openUsagePage])

  const readDialogQuota = useCallback((ref: string): Promise<GoUsage> => {
    if (readAccountUsage) return readAccountUsage(ref)
    if (ref === defaultRef) return props.readUsage()
    return Promise.reject(new Error('Quota is unavailable for the selected account'))
  }, [readAccountUsage, defaultRef, props.readUsage])

  const collapsed = placement !== undefined ? placementSnapshot?.collapsed === true : localCollapsed
  const setCollapsedState = useCallback((next: boolean): void => {
    if (placement !== undefined) placement.setCollapsed(next)
    else setLocalCollapsed(next)
  }, [placement])

  const openSettingsPage = useCallback(async (): Promise<void> => {
    const fail = (): void => {
      setNavigationFailed(true)
      if (surface === 'overlay' && collapsed) setCollapsedState(false)
    }
    if (openSettings === undefined) { fail(); return }
    setSettingsPending(true)
    try {
      const opened = (await openSettings()) === true
      if (opened) setNavigationFailed(false)
      else fail()
    } catch {
      fail()
    } finally {
      setSettingsPending(false)
    }
  }, [collapsed, openSettings, setCollapsedState, surface])
  const retryCredentials = useCallback((): void => { setCredentialRetry(value => value + 1) }, [])

  const focusActive = surface === 'overlay' ? overlayFloating : !overlayFloating
  const focusTarget = surface === 'docked' && variant === 'sidebar-icon' ? iconRef : toggleRef
  usePlacementFocusHandoff(placementSnapshot?.focusToken ?? 0, focusActive, focusTarget)

  const toggleCollapsed = useCallback((): void => {
    const restoreFocus = document.activeElement === collapseRef.current
    setCollapsedState(!collapsed)
    if (restoreFocus) {
      setTimeout(() => {
        if (collapseRef.current?.isConnected) collapseRef.current.focus()
      }, 0)
    }
  }, [collapsed, setCollapsedState])

  const togglePlacement = (): void => {
    if (placement === undefined) return
    if (overlayFloating) { placement.setMode('docked'); return }
    if (!fitsFloatingChrome(sidebarQuotaViewport(), sidebarQuotaTopMargin())) return
    const rect = rootRef.current?.getBoundingClientRect()
    placement.setMode('floating', rect !== undefined ? { x: rect.left, y: rect.top } : undefined)
  }

  const canFloat = placement !== undefined && (surface === 'overlay' || placementSnapshot?.overlayReady === true)
  const setupState = credentialState.status === 'failed' ? 'failed'
    : credentialState.status === 'unconfigured' ? 'unconfigured' : 'loading'

  const renderBoard = (chrome?: SidebarPlacementChrome) => credentialState.status === 'ready' ? <>
    <SidebarQuotaCard
      key={JSON.stringify([sessionId, config.value?.baseURL, config.value?.proxyURL, credentialRevision, displayAccounts.map(a => [a.id, a.apiKeyEnv])])}
      readUsage={readSurfaceUsage}
      readAnalytics={props.readAnalytics}
      analyticsReady={props.analyticsReady}
      t={props.t}
      getLocale={props.getLocale}
      accounts={displayAccounts}
      activeRef={activeRef}
      callingRef={callingRef}
      analyticsOpen={analyticsOpen}
      onAnalyticsOpenChange={openAnalytics}
      onViewAccount={variant === 'sidebar' && readAccountUsage && displayAccounts.length > 1
        ? account => { setView(account && account.apiKeyEnv !== callingRef ? { id: account.id, context: viewContext } : undefined) }
        : undefined}
      variant={variant}
      appearanceTheme={appearanceTheme}
      quotaStyle={quotaStyle}
      defaultPlan={config.value?.goPlan}
      placementChrome={chrome}
      iconRef={iconRef}
      rootRef={rootRef} />
    {props.readAnalytics ? <AnalyticsDialog open={analyticsOpen} onClose={() => { setAnalyticsOpen(false) }}
      analyticsReady={props.analyticsReady}
      readAnalytics={props.readAnalytics} exportAnalytics={props.exportAnalytics} readQuota={readDialogQuota}
      accounts={displayAccounts} activeRef={activeRef}
      contextKey={JSON.stringify([credentialRevision, config.value?.baseURL, config.value?.proxyURL])}
      theme={appearanceTheme} t={props.t} getLocale={props.getLocale} /> : null}
  </> : <SidebarSetup state={setupState} variant={variant} t={props.t} appearanceTheme={appearanceTheme}
    openSettings={() => { void openSettingsPage() }} retry={retryCredentials}
    navigationFailed={navigationFailed} openPending={settingsPending}
    chrome={chrome} iconRef={iconRef} rootRef={rootRef} />

  if (!renderable) return null

  if (surface === 'docked') {
    const dockedChrome: SidebarPlacementChrome | undefined = variant === 'sidebar'
      ? { floating: false, canFloat, collapsed: false, dragging: false, toggle: togglePlacement, toggleRef }
      : undefined
    return renderBoard(dockedChrome)
  }

  return <SidebarFloatingFrame
    placement={placement}
    placementSnapshot={placementSnapshot}
    appearanceTheme={appearanceTheme}
    contentRef={rootRef}
    collapsed={collapsed}
    onToggleCollapsed={toggleCollapsed}
    t={props.t}>
    {({ dragging, dragHandlers }) => renderBoard({
      floating: true,
      canFloat,
      collapsed,
      dragging,
      toggle: togglePlacement,
      toggleCollapsed,
      toggleRef,
      collapseRef,
      dragHandlers,
    })}
  </SidebarFloatingFrame>
}

export function SidebarQuota({ wide, activeConversation, ...props }: SidebarQuotaProps) {
  const active = useSyncExternalStore(activeConversation?.subscribe ?? noSubscription,
    activeConversation?.getSnapshot ?? noConversation, activeConversation?.getSnapshot ?? noConversation)
  return <SidebarQuotaBoard {...props} sessionId={active?.id} sessionAccount={active?.account}
    variant={wide ? 'sidebar' : 'sidebar-icon'} surface="docked" />
}

export function SidebarQuotaOverlay({ activeConversation, ...props }: SidebarQuotaOverlayProps) {
  const active = useSyncExternalStore(activeConversation?.subscribe ?? noSubscription,
    activeConversation?.getSnapshot ?? noConversation, activeConversation?.getSnapshot ?? noConversation)
  return <SidebarQuotaBoard {...props} sessionId={active?.id} sessionAccount={active?.account}
    variant="sidebar" surface="overlay" />
}
