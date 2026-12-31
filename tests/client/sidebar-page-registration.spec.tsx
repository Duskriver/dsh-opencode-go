import { afterEach, describe, expect, it, vi } from 'vitest'
import { type ComponentType, useSyncExternalStore } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { apply, inject as clientInject, PAGE_PANEL_ID, PAGE_SIDEBAR_ORDER } from '../../src/client/index.ts'
import { pageTabStore, setPageTab } from '../../src/client/pages/nav.ts'
import { GoPage } from '../../src/client/pages/Page.tsx'
import { GoRowIcon } from '../../src/client/GoMark.tsx'
import { OpencodeGoSection, type OpencodeGoSectionProps } from '../../src/client/settings/Section.tsx'
import { bindSnapshotSelector, testHostTheme, createAnalyticsReport, createConfigForm, defaultClientSettings } from '../support/client.ts'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ModelDirectoryState } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type { AnalyticsQuery } from '../../src/shared/contracts.ts'
import type { OpencodeGoSectionController, OpencodeGoSettings } from '../../src/client/settings/controller.ts'
import type { UsagePillProps } from '../../src/client/usage/UsagePill.tsx'
import { en } from '../../src/client/i18n/index.ts'

afterEach(() => { cleanup(); setPageTab('overview') })

type AnyContext = Record<string, unknown>

interface Registered {
  options: Record<string, unknown>
  component: unknown
  disposed: boolean
  dispose: ReturnType<typeof vi.fn>
}

interface Harness {
  ctx: AnyContext
  settings: ReturnType<typeof createConfigForm<OpencodeGoSettings>>
  slotsRegister: ReturnType<typeof vi.fn>
  slotsInject: ReturnType<typeof vi.fn>
  selectPanel: ReturnType<typeof vi.fn>
  panelInfo: { activePanelId: string | null }
  registrations(): Registered[]
  registration(name: string): Registered | undefined
  liveRegistrationNames(): string[]
  events: string[]
  setSidebarEntry(on: boolean): void
  dispose(): Promise<void>
}

function harness(options: { installSidebar?: boolean; sidebarEntry?: boolean; usage?: boolean } = {}): Harness {
  const installSidebar = options.installSidebar !== false
  const initial = { ...defaultClientSettings, sidebarEntry: options.sidebarEntry ?? true }
  const settings = createConfigForm<OpencodeGoSettings>(initial)
  settings.publish({ status: 'ready', writable: true, value: initial, base: {}, user: {} })
  const effects: unknown[] = []
  const events: string[] = []
  const listeners = new Set<(ref: string) => void>()
  const calls: Registered[] = []
  const panelInfo = { activePanelId: null as string | null }
  const selectPanel = vi.fn((id: string | null) => {
    events.push('select:' + String(id))
    panelInfo.activePanelId = id
  })
  const layout = { panelInfo: { getSnapshot: () => ({ activePanelId: panelInfo.activePanelId }), subscribe: () => () => {} }, selectPanel }
  const slotsRegister = vi.fn((opts: Record<string, unknown>, component: unknown) => {
    const record: Registered = { options: opts, component, disposed: false, dispose: vi.fn() }
    record.dispose.mockImplementation(() => {
      record.disposed = true
      events.push('dispose:' + String(opts.name))
    })
    calls.push(record)
    return record.dispose
  })
  const slotsInject = vi.fn((slot: string, install: () => unknown) => {
    if (slot === 'settings.section.icon' || slot === 'conversation.input.model.label') return () => {}
    if (slot === 'sidebar.panellist' && !installSidebar) return () => {}
    const stop = install()
    // The current slot registry attaches each injection to the caller's fiber.
    effects.push(stop)
    return stop
  })
  const analyticsRead = vi.fn(async (query: AnalyticsQuery) => ({ ok: true, value: createAnalyticsReport(query) }))
  const directory = createSnapshotStore<ModelDirectoryState>({
    current: { provider: 'dsh-opencode-go', model: 'alpha' }, routable: true,
    groups: [], failures: [], status: 'ready', error: null,
  })
  const window = { status: 'ok' as const, percent: 0, resetsAt: '2026-11-13T08:00:00Z' }
  const usage = { rolling: window, weekly: window, monthly: window }
  const ctx: AnyContext = {
    ...testHostTheme(),
    layout,
    configForms: { get: vi.fn(() => settings.form) },
    inject: (services: string[], install: (ready: unknown) => void) => {
      const ready = services.every(path => path.split('.').reduce<unknown>((value, key) =>
        value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined, ctx))
      if (ready) install(ctx)
    },
    effect: (install: () => unknown) => { effects.push(install()); return () => {} },
    locale: { register: vi.fn(() => () => {}), getLocale: () => ({ active: 'en' }), bind: () => (key: keyof typeof en) => en[key] },
    remote: {
      $mount: vi.fn(async () => () => {}),
      $on: vi.fn((_event: string, listener: (ref: string) => void) => { listeners.add(listener); return () => listeners.delete(listener) }),
      opencodeGoModels: { read: vi.fn(async () => ({ ok: true, value: { models: [], stale: false } })) },
      opencodeGoAccounts: {
        execute: vi.fn(async () => ({ ok: true, value: 'applied' })),
        readPool: vi.fn(async () => ({ ok: true, value: { accounts: [], eligibleRefs: [], configuredCount: 0, ready: false } })),
      },
      opencodeGoAnalytics: { read: analyticsRead },
      credentials: { describe: vi.fn(async () => ({ ok: true, value: {} })) },
      llm: { discoverModels: vi.fn(async () => ({ ok: true, value: [] })) },
      ...options.usage === false ? {} : {
        opencodeGoUsage: {
          read: vi.fn(async () => ({ ok: true, value: usage })),
          readAccount: vi.fn(async () => ({ ok: true, value: usage })),
        },
      },
    },
    slots: { inject: slotsInject, register: slotsRegister },
    modelDirectories: { directoryFor: () => ({ store: directory }) },
  }
  const registration = (name: string): Registered | undefined =>
    [...calls].reverse().find(entry => entry.options.name === name)
  const harness: Harness = {
    ctx, settings, slotsRegister, slotsInject, selectPanel, panelInfo, events,
    registrations: () => calls,
    registration,
    liveRegistrationNames: () => calls.filter(entry => !entry.disposed).map(entry => String(entry.options.name)),
    setSidebarEntry: on => {
      const value = settings.form.getSnapshot().value ?? {}
      settings.publish({ value: { ...value, sidebarEntry: on } })
    },
    dispose: async () => {
      for (const effect of effects.splice(0).reverse()) {
        const dispose = await effect
        if (typeof dispose === 'function') dispose()
      }
    },
  }
  return harness
}

function pillProps(host: Harness): UsagePillProps {
  const pill = host.registration('conversation.input.right')
  expect(pill?.options.id).toBe('opencode-go-usage')
  return (pill!.options.inject as (session: string) => UsagePillProps)('session-a')
}

function sectionFace(host: Harness): { openPage?: (tab?: 'overview' | 'models' | 'usage') => void } {
  const section = host.registration('settings.section')
  expect(section?.options.id).toBe('opencode-go')
  return (section!.options.inject as () => { openPage?: (tab?: 'overview' | 'models' | 'usage') => void })()
}

describe('console page slot contract', () => {
  it('registers the composer when its session usage namespace arrives late', async () => {
    const host = harness()
    try {
      const ctx = host.ctx
      const original = ctx.inject as (names: string[], mount: (scope: unknown) => void) => void
      let ready!: () => void
      ctx.inject = (names: string[], mount: (scope: unknown) => void) => {
        if (names.includes('remote.opencodeGoSessionUsage')) ready = () => mount(ctx)
        else original(names, mount)
      }
      apply(ctx as never)
      expect(host.registration('conversation.composer.dock')).toBeUndefined()
      const read = vi.fn(async () => ({ ok: true, value: { sessionId: 's' } }))
      Object.assign(ctx.remote as object, { opencodeGoSessionUsage: { read } })
      ready()
      const registration = host.registration('conversation.composer.dock')!
      const props = (registration.options.inject as (id: string) => { readSessionUsage: (id: string) => Promise<unknown> })('s')
      expect(await props.readSessionUsage('s')).toEqual({ sessionId: 's' })
      expect(read).toHaveBeenCalledWith('s')
    } finally { await host.dispose() }
  })

  it('shares native section navigation across the registered shortcuts without opening a panel', async () => {
    const host = harness({ sidebarEntry: false })
    const open = vi.fn()
    host.ctx.get = (key: string) => key === 'settingsNavigation' ? { open } : undefined
    try {
      apply(host.ctx as never)
      const Bundle = host.registration('plugins.bundle.settings')!.component as ComponentType<{
        subject: { kind: 'bundle'; pkg: { name: string } }
      }>
      const Models = host.registration('settings.models.footer')!.component as ComponentType
      const sidebar = host.registration('sidebar.footer.action')!
      const { openSettings } = (sidebar.options.inject as () => { openSettings: () => Promise<boolean> })()
      const section = host.registration('settings.section')!
      const face = (section.options.inject as () => ReturnType<OpencodeGoSectionController['inject']> & OpencodeGoSectionProps)()
      await act(async () => {
        render(<>
          <Bundle subject={{ kind: 'bundle', pkg: { name: 'dsh-opencode-go' } }} />
          <Models />
          <div role="dialog"><OpencodeGoSection {...face} useOpencodeGo={bindSnapshotSelector(face.hooks.opencodeGo)} /></div>
        </>)
      })
      await act(async () => { fireEvent.click(screen.getByText(en.bundleSettingsAdvancedHint)) })
      expect(document.querySelector<HTMLElement>('[id^="opencode-go-tab-advanced-"]')?.getAttribute('aria-selected')).toBe('true')
      await act(async () => { expect(await openSettings()).toBe(true) })
      expect(document.querySelector<HTMLElement>('[id^="opencode-go-tab-overview-"]')?.getAttribute('aria-selected')).toBe('true')
      fireEvent.click(screen.getByText(en.modelsEntryOpen))
      expect(open.mock.calls).toEqual(Array(3).fill([{ section: 'opencode-go' }]))
      expect(host.selectPanel).not.toHaveBeenCalled()
    } finally { await host.dispose() }
  })

  it('keeps the top-level client inject list unchanged', () => {
    expect(clientInject).toEqual(['slots', 'locale', 'remote', 'remote.credentials', 'theme'])
  })

  it('registers the sidebar row and the main panel as one pair under the same id', async () => {
    const host = harness()
    try {
      apply(host.ctx as never)
      expect(host.slotsInject).toHaveBeenCalledWith('sidebar.panellist', expect.any(Function))
      expect(host.slotsInject).not.toHaveBeenCalledWith('conversation.input.model.label', expect.any(Function))
      const main = host.registration('main')
      const row = host.registration('sidebar.panellist')
      expect(main?.options.key).toBe(PAGE_PANEL_ID)
      expect(row?.options.id).toBe(PAGE_PANEL_ID)
      expect(row?.options.order).toBe(PAGE_SIDEBAR_ORDER)
      expect(typeof row?.options.label).toBe('function')
      expect((row!.options.label as () => string)()).toBe(en.navLabel)
      expect(typeof row?.options.locale).toBe('string')
      expect(main?.component).toBe(GoPage)
      expect(row?.component).toBe(GoRowIcon)
      const injected = (main!.options.inject as () => Record<string, unknown>)()
      expect(typeof (injected.readers as { readAnalytics?: unknown }).readAnalytics).toBe('function')
      expect(typeof injected.openPage).toBe('function')
      expect(host.liveRegistrationNames()).toEqual(expect.arrayContaining([
        'main', 'sidebar.panellist', 'settings.section', 'plugins.bundle.settings',
      ]))
    } finally { await host.dispose() }
  })

  it('leaves the pair out by default while the settings section and the pill stay', async () => {
    const host = harness({ sidebarEntry: false })
    try {
      apply(host.ctx as never)
      const live = host.liveRegistrationNames()
      expect(live).not.toContain('main')
      expect(live).not.toContain('sidebar.panellist')
      expect(live).toContain('settings.section')
      expect(pillProps(host).openUsagePage!()).toBe(false)
      expect(host.selectPanel).not.toHaveBeenCalled()
      expect(pageTabStore.getSnapshot()).toBe('overview')
      expect(sectionFace(host).openPage).toBeUndefined()
    } finally { await host.dispose() }
  })

  it('registers both halves when the opt-in is switched on', async () => {
    const host = harness({ sidebarEntry: false })
    try {
      apply(host.ctx as never)
      expect(host.liveRegistrationNames()).not.toContain('main')
      host.setSidebarEntry(true)
      const main = host.registration('main')
      const row = host.registration('sidebar.panellist')
      expect(main?.options.key).toBe(PAGE_PANEL_ID)
      expect(row?.options.id).toBe(PAGE_PANEL_ID)
      expect(main?.disposed).toBe(false)
      expect(row?.disposed).toBe(false)
      expect(host.registrations().filter(entry => entry.options.name === 'main')).toHaveLength(1)
      expect(typeof sectionFace(host).openPage).toBe('function')
    } finally { await host.dispose() }
  })

  it('leaves the active page and disposes both halves when the opt-in is switched off', async () => {
    const host = harness()
    try {
      apply(host.ctx as never)
      expect(host.registration('main')).toBeTruthy()
      host.panelInfo.activePanelId = PAGE_PANEL_ID
      host.events.splice(0)
      host.setSidebarEntry(false)
      expect(host.selectPanel).toHaveBeenCalledWith(null)
      expect(host.liveRegistrationNames()).not.toContain('main')
      expect(host.liveRegistrationNames()).not.toContain('sidebar.panellist')
      expect(host.liveRegistrationNames()).toContain('settings.section')
      expect(host.events).toEqual(['select:null', 'dispose:sidebar.panellist', 'dispose:main'])
    } finally { await host.dispose() }
  })

  it('does not touch the panel selection when another panel is open on switch-off', async () => {
    const host = harness()
    try {
      apply(host.ctx as never)
      host.panelInfo.activePanelId = 'settings'
      host.events.splice(0)
      host.setSidebarEntry(false)
      expect(host.selectPanel).not.toHaveBeenCalled()
      expect(host.liveRegistrationNames()).not.toContain('main')
      expect(host.events).toEqual(['dispose:sidebar.panellist', 'dispose:main'])
    } finally { await host.dispose() }
  })

  it('offers openPage from the settings section only while the pair is registered', async () => {
    const host = harness()
    try {
      apply(host.ctx as never)
      const face = sectionFace(host)
      expect(typeof face.openPage).toBe('function')
      face.openPage!('models')
      expect(host.selectPanel).toHaveBeenCalledWith(PAGE_PANEL_ID)
      expect(pageTabStore.getSnapshot()).toBe('models')
      host.setSidebarEntry(false)
      expect(sectionFace(host).openPage).toBeUndefined()
    } finally { await host.dispose() }
  })

  it('reports the pill navigation miss when the page is unregistered and true when it is', async () => {
    const host = harness({ sidebarEntry: false })
    try {
      apply(host.ctx as never)
      const off = pillProps(host)
      expect(typeof off.openUsagePage).toBe('function')
      expect(off.openUsagePage!()).toBe(false)
      expect(host.selectPanel).not.toHaveBeenCalled()
      expect(pageTabStore.getSnapshot()).toBe('overview')
      host.setSidebarEntry(true)
      const on = pillProps(host)
      expect(on.openUsagePage!()).toBe(true)
      expect(host.selectPanel).toHaveBeenCalledExactlyOnceWith(PAGE_PANEL_ID)
      expect(pageTabStore.getSnapshot()).toBe('usage')
      host.setSidebarEntry(false)
      expect(pillProps(host).openUsagePage!()).toBe(false)
    } finally { await host.dispose() }
  })

  it('never registers the pair when the host lacks the sidebar.panellist slot', async () => {
    const host = harness({ installSidebar: false, sidebarEntry: false })
    try {
      apply(host.ctx as never)
      host.setSidebarEntry(true)
      const live = host.liveRegistrationNames()
      expect(live).not.toContain('main')
      expect(live).not.toContain('sidebar.panellist')
      expect(live).toContain('settings.section')
      expect(sectionFace(host).openPage).toBeUndefined()
      expect(pillProps(host).openUsagePage!()).toBe(false)
      expect(host.selectPanel).not.toHaveBeenCalled()
    } finally { await host.dispose() }
  })

  it('opens the usage tab from the composer pill and from the settings section', async () => {
    const host = harness()
    try {
      apply(host.ctx as never)
      const pill = pillProps(host)
      expect(typeof pill.openUsagePage).toBe('function')
      expect(pill.openUsagePage!()).toBe(true)
      expect(pageTabStore.getSnapshot()).toBe('usage')
      expect(host.selectPanel).toHaveBeenCalledWith(PAGE_PANEL_ID)

      host.selectPanel.mockClear()
      setPageTab('overview')
      sectionFace(host).openPage!()
      expect(host.selectPanel).toHaveBeenCalledWith(PAGE_PANEL_ID)
      expect(pageTabStore.getSnapshot()).toBe('overview')
    } finally { await host.dispose() }
  })

  it('leaves the page before disposing the panel and the row on fiber teardown', async () => {
    const host = harness()
    apply(host.ctx as never)
    host.panelInfo.activePanelId = PAGE_PANEL_ID
    host.events.splice(0)
    await host.dispose()
    expect(host.selectPanel).toHaveBeenCalledWith(null)
    expect(host.events).toContain('dispose:settings.models.footer')
    expect(host.events.filter(event => /^(select:|dispose:sidebar\.panellist|dispose:main)/.test(event)))
      .toEqual(['select:null', 'dispose:sidebar.panellist', 'dispose:main'])
  })

  it('withdraws the models card together with the settings section when the island arrives late', async () => {
    vi.useFakeTimers()
    delete (globalThis as Record<string, unknown>).__dshGoIsland
    const host = harness()
    try {
      apply(host.ctx as never)
      expect(host.liveRegistrationNames()).toEqual(expect.arrayContaining([
        'settings.section',
        'settings.models.footer',
        'plugins.bundle.settings',
      ]))
      ;(globalThis as Record<string, unknown>).__dshGoIsland = {}
      await vi.advanceTimersByTimeAsync(100)
      expect(host.registration('settings.section')?.disposed).toBe(true)
      expect(host.registration('settings.models.footer')?.disposed).toBe(true)
      expect(host.registration('plugins.bundle.settings')?.disposed).toBe(true)
      expect(host.liveRegistrationNames()).toEqual([])
      host.setSidebarEntry(false)
      host.setSidebarEntry(true)
      expect(host.liveRegistrationNames()).toEqual([])
    } finally {
      delete (globalThis as Record<string, unknown>).__dshGoIsland
      vi.useRealTimers()
      await host.dispose()
    }
  })

  it('reactively updates the Open full page button in Settings even when inject() is cached once by rootInjectCache', async () => {
    const host = harness({ sidebarEntry: false })
    try {
      apply(host.ctx as never)
      const section = host.registration('settings.section')!
      // Mirror @deepseek-ai/dsh-client-ui-renderer rootInjectCache: inject() runs once and is cached forever.
      const cachedInjected = (section.options.inject as () => OpencodeGoSectionProps & { hooks: { opencodeGo: unknown } })()
      const opencodeGo = cachedInjected.hooks.opencodeGo as { getSnapshot: () => unknown; subscribe: (fn: () => void) => () => void }
      const useOpencodeGo = <R,>(selector: (s: unknown) => R) =>
        selector(useSyncExternalStore(opencodeGo.subscribe, opencodeGo.getSnapshot, opencodeGo.getSnapshot))
      await act(async () => {
        render(<OpencodeGoSection {...cachedInjected} useOpencodeGo={useOpencodeGo as never} />)
      })
      expect(screen.queryByRole('button', { name: en.openFullPage })).toBeNull()

      await act(async () => { host.setSidebarEntry(true) })
      const openButton = screen.getByRole('button', { name: en.openFullPage })
      expect(openButton).toBeTruthy()
      fireEvent.click(openButton)
      expect(host.selectPanel).toHaveBeenCalledWith(PAGE_PANEL_ID)

      await act(async () => { host.setSidebarEntry(false) })
      expect(screen.queryByRole('button', { name: en.openFullPage })).toBeNull()
    } finally {
      await host.dispose()
    }
  })
})
