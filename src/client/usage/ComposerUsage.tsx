import css from './ComposerUsage.module.css'
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import {
  enabledAccounts,
  previewRefOf,
  DEFAULT_OPENCODE_GO_THEME,
  DEFAULT_SHOW_COMPOSER_USAGE,
  type GoSessionAccount,
  type SessionUsageBranchRow,
  type SessionUsageBucket,
  type SessionUsageGap,
  type SessionUsageReport,
} from '../../shared/contracts.ts'
import { GoRowIcon } from '../GoMark.tsx'
import type { WatchSessionUsage } from '../remotes.ts'
import { formatDateTime, dayText } from '../format.ts'
import { themeStyle } from '../theme/tokens.ts'
import { HostSchemeProvider, useGoThemeTokens } from '../theme/host-scheme.ts'
import { type DailyReport, useAccountHistory, utcToday } from './use-account-history.ts'
import { AnalyticsDialog } from './AnalyticsDialog.tsx'
import { cacheHitRateOf, historyMoney, historyNumber } from '../../shared/formatters.ts'
import { useAnalyticsReady } from './analytics-data.ts'
import {
  ChartIcon,
  ChevronLeft,
  ChevronRight,
  formatTranslated,
  RefreshIcon,
  useUsageRevision,
  useSettingsSnapshot,
  useSidebarCredentials,
  type QuotaSurfaceSharedProps,
  type SidebarCredentialReader,
} from './usage-shared.tsx'

export interface ComposerUsageProps extends QuotaSurfaceSharedProps {
  activeConversation?: SnapshotStore<{ id: string; account?: GoSessionAccount } | undefined>
  sessionId: string
  readSessionUsage: (sessionId: string) => Promise<SessionUsageReport>
  watchSessionUsage?: WatchSessionUsage
  describeCredentials?: SidebarCredentialReader
  openSettings?: () => boolean | Promise<boolean>
}

type ComposerTab = 'session' | 'today'

const COMPOSER_PANEL_HEIGHT = 418
const COMPOSER_PANEL_TREE_HEIGHT = 480
const MAX_INSPECT_DEPTH = 12
const INITIAL_VISIBLE_BRANCHES = 5

const noSubscription = () => () => {}
const noConversation = () => undefined

function fallbackBucket(report: SessionUsageReport): SessionUsageBucket {
  return {
    ...report.totals,
    ...(report.costMicroCents === undefined ? {} : { costMicroCents: report.costMicroCents }),
    ...(report.peakExtraMicroCents === undefined ? {} : { peakExtraMicroCents: report.peakExtraMicroCents }),
    costComplete: report.costComplete,
  }
}

function hasTaskBranches(report: SessionUsageReport): boolean {
  return (report.task?.branchCount ?? 0) > 0 || (report.branches?.length ?? 0) > 0
}

function compactNumber(value: string | number, locale?: string): string {
  const number = typeof value === 'string' ? Number(value) : value
  if (!Number.isFinite(number)) return '—'
  try {
    return new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 }).format(number)
  } catch { return String(number) }
}

interface ShareSegment {
  key: 'main' | 'team' | 'subagent'
  label: string
  className: string
  weight: number
  percent: number
  tokens: number
  costMicroCents?: number
  costComplete: boolean
  countText?: string
}

function computeShareSegments(report: SessionUsageReport, t: ComposerUsageProps['t']): {
  basis: 'cost' | 'tokens'
  segments: ShareSegment[]
} {
  const main = report.main?.total ?? fallbackBucket(report)
  const team = report.team
  const subagents = report.subagents
  const raw = [
    { key: 'main' as const, label: t('composerUsageMainSession'), className: css.segMain, bucket: main, countText: undefined },
    ...(team && team.members > 0 ? [{
      key: 'team' as const,
      label: t('composerUsageTeamGroup'),
      className: css.segTeam,
      bucket: team.total,
      countText: formatTranslated(t, 'composerUsageTeamMembers', { count: team.members }),
    }] : []),
    ...(subagents && subagents.branches > 0 ? [{
      key: 'subagent' as const,
      label: t(team && team.members > 0 ? 'composerUsageOtherSubagentsGroup' : 'composerUsageSubagentsGroup'),
      className: css.segSubagent,
      bucket: subagents.total,
      countText: formatTranslated(t, 'composerUsageBranchCount', { count: subagents.branches }),
    }] : []),
  ]
  const totalCost = raw.reduce((sum, item) => sum + (item.bucket.costMicroCents ?? 0), 0)
  const useCost = totalCost > 0 && raw.every(item => item.bucket.costComplete)
  const weights = raw.map(item => useCost ? (item.bucket.costMicroCents ?? 0) : item.bucket.tokens)
  const totalWeight = weights.reduce((sum, value) => sum + value, 0)
  return {
    basis: useCost ? 'cost' : 'tokens',
    segments: raw.map((item, index) => ({
      key: item.key,
      label: item.label,
      className: item.className,
      weight: weights[index]!,
      percent: totalWeight > 0 ? weights[index]! / totalWeight * 100 : 0,
      tokens: item.bucket.tokens,
      costMicroCents: item.bucket.costMicroCents,
      costComplete: item.bucket.costComplete,
      countText: item.countText,
    })),
  }
}

function formatGap(gap: SessionUsageGap, t: ComposerUsageProps['t']): string {
  switch (gap.kind) {
    case 'unpriced-model':
      return gap.detail
        ? formatTranslated(t, 'composerUsageGapUnpricedModel', { count: gap.count, detail: gap.detail })
        : formatTranslated(t, 'composerUsageGapUnpricedModelNoDetail', { count: gap.count })
    case 'missing-usage':
      return formatTranslated(t, 'composerUsageGapMissingUsage', { count: gap.count })
    case 'external-subagent':
      return formatTranslated(t, 'composerUsageGapExternalSubagent', { count: gap.count })
    case 'session-unavailable':
      return formatTranslated(t, 'composerUsageGapSessionUnavailable', { count: gap.count })
    case 'session-corrupt':
      return formatTranslated(t, 'composerUsageGapSessionCorrupt', { count: gap.count })
    case 'truncated':
      return formatTranslated(t, 'composerUsageGapTruncated', { count: gap.count })
  }
}

function BarSpark({ turns, label, t, locale, activeIndex, onActiveIndex }: {
  turns: readonly { turn: number; tokens: number }[]
  label: string
  t: ComposerUsageProps['t']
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
  t: ComposerUsageProps['t']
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
    <strong className={css.costPill} data-incomplete={!complete ? '' : undefined}>
      ≈ {historyMoney(String(microCents), locale)}{complete ? '' : '*'}
    </strong>
    {!complete ? <small className={css.costSub}>{t('composerUsagePartialCost')}</small> : null}
    {peakText
      ? <small className={css.peakSub} title={peakText}>{peakText}</small>
      : complete ? <small className={css.costSub}>{t('composerUsageEstimateHint')}</small> : null}
  </span>
}

function BranchRow({ branch, onDrill, drillBlockedTitle, t, locale }: {
  branch: SessionUsageBranchRow
  onDrill?: (branch: SessionUsageBranchRow) => void
  drillBlockedTitle?: string
  t: ComposerUsageProps['t']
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

function SessionPanel({ report, onDrill, drillBlockedTitle, t, locale }: {
  report: SessionUsageReport
  onDrill?: (branch: SessionUsageBranchRow) => void
  drillBlockedTitle?: (branch: SessionUsageBranchRow) => string | undefined
  t: ComposerUsageProps['t']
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
        {visibleSegments.map(seg => <i key={seg.key} className={seg.className} style={{ flexGrow: seg.weight }}
          title={`${seg.label} · ${seg.percent.toFixed(0)}%`} />)}
      </div> : null}
      <div className={css.shareLegend}>
        {segments.map(seg => <div key={seg.key} className={css.shareRow}>
          <span className={css.shareKey}>
            <span className={`${css.shareDot} ${seg.className}`} aria-hidden="true" />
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
    <p className={css.note}>{t('composerUsageNotAdditive')}</p>
  </>
}

function TodayPanel({ report, loading, failure, onRetry, t, locale }: {
  report: DailyReport | null
  loading: boolean
  failure: unknown
  onRetry: () => void
  t: ComposerUsageProps['t']
  locale?: string
}) {
  const [activeDay, setActiveDay] = useState<number | null>(null)
  useEffect(() => { setActiveDay(null) }, [report])
  if (failure) {
    return <div className={css.error} role="alert">
      <span>{t('composerUsageUnavailable')}</span>
      <button type="button" onClick={onRetry}>{t('composerUsageRetry')}</button>
    </div>
  }
  if (loading && report === null) return <div className={css.empty} role="status"><span className={css.spinner} /><p>{t('composerUsageLoading')}</p></div>
  if (report === null) return <div className={css.empty}><ChartIcon className={css.emptyIcon} /><p>{t('composerUsageUnavailable')}</p></div>
  const today = report.byDay.find(row => row.day === utcToday())
  if (today === undefined) return <div className={css.empty}><ChartIcon className={css.emptyIcon} /><p>{t('composerUsageTodayEmpty')}</p></div>
  const maximum = Math.max(1, ...report.byDay.map(row => Number(row.tokens)))
  const hasInput = BigInt(today.inputTokens) + BigInt(today.cacheReadTokens) + BigInt(today.cacheWriteTokens) > 0n
  const inspected = activeDay !== null ? report.byDay[activeDay] : report.byDay.at(-1)
  return <>
    <div className={css.heroCard}>
      <span className={css.heroLeft}>
        <span className={css.heroLabel}><span className={`${css.scopeDot} ${css.scopeToday}`} aria-hidden="true" />{t('composerUsageTodayTab')} · <small>UTC</small></span>
        <strong className={css.heroValue}>{compactNumber(today.tokens, locale)}<small>tok</small></strong>
      </span>
      <span className={css.heroRight}>
        <strong className={css.costPill}>{historyMoney(today.costMicroCents, locale)}</strong>
        <small className={css.costSub}>{t('composerUsageOfficialCost')}</small>
      </span>
    </div>
    <div className={css.metricGrid}>
      <span><small>{t('composerUsageRequests')}</small><strong>{historyNumber(today.requests, locale)}</strong></span>
      <span><small>{t('composerUsageCacheHit')}</small><strong>{hasInput ? cacheHitRateOf(today).toFixed(1) + '%' : '—'}</strong></span>
      <span><small>{t('composerUsageLast7')}</small><strong>{historyNumber(String(report.totals.tokens), locale, true)}</strong></span>
    </div>
    <div className={css.turnBlock}>
      <span className={css.turnHead}>
        <span>{t('composerUsageLast7')}</span>
        {inspected ? <small className={css.turnReadout}>
          {dayText(inspected.day, locale)} · {compactNumber(inspected.tokens, locale)}
        </small> : <small>UTC</small>}
      </span>
      <div className={css.todayBars} onPointerLeave={() => { setActiveDay(null) }}>
        {report.byDay.map((row, index) => {
          const tokens = Number(row.tokens)
          const label = `${dayText(row.day, locale)} · ${historyNumber(row.tokens, locale)}`
          return <button key={row.day} type="button" className={css.barButton} title={label} aria-label={label}
            data-latest={index === report.byDay.length - 1 ? '' : undefined}
            data-active={activeDay === index ? '' : undefined}
            onPointerEnter={() => { setActiveDay(index) }}
            onFocus={() => { setActiveDay(index) }}
            onBlur={() => { setActiveDay(null) }}>
            {tokens === 0
              ? <em className={css.zeroDot} aria-hidden="true" />
              : <i style={{ height: `${Math.max(4, tokens / maximum * 100)}%` }} />}
          </button>
        })}
      </div>
      <span className={css.chartAxis}>
        <span>{dayText(report.byDay[0]!.day, locale)}</span>
        {report.byDay.length > 2 ? <span>{dayText(report.byDay[Math.floor(report.byDay.length / 2)]!.day, locale)}</span> : <span />}
        <span>{dayText(report.byDay.at(-1)!.day, locale)}</span>
      </span>
    </div>
    <p className={css.note}>{t('composerUsageTodayHint')}</p>
  </>
}

export function ComposerUsage(props: ComposerUsageProps) {
  return <HostSchemeProvider source={props.hostScheme}><ComposerUsageContent {...props} /></HostSchemeProvider>
}

function ComposerUsageContent({
  settings, sessionId, activeConversation, readSessionUsage, watchSessionUsage, readAnalytics, analyticsReady, ...props
}: ComposerUsageProps) {
  const config = useSettingsSnapshot(settings)
  const panelId = useId()
  const credentialRevision = useUsageRevision(props.usageStore)
  const active = useSyncExternalStore(activeConversation?.subscribe ?? noSubscription,
    activeConversation?.getSnapshot ?? noConversation, activeConversation?.getSnapshot ?? noConversation)
  const sessionAccount = active?.id === sessionId ? active.account : undefined
  const appearanceTheme = config.value?.appearanceTheme ?? DEFAULT_OPENCODE_GO_THEME
  const tokens = useGoThemeTokens(appearanceTheme)
  const locale = props.getLocale?.()
  const enabled = config.status === 'ready' && config.value?.enabled !== false
    && (config.value?.showComposerUsage ?? DEFAULT_SHOW_COMPOSER_USAGE)
  const accounts = enabledAccounts(config.value ?? {})
  const allDisabled = accounts.length === 0 && (config.value?.accounts?.length ?? 0) > 0
  const defaultRef = previewRefOf(config.value ?? {})
  const desiredRef = sessionAccount && accounts.some(account => account.apiKeyEnv === sessionAccount.ref)
    ? sessionAccount.ref : defaultRef
  const [credentialRetry, setCredentialRetry] = useState(0)
  const credentialState = useSidebarCredentials(enabled, accounts, credentialRevision, props.describeCredentials, credentialRetry)
  const configured = credentialState.status === 'ready'
  const callingRef = configured && !credentialState.configured.includes(desiredRef)
    ? credentialState.configured.includes(defaultRef) ? defaultRef : credentialState.configured[0]!
    : desiredRef
  const accountName = accounts.find(account => account.apiKeyEnv === callingRef)?.name || props.t('accountDefault')
  const rootRef = useRef<HTMLSpanElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const reader = useRef(readSessionUsage); reader.current = readSessionUsage
  const [pinned, setPinned] = useState(false)
  const [preview, setPreview] = useState(false)
  const [details, setDetails] = useState(false)
  const open = enabled && configured && (pinned || preview)
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const focusPanelOnPin = useRef(false)
  const cancelHover = () => clearTimeout(hoverTimer.current)
  const restoringFocus = useRef(false)
  const focusTrigger = () => {
    restoringFocus.current = true
    triggerRef.current?.focus({ preventScroll: true })
    restoringFocus.current = false
  }
  const enter = (pointerType: string) => {
    cancelHover()
    if (pointerType === 'mouse' && !open) hoverTimer.current = setTimeout(() => setPreview(true), 200)
  }
  const leave = () => {
    cancelHover()
    hoverTimer.current = setTimeout(() => setPreview(false), 180)
  }
  useEffect(() => {
    if (!enabled || credentialState.status === 'failed' || credentialState.status === 'unconfigured') {
      setPinned(false)
      setPreview(false)
      setDetails(false)
    }
    return () => clearTimeout(hoverTimer.current)
  }, [enabled, credentialState.status])

  const [tab, setTab] = useState<ComposerTab>('session')
  const [report, setReport] = useState<{ id: string; value: SessionUsageReport } | null>(null)
  const [sessionFailure, setSessionFailure] = useState<{ id: string; error: unknown } | null>(null)
  const [sessionLoading, setSessionLoading] = useState(false)
  const [inspectStack, setInspectStack] = useState<{ id: string; label: string }[]>([])
  const [inspectState, setInspectState] = useState<{ id: string; value?: SessionUsageReport; error?: unknown; loading: boolean } | null>(null)
  const [inspectRetry, setInspectRetry] = useState(0)
  const inspectSeq = useRef(0)
  const refreshSession = useRef<() => void>(() => {})
  const [position, setPosition] = useState<{ left: number; top?: number; bottom?: number; width: number; height: number; maxHeight: number }>(
    { left: 12, bottom: 0, width: 340, height: COMPOSER_PANEL_HEIGHT, maxHeight: COMPOSER_PANEL_HEIGHT },
  )
  const identity = JSON.stringify([credentialRevision, config.value?.baseURL, config.value?.proxyURL,
    accounts.find(account => account.apiKeyEnv === callingRef)?.id])
  const analyticsAvailable = useAnalyticsReady(analyticsReady)
  const { report: todayReport, loading: todayLoading, failure: todayError, refresh: refreshToday } =
    useAccountHistory(open && tab === 'today' && analyticsAvailable, callingRef, '7d', readAnalytics, identity)
  const currentReport = report?.id === sessionId ? report.value : null
  const currentFailure = sessionFailure?.id === sessionId ? sessionFailure.error : null
  const rootHasBranches = currentReport !== null && hasTaskBranches(currentReport)
  const targetPanelHeight = rootHasBranches || inspectStack.length > 0 ? COMPOSER_PANEL_TREE_HEIGHT : COMPOSER_PANEL_HEIGHT
  const activeInspect = inspectStack.at(-1)
  const inspectLive = useRef(false)
  inspectLive.current = open && activeInspect !== undefined

  useEffect(() => {
    setInspectStack([])
    setInspectState(null)
    inspectSeq.current++
  }, [sessionId])

  useEffect(() => {
    if (!open) {
      setInspectStack([])
      setInspectState(null)
      inspectSeq.current++
    }
  }, [open])

  useEffect(() => {
    if (!open || !activeInspect) return
    const targetId = activeInspect.id
    const seq = ++inspectSeq.current
    setInspectState(prev => prev?.id === targetId ? { ...prev, loading: true, error: undefined } : { id: targetId, loading: true })
    void reader.current(targetId).then(value => {
      if (inspectSeq.current !== seq) return
      if (value.sessionId !== targetId) throw new Error('Session identity mismatch')
      setInspectState({ id: targetId, value, loading: false })
    }).catch((error: unknown) => {
      if (inspectSeq.current !== seq) return
      setInspectState({ id: targetId, error, loading: false })
    })
  }, [open, activeInspect, inspectRetry])

  useEffect(() => {
    if (!enabled || !configured) return
    let alive = true
    let busy = false
    let pending = false
    let connected = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let stop: (() => void) | undefined
    const schedule = (delay: number) => {
      clearTimeout(timer)
      timer = setTimeout(load, delay)
    }
    const load = () => {
      clearTimeout(timer)
      timer = undefined
      if (!alive || document.visibilityState === 'hidden') return
      if (busy) { pending = true; return }
      pending = false
      busy = true
      setSessionLoading(true)
      void reader.current(sessionId).then(value => {
        if (!alive) return
        if (value.sessionId !== sessionId) throw new Error('Session identity mismatch')
        setReport({ id: sessionId, value })
        setSessionFailure(null)
        if (inspectLive.current) setInspectRetry(n => n + 1)
      }).catch((error: unknown) => {
        if (!alive) return
        setSessionFailure({ id: sessionId, error })
        if (document.visibilityState !== 'hidden') schedule(60_000)
      }).finally(() => {
        busy = false
        if (!alive) return
        setSessionLoading(false)
        if (document.visibilityState === 'hidden') return
        if (pending) schedule(250)
        else if (!connected) schedule(60_000)
      })
    }
    refreshSession.current = load
    const visible = () => {
      stop?.()
      stop = undefined
      clearTimeout(timer)
      connected = pending = false
      if (document.visibilityState === 'hidden') return
      if (!watchSessionUsage) { load(); return }
      // The initial frame doubles as a subscription barrier. Fall back if it never arrives.
      schedule(3000)
      stop = watchSessionUsage(sessionId, () => {
        if (!connected) {
          connected = true
          load()
        } else if (!pending) {
          pending = true
          if (!busy) schedule(250)
        }
      }, () => {
        if (connected && !pending && !busy) schedule(60_000)
        connected = false
      })
    }
    visible()
    document.addEventListener('visibilitychange', visible)
    return () => {
      alive = false
      stop?.()
      refreshSession.current = () => {}
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [configured, enabled, sessionId, watchSessionUsage, config.value?.baseURL, config.value?.proxyURL])

  const close = (restoreFocus = false): void => {
    cancelHover()
    focusPanelOnPin.current = false
    setPinned(false)
    setPreview(false)
    if (restoreFocus) focusTrigger()
  }

  useLayoutEffect(() => {
    if (!open) return
    const root = rootRef.current
    const place = (): void => {
      const trigger = triggerRef.current
      if (trigger === null || typeof window === 'undefined') return
      // The panel lives in document.body, outside the dock's container query.
      if (root && getComputedStyle(root).display === 'none') {
        close()
        return
      }
      const rect = trigger.getBoundingClientRect()
      const width = Math.min(340, Math.max(0, window.innerWidth - 24))
      const left = Math.max(12, Math.min(window.innerWidth - width - 12, rect.left + rect.width / 2 - width / 2))
      const above = rect.top - 21
      const below = window.innerHeight - rect.bottom - 21
      const flip = above < 240 && below > above
      const maxHeight = Math.max(0, Math.min(560, flip ? below : above))
      const height = Math.min(targetPanelHeight, maxHeight)
      const anchor = flip ? { top: Math.max(12, rect.bottom + 9) }
        : { bottom: Math.max(12, window.innerHeight - rect.top + 9) }
      setPosition({ left, ...anchor, width, height, maxHeight })
    }
    place()
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(place) : undefined
    if (root) observer?.observe(root)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [open, targetPanelHeight])

  useEffect(() => {
    if (!open) return
    if (pinned && focusPanelOnPin.current) {
      focusPanelOnPin.current = false
      if (!panelRef.current?.contains(document.activeElement)) {
        panelRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus({ preventScroll: true })
      }
    }
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      close(pinned)
    }
    const outside = (event: Event) => {
      const target = event.target as Node
      if (rootRef.current?.contains(target) || panelRef.current?.contains(target)) return
      close(false)
    }
    document.addEventListener('keydown', key)
    document.addEventListener('pointerdown', outside)
    return () => {
      document.removeEventListener('keydown', key)
      document.removeEventListener('pointerdown', outside)
    }
  }, [open, pinned])

  if (!enabled) return null

  if (!configured) {
    const isLoading = credentialState.status === 'loading'
    const label = isLoading ? props.t('sidebarCredentialChecking')
      : credentialState.status === 'failed' ? props.t('sidebarCredentialRetry')
        : allDisabled ? props.t('poolPaused')
          : props.t('composerUsageUnconfigured')
    return <span className={css.root} ref={rootRef} style={themeStyle(tokens)}>
      <button type="button" className={css.trigger} aria-label={label} title={label}
        aria-busy={isLoading ? true : undefined}
        disabled={isLoading}
        onClick={() => {
          if (isLoading) return
          if (credentialState.status === 'failed') setCredentialRetry(value => value + 1)
          else void props.openSettings?.()
        }}>
        <GoRowIcon size={15} className={css.logo} />
        <span className={css.label}>{label}</span>
      </button>
    </span>
  }

  const openDetails = (): void => {
    close(true)
    if (props.openUsagePage?.(callingRef) !== true && readAnalytics) setDetails(true)
  }

  const drillBlockedTitle = (branch: SessionUsageBranchRow): string | undefined => {
    if (branch.sessionId === sessionId || inspectStack.some(item => item.id === branch.sessionId)) {
      return props.t('composerUsageAlreadyViewing')
    }
    if (inspectStack.length >= MAX_INSPECT_DEPTH) {
      return formatTranslated(props.t, 'composerUsageMaxDepth', { max: MAX_INSPECT_DEPTH })
    }
    return undefined
  }

  const drillInto = (branch: SessionUsageBranchRow): void => {
    if (branch.status === 'external' || branch.status === 'missing') return
    if (drillBlockedTitle(branch) !== undefined) return
    cancelHover()
    focusPanelOnPin.current = false
    setPinned(true)
    setInspectStack(prev => {
      if (prev.length >= MAX_INSPECT_DEPTH || branch.sessionId === sessionId || prev.some(item => item.id === branch.sessionId)) return prev
      return [...prev, { id: branch.sessionId, label: branch.name || branch.label || branch.sessionId }]
    })
  }

  const shownReport = activeInspect
    ? (inspectState?.id === activeInspect.id ? inspectState.value ?? null : null)
    : currentReport
  const shownFailure = activeInspect
    ? (inspectState?.id === activeInspect.id ? inspectState.error ?? null : null)
    : currentFailure
  const shownLoading = activeInspect
    ? (inspectState?.id === activeInspect.id ? inspectState.loading : true)
    : sessionLoading

  const triggerBucket = currentReport ? (currentReport.task?.total ?? fallbackBucket(currentReport)) : null
  const triggerLabel = props.t(rootHasBranches ? 'composerUsageTaskLabel' : 'composerUsageLabel')
  const triggerIncomplete = triggerBucket !== null && !triggerBucket.costComplete
  const triggerSegments = rootHasBranches && currentReport
    ? computeShareSegments(currentReport, props.t).segments.filter(seg => seg.weight > 0)
    : []

  const refreshing = tab === 'today' ? todayLoading : shownLoading
  const panel = open && typeof document !== 'undefined' ? createPortal(
    <div ref={panelRef} onPointerEnter={cancelHover} onPointerLeave={leave}
      onPointerDown={() => { cancelHover(); focusPanelOnPin.current = false; setPinned(true) }} id={panelId} className={css.panel} role="dialog" aria-label={props.t('composerUsageTitle')}
      tabIndex={-1} style={{ ...themeStyle(tokens), ...position }}>
      <div className={css.panelHead}>
        <span className={css.panelBrand}><GoRowIcon size={17} className={css.logo} /><strong>{props.t('composerUsageTitle')}</strong></span>
        <span className={css.panelHeadRight}>
          <span className={css.accountChip} title={accountName}>{accountName}</span>
          <button type="button" className={css.iconButton}
            aria-label={props.t(refreshing ? 'usageRefreshing' : 'composerUsageRefresh')}
            title={props.t(refreshing ? 'usageRefreshing' : 'composerUsageRefresh')}
            disabled={refreshing}
            onClick={() => {
              if (tab === 'today') refreshToday()
              else if (activeInspect) setInspectRetry(value => value + 1)
              else refreshSession.current()
            }}>
            <RefreshIcon className={css.refreshIcon} />
          </button>
        </span>
      </div>
      <div className={css.tabs} role="tablist" aria-label={props.t('composerUsageTitle')}
        onKeyDown={event => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
          event.preventDefault()
          const next = event.key === 'ArrowLeft' || event.key === 'Home' ? 'session' : 'today'
          setTab(next)
          const button = panelRef.current?.querySelector<HTMLButtonElement>(`[role="tab"][data-tab="${next}"]`)
          button?.focus()
        }}>
        <button id={`${panelId}-tab-session`} type="button" role="tab" data-tab="session" aria-selected={tab === 'session'}
          tabIndex={tab === 'session' ? 0 : -1} onClick={() => { setTab('session') }}>
          {props.t(rootHasBranches ? 'composerUsageTaskLabel' : 'composerUsageSessionTab')}
        </button>
        <button id={`${panelId}-tab-today`} type="button" role="tab" data-tab="today" aria-selected={tab === 'today'}
          tabIndex={tab === 'today' ? 0 : -1} onClick={() => { setTab('today') }}>
          {props.t('composerUsageTodayTab')} <small>UTC</small>
        </button>
      </div>
      <div className={css.panelBody} role="tabpanel" aria-labelledby={`${panelId}-tab-${tab}`} aria-busy={tab === 'session' ? shownLoading : todayLoading}>
        {tab === 'session'
          ? <>
            {inspectStack.length > 0 ? <nav className={css.breadcrumb} aria-label={props.t('composerUsageBack')}>
              <button type="button" className={css.crumbButton} onClick={() => { setInspectStack([]); setInspectState(null) }}>
                <ChevronLeft className={css.crumbIcon} />
                <span>{props.t('composerUsageBreadcrumbRoot')}</span>
              </button>
              {inspectStack.map((item, index) => {
                const isLast = index === inspectStack.length - 1
                return <span key={item.id} className={css.crumbItem}>
                  <span className={css.crumbSep} aria-hidden="true">›</span>
                  {isLast
                    ? <span className={css.crumbCurrent} title={item.label}>{item.label}</span>
                    : <button type="button" className={css.crumbButton} title={item.label}
                      onClick={() => { setInspectStack(prev => prev.slice(0, index + 1)) }}>{item.label}</button>}
                </span>
              })}
            </nav> : null}
            {shownFailure
              ? <div className={css.error} role="alert">
                <span>{props.t('composerUsageUnavailable')}</span>
                <button type="button" onClick={() => {
                  if (activeInspect) {
                    setInspectRetry(value => value + 1)
                  } else {
                    setReport(null); setSessionFailure(null); refreshSession.current()
                  }
                }}>{props.t('composerUsageRetry')}</button>
              </div>
              : shownReport === null
                ? <div className={css.empty} role="status"><span className={css.spinner} /><p>{props.t('composerUsageLoading')}</p></div>
                : <SessionPanel report={shownReport} onDrill={drillInto} drillBlockedTitle={drillBlockedTitle} t={props.t} locale={locale} />}
          </>
          : <TodayPanel report={todayReport} loading={todayLoading} failure={todayError}
            onRetry={refreshToday}
            t={props.t} locale={locale} />}
      </div>
      <div className={css.panelFoot}>
        {props.openUsagePage || readAnalytics ? <button type="button" className={css.details} onClick={openDetails}>
          <ChartIcon className={css.detailsIcon} /><span>{props.t('composerUsageOpenDetails')}</span><ChevronRight className={css.detailsChevron} />
        </button> : <span />}
        {tab === 'session' ? <small>{props.t('composerUsageSessionSource')}</small> : null}
      </div>
    </div>, document.body) : null

  return <span className={css.root} ref={rootRef} style={themeStyle(tokens)}>
    <button type="button" ref={triggerRef} className={css.trigger}
      aria-expanded={open} aria-haspopup="dialog" aria-controls={open ? panelId : undefined}
      data-stale={currentFailure ? '' : undefined}
      data-incomplete={triggerIncomplete ? '' : undefined}
      aria-label={`${props.t('composerUsageTitle')}: ${triggerBucket
        ? `${triggerLabel} ${compactNumber(triggerBucket.tokens, locale)} tok`
        : props.t(currentFailure ? 'composerUsageUnavailable' : 'composerUsageLoading')}`}
      onPointerEnter={event => enter(event.pointerType)} onPointerLeave={leave}
      onFocus={event => {
        if (!restoringFocus.current && event.currentTarget.matches(':focus-visible')) setPreview(true)
      }}
      onBlur={event => {
        if (!panelRef.current?.contains(event.relatedTarget)) setPreview(false)
      }}
      onKeyDown={event => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          cancelHover()
          focusPanelOnPin.current = true
          setPinned(true)
        }
      }}
      onClick={() => {
        cancelHover()
        if (pinned) close(true)
        else { focusPanelOnPin.current = true; setPinned(true) }
      }}>
      <GoRowIcon size={15} className={css.logo} />
      <span className={css.label}>{triggerLabel}</span>
      {triggerBucket
        ? <strong className={css.value}>{compactNumber(triggerBucket.tokens, locale)}</strong>
        : <span className={css.value}>{currentFailure ? props.t('composerUsageUnavailable') : '…'}</span>}
      {triggerBucket?.costMicroCents !== undefined
        ? <span className={css.cost} title={props.t(triggerBucket.costComplete ? 'composerUsageEstimateHint' : 'composerUsagePartialCost')}>
          · ≈{historyMoney(String(triggerBucket.costMicroCents), locale)}{triggerBucket.costComplete ? '' : '*'}
        </span> : null}
      {triggerSegments.length > 0 ? <span className={css.miniBar} aria-hidden="true">
        {triggerSegments.map(seg => <i key={seg.key} className={seg.className} style={{ flexGrow: seg.weight }} />)}
      </span> : null}
    </button>
    {panel}
    {details && readAnalytics ? <AnalyticsDialog open onClose={() => { setDetails(false); focusTrigger() }}
      analyticsReady={analyticsReady} readAnalytics={readAnalytics}
      usageStore={props.usageStore} accounts={accounts} activeRef={callingRef} contextKey={identity}
      theme={appearanceTheme} t={props.t} getLocale={props.getLocale} /> : null}
  </span>
}
