import shared from './Section.module.css'
import layout from './SettingsLayout.module.css'
import segCss from '../Segmented.module.css'
import css from './Accounts.module.css'
import {
  Button,
  IconChevronDownOutlineRegular as ChevronDown,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Translate } from '../i18n/index.ts'
import { formatDateTime } from '../format.ts'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { GoAccountsActions, GoAccountsState } from './controller.ts'
import {
  MAX_ACCOUNTS,
} from '../../shared/contracts.ts'
import { AccountEditor, AccountDetails, type Editor } from './AccountEditor.tsx'
import { PoolAccountHeader } from './PoolAccountHeader.tsx'
import { poolSummary } from './pool-summary.ts'
import { HintMark } from './Fields.tsx'

function stampText(at: number, locale?: string): string {
  const date = new Date(at)
  const time = formatDateTime(date, locale, { hour: '2-digit', minute: '2-digit' })
  return date.toDateString() === new Date().toDateString() ? time : `${formatDateTime(date, locale, { year: 'numeric', month: 'numeric', day: 'numeric' })} ${time}`
}

export function AccountsCard({ state, actions, writable, t, locale, defaultOpen = false, surface = 'settings', onRevealed }: {
  state: GoAccountsState
  actions: GoAccountsActions
  writable: boolean
  t: Translate
  locale?: string
  defaultOpen?: boolean
  onRevealed?: () => void
  surface?: 'settings' | 'page'
}) {
  const collapsible = surface !== 'page'
  const [open, setOpen] = useState(defaultOpen || !collapsible)
  const toggleRef = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (!onRevealed || !toggleRef.current) return
    if (!open) return setOpen(true)
    toggleRef.current.focus()
    onRevealed()
  }, [onRevealed, open])
  const [expandedRefs, setExpandedRefs] = useState<ReadonlySet<string>>(() => new Set())
  const [editor, setEditor] = useState<Editor | null>(null)
  const disabled = state.busy || state.blocked || !writable
  const group = useId()
  const bodyId = `opencode-go-accounts-${group}`
  const total = state.entries.length
  const toggleDetails = (ref: string): void => {
    setExpandedRefs(previous => {
      const next = new Set(previous)
      if (next.has(ref)) next.delete(ref)
      else next.add(ref)
      return next
    })
  }
  const updatedAt = state.entries.reduce((latest, entry) => Math.max(latest, entry.updatedAt ?? 0), 0)
  useEffect(() => {
    actions.loadAccounts()
    const timer = setInterval(() => { if (document.visibilityState !== 'hidden') actions.loadAccounts() }, 60_000)
    return () => { clearInterval(timer) }
  }, [actions.loadAccounts])
  useEffect(() => {
    if (!open || !total) return
    const timer = setInterval(() => { if (document.visibilityState !== 'hidden') actions.refreshPool() }, 3000)
    return () => clearInterval(timer)
  }, [actions.refreshPool, open, total])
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
  const pool = poolSummary(state, t)
  const summary = total > 1 || (total > 0 && state.mode === 'single') ? pool.activity : state.entries[0]?.name ?? t('accountsSummaryEmpty')
  const modeSummary = state.mode === 'single' ? t('poolModeSummarySingle') : t('poolModeSummarySmart')
  const modeHint = state.mode === 'single' ? t('singleHint') : t('poolHint')
  const genericStatus = pool.status === t('poolHint') || pool.status === t('singleHint')
  const editorForm = editor ? <AccountEditor key={editor.kind} editor={editor} cancel={cancel}
    state={state} actions={actions} disabled={disabled} t={t} /> : null
  const add = <Button ref={addButton} className={css.addAccount} variant="primary" size="sm"
    disabled={disabled || total >= MAX_ACCOUNTS}
    onClick={event => { start({ kind: 'add' }, event.currentTarget) }}>{t('accountAdd')}</Button>
  const foldTone = total === 0 ? 'neutral' : pool.available ? 'success' : 'warning'
  const refreshButton = <Button variant="outline" size="sm" disabled={state.refreshing}
    onClick={actions.loadAccounts}>{t(state.refreshing ? 'usageRefreshing' : 'accountsRefresh')}</Button>
  const stamp = updatedAt > 0 ? <span className={css.cardStamp} title={formatDateTime(updatedAt, locale)}>
    {t('usageLastUpdated')} {stampText(updatedAt, locale)}
  </span> : null
  const accountsList = <div className={css.accountsScope}>
    {editor?.kind === 'add' ? editorForm : null}
    <div className={css.accounts}>
      {state.entries.map((account, index) => {
        const label = account.name || t('accountDefault')
        const expanded = expandedRefs.has(account.apiKeyEnv)
        const panelId = `opencode-go-account-${index}`
        return <div key={account.id} className={css.accountRow} data-account-row={account.apiKeyEnv}
          data-active={state.mode === 'single' && state.activeRef === account.apiKeyEnv || undefined}
          data-open={expanded ? 'true' : undefined}>
          <div className={css.accountRowInner}>
            <PoolAccountHeader group={group} state={state} index={index} panelId={panelId}
              actions={actions} t={t} disabled={disabled} expanded={expanded} toggle={() => toggleDetails(account.apiKeyEnv)} />
            {account.failed ? <div className={css.accountProblems} role="alert">
              <p className={shared.failedNote}>{account.problem ?? t(account.stale ? 'usageStaleHint' : 'usageRefreshFailed')}
                {account.goForbidden ? <><br />{t('goForbiddenHint')}</> : null}
              </p>
              <button type="button" className={css.accountRetry} disabled={state.refreshing}
                onClick={actions.loadAccounts}>{t('usageRetry')}</button>
            </div> : null}
            {expanded ? <AccountDetails account={account} label={label}
              panelId={panelId} start={start} state={state} t={t} disabled={disabled} locale={locale} /> : null}
            {editor?.ref === account.apiKeyEnv && editor.id === account.id ? editorForm : null}
          </div>
        </div>
      })}
    </div>
  </div>
  return <section className={layout.group}>
    <div className={layout.groupHead}>
      <div className={layout.groupHeading}>
        <div className={layout.groupTitleLine}>
          {collapsible
            ? <button ref={toggleRef} type="button" className={css.titleToggle} aria-expanded={open} aria-controls={bodyId}
                onClick={() => { setOpen(!open) }}>
                <span className={layout.groupTitle}>{t('poolTitle')}</span>
                <ChevronDown className={open ? css.titleChevronOpen : css.titleChevron} aria-hidden="true" />
              </button>
            : <h3 className={layout.groupTitle}>{t('poolTitle')}</h3>}
        </div>
      </div>
      <span className={`${layout.groupNote} ${layout.statusNote}`}>
        {total > 0 ? <span className={layout.statusDot} data-tone={foldTone} aria-hidden="true" /> : null}
        <span>{pool.availability}</span>
        {stamp ? <><span aria-hidden="true">·</span>{stamp}</> : null}
      </span>
    </div>
    {open ? <div id={bodyId} className={layout.groupCard}>
      {state.balanceOnly ? null : <div className={layout.settingRow}>
        <div className={layout.fieldCopy}>
          <div className={layout.fieldTitle}>
            {t('accountMode')}
            <HintMark hint={modeHint} />
          </div>
          <p className={layout.fieldDesc}>{modeSummary}</p>
        </div>
        <div className={layout.rowControl}>
          <div className={`${segCss.track} ${css.modeSelector}`} role="group" aria-label={t('accountMode')}>
            {(['single', 'smart'] as const).map(mode => (
              <button type="button" key={mode} aria-pressed={(state.mode ?? 'smart') === mode} disabled={disabled}
                onClick={() => { if (mode !== state.mode) void actions.setAccountMode(mode) }}>
                {t(mode === 'single' ? 'modeSingle' : 'modeSmart')}
              </button>
            ))}
          </div>
        </div>
      </div>}
      {state.blocked ? <p className={layout.cardNote}>{t('accountsBlocked')}</p> : null}
      {state.failure ? <p className={`${layout.cardNote} ${layout.cardNoteAlert}`} role="alert">
        {t(state.failure === 'remove' ? 'accountsRemoveKeyFailed'
          : state.failure === 'read' ? 'accountsReadFailed' : 'accountsWriteFailed')}
      </p> : null}
      {!total ? <p className={layout.cardNote}>{t('accountsEmpty')}</p> : null}
      {!genericStatus ? <p className={state.mode === 'single' && total > 0 && !pool.enabled
        ? `${layout.cardNote} ${layout.cardNoteAlert}` : layout.cardNote}>{pool.status}</p> : null}
      {accountsList}
      <div className={layout.cardFooterRow}>
        <span className={layout.groupSub} title={t('poolRecent')}>{summary}</span>
        <div className={layout.groupSide}>
          {refreshButton}
          {!editor ? add : null}
        </div>
      </div>
    </div> : <div className={layout.groupCard}>
      <div className={layout.cardFooterRow}>
        <span className={layout.groupSub} title={t('poolRecent')}>{summary}</span>
        <div className={layout.groupSide}>{refreshButton}</div>
      </div>
    </div>}
  </section>
}
