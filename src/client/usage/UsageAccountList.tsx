import { clampPercent, windowTone, worstTone } from '../../shared/formatters.ts'
import css from './UsagePill.module.css'
import { Fragment, useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'
import {
  DEFAULT_USAGE_PANEL_STYLE,
  type GoAccount,
  type GoUsage,
  type UsagePanelStyle,
} from '../../shared/contracts.ts'
import { ChevronLeft, formatTranslated, Tick, useUsageSnapshot, type QuotaSurfaceSharedProps } from './usage-shared.tsx'

function AccountQuota({ usage, failed, t, panelStyle, compactPopover }: Pick<QuotaSurfaceSharedProps, 't'> & {
  usage?: GoUsage
  failed: boolean
  panelStyle: UsagePanelStyle
  compactPopover: boolean
}) {
  if (!usage) return failed ? <span className={css.optionQuotaFailed}>{t('usageUnavailable')}</span> : null
  const level = worstTone(usage.rolling, usage.weekly, usage.monthly)
  const rollingTone = windowTone(usage.rolling)
  const weeklyTone = windowTone(usage.weekly)
  const monthlyTone = windowTone(usage.monthly)
  const monthAlert = monthlyTone !== 'normal'
    ? <span data-level={monthlyTone}>{t('usageMonthShort')} {usage.monthly.percent}%</span> : null
  if (compactPopover && panelStyle === 'tonal') {
    const rollingWidth = usage.rolling.percent > 0 ? Math.max(8, clampPercent(usage.rolling.percent)) : 0
    const weeklyWidth = usage.weekly.percent > 0 ? Math.max(8, clampPercent(usage.weekly.percent)) : 0
    return <span className={css.optionQuota} data-level={level}>
      <span className={css.optionMiniItem} data-level={rollingTone}>
        <span>{t('usageRollingShort')}</span>
        <span className={css.optionMiniTrack} aria-hidden="true">
          <span className={css.optionMiniFill} data-level={rollingTone} style={{ width: `${rollingWidth}%` }} />
        </span>
        <span>{usage.rolling.percent}%</span>
      </span>
      <span className={css.optionMiniItem} data-level={weeklyTone}>
        <span>{t('usageWeekShort')}</span>
        <span className={css.optionMiniTrack} aria-hidden="true">
          <span className={css.optionMiniFill} data-role="weekly" data-level={weeklyTone} style={{ width: `${weeklyWidth}%` }} />
        </span>
        <span>{usage.weekly.percent}%</span>
      </span>
      {monthAlert}
    </span>
  }
  const sep = compactPopover && panelStyle === 'segmented' ? '/' : ' · '
  const items = [
    <span key="rolling" data-level={rollingTone}>{t('usageRollingShort')} {usage.rolling.percent}%</span>,
    <span key="weekly" data-level={weeklyTone}>{t('usageWeekShort')} {usage.weekly.percent}%</span>,
    ...(monthAlert ? [<Fragment key="monthly">{monthAlert}</Fragment>] : []),
  ]
  return <span className={css.optionQuota} data-level={level}>
    {items.map((item, idx) => <Fragment key={idx}>
      {idx > 0 ? <span className={css.optionQuotaSep} aria-hidden="true">{sep}</span> : null}
      {item}
    </Fragment>)}
  </span>
}

function AccountOption({
  account, index, roving, isSelected, currentUsage, usageStore, switching, panelStyle, compactPopover, t, onFocus, onSelect,
}: Pick<QuotaSurfaceSharedProps, 'usageStore' | 't'> & {
  account: GoAccount
  index: number
  roving: number
  isSelected: boolean
  currentUsage?: GoUsage
  switching: boolean
  panelStyle: UsagePanelStyle
  compactPopover: boolean
  onFocus: () => void
  onSelect: () => void
}) {
  const snapshot = useUsageSnapshot(usageStore, account.apiKeyEnv)
  useEffect(() => {
    if (!currentUsage) void usageStore.readAccount(account.apiKeyEnv).catch(() => {})
  }, [usageStore, account.apiKeyEnv, currentUsage])
  const displayName = account.name || t('accountDefault')
  const reading = currentUsage ?? snapshot?.reading?.usage
  const failed = Boolean(snapshot?.failure)
  const dotLevel = reading ? worstTone(reading.rolling, reading.weekly, reading.monthly) : failed ? 'limited' : 'unknown'
  const quota = <AccountQuota usage={reading} failed={failed} t={t} panelStyle={panelStyle} compactPopover={compactPopover} />
  return <Fragment>
    {index ? <div className={css.divider} /> : null}
    <button type="button" role="option" aria-selected={isSelected}
      data-selected={isSelected ? '' : undefined}
      className={css.option} disabled={switching}
      tabIndex={index === roving ? 0 : -1}
      onFocus={onFocus}
      onClick={onSelect}>
      {compactPopover && panelStyle === 'tonal'
        ? <span className={css.optionAvatar} aria-hidden="true">{accountInitial(displayName)}</span>
        : compactPopover
          ? <span className={css.optionDot} data-level={dotLevel} aria-hidden="true" />
          : null}
      <span className={css.optionMain}>
        <span className={css.optionName}>{displayName}</span>
        {compactPopover ? quota : null}
      </span>
      {compactPopover ? null : quota}
      {compactPopover
        ? <span className={css.optionCheckSlot} aria-hidden="true">
          {isSelected
            ? (panelStyle === 'tonal' ? <span className={css.tickBadge}><Tick /></span> : <Tick />)
            : null}
        </span>
        : (isSelected ? <Tick /> : null)}
    </button>
  </Fragment>
}

function accountInitial(name: string): string {
  const first = Array.from(name.trim())[0]
  return first ? first.toUpperCase() : 'G'
}

export function UsageAccountList({
  single, usageStore, accounts, activeRef, usage, switching, switchFailed, switchTo, onBack, t,
  variant = 'panel',
  panelStyle = DEFAULT_USAGE_PANEL_STYLE,
  listId,
  popoverStyle,
  popoverRef,
}: Pick<QuotaSurfaceSharedProps, 'usageStore' | 't'> & {
  single?: boolean
  accounts: readonly GoAccount[]
  activeRef: string
  usage?: GoUsage
  switching: boolean
  switchFailed: boolean
  switchTo: (ref: string) => void
  onBack: () => void
  variant?: 'panel' | 'popover'
  panelStyle?: UsagePanelStyle
  listId?: string
  popoverStyle?: CSSProperties
  popoverRef?: RefObject<HTMLDivElement | null>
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

  const compactPopover = variant === 'popover'
  const content = <>
    {compactPopover
      ? <div className={css.popoverHead}>
        <span>{t(single ? 'singleSwitch' : panelStyle === 'precision' ? 'accountSwitchPopoverTitle' : 'accountSwitchTitle')}</span>
        {panelStyle === 'precision'
          ? <span className={css.popoverCount}>{formatTranslated(t, 'accountSwitchCount', { count: accounts.length })}</span>
          : null}
      </div>
      : <div className={css.panelHead}>
        <button type="button" className={css.back} aria-label={t('accountSwitchBack')}
          onClick={onBack}>
          <ChevronLeft />
        </button>
        <strong>{t(single ? 'singleSwitch' : 'accountSwitchTitle')}</strong>
      </div>}
    <div ref={listRef} id={listId} className={css.list} role="listbox" aria-label={t(single ? 'singleSwitch' : 'accountSwitchTitle')} aria-orientation="vertical"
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
        const isSelected = account.apiKeyEnv === activeRef
        return <AccountOption key={account.id} account={account} index={index} roving={roving}
          isSelected={isSelected} currentUsage={isSelected ? usage : undefined}
          usageStore={usageStore} switching={switching} panelStyle={panelStyle}
          compactPopover={compactPopover} t={t}
          onFocus={() => { setRovingIndex(index) }}
          onSelect={() => { switchTo(account.apiKeyEnv) }} />
      })}
    </div>
    {switchFailed ? <p className={css.warning} role="alert">{t('accountSwitchFailed')}</p> : null}
    <p className={compactPopover ? css.popoverFoot : css.hint}>{t(single ? 'singleSwitchHint' : 'accountSwitchHint')}</p>
  </>

  if (compactPopover) {
    return <div ref={popoverRef} className={css.accountPopover} data-panel-style={panelStyle} style={popoverStyle}>
      {content}
    </div>
  }
  return content
}
