import { IconChevronDownOutlineRegular as ChevronDown } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { USAGE_WINDOWS } from '../../shared/contracts.ts'
import type { Translate } from '../i18n/index.ts'
import { quotaToneStyle } from '../theme/tokens.ts'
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
        <strong className={css.accountName} title={label}>{label}</strong>
        <span className={css.poolState} data-tone={status.tone}>
          {status.tone === 'busy'
            ? <svg className={css.poolBusyIcon} viewBox="0 0 10 10" fill="currentColor" aria-hidden="true">
              <rect x="0" y="3" width="2" height="4" />
              <rect x="4" y="0" width="2" height="10" />
              <rect x="8" y="2" width="2" height="6" />
            </svg>
            : null}
          {status.text}
        </span>
        {status.load ? <span className={css.poolLoad} title={t('poolRecent')}>{status.load}</span> : null}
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
    </div>
    {!expanded && account.usage && account.enabled !== false ? <div className={css.poolMeters}>
      {USAGE_WINDOWS.map(key => {
        const window = account.usage![key]
        const level = quotaLevel(window)
        return <div key={key} title={resetCountdown(window.resetsAt, t)}>
          <span className={css.accountBentoTop}>{t(`usage_${key}`)} <strong data-level={level}>{window.percent}%</strong></span>
          <span className={css.accountBar} style={quotaToneStyle(key)} role="progressbar" data-level={level}
            aria-valuemin={0} aria-valuemax={100} aria-valuenow={window.percent} aria-label={`${label} ${t(`usage_${key}`)}`}>
            <span className={css.accountBarFill} style={{ width: window.percent + '%' }} />
          </span>
        </div>
      })}
    </div> : null}
  </>
}
