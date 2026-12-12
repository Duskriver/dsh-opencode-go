import { AccountsCard } from '../settings/Section.tsx'
import { DEFAULT_GO_PLAN, GO_PLANS, type GoPlan } from '../../shared/contracts.ts'
import type { PageViewProps } from './types.ts'
import css from './SettingsPages.module.css'

export function AccountsPage({ state, actions, locale }: PageViewProps) {
  const t = actions.t
  const fallbackPlan: GoPlan = (GO_PLANS as readonly string[]).includes(state.goPlan?.text ?? '')
    ? (state.goPlan.text as GoPlan) : DEFAULT_GO_PLAN
  return <div className={css.page}>
    <AccountsCard state={state.accounts} actions={actions} writable={state.writable} t={t} locale={locale}
      fallbackPlan={fallbackPlan} defaultOpen surface="page" />
    <p className={css.footnote}>{t('accountsPageHint')}</p>
  </div>
}
