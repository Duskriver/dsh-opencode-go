import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { en } from '../../src/client/i18n/index.ts'
import {
  compactNumber,
  computeShareSegments,
  fallbackBucket,
  formatGap,
  hasTaskBranches,
  type ShareSegment,
} from '../../src/client/usage/composer/composer-format.ts'
import { SessionPanel } from '../../src/client/usage/composer/SessionPanel.tsx'
import { TodayPanel } from '../../src/client/usage/composer/TodayPanel.tsx'
import { utcToday, type DailyReport } from '../../src/client/usage/use-account-history.ts'
import type { SessionUsageBranchRow, SessionUsageBucket, SessionUsageGap, SessionUsageReport } from '../../src/shared/contracts.ts'
import { createAnalyticsReport, translator } from '../support/client.ts'

const t = translator('en')
afterEach(() => { cleanup() })

function bucket(tokens: number, extra: Partial<SessionUsageBucket> = {}): SessionUsageBucket {
  return {
    requests: 2, inputTokens: tokens, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0,
    reasoningTokens: 0, tokens, costComplete: true, ...extra,
  }
}

function report(overrides: Partial<SessionUsageReport> = {}): SessionUsageReport {
  return {
    sessionId: 's-root', generatedAt: 1_700_000_000_000, requests: 2, turns: 2,
    totals: bucket(100), byModel: [], byTurn: [{ turn: 1, tokens: 40 }, { turn: 2, tokens: 60 }],
    costComplete: true, costMicroCents: 1000,
    ...overrides,
  }
}

describe('composer usage pure format helpers', () => {
  it('builds fallback buckets preserving cost fields only when present', () => {
    const b1 = fallbackBucket(report())
    expect(b1.tokens).toBe(100)
    expect(b1.costMicroCents).toBe(1000)
    expect('peakExtraMicroCents' in b1).toBe(false)
    const bare = report({ costMicroCents: undefined })
    const b2 = fallbackBucket(bare)
    expect('costMicroCents' in b2).toBe(false)
  })

  it('detects task branches from either branchCount or branch rows', () => {
    expect(hasTaskBranches(report())).toBe(false)
    expect(hasTaskBranches(report({ task: { total: bucket(100), compaction: bucket(0), sessions: 1, branchCount: 2 } }))).toBe(true)
    const child: SessionUsageBranchRow = {
      sessionId: 'c1', mode: 'one-shot', category: 'subagent', status: 'inactive',
      descendantCount: 0, own: bucket(10), subtree: bucket(10), compaction: bucket(0),
    }
    expect(hasTaskBranches(report({ branches: [child] }))).toBe(true)
  })

  it('formats compact numbers with non-finite and invalid-locale fallbacks', () => {
    expect(compactNumber(Number.NaN)).toBe('—')
    expect(compactNumber(1200, 'en')).toBe('1.2K')
    expect(compactNumber(1234, 'not a locale')).toBe('1234')
  })

  it('computes cost-based shares when complete and token-based shares otherwise', () => {
    const r = report({
      main: { assistant: bucket(60), compaction: bucket(0), total: bucket(60, { costMicroCents: 600, costComplete: true }) },
      task: { total: bucket(100), compaction: bucket(0), sessions: 2, branchCount: 1 },
      team: { members: 1, sessions: 1, total: bucket(40, { costMicroCents: 400, costComplete: true }) },
    })
    const costShare = computeShareSegments(r, t)
    expect(costShare.basis).toBe('cost')
    const teamSeg: ShareSegment | undefined = costShare.segments.find(s => s.key === 'team')
    expect(teamSeg).toMatchObject({ weight: 400, percent: 40 })

    const partialShare = computeShareSegments({
      ...r,
      main: { assistant: bucket(60), compaction: bucket(0), total: bucket(60, { costMicroCents: 600, costComplete: false }) },
    }, t)
    expect(partialShare.basis).toBe('tokens')
    expect(partialShare.segments.map(s => Math.round(s.percent))).toEqual([60, 40])
  })

  it('formats every session usage gap kind', () => {
    const gaps: SessionUsageGap[] = [
      { kind: 'unpriced-model', count: 2, detail: 'm1' },
      { kind: 'unpriced-model', count: 1 },
      { kind: 'missing-usage', count: 3 },
      { kind: 'external-subagent', count: 1 },
      { kind: 'session-unavailable', count: 4 },
      { kind: 'session-corrupt', count: 1 },
      { kind: 'truncated', count: 5 },
    ]
    for (const gap of gaps) {
      const text = formatGap(gap, t)
      expect(text.length).toBeGreaterThan(0)
      expect(text).not.toBe(en.composerUsageTitle)
    }
  })
})

describe('SessionPanel and TodayPanel modules', () => {
  it('renders SessionPanel empty state and branch drill interactions', () => {
    const emptyView = render(<SessionPanel report={report({ requests: 0, totals: bucket(0, { requests: 0 }) })} t={t} locale="en" />)
    expect(screen.getByText(en.composerUsageNoGo)).toBeTruthy()
    emptyView.unmount()

    const child: SessionUsageBranchRow = {
      sessionId: 'child-1', name: 'Worker A', mode: 'continuable', category: 'team', status: 'running',
      taskStatus: 'in_progress', descendantCount: 2,
      own: bucket(30, { costMicroCents: 300 }), subtree: bucket(50, { costMicroCents: 500 }), compaction: bucket(0),
    }
    const onDrill = vi.fn()
    const full = report({
      main: { assistant: bucket(80), compaction: bucket(0), total: bucket(80) },
      task: { total: bucket(130), compaction: bucket(0), sessions: 2, branchCount: 1 },
      team: { members: 1, sessions: 1, total: bucket(50) },
      branches: [child],
      gaps: [{ kind: 'missing-usage', count: 1 }],
    })
    const view = render(<SessionPanel report={full} onDrill={onDrill} t={t} locale="en" />)
    fireEvent.click(view.getByText('Worker A'))
    expect(onDrill).toHaveBeenCalledWith(child)
    expect(view.container.querySelectorAll('[role="img"] button').length).toBeGreaterThan(0)
  })

  it('renders TodayPanel failure, loading, missing, and today states', () => {
    const onRetry = vi.fn()
    const failView = render(<TodayPanel report={null} loading={false} failure={new Error('x')} onRetry={onRetry} t={t} locale="en" />)
    fireEvent.click(screen.getByRole('button', { name: en.composerUsageRetry }))
    expect(onRetry).toHaveBeenCalledTimes(1)
    failView.unmount()

    const loadingView = render(<TodayPanel report={null} loading onRetry={onRetry} t={t} locale="en" />)
    expect(loadingView.container.querySelector('[role="status"]')).toBeTruthy()
    loadingView.unmount()

    const base = createAnalyticsReport()
    const seedRow = base.byDay?.[0]
    const daily: DailyReport = {
      ...base,
      byDay: seedRow ? [{ ...seedRow, day: utcToday() }] : [{ day: utcToday(), requests: '1', inputTokens: '10', outputTokens: '5', cacheReadTokens: '0', cacheWriteTokens: '0', cacheWrite5mTokens: '0', cacheWrite1hTokens: '0', tokens: '15', costMicroCents: '10' }],
    }
    const view = render(<TodayPanel report={daily} loading={false} onRetry={onRetry} t={t} locale="en" />)
    expect(view.container.textContent).toContain(en.composerUsageTodayTab)
    expect(view.container.querySelectorAll('button')).toHaveLength(1)
  })
})
