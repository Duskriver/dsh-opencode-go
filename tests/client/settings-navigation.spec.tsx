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

function dialog(labels: readonly string[], options: { overviewSelected?: boolean } = {}): {
  nav: HTMLElement
  rows: Map<string, HTMLButtonElement>
  overview: HTMLButtonElement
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
  document.body.appendChild(panel)
  return { nav, rows, overview }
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
