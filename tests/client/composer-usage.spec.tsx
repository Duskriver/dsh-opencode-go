import { createUsageWatcher } from '../../src/client/remotes.ts'
import { sessionTransport } from '../support/session-stream.ts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { ComposerUsage } from '../../src/client/usage/ComposerUsage.tsx'
import { en } from '../../src/client/i18n/index.ts'
import { readersOf, testUsageStore, createAnalyticsReport, createConfigForm, defaultClientSettings } from '../support/client.ts'
import type { OpencodeGoSettings } from '../../src/client/settings/controller.ts'
import type { SessionUsageReport } from '../../src/shared/contracts.ts'

describe('composer usage', () => {
  const t = (key: string) => en[key as keyof typeof en]
  const accounts = [
    { id: 'a', name: 'Primary', apiKeyEnv: 'ACCOUNT_A' },
    { id: 'b', name: 'Backup', apiKeyEnv: 'ACCOUNT_B' },
  ]
  const settings = (value: OpencodeGoSettings = {}) => {
    const host = createConfigForm<OpencodeGoSettings>()
    host.publish({ status: 'ready', value: { ...defaultClientSettings, ...value } })
    return host
  }
  const report = (overrides: Partial<SessionUsageReport> = {}): SessionUsageReport => ({
    sessionId: 'session-1',
    generatedAt: Date.UTC(2026, 11, 13, 10, 0, 0),
    startedAt: Date.UTC(2026, 11, 13, 9, 0, 0),
    requests: 8,
    turns: 3,
    totals: {
      requests: 8, inputTokens: 140_000, outputTokens: 94_000,
      cacheReadTokens: 2_100_000, cacheWriteTokens: 41_000,
      reasoningTokens: 0, tokens: 2_375_000,
    },
    byModel: [],
    byTurn: [
      { turn: 1, requests: 2, tokens: 500_000 },
      { turn: 2, requests: 3, tokens: 900_000 },
      { turn: 3, requests: 3, tokens: 975_000 },
    ],
    costMicroCents: 12_000_000,
    costComplete: true,
    ...overrides,
  })

  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(Date.UTC(2026, 10, 6, 12)) })
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })

  function watchUsage(read = vi.fn(async () => report())) {
    const host = settings({ accounts, apiKeyEnv: 'ACCOUNT_A', showComposerUsage: true, usageDisplay: 'off' })
    const transport = sessionTransport()
    const changes = vi.fn((id: string, signal: AbortSignal) => new ReadableStream({
      start(stream) {
        transport.open.set(signal, { id, stream })
        stream.enqueue(id)
        signal.addEventListener('abort', () => {
          if (transport.open.delete(signal)) stream.close()
        }, { once: true })
      },
      cancel() { transport.open.delete(signal) },
    }))
    const remote = { $stream: transport.$stream, opencodeGoSessionUsage: { changes } }
    const watch = createUsageWatcher({ remote } as never, Promise.resolve())
    const analytics = vi.fn()
    const usageStore = testUsageStore(vi.fn())
    const credentials = vi.fn(async () => ({ ACCOUNT_A: { configured: true } }))
    const app = (id: string) => <ComposerUsage settings={host.form} sessionId={id} readSessionUsage={read}
      watchSessionUsage={watch} getLocale={() => 'en'} readAnalytics={analytics} usageStore={usageStore} t={t} describeCredentials={credentials} />
    const view = render(app('session-1'))
    const publish = () => {
      for (const { id, stream } of transport.open.values()) stream.enqueue(id)
    }
    return { read, analytics, transport, changes, view, app, publish }
  }

  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

  it('does no periodic reads while subscribed, batches notifications and releases hidden sessions', async () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    const { view, read, analytics, transport, publish, changes } = watchUsage()
    await advance(0)
    await advance(3_600_000)
    expect(read).toHaveBeenCalledExactlyOnceWith('session-1')
    await act(async () => { publish(); publish(); publish() })
    await advance(249)
    expect(read).toHaveBeenCalledOnce()
    await advance(1)
    expect(read).toHaveBeenCalledTimes(2)
    await act(async () => publish())
    visibility.mockReturnValue('hidden')
    fireEvent(document, new Event('visibilitychange'))
    await advance(120_000)
    expect(transport.open.size).toBe(0)
    expect(read).toHaveBeenCalledTimes(2)
    visibility.mockReturnValue('visible')
    await act(async () => { fireEvent(document, new Event('visibilitychange')) })
    expect(read).toHaveBeenCalledTimes(3)
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en.composerUsageTitle) }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.composerUsageRefresh })) })
    expect(read).toHaveBeenCalledTimes(4)
    expect(changes).toHaveBeenCalledTimes(2)
    view.unmount()
    await advance(120_000)
    expect(transport.open.size).toBe(0)
    expect(read).toHaveBeenCalledTimes(4)
    expect(analytics).not.toHaveBeenCalled()
  })

  it('catches up once when a reply arrives during a read and rejects stale session results', async () => {
    const first = Promise.withResolvers<SessionUsageReport>()
    const second = Promise.withResolvers<SessionUsageReport>()
    const read = vi.fn(async () => report({ sessionId: 'session-2' }))
      .mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const { publish, view, app } = watchUsage(read)
    await advance(0)
    await act(async () => { publish(); publish() })
    await advance(1000)
    expect(read).toHaveBeenCalledOnce()
    await act(async () => first.resolve(report()))
    await advance(250)
    expect(read).toHaveBeenCalledTimes(2)
    await act(async () => view.rerender(app('session-2')))
    expect(read).toHaveBeenLastCalledWith('session-2')
    await act(async () => second.resolve(report({ totals: { ...report().totals, tokens: 1 } })))
    expect(screen.getByText('2.4M')).toBeTruthy()
    await advance(120_000)
    expect(read).toHaveBeenCalledTimes(3)
  })

  it('falls back once per minute on carrier failure, then resumes from a fresh baseline', async () => {
    const { transport, read } = watchUsage()
    await advance(0)
    await act(async () => transport.disconnect())
    await advance(59_999)
    expect(read).toHaveBeenCalledOnce()
    await advance(1)
    expect(read).toHaveBeenCalledTimes(2)
    await act(async () => transport.reconnect())
    expect(read).toHaveBeenCalledTimes(3)
    await advance(120_000)
    expect(read).toHaveBeenCalledTimes(3)
  })

  it('retries a failed read slowly and cancels the retry on the next successful event', async () => {
    const { read, publish } = watchUsage(vi.fn(async () => report()).mockRejectedValueOnce(new Error('busy')))
    await advance(0)
    await advance(59_999)
    expect(read).toHaveBeenCalledOnce()
    await act(async () => publish())
    await advance(250)
    await advance(120_000)
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('shows one session row and switches the popover between session and today', async () => {
    const host = settings({ accounts, apiKeyEnv: 'ACCOUNT_A', showComposerUsage: true, usageDisplay: 'off' })
    const readSessionUsage = vi.fn(async () => report())
    const readAnalytics = vi.fn(async query => createAnalyticsReport({ ...query, range: '7d' }))
    render(<ComposerUsage settings={host.form} sessionId="session-1" readSessionUsage={readSessionUsage}
      readAnalytics={readAnalytics} usageStore={testUsageStore(vi.fn())} t={t} getLocale={() => 'en'}
      describeCredentials={vi.fn(async () => ({ ACCOUNT_A: { configured: true } }))} />)
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    const trigger = screen.getByRole('button', { name: new RegExp(en.composerUsageTitle) })
    expect(within(trigger).getByText(en.composerUsageLabel)).toBeTruthy()
    expect(within(trigger).getByText('2.4M')).toBeTruthy()
    expect(trigger.querySelectorAll('svg')).toHaveLength(1)
    fireEvent.click(trigger)
    const dialog = screen.getByRole('dialog', { name: en.composerUsageTitle })
    const sessionHeight = dialog.style.height
    expect(sessionHeight).toBe('418px')
    expect(within(dialog).getByRole('tabpanel')).toBeTruthy()
    expect(within(dialog).getByRole('tab', { name: en.composerUsageSessionTab }).getAttribute('aria-selected')).toBe('true')
    expect(within(dialog).getByText(en.composerUsageCacheHit)).toBeTruthy()
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('tab', { name: new RegExp(en.composerUsageTodayTab) }))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(dialog.style.height).toBe(sessionHeight)
    expect(readAnalytics).toHaveBeenCalledWith({ accountRef: 'ACCOUNT_A', range: '7d', includeDays: true }, expect.any(AbortSignal))
    expect(within(dialog).getAllByText(en.composerUsageLast7).length).toBeGreaterThan(0)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: en.composerUsageTitle })).toBeNull()
  })

  it('closes the portalled panel when the dock hides its trigger without a window resize', async () => {
    const observe = vi.fn()
    const disconnect = vi.fn()
    let resize!: () => void
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { resize = callback }
      observe = observe
      disconnect = disconnect
    })
    const host = settings({ accounts, apiKeyEnv: 'ACCOUNT_A', showComposerUsage: true })
    render(<ComposerUsage settings={host.form} sessionId="session-1" readSessionUsage={async () => report()}
      usageStore={testUsageStore(vi.fn())} t={t} />)
    await advance(0)
    const trigger = screen.getByRole('button', { name: new RegExp(en.composerUsageTitle) })
    const root = trigger.parentElement!
    fireEvent.click(trigger)
    expect(observe).toHaveBeenCalledWith(root)
    expect(screen.getByRole('dialog')).toBeTruthy()
    root.style.display = 'none'
    act(() => resize())
    expect(screen.queryByRole('dialog', { hidden: true })).toBeNull()
    expect(disconnect).toHaveBeenCalledOnce()
    root.style.display = ''
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(trigger)
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('hides when the setting is off and shows setup when no credential is configured', async () => {
    const off = settings({ accounts, showComposerUsage: false, usageDisplay: 'off' })
    const read = vi.fn(async () => report())
    const { unmount } = render(<ComposerUsage settings={off.form} sessionId="session-1" readSessionUsage={read}
      usageStore={testUsageStore(vi.fn())} t={t} />)
    expect(screen.queryByRole('button', { name: new RegExp(en.composerUsageLabel) })).toBeNull()
    expect(read).not.toHaveBeenCalled()
    unmount()

    const unconfigured = settings({ accounts, showComposerUsage: true, usageDisplay: 'off' })
    const openSettings = vi.fn(async () => true)
    render(<ComposerUsage settings={unconfigured.form} sessionId="session-1" readSessionUsage={read}
      usageStore={testUsageStore(vi.fn())} t={t} getLocale={() => 'en'} openSettings={openSettings}
      describeCredentials={vi.fn(async () => ({ ACCOUNT_A: { configured: false } }))} />)
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    const setup = screen.getByRole('button', { name: en.composerUsageUnconfigured })
    fireEvent.click(setup)
    expect(openSettings).toHaveBeenCalledOnce()
  })

  async function showToday(readAnalytics: NonNullable<React.ComponentProps<typeof ComposerUsage>['readAnalytics']>) {
    const host = settings({ accounts, apiKeyEnv: 'ACCOUNT_A', usageDisplay: 'off' })
    const revision = readersOf().usageStore
    const openUsagePage = vi.fn(() => false)
    render(<ComposerUsage settings={host.form} sessionId="session-1" readSessionUsage={async () => report()}
      readAnalytics={readAnalytics} usageStore={revision} t={t} getLocale={() => 'en'}
      openUsagePage={openUsagePage}
      describeCredentials={async () => ({ ACCOUNT_A: { configured: true } })} />)
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    const trigger = screen.getByRole('button', { name: new RegExp(en.composerUsageTitle) })
    fireEvent.click(trigger)
    await act(async () => {
      fireEvent.click(screen.getByRole('tab', { name: new RegExp(en.composerUsageTodayTab) }))
    })
    return { revision, openUsagePage, trigger }
  }

  it('drops old totals immediately when the key changes, and bypasses the cache on refresh', async () => {
    let resolve!: (value: ReturnType<typeof createAnalyticsReport>) => void
    const read = vi.fn(async query => createAnalyticsReport(query))
    const { revision } = await showToday(read)
    expect(screen.getByText(en.composerUsageOfficialCost)).toBeTruthy()
    expect(screen.queryByText(en.composerUsageEstimateHint)).toBeNull()
    read.mockImplementationOnce(() => new Promise(done => { resolve = done }))
    await act(async () => { revision.invalidate() })
    expect(screen.queryByText(en.composerUsageLast7)).toBeNull()
    await act(async () => { resolve(createAnalyticsReport({ accountRef: 'ACCOUNT_A', range: '7d' })) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.composerUsageRefresh })) })
    expect(read).toHaveBeenLastCalledWith({ accountRef: 'ACCOUNT_A', range: '7d', includeDays: true, refresh: true }, expect.any(AbortSignal))
  })

  it('changes day at midnight UTC and never substitutes the previous day', async () => {
    vi.setSystemTime(Date.UTC(2026, 10, 6, 23, 59, 59))
    const read = vi.fn(async query => createAnalyticsReport(query))
    await showToday(read)
    await act(async () => { await vi.advanceTimersByTimeAsync(1001) })
    expect(read).toHaveBeenCalledTimes(2)
    expect(screen.getByText(en.composerUsageTodayEmpty)).toBeTruthy()
    expect(screen.queryByText(en.composerUsageLast7)).toBeNull()
  })

  it('opens the history dialog when the full page is unavailable', async () => {
    const read = vi.fn(async query => createAnalyticsReport(query))
    const { openUsagePage } = await showToday(read)
    await act(async () => { fireEvent.click(screen.getByText(en.composerUsageOpenDetails)) })
    expect(openUsagePage).toHaveBeenCalledWith('ACCOUNT_A')
    expect(read).toHaveBeenLastCalledWith({ accountRef: 'ACCOUNT_A', range: '30d', includeDays: true }, expect.any(AbortSignal))
    expect(screen.queryByRole('dialog', { name: en.composerUsageTitle })).toBeNull()
  })

  it('previews on hover without taking focus and pins on click', async () => {
    const host = settings({ accounts, apiKeyEnv: 'ACCOUNT_A' })
    render(<ComposerUsage settings={host.form} sessionId="session-1" readSessionUsage={async () => report()}
      usageStore={testUsageStore(vi.fn())} t={t} />)
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    const trigger = screen.getByRole('button', { name: new RegExp(en.composerUsageTitle) })
    fireEvent.pointerOver(trigger, { pointerType: 'mouse' })
    await act(async () => { await vi.advanceTimersByTimeAsync(250) })
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(document.activeElement).toBe(document.body)
    fireEvent.pointerOut(trigger, { pointerType: 'mouse' })
    await act(async () => { await vi.advanceTimersByTimeAsync(250) })
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(trigger)
    fireEvent.pointerOut(trigger, { pointerType: 'mouse' })
    await act(async () => { await vi.advanceTimersByTimeAsync(250) })
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('does not hijack focus to the selected tab when pinning via pointerdown inside a hover preview', async () => {
    const host = settings({ accounts, apiKeyEnv: 'ACCOUNT_A', showComposerUsage: true, usageDisplay: 'off' })
    const readAnalytics = vi.fn(async query => createAnalyticsReport({ ...query, range: '7d' }))
    render(<ComposerUsage settings={host.form} sessionId="session-1" readSessionUsage={async () => report()}
      readAnalytics={readAnalytics} usageStore={testUsageStore(vi.fn())} t={t} getLocale={() => 'en'}
      describeCredentials={vi.fn(async () => ({ ACCOUNT_A: { configured: true } }))} />)
    await advance(0)
    const trigger = screen.getByRole('button', { name: new RegExp(en.composerUsageTitle) })
    fireEvent.pointerEnter(trigger, { pointerType: 'mouse' })
    await advance(250)
    const dialog = screen.getByRole('dialog')
    const refresh = within(dialog).getByRole('button', { name: en.composerUsageRefresh })
    const sessionTab = within(dialog).getByRole('tab', { name: en.composerUsageSessionTab })
    expect(document.activeElement).toBe(document.body)
    await act(async () => { fireEvent.pointerDown(refresh) })
    expect(document.activeElement).not.toBe(sessionTab)
  })

  it('distinguishes all-disabled accounts from unconfigured accounts', async () => {
    const host = settings({
      accounts: accounts.map(account => ({ ...account, enabled: false })),
      showComposerUsage: true,
      usageDisplay: 'off',
    })
    const openSettings = vi.fn(async () => true)
    render(<ComposerUsage settings={host.form} sessionId="session-1" readSessionUsage={async () => report()}
      usageStore={testUsageStore(vi.fn())} t={t} openSettings={openSettings}
      describeCredentials={vi.fn(async () => ({}))} />)
    await advance(0)
    expect(screen.getByRole('button', { name: en.poolPaused })).toBeTruthy()
    expect(screen.queryByText(en.composerUsageUnconfigured)).toBeNull()
  })

  it('does not open settings when clicked while credentials are still loading', async () => {
    const host = settings({ accounts, apiKeyEnv: 'ACCOUNT_A', showComposerUsage: true, usageDisplay: 'off' })
    const openSettings = vi.fn(async () => true)
    const pending = new Promise<Readonly<Record<string, { configured?: boolean }>>>(() => {})
    render(<ComposerUsage settings={host.form} sessionId="session-1" readSessionUsage={async () => report()}
      usageStore={testUsageStore(vi.fn())} t={t} openSettings={openSettings}
      describeCredentials={vi.fn(() => pending)} />)
    const loading = screen.getByRole('button', { name: en.sidebarCredentialChecking })
    fireEvent.click(loading)
    expect(openSettings).not.toHaveBeenCalled()
  })

  it('renders Preset A task trigger, tree breakdown, compaction row, peak surcharge, gaps, and drills down with breadcrumb', async () => {
    const treeReport = report({
      sessionId: 'root',
      costMicroCents: 100_000_000,
      peakExtraMicroCents: 20_000_000,
      main: {
        assistant: { ...report().totals, requests: 6, tokens: 1_800_000, costMicroCents: 80_000_000, peakExtraMicroCents: 20_000_000, costComplete: true },
        compaction: { requests: 1, inputTokens: 100_000, outputTokens: 50_000, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, tokens: 150_000, costMicroCents: 20_000_000, costComplete: true },
        total: { ...report().totals, requests: 7, tokens: 1_950_000, costMicroCents: 100_000_000, peakExtraMicroCents: 20_000_000, costComplete: true },
      },
      task: {
        total: { ...report().totals, requests: 12, tokens: 5_000_000, costMicroCents: 250_000_000, peakExtraMicroCents: 50_000_000, costComplete: false },
        compaction: { requests: 2, inputTokens: 200_000, outputTokens: 100_000, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, tokens: 300_000, costMicroCents: 40_000_000, costComplete: true },
        sessions: 4,
        branchCount: 3,
      },
      team: {
        members: 1,
        sessions: 2,
        total: { ...report().totals, requests: 3, tokens: 2_000_000, costMicroCents: 100_000_000, costComplete: true },
      },
      subagents: {
        branches: 2,
        sessions: 1,
        total: { ...report().totals, requests: 2, tokens: 1_050_000, costMicroCents: 50_000_000, costComplete: false },
      },
      branches: [
        {
          sessionId: 'member-1',
          name: 'be-dev',
          label: 'Backend',
          mode: 'continuable',
          category: 'team',
          status: 'inactive',
          taskStatus: 'in_progress',
          taskTitle: 'Implement API',
          descendantCount: 1,
          own: { ...report().totals, requests: 2, tokens: 1_500_000, costMicroCents: 75_000_000, costComplete: true },
          subtree: { ...report().totals, requests: 3, tokens: 2_000_000, costMicroCents: 100_000_000, costComplete: true },
          compaction: { requests: 1, inputTokens: 100_000, outputTokens: 50_000, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, tokens: 150_000, costMicroCents: 20_000_000, costComplete: true },
        },
        {
          sessionId: 'ext-1',
          name: 'ext-job',
          mode: 'external',
          category: 'subagent',
          status: 'external',
          descendantCount: 0,
          own: { requests: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, tokens: 0, costComplete: false },
          subtree: { requests: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, tokens: 0, costComplete: false },
          compaction: { requests: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, tokens: 0, costComplete: true },
        },
      ],
      gaps: [
        { kind: 'external-subagent', count: 1 },
        { kind: 'unpriced-model', count: 1, detail: 'mystery-model' },
      ],
    })
    const childReport = report({
      sessionId: 'member-1',
      requests: 3,
      totals: { ...report().totals, tokens: 1_500_000 },
      branches: [],
      gaps: [],
    })
    const read = vi.fn(async (id: string) => id === 'member-1' ? childReport : treeReport)
    const host = settings({ accounts, apiKeyEnv: 'ACCOUNT_A', showComposerUsage: true, usageDisplay: 'off' })
    const view = render(<ComposerUsage settings={host.form} sessionId="root" readSessionUsage={read}
      usageStore={testUsageStore(vi.fn())} t={t} getLocale={() => 'en'}
      describeCredentials={vi.fn(async () => ({ ACCOUNT_A: { configured: true } }))} />)
    await advance(0)

    const trigger = screen.getByRole('button', { name: new RegExp(en.composerUsageTitle) })
    expect(within(trigger).getByText(en.composerUsageTaskLabel)).toBeTruthy()
    expect(within(trigger).getByText('5M')).toBeTruthy()
    expect(trigger.hasAttribute('data-incomplete')).toBe(true)

    fireEvent.click(trigger)
    const dialog = screen.getByRole('dialog', { name: en.composerUsageTitle })
    expect(dialog.style.height).toBe('480px')
    expect(within(dialog).getByText(en.composerUsageCompaction)).toBeTruthy()
    expect(within(dialog).getByText(en.composerUsageCompactionInclChildren)).toBeTruthy()
    const peakBadge = within(dialog).getByText(en.composerUsagePeakBadge)
    expect(peakBadge.getAttribute('title')).toContain('Incl. peak')
    expect(within(dialog).getByText(/Incl\. peak/)).toBeTruthy()
    expect(within(dialog).queryByText(en.composerUsageNotAdditive)).toBeNull()
    const sessionSource = within(dialog).getByText(en.composerUsageSessionSource)
    expect(sessionSource.getAttribute('title')).toBe(en.composerUsageNotAdditive)
    expect(within(dialog).getAllByText(en.composerUsageTeamGroup)).toHaveLength(2)
    expect(within(dialog).getByText(en.composerUsageTaskInProgress)).toBeTruthy()
    expect(within(dialog).getByText('+1 nested')).toBeTruthy()
    expect(within(dialog).getByText(en.composerUsageBranchExternal)).toBeTruthy()
    expect(within(dialog).getByText(/mystery-model/)).toBeTruthy()
    expect(within(dialog).getByText(en.composerUsageMainDetails)).toBeTruthy()

    // External branch is read-only
    const extLabel = within(dialog).getByText('ext-job')
    expect(extLabel.closest('button')).toBeNull()

    // Click local team member branch -> drills down and pins
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: /be-dev/ }))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(read).toHaveBeenCalledWith('member-1')
    expect(within(dialog).getByRole('navigation', { name: en.composerUsageBack })).toBeTruthy()
    expect(within(dialog).getByText('1.5M')).toBeTruthy()

    // Clicking Root breadcrumb returns to root report
    fireEvent.click(within(dialog).getByRole('button', { name: en.composerUsageBreadcrumbRoot }))
    expect(within(dialog).queryByRole('navigation', { name: en.composerUsageBack })).toBeNull()
    expect(within(dialog).getByText('5M')).toBeTruthy()

    // Closing resets drill stack
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: /be-dev/ }))
      await vi.advanceTimersByTimeAsync(0)
    })
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.click(trigger)
    expect(screen.queryByRole('navigation', { name: en.composerUsageBack })).toBeNull()

    view.unmount()
  })

  it('drops stale drill-down responses when switching root sessionId', async () => {
    const childPromise = Promise.withResolvers<SessionUsageReport>()
    const root1 = report({
      sessionId: 'root-1',
      branches: [{
        sessionId: 'child-1',
        name: 'child-1',
        mode: 'one-shot',
        category: 'subagent',
        status: 'inactive',
        descendantCount: 0,
        own: { ...report().totals, costComplete: true },
        subtree: { ...report().totals, costComplete: true },
        compaction: { requests: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, tokens: 0, costComplete: true },
      }],
    })
    const root2 = report({ sessionId: 'root-2', totals: { ...report().totals, tokens: 900_000 } })
    const read = vi.fn(async (id: string) => {
      if (id === 'child-1') return childPromise.promise
      return id === 'root-2' ? root2 : root1
    })
    const host = settings({ accounts, apiKeyEnv: 'ACCOUNT_A', showComposerUsage: true, usageDisplay: 'off' })
    const app = (id: string) => <ComposerUsage settings={host.form} sessionId={id} readSessionUsage={read}
      usageStore={testUsageStore(vi.fn())} t={t} getLocale={() => 'en'}
      describeCredentials={vi.fn(async () => ({ ACCOUNT_A: { configured: true } }))} />
    const view = render(app('root-1'))
    await advance(0)
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en.composerUsageTitle) }))
    fireEvent.click(screen.getByRole('button', { name: /child-1/ }))
    await act(async () => view.rerender(app('root-2')))
    await advance(0)
    await act(async () => childPromise.resolve(report({ sessionId: 'child-1', totals: { ...report().totals, tokens: 7_700_000 } })))
    expect(screen.queryByRole('navigation', { name: en.composerUsageBack })).toBeNull()
    expect(screen.queryByText('7.7M')).toBeNull()
    expect(screen.getAllByText('900K').length).toBeGreaterThan(0)
  })

  it('falls back share bar to tokens on partial pricing, shows partial+peak together, disables cyclic drill-down, and folds >5 branches', async () => {
    const branches = Array.from({ length: 7 }, (_, index) => ({
      sessionId: index === 0 ? 'root-mix' : `sub-${index}`,
      name: index === 0 ? 'self-cycle' : `sub-${index}`,
      mode: 'one-shot' as const,
      category: 'subagent' as const,
      status: 'inactive' as const,
      descendantCount: 0,
      own: { ...report().totals, tokens: 100_000, costComplete: false },
      subtree: { ...report().totals, tokens: 100_000, costComplete: false },
      compaction: { requests: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, tokens: 0, costComplete: true },
    }))
    const mixed = report({
      sessionId: 'root-mix',
      main: {
        assistant: { ...report().totals, tokens: 10_000, costMicroCents: 1_000_000, costComplete: true },
        compaction: { requests: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, tokens: 0, costComplete: true },
        total: { ...report().totals, tokens: 10_000, costMicroCents: 1_000_000, costComplete: true },
      },
      subagents: {
        branches: 7,
        sessions: 7,
        total: { ...report().totals, tokens: 990_000, costComplete: false },
      },
      task: {
        total: { ...report().totals, tokens: 1_000_000, costMicroCents: 1_000_000, peakExtraMicroCents: 200_000, costComplete: false },
        compaction: { requests: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, tokens: 0, costComplete: true },
        sessions: 8,
        branchCount: 7,
      },
      branches,
      gaps: [{ kind: 'unpriced-model', count: 7, detail: 'unpriced-x' }],
    })
    const host = settings({ accounts, apiKeyEnv: 'ACCOUNT_A', showComposerUsage: true, usageDisplay: 'off' })
    render(<ComposerUsage settings={host.form} sessionId="root-mix" readSessionUsage={async () => mixed}
      usageStore={testUsageStore(vi.fn())} t={t} getLocale={() => 'en'}
      describeCredentials={vi.fn(async () => ({ ACCOUNT_A: { configured: true } }))} />)
    await advance(0)

    fireEvent.click(screen.getByRole('button', { name: new RegExp(en.composerUsageTitle) }))
    const dialog = screen.getByRole('dialog', { name: en.composerUsageTitle })
    // Share bar falls back to token share instead of 100%/0% cost skew
    expect(within(dialog).getByText(en.composerUsageShareTokens)).toBeTruthy()
    expect(within(dialog).getByText(en.composerUsageShareTokensPartial)).toBeTruthy()
    const shareBar = within(dialog).getByRole('img', { name: en.composerUsageShareTokens })
    const bars = Array.from(shareBar.querySelectorAll('i'))
    expect(bars).toHaveLength(2)
    expect(bars[0]!.style.flexGrow).toBe('10000')
    expect(bars[1]!.style.flexGrow).toBe('990000')
    // Both the partial estimate and the compact peak badge are visible together.
    const peakBadge = within(dialog).getByText(en.composerUsagePeakBadge)
    expect(peakBadge.getAttribute('title')).toContain('Incl. peak')
    expect(within(dialog).getByText(en.composerUsagePartialCost)).toBeTruthy()
    expect(within(dialog).getByText(/Incl\. peak/)).toBeTruthy()
    // Branch pointing to current root is disabled with clear title
    const cycleBtn = within(dialog).getByRole<HTMLButtonElement>('button', { name: /self-cycle/ })
    expect(cycleBtn.disabled).toBe(true)
    expect(cycleBtn.title).toBe(en.composerUsageAlreadyViewing)
    // >5 branches fold to 5 with expand/collapse toggle
    expect(within(dialog).queryByText('sub-5')).toBeNull()
    const expandBtn = within(dialog).getByRole('button', { name: 'Show all (7)' })
    fireEvent.click(expandBtn)
    expect(within(dialog).getByText('sub-5')).toBeTruthy()
    expect(within(dialog).getByText('sub-6')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: en.composerUsageBranchesCollapse }))
    expect(within(dialog).queryByText('sub-6')).toBeNull()
  })
})
