import { useState, type ReactNode } from 'react'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { DISPLAY_NAME, PROFILE_ENTRY_ID } from '../../shared/contracts.ts'
import { GoRowIcon } from '../GoMark.tsx'
import { SETTINGS_MODELS_FOOTER_SLOT } from '../host-slots.ts'
import { HostSchemeProvider, type HostScheme, useGoThemeTokens } from '../theme/host-scheme.ts'
import { themeStyle } from '../theme/tokens.ts'
import { openNativeSettings, openSettingsSection } from './navigation.ts'
import css from './ModelsEntry.module.css'

export interface SettingsModelsEntryCopy {
  readonly open: string
  readonly hint: string
  readonly unavailable: string
}

export function installSettingsModelsEntry(
  ctx: ClientContext,
  resolveCopy: () => SettingsModelsEntryCopy,
  resolveSectionLabel: () => string,
  hostScheme?: HostScheme,
): () => void {
  return ctx.slots.inject(SETTINGS_MODELS_FOOTER_SLOT, () => ctx.slots.register({
    name: SETTINGS_MODELS_FOOTER_SLOT,
    id: PROFILE_ENTRY_ID,
    order: 100,
  }, () => <HostSchemeProvider source={hostScheme}>
    <SettingsModelsEntry resolveCopy={resolveCopy} open={() => openNativeSettings(ctx) || openSettingsSection(resolveSectionLabel())} />
  </HostSchemeProvider>))
}

function SettingsModelsEntry(props: {
  readonly resolveCopy: () => SettingsModelsEntryCopy
  readonly open: () => boolean
}): ReactNode {
  const copy = props.resolveCopy()
  const tokens = useGoThemeTokens()
  const [unavailable, setUnavailable] = useState(false)
  return <div className={css.card} style={themeStyle(tokens)}>
    <div className={css.head}>
      <GoRowIcon size={15} className={css.logo} />
      <span className={css.title}>{DISPLAY_NAME}</span>
    </div>
    <button
      type="button"
      className={css.entry}
      onClick={() => { setUnavailable(!props.open()) }}
    >
      <span className={css.text}>
        <span className={css.label}>{copy.open}</span>
        <span className={css.hint}>{copy.hint}</span>
      </span>
      <span className={css.arrow} aria-hidden="true">→</span>
    </button>
    {unavailable ? <p className={css.notice} role="status">{copy.unavailable}</p> : null}
  </div>
}
