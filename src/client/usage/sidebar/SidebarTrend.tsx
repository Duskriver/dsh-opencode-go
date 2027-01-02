import { useId, useEffect, useState } from 'react'
import { historyMoney, historyNumber } from '../../../shared/formatters.ts'
import { type AnalyticsRange, type SidebarQuotaStyle } from '../../../shared/contracts.ts'
import { utcToday, type DailyReport } from '../use-account-history.ts'
import { dayText } from '../../format.ts'
import { type QuotaSurfaceSharedProps } from '../usage-shared.tsx'

import segCss from '../../Segmented.module.css'
import css from '../SidebarQuota.module.css'

export type TrendMetric = 'tokens' | 'requests' | 'costMicroCents'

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
