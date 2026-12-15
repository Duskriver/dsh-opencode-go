import css from './SidebarQuota.module.css'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { GoAccount } from '../../shared/contracts.ts'
import { themeStyle, type GoThemeTokens } from '../theme/tokens.ts'
import { SIDEBAR_QUOTA_VIEWPORT_MARGIN, sidebarQuotaViewport } from './sidebar-quota-placement.ts'
import { ChevronDown, ReturnIcon, Tick, type QuotaSurfaceSharedProps } from './usage-shared.tsx'

export function SidebarAccountPicker({ accounts, activeRef, callingRef, accountName, t, fixed, tokens, onSelect, onReturnToMain }: {
  accounts: readonly GoAccount[]
  activeRef: string
  callingRef: string
  accountName: string
  t: QuotaSurfaceSharedProps['t']
  fixed: boolean
  tokens: GoThemeTokens
  onSelect: (account: GoAccount) => void
  onReturnToMain?: () => void
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const trigger = useRef<HTMLButtonElement>(null)
  const picker = useRef<HTMLSpanElement>(null)
  const menu = useRef<HTMLSpanElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const id = useId()
  const close = (restore: boolean) => {
    setOpen(false)
    if (restore) trigger.current?.focus({ preventScroll: true })
  }
  const toggle = (): void => {
    setQuery('')
    setOpen(!open)
  }
  useLayoutEffect(() => {
    const anchor = picker.current
    const popup = menu.current
    if (!open || !anchor || !popup) return
    const position = () => {
      const { width, height } = popup.getBoundingClientRect()
      const bounds = anchor.getBoundingClientRect()
      const viewport = sidebarQuotaViewport()
      const margin = SIDEBAR_QUOTA_VIEWPORT_MARGIN
      const gap = 5
      const above = bounds.top - gap - margin
      const below = viewport.height - margin - bounds.bottom - gap
      const rightAligned = bounds.right - width
      const left = Math.max(margin, Math.min(viewport.width - margin - width,
        rightAligned >= margin ? rightAligned : bounds.left))
      const preferredTop = height <= above || below < above ? bounds.top - gap - height : bounds.bottom + gap
      const top = Math.max(margin, Math.min(viewport.height - margin - height, preferredTop))
      if (fixed) {
        popup.style.left = `${left}px`
        popup.style.top = `${top}px`
        popup.style.transform = ''
      } else {
        popup.style.left = ''
        popup.style.top = ''
        popup.style.transform = `translate(${left - bounds.left}px, ${top - bounds.top}px)`
      }
    }
    position()
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(position) : undefined
    observer?.observe(anchor)
    observer?.observe(popup)
    window.addEventListener('resize', position)
    const onScroll = (event: Event) => {
      if (fixed || !(event.target instanceof Node && popup.contains(event.target))) position()
    }
    window.addEventListener('scroll', onScroll, true)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', position)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [open, fixed])
  useEffect(() => {
    if (!open) return
    search.current?.focus({ preventScroll: fixed })
    const outside = (event: Event) => {
      const target = event.target as Node
      if (!picker.current?.contains(target) && !menu.current?.contains(target)) setOpen(false)
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
    }
  }, [open])
  useEffect(() => { setOpen(false) }, [callingRef])
  const options = accounts.map((account, index) => ({
    account, index, name: account.name || t('accountDefault'),
  })).filter(({ name }) => name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  const following = activeRef === callingRef
  const menuContent = open ? <span role="group" className={css.sidebarPickerMenu} id={id} ref={menu}
    data-fixed={fixed ? '' : undefined} aria-label={t('sidebarChooseAccount')} style={themeStyle(tokens)}>
    <input ref={search} type="search" aria-label={t('sidebarSearchAccounts')} placeholder={t('sidebarSearchAccounts')}
      value={query} onChange={event => { setQuery(event.target.value) }} />
    <span className={css.sidebarPickerOptions}>
      {options.map(({ account, index, name }) => <button key={account.id} type="button"
        aria-pressed={account.apiKeyEnv === activeRef} onClick={() => { onSelect(account); close(true) }}>
        <span className={css.sidebarPickerRank} aria-hidden="true">#{index + 1}</span>
        <span className={css.sidebarBadgeText} title={name}>{name}</span>
        {account.apiKeyEnv === callingRef ? <span className={css.sidebarPickerMain}>{t('accountSessionMain')}</span> : <span />}
        {account.apiKeyEnv === activeRef ? <Tick /> : <span />}
      </button>)}
      {!options.length ? <span className={css.sidebarNoAccounts}>{t('sidebarNoMatchingAccounts')}</span> : null}
    </span>
  </span> : null
  return <span className={css.sidebarPicker} ref={picker} data-no-drag="" onKeyDown={event => {
    if (!open) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close(true)
      return
    }
    const buttons = Array.from(menu.current?.querySelectorAll<HTMLButtonElement>('[aria-pressed]') ?? [])
    if (event.key === 'Enter' && event.target === search.current && buttons[0]) {
      event.preventDefault()
      buttons[0].click()
    }
    if (!buttons.length || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return
    event.preventDefault()
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
    const next = event.key === 'ArrowDown' ? (index + 1) % buttons.length : index <= 0 ? buttons.length - 1 : index - 1
    buttons[next]?.focus()
  }}>
    <span className={css.sidebarAccountGroup} data-split={following ? undefined : ''}>
      <button type="button" className={`${css.sidebarBadge} ${css.sidebarAccountButton}`} ref={trigger}
        aria-label={`${t('sidebarChooseAccount')}: ${accountName}`} aria-expanded={open} aria-controls={open ? id : undefined}
        title={accountName} onClick={toggle}>
        <span className={css.sidebarBadgeText}>{accountName}</span>
        {following ? <span className={css.sidebarBadgeTag}>{t('accountSessionMain')}</span> : null}
        <ChevronDown />
      </button>
      {!following && onReturnToMain ? <button type="button" className={css.sidebarReturn}
        aria-label={t('sidebarReturnToMain')} title={t('sidebarReturnToMain')}
        onClick={() => { setOpen(false); onReturnToMain(); trigger.current?.focus({ preventScroll: true }) }}>
        <ReturnIcon />
      </button> : null}
    </span>
    {fixed && menuContent !== null && typeof document !== 'undefined'
      ? createPortal(menuContent, document.body)
      : menuContent}
  </span>
}
