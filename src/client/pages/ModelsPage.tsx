import { useEffect } from 'react'
import { ModelsSettings } from '../settings/Section.tsx'
import type { PageViewProps } from './types.ts'
import css from './SettingsPages.module.css'

export function ModelsPage({ state, actions, locale }: PageViewProps) {
  useEffect(() => {
    if (state.status === 'ready' && state.models.status === 'idle') actions.loadModels()
  }, [state.status, state.models.status, actions.loadModels])
  return <div className={css.page}>
    <ModelsSettings state={state} t={actions.t} locale={locale} disabled={!state.writable}
      onEdit={actions.editModelLimits} setModelEnabled={actions.setModelEnabled} loadModels={actions.loadModels}
      onEnableFree={() => { actions.edit('freeEnabled', 'true') }}
      surface="page" />
  </div>
}
