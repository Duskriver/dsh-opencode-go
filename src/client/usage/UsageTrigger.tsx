import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { clampPercent, usedPercent, windowTone, worstTone } from '../../shared/formatters.ts'
import shared from './UsagePill.module.css'
import css from './UsageTrigger.module.css'
import {
  DEFAULT_USAGE_PILL_MONTHLY_BORDER,
  type UsagePillMonthlyBorderMode,
  type UsagePillStyle,
  type UsageWindow,
} from '../../shared/contracts.ts'
import { usageLevel } from './usage-shared.tsx'

function ringArc(radius: number, percent: number): { c: string; offset: string } {
  const circumference = 2 * Math.PI * radius
  const clamped = clampPercent(percent)
  const dash = clamped === 0 ? 0 : Math.max(circumference * 0.045, (clamped / 100) * circumference)
  return { c: circumference.toFixed(2), offset: (circumference - dash).toFixed(2) }
}

function MiniRing({ window, role, size = 14, stroke = 2 }: {
  window: UsageWindow; role: 'rolling' | 'weekly'; size?: number; stroke?: number
}) {
  const radius = (size - stroke) / 2
  const center = size / 2
  const tone = windowTone(window)
  const { c, offset } = ringArc(radius, window.percent)
  return <svg className={css.ring} width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
    <circle cx={center} cy={center} r={radius} className={css.ringTrack} strokeWidth={stroke} />
    {window.percent > 0 || window.status === 'rate-limited'
      ? <circle cx={center} cy={center} r={radius} className={css.ringArc} data-role={role}
        data-level={tone} strokeWidth={stroke} strokeDasharray={c} strokeDashoffset={offset} />
      : null}
  </svg>
}

function ConcentricRings({ rolling, weekly, size = 18 }: {
  rolling: UsageWindow; weekly: UsageWindow; size?: number
}) {
  const center = size / 2
  const outerR = center - 2
  const innerR = outerR - 3.1
  const outer = ringArc(outerR, rolling.percent)
  const inner = ringArc(innerR, weekly.percent)
  return <svg className={css.ring} width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
    <circle cx={center} cy={center} r={outerR} className={css.ringTrack} strokeWidth={2} />
    {rolling.percent > 0 || rolling.status === 'rate-limited'
      ? <circle cx={center} cy={center} r={outerR} className={css.ringArc} data-role="rolling"
        data-level={windowTone(rolling)} strokeWidth={2} strokeDasharray={outer.c} strokeDashoffset={outer.offset} />
      : null}
    <circle cx={center} cy={center} r={innerR} className={css.ringTrack} strokeWidth={2} />
    {weekly.percent > 0 || weekly.status === 'rate-limited'
      ? <circle cx={center} cy={center} r={innerR} className={css.ringArc} data-role="weekly"
        data-level={windowTone(weekly)} strokeWidth={2} strokeDasharray={inner.c} strokeDashoffset={inner.offset} />
      : null}
  </svg>
}

interface UsageTriggerContentProps {
  style: UsagePillStyle
  rolling: UsageWindow
  weekly: UsageWindow
  monthly?: UsageWindow
  rollingShort: string
  weekShort: string
  accountName?: string
  stale?: boolean
  staleLabel?: string
  fallback?: boolean
  fallbackLabel?: string
}

function LimitMark({ window }: { window: UsageWindow }) {
  return window.status === 'rate-limited' ? <span className={css.limitMark} aria-hidden="true">!</span> : null
}

function UsageTriggerSuffix({ stale, staleLabel, fallback, fallbackLabel, accountName }: Pick<
  UsageTriggerContentProps, 'stale' | 'staleLabel' | 'fallback' | 'fallbackLabel' | 'accountName'
>) {
  const sepClass = `${shared.sep} ${shared.suffixSep}`
  return <>
    {stale && staleLabel ? <span className={shared.stale}> · {staleLabel}</span> : null}
    {fallback && fallbackLabel ? <span className={shared.fallback}> · {fallbackLabel}</span> : null}
    {accountName ? <><span className={`${sepClass} ${shared.accountSep}`}> · </span><span className={shared.account}>{accountName}</span></> : null}
  </>
}

function monthlyBorderPath(width: number, height: number, stroke: number, radius: number): string {
  const inset = stroke / 2
  const x = inset
  const y = inset
  const w = width - stroke
  const h = height - stroke
  if (w <= 0 || h <= 0) return ''
  const r = Math.max(0.01, Math.min(radius - stroke / 2, w / 2, h / 2))
  const n = (value: number): number => Number(value.toFixed(2))
  return [
    `M ${n(x + w / 2)} ${n(y)}`,
    `L ${n(x + r)} ${n(y)}`,
    `A ${n(r)} ${n(r)} 0 0 0 ${n(x)} ${n(y + r)}`,
    `L ${n(x)} ${n(y + h - r)}`,
    `A ${n(r)} ${n(r)} 0 0 0 ${n(x + r)} ${n(y + h)}`,
    `L ${n(x + w - r)} ${n(y + h)}`,
    `A ${n(r)} ${n(r)} 0 0 0 ${n(x + w)} ${n(y + h - r)}`,
    `L ${n(x + w)} ${n(y + r)}`,
    `A ${n(r)} ${n(r)} 0 0 0 ${n(x + w - r)} ${n(y)}`,
    'Z',
  ].join(' ')
}

export function MonthlyBorder({ monthly, active, track, measureKey }: {
  monthly?: UsageWindow
  active: boolean
  track: boolean
  measureKey?: string
}) {
  const ref = useRef<SVGSVGElement>(null)
  const [size, setSize] = useState<{ width: number; height: number; radius: number | null }>({
    width: 0,
    height: 0,
    radius: null,
  })
  const percent = monthly ? usedPercent(monthly) : 0
  const visible = Boolean(active && monthly && (track || percent > 0))
  const measure = useCallback(() => {
    const node = ref.current
    if (!node) return
    const target = node.parentElement?.querySelector<HTMLElement>('[data-pill-style]') ?? node
    const rect = target.getBoundingClientRect()
    const width = Math.round(rect.width * 100) / 100
    const height = Math.round(rect.height * 100) / 100
    if (width <= 0 || height <= 0) return
    const computed = getComputedStyle(target)
    const parsed = Number.parseFloat(computed.borderTopLeftRadius)
    const radius = Number.isFinite(parsed) ? parsed : Math.min(width, height) / 2
    setSize(previous => previous.width === width && previous.height === height && previous.radius === radius
      ? previous : { width, height, radius })
  }, [])
  useLayoutEffect(() => {
    if (!visible) return
    const node = ref.current
    if (!node) return
    const target = node.parentElement?.querySelector<HTMLElement>('[data-pill-style]') ?? node
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : undefined
    if (observer) {
      try {
        observer.observe(target, { box: 'border-box' })
      } catch {
        observer.observe(target)
      }
    }
    window.addEventListener('resize', measure)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [visible, measure])
  useLayoutEffect(() => {
    if (visible) measure()
  }, [visible, track, measureKey, measure])
  if (!visible || !monthly) return null
  const width = size.width > 0 ? size.width : 120
  const height = size.height > 0 ? size.height : 28
  const radius = size.radius ?? Math.min(width, height) / 2
  const trackPath = monthlyBorderPath(width, height, 1, radius)
  const progressPath = monthlyBorderPath(width, height, 1.5, radius)
  if (!progressPath || !trackPath) return null
  const showGhostTrack = !track && percent > 0
  return <svg ref={ref} className={css.monthlyBorder} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
    {track || showGhostTrack
      ? <path className={css.monthlyTrack} data-ghost={showGhostTrack ? 'true' : undefined} d={trackPath} pathLength={100} />
      : null}
    {percent > 0 ? <path className={css.monthlyProgress} d={progressPath} pathLength={100}
      data-level={windowTone(monthly)} strokeDasharray={`${percent} 100`} /> : null}
  </svg>
}

export function UsageTriggerContent(props: UsageTriggerContentProps) {
  const { style, rolling, weekly, monthly, rollingShort, weekShort, stale, fallback } = props
  const tone = worstTone(rolling, weekly, monthly)
  const warning = Boolean(stale || fallback) || tone !== 'normal'
  const suffix = <UsageTriggerSuffix {...props} />
  if (style === 'concentric') {
    return <>
      <ConcentricRings rolling={rolling} weekly={weekly} />
      <span className={css.reading} data-stale={stale ? '' : undefined}>
        <span className={shared.valTone} data-level={windowTone(rolling)}>{rolling.percent}%<LimitMark window={rolling} /></span>
        <span className={shared.sep}> / </span>
        <span className={shared.valTone} data-level={windowTone(weekly)}>{weekly.percent}%<LimitMark window={weekly} /></span>
      </span>
      {suffix}
    </>
  }
  if (style === 'rings') {
    return <>
      <span className={css.ringsGroup} data-stale={stale ? '' : undefined}>
        <span className={css.ringItem}>
          <MiniRing window={rolling} role="rolling" />
          <span className={`${css.reading} ${shared.valTone}`} data-level={windowTone(rolling)}>
            {rolling.percent}%<LimitMark window={rolling} />
          </span>
        </span>
        <span className={shared.sep}>·</span>
        <span className={css.ringItem}>
          <MiniRing window={weekly} role="weekly" />
          <span className={`${css.reading} ${shared.valTone}`} data-level={windowTone(weekly)}>
            {weekly.percent}%<LimitMark window={weekly} />
          </span>
        </span>
      </span>
      {suffix}
    </>
  }
  if (style === 'bars') {
    return <>
      <span className={css.barsGroup} data-stale={stale ? '' : undefined}>
        <span className={css.barItem}>
          <span className={css.barMeta}>
            <span className={shared.unit}>{rollingShort}</span>
            <span className={`${css.barVal} ${shared.valTone}`} data-level={windowTone(rolling)}>
              {rolling.percent}%<LimitMark window={rolling} />
            </span>
          </span>
          <progress className={[shared.miniProgress, shared.progressRolling, usageLevel(rolling)].filter(Boolean).join(' ')}
            max={100} value={clampPercent(rolling.percent)} aria-hidden="true" />
        </span>
        <span className={css.barItem} data-kind="weekly">
          <span className={css.barMeta}>
            <span className={shared.unit}>{weekShort}</span>
            <span className={`${css.barVal} ${shared.valTone}`} data-level={windowTone(weekly)}>
              {weekly.percent}%<LimitMark window={weekly} />
            </span>
          </span>
          <progress className={[shared.miniProgress, shared.progressWeekly, usageLevel(weekly)].filter(Boolean).join(' ')}
            max={100} value={clampPercent(weekly.percent)} aria-hidden="true" />
        </span>
      </span>
      {suffix}
    </>
  }
  const reading = <>
    <span className={shared.pillStatus} data-warning={warning ? '' : undefined} data-level={tone === 'limited' ? 'limited' : undefined} aria-hidden="true" />
    <span className={css.reading} data-stale={stale ? '' : undefined}>
      <span className={shared.unit}>{rollingShort} </span>{rolling.percent}%
      {' · '}
      <span className={shared.unit}>{weekShort} </span>{weekly.percent}%
    </span>
    {suffix}
  </>
  if (style === 'fill') {
    return <>
      <span className={css.fillTrack} aria-hidden="true">
        <span className={css.fillBar} data-level={windowTone(rolling)} style={{ width: `${clampPercent(rolling.percent)}%` }} />
      </span>
      <span className={css.fillBottomTrack} aria-hidden="true">
        <span className={css.fillBottom} data-level={windowTone(weekly)} style={{ width: `${clampPercent(weekly.percent)}%` }} />
      </span>
      <span className={css.fillContent}>{reading}</span>
    </>
  }
  return reading
}

const PREVIEW_WINDOWS = {
  rolling: { status: 'ok' as const, percent: 24, resetsAt: '2026-11-17T00:00:00Z' },
  weekly: { status: 'ok' as const, percent: 48, resetsAt: '2026-11-24T00:00:00Z' },
}

export function UsageTriggerPreview({
  style, border, monthlyBorder = DEFAULT_USAGE_PILL_MONTHLY_BORDER, rollingShort, weekShort, rolling, weekly, monthly, accountName, className, measureKey,
}: {
  style: UsagePillStyle
  border: boolean
  monthlyBorder?: UsagePillMonthlyBorderMode
  rollingShort: string
  weekShort: string
  rolling?: UsageWindow
  weekly?: UsageWindow
  monthly?: UsageWindow
  accountName?: string
  className?: string
  measureKey?: string
}) {
  const monthlyUsed = monthly ? usedPercent(monthly) : 0
  const monthlyBorderActive = Boolean(monthly && monthlyBorder !== 'off'
    && (monthlyBorder === 'always' || monthlyUsed > 50))
  const monthlyStrokeDrawn = Boolean(monthlyBorderActive && (border || monthlyUsed > 0))
  return <span className={css.previewFrame}>
    <span className={[shared.trigger, !border ? shared.borderless : undefined, className].filter(Boolean).join(' ')}
      data-pill-style={style} data-pill-border={String(border)}
      data-monthly-border={monthlyBorderActive ? '' : undefined}
      data-monthly-stroke={monthlyStrokeDrawn ? '' : undefined}>
      <UsageTriggerContent
        style={style}
        rolling={rolling ?? PREVIEW_WINDOWS.rolling}
        weekly={weekly ?? PREVIEW_WINDOWS.weekly}
        monthly={monthly}
        rollingShort={rollingShort}
        weekShort={weekShort}
        accountName={accountName}
      />
    </span>
    <MonthlyBorder monthly={monthly} active={monthlyBorderActive} track={border}
      measureKey={`${style}:${String(border)}:${measureKey ?? ''}`} />
  </span>
}
