import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { isBehindModal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import {
  cacheHitRateOf,
  historyMoney,
  historyNumber,
  niceCeilingBigInt,
  percentOf,
} from '../../shared/formatters.ts'
import type { AnalyticsDayRow } from '../../shared/contracts.ts'
import { dayText, formatDateTime } from '../format.ts'
import type { en, Translate } from '../i18n/index.ts'
import { formatTranslated } from './usage-shared.tsx'
import { AnalyticsIcon } from './AnalyticsIcons.tsx'
import { TOKEN_PARTS, TOKEN_PART_LABELS, type AnalyticsMetric, type TokenPart } from './analytics-data.ts'
import segCss from '../Segmented.module.css'
import css from './AnalyticsDialog.module.css'

function dayAxisText(day: string, dense: boolean, locale?: string): string {
  return dense
    ? formatDateTime(day + 'T00:00:00Z', locale, { month: 'numeric', day: 'numeric', timeZone: 'UTC' })
    : dayText(day, locale)
}

function translateParam(t: Translate, key: keyof typeof en, params: Record<string, unknown>): string {
  return formatTranslated((k, p) => t(k as keyof typeof en, p), key, params)
}

export function AnalyticsTrend({
  days,
  t,
  locale,
}: {
  days: readonly AnalyticsDayRow[]
  t: Translate
  locale?: string
}) {
  const [mode, setMode] = useState<AnalyticsMetric>('tokens')
  const [active, setActive] = useState<number | null>(null)
  const [pinned, setPinned] = useState<number | null>(null)
  const [hiddenParts, setHiddenParts] = useState<ReadonlySet<TokenPart>>(() => new Set())
  const [tooltipLeft, setTooltipLeft] = useState<number>(16)
  const buttons = useRef<(HTMLButtonElement | null)[]>([])
  const trendRef = useRef<HTMLElement | null>(null)
  const chartBodyRef = useRef<HTMLDivElement | null>(null)

  const visibleParts = useMemo(() => TOKEN_PARTS.filter(part => !hiddenParts.has(part)), [hiddenParts])
  const onlyCacheReadHidden = hiddenParts.size === 1 && hiddenParts.has('cacheReadTokens')
  const hasCustomFilter = hiddenParts.size > 0 && !onlyCacheReadHidden

  const togglePart = (part: TokenPart): void => {
    setHiddenParts(previous => {
      const next = new Set(previous)
      if (next.has(part)) {
        next.delete(part)
      } else if (next.size + 1 >= TOKEN_PARTS.length) {
        next.clear()
      } else {
        next.add(part)
      }
      return next
    })
  }

  const toggleExcludeCacheRead = (): void => {
    setHiddenParts(previous => (
      previous.size === 1 && previous.has('cacheReadTokens')
        ? new Set()
        : new Set<TokenPart>(['cacheReadTokens'])
    ))
  }

  const dayValues = useMemo(() => days.map(day => {
    if (mode !== 'tokens') return BigInt(day[mode])
    return visibleParts.reduce((sum, part) => sum + BigInt(day[part]), 0n)
  }), [days, mode, visibleParts])

  const { rawMax, peakIndex } = useMemo(() => {
    let max = 0n
    let idx = 0
    dayValues.forEach((val, i) => {
      if (val > max) {
        max = val
        idx = i
      }
    })
    return { rawMax: max, peakIndex: idx }
  }, [dayValues])

  const ceiling = useMemo(() => niceCeilingBigInt(rawMax), [rawMax])
  const inspectedIndex = active ?? pinned
  const inspectedDay = inspectedIndex === null ? undefined : days[inspectedIndex]
  const pinnedDay = pinned === null ? undefined : days[pinned]

  const positionTooltip = useCallback((index: number): void => {
    const body = chartBodyRef.current
    const bar = buttons.current[index]
    if (!body || !bar) return
    const bodyRect = body.getBoundingClientRect()
    const barRect = bar.getBoundingClientRect()
    if (bodyRect.width <= 0) return
    const ttWidth = 216
    const gap = 12
    const center = barRect.left - bodyRect.left + barRect.width / 2
    let left = center + gap
    if (left + ttWidth > bodyRect.width - 8) {
      left = center - ttWidth - gap
    }
    left = Math.max(8, Math.min(bodyRect.width - ttWidth - 8, left))
    setTooltipLeft(Math.round(left))
  }, [])

  const selectActive = (index: number): void => {
    setActive(index)
    positionTooltip(index)
  }

  const focusDay = (index: number): void => {
    const next = Math.max(0, Math.min(days.length - 1, index))
    selectActive(next)
    buttons.current[next]?.focus()
  }

  useEffect(() => {
    if (pinned === null) return
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.defaultPrevented || event.key !== 'Escape') return
      if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return
      if (isBehindModal(trendRef.current)) return
      event.preventDefault()
      event.stopPropagation()
      setPinned(null)
      setActive(null)
    }
    document.addEventListener('keydown', onKeyDown, { capture: true })
    return () => { document.removeEventListener('keydown', onKeyDown, { capture: true }) }
  }, [pinned])

  const keyboard = (event: KeyboardEvent, index: number): void => {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault()
      focusDay(index + (event.key === 'ArrowLeft' ? -1 : 1))
    }
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      focusDay(event.key === 'Home' ? 0 : days.length - 1)
    }
    if (event.key === 'Escape' && (pinned !== null || active !== null)) {
      event.preventDefault()
      event.stopPropagation()
      setPinned(null)
      setActive(null)
    }
  }

  const formatAxis = (val: bigint): string => (
    mode === 'costMicroCents'
      ? historyMoney(String(val), locale)
      : historyNumber(String(val), locale, true)
  )

  const dayLabels = useMemo(() => days.map(day => (
    `${day.day} · ${historyNumber(day.requests, locale)} ${t('analyticsRequests')} · ${historyNumber(day.tokens, locale)} ${t('analyticsTokens')} · ${historyMoney(day.costMicroCents, locale)}`
  )), [days, locale, t])

  const xTicks = useMemo(() => {
    if (days.length === 0) return ['—']
    if (days.length === 1) return [dayText(days[0]!.day, locale)]
    const count = Math.min(days.length, days.length <= 7 ? days.length : 6)
    const dense = days.length > 7
    const labels: string[] = []
    for (let i = 0; i < count; i += 1) {
      const idx = Math.round((i * (days.length - 1)) / (count - 1))
      labels.push(dayAxisText(days[idx]!.day, dense, locale))
    }
    return labels
  }, [days, locale])

  const yTicks: bigint[] = ceiling > 0n
    ? [ceiling, (ceiling * 2n) / 3n, ceiling / 3n, 0n]
    : [0n, 0n, 0n, 0n]

  const peakMeta = rawMax > 0n && days[peakIndex]
    ? translateParam(t, 'analyticsPeak', { value: formatAxis(rawMax), day: dayText(days[peakIndex]!.day, locale) })
    : ''

  return (
    <section
      ref={trendRef}
      className={css.trend}
      onKeyDown={event => {
        if (event.key === 'Escape' && !event.defaultPrevented && (pinned !== null || active !== null)) {
          event.preventDefault()
          event.stopPropagation()
          setPinned(null)
          setActive(null)
        }
      }}
    >
      <div className={css.sectionHead}>
        <div className={css.sectionTitleGroup}>
          <h2>{t('analyticsByDay')}</h2>
          {peakMeta ? <span className={css.sectionMeta}>{peakMeta}</span> : null}
        </div>
        <div className={`${segCss.track} ${css.segmented}`} role="group" aria-label={t('analyticsByDay')}>
          <button type="button" aria-pressed={mode === 'tokens'} onClick={() => { setMode('tokens') }}>
            {t('analyticsTokensMode')}
          </button>
          <button type="button" aria-pressed={mode === 'requests'} onClick={() => { setMode('requests') }}>
            {t('analyticsRequestsMode')}
          </button>
          <button type="button" aria-pressed={mode === 'costMicroCents'} onClick={() => { setMode('costMicroCents') }}>
            {t('analyticsSpendMode')}
          </button>
        </div>
      </div>

      <div className={css.chartSubbar}>
        <div className={css.legend} title={mode === 'tokens' ? t('analyticsLegendHint') : undefined}>
          {mode === 'tokens'
            ? TOKEN_PARTS.map(part => {
              const visible = !hiddenParts.has(part)
              return (
                <button
                  key={part}
                  type="button"
                  className={css.legendBtn}
                  aria-pressed={visible}
                  data-hidden={!visible ? 'true' : undefined}
                  onClick={() => { togglePart(part) }}
                >
                  <i data-part={part} />
                  {t(TOKEN_PART_LABELS[part])}
                </button>
              )
            })
            : mode === 'requests'
              ? <span><i data-part="requests" />{t('analyticsRequests')}</span>
              : <span><i data-part="costMicroCents" />{t('analyticsSpend')}</span>}
        </div>

        <div className={css.chartSubbarRight}>
          {pinnedDay ? (
            <div className={css.pinnedPill} role="status" aria-live="polite">
              <span>{t('analyticsPinned')} {dayText(pinnedDay.day, locale)}</span>
              <b className={css.pinnedVal}>
                {historyNumber(pinnedDay.requests, locale)} · {historyNumber(pinnedDay.tokens, locale, true)} · {historyMoney(pinnedDay.costMicroCents, locale)}
              </b>
              <button
                type="button"
                className={css.pinnedClear}
                aria-label={t('analyticsClearPin')}
                title={t('analyticsClearPin')}
                onClick={() => { setPinned(null); setActive(null) }}
              >
                <AnalyticsIcon name="close" />
              </button>
            </div>
          ) : null}

          {mode === 'tokens' && hasCustomFilter ? (
            <button
              type="button"
              className={css.quickFilterBtn}
              onClick={() => { setHiddenParts(new Set()) }}
            >
              <span>{t('analyticsShowAllSeries')}</span>
            </button>
          ) : null}

          {mode === 'tokens' ? (
            <button
              type="button"
              className={css.quickFilterBtn}
              aria-pressed={onlyCacheReadHidden}
              title={t('analyticsExcludeCacheReadHint')}
              onClick={toggleExcludeCacheRead}
            >
              <AnalyticsIcon name="filter" />
              <span>{t('analyticsExcludeCacheRead')}</span>
            </button>
          ) : null}
        </div>
      </div>

      <div className={css.chartBody} ref={chartBodyRef}>
        <div className={css.chartScroll}>
          <div className={css.chart} style={{ minWidth: days.length > 45 ? `${days.length * 10}px` : '380px' }}>
            <div className={css.yAxis} aria-hidden="true">
              {yTicks.map((tick, index) => (
                <span key={index}>
                  {index === yTicks.length - 1
                    ? (mode === 'costMicroCents' ? historyMoney('0', locale) : '0')
                    : formatAxis(tick)}
                </span>
              ))}
            </div>
            <div
              className={css.plot}
              role="group"
              aria-label={t('analyticsChartHelp')}
              data-has-hover={inspectedIndex !== null ? 'true' : undefined}
              style={{ gridTemplateColumns: `repeat(${Math.max(1, days.length)}, minmax(3px, 1fr))` }}
              onPointerLeave={() => { setActive(null) }}
            >
              <div className={css.gridlines} aria-hidden="true"><i /><i /><i /><i /></div>
              {days.map((day, index) => {
                const value = dayValues[index] ?? 0n
                const valueStr = String(value)
                const heightPct = value === 0n || ceiling === 0n
                  ? 0
                  : Math.min(100, Math.max(1.2, percentOf(valueStr, ceiling)))
                const isSelected = inspectedIndex === index
                const isPinned = pinned === index
                const isPeak = days.length > 1 && rawMax > 0n && index === peakIndex
                return (
                  <button
                    type="button"
                    key={day.day}
                    ref={node => { buttons.current[index] = node }}
                    className={css.dayBar}
                    data-day={day.day}
                    data-selected={isSelected || undefined}
                    data-pinned={isPinned || undefined}
                    data-peak={isPeak || undefined}
                    aria-pressed={isPinned}
                    tabIndex={index === (active ?? pinned ?? days.length - 1) ? 0 : -1}
                    aria-label={dayLabels[index]}
                    onPointerEnter={() => { selectActive(index) }}
                    onFocus={() => { selectActive(index) }}
                    onBlur={() => { setActive(null) }}
                    onKeyDown={event => { keyboard(event, index) }}
                    onClick={() => {
                      const nextPin = pinned === index ? null : index
                      setPinned(nextPin)
                      selectActive(index)
                    }}
                  >
                    {isPeak ? (
                      <span
                        className={css.peakDot}
                        style={{ insetBlockEnd: `min(calc(${heightPct}% + 4px), calc(100% - 4px))` }}
                        aria-hidden="true"
                      />
                    ) : null}
                    <span className={css.barStack} style={{ height: `${heightPct}%` }}>
                      {value > 0n
                        ? mode === 'requests'
                          ? <i data-part="requests" style={{ flex: 1 }} />
                          : mode === 'costMicroCents'
                            ? <i data-part="costMicroCents" style={{ flex: 1 }} />
                            : visibleParts.map(part => {
                              const partPct = percentOf(day[part], valueStr)
                              return partPct > 0 ? <i key={part} data-part={part} style={{ flex: partPct }} /> : null
                            })
                        : null}
                    </span>
                    {value === 0n ? <span className={css.zeroDot} aria-hidden="true" /> : null}
                  </button>
                )
              })}
            </div>
            <div className={css.xAxis} aria-hidden="true">
              {xTicks.map((label, index) => <span key={index}>{label}</span>)}
            </div>
          </div>
        </div>

        <div
          className={css.chartTooltip}
          role="status"
          aria-live={pinned === null ? 'off' : 'polite'}
          data-visible={active !== null && inspectedDay !== undefined ? 'true' : 'false'}
          style={{ insetInlineStart: `${tooltipLeft}px` }}
        >
          {inspectedDay ? (
            <>
              <div className={css.ttHead}>
                <strong>{dayText(inspectedDay.day, locale)}</strong>
                <small>{pinned === inspectedIndex ? `${t('analyticsPinned')} · ` : ''}UTC</small>
              </div>
              <div className={css.ttRows}>
                <div className={css.ttRow}>
                  <span>{t('analyticsRequests')}</span>
                  <b>{historyNumber(inspectedDay.requests, locale)}</b>
                </div>
                <div className={css.ttRow}>
                  <span>{t('analyticsSpend')}</span>
                  <b>{historyMoney(inspectedDay.costMicroCents, locale)}</b>
                </div>
                <div className={css.ttSep} />
                {TOKEN_PARTS.map(part => (
                  <div
                    key={part}
                    className={css.ttRow}
                    data-dimmed={mode === 'tokens' && hiddenParts.has(part) ? 'true' : undefined}
                  >
                    <span className={css.ttLabel}>
                      <i data-part={part} />
                      {t(TOKEN_PART_LABELS[part])}
                    </span>
                    <b>{historyNumber(inspectedDay[part], locale, true)}</b>
                  </div>
                ))}
                <div className={css.ttSep} />
                <div className={css.ttRow}>
                  <span>{t('analyticsCacheHit')}</span>
                  <b>{cacheHitRateOf(inspectedDay).toFixed(1)}%</b>
                </div>
              </div>
            </>
          ) : null}
        </div>
      </div>
    </section>
  )
}
