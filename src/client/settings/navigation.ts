import { settingsTabId, type SettingsTab } from './tabs.ts'

export const SETTINGS_NAV_ROW_SELECTOR = '[role="dialog"] nav button'

const SETTINGS_NAVIGATION_TIMEOUT_MS = 1500

const SETTINGS_TRIGGER_SELECTORS = ['[data-slot="settings.trigger"]', '[data-slot="settings.launcher"]'] as const

const ACCOUNTS_TOGGLE_SELECTOR = '[aria-controls="opencode-go-accounts"]'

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

function selectSettingsTab(root: ParentNode, tab: SettingsTab): HTMLElement | undefined {
  const button = root.querySelector<HTMLElement>('#' + settingsTabId(tab))
  if (button === null) return undefined
  if (button.getAttribute('aria-selected') !== 'true') button.click()
  return button
}

async function applySettingsTab(
  root: ParentNode,
  tab: SettingsTab,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<boolean> {
  let button = selectSettingsTab(root, tab)
  if (button === undefined) {
    button = await waitFor(
      root,
      () => root.querySelector<HTMLElement>('#' + settingsTabId(tab)) ?? undefined,
      timeoutMs,
      signal,
    )
  }
  if (button === undefined || signal?.aborted) return false
  if (button.getAttribute('aria-selected') !== 'true') {
    button.click()
    if (button.getAttribute('aria-selected') !== 'true') {
      button = await waitFor(root, () => {
        const current = root.querySelector<HTMLElement>('#' + settingsTabId(tab))
        return current?.getAttribute('aria-selected') === 'true' ? current : undefined
      }, timeoutMs, signal)
      if (button === undefined || signal?.aborted) return false
    }
  }
  button.focus({ preventScroll: true })
  return true
}

function accountsToggle(root: ParentNode): HTMLElement | undefined {
  return root.querySelector<HTMLElement>(ACCOUNTS_TOGGLE_SELECTOR) ?? undefined
}

async function revealAccounts(root: ParentNode, timeoutMs: number, signal?: AbortSignal): Promise<void> {
  let toggle = accountsToggle(root)
  if (toggle === undefined) {
    toggle = await waitFor(root, () => accountsToggle(root), Math.min(timeoutMs, 800), signal)
  }
  if (toggle === undefined || signal?.aborted) return
  if (toggle.getAttribute('aria-expanded') === 'false') toggle.click()
  toggle.focus()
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

interface OpenOpencodeGoSettingsOptions {
  label: string
  tab?: SettingsTab
  expandAccounts?: boolean
  root?: ParentNode
  open?: () => void | Promise<void>
  timeoutMs?: number
  signal?: AbortSignal
}

export async function openOpencodeGoSettings(options: OpenOpencodeGoSettingsOptions): Promise<boolean> {
  if (options.signal?.aborted || (typeof document === 'undefined' && options.root === undefined)) return false
  const root = options.root ?? document
  const timeoutMs = options.timeoutMs ?? SETTINGS_NAVIGATION_TIMEOUT_MS
  const tab = options.tab ?? 'overview'
  const finish = async (): Promise<boolean> => {
    const selected = await applySettingsTab(root, tab, timeoutMs, options.signal)
    if (!selected || options.signal?.aborted) return false
    if (options.expandAccounts === true && tab === 'overview') {
      await revealAccounts(root, timeoutMs, options.signal)
    }
    return !options.signal?.aborted
  }
  if (openSettingsSection(options.label, root)) return finish()
  try {
    if (options.open !== undefined) await options.open()
    else if (!await openSettingsDialog(root, timeoutMs, options.signal)) return false
  } catch {
    return false
  }
  const row = await waitFor(root, () => findSettingsNavRow(options.label, root), timeoutMs, options.signal)
  if (row === undefined || options.signal?.aborted) return false
  row.click()
  return finish()
}
