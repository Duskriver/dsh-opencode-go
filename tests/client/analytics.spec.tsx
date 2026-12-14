import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { AnalyticsQuery, AnalyticsReport, GoUsage } from '../../src/shared/contracts.ts'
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
    expect(p.readAnalytics).toHaveBeenCalledExactlyOnceWith({ accountRef: 'ACCOUNT_A', range: '30d' }, expect.any(AbortSignal))
  })

  it('shows exact totals, correct currency units, cache hit input denominator and official scope', async () => {
    const p = props(); render(<AnalyticsDialog {...p} />)
    await screen.findAllByText('deepseek-v4.1-flash')
    expect(p.readAnalytics).toHaveBeenCalledWith({ accountRef: 'ACCOUNT_A', range: '30d' }, expect.any(AbortSignal))
    expect(screen.getByText(en.analyticsSubtitle)).toBeTruthy()
    expect(screen.getByText('66.7')).toBeTruthy()
    expect(screen.getAllByText('$1.23').length).toBeGreaterThan(0)
    expect(screen.getByText(en.analyticsAmountHint)).toBeTruthy()
    expect(document.querySelectorAll('[data-day]')).toHaveLength(2)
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

  it('uses Native by default and applies Classic to the same dashboard when selected', async () => {
    const view = render(<AnalyticsDialog {...props()} />)
    await screen.findAllByText('deepseek-v4.1-flash')
    const dashboard = document.querySelector(`.${css.dashboard}`) as HTMLElement
    expect(dashboard.style.getPropertyValue('--go-bg')).toBe(GO_THEME_TOKENS.native.light.bg)
    expect(dashboard.style.getPropertyValue('--go-display-font')).toContain('--dsw-font-family')
    view.rerender(<AnalyticsDialog {...props({ theme: 'classic' })} />)
    expect(dashboard.style.getPropertyValue('--go-bg')).toBe(GO_THEME_TOKENS.classic.light.bg)
    expect(dashboard.style.getPropertyValue('--go-display-font')).toContain('Anthropic Serif')
  })

  it('renders the dashboard copy from the active locale dictionary in Chinese', async () => {
    const translate = vi.fn((key: keyof typeof zh) => zh[key])
    render(<AnalyticsDialog {...props({ t: translate, getLocale: () => 'zh' })} />)
    await screen.findAllByText('deepseek-v4.1-flash')
    expect(screen.getByText(zh.analyticsSubtitle)).toBeTruthy()
    expect(screen.getByText(zh.analyticsByDay)).toBeTruthy()
    expect(screen.getByText(zh.analyticsByModel)).toBeTruthy()
    expect(screen.getByText(zh.analyticsDetails)).toBeTruthy()
    expect(screen.getByText(zh.analyticsQuota)).toBeTruthy()
    expect(screen.getByRole('group', { name: zh.analyticsChartHelp })).toBeTruthy()
    expect(screen.queryByText(en.analyticsSubtitle)).toBeNull()
    expect(translate).toHaveBeenCalledWith('analyticsSubtitle')
    expect(translate).toHaveBeenCalledWith('analyticsByDay')
    expect(translate).toHaveBeenCalledWith('analyticsByModel')
    expect(translate).toHaveBeenCalledWith('analyticsChartHelp')
  })

  it('switches viewing account, clears old data immediately and reads that account’s quota', async () => {
    let resolveNext: (report: AnalyticsReport) => void = () => {}
    const read = vi.fn().mockResolvedValueOnce(createAnalyticsReport({ accountRef: 'ACCOUNT_A' }))
      .mockReturnValueOnce(new Promise<AnalyticsReport>(resolve => { resolveNext = resolve }))
    const p = props({ readAnalytics: read }); render(<AnalyticsDialog {...p} />)
    await screen.findAllByText('deepseek-v4.1-flash')
    fireEvent.change(screen.getByRole('combobox', { name: en.analyticsAccount }), { target: { value: 'ACCOUNT_B' } })
    expect(screen.queryByText('$1.23')).toBeNull()
    await waitFor(() => expect(read).toHaveBeenLastCalledWith({ accountRef: 'ACCOUNT_B', range: '30d' }, expect.any(AbortSignal)))
    expect(p.readQuota).toHaveBeenLastCalledWith('ACCOUNT_B')
    await act(async () => { resolveNext(createAnalyticsReport({ accountRef: 'ACCOUNT_B' }, { byModel: [{ ...analyticsCounts, provider: 'opencode', model: 'research-model' }] })) })
    expect(await screen.findAllByText('research-model')).toHaveLength(2)
    expect(accounts[0].apiKeyEnv).toBe('ACCOUNT_A')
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
    expect(read.mock.calls[1][0]).toEqual({ accountRef: 'ACCOUNT_A', range: '30d', refresh: true })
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

  it('keeps history usable when quota fails and localizes the new surface', async () => {
    render(<AnalyticsDialog {...props({ readQuota: async () => { throw new Error('no quota') }, t: key => zh[key], getLocale: () => 'zh-CN' })} />)
    expect(await screen.findByText(zh.analyticsQuotaFailed)).toBeTruthy()
    expect(screen.getByText(zh.analyticsSubtitle)).toBeTruthy()
    expect(screen.getAllByText('deepseek-v4.1-flash')).toHaveLength(2)
  })

  it('still shows official allowance when the key lacks history permission', async () => {
    render(<AnalyticsDialog {...props({ readAnalytics: async () => { throw failure('permission-denied') } })} />)
    expect(await screen.findByText(en.analyticsPermission)).toBeTruthy()
    expect(screen.getByRole('progressbar', { name: en.usage_monthly }).getAttribute('value')).toBe('82')
  })

  it('supports keyboard and pointer/touch selection, including zero-activity days', async () => {
    render(<AnalyticsDialog {...props()} />)
    await screen.findAllByText('deepseek-v4.1-flash')
    const days = Array.from(document.querySelectorAll<HTMLButtonElement>('button[data-day]'))
    days[1].focus()
    fireEvent.keyDown(days[1], { key: 'Home' })
    expect(document.activeElement).toBe(days[0])
    fireEvent.keyDown(days[0], { key: 'ArrowRight' })
    expect(document.activeElement).toBe(days[1])
    fireEvent.click(days[1])
    expect(days[1].getAttribute('aria-pressed')).toBe('true')
    fireEvent.pointerLeave(document.querySelector(`.${css.plot}`)!)
    expect(document.querySelector(`.${css.dayDetail}`)?.textContent).toContain('$0.0000')
    fireEvent.keyDown(days[1], { key: 'Escape' })
    expect(screen.getByText(en.analyticsSelectDay)).toBeTruthy()
    fireEvent.pointerEnter(days[0])
    expect(document.querySelector(`.${css.dayDetail}`)?.textContent).toContain('$1.23')
  })

  it('leaves Escape unhandled when focus is outside the chart so the Host dialog can close', async () => {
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

  it('consumes Escape to clear a pinned day, then lets the next Escape close the Host dialog', async () => {
    const onClose = vi.fn()
    render(<AnalyticsDialog {...props({ onClose })} />)
    await screen.findAllByText('deepseek-v4.1-flash')
    const days = Array.from(document.querySelectorAll<HTMLButtonElement>('button[data-day]'))
    days[1].focus()
    fireEvent.click(days[1])
    expect(days[1].getAttribute('aria-pressed')).toBe('true')
    const atDocument = vi.fn()
    document.addEventListener('keydown', atDocument)
    try {
      fireEvent.keyDown(days[1], { key: 'Escape' })
      expect(atDocument).not.toHaveBeenCalled()
      expect(onClose).not.toHaveBeenCalled()
      expect(screen.getByText(en.analyticsSelectDay)).toBeTruthy()
      fireEvent.keyDown(days[1], { key: 'Escape' })
      expect(atDocument).toHaveBeenCalledTimes(1)
      expect(onClose).toHaveBeenCalledTimes(1)
    } finally { document.removeEventListener('keydown', atDocument) }
  })

  it('consumes Escape for a focused, unpinned day so keyboard users clear the inspector first', async () => {
    const onClose = vi.fn()
    render(<AnalyticsDialog {...props({ onClose })} />)
    await screen.findAllByText('deepseek-v4.1-flash')
    const days = Array.from(document.querySelectorAll<HTMLButtonElement>('button[data-day]'))
    const atDocument = vi.fn()
    document.addEventListener('keydown', atDocument)
    try {
      act(() => { days[0].focus() })
      expect(document.activeElement).toBe(days[0])
      expect(screen.queryByText(en.analyticsSelectDay)).toBeNull()
      fireEvent.keyDown(days[0], { key: 'Escape' })
      expect(atDocument).not.toHaveBeenCalled()
      expect(onClose).not.toHaveBeenCalled()
      expect(screen.getByText(en.analyticsSelectDay)).toBeTruthy()
      fireEvent.keyDown(days[0], { key: 'Escape' })
      expect(atDocument).toHaveBeenCalledTimes(1)
      expect(onClose).toHaveBeenCalledTimes(1)
    } finally { document.removeEventListener('keydown', atDocument) }
  })

  it('switches trend metrics and ranks distinct providers without conflating the same model', async () => {
    const read = vi.fn(async query => createAnalyticsReport(query, { byModel: [
      { ...analyticsCounts, model: 'shared-model', provider: 'opencode-go' },
      { ...analyticsCounts, model: 'shared-model', provider: 'opencode', requests: '500' },
    ] }))
    render(<AnalyticsDialog {...props({ readAnalytics: read })} />)
    await screen.findAllByText('shared-model')
    const trend = screen.getByRole('group', { name: en.analyticsByDay })
    fireEvent.click(within(trend).getByRole('button', { name: en.analyticsRequestsMode }))
    expect(within(trend).getByRole('button', { name: en.analyticsRequestsMode }).getAttribute('aria-pressed')).toBe('true')
    const ranking = screen.getByRole('group', { name: en.analyticsByModel })
    fireEvent.click(within(ranking).getByRole('button', { name: en.analyticsRequests }))
    expect(document.querySelector(`.${css.rankIdentity}`)?.textContent).toContain('opencode')
    const table = screen.getByRole('table')
    expect(within(table).getAllByText('shared-model')).toHaveLength(2)
    fireEvent.click(within(table).getByRole('button', { name: en.analyticsRequests }))
    expect(within(table).getByRole('columnheader', { name: /Requests/ }).getAttribute('aria-sort')).toBe('descending')
  })

  it.each(['account', 'range', 'close'] as const)('cancels an in-progress CSV export on %s changes', async change => {
    const pending = Promise.withResolvers<{ filename: string; csv: string }>()
    const exporter = vi.fn((_query: AnalyticsQuery, _signal?: AbortSignal) => pending.promise)
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const p = props({ exportAnalytics: exporter })
    const view = render(<AnalyticsDialog {...p} />)
    await screen.findAllByText('deepseek-v4.1-flash')
    fireEvent.click(screen.getByRole('button', { name: en.analyticsExport }))
    const signal = exporter.mock.calls[0]![1]!
    expect(signal.aborted).toBe(false)
    if (change === 'close') view.rerender(<AnalyticsDialog {...p} open={false} />)
    if (change === 'range') fireEvent.click(screen.getByRole('button', { name: en.analyticsRange7d }))
    if (change === 'account') fireEvent.change(screen.getByRole('combobox', { name: en.analyticsAccount }), { target: { value: 'ACCOUNT_B' } })
    expect(signal.aborted).toBe(true)
    await act(async () => pending.resolve({ filename: 'obsolete.csv', csv: 'obsolete' }))
    expect(click).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: en.analyticsExported })).toBeNull()
  })

  it('exports only the selected account and period and releases the download URL', async () => {
    const createUrl = vi.fn(() => 'blob:fixture'), revoke = vi.fn()
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createUrl })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revoke })
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const exporter = vi.fn(async () => ({ filename: 'official.csv', csv: 'day,requests\r\n2026-11-06,12\r\n' }))
    render(<AnalyticsDialog {...props({ exportAnalytics: exporter })} />)
    await screen.findAllByText('deepseek-v4.1-flash')
    fireEvent.click(screen.getByRole('button', { name: en.analyticsExport }))
    await waitFor(() => expect(click).toHaveBeenCalledTimes(1))
    expect(screen.getByRole('button', { name: en.analyticsExported })).toBeTruthy()
    expect(exporter).toHaveBeenCalledWith({ accountRef: 'ACCOUNT_A', range: '30d' }, expect.any(AbortSignal))
    expect(createUrl).toHaveBeenCalledWith(expect.any(Blob))
    await waitFor(() => expect(revoke).toHaveBeenCalledWith('blob:fixture'), { timeout: 2000 })
  })

  it('supports usage-amount trend mode, interactive legend filtering, cache-hit table column and distribution cross-highlighting', async () => {
    const read = vi.fn(async query => createAnalyticsReport(query, {
      byModel: [
        { ...analyticsCounts, model: 'alpha-model', provider: 'opencode-go', inputTokens: '100', cacheReadTokens: '900', cacheWriteTokens: '0' },
        { ...analyticsCounts, model: 'beta-model', provider: 'opencode', inputTokens: '900', cacheReadTokens: '100', cacheWriteTokens: '0' },
      ],
    }))
    render(<AnalyticsDialog {...props({ readAnalytics: read })} />)
    await screen.findAllByText('alpha-model')

    const yAxisBefore = document.querySelector(`.${css.yAxis}`)?.textContent
    const legend = document.querySelector(`.${css.legend}`) as HTMLElement
    const cacheReadBtn = within(legend).getByRole('button', { name: en.analyticsCacheRead })
    fireEvent.click(cacheReadBtn)
    expect(cacheReadBtn.getAttribute('aria-pressed')).toBe('false')
    expect(document.querySelector(`.${css.yAxis}`)?.textContent).not.toBe(yAxisBefore)
    fireEvent.click(cacheReadBtn)
    expect(cacheReadBtn.getAttribute('aria-pressed')).toBe('true')

    const trend = screen.getByRole('group', { name: en.analyticsByDay })
    fireEvent.click(within(trend).getByRole('button', { name: en.analyticsSpendMode }))
    expect(within(trend).getByRole('button', { name: en.analyticsSpendMode }).getAttribute('aria-pressed')).toBe('true')
    expect(document.querySelector(`.${css.yAxis}`)?.textContent).toContain('$')

    const table = screen.getByRole('table')
    expect(within(table).getByRole('columnheader', { name: en.analyticsCacheHit })).toBeTruthy()
    expect(table.querySelectorAll('tbody th[scope="row"]')).toHaveLength(2)
    expect(within(table).getByText('90.0%')).toBeTruthy()
    expect(within(table).getByText('10.0%')).toBeTruthy()

    const rankButtons = Array.from(document.querySelectorAll<HTMLButtonElement>(`.${css.rankRow}`))
    fireEvent.click(rankButtons[0]!)
    expect(rankButtons[0]!.getAttribute('aria-pressed')).toBe('true')
    expect(table.querySelectorAll('tbody tr[data-highlighted="true"]')).toHaveLength(1)
  })

  it('clears a removed account and resets identity when credentials change while remaining open', async () => {
    const read = vi.fn(async query => createAnalyticsReport(query))
    const p = props({ readAnalytics: read })
    const view = render(<AnalyticsDialog {...p} contextKey={0} />)
    await screen.findAllByText('deepseek-v4.1-flash')
    view.rerender(<AnalyticsDialog {...p} accounts={[accounts[1]]} contextKey={1} />)
    await waitFor(() => expect(read).toHaveBeenLastCalledWith({ accountRef: 'ACCOUNT_B', range: '30d' }, expect.any(AbortSignal)))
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
})
