import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { UsagePage } from '../../src/client/pages/UsagePage.tsx'
import { GoPage, SettingsPage } from '../../src/client/pages/Page.tsx'
import { OverviewPage } from '../../src/client/pages/OverviewPage.tsx'
import { AboutPage } from '../../src/client/pages/AboutPage.tsx'
import { pageTabStore, setPageTab } from '../../src/client/pages/nav.ts'
import { PAGE_TABS, TAB_COPY } from '../../src/client/pages/types.ts'
import { CLIENT_BUILD_INFO } from '../../src/client/build-info.ts'
import { en } from '../../src/client/i18n/index.ts'
import { GO_THEME_TOKENS } from '../../src/client/theme/tokens.ts'
import {
  createAnalyticsReport,
  accountsStateOf,
  field,
  modelsOf,
  pagePropsOf,
  pageShellOf,
  pageStateOf,
  readersOf, testUsageStore, openModelBudgetTab, openModelPreferences,
} from '../support/client.ts'

const ACCOUNT = { id: 'primary', name: 'Primary', apiKeyEnv: 'OPENCODE_API_KEY' } as const
const RESEARCH = { id: 'research', name: 'Research', apiKeyEnv: 'RESEARCH_KEY' } as const
const GO_MODEL = { id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', contextWindow: 128000, maxTokens: 8192 } as const

beforeEach(() => {
  Object.defineProperty(Element.prototype, 'scrollTo', { configurable: true, writable: true, value: vi.fn() })
})

afterEach(() => { cleanup(); vi.restoreAllMocks(); setPageTab('overview') })

describe('console page foundation', () => {
  it('keeps the client build facts in sync with package.json', () => {
    const manifest = JSON.parse(readFileSync(resolve('package.json'), 'utf8')) as {
      name: string; version: string; engines: { dsh: string }
    }
    expect(CLIENT_BUILD_INFO.packageName).toBe(manifest.name)
    expect(CLIENT_BUILD_INFO.version).toBe(manifest.version)
    expect(CLIENT_BUILD_INFO.supportedHosts).toBe(manifest.engines.dsh.replaceAll(' || ', ' / '))
  })

  it('stores the selected tab outside the mounted page', () => {
    expect(pageTabStore.getSnapshot()).toBe('overview')
    setPageTab('usage')
    expect(pageTabStore.getSnapshot()).toBe('usage')
    setPageTab('accounts')
    expect(pageTabStore.getSnapshot()).toBe('accounts')
    setPageTab('nope' as never)
    expect(pageTabStore.getSnapshot()).toBe('accounts')
    setPageTab('overview')
    expect(pageTabStore.getSnapshot()).toBe('overview')
  })

  it('shows the unavailable notice when the host does not serve analytics', () => {
    render(<UsagePage {...pagePropsOf({ readers: null })} />)
    expect(screen.getByRole('status').textContent).toContain(en.analyticsUnavailable)
  })

  it('opens the requested account in an already visible Usage tab and consumes the selection', async () => {
    const state = pageStateOf({ accounts: accountsStateOf([ACCOUNT, RESEARCH]) })
    const page = pagePropsOf({ state })
    setPageTab('usage')
    const view = render(<UsagePage {...page} />)
    const account = () => screen.getByRole<HTMLSelectElement>('combobox', { name: en.analyticsAccount }).value
    expect(account()).toBe(ACCOUNT.apiKeyEnv)
    await act(async () => { setPageTab('usage', RESEARCH.apiKeyEnv) })
    expect(account()).toBe(RESEARCH.apiKeyEnv)
    expect(page.actions.readers!.readAnalytics).toHaveBeenLastCalledWith(
      { accountRef: RESEARCH.apiKeyEnv, range: '30d', includeDays: true }, expect.any(AbortSignal),
    )
    view.unmount()
    render(<UsagePage {...page} />)
    expect(account()).toBe(ACCOUNT.apiKeyEnv)
  })

  it('mounts the shared dashboard as a page surface, not a dialog', async () => {
    const state = pageStateOf({ appliedAppearanceTheme: 'classic' })
    state.accounts = { ...state.accounts, entries: [{ id: 'primary', name: 'Primary', apiKeyEnv: 'OPENCODE_API_KEY' }] }
    const props = pagePropsOf({ state })
    const { container } = render(<UsagePage {...props} />)
    await waitFor(() => { expect(screen.getAllByText('deepseek-v4.1-flash').length).toBeGreaterThan(0) })
    expect(screen.queryByRole('dialog')).toBeNull()
    const dashboard = container.querySelector('[data-variant="page"]') as HTMLElement
    expect(dashboard).not.toBeNull()
    expect(dashboard.style.getPropertyValue('--go-bg')).toBe(GO_THEME_TOKENS.classic.light.bg)
    expect(props.actions.readers!.readAnalytics).toHaveBeenCalledWith(
      expect.objectContaining({ accountRef: 'OPENCODE_API_KEY', range: '30d' }),
      expect.any(AbortSignal),
    )
  })

  it('forwards disabled account flags to UsagePage and falls back to the active enabled account', () => {
    const state = pageStateOf({
      accounts: accountsStateOf([
        { ...ACCOUNT, enabled: false },
        { ...RESEARCH, enabled: true },
      ], { activeRef: RESEARCH.apiKeyEnv }),
    })
    render(<UsagePage {...pagePropsOf({ state })} />)
    const select = screen.getByRole<HTMLSelectElement>('combobox', { name: en.analyticsAccount })
    expect(select.value).toBe(RESEARCH.apiKeyEnv)
    expect(Array.from(select.options).map(option => option.text)).toEqual([
      `${ACCOUNT.name} (${en.poolOff})`,
      RESEARCH.name,
    ])
  })
})

describe('console page shell', () => {
  const renderShell = (overrides: Parameters<typeof pageShellOf>[0] = {}) => {
    const shell = pageShellOf(overrides)
    const view = render(<GoPage {...shell} />)
    return { shell, view }
  }

  it('renders the brand header and the seven tabs with Overview selected', () => {
    renderShell()
    expect(screen.getByRole('heading', { level: 1, name: en.pageTitle })).toBeTruthy()
    expect(screen.getByText(en.pageSubtitle)).toBeTruthy()
    expect(screen.getByTitle(en.pageStatusOn)).toBeTruthy()
    const tablist = screen.getByRole('tablist', { name: en.pageTabsLabel })
    const tabs = within(tablist).getAllByRole('tab') as HTMLButtonElement[]
    expect(tabs).toHaveLength(PAGE_TABS.length)
    expect(tabs.map(tab => tab.textContent)).toEqual(PAGE_TABS.map(tab => en[TAB_COPY[tab]]))
    expect(tabs.map(tab => tab.getAttribute('aria-selected'))).toEqual([
      'true',
      'false',
      'false',
      'false',
      'false',
      'false',
      'false',
    ])
    expect(tabs.map(tab => tab.tabIndex)).toEqual([0, -1, -1, -1, -1, -1, -1])
    const panel = screen.getByRole('tabpanel')
    expect(panel.id).toBe(tabs[0].getAttribute('aria-controls'))
    expect(panel.getAttribute('aria-labelledby')).toBe(tabs[0].id)
    expect(screen.getByRole('heading', { level: 2, name: en.poolPreview })).toBeTruthy()
  })

  it('switches the mounted page when a tab is clicked', () => {
    renderShell({ state: { models: modelsOf([GO_MODEL]), accounts: accountsStateOf([ACCOUNT]) } })
    fireEvent.click(screen.getByRole('tab', { name: en.tabAbout }))
    expect(pageTabStore.getSnapshot()).toBe('about')
    expect(screen.getByRole('tab', { name: en.tabOverview }).getAttribute('aria-selected')).toBe('false')
    const aboutTab = screen.getByRole('tab', { name: en.tabAbout })
    expect(aboutTab.getAttribute('aria-selected')).toBe('true')
    expect(aboutTab.tabIndex).toBe(0)
    expect(screen.getByRole('tabpanel').getAttribute('aria-labelledby')).toBe(aboutTab.id)
    expect(screen.getByRole('heading', { level: 2, name: en.aboutTitle })).toBeTruthy()

    fireEvent.click(screen.getByRole('tab', { name: en.tabModels }))
    expect(pageTabStore.getSnapshot()).toBe('models')
    expect(screen.getByRole('heading', { level: 3, name: GO_MODEL.name })).toBeTruthy()

    fireEvent.click(screen.getByRole('tab', { name: en.tabAccounts }))
    expect(pageTabStore.getSnapshot()).toBe('accounts')
    expect(screen.getByText(en.accountsPageHint)).toBeTruthy()

    fireEvent.click(screen.getByRole('tab', { name: en.tabAppearance }))
    expect(pageTabStore.getSnapshot()).toBe('appearance')
    expect(screen.getByText(en.appearanceThemeLabel)).toBeTruthy()
    expect(screen.queryByText(en.groupConnection)).toBeNull()

    fireEvent.click(screen.getByRole('tab', { name: en.tabAdvanced }))
    expect(pageTabStore.getSnapshot()).toBe('advanced')
    expect(screen.getByText(en.groupConnection)).toBeTruthy()

    fireEvent.click(screen.getByRole('tab', { name: en.tabUsage }))
    expect(pageTabStore.getSnapshot()).toBe('usage')
    expect(screen.getByRole('heading', { level: 2, name: en.analyticsTitle })).toBeTruthy()

    fireEvent.click(screen.getByRole('tab', { name: en.tabOverview }))
    expect(screen.getByRole('heading', { level: 2, name: en.poolPreview })).toBeTruthy()
    expect(screen.getByRole('tabpanel').getAttribute('aria-labelledby')).toBe(
      screen.getByRole('tab', { name: en.tabOverview }).id,
    )
  })

  it('links the pool summary to per-account switches without changing account order', () => {
    const toggle = vi.fn(async () => true)
    renderShell({ actions: { setAccountEnabled: toggle },
      state: { accounts: accountsStateOf([ACCOUNT, RESEARCH], {
        pool: { accounts: [ACCOUNT, RESEARCH].map(account => ({ ref: account.apiKeyEnv, state: 'configured' })),
          configuredCount: 2, eligibleRefs: [ACCOUNT.apiKeyEnv, RESEARCH.apiKeyEnv], ready: true },
      }) } })
    expect(screen.getByText(en.poolHint)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.overviewManageAccounts }))
    expect(pageTabStore.getSnapshot()).toBe('accounts')
    fireEvent.click(screen.getByRole('checkbox', { name: /Enable account Research/ }))
    expect(toggle).toHaveBeenCalledExactlyOnceWith(RESEARCH.apiKeyEnv, false)
  })

  it('moves the selection with the arrow/Home/End keys and focuses the new tab', () => {
    renderShell()
    const overview = screen.getByRole('tab', { name: en.tabOverview })
    overview.focus()
    fireEvent.keyDown(overview, { key: 'ArrowRight' })
    expect(pageTabStore.getSnapshot()).toBe('usage')
    const usage = screen.getByRole('tab', { name: en.tabUsage })
    expect(usage.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(usage)
    fireEvent.keyDown(screen.getByRole('tab', { name: en.tabAccounts }), { key: 'End' })
    expect(pageTabStore.getSnapshot()).toBe('about')
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: en.tabAbout }))
    fireEvent.keyDown(screen.getByRole('tab', { name: en.tabOverview }), { key: 'ArrowLeft' })
    expect(pageTabStore.getSnapshot()).toBe('about')
    fireEvent.keyDown(screen.getByRole('tab', { name: en.tabAbout }), { key: 'Home' })
    expect(pageTabStore.getSnapshot()).toBe('overview')
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: en.tabOverview }))
    fireEvent.keyDown(screen.getByRole('tab', { name: en.tabOverview }), { key: 'PageDown' })
    expect(pageTabStore.getSnapshot()).toBe('overview')
  })

  it('restores the tab the host asked to open', () => {
    setPageTab('models')
    renderShell({ state: { models: modelsOf([GO_MODEL]) } })
    const modelsTab = screen.getByRole('tab', { name: en.tabModels })
    expect(modelsTab.getAttribute('aria-selected')).toBe('true')
    expect(modelsTab.tabIndex).toBe(0)
    const pagePanel = screen.getAllByRole('tabpanel').find(node => node.getAttribute('aria-labelledby') === modelsTab.id)
    expect(pagePanel).toBeTruthy()
    expect(screen.getByRole('heading', { level: 3, name: GO_MODEL.name })).toBeTruthy()
  })

  it('shows the loading notice and keeps the tab strip unmounted', () => {
    renderShell({ state: { status: 'loading' } })
    expect(screen.getByRole('status').textContent).toBe(en.pageLoading)
    expect(screen.queryByRole('tablist')).toBeNull()
    expect(screen.queryByRole('tabpanel')).toBeNull()
    expect(screen.getByRole('heading', { level: 1, name: en.pageTitle })).toBeTruthy()
  })

  it('shows the unavailable notice on a host without the page', () => {
    renderShell({ state: { status: 'unavailable' } })
    expect(screen.getByText(en.pageUnavailable)).toBeTruthy()
    expect(screen.queryByRole('tablist')).toBeNull()
    expect(screen.queryByRole('tabpanel')).toBeNull()
  })

  it('runs Save and Discard from the staged-changes bar', () => {
    const { shell } = renderShell({ state: { dirty: true } })
    const save = screen.getByRole('button', { name: en.save }) as HTMLButtonElement
    const discard = screen.getByRole('button', { name: en.discard }) as HTMLButtonElement
    expect(save.disabled).toBe(false)
    expect(discard.disabled).toBe(false)
    fireEvent.click(save)
    fireEvent.click(discard)
    expect(shell.save).toHaveBeenCalledTimes(1)
    expect(shell.discard).toHaveBeenCalledTimes(1)
  })

  it('refuses to save an invalid draft and labels an in-flight save', () => {
    const invalid = renderShell({ state: { dirty: true, invalid: true } })
    const save = screen.getByRole('button', { name: en.save }) as HTMLButtonElement
    expect(save.disabled).toBe(true)
    expect((screen.getByRole('button', { name: en.discard }) as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(save)
    expect(invalid.shell.save).not.toHaveBeenCalled()
    invalid.view.unmount()
    renderShell({ state: { dirty: true, saving: true } })
    expect((screen.getByRole('button', { name: en.saving }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: en.discard }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('shows the read-only and failed-save notes without enabling Save', () => {
    renderShell({ state: { dirty: true, writable: false, failed: true } })
    expect(screen.getByRole('alert').textContent).toBe(en.savedFailed)
    expect(screen.getByText(en.readOnly)).toBeTruthy()
    expect((screen.getByRole('button', { name: en.save }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: en.discard }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('shows the failed-save note even with a clean draft', () => {
    const { shell } = renderShell({ state: { failed: true } })
    expect(screen.getByText(en.savedFailed)).toBeTruthy()
    expect((screen.getByRole('button', { name: en.save }) as HTMLButtonElement).disabled).toBe(true)
    expect(shell.save).not.toHaveBeenCalled()
  })

  it('keeps the save bar to the staged advanced draft', () => {
    const { shell } = renderShell()
    expect(screen.queryByRole('button', { name: en.save })).toBeNull()
    act(() => {
      shell.store.set(pageStateOf({
        usageDisplay: field('off'),
        appearanceTheme: field('classic'),
        modelVisibility: { [GO_MODEL.id]: false },
      }))
    })
    expect(screen.queryByRole('button', { name: en.save })).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: en.tabAppearance }))
    expect(screen.queryByText(en.advancedSaveHint)).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: en.tabAdvanced }))
    expect(screen.getByText(en.advancedSaveHint)).toBeTruthy()
    expect(screen.queryByRole('button', { name: en.save })).toBeNull()
    act(() => { shell.store.set(pageStateOf({ dirty: true })) })
    expect(screen.getByRole('button', { name: en.save })).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: en.tabOverview }))
    expect(screen.getByRole('button', { name: en.save })).toBeTruthy()
    act(() => { shell.store.set(pageStateOf()) })
    expect(screen.queryByRole('button', { name: en.save })).toBeNull()
  })

  it('does not offer the sidebar-entry opt-in from the console page', () => {
    renderShell()
    expect(screen.queryByText(en.sidebarEntryLabel)).toBeNull()
    expect(screen.queryByRole('switch', { name: en.sidebarEntryLabel })).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: en.tabAppearance }))
    expect(screen.getByText(en.appearanceGroupWorkspace)).toBeTruthy()
    expect(screen.getByText(en.appearanceGroupPicker)).toBeTruthy()
    expect(screen.queryByRole('switch', { name: en.sidebarEntryLabel })).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: en.tabAbout }))
    expect(screen.queryByRole('switch', { name: en.sidebarEntryLabel })).toBeNull()
    expect(screen.getByText(en.aboutEntryHidden)).toBeTruthy()
  })

  it('keeps appearance write errors out of the models page', () => {
    const shell = pageShellOf({ state: { models: modelsOf([GO_MODEL]), accounts: accountsStateOf([ACCOUNT]) } })
    render(<GoPage {...shell} />)
    fireEvent.click(screen.getByRole('tab', { name: en.tabAppearance }))
    act(() => { shell.store.set(pageStateOf({ writeFailed: 'appearanceTheme' })) })
    expect(screen.getByRole('alert').textContent).toBe(en.immediateWriteFailed)
    fireEvent.click(screen.getByRole('tab', { name: en.tabModels }))
    expect(screen.queryByText(en.immediateWriteFailed)).toBeNull()
  })

  it('renders nothing when one required inject seat is missing', () => {
    const required = [
      'useOpencodeGo', 't', 'edit', 'resetField', 'save', 'discard',
      'loadModels', 'setEnabled', 'setSidebarEntry', 'setAutoEnableNewModels', 'setModelEnabled',
      'setModelDefaultEffort', 'setModelContextWindow', 'loadAccounts', 'addAccount',
      'renameAccount', 'removeAccount', 'setAccountEnabled', 'refreshPool',
      'replaceAccountKey',
    ]
    const shell = pageShellOf()
    for (const seat of required) {
      const partial: Record<string, unknown> = { ...shell }
      delete partial[seat]
      const view = render(<GoPage {...(partial as never)} />)
      expect(view.container.innerHTML, 'missing ' + seat).toBe('')
      view.unmount()
    }
  })

  it('paints the theme tokens and names the disabled service', () => {
    const { view } = renderShell({ state: { enabled: false, appliedAppearanceTheme: 'classic' } })
    const root = view.container.querySelector('[data-opencode-go-page]') as HTMLElement
    expect(root).not.toBeNull()
    expect(root.style.getPropertyValue('--go-bg')).toBe(GO_THEME_TOKENS.classic.light.bg)
    expect(screen.getByTitle(en.pageStatusOff)).toBeTruthy()
  })

  it('contains a crashing tab and returns to Overview on retry', () => {
    const shell = pageShellOf({ state: { accounts: undefined as never }, actions: { loadAccounts: vi.fn() } })
    const expected = (event: ErrorEvent) => {
      if (event.error instanceof TypeError && event.error.message.includes('activeRef')) event.preventDefault()
    }
    const original = console.error
    const errors = vi.spyOn(console, 'error').mockImplementation((...args) => {
      if (!String(args[0]).includes('The above error occurred in the <OverviewPage>')) original(...args)
    })
    window.addEventListener('error', expected)
    try { render(<GoPage {...shell} />) } finally {
      window.removeEventListener('error', expected)
      errors.mockRestore()
    }
    expect(screen.getByRole('alert').textContent).toContain(en.pageCrashTitle)
    act(() => { shell.store.set(pageStateOf()) })
    fireEvent.click(screen.getByRole('button', { name: en.pageRetry }))
    expect(pageTabStore.getSnapshot()).toBe('overview')
    expect(screen.queryByText(en.pageCrashTitle)).toBeNull()
    expect(screen.getByRole('heading', { level: 2, name: en.poolPreview })).toBeTruthy()
  })
})

describe('console sub-pages', () => {
  it('shows today UTC KPIs and the three quota windows from the readers', async () => {
    const todayCounts = {
      requests: '22', inputTokens: '1000', outputTokens: '500', cacheReadTokens: '3000',
      cacheWrite5mTokens: '0', cacheWrite1hTokens: '0', cacheWriteTokens: '0',
      tokens: '4500', costMicroCents: '3845705',
    }
    const props = pagePropsOf({
      state: { accounts: accountsStateOf([ACCOUNT]) },
      readers: {
        readAnalytics: vi.fn(async query => createAnalyticsReport(query, {
          generatedAt: Date.UTC(2026, 10, 18, 2, 0),
          totals: todayCounts,
        })),
      },
    })
    render(<OverviewPage {...props} />)
    await waitFor(() => { expect(screen.getByTitle('22')).toBeTruthy() })
    expect(screen.getByTitle('22').textContent).toBe('22')
    expect(screen.getByTitle('4,500').textContent).toBe('4.5K')
    expect(screen.getByText('75.0')).toBeTruthy()
    expect(screen.getByText('$0.0385')).toBeTruthy()
    expect(screen.getByText('Nov 18 UTC')).toBeTruthy()
    expect(screen.getByText('Input 1K · Output 500')).toBeTruthy()
    expect(screen.getByText('3K cached tokens')).toBeTruthy()
    expect(props.actions.readers!.readAnalytics).toHaveBeenCalledWith(
      { accountRef: 'OPENCODE_API_KEY', range: 'today' },
      expect.any(AbortSignal),
    )
    await waitFor(() => {
      expect(screen.getByRole('progressbar', { name: en.usage_rolling + ' 0%' })).toBeTruthy()
    })
    expect(screen.getByRole('progressbar', { name: en.usage_rolling + ' 0%' }).getAttribute('aria-valuenow')).toBe('0')
    expect(screen.getByRole('progressbar', { name: en.usage_weekly + ' 18%' }).getAttribute('aria-valuenow')).toBe('18')
    expect(screen.getByRole('progressbar', { name: en.usage_monthly + ' 21%' }).getAttribute('aria-valuenow')).toBe('21')
    expect(screen.queryByText(en.pageStatusOn)).toBeNull()
  })

  it('shows zero KPIs when UTC today has no usage yet', async () => {
    const props = pagePropsOf({
      state: { accounts: accountsStateOf([ACCOUNT]) },
      readers: { readAnalytics: async query => createAnalyticsReport(query, {
        totals: {
          requests: '0', inputTokens: '0', outputTokens: '0', cacheReadTokens: '0',
          cacheWrite5mTokens: '0', cacheWrite1hTokens: '0', cacheWriteTokens: '0',
          tokens: '0', costMicroCents: '0',
        },
        byModel: [],
      }) },
    })
    render(<OverviewPage {...props} />)
    await waitFor(() => { expect(screen.getAllByTitle('0')).toHaveLength(2) })
    expect(screen.getByText('0.0')).toBeTruthy()
    expect(screen.getByText('$0.0000')).toBeTruthy()
    expect(screen.getByText('Nov 6 UTC')).toBeTruthy()
    expect(screen.getByText('Input 0 · Output 0')).toBeTruthy()
    expect(screen.queryByTitle('12')).toBeNull()
    expect(screen.queryByText('$1.23')).toBeNull()
  })

  it('routes the overview actions into the sibling tabs without redundant quick-link cards', () => {
    const go = vi.fn()
    render(<OverviewPage {...pagePropsOf({ state: { accounts: accountsStateOf([ACCOUNT]) }, go })} />)
    expect(screen.queryByRole('region', { name: 'Quick links' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en.overviewManageAccounts }))
    fireEvent.click(screen.getByRole('button', { name: en.overviewOpenUsage }))
    fireEvent.click(screen.getByRole('button', { name: en.overviewOpenModels }))
    fireEvent.click(screen.getByRole('button', { name: en.overviewOpenAppearance }))
    expect(go.mock.calls.map(call => call[0])).toEqual(['accounts', 'usage', 'models', 'appearance'])
  })

  it('supports local account previews and 0-account onboarding', async () => {
    const go = vi.fn()
    const multiProps = pagePropsOf({
      state: { accounts: accountsStateOf([ACCOUNT, { ...RESEARCH, enabled: false }]) },
      go,
    })
    const { unmount } = render(<OverviewPage {...multiProps} />)
    const switcher = screen.getByLabelText<HTMLSelectElement>(en.poolPreview)
    expect(switcher.options[1]?.textContent).toBe(`${RESEARCH.name} (${en.poolOff})`)
    fireEvent.change(switcher, { target: { value: RESEARCH.apiKeyEnv } })
    expect(switcher.value).toBe(RESEARCH.apiKeyEnv)
    expect(multiProps.actions.setAccountEnabled).not.toHaveBeenCalled()
    expect(screen.getByText(en.poolOff)).toBeTruthy()
    unmount()

    const enabledMultiProps = pagePropsOf({
      state: { accounts: accountsStateOf([ACCOUNT, RESEARCH]) },
      go,
    })
    const enabledView = render(<OverviewPage {...enabledMultiProps} />)
    const enabledSwitcher = screen.getByLabelText<HTMLSelectElement>(en.poolPreview)
    fireEvent.change(enabledSwitcher, { target: { value: RESEARCH.apiKeyEnv } })
    expect(enabledSwitcher.value).toBe(RESEARCH.apiKeyEnv)
    await waitFor(() => expect(enabledMultiProps.actions.readers!.readAnalytics).toHaveBeenLastCalledWith(
      { accountRef: RESEARCH.apiKeyEnv, range: 'today' }, expect.any(AbortSignal),
    ))

    enabledView.unmount()

    render(<OverviewPage {...pagePropsOf({ state: { accounts: accountsStateOf([]) }, go })} />)
    expect(screen.getByText(en.overviewOnboardTitle)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.overviewOnboardCta }))
    expect(go).toHaveBeenCalledWith('accounts')
  })

  it('renders 3 appearance groups, live pill sandbox and causal inactive styling when usageDisplay is off', () => {
    const props = pagePropsOf({
      state: { usageDisplay: field('off'), usagePillStyle: field('concentric') },
    })
    const { container } = render(<SettingsPage tab="appearance" {...props} />)
    expect(screen.getByText(en.appearanceGroupTheme)).toBeTruthy()
    expect(screen.getByText(en.appearanceGroupComposer)).toBeTruthy()
    expect(screen.getByText(en.appearanceGroupWorkspace)).toBeTruthy()
    expect(container.querySelector('[data-appearance-sandbox]')).not.toBeNull()
    expect(screen.getByText(en.usageDisplayOffNote)).toBeTruthy()
    expect(container.querySelector('[data-inactive="true"]')).not.toBeNull()
  })

  it('wires the provider switch', () => {
    const props = pagePropsOf({ state: { accounts: accountsStateOf([ACCOUNT]) } })
    render(<OverviewPage {...props} />)
    expect(props.actions.loadAccounts).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('switch', { name: en.enabledLabel }))
    expect(props.actions.setEnabled).toHaveBeenCalledWith(false)
  })

  it('degrades the overview when the host has no history readers', () => {
    render(<OverviewPage {...pagePropsOf({ state: { accounts: accountsStateOf([ACCOUNT]) }, readers: null })} />)
    expect(screen.getAllByText(en.usageUnavailable).length).toBeGreaterThan(0)
    expect(screen.getAllByText(en.overviewNoReport).length).toBeGreaterThan(0)
    expect(screen.queryByRole('progressbar')).toBeNull()
  })

  it('renders the account rows with the page surface permanently open', () => {
    const props = pagePropsOf({
      state: { accounts: accountsStateOf([{ ...ACCOUNT, configured: true }, { ...RESEARCH, configured: false }]) },
    })
    render(<SettingsPage tab="accounts" {...props} />)
    expect(screen.getByText(en.poolTitle)).toBeTruthy()
    expect(screen.queryByRole('button', { name: new RegExp('^' + en.poolTitle) })).toBeNull()
    expect(screen.getByText('Primary')).toBeTruthy()
    expect(screen.getByText('Research')).toBeTruthy()
    expect(screen.getByText(en.accountsPageHint)).toBeTruthy()
    expect(props.actions.loadAccounts).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: en.accountsRefresh }))
    expect(props.actions.loadAccounts).toHaveBeenCalledTimes(2)
  })

  it('opens the card editor from the page add action and submits it', async () => {
    const props = pagePropsOf({ state: { accounts: accountsStateOf([ACCOUNT]) } })
    render(<SettingsPage tab="accounts" {...props} />)
    fireEvent.click(screen.getByRole('button', { name: en.accountAdd }))
    expect(screen.getByLabelText(en.accountName)).toBeTruthy()
    fireEvent.change(screen.getByLabelText(en.accountName), { target: { value: 'Backup' } })
    fireEvent.change(screen.getByLabelText(en.keyLabel), { target: { value: 'sk-fixture' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.accountConfirm })) })
    expect(props.actions.addAccount).toHaveBeenCalledWith('Backup', 'sk-fixture')
    expect(screen.queryByLabelText(en.accountName)).toBeNull()
  })

  it('renders the models card and its visibility switch without a trailing catalog note', () => {
    const props = pagePropsOf({ state: { models: modelsOf([GO_MODEL]) } })
    render(<SettingsPage tab="models" {...props} />)
    expect(screen.getAllByText(GO_MODEL.name)).toHaveLength(2)
    openModelBudgetTab()
    expect(screen.getByRole('textbox', { name: en.modelBudgetContextLabel })).toBeTruthy()
    expect(screen.queryByText('The gateway supplies model details and limits. Visibility is saved in your settings.')).toBeNull()
    expect(screen.getByText(en.visibilityHint)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.modelsRefresh }))
    expect(props.actions.loadModels).toHaveBeenCalledTimes(1)
    openModelPreferences()
    fireEvent.click(screen.getByRole('switch', { name: en.autoEnableNewModels }))
    expect(props.actions.setAutoEnableNewModels).toHaveBeenCalledWith(false)
    const visible = en.modelVisibleLabel.replace('{name}', GO_MODEL.name)
    fireEvent.click(screen.getByRole('switch', { name: visible }))
    expect(props.actions.setModelEnabled).toHaveBeenCalledWith(GO_MODEL.id, false)
    fireEvent.click(screen.getByRole('button', { name: en.modelsBatchMenuLabel }))
    fireEvent.click(screen.getByRole('button', { name: en.modelsDisableAll }))
    expect(props.actions.setModelEnabled).toHaveBeenCalledWith([GO_MODEL.id], false)
  })

  it('renders a large model catalog and resets detail and list scroll positions appropriately', () => {
    const catalog = Array.from({ length: 35 }, (_, index) => ({
      id: `model-${index + 1}`,
      name: `Model ${index + 1}`,
      contextWindow: 128_000,
      maxTokens: 16_384,
    }))
    const props = pagePropsOf({ state: { models: modelsOf(catalog) } })
    render(<SettingsPage tab="models" {...props} />)
    const list = screen.getByRole('group', { name: en.modelsLabel })
    expect(within(list).getAllByRole('switch')).toHaveLength(35)
    const details = screen.getByRole('region', { name: en.modelDetails })
    const detailScroll = details.querySelector<HTMLElement>('[data-model-detail-scroll]')!
    detailScroll.scrollTop = 180
    expect(detailScroll.scrollTop).toBe(180)
    fireEvent.click(within(list).getByRole('button', { name: 'Model 25' }))
    expect(within(details).getByRole('heading', { level: 3, name: 'Model 25' })).toBeTruthy()
    expect(detailScroll.scrollTop).toBe(0)

    list.scrollTop = 240
    expect(list.scrollTop).toBe(240)
    fireEvent.change(screen.getByLabelText(en.limitsFilterLabel), { target: { value: 'Model 3' } })
    expect(list.scrollTop).toBe(0)
  })

  it('renders only the appearance controls with their live actions', () => {
    const props = pagePropsOf({
      state: {
        appearanceTheme: field('native', { overridden: true }),
      },
    })
    render(<SettingsPage tab="appearance" {...props} />)
    expect(screen.getByText(en.appearanceThemeLabel)).toBeTruthy()
    expect(screen.getByText(en.appearanceTheme_native)).toBeTruthy()
    expect(screen.getByText(en.showSidebarQuotaLabel)).toBeTruthy()
    expect(screen.getByText(en.showComposerUsageLabel)).toBeTruthy()
    expect(screen.queryByText(en.sidebarQuotaStyleLabel)).toBeNull()
    expect(screen.getByText(en.usagePillStyleLabel)).toBeTruthy()
    expect(screen.getByText(en.usagePillBorderLabel)).toBeTruthy()
    expect(screen.getByText(en.usageDisplayLabel)).toBeTruthy()
    expect(screen.queryByText(en.groupConnection)).toBeNull()
    expect(screen.queryByLabelText(en.baseURLLabel)).toBeNull()
    expect(screen.queryByText(en.advancedSaveHint)).toBeNull()
    fireEvent.click(screen.getByRole('radio', { name: en.appearanceTheme_classic }))
    expect(props.actions.edit).toHaveBeenCalledWith('appearanceTheme', 'classic')
    const usageModes = screen.getByRole('radiogroup', { name: en.usageDisplayLabel })
    fireEvent.click(within(usageModes).getByRole('radio', { name: en.usageDisplay_off }))
    expect(props.actions.edit).toHaveBeenCalledWith('usageDisplay', 'off')
    const styleGroup = screen.getByRole('radiogroup', { name: en.usagePillStyleLabel })
    expect(within(styleGroup).getAllByRole('radio')).toHaveLength(5)
    for (const style of ['concentric', 'fill', 'bars', 'rings'] as const) {
      fireEvent.click(within(styleGroup).getByRole('radio', { name: en[`usagePillStyle_${style}`] }))
      expect(props.actions.edit).toHaveBeenLastCalledWith('usagePillStyle', style)
    }
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${en.sidebarQuotaStyleExpand}`) }))
    expect(screen.getByText(en.sidebarQuotaStyleLabel)).toBeTruthy()
    const quotaStyleGroup = screen.getByRole('radiogroup', { name: en.sidebarQuotaStyleLabel })
    expect(within(quotaStyleGroup).getAllByRole('radio')).toHaveLength(3)
    fireEvent.click(within(quotaStyleGroup).getByRole('radio', { name: en.sidebarQuotaStyle_gauge }))
    expect(props.actions.edit).toHaveBeenLastCalledWith('sidebarQuotaStyle', 'gauge')
    fireEvent.click(screen.getByRole('button', { name: en.sidebarQuotaStyleCollapse }))
    expect(screen.queryByText(en.sidebarQuotaStyleLabel)).toBeNull()
    fireEvent.click(screen.getByRole('switch', { name: en.showComposerUsageLabel }))
    expect(props.actions.edit).toHaveBeenLastCalledWith('showComposerUsage', 'false')
    fireEvent.click(screen.getByRole('switch', { name: en.usagePillBorderLabel }))
    expect(props.actions.edit).toHaveBeenLastCalledWith('usagePillBorder', 'false')
    fireEvent.click(screen.getByRole('button', { name: en.usageAppearanceReset }))
    expect(props.actions.resetField).toHaveBeenCalledWith('appearanceTheme')
    expect(screen.queryByRole('button', { name: en.save })).toBeNull()
    expect(screen.queryByRole('button', { name: en.discard })).toBeNull()
  })

  it('renders the advanced settings controls on their dedicated sub-page', () => {
    const props = pagePropsOf({
      state: {
        baseURL: field('https://opencode.ai/zen/go/v1', { overridden: true }),
      },
    })
    render(<SettingsPage tab="advanced" {...props} />)
    expect(screen.getByText(en.advancedSaveHint)).toBeTruthy()
    expect(screen.getByText(en.groupConnection)).toBeTruthy()
    expect(screen.getByText(en.groupCacheTimeouts)).toBeTruthy()
    expect(screen.getByText(en.groupRetryPolicy)).toBeTruthy()
    expect(screen.queryByText('Image handling')).toBeNull()
    expect(screen.queryByText(en.appearanceThemeLabel)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en.advancedResetAll }))
    expect(props.actions.resetField).toHaveBeenCalledWith('baseURL')
    expect(screen.queryByRole('button', { name: en.save })).toBeNull()
    expect(screen.queryByRole('button', { name: en.discard })).toBeNull()
  })

  it('locks the appearance and advanced page fields when the settings document is read-only', () => {
    render(<>
      <SettingsPage tab="appearance" {...pagePropsOf({ state: { writable: false } })} />
      <SettingsPage tab="advanced" {...pagePropsOf({ state: { writable: false } })} />
    </>)
    expect((screen.getByRole('radio', { name: en.appearanceTheme_native }) as HTMLInputElement).disabled).toBe(true)
    expect((screen.getByRole('switch', { name: en.usagePillBorderLabel }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByLabelText(en.baseURLLabel) as HTMLInputElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: en.usageAppearanceReset }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: en.advancedResetAll }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByText(en.readOnly)).toBeNull()
  })

  it('renders the build facts, project links and diagnostics', () => {
    const props = pagePropsOf({
      state: { accounts: accountsStateOf([ACCOUNT, RESEARCH]), sidebarEntry: true },
    })
    render(<AboutPage {...props} />)
    expect(screen.getByRole('heading', { level: 2, name: en.aboutTitle })).toBeTruthy()
    expect(screen.getAllByText('v' + CLIENT_BUILD_INFO.version)).toHaveLength(1)
    expect(screen.getByText(CLIENT_BUILD_INFO.packageName)).toBeTruthy()
    expect(screen.getByText(CLIENT_BUILD_INFO.supportedHosts)).toBeTruthy()
    expect(screen.getByText(en.aboutEntryValue)).toBeTruthy()
    expect(screen.getByText(CLIENT_BUILD_INFO.build)).toBeTruthy()
    expect(screen.getByRole('link', { name: en.aboutRepo }).getAttribute('href'))
      .toBe('https://github.com/Duskriver/dsh-opencode-go')
    expect(screen.getByRole('link', { name: en.aboutDocs }).getAttribute('href'))
      .toBe('https://github.com/Duskriver/dsh-opencode-go/blob/main/README.md')
    expect(screen.getByRole('link', { name: en.aboutReleases }).getAttribute('href'))
      .toBe('https://github.com/Duskriver/dsh-opencode-go/releases')
    expect(screen.getByText(en.pageStatusOn)).toBeTruthy()
    expect(screen.getAllByText(en.aboutOk)).toHaveLength(1)
    expect(screen.getByText(en.aboutNa)).toBeTruthy()
    const countRow = screen.getByText(en.accountsTitle).closest('div') as HTMLElement
    expect(within(countRow).getByText('2')).toBeTruthy()
  })

  it('opens the Chinese README for Chinese locales', () => {
    render(<AboutPage {...pagePropsOf()} locale="zh-CN" />)
    expect(screen.getByRole('link', { name: en.aboutDocs }).getAttribute('href'))
      .toBe('https://github.com/Duskriver/dsh-opencode-go/blob/main/README.zh-CN.md')
  })

  it('reports unavailable diagnostics on a bare host', () => {
    render(<AboutPage {...pagePropsOf({ state: { enabled: false }, readers: null })} />)
    expect(screen.getByText(en.aboutEntryHidden)).toBeTruthy()
    expect(screen.getByText(en.pageStatusOff)).toBeTruthy()
    expect(screen.getAllByText(en.aboutOff)).toHaveLength(1)
    expect(screen.getByText(en.aboutNa)).toBeTruthy()
    expect(screen.queryByText(en.pageStatusOn)).toBeNull()
  })

  it('auto-loads the model catalog when the models page opens while models are idle', () => {
    const props = pagePropsOf({ state: { models: { status: 'idle' } } })
    render(<SettingsPage tab="models" {...props} />)
    expect(props.actions.loadModels).toHaveBeenCalledTimes(1)
  })

  it('updates quota progress bars when Refresh quota is clicked on OverviewPage', async () => {
    const readUsage = vi.fn()
      .mockResolvedValueOnce({
        rolling: { percent: 12, status: 'ok', resetsAt: '2026-11-13T08:00:00Z' },
        weekly: { percent: 34, status: 'ok', resetsAt: '2026-11-16T00:00:00Z' },
        monthly: { percent: 56, status: 'ok', resetsAt: '2026-12-01T00:00:00Z' },
      })
      .mockResolvedValueOnce({
        rolling: { percent: 45, status: 'ok', resetsAt: '2026-11-13T08:00:00Z' },
        weekly: { percent: 60, status: 'ok', resetsAt: '2026-11-16T00:00:00Z' },
        monthly: { percent: 72, status: 'ok', resetsAt: '2026-12-01T00:00:00Z' },
      })
    const props = pagePropsOf({
      state: { accounts: accountsStateOf([ACCOUNT]) },
      readers: { usageStore: testUsageStore(vi.fn(), readUsage) },
    })
    render(<OverviewPage {...props} />)
    await waitFor(() => {
      expect(screen.getByRole('progressbar', { name: en.usage_rolling + ' 12%' })).toBeTruthy()
    })
    fireEvent.click(screen.getByRole('button', { name: en.usageRefresh }))
    expect(props.actions.loadAccounts).toHaveBeenCalledTimes(2)
    await waitFor(() => {
      expect(screen.getByRole('progressbar', { name: en.usage_rolling + ' 45%' })).toBeTruthy()
    })
    expect(readUsage).toHaveBeenLastCalledWith(ACCOUNT.apiKeyEnv)
    expect(readUsage).toHaveBeenCalledTimes(2)
  })

  it('copies a credential-free Markdown diagnostics summary from AboutPage and preserves base rowValue styles on mono cells', async () => {
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const props = pagePropsOf({
      state: {
        accounts: accountsStateOf([{ ...ACCOUNT, configured: true }]),
        baseURL: field('https://opencode.ai/inference/go/v1'),
        proxyURL: field('socks5://user:secret@127.0.0.1:7890'),
        sidebarEntry: true,
      },
    })
    const { container } = render(<AboutPage {...props} />)
    const dds = Array.from(container.querySelectorAll('dd'))
    expect(dds.some(dd => dd.className.split(/\s+/).length >= 2)).toBe(true)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: en.aboutCopyDiagnostics }))
    })
    expect(writeText).toHaveBeenCalledTimes(1)
    const copied = String(writeText.mock.calls[0]?.[0] ?? '')
    expect(copied).toContain('### dsh-opencode-go diagnostics')
    expect(copied).toContain('proxy=socks5://<redacted>')
    expect(copied).not.toContain('secret')
    expect(copied).not.toContain('7890')
    expect(screen.getByRole('button', { name: en.aboutCopiedDiagnostics })).toBeTruthy()
  })

  it('mounts the usage dashboard inside the shell tab', async () => {
    const readers = readersOf()
    const shell = pageShellOf({ state: { accounts: accountsStateOf([ACCOUNT]) }, readers })
    render(<GoPage {...shell} />)
    fireEvent.click(screen.getByRole('tab', { name: en.tabUsage }))
    expect(screen.getByRole('heading', { level: 2, name: en.analyticsTitle })).toBeTruthy()
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
    await waitFor(() => {
      expect(readers.readAnalytics).toHaveBeenCalledWith(
        expect.objectContaining({ accountRef: 'OPENCODE_API_KEY', range: '30d' }),
        expect.any(AbortSignal),
      )
    })
    expect(document.querySelector('[data-variant="page"]')).not.toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('tracks reactive analyticsReady in AboutPage UI and copied diagnostics', async () => {
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const analyticsReady = createSnapshotStore(false)
    const props = pagePropsOf({
      state: { accounts: accountsStateOf([ACCOUNT]) },
      readers: { analyticsReady },
    })
    render(<AboutPage {...props} />)
    expect(screen.getAllByText(en.aboutOff)).toHaveLength(1)
    expect(screen.queryByText(en.aboutOk)).toBeNull()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: en.aboutCopyDiagnostics }))
    })
    expect(String(writeText.mock.calls[0]?.[0] ?? '')).toContain('Console history: unavailable')

    await act(async () => { analyticsReady.set(true) })
    expect(screen.getAllByText(en.aboutOk)).toHaveLength(1)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: en.aboutCopiedDiagnostics }))
    })
    expect(String(writeText.mock.calls[1]?.[0] ?? '')).toContain('Console history: available')
  })

  it('auto-loads the model catalog when OverviewPage opens while models are idle', () => {
    const props = pagePropsOf({ state: { models: { status: 'idle' } } })
    render(<OverviewPage {...props} />)
    expect(props.actions.loadModels).toHaveBeenCalledTimes(1)
  })

  it('distinguishes credential read failure from loading on OverviewPage', () => {
    render(<OverviewPage {...pagePropsOf({
      state: { accounts: accountsStateOf([ACCOUNT], { failure: 'read' }) },
    })} />)
    expect(screen.queryByText(new RegExp(en.usageLoading))).toBeNull()
    expect(screen.getByText(new RegExp(en.accountsStatusUnknown))).toBeTruthy()
    expect(screen.getByText(en.usageUnavailable)).toBeTruthy()
  })

  it('suppresses misleading overviewNoReport when there are no accounts, the account is disabled, or service is disabled', () => {
    const { unmount } = render(<OverviewPage {...pagePropsOf({ state: { accounts: accountsStateOf([]) } })} />)
    expect(screen.queryByText(en.overviewNoReport)).toBeNull()
    unmount()

    const { unmount: unmountDisabled } = render(<OverviewPage {...pagePropsOf({
      state: { accounts: accountsStateOf([{ ...ACCOUNT, enabled: false }]) },
    })} />)
    expect(screen.queryByText(en.overviewNoReport)).toBeNull()
    unmountDisabled()

    const { unmount: unmountOff } = render(<OverviewPage {...pagePropsOf({
      state: { enabled: false, accounts: accountsStateOf([ACCOUNT]) },
    })} />)
    expect(screen.queryByText(en.overviewNoReport)).toBeNull()
    unmountOff()

    render(<OverviewPage {...pagePropsOf({
      state: { accounts: accountsStateOf([ACCOUNT]) },
      readers: { analyticsReady: createSnapshotStore(false) },
    })} />)
    expect(screen.queryByText(en.overviewNoReport)).toBeNull()
    expect(screen.getByText(en.analyticsUnavailable)).toBeTruthy()
  })
})
