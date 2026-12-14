import shared from './Section.module.css'
import css from './Accounts.module.css'
import {
  Button,
  IconChevronDownOutlineRegular as ChevronDown,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Translate } from '../i18n/index.ts'
import { formatDateTime } from '../format.ts'
import { useEffect, useRef, useState } from 'react'
import type { GoAccountsActions, GoAccountsState } from './controller.ts'
import {
  MAX_ACCOUNTS,
  DEFAULT_GO_PLAN,
  accountPlanOf,
  type GoPlan,
} from '../../shared/contracts.ts'
import { quotaLevel, resetCountdown } from '../usage/usage-shared.tsx'
import { AccountEditor, AccountDetails, type Editor } from './AccountEditor.tsx'
import { PoolAccountHeader } from './PoolAccountHeader.tsx'
import { poolSummary } from './pool-summary.ts'
import { AccountPolicies } from './AccountPolicies.tsx'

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
  const disabled = state.busy || state.blocked || !writable
  const total = state.entries.length
  const ready = state.entries.filter(entry => entry.configured === true).length
  const unreadable = state.entries.filter(entry => entry.failed === true).length
  const preferred = state.entries.find(entry => entry.apiKeyEnv === state.activeRef)
  const reorderable = !state.unified && !disabled && total > 1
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
  useEffect(() => {
    if (!state.unified || !open || !total) return
    const timer = setInterval(() => { if (document.visibilityState !== 'hidden') actions.refreshPool() }, 3000)
    return () => clearInterval(timer)
  }, [actions.refreshPool, state.unified, open, total])
  const returnFocus = useRef<HTMLButtonElement | null>(null)
  const addButton = useRef<HTMLButtonElement>(null)
  const start = (next: Editor, trigger: HTMLButtonElement) => {
    returnFocus.current = trigger
    if (next.kind === 'add') actions.resetAddition()
    setEditor(next)
  }
  const cancel = () => {
    if (editor?.kind === 'add') actions.resetAddition()
    setEditor(current => current === editor ? null : current)
  }
  useEffect(() => {
    if (!editor && returnFocus.current) {
      const trigger = returnFocus.current
      returnFocus.current = null
      if (trigger.isConnected) trigger.focus()
      else addButton.current?.focus()
    }
    if (editor?.ref != null && !state.entries.some(entry => entry.id === editor.id && entry.apiKeyEnv === editor.ref)) cancel()
  }, [state.entries, editor])
  useEffect(() => {
    if (dragging !== null && !state.entries.some(entry => entry.apiKeyEnv === dragging)) {
      setDragging(null)
      setDropAt(null)
    }
  }, [state.entries, dragging])
  const move = (ref: string, toIndex: number): void => { void actions.moveAccount(ref, toIndex) }
  const pool = poolSummary(state, t)
  const summary = state.unified && total ? total > 1 ? pool.activity : preferred?.name : total
    ? t('accountsSummary', { count: total, name: preferred ? (preferred.name || t('accountDefault')) : '' })
    : t('accountsSummaryEmpty')
  const editorForm = editor ? <AccountEditor key={editor.kind} editor={editor} cancel={cancel}
    state={state} actions={actions} disabled={disabled} t={t} /> : null
  const add = <Button ref={addButton} className={css.addAccount} variant={state.unified ? 'primary' : 'outline'} size="sm"
    disabled={disabled || total >= MAX_ACCOUNTS}
    onClick={event => { start({ kind: 'add' }, event.currentTarget) }}>{t('accountAdd')}</Button>
  const cardClass = surface === 'page' ? shared.cardPage + ' ' + css.accountsCard : open ? shared.card : shared.card + ' ' + css.cardFolded
  const foldTone = total === 0 ? 'neutral' : state.unified ? pool.available ? 'success' : 'warning' : unreadable > 0 || ready < total ? 'warning' : 'success'
  const headerContent = <>
    <span className={shared.cardTriggerRow}>
      <span className={shared.cardTitle}>{t(state.unified ? 'poolTitle' : 'accountsTitle')}</span>
      <span className={shared.foldBadge} data-tone={foldTone}>
        {total > 0 ? <span className={shared.foldDot} aria-hidden="true" /> : null}
        {total > 0 ? <span className={css.foldText}>
          {state.unified ? pool.availability : t(unreadable > 0 ? 'accountsAvailabilityFailed' : 'accountsAvailability', { ready, total, failed: unreadable })}
        </span> : null}
        {collapsible ? <ChevronDown className={open ? css.chevronOpen : css.chevron} /> : null}
      </span>
    </span>
    <span className={css.cardSub} title={state.unified ? t('poolRecent') : undefined}>{summary}</span>
  </>
  return <section className={cardClass}>
    <div className={shared.cardHead + ' ' + shared.accountsHead}>
      {collapsible ? <button type="button" className={shared.cardTrigger} aria-expanded={open} aria-controls="opencode-go-accounts"
        onClick={() => { setOpen(!open) }}>
        {headerContent}
      </button> : <div className={css.cardTriggerStatic}>
        {headerContent}
      </div>}
      <span className={shared.trailing + ' ' + css.poolActions}>
        {updatedAt > 0 ? <span className={css.cardStamp} title={formatDateTime(updatedAt, locale)}>
          {t('usageLastUpdated')} {stampText(updatedAt, locale)}
        </span> : null}
        <Button variant="outline" size="sm" disabled={state.refreshing}
          onClick={actions.loadAccounts}>{t(state.refreshing ? 'usageRefreshing' : 'accountsRefresh')}</Button>
        {state.unified && open && !editor ? add : null}
      </span>
    </div>
    {open ? <div id="opencode-go-accounts" className={shared.cardBody}>
      {state.blocked ? <p className={shared.hint}>{t('accountsBlocked')}</p> : null}
      {state.failure ? <p className={shared.failedNote} role="alert">{t(state.failure === 'remove' ? 'accountsRemoveKeyFailed'
        : state.failure === 'read' ? 'accountsReadFailed' : 'accountsWriteFailed')}</p> : null}
      {!total ? <p className={shared.hint}>{t('accountsEmpty')}</p> : null}
      {!state.unified ? <div className={css.migration}>
        <span>{t('poolMigrationHint')}</span>
        <Button variant="primary" size="sm" disabled={disabled} onClick={() => { void actions.enablePool() }}>{t('poolMigrate')}</Button>
      </div> : total > 0 && (total > 1 || !pool.enabled) ? <p className={shared.hint}>{pool.status}</p> : null}
      <div className={css.accountsScope}>
        {state.unified && editor?.kind === 'add' ? editorForm : null}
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
            const duplicateMessage = state.unified || duplicateOf === undefined ? undefined
              : t('subagentPoolDuplicate', { name: original?.name || t('accountDefault') })
            return <div key={account.id} className={css.accountRow} data-account-row={account.apiKeyEnv}
              data-active={!state.unified && isActive ? 'true' : undefined}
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
                {state.unified ? <PoolAccountHeader state={state} index={index} rowPlan={rowPlan} panelId={panelId}
                  actions={actions} t={t} disabled={disabled} expanded={expanded} toggle={() => toggleDetails(account.apiKeyEnv)} />
                : <div className={css.accountMain} data-account-main=""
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
                </div>}
                {account.failed ? <div className={css.accountProblems} role="alert">
                  <p className={shared.failedNote}>{account.problem ?? t(account.stale ? 'usageStaleHint' : 'usageRefreshFailed')}</p>
                  <button type="button" className={css.accountRetry} disabled={state.refreshing}
                    onClick={actions.loadAccounts}>{t('usageRetry')}</button>
                </div> : null}
                {duplicateMessage === undefined ? null : <p id={`${panelId}-duplicate`} role="status"
                  className={css.accountPoolNotice} data-account-pool-notice="">
                  {duplicateMessage}
                </p>}
                {expanded ? <AccountDetails account={account} label={label} index={index} isActive={isActive}
                  panelId={panelId} rowPlan={rowPlan} start={start} actions={actions} state={state} t={t} disabled={disabled} locale={locale} /> : null}
                {editor?.ref === account.apiKeyEnv && editor.id === account.id ? editorForm : null}
                {!state.unified && !expanded && rolling ? <span className={css.accountBar} role="progressbar" data-level={quotaLevel(rolling)}
                  aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, rolling.percent)}
                  aria-label={`${label} ${t('usage_rolling')}`}>
                  <span className={css.accountBarFill} style={{ width: `${Math.min(100, rolling.percent)}%` }} />
                </span> : null}
              </div>
            </div>
          })}
        </div>
        {state.unified ? null : editor ? (editor.kind === 'add' ? editorForm : null) : (
          <div className={css.accountListFoot} data-account-foot-actions="">
            {add}
            {reorderable ? <span className={css.accountReorderHint}>{t('accountReorderHint')}</span> : null}
          </div>
        )}
        {!state.unified ? <AccountPolicies state={state} actions={actions} writable={writable} t={t} /> : null}
      </div>
    </div> : null}
  </section>
}
