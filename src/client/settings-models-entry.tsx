/**
 * The OpenCode Go entry inside the official Models settings page.
 *
 * DSH 0.2.2 lists configurable providers under Settings → Models. Without a
 * directory entry this plugin's route is missing from that list, so users
 * cannot tell the plugin is installed and the host's generic provider form
 * cannot configure a multi-account plugin anyway (#124, #133). The host
 * renders our provider card seat inside the row; this entry is the one action
 * it carries: open the plugin's own settings page, where accounts, API keys,
 * quota and model switches live.
 *
 * The same seat is rendered in the first-use setup card (no other usable
 * provider, empty settings path, credential not configured). That card opens
 * the host's read-only editor immediately, with Cancel as the only action.
 * The rules below hide that editor as well as the row's generic Edit button.
 *
 * The provider list is a vertical flex and the add button sits outside it.
 * `order: 1` on our list item pins the entry after every other card (they
 * keep the default order 0) without depending on directory insertion order.
 *
 * Older hosts never declare the seat: `slots.inject` simply never calls the
 * factory, so nothing is registered and nothing changes there.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { DISPLAY_NAME, PROFILE_ENTRY_ID, PROVIDER_ID } from '../contracts.ts'
import { SETTINGS_MODELS_PROVIDER_CARD_SLOT } from './host-slots.ts'
import { SETTINGS_NAV_ROW_SELECTOR } from './settings-nav-icon.tsx'
import css from './SettingsModelsEntry.module.css'

/** Marks the one host provider card this plugin owns on the Models page. */
export const SETTINGS_MODELS_CARD_MARKER = 'data-opencode-go-models-card'

/** Stylesheet identity (`data-plugin-css`) shared by every mount of these rules. */
const CARD_STYLE_ID = 'dsh-opencode-go/settings-models-entry'

/**
 * The host paints its generic provider editor affordance (a secondary "Edit"
 * button) in every Models row and has no declaration flag to opt out. This
 * plugin's profile is its whole settings document, so that editor can only
 * render the host's read-only "edit the config file" fallback — a dead end the
 * user reached from a row that already carries the real entry. The rule hides
 * that one control inside the card we own.
 *
 * The accessible name is `"<Edit> <displayName> (<provider>)"`. Matching the
 * suffix keeps a translated verb from mattering and avoids a substring hit on
 * a shorter label. The host's remove control uses the same suffix with a
 * `dangerButton` class, so it stays visible.
 * @param displayName - the provider name the host prints in that label.
 * @param provider - the route id the host prints in parentheses.
 * @returns the stylesheet text; empty when the identity cannot be matched.
 */
export function settingsModelsEntryCss(displayName: string = DISPLAY_NAME, provider: string = PROVIDER_ID): string {
  const name = cssString(displayName)
  const id = cssString(provider)
  if (name.length === 0 || id.length === 0) return ''
  const suffix = `${name} (${id})`
  const card = `[${SETTINGS_MODELS_CARD_MARKER}]`
  const edit = `${card} button[aria-label$="${suffix}"]:not([class*="dangerButton"])`
  // The setup card has no Edit control: the read-only editor is a sibling of
  // the slot and its Cancel button is the only action. Hide that sibling.
  // A row that still has the Edit button (even while this rule hides it) is
  // not a setup card, so its title row stays.
  const setupEditor = `${card}:not(:has(button[aria-label$="${suffix}"])) > :not([data-slot="${SETTINGS_MODELS_PROVIDER_CARD_SLOT}"]):has(button)`
  return [
    `${card} { order: 1; }`,
    `${edit} { display: none !important; }`,
    `${setupEditor} { display: none !important; }`,
  ].join('\n')
}

/** Escape a value placed inside a double-quoted CSS attribute selector. */
function cssString(value: string): string {
  return String(value ?? '').trim().replace(/["\\]/g, '\\$&')
}

/**
 * Install the card stylesheet. A later call reuses the tag identified by
 * `data-plugin-css` and bumps its user count; the tag leaves when the last
 * caller cleans up. Calling the cleanup twice is a no-op.
 * @returns a cleanup that releases this call's claim on the stylesheet.
 */
export function installSettingsModelsEntryStyles(): () => void {
  if (typeof document === 'undefined' || document.head === null) return () => {}
  const selector = `style[data-plugin-css="${CARD_STYLE_ID}"]`
  let style = document.head.querySelector<HTMLStyleElement>(selector)
  if (style === null) {
    style = document.createElement('style')
    style.dataset.plugin = 'dsh-opencode-go'
    style.dataset.pluginCss = CARD_STYLE_ID
    style.textContent = settingsModelsEntryCss()
    document.head.appendChild(style)
  }
  style.dataset.users = String(Number(style.dataset.users ?? '0') + 1)
  let released = false
  return () => {
    if (released) return
    released = true
    const current = style.isConnected ? style : document.head?.querySelector<HTMLStyleElement>(selector) ?? null
    if (current === null) return
    const next = Number(current.dataset.users ?? '1') - 1
    if (next <= 0) current.remove()
    else current.dataset.users = String(next)
  }
}

/** Copy resolved at render time, so a locale switch needs no re-registration. */
export interface SettingsModelsEntryCopy {
  readonly open: string
  readonly hint: string
  /** Shown when the settings navigation row cannot be found. */
  readonly unavailable: string
}

/** Owner props the host passes to one provider-card entry. */
export interface SettingsModelsEntryOwnerProps {
  readonly provider?: { readonly displayName?: string } | undefined
  readonly configured?: boolean | undefined
  readonly keyConfigured?: boolean | undefined
}

/**
 * The settings-dialog navigation row whose visible text is `label`.
 * @param label - the section's current localized label.
 * @param root - container to search; defaults to the whole document.
 * @returns the row, or undefined when this host renders no such row.
 */
export function findSettingsNavRow(label: string, root: ParentNode = document): HTMLElement | undefined {
  const wanted = String(label ?? '').trim()
  if (wanted.length === 0) return undefined
  for (const row of root.querySelectorAll<HTMLElement>(SETTINGS_NAV_ROW_SELECTOR)) {
    if (String(row.textContent ?? '').trim() === wanted) return row
  }
  return undefined
}

/**
 * Open this plugin's settings section by pressing its navigation row. The host
 * shell owns the open state, so this is the one path a section registrant has.
 * A false result means the row is not in the dialog; the caller tells the user.
 * @param label - the section's current localized label.
 * @param root - container to search; defaults to the whole document.
 * @returns whether a row was found and pressed.
 */
export function openSettingsSection(label: string, root: ParentNode = document): boolean {
  const row = findSettingsNavRow(label, root)
  if (row === undefined) return false
  row.click()
  return true
}

/**
 * Mount the Models-page entry once the host declares the provider-card seat.
 * The returned disposer withdraws the registration and its stylesheet. The
 * same function is also the effect cleanup, so a context teardown and an
 * early island withdrawal cannot run the withdrawal twice.
 * @param ctx - client root context; owns the registration effect.
 * @param resolveCopy - current localized copy, re-read on every render.
 * @param resolveSectionLabel - the settings nav row's current label.
 * @returns a disposer; calling it twice is a no-op.
 */
export function installSettingsModelsEntry(
  ctx: ClientContext,
  resolveCopy: () => SettingsModelsEntryCopy,
  resolveSectionLabel: () => string,
): () => void {
  let stopInject: (() => void) | undefined
  const stop = (): void => {
    const dispose = stopInject
    stopInject = undefined
    dispose?.()
  }
  ctx.effect(() => {
    const dispose = ctx.slots.inject(SETTINGS_MODELS_PROVIDER_CARD_SLOT, () => {
      const stopStyles = installSettingsModelsEntryStyles()
      const disposeEntry = ctx.slots.register({
        name: SETTINGS_MODELS_PROVIDER_CARD_SLOT,
        key: PROFILE_ENTRY_ID,
      }, () => <SettingsModelsEntry resolveCopy={resolveCopy} resolveSectionLabel={resolveSectionLabel} />)
      return () => {
        if (typeof disposeEntry === 'function') disposeEntry()
        stopStyles()
      }
    })
    stopInject = typeof dispose === 'function' ? dispose : undefined
    return stop
  }, 'llm-opencode-go: settings models entry')
  return stop
}

/**
 * The card content: one button that opens the plugin's settings page.
 * @param props - copy/label resolvers captured at registration time.
 * @returns the entry row.
 */
export function SettingsModelsEntry(props: {
  readonly resolveCopy: () => SettingsModelsEntryCopy
  readonly resolveSectionLabel: () => string
}): ReactNode {
  const copy = props.resolveCopy()
  const entry = useRef<HTMLButtonElement | null>(null)
  const [unavailable, setUnavailable] = useState(false)
  // The host owns the list item around this seat (a provider row or the
  // first-use setup card). Mark that item so the stylesheet can hide the
  // generic editor and pin the item to the end of the flex list.
  useEffect(() => {
    const card = entry.current?.closest('li')
    if (card == null) return
    card.setAttribute(SETTINGS_MODELS_CARD_MARKER, '')
    return () => { card.removeAttribute(SETTINGS_MODELS_CARD_MARKER) }
  }, [])
  return <>
    <button
      ref={entry}
      type="button"
      className={css.entry}
      title={copy.hint}
      onClick={() => { setUnavailable(!openSettingsSection(props.resolveSectionLabel())) }}
    >
      <span className={css.text}>
        <span className={css.label}>{copy.open}</span>
        <span className={css.hint}>{copy.hint}</span>
      </span>
      <span className={css.arrow} aria-hidden="true">→</span>
    </button>
    {unavailable ? <p className={css.notice} role="status">{copy.unavailable}</p> : null}
  </>
}
