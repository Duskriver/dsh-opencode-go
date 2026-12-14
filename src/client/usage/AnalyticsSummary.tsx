import { cacheHitRateOf, historyMoney, historyNumber } from '../../shared/formatters.ts'
import { USAGE_WINDOWS, type AnalyticsReport, type GoUsage } from '../../shared/contracts.ts'
import { quotaLevel } from './usage-shared.tsx'
import { formatDateTime } from '../format.ts'
import type { Translate } from '../i18n/index.ts'
import css from './AnalyticsDialog.module.css'

export function Kpis({ report, t, locale }: { report: AnalyticsReport; t: Translate; locale?: string }) {
  const c = report.totals
  const days = Math.max(1, report.byDay.length)
  return (
    <section className={css.kpis} aria-label={t('analyticsSubtitle')}>
      <div>
        <span>{t('analyticsRequests')}</span>
        <strong>{historyNumber(c.requests, locale)}</strong>
        <small>
          {t('analyticsDailyAverage')} {historyNumber(String(BigInt(c.requests) / BigInt(days)), locale)} /{' '}
          {t('analyticsPerDay')}
        </small>
      </div>
      <div>
        <span>{t('analyticsTokens')}</span>
        <strong title={historyNumber(c.tokens, locale)}>{historyNumber(c.tokens, locale, true)}</strong>
        <small>
          {report.byModel.length} {t('analyticsModels')} · {report.byDay.filter(d => d.requests !== '0').length}{' '}
          {t('analyticsActiveDays')}
        </small>
      </div>
      <div>
        <span>{t('analyticsCacheHit')}</span>
        <strong>
          {cacheHitRateOf(c).toFixed(1)}
          <em>%</em>
        </strong>
        <small>
          {historyNumber(c.cacheReadTokens, locale, true)} {t('analyticsCacheRead')}
        </small>
      </div>
      <div className={css.amountKpi}>
        <span>{t('analyticsSpend')}</span>
        <strong>{historyMoney(c.costMicroCents, locale)}</strong>
        <small>USD · {t('analyticsKicker')}</small>
      </div>
    </section>
  )
}

export function QuotaStrip({ quota, t, locale }: { quota: GoUsage; t: Translate; locale?: string }) {
  const dateTimeOpts: Intl.DateTimeFormatOptions = {
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }
  return (
    <section className={css.quotaStrip} aria-label={t('analyticsQuota')}>
      <span className={css.quotaTitle}>{t('analyticsQuota')}</span>
      {USAGE_WINDOWS.map(key => {
        const item = quota[key]
        const date = new Date(item.resetsAt)
        const localTime = formatDateTime(date, locale, dateTimeOpts)
        const utcTime = formatDateTime(date, locale, { ...dateTimeOpts, timeZone: 'UTC' })
        const tooltip =
          localTime === utcTime ? `${t('usageResets')} ${utcTime} UTC` : `${t('usageResets')} ${localTime} (${utcTime} UTC)`
        const label = t(`usage_${key}`)
        return (
          <div key={key} className={css.quotaWindow} data-level={quotaLevel(item)} title={tooltip}>
            <span>
              {label}
              <b>{item.percent}%</b>
            </span>
            <progress max={100} value={item.percent} aria-label={label} />
          </div>
        )
      })}
    </section>
  )
}
