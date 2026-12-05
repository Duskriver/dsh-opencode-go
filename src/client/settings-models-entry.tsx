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
 * Older hosts never declare the seat: `slots.inject` simply never calls the
 * factory, so nothing is registered and nothing changes there.
 */
import type { ReactNode } from 'react'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { PROFILE_ENTRY_ID } from '../contracts.ts'
import { SETTINGS_MODELS_PROVIDER_CARD_SLOT } from './host-slots.ts'
import { SETTINGS_NAV_ROW_SELECTOR } from './settings-nav-icon.tsx'
import css from './SettingsModelsEntry.module.css'

/** Copy resolved at render time, so a locale switch needs no re-registration. */
export interface SettingsModelsEntryCopy {
  readonly open: string
  readonly hint: string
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
 * @param ctx - client root context; owns the registration effect.
 * @param resolveCopy - current localized copy, re-read on every render.
 * @param resolveSectionLabel - the settings nav row's current label.
 */
export function installSettingsModelsEntry(
  ctx: ClientContext,
  resolveCopy: () => SettingsModelsEntryCopy,
  resolveSectionLabel: () => string,
): void {
  ctx.effect(() => ctx.slots.inject(SETTINGS_MODELS_PROVIDER_CARD_SLOT, () => {
    const dispose = ctx.slots.register({
      name: SETTINGS_MODELS_PROVIDER_CARD_SLOT,
      key: PROFILE_ENTRY_ID,
    }, () => <SettingsModelsEntry resolveCopy={resolveCopy} resolveSectionLabel={resolveSectionLabel} />)
    return typeof dispose === 'function' ? dispose : () => {}
  }), 'llm-opencode-go: settings models entry')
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
  return <button
    type="button"
    className={css.entry}
    title={copy.hint}
    onClick={() => { openSettingsSection(props.resolveSectionLabel()) }}
  >
    <span className={css.text}>
      <span className={css.label}>{copy.open}</span>
      <span className={css.hint}>{copy.hint}</span>
    </span>
    <span className={css.arrow} aria-hidden="true">→</span>
  </button>
}
