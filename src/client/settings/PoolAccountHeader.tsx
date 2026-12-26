import { IconChevronDownOutlineRegular as ChevronDown } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { USAGE_WINDOWS } from '../../shared/contracts.ts'
import type { Translate } from '../i18n/index.ts'
import { quotaLevel, resetCountdown } from '../usage/usage-shared.tsx'
import type { GoAccountsActions, GoAccountsState } from './controller.ts'
import { rowStatus } from './pool-summary.ts'
import css from './Accounts.module.css'

export function PoolAccountHeader({ group, state, actions, index, panelId, disabled, expanded, toggle, t }: {
  group: string
  state: GoAccountsState
  actions: GoAccountsActions
  index: number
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
      </span>
      <label className={css.pick}>
        {state.mode === 'single'
          ? <input type="radio" name={group} checked={state.activeRef === account.apiKeyEnv}
            aria-label={t('singleSelect', { name: label })} disabled={disabled}
            onChange={() => { void actions.selectSingleAccount(account.apiKeyEnv) }} />
          : <input type="checkbox" checked={account.enabled !== false}
            aria-label={t('poolEnable', { name: label })} disabled={disabled}
            onChange={event => { void actions.setAccountEnabled(account.apiKeyEnv, event.target.checked) }} />}
      </label>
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
