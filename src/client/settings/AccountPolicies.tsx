import css from './Accounts.module.css'
import { Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Translate } from '../i18n/index.ts'
import type { GoAccountsActions, GoAccountsState } from './controller.ts'
import { subagentPoolBlocker, subagentPoolCooling, subagentPoolProblem } from './account-status.ts'
import { HintMark } from './Fields.tsx'

function policyStatus(state: GoAccountsState, writable: boolean, t: Translate) {
  const blocker = subagentPoolBlocker(state, writable)
  const paused = state.autoAssignSubagents && state.subagentPool?.ready === false
  if (blocker) return {
    tone: blocker === 'subagentPoolNeedsAccounts' || paused ? 'warning' : 'idle',
    paused, text: t(blocker), role: 'status',
  }
  if (!state.autoAssignSubagents) return {
    tone: 'idle', paused: false, text: t('subagentInactiveHint', { count: state.subagentPool?.configuredCount ?? 0 }),
  }
  const problem = subagentPoolProblem(state, writable)
  if (problem) return { tone: 'warning', paused, text: t(problem), role: 'status' }
  if (subagentPoolCooling(state)) return { tone: 'warning', paused: false, text: t('subagentPoolCooling'), role: 'status' }
  return { tone: 'active', paused: false, text: t('subagentActiveHint', { count: state.subagentPool?.eligibleRefs.length ?? 0 }) }
}

export function AccountPolicies({ state, actions, writable, t }: {
  state: GoAccountsState
  actions: GoAccountsActions
  writable: boolean
  t: Translate
}) {
  const disabled = state.busy || state.blocked || !writable
  const { setAutoAssignSubagents, setExcludeDefaultFromSubagentPool, setSubagentPoolParticipation, selectEligibleSubagentPool } = actions
  const poolBlocker = subagentPoolBlocker(state, writable)
  const subagentStatus = policyStatus(state, writable, t)
  return <div className={css.accountsFoot} data-accounts-foot="">
    <div className={css.accountPolicies}>
      <section className={css.accountPolicyCard} data-account-policy="failover"
        aria-label={t('accountPoliciesFailover')}>
        <div className={css.accountPolicyHead}>
          <div className={css.accountPolicyHeading}>
            <h3 className={css.accountPolicyTitle}>{t('accountPoliciesFailover')}</h3>
            <HintMark hint={t('accountAutoSwitchHint')} />
          </div>
          <Switch checked={state.autoSwitch} disabled={disabled} label={t('accountAutoSwitch')}
            onChange={next => { void actions.setAutoSwitch(next) }} />
        </div>
        <p className={css.accountPolicyDesc}>{t('accountPoliciesFailoverDesc')}</p>
        <p className={css.policyStatus} data-tone={state.autoSwitch ? 'active' : 'idle'}>
          <span className={css.policyStatusDot} aria-hidden="true" />
          <span>{t(state.autoSwitch ? 'failoverActiveHint' : 'failoverInactiveHint')}</span>
        </p>
      </section>

      <section className={css.accountPolicyCard} data-account-policy="subagent"
        aria-label={t('accountPoliciesSubagent')}>
        <div className={css.accountPolicyHead}>
          <div className={css.accountPolicyHeading}>
            <h3 className={css.accountPolicyTitle}>{t('accountPoliciesSubagent')}</h3>
            <HintMark hint={t('subagentAutoAssignHint')} />
          </div>
          <Switch checked={state.autoAssignSubagents} label={t('subagentAutoAssign')}
            disabled={disabled || (!state.autoAssignSubagents && poolBlocker !== undefined)}
            title={t((!state.autoAssignSubagents ? poolBlocker : undefined) ?? 'subagentAutoAssignHint')}
            onChange={next => { void setAutoAssignSubagents(next) }} />
        </div>
        <p className={css.accountPolicyDesc}>{t('accountPoliciesSubagentDesc')}</p>
        <p className={css.policyStatus} data-tone={subagentStatus.tone} role={subagentStatus.role}>
          <span className={css.policyStatusDot} aria-hidden="true" />
          <span>
            {subagentStatus.paused ? <strong>{t('subagentPoolPaused')} · </strong> : null}
            {subagentStatus.text}
          </span>
        </p>

        {state.autoAssignSubagents ? <div className={css.accountPoolEmbedded}
          role="region" aria-label={t('subagentPoolPanelTitle')} data-account-pool-panel="">
          <div className={css.accountPoolHeader}>
            <span className={css.accountPoolLabel}>{t('subagentPoolQuickLabel')}</span>
            {poolBlocker === undefined && state.subagentPool && state.subagentPool.eligibleRefs.length === 0
              ? <button type="button" className={css.accountPoolSelectAll} disabled={disabled}
                  onClick={() => { void selectEligibleSubagentPool() }}>
                  {t('subagentPoolSelectAll')}
                </button>
              : state.subagentPool ? <span className={css.accountPoolCount} data-account-pool-count="">
                  {t('subagentPoolCount', { count: state.subagentPool.eligibleRefs.length })}
                </span> : null}
          </div>
          <div className={css.accountPoolChips} role="group" aria-label={t('subagentPoolQuickLabel')}>
            {state.entries.map((account, index) => {
              const label = account.name || t('accountDefault')
              const isActive = state.activeRef ? account.apiKeyEnv === state.activeRef : index === 0
              const poolRow = state.subagentPool?.accounts.find(row => row.ref === account.apiKeyEnv)
              const duplicateOf = poolRow?.duplicateOf
              const original = state.entries.find(row => row.apiKeyEnv === duplicateOf)
              const isUnconfigured = poolRow ? poolRow.state !== 'configured' : account.configured === false
              const isDefaultExcluded = isActive && state.excludeDefaultFromSubagentPool
              const chipDisabled = disabled || isUnconfigured || (duplicateOf !== undefined && !account.participateInSubagentPool)
              const active = account.participateInSubagentPool === true && !isDefaultExcluded && !isUnconfigured && duplicateOf === undefined
              const suffix = duplicateOf !== undefined ? t('subagentPoolChipDuplicate')
                : isUnconfigured ? t('subagentPoolChipMissing')
                  : isDefaultExcluded ? t('subagentPoolChipDefaultExcluded')
                    : undefined
              const chipTitle = duplicateOf !== undefined
                ? t('subagentPoolDuplicate', { name: original?.name || t('accountDefault') })
                : isDefaultExcluded ? t('subagentPoolDefaultExcluded')
                  : t('subagentPoolInclude')
              return <button key={account.id} type="button" className={css.accountPoolChip}
                data-account-pool-chip={account.apiKeyEnv}
                data-active={active ? 'true' : undefined}
                data-excluded={isDefaultExcluded ? 'true' : undefined}
                aria-pressed={account.participateInSubagentPool === true}
                aria-describedby={duplicateOf !== undefined ? `opencode-go-account-${index}-duplicate` : undefined}
                disabled={chipDisabled}
                title={chipTitle}
                onClick={() => { void setSubagentPoolParticipation(account.apiKeyEnv, account.participateInSubagentPool !== true) }}>
                <span className={css.accountPoolChipMark} aria-hidden="true">{active ? '✓' : '+'}</span>
                <span className={css.accountPoolChipRank}>#{index + 1}</span>
                <span className={css.accountPoolChipName}>{label}</span>
                {suffix ? <span className={css.accountPoolChipNote}>· {suffix}</span> : null}
              </button>
            })}
          </div>
          <div className={css.accountPoolFooter}>
            <label className={css.accountCheckbox}>
              <input type="checkbox" checked={state.excludeDefaultFromSubagentPool} disabled={disabled}
                onChange={event => { void setExcludeDefaultFromSubagentPool(event.currentTarget.checked) }} />
              {t('subagentPoolExcludeDefault')}
            </label>
          </div>
        </div> : null}
      </section>
    </div>
  </div>
}
