import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { AnalyticsQuery, AnalyticsReport, GoUsage } from '../../src/shared/contracts.ts'
import { createSharedUsageStore } from '../../src/client/usage/usage-store.ts'
import { historyMoney, historyNumber } from '../../src/shared/formatters.ts'
import { AnalyticsDialog, type AnalyticsDialogProps } from '../../src/client/usage/AnalyticsDialog.tsx'
import { en, zh } from '../../src/client/i18n/index.ts'
import { GO_THEME_TOKENS } from '../../src/client/theme/tokens.ts'
import css from '../../src/client/usage/AnalyticsDialog.module.css'
import { analyticsCounts, createAnalyticsReport, testUsageStore } from '../support/client.ts'

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers() })
const accounts = [{ id: 'a', name: 'Primary', apiKeyEnv: 'ACCOUNT_A' }, { id: 'b', name: 'Research', apiKeyEnv: 'ACCOUNT_B' }]
const quota: GoUsage = { rolling: { percent: 3, status: 'ok', resetsAt: '2026-11-07T00:00:00Z' }, weekly: { percent: 25, status: 'ok', resetsAt: '2026-11-09T00:00:00Z' }, monthly: { percent: 82, status: 'ok', resetsAt: '2026-12-01T00:00:00Z' } }
function props({ readQuota = vi.fn(async () => quota), ...extra }: Partial<AnalyticsDialogProps> & {
  readQuota?: (ref: string) => Promise<GoUsage>
} = {}) {
  return { open: true, onClose: vi.fn(), accounts, activeRef: 'ACCOUNT_A', t: key => en[key], getLocale: () => 'en',
    readAnalytics: vi.fn(async query => createAnalyticsReport(query)), readQuota, usageStore: testUsageStore(vi.fn(), readQuota), ...extra } satisfies AnalyticsDialogProps & { readQuota: typeof readQuota }
}
function failure(reason: string, retainPrevious = false, source = 'fixture-identity') {
  return Object.assign(new Error('safe upstream failure'), { code: 'opencode-go/analytics-unavailable', details: { reason, retryable: retainPrevious, retainPrevious, source } })
}

describe('official history dashboard', () => {
  it('loads an already open dialog when the analytics remote becomes available', async () => {
    const analyticsReady = createSnapshotStore(false)
    const p = props({ analyticsReady })
    render(<AnalyticsDialog {...p} />)
    expect(screen.getByText(en.analyticsUnavailable)).toBeTruthy()
    expect(p.readAnalytics).not.toHaveBeenCalled()
    await act(async () => { analyticsReady.set(true) })
    await screen.findAllByText('deepseek-v4.1-flash')
    expect(screen.queryByText(en.analyticsUnavailable)).toBeNull()
    expect(p.readAnalytics).toHaveBeenCalledExactlyOnceWith({ accountRef: 'ACCOUNT_A', range: '30d', includeDays: true }, expect.any(AbortSignal))
  })

  it('shows exact totals, correct currency units, cache hit input denominator and official scope', async () => {
    const p = props(); render(<AnalyticsDialog {...p} />)
    await screen.findAllByText('deepseek-v4.1-flash')
    expect(p.readAnalytics).toHaveBeenCalledWith({ accountRef: 'ACCOUNT_A', range: '30d', includeDays: true }, expect.any(AbortSignal))
    expect(screen.getByText(en.analyticsSubtitle)).toBeTruthy()
    expect(screen.getByText('66.7')).toBeTruthy()
    expect(screen.getAllByText('$1.23').length).toBeGreaterThan(0)
    expect(screen.getByText(en.analyticsAmountHint)).toBeTruthy()
    expect(screen.getByRole('table')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/Scanning|unsettled|unpriced|session coverage/i)
  })

  it('shows local and UTC date and time in each quota reset tooltip', async () => {
    const resetsAt = '2026-11-07T13:45:30Z'
    const timed: GoUsage = { ...quota, rolling: { ...quota.rolling, resetsAt } }
    render(<AnalyticsDialog {...props({ readQuota: async () => timed })} />)
    const utcStr = `${new Date(resetsAt).toLocaleString('en', { timeZone: 'UTC' })} UTC`
    const localStr = new Date(resetsAt).toLocaleString('en')
    await waitFor(() => {
      const node = document.querySelector(`.${css.quotaWindow}`)
      expect(node?.getAttribute('title')).toContain(utcStr)
      expect(node?.getAttribute('title')).toContain(localStr)
    })
    expect(utcStr).toMatch(/1:45:30/)
  })

  it('follows DSH in the dashboard portal', async () => {
    render(<AnalyticsDialog {...props()} />)
    await screen.findAllByText('deepseek-v4.1-flash')
    const dashboard = document.querySelector(`.${css.dashboard}`) as HTMLElement
    expect(dashboard.style.getPropertyValue('--go-bg')).toBe(GO_THEME_TOKENS.light.bg)
    expect(dashboard.style.getPropertyValue('--go-display-font')).toContain('--dsw-font-family')
    expect(dashboard.style.getPropertyValue('--go-model-0')).toContain('--dsw-alias-chart-messages')
  })

  it('renders the dashboard copy from the active locale dictionary in Chinese', async () => {
    const translate = vi.fn((key: keyof typeof zh) => zh[key])
    render(<AnalyticsDialog {...props({ t: translate, getLocale: () => 'zh' })} />)
    await screen.findAllByText('deepseek-v4.1-flash')
    expect(screen.getByText(zh.analyticsSubtitle)).toBeTruthy()
    expect(screen.getByText(zh.analyticsDetails)).toBeTruthy()
    expect(screen.getByText(zh.analyticsQuota)).toBeTruthy()
    expect(screen.queryByText(en.analyticsSubtitle)).toBeNull()
    expect(translate).toHaveBeenCalledWith('analyticsDetails')
  })

  it('switches viewing account, clears old data immediately and reads that account’s quota', async () => {
    let resolveNext: (report: AnalyticsReport) => void = () => {}
    const read = vi.fn().mockResolvedValueOnce(createAnalyticsReport({ accountRef: 'ACCOUNT_A' }))
      .mockReturnValueOnce(new Promise<AnalyticsReport>(resolve => { resolveNext = resolve }))
    const p = props({ readAnalytics: read }); render(<AnalyticsDialog {...p} />)
    await screen.findAllByText('deepseek-v4.1-flash')
    fireEvent.change(screen.getByRole('combobox', { name: en.analyticsAccount }), { target: { value: 'ACCOUNT_B' } })
    expect(screen.queryByText('$1.23')).toBeNull()
    await waitFor(() => expect(read).toHaveBeenLastCalledWith({ accountRef: 'ACCOUNT_B', range: '30d', includeDays: true }, expect.any(AbortSignal)))
    expect(p.readQuota).toHaveBeenLastCalledWith('ACCOUNT_B')
    await act(async () => { resolveNext(createAnalyticsReport({ accountRef: 'ACCOUNT_B' }, { byModel: [{ ...analyticsCounts, provider: 'opencode', model: 'research-model' }] })) })
    await screen.findAllByText('research-model')
    expect(within(screen.getByRole('table')).getAllByText('research-model')).toHaveLength(1)
    expect(accounts[0].apiKeyEnv).toBe('ACCOUNT_A')
  })

  it('formats fractional daily request averages without duplicating day and singularizes 1 model', async () => {
    const lowTotals = { ...analyticsCounts, requests: '3', tokens: '3000', costMicroCents: '1000000' }
    const byDay = Array.from({ length: 7 }, (_, i) => ({
      ...lowTotals,
      day: `2026-11-${String(i + 1).padStart(2, '0')}`,
      requests: i < 3 ? '1' : '0',
    }))
    render(<AnalyticsDialog {...props({
      readAnalytics: vi.fn(async query => createAnalyticsReport(query, {
        totals: lowTotals,
        byDay,
        byModel: [{ ...lowTotals, provider: 'opencode', model: 'solo-model' }],
      })),
    })} />)
    await screen.findAllByText('solo-model')
    expect(document.body.textContent).toContain('Daily average 0.4')
    expect(document.body.textContent).not.toContain('/ day')
    expect(document.body.textContent).toContain('1 model')
    expect(document.body.textContent).not.toContain('1 models')
  })

  it('cancels superseded requests and ignores their late results', async () => {
    let late: (report: AnalyticsReport) => void = () => {}
    let firstSignal: AbortSignal | undefined
    const read = vi.fn().mockImplementationOnce((_q, signal) => { firstSignal = signal; return new Promise<AnalyticsReport>(resolve => { late = resolve }) })
      .mockImplementation(async query => createAnalyticsReport(query, { byModel: [] }))
    const view = render(<AnalyticsDialog {...props({ readAnalytics: read })} />)
    fireEvent.click(screen.getByRole('button', { name: en.analyticsRange7d }))
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2))
    expect(firstSignal?.aborted).toBe(true)
    await act(async () => { late(createAnalyticsReport({ accountRef: 'ACCOUNT_A' })) })
    expect(screen.queryByText('deepseek-v4.1-flash')).toBeNull()
    const current = read.mock.calls[1][1] as AbortSignal
    view.unmount(); expect(current.aborted).toBe(true)
  })

  it('forces a new snapshot on manual refresh and retains only same-identity results on transient failure', async () => {
    const read = vi.fn().mockResolvedValueOnce(createAnalyticsReport({ accountRef: 'ACCOUNT_A' }))
      .mockRejectedValueOnce(failure('network', true)).mockRejectedValueOnce(failure('network', true, 'new-key-identity'))
    render(<AnalyticsDialog {...props({ readAnalytics: read })} />)
    await screen.findAllByText('deepseek-v4.1-flash')
    fireEvent.click(screen.getByRole('button', { name: en.analyticsRefresh }))
    expect(await screen.findByText(en.analyticsStale)).toBeTruthy()
    expect(read.mock.calls[1][0]).toEqual({ accountRef: 'ACCOUNT_A', range: '30d', includeDays: true, refresh: true })
    expect(screen.getAllByText('$1.23').length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: en.analyticsRefresh }))
    await waitFor(() => expect(screen.queryByText(en.analyticsStale)).toBeNull())
    expect(screen.queryByText('$1.23')).toBeNull()
    expect(screen.getByText(en.analyticsFailed)).toBeTruthy()
  })

  it('replaces old data with an explicit permission error, never a fabricated zero', async () => {
    const read = vi.fn().mockResolvedValueOnce(createAnalyticsReport({ accountRef: 'ACCOUNT_A' })).mockRejectedValueOnce(failure('permission-denied'))
    render(<AnalyticsDialog {...props({ readAnalytics: read })} />)
    await screen.findAllByText('deepseek-v4.1-flash')
    fireEvent.click(screen.getByRole('button', { name: en.analyticsRefresh }))
    expect(await screen.findByText(en.analyticsPermission)).toBeTruthy()
    expect(screen.queryByText('$1.23')).toBeNull()
    expect(screen.queryByText('$0.0000')).toBeNull()
  })

  it('shows Console history without a Go quota or error state', async () => {
    const read = vi.fn()
    const usageStore = createSharedUsageStore({
      settings: () => ({ baseURL: 'https://opencode.ai/inference/v1' }), readAccount: read, readActive: read,
    })
    render(<AnalyticsDialog {...props({ usageStore })} />)
    expect(await screen.findByRole('table')).toBeTruthy()
    expect(screen.queryByText(en.analyticsQuotaFailed)).toBeNull()
    expect(screen.queryByText(en.analyticsQuota)).toBeNull()
    expect(read).not.toHaveBeenCalled()
  })

  it('keeps history usable when quota fails and localizes the new surface', async () => {
    render(<AnalyticsDialog {...props({ readQuota: async () => { throw new Error('no quota') }, t: key => zh[key], getLocale: () => 'zh-CN' })} />)
    expect(await screen.findByText(zh.analyticsQuotaFailed)).toBeTruthy()
    expect(screen.getByText(zh.analyticsSubtitle)).toBeTruthy()
    expect(within(screen.getByRole('table')).getAllByText('deepseek-v4.1-flash')).toHaveLength(1)
  })

  it('still shows official allowance when the key lacks history permission', async () => {
    render(<AnalyticsDialog {...props({ readAnalytics: async () => { throw failure('permission-denied') } })} />)
    expect(await screen.findByText(en.analyticsPermission)).toBeTruthy()
    expect(screen.getByRole('progressbar', { name: en.usage_monthly }).getAttribute('value')).toBe('82')
  })

  it('lets Escape reach the Host and close the usage dialog', async () => {
    const onClose = vi.fn()
    render(<AnalyticsDialog {...props({ onClose })} />)
    await screen.findAllByText('deepseek-v4.1-flash')
    const close = screen.getByRole<HTMLButtonElement>('button', { name: en.analyticsClose })
    close.focus()
    const atDocument = vi.fn()
    document.addEventListener('keydown', atDocument)
    try {
      fireEvent.keyDown(close, { key: 'Escape' })
      expect(document.activeElement).toBe(close)
      expect(atDocument).toHaveBeenCalledTimes(1)
      expect(onClose).toHaveBeenCalledTimes(1)
    } finally { document.removeEventListener('keydown', atDocument) }
  })

  it('sorts distinct providers without conflating the same model', async () => {
    const read = vi.fn(async query => createAnalyticsReport(query, { byModel: [
      { ...analyticsCounts, model: 'shared-model', provider: 'opencode-go' },
      { ...analyticsCounts, model: 'shared-model', provider: 'opencode', requests: '500' },
    ] }))
    render(<AnalyticsDialog {...props({ readAnalytics: read })} />)
    await screen.findAllByText('shared-model')
    const table = screen.getByRole('table')
    expect(within(table).getAllByText('shared-model')).toHaveLength(2)
    fireEvent.click(within(table).getByRole('button', { name: en.analyticsRequests }))
    expect(within(table).getByRole('columnheader', { name: /Requests/ }).getAttribute('aria-sort')).toBe('descending')
  })

  it('shows the cache hit rate for each model', async () => {
    const read = vi.fn(async query => createAnalyticsReport(query, {
      byModel: [
        { ...analyticsCounts, model: 'alpha-model', provider: 'opencode-go', inputTokens: '100', cacheReadTokens: '900', cacheWriteTokens: '0' },
        { ...analyticsCounts, model: 'beta-model', provider: 'opencode', inputTokens: '900', cacheReadTokens: '100', cacheWriteTokens: '0' },
      ],
    }))
    render(<AnalyticsDialog {...props({ readAnalytics: read })} />)
    await screen.findAllByText('alpha-model')

    const table = screen.getByRole('table')
    expect(within(table).getByRole('columnheader', { name: en.analyticsCacheHit })).toBeTruthy()
    expect(table.querySelectorAll('tbody th[scope="row"]')).toHaveLength(2)
    expect(within(table).getByText('90.0%')).toBeTruthy()
    expect(within(table).getByText('10.0%')).toBeTruthy()
  })

  it('clears a removed account and resets identity when credentials change while remaining open', async () => {
    const read = vi.fn(async query => createAnalyticsReport(query))
    const p = props({ readAnalytics: read })
    const view = render(<AnalyticsDialog {...p} contextKey={0} />)
    await screen.findAllByText('deepseek-v4.1-flash')
    view.rerender(<AnalyticsDialog {...p} accounts={[accounts[1]]} contextKey={1} />)
    await waitFor(() => expect(read).toHaveBeenLastCalledWith({ accountRef: 'ACCOUNT_B', range: '30d', includeDays: true }, expect.any(AbortSignal)))
    expect(screen.getByRole('dialog', { name: en.analyticsTitle })).toBeTruthy()
  })

  it('does not query without an account or while closed', () => {
    const p = props({ accounts: [] }); const view = render(<AnalyticsDialog {...p} />)
    expect(p.readAnalytics).not.toHaveBeenCalled()
    expect(screen.getByText(en.analyticsNoAccounts)).toBeTruthy()
    view.rerender(<AnalyticsDialog {...p} accounts={accounts} open={false} />)
    expect(p.readAnalytics).not.toHaveBeenCalled()
  })

  it('formats quantities above Number.MAX_SAFE_INTEGER and currency rounding without precision loss', () => {
    expect(historyNumber('9007199254740993', 'en')).toBe('9,007,199,254,740,993')
    expect(historyMoney('123400000', 'en')).toBe('$1.23')
    expect(historyMoney('99999999', 'en')).toBe('$1.00')
    expect(historyMoney('900719925474099300000000', 'en')).toBe('$9,007,199,254,740,993.00')
  })

  it('annotates disabled accounts, follows activeRef when default is disabled, and skips live quota for disabled history', async () => {
    const readQuota = vi.fn(async () => quota)
    const readAnalytics = vi.fn(async (query: AnalyticsQuery) => createAnalyticsReport(query))
    const p = props({ readAnalytics, readQuota })
    const view = render(<AnalyticsDialog {...p} />)
    await screen.findAllByText('deepseek-v4.1-flash')
    expect(readQuota).toHaveBeenCalledExactlyOnceWith('ACCOUNT_A')

    const disabledFirst = [{ ...accounts[0]!, enabled: false }, { ...accounts[1]!, enabled: true }]
    view.rerender(<AnalyticsDialog {...p} accounts={disabledFirst} activeRef="ACCOUNT_B" />)
    await waitFor(() => expect(readAnalytics).toHaveBeenLastCalledWith({ accountRef: 'ACCOUNT_B', range: '30d', includeDays: true }, expect.any(AbortSignal)))
    const select = screen.getByRole<HTMLSelectElement>('combobox', { name: en.analyticsAccount })
    expect(select.value).toBe('ACCOUNT_B')
    expect(Array.from(select.options).map(o => o.text)).toEqual([`Primary (${en.poolOff})`, 'Research'])
    expect(readQuota).toHaveBeenLastCalledWith('ACCOUNT_B')

    readQuota.mockClear()
    fireEvent.change(select, { target: { value: 'ACCOUNT_A' } })
    await waitFor(() => expect(readAnalytics).toHaveBeenLastCalledWith({ accountRef: 'ACCOUNT_A', range: '30d', includeDays: true }, expect.any(AbortSignal)))
    expect(readQuota).not.toHaveBeenCalled()
  })

  it('renders interactive daily trend with hover tooltip, pinning, legend filters, and two-step Escape', async () => {
    const onClose = vi.fn()
    const read = vi.fn(async (query: AnalyticsQuery) => createAnalyticsReport(query, {
      byDay: [
        { ...analyticsCounts, day: '2026-11-05' },
        { ...analyticsCounts, day: '2026-11-06', requests: '0', inputTokens: '0', outputTokens: '0', cacheReadTokens: '0', cacheWriteTokens: '0', cacheWrite5mTokens: '0', cacheWrite1hTokens: '0', tokens: '0', costMicroCents: '0' },
      ],
    }))
    render(<AnalyticsDialog {...props({ readAnalytics: read, onClose })} />)
    await screen.findAllByText('deepseek-v4.1-flash')

    const days = Array.from(document.querySelectorAll<HTMLButtonElement>(`.${css.dayBar}`))
    expect(days).toHaveLength(2)
    expect(days[0]!.getAttribute('data-peak')).toBe('true')
    expect(document.querySelector(`.${css.peakDot}`)).not.toBeNull()

    fireEvent.click(days[1]!)
    expect(days[1]!.getAttribute('aria-pressed')).toBe('true')
    fireEvent.pointerLeave(document.querySelector(`.${css.plot}`)!)
    expect(document.querySelector(`.${css.pinnedPill}`)?.textContent).toContain('$0.0000')

    const atDocument = vi.fn()
    document.addEventListener('keydown', atDocument)
    try {
      const firstEscape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      act(() => { days[1]!.dispatchEvent(firstEscape) })
      expect(firstEscape.defaultPrevented).toBe(true)
      expect(atDocument).not.toHaveBeenCalled()
      expect(onClose).not.toHaveBeenCalled()
      expect(document.querySelector(`.${css.pinnedPill}`)).toBeNull()
      expect(document.querySelector(`.${css.chartTooltip}`)?.getAttribute('data-visible')).toBe('false')

      fireEvent.keyDown(days[1]!, { key: 'Escape' })
      expect(atDocument).toHaveBeenCalledTimes(1)
      expect(onClose).toHaveBeenCalledTimes(1)
    } finally {
      document.removeEventListener('keydown', atDocument)
    }

    fireEvent.pointerEnter(days[0]!)
    expect(document.querySelector(`.${css.chartTooltip}`)?.getAttribute('data-visible')).toBe('true')
    expect(document.querySelector(`.${css.chartTooltip}`)?.textContent).toContain('$1.23')

    const cacheReadBtn = screen.getByRole('button', { name: en.analyticsCacheRead })
    const inputBtn = screen.getByRole('button', { name: en.analyticsInput })
    const excludeCacheBtn = screen.getByRole('button', { name: en.analyticsExcludeCacheRead })
    fireEvent.click(excludeCacheBtn)
    expect(excludeCacheBtn.getAttribute('aria-pressed')).toBe('true')
    expect(cacheReadBtn.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(inputBtn)
    expect(inputBtn.getAttribute('aria-pressed')).toBe('false')
    const showAllBtn = screen.getByRole('button', { name: en.analyticsShowAllSeries })
    fireEvent.click(showAllBtn)
    expect(cacheReadBtn.getAttribute('aria-pressed')).toBe('true')
    expect(inputBtn.getAttribute('aria-pressed')).toBe('true')

    const trendGroup = screen.getByRole('group', { name: en.analyticsByDay })
    fireEvent.click(within(trendGroup).getByRole('button', { name: en.analyticsSpendMode }))
    expect(within(trendGroup).getByRole('button', { name: en.analyticsSpendMode }).getAttribute('aria-pressed')).toBe('true')
  })

  it('supports proportional share strip, expandable model breakdown drawer, full-column toggle, and idle quota label', async () => {
    const idleQuota: GoUsage = {
      ...quota,
      rolling: { percent: 0, status: 'ok', resetsAt: '2026-11-07T00:00:00Z' },
    }
    const read = vi.fn(async (query: AnalyticsQuery) => createAnalyticsReport(query, {
      byModel: [
        { ...analyticsCounts, model: 'alpha-model', provider: 'opencode-go', inputTokens: '100', outputTokens: '400', cacheReadTokens: '900', cacheWriteTokens: '0', tokens: '1400', requests: '10' },
        { ...analyticsCounts, model: 'beta-model', provider: 'opencode', inputTokens: '900', outputTokens: '100', cacheReadTokens: '100', cacheWriteTokens: '0', tokens: '1100', requests: '5' },
      ],
    }))
    render(<AnalyticsDialog {...props({ readAnalytics: read, readQuota: async () => idleQuota })} />)
    await screen.findAllByText('alpha-model')

    expect(screen.getByText(en.analyticsQuotaIdle)).toBeTruthy()
    expect(document.querySelector(`.${css.quotaWindow}[data-tier="weekly"]`)).not.toBeNull()
    expect(document.querySelector(`.${css.quotaWindow}[data-tier="monthly"]`)).not.toBeNull()

    const table = screen.getByRole('table')
    const distButtons = Array.from(document.querySelectorAll<HTMLButtonElement>(`.${css.distSeg}`))
    expect(distButtons).toHaveLength(2)
    fireEvent.click(distButtons[0]!)
    expect(distButtons[0]!.getAttribute('aria-pressed')).toBe('true')
    expect(table.querySelectorAll('tbody tr[data-highlighted="true"]')).toHaveLength(1)
    const drawer = table.querySelector(`tbody tr.${css.drawerRow}`)
    expect(drawer).not.toBeNull()
    expect(drawer?.textContent).toContain(en.analyticsNonCache)
    expect(drawer?.textContent).toContain(en.analyticsAvgPerReq)

    const densityBtn = screen.getByRole('button', { name: en.analyticsAllFields })
    fireEvent.click(densityBtn)
    expect(densityBtn.getAttribute('aria-pressed')).toBe('true')
    expect(within(table).getByRole('columnheader', { name: en.analyticsCacheRead })).toBeTruthy()
  })

  it('unpins a selected day on Escape without closing AnalyticsDialog even when focus moved off the bar', async () => {
    const onClose = vi.fn()
    const read = vi.fn(async (query: AnalyticsQuery) => createAnalyticsReport(query, {
      byDay: [
        { ...analyticsCounts, day: '2026-11-05' },
        { ...analyticsCounts, day: '2026-11-06', requests: '0', inputTokens: '0', outputTokens: '0', cacheReadTokens: '0', cacheWriteTokens: '0', cacheWrite5mTokens: '0', cacheWrite1hTokens: '0', tokens: '0', costMicroCents: '0' },
      ],
    }))
    render(<AnalyticsDialog {...props({ readAnalytics: read, onClose })} />)
    await screen.findAllByText('deepseek-v4.1-flash')

    const days = Array.from(document.querySelectorAll<HTMLButtonElement>(`.${css.dayBar}`))
    fireEvent.click(days[1]!)
    expect(document.querySelector(`.${css.pinnedPill}`)).not.toBeNull()

    const clearPinBtn = screen.getByRole('button', { name: en.analyticsClearPin })
    clearPinBtn.focus()
    fireEvent.keyDown(clearPinBtn, { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()
    expect(document.querySelector(`.${css.pinnedPill}`)).toBeNull()

    fireEvent.keyDown(screen.getByRole('dialog', { name: en.analyticsTitle }), { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
