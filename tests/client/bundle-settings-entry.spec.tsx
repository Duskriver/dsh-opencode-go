import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { StrictMode, createElement, type ReactElement } from 'react'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BundleSettingsEntry,
  installBundleSettingsEntry,
  type BundleSettingsCopy,
  type BundleSettingsSubject,
} from '../../src/client/settings/BundleSettingsEntry.tsx'
import { PLUGIN_BUNDLE_SETTINGS_SLOT } from '../../src/client/host-slots.ts'
import { bindSnapshotSelector, sectionActions, sectionStateOf, translator } from '../support/client.ts'
import { createSettingsNavigation } from '../../src/client/settings/navigation.ts'
import { OpencodeGoSection } from '../../src/client/settings/Section.tsx'

const LABEL = 'OpenCode Go'
const COPY: BundleSettingsCopy = {
  title: 'Quick settings',
  hint: 'Jump straight to common settings.',
  accounts: 'Account setup',
  accountsHint: 'Manage accounts, API keys, and quota',
  appearance: 'Appearance',
  appearanceHint: 'Adjust quota display and visual appearance',
  advanced: 'Advanced',
  advancedHint: 'Configure gateway, proxy, cache, and timeouts',
  opening: 'Opening settings…',
  unavailable: 'Could not open settings.',
}
const BUNDLE: BundleSettingsSubject = { kind: 'bundle', pkg: { name: 'dsh-opencode-go' } }

function harness(options: { seat?: boolean } = {}) {
  const registrations: Array<{ options: Record<string, unknown>; component: unknown }> = []
  const unregister = vi.fn()
  const inject = vi.fn((slot: string, install: () => unknown) => {
    if (slot !== PLUGIN_BUNDLE_SETTINGS_SLOT) return () => {}
    return options.seat === false ? () => {} : install()
  })
  const ctx = {
    slots: {
      inject,
      register(entry: Record<string, unknown>, component?: unknown) {
        registrations.push({ options: entry, component })
        return unregister
      },
    },
  }
  return { ctx, inject, registrations, unregister }
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('bundle quick settings entry: host seat', () => {
  it('registers one entry on the bundle settings slot', () => {
    const host = harness()
    installBundleSettingsEntry(host.ctx as never, () => COPY, vi.fn())
    expect(host.inject).toHaveBeenCalledWith(PLUGIN_BUNDLE_SETTINGS_SLOT, expect.any(Function))
    expect(host.registrations).toHaveLength(1)
    expect(host.registrations[0]!.options).toMatchObject({
      name: PLUGIN_BUNDLE_SETTINGS_SLOT,
      id: 'opencode-go',
      order: 100,
    })
  })

  it('stays dormant when the host never declares the slot', () => {
    const host = harness({ seat: false })
    installBundleSettingsEntry(host.ctx as never, () => COPY, vi.fn())
    expect(host.registrations).toHaveLength(0)
  })

  it('releases the registration through the slot disposer', () => {
    const host = harness()
    const stop = installBundleSettingsEntry(host.ctx as never, () => COPY, vi.fn())
    stop()
    expect(host.unregister).toHaveBeenCalledOnce()
  })

  it('renders only for the OpenCode Go bundle and lists all three shortcuts', () => {
    const openSettings = vi.fn(async () => true)
    const view = render(createElement(BundleSettingsEntry, {
      subject: { kind: 'bundle', pkg: { name: 'another-plugin' } },
      resolveCopy: () => COPY,
      openSettings,
    }))
    expect(view.container.innerHTML).toBe('')
    view.rerender(createElement(BundleSettingsEntry, {
      subject: { kind: 'row', pkg: { name: 'dsh-opencode-go' } },
      resolveCopy: () => COPY,
      openSettings,
    }))
    expect(view.container.innerHTML).toBe('')
    view.rerender(createElement(BundleSettingsEntry, { subject: BUNDLE, resolveCopy: () => COPY, openSettings }))
    expect(view.getByRole('heading', { name: COPY.title })).toBeTruthy()
    expect(view.getByText(COPY.hint)).toBeTruthy()
    expect(view.getByRole('button', { name: new RegExp(COPY.accounts) }).textContent).toContain(COPY.accountsHint)
    expect(view.getByRole('button', { name: new RegExp(COPY.appearance) }).textContent).toContain(COPY.appearanceHint)
    expect(view.getByRole('button', { name: new RegExp(COPY.advanced) }).textContent).toContain(COPY.advancedHint)
  })
})

describe('bundle quick settings entry: navigation', () => {
  it('opens account, appearance, and advanced targets', async () => {
    const openSettings = vi.fn(async () => true)
    const view = render(createElement(BundleSettingsEntry, { subject: BUNDLE, resolveCopy: () => COPY, openSettings }))
    for (const [label, tab] of [
      [COPY.accounts, 'accounts'],
      [COPY.appearance, 'appearance'],
      [COPY.advanced, 'advanced'],
    ] as const) {
      const button = view.getByRole('button', { name: new RegExp(label) })
      fireEvent.click(button)
      await waitFor(() => expect(openSettings).toHaveBeenLastCalledWith(tab, expect.any(AbortSignal)))
      await waitFor(() => expect(view.getByRole('button', { name: new RegExp(label) }).hasAttribute('aria-disabled')).toBe(false))
    }
    expect(openSettings).toHaveBeenCalledTimes(3)
  })

  it('shows progress, keeps the focused entry focusable, and announces opening', async () => {
    let finish!: (opened: boolean) => void
    const openSettings = vi.fn(() => new Promise<boolean>(resolve => { finish = resolve }))
    const view = render(createElement(BundleSettingsEntry, { subject: BUNDLE, resolveCopy: () => COPY, openSettings }))
    const button = view.getByRole('button', { name: new RegExp(COPY.appearance) })
    button.focus()
    fireEvent.click(button)
    await waitFor(() => expect(button.getAttribute('aria-busy')).toBe('true'))
    expect(button.getAttribute('aria-disabled')).toBe('true')
    expect(button.hasAttribute('disabled')).toBe(false)
    expect(document.activeElement).toBe(button)
    expect(view.getByRole('status').textContent).toBe(COPY.opening)
    finish(true)
    await waitFor(() => expect(button.getAttribute('aria-busy')).toBeNull())
  })

  it('aborts an in-flight jump when the entry unmounts', async () => {
    let signal: AbortSignal | undefined
    const openSettings = vi.fn((_tab: string, next: AbortSignal) => {
      signal = next
      return new Promise<boolean>(resolve => { next.addEventListener('abort', () => resolve(false)) })
    })
    const view = render(createElement(BundleSettingsEntry, { subject: BUNDLE, resolveCopy: () => COPY, openSettings }))
    fireEvent.click(view.getByRole('button', { name: new RegExp(COPY.advanced) }))
    await waitFor(() => expect(openSettings).toHaveBeenCalledOnce())
    expect(signal?.aborted).toBe(false)
    view.unmount()
    expect(signal?.aborted).toBe(true)
  })

  it('cancels stale navigation when the host reuses the slot for another bundle', () => {
    const resolveCopy = vi.fn(() => COPY)
    const openSettings = vi.fn((_tab: string, signal: AbortSignal) =>
      new Promise<boolean>(resolve => signal.addEventListener('abort', () => resolve(false))))
    const entry = (name: string) => <BundleSettingsEntry subject={{ kind: 'bundle', pkg: { name } }}
      resolveCopy={resolveCopy} openSettings={openSettings} />
    const view = render(entry('dsh-opencode-go'))
    fireEvent.click(view.getByText(COPY.advanced))
    resolveCopy.mockClear()
    view.rerender(entry('another-plugin'))
    expect(openSettings.mock.calls[0]![1].aborted).toBe(true)
    expect(resolveCopy).not.toHaveBeenCalled()
    view.rerender(entry('dsh-opencode-go'))
    expect(view.queryByRole('status')).toBeNull()
    expect(view.getByText(COPY.advanced).closest('button')?.hasAttribute('aria-disabled')).toBe(false)
  })

  it('reports a failed jump and enables the entries again', async () => {
    const openSettings = vi.fn(async () => false)
    const view = render(createElement(BundleSettingsEntry, { subject: BUNDLE, resolveCopy: () => COPY, openSettings }))
    fireEvent.click(view.getByRole('button', { name: new RegExp(COPY.appearance) }))
    await waitFor(() => expect(view.getByRole('status').textContent).toBe(COPY.unavailable))
    await waitFor(() => expect(view.getByRole('button', { name: new RegExp(COPY.appearance) }).hasAttribute('aria-disabled')).toBe(false))
  })

  function loadingDialog() {
    const navigation = createSettingsNavigation({ get: () => ({ open: vi.fn() }) } as never, () => LABEL)
    const store = createSnapshotStore(sectionStateOf({ status: 'loading' }))
    const props = {
      ...sectionActions(), t: translator(), attachNavigation: navigation.attach,
      useOpencodeGo: bindSnapshotSelector(store),
    }
    const mount = () => render(<StrictMode><div role="dialog"><OpencodeGoSection {...props} /></div></StrictMode>)
    return { navigation, store, mount }
  }

  it.each([
    ['appearance', 500], ['advanced', 3000], ['accounts', 10000],
  ] as const)('keeps %s pending while config loads for %i ms', async (target, delay) => {
    vi.useFakeTimers()
    const { navigation, store, mount } = loadingDialog()
    const done = vi.fn()
    const jump = navigation.open(target).then(done)
    await vi.advanceTimersByTimeAsync(250)
    const view = mount()
    await act(() => vi.advanceTimersByTimeAsync(delay))
    expect(done).not.toHaveBeenCalled()
    act(() => store.set(sectionStateOf()))
    await jump
    expect(done).toHaveBeenCalledWith(true)
    const selector = target === 'accounts' ? '[aria-controls^="opencode-go-accounts-"]' : `[id^="opencode-go-tab-${target}-"]`
    const button = view.container.querySelector(selector)
    expect(button?.getAttribute(target === 'accounts' ? 'aria-expanded' : 'aria-selected')).toBe('true')
    expect(document.activeElement).toBe(button)
  })

  it.each(['unavailable', 'closed', 'aborted'])('retires a loading jump when %s without replaying it', async reason => {
    vi.useFakeTimers()
    const { navigation, store, mount } = loadingDialog()
    const view = mount()
    const controller = new AbortController()
    const done = vi.fn()
    await act(async () => {
      void navigation.open('advanced', controller.signal).then(done)
      if (reason === 'unavailable') store.set(sectionStateOf({ status: 'unavailable' }))
      if (reason === 'closed') view.unmount()
      if (reason === 'aborted') controller.abort()
    })
    expect(done).toHaveBeenCalledWith(false)
    act(() => store.set(sectionStateOf()))
    const current = reason === 'closed' ? mount() : view
    expect(current.container.querySelector('[id^="opencode-go-tab-overview-"]')?.getAttribute('aria-selected')).toBe('true')
  })

  it('routes only to the native dialog, waits for React and reveals accounts under StrictMode', async () => {
    const host = harness()
    const open = vi.fn()
    const ctx = { ...host.ctx, get: () => ({ open }) } as never
    const navigation = createSettingsNavigation(ctx, () => LABEL)
    installBundleSettingsEntry(ctx, () => COPY, navigation.open)
    const Entry = host.registrations[0]!.component as (props: { subject: BundleSettingsSubject }) => ReactElement
    const ready = sectionStateOf()
    const store = createSnapshotStore(sectionStateOf({ status: 'loading' }))
    const props = {
      ...sectionActions(), t: translator(), attachNavigation: navigation.attach,
      useOpencodeGo: bindSnapshotSelector(store),
    }
    const view = render(<StrictMode>
      <Entry subject={BUNDLE} />
      <aside><OpencodeGoSection {...props} /></aside>
      <div role="dialog"><OpencodeGoSection {...props} /></div>
    </StrictMode>)
    const panel = view.getByRole('dialog')
    const inline = view.container.querySelector('aside')!
    const shortcut = (name: string) => view.getByRole('button', { name: new RegExp(name) })
    const advanced = shortcut(COPY.advanced)
    fireEvent.click(advanced)
    await waitFor(() => expect(open).toHaveBeenCalledWith({ section: 'opencode-go' }))
    expect(advanced.getAttribute('aria-busy')).toBe('true')
    act(() => store.set(ready))
    await waitFor(() => expect(advanced.hasAttribute('aria-busy')).toBe(false))
    for (const section of [inline, panel]) {
      const selected = section.querySelector('[role="tab"][aria-selected="true"]')!
      const content = section.querySelector('[role="tabpanel"]')!
      expect(document.getElementById(selected.getAttribute('aria-controls')!)).toBe(content)
      expect(document.getElementById(content.getAttribute('aria-labelledby')!)).toBe(selected)
    }
    expect(document.activeElement).toBe(panel.querySelector('[id^="opencode-go-tab-advanced-"]'))
    expect(inline.querySelector('[id^="opencode-go-tab-overview-"]')?.getAttribute('aria-selected')).toBe('true')
    const appearance = panel.querySelector('[id^="opencode-go-tab-appearance-"]')!
    const clicked = vi.fn()
    appearance.addEventListener('click', clicked)
    fireEvent.click(shortcut(COPY.appearance))
    await waitFor(() => expect(document.activeElement).toBe(appearance))
    expect(clicked).not.toHaveBeenCalled()
    await act(async () => { expect(await navigation.open()).toBe(true) })
    const toggle = () => panel.querySelector('[aria-controls^="opencode-go-accounts-"]')!
    expect(toggle().getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(shortcut(COPY.accounts))
    await waitFor(() => expect(toggle().getAttribute('aria-expanded')).toBe('true'))
    expect(document.activeElement).toBe(toggle())
    expect(toggle().getAttribute('aria-controls')).not.toBe(
      inline.querySelector('[aria-controls^="opencode-go-accounts-"]')?.getAttribute('aria-controls'),
    )
    expect(panel.contains(document.getElementById(toggle().getAttribute('aria-controls')!))).toBe(true)
    expect(inline.querySelector('[aria-controls^="opencode-go-accounts-"]')?.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(toggle())
    expect(toggle().getAttribute('aria-expanded')).toBe('false')
    expect(open).toHaveBeenCalledTimes(4)
  })
})
