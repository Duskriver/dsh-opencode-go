import { worstTone } from '../../shared/formatters.ts'
import css from './UsagePill.module.css'
import { Fragment, useEffect, useRef, useState } from 'react'
import type { GoAccount, GoUsage } from '../../shared/contracts.ts'
import { ChevronLeft, Tick, useUsageSnapshot, type QuotaSurfaceSharedProps } from './usage-shared.tsx'

function AccountQuota({ usageStore, accountRef, current, t }: Pick<QuotaSurfaceSharedProps, 'usageStore' | 't'> & {
  accountRef: string
  current?: GoUsage
}) {
  const snapshot = useUsageSnapshot(usageStore, accountRef)
  useEffect(() => {
    if (!current) void usageStore.readAccount(accountRef).catch(() => {})
  }, [usageStore, accountRef, current])
  const usage = current ?? snapshot?.reading?.usage
  if (!usage) return snapshot?.failure ? <span className={css.optionQuotaFailed}>{t('usageUnavailable')}</span> : null
  return <span className={css.optionQuota} data-level={worstTone(usage.rolling, usage.weekly, usage.monthly)}>
    {t('usageRollingShort')} {usage.rolling.percent}% · {t('usageWeekShort')} {usage.weekly.percent}%
  </span>
}

export function UsageAccountList({ usageStore, accounts, activeRef, usage, switching, switchFailed, switchTo, onBack, t }:
  Pick<QuotaSurfaceSharedProps, 'usageStore' | 't'> & {
    accounts: readonly GoAccount[]
    activeRef: string
    usage?: GoUsage
    switching: boolean
    switchFailed: boolean
    switchTo: (ref: string) => void
    onBack: () => void
  }) {
  const listRef = useRef<HTMLDivElement>(null)
  const onBackRef = useRef(onBack)
  onBackRef.current = onBack
  const selected = Math.max(0, accounts.findIndex(account => account.apiKeyEnv === activeRef))
  const [roving, setRovingIndex] = useState(selected)
  useEffect(() => {
    setRovingIndex(selected)
    listRef.current?.querySelectorAll<HTMLElement>('[role="option"]')[selected]?.focus()
  }, [selected])
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.key !== 'Escape') return
      if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return
      const target = event.target as Node | null
      if (!target || !listRef.current?.contains(target)) return
      event.preventDefault()
      event.stopPropagation()
      onBackRef.current()
    }
    document.addEventListener('keydown', onKeyDown, { capture: true })
    return () => { document.removeEventListener('keydown', onKeyDown, { capture: true }) }
  }, [])

  return <>
    <div className={css.panelHead}>
      <button type="button" className={css.back} aria-label={t('accountSwitchBack')}
        onClick={onBack}>
        <ChevronLeft />
      </button>
      <strong>{t('accountSwitchTitle')}</strong>
    </div>
    <div ref={listRef} className={css.list} role="listbox" aria-label={t('accountSwitchTitle')} aria-orientation="vertical"
      onKeyDown={event => {
        if (event.key === 'Escape') {
          if (!event.defaultPrevented) { event.preventDefault(); event.stopPropagation(); onBack() }
          return
        }
        const options = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="option"]'))
        if (!options.length) return
        const focused = options.findIndex(option => option === document.activeElement)
        const at = focused >= 0 ? focused : Math.min(roving, options.length - 1)
        const next = event.key === 'ArrowDown' ? (at + 1) % options.length
          : event.key === 'ArrowUp' ? (at - 1 + options.length) % options.length
          : event.key === 'Home' ? 0
          : event.key === 'End' ? options.length - 1
          : -1
        if (next < 0) return
        event.preventDefault()
        setRovingIndex(next)
        options[next]?.focus()
      }}>
      {accounts.map((account, index) => {
        return <Fragment key={account.id}>
          {index ? <div className={css.divider} /> : null}
          <button type="button" role="option" aria-selected={account.apiKeyEnv === activeRef}
            data-selected={account.apiKeyEnv === activeRef ? '' : undefined}
            className={css.option} disabled={switching}
            tabIndex={index === roving ? 0 : -1}
            onFocus={() => { setRovingIndex(index) }}
            onClick={() => { switchTo(account.apiKeyEnv) }}>
            <span className={css.optionName}>{account.name || t('accountDefault')}</span>
            <AccountQuota usageStore={usageStore} accountRef={account.apiKeyEnv} t={t}
              current={account.apiKeyEnv === activeRef ? usage : undefined} />
            {account.apiKeyEnv === activeRef ? <Tick /> : null}
          </button>
        </Fragment>
      })}
    </div>
    {switchFailed ? <p className={css.warning} role="alert">{t('accountSwitchFailed')}</p> : null}
    <p className={css.hint}>{t('accountSwitchHint')}</p>
  </>
}
