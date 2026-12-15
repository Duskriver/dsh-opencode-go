import { cacheHitRateOf, historyMoney, historyNumber, percentOf } from '../../shared/formatters.ts'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AnalyticsModelRow, AnalyticsTotals } from '../../shared/contracts.ts'
import type { en, Translate } from '../i18n/index.ts'
import css from './AnalyticsDialog.module.css'

type SortField = keyof AnalyticsTotals | 'cacheHitRate'
function compareModels(a: AnalyticsModelRow, b: AnalyticsModelRow, field: SortField, asc = false): number {
  const left = field === 'cacheHitRate' ? cacheHitRateOf(a) : BigInt(a[field])
  const right = field === 'cacheHitRate' ? cacheHitRateOf(b) : BigInt(b[field])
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
  const [sort, setSort] = useState<{ field: SortField; ascending: boolean }>({ field: 'tokens', ascending: false })
  const [scrollEdge, setScrollEdge] = useState<{ left: boolean; right: boolean }>({ left: false, right: false })
  const tableScrollRef = useRef<HTMLDivElement | null>(null)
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
  const sortedRows = useMemo(() => [...rows].sort((a, b) => compareModels(a, b, sort.field, sort.ascending)),
    [rows, sort.field, sort.ascending])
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
  return (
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
              {sortedRows.map(row => (
                <tr key={JSON.stringify([row.provider, row.model])}>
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
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  )
}
