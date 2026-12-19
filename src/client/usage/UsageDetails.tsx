import type { CSSProperties } from 'react'
import { clampPercent, windowTone } from '../../shared/formatters.ts'
import css from './UsagePill.module.css'
import {
  DEFAULT_USAGE_PANEL_STYLE,
  USAGE_WINDOWS,
  type GoUsage,
  type UsagePanelStyle,
} from '../../shared/contracts.ts'
import {
  panelDateTime,
  resetCountdown,
  usageLevel,
  type QuotaSurfaceSharedProps,
} from './usage-shared.tsx'

const SEGMENT_COUNT = 20

function tonalDotColor(key: typeof USAGE_WINDOWS[number], tone: 'normal' | 'high' | 'limited'): string {
  if (tone === 'limited') return 'var(--go-danger)'
  if (tone === 'high') return 'var(--go-warning)'
  if (key === 'weekly') return 'color-mix(in srgb, var(--go-success) 78%, var(--go-surface))'
  if (key === 'monthly') return 'color-mix(in srgb, var(--go-quota-monthly) 78%, var(--go-surface))'
  return 'color-mix(in srgb, var(--go-accent) 82%, var(--go-surface))'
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
        const filled = clamped === 0 ? 0 : Math.min(SEGMENT_COUNT, Math.max(1, Math.round((clamped / 100) * SEGMENT_COUNT)))
        return <div className={css.win} key={key}>
          <div className={css.meta}>
            <div className={css.metaLeft}>
              <span className={css.winLabelRow}>
                {panelStyle === 'tonal'
                  ? <span className={css.winDot} style={{ '--go-dot-color': tonalDotColor(key, tone) } as CSSProperties} aria-hidden="true" />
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
            <span className={css.segBar} aria-hidden="true">
              {Array.from({ length: SEGMENT_COUNT }, (_, index) => {
                const active = index < filled
                const opacity = active ? (0.72 + (index / Math.max(1, filled - 1)) * 0.28).toFixed(2) : undefined
                return <span key={index} className={css.segCell}
                  data-active={active ? 'true' : undefined}
                  data-level={tone === 'normal' ? undefined : tone}
                  style={opacity ? { opacity } : undefined} />
              })}
            </span>
          </> : <span className={css.trackWrap}>
            <progress className={progressClass} aria-label={t(`usage_${key}`)} max={100} value={clamped} />
            {panelStyle === 'precision' && clamped === 0 && win.status !== 'rate-limited'
              ? <span className={[css.zeroCap, progressClass].join(' ')} aria-hidden="true" />
              : null}
          </span>}
          {win.status === 'rate-limited' && panelStyle !== 'tonal'
            ? <div className={css.limitedText}>{t('usageLimited')}</div>
            : null}
        </div>
      })}
    </div>
  )
}
