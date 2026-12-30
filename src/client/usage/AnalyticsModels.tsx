import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { cacheHitRateOf, formatShare, historyMoney, historyNumber, percentOf } from '../../shared/formatters.ts'
import type { AnalyticsModelRow, AnalyticsTotals } from '../../shared/contracts.ts'
import type { en, Translate } from '../i18n/index.ts'
import { AnalyticsIcon } from './AnalyticsIcons.tsx'
import { TOKEN_PARTS, TOKEN_PART_LABELS, type AnalyticsMetric } from './analytics-data.ts'
import segCss from '../Segmented.module.css'
import css from './AnalyticsDialog.module.css'

type SortField = keyof AnalyticsTotals | 'cacheHitRate' | 'share'

const MODEL_COLOR_VARS = [
  'var(--go-model-0)',
  'var(--go-model-1)',
  'var(--go-model-2)',
  'var(--go-model-3)',
  'var(--go-model-4)',
  'var(--go-model-5)',
] as const

const METRIC_LABELS = {
  tokens: 'analyticsTokens',
  requests: 'analyticsRequests',
  costMicroCents: 'analyticsSpend',
} as const satisfies Record<AnalyticsMetric, keyof typeof en>

function compareModels(a: AnalyticsModelRow, b: AnalyticsModelRow, field: Exclude<SortField, 'share'>, asc = false): number {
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
  const [sort, setSort] = useState<{ field: SortField; ascending: boolean }>({ field: 'tokens', ascending: false })
  const [fullColumns, setFullColumns] = useState(false)
  const [expandedKey, setExpandedKey] = useState<string | null>(null)
  const [focusedKey, setFocusedKey] = useState<string | null>(null)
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
      return () => { observer.disconnect() }
    }
    window.addEventListener('resize', updateScrollEdges)
    return () => { window.removeEventListener('resize', updateScrollEdges) }
  }, [updateScrollEdges, rows.length, fullColumns])

  const ranked = useMemo(() => [...rows].sort((a, b) => compareModels(a, b, metric)), [rows, metric])
  const colorMap = useMemo(() => {
    const map = new Map<string, string>()
    ranked.forEach((row, index) => {
      map.set(JSON.stringify([row.provider, row.model]), MODEL_COLOR_VARS[index % MODEL_COLOR_VARS.length]!)
    })
    return map
  }, [ranked])

  const sortedRows = useMemo(() => {
    const effectiveField: Exclude<SortField, 'share'> = sort.field === 'share' ? metric : sort.field
    if (effectiveField === metric && !sort.ascending) return ranked
    return [...rows].sort((a, b) => compareModels(a, b, effectiveField, sort.ascending))
  }, [rows, sort.field, sort.ascending, metric, ranked])

  const toggleSort = (field: SortField): void => {
    setSort(previous => ({ field, ascending: previous.field === field ? !previous.ascending : false }))
  }

  const toggleExpanded = (rowKey: string): void => {
    setExpandedKey(current => (current === rowKey ? null : rowKey))
  }

  const sortIndicator = (field: SortField): string => (sort.field === field ? (sort.ascending ? ' ↑' : ' ↓') : '')
  const ariaSort = (field: SortField): 'ascending' | 'descending' | 'none' => (
    sort.field === field ? (sort.ascending ? 'ascending' : 'descending') : 'none'
  )

  const colSpan = fullColumns ? 10 : 6
  const topChips = ranked.slice(0, 5)

  return (
    <section className={css.models} aria-label={t('analyticsByModel')}>
      <div className={css.sectionHead}>
        <div className={css.sectionTitleGroup}>
          <h2>{t('analyticsByModel')}</h2>
          <span className={css.sectionMeta}>{rows.length} {t(rows.length === 1 ? 'analyticsModelOne' : 'analyticsModels')} · {t('analyticsClickRowHint')}</span>
        </div>
        <div className={css.sectionActions}>
          <div className={`${segCss.track} ${css.segmented}`} role="group" aria-label={t('analyticsByModel')}>
            {(['tokens', 'requests', 'costMicroCents'] as const).map(value => (
              <button
                type="button"
                key={value}
                aria-pressed={metric === value}
                onClick={() => {
                  setMetric(value)
                  setSort({ field: value, ascending: false })
                }}
              >
                {t(METRIC_LABELS[value])}
              </button>
            ))}
          </div>
          <button
            type="button"
            className={css.densityButton}
            aria-pressed={fullColumns}
            onClick={() => { setFullColumns(value => !value) }}
          >
            {fullColumns ? t('analyticsCompactFields') : t('analyticsAllFields')}
          </button>
        </div>
      </div>

      <div className={css.distStrip}>
        <div
          className={css.distBar}
          data-has-focus={focusedKey !== null ? 'true' : undefined}
          onPointerLeave={() => { setFocusedKey(null) }}
        >
          {ranked.map(row => {
            const rowKey = JSON.stringify([row.provider, row.model])
            const pct = percentOf(row[metric], totals[metric])
            if (pct <= 0) return null
            const color = colorMap.get(rowKey)!
            return (
              <button
                type="button"
                key={rowKey}
                className={css.distSeg}
                data-focused={focusedKey === rowKey ? 'true' : undefined}
                aria-pressed={expandedKey === rowKey}
                aria-label={`${row.model} ${formatShare(pct)}`}
                title={`${row.model} (${row.provider}): ${formatShare(pct)}`}
                style={{ flex: `${Math.max(0.6, pct)} 0 0`, background: color }}
                onPointerEnter={() => { setFocusedKey(rowKey) }}
                onClick={() => { toggleExpanded(rowKey) }}
              />
            )
          })}
        </div>
        <div className={css.distSummary} onPointerLeave={() => { setFocusedKey(null) }}>
          {topChips.map(row => {
            const rowKey = JSON.stringify([row.provider, row.model])
            const pct = percentOf(row[metric], totals[metric])
            const color = colorMap.get(rowKey)!
            return (
              <button
                type="button"
                key={rowKey}
                className={css.distChip}
                data-focused={focusedKey === rowKey ? 'true' : undefined}
                aria-pressed={expandedKey === rowKey}
                onPointerEnter={() => { setFocusedKey(rowKey) }}
                onClick={() => { toggleExpanded(rowKey) }}
              >
                <i style={{ background: color }} />
                <span>{row.model}</span>
                <small>{formatShare(pct)}</small>
              </button>
            )
          })}
        </div>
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
          <table className={css.modelTable} data-dense={fullColumns ? 'full' : 'compact'}>
            <caption className={css.srOnly}>{t('analyticsDetails')}</caption>
            <thead>
              <tr>
                <th scope="col" className={css.stickyCol}>{t('analyticsModel')}</th>
                {!fullColumns ? (
                  <th scope="col" aria-sort={ariaSort('share')}>
                    <button type="button" onClick={() => { toggleSort('share') }}>
                      {t('analyticsModelShare')}{sortIndicator('share')}
                    </button>
                  </th>
                ) : null}
                <th scope="col" aria-sort={ariaSort('requests')}>
                  <button type="button" onClick={() => { toggleSort('requests') }}>
                    {t('analyticsRequests')}{sortIndicator('requests')}
                  </button>
                </th>
                <th scope="col" aria-sort={ariaSort('tokens')}>
                  <button type="button" onClick={() => { toggleSort('tokens') }}>
                    {t('analyticsTotalTokens')}{sortIndicator('tokens')}
                  </button>
                </th>
                {fullColumns ? (
                  <>
                    <th scope="col" aria-sort={ariaSort('inputTokens')}>
                      <button type="button" onClick={() => { toggleSort('inputTokens') }}>
                        {t('analyticsInput')}{sortIndicator('inputTokens')}
                      </button>
                    </th>
                    <th scope="col" aria-sort={ariaSort('outputTokens')}>
                      <button type="button" onClick={() => { toggleSort('outputTokens') }}>
                        {t('analyticsOutput')}{sortIndicator('outputTokens')}
                      </button>
                    </th>
                    <th scope="col" aria-sort={ariaSort('cacheReadTokens')}>
                      <button type="button" onClick={() => { toggleSort('cacheReadTokens') }}>
                        {t('analyticsCacheRead')}{sortIndicator('cacheReadTokens')}
                      </button>
                    </th>
                    <th scope="col" aria-sort={ariaSort('cacheWriteTokens')}>
                      <button type="button" onClick={() => { toggleSort('cacheWriteTokens') }}>
                        {t('analyticsCacheWrite')}{sortIndicator('cacheWriteTokens')}
                      </button>
                    </th>
                  </>
                ) : null}
                <th scope="col" aria-sort={ariaSort('cacheHitRate')}>
                  <button type="button" onClick={() => { toggleSort('cacheHitRate') }}>
                    {t('analyticsCacheHit')}{sortIndicator('cacheHitRate')}
                  </button>
                </th>
                <th scope="col" aria-sort={ariaSort('costMicroCents')}>
                  <button type="button" onClick={() => { toggleSort('costMicroCents') }}>
                    {t('analyticsSpend')}{sortIndicator('costMicroCents')}
                  </button>
                </th>
                {fullColumns ? (
                  <th scope="col" aria-sort={ariaSort('share')}>
                    <button type="button" onClick={() => { toggleSort('share') }}>
                      {t('analyticsModelShare')}{sortIndicator('share')}
                    </button>
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody onPointerLeave={() => { setFocusedKey(null) }}>
              {sortedRows.map(row => {
                const rowKey = JSON.stringify([row.provider, row.model])
                const pct = percentOf(row[metric], totals[metric])
                const color = colorMap.get(rowKey)!
                const isExpanded = expandedKey === rowKey
                const isFocused = focusedKey === rowKey
                const reqs = BigInt(row.requests)
                const avgTokens = reqs > 0n ? BigInt(row.tokens) / reqs : 0n
                const nonCacheTokens = BigInt(row.inputTokens) + BigInt(row.outputTokens)
                const swatchStyle = { '--go-swatch': color } as CSSProperties

                return (
                  <Fragment key={rowKey}>
                    <tr
                      className={css.modelRow}
                      data-highlighted={isExpanded ? 'true' : undefined}
                      data-focused={isFocused ? 'true' : undefined}
                      tabIndex={0}
                      aria-expanded={isExpanded}
                      onPointerEnter={() => { setFocusedKey(rowKey) }}
                      onClick={() => { toggleExpanded(rowKey) }}
                      onKeyDown={event => {
                        if (event.key !== 'Enter' && event.key !== ' ') return
                        event.preventDefault()
                        toggleExpanded(rowKey)
                      }}
                    >
                      <th scope="row" className={css.stickyCol}>
                        <div className={css.modelCell} style={swatchStyle}>
                          <span className={css.rowChevron} aria-hidden="true">
                            <AnalyticsIcon name="chevronRight" />
                          </span>
                          <span className={css.modelSwatch} aria-hidden="true" />
                          <div className={css.modelIdentity}>
                            <strong>{row.model}</strong>
                            <small>{row.provider}</small>
                          </div>
                        </div>
                      </th>
                      {!fullColumns ? (
                        <td>
                          <span className={css.shareCell}>
                            <span className={css.rankTrack} aria-hidden="true">
                              <i style={{ width: `${Math.max(pct > 0 ? 2 : 0, Math.min(100, pct))}%`, background: color }} />
                            </span>
                            <span className={css.sharePct}>{formatShare(pct)}</span>
                          </span>
                        </td>
                      ) : null}
                      <td className={metric === 'requests' ? css.cellPrimary : undefined} title={historyNumber(row.requests, locale)}>
                        {historyNumber(row.requests, locale)}
                      </td>
                      <td className={metric === 'tokens' ? css.cellPrimary : undefined} title={historyNumber(row.tokens, locale)}>
                        {historyNumber(row.tokens, locale, true)}
                      </td>
                      {fullColumns ? (
                        <>
                          <td title={historyNumber(row.inputTokens, locale)}>{historyNumber(row.inputTokens, locale, true)}</td>
                          <td title={historyNumber(row.outputTokens, locale)}>{historyNumber(row.outputTokens, locale, true)}</td>
                          <td title={historyNumber(row.cacheReadTokens, locale)}>{historyNumber(row.cacheReadTokens, locale, true)}</td>
                          <td title={historyNumber(row.cacheWriteTokens, locale)}>{historyNumber(row.cacheWriteTokens, locale, true)}</td>
                        </>
                      ) : null}
                      <td>{cacheHitRateOf(row).toFixed(1)}%</td>
                      <td className={metric === 'costMicroCents' ? css.cellPrimary : undefined}>
                        {historyMoney(row.costMicroCents, locale)}
                      </td>
                      {fullColumns ? <td><span className={css.sharePct}>{formatShare(pct)}</span></td> : null}
                    </tr>

                    {isExpanded ? (
                      <tr className={css.drawerRow}>
                        <td colSpan={colSpan}>
                          <div className={css.drawerInner}>
                            {TOKEN_PARTS.map(part => (
                              <div key={part} className={css.drawerStat}>
                                <span className={css.drawerLabel}>
                                  <i data-part={part} />
                                  {t(TOKEN_PART_LABELS[part])}
                                </span>
                                <b title={historyNumber(row[part], locale)}>{historyNumber(row[part], locale, true)}</b>
                              </div>
                            ))}
                            <div className={css.drawerStat}>
                              <span className={css.drawerLabel}>{t('analyticsNonCache')}</span>
                              <b title={historyNumber(String(nonCacheTokens), locale)}>
                                {historyNumber(String(nonCacheTokens), locale, true)}
                              </b>
                            </div>
                            <div className={css.drawerStat}>
                              <span className={css.drawerLabel}>{t('analyticsAvgPerReq')}</span>
                              <b title={historyNumber(String(avgTokens), locale)}>
                                {historyNumber(String(avgTokens), locale, true)}
                              </b>
                            </div>
                          </div>
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  )
}
