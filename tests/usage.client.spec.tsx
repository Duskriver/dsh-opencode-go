// @vitest-environment jsdom
import { describe, afterEach, beforeEach, expect, it, vi } from 'vitest'
import css from '../src/client/UsagePill.module.css'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { flushSync } from 'react-dom'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ModelDirectoryState } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type { GoUsage, AnalyticsQuery, GoSessionAccount, OpencodeGoTheme } from '../src/contracts.ts'
import { UsagePill, SidebarQuota, SidebarQuotaOverlay } from '../src/client/UsagePill.tsx'
import { createSidebarQuotaPlacement } from '../src/client/sidebar-quota-placement.ts'
import {
  en,
  GO_THEME_TOKENS,
  themeStyle,
  useGoThemeTokens,
} from '../src/client/presentation.ts'
import { createConfigForm, defaultClientSettings } from './support/client.tsx'
import type { OpencodeGoSettings } from '../src/client/controller.ts'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import { createAnalyticsReport } from './support/analytics.ts'

describe("conversation usage", () => {
  const usageSettings = (value: OpencodeGoSettings = {}) => {
    const host = createConfigForm<OpencodeGoSettings>()
    host.publish({ status: 'ready', value: { ...defaultClientSettings, ...value } })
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
    fireEvent.click(within(sidebarQuota()).getByRole('button', { name: new RegExp('^' + name) }))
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
      if (this.classList.contains(css.sidebarFloatCard)) {
        const left = Number.parseFloat(this.style.left) || 12
        const desiredTop = Number.parseFloat(this.style.top) || 12
        const width = Number.parseFloat(this.style.width) || 320
        const contentHeight = typeof naturalHeight === 'number' ? naturalHeight : naturalHeight(width)
        const maxHeight = floatingHeightCap(this) || contentHeight
        const height = Number.parseFloat(this.style.height) || Math.min(contentHeight, maxHeight)
        // Model the browser's self-relative translate before ResizeObserver runs.
        const bottomRoom = this.style.getPropertyValue('--sidebar-quota-bottom-room').match(/100vh - ([-\d.]+)px/)
        const top = bottomRoom ? desiredTop + Math.min(0, window.innerHeight - Number(bottomRoom[1]) - height) : desiredTop
        return rectOf(left, top, width, height)
      }
      if (this.classList.contains(css.sidebarFloatLayer)) return rectOf(0, 0, 1024, 768)
      if (this.classList.contains(css.sidebarHead)) return rectOf(0, 0, 260, 22)
      if (this.classList.contains(css.sidebarSetupText)) return rectOf(0, 0, 240, 18)
      if (this.classList.contains(css.sidebarSetupAction)) return rectOf(0, 0, 110, 28)
      if (this.classList.contains(css.sidebarSetupStatus)) return rectOf(0, 0, 220, 16)
      return rectOf(0, 0, 320, 220)
    })
  }

  const twoAccounts = [
    { id: 'a', name: 'Primary', apiKeyEnv: 'ACCOUNT_A' },
    { id: 'b', name: 'Backup', apiKeyEnv: 'ACCOUNT_B' },
  ]

  const threeAccounts = [
    ...twoAccounts,
    { id: 'c', name: 'Travel', apiKeyEnv: 'ACCOUNT_C' },
  ]

  const tick = async (milliseconds = 60_000) => { await act(async () => { await vi.advanceTimersByTimeAsync(milliseconds) }) }

  const showDetails = () => { fireEvent.click(trigger()) }

  it.each([undefined, 'badge', 'concentric', 'fill', 'bars', 'rings'] as const)('applies input quota style %s and border toggle without restarting polling or closing details', async usagePillStyle => {
    const host = usageSettings({ usageDisplay: 'always', usagePillStyle })
    const read = vi.fn().mockResolvedValue(usage)
    await act(async () => { render(<UsagePill settings={host.form} directory={directory()} readUsage={read} t={t} />) })
    expect(trigger().getAttribute('data-pill-style')).toBe(usagePillStyle ?? 'badge')
    expect(trigger().getAttribute('data-pill-border')).toBe('true')
    expect(trigger().classList.contains(css.plain)).toBe(false)
    showDetails()
    const next = usagePillStyle === 'concentric' ? 'rings' : 'concentric'
    await act(async () => { host.publish({ value: { usageDisplay: 'always', usagePillStyle: next, usagePillBorder: false } }) })
    expect(trigger().getAttribute('data-pill-style')).toBe(next)
    expect(trigger().getAttribute('data-pill-border')).toBe('false')
    expect(trigger().classList.contains(css.plain)).toBe(true)
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(read).toHaveBeenCalledOnce()
  })

  it('migrates legacy plain style to borderless badge and renders each visual geometry accurately', async () => {
    const legacy = usageSettings({ usageDisplay: 'always', usagePillStyle: 'plain' as never })
    const read = vi.fn().mockResolvedValue({
      ...usage,
      rolling: { ...usageWindow, percent: 85 },
      weekly: { ...usageWindow, status: 'rate-limited' as const, percent: 100 },
    })
    await act(async () => { render(<UsagePill settings={legacy.form} directory={directory()} readUsage={read} t={t} />) })
    expect(trigger().getAttribute('data-pill-style')).toBe('badge')
    expect(trigger().getAttribute('data-pill-border')).toBe('false')
    expect(trigger().classList.contains(css.plain)).toBe(true)

    await act(async () => { legacy.publish({ value: { usageDisplay: 'always', usagePillStyle: 'concentric', usagePillBorder: true } }) })
    expect(trigger().querySelectorAll('svg')).toHaveLength(1)
    expect(trigger().querySelectorAll('circle')).toHaveLength(4)
    expect(trigger().querySelector(`.${css.ringArc}[data-role="rolling"]`)?.getAttribute('data-level')).toBe('high')
    expect(trigger().querySelector(`.${css.ringArc}[data-role="weekly"]`)?.getAttribute('data-level')).toBe('limited')
    expect(trigger().querySelector(`.${css.valTone}[data-level="high"]`)?.textContent).toBe('85%')
    expect(trigger().querySelector(`.${css.valTone}[data-level="limited"]`)?.textContent).toBe('100%!')

    await act(async () => { legacy.publish({ value: { usageDisplay: 'always', usagePillStyle: 'rings', usagePillBorder: false } }) })
    expect(trigger().querySelectorAll('svg')).toHaveLength(2)
    expect(trigger().classList.contains(css.plain)).toBe(true)

    await act(async () => { legacy.publish({ value: { usageDisplay: 'always', usagePillStyle: 'bars', usagePillBorder: true } }) })
    expect(trigger().querySelectorAll('progress')).toHaveLength(2)

    await act(async () => { legacy.publish({ value: { usageDisplay: 'always', usagePillStyle: 'fill', usagePillBorder: true } }) })
    expect((trigger().querySelector(`.${css.fillBar}`) as HTMLElement).style.width).toBe('85%')
    expect((trigger().querySelector(`.${css.fillBottom}`) as HTMLElement).style.width).toBe('100%')
  })

  it.each([
    { enabled: true, showSidebarQuota: undefined, shown: true },
    { enabled: true, showSidebarQuota: false, shown: false },
    { enabled: false, showSidebarQuota: true, shown: false },
  ])('defaults sidebar quota on for an old snapshot and preserves an explicit false: %j', async ({ shown, ...value }) => {
    const host = usageSettings({ usageDisplay: 'always', ...value })
    const read = vi.fn().mockResolvedValue(usage)
    await act(async () => { render(<SidebarQuota wide settings={host.form} readUsage={read} t={t} />) })
    if (!shown) {
      expect(screen.queryByRole('group', { name: new RegExp(en.usageTitle) })).toBeNull()
      await tick()
      expect(read).not.toHaveBeenCalled()
      return
    }
    expect(sidebarQuota()).toBeTruthy()
    expect(read).toHaveBeenCalledOnce()
  })

  it('shows setup for an undescribed legacy key only after describe succeeds', async () => {
    const host = usageSettings({ showSidebarQuota: true })
    const read = vi.fn().mockResolvedValue(usage)
    let describeResult!: (value: Readonly<Record<string, { configured?: boolean }>>) => void
    const describe = vi.fn(() => new Promise<Readonly<Record<string, { configured?: boolean }>>>(resolve => { describeResult = resolve }))
    const openSettings = vi.fn(async () => true)
    const changes = createSnapshotStore(0)
    await act(async () => {
      render(<SidebarQuota wide settings={host.form} readUsage={read} describeCredentials={describe}
        credentialChanges={changes} openSettings={openSettings} t={t} />)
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

    // The same legacy reference reads quotas once describe says it is configured.
    describe.mockResolvedValue({ OPENCODE_API_KEY: { configured: true } })
    await act(async () => { changes.set(1) })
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
      render(<SidebarQuota wide settings={host.form} readUsage={read} describeCredentials={describe}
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
      render(<SidebarQuota wide={false} settings={host.form} readUsage={read}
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
      render(<SidebarQuota wide settings={host.form} readUsage={vi.fn()} readAccountUsage={readAccountUsage}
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
      render(<SidebarQuota wide settings={host.form} readUsage={vi.fn()} readAccountUsage={readAccountUsage}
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
      settings: host.form, readUsage: vi.fn(), readAccountUsage, readAnalytics,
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
    expect(screen.getAllByRole('separator', { name: en.sidebarQuotaResizeHandle })).toHaveLength(8)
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
    const activeDock = screen.getByRole('button', { name: en.sidebarQuotaDock })
    fireEvent.click(activeDock)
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

  it('drags only through the centered grip and persists the released point', async () => {
    const storage = new Map<string, string>()
    const placement = createSidebarQuotaPlacement({
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => { storage.set(key, value) },
    })
    placement.setOverlayReady(true)
    const host = usageSettings({ showSidebarQuota: true, accounts: [twoAccounts[0]!], apiKeyEnv: 'ACCOUNT_A' })
    const props = {
      settings: host.form, readUsage: vi.fn(),
      readAccountUsage: vi.fn(async () => ({ ...usage, source: 'ACCOUNT_A' })),
      describeCredentials: vi.fn(async () => ({ ACCOUNT_A: { configured: true } })), t,
    }
    await act(async () => {
      render(<>
        <SidebarQuota {...props} placement={placement} wide />
        <SidebarQuotaOverlay {...props} placement={placement} />
      </>)
    })
    const rect = { x: 0, y: 0, left: 0, top: 0, right: 320, bottom: 220, width: 320, height: 220, toJSON: () => ({}) } as DOMRect
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(rect)
    fireEvent.click(screen.getByRole('button', { name: en.sidebarQuotaFloat }))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    const grip = screen.getByTitle(en.sidebarQuotaDragHandle)
    const title = screen.getByText('OpenCode Go', { selector: 'strong' })
    const body = screen.getByText('Primary')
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
      // Title and body are not drag hot zones.
      for (const target of [title, body]) {
        fireEvent.pointerDown(target, { pointerId: 6, button: 0, clientX: 80, clientY: 80 })
        fireEvent.pointerMove(target, { pointerId: 6, clientX: 140, clientY: 120 })
        fireEvent.pointerUp(target, { pointerId: 6, clientX: 140, clientY: 120 })
      }
      expect(capture).not.toHaveBeenCalled()
      expect(placement.getSnapshot()).toEqual(before)
      fireEvent.pointerDown(grip, { pointerId: 7, button: 0, clientX: 100, clientY: 100 })
      fireEvent.pointerMove(grip, { pointerId: 7, clientX: 180, clientY: 150 })
      fireEvent.pointerUp(grip, { pointerId: 7, clientX: 180, clientY: 150 })
      expect(capture).toHaveBeenCalledWith(7)
      expect(release).toHaveBeenCalledWith(7)
      expect(placement.getSnapshot()).toMatchObject({ mode: 'floating', x: 92, y: 62 })
      expect(JSON.parse(storage.get('dsh-opencode-go:sidebar-quota-placement:v1')!))
        .toMatchObject({ mode: 'floating', x: 92, y: 62 })
      // A cancelled drag restores the point it started from instead of committing.
      fireEvent.pointerDown(grip, { pointerId: 8, button: 0, clientX: 200, clientY: 200 })
      fireEvent.pointerMove(grip, { pointerId: 8, clientX: 300, clientY: 250 })
      fireEvent.pointerCancel(grip, { pointerId: 8 })
      expect(placement.getSnapshot()).toMatchObject({ mode: 'floating', x: 92, y: 62 })
    } finally {
      prototype.setPointerCapture = previousCapture
      prototype.releasePointerCapture = previousRelease
    }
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
      settings: host.form, readUsage: sidebarRead, readAccountUsage: sidebarRead,
      describeCredentials: vi.fn(async () => ({ ACCOUNT_A: { configured: true } })), t,
    }
    await act(async () => {
      render(<>
        <UsagePill settings={host.form} directory={directory('dsh-opencode-go')}
          readUsage={composerRead} placement={placement} t={t} />
        <SidebarQuota {...props} placement={placement} wide />
        <SidebarQuotaOverlay {...props} placement={placement} />
      </>)
    })
    expect(trigger()).toBeTruthy()
    expect(composerRead).toHaveBeenCalledOnce()
    expect(trigger().textContent).toContain(accountSuffix('Primary'))
    const board = screen.getByRole('group', { name: /OpenCode Go quota/i })
    expect(board.closest('[class*="sidebarFloatCard"]')).toBeTruthy()
  })

  it('keeps old stored placement data at the default width and natural height', async () => {
    const storage = new Map<string, string>([[ 'dsh-opencode-go:sidebar-quota-placement:v1',
      JSON.stringify({ mode: 'floating', x: 30, y: 40 }) ]])
    const placement = createSidebarQuotaPlacement({
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => { storage.set(key, value) },
    })
    placement.setOverlayReady(true)
    const host = usageSettings({ showSidebarQuota: true, accounts: [twoAccounts[0]!], apiKeyEnv: 'ACCOUNT_A' })
    const props = {
      settings: host.form, readUsage: vi.fn(),
      readAccountUsage: vi.fn(async () => ({ ...usage, source: 'ACCOUNT_A' })),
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
    expect(screen.getAllByRole('separator', { name: en.sidebarQuotaResizeHandle })).toHaveLength(8)
  })

  it('resizes the floating card from its handles, preserves the opposite edge and clamps to content minimum', async () => {
    const storage = new Map<string, string>()
    const placement = createSidebarQuotaPlacement({
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => { storage.set(key, value) },
    })
    placement.setOverlayReady(true)
    const host = usageSettings({ showSidebarQuota: true, accounts: [twoAccounts[0]!], apiKeyEnv: 'ACCOUNT_A' })
    const props = {
      settings: host.form, readUsage: vi.fn(),
      readAccountUsage: vi.fn(async () => ({ ...usage, source: 'ACCOUNT_A' })),
      describeCredentials: vi.fn(async () => ({ ACCOUNT_A: { configured: true } })), t,
    }
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains(css.sidebarFloatCard)) {
        const left = Number.parseFloat(this.style.left) || 12
        const top = Number.parseFloat(this.style.top) || 12
        const width = Number.parseFloat(this.style.width) || 320
        const height = Number.parseFloat(this.style.height) || 220
        return rectOf(left, top, width, height)
      }
      if (this.classList.contains(css.sidebarFloatLayer)) return rectOf(0, 0, 1024, 768)
      if (this.classList.contains(css.sidebarHead)) return rectOf(0, 0, 260, 22)
      if (this.classList.contains(css.sidebarSetupText)) return rectOf(0, 0, 240, 18)
      if (this.classList.contains(css.sidebarSetupAction)) return rectOf(0, 0, 110, 28)
      if (this.classList.contains(css.sidebarSetupStatus)) return rectOf(0, 0, 220, 16)
      return rectOf(0, 0, 320, 220)
    })
    await act(async () => {
      render(<>
        <SidebarQuota {...props} placement={placement} wide />
        <SidebarQuotaOverlay {...props} placement={placement} />
      </>)
    })
    fireEvent.click(screen.getByRole('button', { name: en.sidebarQuotaFloat }))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    const card = screen.getByRole('group', { name: /OpenCode Go quota/i })
      .closest('[class*="sidebarFloatCard"]') as HTMLElement
    // The minimum follows the measured title row, not the 240px fallback.
    expect(parseFloat(card.style.minWidth)).toBeGreaterThanOrEqual(260)
    expect(card.style.minHeight).toBe('')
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
      const handle = (direction: string): HTMLElement => screen.getAllByRole('separator', { name: en.sidebarQuotaResizeHandle })
        .find(element => element.dataset.resize === direction)!
      const drag = (direction: string, pointerId: number, dx: number, dy: number): void => {
        const target = handle(direction)
        fireEvent.pointerDown(target, { pointerId, button: 0, clientX: 200, clientY: 200 })
        fireEvent.pointerMove(target, { pointerId, clientX: 200 + dx, clientY: 200 + dy })
        fireEvent.pointerUp(target, { pointerId, clientX: 200 + dx, clientY: 200 + dy })
      }
      expect(card.style.width).toBe('320px')
      expect(card.style.height).toBe('')
      drag('se', 11, 100, 50)
      expect(capture).toHaveBeenCalledWith(11)
      expect(release).toHaveBeenCalledWith(11)
      expect(parseFloat(card.style.width)).toBe(420)
      expect(parseFloat(card.style.height)).toBe(270)
      expect(JSON.parse(storage.get('dsh-opencode-go:sidebar-quota-placement:v1')!))
        .toMatchObject({ mode: 'floating', width: 420, height: 270 })

      // Shrinking below the measured title/account content stops at the minimum.
      drag('se', 12, -1000, -1000)
      expect(parseFloat(card.style.width)).toBeGreaterThanOrEqual(260)
      expect(parseFloat(card.style.height)).toBeGreaterThanOrEqual(22)
      expect(within(card).getByText('OpenCode Go', { selector: 'strong' })).toBeTruthy()
      expect(within(card).getByText('Primary')).toBeTruthy()
      expect(within(card).getByRole('button', { name: en.usageRefresh })).toBeTruthy()

      // Grow again, then drag the north-west corner: right/bottom stay anchored.
      drag('se', 13, 400, 300)
      const right = parseFloat(card.style.left) + parseFloat(card.style.width)
      const bottom = parseFloat(card.style.top) + parseFloat(card.style.height)
      drag('nw', 14, 40, 30)
      expect(parseFloat(card.style.left)).toBeGreaterThan(12)
      expect(parseFloat(card.style.top)).toBeGreaterThan(12)
      expect(parseFloat(card.style.left) + parseFloat(card.style.width)).toBeCloseTo(right, 0)
      expect(parseFloat(card.style.top) + parseFloat(card.style.height)).toBeCloseTo(bottom, 0)

      // Title, body and the move grip never resize.
      const size = [parseFloat(card.style.width), parseFloat(card.style.height)]
      for (const target of [
        within(card).getByText('OpenCode Go', { selector: 'strong' }),
        within(card).getByText('Primary'),
        within(card).getByTitle(en.sidebarQuotaDragHandle),
      ]) {
        fireEvent.pointerDown(target, { pointerId: 15, button: 0, clientX: 100, clientY: 100 })
        fireEvent.pointerMove(target, { pointerId: 15, clientX: 180, clientY: 150 })
        fireEvent.pointerUp(target, { pointerId: 15, clientX: 180, clientY: 150 })
      }
      expect([parseFloat(card.style.width), parseFloat(card.style.height)]).toEqual(size)
    } finally {
      prototype.setPointerCapture = previousCapture
      prototype.releasePointerCapture = previousRelease
    }
  })

  it('keeps natural height after a horizontal resize and across dock/refloat', async () => {
    const storage = new Map<string, string>()
    const placement = createSidebarQuotaPlacement({
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => { storage.set(key, value) },
    })
    placement.setOverlayReady(true)
    const host = usageSettings({ showSidebarQuota: true, accounts: [twoAccounts[0]!], apiKeyEnv: 'ACCOUNT_A' })
    const props = {
      settings: host.form, readUsage: vi.fn(),
      readAccountUsage: vi.fn(async () => ({ ...usage, source: 'ACCOUNT_A' })),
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
    const prototype = HTMLElement.prototype as unknown as {
      setPointerCapture?: (pointerId: number) => void
      releasePointerCapture?: (pointerId: number) => void
    }
    const previousCapture = prototype.setPointerCapture
    const previousRelease = prototype.releasePointerCapture
    prototype.setPointerCapture = vi.fn()
    prototype.releasePointerCapture = vi.fn()
    try {
      const east = screen.getAllByRole('separator', { name: en.sidebarQuotaResizeHandle })
        .find(element => element.dataset.resize === 'e')!
      fireEvent.pointerDown(east, { pointerId: 21, button: 0, clientX: 100, clientY: 100 })
      fireEvent.pointerMove(east, { pointerId: 21, clientX: 200, clientY: 100 })
      fireEvent.pointerUp(east, { pointerId: 21, clientX: 200, clientY: 100 })
      expect(parseFloat(card().style.width)).toBe(420)
      expect(card().style.height).toBe('')
      const stored = JSON.parse(storage.get('dsh-opencode-go:sidebar-quota-placement:v1')!)
      expect(stored).toMatchObject({ mode: 'floating', width: 420 })
      expect(stored.height).toBeUndefined()
      // Repaint/refloat still restores the width while leaving height natural.
      fireEvent.click(screen.getByRole('button', { name: en.sidebarQuotaDock }))
      await act(async () => { await vi.advanceTimersByTimeAsync(0) })
      fireEvent.click(screen.getByRole('button', { name: en.sidebarQuotaFloat }))
      await act(async () => { await vi.advanceTimersByTimeAsync(0) })
      expect(parseFloat(card().style.width)).toBe(420)
      expect(card().style.height).toBe('')
    } finally {
      prototype.setPointerCapture = previousCapture
      prototype.releasePointerCapture = previousRelease
    }
  })

  it('keeps an explicit height during horizontal resize', async () => {
    const storage = new Map<string, string>([[ 'dsh-opencode-go:sidebar-quota-placement:v1',
      JSON.stringify({ mode: 'floating', x: 20, y: 30, width: 320, height: 240 }) ]])
    const placement = createSidebarQuotaPlacement({
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => { storage.set(key, value) },
    })
    placement.setOverlayReady(true)
    const host = usageSettings({ showSidebarQuota: true, accounts: [twoAccounts[0]!], apiKeyEnv: 'ACCOUNT_A' })
    const props = {
      settings: host.form, readUsage: vi.fn(),
      readAccountUsage: vi.fn(async () => ({ ...usage, source: 'ACCOUNT_A' })),
      describeCredentials: vi.fn(async () => ({ ACCOUNT_A: { configured: true } })), t,
    }
    mockFloatingGeometry()
    await act(async () => {
      render(<>
        <SidebarQuota {...props} placement={placement} wide />
        <SidebarQuotaOverlay {...props} placement={placement} />
      </>)
    })
    const card = screen.getByRole('group', { name: /OpenCode Go quota/i })
      .closest('[class*="sidebarFloatCard"]') as HTMLElement
    const prototype = HTMLElement.prototype as unknown as {
      setPointerCapture?: (pointerId: number) => void
      releasePointerCapture?: (pointerId: number) => void
    }
    const previousCapture = prototype.setPointerCapture
    const previousRelease = prototype.releasePointerCapture
    prototype.setPointerCapture = vi.fn()
    prototype.releasePointerCapture = vi.fn()
    try {
      const east = screen.getAllByRole('separator', { name: en.sidebarQuotaResizeHandle })
        .find(element => element.dataset.resize === 'e')!
      fireEvent.pointerDown(east, { pointerId: 22, button: 0, clientX: 100, clientY: 100 })
      fireEvent.pointerMove(east, { pointerId: 22, clientX: 180, clientY: 100 })
      fireEvent.pointerUp(east, { pointerId: 22, clientX: 180, clientY: 100 })
      expect(parseFloat(card.style.width)).toBe(400)
      expect(parseFloat(card.style.height)).toBe(240)
      expect(JSON.parse(storage.get('dsh-opencode-go:sidebar-quota-placement:v1')!))
        .toMatchObject({ width: 400, height: 240 })
    } finally {
      prototype.setPointerCapture = previousCapture
      prototype.releasePointerCapture = previousRelease
    }
  })

  it.each([
    { direction: 'e', viewport: [1024, 200], delta: [80, 0], displayed: [400, 176], saved: [400, 240] },
    { direction: 's', viewport: [200, 768], delta: [0, 80], displayed: [176, 320], saved: [320, 320] },
    { direction: 'se', viewport: [1024, 200], delta: [80, 0], displayed: [400, 176], saved: [400, 240] },
  ])('keeps the untouched stored axis while dragging the $direction handle in a short or narrow window',
    async ({ direction, viewport, delta, displayed, saved }) => {
      const viewportWidth = vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(viewport[0]!)
      const viewportHeight = vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(viewport[1]!)
      const key = 'dsh-opencode-go:sidebar-quota-placement:v1'
      localStorage.setItem(key, JSON.stringify({ mode: 'floating', x: 20, y: 30, width: 320, height: 240 }))
      const placement = createSidebarQuotaPlacement()
      placement.setOverlayReady(true)
      const host = usageSettings({ showSidebarQuota: true, accounts: [twoAccounts[0]!], apiKeyEnv: 'ACCOUNT_A' })
      mockFloatingGeometry()
      await act(async () => {
        render(<SidebarQuotaOverlay settings={host.form} placement={placement} readUsage={vi.fn()} t={t}
          describeCredentials={async () => ({ ACCOUNT_A: { configured: true } })} />)
      })
      const card = sidebarQuota().closest<HTMLElement>('[class*="sidebarFloatCard"]')!
      const handle = screen.getAllByRole('separator', { name: en.sidebarQuotaResizeHandle })
        .find(element => element.dataset.resize === direction)!
      Object.assign(handle, { setPointerCapture: vi.fn(), releasePointerCapture: vi.fn() })
      const release = { pointerId: 21, clientX: 100 + delta[0]!, clientY: 100 + delta[1]! }
      fireEvent.pointerDown(handle, { pointerId: 21, button: 0, clientX: 100, clientY: 100 })
      fireEvent.pointerMove(handle, release)
      fireEvent.pointerUp(handle, release)
      const displaySize = () => [parseFloat(card.style.width), parseFloat(card.style.height)]
      expect(displaySize()).toEqual(displayed)
      expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({ width: saved[0], height: saved[1] })

      viewportWidth.mockReturnValue(1024)
      viewportHeight.mockReturnValue(768)
      act(() => { window.dispatchEvent(new Event('resize')) })
      expect(displaySize()).toEqual(saved)
    })

  it('keeps natural height when the viewport shrinks while the south handle is held still', async () => {
    const viewportHeight = vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(768)
    const key = 'dsh-opencode-go:sidebar-quota-placement:v1'
    const saved = JSON.stringify({ mode: 'floating', x: 20, y: 30 })
    localStorage.setItem(key, saved)
    const placement = createSidebarQuotaPlacement()
    placement.setOverlayReady(true)
    const host = usageSettings({ showSidebarQuota: true, accounts: [twoAccounts[0]!], apiKeyEnv: 'ACCOUNT_A' })
    mockFloatingGeometry()
    await act(async () => {
      render(<SidebarQuotaOverlay settings={host.form} placement={placement} readUsage={vi.fn()} t={t}
        describeCredentials={async () => ({ ACCOUNT_A: { configured: true } })} />)
    })
    const card = sidebarQuota().closest<HTMLElement>('[class*="sidebarFloatCard"]')!
    const handle = screen.getAllByRole('separator', { name: en.sidebarQuotaResizeHandle })
      .find(element => element.dataset.resize === 's')!
    Object.assign(handle, { setPointerCapture: vi.fn(), releasePointerCapture: vi.fn() })
    const pointer = { pointerId: 23, button: 0, clientX: 100, clientY: 100 }
    fireEvent.pointerDown(handle, pointer)
    viewportHeight.mockReturnValue(200)
    act(() => { window.dispatchEvent(new Event('resize')) })
    expect(floatingHeightCap(card)).toBe(176)
    expect(card.style.height).toBe('')
    expect(card.getBoundingClientRect().bottom).toBeLessThanOrEqual(188)
    fireEvent.pointerUp(handle, pointer)
    expect(card.style.height).toBe('')
    expect(localStorage.getItem(key)).toBe(saved)
  })

  it('keeps a horizontal preview and its saved position inside the viewport as natural content grows', async () => {
    const viewportWidth = vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(780)
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(500)
    const key = 'dsh-opencode-go:sidebar-quota-placement:v1'
    const saved = JSON.stringify({ mode: 'floating', x: 20, y: 408 })
    localStorage.setItem(key, saved)
    const placement = createSidebarQuotaPlacement()
    placement.setOverlayReady(true)
    const host = usageSettings({ showSidebarQuota: true, accounts: [twoAccounts[0]!], apiKeyEnv: 'ACCOUNT_A' })
    let completeCheck!: (result: { ACCOUNT_A: { configured: boolean } }) => void
    const credentials = new Promise<{ ACCOUNT_A: { configured: boolean } }>(resolve => { completeCheck = resolve })
    let contentReady = false
    mockFloatingGeometry(width => contentReady ? (width <= 265 ? 160.25 : 132.25) : 80)

    const resizeCallbacks = new Map<Element, ResizeObserverCallback>()
    class MockResizeObserver {
      private readonly targets: Element[] = []
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(target: Element): void { this.targets.push(target); resizeCallbacks.set(target, this.callback) }
      disconnect(): void { for (const target of this.targets) resizeCallbacks.delete(target) }
    }
    vi.stubGlobal('ResizeObserver', MockResizeObserver)
    try {
      await act(async () => {
        render(<SidebarQuotaOverlay settings={host.form} placement={placement} readUsage={vi.fn()} t={t}
          describeCredentials={() => credentials} />)
      })
      const card = sidebarQuota().closest<HTMLElement>('[class*="sidebarFloatCard"]')!
      const handle = screen.getAllByRole('separator', { name: en.sidebarQuotaResizeHandle })
        .find(element => element.dataset.resize === 'e')!
      Object.assign(handle, { setPointerCapture: vi.fn(), releasePointerCapture: vi.fn() })
      const pointer = { pointerId: 25, button: 0, clientX: 320, clientY: 430 }
      const moved = { ...pointer, clientX: 280 }
      fireEvent.pointerDown(handle, pointer)
      fireEvent.pointerMove(handle, moved)
      expect(card.getBoundingClientRect().bottom).toBe(488)

      await act(async () => { contentReady = true; completeCheck({ ACCOUNT_A: { configured: true } }) })
      act(() => { resizeCallbacks.get(card)!([], {} as ResizeObserver) })
      expect(card.getBoundingClientRect().bottom).toBeLessThanOrEqual(488)
      expect(localStorage.getItem(key)).toBe(saved)

      for (const width of [290, 780]) {
        viewportWidth.mockReturnValue(width)
        act(() => { window.dispatchEvent(new Event('resize')) })
        expect(card.getBoundingClientRect().bottom).toBeLessThanOrEqual(488)
        expect(card.getBoundingClientRect().right).toBeLessThanOrEqual(width - 12)
      }

      // The final pointer sample makes the card narrower again, so saving must
      // wait for that width's taller layout.
      fireEvent.pointerUp(handle, { ...pointer, clientX: 260 })
      const rect = card.getBoundingClientRect()
      expect(rect.height).toBe(160.25)
      expect(rect.bottom).toBeLessThanOrEqual(488)
      expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ mode: 'floating', x: 20, y: rect.top, width: 260 })
    } finally {
      cleanup()
      vi.unstubAllGlobals()
    }
  })

  it.each([true, false])('clamps an async quota failure in its first layout (resize held: %s)', async held => {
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
    mockFloatingGeometry(() => document.querySelector(`.${css.sidebarStatus}`) ? 155.25 : 132.25)
    await act(async () => {
      render(<SidebarQuotaOverlay settings={host.form} placement={placement} readUsage={() => quota} t={t}
        describeCredentials={async () => ({ ACCOUNT_A: { configured: true } })} />)
    })
    const card = sidebarQuota().closest<HTMLElement>(`.${css.sidebarFloatCard}`)!
    const handle = within(card).getAllByRole('separator').find(element => element.dataset.resize === 'e')!
    Object.assign(handle, { setPointerCapture: vi.fn(), releasePointerCapture: vi.fn() })
    const pointer = { pointerId: 26, button: 0, clientX: 320, clientY: 430 }
    const moved = { ...pointer, clientX: 280 }
    if (held) {
      fireEvent.pointerDown(handle, pointer)
      fireEvent.pointerMove(handle, moved)
    }
    expect(card.getBoundingClientRect().bottom).toBeLessThanOrEqual(488)

    // jsdom never delivers a ResizeObserver notification. Measure the first
    // layout with the new status row, without a resize event to correct it.
    await act(async () => { failQuota(usageError()) })
    expect(within(card).getByText(en.usageUnavailable)).toBeTruthy()
    const firstLayout = card.getBoundingClientRect()
    expect(firstLayout.height).toBe(155.25)
    expect(firstLayout.bottom).toBeLessThanOrEqual(488)
    expect(localStorage.getItem(key)).toBe(saved)

    if (held) {
      fireEvent.pointerUp(handle, moved)
      const rect = card.getBoundingClientRect()
      expect(rect.bottom).toBeLessThanOrEqual(488)
      expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ mode: 'floating', x: 20, y: rect.top, width: 280 })
    }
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
        const saved = { mode: 'floating', x: 500, y: 330, width: 380, height: 220 }
        localStorage.setItem(key, JSON.stringify(saved))
        const placement = createSidebarQuotaPlacement()
        placement.setOverlayReady(true)
        const host = usageSettings({ showSidebarQuota: true, accounts: [twoAccounts[0]!], apiKeyEnv: 'ACCOUNT_A' })
        const props = { settings: host.form, placement, readUsage: vi.fn(), t,
          describeCredentials: async () => ({ ACCOUNT_A: { configured: false } }) }
        mockFloatingGeometry()
        await act(async () => {
          render(<><SidebarQuota {...props} wide /><SidebarQuotaOverlay {...props} /></>)
        })
        const getFloat = () => sidebarQuota().closest<HTMLElement>(`.${css.sidebarFloatCard}`)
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
        expect([rect.width, rect.height, rect.left, rect.top]).toEqual([380, 220, 108, 148])
        expect(JSON.parse(localStorage.getItem(key)!)).toEqual(saved)
      } finally {
        document.documentElement.style.removeProperty(clearance)
      }
    })

  it('does not commit height from zero movement, pointercancel or lost capture', async () => {
    const storage = new Map<string, string>()
    const placement = createSidebarQuotaPlacement({
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => { storage.set(key, value) },
    })
    placement.setOverlayReady(true)
    const host = usageSettings({ showSidebarQuota: true, accounts: [twoAccounts[0]!], apiKeyEnv: 'ACCOUNT_A' })
    const props = {
      settings: host.form, readUsage: vi.fn(),
      readAccountUsage: vi.fn(async () => ({ ...usage, source: 'ACCOUNT_A' })),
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
    const card = screen.getByRole('group', { name: /OpenCode Go quota/i })
      .closest('[class*="sidebarFloatCard"]') as HTMLElement
    const storedBefore = storage.get('dsh-opencode-go:sidebar-quota-placement:v1')
    const prototype = HTMLElement.prototype as unknown as {
      setPointerCapture?: (pointerId: number) => void
      releasePointerCapture?: (pointerId: number) => void
    }
    const previousCapture = prototype.setPointerCapture
    const previousRelease = prototype.releasePointerCapture
    prototype.setPointerCapture = vi.fn()
    prototype.releasePointerCapture = vi.fn()
    try {
      const handle = (direction: string): HTMLElement => screen.getAllByRole('separator', { name: en.sidebarQuotaResizeHandle })
        .find(element => element.dataset.resize === direction)!
      const east = handle('e')
      fireEvent.pointerDown(east, { pointerId: 23, button: 0, clientX: 100, clientY: 100 })
      fireEvent.pointerUp(east, { pointerId: 23, clientX: 100, clientY: 100 })
      expect(card.style.height).toBe('')
      expect(storage.get('dsh-opencode-go:sidebar-quota-placement:v1')).toBe(storedBefore)

      const south = handle('s')
      fireEvent.pointerDown(south, { pointerId: 24, button: 0, clientX: 100, clientY: 100 })
      fireEvent.pointerMove(south, { pointerId: 24, clientX: 100, clientY: 150 })
      fireEvent.pointerCancel(south, { pointerId: 24 })
      expect(card.style.height).toBe('')
      expect(storage.get('dsh-opencode-go:sidebar-quota-placement:v1')).toBe(storedBefore)

      fireEvent.pointerDown(south, { pointerId: 25, button: 0, clientX: 100, clientY: 100 })
      fireEvent.pointerMove(south, { pointerId: 25, clientX: 100, clientY: 150 })
      fireEvent.lostPointerCapture(south, { pointerId: 25 })
      expect(card.style.height).toBe('')
      expect(storage.get('dsh-opencode-go:sidebar-quota-placement:v1')).toBe(storedBefore)
    } finally {
      prototype.setPointerCapture = previousCapture
      prototype.releasePointerCapture = previousRelease
    }
  })

  it('caps natural height below the frame clearance and starts resize from the legal rectangle', async () => {
    document.documentElement.style.setProperty('--dsh-frame-top-clearance', '48px')
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(600)
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(220)
    const storage = new Map<string, string>([[ 'dsh-opencode-go:sidebar-quota-placement:v1',
      JSON.stringify({ mode: 'floating', x: 20, y: 30 }) ]])
    const placement = createSidebarQuotaPlacement({
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => { storage.set(key, value) },
    })
    placement.setOverlayReady(true)
    const host = usageSettings({ showSidebarQuota: true, accounts: [twoAccounts[0]!], apiKeyEnv: 'ACCOUNT_A' })
    const props = {
      settings: host.form, readUsage: vi.fn(),
      readAccountUsage: vi.fn(async () => ({ ...usage, source: 'ACCOUNT_A' })),
      describeCredentials: vi.fn(async () => ({ ACCOUNT_A: { configured: true } })), t,
    }
    mockFloatingGeometry(196)
    await act(async () => {
      render(<>
        <SidebarQuota {...props} placement={placement} wide />
        <SidebarQuotaOverlay {...props} placement={placement} />
      </>)
    })
    const card = screen.getByRole('group', { name: /OpenCode Go quota/i })
      .closest('[class*="sidebarFloatCard"]') as HTMLElement
    expect(floatingHeightCap(card)).toBe(140)
    expect(parseFloat(card.style.top)).toBe(68)
    expect(parseFloat(card.style.top) + floatingHeightCap(card)).toBeLessThanOrEqual(208)
    const storedBefore = storage.get('dsh-opencode-go:sidebar-quota-placement:v1')
    const prototype = HTMLElement.prototype as unknown as {
      setPointerCapture?: (pointerId: number) => void
      releasePointerCapture?: (pointerId: number) => void
    }
    const previousCapture = prototype.setPointerCapture
    const previousRelease = prototype.releasePointerCapture
    prototype.setPointerCapture = vi.fn()
    prototype.releasePointerCapture = vi.fn()
    try {
      const south = screen.getAllByRole('separator', { name: en.sidebarQuotaResizeHandle })
        .find(element => element.dataset.resize === 's')!
      fireEvent.pointerDown(south, { pointerId: 26, button: 0, clientX: 100, clientY: 100 })
      fireEvent.pointerMove(south, { pointerId: 26, clientX: 100, clientY: 120 })
      fireEvent.pointerUp(south, { pointerId: 26, clientX: 100, clientY: 120 })
      // The over-tall DOM rectangle was capped before the gesture, so growing
      // does not produce a geometry change or a hidden fixed height.
      expect(card.style.height).toBe('')
      expect(storage.get('dsh-opencode-go:sidebar-quota-placement:v1')).toBe(storedBefore)
    } finally {
      prototype.setPointerCapture = previousCapture
      prototype.releasePointerCapture = previousRelease
    }
  })

  it('restores stored size after the viewport shrinks and grows again', async () => {
    const storage = new Map<string, string>([[ 'dsh-opencode-go:sidebar-quota-placement:v1',
      JSON.stringify({ mode: 'floating', x: 20, y: 30, width: 500, height: 400 }) ]])
    const placement = createSidebarQuotaPlacement({
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => { storage.set(key, value) },
    })
    placement.setOverlayReady(true)
    const host = usageSettings({ showSidebarQuota: true, accounts: [twoAccounts[0]!], apiKeyEnv: 'ACCOUNT_A' })
    const props = {
      settings: host.form, readUsage: vi.fn(),
      readAccountUsage: vi.fn(async () => ({ ...usage, source: 'ACCOUNT_A' })),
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
    expect(parseFloat(card.style.width)).toBe(500)
    expect(parseFloat(card.style.height)).toBe(400)
    width.mockReturnValue(400)
    height.mockReturnValue(300)
    await act(async () => { window.dispatchEvent(new Event('resize')) })
    expect(parseFloat(card.style.width)).toBeLessThanOrEqual(376)
    expect(parseFloat(card.style.height)).toBeLessThanOrEqual(276)
    width.mockReturnValue(1024)
    height.mockReturnValue(768)
    await act(async () => { window.dispatchEvent(new Event('resize')) })
    expect(parseFloat(card.style.width)).toBe(500)
    expect(parseFloat(card.style.height)).toBe(400)
    expect(JSON.parse(storage.get('dsh-opencode-go:sidebar-quota-placement:v1')!))
      .toMatchObject({ width: 500, height: 400 })
  })

  it('leaves the width implicit when only the south edge is resized', async () => {
    const storage = new Map<string, string>()
    const placement = createSidebarQuotaPlacement({
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => { storage.set(key, value) },
    })
    placement.setOverlayReady(true)
    const host = usageSettings({ showSidebarQuota: true, accounts: [twoAccounts[0]!], apiKeyEnv: 'ACCOUNT_A' })
    const props = {
      settings: host.form, readUsage: vi.fn(),
      readAccountUsage: vi.fn(async () => ({ ...usage, source: 'ACCOUNT_A' })),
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
    const card = screen.getByRole('group', { name: /OpenCode Go quota/i })
      .closest('[class*="sidebarFloatCard"]') as HTMLElement
    const prototype = HTMLElement.prototype as unknown as {
      setPointerCapture?: (pointerId: number) => void
      releasePointerCapture?: (pointerId: number) => void
    }
    const previousCapture = prototype.setPointerCapture
    const previousRelease = prototype.releasePointerCapture
    prototype.setPointerCapture = vi.fn()
    prototype.releasePointerCapture = vi.fn()
    try {
      const south = screen.getAllByRole('separator', { name: en.sidebarQuotaResizeHandle })
        .find(element => element.dataset.resize === 's')!
      fireEvent.pointerDown(south, { pointerId: 27, button: 0, clientX: 100, clientY: 100 })
      fireEvent.pointerMove(south, { pointerId: 27, clientX: 100, clientY: 150 })
      fireEvent.pointerUp(south, { pointerId: 27, clientX: 100, clientY: 150 })
      expect(parseFloat(card.style.height)).toBe(270)
      const stored = JSON.parse(storage.get('dsh-opencode-go:sidebar-quota-placement:v1')!)
      expect(stored.height).toBe(270)
      expect(stored.width).toBeUndefined()
    } finally {
      prototype.setPointerCapture = previousCapture
      prototype.releasePointerCapture = previousRelease
    }
  })

  it('clamps a stored oversized floating size to the viewport', async () => {
    const storage = new Map<string, string>([[ 'dsh-opencode-go:sidebar-quota-placement:v1',
      JSON.stringify({ mode: 'floating', x: 10, y: 10, width: 2000, height: 2000 }) ]])
    const placement = createSidebarQuotaPlacement({
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => { storage.set(key, value) },
    })
    placement.setOverlayReady(true)
    const host = usageSettings({ showSidebarQuota: true, accounts: [twoAccounts[0]!], apiKeyEnv: 'ACCOUNT_A' })
    const props = {
      settings: host.form, readUsage: vi.fn(),
      readAccountUsage: vi.fn(async () => ({ ...usage, source: 'ACCOUNT_A' })),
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
    expect(parseFloat(card.style.width)).toBeLessThanOrEqual(window.innerWidth - 24)
    expect(parseFloat(card.style.height)).toBeLessThanOrEqual(window.innerHeight - 24)
  })


  it.each([
    { headingWidth: 200, minWidth: 215, width: 320, height: undefined, minHeight: '', visibleHeight: 90 },
    { headingWidth: 200, minWidth: 215, width: 215, height: undefined, minHeight: '', visibleHeight: 108 },
    { headingWidth: 200, minWidth: 215, width: 320, height: 40, minHeight: '90px', visibleHeight: 90 },
    { headingWidth: 200, minWidth: 215, width: 215, height: 40, minHeight: '126px', visibleHeight: 126 },
    { headingWidth: 370, minWidth: 385, width: 385, height: 40, minHeight: '90px', visibleHeight: 90 },
  ])('aligns the card and handle at $width px (stored height $height) and measures the usable setup width',
    async ({ headingWidth, minWidth, width, height, minHeight, visibleHeight }) => {
      const placement = createSidebarQuotaPlacement({ getItem: () => null, setItem: () => {} },
        { mode: 'floating', x: 20, y: 30, width: headingWidth > 320 ? undefined : width, height })
      placement.setOverlayReady(true)
      const host = usageSettings({ showSidebarQuota: true, accounts: [twoAccounts[0]!], apiKeyEnv: 'ACCOUNT_A' })
      const props = {
        settings: host.form, readUsage: vi.fn(),
        describeCredentials: vi.fn(async () => ({ ACCOUNT_A: { configured: false } })), t,
      }
      const hintWidth = 280
      const scrollbar = (card: HTMLElement) => card.style.overflowY === 'scroll' ? 15 : 0
      const cardWidth = (card: HTMLElement) => card.style.width === 'max-content'
        ? Math.max(headingWidth, hintWidth)
        : Number.parseFloat(card.style.width || card.closest<HTMLElement>(`.${css.sidebarFloatCard}`)?.style.width || '320')
      const hintHeight = (width: number) => width <= 200 ? 54 : width < hintWidth ? 36 : 18
      const layout = (wrapper: HTMLElement) => {
        const width = parseFloat(wrapper.style.width)
        const height = parseFloat(wrapper.style.height)
        const inner = Number.isFinite(height) ? height : 72 + hintHeight(width)
        const outer = Math.max(inner, parseFloat(wrapper.style.minHeight) || 0)
        return { width, inner, outer }
      }
      vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
        return cardWidth(this)
      })
      vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
        return cardWidth(this) - scrollbar(this)
      })
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        const card = this.closest<HTMLElement>(`.${css.sidebarCard}`)
        if (this.classList.contains(css.sidebarHead) && card !== null) {
          const width = this.style.width === 'max-content' ? headingWidth : card.clientWidth
          return rectOf(0, 0, width, 22)
        }
        if (this.classList.contains(css.sidebarSetupText) && card !== null) {
          const width = card.clientWidth
          return rectOf(0, 0, width, hintHeight(width))
        }
        if (this.classList.contains(css.sidebarSetupAction)) return rectOf(0, 0, 110, 28)
        if (this.classList.contains(css.sidebarSetupStatus)) return rectOf(0, 0, 220, 16)
        if (this.classList.contains(css.sidebarFloatLayer)) return rectOf(0, 0, 1024, 768)
        const wrapper = this.closest<HTMLElement>(`.${css.sidebarFloatCard}`)
        if (wrapper !== null) {
          const { width, inner, outer } = layout(wrapper)
          if (this === wrapper) return rectOf(20, 30, width, outer)
          if (this === card) return rectOf(20, 30, width, inner)
          if (this.dataset.resize === 's') return rectOf(30, 30 + outer - 3, width - 20, 6)
        }
        return rectOf(0, 0, 320, 220)
      })
      await act(async () => {
        render(<>
          <SidebarQuota {...props} placement={placement} wide />
          <SidebarQuotaOverlay {...props} placement={placement} />
        </>)
      })
      await act(async () => { await vi.advanceTimersByTimeAsync(0) })
      const card = screen.getByRole('group', { name: /OpenCode Go quota/i })
        .closest('[class*="sidebarFloatCard"]') as HTMLElement
      expect(within(card).getByText(en.sidebarQuotaSetupHint)).toBeTruthy()
      expect(within(card).getByRole('button', { name: en.sidebarQuotaConfigure })).toBeTruthy()
      expect(card.style.minWidth).toBe(`${minWidth}px`)
      expect(card.style.width).toBe(`${width}px`)
      const visibleCard = sidebarQuota().getBoundingClientRect()
      const outer = card.getBoundingClientRect()
      const south = within(card).getAllByRole('separator').find(element => element.dataset.resize === 's')!
      const handle = south.getBoundingClientRect()
      expect(visibleCard.height).toBe(visibleHeight)
      expect(outer.bottom).toBe(visibleCard.bottom)
      expect(handle.top + handle.height / 2).toBe(visibleCard.bottom)
      expect(card.style.minHeight).toBe(minHeight)
      expect(sidebarQuota().style.overflowY).toBe('')
      expect(sidebarQuota().querySelector<HTMLElement>(`.${css.sidebarHead}`)!.style.width).toBe('')
    })

  it('keeps a floating setup card open when the account becomes configured', async () => {
    const placement = createSidebarQuotaPlacement({
      getItem: () => null,
      setItem: () => {},
    })
    placement.setOverlayReady(true)
    const changes = createSnapshotStore(0)
    let configured = false
    const host = usageSettings({ showSidebarQuota: true, accounts: [twoAccounts[0]!], apiKeyEnv: 'ACCOUNT_A' })
    const readAccountUsage = vi.fn(async () => ({ ...usage, source: 'ACCOUNT_A' }))
    const describe = vi.fn(async () => ({ ACCOUNT_A: { configured } }))
    const props = { settings: host.form, readUsage: vi.fn(), readAccountUsage, describeCredentials: describe,
      credentialChanges: changes, t }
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
    configured = true
    await act(async () => { changes.set(1) })
    await act(async () => {})
    expect(within(sidebarQuota()).getAllByRole('progressbar')).toHaveLength(3)
    expect(readAccountUsage).toHaveBeenCalledWith('ACCOUNT_A')
    expect(screen.getByRole('group', { name: /OpenCode Go quota/i }).closest('[class*="sidebarFloatCard"]')).toBeTruthy()
    expect(screen.getByRole('button', { name: en.sidebarQuotaDock })).toBeTruthy()
  })


  it('opens history on the viewed account without changing routing', async () => {
    const host = usageSettings({ usageDisplay: 'off', showSidebarQuota: true, accounts: twoAccounts, apiKeyEnv: 'ACCOUNT_A' })
    const original = host.form.getSnapshot()
    const selectAccount = vi.fn(async () => true)
    const readAccountUsage = vi.fn(async (ref: string) => ({ ...usage, source: ref }))
    const readAnalytics = vi.fn(async (query: AnalyticsQuery) => createAnalyticsReport(query))
    await act(async () => { render(<SidebarQuota wide settings={host.form} readUsage={vi.fn().mockResolvedValue(usage)}
      readAccountUsage={readAccountUsage} readAnalytics={readAnalytics} selectAccount={selectAccount} t={t} getLocale={() => 'en'} />) })
    await act(async () => { pickQuotaAccount('Backup') })
    const quota = sidebarQuota()
    expect(within(quota).getByText('Backup')).toBeTruthy()
    fireEvent.click(quota)
    expect(readAnalytics).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(within(quota).getByRole('button', { name: en.sidebarAnalytics })) })
    const dialog = screen.getByRole('dialog', { name: en.analyticsTitle })
    const account = within(dialog).getByRole<HTMLSelectElement>('combobox', { name: en.analyticsAccount })
    expect(account.value).toBe('ACCOUNT_B')
    expect(readAnalytics).toHaveBeenCalledExactlyOnceWith({ accountRef: 'ACCOUNT_B', range: '30d' }, expect.any(AbortSignal))
    expect(readAccountUsage).toHaveBeenLastCalledWith('ACCOUNT_B')
    await act(async () => { fireEvent.change(account, { target: { value: 'ACCOUNT_A' } }) })
    expect(readAnalytics).toHaveBeenLastCalledWith({ accountRef: 'ACCOUNT_A', range: '30d' }, expect.any(AbortSignal))
    expect(selectAccount).not.toHaveBeenCalled()
    expect(host.form.getSnapshot()).toBe(original)
    expect(host.set).not.toHaveBeenCalled()
    expect(host.mutate).not.toHaveBeenCalled()
    expect(host.unset).not.toHaveBeenCalled()
  })

  it('offers a keyboard-focusable native history button when the sidebar is collapsed', async () => {
    const host = usageSettings({ showSidebarQuota: true, accounts: twoAccounts, apiKeyEnv: 'ACCOUNT_A' })
    const selectAccount = vi.fn(async () => true)
    const readAnalytics = vi.fn(async (query: AnalyticsQuery) => createAnalyticsReport(query))
    await act(async () => { render(<SidebarQuota wide={false} settings={host.form} readUsage={vi.fn().mockResolvedValue(usage)}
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
      // jsdom does not synthesize a native button's keyboard click default action.
      fireEvent.click(history, { detail: 0 })
      fireEvent.keyUp(history, { key: 'Enter', code: 'Enter' })
    })
    expect(screen.getByRole('dialog', { name: en.analyticsTitle })).toBeTruthy()
    expect(history.getAttribute('aria-expanded')).toBe('true')
    expect(readAnalytics).toHaveBeenCalledExactlyOnceWith({ accountRef: 'ACCOUNT_A', range: '30d' }, expect.any(AbortSignal))
    expect(selectAccount).not.toHaveBeenCalled()
  })

  it('keeps sidebar quota bars passive and leaves the collapsed icon passive when no history reader is available', async () => {
    const host = usageSettings({ usageDisplay: 'off', showSidebarQuota: true, accounts: twoAccounts, apiKeyEnv: 'ACCOUNT_B' })
    const refreshed = { ...updated, monthly: { ...usageWindow, percent: 45 } }
    const read = vi.fn().mockResolvedValueOnce(usage).mockResolvedValue(refreshed)
    const props = { settings: host.form, readUsage: read, t }
    let view!: ReturnType<typeof render>
    await act(async () => { view = render(<SidebarQuota {...props} wide />) })
    expect(sidebarQuota().classList.contains(css.sidebarCard)).toBe(true)
    expect(within(sidebarQuota()).getByText('OpenCode Go')).toBeTruthy()
    expect(within(sidebarQuota()).getByText('Backup')).toBeTruthy()
    expect(within(sidebarQuota()).getAllByRole('progressbar')).toHaveLength(3)
    expect(within(sidebarQuota()).getByRole('progressbar', { name: en.usage_rolling }).getAttribute('value')).toBe('0')
    expect(within(sidebarQuota()).getByRole('progressbar', { name: en.usage_weekly }).getAttribute('value')).toBe('10')
    expect(within(sidebarQuota()).getByRole('progressbar', { name: en.usage_monthly }).getAttribute('value')).toBe('7')
    expect(within(sidebarQuota()).getByRole('progressbar', { name: en.usage_monthly }).classList.contains(css.progressMonthly)).toBe(true)
    expect(sidebarQuota().getAttribute('aria-label')).toContain(`${en.usage_monthly} 7%`)
    expect(screen.queryByRole('button', { name: new RegExp(en.sidebarChooseAccount) })).toBeNull()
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
    expect(sidebarQuota().classList.contains(css.sidebarIcon)).toBe(true)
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
    await act(async () => { render(<SidebarQuota wide settings={host.form} readUsage={read} t={t} />) })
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
    const props = { settings: host.form, readUsage: read, readAccountUsage, selectAccount, t }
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
    await act(async () => { render(<SidebarQuota wide settings={host.form} readUsage={vi.fn()} readAccountUsage={readAccountUsage} t={t} />) })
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
    await act(async () => { render(<SidebarQuota wide settings={host.form} readUsage={vi.fn()} readAccountUsage={readAccountUsage} t={t} />) })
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
      settings={host.form} readUsage={vi.fn()} readAccountUsage={readAccountUsage} t={t} />) })
    expect(within(sidebarQuota()).getByText('Primary')).toBeTruthy()
    const picker = within(sidebarQuota()).getByRole('button', { name: new RegExp(en.sidebarChooseAccount) })
    fireEvent.click(picker)
    const input = within(sidebarQuota()).getByRole('searchbox', { name: en.sidebarSearchAccounts })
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

  it('surfaces monthly quota alerts on the input pill and shows per-account quotas in the switcher drill-down', async () => {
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
        readUsage={vi.fn().mockResolvedValue(highMonthly)}
        readAccountUsage={readAccountUsage}
        selectAccount={vi.fn(async () => true)}
        t={t} />)
    })
    expect(trigger().textContent).toContain(`${en.usageMonthShort} 92%`)
    expect(trigger().querySelector(`.${css.monthAlert}[data-level="high"]`)).not.toBeNull()

    showDetails()
    await act(async () => {
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: new RegExp(en.accountSwitchAction) }))
    })
    const options = within(screen.getByRole('dialog')).getAllByRole('option')
    expect(options[1]?.textContent).toContain('Backup')
    expect(options[1]?.textContent).toContain(`${en.usageRollingShort} 15%`)
    expect(options[1]?.textContent).toContain(`${en.usageWeekShort} 40%`)
  })

  it('refreshes the viewed account and returns to the main account without routing changes', async () => {
    const host = usageSettings({ showSidebarQuota: true, accounts: twoAccounts, apiKeyEnv: 'ACCOUNT_A' })
    host.publish({ writable: true, value: { ...host.form.getSnapshot().value, showSidebarQuota: true, accounts: twoAccounts, apiKeyEnv: 'ACCOUNT_A' } })
    const selectAccount = vi.fn(async () => true)
    const readAccountUsage = vi.fn(async () => usage)
    await act(async () => {
      render(<SidebarQuota wide settings={host.form} readUsage={vi.fn()} readAccountUsage={readAccountUsage} selectAccount={selectAccount} t={t} />)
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
    expect(within(sidebarQuota()).getByText(en.accountSessionMain, { selector: `.${css.sidebarBadgeTag}` })).toBeTruthy()
    expect(within(sidebarQuota()).queryByText(en.sidebarFollowingAccount)).toBeNull()
    const callsBefore = readAccountUsage.mock.calls.length
    await act(async () => {
      fireEvent.click(within(sidebarQuota()).getByRole('button', { name: en.usageRefresh }))
    })
    expect(readAccountUsage.mock.calls.length).toBeGreaterThan(callsBefore)
  })

  it('stops sidebar polling on disable and restarts it after live settings and credential changes', async () => {
    const host = usageSettings({ usageDisplay: 'off', showSidebarQuota: true, accounts: twoAccounts, apiKeyEnv: 'ACCOUNT_A' })
    const changes = createSnapshotStore(0), read = vi.fn().mockResolvedValue(usage)
    await act(async () => { render(<SidebarQuota wide settings={host.form} credentialChanges={changes} readUsage={read} t={t} />) })
    expect(within(sidebarQuota()).getByText('Primary')).toBeTruthy()
    expect(read).toHaveBeenCalledOnce()
    await act(async () => { changes.set(1) })
    expect(read).toHaveBeenCalledTimes(2)
    await act(async () => { host.publish({ value: { showSidebarQuota: false } }) })
    expect(screen.queryByRole('group', { name: new RegExp(en.usageTitle) })).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
    await tick()
    expect(read).toHaveBeenCalledTimes(2)
    await act(async () => { host.publish({ value: { showSidebarQuota: true, enabled: false } }) })
    expect(screen.queryByRole('group', { name: new RegExp(en.usageTitle) })).toBeNull()
    await act(async () => { host.publish({ value: { showSidebarQuota: true, enabled: true } }) })
    expect(read).toHaveBeenCalledTimes(3)
    expect(within(sidebarQuota()).getAllByRole('progressbar')).toHaveLength(3)
  })

  it.each(['deepseek', 'opencode-go', 'dsh-opencode-go'])('keeps usage visible in always mode while using %s', async provider => {
    const host = usageSettings({ usageDisplay: 'always' })
    const store = directory(provider)
    const read = vi.fn().mockResolvedValue(usage)
    await act(async () => { render(<UsagePill settings={host.form} directory={store} readUsage={read} t={t} />) })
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
    // The real Host scope keeps getSnapshot/subscribe on the prototype, so a
    // reference handed over as a value loses `this`; the pill must call them on
    // the instance instead.
    expect(Object.hasOwn(host.form, 'getSnapshot')).toBe(false)
    expect(Object.hasOwn(host.form, 'subscribe')).toBe(false)
    const read = vi.fn().mockResolvedValue(usage)
    let unmount: () => void
    await act(async () => { ({ unmount } = render(<UsagePill settings={host.form} directory={directory('deepseek')} readUsage={read} t={t} />)) })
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
    await act(async () => { render(<UsagePill settings={host.form} directory={directory()} readUsage={read} t={t} />) })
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
    await act(async () => { render(<UsagePill settings={host.form} directory={selected} readUsage={read} t={t} />) })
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
    await act(async () => { render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')} readUsage={read} t={t} />) })
    await tick()
    expect(screen.queryByRole('button')).toBeNull()
    expect(read).not.toHaveBeenCalled()
  })

  it.each(['auto', 'always'] as const)('hides usage and stops polling when the plugin is disabled in %s mode', async usageDisplay => {
    const host = usageSettings({ usageDisplay, enabled: true })
    const read = vi.fn().mockResolvedValue(usage)
    await act(async () => { render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')} readUsage={read} t={t} />) })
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
    await act(async () => { render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')} readUsage={read} t={t} />) })
    await tick()
    expect(read).not.toHaveBeenCalled()
    expect(screen.queryByRole('button')).toBeNull()
    await act(async () => { host.publish({ status: 'ready' }) })
    expect(read).toHaveBeenCalledTimes(1)
  })

  it.each(['deepseek', 'opencode-go'])('shows plugin usage only on its route and stops polling when switching to %s', async otherProvider => {
    const store = directory(otherProvider)
    const read = vi.fn().mockResolvedValue(usage)
    render(<UsagePill settings={settings} directory={store} readUsage={read} t={t} />)
    expect(read).not.toHaveBeenCalled()
    await act(async () => { store.set({ ...store.getSnapshot(), current: { provider: 'dsh-opencode-go', model: 'deepseek-v4-pro' } }) })
    expect(trigger().textContent).toContain(percentageLabel(usage))
    // The label stays one string for accessibility and for textContent, but renders as addressable spans
    // for the narrow-composer tiers: reading (with a stale flag), two unit words and the
    // single account's name.
    expect(trigger().title).toBe(percentageLabel(usage) + defaultAccountSuffix)
    expect(trigger().querySelectorAll(`.${css.unit}`)).toHaveLength(2)
    expect(trigger().querySelector(`.${css.reading}`)?.hasAttribute('data-stale')).toBe(false)
    expect(trigger().querySelector(`.${css.stale}`)).toBeNull()
    expect(trigger().querySelector(`.${css.account}`)?.textContent).toBe(en.accountDefault)
    showDetails()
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
    await act(async () => { render(<UsagePill settings={settings} directory={store} readUsage={read} t={t} />) })
    showDetails()
    const lastUpdated = () => screen.getByText(new RegExp(`^${en.usageLastUpdated}`)).textContent
    const firstUpdated = lastUpdated()
    await tick()
    expect(trigger().textContent).toContain(percentageLabel(usage))
    expect(trigger().textContent).toContain(en.usageStaleShort)
    expect(trigger().title).toBe(`${percentageLabel(usage)} · ${en.usageStaleShort}${defaultAccountSuffix}`)
    expect(trigger().querySelector(`.${css.reading}`)?.getAttribute('data-stale')).toBe('')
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
    // The hung retry holds the refresh latch: while it is in flight, visibility changes
    // cannot stack another read onto it (asserted inside the ~30s latch window).
    await tick(29_000)
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(read).toHaveBeenCalledTimes(3)

    await act(async () => { finishRetry(updated) })
    expect(trigger().textContent).toContain(percentageLabel(updated))
    expect(trigger().textContent).not.toContain(en.usageStaleShort)
    expect(trigger().title).toBe(percentageLabel(updated) + defaultAccountSuffix)
    expect(trigger().querySelector(`.${css.stale}`)).toBeNull()
    expect(trigger().querySelector(`.${css.reading}`)?.hasAttribute('data-stale')).toBe(false)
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
    await act(async () => { render(<UsagePill settings={settings} directory={directory('dsh-opencode-go')} readUsage={read} t={t} />) })
    expect(trigger().textContent).toContain(percentageLabel(cached))
    await tick()
    expect(trigger().textContent).toContain(en.usageUnavailable)
    expect(trigger().textContent).not.toContain('%')
    expect(trigger().textContent).not.toContain(en.usageStaleShort)
    // The non-usage state carries no reading, no unit words and no stale segment.
    expect(trigger().querySelector(`.${css.reading}`)).toBeNull()
    expect(trigger().querySelector(`.${css.unit}`)).toBeNull()
    expect(trigger().querySelector(`.${css.stale}`)).toBeNull()
    showDetails()
    expect(screen.queryByRole('progressbar')).toBeNull()
    expect(screen.queryByText(en.usageStaleHint)).toBeNull()
    expect(screen.getByText(error.message)).toBeTruthy()
  })

  it('shows the reason for the first failure without inventing cached usage and allows retry', async () => {
    const read = vi.fn().mockRejectedValueOnce(usageError()).mockResolvedValue(usage)
    await act(async () => { render(<UsagePill settings={settings} directory={directory('dsh-opencode-go')} readUsage={read} t={t} />) })
    expect(trigger().textContent).toContain(en.usageUnavailable)
    expect(trigger().textContent).not.toContain(en.usageStaleShort)
    expect(trigger().title).toBe(trigger().textContent)
    expect(trigger().querySelector(`.${css.account}`)?.textContent).toBe(en.accountDefault)
    showDetails()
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
    await act(async () => { render(<UsagePill settings={settings} directory={directory('dsh-opencode-go')} readUsage={read} t={t} />) })
    await tick()
    expect(trigger().textContent).toContain(en.usageUnavailable)
    expect(trigger().textContent).not.toContain('%')
    expect(trigger().title).toBe(trigger().textContent)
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
    await act(async () => { render(<UsagePill settings={settings} directory={directory('dsh-opencode-go')} readUsage={read} t={t} />) })
    await tick()
    expect(read).not.toHaveBeenCalled()
    visibility.mockReturnValue('visible')
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    // While that read is in flight, a second visibility change cannot stack another read.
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
    await act(async () => { render(<UsagePill settings={settings} directory={directory('dsh-opencode-go')} readUsage={read} t={t} />) })
    expect(read).toHaveBeenCalledTimes(1)
    expect(trigger().textContent).toBe('…' + defaultAccountSuffix)
    // Just before the sentinel, the minute timer stays latched out behind the hung read.
    await tick(29_000)
    expect(read).toHaveBeenCalledTimes(1)
    // The ~30s sentinel frees the latch. No reading ever arrived, so the pill keeps its
    // loading glyph, marks itself stale internally and does not invent a failure; the
    // next minute cycle can recover.
    await tick(1_000)
    expect(read).toHaveBeenCalledTimes(1)
    expect(trigger().textContent).toBe('…' + defaultAccountSuffix)
    expect(trigger().hasAttribute('data-stale')).toBe(true)
    expect(screen.queryByText(en.usageUnavailable)).toBeNull()
    await tick(30_000)
    expect(read).toHaveBeenCalledTimes(2)
    expect(trigger().textContent).toBe(percentageLabel(updated) + defaultAccountSuffix)
    expect(trigger().hasAttribute('data-stale')).toBe(false)
  })

  it('keeps the last percentages and marks them stale when a refresh times out, clearing the mark on success', async () => {
    const read = vi.fn().mockResolvedValueOnce(usage)
      .mockImplementationOnce(() => new Promise<GoUsage>(() => {}))
      .mockResolvedValue(updated)
    await act(async () => { render(<UsagePill settings={settings} directory={directory('dsh-opencode-go')} readUsage={read} t={t} />) })
    expect(read).toHaveBeenCalledTimes(1)
    expect(trigger().textContent).toBe(percentageLabel(usage) + defaultAccountSuffix)
    // The minute cycle's read hangs; the 30s sentinel must flag the retained data stale
    // instead of leaving it indistinguishable from a fresh reading.
    await tick(60_000)
    expect(read).toHaveBeenCalledTimes(2)
    await tick(30_000)
    expect(read).toHaveBeenCalledTimes(2)
    expect(trigger().textContent).toBe(`${percentageLabel(usage)} · ${en.usageStaleShort}${defaultAccountSuffix}`)
    expect(trigger().title).toContain(en.usageStaleShort)
    expect(trigger().title).toContain(en.usageLastUpdated)
    expect(trigger().title).toMatch(/\d{1,2}:\d{2}/)
    expect(trigger().querySelector(`.${css.reading}`)?.getAttribute('data-stale')).toBe('')
    expect(trigger().hasAttribute('data-stale')).toBe(true)
    // A stale mark is not an error: no red failure copy and no cleared percentages.
    expect(screen.queryByText(en.usageUnavailable)).toBeNull()
    showDetails()
    expect(screen.getAllByRole('progressbar')).toHaveLength(3)
    expect(screen.getByRole('progressbar', { name: en.usage_weekly }).getAttribute('value')).toBe('10')
    expect(screen.getByText(new RegExp(`^${en.usageLastUpdated}`))).toBeTruthy()
    // The next minute cycle succeeds: fresh percentages replace the stale ones.
    await tick(30_000)
    expect(read).toHaveBeenCalledTimes(3)
    expect(trigger().textContent).toBe(percentageLabel(updated) + defaultAccountSuffix)
    expect(trigger().title).toBe(percentageLabel(updated) + defaultAccountSuffix)
    expect(trigger().hasAttribute('data-stale')).toBe(false)
    expect(trigger().querySelector(`.${css.stale}`)).toBeNull()
  })

  it('marks the sidebar quota stale instead of unavailable when a refresh times out, then recovers', async () => {
    const host = usageSettings({ showSidebarQuota: true })
    const read = vi.fn().mockResolvedValueOnce(usage)
      .mockImplementationOnce(() => new Promise<GoUsage>(() => {}))
      .mockResolvedValue(updated)
    await act(async () => { render(<SidebarQuota wide settings={host.form} readUsage={read} t={t} />) })
    expect(within(sidebarQuota()).getByRole('progressbar', { name: en.usage_weekly }).getAttribute('value')).toBe('10')
    await tick(60_000)
    expect(read).toHaveBeenCalledTimes(2)
    await tick(30_000)
    expect(read).toHaveBeenCalledTimes(2)
    // The old percentages stay, flagged stale: a timeout is not a red failure.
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
    await act(async () => { render(<UsagePill settings={settings} directory={directory('dsh-opencode-go')} readUsage={read} t={t} />) })
    expect(trigger().textContent).toContain(en.usageUnavailable)
    showDetails()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.usageRetry })) })
    expect(read).toHaveBeenCalledTimes(2)
    expect(screen.getByRole('button', { name: en.usageRefreshing }).disabled).toBe(true)
    // While the hung retry holds the latch, visibility refreshes cannot stack another read.
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(read).toHaveBeenCalledTimes(2)
    // At ~30s the sentinel frees the latch; the retry control revives and the next
    // manual refresh can be issued and lands.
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
    const view = render(<UsagePill settings={settings} directory={store} readUsage={readOld} t={t} />)
    await act(async () => { await Promise.resolve() })
    await tick()
    expect(readOld).toHaveBeenCalledTimes(2)

    await act(async () => { view.rerender(<UsagePill settings={settings} directory={store} readUsage={readNew} t={t} />) })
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
    await act(async () => { render(<UsagePill settings={settings} directory={directory('dsh-opencode-go')} readUsage={vi.fn().mockResolvedValue(levels)} t={t} />) })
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
    await act(async () => { render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')} readUsage={read} t={t} />) })
    // The name is part of the spoken label itself, so visible and accessible strings agree.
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
    await act(async () => { render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')} readUsage={read} t={t} />) })
    expect(trigger().textContent).toBe(`${en.usageUnavailable}${accountSuffix('Backup')}`)
    expect(trigger().title).toContain('Backup')
    expect(trigger().querySelector(`.${css.account}`)?.textContent).toBe('Backup')
    expect(trigger().querySelector(`.${css.reading}`)).toBeNull()
    expect(trigger().querySelector(`.${css.unit}`)).toBeNull()
  })

  it('shows the default account name even for a single legacy account', async () => {
    const host = usageSettings({ usageDisplay: 'always', apiKeyEnv: 'OPENCODE_API_KEY' })
    const read = vi.fn().mockResolvedValue(usage)
    await act(async () => { render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')} readUsage={read} t={t} />) })
    expect(trigger().textContent).toBe(percentageLabel(usage) + defaultAccountSuffix)
    expect(trigger().querySelector(`.${css.account}`)?.textContent).toBe(en.accountDefault)
  })

  it('shows a single named account on the composer pill', async () => {
    const host = usageSettings({ usageDisplay: 'always', accounts: [twoAccounts[0]!], apiKeyEnv: 'ACCOUNT_A' })
    const read = vi.fn().mockResolvedValue(usage)
    await act(async () => { render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')} readUsage={read} t={t} />) })
    expect(trigger().textContent).toBe(percentageLabel(usage) + accountSuffix('Primary'))
    expect(trigger().title).toContain('Primary')
    expect(trigger().querySelector(`.${css.account}`)?.textContent).toBe('Primary')
  })

  it('omits the account name when the roster is explicitly empty', async () => {
    const host = usageSettings({ usageDisplay: 'always', accounts: [], apiKeyEnv: 'OPENCODE_API_KEY' })
    const read = vi.fn().mockResolvedValue(usage)
    await act(async () => { render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')} readUsage={read} t={t} />) })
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
    await act(async () => { render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')} readUsage={read} t={t} selectAccount={vi.fn()} />) })
    showDetails()
    expect(within(openPanel()).getByText('Primary')).toBeTruthy()
    expect(within(openPanel()).getByText(en.accountSessionMain)).toBeTruthy()
    expect(within(openPanel()).getByRole('button', { name: new RegExp(en.accountSwitchAction) })).toBeTruthy()
    // The removed explainer must not come back, and the native <select> is gone with it.
    expect(within(openPanel()).queryByText(/refreshes every minute/)).toBeNull()
    expect(within(openPanel()).queryByRole('combobox')).toBeNull()
    // One account leaves nothing to choose, so no drill-down is offered.
    cleanup()
    const single = usageSettings({ usageDisplay: 'always', accounts: [twoAccounts[0]!], apiKeyEnv: 'ACCOUNT_A' })
    await act(async () => { render(<UsagePill settings={single.form} directory={directory('dsh-opencode-go')} readUsage={read} t={t} selectAccount={vi.fn()} />) })
    showDetails()
    expect(within(openPanel()).queryByRole('button', { name: new RegExp(en.accountSwitchAction) })).toBeNull()
  })

  it('switches the spending account through the drill-down list and returns to the reading', async () => {
    const host = writableSettings()
    const read = vi.fn().mockResolvedValue(usage)
    const selectAccount = vi.fn().mockResolvedValue(true)
    await act(async () => { render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')} readUsage={read} t={t} selectAccount={selectAccount} />) })
    showDetails()
    fireEvent.click(switchButton())
    const list = screen.getByRole('listbox', { name: en.accountSwitchTitle })
    const options = within(list).getAllByRole('option')
    expect(options.map(option => option.textContent)).toEqual(['Primary', 'Backup'])
    expect(options[0]!.getAttribute('aria-selected')).toBe('true')
    expect(options[1]!.getAttribute('aria-selected')).toBe('false')
    // The choice is the user's own; the copy says the order still lives in Settings.
    expect(screen.getByText(en.accountSwitchHint)).toBeTruthy()
    await act(async () => { fireEvent.click(options[1]!) })
    expect(selectAccount).toHaveBeenCalledWith('ACCOUNT_B')
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(within(openPanel()).getAllByRole('progressbar')).toHaveLength(3)
    // The activated option is gone; focus must land back on the trigger.
    expect(document.activeElement).toBe(trigger())
  })

  it('keeps the list open with the failure notice when the host refuses the switch', async () => {
    const host = writableSettings()
    const selectAccount = vi.fn().mockRejectedValue(new Error('settings are read-only'))
    await act(async () => { render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')} readUsage={vi.fn().mockResolvedValue(usage)} t={t} selectAccount={selectAccount} />) })
    showDetails()
    fireEvent.click(switchButton())
    const options = within(screen.getByRole('listbox', { name: en.accountSwitchTitle })).getAllByRole('option')
    await act(async () => { fireEvent.click(options[1]!) })
    expect(screen.getByRole('alert').textContent).toBe(en.accountSwitchFailed)
    expect(screen.getByRole('listbox', { name: en.accountSwitchTitle })).toBeTruthy()
    expect(document.activeElement).toBe(trigger())
  })

  it('walks the account list with the arrow keys, Home and End, and restores the trigger on Escape', async () => {
    const host = writableSettings()
    await act(async () => { render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')} readUsage={vi.fn().mockResolvedValue(usage)} t={t} selectAccount={vi.fn()} />) })
    showDetails()
    fireEvent.click(switchButton())
    const list = screen.getByRole('listbox', { name: en.accountSwitchTitle })
    const options = within(list).getAllByRole('option')
    // Roving tabindex: the selected account is the list's single Tab stop.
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
    // Escape steps back to the reading; the panel itself stays open but focus returns
    // to the trigger instead of falling to the document body.
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(openPanel()).toBeTruthy()
    expect(document.activeElement).toBe(trigger())
    expect(within(openPanel()).getAllByRole('progressbar')).toHaveLength(3)
  })

  it('moves focus into the panel and wires the trigger to it with aria-controls', async () => {
    const host = writableSettings()
    await act(async () => { render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')} readUsage={vi.fn().mockResolvedValue(usage)} t={t} selectAccount={vi.fn()} />) })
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
    // The first action of the reading view (the account drill-down) takes focus.
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: new RegExp(en.accountSwitchAction) }))
  })

  it('returns focus to the trigger when the panel closes from Escape or an outside click', async () => {
    const host = usageSettings({ usageDisplay: 'always' })
    await act(async () => { render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')} readUsage={vi.fn().mockResolvedValue(usage)} t={t} />) })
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
    // Clicking another focusable control (e.g. composer textarea) closes the panel
    // without stealing focus back to the quota trigger.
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

  it('focuses the current account when the drill-down opens and restores the trigger from its back button', async () => {
    const host = writableSettings('ACCOUNT_B')
    await act(async () => { render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')} readUsage={vi.fn().mockResolvedValue(usage)} t={t} selectAccount={vi.fn()} />) })
    showDetails()
    fireEvent.click(switchButton())
    const options = within(openPanel()).getAllByRole('option')
    const selected = options.find(option => option.getAttribute('aria-selected') === 'true')!
    expect(selected.textContent).toBe('Backup')
    expect(document.activeElement).toBe(selected)
    expect(selected.tabIndex).toBe(0)
    for (const option of options) if (option !== selected) expect(option.tabIndex).toBe(-1)
    fireEvent.click(within(openPanel()).getByRole('button', { name: en.accountSwitchBack }))
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(within(openPanel()).getAllByRole('progressbar')).toHaveLength(3)
    expect(document.activeElement).toBe(trigger())
  })

  it('opens the shared analytics dialog from the expanded panel', async () => {
    const host = usageSettings({ usageDisplay: 'always' })
    const analytics = vi.fn(async (query: AnalyticsQuery) => createAnalyticsReport(query))
    await act(async () => {
      render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')} readUsage={vi.fn().mockResolvedValue(usage)}
        readAnalytics={analytics} t={t} />)
    })
    showDetails()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.analyticsOpen })) })
    expect(screen.getByRole('dialog', { name: en.analyticsTitle })).toBeTruthy()
    expect(analytics).toHaveBeenCalledTimes(1)
  })

  it('keeps the analytics dialog open when a credential revision bump remounts the pill', async () => {
    const host = usageSettings({ usageDisplay: 'always' })
    const credentials = createSnapshotStore<number>(0)
    const analytics = vi.fn(async (query: AnalyticsQuery) => createAnalyticsReport(query))
    await act(async () => {
      render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')} readUsage={vi.fn().mockResolvedValue(usage)}
        readAnalytics={analytics} t={t} credentialChanges={credentials} />)
    })
    showDetails()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.analyticsOpen })) })
    expect(screen.getByRole('dialog', { name: en.analyticsTitle })).toBeTruthy()
    expect(analytics).toHaveBeenCalledTimes(1)
    // Keep the modal open, but replace its content identity so the new key cannot
    // continue showing the previous credential's workspace report.
    await act(async () => { credentials.set(1) })
    expect(screen.getByRole('dialog', { name: en.analyticsTitle })).toBeTruthy()
    expect(analytics).toHaveBeenCalledTimes(2)
  })

  it('opens the console page from the expanded panel when the host offers it', async () => {
    const host = usageSettings({ usageDisplay: 'always' })
    const analytics = vi.fn(async (query: AnalyticsQuery) => createAnalyticsReport(query))
    const openUsagePage = vi.fn(() => true)
    await act(async () => {
      render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')} readUsage={vi.fn().mockResolvedValue(usage)}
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
      render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')} readUsage={read} t={t} />)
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
      render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')} readUsage={vi.fn().mockResolvedValue(usage)}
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
        readUsage={vi.fn().mockResolvedValue(usage)} t={t} />)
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
        readUsage={vi.fn().mockResolvedValue(usage)} t={t} />)
    })
    expect(trigger().querySelector(`.${css.account}`)?.textContent).toBe('Account 2')
    expect(trigger().textContent).not.toContain('+9')
    expect(trigger().textContent).not.toContain('9+')
  })

  it('uses the Native Host-following palette by default in the pill and its popover', async () => {
    document.body.removeAttribute('data-ds-dark-theme')
    const host = usageSettings({ usageDisplay: 'always' })
    await act(async () => {
      render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')}
        readUsage={vi.fn().mockResolvedValue(usage)} t={t} />)
    })
    const root = trigger().parentElement as HTMLElement
    expect(root.style.getPropertyValue('--go-bg')).toBe(GO_THEME_TOKENS.native.light.bg)
    showDetails()
    expect(within(openPanel()).queryByRole('group', { name: /^(Theme|主题)$/ })).toBeNull()
    expect(openPanel().querySelector('[data-theme]')).toBeNull()
    await act(async () => {
      document.body.setAttribute('data-ds-dark-theme', '')
      await Promise.resolve()
    })
    expect(root.style.getPropertyValue('--go-bg')).toBe(GO_THEME_TOKENS.native.dark.bg)
    expect(openPanel()).toBeTruthy()
    document.body.removeAttribute('data-ds-dark-theme')
  })

  it('uses the saved Classic selection in the pill instead of the Native default', async () => {
    document.body.removeAttribute('data-ds-dark-theme')
    const host = usageSettings({ usageDisplay: 'always', appearanceTheme: 'classic' })
    await act(async () => {
      render(<UsagePill settings={host.form} directory={directory('dsh-opencode-go')}
        readUsage={vi.fn().mockResolvedValue(usage)} t={t} />)
    })
    const root = trigger().parentElement as HTMLElement
    expect(root.style.getPropertyValue('--go-bg')).toBe(GO_THEME_TOKENS.classic.light.bg)
    expect(root.style.getPropertyValue('--go-display-font')).toContain('Anthropic Serif')
    showDetails()
    expect(openPanel()).toBeTruthy()
  })

  it('shows remaining estimated calls only for the currently selected Go model and halves during 2x peak hours', async () => {
    vi.setSystemTime(Date.parse('2026-11-16T05:00:00Z'))
    const readModels = vi.fn().mockResolvedValue({
      stale: false,
      models: [
        {
          id: 'kimi-k3', name: 'Kimi K3', source: 'go',
          price: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3 },
          goMonthlyUsage: { go: 15, 'go-plus': 60, 'go-teams': 20 },
        },
        {
          id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro', source: 'go',
          price: { input: 0.66, output: 1.98, cacheRead: 0.022, cacheWrite: 0 },
          goMonthlyUsage: { go: 15, 'go-plus': 60, 'go-teams': 20 },
          pricingMultipliers: [{
            when: { utc_days: { in: ['mon'] }, utc_hours: { gte: '01:00', lt: '04:00' } },
            factor: 2,
          }],
        },
      ],
    })
    await act(async () => {
      render(<UsagePill settings={settings} directory={directory('dsh-opencode-go')}
        readUsage={vi.fn().mockResolvedValue(usage)} readModels={readModels} t={t} />)
    })
    await act(async () => {
      fireEvent.click(trigger())
      await Promise.resolve()
    })
    expect(readModels).toHaveBeenCalledOnce()
    expect(screen.getByText('DeepSeek V4 Pro')).toBeTruthy()
    expect(screen.queryByText('Kimi K3')).toBeNull()
    const offPeakBadge = screen.getByText('Off-peak')
    expect(offPeakBadge.getAttribute('title')).toBe('Off-peak hours (1× standard usage).')
    expect(screen.getByText('~1,190 calls left')).toBeTruthy()

    cleanup()
    vi.setSystemTime(Date.parse('2026-11-16T02:00:00Z')) // Monday 02:00 UTC -> peak 2x active
    await act(async () => {
      render(<UsagePill settings={settings} directory={directory('dsh-opencode-go')}
        readUsage={vi.fn().mockResolvedValue(usage)} readModels={readModels} t={t} />)
    })
    await act(async () => {
      fireEvent.click(trigger())
      await Promise.resolve()
    })
    const peakBadge = screen.getByText('Peak')
    expect(peakBadge.getAttribute('title')).toBe('Peak hours (2× usage): estimated remaining calls are reduced accordingly.')
    expect(screen.getByText('~595 calls left')).toBeTruthy()

    // Flat-rate model without peak multipliers shows neither Peak nor Off-peak.
    cleanup()
    const flatDirectory = createSnapshotStore<ModelDirectoryState>({
      current: { provider: 'dsh-opencode-go', model: 'kimi-k3' }, routable: true,
      groups: [], failures: [], status: 'ready', error: null,
    })
    await act(async () => {
      render(<UsagePill settings={settings} directory={flatDirectory}
        readUsage={vi.fn().mockResolvedValue(usage)} readModels={readModels} t={t} />)
    })
    await act(async () => {
      fireEvent.click(trigger())
      await Promise.resolve()
    })
    expect(screen.getByText('Kimi K3')).toBeTruthy()
    expect(screen.queryByText('Peak')).toBeNull()
    expect(screen.queryByText('Off-peak')).toBeNull()
  })
})

describe('Native and Classic presentation', () => {
  beforeEach(() => { localStorage.clear(); document.body.removeAttribute('data-ds-dark-theme') })

  afterEach(() => { cleanup(); localStorage.clear(); document.body.removeAttribute('data-ds-dark-theme') })

  it('exposes two visual themes in two Host schemes and carries every token into the style', () => {
    expect(Object.keys(GO_THEME_TOKENS).sort()).toEqual(['classic', 'native'])
    const style = themeStyle(GO_THEME_TOKENS.native.dark) as Record<string, string>
    const properties = {
      bg: '--go-bg', surface: '--go-surface', surface2: '--go-surface-2', border: '--go-border',
      text: '--go-text', muted: '--go-muted', accent: '--go-accent', accent2: '--go-accent-2',
      success: '--go-success', warning: '--go-warning', danger: '--go-danger',
    } as const
    for (const [key, property] of Object.entries(properties)) {
      expect(style[property]).toBe(GO_THEME_TOKENS.native.dark[key as keyof typeof properties])
    }
    expect(style['--go-number-font']).toContain('monospace')
  })

  function Probe({ theme }: { theme?: OpencodeGoTheme }) {
    const tokens = useGoThemeTokens(theme)
    return <span data-testid="probe" data-bg={tokens.bg} data-accent={tokens.accent} data-display-font={tokens.displayFont} />
  }

  it('ignores a legacy skin preference and follows the Host light/dark attribute in both directions', async () => {
    localStorage.setItem('dsh-opencode-go.theme', 'warm-sand')
    const write = vi.spyOn(Storage.prototype, 'setItem')
    render(<Probe />)
    const probe = screen.getByTestId('probe')
    expect(probe.getAttribute('data-bg')).toBe(GO_THEME_TOKENS.native.light.bg)
    await act(async () => {
      document.body.setAttribute('data-ds-dark-theme', '')
      await Promise.resolve()
    })
    expect(probe.getAttribute('data-bg')).toBe(GO_THEME_TOKENS.native.dark.bg)
    expect(probe.getAttribute('data-accent')).toBe(GO_THEME_TOKENS.native.dark.accent)
    await act(async () => {
      document.body.removeAttribute('data-ds-dark-theme')
      await Promise.resolve()
    })
    expect(probe.getAttribute('data-bg')).toBe(GO_THEME_TOKENS.native.light.bg)
    expect(write).not.toHaveBeenCalled()
    write.mockRestore()
  })

  it('selects Classic explicitly without reading or writing a legacy local preference', async () => {
    render(<Probe theme="classic" />)
    const probe = screen.getByTestId('probe')
    expect(probe.getAttribute('data-bg')).toBe(GO_THEME_TOKENS.classic.light.bg)
    expect(probe.getAttribute('data-display-font')).toContain('Anthropic Serif')
    await act(async () => {
      document.body.setAttribute('data-ds-dark-theme', '')
      await Promise.resolve()
    })
    expect(probe.getAttribute('data-bg')).toBe(GO_THEME_TOKENS.classic.dark.bg)
    expect(probe.getAttribute('data-accent')).toBe(GO_THEME_TOKENS.classic.dark.accent)
  })
})
