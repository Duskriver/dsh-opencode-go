import { clampPercent } from '../../../shared/formatters.ts'
import { formatTranslated, compactResetPhrase, type QuotaSurfaceSharedProps } from '../usage-shared.tsx'
import { type MonthlyForecast } from './forecast.ts'

import css from '../SidebarQuota.module.css'

export function ForecastSpark({ state, percent, projected }: {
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
