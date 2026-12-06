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
  installSettingsModelsEntryStyles,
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
  unavailable: '没能打开 OpenCode Go 设置。请在设置导航里选择 OpenCode Go。',
}
const PROVIDER_LABEL = `${DISPLAY_NAME} (dsh-opencode-go)`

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
    expect(view.queryByRole('status')).toBeNull()
  })

  it('tells the user when the settings navigation row is not there', () => {
    const host = harness({ seat: true })
    installSettingsModelsEntry(host.ctx as never, () => COPY, () => LABEL)
    const component = host.registrations[0]!.component as () => ReactElement
    const view = render(createElement(component))
    fireEvent.click(view.getByRole('button', { name: /配置 OpenCode 模型/ }))
    expect(view.getByRole('status').textContent).toBe(COPY.unavailable)
  })

  it('returns a disposer that withdraws the entry, and a second call is a no-op', () => {
    const host = harness({ seat: true })
    const stop = installSettingsModelsEntry(host.ctx as never, () => COPY, () => LABEL)
    expect(host.registrations).toHaveLength(1)
    expect(document.querySelectorAll(CARD_STYLE_SELECTOR)).toHaveLength(1)
    stop()
    expect(document.querySelectorAll(CARD_STYLE_SELECTOR)).toHaveLength(0)
    stop()
    expect(document.querySelectorAll(CARD_STYLE_SELECTOR)).toHaveLength(0)
  })

  it('reuses one stylesheet when the rules are installed twice', () => {
    const first = installSettingsModelsEntryStyles()
    const second = installSettingsModelsEntryStyles()
    expect(document.querySelectorAll(CARD_STYLE_SELECTOR)).toHaveLength(1)
    first()
    expect(document.querySelectorAll(CARD_STYLE_SELECTOR)).toHaveLength(1)
    second()
    expect(document.querySelectorAll(CARD_STYLE_SELECTOR)).toHaveLength(0)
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
    expect(settingsModelsEntryCss()).not.toContain('aria-label*')
  })

  it('scopes the hide rules to the marked card and returns no rules for an empty identity', () => {
    const sheet = settingsModelsEntryCss()
    expect(sheet).toContain(`[${SETTINGS_MODELS_CARD_MARKER}] { order: 1; }`)
    expect(settingsModelsEntryCss('')).toBe('')
  })

  it.each([
    ['English', `Edit ${PROVIDER_LABEL}`, `Delete ${PROVIDER_LABEL}`],
    ['Japanese', `${PROVIDER_LABEL}を編集`, `${PROVIDER_LABEL}を削除`],
  ])('keeps the %s row header visible while hiding its Edit button', (_locale, editLabel, removeLabel) => {
    const host = harness({ seat: true })
    installSettingsModelsEntry(host.ctx as never, () => COPY, () => LABEL)
    const component = host.registrations[0]!.component as () => ReactElement
    const view = render(<ul>
      <li className="zGbnIq_rowCard">
        <div className="zGbnIq_rowHead" data-testid="row-header">
          <span className="zGbnIq_rowIdentity">
            <span>{DISPLAY_NAME}</span>
            <span role="img" aria-label="Credential configured" />
          </span>
          <span className="zGbnIq_rowActions" data-testid="row-actions">
            <button className="zGbnIq_secondaryButton" aria-label={editLabel}>Edit</button>
            <button className="zGbnIq_dangerButton" aria-label={removeLabel}>Delete</button>
          </span>
        </div>
        <div data-slot={SETTINGS_MODELS_PROVIDER_CARD_SLOT}>{createElement(component)}</div>
      </li>
      <li className="zGbnIq_rowCard">
        <button aria-label={editLabel} data-testid="unmarked-edit">Edit</button>
      </li>
    </ul>)
    expect(getComputedStyle(view.getByTestId('row-header')).display).not.toBe('none')
    expect(view.getByText(DISPLAY_NAME)).toBeTruthy()
    expect(view.getByRole('img', { name: 'Credential configured' })).toBeTruthy()
    expect(getComputedStyle(view.getByTestId('row-actions')).display).not.toBe('none')
    const [edit, remove] = view.getByTestId('row-actions').querySelectorAll('button')
    expect(getComputedStyle(edit!).display).toBe('none')
    expect(getComputedStyle(remove!).display).not.toBe('none')
    expect(getComputedStyle(view.getByTestId('unmarked-edit')).display).not.toBe('none')
    expect(view.getByRole('button', { name: /配置 OpenCode 模型/ })).toBeTruthy()
  })

  it('hides only the host edit control and the first-use editor, and pins the card last', () => {
    installSettingsModelsEntryStyles()
    const host = harness({ seat: true })
    installSettingsModelsEntry(host.ctx as never, () => COPY, () => LABEL)
    const component = host.registrations[0]!.component as () => ReactElement
    const list = document.createElement('ul')
    list.style.display = 'flex'
    list.style.flexDirection = 'column'
    const other = document.createElement('li')
    other.textContent = 'other'
    const row = document.createElement('li')
    const edit = document.createElement('button')
    edit.type = 'button'
    edit.setAttribute('aria-label', HOST_EDIT_LABEL)
    edit.className = 'secondaryButton'
    edit.textContent = '编辑'
    const danger = document.createElement('button')
    danger.type = 'button'
    danger.setAttribute('aria-label', `移除 ${PROVIDER_LABEL}`)
    danger.className = 'ModelsSection_dangerButton_hash'
    danger.textContent = '移除'
    const loose = document.createElement('button')
    loose.type = 'button'
    loose.setAttribute('aria-label', `编辑 ${DISPLAY_NAME} 备注`)
    loose.textContent = '其它'
    const head = document.createElement('div')
    head.append(edit, danger, loose)
    const slot = document.createElement('div')
    slot.setAttribute('data-slot', SETTINGS_MODELS_PROVIDER_CARD_SLOT)
    row.append(head, slot)
    const setup = document.createElement('li')
    setup.className = 'zGbnIq_setupCard'
    const error = document.createElement('p')
    error.textContent = 'entry error'
    const setupSlot = document.createElement('div')
    setupSlot.setAttribute('data-slot', SETTINGS_MODELS_PROVIDER_CARD_SLOT)
    const editor = document.createElement('div')
    editor.className = 'zGbnIq_editor'
    const cancel = document.createElement('button')
    cancel.type = 'button'
    cancel.textContent = '取消'
    editor.append(cancel)
    setup.append(error, editor, setupSlot)
    const stray = document.createElement('div')
    stray.className = 'hash_rowCard_x'
    list.append(other, row, setup)
    document.body.append(list, stray)
    const rowView = render(createElement(component), { container: slot })
    const setupView = render(createElement(component), { container: setupSlot })
    render(createElement(component), { container: stray })
    expect(row.hasAttribute(SETTINGS_MODELS_CARD_MARKER)).toBe(true)
    expect(setup.hasAttribute(SETTINGS_MODELS_CARD_MARKER)).toBe(true)
    expect(stray.hasAttribute(SETTINGS_MODELS_CARD_MARKER)).toBe(false)
    expect(getComputedStyle(edit).display).toBe('none')
    expect(getComputedStyle(danger).display).not.toBe('none')
    expect(getComputedStyle(loose).display).not.toBe('none')
    expect(getComputedStyle(rowView.getByRole('button', { name: /配置 OpenCode 模型/ })).display).not.toBe('none')
    expect(getComputedStyle(editor).display).toBe('none')
    expect(getComputedStyle(error).display).not.toBe('none')
    expect(getComputedStyle(setupView.getByRole('button', { name: /配置 OpenCode 模型/ })).display).not.toBe('none')
    expect(getComputedStyle(row).order).toBe('1')
    expect(getComputedStyle(setup).order).toBe('1')
    expect(getComputedStyle(other).order).toBe('0')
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
