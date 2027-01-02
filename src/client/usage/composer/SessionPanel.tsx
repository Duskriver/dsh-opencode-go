import { useEffect, useState } from 'react'
import css from '../ComposerUsage.module.css'
import { type SessionUsageBranchRow, type SessionUsageReport } from '../../../shared/contracts.ts'
import { formatDateTime } from '../../format.ts'
import { historyMoney, historyNumber } from '../../../shared/formatters.ts'
import { ChartIcon, ChevronRight, formatTranslated, type QuotaSurfaceSharedProps } from '../usage-shared.tsx'
import { fallbackBucket, hasTaskBranches, compactNumber, computeShareSegments, formatGap, type ShareSegment } from './composer-format.ts'

const INITIAL_VISIBLE_BRANCHES = 5
const SHARE_SEGMENT_CLASS: Record<ShareSegment['key'], string> = {
  main: css.segMain,
  team: css.segTeam,
  subagent: css.segSubagent,
}

function BarSpark({ turns, label, t, locale, activeIndex, onActiveIndex }: {
  turns: readonly { turn: number; tokens: number }[]
  label: string
  t: QuotaSurfaceSharedProps['t']
  locale?: string
  activeIndex: number | null
  onActiveIndex: (index: number | null) => void
}) {
  const max = turns.reduce((top, row) => row.tokens > top ? row.tokens : top, 0)
  if (max <= 0) return null
  return <div className={css.spark} role="img" aria-label={label} onPointerLeave={() => { onActiveIndex(null) }}>
    {turns.map((row, index) => {
      const text = `${formatTranslated(t, 'composerUsageTurnLabel', { turn: row.turn })} · ${compactNumber(row.tokens, locale)}`
      return <button key={row.turn} type="button" className={css.barButton} title={text} aria-label={text}
        data-latest={index === turns.length - 1 ? '' : undefined}
        data-active={activeIndex === index ? '' : undefined}
        onPointerEnter={() => { onActiveIndex(index) }}
        onFocus={() => { onActiveIndex(index) }}
        onBlur={() => { onActiveIndex(null) }}>
        {row.tokens === 0
          ? <em className={css.zeroDot} aria-hidden="true" />
          : <i style={{ height: `${Math.max(4, row.tokens / max * 100)}%` }} />}
      </button>
    })}
  </div>
}

function CostHero({ microCents, peakExtraMicroCents, complete, t, locale }: {
  microCents?: number
  peakExtraMicroCents?: number
  complete: boolean
  t: QuotaSurfaceSharedProps['t']
  locale?: string
}) {
  if (microCents === undefined) {
    return <span className={css.heroRight}><small className={css.costSub}>{t('composerUsageNoCost')}</small></span>
  }
  const hasPeak = peakExtraMicroCents !== undefined && peakExtraMicroCents > 0
  const baseMicroCents = hasPeak ? Math.max(0, microCents - peakExtraMicroCents) : microCents
  const peakText = hasPeak ? formatTranslated(t, 'composerUsagePeakExtra', {
    peak: historyMoney(String(peakExtraMicroCents), locale),
    base: historyMoney(String(baseMicroCents), locale),
  }) : undefined
  return <span className={css.heroRight}>
    <span className={css.costRow}>
      <strong className={css.costPill} data-incomplete={!complete ? '' : undefined}>
        ≈ {historyMoney(String(microCents), locale)}{complete ? '' : '*'}
      </strong>
      {peakText ? <span className={css.peakBadge} title={peakText}>{t('composerUsagePeakBadge')}</span> : null}
    </span>
    <small className={css.costSub}>{complete ? t('composerUsageEstimateHint') : t('composerUsagePartialCost')}</small>
    {peakText ? <span className={css.srOnly}>{peakText}</span> : null}
  </span>
}

function BranchRow({ branch, onDrill, drillBlockedTitle, t, locale }: {
  branch: SessionUsageBranchRow
  onDrill?: (branch: SessionUsageBranchRow) => void
  drillBlockedTitle?: string
  t: QuotaSurfaceSharedProps['t']
  locale?: string
}) {
  const unavailable = branch.status === 'external' || branch.status === 'missing'
  const display = branch.name || branch.label || branch.sessionId
  const taskBadge = branch.taskStatus === 'in_progress'
    ? { text: t('composerUsageTaskInProgress'), className: `${css.badge} ${css.badgeAccent}` }
    : branch.taskStatus === 'pending'
      ? { text: t('composerUsageTaskPending'), className: css.badge }
      : branch.taskStatus === 'completed'
        ? { text: t('composerUsageTaskCompleted'), className: `${css.badge} ${css.badgeSuccess}` }
        : undefined
  const content = <>
    <span className={css.branchMain}>
      <span className={css.branchNameLine}>
        <span className={css.branchName} title={branch.label && branch.name ? `${branch.name} · ${branch.label}` : display}>{display}</span>
      </span>
      {(taskBadge || branch.descendantCount > 0 || branch.status === 'running' || unavailable) ? <span className={css.branchBadges}>
        {taskBadge ? <span className={taskBadge.className} title={branch.taskTitle}>{taskBadge.text}</span> : null}
        {branch.descendantCount > 0 ? <span className={`${css.badge} ${css.badgeAccent}`}>{formatTranslated(t, 'composerUsageDescendantsBadge', { count: branch.descendantCount })}</span> : null}
        {branch.status === 'running' ? <span className={`${css.badge} ${css.badgeSuccess}`}>{t('composerUsageBranchRunning')}</span> : null}
        {branch.status === 'external' ? <span className={`${css.badge} ${css.badgeWarn}`}>{t('composerUsageBranchExternal')}</span> : null}
        {branch.status === 'missing' ? <span className={`${css.badge} ${css.badgeWarn}`}>{t('composerUsageBranchMissing')}</span> : null}
      </span> : null}
    </span>
    <span className={css.branchMeta}>
      <span className={css.branchNumbers}>
        <strong>{unavailable && branch.subtree.requests === 0 ? '—' : compactNumber(branch.subtree.tokens, locale)}</strong>
        {branch.subtree.costMicroCents !== undefined
          ? <small data-incomplete={!branch.subtree.costComplete ? '' : undefined}>
            ≈{historyMoney(String(branch.subtree.costMicroCents), locale)}{branch.subtree.costComplete ? '' : '*'}
          </small>
          : null}
      </span>
      {!unavailable && onDrill ? <ChevronRight className={css.branchChevron} /> : null}
    </span>
  </>
  if (unavailable || !onDrill) {
    return <div className={css.branchRow} data-unavailable={unavailable ? '' : undefined}>{content}</div>
  }
  if (drillBlockedTitle !== undefined) {
    return <button type="button" className={css.branchRow} disabled title={drillBlockedTitle}>{content}</button>
  }
  return <button type="button" className={css.branchRow} onClick={() => onDrill(branch)}>{content}</button>
}

export function SessionPanel({ report, onDrill, drillBlockedTitle, t, locale }: {
  report: SessionUsageReport
  onDrill?: (branch: SessionUsageBranchRow) => void
  drillBlockedTitle?: (branch: SessionUsageBranchRow) => string | undefined
  t: QuotaSurfaceSharedProps['t']
  locale?: string
}) {
  const [activeTurn, setActiveTurn] = useState<number | null>(null)
  const [expandedGroups, setExpandedGroups] = useState<{ team: boolean; sub: boolean }>({ team: false, sub: false })
  useEffect(() => { setActiveTurn(null) }, [report.sessionId, report.byTurn.length])
  useEffect(() => { setExpandedGroups({ team: false, sub: false }) }, [report.sessionId])
  const mainTotal = report.main?.total ?? fallbackBucket(report)
  const taskTotal = report.task?.total ?? mainTotal
  const mainCompaction = report.main?.compaction
  const taskCompaction = report.task?.compaction
  const branches = report.branches ?? []
  const gaps = report.gaps ?? []
  const hasBranches = hasTaskBranches(report)
  const cacheBase = mainTotal.inputTokens + mainTotal.cacheReadTokens + mainTotal.cacheWriteTokens
  const cacheHit = cacheBase === 0 ? undefined : mainTotal.cacheReadTokens / cacheBase * 100
  if (taskTotal.requests === 0 && branches.length === 0) {
    return <div className={css.empty}><ChartIcon className={css.emptyIcon} /><p>{t('composerUsageNoGo')}</p><small>{t('composerUsageSessionSource')}</small></div>
  }
  const turns = report.byTurn
  const inspected = activeTurn !== null ? turns[activeTurn] : turns.at(-1)
  const share = hasBranches ? computeShareSegments(report, t) : undefined
  const segments = share?.segments ?? []
  const shareBasis = share?.basis ?? 'tokens'
  const visibleSegments = segments.filter(seg => seg.weight > 0)
  const teamBranches = branches.filter(branch => branch.category === 'team')
  const subagentBranches = branches.filter(branch => branch.category !== 'team')
  const shownTeamBranches = expandedGroups.team ? teamBranches : teamBranches.slice(0, INITIAL_VISIBLE_BRANCHES)
  const shownSubagentBranches = expandedGroups.sub ? subagentBranches : subagentBranches.slice(0, INITIAL_VISIBLE_BRANCHES)
  const hasTeamGroup = teamBranches.length > 0
  const branchTotal = report.task?.branchCount ?? branches.length
  const showCompaction = (taskCompaction?.requests ?? 0) > 0
  const compactionInclChildren = (taskCompaction?.requests ?? 0) > (mainCompaction?.requests ?? 0)

  const mainDetails = <>
    <div className={css.metricGrid}>
      <span><small>{t('composerUsageRequests')}</small><strong>{historyNumber(String(mainTotal.requests), locale)}</strong></span>
      <span><small>{t('composerUsageTurns')}</small><strong>{historyNumber(String(report.turns), locale)}</strong></span>
      <span><small>{t('composerUsageCacheHit')}</small><strong>{cacheHit === undefined ? '—' : `${cacheHit.toFixed(1)}%`}</strong></span>
    </div>
    <div className={css.infoRows}>
      <span><small>{t('composerUsageUncachedInput')}</small><strong>{historyNumber(String(mainTotal.inputTokens), locale, true)}</strong></span>
      <span><small>{t('composerUsageOutput')}</small><strong>{historyNumber(String(mainTotal.outputTokens), locale, true)}</strong></span>
      <span><small>{t('composerUsageCacheRead')}</small><strong>{historyNumber(String(mainTotal.cacheReadTokens), locale, true)}</strong></span>
      <span><small>{t('composerUsageCacheWrite')}</small><strong>{historyNumber(String(mainTotal.cacheWriteTokens), locale, true)}</strong></span>
      {mainTotal.reasoningTokens > 0 ? <span><small>{t('composerUsageReasoning')}</small><strong>{historyNumber(String(mainTotal.reasoningTokens), locale, true)}</strong></span> : null}
      {report.startedAt !== undefined ? <span><small>{t('composerUsageSessionStart')}</small><strong>{formatDateTime(report.startedAt, locale, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</strong></span> : null}
    </div>
    {turns.length > 1 ? <div className={css.turnBlock}>
      <span className={css.turnHead}>
        <span>{t('composerUsagePerTurn')}</span>
        {inspected ? <small className={css.turnReadout}>
          {formatTranslated(t, 'composerUsageTurnLabel', { turn: inspected.turn })} · {compactNumber(inspected.tokens, locale)}
        </small> : null}
      </span>
      <BarSpark turns={turns} label={t('composerUsagePerTurn')} t={t} locale={locale}
        activeIndex={activeTurn} onActiveIndex={setActiveTurn} />
      <span className={css.chartAxis}>
        <span>{formatTranslated(t, 'composerUsageTurnLabel', { turn: turns[0]!.turn })}</span>
        {turns.length > 2 ? <span>{formatTranslated(t, 'composerUsageTurnLabel', { turn: turns[Math.floor(turns.length / 2)]!.turn })}</span> : <span />}
        <span>{formatTranslated(t, 'composerUsageTurnLabel', { turn: turns.at(-1)!.turn })}</span>
      </span>
    </div> : null}
  </>

  return <>
    <div className={css.heroCard}>
      <span className={css.heroLeft}>
        <span className={css.heroLabel}>
          <span className={css.scopeDot} aria-hidden="true" />
          {hasBranches
            ? `${t('composerUsageTaskTotal')} · ${formatTranslated(t, 'composerUsageSessionCount', { count: report.task?.sessions ?? 1 })}`
            : t('composerUsageTotal')}
        </span>
        <strong className={css.heroValue}>{compactNumber(taskTotal.tokens, locale)}<small>tok</small></strong>
      </span>
      <CostHero microCents={taskTotal.costMicroCents} peakExtraMicroCents={taskTotal.peakExtraMicroCents}
        complete={taskTotal.costComplete} t={t} locale={locale} />
    </div>
    {hasBranches ? <div className={css.shareBlock}>
      <div className={css.shareHead}>
        <span>{t(shareBasis === 'cost' ? 'composerUsageShareCost' : 'composerUsageShareTokens')}</span>
        {shareBasis === 'tokens' && !taskTotal.costComplete
          ? <small>{t('composerUsageShareTokensPartial')}</small> : null}
      </div>
      {visibleSegments.length > 0 ? <div className={css.shareBar} role="img"
        aria-label={t(shareBasis === 'cost' ? 'composerUsageShareCost' : 'composerUsageShareTokens')}>
        {visibleSegments.map(seg => <i key={seg.key} className={SHARE_SEGMENT_CLASS[seg.key]} style={{ flexGrow: seg.weight }}
          title={`${seg.label} · ${seg.percent.toFixed(0)}%`} />)}
      </div> : null}
      <div className={css.shareLegend}>
        {segments.map(seg => <div key={seg.key} className={css.shareRow}>
          <span className={css.shareKey}>
            <span className={`${css.shareDot} ${SHARE_SEGMENT_CLASS[seg.key]}`} aria-hidden="true" />
            <span>{seg.label}</span>
            {seg.countText ? <small>{seg.countText}</small> : null}
          </span>
          <span className={css.shareVal}>
            <strong>{compactNumber(seg.tokens, locale)}</strong>
            {seg.costMicroCents !== undefined
              ? <small>≈{historyMoney(String(seg.costMicroCents), locale)}{seg.costComplete ? '' : '*'}</small>
              : null}
          </span>
        </div>)}
      </div>
    </div> : null}
    {showCompaction && taskCompaction ? <div className={css.compactionRow}
      title={compactionInclChildren ? t('composerUsageCompactionInclChildren') : undefined}>
      <span className={css.compactionLeft}>
        <strong>{t('composerUsageCompaction')}</strong>
        <span className={css.compactionCount}>{formatTranslated(t, 'composerUsageCompactionCalls', { count: taskCompaction.requests })}</span>
        {compactionInclChildren ? <span className={css.compactionTag}>{t('composerUsageCompactionInclChildren')}</span> : null}
      </span>
      <span className={css.compactionRight}>
        <strong>{compactNumber(taskCompaction.tokens, locale)}</strong>
        {taskCompaction.costMicroCents !== undefined
          ? <small>≈{historyMoney(String(taskCompaction.costMicroCents), locale)}{taskCompaction.costComplete ? '' : '*'}</small>
          : null}
      </span>
    </div> : null}
    {hasTeamGroup ? <div className={css.branchSection}>
      <div className={css.sectionHead}>
        <span>{t('composerUsageTeamGroup')}</span>
        <small>{formatTranslated(t, 'composerUsageTeamMembers', { count: report.team?.members ?? teamBranches.length })}</small>
      </div>
      <div className={css.branchList}>
        {shownTeamBranches.map(branch => <BranchRow key={branch.sessionId} branch={branch} onDrill={onDrill}
          drillBlockedTitle={drillBlockedTitle?.(branch)} t={t} locale={locale} />)}
      </div>
      {teamBranches.length > INITIAL_VISIBLE_BRANCHES ? <button type="button" className={css.branchMore}
        onClick={() => { setExpandedGroups(prev => ({ ...prev, team: !prev.team })) }}>
        {expandedGroups.team
          ? t('composerUsageBranchesCollapse')
          : formatTranslated(t, 'composerUsageBranchesExpand', { count: teamBranches.length })}
      </button> : null}
    </div> : null}
    {subagentBranches.length > 0 ? <div className={css.branchSection}>
      <div className={css.sectionHead}>
        <span>{t(hasTeamGroup ? 'composerUsageOtherSubagentsGroup' : 'composerUsageSubagentsGroup')}</span>
        <small>{formatTranslated(t, 'composerUsageBranchCount', { count: subagentBranches.length })}</small>
      </div>
      <div className={css.branchList}>
        {shownSubagentBranches.map(branch => <BranchRow key={branch.sessionId} branch={branch} onDrill={onDrill}
          drillBlockedTitle={drillBlockedTitle?.(branch)} t={t} locale={locale} />)}
      </div>
      {subagentBranches.length > INITIAL_VISIBLE_BRANCHES ? <button type="button" className={css.branchMore}
        onClick={() => { setExpandedGroups(prev => ({ ...prev, sub: !prev.sub })) }}>
        {expandedGroups.sub
          ? t('composerUsageBranchesCollapse')
          : formatTranslated(t, 'composerUsageBranchesExpand', { count: subagentBranches.length })}
      </button> : null}
    </div> : null}
    {branchTotal > branches.length ? <p className={css.branchTruncated}>
      {formatTranslated(t, 'composerUsageBranchesTruncated', { shown: branches.length, total: branchTotal })}
    </p> : null}
    {gaps.length > 0 ? <div className={css.gapBox} role="note">
      <span className={css.gapTitle}>{t('composerUsageGapTitle')}</span>
      <ul className={css.gapList}>
        {gaps.map((gap, index) => <li key={`${gap.kind}-${gap.detail ?? ''}-${index}`}>{formatGap(gap, t)}</li>)}
      </ul>
    </div> : null}
    {hasBranches
      ? <details className={css.mainDetails}>
        <summary className={css.mainSummary}>{t('composerUsageMainDetails')}</summary>
        {mainDetails}
      </details>
      : mainDetails}
  </>
}
