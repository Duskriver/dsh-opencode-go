import { IconChevronDownOutlineRegular as ChevronDown, Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { USAGE_WINDOWS, type GoPlan } from '../../shared/contracts.ts'
import type { Translate } from '../i18n/index.ts'
import { quotaLevel, resetCountdown } from '../usage/usage-shared.tsx'
import type { GoAccountsActions, GoAccountsState } from './controller.ts'
import { rowStatus } from './pool-summary.ts'
import css from './Accounts.module.css'

export function PoolAccountHeader({ state, actions, index, rowPlan, panelId, disabled, expanded, toggle, t }: {
  state: GoAccountsState
  actions: GoAccountsActions
  index: number
  rowPlan: GoPlan
  panelId: string
  disabled: boolean
  expanded: boolean
  toggle: () => void
  t: Translate
}) {
  const account = state.entries[index]!
  const label = account.name || t('accountDefault')
  const status = rowStatus(state, index, t)
  return <>
    <div className={css.poolHead} data-account-main="" onClick={event => {
      if (!(event.target as HTMLElement).closest('button, input, label, [role="switch"]')) toggle()
    }}>
      <span className={css.accountNameCell}>
        <span className={css.poolDot} data-tone={status.tone} aria-hidden="true" />
        <strong className={css.accountName} title={label}>{label}</strong>
        <span className={css.accountPlanBadge}>{t(`goPlan_${rowPlan}`)}</span>
      </span>
      <Switch checked={account.enabled !== false} label={t('poolEnable', { name: label })} disabled={disabled}
        onChange={next => { void actions.setAccountEnabled(account.apiKeyEnv, next) }} />
      <button type="button" className={css.accountToggle} data-account-toggle="" aria-expanded={expanded} aria-controls={panelId}
        aria-label={t(expanded ? 'accountsDetailsHide' : 'accountsDetails', { name: label })}
        onClick={toggle}>
        <ChevronDown className={expanded ? css.chevronOpen : css.chevron} />
      </button>
      <span className={css.poolState} title={t('poolRecent')}><span data-tone={status.tone}>{status.text}</span>{status.load}</span>
    </div>
    {!expanded && account.usage && account.enabled !== false ? <div className={css.poolMeters}>
      {USAGE_WINDOWS.map(key => {
        const window = account.usage![key]
        return <div key={key} title={resetCountdown(window.resetsAt, t)}>
          <span className={css.accountBentoTop}>{t(`usage_${key}`)} <strong>{window.percent}%</strong></span>
          <span className={css.accountBar} role="progressbar" data-level={quotaLevel(window)}
            aria-valuemin={0} aria-valuemax={100} aria-valuenow={window.percent} aria-label={`${label} ${t(`usage_${key}`)}`}>
            <span className={css.accountBarFill} style={{ width: window.percent + '%' }} />
          </span>
        </div>
      })}
    </div> : null}
  </>
}
