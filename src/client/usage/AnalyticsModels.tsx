import { cacheHitRateOf, historyMoney, historyNumber, percentOf } from '../../shared/formatters.ts'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AnalyticsModelRow, AnalyticsTotals } from '../../shared/contracts.ts'
import type { en, Translate } from '../i18n/index.ts'
import type { AnalyticsMetric } from './analytics-data.ts'
import css from './AnalyticsDialog.module.css'

type SortField = keyof AnalyticsTotals | 'cacheHitRate'
function metricText(row: AnalyticsTotals, metric: AnalyticsMetric, locale?: string): string {
  return metric === 'costMicroCents' ? historyMoney(row[metric], locale) : historyNumber(row[metric], locale, true)
}

function compareModels(a: AnalyticsModelRow, b: AnalyticsModelRow, field: SortField, asc = false): number {
  if (field === 'cacheHitRate') {
    const left = cacheHitRateOf(a)
    const right = cacheHitRateOf(b)
    return (
      (left === right ? a.model.localeCompare(b.model) || a.provider.localeCompare(b.provider) : left > right ? -1 : 1) *
      (asc ? -1 : 1)
    )
  }
  const left = BigInt(a[field])
  const right = BigInt(b[field])
  return (
    (left === right ? a.model.localeCompare(b.model) || a.provider.localeCompare(b.provider) : left > right ? -1 : 1) *
    (asc ? -1 : 1)
  )
}

export function AnalyticsModels({
  rows,
  totals,
  t,
  locale,
}: {
  rows: AnalyticsModelRow[]
  totals: AnalyticsTotals
  t: Translate
  locale?: string
}) {
  const [metric, setMetric] = useState<AnalyticsMetric>('tokens')
  const [expanded, setExpanded] = useState(false)
  const [sort, setSort] = useState<{ field: SortField; ascending: boolean }>({ field: 'tokens', ascending: false })
  const [highlightedKey, setHighlightedKey] = useState<string | null>(null)
  const [scrollEdge, setScrollEdge] = useState<{ left: boolean; right: boolean }>({ left: false, right: false })
  const tableScrollRef = useRef<HTMLDivElement | null>(null)
  const rowRefs = useRef(new Map<string, HTMLTableRowElement>())
  const updateScrollEdges = useCallback((): void => {
    const el = tableScrollRef.current
    if (!el) return
    const left = el.scrollLeft > 1
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1
    setScrollEdge(previous => (previous.left === left && previous.right === right ? previous : { left, right }))
  }, [])
  useEffect(() => {
    updateScrollEdges()
    const el = tableScrollRef.current
    if (!el) return
    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(updateScrollEdges)
      observer.observe(el)
      return () => {
        observer.disconnect()
      }
    }
    window.addEventListener('resize', updateScrollEdges)
    return () => {
      window.removeEventListener('resize', updateScrollEdges)
    }
  }, [updateScrollEdges, rows.length])
  const ranked = useMemo(() => [...rows].sort((a, b) => compareModels(a, b, metric)), [rows, metric])
  const visible = useMemo(() => (expanded ? ranked : ranked.slice(0, 6)), [expanded, ranked])
  const sortedRows = useMemo(() => {
    if (sort.field === metric && !sort.ascending) return ranked
    return [...rows].sort((a, b) => compareModels(a, b, sort.field, sort.ascending))
  }, [rows, sort.field, sort.ascending, metric, ranked])
  const fields = [
    ['requests', 'analyticsRequests'],
    ['tokens', 'analyticsTokens'],
    ['inputTokens', 'analyticsInput'],
    ['outputTokens', 'analyticsOutput'],
    ['cacheReadTokens', 'analyticsCacheRead'],
    ['cacheWriteTokens', 'analyticsCacheWrite'],
    ['cacheHitRate', 'analyticsCacheHit'],
    ['costMicroCents', 'analyticsSpend'],
  ] as const satisfies ReadonlyArray<readonly [SortField, keyof typeof en]>
  const METRIC_LABELS = {
    tokens: 'analyticsTokens',
    requests: 'analyticsRequests',
    costMicroCents: 'analyticsSpend',
  } as const satisfies Record<AnalyticsMetric, keyof typeof en>
  const selectRankModel = (rowKey: string): void => {
    const next = highlightedKey === rowKey ? null : rowKey
    setHighlightedKey(next)
    if (next !== null) {
      rowRefs.current.get(next)?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
    }
  }
  return (
    <>
      <section className={css.models}>
        <div className={css.sectionHead}>
          <div>
            <h2>{t('analyticsByModel')}</h2>
            <p>{t('analyticsRankingHint')}</p>
          </div>
          <div className={css.segmented} role="group" aria-label={t('analyticsByModel')}>
            {(['tokens', 'requests', 'costMicroCents'] as const).map(value => (
              <button
                type="button"
                key={value}
                aria-pressed={metric === value}
                onClick={() => {
                  setMetric(value)
                }}
              >
                {t(METRIC_LABELS[value])}
              </button>
            ))}
          </div>
        </div>
        <div className={css.rankList}>
          {visible.map((row, index) => {
            const rowKey = JSON.stringify([row.provider, row.model])
            const active = highlightedKey === rowKey
            return (
              <button
                type="button"
                key={rowKey}
                className={css.rankRow}
                aria-pressed={active}
                data-highlighted={active ? 'true' : undefined}
                onClick={() => {
                  selectRankModel(rowKey)
                }}
              >
                <span className={css.rankIndex}>{String(index + 1).padStart(2, '0')}</span>
                <span className={css.rankIdentity}>
                  <span>{row.model}</span>
                  <small>{row.provider}</small>
                </span>
                <span className={css.rankTrack}>
                  <i style={{ width: `${percentOf(row[metric], ranked[0]?.[metric] ?? '0')}%` }} />
                </span>
                <b>{metricText(row, metric, locale)}</b>
                <small>{percentOf(row[metric], totals[metric]).toFixed(1)}%</small>
              </button>
            )
          })}
        </div>
        {rows.length > 6 ? (
          <button
            type="button"
            className={css.expandButton}
            onClick={() => {
              setExpanded(value => !value)
            }}
          >
            {expanded ? t('analyticsFewerModels') : `${t('analyticsAllModels')} (${rows.length})`}
          </button>
        ) : null}
      </section>
      <section className={css.details}>
        <div className={css.sectionHead}>
          <h2>{t('analyticsDetails')}</h2>
          <span>
            {rows.length} {t('analyticsModels')}
          </span>
        </div>
        <div
          className={css.tableWrap}
          data-scroll-left={scrollEdge.left ? 'true' : undefined}
          data-scroll-right={scrollEdge.right ? 'true' : undefined}
        >
          <div
            ref={tableScrollRef}
            className={css.tableScroll}
            tabIndex={0}
            role="region"
            aria-label={t('analyticsDetails')}
            onScroll={updateScrollEdges}
          >
            <table>
              <thead>
                <tr>
                  <th scope="col" className={css.stickyCol}>
                    {t('analyticsModel')}
                  </th>
                  {fields.map(([field, label]) => (
                    <th
                      key={field}
                      scope="col"
                      aria-sort={sort.field === field ? (sort.ascending ? 'ascending' : 'descending') : 'none'}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setSort({ field, ascending: sort.field === field ? !sort.ascending : false })
                        }}
                      >
                        {t(label)}
                        {sort.field === field ? (sort.ascending ? ' ↑' : ' ↓') : ''}
                      </button>
                    </th>
                  ))}
                  <th scope="col">{t('analyticsShare')}</th>
                </tr>
              </thead>
              <tbody>
                {sortedRows.map(row => {
                  const rowKey = JSON.stringify([row.provider, row.model])
                  const active = highlightedKey === rowKey
                  return (
                    <tr
                      key={rowKey}
                      data-highlighted={active ? 'true' : undefined}
                      tabIndex={0}
                      ref={node => {
                        if (node) rowRefs.current.set(rowKey, node)
                        else rowRefs.current.delete(rowKey)
                      }}
                      onClick={() => {
                        setHighlightedKey(current => (current === rowKey ? null : rowKey))
                      }}
                      onKeyDown={event => {
                        if (event.key !== 'Enter' && event.key !== ' ') return
                        event.preventDefault()
                        setHighlightedKey(current => (current === rowKey ? null : rowKey))
                      }}
                    >
                      <th scope="row" className={css.stickyCol}>
                        <strong>{row.model}</strong>
                        <small>{row.provider}</small>
                      </th>
                      {fields.map(([field]) => {
                        if (field === 'cacheHitRate') {
                          return <td key={field}>{cacheHitRateOf(row).toFixed(1)}%</td>
                        }
                        return (
                          <td
                            key={field}
                            title={field === 'costMicroCents' ? undefined : historyNumber(row[field], locale)}
                          >
                            {field === 'costMicroCents'
                              ? historyMoney(row[field], locale)
                              : historyNumber(row[field], locale, true)}
                          </td>
                        )
                      })}
                      <td>{percentOf(row.tokens, totals.tokens).toFixed(1)}%</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </div>
      </section>
    </>
  )
}
