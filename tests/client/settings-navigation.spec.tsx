import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  findSettingsNavRow,
  openOpencodeGoSettings,
  openSettingsSection,
} from '../../src/client/settings/navigation.ts'

const LABEL = 'OpenCode Go'

function triggerButton(onClick: () => void): HTMLButtonElement {
  const anchor = document.createElement('div')
  anchor.dataset.slot = 'settings.trigger'
  const button = document.createElement('button')
  button.type = 'button'
  button.textContent = 'Settings'
  button.addEventListener('click', onClick)
  anchor.appendChild(button)
  document.body.appendChild(anchor)
  return button
}

function dialog(labels: readonly string[], options: { overviewSelected?: boolean; tabs?: readonly string[] } = {}): {
  nav: HTMLElement
  rows: Map<string, HTMLButtonElement>
  overview: HTMLButtonElement
  tabs: Record<string, HTMLButtonElement>
} {
  const panel = document.createElement('div')
  panel.setAttribute('role', 'dialog')
  const nav = document.createElement('nav')
  const rows = new Map<string, HTMLButtonElement>()
  for (const label of labels) {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = label
    nav.appendChild(button)
    rows.set(label, button)
  }
  panel.appendChild(nav)
  const overview = document.createElement('button')
  overview.type = 'button'
  overview.id = 'opencode-go-tab-overview'
  overview.setAttribute('aria-selected', options.overviewSelected === false ? 'false' : 'true')
  overview.addEventListener('click', () => { overview.setAttribute('aria-selected', 'true') })
  panel.appendChild(overview)
  const tabs: Record<string, HTMLButtonElement> = {}
  for (const id of options.tabs ?? []) {
    const button = document.createElement('button')
    button.type = 'button'
    button.id = `opencode-go-tab-${id}`
    button.setAttribute('aria-selected', 'false')
    button.addEventListener('click', () => { button.setAttribute('aria-selected', 'true') })
    panel.appendChild(button)
    tabs[id] = button
  }
  document.body.appendChild(panel)
  return { nav, rows, overview, tabs }
}

afterEach(() => {
  document.body.innerHTML = ''
  vi.useRealTimers()
})

describe('settings navigation', () => {
  it('follows the account launcher through its portalled Settings menu without selecting another menu', async () => {
    const launcher = document.createElement('div')
    launcher.dataset.slot = 'settings.launcher'
    const trigger = document.createElement('button')
    trigger.setAttribute('aria-haspopup', 'menu')
    launcher.append(trigger)
    document.body.append(launcher)
    const menu = (onClick: () => void) => {
      const popup = document.createElement('div')
      popup.setAttribute('role', 'menu')
      popup.innerHTML = '<button role="menuitem">Other</button><button role="menuitem"><svg data-icon="dsw-icon-settings-outline-regular"></svg>设置</button>'
      popup.lastElementChild!.addEventListener('click', onClick)
      document.body.append(popup)
    }
    const unrelated = vi.fn()
    const selected = vi.fn()
    menu(unrelated)
    trigger.onclick = () => {
      trigger.setAttribute('aria-expanded', 'true')
      queueMicrotask(() => menu(() => {
        dialog(['General', LABEL]).rows.get(LABEL)!.addEventListener('click', selected)
      }))
    }
    await expect(openOpencodeGoSettings({ label: LABEL, timeoutMs: 500 })).resolves.toBe(true)
    expect(selected).toHaveBeenCalledOnce()
    expect(unrelated).not.toHaveBeenCalled()
  })

  it('opens the OpenCode Go overview from a closed settings dialog', async () => {
    const pressed = vi.fn()
    const trigger = triggerButton(() => {
      setTimeout(() => {
        const panel = document.createElement('div')
        panel.setAttribute('role', 'dialog')
        const nav = document.createElement('nav')
        for (const label of ['General', LABEL]) {
          const button = document.createElement('button')
          button.textContent = label
          if (label === LABEL) button.addEventListener('click', pressed)
          nav.appendChild(button)
        }
        panel.appendChild(nav)
        const overview = document.createElement('button')
        overview.id = 'opencode-go-tab-overview'
        overview.setAttribute('aria-selected', 'false')
        overview.addEventListener('click', () => { overview.setAttribute('aria-selected', 'true') })
        panel.appendChild(overview)
        document.body.appendChild(panel)
      }, 5)
    })
    await expect(openOpencodeGoSettings({ label: LABEL, timeoutMs: 500 })).resolves.toBe(true)
    expect(trigger).toBeTruthy()
    expect(pressed).toHaveBeenCalledOnce()
    expect(document.getElementById('opencode-go-tab-overview')?.getAttribute('aria-selected')).toBe('true')
  })

  it('presses the row directly when the dialog is already open', async () => {
    const view = dialog([LABEL], { overviewSelected: false })
    const pressed = vi.fn()
    view.rows.get(LABEL)!.addEventListener('click', pressed)
    await expect(openOpencodeGoSettings({ label: LABEL })).resolves.toBe(true)
    expect(pressed).toHaveBeenCalledOnce()
    expect(view.overview.getAttribute('aria-selected')).toBe('true')
  })

  it('selects the requested appearance tab in an open settings dialog', async () => {
    const view = dialog([LABEL], { overviewSelected: false, tabs: ['appearance', 'advanced'] })
    const pressed = vi.fn()
    view.rows.get(LABEL)!.addEventListener('click', pressed)
    await expect(openOpencodeGoSettings({ label: LABEL, tab: 'appearance' })).resolves.toBe(true)
    expect(pressed).toHaveBeenCalledOnce()
    expect(view.overview.getAttribute('aria-selected')).toBe('false')
    expect(view.tabs.appearance.getAttribute('aria-selected')).toBe('true')
    expect(view.tabs.advanced.getAttribute('aria-selected')).toBe('false')
    expect(document.activeElement).toBe(view.tabs.appearance)
  })

  it('waits for the requested tab when the plugin section mounts after the nav click', async () => {
    const trigger = triggerButton(() => {
      setTimeout(() => {
        const panel = document.createElement('div')
        panel.setAttribute('role', 'dialog')
        const nav = document.createElement('nav')
        const row = document.createElement('button')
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
      }, 5)
    })
    await expect(openOpencodeGoSettings({ label: LABEL, tab: 'advanced', timeoutMs: 500 })).resolves.toBe(true)
    expect(trigger).toBeTruthy()
    expect(document.getElementById('opencode-go-tab-advanced')?.getAttribute('aria-selected')).toBe('true')
  })

  it('expands and focuses the accounts card when requested', async () => {
    const view = dialog([LABEL], { overviewSelected: false })
    const toggle = document.createElement('button')
    toggle.type = 'button'
    toggle.setAttribute('aria-controls', 'opencode-go-accounts')
    toggle.setAttribute('aria-expanded', 'false')
    toggle.addEventListener('click', () => { toggle.setAttribute('aria-expanded', 'true') })
    view.nav.parentElement!.appendChild(toggle)
    await expect(openOpencodeGoSettings({ label: LABEL, tab: 'overview', expandAccounts: true })).resolves.toBe(true)
    expect(view.overview.getAttribute('aria-selected')).toBe('true')
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement).toBe(toggle)
  })

  it('reports failure when the requested tab never appears', async () => {
    vi.useFakeTimers()
    const view = dialog([LABEL], { overviewSelected: false })
    const pending = openOpencodeGoSettings({ label: LABEL, tab: 'advanced', timeoutMs: 100 })
    await vi.advanceTimersByTimeAsync(150)
    await expect(pending).resolves.toBe(false)
    expect(view.rows.get(LABEL)).toBeTruthy()
  })

  it('returns false when aborted while waiting for the requested tab', async () => {
    vi.useFakeTimers()
    dialog([LABEL], { overviewSelected: false })
    const controller = new AbortController()
    const pending = openOpencodeGoSettings({ label: LABEL, tab: 'advanced', timeoutMs: 10_000, signal: controller.signal })
    await vi.advanceTimersByTimeAsync(10)
    controller.abort()
    await expect(pending).resolves.toBe(false)
  })

  it('returns an already-mounted plugin section to overview and matches the localized label exactly', async () => {
    const localized = 'OpenCode Go（中文）'
    const view = dialog(['General', localized, 'OpenCode Models'], { overviewSelected: false })
    const pressed = vi.fn()
    view.rows.get(localized)!.addEventListener('click', pressed)
    expect(openSettingsSection(localized)).toBe(true)
    expect(pressed).toHaveBeenCalledOnce()
    expect(findSettingsNavRow('OpenCode Go')).toBeUndefined()
    expect(findSettingsNavRow('')).toBeUndefined()
    expect(view.overview.getAttribute('aria-selected')).toBe('false')
    view.overview.click()
    expect(view.overview.getAttribute('aria-selected')).toBe('true')
  })

  it('reports a missing navigation row without leaving a pending wait', async () => {
    vi.useFakeTimers()
    const view = dialog(['General'])
    const trigger = triggerButton(() => {
      setTimeout(() => { view.nav.appendChild(view.rows.get('General')!) }, 0)
    })
    const pending = openOpencodeGoSettings({ label: LABEL, timeoutMs: 100 })
    await vi.advanceTimersByTimeAsync(150)
    await expect(pending).resolves.toBe(false)
    expect(trigger).toBeTruthy()
  })

  it('cancels a pending wait when the caller unmounts', async () => {
    vi.useFakeTimers()
    triggerButton(() => {})
    const controller = new AbortController()
    const pending = openOpencodeGoSettings({ label: LABEL, timeoutMs: 10_000, signal: controller.signal })
    await vi.advanceTimersByTimeAsync(10)
    controller.abort()
    await expect(pending).resolves.toBe(false)
  })

  it('does nothing when no Settings trigger or host callback exists', async () => {
    await expect(openOpencodeGoSettings({ label: LABEL, timeoutMs: 20 })).resolves.toBe(false)
  })
})
