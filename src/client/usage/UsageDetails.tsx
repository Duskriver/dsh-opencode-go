import css from './UsagePill.module.css'
import { useSyncExternalStore } from 'react'
import { USAGE_WINDOWS, type GoModel, type GoPlan, type GoUsage } from '../../shared/contracts.ts'
import { formatTokenCount } from '../format.ts'
import { estimateModelQuota } from '../../shared/quota-estimate.ts'
import {
  formatTranslated,
  panelDateTime,
  resetCountdown,
  usageLevel,
  type QuotaSurfaceSharedProps,
} from './usage-shared.tsx'

const noSubscription = () => () => {}
const noCatalog = () => undefined

export function UsageDetails({ usage, t, getLocale, catalog, activeModelId, goPlan }:
  Pick<QuotaSurfaceSharedProps, 't' | 'getLocale' | 'catalog'> & {
    usage: GoUsage
    activeModelId?: string
    goPlan: GoPlan
  }) {
  const catalogState = useSyncExternalStore(catalog?.subscribe ?? noSubscription,
    catalog?.getSnapshot ?? noCatalog, catalog?.getSnapshot ?? noCatalog)
  const catalogModels = catalogState?.status === 'ready' ? catalogState.entries : undefined
  const activeEntry = catalogModels?.find(entry => entry.id === activeModelId)
  return <>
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
    {activeEntry ? <ModelEstimate activeEntry={activeEntry} usage={usage} goPlan={goPlan} t={t} getLocale={getLocale} /> : null}
  </>
}

function ModelEstimate({ activeEntry, usage, goPlan, t, getLocale }: Pick<QuotaSurfaceSharedProps, 't' | 'getLocale'> & {
  activeEntry: GoModel
  usage: GoUsage
  goPlan: GoPlan
}) {
  const estimate = estimateModelQuota({ model: activeEntry, plan: goPlan, usage, nowMs: Date.now() })
  if (estimate?.kind !== 'go' || estimate.remainingRequests === undefined) return null
  const locale = getLocale?.()
  const callText = estimate.limited
    ? t('quotaPillModelLimited')
    : formatTranslated(t, 'quotaPillRemainingCalls', {
      count: formatTokenCount(estimate.remainingRequests, locale),
    })
  return <div className={css.modelSection}>
    <div className={css.modelEstimateRow} data-active="">
      <span className={css.modelEstimateName} title={activeEntry.name ?? activeEntry.id}>
        {activeEntry.name ?? activeEntry.id}
      </span>
      {estimate.isPeak
        ? <span className={css.modelEstimatePeak}
          title={formatTranslated(t, 'quotaPillPeakTitle', { factor: estimate.peakFactor ?? estimate.multiplier })}>
          {t('quotaPillPeakBadge')}
        </span>
        : estimate.peakFactor !== undefined
          ? <span className={css.modelEstimateOffPeak} title={t('quotaPillOffPeakTitle')}>
            {t('quotaPillOffPeakBadge')}
          </span>
          : null}
      <strong className={css.modelEstimateVal}>{callText}</strong>
    </div>
    {estimate.bottleneck ? <div className={css.modelBottleneck}>
      {t(`quotaBottleneck_${estimate.bottleneck}`)}
    </div> : null}
  </div>
}
