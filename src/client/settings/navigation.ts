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
  if (!item || signal?.aborted) {
    if (!wasOpen && expanded()) trigger.click()
    return false
  }
  item.click()
  return true
}

// The service is optional on 0.3 and may appear or disappear while mounted.
export function openNativeSettings(ctx: Context): boolean {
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

// Only the dialog instance subscribes. Keep one destination until React mounts
// the section and acknowledges it, or the caller cancels the jump.
export function createSettingsNavigation(ctx: Context, label: () => string) {
  let receive: SettingsReceiver | undefined
  let pending: SettingsRequest | undefined
  let mountTimer: ReturnType<typeof setTimeout> | undefined

  function attach(listener: SettingsReceiver) {
    receive = listener
    clearTimeout(mountTimer)
    if (pending) listener(pending)
    return () => {
      if (receive !== listener) return
      receive = undefined
      // StrictMode reattaches synchronously. Only cancel a real dialog exit.
      const request = pending
      if (request) queueMicrotask(() => { if (!receive) request.finish(false) })
    }
  }

  async function open(target?: SettingsPanel, signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) return false
    if (!openNativeSettings(ctx) && !await openLegacySettings({ label: label(), signal })) return false
    if (signal?.aborted) return false
    pending?.finish(false)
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
        receive?.(null)
        resolve(opened)
      }
      signal?.addEventListener('abort', abort, { once: true })
      pending = { target, finish }
      // Bound the wait for the dialog, not the host's config load.
      if (receive) receive(pending)
      else mountTimer = setTimeout(abort, SETTINGS_NAVIGATION_TIMEOUT_MS)
    })
  }

  return { attach, open }
}
