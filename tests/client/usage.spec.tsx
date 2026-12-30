import { describe, afterEach, beforeEach, expect, it, vi } from 'vitest'
import css from '../../src/client/usage/UsagePill.module.css'
import triggerStyle from '../../src/client/usage/UsageTrigger.module.css'
import sidebar from '../../src/client/usage/SidebarQuota.module.css'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { flushSync } from 'react-dom'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ModelDirectoryState } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type { GoUsage, AnalyticsQuery, GoSessionAccount } from '../../src/shared/contracts.ts'
import { createSharedUsageStore } from '../../src/client/usage/usage-store.ts'
import { UsagePill } from '../../src/client/usage/UsagePill.tsx'
import { nextPeriod } from '../../src/client/usage/SidebarQuotaCard.tsx'
import { SidebarQuota, SidebarQuotaOverlay } from '../../src/client/usage/SidebarQuota.tsx'
import { createSidebarQuotaPlacement } from '../../src/client/usage/sidebar-quota-placement.ts'
import { en } from '../../src/client/i18n/index.ts'
import { GO_THEME_TOKENS, themeStyle } from '../../src/client/theme/tokens.ts'
import { hostSchemeOf, HostSchemeProvider, useGoThemeTokens } from '../../src/client/theme/host-scheme.ts'
import { testHostTheme, testUsageStore, createAnalyticsReport, createConfigForm, defaultClientSettings } from '../support/client.ts'
import type { OpencodeGoSettings } from '../../src/client/settings/controller.ts'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'

describe("conversation usage", () => {
  const usageSettings = (value: OpencodeGoSettings = {}) => {
    const host = createConfigForm<OpencodeGoSettings>()
    host.publish({ status: 'ready', value: { ...defaultClientSettings, showSidebarQuota: true, accounts: [{ id: 'primary', name: en.accountDefault, apiKeyEnv: 'OPENCODE_API_KEY' }], ...value } })
    return host
  }

  let settings: ConfigForm<OpencodeGoSettings>

  beforeEach(() => { vi.useFakeTimers(); settings = usageSettings().form; localStorage.clear() })

  afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })

  const t = (key: string) => en[key as keyof typeof en]

  const usageWindow = { status: 'ok' as const, percent: 10, resetsAt: '2026-09-21T00:00:00Z' }

  const usage = { source: 'account-a', rolling: { ...usageWindow, percent: 0 }, weekly: usageWindow, monthly: { ...usageWindow, percent: 7 } }

  const updated = { ...usage, rolling: { ...usageWindow, percent: 25 }, weekly: { ...usageWindow, percent: 30 } }

  const transientMessage = 'usage request failed: network error (ECONNRESET)'

  const directory = (provider = 'deepseek') => createSnapshotStore<ModelDirectoryState>({
    current: { provider, model: provider === 'dsh-opencode-go' ? 'deepseek-v4-pro' : 'deepseek-chat' }, routable: true,
    groups: [], failures: [], status: 'ready', error: null,
  })

  const usageError = (options: { retainPrevious?: boolean; retryable?: boolean; source?: string | null; message?: string } = {}) =>
    Object.assign(new Error(options.message ?? transientMessage), {
      code: 'opencode-go/usage-unavailable',
      details: {
        retryable: options.retryable ?? true,
        retainPrevious: options.retainPrevious ?? true,
        ...(options.source === null ? {} : { source: options.source ?? 'account-a' }),
      },
    })

  const trigger = () => screen.getByRole<HTMLButtonElement>('button', { name: new RegExp(en.usageTitle) })

  const sidebarQuota = () => screen.getByRole('group', { name: new RegExp(en.usageTitle) })

  const pickQuotaAccount = (name: string) => {
    flushSync(() => { fireEvent.click(within(sidebarQuota()).getByRole('button', { name: new RegExp(en.sidebarChooseAccount) })) })
    const menu = screen.getByRole('group', { name: en.sidebarChooseAccount })
    fireEvent.click(within(menu).getByRole('button', { name: new RegExp('^' + name) }))
  }

  const percentageLabel = (value: GoUsage) => `${en.usageRollingShort} ${value.rolling.percent}% · ${en.usageWeekShort} ${value.weekly.percent}%`

  const accountSuffix = (name: string) => ` · ${name}`

  const defaultAccountSuffix = accountSuffix(en.accountDefault)

  const rectOf = (left: number, top: number, width: number, height: number): DOMRect => ({
    x: left, y: top, left, top, right: left + width, bottom: top + height, width, height,
    toJSON: () => ({}),
  }) as DOMRect

  const floatingHeightCap = (card: HTMLElement): number => {
    const insets = card.style.getPropertyValue('--sidebar-quota-max-height').match(/100vh - (\d+)px/)
    return insets ? window.innerHeight - Number(insets[1]) : Number.parseFloat(card.style.maxHeight)
  }

  const mockFloatingGeometry = (naturalHeight: number | ((width: number) => number) = 220): void => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains(sidebar.sidebarFloatCard)) {
        const left = Number.parseFloat(this.style.left) || 12
        const desiredTop = Number.parseFloat(this.style.top) || 12
        const width = Number.parseFloat(this.style.width) || 320
        const contentHeight = typeof naturalHeight === 'number' ? naturalHeight : naturalHeight(width)
        const maxHeight = floatingHeightCap(this) || contentHeight
        const height = Number.parseFloat(this.style.height) || Math.min(contentHeight, maxHeight)
        const bottomRoom = this.style.getPropertyValue('--sidebar-quota-bottom-room').match(/100vh - ([-\d.]+)px/)
        const top = bottomRoom ? desiredTop + Math.min(0, window.innerHeight - Number(bottomRoom[1]) - height) : desiredTop
        return rectOf(left, top, width, height)
      }
      if (this.classList.contains(sidebar.sidebarFloatLayer)) return rectOf(0, 0, 1024, 768)
      if (this.classList.contains(sidebar.sidebarHead)) return rectOf(0, 0, 260, 22)
      if (this.classList.contains(sidebar.sidebarSetupText)) return rectOf(0, 0, 240, 18)
      if (this.classList.contains(sidebar.sidebarSetupAction)) return rectOf(0, 0, 110, 28)
      if (this.classList.contains(sidebar.sidebarSetupStatus)) return rectOf(0, 0, 220, 16)
      return rectOf(0, 0, 320, 220)
    })
  }

  const twoAccounts = [
    { id: 'a', name: 'Primary', apiKeyEnv: 'ACCOUNT_A' },
    { id: 'b', name: 'Backup', apiKeyEnv: 'ACCOUNT_B' },
  ]

  it('shows average used quota and availability for unique enabled keys alongside the current session', async () => {
    const accounts = twoAccounts.map(row => ({ ...row, enabled: true }))
    const host = usageSettings({ accounts, apiKeyEnv: 'ACCOUNT_A' })
    const readAccount = vi.fn(async (ref: string) => ref === 'ACCOUNT_A' ? usage : updated)
    const readPool = vi.fn(async () => ({
      accounts: accounts.map(row => ({ ref: row.apiKeyEnv, state: 'configured' as const })),
      eligibleRefs: ['ACCOUNT_A', 'ACCOUNT_B'], coolingRefs: ['ACCOUNT_B'], configuredCount: 2, ready: true,
    }))
    const usageStore = createSharedUsageStore({ readAccount, readActive: vi.fn() })
    await act(async () => {
      render(<SidebarQuota wide settings={host.form} usageStore={usageStore} readPool={readPool} t={t} />)
    })
    expect(screen.getByText(en.poolUsed)).toBeTruthy()
    expect(screen.getByText('1/2 available')).toBeTruthy()
    expect(sidebarQuota().querySelector(`.${sidebar.poolCard}`)?.getAttribute('aria-label')).toContain('13%')
    expect(sidebarQuota().querySelector(`.${sidebar.poolCard}`)?.getAttribute('aria-label')).toContain('20%')
    expect(sidebarQuota().querySelector(`.${sidebar.poolCard}`)?.getAttribute('aria-label')).toContain('7%')
    expect(readAccount).toHaveBeenCalledTimes(2)
    expect(sidebarQuota().getAttribute('aria-label')).toContain(percentageLabel(usage))
    await act(async () => { host.publish({ value: { showSidebarQuota: true, accounts: [accounts[0]!, { ...accounts[1]!, enabled: false }] } }) })
    expect(screen.queryByText(en.poolUsed)).toBeNull()
  })

  it('treats rate-limited windows as 100% used and syncs pool average on refresh, partial failure, and delayed readiness', async () => {
    const accounts = twoAccounts.map(row => ({ ...row, enabled: true }))
    const host = usageSettings({ accounts, apiKeyEnv: 'ACCOUNT_A' })
    let readingA: GoUsage = {
      source: 'account-a',
      rolling: { ...usageWindow, percent: 0, status: 'ok' },
      weekly: { ...usageWindow, percent: 0, status: 'ok' },
      monthly: { ...usageWindow, percent: 60, status: 'rate-limited' },
    }
    let readingB: GoUsage = {
      source: 'account-b',
      rolling: { ...usageWindow, percent: 0, status: 'ok' },
      weekly: { ...usageWindow, percent: 0, status: 'ok' },
      monthly: { ...usageWindow, percent: 0, status: 'ok' },
    }
    let failB = false
    let ready = false
    const readAccount = vi.fn(async (ref: string) => {
      if (ref === 'ACCOUNT_A') return readingA
      if (failB) throw usageError({ retainPrevious: false, source: 'account-b' })
      return readingB
    })
    const readPool = vi.fn(async () => ready
      ? {
          accounts: accounts.map(row => ({ ref: row.apiKeyEnv, state: 'configured' as const })),
          eligibleRefs: ['ACCOUNT_A', 'ACCOUNT_B'], configuredCount: 2, ready: true,
        }
      : {
          accounts: accounts.map(row => ({ ref: row.apiKeyEnv, state: 'unknown' as const })),
          eligibleRefs: [], configuredCount: 0, ready: false,
        })
    const usageStore = createSharedUsageStore({ readAccount, readActive: vi.fn() })
    await act(async () => {
      render(<SidebarQuota wide settings={host.form} usageStore={usageStore} readPool={readPool} t={t} />)
    })
    expect(screen.queryByText(en.poolUsed)).toBeNull()

    // Delayed pool readiness populates within 1s without waiting 60s.
    ready = true
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
    expect(screen.getByText(en.poolUsed)).toBeTruthy()
    expect(screen.getByText('2/2 available')).toBeTruthy()
    expect(sidebarQuota().querySelector(`.${sidebar.poolCard}`)?.getAttribute('aria-label')).toMatch(/0% · .*0% · .*50%/)

    // Manual refresh forces all eligible pool accounts to refresh and updates the average immediately.
    readingA = { ...readingA, rolling: { ...usageWindow, percent: 50 }, weekly: { ...usageWindow, percent: 50 }, monthly: { ...usageWindow, percent: 50, status: 'ok' } }
    readingB = { ...readingB, rolling: { ...usageWindow, percent: 50 }, weekly: { ...usageWindow, percent: 50 }, monthly: { ...usageWindow, percent: 50, status: 'ok' } }
    await act(async () => { fireEvent.click(within(sidebarQuota()).getByRole('button', { name: en.usageRefresh })) })
    expect(sidebarQuota().querySelector(`.${sidebar.poolCard}`)?.getAttribute('aria-label')).toMatch(/50% · .*50% · .*50%/)

    // Partial failure hides the average instead of displaying stale or skewed capacity.
    failB = true
    await act(async () => { fireEvent.click(within(sidebarQuota()).getByRole('button', { name: en.usageRefresh })) })
    expect(screen.queryByText(en.poolUsed)).toBeNull()
  })

  it('clears a previewed backup account when disabled and does not jump back on re-enable', async () => {
    const accounts = twoAccounts.map(row => ({ ...row, enabled: true }))
    const host = usageSettings({ accounts, apiKeyEnv: 'ACCOUNT_A' })
    const readAccount = vi.fn(async (ref: string) => ref === 'ACCOUNT_A' ? usage : updated)
    const usageStore = createSharedUsageStore({ readAccount, readActive: vi.fn() })
    await act(async () => {
      render(<SidebarQuota wide settings={host.form} usageStore={usageStore} t={t} />)
    })
    expect(sidebarQuota().getAttribute('aria-label')).toContain('Primary')

    await act(async () => { pickQuotaAccount('Backup') })
    expect(sidebarQuota().getAttribute('aria-label')).toContain('Backup')

    await act(async () => { host.publish({ value: { showSidebarQuota: true, accounts: [accounts[0]!, { ...accounts[1]!, enabled: false }] } }) })
    expect(sidebarQuota().getAttribute('aria-label')).toContain('Primary')

    await act(async () => { host.publish({ value: { showSidebarQuota: true, accounts } }) })
    expect(sidebarQuota().getAttribute('aria-label')).toContain('Primary')
    expect(sidebarQuota().getAttribute('aria-label')).not.toContain('Backup')
  })

  it('shares one request, manual refresh and credential invalidation across the sidebar and composer', async () => {
    const host = usageSettings({ usageDisplay: 'always', accounts: [twoAccounts[0]!], apiKeyEnv: 'ACCOUNT_A' })
    const readAccount = vi.fn().mockResolvedValueOnce(usage).mockResolvedValueOnce(updated).mockResolvedValue(usage)
    const usageStore = createSharedUsageStore({ readAccount, readActive: vi.fn(), settings: () => host.form.getSnapshot().value })
    const props = { t, usageStore, settings: host.form, sessionId: 'chat', sessionAccount: { ref: 'ACCOUNT_A' } }
    await act(async () => {
      render(<><UsagePill {...props} directory={directory()} /><SidebarQuota {...props} wide /></>)
    })
    expect(readAccount).toHaveBeenCalledExactlyOnceWith('ACCOUNT_A')
    expect(trigger().title).toContain(percentageLabel(usage))
    await act(async () => { fireEvent.click(within(sidebarQuota()).getByRole('button', { name: en.usageRefresh })) })
    expect(readAccount).toHaveBeenCalledTimes(2)
    expect(trigger().title).toContain(percentageLabel(updated))
    expect(sidebarQuota().getAttribute('aria-label')).toContain(percentageLabel(updated))
    await act(async () => { usageStore.invalidate('ACCOUNT_A') })
    expect(readAccount).toHaveBeenCalledTimes(3)
    expect(trigger().title).toContain(percentageLabel(usage))
    expect(sidebarQuota().getAttribute('aria-label')).toContain(percentageLabel(usage))
  })

  const threeAccounts = [
    ...twoAccounts,
    { id: 'c', name: 'Travel', apiKeyEnv: 'ACCOUNT_C' },
  ]

  const tick = async (milliseconds = 60_000) => { await act(async () => { await vi.advanceTimersByTimeAsync(milliseconds) }) }

  const showDetails = () => { fireEvent.click(trigger()) }

  it.each([undefined, 'badge', 'concentric', 'fill', 'bars', 'rings'] as const)('applies input quota style %s and border toggle without restarting polling or closing details', async usagePillStyle => {
    const host = usageSettings({ usageDisplay: 'always', usagePillStyle })
    const read = vi.fn().mockResolvedValue(usage)
    await act(async () => { render(<UsagePill settings={host.form} directory={directory()} usageStore={testUsageStore(read)} t={t} />) })
    expect(trigger().getAttribute('data-pill-style')).toBe(usagePillStyle ?? 'badge')
    expect(trigger().getAttribute('data-pill-border')).toBe('true')
    expect(trigger().classList.contains(css.borderless)).toBe(false)
    showDetails()
    const next = usagePillStyle === 'concentric' ? 'rings' : 'concentric'
    await act(async () => { host.publish({ value: { ...host.form.getSnapshot().value, usageDisplay: 'always', usagePillStyle: next, usagePillBorder: false } }) })
    expect(trigger().getAttribute('data-pill-style')).toBe(next)
    expect(trigger().getAttribute('data-pill-border')).toBe('false')
    expect(trigger().classList.contains(css.borderless)).toBe(true)
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(read).toHaveBeenCalledOnce()
  })

  it('renders a borderless badge and each visual geometry accurately', async () => {
    const pill = usageSettings({ usageDisplay: 'always', usagePillStyle: 'badge', usagePillBorder: false })
    const read = vi.fn().mockResolvedValue({
      ...usage,
      rolling: { ...usageWindow, percent: 85 },
      weekly: { ...usageWindow, status: 'rate-limited' as const, percent: 100 },
    })
    await act(async () => { render(<UsagePill settings={pill.form} directory={directory()} usageStore={testUsageStore(read)} t={t} />) })
    expect(trigger().getAttribute('data-pill-style')).toBe('badge')
    expect(trigger().getAttribute('data-pill-border')).toBe('false')
    expect(trigger().classList.contains(css.borderless)).toBe(true)

    await act(async () => { pill.publish({ value: { usageDisplay: 'always', usagePillStyle: 'concentric', usagePillBorder: true } }) })
    expect(trigger().querySelector(`.${css.compactIcon}[data-level="limited"] svg`)).toBeTruthy()
    expect(trigger().querySelectorAll(`.${css.fullReading} svg`)).toHaveLength(1)
    expect(trigger().querySelectorAll(`.${css.fullReading} circle`)).toHaveLength(4)
    expect(trigger().querySelector(`.${triggerStyle.ringArc}[data-role="rolling"]`)?.getAttribute('data-level')).toBe('high')
    expect(trigger().querySelector(`.${triggerStyle.ringArc}[data-role="weekly"]`)?.getAttribute('data-level')).toBe('limited')
    expect(trigger().querySelector(`.${css.valTone}[data-level="high"]`)?.textContent).toBe('85%')
    expect(trigger().querySelector(`.${css.valTone}[data-level="limited"]`)?.textContent).toBe('100%!')

    await act(async () => { pill.publish({ value: { usageDisplay: 'always', usagePillStyle: 'rings', usagePillBorder: false } }) })
    expect(trigger().querySelectorAll(`.${css.fullReading} svg`)).toHaveLength(2)
    expect(trigger().classList.contains(css.borderless)).toBe(true)

    await act(async () => { pill.publish({ value: { usageDisplay: 'always', usagePillStyle: 'bars', usagePillBorder: true } }) })
    expect(trigger().querySelectorAll('progress')).toHaveLength(2)

    await act(async () => { pill.publish({ value: { usageDisplay: 'always', usagePillStyle: 'fill', usagePillBorder: true } }) })
    expect((trigger().querySelector(`.${triggerStyle.fillBar}`) as HTMLElement).style.width).toBe('85%')
    expect((trigger().querySelector(`.${triggerStyle.fillBottom}`) as HTMLElement).style.width).toBe('100%')
  })

  it('loads the sidebar trend only after the trend tab is selected', async () => {
    const host = usageSettings({ showSidebarQuota: true, sidebarQuotaStyle: 'segmented', accounts: [twoAccounts[0]!], apiKeyEnv: 'ACCOUNT_A' })
    const readAnalytics = vi.fn(async (query: AnalyticsQuery) => createAnalyticsReport(query))
    await act(async () => {
      render(<SidebarQuota wide settings={host.form} usageStore={testUsageStore(vi.fn().mockResolvedValue(usage))}
        readAnalytics={readAnalytics} t={t} getLocale={() => 'en'} />)
    })
    expect(readAnalytics).not.toHaveBeenCalled()
    const stage = within(sidebarQuota()).getByRole('tabpanel')
    expect(stage.hasAttribute('data-pool')).toBe(false)
    await act(async () => {
      fireEvent.click(within(sidebarQuota()).getByRole('tab', { name: en.sidebarQuotaTabTrend }))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(within(sidebarQuota()).getByRole('tabpanel')).toBe(stage)
    expect(stage.hasAttribute('data-pool')).toBe(false)
    expect(readAnalytics).toHaveBeenCalledWith({ accountRef: 'ACCOUNT_A', range: '7d', includeDays: true }, expect.any(AbortSignal))
    expect(within(sidebarQuota()).getByText(en.sidebarQuotaTrendToday, { exact: false })).toBeTruthy()
  })

  it('keeps all trend totals tied to their own fields and forces manual refresh', async () => {
    vi.setSystemTime(Date.UTC(2026, 10, 6, 12))
    const host = usageSettings({ showSidebarQuota: true, accounts: twoAccounts, apiKeyEnv: 'ACCOUNT_A' })
    const readAnalytics = vi.fn(async (query: AnalyticsQuery) => {
      const result = createAnalyticsReport(query)
      result.byDay![1] = { ...result.byDay![1]!, tokens: '5000000', requests: '30', costMicroCents: '250000000' }
      return result
    })
    await act(async () => {
      render(<SidebarQuota wide settings={host.form} usageStore={testUsageStore(vi.fn().mockResolvedValue(usage))}
        readAnalytics={readAnalytics} t={t} getLocale={() => 'en'} />)
    })
    await act(async () => { fireEvent.click(screen.getByRole('tab', { name: en.sidebarQuotaTabTrend })) })
    const buttons = Array.from(sidebarQuota().querySelectorAll('.' + sidebar.sidebarTrendMetrics + ' button'))
    expect(buttons).toHaveLength(3)
    for (const button of buttons) {
      fireEvent.click(button)
      expect(buttons.map(button => button.querySelector('strong')?.textContent)).toEqual(['5M', '30', '$2.50'])
    }
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.usageRefresh })) })
    expect(readAnalytics).toHaveBeenLastCalledWith({ accountRef: 'ACCOUNT_A', range: '7d', includeDays: true, refresh: true }, expect.any(AbortSignal))
  })

  it('never re-caches a response from an invalidated credential', async () => {
    let resolve!: (value: GoUsage) => void
    const readAccount = vi.fn(async () => updated).mockImplementationOnce(() => new Promise(done => { resolve = done }))
    const store = createSharedUsageStore({ readActive: readAccount, readAccount })
    const old = store.readAccount('ACCOUNT_A')
    store.invalidate('ACCOUNT_A')
    await store.readAccount('ACCOUNT_A')
    resolve(usage)
    await expect(old).rejects.toMatchObject({ name: 'AbortError' })
    expect(await store.readAccount('ACCOUNT_A')).toEqual(updated)
    expect(readAccount).toHaveBeenCalledTimes(2)
  })

  it('only uses an observed adjacent reset for the same account and plan', () => {
    const now = Date.UTC(2026, 11, 13)
    const old = { account: 'a', reset: '2026-12-01T00:00:00Z' }
    const next = '2027-01-01T00:00:00Z'
    expect(nextPeriod(old, 'a', next, now).start).toBe(old.reset)
    expect(nextPeriod(old, 'a', '2026-12-01T08:00:00+08:00', now)).toBe(old)
    expect(nextPeriod(old, 'b', next, now).start).toBeUndefined()
    expect(nextPeriod(old, 'a', next, Date.UTC(2026, 10, 29)).start).toBeUndefined()
    expect(nextPeriod({ ...old, reset: '2026-10-01' }, 'a', next, now).start).toBeUndefined()
  })

  it.each(['segmented', 'gauge', 'compact'] as const)('shows quota alone with no empty sections in %s', async sidebarQuotaStyle => {
    const accounts = twoAccounts.map(row => ({ ...row, enabled: true }))
    const host = usageSettings({ showSidebarQuota: true, sidebarQuotaStyle, accounts, apiKeyEnv: 'ACCOUNT_A',
      sidebarQuotaModules: ['quota', 'tabs', 'content'] })
    const readPool = vi.fn()
    const readAnalytics = vi.fn()
    await act(async () => {
      render(<SidebarQuota wide settings={host.form} usageStore={createSharedUsageStore({ readAccount: async () => usage, readActive: vi.fn() })}
        readAnalytics={readAnalytics} readPool={readPool} t={t} />)
    })
    const card = sidebarQuota()
    expect(card.querySelector('[data-auto="quota"]')).toBeTruthy()
    expect(within(card).getAllByRole('progressbar')).toHaveLength(3)
    expect(card.querySelector('button, [role="tablist"]')).toBeNull()
    expect(card.textContent).not.toContain(en.sidebarQuotaForecastTitle)
    expect(readPool).not.toHaveBeenCalled()
    expect(readAnalytics).not.toHaveBeenCalled()
  })

  it('orders custom actions and falls back to settings when the console is unavailable', async () => {
    const host = usageSettings({ showSidebarQuota: true, accounts: twoAccounts, apiKeyEnv: 'ACCOUNT_A',
      sidebarQuotaModules: ['console', 'refresh', 'quota', 'tabs', 'forecast', 'content'] })
    const openConsole = vi.fn(() => false)
    const openSettings = vi.fn(async () => true)
    await act(async () => {
      render(<SidebarQuota wide settings={host.form} openConsole={openConsole} openSettings={openSettings}
        usageStore={createSharedUsageStore({ readAccount: async () => usage, readActive: vi.fn() })} t={t} />)
    })
    const card = sidebarQuota()
    const buttons = within(card).getAllByRole('button')
    expect(buttons.map(button => button.getAttribute('aria-label'))).toEqual([en.editor_console, en.usageRefresh])
    expect(card.textContent!.indexOf(en.sidebarQuotaForecastTitle)).toBeGreaterThanOrEqual(0)
    expect(card.textContent!.indexOf(en.sidebarQuotaForecastTitle)).toBeLessThan(card.textContent!.indexOf(en.usage_rolling))
    await act(async () => fireEvent.click(buttons[0]))
    expect(openConsole).toHaveBeenCalledOnce()
    expect(openSettings).toHaveBeenCalledOnce()
  })

  it.each(['segmented', 'gauge', 'compact'] as const)('renders the selected sidebar quota layout %s with a fixed stage tabpanel', async sidebarQuotaStyle => {
    const accounts = twoAccounts.map(row => ({ ...row, enabled: true }))
    const host = usageSettings({ showSidebarQuota: true, sidebarQuotaStyle, accounts, apiKeyEnv: 'ACCOUNT_A' })
    const readAccount = vi.fn(async (ref: string) => ref === 'ACCOUNT_A' ? usage : updated)
    const readPool = vi.fn(async () => ({
      accounts: accounts.map(row => ({ ref: row.apiKeyEnv, state: 'configured' as const })),
      eligibleRefs: ['ACCOUNT_A', 'ACCOUNT_B'], configuredCount: 2, ready: true,
    }))
    await act(async () => {
      render(<SidebarQuota wide settings={host.form} usageStore={createSharedUsageStore({ readAccount, readActive: vi.fn() })} readPool={readPool} t={t} />)
    })
    expect(sidebarQuota().getAttribute('data-quota-style')).toBe(sidebarQuotaStyle)
    const stage = within(sidebarQuota()).getByRole('tabpanel')
    expect(stage.getAttribute('data-quota-stage')).toBe(sidebarQuotaStyle)
    expect(within(sidebarQuota()).getByRole('progressbar', { name: en.usage_rolling })).toBeTruthy()
    if (sidebarQuotaStyle === 'gauge') {
      expect(sidebarQuota().querySelector(`.${sidebar.sidebarGaugeRing}`)).toBeTruthy()
    }
    if (sidebarQuotaStyle === 'compact') {
      expect(within(sidebarQuota()).getAllByRole('tab')).toHaveLength(2)
      expect(sidebarQuota().querySelector(`.${sidebar.poolCompact}`)).toBeTruthy()
      expect(within(sidebarQuota()).getByText(en.poolUsedShort)).toBeTruthy()
      const labels = sidebarQuota().querySelectorAll(`.${sidebar.poolCompactItem} small`)
      expect(Array.from(labels, element => element.textContent)).toEqual([en.usageRollingShort, en.usageWeekShort, en.usageMonthShort])
    } else {
      expect(sidebarQuota().querySelector(`.${sidebar.poolCard}`)).toBeTruthy()
    }
    for (const name of [en.sidebarQuotaTabTrend, en.sidebarQuotaTabQuota]) {
      expect(stage.hasAttribute('data-pool')).toBe(true)
      await act(async () => { fireEvent.click(within(sidebarQuota()).getByRole('tab', { name })) })
      expect(within(sidebarQuota()).getByRole('tabpanel')).toBe(stage)
      expect(stage.getAttribute('data-quota-stage')).toBe(sidebarQuotaStyle)
    }
  })

  it.each([
    { enabled: true, showSidebarQuota: undefined, shown: false },
    { enabled: true, showSidebarQuota: false, shown: false },
    { enabled: false, showSidebarQuota: true, shown: false },
  ])('defaults sidebar quota on for an old snapshot and preserves an explicit false: %j', async ({ shown, ...value }) => {
    const host = usageSettings({ usageDisplay: 'always', ...value })
    const read = vi.fn().mockResolvedValue(usage)
    await act(async () => { render(<SidebarQuota wide settings={host.form} usageStore={testUsageStore(read)} t={t} />) })
    if (!shown) {
      expect(screen.queryByRole('group', { name: new RegExp(en.usageTitle) })).toBeNull()
      await tick()
      expect(read).not.toHaveBeenCalled()
      return
    }
    expect(sidebarQuota()).toBeTruthy()
    expect(read).toHaveBeenCalledOnce()
  })

  it('shows setup for an undescribed external key only after describe succeeds', async () => {
    const host = usageSettings({ showSidebarQuota: true })
    const read = vi.fn().mockResolvedValue(usage)
    let describeResult!: (value: Readonly<Record<string, { configured?: boolean }>>) => void
    const describe = vi.fn(() => new Promise<Readonly<Record<string, { configured?: boolean }>>>(resolve => { describeResult = resolve }))
    const openSettings = vi.fn(async () => true)
    const usageStore = testUsageStore(read)
    await act(async () => {
      render(<SidebarQuota wide settings={host.form} usageStore={usageStore} describeCredentials={describe}
        openSettings={openSettings} t={t} />)
    })
    expect(within(sidebarQuota()).getByText(en.sidebarCredentialChecking)).toBeTruthy()
    expect(within(sidebarQuota()).queryAllByRole('progressbar')).toHaveLength(0)
    expect(read).not.toHaveBeenCalled()
    await act(async () => { describeResult({ OPENCODE_API_KEY: { configured: false } }) })
    expect(within(sidebarQuota()).getByText(en.sidebarQuotaSetupHint)).toBeTruthy()
    expect(within(sidebarQuota()).queryAllByRole('progressbar')).toHaveLength(0)
    expect(read).not.toHaveBeenCalled()
    fireEvent.click(within(sidebarQuota()).getByRole('button', { name: en.sidebarQuotaConfigure }))
    expect(openSettings).toHaveBeenCalledOnce()

    describe.mockResolvedValue({ OPENCODE_API_KEY: { configured: true } })
    await act(async () => { usageStore.invalidate() })
    await act(async () => {})
    expect(read).toHaveBeenCalledOnce()
    expect(within(sidebarQuota()).getAllByRole('progressbar')).toHaveLength(3)
  })

  it('treats an explicit empty account list as unconfigured without describing or polling', async () => {
    const host = usageSettings({ showSidebarQuota: true, accounts: [] })
    const read = vi.fn().mockResolvedValue(usage)
    const describe = vi.fn(async () => ({}))
    const openSettings = vi.fn(async () => false)
    await act(async () => {
      render(<SidebarQuota wide settings={host.form} usageStore={testUsageStore(read)} describeCredentials={describe}
        openSettings={openSettings} t={t} />)
    })
    expect(within(sidebarQuota()).getByText(en.sidebarQuotaSetupHint)).toBeTruthy()
    expect(within(sidebarQuota()).queryAllByRole('progressbar')).toHaveLength(0)
    expect(describe).not.toHaveBeenCalled()
    expect(read).not.toHaveBeenCalled()
    fireEvent.click(within(sidebarQuota()).getByRole('button', { name: en.sidebarQuotaConfigure }))
    await act(async () => {})
    expect(openSettings).toHaveBeenCalledOnce()
    expect(within(sidebarQuota()).getByText(en.settingsNavigationUnavailable)).toBeTruthy()
  })

  it('routes the collapsed unconfigured icon to configuration and retries a failed status read', async () => {
    const host = usageSettings({ showSidebarQuota: true, accounts: twoAccounts, apiKeyEnv: 'ACCOUNT_A' })
    const read = vi.fn().mockResolvedValue(usage)
    const openSettings = vi.fn(async () => true)
    const describe = vi.fn()
      .mockRejectedValueOnce(new Error('credentials unavailable'))
      .mockResolvedValue({ ACCOUNT_A: { configured: false }, ACCOUNT_B: { configured: false } })
    await act(async () => {
      render(<SidebarQuota wide={false} settings={host.form} usageStore={testUsageStore(read)}
        describeCredentials={describe} openSettings={openSettings} t={t} />)
    })
    const retry = screen.getByRole('button', { name: en.sidebarCredentialRetry })
    fireEvent.click(retry)
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: en.sidebarQuotaConfigure }))
    expect(openSettings).toHaveBeenCalledOnce()
    expect(read).not.toHaveBeenCalled()
  })

  it('distinguishes credential describe failure from quota failure', async () => {
    const host = usageSettings({ showSidebarQuota: true, accounts: twoAccounts, apiKeyEnv: 'ACCOUNT_A' })
    const describe = vi.fn()
      .mockRejectedValueOnce(new Error('credentials unavailable'))
      .mockResolvedValue({ ACCOUNT_A: { configured: true }, ACCOUNT_B: { configured: true } })
    const readAccountUsage = vi.fn().mockRejectedValue(usageError())
    await act(async () => {
      render(<SidebarQuota wide settings={host.form} usageStore={testUsageStore(vi.fn(), readAccountUsage)}
        describeCredentials={describe} t={t} />)
    })
    expect(within(sidebarQuota()).getByText(en.sidebarCredentialFailed)).toBeTruthy()
    expect(within(sidebarQuota()).queryByText(en.sidebarQuotaConfigure)).toBeNull()
    fireEvent.click(within(sidebarQuota()).getByRole('button', { name: en.sidebarCredentialRetry }))
    await act(async () => {})
    expect(readAccountUsage).toHaveBeenCalledOnce()
    expect(within(sidebarQuota()).getByText(en.usageUnavailable)).toBeTruthy()
    expect(within(sidebarQuota()).queryByText(en.sidebarQuotaConfigure)).toBeNull()
  })

  it('updates setup after roster changes without applying stale describe responses', async () => {
    const host = usageSettings({ showSidebarQuota: true, accounts: [twoAccounts[0]!], apiKeyEnv: 'ACCOUNT_A' })
    const pending: Array<{ refs: string[]; resolve: (value: Readonly<Record<string, { configured?: boolean }>>) => void }> = []
    const describe = vi.fn((refs: readonly string[]) => new Promise<Readonly<Record<string, { configured?: boolean }>>>(
      resolve => { pending.push({ refs: [...refs], resolve }) },
    ))
    const readAccountUsage = vi.fn(async (ref: string) => ({ ...usage, source: ref }))
    await act(async () => {
      render(<SidebarQuota wide settings={host.form} usageStore={testUsageStore(vi.fn(), readAccountUsage)}
        describeCredentials={describe} t={t} />)
    })
    expect(pending[0]?.refs).toEqual(['ACCOUNT_A'])
    const value = host.form.getSnapshot().value ?? {}
    await act(async () => { host.publish({ value: { ...value, accounts: [twoAccounts[1]!], apiKeyEnv: 'ACCOUNT_B' } }) })
    expect(pending[1]?.refs).toEqual(['ACCOUNT_B'])
    await act(async () => { pending[0]!.resolve({ ACCOUNT_A: { configured: false } }) })
    expect(within(sidebarQuota()).getByText(en.sidebarCredentialChecking)).toBeTruthy()
    expect(within(sidebarQuota()).queryByText(en.sidebarQuotaConfigure)).toBeNull()
    await act(async () => { pending[1]!.resolve({ ACCOUNT_B: { configured: true } }) })
    expect(within(sidebarQuota()).getByText('Backup')).toBeTruthy()
    expect(readAccountUsage).toHaveBeenLastCalledWith('ACCOUNT_B')
    await act(async () => { host.publish({ value: { ...host.form.getSnapshot().value, accounts: [] } }) })
    expect(within(sidebarQuota()).getByText(en.sidebarQuotaSetupHint)).toBeTruthy()
    expect(within(sidebarQuota()).queryAllByRole('progressbar')).toHaveLength(0)
  })

  it('moves the only quota board between the footer and the shell overlay', async () => {
    const storage = new Map<string, string>()
    const placement = createSidebarQuotaPlacement({
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => { storage.set(key, value) },
    })
    placement.setOverlayReady(true)
    const host = usageSettings({ showSidebarQuota: true, accounts: [twoAccounts[0]!], apiKeyEnv: 'ACCOUNT_A' })
    const readAccountUsage = vi.fn(async () => ({ ...usage, source: 'ACCOUNT_A' }))
    const readAnalytics = vi.fn(async (query: AnalyticsQuery) => createAnalyticsReport(query))
    const props = {
      settings: host.form, usageStore: testUsageStore(vi.fn(), readAccountUsage), readAnalytics,
      describeCredentials: vi.fn(async () => ({ ACCOUNT_A: { configured: true } })), t,
    }
    let view!: ReturnType<typeof render>
    await act(async () => {
      view = render(<>
        <SidebarQuota {...props} placement={placement} wide />
        <SidebarQuotaOverlay {...props} placement={placement} />
      </>)
    })
    expect(screen.getAllByRole('group', { name: /OpenCode Go quota/i })).toHaveLength(1)
    expect(screen.getByRole('group', { name: /OpenCode Go quota/i }).closest('[class*="sidebarFloatCard"]')).toBeNull()
    expect(screen.queryAllByRole('separator', { name: en.sidebarQuotaResizeHandle })).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: en.sidebarQuotaFloat }))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(screen.getAllByRole('group', { name: /OpenCode Go quota/i })).toHaveLength(1)
    const handles = screen.getAllByRole('separator', { name: en.sidebarQuotaResizeHandle })
    expect(handles.map(item => item.dataset.resize)).toEqual(['w', 'e'])
    const floating = screen.getByRole('group', { name: /OpenCode Go quota/i })
    expect(floating.closest('[class*="sidebarFloatCard"]')).toBeTruthy()
    const dock = screen.getByRole('button', { name: en.sidebarQuotaDock })
    expect(document.activeElement).toBe(dock)
    await act(async () => { placement.setOverlayReady(false) })
    expect(screen.getByRole('group', { name: /OpenCode Go quota/i }).closest('[class*="sidebarFloatCard"]')).toBeNull()
    await act(async () => { placement.setOverlayReady(true) })
    expect(screen.getByRole('group', { name: /OpenCode Go quota/i }).closest('[class*="sidebarFloatCard"]')).toBeTruthy()
    await act(async () => { view.rerender(<>
      <SidebarQuota {...props} placement={placement} wide={false} />
      <SidebarQuotaOverlay {...props} placement={placement} />
    </>) })
    fireEvent.click(screen.getByRole('button', { name: en.sidebarQuotaDock }))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(screen.queryByRole('group', { name: /OpenCode Go quota/i })).toBeNull()
    expect(document.querySelector('[class*="sidebarFloatCard"]')).toBeNull()
    const icon = screen.getByRole('button', { name: en.sidebarAnalytics })
    expect(document.activeElement).toBe(icon)
    await act(async () => { host.publish({ value: { ...host.form.getSnapshot().value, showSidebarQuota: false } }) })
    expect(screen.queryByRole('group', { name: /OpenCode Go quota/i })).toBeNull()
    expect(screen.queryByRole('button', { name: en.sidebarAnalytics })).toBeNull()
    const calls = readAccountUsage.mock.calls.length
    await tick()
    expect(readAccountUsage).toHaveBeenCalledTimes(calls)
  })

  it('calls describeCredentials only for the renderable sidebar instance when docked and overlay are both mounted', async () => {
    const storage = new Map<string, string>()
    const placement = createSidebarQuotaPlacement({
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => { storage.set(key, value) },
    })
    placement.setOverlayReady(true)
    const host = usageSettings({ showSidebarQuota: true, accounts: [twoAccounts[0]!], apiKeyEnv: 'ACCOUNT_A' })
    const describeCredentials = vi.fn(async () => ({ ACCOUNT_A: { configured: true } }))
    const props = {
      settings: host.form,
      usageStore: testUsageStore(vi.fn(), vi.fn(async () => ({ ...usage, source: 'ACCOUNT_A' }))),
      describeCredentials,
      t,
    }
    await act(async () => {
      render(<>
        <SidebarQuota {...props} placement={placement} wide />
        <SidebarQuotaOverlay {...props} placement={placement} />
      </>)
    })
    expect(describeCredentials).toHaveBeenCalledTimes(1)
  })

  it('preserves the active trend tab when switching conversations', async () => {
    const host = usageSettings({ showSidebarQuota: true, sidebarQuotaStyle: 'segmented', accounts: twoAccounts, apiKeyEnv: 'ACCOUNT_A' })
    const activeConversation = createSnapshotStore<{ id: string; account?: GoSessionAccount } | undefined>({
      id: 'session-1',
      account: { ref: 'ACCOUNT_A' },
    })
    const readAnalytics = vi.fn(async (query: AnalyticsQuery) => createAnalyticsReport(query))
    await act(async () => {
      render(<SidebarQuota wide settings={host.form} activeConversation={activeConversation}
        usageStore={testUsageStore(vi.fn(), vi.fn(async ref => ({ ...usage, source: ref })))}
        readAnalytics={readAnalytics} t={t} getLocale={() => 'en'} />)
    })
    await act(async () => {
      fireEvent.click(within(sidebarQuota()).getByRole('tab', { name: en.sidebarQuotaTabTrend }))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(within(sidebarQuota()).getByRole('tab', { name: en.sidebarQuotaTabTrend }).getAttribute('aria-selected')).toBe('true')
    await act(async () => {
      activeConversation.set({ id: 'session-2', account: { ref: 'ACCOUNT_B' } })
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(within(sidebarQuota()).getByRole('tab', { name: en.sidebarQuotaTabTrend }).getAttribute('aria-selected')).toBe('true')
    expect(readAnalytics).toHaveBeenLastCalledWith({ accountRef: 'ACCOUNT_B', range: '7d', includeDays: true }, expect.any(AbortSignal))
  })

  it('drags directly by the header, excludes controls and body, supports arrow keys and cancels cleanly', async () => {
    const storage = new Map<string, string>()
    const placement = createSidebarQuotaPlacement({
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => { storage.set(key, value) },
    })
    placement.setOverlayReady(true)
    const host = usageSettings({ showSidebarQuota: true, accounts: [twoAccounts[0]!], apiKeyEnv: 'ACCOUNT_A' })
    const props = {
      settings: host.form, usageStore: testUsageStore(vi.fn(), vi.fn(async () => ({ ...usage, source: 'ACCOUNT_A' }))),
      describeCredentials: vi.fn(async () => ({ ACCOUNT_A: { configured: true } })), t,
    }
    await act(async () => {
      render(<>
        <SidebarQuota {...props} placement={placement} wide />
        <SidebarQuotaOverlay {...props} placement={placement} />
      </>)
    })
    const rect = rectOf(0, 0, 320, 220)
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(rect)
    fireEvent.click(screen.getByRole('button', { name: en.sidebarQuotaFloat }))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    const title = screen.getByTitle(en.usageTitle)
    const header = title.closest<HTMLElement>(`.${sidebar.sidebarHead}`)!
    const refreshButton = screen.getByRole('button', { name: en.usageRefresh })
    const progressRow = screen.getByText(en.usage_rolling)
    const capture = vi.fn(), release = vi.fn()
    const prototype = HTMLElement.prototype as unknown as {
      setPointerCapture?: (pointerId: number) => void
      releasePointerCapture?: (pointerId: number) => void
    }
    const previousCapture = prototype.setPointerCapture
    const previousRelease = prototype.releasePointerCapture
    prototype.setPointerCapture = capture
    prototype.releasePointerCapture = release
    try {
      const before = placement.getSnapshot()
      for (const target of [progressRow, refreshButton]) {
        fireEvent.pointerDown(target, { pointerId: 6, button: 0, clientX: 80, clientY: 80 })
        fireEvent.pointerMove(target, { pointerId: 6, clientX: 140, clientY: 120 })
        fireEvent.pointerUp(target, { pointerId: 6, clientX: 140, clientY: 120 })
      }
      expect(capture).not.toHaveBeenCalled()
      expect(placement.getSnapshot()).toEqual(before)

      const beforeRaw = storage.get('dsh-opencode-go:sidebar-quota-placement:v1')
      fireEvent.pointerDown(title, { pointerId: 7, button: 0, clientX: 100, clientY: 100 })
      fireEvent.pointerUp(title, { pointerId: 7, clientX: 100, clientY: 100 })
      expect(storage.get('dsh-opencode-go:sidebar-quota-placement:v1')).toBe(beforeRaw)

      fireEvent.pointerDown(title, { pointerId: 8, button: 0, clientX: 100, clientY: 100 })
      fireEvent.pointerMove(header, { pointerId: 8, clientX: 180, clientY: 150 })
      fireEvent.pointerUp(header, { pointerId: 8, clientX: 180, clientY: 150 })
      expect(capture).toHaveBeenCalledWith(8)
      expect(release).toHaveBeenCalledWith(8)
      expect(placement.getSnapshot()).toMatchObject({ mode: 'floating', x: 92, y: 62 })
      expect(JSON.parse(storage.get('dsh-opencode-go:sidebar-quota-placement:v1')!))
        .toMatchObject({ mode: 'floating', x: 92, y: 62 })

      fireEvent.pointerDown(header, { pointerId: 9, button: 0, clientX: 200, clientY: 200 })
      fireEvent.pointerMove(header, { pointerId: 9, clientX: 300, clientY: 250 })
      fireEvent.pointerCancel(header, { pointerId: 9 })
      expect(placement.getSnapshot()).toMatchObject({ mode: 'floating', x: 92, y: 62 })

      header.focus()
      expect(fireEvent.keyDown(header, { key: 'ArrowRight', altKey: true })).toBe(true)
      expect(placement.getSnapshot()).toMatchObject({ x: 92, y: 62 })
      fireEvent.keyDown(header, { key: 'ArrowRight' })
      expect(placement.getSnapshot()).toMatchObject({ x: 108, y: 62 })
      fireEvent.keyDown(header, { key: 'ArrowDown', shiftKey: true })
      expect(placement.getSnapshot()).toMatchObject({ x: 108, y: 110 })
    } finally {
      prototype.setPointerCapture = previousCapture
      prototype.releasePointerCapture = previousRelease
    }
  })

  it('keeps a way to dock a floating card with every toolbar module hidden', async () => {
    const placement = createSidebarQuotaPlacement({ getItem: () => null, setItem: () => {} })
    placement.setOverlayReady(true)
    placement.setMode('floating', { x: 40, y: 50 })
    const host = usageSettings({ showSidebarQuota: true, accounts: [twoAccounts[0]!], apiKeyEnv: 'ACCOUNT_A',
      sidebarQuotaModules: ['quota', 'tabs', 'content'] })
    const read = vi.fn(async () => usage)
    const props = { settings: host.form, usageStore: testUsageStore(read, read), placement, t }
    await act(async () => {
      render(<><SidebarQuota {...props} wide /><SidebarQuotaOverlay {...props} /></>)
    })
    expect(screen.getByRole('button', { name: en.sidebarQuotaCollapse })).toBeTruthy()
    await act(async () => fireEvent.click(screen.getByRole('button', { name: en.sidebarQuotaDock })))
    expect(placement.getSnapshot().mode).toBe('docked')
    expect(within(sidebarQuota()).queryByRole('button')).toBeNull()
  })

  it('does not poll quota or the pool on a trend-only card', async () => {
    const host = usageSettings({ showSidebarQuota: true, accounts: twoAccounts, apiKeyEnv: 'ACCOUNT_A',
      sidebarQuotaModules: ['trend', 'tabs', 'content', 'pool', 'forecast'] })
    const read = vi.fn(async () => usage)
    const readPool = vi.fn()
    await act(async () => {
      render(<SidebarQuota wide settings={host.form} usageStore={testUsageStore(read, read)} t={t} readPool={readPool} />)
    })
    expect(within(sidebarQuota()).queryByRole('tablist')).toBeNull()
    expect(sidebarQuota().querySelector('[data-auto="trend"]')).toBeTruthy()
    expect(read).not.toHaveBeenCalled()
    expect(readPool).not.toHaveBeenCalled()
  })

  it('skips quota polling when only an unavailable pool block remains', async () => {
    const host = usageSettings({ showSidebarQuota: true, accounts: [twoAccounts[0]!], apiKeyEnv: 'ACCOUNT_A',
      sidebarQuotaModules: ['tabs', 'content', 'pool'] })
    const read = vi.fn(async () => usage)
    const readPool = vi.fn()
    await act(async () => {
      render(<SidebarQuota wide settings={host.form} usageStore={testUsageStore(read, read)} t={t} readPool={readPool} />)
    })
    expect(screen.queryByRole('group', { name: new RegExp(`^${en.usageTitle}:`) })).toBeNull()
    expect(read).not.toHaveBeenCalled()
    expect(readPool).not.toHaveBeenCalled()
  })

  it('keeps SidebarQuotaCard mounted without losing trend range when reordering page modules', async () => {
    const host = usageSettings({ showSidebarQuota: true, accounts: [twoAccounts[0]!], apiKeyEnv: 'ACCOUNT_A',
      sidebarQuotaModules: ['quota', 'trend', 'tabs', 'content'] })
    const read = vi.fn(async () => usage)
    const readAnalytics = vi.fn(async () => createAnalyticsReport({ range: '30d' }))
    await act(async () => {
      render(<SidebarQuota wide settings={host.form} usageStore={testUsageStore(read, read)}
        readAnalytics={readAnalytics} t={t} />)
    })
    const cardBefore = sidebarQuota()
    await act(async () => { fireEvent.click(within(cardBefore).getByRole('tab', { name: en.sidebarQuotaTabTrend })) })
    await act(async () => { fireEvent.click(within(cardBefore).getByRole('button', { name: en.sidebarQuotaTrendRange30d })) })
    expect(within(cardBefore).getByRole('button', { name: en.sidebarQuotaTrendRange30d }).getAttribute('aria-pressed')).toBe('true')

    await act(async () => {
      const snap = host.form.getSnapshot()
      host.publish({
        revision: (snap.revision ?? 0) + 1,
        value: { ...snap.value, sidebarQuotaModules: ['trend', 'quota', 'tabs', 'content'] },
        user: { ...snap.user, sidebarQuotaModules: ['trend', 'quota', 'tabs', 'content'] },
      })
    })
    expect(sidebarQuota()).toBe(cardBefore)
    expect(within(cardBefore).getByRole('tab', { name: en.sidebarQuotaTabTrend }).getAttribute('aria-selected')).toBe('true')
    expect(within(cardBefore).getByRole('button', { name: en.sidebarQuotaTrendRange30d }).getAttribute('aria-pressed')).toBe('true')
  })

  it('resets tab selection to the default first page after quota-only then restore-default without remounting', async () => {
    const host = usageSettings({ showSidebarQuota: true, accounts: [twoAccounts[0]!], apiKeyEnv: 'ACCOUNT_A',
      sidebarQuotaModules: [] })
    const read = vi.fn(async () => usage)
    const readAnalytics = vi.fn(async () => createAnalyticsReport({ range: '30d' }))
    await act(async () => {
      render(<SidebarQuota wide settings={host.form} usageStore={testUsageStore(read, read)}
        readAnalytics={readAnalytics} t={t} />)
    })
    const cardBefore = sidebarQuota()
    // 1. Switch live card to Trend tab and choose 30d range.
    await act(async () => { fireEvent.click(within(cardBefore).getByRole('tab', { name: en.sidebarQuotaTabTrend })) })
    await act(async () => { fireEvent.click(within(cardBefore).getByRole('button', { name: en.sidebarQuotaTrendRange30d })) })
    expect(within(cardBefore).getByRole('tab', { name: en.sidebarQuotaTabTrend }).getAttribute('aria-selected')).toBe('true')

    // 2. Switch layout to quota-only.
    await act(async () => {
      const snap = host.form.getSnapshot()
      host.publish({
        revision: (snap.revision ?? 0) + 1,
        value: { ...snap.value, sidebarQuotaModules: ['quota', 'tabs', 'content'] },
        user: { ...snap.user, sidebarQuotaModules: ['quota', 'tabs', 'content'] },
      })
    })

    // 3. Restore default layout -> must land on Quota (matching preview), not stale Trend.
    await act(async () => {
      const snap = host.form.getSnapshot()
      host.publish({
        revision: (snap.revision ?? 0) + 1,
        value: { ...snap.value, sidebarQuotaModules: [] },
        user: { ...snap.user, sidebarQuotaModules: [] },
      })
    })
    expect(sidebarQuota()).toBe(cardBefore)
    expect(within(cardBefore).getByRole('tab', { name: en.sidebarQuotaTabQuota }).getAttribute('aria-selected')).toBe('true')
    // Switching back to Trend confirms trend range state was preserved without remounting.
    await act(async () => { fireEvent.click(within(cardBefore).getByRole('tab', { name: en.sidebarQuotaTabTrend })) })
    expect(within(cardBefore).getByRole('button', { name: en.sidebarQuotaTrendRange30d }).getAttribute('aria-pressed')).toBe('true')
  })

  it('keeps the composer pill mounted while the sidebar board floats', async () => {
    const placement = createSidebarQuotaPlacement({ getItem: () => null, setItem: () => {} })
    placement.setOverlayReady(true)
    placement.setMode('floating', { x: 40, y: 50 })
    const host = usageSettings({ usageDisplay: 'always', showSidebarQuota: true,
      accounts: [twoAccounts[0]!], apiKeyEnv: 'ACCOUNT_A' })
    const composerRead = vi.fn().mockResolvedValue(usage)
    const sidebarRead = vi.fn(async () => ({ ...usage, source: 'ACCOUNT_A' }))
    const props = {
      settings: host.form, usageStore: testUsageStore(sidebarRead, sidebarRead),
      describeCredentials: vi.fn(async () => ({ ACCOUNT_A: { configured: true } })), t,
    }
    await act(async () => {
      render(<>
        <UsagePill settings={host.form} directory={directory('dsh-opencode-go')}
          usageStore={testUsageStore(composerRead)} placement={placement} t={t} />
        <SidebarQuota {...props} placement={placement} wide />
        <SidebarQuotaOverlay {...props} placement={placement} />
      </>)
    })
    expect(trigger()).toBeTruthy()
    expect(composerRead).toHaveBeenCalledOnce()
    expect(trigger().textContent).toContain(percentageLabel(usage))
    expect(trigger().title).toContain(accountSuffix('Primary'))
    expect(trigger().querySelector(`.${css.account}`)).toBeNull()
    const board = screen.getByRole('group', { name: /OpenCode Go quota/i })
    expect(board.closest('[class*="sidebarFloatCard"]')).toBeTruthy()
  })

  it('ignores legacy stored height and keeps default width with natural height', async () => {
    const storage = new Map<string, string>([['dsh-opencode-go:sidebar-quota-placement:v1',
      JSON.stringify({ mode: 'floating', x: 30, y: 40, height: 280 })]])
    const placement = createSidebarQuotaPlacement({
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => { storage.set(key, value) },
    })
    placement.setOverlayReady(true)
    const host = usageSettings({ showSidebarQuota: true, accounts: [twoAccounts[0]!], apiKeyEnv: 'ACCOUNT_A' })
    const props = {
      settings: host.form, usageStore: testUsageStore(vi.fn(), vi.fn(async () => ({ ...usage, source: 'ACCOUNT_A' }))),
      describeCredentials: vi.fn(async () => ({ ACCOUNT_A: { configured: true } })), t,
    }
    await act(async () => {
      render(<>
        <SidebarQuota {...props} placement={placement} wide />
        <SidebarQuotaOverlay {...props} placement={placement} />
      </>)
    })
    const card = screen.getByRole('group', { name: /OpenCode Go quota/i })
      .closest('[class*="sidebarFloatCard"]') as HTMLElement
    expect(card).toBeTruthy()
    expect(card.style.width).toBe('320px')
    expect(card.style.height).toBe('')
    expect(screen.getAllByRole('separator', { name: en.sidebarQuotaResizeHandle })).toHaveLength(2)
  })

  it('resizes horizontally from west and east edges within [260, 480], anchors opposite edge and keeps height natural', async () => {
    const storage = new Map<string, string>()
    const placement = createSidebarQuotaPlacement({
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => { storage.set(key, value) },
    })
    placement.setOverlayReady(true)
    const host = usageSettings({ showSidebarQuota: true, accounts: [twoAccounts[0]!], apiKeyEnv: 'ACCOUNT_A' })
    const props = {
      settings: host.form, usageStore: testUsageStore(vi.fn(), vi.fn(async () => ({ ...usage, source: 'ACCOUNT_A' }))),
      describeCredentials: vi.fn(async () => ({ ACCOUNT_A: { configured: true } })), t,
    }
    mockFloatingGeometry()
    await act(async () => {
      render(<>
        <SidebarQuota {...props} placement={placement} wide />
        <SidebarQuotaOverlay {...props} placement={placement} />
      </>)
    })
    fireEvent.click(screen.getByRole('button', { name: en.sidebarQuotaFloat }))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    const card = () => screen.getByRole('group', { name: /OpenCode Go quota/i })
      .closest('[class*="sidebarFloatCard"]') as HTMLElement
    const capture = vi.fn(), release = vi.fn()
    const prototype = HTMLElement.prototype as unknown as {
      setPointerCapture?: (pointerId: number) => void
      releasePointerCapture?: (pointerId: number) => void
    }
    const previousCapture = prototype.setPointerCapture
    const previousRelease = prototype.releasePointerCapture
    prototype.setPointerCapture = capture
    prototype.releasePointerCapture = release
    try {
      const handle = (direction: 'w' | 'e'): HTMLElement => screen.getAllByRole('separator', { name: en.sidebarQuotaResizeHandle })
        .find(element => element.dataset.resize === direction)!
      const dragWidth = (direction: 'w' | 'e', pointerId: number, dx: number): void => {
        const target = handle(direction)
        fireEvent.pointerDown(target, { pointerId, button: 0, clientX: 200, clientY: 200 })
        fireEvent.pointerMove(target, { pointerId, clientX: 200 + dx, clientY: 200 })
        fireEvent.pointerUp(target, { pointerId, clientX: 200 + dx, clientY: 200 })
      }

      dragWidth('e', 11, 100)
      expect(capture).toHaveBeenCalledWith(11)
      expect(release).toHaveBeenCalledWith(11)
      expect(parseFloat(card().style.width)).toBe(420)
      expect(card().style.height).toBe('')
      expect(JSON.parse(storage.get('dsh-opencode-go:sidebar-quota-placement:v1')!))
        .toMatchObject({ mode: 'floating', width: 420 })

      dragWidth('e', 12, 400)
      expect(parseFloat(card().style.width)).toBe(480)
      dragWidth('e', 13, -500)
      expect(parseFloat(card().style.width)).toBe(260)

      dragWidth('e', 14, 160)
      const right = parseFloat(card().style.left) + parseFloat(card().style.width)
      dragWidth('w', 15, 40)
      expect(parseFloat(card().style.left) + parseFloat(card().style.width)).toBeCloseTo(right, 0)
      expect(parseFloat(card().style.width)).toBe(380)

      const beforeCancel = storage.get('dsh-opencode-go:sidebar-quota-placement:v1')
      const east = handle('e')
      fireEvent.pointerDown(east, { pointerId: 16, button: 0, clientX: 200, clientY: 200 })
      fireEvent.pointerMove(east, { pointerId: 16, clientX: 280, clientY: 200 })
      fireEvent.pointerCancel(east, { pointerId: 16 })
      expect(parseFloat(card().style.width)).toBe(380)
      expect(storage.get('dsh-opencode-go:sidebar-quota-placement:v1')).toBe(beforeCancel)

      fireEvent.click(screen.getByRole('button', { name: en.sidebarQuotaDock }))
      await act(async () => { await vi.advanceTimersByTimeAsync(0) })
      fireEvent.click(screen.getByRole('button', { name: en.sidebarQuotaFloat }))
      await act(async () => { await vi.advanceTimersByTimeAsync(0) })
      expect(parseFloat(card().style.width)).toBe(380)
      expect(card().style.height).toBe('')
    } finally {
      prototype.setPointerCapture = previousCapture
      prototype.releasePointerCapture = previousRelease
    }
  })

  it('collapses into a compact floating pill via button or double-click, drags cleanly and persists state', async () => {
    const storage = new Map<string, string>()
    const placement = createSidebarQuotaPlacement({
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => { storage.set(key, value) },
    })
    placement.setOverlayReady(true)
    const host = usageSettings({ showSidebarQuota: true, accounts: twoAccounts, apiKeyEnv: 'ACCOUNT_A' })
    const readAccountUsage = vi.fn(async () => ({ ...usage, monthly: { ...usage.monthly, percent: 97 }, source: 'ACCOUNT_A' }))
    const props = {
      settings: host.form, usageStore: testUsageStore(vi.fn(), readAccountUsage),
      describeCredentials: vi.fn(async () => ({ ACCOUNT_A: { configured: true }, ACCOUNT_B: { configured: true } })), t,
    }
    mockFloatingGeometry()
    await act(async () => {
      render(<>
        <SidebarQuota {...props} placement={placement} wide />
        <SidebarQuotaOverlay {...props} placement={placement} />
      </>)
    })
    fireEvent.click(screen.getByRole('button', { name: en.sidebarQuotaFloat }))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    const callsBeforeCollapse = readAccountUsage.mock.calls.length

    fireEvent.click(screen.getByRole('button', { name: en.sidebarQuotaCollapse }))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    const pill = screen.getByRole('group', { name: /OpenCode Go quota/i })
    expect(pill.classList.contains(sidebar.sidebarCompactPill)).toBe(true)
    const month = pill.querySelector(`.${css.monthAlert}[data-level="high"]`)
    expect(month?.textContent).toBe(`${en.usageMonthShort} 97%`)
    expect(month?.previousElementSibling?.classList.contains(css.sep)).toBe(true)
    expect(month?.previousElementSibling?.textContent).toBe(' · ')
    expect(pill.textContent).toContain('0%')
    expect(pill.textContent).toContain('10%')
    expect(pill.textContent).toContain('Primary')
    expect(screen.queryAllByRole('separator', { name: en.sidebarQuotaResizeHandle })).toHaveLength(0)
    expect(readAccountUsage).toHaveBeenCalledTimes(callsBeforeCollapse)
    expect(JSON.parse(storage.get('dsh-opencode-go:sidebar-quota-placement:v1')!)).toMatchObject({ collapsed: true })

    // Synthetic pointer events do not register an active pointer in jsdom.
    Object.assign(pill, { setPointerCapture: vi.fn(), releasePointerCapture: vi.fn() })
    fireEvent.pointerDown(pill, { pointerId: 31, button: 0, clientX: 100, clientY: 100 })
    fireEvent.pointerMove(pill, { pointerId: 31, clientX: 180, clientY: 140 })
    fireEvent.pointerUp(pill, { pointerId: 31, clientX: 180, clientY: 140 })
    expect(placement.getSnapshot().x).toBeGreaterThan(12)

    fireEvent.doubleClick(pill)
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(screen.getAllByRole('separator', { name: en.sidebarQuotaResizeHandle })).toHaveLength(2)
    expect(JSON.parse(storage.get('dsh-opencode-go:sidebar-quota-placement:v1')!).collapsed).toBeUndefined()

    fireEvent.doubleClick(screen.getByRole('button', { name: en.usageRefresh }))
    expect(screen.getAllByRole('separator', { name: en.sidebarQuotaResizeHandle })).toHaveLength(2)
    fireEvent.doubleClick(screen.getByTitle(en.usageTitle))
    expect(screen.queryAllByRole('separator', { name: en.sidebarQuotaResizeHandle })).toHaveLength(0)
  })

  it('restores stored width after the viewport shrinks and grows again', async () => {
    const storage = new Map<string, string>([['dsh-opencode-go:sidebar-quota-placement:v1',
      JSON.stringify({ mode: 'floating', x: 20, y: 30, width: 460 })]])
    const placement = createSidebarQuotaPlacement({
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => { storage.set(key, value) },
    })
    placement.setOverlayReady(true)
    const host = usageSettings({ showSidebarQuota: true, accounts: [twoAccounts[0]!], apiKeyEnv: 'ACCOUNT_A' })
    const props = {
      settings: host.form, usageStore: testUsageStore(vi.fn(), vi.fn(async () => ({ ...usage, source: 'ACCOUNT_A' }))),
      describeCredentials: vi.fn(async () => ({ ACCOUNT_A: { configured: true } })), t,
    }
    mockFloatingGeometry()
    const width = vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(1024)
    const height = vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(768)
    await act(async () => {
      render(<>
        <SidebarQuota {...props} placement={placement} wide />
        <SidebarQuotaOverlay {...props} placement={placement} />
      </>)
    })
    const card = screen.getByRole('group', { name: /OpenCode Go quota/i })
      .closest('[class*="sidebarFloatCard"]') as HTMLElement
    expect(parseFloat(card.style.width)).toBe(460)
    width.mockReturnValue(360)
    height.mockReturnValue(300)
    await act(async () => { window.dispatchEvent(new Event('resize')) })
    expect(parseFloat(card.style.width)).toBeLessThanOrEqual(336)
    width.mockReturnValue(1024)
    height.mockReturnValue(768)
    await act(async () => { window.dispatchEvent(new Event('resize')) })
    expect(parseFloat(card.style.width)).toBe(460)
  })

  it('clamps an async quota failure in its first layout', async () => {
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(780)
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(500)
    const key = 'dsh-opencode-go:sidebar-quota-placement:v1'
    const saved = JSON.stringify({ mode: 'floating', x: 20, y: 900 })
    localStorage.setItem(key, saved)
    const placement = createSidebarQuotaPlacement()
    placement.setOverlayReady(true)
    const host = usageSettings({ showSidebarQuota: true, accounts: [twoAccounts[0]!], apiKeyEnv: 'ACCOUNT_A' })
    let failQuota!: (error: Error) => void
    const quota = new Promise<GoUsage>((_resolve, reject) => { failQuota = reject })
    mockFloatingGeometry(() => document.querySelector(`.${sidebar.sidebarStatus}`) ? 155.25 : 132.25)
    await act(async () => {
      render(<SidebarQuotaOverlay settings={host.form} placement={placement} usageStore={testUsageStore(() => quota)} t={t}
        describeCredentials={async () => ({ ACCOUNT_A: { configured: true } })} />)
    })
    const card = sidebarQuota().closest<HTMLElement>(`.${sidebar.sidebarFloatCard}`)!
    expect(card.getBoundingClientRect().bottom).toBeLessThanOrEqual(488)
    await act(async () => { failQuota(usageError()) })
    expect(within(card).getByText(en.usageUnavailable)).toBeTruthy()
    const firstLayout = card.getBoundingClientRect()
    expect(firstLayout.height).toBe(155.25)
    expect(firstLayout.bottom).toBeLessThanOrEqual(488)
    expect(localStorage.getItem(key)).toBe(saved)
  })

  it.each([{ width: 146, height: 100 }, { width: 48, height: 500 }])(
    'docks in a $width × $height viewport and restores saved geometry after an explicit float',
    async ({ width, height }) => {
      const viewportWidth = vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(780)
      const viewportHeight = vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(500)
      const clearance = '--dsh-frame-top-clearance'
      document.documentElement.style.setProperty(clearance, '50px')
      try {
        const key = 'dsh-opencode-go:sidebar-quota-placement:v1'
        const saved = { mode: 'floating', x: 500, y: 330, width: 380 }
        localStorage.setItem(key, JSON.stringify(saved))
        const placement = createSidebarQuotaPlacement()
        placement.setOverlayReady(true)
        const host = usageSettings({ showSidebarQuota: true, accounts: [twoAccounts[0]!], apiKeyEnv: 'ACCOUNT_A' })
        const props = { settings: host.form, placement, usageStore: testUsageStore(vi.fn()), t,
          describeCredentials: async () => ({ ACCOUNT_A: { configured: false } }) }
        mockFloatingGeometry()
        await act(async () => {
          render(<><SidebarQuota {...props} wide /><SidebarQuotaOverlay {...props} /></>)
        })
        const getFloat = () => sidebarQuota().closest<HTMLElement>(`.${sidebar.sidebarFloatCard}`)
        expect(getFloat()).not.toBeNull()

        viewportWidth.mockReturnValue(width)
        viewportHeight.mockReturnValue(height)
        act(() => { window.dispatchEvent(new Event('resize')) })
        expect(getFloat()).toBeNull()
        expect(screen.queryAllByRole('separator')).toHaveLength(0)
        expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ ...saved, mode: 'docked' })
        fireEvent.click(screen.getByRole('button', { name: en.sidebarQuotaFloat }))
        expect(getFloat()).toBeNull()

        viewportWidth.mockReturnValue(500)
        viewportHeight.mockReturnValue(380)
        act(() => { window.dispatchEvent(new Event('resize')) })
        expect(getFloat()).toBeNull()
        fireEvent.click(screen.getByRole('button', { name: en.sidebarQuotaFloat }))
        const rect = getFloat()!.getBoundingClientRect()
        expect([rect.width, rect.left, rect.top]).toEqual([380, 108, 148])
        expect(JSON.parse(localStorage.getItem(key)!)).toEqual(saved)
      } finally {
        document.documentElement.style.removeProperty(clearance)
      }
    })

  it('keeps a floating setup card open (and supports collapsed pill) when the account becomes configured', async () => {
    const placement = createSidebarQuotaPlacement({
      getItem: () => null,
      setItem: () => {},
    })
    placement.setOverlayReady(true)
    let configured = false
    const host = usageSettings({ showSidebarQuota: true, accounts: [twoAccounts[0]!], apiKeyEnv: 'ACCOUNT_A' })
    const readAccountUsage = vi.fn(async () => ({ ...usage, source: 'ACCOUNT_A' }))
    const describe = vi.fn(async () => ({ ACCOUNT_A: { configured } }))
    const props = { settings: host.form, usageStore: testUsageStore(vi.fn(), readAccountUsage), describeCredentials: describe,
      t }
    await act(async () => {
      render(<>
        <SidebarQuota {...props} placement={placement} wide />
        <SidebarQuotaOverlay {...props} placement={placement} />
      </>)
    })
    expect(within(sidebarQuota()).getByText(en.sidebarQuotaSetupHint)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.sidebarQuotaFloat }))
    await act(async () => {})
    expect(screen.getByRole('group', { name: /OpenCode Go quota/i }).closest('[class*="sidebarFloatCard"]')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.sidebarQuotaCollapse }))
    expect(sidebarQuota().classList.contains(sidebar.sidebarCompactPill)).toBe(true)
    expect(screen.getByRole('button', { name: en.sidebarQuotaConfigure })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.sidebarQuotaExpand }))

    configured = true
    await act(async () => { props.usageStore.invalidate() })
    await act(async () => {})
    expect(within(sidebarQuota()).getAllByRole('progressbar')).toHaveLength(3)
    expect(readAccountUsage).toHaveBeenCalledWith('ACCOUNT_A')
    expect(screen.getByRole('group', { name: /OpenCode Go quota/i }).closest('[class*="sidebarFloatCard"]')).toBeTruthy()
    expect(screen.getByRole('button', { name: en.sidebarQuotaDock })).toBeTruthy()
  })

  it('keeps the floating account picker unclipped, blocks drag/collapse inside it, tracks active resize edge and expands on failed setup navigation', async () => {
    const placement = createSidebarQuotaPlacement({ getItem: () => null, setItem: () => {} })
    placement.setOverlayReady(true)
    const host = usageSettings({ showSidebarQuota: true, accounts: twoAccounts, apiKeyEnv: 'ACCOUNT_A' })
    const readAccountUsage = vi.fn(async () => ({ ...usage, source: 'ACCOUNT_A' }))
    const openSettings = vi.fn(async () => false)
    let configured = true
    const props = {
      settings: host.form, usageStore: testUsageStore(vi.fn(), readAccountUsage), openSettings,
      describeCredentials: vi.fn(async () => ({ ACCOUNT_A: { configured }, ACCOUNT_B: { configured } })),
      t,
    }
    mockFloatingGeometry()
    await act(async () => {
      render(<>
        <SidebarQuota {...props} placement={placement} wide />
        <SidebarQuotaOverlay {...props} placement={placement} />
      </>)
    })
    fireEvent.click(screen.getByRole('button', { name: en.sidebarQuotaFloat }))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })

    const floatingCard = sidebarQuota()
    expect(floatingCard.querySelector(`.${sidebar.sidebarCardBody}`)).toBeTruthy()

    fireEvent.click(within(floatingCard).getByRole('button', { name: new RegExp(en.sidebarChooseAccount) }))
    const menu = within(floatingCard).getByRole('group', { name: en.sidebarChooseAccount })
    expect(menu.dataset.fixed).toBeUndefined()
    expect(menu.style.transform).not.toBe('')
    const before = placement.getSnapshot()
    fireEvent.pointerDown(menu, { pointerId: 41, button: 0, clientX: 120, clientY: 120 })
    fireEvent.pointerMove(menu, { pointerId: 41, clientX: 200, clientY: 180 })
    fireEvent.pointerUp(menu, { pointerId: 41, clientX: 200, clientY: 180 })
    fireEvent.doubleClick(menu)
    expect(placement.getSnapshot()).toEqual(before)
    expect(placement.getSnapshot().collapsed).toBeUndefined()

    const wrapper = floatingCard.closest<HTMLElement>(`.${sidebar.sidebarFloatCard}`)!
    const east = screen.getAllByRole('separator', { name: en.sidebarQuotaResizeHandle })
      .find(element => element.dataset.resize === 'e')!
    Object.assign(east, { setPointerCapture: vi.fn(), releasePointerCapture: vi.fn() })
    fireEvent.pointerDown(east, { pointerId: 42, button: 0, clientX: 200, clientY: 200 })
    expect(wrapper.dataset.resizing).toBe('e')
    fireEvent.pointerUp(east, { pointerId: 42, clientX: 200, clientY: 200 })
    expect(wrapper.dataset.resizing).toBeUndefined()

    configured = false
    await act(async () => { props.usageStore.invalidate() })
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: en.sidebarQuotaCollapse }))
    expect(sidebarQuota().classList.contains(sidebar.sidebarCompactPill)).toBe(true)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.sidebarQuotaConfigure })) })
    expect(openSettings).toHaveBeenCalledOnce()
    expect(sidebarQuota().classList.contains(sidebar.sidebarCompactPill)).toBe(false)
    expect(within(sidebarQuota()).getByText(en.settingsNavigationUnavailable)).toBeTruthy()
  })

  it('opens history on the viewed account without changing routing', async () => {
    const host = usageSettings({ usageDisplay: 'off', showSidebarQuota: true, accounts: twoAccounts, apiKeyEnv: 'ACCOUNT_A' })
    const original = host.form.getSnapshot()
    const selectAccount = vi.fn(async () => true)
    const readAccountUsage = vi.fn(async (ref: string) => ({ ...usage, source: ref }))
    const readAnalytics = vi.fn(async (query: AnalyticsQuery) => createAnalyticsReport(query))
    await act(async () => { render(<SidebarQuota wide settings={host.form} usageStore={testUsageStore(vi.fn().mockResolvedValue(usage), readAccountUsage)} readAnalytics={readAnalytics} selectAccount={selectAccount} t={t} getLocale={() => 'en'} />) })
    await act(async () => { pickQuotaAccount('Backup') })
    const quota = sidebarQuota()
    expect(within(quota).getByText('Backup')).toBeTruthy()
    fireEvent.click(quota)
    expect(readAnalytics).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(within(quota).getByRole('button', { name: en.sidebarAnalytics })) })
    const dialog = screen.getByRole('dialog', { name: en.analyticsTitle })
    const account = within(dialog).getByRole<HTMLSelectElement>('combobox', { name: en.analyticsAccount })
    expect(account.value).toBe('ACCOUNT_B')
    expect(readAnalytics).toHaveBeenCalledExactlyOnceWith({ accountRef: 'ACCOUNT_B', range: '30d', includeDays: true }, expect.any(AbortSignal))
    expect(readAccountUsage).toHaveBeenLastCalledWith('ACCOUNT_B')
    await act(async () => { fireEvent.change(account, { target: { value: 'ACCOUNT_A' } }) })
    expect(readAnalytics).toHaveBeenLastCalledWith({ accountRef: 'ACCOUNT_A', range: '30d', includeDays: true }, expect.any(AbortSignal))
    expect(selectAccount).not.toHaveBeenCalled()
    expect(host.form.getSnapshot()).toBe(original)
    expect(host.set).not.toHaveBeenCalled()
    expect(host.mutate).not.toHaveBeenCalled()
    expect(host.unset).not.toHaveBeenCalled()
  })

  it('opens the console page from the sidebar card even while viewing a backup account', async () => {
    const host = usageSettings({ showSidebarQuota: true, accounts: twoAccounts, apiKeyEnv: 'ACCOUNT_A' })
    const openUsagePage = vi.fn(() => true)
    const readAnalytics = vi.fn(async (query: AnalyticsQuery) => createAnalyticsReport(query))
    await act(async () => { render(<SidebarQuota wide settings={host.form} usageStore={testUsageStore(vi.fn().mockResolvedValue(usage), vi.fn(async (ref: string) => ({ ...usage, source: ref })))}
      readAnalytics={readAnalytics} openUsagePage={openUsagePage} t={t} getLocale={() => 'en'} />) })
    await act(async () => { pickQuotaAccount('Backup') })
    await act(async () => { fireEvent.click(within(sidebarQuota()).getByRole('button', { name: en.sidebarAnalytics })) })
    expect(openUsagePage).toHaveBeenCalledExactlyOnceWith('ACCOUNT_B')
    expect(screen.queryByRole('dialog', { name: en.analyticsTitle })).toBeNull()
    expect(readAnalytics).not.toHaveBeenCalled()
  })

  it('clamps the docked account menu to both viewport axes as the window shrinks', async () => {
    const host = usageSettings({ showSidebarQuota: true, accounts: twoAccounts })
    await act(async () => { render(<SidebarQuota wide settings={host.form} usageStore={testUsageStore(vi.fn().mockResolvedValue(usage), vi.fn(async (ref: string) => ({ ...usage, source: ref })))}
      selectAccount={vi.fn(async () => true)} t={t} />) })
    const chip = () => within(sidebarQuota()).getByRole<HTMLButtonElement>('button', { name: new RegExp(en.sidebarChooseAccount) })
    const focus = vi.spyOn(HTMLElement.prototype, 'focus')
    const boundingRect = HTMLElement.prototype.getBoundingClientRect
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains(sidebar.sidebarPicker)) return rectOf(100, 130, 60, 22)
      if (this.classList.contains(sidebar.sidebarPickerMenu)) return rectOf(0, 0, 245, 160)
      return boundingRect.call(this)
    })
    try {
      vi.stubGlobal('innerWidth', 360)
      vi.stubGlobal('innerHeight', 340)
      flushSync(() => { fireEvent.click(chip()) })
      const menu = screen.getByRole('group', { name: en.sidebarChooseAccount })
      expect(menu.dataset.fixed).toBe('')
      expect(sidebarQuota().contains(menu)).toBe(false)
      expect(menu.style.getPropertyValue('--go-font')).not.toBe('')
      expect(menu.style.left).toBe('100px')
      expect(menu.style.top).toBe('157px')
      expect(menu.style.transform).toBe('')
      expect(focus).toHaveBeenCalledWith({ preventScroll: true })

      vi.stubGlobal('innerWidth', 300)
      vi.stubGlobal('innerHeight', 185)
      fireEvent(window, new Event('resize'))
      expect(menu.style.left).toBe('43px')
      expect(menu.style.top).toBe('12px')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('keeps the portalled docked account menu open for inside clicks and closes on outside or Escape', async () => {
    const host = usageSettings({ showSidebarQuota: true, accounts: twoAccounts, apiKeyEnv: 'ACCOUNT_A' })
    await act(async () => { render(<SidebarQuota wide settings={host.form} usageStore={testUsageStore(vi.fn().mockResolvedValue(usage), vi.fn(async (ref: string) => ({ ...usage, source: ref })))}
      selectAccount={vi.fn(async () => true)} t={t} />) })
    const trigger = () => within(sidebarQuota()).getByRole<HTMLButtonElement>('button', { name: new RegExp(en.sidebarChooseAccount) })
    const menu = () => screen.queryByRole('group', { name: en.sidebarChooseAccount })
    const focus = vi.spyOn(HTMLElement.prototype, 'focus')

    fireEvent.click(trigger())
    expect(menu()).not.toBeNull()
    expect(sidebarQuota().contains(menu())).toBe(false)

    fireEvent.pointerDown(menu()!)
    expect(menu()).not.toBeNull()

    fireEvent.keyDown(menu()!, { key: 'Escape' })
    expect(menu()).toBeNull()
    expect(focus).toHaveBeenCalledWith({ preventScroll: true })

    fireEvent.click(trigger())
    expect(menu()).not.toBeNull()
    fireEvent.pointerDown(document.body)
    expect(menu()).toBeNull()
  })

  it('offers a keyboard-focusable native history button when the sidebar is collapsed', async () => {
    const host = usageSettings({ showSidebarQuota: true, accounts: twoAccounts, apiKeyEnv: 'ACCOUNT_A' })
    const selectAccount = vi.fn(async () => true)
    const readAnalytics = vi.fn(async (query: AnalyticsQuery) => createAnalyticsReport(query))
    await act(async () => { render(<SidebarQuota wide={false} settings={host.form} usageStore={testUsageStore(vi.fn().mockResolvedValue(usage))}
      readAnalytics={readAnalytics} selectAccount={selectAccount} t={t} />) })
    const history = screen.getByRole<HTMLButtonElement>('button', { name: en.sidebarAnalytics })
    expect(history.tagName).toBe('BUTTON')
    expect(history.type).toBe('button')
    expect(history.tabIndex).toBe(0)
    expect(history.getAttribute('aria-haspopup')).toBe('dialog')
    expect(history.getAttribute('aria-expanded')).toBe('false')
    history.focus()
    expect(document.activeElement).toBe(history)
    await act(async () => {
      fireEvent.keyDown(history, { key: 'Enter', code: 'Enter' })
      fireEvent.click(history, { detail: 0 })
      fireEvent.keyUp(history, { key: 'Enter', code: 'Enter' })
    })
    expect(screen.getByRole('dialog', { name: en.analyticsTitle })).toBeTruthy()
    expect(history.getAttribute('aria-expanded')).toBe('true')
    expect(readAnalytics).toHaveBeenCalledExactlyOnceWith({ accountRef: 'ACCOUNT_A', range: '30d', includeDays: true }, expect.any(AbortSignal))
    expect(selectAccount).not.toHaveBeenCalled()
  })

  it('marks sidebar bars using the raw percentage or an explicit limit status', async () => {
    const host = usageSettings({ usageDisplay: 'off', showSidebarQuota: true })
    const read = vi.fn().mockResolvedValue({
      rolling: { ...usageWindow, percent: 79.9 },
      weekly: { ...usageWindow, percent: 80 },
      monthly: { ...usageWindow, percent: 60, status: 'rate-limited' },
    })
    await act(async () => { render(<SidebarQuota settings={host.form} usageStore={testUsageStore(read)} t={t} wide />) })
    expect(within(sidebarQuota()).getAllByRole('progressbar').map(bar => bar.getAttribute('data-level')))
      .toEqual(['normal', 'high', 'limited'])
  })

  it('keeps sidebar quota bars passive and leaves the collapsed icon passive when no history reader is available', async () => {
    const host = usageSettings({ usageDisplay: 'off', showSidebarQuota: true, accounts: twoAccounts, apiKeyEnv: 'ACCOUNT_B' })
    const refreshed = { ...updated, monthly: { ...usageWindow, percent: 45 } }
    const read = vi.fn().mockResolvedValueOnce(usage).mockResolvedValue(refreshed)
    const props = { settings: host.form, usageStore: testUsageStore(read), t }
    let view!: ReturnType<typeof render>
    await act(async () => { view = render(<SidebarQuota {...props} wide />) })
    expect(sidebarQuota().classList.contains(sidebar.sidebarCard)).toBe(true)
    const brand = within(sidebarQuota()).getByTitle(en.usageTitle)
    expect(brand.querySelector('svg')?.getAttribute('width')).toBe('20')
    expect(brand.textContent).toBe('')
    expect(within(sidebarQuota()).getByText('Backup')).toBeTruthy()
    expect(within(sidebarQuota()).getAllByRole('progressbar')).toHaveLength(3)
    expect(within(sidebarQuota()).getByRole('progressbar', { name: en.usage_rolling }).getAttribute('value')).toBe('0')
    expect(within(sidebarQuota()).getByRole('progressbar', { name: en.usage_weekly }).getAttribute('value')).toBe('10')
    expect(within(sidebarQuota()).getByRole('progressbar', { name: en.usage_monthly }).getAttribute('value')).toBe('7')
    expect(within(sidebarQuota()).getByRole('progressbar', { name: en.usage_monthly }).getAttribute('data-level')).toBe('normal')
    expect(sidebarQuota().getAttribute('aria-label')).toContain(`${en.usage_monthly} 7%`)
    expect(screen.getByRole('button', { name: en.sidebarChooseAccount + ': Backup' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: en.sidebarAnalytics })).toBeNull()
    expect(screen.getByRole('button', { name: en.usageRefresh })).toBeTruthy()
    expect(sidebarQuota().tabIndex).toBe(-1)
    expect(sidebarQuota().hasAttribute('aria-haspopup')).toBe(false)
    expect(sidebarQuota().hasAttribute('aria-expanded')).toBe(false)
    fireEvent.click(sidebarQuota())
    fireEvent.keyDown(sidebarQuota(), { key: 'Enter' })
    fireEvent.keyDown(sidebarQuota(), { key: ' ' })
    expect(screen.queryByRole('dialog')).toBeNull()
    await tick()
    expect(read).toHaveBeenCalledTimes(2)
    expect(sidebarQuota().getAttribute('aria-label')).toContain(percentageLabel(updated))
    expect(within(sidebarQuota()).getByRole('progressbar', { name: en.usage_monthly }).getAttribute('value')).toBe('45')
    expect(sidebarQuota().getAttribute('aria-label')).toContain(`${en.usage_monthly} 45%`)
    await act(async () => { view.rerender(<SidebarQuota {...props} wide={false} />) })
    expect(sidebarQuota().classList.contains(sidebar.sidebarIcon)).toBe(true)
    expect(sidebarQuota().querySelector('svg')).toBeTruthy()
    expect(sidebarQuota().textContent).toBe('')
    expect(sidebarQuota().getAttribute('title')).toContain(`${en.usage_monthly} 45%`)
    expect(screen.queryByRole('button')).toBeNull()
    expect(sidebarQuota().tabIndex).toBe(-1)
    fireEvent.click(sidebarQuota())
    fireEvent.keyDown(sidebarQuota(), { key: 'Enter' })
    fireEvent.keyDown(sidebarQuota(), { key: ' ' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('follows account selections made elsewhere and refreshes its account badge', async () => {
    const host = usageSettings({ showSidebarQuota: true, accounts: twoAccounts, apiKeyEnv: 'ACCOUNT_A' })
    const read = vi.fn().mockResolvedValue(usage)
    await act(async () => { render(<SidebarQuota wide settings={host.form} usageStore={testUsageStore(read)} t={t} />) })
    expect(within(sidebarQuota()).getByText('Primary')).toBeTruthy()
    await act(async () => { host.publish({ value: { ...host.form.getSnapshot().value, apiKeyEnv: 'ACCOUNT_B' } }) })
    expect(within(sidebarQuota()).getByText('Backup')).toBeTruthy()
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('selects any account without changing routing and follows the main account after remounting', async () => {
    const host = usageSettings({ usageDisplay: 'always', showSidebarQuota: true, accounts: threeAccounts, apiKeyEnv: 'ACCOUNT_A' })
    const original = host.form.getSnapshot()
    const read = vi.fn().mockResolvedValue(usage)
    const selectAccount = vi.fn(async () => true)
    const readAccountUsage = vi.fn(async (ref: string) => ({ ...usage, source: ref,
      monthly: { ...usageWindow, percent: ref === 'ACCOUNT_B' ? 35 : ref === 'ACCOUNT_C' ? 55 : 7 },
    }))
    const props = { settings: host.form, usageStore: testUsageStore(read, readAccountUsage), selectAccount, t }
    let view!: ReturnType<typeof render>
    await act(async () => { view = render(<>
      <SidebarQuota {...props} wide />
      <UsagePill {...props} directory={directory()} />
    </>) })
    expect(original.writable).toBe(false)
    expect(readAccountUsage).toHaveBeenCalledExactlyOnceWith('ACCOUNT_A')
    fireEvent.click(sidebarQuota())
    expect(readAccountUsage).toHaveBeenCalledOnce()
    for (const [name, ref, percent] of [
      ['Backup', 'ACCOUNT_B', '35'], ['Travel', 'ACCOUNT_C', '55'],
      ['Primary', 'ACCOUNT_A', '7'], ['Backup', 'ACCOUNT_B', '35'],
    ] as const) {
      await act(async () => { pickQuotaAccount(name) })
      expect(within(sidebarQuota()).getByRole('button', { name: `${en.sidebarChooseAccount}: ${name}` })).toBeTruthy()
      expect(readAccountUsage).toHaveBeenLastCalledWith(ref)
      expect(within(sidebarQuota()).getByRole('progressbar', { name: en.usage_monthly }).getAttribute('value')).toBe(percent)
      expect(trigger().textContent).toContain(percentageLabel(usage) + accountSuffix('Primary'))
      expect(screen.queryByRole('dialog')).toBeNull()
    }
    expect(read).toHaveBeenCalledOnce()
    expect(selectAccount).not.toHaveBeenCalled()
    expect(host.form.getSnapshot()).toBe(original)
    expect(host.set).not.toHaveBeenCalled()
    expect(host.mutate).not.toHaveBeenCalled()
    expect(host.unset).not.toHaveBeenCalled()
    view.unmount()
    await act(async () => { render(<SidebarQuota {...props} wide />) })
    expect(within(sidebarQuota()).getByText('Primary')).toBeTruthy()
    expect(readAccountUsage).toHaveBeenLastCalledWith('ACCOUNT_A')
    await tick()
    expect(readAccountUsage).toHaveBeenLastCalledWith('ACCOUNT_A')
    expect(readAccountUsage).toHaveBeenCalledTimes(7)
  })

  it.each(['success', 'failure'] as const)('keeps the viewed account on failure and ignores a previous account’s late %s', async outcome => {
    const host = usageSettings({ showSidebarQuota: true, accounts: threeAccounts, apiKeyEnv: 'ACCOUNT_A' })
    let resolveOld!: (value: GoUsage) => void
    let rejectOld!: (reason: Error) => void
    const old = new Promise<GoUsage>((resolve, reject) => { resolveOld = resolve; rejectOld = reject })
    const readPrimary = vi.fn().mockResolvedValueOnce(usage).mockResolvedValueOnce(usage)
      .mockRejectedValueOnce(usageError()).mockResolvedValue(usage)
    const readAccountUsage = vi.fn((ref: string) => ref === 'ACCOUNT_A' ? readPrimary()
      : ref === 'ACCOUNT_B' ? old : Promise.reject(usageError({ source: 'account-c' })))
    await act(async () => { render(<SidebarQuota wide settings={host.form} usageStore={testUsageStore(vi.fn(), readAccountUsage)} t={t} />) })
    const next = (name: string) => pickQuotaAccount(name)
    await act(async () => { next('Backup') })
    expect(within(sidebarQuota()).getByText('Backup')).toBeTruthy()
    expect(within(sidebarQuota()).getAllByText('…')).toHaveLength(3)
    await act(async () => { next('Travel') })
    expect(within(sidebarQuota()).getByText('Travel')).toBeTruthy()
    expect(within(sidebarQuota()).getAllByText('—')).toHaveLength(3)
    expect(within(sidebarQuota()).getByRole('status').textContent).toBe(en.usageUnavailable)
    await act(async () => { outcome === 'success' ? resolveOld(updated) : rejectOld(usageError()) })
    expect(within(sidebarQuota()).getByText('Travel')).toBeTruthy()
    expect(within(sidebarQuota()).getAllByText('—')).toHaveLength(3)
    await act(async () => { next('Primary') })
    expect(within(sidebarQuota()).getByText('Primary')).toBeTruthy()
    expect(within(sidebarQuota()).queryByRole('status')).toBeNull()
    await tick()
    expect(within(sidebarQuota()).getAllByText('—')).toHaveLength(3)
    expect(within(sidebarQuota()).getByRole('status').textContent).toBe(en.usageUnavailable)
    await tick()
    expect(within(sidebarQuota()).getByText('7%')).toBeTruthy()
    expect(within(sidebarQuota()).queryByRole('status')).toBeNull()
  })

  it('falls back to the first remaining account when the viewed account is removed and leaves a single account non-interactive', async () => {
    const host = usageSettings({ showSidebarQuota: true, accounts: threeAccounts, apiKeyEnv: 'ACCOUNT_A' })
    const readAccountUsage = vi.fn(async () => usage)
    await act(async () => { render(<SidebarQuota wide settings={host.form} usageStore={testUsageStore(vi.fn(), readAccountUsage)} t={t} />) })
    await act(async () => { pickQuotaAccount('Backup') })
    expect(within(sidebarQuota()).getByText('Backup')).toBeTruthy()
    await act(async () => { host.publish({ value: { ...host.form.getSnapshot().value, accounts: [threeAccounts[0]!, threeAccounts[2]!] } }) })
    expect(within(sidebarQuota()).getByText('Primary')).toBeTruthy()
    expect(readAccountUsage).toHaveBeenLastCalledWith('ACCOUNT_A')
    await act(async () => { pickQuotaAccount('Travel') })
    expect(within(sidebarQuota()).getByText('Travel')).toBeTruthy()
    await act(async () => { host.publish({ value: { ...host.form.getSnapshot().value, accounts: [threeAccounts[2]!], apiKeyEnv: 'ACCOUNT_C' } }) })
    expect(within(sidebarQuota()).getByText('Travel')).toBeTruthy()
    expect(within(sidebarQuota()).queryByRole('button', { name: new RegExp(en.sidebarChooseAccount) })).toBeNull()
    expect(within(sidebarQuota()).getByRole('button', { name: en.usageRefresh })).toBeTruthy()
    const calls = readAccountUsage.mock.calls.length
    fireEvent.click(sidebarQuota())
    expect(readAccountUsage).toHaveBeenCalledTimes(calls)
  })

  it('searches accounts by keyboard and follows session changes despite a legacy saved view', async () => {
    localStorage.setItem('dsh-opencode-go.sidebar-account', 'b')
    const host = usageSettings({ showSidebarQuota: true, accounts: threeAccounts, apiKeyEnv: 'ACCOUNT_A' })
    const activeConversation = createSnapshotStore<{ id: string; account?: GoSessionAccount } | undefined>(
      { id: 'first', account: { ref: 'ACCOUNT_A' } }, { flush: 'sync' })
    const readAccountUsage = vi.fn(async () => usage)
    await act(async () => { render(<SidebarQuota wide activeConversation={activeConversation}
      settings={host.form} usageStore={testUsageStore(vi.fn(), readAccountUsage)} t={t} />) })
    expect(within(sidebarQuota()).getByText('Primary')).toBeTruthy()
    const picker = within(sidebarQuota()).getByRole('button', { name: new RegExp(en.sidebarChooseAccount) })
    fireEvent.click(picker)
    const menu = screen.getByRole('group', { name: en.sidebarChooseAccount })
    const input = within(menu).getByRole('searchbox', { name: en.sidebarSearchAccounts })
    expect(document.activeElement).toBe(input)
    fireEvent.change(input, { target: { value: 'trav' } })
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }) })
    expect(within(sidebarQuota()).getByText('Travel')).toBeTruthy()
    expect(within(sidebarQuota()).getByRole('button', { name: en.sidebarReturnToMain })).toBeTruthy()
    expect(document.activeElement).toBe(picker)
    await act(async () => { activeConversation.set({ id: 'first', account: { ref: 'ACCOUNT_B' } }) })
    expect(within(sidebarQuota()).getByText('Backup')).toBeTruthy()
    expect(readAccountUsage).toHaveBeenLastCalledWith('ACCOUNT_B')
    await act(async () => { activeConversation.set({ id: 'new-chat' }) })
    expect(within(sidebarQuota()).getByText('Primary')).toBeTruthy()
    expect(readAccountUsage).toHaveBeenLastCalledWith('ACCOUNT_A')
  })

  it('draws monthly quota alerts on the input pill border and shows per-account quotas in the switcher drill-down', async () => {
    const host = usageSettings({ usageDisplay: 'always', accounts: twoAccounts, apiKeyEnv: 'ACCOUNT_A' })
    host.publish({ writable: true, value: { ...host.form.getSnapshot().value, usageDisplay: 'always', accounts: twoAccounts, apiKeyEnv: 'ACCOUNT_A' } })
    const highMonthly: GoUsage = {
      ...usage,
      rolling: { ...usageWindow, percent: 5 },
      weekly: { ...usageWindow, percent: 20 },
      monthly: { ...usageWindow, percent: 92 },
    }
    const backupUsage: GoUsage = {
      ...usage,
      source: 'ACCOUNT_B',
      rolling: { ...usageWindow, percent: 15 },
      weekly: { ...usageWindow, percent: 40 },
      monthly: { ...usageWindow, percent: 35 },
    }
    const readAccountUsage = vi.fn(async (ref: string) => (ref === 'ACCOUNT_B' ? backupUsage : highMonthly))
    await act(async () => {
      render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')}
        usageStore={testUsageStore(vi.fn().mockResolvedValue(highMonthly), readAccountUsage)}
        selectAccount={vi.fn(async () => true)}
        t={t} />)
    })
    expect(trigger().textContent).not.toContain(`${en.usageMonthShort} 92%`)
    expect(trigger().getAttribute('data-monthly-border')).toBe('')
    expect(trigger().title).toContain(`${en.usageMonthShort} 92%`)
    const frame = trigger().parentElement as HTMLElement
    const progress = frame.querySelector(`.${triggerStyle.monthlyProgress}[data-level="high"]`)
    expect(progress?.getAttribute('stroke-dasharray')).toBe('92 100')
    expect(frame.querySelector(`.${triggerStyle.monthlyTrack}`)).not.toBeNull()

    showDetails()
    await act(async () => {
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: new RegExp(en.accountSwitchAction) }))
    })
    const options = within(screen.getByRole('listbox', { name: en.accountSwitchTitle })).getAllByRole('option')
    expect(options[1]?.textContent).toContain('Backup')
    expect(options[1]?.textContent).toContain(`${en.usageRollingShort} 15%`)
    expect(options[1]?.textContent).toContain(`${en.usageWeekShort} 40%`)
  })

  it.each([
    [50, 'ok', false, null, null],
    [51, 'ok', true, 'normal', '51 100'],
    [80, 'ok', true, 'high', '80 100'],
    [100, 'ok', true, 'limited', '100 100'],
    [10, 'rate-limited', true, 'limited', '100 100'],
  ] as const)('maps monthly usage %s%% (%s) to the pill progress border', async (percent, status, active, level, dash) => {
    const monthlyUsage: GoUsage = { ...usage, monthly: { ...usageWindow, percent, status } }
    await act(async () => {
      render(<UsagePill settings={settings} directory={directory('dsh-opencode-go')}
        usageStore={testUsageStore(vi.fn().mockResolvedValue(monthlyUsage))} t={t} />)
    })
    const frame = trigger().parentElement as HTMLElement
    if (!active) {
      expect(trigger().getAttribute('data-monthly-border')).toBeNull()
      expect(frame.querySelector(`.${triggerStyle.monthlyProgress}`)).toBeNull()
      return
    }
    expect(trigger().getAttribute('data-monthly-border')).toBe('')
    const progress = frame.querySelector(`.${triggerStyle.monthlyProgress}`)
    expect(progress?.getAttribute('data-level')).toBe(level)
    expect(progress?.getAttribute('stroke-dasharray')).toBe(dash)
  })

  it.each([
    [0, 0, null],
    [38, 38, 'normal'],
    [80, 80, 'high'],
    [100, 100, 'limited'],
    [10, 100, 'limited'],
  ] as const)('draws monthly progress in always mode at %s%%', async (percent, dash, level) => {
    const monthlyUsage: GoUsage = { ...usage, monthly: { ...usageWindow, percent, ...(percent === 10 ? { status: 'rate-limited' as const } : {}) } }
    const host = usageSettings({ usageDisplay: 'always', usagePillMonthlyBorder: 'always' })
    await act(async () => {
      render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')}
        usageStore={testUsageStore(vi.fn().mockResolvedValue(monthlyUsage))} t={t} />)
    })
    const frame = trigger().parentElement as HTMLElement
    expect(trigger().getAttribute('data-monthly-border')).toBe('')
    expect(frame.querySelector(`.${triggerStyle.monthlyTrack}`)).not.toBeNull()
    const progress = frame.querySelector(`.${triggerStyle.monthlyProgress}`)
    if (dash === 0) {
      expect(progress).toBeNull()
      expect(trigger().title).not.toContain(`${en.usageMonthShort} 0%`)
    } else {
      expect(progress?.getAttribute('stroke-dasharray')).toBe(`${dash} 100`)
      expect(progress?.getAttribute('data-level')).toBe(level)
      expect(trigger().title).toContain(`${en.usageMonthShort} ${dash}%`)
    }
  })

  it('never draws monthly progress when the monthly border mode is off', async () => {
    const monthlyUsage: GoUsage = { ...usage, monthly: { ...usageWindow, percent: 92 } }
    const host = usageSettings({ usageDisplay: 'always', usagePillMonthlyBorder: 'off' })
    await act(async () => {
      render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')}
        usageStore={testUsageStore(vi.fn().mockResolvedValue(monthlyUsage))} t={t} />)
    })
    expect(trigger().getAttribute('data-monthly-border')).toBeNull()
    expect(trigger().parentElement!.querySelector(`.${triggerStyle.monthlyBorder}`)).toBeNull()
  })

  it.each([
    [true, 'alert', 50, false, false, 0, false],
    [true, 'alert', 60, false, true, 2, false],
    [false, 'alert', 40, true, false, 0, false],
    [false, 'alert', 60, true, true, 2, true],
    [true, 'off', 90, false, false, 0, false],
    [false, 'off', 90, true, false, 0, false],
    [true, 'always', 38, false, true, 2, false],
    [false, 'always', 38, true, true, 2, true],
    [true, 'always', 0, false, true, 1, false],
    [false, 'always', 0, true, true, 0, false],
  ] as const)('combines pill border=%s with monthly mode=%s at %s%%', async (border, mode, percent, borderless, active, paths, ghostTrack) => {
    const monthlyUsage: GoUsage = { ...usage, monthly: { ...usageWindow, percent } }
    const host = usageSettings({ usageDisplay: 'always', usagePillBorder: border, usagePillMonthlyBorder: mode })
    await act(async () => {
      render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')}
        usageStore={testUsageStore(vi.fn().mockResolvedValue(monthlyUsage))} t={t} />)
    })
    expect(trigger().classList.contains(css.borderless)).toBe(borderless)
    expect(trigger().getAttribute('data-monthly-border') === '').toBe(active)
    expect(trigger().getAttribute('data-monthly-stroke') === '').toBe(paths > 0)
    const frame = trigger().parentElement!
    expect(frame.querySelectorAll(`.${triggerStyle.monthlyBorder} path`)).toHaveLength(paths)
    const track = frame.querySelector(`.${triggerStyle.monthlyTrack}`)
    expect(track?.getAttribute('data-ghost') === 'true').toBe(ghostTrack)
  })

  it('re-measures monthly border box on border toggle, ResizeObserver updates, 0px radius, and cleans up on unmount', async () => {
    let box = rectOf(0, 0, 162, 32)
    let radiusCss = '0px'
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.hasAttribute('data-pill-style') ? box : rectOf(0, 0, 0, 0)
    })
    const realGetComputedStyle = window.getComputedStyle.bind(window)
    vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
      const style = realGetComputedStyle(element, pseudo)
      if (element instanceof HTMLElement && element.hasAttribute('data-pill-style')) {
        return new Proxy(style, {
          get(target, prop) {
            if (prop === 'borderTopLeftRadius') return radiusCss
            const value = Reflect.get(target, prop, target)
            return typeof value === 'function' ? value.bind(target) : value
          },
        })
      }
      return style
    })
    const observe = vi.fn()
    const disconnect = vi.fn()
    let resizeCallback: ResizeObserverCallback | undefined
    const originalRO = globalThis.ResizeObserver
    globalThis.ResizeObserver = class {
      constructor(cb: ResizeObserverCallback) { resizeCallback = cb }
      observe = observe
      unobserve = vi.fn()
      disconnect = disconnect
    } as unknown as typeof ResizeObserver
    try {
      const host = usageSettings({ usageDisplay: 'always', usagePillBorder: false, usagePillMonthlyBorder: 'always' })
      const zeroUsage: GoUsage = { ...usage, monthly: { ...usageWindow, percent: 0 } }
      await act(async () => {
        render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')}
          usageStore={testUsageStore(vi.fn().mockResolvedValue(zeroUsage))} t={t} />)
      })
      expect(trigger().parentElement!.querySelector(`.${triggerStyle.monthlyBorder}`)).toBeNull()

      await act(async () => {
        host.publish({ value: { ...host.form.getSnapshot().value, usagePillBorder: true } })
      })
      const svg = () => trigger().parentElement!.querySelector(`.${triggerStyle.monthlyBorder}`) as SVGSVGElement
      expect(svg().getAttribute('viewBox')).toBe('0 0 162 32')
      expect(svg().querySelector('path')?.getAttribute('d')).toContain('A 0.01 0.01')
      expect(observe).toHaveBeenCalledWith(trigger(), { box: 'border-box' })

      const midHost = usageSettings({ usageDisplay: 'always', usagePillBorder: true, usagePillMonthlyBorder: 'always' })
      cleanup()
      expect(disconnect).toHaveBeenCalled()
      box = rectOf(0, 0, 162, 32)
      radiusCss = '8px'
      let view!: ReturnType<typeof render>
      await act(async () => {
        view = render(<UsagePill settings={midHost.form} directory={directory('dsh-opencode-go')}
          usageStore={testUsageStore(vi.fn().mockResolvedValue({ ...usage, monthly: { ...usageWindow, percent: 38 } }))} t={t} />)
      })
      expect(svg().getAttribute('viewBox')).toBe('0 0 162 32')
      expect(svg().querySelector('path')?.getAttribute('d')).toContain('A 7.5 7.5')

      box = rectOf(0, 0, 154, 28)
      await act(async () => {
        midHost.publish({ value: { ...midHost.form.getSnapshot().value, usagePillBorder: false } })
      })
      expect(svg().getAttribute('viewBox')).toBe('0 0 154 28')

      box = rectOf(0, 0, 190, 30)
      await act(async () => {
        resizeCallback?.([], {} as ResizeObserver)
      })
      expect(svg().getAttribute('viewBox')).toBe('0 0 190 30')

      const disconnectsBefore = disconnect.mock.calls.length
      view.unmount()
      expect(disconnect.mock.calls.length).toBeGreaterThan(disconnectsBefore)
    } finally {
      globalThis.ResizeObserver = originalRO
    }
  })

  it('refreshes the viewed account and returns to the main account without routing changes', async () => {
    const host = usageSettings({ showSidebarQuota: true, accounts: twoAccounts, apiKeyEnv: 'ACCOUNT_A' })
    host.publish({ writable: true, value: { ...host.form.getSnapshot().value, showSidebarQuota: true, accounts: twoAccounts, apiKeyEnv: 'ACCOUNT_A' } })
    const selectAccount = vi.fn(async () => true)
    const readAccountUsage = vi.fn(async () => usage)
    await act(async () => {
      render(<SidebarQuota wide settings={host.form} usageStore={testUsageStore(vi.fn(), readAccountUsage)} selectAccount={selectAccount} t={t} />)
    })
    await act(async () => {
      pickQuotaAccount('Backup')
    })
    expect(within(sidebarQuota()).getByRole('button', { name: en.sidebarReturnToMain })).toBeTruthy()
    await act(async () => {
      fireEvent.click(within(sidebarQuota()).getByRole('button', { name: en.sidebarReturnToMain }))
    })
    expect(selectAccount).not.toHaveBeenCalled()
    expect(within(sidebarQuota()).queryByRole('button', { name: en.sidebarReturnToMain })).toBeNull()
    expect(within(sidebarQuota()).getByText(en.accountSessionMain, { selector: `.${sidebar.sidebarBadgeTag}` })).toBeTruthy()
    expect(within(sidebarQuota()).queryByText('Following main account')).toBeNull()
    const callsBefore = readAccountUsage.mock.calls.length
    await act(async () => {
      fireEvent.click(within(sidebarQuota()).getByRole('button', { name: en.usageRefresh }))
    })
    expect(readAccountUsage.mock.calls.length).toBeGreaterThan(callsBefore)
  })

  it('stops sidebar polling on disable and restarts it after live settings and credential changes', async () => {
    const host = usageSettings({ usageDisplay: 'off', showSidebarQuota: true, accounts: twoAccounts, apiKeyEnv: 'ACCOUNT_A' })
    const read = vi.fn().mockResolvedValue(usage)
    const usageStore = testUsageStore(read)
    await act(async () => { render(<SidebarQuota wide settings={host.form} usageStore={usageStore} t={t} />) })
    expect(within(sidebarQuota()).getByText('Primary')).toBeTruthy()
    expect(read).toHaveBeenCalledOnce()
    await act(async () => { usageStore.invalidate() })
    expect(read).toHaveBeenCalledTimes(2)
    await act(async () => { host.publish({ value: { ...host.form.getSnapshot().value, showSidebarQuota: false } }) })
    expect(screen.queryByRole('group', { name: new RegExp(en.usageTitle) })).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
    await tick()
    expect(read).toHaveBeenCalledTimes(2)
    await act(async () => { host.publish({ value: { ...host.form.getSnapshot().value, showSidebarQuota: true, enabled: false } }) })
    expect(screen.queryByRole('group', { name: new RegExp(en.usageTitle) })).toBeNull()
    await act(async () => { host.publish({ value: { ...host.form.getSnapshot().value, showSidebarQuota: true, enabled: true } }) })
    expect(read).toHaveBeenCalledTimes(3)
    expect(within(sidebarQuota()).getAllByRole('progressbar')).toHaveLength(3)
  })

  it.each(['deepseek', 'opencode-go', 'dsh-opencode-go'])('keeps usage visible in always mode while using %s', async provider => {
    const host = usageSettings({ usageDisplay: 'always' })
    const store = directory(provider)
    const read = vi.fn().mockResolvedValue(usage)
    await act(async () => { render(<UsagePill settings={host.form} directory={store} usageStore={testUsageStore(read)} t={t} />) })
    expect(trigger().textContent).toContain(percentageLabel(usage))
    expect(trigger().getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('dialog')).toBeNull()
    await act(async () => { store.set({ ...store.getSnapshot(), current: null }) })
    expect(trigger().textContent).toContain(percentageLabel(usage))
    await tick()
    expect(read).toHaveBeenCalledTimes(2)
    showDetails()
    expect(screen.getAllByRole('progressbar')).toHaveLength(3)
  })

  it('reads a class-shaped host scope through its own receiver', async () => {
    const host = usageSettings({ usageDisplay: 'always' })
    expect(Object.hasOwn(host.form, 'getSnapshot')).toBe(false)
    expect(Object.hasOwn(host.form, 'subscribe')).toBe(false)
    const read = vi.fn().mockResolvedValue(usage)
    let unmount: () => void
    await act(async () => { ({ unmount } = render(<UsagePill settings={host.form} directory={directory('deepseek')} usageStore={testUsageStore(read)} t={t} />)) })
    expect(trigger().textContent).toContain(percentageLabel(usage))
    expect(host.listenerCount()).toBe(1)
    await act(async () => { host.publish({ value: { usageDisplay: 'off' } }) })
    expect(screen.queryByRole('button')).toBeNull()
    expect(host.listenerCount()).toBe(1)
    unmount!()
    expect(host.listenerCount()).toBe(0)
  })

  it('applies live display changes and tears down polling and visibility refreshes while off', async () => {
    const host = usageSettings()
    const read = vi.fn().mockResolvedValue(usage)
    await act(async () => { render(<UsagePill settings={host.form} directory={directory()} usageStore={testUsageStore(read)} t={t} />) })
    expect(screen.queryByRole('button')).toBeNull()
    expect(read).not.toHaveBeenCalled()
    await act(async () => { host.publish({ value: { usageDisplay: 'always' } }) })
    expect(trigger().textContent).toContain(percentageLabel(usage))
    await act(async () => { host.publish({ value: { usageDisplay: 'off' } }) })
    expect(screen.queryByRole('button')).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
    await tick()
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(read).toHaveBeenCalledTimes(1)
    await act(async () => { host.publish({ value: { usageDisplay: 'always' } }) })
    expect(read).toHaveBeenCalledTimes(2)
    await act(async () => { host.publish({ value: {} }) })
    expect(screen.queryByRole('button')).toBeNull()
    await tick()
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('hides auto usage for Free, shows it for Go, and stops polling when switching back to Free', async () => {
    const host = usageSettings({ usageDisplay: 'auto' })
    const selected = directory('dsh-opencode-free'), read = vi.fn().mockResolvedValue(usage)
    await act(async () => { render(<UsagePill settings={host.form} directory={selected} usageStore={testUsageStore(read)} t={t} />) })
    await tick()
    expect(screen.queryByRole('button')).toBeNull()
    expect(read).not.toHaveBeenCalled()
    await act(async () => { selected.set({ ...selected.getSnapshot(), current: { provider: 'dsh-opencode-go', model: 'same' } }) })
    expect(trigger()).toBeTruthy()
    expect(read).toHaveBeenCalledOnce()
    await act(async () => { selected.set({ ...selected.getSnapshot(), current: { provider: 'dsh-opencode-free', model: 'same' } }) })
    await tick()
    expect(screen.queryByRole('button')).toBeNull()
    expect(read).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('sends no usage requests in off mode even when this plugin model is selected', async () => {
    const host = usageSettings({ usageDisplay: 'off' })
    const read = vi.fn().mockResolvedValue(usage)
    await act(async () => { render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')} usageStore={testUsageStore(read)} t={t} />) })
    await tick()
    expect(screen.queryByRole('button')).toBeNull()
    expect(read).not.toHaveBeenCalled()
  })

  it.each(['auto', 'always'] as const)('hides usage and stops polling when the plugin is disabled in %s mode', async usageDisplay => {
    const host = usageSettings({ usageDisplay, enabled: true })
    const read = vi.fn().mockResolvedValue(usage)
    await act(async () => { render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')} usageStore={testUsageStore(read)} t={t} />) })
    showDetails()
    await act(async () => { host.publish({ value: { usageDisplay, enabled: false } }) })
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
    await tick()
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(read).toHaveBeenCalledTimes(1)
    await act(async () => { host.publish({ value: { usageDisplay, enabled: true } }) })
    expect(read).toHaveBeenCalledTimes(2)
    expect(trigger().getAttribute('aria-expanded')).toBe('false')
  })

  it.each(['loading', 'unavailable'] as const)('waits for available settings before polling (%s)', async status => {
    const host = usageSettings({ usageDisplay: 'always' })
    host.publish({ status })
    const read = vi.fn().mockResolvedValue(usage)
    await act(async () => { render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')} usageStore={testUsageStore(read)} t={t} />) })
    await tick()
    expect(read).not.toHaveBeenCalled()
    expect(screen.queryByRole('button')).toBeNull()
    await act(async () => { host.publish({ status: 'ready' }) })
    expect(read).toHaveBeenCalledTimes(1)
  })

  it.each(['deepseek', 'opencode-go'])('shows plugin usage only on its route and stops polling when switching to %s', async otherProvider => {
    const store = directory(otherProvider)
    const read = vi.fn().mockResolvedValue(usage)
    render(<UsagePill settings={settings} directory={store} usageStore={testUsageStore(read)} t={t} />)
    expect(read).not.toHaveBeenCalled()
    await act(async () => { store.set({ ...store.getSnapshot(), current: { provider: 'dsh-opencode-go', model: 'deepseek-v4-pro' } }) })
    expect(trigger().textContent).toContain(percentageLabel(usage))
    expect(trigger().title).toBe(percentageLabel(usage) + defaultAccountSuffix)
    expect(trigger().querySelectorAll(`.${css.unit}`)).toHaveLength(2)
    expect(trigger().querySelector(`.${triggerStyle.reading}`)?.hasAttribute('data-stale')).toBe(false)
    expect(trigger().querySelector(`.${css.stale}`)).toBeNull()
    expect(trigger().querySelector(`.${css.account}`)).toBeNull()
    showDetails()
    expect(within(openPanel()).getByText(en.accountDefault)).toBeTruthy()
    expect(screen.getByRole('progressbar', { name: en.usage_monthly }).getAttribute('value')).toBe('7')
    await tick()
    expect(read).toHaveBeenCalledTimes(2)
    await act(async () => { store.set({ ...store.getSnapshot(), current: { provider: otherProvider, model: 'deepseek-chat' } }) })
    expect(screen.queryByRole('button')).toBeNull()
    await tick()
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('retains same-account percentages after a temporary failure and recovers through a single manual retry', async () => {
    const store = directory('dsh-opencode-go')
    let finishRetry!: (value: GoUsage) => void
    const read = vi.fn().mockResolvedValueOnce(usage).mockRejectedValueOnce(usageError())
      .mockImplementationOnce(() => new Promise<GoUsage>(resolve => { finishRetry = resolve }))
      .mockResolvedValue(updated)
    await act(async () => { render(<UsagePill settings={settings} directory={store} usageStore={testUsageStore(read)} t={t} />) })
    showDetails()
    const lastUpdated = () => screen.getByTitle(new RegExp(`^${en.usageLastUpdated}`)).textContent
    const firstUpdated = lastUpdated()
    await tick()
    expect(trigger().textContent).toContain(percentageLabel(usage))
    expect(trigger().textContent).toContain(en.usageStaleShort)
    expect(trigger().title).toBe(`${percentageLabel(usage)} · ${en.usageStaleShort}${defaultAccountSuffix}`)
    expect(trigger().querySelector(`.${triggerStyle.reading}`)?.getAttribute('data-stale')).toBe('')
    expect(trigger().querySelector(`.${css.stale}`)?.textContent).toContain(en.usageStaleShort)
    expect(lastUpdated()).toBe(firstUpdated)
    expect(screen.getAllByRole('progressbar')).toHaveLength(3)
    expect(screen.getByText(en.usageRefreshFailed)).toBeTruthy()
    expect(screen.getByText(en.usageStaleHint)).toBeTruthy()
    expect(screen.getByText(transientMessage)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: en.usageRetry }))
    const retry = screen.getByRole<HTMLButtonElement>('button', { name: en.usageRefreshing })
    expect(retry.disabled).toBe(true)
    fireEvent.click(retry)
    await tick(29_000)
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(read).toHaveBeenCalledTimes(3)

    await act(async () => { finishRetry(updated) })
    expect(trigger().textContent).toContain(percentageLabel(updated))
    expect(trigger().textContent).not.toContain(en.usageStaleShort)
    expect(trigger().title).toBe(percentageLabel(updated) + defaultAccountSuffix)
    expect(trigger().querySelector(`.${css.stale}`)).toBeNull()
    expect(trigger().querySelector(`.${triggerStyle.reading}`)?.hasAttribute('data-stale')).toBe(false)
    expect(screen.queryByText(en.usageStaleHint)).toBeNull()
    expect(screen.queryByText(transientMessage)).toBeNull()
    expect(lastUpdated()).not.toBe(firstUpdated)
    expect(screen.getByRole('progressbar', { name: en.usage_rolling }).getAttribute('value')).toBe('25')
    await tick()
    expect(read).toHaveBeenCalledTimes(4)
  })

  it.each([
    { reason: 'HTTP 401', cached: usage, error: usageError({ retainPrevious: false, retryable: false, message: 'usage request failed: HTTP 401' }) },
    { reason: 'HTTP 403', cached: usage, error: usageError({ retainPrevious: false, retryable: false, message: 'usage request failed: HTTP 403' }) },
    { reason: 'an explicit account reset', cached: usage, error: usageError({ retainPrevious: false, source: 'account-b' }) },
    { reason: 'a different source despite a retain hint', cached: usage, error: usageError({ source: 'account-b' }) },
    { reason: 'an error without source identity', cached: usage, error: usageError({ source: null }) },
    { reason: 'a cached result without source identity', cached: { rolling: usage.rolling, weekly: usage.weekly, monthly: usage.monthly }, error: usageError() },
  ])('clears previous percentages after $reason', async ({ cached, error }) => {
    const read = vi.fn().mockResolvedValueOnce(cached).mockRejectedValue(error)
    await act(async () => { render(<UsagePill settings={settings} directory={directory('dsh-opencode-go')} usageStore={testUsageStore(read)} t={t} />) })
    expect(trigger().textContent).toContain(percentageLabel(cached))
    await tick()
    expect(trigger().textContent).toContain(en.usageUnavailable)
    expect(trigger().textContent).not.toContain('%')
    expect(trigger().textContent).not.toContain(en.usageStaleShort)
    expect(trigger().querySelector(`.${triggerStyle.reading}`)).toBeNull()
    expect(trigger().querySelector(`.${css.unit}`)).toBeNull()
    expect(trigger().querySelector(`.${css.stale}`)).toBeNull()
    showDetails()
    expect(screen.queryByRole('progressbar')).toBeNull()
    expect(screen.queryByText(en.usageStaleHint)).toBeNull()
    expect(screen.getByText(error.message)).toBeTruthy()
  })

  it('shows the reason for the first failure without inventing cached usage and allows retry', async () => {
    const read = vi.fn().mockRejectedValueOnce(usageError()).mockResolvedValue(usage)
    await act(async () => { render(<UsagePill settings={settings} directory={directory('dsh-opencode-go')} usageStore={testUsageStore(read)} t={t} />) })
    expect(trigger().textContent).toContain(en.usageUnavailable)
    expect(trigger().textContent).not.toContain(en.usageStaleShort)
    expect(trigger().title).toBe(trigger().textContent + defaultAccountSuffix)
    expect(trigger().querySelector(`.${css.account}`)).toBeNull()
    showDetails()
    expect(within(openPanel()).getByText(en.accountDefault)).toBeTruthy()
    expect(screen.queryByRole('progressbar')).toBeNull()
    expect(screen.getByText(transientMessage)).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.usageRetry })) })
    expect(read).toHaveBeenCalledTimes(2)
    expect(trigger().textContent).toContain(percentageLabel(usage))
    expect(screen.queryByText(transientMessage)).toBeNull()
  })

  it('clears cached usage for an unclassified error and does not display its raw message', async () => {
    const privateMessage = 'upstream rejected private-token=secret'
    const read = vi.fn().mockResolvedValueOnce(usage).mockRejectedValue(new Error(privateMessage))
    await act(async () => { render(<UsagePill settings={settings} directory={directory('dsh-opencode-go')} usageStore={testUsageStore(read)} t={t} />) })
    await tick()
    expect(trigger().textContent).toContain(en.usageUnavailable)
    expect(trigger().textContent).not.toContain('%')
    expect(trigger().title).toBe(trigger().textContent + defaultAccountSuffix)
    showDetails()
    expect(screen.getByRole('alert').textContent).toContain(en.usageRefreshFailed)
    expect(screen.getByRole('alert').textContent).toContain(en.usageUnavailable)
    expect(screen.queryByText(privateMessage)).toBeNull()
    expect(screen.queryByRole('progressbar')).toBeNull()
  })

  it('resumes polling when visible and avoids concurrent reads while one is in flight', async () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    let finish!: (value: GoUsage) => void
    const read = vi.fn().mockImplementationOnce(() => new Promise<GoUsage>(resolve => { finish = resolve })).mockResolvedValue(usage)
    await act(async () => { render(<UsagePill settings={settings} directory={directory('dsh-opencode-go')} usageStore={testUsageStore(read)} t={t} />) })
    await tick()
    expect(read).not.toHaveBeenCalled()
    visibility.mockReturnValue('visible')
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(read).toHaveBeenCalledTimes(1)
    await act(async () => { finish(usage) })
    expect(trigger().textContent).toContain(percentageLabel(usage))
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(read).toHaveBeenCalledTimes(2)
    await tick()
    expect(read).toHaveBeenCalledTimes(3)
  })

  it('releases the busy latch when a usage read never settles and recovers on a later timer cycle without a fabricated failure', async () => {
    const read = vi.fn().mockImplementationOnce(() => new Promise<GoUsage>(() => {})).mockResolvedValue(updated)
    await act(async () => { render(<UsagePill settings={settings} directory={directory('dsh-opencode-go')} usageStore={testUsageStore(read)} t={t} />) })
    expect(read).toHaveBeenCalledTimes(1)
    expect(trigger().textContent).toBe('…')
    expect(trigger().title).toBe('…' + defaultAccountSuffix)
    await tick(29_000)
    expect(read).toHaveBeenCalledTimes(1)
    await tick(1_000)
    expect(read).toHaveBeenCalledTimes(1)
    expect(trigger().textContent).toBe('…')
    expect(trigger().hasAttribute('data-stale')).toBe(true)
    expect(screen.queryByText(en.usageUnavailable)).toBeNull()
    await tick(30_000)
    expect(read).toHaveBeenCalledTimes(2)
    expect(trigger().textContent).toBe(percentageLabel(updated))
    expect(trigger().title).toBe(percentageLabel(updated) + defaultAccountSuffix)
    expect(trigger().hasAttribute('data-stale')).toBe(false)
  })

  it('keeps the last percentages and marks them stale when a refresh times out, clearing the mark on success', async () => {
    const read = vi.fn().mockResolvedValueOnce(usage)
      .mockImplementationOnce(() => new Promise<GoUsage>(() => {}))
      .mockResolvedValue(updated)
    await act(async () => { render(<UsagePill settings={settings} directory={directory('dsh-opencode-go')} usageStore={testUsageStore(read)} t={t} />) })
    expect(read).toHaveBeenCalledTimes(1)
    expect(trigger().textContent).toBe(percentageLabel(usage))
    await tick(60_000)
    expect(read).toHaveBeenCalledTimes(2)
    await tick(30_000)
    expect(read).toHaveBeenCalledTimes(2)
    expect(trigger().textContent).toBe(`${percentageLabel(usage)} · ${en.usageStaleShort}`)
    expect(trigger().title).toContain(en.usageStaleShort)
    expect(trigger().title).toContain(en.usageLastUpdated)
    expect(trigger().title).toMatch(/\d{1,2}:\d{2}/)
    expect(trigger().querySelector(`.${triggerStyle.reading}`)?.getAttribute('data-stale')).toBe('')
    expect(trigger().hasAttribute('data-stale')).toBe(true)
    expect(screen.queryByText(en.usageUnavailable)).toBeNull()
    showDetails()
    expect(screen.getAllByRole('progressbar')).toHaveLength(3)
    expect(screen.getByRole('progressbar', { name: en.usage_weekly }).getAttribute('value')).toBe('10')
    expect(screen.getByText(new RegExp(`^${en.usageLastUpdated}`))).toBeTruthy()
    await tick(30_000)
    expect(read).toHaveBeenCalledTimes(3)
    expect(trigger().textContent).toBe(percentageLabel(updated))
    expect(trigger().title).toBe(percentageLabel(updated) + defaultAccountSuffix)
    expect(trigger().hasAttribute('data-stale')).toBe(false)
    expect(trigger().querySelector(`.${css.stale}`)).toBeNull()
  })

  it('marks the sidebar quota stale instead of unavailable when a refresh times out, then recovers', async () => {
    const host = usageSettings({ showSidebarQuota: true })
    const read = vi.fn().mockResolvedValueOnce(usage)
      .mockImplementationOnce(() => new Promise<GoUsage>(() => {}))
      .mockResolvedValue(updated)
    await act(async () => { render(<SidebarQuota wide settings={host.form} usageStore={testUsageStore(read)} t={t} />) })
    expect(within(sidebarQuota()).getByRole('progressbar', { name: en.usage_weekly }).getAttribute('value')).toBe('10')
    await tick(60_000)
    expect(read).toHaveBeenCalledTimes(2)
    await tick(30_000)
    expect(read).toHaveBeenCalledTimes(2)
    expect(within(sidebarQuota()).getByText(en.usageStaleShort)).toBeTruthy()
    expect(within(sidebarQuota()).queryByText(en.usageUnavailable)).toBeNull()
    expect(within(sidebarQuota()).queryByRole('status')).toBeNull()
    expect(sidebarQuota().getAttribute('aria-label')).toContain(en.usageStaleShort)
    expect(sidebarQuota().getAttribute('title')).toContain(en.usageLastUpdated)
    expect(within(sidebarQuota()).getByRole('progressbar', { name: en.usage_rolling }).getAttribute('value')).toBe('0')
    expect(within(sidebarQuota()).getByText('7%')).toBeTruthy()
    await tick(30_000)
    expect(read).toHaveBeenCalledTimes(3)
    expect(within(sidebarQuota()).queryByText(en.usageStaleShort)).toBeNull()
    expect(within(sidebarQuota()).getByRole('progressbar', { name: en.usage_weekly }).getAttribute('value')).toBe('30')
  })

  it('frees the busy latch when a hung retry never settles so a later manual refresh can fire', async () => {
    const read = vi.fn().mockRejectedValueOnce(usageError())
      .mockImplementationOnce(() => new Promise<GoUsage>(() => {}))
      .mockResolvedValue(updated)
    await act(async () => { render(<UsagePill settings={settings} directory={directory('dsh-opencode-go')} usageStore={testUsageStore(read)} t={t} />) })
    expect(trigger().textContent).toContain(en.usageUnavailable)
    showDetails()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.usageRetry })) })
    expect(read).toHaveBeenCalledTimes(2)
    expect(screen.getByRole('button', { name: en.usageRefreshing }).disabled).toBe(true)
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(read).toHaveBeenCalledTimes(2)
    await tick(30_000)
    expect(read).toHaveBeenCalledTimes(2)
    const retryButton = screen.getByRole<HTMLButtonElement>('button', { name: en.usageRetry })
    expect(retryButton.disabled).toBe(false)
    await act(async () => { fireEvent.click(retryButton) })
    expect(read).toHaveBeenCalledTimes(3)
    await act(async () => { await Promise.resolve() })
    expect(trigger().textContent).toContain(percentageLabel(updated))
    expect(trigger().textContent).not.toContain(en.usageStaleShort)
  })

  it('clears usage when its source reader changes and ignores the previous reader’s late response', async () => {
    const store = directory('dsh-opencode-go')
    let finishOld!: (value: GoUsage) => void
    let finishNew!: (value: GoUsage) => void
    const readOld = vi.fn().mockResolvedValueOnce(usage)
      .mockImplementationOnce(() => new Promise<GoUsage>(resolve => { finishOld = resolve }))
    const readNew = vi.fn().mockImplementationOnce(() => new Promise<GoUsage>(resolve => { finishNew = resolve }))
    const view = render(<UsagePill settings={settings} directory={store} usageStore={testUsageStore(readOld)} t={t} />)
    await act(async () => { await Promise.resolve() })
    await tick()
    expect(readOld).toHaveBeenCalledTimes(2)

    await act(async () => { view.rerender(<UsagePill settings={settings} directory={store} usageStore={testUsageStore(readNew)} t={t} />) })
    expect(trigger().textContent).not.toContain('%')
    expect(readNew).toHaveBeenCalledTimes(1)
    const otherAccount = { ...updated, source: 'account-b' }
    await act(async () => { finishNew(otherAccount) })
    expect(trigger().textContent).toContain(percentageLabel(otherAccount))
    await act(async () => { finishOld(usage) })
    expect(trigger().textContent).toContain(percentageLabel(otherAccount))
  })

  it('marks windows near or at their limit so the bars are not all shown as healthy', async () => {
    const levels = { ...usage, rolling: { ...usageWindow, percent: 20 }, weekly: { ...usageWindow, percent: 85 }, monthly: { ...usageWindow, status: 'rate-limited' as const, percent: 60 } }
    await act(async () => { render(<UsagePill settings={settings} directory={directory('dsh-opencode-go')} usageStore={testUsageStore(vi.fn().mockResolvedValue(levels))} t={t} />) })
    showDetails()
    const bar = (name: string) => screen.getByRole('progressbar', { name })
    expect(bar(en.usage_rolling).classList.contains(css.high)).toBe(false)
    expect(bar(en.usage_weekly).classList.contains(css.high)).toBe(true)
    expect(bar(en.usage_monthly).classList.contains(css.limited)).toBe(true)
    expect(bar(en.usage_weekly).classList.contains(css.limited)).toBe(false)
    expect(screen.getByText(en.usageLimited)).toBeTruthy()
  })

  it('renders the active account’s full name as a truncatable span with more than one account', async () => {
    const host = usageSettings({ usageDisplay: 'always', accounts: twoAccounts, apiKeyEnv: 'ACCOUNT_B' })
    const read = vi.fn().mockResolvedValue(usage)
    await act(async () => { render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')} usageStore={testUsageStore(read)} t={t} />) })
    expect(trigger().textContent).toBe(`${percentageLabel(usage)}${accountSuffix('Backup')}`)
    expect(trigger().title).toContain('Backup')
    expect(trigger().querySelectorAll(`.${css.account}`)).toHaveLength(1)
    expect(trigger().querySelector(`.${css.account}`)?.textContent).toBe('Backup')
    expect(trigger().textContent).not.toMatch(/\+\d/)
    expect(trigger().querySelectorAll(`.${css.unit}`)).toHaveLength(2)
  })

  it('keeps the account segment in the non-usage state with more than one account', async () => {
    const host = usageSettings({ usageDisplay: 'always', accounts: twoAccounts, apiKeyEnv: 'ACCOUNT_B' })
    const read = vi.fn().mockRejectedValue(usageError())
    await act(async () => { render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')} usageStore={testUsageStore(read)} t={t} />) })
    expect(trigger().textContent).toBe(`${en.usageUnavailable}${accountSuffix('Backup')}`)
    expect(trigger().title).toContain('Backup')
    expect(trigger().querySelector(`.${css.account}`)?.textContent).toBe('Backup')
    expect(trigger().querySelector(`.${triggerStyle.reading}`)).toBeNull()
    expect(trigger().querySelector(`.${css.unit}`)).toBeNull()
  })

  it('omits the account name on the composer pill for a single environment account while keeping it in title and popover', async () => {
    const host = usageSettings({ usageDisplay: 'always', apiKeyEnv: 'OPENCODE_API_KEY' })
    const read = vi.fn().mockResolvedValue(usage)
    await act(async () => { render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')} usageStore={testUsageStore(read)} t={t} />) })
    expect(trigger().textContent).toBe(percentageLabel(usage))
    expect(trigger().title).toBe(percentageLabel(usage) + defaultAccountSuffix)
    expect(trigger().querySelector(`.${css.account}`)).toBeNull()
    showDetails()
    expect(within(openPanel()).getByText(en.accountDefault)).toBeTruthy()
  })

  it('omits the account name on the composer pill for a single named account while keeping it in title and popover', async () => {
    const host = usageSettings({ usageDisplay: 'always', accounts: [twoAccounts[0]!], apiKeyEnv: 'ACCOUNT_A' })
    const read = vi.fn().mockResolvedValue(usage)
    await act(async () => { render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')} usageStore={testUsageStore(read)} t={t} />) })
    expect(trigger().textContent).toBe(percentageLabel(usage))
    expect(trigger().title).toContain('Primary')
    expect(trigger().querySelector(`.${css.account}`)).toBeNull()
    showDetails()
    expect(within(openPanel()).getByText('Primary')).toBeTruthy()
  })

  it('omits the account name when the roster is explicitly empty', async () => {
    const host = usageSettings({ usageDisplay: 'always', accounts: [], apiKeyEnv: 'OPENCODE_API_KEY' })
    const read = vi.fn().mockResolvedValue(usage)
    await act(async () => { render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')} usageStore={testUsageStore(read)} t={t} />) })
    expect(trigger().textContent).toBe(percentageLabel(usage))
    expect(trigger().querySelector(`.${css.account}`)).toBeNull()
  })

  const openPanel = () => screen.getByRole('dialog', { name: en.usageTitle })

  const writableSettings = (apiKeyEnv = 'ACCOUNT_A') => {
    const host = createConfigForm<OpencodeGoSettings>()
    host.publish({ status: 'ready', writable: true, value: { usageDisplay: 'always', accounts: twoAccounts, apiKeyEnv } })
    return host
  }

  const switchButton = () => screen.getByRole('button', { name: new RegExp(en.accountSwitchAction) })

  it('shows the account on a card row instead of a native picker, and drops the hint line', async () => {
    const host = writableSettings()
    const read = vi.fn().mockResolvedValue(usage)
    await act(async () => { render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')} usageStore={testUsageStore(read)} t={t} selectAccount={vi.fn()} />) })
    showDetails()
    expect(within(openPanel()).getByText('Primary')).toBeTruthy()
    expect(within(openPanel()).getByText(en.accountSessionMain)).toBeTruthy()
    expect(within(openPanel()).getByRole('button', { name: new RegExp(en.accountSwitchAction) })).toBeTruthy()
    expect(within(openPanel()).queryByText(/refreshes every minute/)).toBeNull()
    expect(within(openPanel()).queryByRole('combobox')).toBeNull()
    cleanup()
    const single = usageSettings({ usageDisplay: 'always', accounts: [twoAccounts[0]!], apiKeyEnv: 'ACCOUNT_A' })
    await act(async () => { render(<UsagePill settings={single.form} directory={directory('dsh-opencode-go')} usageStore={testUsageStore(read)} t={t} selectAccount={vi.fn()} />) })
    showDetails()
    expect(within(openPanel()).queryByRole('button', { name: new RegExp(en.accountSwitchAction) })).toBeNull()
  })

  it('shows a monthly alert with symmetric separators and direct dot level in the switcher', async () => {
    const host = writableSettings()
    const reading = { ...usage, monthly: { ...usage.monthly, percent: 100 } }
    await act(async () => { render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')}
      usageStore={testUsageStore(async () => reading)} t={t} selectAccount={vi.fn()} />) })
    fireEvent.click(trigger().querySelector(`.${css.compactIcon} svg`)!)
    fireEvent.click(switchButton())
    const option = screen.getAllByRole('option')[0]!
    expect(option.querySelector('.' + css.optionDot)?.getAttribute('data-level')).toBe('limited')
    const row = option.querySelector('.' + css.optionQuota)!
    expect(row.getAttribute('data-level')).toBe('limited')
    expect(row.querySelectorAll(':scope > [data-level="normal"]')).toHaveLength(2)
    expect(row.querySelector(':scope > [data-level="limited"]')?.textContent).toBe(`${en.usageMonthShort} 100%`)
    const seps = row.querySelectorAll('.' + css.optionQuotaSep)
    expect(seps).toHaveLength(2)
    for (const sep of seps) expect(sep.getAttribute('aria-hidden')).toBe('true')
  })

  it('marks composer status dots as unknown while quota is still loading', async () => {
    const host = writableSettings()
    const pending = new Promise<GoUsage>(() => {})
    await act(async () => { render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')}
      usageStore={testUsageStore(() => pending)} t={t} selectAccount={vi.fn()} />) })
    expect(trigger().querySelector('.' + css.pillStatus)?.getAttribute('data-level')).toBe('unknown')
    fireEvent.click(trigger())
    expect(openPanel().querySelector('.' + css.dot)?.getAttribute('data-level')).toBe('unknown')
  })

  it('switches the spending account through the floating switcher popover while keeping quota bars visible', async () => {
    const host = writableSettings()
    const read = vi.fn().mockResolvedValue(usage)
    const selectAccount = vi.fn().mockResolvedValue(true)
    await act(async () => { render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')} usageStore={testUsageStore(read)} t={t} selectAccount={selectAccount} />) })
    fireEvent.click(trigger().querySelector(`.${css.compactIcon} svg`)!)
    fireEvent.click(switchButton())
    const list = screen.getByRole('listbox', { name: en.accountSwitchTitle })
    expect(openPanel().contains(list)).toBe(false)
    expect(within(openPanel()).getAllByRole('progressbar')).toHaveLength(3)
    const options = within(list).getAllByRole('option')
    expect(options.map(option => option.querySelector('.' + css.optionName)?.textContent)).toEqual(['Primary', 'Backup'])
    expect(options[0]!.querySelector('.' + css.optionQuota)?.textContent).toBe(percentageLabel(usage))
    expect(options[0]!.getAttribute('aria-selected')).toBe('true')
    expect(options[1]!.getAttribute('aria-selected')).toBe('false')
    expect(screen.getByText(en.accountSwitchHint)).toBeTruthy()
    await act(async () => { fireEvent.click(options[1]!) })
    expect(selectAccount).toHaveBeenCalledWith('ACCOUNT_B')
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(within(openPanel()).getAllByRole('progressbar')).toHaveLength(3)
    expect(document.activeElement).toBe(switchButton())
  })

  it('keeps the floating switcher open with the failure notice when the host refuses the switch', async () => {
    const host = writableSettings()
    const selectAccount = vi.fn().mockRejectedValue(new Error('settings are read-only'))
    await act(async () => { render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')} usageStore={testUsageStore(vi.fn().mockResolvedValue(usage))} t={t} selectAccount={selectAccount} />) })
    showDetails()
    fireEvent.click(switchButton())
    const list = screen.getByRole('listbox', { name: en.accountSwitchTitle })
    const options = within(list).getAllByRole('option')
    await act(async () => { fireEvent.click(options[1]!) })
    expect(screen.getByRole('alert').textContent).toBe(en.accountSwitchFailed)
    expect(screen.getByRole('listbox', { name: en.accountSwitchTitle })).toBeTruthy()
    expect(list.contains(document.activeElement)).toBe(true)
  })

  it('walks the account list with the arrow keys, Home and End, and restores the account chip on Escape', async () => {
    const host = writableSettings()
    await act(async () => { render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')} usageStore={testUsageStore(vi.fn().mockResolvedValue(usage))} t={t} selectAccount={vi.fn()} />) })
    showDetails()
    fireEvent.click(switchButton())
    const list = screen.getByRole('listbox', { name: en.accountSwitchTitle })
    const options = within(list).getAllByRole('option')
    expect(options[0]!.tabIndex).toBe(0)
    expect(options[1]!.tabIndex).toBe(-1)
    options[0]!.focus()
    expect(document.activeElement).toBe(options[0])
    fireEvent.keyDown(list, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(options[1])
    expect(options[1]!.tabIndex).toBe(0)
    expect(options[0]!.tabIndex).toBe(-1)
    fireEvent.keyDown(list, { key: 'End' })
    expect(document.activeElement).toBe(options[options.length - 1])
    fireEvent.keyDown(list, { key: 'Home' })
    expect(document.activeElement).toBe(options[0])
    fireEvent.keyDown(list, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(options[options.length - 1])
    fireEvent.keyDown(list, { key: 'Escape' })
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(openPanel()).toBeTruthy()
    expect(document.activeElement).toBe(switchButton())
    expect(within(openPanel()).getAllByRole('progressbar')).toHaveLength(3)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger())
  })

  it('moves focus into the panel and wires the trigger to it with aria-controls', async () => {
    const host = writableSettings()
    await act(async () => { render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')} usageStore={testUsageStore(vi.fn().mockResolvedValue(usage))} t={t} selectAccount={vi.fn()} />) })
    const button = trigger()
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(button.getAttribute('aria-haspopup')).toBe('dialog')
    const controls = button.getAttribute('aria-controls')
    expect(controls).toBeTruthy()
    showDetails()
    expect(button.getAttribute('aria-expanded')).toBe('true')
    const dialog = openPanel()
    expect(dialog.getAttribute('id')).toBe(controls)
    expect(dialog.getAttribute('tabindex')).toBe('-1')
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: new RegExp(en.accountSwitchAction) }))
  })

  it('returns focus to the trigger when the panel closes from Escape or an outside click', async () => {
    const host = usageSettings({ usageDisplay: 'always' })
    await act(async () => { render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')} usageStore={testUsageStore(vi.fn().mockResolvedValue(usage))} t={t} />) })
    showDetails()
    expect(openPanel()).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger())
    showDetails()
    expect(openPanel()).toBeTruthy()
    fireEvent.mouseDown(document.body)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger())
    const composer = document.createElement('textarea')
    document.body.appendChild(composer)
    try {
      showDetails()
      expect(openPanel()).toBeTruthy()
      composer.focus()
      fireEvent.mouseDown(composer)
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(document.activeElement).toBe(composer)
    } finally {
      composer.remove()
    }
  })

  it('focuses the current account when the floating switcher opens and closes it on chip toggle or panel click', async () => {
    const host = writableSettings('ACCOUNT_B')
    await act(async () => { render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')} usageStore={testUsageStore(vi.fn().mockResolvedValue(usage))} t={t} selectAccount={vi.fn()} />) })
    showDetails()
    fireEvent.click(switchButton())
    const options = within(screen.getByRole('listbox', { name: en.accountSwitchTitle })).getAllByRole('option')
    const selected = options.find(option => option.getAttribute('aria-selected') === 'true')!
    expect(selected.querySelector('.' + css.optionName)?.textContent).toBe('Backup')
    expect(document.activeElement).toBe(selected)
    expect(selected.tabIndex).toBe(0)
    for (const option of options) if (option !== selected) expect(option.tabIndex).toBe(-1)
    fireEvent.click(switchButton())
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(within(openPanel()).getAllByRole('progressbar')).toHaveLength(3)
    expect(document.activeElement).toBe(switchButton())
    fireEvent.click(switchButton())
    expect(screen.getByRole('listbox', { name: en.accountSwitchTitle })).toBeTruthy()
    fireEvent.mouseDown(openPanel().querySelector(`.${css.panelHead} strong`)!)
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(openPanel()).toBeTruthy()
  })

  it('explains Console balance charges when a single account reaches its plan limit', async () => {
    const host = usageSettings({ accountMode: 'single', singleAccountId: 'primary', usageDisplay: 'always' })
    const limit = { ...usageWindow, percent: 100, resetsAt: new Date(Date.now() + 60_000).toISOString() }
    const store = testUsageStore(vi.fn().mockResolvedValue({ ...usage, weekly: limit }))
    await act(async () => {
      render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')} usageStore={store} t={t} />)
    })
    showDetails()
    expect(within(openPanel()).getByText(/Use balance/).textContent).toBe(en.singleExhausted)

    await act(async () => {
      host.publish({ value: {
        ...host.form.getSnapshot().value,
        accounts: [{ id: 'primary', name: en.accountDefault, apiKeyEnv: 'OPENCODE_API_KEY', allowBalance: true }],
      } })
    })
    expect(within(openPanel()).getByText(/Use balance/).textContent).toBe(en.singleExhaustedBalance)
  })

  it('shows calm balance mode in UsagePill and SidebarQuota on Console pay-as-you-go gateway and guides users on missing Go subscriptions', async () => {
    const balanceError = Object.assign(new Error('Console pay-as-you-go mode'), {
      code: 'opencode-go/usage-unavailable',
      details: { retryable: false, retainPrevious: false, reason: 'balance-only', source: 'src-balance' },
    })
    const host = usageSettings({ baseURL: 'https://opencode.ai/inference/v1', usageDisplay: 'always' })
    const store = testUsageStore(vi.fn().mockRejectedValue(balanceError))
    await act(async () => {
      render(<>
        <UsagePill settings={host.form} directory={directory('dsh-opencode-go')} usageStore={store} readAnalytics={vi.fn()} t={t} />
        <SidebarQuota wide settings={host.form} usageStore={store} readAnalytics={vi.fn()} t={t} />
      </>)
    })
    expect(trigger().textContent).toContain(en.usageBalanceShort)
    expect(trigger().hasAttribute('data-stale')).toBe(false)
    showDetails()
    expect(within(openPanel()).queryByRole('alert')).toBeNull()
    expect(within(openPanel()).getByText(en.usageBalanceOnlyHint)).toBeTruthy()
    expect(within(sidebarQuota()).getByText(en.usageBalanceOnlyHint)).toBeTruthy()

    cleanup()
    const subError = Object.assign(new Error('OpenCode Go usage unavailable (HTTP 403). Upstream: Your OpenCode Go subscription has ended.'), {
      code: 'opencode-go/usage-unavailable',
      details: { retryable: false, retainPrevious: false, reason: 'no-go-subscription', source: 'src-go' },
    })
    const goHost = usageSettings({ usageDisplay: 'always' })
    const goStore = testUsageStore(vi.fn().mockRejectedValue(subError))
    await act(async () => {
      render(<UsagePill settings={goHost.form} directory={directory('dsh-opencode-go')} usageStore={goStore} t={t} />)
    })
    showDetails()
    expect(within(openPanel()).getByText(en.usageNoGoSubscriptionHint)).toBeTruthy()
  })

  it.each(['precision', 'tonal', 'segmented'] as const)('renders quota popover style %s and matching floating account switcher', async usagePanelStyle => {
    const host = writableSettings('ACCOUNT_A')
    host.publish({ value: { ...host.form.getSnapshot().value, usageDisplay: 'always', usagePanelStyle, accounts: twoAccounts, apiKeyEnv: 'ACCOUNT_A' } })
    const zeroUsage: GoUsage = {
      ...usage,
      rolling: { ...usageWindow, percent: 0, status: 'ok' },
      weekly: { ...usageWindow, percent: 93, status: 'ok' },
      monthly: { ...usageWindow, percent: 100, status: 'rate-limited' },
    }
    await act(async () => { render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')} usageStore={testUsageStore(vi.fn().mockResolvedValue(zeroUsage))} t={t} selectAccount={vi.fn()} />) })
    showDetails()
    const dialog = openPanel()
    expect(dialog.getAttribute('data-panel-style')).toBe(usagePanelStyle)
    expect(within(dialog).getAllByRole('progressbar')).toHaveLength(3)
    expect(dialog.querySelector<HTMLProgressElement>(`progress.${css.high}`)?.value).toBe(93)
    expect(dialog.querySelector<HTMLProgressElement>(`progress.${css.limited}`)?.value).toBe(100)
    if (usagePanelStyle === 'precision') {
      expect(dialog.querySelector(`.${css.trackWrap}`)?.childElementCount).toBe(1)
      expect(dialog.querySelector('progress')?.value).toBe(0)
    } else if (usagePanelStyle === 'tonal') {
      expect(dialog.querySelectorAll(`.${css.winDot}`)).toHaveLength(3)
    } else {
      expect(dialog.querySelectorAll(`.${css.segCell}`)).toHaveLength(60)
    }
    fireEvent.click(switchButton())
    const pop = screen.getByRole('listbox', { name: en.accountSwitchTitle }).closest(`.${css.accountPopover}`)
    expect(pop?.getAttribute('data-panel-style')).toBe(usagePanelStyle)
    if (usagePanelStyle === 'tonal') {
      expect(pop!.querySelectorAll(`.${css.optionAvatar}`)).toHaveLength(2)
      expect(pop!.querySelectorAll(`.${css.optionMiniTrack}`).length).toBeGreaterThanOrEqual(2)
    }
  })

  it('opens the shared analytics dialog from the expanded panel', async () => {
    const host = usageSettings({ usageDisplay: 'always' })
    const analytics = vi.fn(async (query: AnalyticsQuery) => createAnalyticsReport(query))
    await act(async () => {
      render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')} usageStore={testUsageStore(vi.fn().mockResolvedValue(usage))}
        readAnalytics={analytics} t={t} />)
    })
    showDetails()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.analyticsOpen })) })
    expect(screen.getByRole('dialog', { name: en.analyticsTitle })).toBeTruthy()
    expect(analytics).toHaveBeenCalledTimes(1)
  })

  it('keeps the analytics dialog open when a credential revision bump remounts the pill', async () => {
    const host = usageSettings({ usageDisplay: 'always' })
    const usageStore = testUsageStore(vi.fn().mockResolvedValue(usage))
    const analytics = vi.fn(async (query: AnalyticsQuery) => createAnalyticsReport(query))
    await act(async () => {
      render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')} usageStore={usageStore}
        readAnalytics={analytics} t={t} />)
    })
    showDetails()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.analyticsOpen })) })
    expect(screen.getByRole('dialog', { name: en.analyticsTitle })).toBeTruthy()
    expect(analytics).toHaveBeenCalledTimes(1)
    await act(async () => { usageStore.invalidate() })
    expect(screen.getByRole('dialog', { name: en.analyticsTitle })).toBeTruthy()
    expect(analytics).toHaveBeenCalledTimes(2)
  })

  it('opens the console page from the expanded panel when the host offers it', async () => {
    const host = usageSettings({ usageDisplay: 'always' })
    const analytics = vi.fn(async (query: AnalyticsQuery) => createAnalyticsReport(query))
    const openUsagePage = vi.fn(() => true)
    await act(async () => {
      render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')} usageStore={testUsageStore(vi.fn().mockResolvedValue(usage))}
        readAnalytics={analytics} openUsagePage={openUsagePage} t={t} />)
    })
    showDetails()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.analyticsOpen })) })
    expect(openUsagePage).toHaveBeenCalledOnce()
    expect(screen.queryByRole('dialog', { name: en.analyticsTitle })).toBeNull()
    expect(analytics).not.toHaveBeenCalled()
  })

  it.each([
    { reason: 'quota' as const, copy: en.accountFallbackQuota },
    { reason: 'rate-limit' as const, copy: en.accountFallbackRateLimit },
    { reason: 'credential' as const, copy: en.accountFallbackCredential },
  ])('renders distinct fallback status copy for $reason account switches', async ({ reason, copy }) => {
    const host = usageSettings({ usageDisplay: 'always', accounts: twoAccounts, apiKeyEnv: 'ACCOUNT_B' })
    const read = vi.fn().mockResolvedValue({
      ...usage,
      lastSwitch: { fromRef: 'ACCOUNT_A', toRef: 'ACCOUNT_B', reason, at: 1_760_000_000_000 },
    })
    await act(async () => {
      render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')} usageStore={testUsageStore(read)} t={t} />)
    })
    showDetails()
    const status = within(openPanel()).getByRole('status')
    expect(status.textContent).toContain(copy)
    expect(status.textContent).toContain('Backup')
  })

  it('falls back to the in-place dialog when the console page reports it is unavailable', async () => {
    const host = usageSettings({ usageDisplay: 'always' })
    const analytics = vi.fn(async (query: AnalyticsQuery) => createAnalyticsReport(query))
    const openUsagePage = vi.fn(() => false)
    await act(async () => {
      render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')} usageStore={testUsageStore(vi.fn().mockResolvedValue(usage))}
        readAnalytics={analytics} openUsagePage={openUsagePage} t={t} />)
    })
    showDetails()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.analyticsOpen })) })
    expect(openUsagePage).toHaveBeenCalledOnce()
    expect(screen.getByRole('dialog', { name: en.analyticsTitle })).toBeTruthy()
    expect(analytics).toHaveBeenCalledTimes(1)
  })

  it('names the active account in full no matter how many accounts follow it', async () => {
    const host = usageSettings({ usageDisplay: 'always', accounts: threeAccounts, apiKeyEnv: 'ACCOUNT_B' })
    await act(async () => {
      render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')}
        usageStore={testUsageStore(vi.fn().mockResolvedValue(usage))} t={t} />)
    })
    const account = trigger().querySelector(`.${css.account}`) as HTMLElement
    expect(account.textContent).toBe('Backup')
    expect(trigger().textContent).toContain('Backup')
    expect(trigger().textContent).not.toContain('+2')
  })

  const manyAccounts = (count: number) => Array.from({ length: count }, (_, index) => ({
    id: `account-${index + 1}`, name: `Account ${index + 1}`, apiKeyEnv: `ACCOUNT_${index + 1}`,
  }))

  it('uses the full name instead of an extra-count badge with many accounts', async () => {
    const eleven = usageSettings({ usageDisplay: 'always', accounts: manyAccounts(11), apiKeyEnv: 'ACCOUNT_2' })
    await act(async () => {
      render(<UsagePill settings={eleven.form} directory={directory('dsh-opencode-go')}
        usageStore={testUsageStore(vi.fn().mockResolvedValue(usage))} t={t} />)
    })
    expect(trigger().querySelector(`.${css.account}`)?.textContent).toBe('Account 2')
    expect(trigger().textContent).not.toContain('+9')
    expect(trigger().textContent).not.toContain('9+')
  })

  it('uses the Native Host-following palette by default in the pill and its popover', async () => {
    const theme = testHostTheme()
    const host = usageSettings({ usageDisplay: 'always' })
    await act(async () => {
      render(<UsagePill hostScheme={hostSchemeOf(theme as never)} settings={host.form} directory={directory('dsh-opencode-go')}
        usageStore={testUsageStore(vi.fn().mockResolvedValue(usage))} t={t} />)
    })
    const root = trigger().parentElement as HTMLElement
    expect(root.style.getPropertyValue('--go-bg')).toBe(GO_THEME_TOKENS.light.bg)
    showDetails()
    expect(within(openPanel()).queryByRole('group', { name: /^(Theme|主题)$/ })).toBeNull()
    expect(openPanel().querySelector('[data-theme]')).toBeNull()
    await act(async () => theme.setScheme('dark'))
    expect(root.style.getPropertyValue('--go-bg')).toBe(GO_THEME_TOKENS.dark.bg)
    expect(openPanel()).toBeTruthy()
    expect(theme.themeListenerCount()).toBe(1)
    cleanup()
    expect(theme.themeListenerCount()).toBe(0)
  })

  it('ignores the retired Classic selection in old settings', async () => {
    const legacy = { usageDisplay: 'always' as const, appearanceTheme: 'classic' }
    const host = usageSettings(legacy)
    await act(async () => {
      render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')}
        usageStore={testUsageStore(vi.fn().mockResolvedValue(usage))} t={t} />)
    })
    const root = trigger().parentElement as HTMLElement
    expect(root.style.getPropertyValue('--go-bg')).toBe(GO_THEME_TOKENS.light.bg)
    expect(root.style.getPropertyValue('--go-display-font')).toContain('--dsw-font-family')
    showDetails()
    expect(openPanel()).toBeTruthy()
  })

  it('portals the usage popover to document.body with fixed clamping, inside/outside click handling, and capture Escape', async () => {
    const host = writableSettings()
    const onEnclosingModalEscape = vi.fn()
    const enclosingListener = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) onEnclosingModalEscape()
    }
    document.addEventListener('keydown', enclosingListener)
    const originalRect = HTMLElement.prototype.getBoundingClientRect
    const innerWidth = window.innerWidth
    const innerHeight = window.innerHeight
    let triggerRect = rectOf(820, 700, 140, 28)
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute('aria-haspopup') === 'dialog') return triggerRect
      if (this.getAttribute('role') === 'dialog') return rectOf(0, 0, 328, 203)
      return originalRect.call(this)
    })
    try {
      await act(async () => {
        render(
          <div data-testid="composer-seat" style={{ overflow: 'hidden', willChange: 'transform', position: 'relative' }}>
            <UsagePill settings={host.form} directory={directory('dsh-opencode-go')}
              usageStore={testUsageStore(vi.fn().mockResolvedValue(usage))} t={t} selectAccount={vi.fn()} />
          </div>,
        )
      })
      const seat = screen.getByTestId('composer-seat')
      showDetails()
      const dialog = openPanel()
      expect(dialog.parentElement).toBe(document.body)
      expect(seat.contains(dialog)).toBe(false)
      expect(dialog.style.left).toBe('632px')
      expect(dialog.style.bottom).toBe('77px')

      // Moving the trigger near the left edge and resizing repositions & clamps inside the viewport.
      triggerRect = rectOf(10, 40, 140, 28)
      act(() => { fireEvent(window, new Event('resize')) })
      expect(dialog.style.left).toBe('12px')
      expect(dialog.style.top).toBe('77px')

      // Inside pointerdown/mousedown on the portaled panel must keep it open.
      fireEvent.pointerDown(within(dialog).getByText(en.usageTitle))
      fireEvent.mouseDown(within(dialog).getByText(en.usageTitle))
      expect(openPanel()).toBe(dialog)

      // Capture-phase Escape closes the popover and stops propagation before an enclosing modal's bubble listener.
      fireEvent.keyDown(dialog, { key: 'Escape' })
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(onEnclosingModalEscape).not.toHaveBeenCalled()
      expect(document.activeElement).toBe(trigger())

      // Outside pointerdown closes the portaled popover, and focusin outside closes without pulling focus back.
      showDetails()
      expect(openPanel()).toBeTruthy()
      fireEvent.pointerDown(document.body)
      expect(screen.queryByRole('dialog')).toBeNull()

      const externalInput = document.createElement('input')
      document.body.appendChild(externalInput)
      try {
        showDetails()
        expect(openPanel()).toBeTruthy()
        act(() => { externalInput.focus(); fireEvent.focusIn(externalInput) })
        expect(screen.queryByRole('dialog')).toBeNull()
        expect(document.activeElement).toBe(externalInput)
      } finally {
        externalInput.remove()
      }
    } finally {
      document.removeEventListener('keydown', enclosingListener)
      Object.defineProperty(window, 'innerWidth', { value: innerWidth, configurable: true })
      Object.defineProperty(window, 'innerHeight', { value: innerHeight, configurable: true })
    }
  })

  it('keeps the usage popover open and focused when switching accounts changes callingRef or credentialRevision bumps', async () => {
    const host = writableSettings('ACCOUNT_A')
    const usageStore = testUsageStore(vi.fn().mockResolvedValue(usage), vi.fn().mockResolvedValue(usage))
    let currentSession = { ref: 'ACCOUNT_A' }
    let view!: ReturnType<typeof render>
    const selectAccount = vi.fn(async (ref: string) => {
      currentSession = { ref }
      view.rerender(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')} usageStore={usageStore}
        sessionId="chat-1" sessionAccount={currentSession} selectAccount={selectAccount} t={t} />)
      return true
    })
    await act(async () => {
      view = render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')} usageStore={usageStore}
        sessionId="chat-1" sessionAccount={currentSession} selectAccount={selectAccount} t={t} />)
    })
    showDetails()
    const initialDialog = openPanel()
    fireEvent.click(switchButton())
    const options = within(screen.getByRole('listbox', { name: en.accountSwitchTitle })).getAllByRole('option')
    await act(async () => { fireEvent.click(options[1]!) })
    expect(selectAccount).toHaveBeenCalledWith('ACCOUNT_B')
    expect(openPanel()).toBe(initialDialog)
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(openPanel().contains(document.activeElement)).toBe(true)

    await act(async () => { usageStore.invalidate('ACCOUNT_B') })
    expect(openPanel()).toBe(initialDialog)
  })

  it('prevents native Escape propagation from UsageAccountList to enclosing document bubble listeners', async () => {
    const { UsageAccountList } = await import('../../src/client/usage/UsageAccountList.tsx')
    const onBack = vi.fn()
    const onOuterEscape = vi.fn()
    const outerListener = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) onOuterEscape()
    }
    document.addEventListener('keydown', outerListener)
    try {
      render(<UsageAccountList usageStore={testUsageStore(vi.fn().mockResolvedValue(usage))}
        accounts={twoAccounts} activeRef="ACCOUNT_A" usage={usage}
        switching={false} switchFailed={false} switchTo={vi.fn()} onBack={onBack} t={t} />)
      const option = screen.getAllByRole('option')[0]!
      const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      option.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(true)
      expect(onBack).toHaveBeenCalledOnce()
      expect(onOuterEscape).not.toHaveBeenCalled()
    } finally {
      document.removeEventListener('keydown', outerListener)
    }
  })

  it('allows switching session accounts in read-only settings deployments (writable: false)', async () => {
    const host = usageSettings({ usageDisplay: 'always', accounts: twoAccounts, apiKeyEnv: 'ACCOUNT_A' })
    expect(host.form.getSnapshot().writable).toBe(false)
    const selectAccount = vi.fn().mockResolvedValue(true)
    await act(async () => {
      render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')}
        usageStore={testUsageStore(vi.fn().mockResolvedValue(usage))} selectAccount={selectAccount} t={t} />)
    })
    showDetails()
    fireEvent.click(switchButton())
    const options = within(screen.getByRole('listbox', { name: en.accountSwitchTitle })).getAllByRole('option')
    await act(async () => { fireEvent.click(options[1]!) })
    expect(selectAccount).toHaveBeenCalledWith('ACCOUNT_B')
  })
})

describe('DSH presentation', () => {
  beforeEach(() => { localStorage.clear() })

  afterEach(() => { cleanup(); localStorage.clear() })

  it('subscribes only to host schemes and carries the host palette into the style', () => {
    expect(Object.keys(GO_THEME_TOKENS).sort()).toEqual(['dark', 'light'])
    const style = themeStyle(GO_THEME_TOKENS.dark) as Record<string, string>
    const properties = {
      bg: '--go-bg', surface: '--go-surface', surface2: '--go-surface-2', border: '--go-border',
      text: '--go-text', muted: '--go-muted', accent: '--go-accent',
      success: '--go-success', warning: '--go-warning', danger: '--go-danger',
    } as const
    for (const [key, property] of Object.entries(properties)) {
      expect(style[property]).toBe(GO_THEME_TOKENS.dark[key as keyof typeof properties])
    }
    expect(style['--go-number-font']).toContain('monospace')
  })

  function Probe() {
    const tokens = useGoThemeTokens()
    return <span data-testid="probe" data-bg={tokens.bg} data-accent={tokens.accent} data-display-font={tokens.displayFont} />
  }

  it('reads the initial theme snapshot independently for each plugin context', async () => {
    const dark = testHostTheme('dark')
    const light = testHostTheme()
    render(<>
      <HostSchemeProvider source={hostSchemeOf(dark as never)}><Probe /></HostSchemeProvider>
      <HostSchemeProvider source={hostSchemeOf(light as never)}><Probe /></HostSchemeProvider>
    </>)
    const [first, second] = screen.getAllByTestId('probe')
    expect(first.getAttribute('data-bg')).toBe(GO_THEME_TOKENS.dark.bg)
    expect(second.getAttribute('data-bg')).toBe(GO_THEME_TOKENS.light.bg)
    await act(async () => light.setScheme('dark'))
    expect(second.getAttribute('data-bg')).toBe(GO_THEME_TOKENS.dark.bg)
    expect(dark.on).toHaveBeenCalledExactlyOnceWith('theme/change', expect.any(Function))
  })

  it('ignores a legacy skin preference and follows the resolved Host scheme in both directions', async () => {
    localStorage.setItem('dsh-opencode-go.theme', 'warm-sand')
    const write = vi.spyOn(Storage.prototype, 'setItem')
    const theme = testHostTheme()
    render(<HostSchemeProvider source={hostSchemeOf(theme as never)}><Probe /></HostSchemeProvider>)
    const probe = screen.getByTestId('probe')
    expect(probe.getAttribute('data-bg')).toBe(GO_THEME_TOKENS.light.bg)
    await act(async () => theme.setScheme('dark'))
    expect(probe.getAttribute('data-bg')).toBe(GO_THEME_TOKENS.dark.bg)
    expect(probe.getAttribute('data-accent')).toBe(GO_THEME_TOKENS.dark.accent)
    await act(async () => theme.setScheme('light'))
    expect(probe.getAttribute('data-bg')).toBe(GO_THEME_TOKENS.light.bg)
    expect(write).not.toHaveBeenCalled()
    write.mockRestore()
  })
})

describe('SidebarQuotaCard countdown and pluralization copy', () => {
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })

  it('avoids "resets in now" for due monthly cycle resets and singularizes "1 day" forecast copy', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.parse('2026-11-10T00:00:00Z'))
    localStorage.setItem('dsh-opencode-go.sidebar-quota-monthly-baseline', JSON.stringify({
      primary: {
        windowKey: '2026-11-10T00:00:00Z',
        firstSeenAt: Date.parse('2026-11-08T00:00:00Z'),
        firstPercent: 10,
      },
    }))
    const dueUsage: GoUsage = {
      source: 'primary',
      rolling: { status: 'ok', percent: 20, resetsAt: '2026-11-10T00:00:00Z' },
      weekly: { status: 'ok', percent: 40, resetsAt: '2026-11-15T00:00:00Z' },
      monthly: { status: 'ok', percent: 90, resetsAt: '2026-11-10T00:00:00Z' },
    }
    const store = testUsageStore(vi.fn(), async () => dueUsage)
    const { SidebarQuotaCard } = await import('../../src/client/usage/SidebarQuotaCard.tsx')
    const rootRef = { current: null }
    const iconRef = { current: null }
    render(<SidebarQuotaCard
      usageStore={store}
      quotaStyle="gauge"
      t={(k, p) => {
        let s = (en as Record<string, string>)[k] ?? k
        if (p) for (const [name, value] of Object.entries(p)) s = s.replaceAll(`{${name}}`, String(value))
        return s
      }}
      getLocale={() => 'en'}
      accounts={[{ id: 'primary', name: 'Primary', apiKeyEnv: 'OPENCODE_API_KEY' }]}
      activeRef="OPENCODE_API_KEY"
      callingRef="OPENCODE_API_KEY"
      analyticsOpen={false}
      onAnalyticsOpenChange={() => {}}
      variant="sidebar"
      iconRef={iconRef}
      rootRef={rootRef}
    />)
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(document.body.textContent).not.toContain('resets in now')
    expect(document.body.textContent).toContain('This cycle · resets now')
    expect(document.body.textContent).not.toContain('1 days')
  })
})
