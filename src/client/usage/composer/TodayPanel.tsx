import { useEffect, useState } from 'react'
import css from '../ComposerUsage.module.css'
import { dayText } from '../../format.ts'
import { utcToday, type DailyReport } from '../use-account-history.ts'
import { cacheHitRateOf, historyMoney, historyNumber } from '../../../shared/formatters.ts'
import { ChartIcon, type QuotaSurfaceSharedProps } from '../usage-shared.tsx'
import { compactNumber } from './composer-format.ts'

export function TodayPanel({ report, loading, failure, onRetry, t, locale }: {
  report: DailyReport | null
  loading: boolean
  failure: unknown
  onRetry: () => void
  t: QuotaSurfaceSharedProps['t']
  locale?: string
}) {
  const [activeDay, setActiveDay] = useState<number | null>(null)
  useEffect(() => { setActiveDay(null) }, [report])
  if (failure) {
    return <div className={css.error} role="alert">
      <span>{t('composerUsageUnavailable')}</span>
      <button type="button" onClick={onRetry}>{t('composerUsageRetry')}</button>
    </div>
  }
  if (loading && report === null) return <div className={css.empty} role="status"><span className={css.spinner} /><p>{t('composerUsageLoading')}</p></div>
  if (report === null) return <div className={css.empty}><ChartIcon className={css.emptyIcon} /><p>{t('composerUsageUnavailable')}</p></div>
  const today = report.byDay.find(row => row.day === utcToday())
  if (today === undefined) return <div className={css.empty}><ChartIcon className={css.emptyIcon} /><p>{t('composerUsageTodayEmpty')}</p></div>
  const maximum = Math.max(1, ...report.byDay.map(row => Number(row.tokens)))
  const hasInput = BigInt(today.inputTokens) + BigInt(today.cacheReadTokens) + BigInt(today.cacheWriteTokens) > 0n
  const inspected = activeDay !== null ? report.byDay[activeDay] : report.byDay.at(-1)
  return <>
    <div className={css.heroCard}>
      <span className={css.heroLeft}>
        <span className={css.heroLabel}><span className={`${css.scopeDot} ${css.scopeToday}`} aria-hidden="true" />{t('composerUsageTodayTab')} · <small>UTC</small></span>
        <strong className={css.heroValue}>{compactNumber(today.tokens, locale)}<small>tok</small></strong>
      </span>
      <span className={css.heroRight}>
        <strong className={css.costPill}>{historyMoney(today.costMicroCents, locale)}</strong>
        <small className={css.costSub}>{t('composerUsageOfficialCost')}</small>
      </span>
    </div>
    <div className={css.metricGrid}>
      <span><small>{t('composerUsageRequests')}</small><strong>{historyNumber(today.requests, locale)}</strong></span>
      <span><small>{t('composerUsageCacheHit')}</small><strong>{hasInput ? cacheHitRateOf(today).toFixed(1) + '%' : '—'}</strong></span>
      <span><small>{t('composerUsageLast7')}</small><strong>{historyNumber(String(report.totals.tokens), locale, true)}</strong></span>
    </div>
    <div className={css.turnBlock}>
      <span className={css.turnHead}>
        <span>{t('composerUsageLast7')}</span>
        {inspected ? <small className={css.turnReadout}>
          {dayText(inspected.day, locale)} · {compactNumber(inspected.tokens, locale)}
        </small> : <small>UTC</small>}
      </span>
      <div className={css.todayBars} onPointerLeave={() => { setActiveDay(null) }}>
        {report.byDay.map((row, index) => {
          const tokens = Number(row.tokens)
          const label = `${dayText(row.day, locale)} · ${historyNumber(row.tokens, locale)}`
          return <button key={row.day} type="button" className={css.barButton} title={label} aria-label={label}
            data-latest={index === report.byDay.length - 1 ? '' : undefined}
            data-active={activeDay === index ? '' : undefined}
            onPointerEnter={() => { setActiveDay(index) }}
            onFocus={() => { setActiveDay(index) }}
            onBlur={() => { setActiveDay(null) }}>
            {tokens === 0
              ? <em className={css.zeroDot} aria-hidden="true" />
              : <i style={{ height: `${Math.max(4, tokens / maximum * 100)}%` }} />}
          </button>
        })}
      </div>
      <span className={css.chartAxis}>
        <span>{dayText(report.byDay[0]!.day, locale)}</span>
        {report.byDay.length > 2 ? <span>{dayText(report.byDay[Math.floor(report.byDay.length / 2)]!.day, locale)}</span> : <span />}
        <span>{dayText(report.byDay.at(-1)!.day, locale)}</span>
      </span>
    </div>
    <p className={css.note}>{t('composerUsageTodayHint')}</p>
  </>
}
