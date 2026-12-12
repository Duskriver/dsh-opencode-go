import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { GoRowIcon, goRowMaskSvg } from '../GoMark.tsx'
import { SETTINGS_SECTION_ICON_SLOT, SETTINGS_SECTION_ID } from '../host-slots.ts'

export const SETTINGS_NAV_MARKER = 'data-opencode-go-nav-icon'

export const SETTINGS_NAV_ROW_SELECTOR = '[role="dialog"] nav button'

export function isOwnSettingsNavRow(rowText: string | null | undefined, wantedLabel: string): boolean {
  const wanted = String(wantedLabel ?? '').trim()
  if (wanted.length === 0) return false
  return String(rowText ?? '').trim() === wanted
}

export function settingsNavMaskUrl(svg: string = goRowMaskSvg()): string {
  return 'data:image/svg+xml,' + encodeURIComponent(svg)
}

export function settingsNavIconCss(maskUrl: string): string {
  const hide = '[' + SETTINGS_NAV_MARKER + '] > svg, [' + SETTINGS_NAV_MARKER + '] [class*="navIcon"] { display: none; }'
  const before = [
    '[' + SETTINGS_NAV_MARKER + ']::before {',
    '  content: \'\';',
    '  flex: none;',
    '  width: 16px;',
    '  height: 16px;',
    '  background-color: currentColor;',
    '  -webkit-mask-image: url("' + maskUrl + '");',
    '  mask-image: url("' + maskUrl + '");',
    '  -webkit-mask-repeat: no-repeat;',
    '  mask-repeat: no-repeat;',
    '  -webkit-mask-position: center;',
    '  mask-position: center;',
    '  -webkit-mask-size: 16px 16px;',
    '  mask-size: 16px 16px;',
    '}',
  ].join('\n')
  return hide + '\n' + before
}

export function startSettingsNavStandIn(resolveLabel: () => string): () => void {
  if (typeof document === 'undefined' || typeof MutationObserver === 'undefined' || document.body === null) return () => {}
  const doc = document
  const style = doc.createElement('style')
  style.dataset.plugin = 'dsh-opencode-go'
  style.dataset.pluginCss = 'dsh-opencode-go/settings-nav-icon'
  style.textContent = settingsNavIconCss(settingsNavMaskUrl())
  doc.head.appendChild(style)
  let disposed = false
  let scheduled = false
  const navObservers = new Map<Element, MutationObserver>()
  const syncNavObservers = (): void => {
    const activeNavs = new Set(doc.querySelectorAll('[role="dialog"] nav'))
    for (const [nav, navObserver] of navObservers) {
      if (!activeNavs.has(nav)) {
        navObserver.disconnect()
        navObservers.delete(nav)
      }
    }
    for (const nav of activeNavs) {
      if (navObservers.has(nav)) continue
      const navObserver = new MutationObserver(schedule)
      navObserver.observe(nav, { childList: true, subtree: true, characterData: true })
      navObservers.set(nav, navObserver)
    }
  }
  const sync = (): void => {
    scheduled = false
    if (disposed) return
    syncNavObservers()
    const wanted = resolveLabel()
    for (const row of doc.querySelectorAll<HTMLElement>(SETTINGS_NAV_ROW_SELECTOR)) {
      if (isOwnSettingsNavRow(row.textContent, wanted)) row.setAttribute(SETTINGS_NAV_MARKER, '')
      else row.removeAttribute(SETTINGS_NAV_MARKER)
    }
  }
  const schedule = (): void => {
    if (scheduled || disposed) return
    scheduled = true
    queueMicrotask(sync)
  }
  const touchesDialog = (records: readonly MutationRecord[]): boolean => {
    for (const record of records) {
      if (record.target instanceof Element && record.target.closest('[role="dialog"]')) return true
      for (const node of [...record.addedNodes, ...record.removedNodes]) {
        if (!(node instanceof Element)) continue
        if (node.matches('[role="dialog"], [role="dialog"] *') || node.querySelector('[role="dialog"]')) return true
      }
    }
    return false
  }
  sync()
  const observer = new MutationObserver(records => {
    if (touchesDialog(records)) schedule()
  })
  observer.observe(doc.body, { childList: true, subtree: true })
  return () => {
    if (disposed) return
    disposed = true
    observer.disconnect()
    for (const navObserver of navObservers.values()) navObserver.disconnect()
    navObservers.clear()
    for (const row of doc.querySelectorAll<HTMLElement>('[' + SETTINGS_NAV_MARKER + ']')) row.removeAttribute(SETTINGS_NAV_MARKER)
    style.remove()
  }
}

export function installSettingsNavIcon(ctx: ClientContext, resolveLabel: () => string): void {
  let stopStandIn: (() => void) | undefined
  let hostPaints = false
  ctx.effect(() => ctx.slots.inject(SETTINGS_SECTION_ICON_SLOT, () => {
    hostPaints = true
    stopStandIn?.()
    stopStandIn = undefined
    const dispose = ctx.slots.register({
      name: SETTINGS_SECTION_ICON_SLOT,
      id: SETTINGS_SECTION_ID,
    }, (owner: { size?: number } = {}) => <GoRowIcon size={owner.size ?? 16} />)
    return typeof dispose === 'function' ? dispose : () => {}
  }), 'llm-opencode-go: settings nav icon seat')
  if (!hostPaints) stopStandIn = startSettingsNavStandIn(resolveLabel)
  ctx.effect(() => () => {
    stopStandIn?.()
    stopStandIn = undefined
  }, 'llm-opencode-go: settings nav icon stand-in')
}
