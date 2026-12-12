import { AdvancedSettings } from '../settings/Section.tsx'
import type { PageViewProps } from './types.ts'
import css from './SettingsPages.module.css'

export function AdvancedPage({ state, actions, locale }: PageViewProps) {
  const t = actions.t
  const disabled = !state.writable
  return <div className={css.page}>
    <AdvancedSettings state={state} t={t} locale={locale} disabled={disabled} saving={state.saving} invalidLabel={t('invalidValue')}
      edit={actions.edit} resetField={actions.resetField} probeConnection={actions.probeConnection} surface="page" />
  </div>
}
