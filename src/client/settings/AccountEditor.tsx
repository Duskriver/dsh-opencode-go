import shared from './Section.module.css'
import css from './Accounts.module.css'
import { useState } from 'react'
import { Button, Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { USAGE_WINDOWS } from '../../shared/contracts.ts'
import { formatDateTime } from '../format.ts'
import type { Translate } from '../i18n/index.ts'
import { quotaLevel } from '../usage/usage-shared.tsx'
import type { GoAccountsActions, GoAccountsState, GoAccountView } from './controller.ts'

export type Editor = { kind: 'add'; ref?: undefined; name?: undefined }
  | { kind: 'rename' | 'key' | 'remove'; id: string; ref: string; name: string }

interface EditProps {
  state: GoAccountsState
  t: Translate
  disabled: boolean
}

function compactDateTime(value: string, locale: string | undefined, t: Translate): string {
  if (!Number.isFinite(Date.parse(value))) return t('usageResetUnknown')
  return formatDateTime(value, locale, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

export function AccountEditor({ editor, cancel, actions, t, state, disabled }: EditProps & {
  editor: Editor
  actions: GoAccountsActions
  cancel: () => void
}) {
  const label = editor.name ?? ''
  const [name, setName] = useState(label)
  const [key, setKey] = useState('')
  const [showKey, setShowKey] = useState(false)
  const [allowBalance, setAllowBalance] = useState(false)
  const submit = async () => {
    const accepted = editor.kind === 'add'
      ? (allowBalance ? await actions.addAccount(name, key, true) : await actions.addAccount(name, key))
      : editor.kind === 'rename' ? await actions.renameAccount(editor.ref, name)
        : editor.kind === 'key' ? await actions.replaceAccountKey(editor.ref, key)
          : await actions.removeAccount(editor.ref)
    if (accepted) cancel()
  }
  const editorTitle = (kind: Editor['kind']): string => t(kind === 'add' ? 'accountAdd' : kind === 'rename' ? 'accountRename'
    : kind === 'key' ? 'accountReplaceKey' : 'accountRemove')
  return <form className={css.accountEditor}
    onSubmit={event => { event.preventDefault(); void submit() }}
    onKeyDown={event => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      if (!state.busy) cancel()
    }}>
    <div className={css.accountEditorHead}>
      <span className={css.accountEditorTitle}>{editorTitle(editor.kind)}</span>
      {label ? <span className={css.accountEditorFor}>{label}</span> : null}
    </div>
    {editor.kind === 'remove' ? <p className={shared.hint}>{t('poolRemoveHint', { name })}</p> : null}
    {editor.kind === 'remove' && state.mode === 'single' && editor.ref === state.activeRef
      ? <p className={shared.failedNote}>{t('singleRemove')}</p> : null}
    {editor.kind === 'add' || editor.kind === 'rename' ? <label className={css.accountField}>{t('accountName')}
      <input className={shared.input} value={name} maxLength={80} required disabled={state.busy} autoFocus
        onChange={event => { setName(event.target.value) }} />
    </label> : null}
    {editor.kind === 'add' || editor.kind === 'key' ? <><label className={css.accountField}>{t('keyLabel')}
      <span className={shared.keyInputWrap}>
        <input className={shared.input} type={showKey ? 'text' : 'password'} autoComplete="off" value={key} required disabled={state.busy}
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
    </label><p className={shared.hint}>{t('accountKeyHint')}</p></> : null}
    {editor.kind === 'add' ? <div className={css.accountBalanceRow} data-account-balance="">
      <div className={css.accountBalanceCopy}>
        <span className={css.accountBalanceTitle}>{t('accountAllowBalanceLabel')}</span>
        <span className={shared.hint}>{t(state.balanceGateway ? 'accountAllowBalanceConsoleHint' : 'accountAllowBalanceHint')}</span>
      </div>
      <Switch
        checked={allowBalance}
        label={t('accountAllowBalanceLabel')}
        disabled={state.busy}
        onChange={next => { setAllowBalance(next) }}
      />
    </div> : null}
    <div className={css.accountEditorActions}>
      {editor.kind === 'remove'
        ? <Button className={css.accountRemoveBtn} variant="outline" size="sm" type="submit"
            disabled={disabled}>{t(state.busy ? 'saving' : 'accountRemoveConfirm')}</Button>
        : <Button variant="primary" size="sm" type="submit"
            disabled={editor.kind === 'key' ? state.busy || state.blocked : disabled}>{t(state.busy ? 'saving' : 'accountConfirm')}</Button>}
      <Button variant="outline" size="sm" type="button" disabled={state.busy} onClick={cancel}>{t('accountCancel')}</Button>
    </div>
  </form>
}

export function AccountDetails({ account, label, panelId, start, actions, t, state, disabled, locale }: EditProps & {
  account: GoAccountView
  label: string
  panelId: string
  start: (next: Editor, trigger: HTMLButtonElement) => void
  actions: GoAccountsActions
  locale?: string
}) {
  return <div id={panelId} className={css.accountDetail} data-account-detail="">
    <div className={css.accountManageStrip} data-account-manage="">
      <span className={css.accountManageMeta}>
        <span className={css.accountManageState}>
          <span className={css.accountDot} data-off={account.configured === false ? 'true' : undefined} aria-hidden="true" />
          <span>
            {account.configured === undefined ? t(account.failed ? 'accountsStatusUnknown' : 'usageLoading') : account.configured ? t('keyConfigured') : t('keyMissing')}
          </span>
        </span>
      </span>
      <div className={css.accountActions}>
        <Button variant="outline" size="sm" disabled={disabled}
          onClick={event => { start({ kind: 'rename', id: account.id, ref: account.apiKeyEnv, name: label }, event.currentTarget) }}>{t('accountRename')}</Button>
        <Button variant="outline" size="sm" disabled={state.busy || state.blocked || account.writable === false}
          onClick={event => { start({ kind: 'key', id: account.id, ref: account.apiKeyEnv, name: label }, event.currentTarget) }}>{t('accountReplaceKey')}</Button>
        <Button className={css.accountRemoveBtn} variant="outline" size="sm" disabled={disabled}
          onClick={event => { start({ kind: 'remove', id: account.id, ref: account.apiKeyEnv, name: label }, event.currentTarget) }}>{t('accountRemove')}</Button>
      </div>
    </div>
    <div className={css.accountBalanceRow} data-account-balance="">
      <div className={css.accountBalanceCopy}>
        <span className={css.accountBalanceTitle}>{t('accountAllowBalanceLabel')}</span>
        <span className={shared.hint}>{t(state.balanceGateway ? 'accountAllowBalanceConsoleHint' : 'accountAllowBalanceHint')}</span>
      </div>
      <Switch
        checked={account.allowBalance === true}
        label={t('accountAllowBalanceToggle', { name: label })}
        disabled={disabled}
        onChange={next => { void actions.setAccountAllowBalance(account.apiKeyEnv, next) }}
      />
    </div>
    {account.enabled === false ? null : account.usageReason === 'balance-only'
      ? <p className={shared.hint}>{t('usageBalanceOnlyHint')}</p>
      : account.usage ? <div className={css.accountUsage} data-account-quotas="">
      {USAGE_WINDOWS.map(window => {
        const level = quotaLevel(account.usage![window])
        return <div key={window} className={css.accountBentoTile}>
          <div className={css.accountBentoTop}>
            <span className={css.accountBentoLabel}>{t(`usage_${window}`)}</span>
            <strong className={css.accountBentoPct} data-level={level}>{account.usage![window].percent}%</strong>
          </div>
          <progress data-level={level} max={100}
            value={Math.min(100, account.usage![window].percent)}
            aria-label={`${label} ${t(`usage_${window}`)}`} />
          <span className={css.accountBentoReset} title={`${t('usageResets')} ${formatDateTime(account.usage![window].resetsAt, locale)}`}>
            {t('usageResets')} {compactDateTime(account.usage![window].resetsAt, locale, t)}
          </span>
        </div>
      })}
    </div> : <p className={shared.hint}>{t(account.loading ? 'usageLoading' : 'usageUnavailable')}</p>}
  </div>
}
