import { layoutOf, resolveQuotaPage, type Layout, type ModuleId } from '../../shared/quota-layout.ts'
import { historyMoney, historyNumber, clampPercent, poolAveragePercents, resetInterval, windowTone, worstTone } from '../../shared/formatters.ts'
import segCss from '../Segmented.module.css'
import shared from './UsagePill.module.css'
import css from './SidebarQuota.module.css'
import { Fragment, type KeyboardEvent, useId, useEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react'
import { USAGE_WINDOWS, type AnalyticsRange, type SidebarQuotaStyle, type AccountPoolStatus, type GoAccount, type GoUsage } from '../../shared/contracts.ts'
import { type DailyReport, useAccountHistory, utcToday } from './use-account-history.ts'
import { useAnalyticsReady } from './analytics-data.ts'
import { formatDateTime, dayText } from '../format.ts'
import { themeStyle } from '../theme/tokens.ts'
import { useGoThemeTokens } from '../theme/host-scheme.ts'
import {
  SidebarCollapseToggle,
  SidebarPlacementTitle,
  SidebarPlacementToggle,
  type SidebarPlacementChrome,
} from './SidebarFloatingFrame.tsx'
import {
  ChartIcon,
  ChevronRight,
  RefreshIcon,
  formatTranslated, resetCountdown,
  useQuotaPolling,
  useUsageRevision,
  type QuotaSurfaceSharedProps,
} from './usage-shared.tsx'
import { SidebarAccountPicker } from './SidebarAccountPicker.tsx'

export type SidebarVariant = 'sidebar' | 'sidebar-icon'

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

export function SidebarSetup({
  state, variant, t, openSettings, retry, navigationFailed, openPending, chrome, iconRef, rootRef,
}: {
  state: 'loading' | 'unconfigured' | 'failed' | 'paused' | 'unselected'
  variant: SidebarVariant
  t: QuotaSurfaceSharedProps['t']
  openSettings?: () => void
  retry: () => void
  navigationFailed: boolean
  openPending: boolean
  chrome?: SidebarPlacementChrome
  iconRef: RefObject<HTMLButtonElement | null>
  rootRef: RefObject<HTMLSpanElement | null>
}) {
  const tokens = useGoThemeTokens()
  if (variant === 'sidebar-icon') {
    if (state === 'loading') {
      return <span ref={rootRef} className={shared.root} style={themeStyle(tokens)}>
        <span className={[css.sidebarIcon, css.sidebarIconIdle].join(' ')} role="img"
          aria-label={t('sidebarCredentialChecking')} aria-busy="true"><ChartIcon /></span>
      </span>
    }
    const label = state === 'failed' ? t('sidebarCredentialRetry')
      : navigationFailed ? t('settingsNavigationUnavailable') : t('sidebarQuotaConfigure')
    return <span ref={rootRef} className={shared.root} style={themeStyle(tokens)}>
      <button ref={iconRef} type="button" className={css.sidebarIcon} aria-label={label} title={label}
        disabled={openPending} onClick={state === 'failed' ? retry : openSettings}>
        {state === 'failed' ? <RefreshIcon /> : <ChartIcon />}
      </button>
    </span>
  }
  if (chrome?.floating && chrome.collapsed) {
    return <span ref={rootRef} className={[shared.root, css.sidebarRoot].join(' ')} data-wide="true" style={themeStyle(tokens)}>
      <div className={css.sidebarCompactPill} role="group" aria-label={t('usageTitle')} aria-busy={state === 'loading'}
        {...dragSurfaceProps(chrome, t)}>
        <span className={shared.pillStatus} data-warning="" aria-hidden="true" />
        <strong className={css.sidebarCompactTitle}>OpenCode Go</strong>
        {state === 'loading' ? <span className={css.sidebarCompactMuted} role="status">{t('sidebarCredentialChecking')}</span> : null}
        {state === 'unconfigured' || state === 'paused' || state === 'unselected' ? <button type="button" className={css.sidebarCompactAction} disabled={openPending}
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
  return <span ref={rootRef} className={[shared.root, css.sidebarRoot].filter(Boolean).join(' ')} data-wide="true" style={themeStyle(tokens)}>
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
        {state === 'unconfigured' || state === 'paused' || state === 'unselected' ? <>
          <p className={css.sidebarSetupText}>{t(state === 'unselected' ? 'singleMissing' : state === 'paused' ? 'poolPaused' : 'sidebarQuotaSetupHint')}</p>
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

function percentTone(percent: number): 'normal' | 'high' | 'limited' {
  if (percent >= 100) return 'limited'
  return percent >= 80 ? 'high' : 'normal'
}

const poolWindowLabel = { rolling: 'usageRollingShort', weekly: 'usageWeekShort', monthly: 'usageMonthShort' } as const

function PoolSummary({ store, read, accounts, activeRef, refreshToken, t, compact = false }: {
  store: QuotaSurfaceSharedProps['usageStore']
  read: () => Promise<AccountPoolStatus>
  accounts: readonly GoAccount[]
  activeRef: string
  refreshToken: number
  t: QuotaSurfaceSharedProps['t']
  compact?: boolean
}) {
  const refs = accounts.map(row => row.apiKeyEnv).join(',')
  const revision = useUsageRevision(store)
  const [poolState, setPoolState] = useState<{ eligible: readonly string[]; ready: number }>({ eligible: [], ready: 0 })
  const lastRefresh = useRef(refreshToken)
  const active = useRef(activeRef)
  active.current = activeRef

  useEffect(() => {
    const forced = refreshToken !== lastRefresh.current
    lastRefresh.current = refreshToken
    let stopped = false
    let run = 0
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    const refList = refs ? refs.split(',') : []

    const update = async (force = false) => {
      if (!force && document.visibilityState === 'hidden') return
      const currentRun = ++run
      if (retryTimer !== undefined) { clearTimeout(retryTimer); retryTimer = undefined }
      try {
        const pool = await read()
        if (stopped || currentRun !== run) return
        const nextEligible = pool.eligibleRefs.filter(ref => refList.includes(ref))
        const cooling = (pool.coolingRefs ?? []).filter(ref => nextEligible.includes(ref))
        const nextReady = Math.max(0, nextEligible.length - cooling.length)
        setPoolState(previous =>
          previous.ready === nextReady
          && previous.eligible.length === nextEligible.length
          && previous.eligible.every((ref, i) => ref === nextEligible[i])
            ? previous : { eligible: nextEligible, ready: nextReady },
        )
        if (nextEligible.length < 2) {
          const probing = refList.length >= 2
            && (!pool.ready || pool.accounts.some(row => refList.includes(row.ref) && row.state === 'unknown'))
          if (probing) retryTimer = setTimeout(() => { void update(false) }, 1_000)
          return
        }
        await Promise.allSettled(nextEligible.map(ref =>
          store.readAccount(ref, force && ref !== active.current),
        ))
      } catch {
        if (!stopped && currentRun === run) setPoolState({ eligible: [], ready: 0 })
      }
    }

    void update(forced)
    const timer = setInterval(() => { void update(false) }, 60_000)
    const onVisible = () => { void update(false) }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      stopped = true
      run++
      clearInterval(timer)
      if (retryTimer !== undefined) clearTimeout(retryTimer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [store, read, refs, revision, refreshToken])

  const summary = useSyncExternalStore(store.subscribe, () => {
    const averages = poolAveragePercents(poolState.eligible, ref => {
      const snapshot = store.getSnapshot(ref)
      return snapshot.reading && !snapshot.failure ? snapshot.reading.usage : undefined
    })
    return averages ? averages.join(',') : ''
  }, () => '')

  if (!summary) return null
  const values = summary.split(',').map(Number)
  const total = poolState.eligible.length
  return <PoolVisual values={values} total={total} ready={poolState.ready} compact={compact} t={t} />
}

export function PoolVisual({ values, total, ready, compact, t }: {
  values: number[]
  total: number
  ready: number
  compact: boolean
  t: QuotaSurfaceSharedProps['t']
}) {
  const dotTone = ready === 0 ? 'limited' : ready < total ? 'warn' : 'ok'
  const availability = formatTranslated(t, 'poolAvailability', { ready, total })
  const summaryLabel = `${t('poolUsed')}: ${USAGE_WINDOWS.map((key, index) => `${t(`usage_${key}`)} ${values[index]}%`).join(' · ')} (${availability})`

  if (compact) {
    return <span className={css.poolCompact} title={`${t('poolAverageHint')} · ${availability}`} aria-label={summaryLabel}>
      <span className={css.poolCompactHead}>
        <span className={css.poolDot} data-tone={dotTone} aria-hidden="true" />
        <strong className={css.poolCompactLabel}>{t('poolUsedShort')}</strong>
        <span className={css.poolCount} data-tone={dotTone}>{ready}/{total}</span>
      </span>
      <span className={css.poolCompactValues}>
        {USAGE_WINDOWS.map((key, index) => {
          const percent = values[index]!
          const tone = percentTone(percent)
          return <span className={css.poolCompactItem} key={key} data-level={tone}>
            <small>{t(poolWindowLabel[key])}</small>
            <b>{percent}%</b>
          </span>
        })}
      </span>
    </span>
  }

  return <span className={css.poolCard} title={t('poolAverageHint')} aria-label={summaryLabel}>
    <span className={css.poolHead}>
      <span className={css.poolLabel}>
        <span className={css.poolDot} data-tone={dotTone} aria-hidden="true" />
        <strong>{t('poolUsed')}</strong>
      </span>
      <span className={css.poolCount} data-tone={dotTone}>{availability}</span>
    </span>
    <span className={css.poolMetrics}>
      {USAGE_WINDOWS.map((key, index) => {
        const percent = values[index]!
        const tone = percentTone(percent)
        return <span className={css.poolMetric} key={key}>
          <span className={css.poolMetricTop}>
            <span className={css.poolMetricName}>{t(`usage_${key}`)}</span>
            <span className={css.poolMetricShort} aria-hidden="true">{t(poolWindowLabel[key])}</span>
            <strong data-level={tone}>{percent}%</strong>
          </span>
          <span className={css.poolBar} aria-hidden="true">
            <i className={css.poolBarFill} data-level={tone} style={{ width: `${clampPercent(percent)}%` }} />
          </span>
        </span>
      })}
    </span>
  </span>
}

type SidebarPage = 'quota' | 'trend'
export type TrendMetric = 'tokens' | 'requests' | 'costMicroCents'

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
      : state === 'pending' ? css.sidebarForecastSparkPending : ''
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
  if (event.altKey || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
  const tabs = event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')
  const index = event.key === 'Home' ? 0 : event.key === 'End' ? 1 : tabs[0]?.getAttribute('aria-selected') === 'true' ? 1 : 0
  event.preventDefault()
  event.stopPropagation()
  tabs[index]?.focus()
  tabs[index]?.click()
}

export function SidebarPageTabs({ pages = ['quota', 'trend'], dragPage, page, onChange, t, idPrefix, bottom = false }: {
  page: SidebarPage
  onChange: (page: SidebarPage) => void
  t: QuotaSurfaceSharedProps['t']
  idPrefix: string
  dragPage?: (id: SidebarPage) => React.HTMLAttributes<HTMLButtonElement>
  pages?: SidebarPage[]
  bottom?: boolean
}) {
  return <span className={bottom ? css.sidebarBottomNav : `${segCss.track} ${css.sidebarTabs}`} role="tablist" onKeyDown={moveSidebarTab}
    aria-label={t('sidebarQuotaQuickNav')}>
    {pages.map(id => <button key={id} {...dragPage?.(id)} id={`${idPrefix}-tab-${id}`} type="button" role="tab"
      aria-selected={page === id} tabIndex={page === id ? 0 : -1} onClick={() => onChange(id)}>
      {id === 'quota' ? <QuotaIcon /> : <TrendIcon />}
      <span>{t(id === 'quota' ? 'sidebarQuotaTabQuota' : 'sidebarQuotaTabTrend')}</span>
    </button>)}
  </span>
}

export function SidebarQuickTabs({ page, onChange, t, idPrefix }: {
  page: SidebarPage
  onChange: (page: SidebarPage) => void
  t: QuotaSurfaceSharedProps['t']
  idPrefix: string
}) {
  return <span className={`${segCss.mini} ${css.sidebarQuickTabs}`} role="tablist" onKeyDown={moveSidebarTab} aria-label={t('sidebarQuotaQuickNav')}>
    <button id={`${idPrefix}-tab-quota`} type="button" role="tab" aria-selected={page === 'quota'} tabIndex={page === 'quota' ? 0 : -1}
      aria-label={t('sidebarQuotaTabQuota')} title={t('sidebarQuotaTabQuota')} onClick={() => { onChange('quota') }}>
      <QuotaIcon />
    </button>
    <button id={`${idPrefix}-tab-trend`} type="button" role="tab" aria-selected={page === 'trend'} tabIndex={page === 'trend' ? 0 : -1}
      aria-label={t('sidebarQuotaTabTrend')} title={t('sidebarQuotaTabTrend')} onClick={() => { onChange('trend') }}>
      <TrendIcon />
    </button>
  </span>
}

function compactResetPhrase(resetsAt: string, t: QuotaSurfaceSharedProps['t']): string {
  const { unit } = resetInterval(resetsAt, Date.now())
  if (unit === 'due') return t('usageResetDue')
  if (unit === 'unknown') return t('usageResetUnknown')
  return formatTranslated(t, 'usageResetCompactPhrase', { time: resetCountdown(resetsAt, t, true) })
}

export function ForecastPanel({ forecast, t, compact = false }: {
  forecast: MonthlyForecast | undefined
  t: QuotaSurfaceSharedProps['t']
  compact?: boolean
}) {
  if (forecast === undefined) return null
  const reset = compactResetPhrase(forecast.resetsAt, t)
  const reached = forecast.percent >= 100
  const risk = reached || forecast.daysToLimit !== undefined
  const state: 'ok' | 'risk' | 'limited' | 'pending' = reached ? 'limited'
    : risk ? 'risk' : forecast.projected === undefined ? 'pending' : 'ok'
  const daysToLimit = risk && !reached ? Math.max(1, Math.ceil(forecast.daysToLimit!)) : 0
  const detail = reached ? reset
    : forecast.projected === undefined
      ? formatTranslated(t, 'sidebarQuotaForecastPendingHint', { percent: forecast.percent, reset })
      : risk
        ? (daysToLimit === 1
          ? t('sidebarQuotaForecastHitOne')
          : formatTranslated(t, 'sidebarQuotaForecastHit', { days: daysToLimit }))
        : formatTranslated(t, 'sidebarQuotaForecastWithin', {
          pace: (forecast.pace ?? 0).toFixed(1), total: Math.round(forecast.projected),
        })
  return <span className={[css.sidebarForecast, compact ? css.sidebarForecastCompact : undefined].filter(Boolean).join(' ')}
    data-state={state} data-risk={risk ? '' : undefined}>
    <span className={css.sidebarForecastCopy}>
      <span className={css.sidebarForecastTop}>
        <span className={css.sidebarForecastTitle}>{t('sidebarQuotaForecastTitle')}</span>
        {reached ? <strong>{t('usageLimited')}</strong>
          : forecast.projected === undefined ? <strong>{t('sidebarQuotaForecastPending')}</strong>
            : <strong>{Math.round(forecast.projected)}%</strong>}
      </span>
      <small title={detail}>{detail}</small>
    </span>
    <ForecastSpark state={state} percent={forecast.percent} projected={forecast.projected} />
  </span>
}

type TrendReport = { byDay: Pick<DailyReport['byDay'][number], 'day' | TrendMetric>[] }

function sidebarTrendValues(report: TrendReport, metric: TrendMetric): bigint[] {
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
  report: TrendReport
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
            <stop offset="0%" stopColor="var(--go-model-0)" stopOpacity="0.24" />
            <stop offset="100%" stopColor="var(--go-model-0)" stopOpacity="0.01" />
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

export function SidebarTrend({ report, failure, loading, range, metric, onRange, onMetric, onRetry, style, t, locale }: {
  report: TrendReport | null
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
  const compactTrend = style === 'compact'
  return <span className={css.sidebarTrend} data-compact={compactTrend ? '' : undefined}>
    <span className={css.sidebarTrendHead}>
      <strong>{t('sidebarQuotaTabTrend')} <small>{t('sidebarQuotaTrendUtc')}</small></strong>
      <span className={`${segCss.mini} ${css.sidebarTrendRanges}`} role="group" aria-label={t('sidebarQuotaTabTrend')}>
        <button type="button" aria-pressed={range === '7d'} onClick={() => { onRange('7d') }}>{t('sidebarQuotaTrendRange7d')}</button>
        <button type="button" aria-pressed={range === '30d'} onClick={() => { onRange('30d') }}>{t('sidebarQuotaTrendRange30d')}</button>
      </span>
    </span>
    <span className={css.sidebarTrendMetrics} data-compact={compactTrend ? '' : undefined} role="group" aria-label={t('sidebarQuotaTabTrend')}>
      {(['tokens', 'requests', 'costMicroCents'] as const).map(value => <button key={value} type="button"
        aria-pressed={metric === value} onClick={() => { onMetric(value) }}>
        <span>{t(value === 'tokens' ? 'sidebarQuotaTrendMetricTokens'
          : value === 'requests' ? 'sidebarQuotaTrendMetricRequests' : 'sidebarQuotaTrendMetricSpend')}</span>
        {compactTrend ? null : <strong>{today ? trendText(BigInt(today[value]), value, locale) : '—'}</strong>}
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

export function QuotaVisual({ usage, failed, quotaStyle, t }: {
  usage?: Pick<GoUsage, typeof USAGE_WINDOWS[number]>
  failed?: boolean
  quotaStyle: SidebarQuotaStyle
  t: QuotaSurfaceSharedProps['t']
}) {
  const quotaLine = (key: typeof USAGE_WINDOWS[number], compact = false) => <span className={css.sidebarQuotaLine} key={key}>
    <span className={css.sidebarQuotaLineHead}>
      <span className={css.sidebarWindowLabel}>{t(`usage_${key}`)}</span>
      {!compact && usage ? <small className={css.sidebarResetText}>{resetCountdown(usage[key].resetsAt, t, true)}</small> : null}
      <strong className={css.sidebarQuotaPercent} data-level={usage ? windowTone(usage[key]) : undefined}>
        {usage ? `${usage[key].percent}%` : failed ? '—' : '…'}
      </strong>
    </span>
    <progress aria-label={t(`usage_${key}`)} max={100} value={usage ? clampPercent(usage[key].percent) : 0}
      data-level={usage ? windowTone(usage[key]) : undefined} />
  </span>

  const compactRow = (key: typeof USAGE_WINDOWS[number]) => <span className={css.sidebarCompactRow} key={key}>
    <span className={css.sidebarWindowLabel}>{t(`usage_${key}`)}</span>
    <progress aria-label={t(`usage_${key}`)} max={100} value={usage ? clampPercent(usage[key].percent) : 0}
      data-level={usage ? windowTone(usage[key]) : undefined} />
    <b data-level={usage ? windowTone(usage[key]) : undefined}>{usage ? `${usage[key].percent}%` : failed ? '—' : '…'}</b>
    <small>{usage ? resetCountdown(usage[key].resetsAt, t, true) : ''}</small>
  </span>

  if (quotaStyle === 'compact') return <span className={css.sidebarCompactRows}>
    {USAGE_WINDOWS.map(key => compactRow(key))}
  </span>
  if (quotaStyle === 'segmented') return <span className={css.sidebarQuotaLines}>
    {USAGE_WINDOWS.map(key => quotaLine(key))}
  </span>
  return <>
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
            <strong data-level={monthlyTone}>{usage ? `${usage.monthly.percent}%` : failed ? '—' : '…'}</strong>
          </span>
        </span>
      })()}
      <span className={css.sidebarGaugeRows}>
        {USAGE_WINDOWS.slice(0, 2).map(key => quotaLine(key, true))}
        <small className={css.sidebarCycleText}>{usage
          ? formatTranslated(t, 'sidebarQuotaCycleRemaining', { reset: compactResetPhrase(usage.monthly.resetsAt, t) })
          : ''}</small>
      </span>
    </span>
    <progress className={css.srOnly} aria-label={t('usage_monthly')} max={100}
      value={usage ? usage.monthly.percent : 0} />
  </>
}

export function NavigationIcon({ settings }: { settings: boolean }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
    {settings ? <path d="M4 6h16M4 12h16M4 18h16M9 3v6m6 0v6m-7 0v6" /> : <>
      <path d="M10 2h4l.6 2.4 2 .9 2.2-1.2 2.9 3-1.3 2.2.7 1.7 2 .6v3l-2.4.7-.9 1.8 1 2-2.8 2.6-2-1.1-2 .7-.5 1.7h-3l-.7-2.2-2-.8-2 1.1-2.7-2.9 1.2-2-.8-2-2.3-.6v-3l2.4-.7.8-2-1.1-2 2.8-2.6 2.1 1.2 1.6-.6z" />
      <circle cx="12" cy="12" r="3.5" />
    </>}
  </svg>
}

export function SidebarQuotaCard({
  modules, openConsole, openSettings, navigationFailed,
  usageStore, readPool, balanceGateway = false, readAnalytics, analyticsReady, quotaStyle, t, getLocale, accounts, activeRef, callingRef, analyticsOpen, onAnalyticsOpenChange,
  onViewAccount, variant, placementChrome, iconRef, rootRef,
}: {
  modules?: ModuleId[]
  openConsole?: () => void
  openSettings?: () => void
  navigationFailed?: boolean
  usageStore: QuotaSurfaceSharedProps['usageStore']
  readPool?: () => Promise<AccountPoolStatus>
  balanceGateway?: boolean
  quotaStyle: SidebarQuotaStyle
  analyticsReady?: QuotaSurfaceSharedProps['analyticsReady']
  readAnalytics?: QuotaSurfaceSharedProps['readAnalytics']
  t: QuotaSurfaceSharedProps['t']
  getLocale?: () => string
  accounts: readonly GoAccount[]
  activeRef: string
  callingRef: string
  analyticsOpen: boolean
  onAnalyticsOpenChange: (open: boolean) => void
  onViewAccount?: (account?: GoAccount) => void
  variant: SidebarVariant
  placementChrome?: SidebarPlacementChrome
  iconRef: RefObject<HTMLButtonElement | null>
  rootRef: RefObject<HTMLSpanElement | null>
}) {
  const custom = Array.isArray(modules) && modules.includes('content')
  const baseLayout = layoutOf(modules, quotaStyle === 'gauge')
  const pageOrderKey = baseLayout.pages.join(',')
  const [pageState, setPageState] = useState<{ key: string; page: SidebarPage | undefined }>({
    key: pageOrderKey,
    page: undefined,
  })
  if (pageState.key !== pageOrderKey) {
    setPageState({ key: pageOrderKey, page: undefined })
  }
  const activeSelection = pageState.key === pageOrderKey ? pageState.page : undefined
  const layout = resolveQuotaPage(baseLayout, { custom, style: quotaStyle, page: activeSelection })
  const { activePage: page, quickTabs } = layout
  const setPage = (next: SidebarPage) => { setPageState({ key: pageOrderKey, page: next }) }
  const extras = page !== 'trend'
  const hasForecast = layout.blocks.includes('forecast')
  const showPoolRaw = (!custom || extras) && layout.blocks.includes('pool') && readPool !== undefined && accounts.length > 1
  const needsQuota = variant === 'sidebar-icon' || placementChrome?.collapsed || layout.pages.includes('quota')
    || (extras && hasForecast) || showPoolRaw
  const { current, usage, failure, stale, refreshing, refresh } = useQuotaPolling(usageStore, !needsQuota ? '' : accounts.length ? activeRef : undefined, false)
  const balanceOnly = balanceGateway || failure?.reason === 'balance-only'
  const effectiveFailure = balanceOnly ? undefined : failure
  const showPool = !balanceOnly && showPoolRaw
  const tabBaseId = useId()
  const [poolRefreshToken, setPoolRefreshToken] = useState(0)
  const tokens = useGoThemeTokens()
  const accountName = accounts.find(account => account.apiKeyEnv === activeRef)?.name || t('accountDefault')
  const staleUpdated = !balanceOnly && stale && !effectiveFailure && current
    ? ` · ${t('usageLastUpdated')} ${formatDateTime(current.updatedAt, getLocale?.(), { hour: '2-digit', minute: '2-digit' })}`
    : ''
  const label = !needsQuota
    ? (layout.pages.includes('trend') ? t('sidebarQuotaTabTrend') : t('usageTitle'))
    : balanceOnly
      ? `${t('usageBalanceShort')}${accounts.length > 0 ? ` · ${accountName}` : ''}`
      : usage
        ? `${t('usageRollingShort')} ${usage.rolling.percent}% · ${t('usageWeekShort')} ${usage.weekly.percent}% · ${t('usage_monthly')} ${usage.monthly.percent}%${effectiveFailure || stale ? ` · ${t('usageStaleShort')}` : ''}${staleUpdated}${accounts.length > 0 ? ` · ${accountName}` : ''}`
        : `${effectiveFailure ? t('usageUnavailable') : '…'}${accounts.length > 0 ? ` · ${accountName}` : ''}`

  const locale = getLocale?.()
  const account = accounts.find(item => item.apiKeyEnv === activeRef)
  const forecast = useMonthlyForecast(balanceOnly || !hasForecast || stale ? undefined : usage, activeRef,
    JSON.stringify([activeRef, account?.id]))
  const [range, setRange] = useState<AnalyticsRange>('7d')
  const [metric, setMetric] = useState<TrendMetric>('tokens')
  const available = useAnalyticsReady(analyticsReady)
  const { report, failure: trendError, loading: trendLoading, refresh: refreshTrend } = useAccountHistory(
    page === 'trend' && variant === 'sidebar' && !placementChrome?.collapsed && available,
    activeRef, range, readAnalytics,
  )
  const refreshAll = (): void => {
    refresh()
    if (showPool) setPoolRefreshToken(value => value + 1)
    if (page === 'trend') refreshTrend()
  }

  const statusBadge = effectiveFailure
    ? <span className={css.sidebarStatus} role="status" title={effectiveFailure.message}>{t('usageUnavailable')}</span>
    : balanceOnly
      ? <span className={css.sidebarStatus} role="status">{t('usageBalanceShort')}</span>
      : !effectiveFailure && stale && current
        ? <span className={css.sidebarStatus} data-stale="">{t('usageStaleShort')}</span>
        : null

  const dashboard = layout.blocks.includes('dashboard') && readAnalytics
  const footer = dashboard || statusBadge ? <span className={css.sidebarFoot}>
    {dashboard ? <button type="button" className={css.sidebarHistory}
      aria-label={t('sidebarAnalytics')} aria-haspopup="dialog"
      onClick={() => { onAnalyticsOpenChange(true) }}>
      <ChartIcon /><span>{t('analyticsOpen')}</span>{statusBadge === null ? <ChevronRight /> : null}
    </button> : null}
    {statusBadge}
  </span> : null

  const poolSummary = (compact = false) => showPool
    ? <PoolSummary store={usageStore} read={readPool} accounts={accounts} activeRef={activeRef}
      refreshToken={poolRefreshToken} t={t} compact={compact} />
    : null

  if (variant === 'sidebar' && placementChrome?.floating && placementChrome.collapsed) {
    const monthlyTone = !balanceOnly && usage ? windowTone(usage.monthly) : 'normal'
    const tone = balanceOnly ? 'normal' : worstTone(usage?.rolling, usage?.weekly, usage?.monthly)
    const warning = Boolean(effectiveFailure || (!balanceOnly && stale) || tone !== 'normal')
    return <span className={[shared.root, css.sidebarRoot].join(' ')} data-wide="true" ref={rootRef} style={themeStyle(tokens)}>
      <div className={css.sidebarCompactPill} role="group"
        aria-label={`${t('usageTitle')}: ${label}`}
        data-stale={effectiveFailure || (!balanceOnly && stale) ? '' : undefined}
        {...dragSurfaceProps(placementChrome, t)}>
        <span className={shared.pillStatus} data-warning={warning ? '' : undefined} data-level={effectiveFailure || tone === 'limited' ? 'limited' : balanceOnly ? undefined : !usage && !stale ? 'unknown' : undefined} aria-hidden="true" />
        {!balanceOnly && usage ? <span className={css.sidebarCompactReading}>
          <span className={shared.unit}>{t('usageRollingShort')} </span>
          <span className={shared.valTone} data-level={windowTone(usage.rolling)}>{usage.rolling.percent}%</span>
          <span className={shared.sep}> · </span>
          <span className={shared.unit}>{t('usageWeekShort')} </span>
          <span className={shared.valTone} data-level={windowTone(usage.weekly)}>{usage.weekly.percent}%</span>
          {monthlyTone !== 'normal' ? <>
            <span className={shared.sep}> · </span>
            <span className={shared.monthAlert} data-level={monthlyTone}>{t('usageMonthShort')} {usage.monthly.percent}%</span>
          </> : null}
          {!effectiveFailure && stale && current ? <span className={shared.stale}> · {t('usageStaleShort')}</span> : null}
        </span> : <span className={css.sidebarCompactMuted}>
          {balanceOnly ? t('usageBalanceShort') : effectiveFailure ? t('usageUnavailable') : '…'}
        </span>}
        {accounts.length > 1 ? <span className={css.sidebarCompactAccount} title={accountName}>{accountName}</span> : null}
        <span className={css.sidebarCompactActions}>
          <SidebarCollapseToggle chrome={placementChrome} t={t} />
          <SidebarPlacementToggle chrome={placementChrome} t={t} />
        </span>
      </div>
    </span>
  }

  const floating = placementChrome?.floating
  const tools: Record<Layout['tools'][number], React.ReactNode> = {
    logo: <SidebarPlacementTitle iconTitle={t('usageTitle')} />,
    account: onViewAccount ? <SidebarAccountPicker accounts={accounts} activeRef={activeRef} callingRef={callingRef}
      accountName={accountName} fixed={placementChrome?.floating !== true} tokens={tokens}
      onSelect={onViewAccount} onReturnToMain={() => onViewAccount()} t={t} />
      : <span className={css.sidebarBadge} title={accountName}>{accounts.length ? accountName : 'Go'}</span>,
    refresh: <button type="button" className={css.sidebarRefresh} disabled={refreshing}
      aria-label={t(refreshing ? 'usageRefreshing' : 'usageRefresh')}
      title={t(refreshing ? 'usageRefreshing' : 'usageRefresh')}
      onClick={refreshAll}>
      <RefreshIcon />
    </button>,
    float: !floating && placementChrome?.canFloat ? <SidebarPlacementToggle chrome={placementChrome} t={t} /> : null,
    console: <button type="button" className={css.sidebarRefresh} onClick={openConsole}
      title={t('editor_console')} aria-label={t('editor_console')}><NavigationIcon settings={false} /></button>,
    settings: <button type="button" className={css.sidebarRefresh} onClick={openSettings}
      title={t('editor_settings')} aria-label={t('editor_settings')}><NavigationIcon settings /></button>,
  }
  const visibleTools = layout.tools.filter(id => tools[id])
  const tabs = page && layout.pages.length > 1
    ? <SidebarPageTabs page={page} pages={layout.pages} onChange={setPage} t={t} idPrefix={tabBaseId} bottom={quotaStyle === 'gauge'} />
    : null
  const quota = balanceOnly
    ? <p className={css.sidebarSetupText}>{t('usageBalanceOnlyHint')}</p>
    : <QuotaVisual usage={usage} failed={!!effectiveFailure} quotaStyle={quotaStyle} t={t} />
  const trend = <span className={css.sidebarTrendPage}>
    <SidebarTrend report={report} failure={trendError} loading={trendLoading}
      range={range} metric={metric} onRange={setRange} onMetric={setMetric}
      onRetry={refreshTrend} style={quotaStyle}
      t={t} locale={locale} />
  </span>
  const pool = poolSummary(quotaStyle === 'compact')
  const prediction = extras && hasForecast && forecast ? <ForecastPanel forecast={forecast} t={t} compact={quotaStyle === 'compact'} /> : null
  const stage = page ? <span className={css.sidebarStage} data-quota-stage={quotaStyle}
    data-pool={showPool ? '' : undefined} data-auto={custom ? page : undefined}
    role={tabs ? 'tabpanel' : undefined} aria-labelledby={tabs ? `${tabBaseId}-tab-${page}` : undefined}>
    {page === 'quota' ? <span className={css.sidebarQuotaPage}>
      {quota}
      {!custom && pool}
      {!custom && prediction}
    </span> : trend}
  </span> : null
  const blocks = { tabs, content: stage, pool, forecast: prediction, dashboard: footer }
  const visibleBlocks = layout.blocks.filter(id => blocks[id])
  const hasHead = visibleTools.length > 0 || floating
  if (variant === 'sidebar' && !hasHead && !visibleBlocks.length && !statusBadge) return null

  const iconOpensHistory = variant === 'sidebar-icon' && readAnalytics !== undefined
  const Trigger = iconOpensHistory ? 'button' : 'span'
  return <span className={[shared.root, css.sidebarRoot].join(' ')}
    data-wide={String(variant === 'sidebar')} ref={rootRef} style={themeStyle(tokens)}>
    <Trigger type={iconOpensHistory ? 'button' : undefined} role={!iconOpensHistory ? 'group' : undefined}
      ref={iconOpensHistory ? iconRef : undefined}
      className={variant === 'sidebar' ? css.sidebarCard : css.sidebarIcon}
      data-floating={placementChrome?.floating ? '' : undefined}
      data-quota-style={variant === 'sidebar' ? quotaStyle : undefined}
      aria-expanded={iconOpensHistory ? analyticsOpen : undefined}
      aria-haspopup={iconOpensHistory ? 'dialog' : undefined}
      data-stale={effectiveFailure || (!balanceOnly && stale) ? '' : undefined}
      aria-label={iconOpensHistory ? t('sidebarAnalytics') : `${t('usageTitle')}: ${label}`} title={label}
      onClick={iconOpensHistory ? () => { onAnalyticsOpenChange(true) } : undefined}>
      {variant === 'sidebar' ? <>
        {hasHead && <span className={css.sidebarHead} {...dragSurfaceProps(placementChrome, t)}>
          {visibleTools[0] === 'logo' && tools.logo}
          <span className={css.sidebarHeadRight} data-custom={custom ? '' : undefined}>
            {quickTabs ? <SidebarQuickTabs page={page ?? 'quota'} onChange={setPage} t={t} idPrefix={tabBaseId} /> : null}
            {visibleTools.map((id, index) => id === 'logo' && !index ? null : <Fragment key={id}>{tools[id]}</Fragment>)}
            {floating && <>
              <SidebarCollapseToggle chrome={placementChrome} t={t} />
              <SidebarPlacementToggle chrome={placementChrome} t={t} />
            </>}
          </span>
        </span>}
        {navigationFailed && <span role="alert" className={css.sidebarSetupStatus}>{t('settingsNavigationUnavailable')}</span>}
        {(!custom || visibleBlocks.length > 0 || statusBadge) && <span className={css.sidebarCardBody} data-quota-body={quotaStyle}>
          {custom ? <>
            {visibleBlocks.map(id => <Fragment key={id}>{blocks[id]}</Fragment>)}
            {!layout.blocks.includes('dashboard') && statusBadge}
          </> : <>
            {quotaStyle === 'segmented' && tabs}
            {stage}
            {quotaStyle === 'gauge' && tabs}
            {footer}
          </>}
        </span>}
      </> : <ChartIcon />}
    </Trigger>
  </span>
}
