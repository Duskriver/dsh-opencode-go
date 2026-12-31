import { useEffect, useId, useRef, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { GoAccount } from '../../shared/accounts.ts'
import type { RouteMode, RouteRule, RouteSession } from '../../shared/routes.ts'
import type { Translate } from '../i18n/index.ts'
import selectCss from '../Select.module.css'
import css from './RoutesPage.module.css'

export function LockIcon({ locked }: { locked: boolean }) {
  return <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor"
    strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
    <rect x="4" y="8.5" width="12" height="9" rx="2" />
    <path d={locked ? 'M6.5 8.5V6a3.5 3.5 0 0 1 7 0v2.5' : 'M6.5 8.5V6a3.5 3.5 0 0 1 7 0'} />
    <path d="M10 12v2" />
  </svg>
}

export function RouteDialog({ row, choices, t, close, save }: {
  row: RouteSession
  choices: readonly GoAccount[]
  t: Translate
  close: () => void
  save: (rule: RouteRule) => Promise<boolean>
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const group = useId()
  const [mode, setMode] = useState<RouteMode>(row.control?.mode ?? 'lock')
  const [children, setChildren] = useState(row.control?.children ?? false)
  const [ref, setRef] = useState(row.control?.unavailable ? '' : row.preferred ?? row.active[0]?.ref ?? row.last?.ref ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const locked = mode === 'lock'
  const valid = choices.some(entry => entry.apiKeyEnv === ref)
  useEffect(() => {
    const element = dialog.current!
    if (element.showModal) element.showModal()
    else element.setAttribute('open', '')
    element.querySelector<HTMLInputElement>('input:checked')?.focus()
  }, [])

  function changeMode(next: RouteMode) {
    setMode(next)
    // A decision to follow should never implicitly become a family-wide hard lock.
    if ((next === 'lock') !== locked) setChildren(false)
  }

  async function apply() {
    setBusy(true)
    setError(false)
    try {
      if (await save({ mode, children, ...(locked && { ref }) })) { close(); return }
    } catch { /* Keep the form open for retry. */ }
    setBusy(false)
    setError(true)
  }

  return <dialog ref={dialog} className={css.dialog} aria-label={t('routeRules')}
    onCancel={event => { event.preventDefault(); if (!busy) close() }}>
    <h2>{t('routeRules')}</h2>
    <p className={css.clip} title={row.id}>{row.title || row.id}</p>
    <fieldset disabled={busy}>
      <label><input type="radio" name={group} checked={mode === 'auto'} onChange={() => changeMode('auto')} />
        {t('routeAuto')}</label>
      {row.parent ? <label><input type="radio" name={group} checked={mode === 'follow'} onChange={() => changeMode('follow')} />
        {t('routeFollow')}</label> : null}
      <label><input type="radio" name={group} checked={locked} onChange={() => changeMode('lock')} />
        {t('routeLock')}</label>
      {locked ? <select aria-label={t('routeLock')} className={selectCss.picker} value={valid ? ref : ''}
        onChange={e => setRef(e.target.value)}>
        <option value="" disabled>{t('singleChoose')}</option>
        {choices.map(a => <option key={a.id} value={a.apiKeyEnv}>{a.name}</option>)}
      </select> : null}
      {locked && !valid && row.control?.unavailable ? <span className={css.warning}>{t('routeInvalidLock')}</span> : null}
      <span className={css.note}>{t(locked ? 'routeLockWarning' : mode === 'follow' ? 'routeFollowHint' : 'routeAutoHint')}</span>
      <label className={css.sync}><input type="checkbox" checked={children} onChange={event => setChildren(event.target.checked)} />
        {t(locked ? 'routeSync' : 'routeChildren')}</label>
      <span className={css.note}>{t('routeSyncHint')}</span>
    </fieldset>
    {error ? <p role="alert" className={css.error}>{t('accountSwitchFailed')}</p> : null}
    <div className={css.actions}>
      <Button variant="outline" disabled={busy} onClick={close}>{t('accountCancel')}</Button>
      <Button variant="primary" disabled={busy || (locked && !valid)} onClick={() => { void apply() }}>
        {t(locked ? 'routeLock' : row.control?.mode === 'lock' ? 'routeUnlock' : 'accountConfirm')}
      </Button>
    </div>
  </dialog>
}
