import { clampPercent, windowTone } from '../../shared/formatters.ts'
import css from './UsagePill.module.css'
import {
  DEFAULT_USAGE_PANEL_STYLE,
  USAGE_WINDOWS,
  type GoUsage,
  type UsagePanelStyle,
} from '../../shared/contracts.ts'
import { quotaToneStyle } from '../theme/tokens.ts'
import {
  panelDateTime,
  resetCountdown,
  usageLevel,
  type QuotaSurfaceSharedProps,
} from './usage-shared.tsx'
import { SEGMENT_COUNT } from './segments.ts'

export function QuotaSegments({ percent, tone = 'normal', className }: {
  percent: number
  tone?: ReturnType<typeof windowTone>
  className: string
}) {
  const filled = percent === 0 ? 0 : Math.min(SEGMENT_COUNT, Math.max(1, Math.round((percent / 100) * SEGMENT_COUNT)))
  return <span className={className} aria-hidden="true">
    {Array.from({ length: SEGMENT_COUNT }, (_, index) => {
      const active = index < filled
      const opacity = active ? (0.72 + (index / Math.max(1, filled - 1)) * 0.28).toFixed(2) : undefined
      return <span key={index} className={css.segCell}
        data-active={active ? 'true' : undefined}
        data-level={tone === 'normal' ? undefined : tone}
        style={opacity ? { opacity } : undefined} />
    })}
  </span>
}

export function UsageDetails({ usage, t, getLocale, panelStyle = DEFAULT_USAGE_PANEL_STYLE }:
  Pick<QuotaSurfaceSharedProps, 't' | 'getLocale'> & {
    usage: GoUsage
    panelStyle?: UsagePanelStyle
  }) {
  return (
    <div className={css.windows}>
      {USAGE_WINDOWS.map(key => {
        const win = usage[key]
        const tone = windowTone(win)
        const clamped = clampPercent(win.percent)
        const progressClass = [
          usageLevel(win),
          key === 'rolling' ? css.progressRolling : key === 'weekly' ? css.progressWeekly : css.progressMonthly,
        ].filter(Boolean).join(' ')
        const resetText = resetCountdown(win.resetsAt, t)
        return <div className={css.win} style={quotaToneStyle(key)} key={key}>
          <div className={css.meta}>
            <div className={css.metaLeft}>
              <span className={css.winLabelRow}>
                {panelStyle === 'tonal'
                  ? <span className={css.winDot} data-level={tone} aria-hidden="true" />
                  : null}
                <span className={css.winLabel}>{t(`usage_${key}`)}</span>
                {panelStyle === 'tonal' && win.status === 'rate-limited'
                  ? <span className={css.winBadge}>{t('usageLimited')}</span>
                  : null}
              </span>
              <span className={css.winReset} title={`${t('usageResets')} ${panelDateTime(win.resetsAt, getLocale?.())}`}>
                {panelStyle === 'segmented' ? `· ${resetText}` : resetText}
              </span>
            </div>
            <strong className={css.winPercent} data-level={tone === 'normal' ? undefined : tone}>
              <span>{win.percent}</span>
              <span className={css.winPercentUnit}>%</span>
            </strong>
          </div>
          {panelStyle === 'segmented' ? <>
            <progress className={[progressClass, css.srOnly].join(' ')} aria-label={t(`usage_${key}`)} max={100} value={clamped} />
            <QuotaSegments className={css.segBar} percent={clamped} tone={tone} />
          </> : <span className={css.trackWrap}>
            <progress className={progressClass} aria-label={t(`usage_${key}`)} max={100} value={clamped} />
          </span>}
          {win.status === 'rate-limited' && panelStyle !== 'tonal'
            ? <div className={css.limitedText}>{t('usageLimited')}</div>
            : null}
        </div>
      })}
    </div>
  )
}
