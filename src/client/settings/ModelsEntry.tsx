import { useState, type ReactNode } from 'react'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { PROFILE_ENTRY_ID } from '../../shared/contracts.ts'
import { SETTINGS_MODELS_PROVIDER_CARD_SLOT } from '../host-slots.ts'
import { openSettingsSection } from './navigation.ts'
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
): () => void {
  return ctx.slots.inject(SETTINGS_MODELS_PROVIDER_CARD_SLOT, () => ctx.slots.register({
    name: SETTINGS_MODELS_PROVIDER_CARD_SLOT,
    key: PROFILE_ENTRY_ID,
  }, () => <SettingsModelsEntry resolveCopy={resolveCopy} resolveSectionLabel={resolveSectionLabel} />))
}

export function SettingsModelsEntry(props: {
  readonly resolveCopy: () => SettingsModelsEntryCopy
  readonly resolveSectionLabel: () => string
}): ReactNode {
  const copy = props.resolveCopy()
  const [unavailable, setUnavailable] = useState(false)
  return <>
    <button
      type="button"
      className={css.entry}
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
