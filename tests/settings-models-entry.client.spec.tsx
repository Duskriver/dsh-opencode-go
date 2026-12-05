// @vitest-environment jsdom
/**
 * Contract tests for the Settings → Models entry:
 * - DSH 0.2.2+ hosts declare the provider-card seat and get one keyed entry;
 * - older hosts keep the registration dormant (nothing registers);
 * - the entry's button opens this plugin's settings page through its nav row.
 */
import { createElement, type ReactElement } from 'react'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  installSettingsModelsEntry,
  findSettingsNavRow,
  openSettingsSection,
  type SettingsModelsEntryCopy,
} from '../src/client/settings-models-entry.tsx'
import { SETTINGS_MODELS_PROVIDER_CARD_SLOT } from '../src/client/host-slots.ts'
import { SETTINGS_NAV_ROW_SELECTOR } from '../src/client/settings-nav-icon.tsx'

const LABEL = 'OpenCode Go'
const COPY: SettingsModelsEntryCopy = {
  open: '配置 OpenCode 模型',
  hint: '账号、API Key、额度与模型开关都在 OpenCode Go 设置页管理。',
}

/** A settings dialog fixture: one nav row per section label. */
function mountNav(labels: readonly string[]): HTMLElement[] {
  const dialog = document.createElement('div')
  dialog.setAttribute('role', 'dialog')
  const nav = document.createElement('nav')
  const rows = labels.map(label => {
    const button = document.createElement('button')
    button.type = 'button'
    const text = document.createElement('span')
    text.textContent = label
    button.appendChild(text)
    nav.appendChild(button)
    return button
  })
  dialog.appendChild(nav)
  document.body.appendChild(dialog)
  return rows
}

/** Minimal client context: records effects, slot injections and registrations. */
function harness(options: { seat: boolean }) {
  const registrations: Array<{ options: Record<string, unknown>; component: unknown }> = []
  const cleanups: Array<() => void> = []
  const inject = vi.fn((slot: string, install: () => unknown) => {
    if (slot !== SETTINGS_MODELS_PROVIDER_CARD_SLOT) return () => {}
    return options.seat ? install() : () => {}
  })
  const ctx = {
    effect(install: () => unknown) {
      const result = install()
      if (typeof result === 'function') cleanups.push(result)
      return () => {}
    },
    slots: {
      inject,
      register(entry: Record<string, unknown>, component?: unknown) {
        registrations.push({ options: entry, component })
        const dispose = vi.fn()
        cleanups.push(dispose)
        return dispose
      },
    },
  }
  return {
    ctx,
    inject,
    registrations,
    dispose: () => { for (const stop of cleanups.splice(0).reverse()) stop() },
  }
}

afterEach(() => {
  cleanup()
  document.body.innerHTML = ''
})

describe('settings models entry: host seat', () => {
  it('registers one keyed entry under the plugin settings namespace', () => {
    const host = harness({ seat: true })
    installSettingsModelsEntry(host.ctx as never, () => COPY, () => LABEL)
    expect(host.inject).toHaveBeenCalledWith(SETTINGS_MODELS_PROVIDER_CARD_SLOT, expect.any(Function))
    expect(host.registrations).toHaveLength(1)
    expect(host.registrations[0]!.options).toMatchObject({
      name: SETTINGS_MODELS_PROVIDER_CARD_SLOT,
      key: 'opencode-go',
    })
  })

  it('renders the entry copy and opens the plugin section from the nav row', () => {
    const rows = mountNav(['模型', LABEL])
    const pressed = vi.fn()
    rows[1]!.addEventListener('click', pressed)
    const host = harness({ seat: true })
    installSettingsModelsEntry(host.ctx as never, () => COPY, () => LABEL)
    const component = host.registrations[0]!.component as () => ReactElement
    const view = render(createElement(component))
    const entry = view.getByRole('button', { name: /配置 OpenCode 模型/ })
    expect(entry.textContent).toContain(COPY.hint)
    fireEvent.click(entry)
    expect(pressed).toHaveBeenCalledTimes(1)
  })

  it('cleans the keyed registration up with its effect', () => {
    const host = harness({ seat: true })
    installSettingsModelsEntry(host.ctx as never, () => COPY, () => LABEL)
    expect(host.registrations).toHaveLength(1)
    host.dispose()
    expect(host.registrations).toHaveLength(1)
  })
})

describe('settings models entry: older hosts', () => {
  it('stays dormant when the host never declares the provider-card seat', () => {
    const host = harness({ seat: false })
    installSettingsModelsEntry(host.ctx as never, () => COPY, () => LABEL)
    expect(host.registrations).toHaveLength(0)
  })
})

describe('settings section navigation helper', () => {
  it('matches the row by trimmed visible label', () => {
    mountNav([' Models ', LABEL])
    expect(findSettingsNavRow('Models')?.textContent).toBe(' Models ')
    expect(findSettingsNavRow(' OpenCode Go ')?.textContent).toBe(LABEL)
    expect(findSettingsNavRow('')).toBeUndefined()
  })

  it('reports a missing row instead of throwing', () => {
    expect(findSettingsNavRow(LABEL)).toBeUndefined()
    expect(openSettingsSection(LABEL)).toBe(false)
  })

  it('presses the row it finds', () => {
    const rows = mountNav([LABEL])
    const pressed = vi.fn()
    rows[0]!.addEventListener('click', pressed)
    expect(openSettingsSection(LABEL)).toBe(true)
    expect(pressed).toHaveBeenCalledTimes(1)
  })

  it('searches only the settings dialog nav rows', () => {
    const stray = document.createElement('button')
    stray.textContent = LABEL
    document.body.appendChild(stray)
    expect(document.querySelectorAll(SETTINGS_NAV_ROW_SELECTOR)).toHaveLength(0)
    expect(findSettingsNavRow(LABEL)).toBeUndefined()
  })
})
