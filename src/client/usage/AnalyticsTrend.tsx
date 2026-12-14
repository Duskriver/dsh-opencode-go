import { historyMoney, historyNumber, percentOf } from '../../shared/formatters.ts'
import { useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { AnalyticsDayRow } from '../../shared/contracts.ts'
import { dayText } from '../format.ts'
import type { en, Translate } from '../i18n/index.ts'
import type { AnalyticsMetric } from './analytics-data.ts'
import css from './AnalyticsDialog.module.css'

type TokenPart = (typeof PARTS)[number]
const PARTS = ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens'] as const
const LABELS = {
  inputTokens: 'analyticsInput',
  outputTokens: 'analyticsOutput',
  cacheReadTokens: 'analyticsCacheRead',
  cacheWriteTokens: 'analyticsCacheWrite',
} as const satisfies Record<TokenPart, keyof typeof en>

export function AnalyticsTrend({ days, t, locale }: { days: AnalyticsDayRow[]; t: Translate; locale?: string }) {
  const [mode, setMode] = useState<AnalyticsMetric>('tokens')
  const [active, setActive] = useState<number | null>(null)
  const [pinned, setPinned] = useState<number | null>(null)
  const [hiddenParts, setHiddenParts] = useState<ReadonlySet<TokenPart>>(() => new Set())
  const buttons = useRef<(HTMLButtonElement | null)[]>([])
  const visibleParts = useMemo(() => PARTS.filter(part => !hiddenParts.has(part)), [hiddenParts])
  const togglePart = (part: TokenPart): void => {
    setHiddenParts(previous => {
      const next = new Set(previous)
      if (next.has(part)) {
        next.delete(part)
      } else if (next.size + 1 >= PARTS.length) {
        next.clear()
      } else {
        next.add(part)
      }
      return next
    })
  }
  const dayValues = useMemo(
    () =>
      days.map(day => {
        if (mode !== 'tokens') return BigInt(day[mode])
        return visibleParts.reduce((sum, part) => sum + BigInt(day[part]), 0n)
      }),
    [days, mode, visibleParts],
  )
  const maximum = useMemo(() => dayValues.reduce((max, val) => (val > max ? val : max), 0n), [dayValues])
  const selected = days[active ?? pinned ?? -1]
  const focusDay = (index: number): void => {
    const next = Math.max(0, Math.min(days.length - 1, index))
    setActive(next)
    buttons.current[next]?.focus()
  }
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
      event.stopPropagation()
      setPinned(null)
      setActive(null)
    }
  }
  const formatAxis = (val: bigint): string =>
    mode === 'costMicroCents' ? historyMoney(String(val), locale) : historyNumber(String(val), locale, true)
  const dayLabels = useMemo(
    () =>
      days.map(
        day =>
          `${day.day} · ${historyNumber(day.requests, locale)} ${t('analyticsRequests')} · ${historyNumber(day.tokens, locale)} ${t('analyticsTokens')} · ${historyMoney(day.costMicroCents, locale)}`,
      ),
    [days, locale, t],
  )
  return (
    <section className={css.trend}>
      <div className={css.sectionHead}>
        <div>
          <h2>{t('analyticsByDay')}</h2>
          <p>{t('analyticsTrendHint')}</p>
        </div>
        <div className={css.segmented} role="group" aria-label={t('analyticsByDay')}>
          <button
            type="button"
            aria-pressed={mode === 'tokens'}
            onClick={() => {
              setMode('tokens')
            }}
          >
            {t('analyticsTokensMode')}
          </button>
          <button
            type="button"
            aria-pressed={mode === 'requests'}
            onClick={() => {
              setMode('requests')
            }}
          >
            {t('analyticsRequestsMode')}
          </button>
          <button
            type="button"
            aria-pressed={mode === 'costMicroCents'}
            onClick={() => {
              setMode('costMicroCents')
            }}
          >
            {t('analyticsSpendMode')}
          </button>
        </div>
      </div>
      <div className={css.legend} title={mode === 'tokens' ? t('analyticsLegendHint') : undefined}>
        {mode === 'tokens' ? (
          PARTS.map(part => {
            const visible = !hiddenParts.has(part)
            return (
              <button
                key={part}
                type="button"
                className={css.legendBtn}
                aria-pressed={visible}
                data-hidden={!visible ? 'true' : undefined}
                onClick={() => {
                  togglePart(part)
                }}
              >
                <i data-part={part} />
                {t(LABELS[part])}
              </button>
            )
          })
        ) : mode === 'requests' ? (
          <span>
            <i data-part="requests" />
            {t('analyticsRequests')}
          </span>
        ) : (
          <span>
            <i data-part="costMicroCents" />
            {t('analyticsSpend')}
          </span>
        )}
      </div>
      <div className={css.chartScroll}>
        <div className={css.chart} style={{ minWidth: `${Math.max(380, days.length * 11)}px` }}>
          <div className={css.yAxis}>
            <span>{formatAxis(maximum)}</span>
            <span>{formatAxis(maximum / 2n)}</span>
            <span>{mode === 'costMicroCents' ? historyMoney('0', locale) : '0'}</span>
          </div>
          <div
            className={css.plot}
            role="group"
            aria-label={t('analyticsChartHelp')}
            style={{ gridTemplateColumns: `repeat(${Math.max(1, days.length)}, minmax(3px, 1fr))` }}
            onPointerLeave={() => {
              setActive(pinned)
            }}
          >
            <div className={css.gridlines} aria-hidden="true">
              <i />
              <i />
              <i />
            </div>
            {days.map((day, index) => {
              const value = dayValues[index] ?? 0n
              const valueStr = String(value)
              return (
                <button
                  type="button"
                  key={day.day}
                  ref={node => {
                    buttons.current[index] = node
                  }}
                  className={css.dayBar}
                  data-day={day.day}
                  data-selected={selected?.day === day.day || undefined}
                  aria-pressed={pinned === index}
                  tabIndex={index === (active ?? pinned ?? days.length - 1) ? 0 : -1}
                  aria-label={dayLabels[index]}
                  onPointerEnter={() => {
                    setActive(index)
                  }}
                  onFocus={() => {
                    setActive(index)
                  }}
                  onBlur={() => {
                    setActive(pinned)
                  }}
                  onKeyDown={event => {
                    keyboard(event, index)
                  }}
                  onClick={() => {
                    setPinned(pinned === index ? null : index)
                    setActive(index)
                  }}
                >
                  <span
                    className={css.barStack}
                    style={{ height: `${Math.max(value === 0n ? 0 : 0.6, percentOf(valueStr, maximum))}%` }}
                  >
                    {mode === 'requests' ? (
                      <i data-part="requests" style={{ flex: 1 }} />
                    ) : mode === 'costMicroCents' ? (
                      <i data-part="costMicroCents" style={{ flex: 1 }} />
                    ) : (
                      visibleParts.map(part => (
                        <i key={part} data-part={part} style={{ flex: percentOf(day[part], valueStr) }} />
                      ))
                    )}
                  </span>
                  <span className={css.zeroDot} />
                </button>
              )
            })}
          </div>
          <div className={css.xAxis}>
            <span>{days[0] ? dayText(days[0].day, locale) : '—'}</span>
            <span>{days.length > 2 ? dayText(days[Math.floor(days.length / 2)].day, locale) : ''}</span>
            <span>{days.length > 1 ? dayText(days.at(-1)!.day, locale) : ''}</span>
          </div>
        </div>
      </div>
      <div className={css.dayDetail} aria-live={pinned === null ? 'off' : 'polite'}>
        {selected ? (
          <>
            <div>
              <strong>{dayText(selected.day, locale)}</strong>
              <small>UTC</small>
            </div>
            <span>
              {t('analyticsRequests')}
              <b>{historyNumber(selected.requests, locale)}</b>
            </span>
            {PARTS.map(part => (
              <span key={part} data-dimmed={mode === 'tokens' && hiddenParts.has(part) ? 'true' : undefined}>
                {t(LABELS[part])}
                <b>{historyNumber(selected[part], locale, true)}</b>
              </span>
            ))}
            <span>
              {t('analyticsSpend')}
              <b>{historyMoney(selected.costMicroCents, locale)}</b>
            </span>
          </>
        ) : (
          <p>{t('analyticsSelectDay')}</p>
        )}
      </div>
    </section>
  )
}
