import css from './UsagePill.module.css'
import { USAGE_WINDOWS, type GoUsage } from '../../shared/contracts.ts'
import {
  panelDateTime,
  resetCountdown,
  usageLevel,
  type QuotaSurfaceSharedProps,
} from './usage-shared.tsx'

export function UsageDetails({ usage, t, getLocale }:
  Pick<QuotaSurfaceSharedProps, 't' | 'getLocale'> & { usage: GoUsage }) {
  return (
    <div className={css.windows}>
      {USAGE_WINDOWS.map(key => <div className={css.win} key={key}>
        <div className={css.meta}>
          <span className={css.winLabel}>{t(`usage_${key}`)}</span>
          <span className={css.winReset} title={`${t('usageResets')} ${panelDateTime(usage[key].resetsAt, getLocale?.())}`}>{resetCountdown(usage[key].resetsAt, t)}</span>
          <strong className={css.winPercent}>{usage[key].percent}%</strong>
        </div>
        <progress className={[usageLevel(usage[key]), key === 'rolling' ? css.progressRolling : key === 'weekly' ? css.progressWeekly : css.progressMonthly].filter(Boolean).join(' ')}
          aria-label={t(`usage_${key}`)} max={100} value={Math.min(100, usage[key].percent)} />
        {usage[key].status === 'rate-limited' && <div className={css.limitedText}>{t('usageLimited')}</div>}
      </div>)}
    </div>
  )
}
