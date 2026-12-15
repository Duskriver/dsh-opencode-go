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

  it('polls only current session usage while visible and stops on unmount', async () => {
    const host = settings({ accounts, apiKeyEnv: 'ACCOUNT_A', showComposerUsage: true, usageDisplay: 'off' })
    const read = vi.fn(async () => report())
    const analytics = vi.fn()
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    const { unmount } = render(<ComposerUsage settings={host.form} sessionId="session-1" readSessionUsage={read}
      readAnalytics={analytics} usageStore={testUsageStore(vi.fn())} t={t}
      describeCredentials={vi.fn(async () => ({ ACCOUNT_A: { configured: true } }))} />)
    const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
    await advance(0)
    await advance(5999)
    expect(read).toHaveBeenCalledExactlyOnceWith('session-1')
    await advance(1)
    expect(read).toHaveBeenCalledTimes(2)
    visibility.mockReturnValue('hidden')
    await advance(12_000)
    expect(read).toHaveBeenCalledTimes(2)
    visibility.mockReturnValue('visible')
    await act(async () => { fireEvent(document, new Event('visibilitychange')) })
    expect(read).toHaveBeenCalledTimes(3)
    unmount()
    await advance(6000)
    expect(read).toHaveBeenCalledTimes(3)
    expect(analytics).not.toHaveBeenCalled()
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
    fireEvent.click(trigger)
    const dialog = screen.getByRole('dialog', { name: en.composerUsageTitle })
    expect(within(dialog).getByRole('tab', { name: en.composerUsageSessionTab }).getAttribute('aria-selected')).toBe('true')
    expect(within(dialog).getByText(en.composerUsageCacheHit)).toBeTruthy()
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('tab', { name: new RegExp(en.composerUsageTodayTab) }))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(readAnalytics).toHaveBeenCalledWith({ accountRef: 'ACCOUNT_A', range: '7d', includeDays: true }, expect.any(AbortSignal))
    expect(within(dialog).getAllByText(en.composerUsageLast7).length).toBeGreaterThan(0)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: en.composerUsageTitle })).toBeNull()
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
    expect(read).toHaveBeenLastCalledWith({ accountRef: 'ACCOUNT_A', range: '30d' }, expect.any(AbortSignal))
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
})
