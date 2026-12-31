import type { Context } from '@deepseek-ai/cordis'
import { SETTINGS_SECTION_ID } from '../host-slots.ts'
import type { SettingsPanel } from './tabs.ts'

export const SETTINGS_NAV_ROW_SELECTOR = '[role="dialog"] nav button'

const SETTINGS_NAVIGATION_TIMEOUT_MS = 1500

const SETTINGS_TRIGGER_SELECTORS = ['[data-slot="settings.trigger"]', '[data-slot="settings.launcher"]'] as const

export function findSettingsNavRow(label: string, root: ParentNode = document): HTMLElement | undefined {
  const wanted = String(label ?? '').trim()
  if (wanted.length === 0) return undefined
  for (const row of root.querySelectorAll<HTMLElement>(SETTINGS_NAV_ROW_SELECTOR)) {
    if (String(row.textContent ?? '').trim() === wanted) return row
  }
  return undefined
}

export function openSettingsSection(label: string, root: ParentNode = document): boolean {
  const row = findSettingsNavRow(label, root)
  if (row === undefined) return false
  row.click()
  return true
}

function findSettingsTrigger(root: ParentNode = document): HTMLButtonElement | undefined {
  for (const selector of SETTINGS_TRIGGER_SELECTORS) {
    for (const anchor of root.querySelectorAll<HTMLElement>(selector)) {
      const button = anchor instanceof HTMLButtonElement ? anchor
        : anchor.closest('button') ?? anchor.querySelector('button')
      if (button !== undefined && button !== null && !button.disabled) return button
    }
  }
  return undefined
}

function waitFor(
  root: ParentNode,
  read: () => HTMLElement | undefined,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<HTMLElement | undefined> {
  const existing = read()
  if (existing !== undefined) return Promise.resolve(existing)
  if (signal?.aborted) return Promise.resolve(undefined)
  return new Promise(resolve => {
    let settled = false
    const finish = (value: HTMLElement | undefined): void => {
      if (settled) return
      settled = true
      observer?.disconnect()
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      resolve(value)
    }
    const check = (): void => {
      const found = read()
      if (found !== undefined) finish(found)
    }
    const abort = (): void => { finish(undefined) }
    const observer = typeof MutationObserver === 'undefined' ? undefined
      : new MutationObserver(check)
    observer?.observe(root instanceof Document ? root.documentElement ?? root : root as Node, {
      childList: true, subtree: true, characterData: true, attributes: true,
    })
    const timer = setTimeout(() => { finish(read()) }, timeoutMs)
    signal?.addEventListener('abort', abort, { once: true })
    check()
  })
}

async function openSettingsDialog(root: ParentNode, timeoutMs: number, signal?: AbortSignal): Promise<boolean> {
  const trigger = findSettingsTrigger(root)
  if (!trigger) return false
  if (trigger.getAttribute('aria-haspopup') !== 'menu') {
    trigger.click()
    return true
  }

  // The account launcher renders its menu in a portal. Identify Settings by
  // its icon so this works in every locale and with an unbound shortcut.
  const expanded = () => trigger.getAttribute('aria-expanded') === 'true'
  const wasOpen = expanded()
  const otherMenus = new Set(wasOpen ? [] : root.querySelectorAll('[role="menu"]'))
  const closeMenu = () => { if (!wasOpen && expanded()) trigger.click() }
  // Close our menu before the next request starts, never after it takes over.
  signal?.addEventListener('abort', closeMenu, { once: true })
  if (!wasOpen) trigger.click()
  const item = await waitFor(root, () => {
    if (!expanded()) return
    for (const menu of root.querySelectorAll('[role="menu"]')) {
      if (otherMenus.has(menu)) continue
      const icon = menu.querySelector('[data-icon="dsw-icon-settings-outline-regular"]')
      const button = icon?.closest<HTMLButtonElement>('button[role="menuitem"]')
      if (button && !button.disabled) return button
    }
  }, timeoutMs, signal)
  signal?.removeEventListener('abort', closeMenu)
  if (signal?.aborted) return false
  if (!item) {
    closeMenu()
    return false
  }
  item.click()
  return true
}

// The service is optional on 0.3 and may appear or disappear while mounted.
function openNativeSettings(ctx: Context): boolean {
  try {
    const navigation: { open(target: { section: string }): void } | undefined = ctx.get('settingsNavigation')
    if (typeof navigation?.open !== 'function') return false
    navigation.open({ section: SETTINGS_SECTION_ID })
    return true
  } catch {
    return false
  }
}

export async function openLegacySettings(options: {
  label: string
  root?: ParentNode
  timeoutMs?: number
  signal?: AbortSignal
}): Promise<boolean> {
  const { label, signal, timeoutMs = SETTINGS_NAVIGATION_TIMEOUT_MS } = options
  if (signal?.aborted) return false
  if (typeof document === 'undefined' && !options.root) return false
  const root = options.root ?? document
  if (openSettingsSection(label, root)) return true
  if (!await openSettingsDialog(root, timeoutMs, signal)) return false
  const row = await waitFor(root, () => findSettingsNavRow(label, root), timeoutMs, signal)
  if (!row || signal?.aborted) return false
  row.click()
  return true
}

export interface SettingsRequest {
  target: SettingsPanel
  finish: (opened: boolean) => void
}

export type SettingsReceiver = (request: SettingsRequest | 'overview' | null) => void

// Only dialogs subscribe. New jumps go to the most recently mounted dialog.
export function createSettingsNavigation(ctx: Context, label: () => string) {
  const dialogs: SettingsReceiver[] = []
  let opening: AbortController | undefined
  let pending: SettingsRequest | undefined
  let owner: SettingsReceiver | undefined
  let mountTimer: ReturnType<typeof setTimeout> | undefined

  function deliver(listener: SettingsReceiver) {
    if (!pending || owner) return
    clearTimeout(mountTimer)
    owner = listener
    listener(pending)
  }

  function attach(listener: SettingsReceiver) {
    dialogs.push(listener)
    deliver(listener)
    return () => {
      const index = dialogs.indexOf(listener)
      if (index === -1) return
      dialogs.splice(index, 1)
      if (owner !== listener) return
      owner = undefined
      // StrictMode reattaches synchronously. Only cancel a real dialog exit.
      const request = pending
      if (request) queueMicrotask(() => { if (!owner) request.finish(false) })
    }
  }

  function cancelPrevious() {
    opening?.abort()
    opening = undefined
    pending?.finish(false)
  }

  function openFromDialog() {
    cancelPrevious()
    return openNativeSettings(ctx) || openSettingsSection(label())
  }

  async function open(target?: SettingsPanel, signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) return false
    // Cancel before waiting for the host, so an older menu or row cannot win.
    cancelPrevious()
    if (!openNativeSettings(ctx)) {
      const controller = new AbortController()
      opening = controller
      const wait = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
      const opened = await openLegacySettings({ label: label(), signal: wait })
      if (opening !== controller) return false
      opening = undefined
      if (!opened) return false
    }
    if (signal?.aborted) return false
    const receive = dialogs.at(-1)
    // The sidebar only asks to open the section. A newly mounted view
    // starts on overview, and a slow config load is still a successful open.
    if (!target) {
      receive?.('overview')
      return true
    }
    return new Promise<boolean>(resolve => {
      const abort = () => finish(false)
      function finish(opened: boolean) {
        if (pending?.finish !== finish) return
        clearTimeout(mountTimer)
        signal?.removeEventListener('abort', abort)
        pending = undefined
        const listener = owner
        owner = undefined
        listener?.(null)
        resolve(opened)
      }
      signal?.addEventListener('abort', abort, { once: true })
      pending = { target, finish }
      // Bound the wait for the dialog, not the host's config load.
      if (receive) deliver(receive)
      else mountTimer = setTimeout(abort, SETTINGS_NAVIGATION_TIMEOUT_MS)
    })
  }

  return { attach, open, openFromDialog }
}
