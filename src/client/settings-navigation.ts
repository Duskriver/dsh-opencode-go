/**
 * Bring the reader from a plugin surface to this plugin's settings section.
 *
 * The host owns the settings dialog and its open state, so a registrant can
 * only press the existing trigger and then the matching nav row. The two DOM
 * helpers are the smallest part of the OpenCode Go Models-page entry (#136);
 * that page's card, styles and provider-seat wiring are intentionally not
 * copied here. When a host later exposes a settings-open callback, callers can
 * pass it before this DOM fallback.
 */
import { SETTINGS_NAV_ROW_SELECTOR } from './settings-nav-icon.tsx'

/** How long a closed dialog may take to mount its navigation rows. */
export const SETTINGS_NAVIGATION_TIMEOUT_MS = 1500

/** Candidate anchors the shell paints around its Settings trigger. */
const SETTINGS_TRIGGER_SELECTORS = ['[data-slot="settings.trigger"]', '[data-slot="settings.launcher"]'] as const

/** The settings-dialog navigation row whose visible text is `label`. */
export function findSettingsNavRow(label: string, root: ParentNode = document): HTMLElement | undefined {
  const wanted = String(label ?? '').trim()
  if (wanted.length === 0) return undefined
  for (const row of root.querySelectorAll<HTMLElement>(SETTINGS_NAV_ROW_SELECTOR)) {
    if (String(row.textContent ?? '').trim() === wanted) return row
  }
  return undefined
}

/**
 * Open one settings section by pressing its navigation row.
 * @returns whether a row was found and pressed.
 */
export function openSettingsSection(label: string, root: ParentNode = document): boolean {
  const row = findSettingsNavRow(label, root)
  if (row === undefined) return false
  row.click()
  return true
}

/** The host's Settings button around the trigger content slot, if present. */
export function findSettingsTrigger(root: ParentNode = document): HTMLButtonElement | undefined {
  for (const selector of SETTINGS_TRIGGER_SELECTORS) {
    for (const anchor of root.querySelectorAll<HTMLElement>(selector)) {
      const button = anchor instanceof HTMLButtonElement ? anchor
        : anchor.closest('button') ?? anchor.querySelector('button')
      if (button !== undefined && button !== null && !button.disabled) return button
    }
  }
  return undefined
}

/** Bring an already mounted section back to its overview tab. */
function selectOverviewTab(root: ParentNode): void {
  const tab = root.querySelector<HTMLElement>('#opencode-go-tab-overview')
  if (tab === null || tab.getAttribute('aria-selected') === 'true') return
  tab.click()
}

/** Wait for a node the host mounts asynchronously after the trigger click. */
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

export interface OpenOpencodeGoSettingsOptions {
  /** Current localized section label, exactly as the nav row renders it. */
  label: string
  /** Container to search; defaults to the document. */
  root?: ParentNode
  /** Host callback that opens settings, preferred over pressing the trigger. */
  open?: () => void | Promise<void>
  /** Bound for mounting the dialog and finding the row. */
  timeoutMs?: number
  signal?: AbortSignal
}

/**
 * Open Settings → OpenCode Go on its overview tab.
 *
 * If the dialog is already open the nav row is pressed directly; otherwise the
 * host's Settings trigger is pressed and the row is awaited. A mounted section
 * on another tab is returned to the plugin's own overview control.
 * @returns whether the section row was found and pressed.
 */
export async function openOpencodeGoSettings(options: OpenOpencodeGoSettingsOptions): Promise<boolean> {
  if (typeof document === 'undefined' && options.root === undefined) return false
  const root = options.root ?? document
  const timeoutMs = options.timeoutMs ?? SETTINGS_NAVIGATION_TIMEOUT_MS
  if (openSettingsSection(options.label, root)) {
    selectOverviewTab(root)
    return true
  }
  try {
    if (options.open !== undefined) await options.open()
    else findSettingsTrigger(root)?.click()
  } catch {
    return false
  }
  const row = await waitFor(root, () => findSettingsNavRow(options.label, root), timeoutMs, options.signal)
  if (row === undefined || options.signal?.aborted) return false
  row.click()
  // A newly mounted section starts on Overview; an already mounted section on
  // another tab needs its own tab control pressed.
  selectOverviewTab(root)
  await Promise.resolve()
  selectOverviewTab(root)
  return true
}
