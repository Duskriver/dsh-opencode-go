import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createSettingsNavigation,
  findSettingsNavRow,
  openLegacySettings,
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

function dialog(labels: readonly string[]) {
  const panel = document.createElement('div')
  panel.setAttribute('role', 'dialog')
  const nav = document.createElement('nav')
  const rows = new Map<string, HTMLButtonElement>()
  for (const label of labels) {
    const button = document.createElement('button')
    button.textContent = label
    nav.appendChild(button)
    rows.set(label, button)
  }
  panel.appendChild(nav)
  document.body.appendChild(panel)
  return { nav, rows }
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
    await expect(openLegacySettings({ label: LABEL, timeoutMs: 500 })).resolves.toBe(true)
    expect(selected).toHaveBeenCalledOnce()
    expect(unrelated).not.toHaveBeenCalled()
  })

  it('accepts a delayed legacy row without waiting for settings data', async () => {
    const pressed = vi.fn()
    triggerButton(() => {
      setTimeout(() => dialog([LABEL]).rows.get(LABEL)!.addEventListener('click', pressed), 5)
    })
    await expect(openLegacySettings({ label: LABEL, timeoutMs: 500 })).resolves.toBe(true)
    expect(pressed).toHaveBeenCalledOnce()
  })

  it('prefers the native service by ID and falls back when it disappears or throws', async () => {
    const pressed = vi.fn()
    dialog([LABEL]).rows.get(LABEL)!.addEventListener('click', pressed)
    const open = vi.fn()
    const ctx = new Context()
    const label = vi.fn(() => LABEL)
    const nav = createSettingsNavigation(ctx, label)
    const stop = ctx.reflect.provide('settingsNavigation', { open })
    await expect(nav.open()).resolves.toBe(true)
    expect(label).not.toHaveBeenCalled()
    expect(open).toHaveBeenCalledWith({ section: 'opencode-go' })
    expect(pressed).not.toHaveBeenCalled()
    stop()
    await expect(nav.open()).resolves.toBe(true)
    const dispose = ctx.reflect.provide('settingsNavigation', { open: () => { throw new Error('unloaded') } })
    await expect(nav.open()).resolves.toBe(true)
    expect(pressed).toHaveBeenCalledTimes(2)
    dispose()
  })

  it('delivers a legacy jump to a late section and retires a superseded target', async () => {
    const nav = createSettingsNavigation(new Context(), () => LABEL)
    const pressed = vi.fn()
    dialog([LABEL]).rows.get(LABEL)!.addEventListener('click', pressed)
    const first = nav.open('advanced')
    const second = nav.open('appearance')
    await expect(first).resolves.toBe(false)
    const receive = vi.fn()
    const detach = nav.attach(receive)
    const request = receive.mock.calls[0]![0]
    expect(request.target).toBe('appearance')
    request.finish(true)
    await expect(second).resolves.toBe(true)
    expect(pressed).toHaveBeenCalledTimes(2)
    detach()
  })

  it('times out without an account acknowledgement and never replays a cancelled jump', async () => {
    vi.useFakeTimers()
    const open = vi.fn()
    const nav = createSettingsNavigation({ get: () => ({ open }) } as never, () => LABEL)
    const receive = vi.fn()
    const detach = nav.attach(receive)
    const pending = nav.open('accounts')
    await vi.advanceTimersByTimeAsync(1600)
    await expect(pending).resolves.toBe(false)
    expect(receive).toHaveBeenLastCalledWith(null)
    detach()
    const controller = new AbortController()
    const jump = nav.open('advanced', controller.signal)
    await vi.advanceTimersByTimeAsync(0)
    controller.abort()
    await expect(jump).resolves.toBe(false)
    const late = vi.fn()
    nav.attach(late)
    expect(late).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('matches the localized label exactly', () => {
    const localized = 'OpenCode Go（中文）'
    const view = dialog(['General', localized, 'OpenCode Models'])
    const pressed = vi.fn()
    view.rows.get(localized)!.addEventListener('click', pressed)
    expect(openSettingsSection(localized)).toBe(true)
    expect(pressed).toHaveBeenCalledOnce()
    expect(findSettingsNavRow('OpenCode Go')).toBeUndefined()
    expect(findSettingsNavRow('')).toBeUndefined()
  })

  it('reports a missing navigation row without leaving a pending wait', async () => {
    vi.useFakeTimers()
    const view = dialog(['General'])
    const trigger = triggerButton(() => {
      setTimeout(() => { view.nav.appendChild(view.rows.get('General')!) }, 0)
    })
    const pending = openLegacySettings({ label: LABEL, timeoutMs: 100 })
    await vi.advanceTimersByTimeAsync(150)
    await expect(pending).resolves.toBe(false)
    expect(trigger).toBeTruthy()
  })

  it('cancels a pending wait when the caller unmounts', async () => {
    vi.useFakeTimers()
    triggerButton(() => {})
    const controller = new AbortController()
    const pending = openLegacySettings({ label: LABEL, timeoutMs: 10_000, signal: controller.signal })
    await vi.advanceTimersByTimeAsync(10)
    controller.abort()
    await expect(pending).resolves.toBe(false)
  })

  it('does nothing when no Settings trigger exists', async () => {
    await expect(openLegacySettings({ label: LABEL, timeoutMs: 20 })).resolves.toBe(false)
  })
})
