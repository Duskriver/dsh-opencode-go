import { clampPercent, windowTone } from '../../../shared/formatters.ts'
import { USAGE_WINDOWS, type SidebarQuotaStyle, type GoUsage } from '../../../shared/contracts.ts'
import { formatTranslated, resetCountdown, compactResetPhrase, type QuotaSurfaceSharedProps } from '../usage-shared.tsx'

import css from '../SidebarQuota.module.css'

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
