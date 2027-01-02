import css from '../ComposerUsage.module.css'
import { type SessionUsageBucket, type SessionUsageGap, type SessionUsageReport } from '../../../shared/contracts.ts'
import { formatTranslated, type QuotaSurfaceSharedProps } from '../usage-shared.tsx'

export function fallbackBucket(report: SessionUsageReport): SessionUsageBucket {
  return {
    ...report.totals,
    ...(report.costMicroCents === undefined ? {} : { costMicroCents: report.costMicroCents }),
    ...(report.peakExtraMicroCents === undefined ? {} : { peakExtraMicroCents: report.peakExtraMicroCents }),
    costComplete: report.costComplete,
  }
}

export function hasTaskBranches(report: SessionUsageReport): boolean {
  return (report.task?.branchCount ?? 0) > 0 || (report.branches?.length ?? 0) > 0
}

export function compactNumber(value: string | number, locale?: string): string {
  const number = typeof value === 'string' ? Number(value) : value
  if (!Number.isFinite(number)) return '—'
  try {
    return new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 }).format(number)
  } catch { return String(number) }
}

export interface ShareSegment {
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

export function computeShareSegments(report: SessionUsageReport, t: QuotaSurfaceSharedProps['t']): {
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

export function formatGap(gap: SessionUsageGap, t: QuotaSurfaceSharedProps['t']): string {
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
