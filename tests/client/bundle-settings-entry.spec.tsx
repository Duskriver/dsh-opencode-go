import { createElement, type ReactElement } from 'react'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BundleSettingsEntry,
  installBundleSettingsEntry,
  type BundleSettingsCopy,
  type BundleSettingsSubject,
} from '../../src/client/settings/BundleSettingsEntry.tsx'
import { PLUGIN_BUNDLE_SETTINGS_SLOT } from '../../src/client/host-slots.ts'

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
  document.body.innerHTML = ''
})

describe('bundle quick settings entry: host seat', () => {
  it('registers one entry on the bundle settings slot', () => {
    const host = harness()
    installBundleSettingsEntry(host.ctx as never, () => COPY, () => LABEL)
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
    installBundleSettingsEntry(host.ctx as never, () => COPY, () => LABEL)
    expect(host.registrations).toHaveLength(0)
  })

  it('releases the registration through the slot disposer', () => {
    const host = harness()
    const stop = installBundleSettingsEntry(host.ctx as never, () => COPY, () => LABEL)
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
      [COPY.accounts, 'overview'],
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

  it('reports a failed jump and enables the entries again', async () => {
    const openSettings = vi.fn(async () => false)
    const view = render(createElement(BundleSettingsEntry, { subject: BUNDLE, resolveCopy: () => COPY, openSettings }))
    fireEvent.click(view.getByRole('button', { name: new RegExp(COPY.appearance) }))
    await waitFor(() => expect(view.getByRole('status').textContent).toBe(COPY.unavailable))
    await waitFor(() => expect(view.getByRole('button', { name: new RegExp(COPY.appearance) }).hasAttribute('aria-disabled')).toBe(false))
  })

  it('opens the real settings dialog on the requested tab', async () => {
    const panel = document.createElement('div')
    panel.setAttribute('role', 'dialog')
    const nav = document.createElement('nav')
    const row = document.createElement('button')
    row.type = 'button'
    row.textContent = LABEL
    nav.appendChild(row)
    panel.appendChild(nav)
    const advanced = document.createElement('button')
    advanced.type = 'button'
    advanced.id = 'opencode-go-tab-advanced'
    advanced.setAttribute('aria-selected', 'false')
    advanced.addEventListener('click', () => { advanced.setAttribute('aria-selected', 'true') })
    panel.appendChild(advanced)
    document.body.appendChild(panel)
    const host = harness()
    installBundleSettingsEntry(host.ctx as never, () => COPY, () => LABEL)
    const component = host.registrations[0]!.component as (props: { subject: BundleSettingsSubject }) => ReactElement
    const view = render(createElement(component, { subject: BUNDLE }))
    fireEvent.click(view.getByRole('button', { name: new RegExp(COPY.advanced) }))
    await waitFor(() => expect(advanced.getAttribute('aria-selected')).toBe('true'))
    expect(document.activeElement).toBe(advanced)
    expect(view.queryByRole('status')).toBeNull()
  })

  it('opens and expands the accounts card for the account shortcut', async () => {
    const panel = document.createElement('div')
    panel.setAttribute('role', 'dialog')
    const nav = document.createElement('nav')
    const row = document.createElement('button')
    row.type = 'button'
    row.textContent = LABEL
    nav.appendChild(row)
    panel.appendChild(nav)
    const overview = document.createElement('button')
    overview.type = 'button'
    overview.id = 'opencode-go-tab-overview'
    overview.setAttribute('aria-selected', 'false')
    overview.addEventListener('click', () => { overview.setAttribute('aria-selected', 'true') })
    panel.appendChild(overview)
    const accounts = document.createElement('button')
    accounts.type = 'button'
    accounts.setAttribute('aria-controls', 'opencode-go-accounts')
    accounts.setAttribute('aria-expanded', 'false')
    accounts.addEventListener('click', () => { accounts.setAttribute('aria-expanded', 'true') })
    panel.appendChild(accounts)
    document.body.appendChild(panel)
    const host = harness()
    installBundleSettingsEntry(host.ctx as never, () => COPY, () => LABEL)
    const component = host.registrations[0]!.component as (props: { subject: BundleSettingsSubject }) => ReactElement
    const view = render(createElement(component, { subject: BUNDLE }))
    fireEvent.click(view.getByRole('button', { name: new RegExp(COPY.accounts) }))
    await waitFor(() => expect(accounts.getAttribute('aria-expanded')).toBe('true'))
    expect(document.activeElement).toBe(accounts)
    expect(view.queryByRole('status')).toBeNull()
  })
})
