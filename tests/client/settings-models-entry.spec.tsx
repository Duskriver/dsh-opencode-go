import { createElement, type ReactElement } from 'react'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  installSettingsModelsEntry,
  type SettingsModelsEntryCopy,
} from '../../src/client/settings/ModelsEntry.tsx'
import { SETTINGS_MODELS_FOOTER_SLOT } from '../../src/client/host-slots.ts'
import { findSettingsNavRow, openSettingsSection } from '../../src/client/settings/navigation.ts'
import { SETTINGS_NAV_ROW_SELECTOR } from '../../src/client/settings/navigation.ts'

const LABEL = 'OpenCode Go'
const DISPLAY_NAME = 'DSH OpenCode Go'
const CARD_STYLE_SELECTOR = 'style[data-plugin-css="dsh-opencode-go/settings-models-entry"]'
const COPY: SettingsModelsEntryCopy = {
  open: '配置 OpenCode 模型',
  hint: '账号、API Key、额度与模型开关都在 OpenCode Go 设置页管理。',
  unavailable: '没能打开 OpenCode Go 设置。请在设置导航里选择 OpenCode Go。',
}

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

function harness(options: { seat: boolean }) {
  const registrations: Array<{ options: Record<string, unknown>; component: unknown }> = []
  const unregister = vi.fn()
  const inject = vi.fn((slot: string, install: () => unknown) => {
    if (slot !== SETTINGS_MODELS_FOOTER_SLOT) return () => {}
    return options.seat ? install() : () => {}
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
  return {
    ctx,
    inject,
    registrations,
    unregister,
  }
}

afterEach(() => {
  cleanup()
  document.body.innerHTML = ''
  document.head.querySelectorAll(CARD_STYLE_SELECTOR).forEach(tag => { tag.remove() })
})

describe('settings models entry: host seat', () => {
  it('registers one footer entry anchored below the provider rows and add controls', () => {
    const host = harness({ seat: true })
    installSettingsModelsEntry(host.ctx as never, () => COPY, () => openSettingsSection(LABEL))
    expect(host.inject).toHaveBeenCalledWith(SETTINGS_MODELS_FOOTER_SLOT, expect.any(Function))
    expect(host.registrations).toHaveLength(1)
    expect(host.registrations[0]!.options).toMatchObject({
      name: SETTINGS_MODELS_FOOTER_SLOT,
      id: 'opencode-go',
      order: 100,
    })
  })

  it('renders the entry copy and opens the plugin section from the nav row', () => {
    const rows = mountNav(['模型', LABEL])
    const pressed = vi.fn()
    rows[1]!.addEventListener('click', pressed)
    const host = harness({ seat: true })
    installSettingsModelsEntry(host.ctx as never, () => COPY, () => openSettingsSection(LABEL))
    const component = host.registrations[0]!.component as () => ReactElement
    const view = render(createElement(component))
    expect(view.getByText(DISPLAY_NAME)).toBeTruthy()
    const entry = view.getByRole('button', { name: /配置 OpenCode 模型/ })
    expect(entry.textContent).toContain(COPY.hint)
    expect(entry.getAttribute('aria-label')).toBeNull()
    fireEvent.click(entry)
    expect(pressed).toHaveBeenCalledTimes(1)
    expect(view.queryByRole('status')).toBeNull()
  })

  it('tells the user when the settings navigation row is not there', () => {
    const host = harness({ seat: true })
    installSettingsModelsEntry(host.ctx as never, () => COPY, () => openSettingsSection(LABEL))
    const component = host.registrations[0]!.component as () => ReactElement
    const view = render(createElement(component))
    fireEvent.click(view.getByRole('button', { name: /配置 OpenCode 模型/ }))
    expect(view.getByRole('status').textContent).toBe(COPY.unavailable)
  })

  it('leaves host controls and styles alone and releases the slot', () => {
    const host = harness({ seat: true })
    const stop = installSettingsModelsEntry(host.ctx as never, () => COPY, () => openSettingsSection(LABEL))
    const { card } = renderInCard(host.registrations[0]!.component as () => ReactElement)
    expect(card.getAttributeNames()).toEqual([])
    expect(getComputedStyle(card.querySelector('button')!).display).not.toBe('none')
    expect(document.querySelector(CARD_STYLE_SELECTOR)).toBeNull()
    stop()
    expect(host.unregister).toHaveBeenCalledOnce()
  })
})

describe('settings models entry: slot lifetime', () => {
  it('stays dormant when the host never declares the footer seat', () => {
    const host = harness({ seat: false })
    installSettingsModelsEntry(host.ctx as never, () => COPY, () => openSettingsSection(LABEL))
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
