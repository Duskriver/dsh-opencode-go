import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { PROFILE_ENTRY_ID } from '../../shared/contracts.ts'
import { GoRowIcon } from '../GoMark.tsx'
import { PLUGIN_BUNDLE_SETTINGS_SLOT } from '../host-slots.ts'
import { HostSchemeProvider, type HostScheme, useGoThemeTokens } from '../theme/host-scheme.ts'
import { themeStyle } from '../theme/tokens.ts'
import { openOpencodeGoSettings } from './navigation.ts'
import type { SettingsTab } from './tabs.ts'
import css from './BundleSettingsEntry.module.css'

const BUNDLE_PACKAGE_NAME = 'dsh-opencode-go'

export interface BundleSettingsSubject {
  readonly kind: 'bundle' | 'row' | 'item'
  readonly pkg?: { readonly name?: string }
}

export interface BundleSettingsCopy {
  readonly title: string
  readonly hint: string
  readonly accounts: string
  readonly accountsHint: string
  readonly appearance: string
  readonly appearanceHint: string
  readonly advanced: string
  readonly advancedHint: string
  readonly opening: string
  readonly unavailable: string
}

export interface BundleSettingsEntryProps {
  readonly subject?: BundleSettingsSubject
  readonly resolveCopy: () => BundleSettingsCopy
  readonly openSettings: (tab: SettingsTab, signal: AbortSignal) => Promise<boolean>
}

/**
 * DSH 0.4 declares `plugins.bundle.settings`, while this package's workspace
 * type dependencies are pinned to 0.3. Keep the one newer-slot call isolated
 * here so the rest of the client stays on the checked slot table.
 */
type BundleSettingsSlot = {
  inject(key: string, callback: () => () => void): () => void
  register(
    options: { readonly name: string; readonly id: string; readonly order?: number },
    component: (props: { readonly subject?: BundleSettingsSubject }) => ReactNode,
  ): () => void
}

export function installBundleSettingsEntry(
  ctx: ClientContext,
  resolveCopy: () => BundleSettingsCopy,
  resolveSectionLabel: () => string,
  hostScheme?: HostScheme,
): () => void {
  const slots = ctx.slots as unknown as BundleSettingsSlot
  return slots.inject(PLUGIN_BUNDLE_SETTINGS_SLOT, () => slots.register({
    name: PLUGIN_BUNDLE_SETTINGS_SLOT,
    id: PROFILE_ENTRY_ID,
    order: 100,
  }, ({ subject }) => (
    <HostSchemeProvider source={hostScheme}>
      <BundleSettingsEntry
        subject={subject}
        resolveCopy={resolveCopy}
        openSettings={(tab, signal) => openOpencodeGoSettings({
          label: resolveSectionLabel(),
          tab,
          expandAccounts: tab === 'overview',
          signal,
        })}
      />
    </HostSchemeProvider>
  )))
}

export function BundleSettingsEntry(props: BundleSettingsEntryProps): ReactNode {
  const copy = props.resolveCopy()
  const tokens = useGoThemeTokens()
  const titleId = useId()
  const mounted = useRef(true)
  const abortRef = useRef<AbortController | null>(null)
  const [pending, setPending] = useState<SettingsTab | null>(null)
  const [unavailable, setUnavailable] = useState(false)
  useEffect(() => () => {
    mounted.current = false
    abortRef.current?.abort()
  }, [])
  const subject = props.subject
  if (subject?.kind !== 'bundle' || subject.pkg?.name !== BUNDLE_PACKAGE_NAME) return null

  const open = async (tab: SettingsTab): Promise<void> => {
    if (pending !== null) return
    setUnavailable(false)
    setPending(tab)
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    let opened = false
    try { opened = await props.openSettings(tab, controller.signal) } catch { opened = false }
    if (abortRef.current === controller) abortRef.current = null
    if (!mounted.current) return
    setPending(null)
    if (!opened) setUnavailable(true)
  }

  const entries: readonly { tab: SettingsTab; label: string; hint: string; icon: ReactNode }[] = [
    { tab: 'overview', label: copy.accounts, hint: copy.accountsHint, icon: <AccountIcon /> },
    { tab: 'appearance', label: copy.appearance, hint: copy.appearanceHint, icon: <AppearanceIcon /> },
    { tab: 'advanced', label: copy.advanced, hint: copy.advancedHint, icon: <AdvancedIcon /> },
  ]

  return (
    <section className={css.card} style={themeStyle(tokens)} aria-labelledby={titleId}>
      <div className={css.head}>
        <div className={css.heading}>
          <GoRowIcon size={15} className={css.logo} />
          <h4 id={titleId} className={css.title}>{copy.title}</h4>
        </div>
        <p className={css.hint}>{copy.hint}</p>
      </div>
      <div className={css.grid}>
        {entries.map(entry => (
          <button
            key={entry.tab}
            type="button"
            className={css.entry}
            aria-disabled={pending !== null || undefined}
            aria-busy={pending === entry.tab || undefined}
            onClick={() => { void open(entry.tab) }}
          >
            <span className={css.icon} aria-hidden="true">{entry.icon}</span>
            <span className={css.copy}>
              <span className={css.label}>{entry.label}</span>
              <span className={css.description}>{entry.hint}</span>
            </span>
            {pending === entry.tab
              ? <span className={css.spinner} aria-hidden="true" />
              : <svg className={css.arrow} viewBox="0 0 16 16" width="14" height="14" fill="none" aria-hidden="true" focusable="false">
                <path d="M6 3.5 10.5 8 6 12.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>}
          </button>
        ))}
      </div>
      {pending !== null ? <p className={css.srOnly} role="status">{copy.opening}</p> : null}
      {unavailable ? <p className={css.notice} role="status">{copy.unavailable}</p> : null}
    </section>
  )
}

function AccountIcon(): ReactNode {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <circle cx="12" cy="8" r="3.25" />
      <path d="M5.5 19.25c.7-3.1 3.1-4.75 6.5-4.75s5.8 1.65 6.5 4.75" />
    </svg>
  )
}

function AppearanceIcon(): ReactNode {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M12 3.5a8.5 8.5 0 1 0 0 17c1.2 0 1.9-.7 1.9-1.7 0-.7-.3-1.2-.3-1.8 0-.8.6-1.4 1.5-1.4h1.3c2.3 0 4.1-1.8 4.1-4.1 0-4.4-3.8-8-8.5-8Z" />
      <circle cx="7.8" cy="11.2" r="1" fill="currentColor" stroke="none" />
      <circle cx="10.4" cy="7.6" r="1" fill="currentColor" stroke="none" />
      <circle cx="14.7" cy="7.4" r="1" fill="currentColor" stroke="none" />
      <circle cx="17.2" cy="10.7" r="1" fill="currentColor" stroke="none" />
    </svg>
  )
}

function AdvancedIcon(): ReactNode {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M4 7h9M17 7h3M4 17h3M11 17h9M4 12h3M11 12h9" />
      <circle cx="15" cy="7" r="2" />
      <circle cx="9" cy="12" r="2" />
      <circle cx="7" cy="17" r="2" />
    </svg>
  )
}
