// @vitest-environment jsdom
/**
 * Contract tests for the Settings → Models entry:
 * - DSH 0.2.2+ hosts declare the provider-card seat and get one keyed entry;
 * - older hosts keep the registration dormant (nothing registers);
 * - the entry's button opens this plugin's settings page through its nav row;
 * - the host's generic provider editor affordance is hidden inside our row
 *   only, so the dead read-only editor stays out of reach.
 */
import { createElement, type ReactElement } from 'react'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  SETTINGS_MODELS_CARD_MARKER,
  installSettingsModelsEntry,
  findSettingsNavRow,
  openSettingsSection,
  settingsModelsEntryCss,
  type SettingsModelsEntryCopy,
} from '../src/client/settings-models-entry.tsx'
import { SETTINGS_MODELS_PROVIDER_CARD_SLOT } from '../src/client/host-slots.ts'
import { SETTINGS_NAV_ROW_SELECTOR } from '../src/client/settings-nav-icon.tsx'

const LABEL = 'OpenCode Go'
const DISPLAY_NAME = 'DSH OpenCode Go'
const HOST_EDIT_LABEL = `编辑 ${DISPLAY_NAME} (dsh-opencode-go)`
const CARD_STYLE_SELECTOR = 'style[data-plugin-css="dsh-opencode-go/settings-models-entry"]'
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

/** One host provider card: our entry rendered inside the host row. */
function renderInCard(component: () => ReactElement) {
  const view = render(createElement('li', null,
    createElement('button', {
      type: 'button',
      'aria-label': `编辑 ${DISPLAY_NAME} (dsh-opencode-go)`,
    }, '编辑'),
    createElement(component)))
  const card = view.container.querySelector('li') as HTMLElement
  return { view, card }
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
  document.head.querySelectorAll(CARD_STYLE_SELECTOR).forEach(tag => { tag.remove() })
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
    // Our own control carries no provider aria-label, so the hide rule cannot
    // ever match it.
    expect(entry.getAttribute('aria-label')).toBeNull()
    fireEvent.click(entry)
    expect(pressed).toHaveBeenCalledTimes(1)
  })

  it('installs the hide rule once and withdraws it with the effect', () => {
    const host = harness({ seat: true })
    installSettingsModelsEntry(host.ctx as never, () => COPY, () => LABEL)
    expect(document.querySelectorAll(CARD_STYLE_SELECTOR)).toHaveLength(1)
    host.dispose()
    expect(document.querySelectorAll(CARD_STYLE_SELECTOR)).toHaveLength(0)
  })
})

describe('settings models entry: generic host editor', () => {
  it('marks only the card that owns the entry', () => {
    const other = document.createElement('li')
    other.innerHTML = '<button type="button" aria-label="编辑 minimax (dsh-opencode-go)">编辑</button>'
    document.body.appendChild(other)
    const host = harness({ seat: true })
    installSettingsModelsEntry(host.ctx as never, () => COPY, () => LABEL)
    const component = host.registrations[0]!.component as () => ReactElement
    const { card } = renderInCard(component)
    // The marker scopes the hide rule; the neighbouring card keeps its control.
    expect(card.hasAttribute(SETTINGS_MODELS_CARD_MARKER)).toBe(true)
    expect(other.hasAttribute(SETTINGS_MODELS_CARD_MARKER)).toBe(false)
    expect(card.querySelector('button[aria-label]')!.getAttribute('aria-label')).toContain(DISPLAY_NAME)
    expect(settingsModelsEntryCss()).toContain(
      '[' + SETTINGS_MODELS_CARD_MARKER + '] button[aria-label*="' + DISPLAY_NAME + '"]',
    )
  })

  it('scopes the hide rule to the marked card and the host label format', () => {
    expect(settingsModelsEntryCss()).toContain('[' + SETTINGS_MODELS_CARD_MARKER + '] button[aria-label*="' + DISPLAY_NAME + '"]')
    expect(settingsModelsEntryCss()).toContain('display: none !important')
    expect(settingsModelsEntryCss('')).toBe('')
  })

  it('marks its host card and clears the marker on unmount', () => {
    const host = harness({ seat: true })
    installSettingsModelsEntry(host.ctx as never, () => COPY, () => LABEL)
    const component = host.registrations[0]!.component as () => ReactElement
    const { view, card } = renderInCard(component)
    expect(card.hasAttribute(SETTINGS_MODELS_CARD_MARKER)).toBe(true)
    view.unmount()
    expect(card.hasAttribute(SETTINGS_MODELS_CARD_MARKER)).toBe(false)
  })
})

describe('settings models entry: older hosts', () => {
  it('stays dormant when the host never declares the provider-card seat', () => {
    const host = harness({ seat: false })
    installSettingsModelsEntry(host.ctx as never, () => COPY, () => LABEL)
    expect(host.registrations).toHaveLength(0)
    expect(document.querySelectorAll(CARD_STYLE_SELECTOR)).toHaveLength(0)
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
