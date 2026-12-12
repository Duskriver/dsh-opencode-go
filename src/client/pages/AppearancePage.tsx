import { AppearanceSettings } from '../settings/Section.tsx'
import type { PageViewProps } from './types.ts'
import css from './SettingsPages.module.css'

export function AppearancePage({ state, actions }: PageViewProps) {
  const t = actions.t
  const disabled = !state.writable
  return <div className={css.page}>
    <AppearanceSettings state={state} t={t} disabled={disabled} saving={state.saving}
      onEdit={actions.edit} resetField={actions.resetField} surface="page" />
  </div>
}
