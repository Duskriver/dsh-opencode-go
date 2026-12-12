import css from './Section.module.css'
import {
  Button,
  Switch,
  IconChevronDownOutlineRegular as ChevronDown,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { type Translate, formatDateTime } from '../presentation.ts'
import { Fragment, useEffect, useMemo, useState } from 'react'
import type { GoAccountsActions, GoAccountsState, GoAccountView } from './controller.ts'
import { subagentPoolBlocker, subagentPoolCooling, subagentPoolProblem } from './controller.ts'
import {
  MAX_ACCOUNTS,
  DEFAULT_GO_PLAN,
  GO_PLANS,
  accountPlanOf,
  USAGE_WINDOWS,
  type GoPlan,
} from '../../shared/contracts.ts'
import { quotaLevel, resetCountdown } from '../usage/usage-shared.tsx'
import { HintMark } from './Fields.tsx'

type Editor = { kind: 'add' | 'rename' | 'key' | 'remove'; ref?: string }

function compactDateTime(value: string, locale: string | undefined, t: Translate): string {
  if (!Number.isFinite(Date.parse(value))) return t('usageResetUnknown')
  return formatDateTime(value, locale, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

function stampText(at: number, locale?: string): string {
  const date = new Date(at)
  const time = formatDateTime(date, locale, { hour: '2-digit', minute: '2-digit' })
  return date.toDateString() === new Date().toDateString() ? time : `${formatDateTime(date, locale, { year: 'numeric', month: 'numeric', day: 'numeric' })} ${time}`
}

function GripIcon() {
  return <svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor" aria-hidden="true">
    <circle cx="2.5" cy="2.5" r="1.3" /><circle cx="7.5" cy="2.5" r="1.3" />
    <circle cx="2.5" cy="7" r="1.3" /><circle cx="7.5" cy="7" r="1.3" />
    <circle cx="2.5" cy="11.5" r="1.3" /><circle cx="7.5" cy="11.5" r="1.3" />
  </svg>
}

function slotAt(container: HTMLElement, clientY: number): number {
  const rows = container.querySelectorAll<HTMLElement>('[data-account-row]')
  for (let index = 0; index < rows.length; index++) {
    const box = rows[index]!.getBoundingClientRect()
    if (clientY < box.top + box.height / 2) return index
  }
  return rows.length
}

function PlanSelector({ label, hint, value, disabled, t, onSelect }: {
  label: string
  hint: string
  value: GoPlan
  disabled: boolean
  t: Translate
  onSelect: (plan: GoPlan) => void
}) {
  return <div className={css.planRow}>
    <span className={css.planMeta}>
      <span>{label}</span>
      <HintMark hint={hint} />
    </span>
    <div className={css.planSeg} role="group" aria-label={label}>
      {GO_PLANS.map(option => <button key={option} type="button" className={css.planOption}
        aria-pressed={value === option} disabled={disabled}
        onClick={() => { onSelect(option) }}>{t(`goPlan_${option}`)}</button>)}
    </div>
  </div>
}

export function AccountsCard({ state, actions, writable, t, locale, fallbackPlan = DEFAULT_GO_PLAN, defaultOpen = false, surface = 'settings' }: {
  state: GoAccountsState
  actions: GoAccountsActions
  writable: boolean
  t: Translate
  locale?: string
  fallbackPlan?: GoPlan
  defaultOpen?: boolean
  surface?: 'settings' | 'page'
}) {
  const collapsible = surface !== 'page'
  const [open, setOpen] = useState(defaultOpen || !collapsible)
  const [expandedRefs, setExpandedRefs] = useState<ReadonlySet<string>>(() => new Set())
  const [dragging, setDragging] = useState<string | null>(null)
  const [dropAt, setDropAt] = useState<number | null>(null)
  const [editor, setEditor] = useState<Editor | null>(null)
  const [name, setName] = useState('')
  const [key, setKey] = useState('')
  const [showKey, setShowKey] = useState(false)
  const [addPlan, setAddPlan] = useState<GoPlan>(DEFAULT_GO_PLAN)
  const disabled = state.busy || state.blocked || !writable
  const { setAutoAssignSubagents, setExcludeDefaultFromSubagentPool, setSubagentPoolParticipation } = actions
  const poolBlocker = subagentPoolBlocker(state, writable)
  const poolProblem = subagentPoolProblem(state, writable)
  const poolPaused = state.autoAssignSubagents && state.subagentPool?.ready === false
  const poolCooling = subagentPoolCooling(state)
  const selectablePoolRefs = useMemo(() => {
    const pool = state.subagentPool
    if (!pool) return [] as string[]
    return pool.accounts
      .filter(row => row.state === 'configured' && row.duplicateOf === undefined
        && (!state.excludeDefaultFromSubagentPool || row.ref !== state.activeRef))
      .map(row => row.ref)
  }, [state.subagentPool, state.excludeDefaultFromSubagentPool, state.activeRef])
  const selectAllEligible = async (): Promise<void> => {
    if (!setSubagentPoolParticipation) return
    const currentByRef = new Map(state.entries.map(entry => [entry.apiKeyEnv, entry]))
    for (const ref of selectablePoolRefs) {
      if (currentByRef.get(ref)?.participateInSubagentPool === true) continue
      const accepted = await setSubagentPoolParticipation(ref, true)
      if (!accepted) break
    }
  }
  const total = state.entries.length
  const ready = state.entries.filter(entry => entry.configured === true).length
  const unreadable = state.entries.filter(entry => entry.failed === true).length
  const preferred = state.entries.find(entry => entry.apiKeyEnv === state.activeRef)
  const reorderable = !disabled && total > 1
  const toggleDetails = (ref: string): void => {
    setExpandedRefs(previous => {
      const next = new Set(previous)
      if (next.has(ref)) next.delete(ref)
      else next.add(ref)
      return next
    })
  }
  const draggingFrom = dragging === null ? -1 : state.entries.findIndex(entry => entry.apiKeyEnv === dragging)
  const noopSlot = draggingFrom >= 0 && (dropAt === draggingFrom || dropAt === draggingFrom + 1)
  const markAt = (index: number): 'before' | 'after' | undefined => {
    if (!reorderable || dropAt === null || noopSlot) return undefined
    if (dropAt === index) return 'before'
    return dropAt === total && index === total - 1 ? 'after' : undefined
  }
  const updatedAt = state.entries.reduce((latest, entry) => Math.max(latest, entry.updatedAt ?? 0), 0)
  useEffect(() => {
    actions.loadAccounts()
    const timer = setInterval(() => { if (document.visibilityState !== 'hidden') actions.loadAccounts() }, 60_000)
    return () => { clearInterval(timer) }
  }, [actions.loadAccounts])
  const start = (next: Editor, label = '') => {
    if (next.kind === 'add') actions.resetAddition?.()
    setEditor(next); setName(label); setKey(''); setShowKey(false); setAddPlan(DEFAULT_GO_PLAN)
  }
  const cancel = () => {
    if (editor?.kind === 'add') actions.resetAddition?.()
    setEditor(null); setName(''); setKey(''); setShowKey(false); setAddPlan(DEFAULT_GO_PLAN)
  }
  useEffect(() => {
    if (editor?.ref != null && !state.entries.some(entry => entry.apiKeyEnv === editor.ref)) cancel()
  }, [state.entries, editor])
  useEffect(() => {
    if (dragging !== null && !state.entries.some(entry => entry.apiKeyEnv === dragging)) {
      setDragging(null)
      setDropAt(null)
    }
  }, [state.entries, dragging])
  const submit = async () => {
    if (!editor) return
    const accepted = editor.kind === 'add'
      ? (addPlan !== DEFAULT_GO_PLAN ? await actions.addAccount(name, key, addPlan) : await actions.addAccount(name, key))
      : editor.kind === 'rename' ? await actions.renameAccount(editor.ref!, name)
        : editor.kind === 'key' ? await actions.replaceAccountKey(editor.ref!, key)
          : await actions.removeAccount(editor.ref!)
    if (accepted) cancel()
  }
  const move = (ref: string, toIndex: number): void => { void actions.moveAccount(ref, toIndex) }
  const summary = total
    ? t('accountsSummary', { count: total, name: preferred ? (preferred.name || t('accountDefault')) : '' })
    : t('accountsSummaryEmpty')
  const editorTitle = (kind: Editor['kind']): string => t(kind === 'add' ? 'accountAdd' : kind === 'rename' ? 'accountRename'
    : kind === 'key' ? 'accountReplaceKey' : 'accountRemove')
  const editorForm = (label = '') => editor ? <form className={css.accountEditor}
    onSubmit={event => { event.preventDefault(); void submit() }}
    onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); cancel() } }}>
    <div className={css.accountEditorHead}>
      <span className={css.accountEditorTitle}>{editorTitle(editor.kind)}</span>
      {label ? <span className={css.accountEditorFor}>{label}</span> : null}
    </div>
    {editor.kind === 'remove' ? <p className={css.hint}>{t('accountRemoveHint', { name })}</p> : null}
    {editor.kind === 'add' || editor.kind === 'rename' ? <label className={css.accountField}>{t('accountName')}
      <input className={css.input} value={name} maxLength={80} required disabled={state.busy} autoFocus
        onChange={event => { setName(event.target.value) }} />
    </label> : null}
    {editor.kind === 'add' || editor.kind === 'key' ? <><label className={css.accountField}>{t('keyLabel')}
      <span className={css.keyInputWrap}>
        <input className={css.input} type={showKey ? 'text' : 'password'} autoComplete="off" value={key} required disabled={state.busy}
          autoFocus={editor.kind === 'key'}
          onChange={event => { setKey(event.target.value) }} />
        <button type="button" className={css.keyToggle} disabled={state.busy}
          aria-pressed={showKey}
          aria-label={t(showKey ? 'accountKeyHide' : 'accountKeyShow')}
          title={t(showKey ? 'accountKeyHide' : 'accountKeyShow')}
          onClick={() => { setShowKey(previous => !previous) }}>
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            {showKey
              ? <><path d="M2 2l12 12" /><path d="M6.4 6.5a2.3 2.3 0 0 0 3.1 3.1" /><path d="M4.2 4.6C2.8 5.5 1.8 6.8 1.5 8c.9 2.4 3.5 4 6.5 4 1.1 0 2.2-.2 3.1-.7" /><path d="M7 4.1c.3 0 .7-.1 1-.1 3 0 5.6 1.6 6.5 4-.3.8-.9 1.6-1.6 2.2" /></>
              : <><path d="M1.5 8c.9-2.4 3.5-4 6.5-4s5.6 1.6 6.5 4c-.9 2.4-3.5 4-6.5 4s-5.6-1.6-6.5-4Z" /><circle cx="8" cy="8" r="2.1" /></>}
          </svg>
        </button>
      </span>
    </label><p className={css.hint}>{t('accountKeyHint')}</p></> : null}
    {editor.kind === 'add' ? <PlanSelector
      label={t('goPlanLabel')}
      hint={t('goPlanHint')}
      value={addPlan}
      disabled={state.busy}
      t={t}
      onSelect={setAddPlan}
    /> : null}
    <div className={css.accountEditorActions}>
      {editor.kind === 'remove'
        ? <Button className={css.accountRemoveBtn} variant="outline" size="sm" type="submit"
            disabled={disabled}>{t(state.busy ? 'saving' : 'accountRemoveConfirm')}</Button>
        : <Button variant="primary" size="sm" type="submit"
            disabled={editor.kind === 'key' ? state.busy || state.blocked : disabled}>{t(state.busy ? 'saving' : 'accountConfirm')}</Button>}
      <Button variant="outline" size="sm" type="button" disabled={state.busy} onClick={cancel}>{t('accountCancel')}</Button>
    </div>
  </form> : null
  const detail = (account: GoAccountView, label: string, index: number, isActive: boolean, panelId: string, rowPlan: GoPlan) =>
    <div id={panelId} className={css.accountDetail} data-account-detail="">
      <div className={css.accountManageStrip} data-account-manage="">
        <span className={css.accountManageMeta}>
          <span>{t(isActive ? 'accountManagePrimary' : 'accountManageBackup', { rank: index + 1 })}</span>
          <span className={css.accountManageSep} aria-hidden="true">·</span>
          <span className={css.accountManageState}>
            <span className={css.accountDot} data-off={account.configured === false ? 'true' : undefined} aria-hidden="true" />
            <span>
              {account.configured === undefined ? t(account.failed ? 'accountsStatusUnknown' : 'usageLoading') : account.configured ? t('keyConfigured') : t('keyMissing')}
            </span>
          </span>
        </span>
        <div className={css.accountActions}>
          {!isActive ? <Button variant="primary" size="sm" disabled={disabled}
            onClick={() => { void actions.selectAccount(account.apiKeyEnv) }}>{t('accountSetPrimary')}</Button> : null}
          <Button variant="outline" size="sm" disabled={disabled}
            onClick={() => { start({ kind: 'rename', ref: account.apiKeyEnv }, label) }}>{t('accountRename')}</Button>
          <Button variant="outline" size="sm" disabled={state.busy || state.blocked || account.writable === false}
            onClick={() => { start({ kind: 'key', ref: account.apiKeyEnv }, label) }}>{t('accountReplaceKey')}</Button>
          <Button className={css.accountRemoveBtn} variant="outline" size="sm" disabled={disabled}
            onClick={() => { start({ kind: 'remove', ref: account.apiKeyEnv }, label) }}>{t('accountRemove')}</Button>
        </div>
      </div>
      {actions.setAccountPlan ? <PlanSelector
        label={t('goPlanLabel')}
        hint={t('goPlanHint')}
        value={rowPlan}
        disabled={disabled}
        t={t}
        onSelect={plan => { void actions.setAccountPlan!(account.apiKeyEnv, plan) }}
      /> : null}
      {account.usage ? <div className={css.accountUsage} data-account-quotas="">
        {USAGE_WINDOWS.map(window => <div key={window} className={css.accountBentoTile}>
          <div className={css.accountBentoTop}>
            <span className={css.accountBentoLabel}>{t(`usage_${window}`)}</span>
            <strong className={css.accountBentoPct}>{account.usage![window].percent}%</strong>
          </div>
          <progress data-level={quotaLevel(account.usage![window])} max={100}
            value={Math.min(100, account.usage![window].percent)}
            aria-label={`${label} ${t(`usage_${window}`)}`} />
          <span className={css.accountBentoReset} title={`${t('usageResets')} ${formatDateTime(account.usage![window].resetsAt, locale)}`}>
            {t('usageResets')} {compactDateTime(account.usage![window].resetsAt, locale, t)}
          </span>
        </div>)}
      </div> : <p className={css.hint}>{t(account.loading ? 'usageLoading' : 'usageUnavailable')}</p>}
    </div>
  const cardClass = surface === 'page' ? css.cardPage + ' ' + css.accountsCard : open ? css.card : css.card + ' ' + css.cardFolded
  const foldTone = total === 0 ? 'neutral' : unreadable > 0 || ready < total ? 'warning' : 'success'
  const headerContent = <>
    <span className={css.cardTriggerRow}>
      <span className={css.cardTitle}>{t('accountsTitle')}</span>
      <span className={css.foldBadge} data-tone={foldTone}>
        {total > 0 ? <span className={css.foldDot} aria-hidden="true" /> : null}
        {total > 0 ? <span className={css.foldText}>
          {t(unreadable > 0 ? 'accountsAvailabilityFailed' : 'accountsAvailability', { ready, total, failed: unreadable })}
        </span> : null}
        {collapsible ? <ChevronDown className={open ? css.chevronOpen : css.chevron} /> : null}
      </span>
    </span>
    <span className={css.cardSub}>{summary}</span>
  </>
  return <section className={cardClass}>
    <div className={css.cardHead + ' ' + css.accountsHead}>
      {collapsible ? <button type="button" className={css.cardTrigger} aria-expanded={open} aria-controls="opencode-go-accounts"
        onClick={() => { setOpen(!open) }}>
        {headerContent}
      </button> : <div className={css.cardTriggerStatic}>
        {headerContent}
      </div>}
      <span className={css.trailing}>
        {updatedAt > 0 ? <span className={css.cardStamp} title={formatDateTime(updatedAt, locale)}>
          {t('usageLastUpdated')} {stampText(updatedAt, locale)}
        </span> : null}
        <Button variant="outline" size="sm" disabled={state.refreshing}
          onClick={actions.loadAccounts}>{t(state.refreshing ? 'usageRefreshing' : 'accountsRefresh')}</Button>
      </span>
    </div>
    {open ? <div id="opencode-go-accounts" className={css.cardBody}>
      {state.blocked ? <p className={css.hint}>{t('accountsBlocked')}</p> : null}
      {state.failure ? <p className={css.failedNote} role="alert">{t(state.failure === 'cleanup' ? 'accountsCleanupFailed'
        : state.failure === 'remove' ? 'accountsRemoveKeyFailed'
        : state.failure === 'read' ? 'accountsReadFailed' : 'accountsWriteFailed')}</p> : null}
      {!total ? <p className={css.hint}>{t('accountsEmpty')}</p> : null}
      <div className={css.accountsScope}>
        <div className={css.accounts}
          onDragEnter={event => {
            if (reorderable && dragging !== null) event.preventDefault()
          }}
          onDragOver={event => {
            if (!reorderable || dragging === null) return
            event.preventDefault()
            if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
            setDropAt(slotAt(event.currentTarget, event.clientY))
          }}
          onDrop={event => {
            const source = dragging
            setDragging(null)
            setDropAt(null)
            if (source === null) return
            event.preventDefault()
            const from = state.entries.findIndex(entry => entry.apiKeyEnv === source)
            if (from < 0) return
            const slot = Number.isFinite(event.clientY) ? slotAt(event.currentTarget, event.clientY) : dropAt
            if (slot === null) return
            const to = slot > from ? slot - 1 : slot
            if (to !== from) move(source, to)
          }}
          onDragEnd={() => { setDragging(null); setDropAt(null) }}>
          {state.entries.map((account, index) => {
          const label = account.name || t('accountDefault')
          const rolling = account.usage?.rolling
          const expanded = expandedRefs.has(account.apiKeyEnv)
          const panelId = `opencode-go-account-${index}`
          const isActive = state.activeRef ? account.apiKeyEnv === state.activeRef : index === 0
          const rowPlan = accountPlanOf(account, isActive || total === 1 ? fallbackPlan : DEFAULT_GO_PLAN)
          const duplicateOf = state.subagentPool?.accounts.find(row => row.ref === account.apiKeyEnv)?.duplicateOf
          const original = state.entries.find(row => row.apiKeyEnv === duplicateOf)
          const duplicateMessage = duplicateOf === undefined ? undefined
            : t('subagentPoolDuplicate', { name: original?.name || t('accountDefault') })
          return <Fragment key={account.id}>
            <div className={css.accountRow} data-account-row={account.apiKeyEnv}
              data-active={isActive ? 'true' : undefined}
              data-open={expanded ? 'true' : undefined}
              data-dragging={dragging === account.apiKeyEnv ? 'true' : undefined}
              data-drop={markAt(index)}
              onDragStart={event => {
                if (!reorderable || (event.target as HTMLElement | null)?.closest?.('[data-account-handle]') == null) {
                  event.preventDefault()
                  return
                }
                if (event.dataTransfer) {
                  event.dataTransfer.effectAllowed = 'move'
                  event.dataTransfer.setData('text/plain', account.apiKeyEnv)
                  if (typeof event.dataTransfer.setDragImage === 'function') {
                    event.dataTransfer.setDragImage(event.currentTarget, 16, 16)
                  }
                }
                setDragging(account.apiKeyEnv)
              }}>
              <div className={css.accountRowInner}>
                <div className={css.accountMain} data-account-main=""
                  onClick={event => {
                    const target = event.target as HTMLElement | null
                    if (target?.closest('button, input, a, select, textarea, [data-account-handle]')) return
                    toggleDetails(account.apiKeyEnv)
                  }}>
                  <button type="button" className={css.accountHandle} data-account-handle="" draggable={reorderable}
                    disabled={!reorderable} title={t('accountDragHandle', { name: label })}
                    aria-label={t('accountDragHandle', { name: label })}
                    onKeyDown={event => {
                      if (event.key === 'ArrowUp' && index > 0) { event.preventDefault(); move(account.apiKeyEnv, index - 1) }
                      if (event.key === 'ArrowDown' && index < total - 1) { event.preventDefault(); move(account.apiKeyEnv, index + 1) }
                    }}>
                    <GripIcon />
                  </button>
                  <span className={css.accountRank} data-primary={isActive ? 'true' : undefined}>
                    {t('accountRankBackup', { rank: index + 1 })}
                  </span>
                  <span className={css.accountNameCell}>
                    <strong className={css.accountName} title={label}>{label}</strong>
                    {isActive ? <span className={css.accountDefaultTag}>{t('accountDefaultTag')}</span> : null}
                  </span>
                  <span className={css.accountPlanBadge}>{t(`goPlan_${rowPlan}`)}</span>
                  <span className={css.accountUsageCell}>
                    {!expanded ? (rolling ? <span className={css.accountCompactStat} title={resetCountdown(rolling.resetsAt, t)}>
                      {t('usageRollingCompact')} <strong>{rolling.percent}%</strong> · {resetCountdown(rolling.resetsAt, t, true)}
                    </span> : account.configured === false ? <span className={css.accountMissing}>
                      <span className={css.accountDot} data-off="true" aria-hidden="true" />
                      <span>{t('keyMissing')}</span>
                    </span> : account.configured === undefined && account.failed ? <span className={css.accountIdle}>
                      {t('accountsStatusUnknown')}
                    </span> : <span className={css.accountIdle}>
                      {t(account.loading ? 'usageLoading' : 'usageUnavailable')}
                    </span>) : null}
                  </span>
                  <button type="button" className={css.accountToggle} data-account-toggle="" aria-expanded={expanded} aria-controls={panelId}
                    aria-label={t(expanded ? 'accountsDetailsHide' : 'accountsDetails', { name: label })}
                    onClick={() => { toggleDetails(account.apiKeyEnv) }}>
                    <ChevronDown className={expanded ? css.chevronOpen : css.chevron} />
                  </button>
                </div>
                {account.failed ? <div className={css.accountProblems} role="alert">
                  <p className={css.failedNote}>{account.problem ?? t(account.stale ? 'usageStaleHint' : 'usageRefreshFailed')}</p>
                  <button type="button" className={css.accountRetry} disabled={state.refreshing}
                    onClick={actions.loadAccounts}>{t('usageRetry')}</button>
                </div> : null}
                {duplicateMessage === undefined ? null : <p id={`${panelId}-duplicate`} role="status"
                  className={css.accountPoolNotice} data-account-pool-notice="">
                  {duplicateMessage}
                </p>}
                {expanded ? detail(account, label, index, isActive, panelId, rowPlan) : null}
                {editor?.ref === account.apiKeyEnv ? editorForm(label) : null}
                {!expanded && rolling ? <span className={css.accountBar} role="progressbar" data-level={quotaLevel(rolling)}
                  aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, rolling.percent)}
                  aria-label={`${label} ${t('usage_rolling')}`}>
                  <span className={css.accountBarFill} style={{ width: `${Math.min(100, rolling.percent)}%` }} />
                </span> : null}
              </div>
            </div>
          </Fragment>
        })}
      </div>
      {editor ? (editor.kind === 'add' ? editorForm() : null) : (
        <div className={css.accountListFoot} data-account-foot-actions="">
          <Button className={css.addAccount} variant="outline" size="sm" disabled={disabled || total >= MAX_ACCOUNTS}
            onClick={() => { start({ kind: 'add' }) }}>{t('accountAdd')}</Button>
          {reorderable ? <span className={css.accountReorderHint}>{t('accountReorderHint')}</span> : null}
        </div>
      )}
      <div className={css.accountsFoot} data-accounts-foot="">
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

          {setAutoAssignSubagents ? (() => {
            const subagentStatus = (() => {
              if (poolBlocker !== undefined) {
                return {
                  tone: poolBlocker === 'subagentPoolNeedsAccounts' || poolPaused ? 'warning' as const : 'idle' as const,
                  paused: poolPaused,
                  text: t(poolBlocker),
                  role: 'status' as const,
                }
              }
              if (!state.autoAssignSubagents) {
                return {
                  tone: 'idle' as const,
                  paused: false,
                  text: t('subagentInactiveHint', { count: state.subagentPool?.configuredCount ?? 0 }),
                  role: undefined,
                }
              }
              if (poolProblem !== undefined) {
                return {
                  tone: 'warning' as const,
                  paused: poolPaused,
                  text: t(poolProblem),
                  role: 'status' as const,
                }
              }
              if (poolCooling) {
                return {
                  tone: 'warning' as const,
                  paused: false,
                  text: t('subagentPoolCooling'),
                  role: 'status' as const,
                }
              }
              return {
                tone: 'active' as const,
                paused: false,
                text: t('subagentActiveHint', { count: state.subagentPool?.eligibleRefs.length ?? 0 }),
                role: undefined,
              }
            })()
            return <section className={css.accountPolicyCard} data-account-policy="subagent"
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
                  {poolBlocker === undefined && state.subagentPool && state.subagentPool.eligibleRefs.length === 0 && selectablePoolRefs.length > 0 && setSubagentPoolParticipation
                    ? <button type="button" className={css.accountPoolSelectAll} disabled={disabled}
                        onClick={() => { void selectAllEligible() }}>
                        {t('subagentPoolSelectAll')}
                      </button>
                    : state.subagentPool ? <span className={css.accountPoolCount} data-account-pool-count="">
                        {t('subagentPoolCount', { count: state.subagentPool.eligibleRefs.length })}
                      </span> : null}
                </div>
                {setSubagentPoolParticipation ? <div className={css.accountPoolChips} role="group" aria-label={t('subagentPoolQuickLabel')}>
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
                </div> : null}
                {setExcludeDefaultFromSubagentPool ? <div className={css.accountPoolFooter}>
                  <label className={css.accountCheckbox}>
                    <input type="checkbox" checked={state.excludeDefaultFromSubagentPool} disabled={disabled}
                      onChange={event => { void setExcludeDefaultFromSubagentPool(event.currentTarget.checked) }} />
                    {t('subagentPoolExcludeDefault')}
                  </label>
                </div> : null}
              </div> : null}
            </section>
          })() : null}
        </div>
      </div>
      </div>
    </div> : null}
  </section>
}
