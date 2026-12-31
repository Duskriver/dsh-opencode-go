import { useEffect, useRef, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { RouteSession, RouteSnapshot, RouteSource } from '../../shared/routes.ts'
import { USAGE_WINDOWS } from '../../shared/contracts.ts'
import { usedPercent } from '../../shared/formatters.ts'
import type { OpencodeGoKey } from '../i18n/index.ts'
import type { PageReaders, PageViewProps } from './types.ts'
import selectCss from '../Select.module.css'
import { LockIcon, RouteDialog } from './RouteDialog.tsx'
import css from './RoutesPage.module.css'

const PAGE_SIZE = 50

const reasons: Record<RouteSource, OpencodeGoKey> = {
  lock: 'routeLocked', follow: 'routeFollow', manual: 'routeManual', restored: 'routeRestored', balanced: 'routeBalanced', free: 'routeFree',
  credential: 'routeCredential', quota: 'routeQuota', 'rate-limit': 'routeRate',
}

function tree(sessions: RouteSession[]) {
  const ids = new Set(sessions.map(row => row.id))
  const children = new Map<string, RouteSession[]>()
  for (const row of sessions) {
    if (!row.parent) continue
    const siblings = children.get(row.parent) ?? []
    siblings.push(row)
    children.set(row.parent, siblings)
  }
  const result: { row: RouteSession; depth: number }[] = []
  const visit = (row: RouteSession, depth: number) => {
    if (!ids.delete(row.id)) return
    result.push({ row, depth })
    for (const child of children.get(row.id) ?? []) visit(child, depth + 1)
  }
  for (const row of sessions) if (!row.parent || !ids.has(row.parent)) visit(row, 0)
  // Malformed or cyclic parent metadata must not hide the affected sessions.
  for (const row of sessions) visit(row, 0)
  return result
}

export function RoutesPage(props: PageViewProps) {
  const { actions, state, go } = props
  if (state.accounts.mode !== 'smart') return <div className={css.panel}>
    <p className={css.note}>{actions.t('routeSingle')}</p>
    <Button variant="outline" size="sm" onClick={() => go('accounts')}>{actions.t('tabAccounts')}</Button>
  </div>
  const routing = actions.readers?.routing
  if (!routing) return <p role="status">{actions.t('pageUnavailable')}</p>
  return <SmartRoutes {...props} routing={routing} />
}

type Routing = NonNullable<PageReaders['routing']>

function SmartRoutes({ actions, state, locale, routing }: PageViewProps & { routing: Routing }) {
  const { t } = actions
  const [editing, setEditing] = useState<RouteSession>()
  const [page, setPage] = useState(0)
  const [query, setQuery] = useState('')
  const [snapshot, setSnapshot] = useState<RouteSnapshot>()
  const [failed, setFailed] = useState(false)
  const [pending, setPending] = useState(false)
  const [message, setMessage] = useState<OpencodeGoKey>()
  const refresh = useRef<() => void>(() => {})
  const loadAccounts = useRef(actions.loadAccounts)
  loadAccounts.current = actions.loadAccounts
  useEffect(() => {
    loadAccounts.current()
    const quotaTimer = setInterval(() => {
      if (document.visibilityState !== 'hidden') loadAccounts.current()
    }, 60_000)
    // Poll only the owner's local host. Never trigger gateway reads at this cadence.
    let revision = 0
    let timer: ReturnType<typeof setTimeout>
    const update = async () => {
      clearTimeout(timer)
      const token = ++revision
      if (document.visibilityState === 'hidden') return
      try {
        const next = await routing.read()
        if (revision === token) { setSnapshot(next); setFailed(false) }
      } catch {
        if (revision === token) setFailed(true)
      } finally {
        if (revision === token) timer = setTimeout(update, 2000)
      }
    }
    refresh.current = update
    void update()
    document.addEventListener('visibilitychange', update)
    return () => {
      revision++
      clearInterval(quotaTimer)
      clearTimeout(timer)
      refresh.current = () => {}
      document.removeEventListener('visibilitychange', update)
    }
  }, [routing])

  async function select(id: string, ref: string) {
    setPending(true)
    setMessage(undefined)
    try {
      const applied = await routing.select(id, ref || undefined)
      setMessage(applied ? 'routeUpdated' : 'accountSwitchFailed')
    } catch { setMessage('accountSwitchFailed') }
    finally { setPending(false); refresh.current() }
  }

  if (!snapshot) return <p role="status">{t(failed ? 'routeUnavailable' : 'pageLoading')}</p>
  const { pool, sessions, changes } = snapshot
  const accounts = state.accounts.entries.filter(entry => entry.enabled !== false)
  const choices = accounts.filter(entry => pool.accounts.some(row =>
    row.ref === entry.apiKeyEnv && !row.duplicateOf && row.state !== 'unavailable'))
  const name = (ref: string) => state.accounts.entries.find(a => a.apiKeyEnv === ref)?.name ?? t('routeRemoved')
  const title = (row: RouteSession) => row.title || row.id
  const now = Date.now()
  const running = sessions.filter(row => row.active.length).length
  const switches = changes.filter(event => event.reason !== 'manual').length
  const formatTime = new Intl.DateTimeFormat(locale, { timeStyle: 'medium' })
  const index = new Map(sessions.map(row => [row.id, row]))
  const sessionName = (id: string) => index.get(id)?.title || id

  const search = query.trim().toLocaleLowerCase()
  const rows = tree(sessions).filter(({ row }) => !search || [
    row.id, row.title, row.preferred && name(row.preferred), row.last?.model, row.last && name(row.last.ref),
    ...row.active.flatMap(attempt => [attempt.model, name(attempt.ref)]),
  ].some(value => value?.toLocaleLowerCase().includes(search)))
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE))
  const current = Math.min(page, pages - 1)

  return <div className={css.root}>
    {editing ? <RouteDialog row={editing} choices={choices} t={t} close={() => setEditing(undefined)}
      save={async rule => {
        const ok = await routing.setRule(editing.id, rule)
        if (ok) setMessage('routeRuleUpdated')
        refresh.current()
        return ok
      }} /> : null}
    <div className={css.bar}>
      <strong className={css.summary}>
        <span className={css.dot} data-active={running > 0 && !failed} />
        {t('routeSummary', { count: running, accounts: choices.length, switches })}
      </strong>
      <Button variant="outline" size="sm" disabled={state.accounts.refreshing}
        onClick={() => { actions.loadAccounts(); refresh.current() }}>{t('accountsRefresh')}</Button>
    </div>
    {failed ? <p className={css.error} role="alert">{t('routeUnavailable')}</p> : null}

    <section aria-label={t('routeLoad')} className={css.loads}>
      {accounts.map(account => {
        const index = pool.accounts.findIndex(row => row.ref === account.apiKeyEnv)
        const load = pool.loads?.[index]
        const info = pool.accounts[index]
        const cooldown = load?.cooldown
        const usage = !account.stale ? account.usage : undefined
        const month = usage?.monthly
        const remaining = month && Date.parse(month.resetsAt) > now ? 100 - usedPercent(month) : undefined
        const exhausted = usage && USAGE_WINDOWS.some(key => Date.parse(usage[key].resetsAt) > now && usedPercent(usage[key]) === 100)
        const cooling = cooldown && cooldown.until > now
        const status = info?.duplicateOf ? t('poolDuplicate', { name: name(info.duplicateOf) })
          : info?.state === 'unavailable' ? t('routeCredential')
            : cooling && cooldown.scope ? t(cooldown.scope === 'free' ? 'poolFreeQuota' : 'poolPaidQuota')
              : cooling ? t(reasons[cooldown.reason]) : exhausted ? t('routeExhausted') : undefined
        return <div className={css.load} key={account.id}>
          <strong className={css.clip} title={account.name}>{account.name}</strong>
          <span className={css.volume} data-busy={!!load?.inFlight}>
            {load ? t('routeRequests', { count: load.inFlight }) : '—'}
          </span>
          <div className={css.track} aria-hidden="true">
            {remaining === undefined ? null : <div style={{ width: remaining + '%' }} />}
          </div>
          <div className={css.bar}>
            <span>{t('routeMonthly', { value: remaining === undefined ? '—' : Math.round(remaining) + '%' })}</span>
            {status ? <span className={css.warning}>{status}</span> : null}
          </div>
        </div>
      })}
      {!accounts.length ? <p className={css.note}>{t('poolPaused')}</p> : null}
    </section>

    <section className={css.panel}>
      <div className={css.bar}>
        <h2>{t('routeSessions')}</h2>
        {(sessions.length > 10 || query) ? <input type="search" aria-label={t('routeSearch')} placeholder={t('routeSearch')}
          className={css.search} value={query} onChange={event => { setQuery(event.target.value); setPage(0) }} /> : null}
        {message ? <span role="status" className={message === 'accountSwitchFailed' ? css.error : css.ok}>{t(message)}</span> : null}
      </div>
      <p className={css.note}>{t('routeHint')}</p>
      {pages > 1 ? <div className={css.pager}>
        <span>{t('routePage', { page: current + 1, pages, count: rows.length })}</span>
        <Button variant="outline" size="sm" disabled={!current} onClick={() => setPage(current - 1)}>{t('routePrevious')}</Button>
        <Button variant="outline" size="sm" disabled={current + 1 === pages} onClick={() => setPage(current + 1)}>{t('routeNext')}</Button>
      </div> : null}
      {rows.length ? <>
        <div className={css.columns} aria-hidden="true">
          <span>{t('routeSession')}</span><span>{t('routeActual')}</span>
          <span>{t('routeWhy')}</span><span>{t('routePreferred')}</span>
        </div>
        {rows.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE).map(({ row, depth }) => {
          const active = row.active.length > 0
          const attempts = active ? row.active : row.last ? [row.last] : []
          const control = row.control
          const locked = control?.mode === 'lock'
          const following = control?.mode === 'follow'
          const owner = control?.inheritedFrom
          const target = owner ? index.get(owner) : row
          const hint = owner ? t('routeInherited', { name: sessionName(owner) }) : t('routeEdit', { name: title(row) })
          return <div className={css.row} key={row.id} data-depth={depth}>
            <div className={css.session} style={{ paddingInlineStart: Math.min(depth, 5) * 16 }}>
              {depth ? <span className={css.branch} aria-hidden="true" /> : null}
              <span className={css.dot} data-active={active} title={t(active ? 'routeRunning' : 'routeRecent')} />
              <div className={css.identity}>
                <strong className={css.clip} title={row.id}>{title(row)}</strong>
                <span className={css.clip}>{row.parent ? t('routeSubagent') + ' · ' : ''}{[...new Set(attempts.map(a => a.model))].join(', ')}</span>
              </div>
            </div>
            <div className={css.actual}>
              {!attempts.length ? <span>{t('routeNotSent')}</span> : null}
              {attempts.map((a, i) => <span className={css.clip} key={i} title={name(a.ref)}>
                {active ? name(a.ref) : t('routeLast', { name: name(a.ref) })}
              </span>)}
            </div>
            <div className={css.reason}>
              {attempts.map((a, i) => <span key={i}>{t(reasons[a.reason])}</span>)}
            </div>
            <div className={css.preference}>
              {locked || following ? <div className={css.identity}>
                <strong className={css.clip}>{row.preferred ? name(row.preferred) : '—'}</strong>
                <span className={control?.unavailable ? css.warning : undefined}>
                  {t(control?.unavailable ? 'routeInvalidLock' : locked ? 'routeLocked' : 'routeFollow')}
                </span>
              </div> : <select className={selectCss.picker} aria-label={t('routeSelect', { name: title(row) })}
                value={row.preferred ?? ''} disabled={failed || pending}
                onChange={event => { void select(row.id, event.target.value) }}>
                <option value="">{t(row.preferred ? 'routeReset' : 'routeAuto')}</option>
                {choices.map(a => <option key={a.id} value={a.apiKeyEnv}>{a.name}</option>)}
              </select>}
              <button type="button" className={css.lock} data-on={!!control} title={hint} aria-label={hint}
                aria-haspopup="dialog" disabled={!target || failed || pending}
                onClick={() => { setMessage(undefined); setEditing(target) }}>
                <LockIcon locked={locked} />
              </button>
            </div>
          </div>
        })}
      </> : <p className={css.empty}>{t(sessions.length ? 'routeNoResults' : 'routeEmpty')}</p>}
    </section>

    <section className={css.panel}>
      <h2>{t('routeHistory')}</h2>
      <p className={css.note}>{t('routeHistoryHint')}</p>
      {changes.map((change, i) => {
        const label = sessionName(change.id)
        return <div className={css.event} key={i}>
          <time title={new Date(change.at).toLocaleString(locale)}>{formatTime.format(change.at)}</time>
          <span className={css.clip} title={change.id}>{label}</span>
          <strong>{name(change.fromRef)} → {name(change.toRef)}</strong>
          <span>{t(reasons[change.reason])}</span>
        </div>
      })}
      {!changes.length ? <p className={css.empty}>{t('routeNoChanges')}</p> : null}
    </section>
  </div>
}
