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

function AccountQuota({ usageStore, accountRef, current, t, panelStyle, compactPopover }: Pick<QuotaSurfaceSharedProps, 'usageStore' | 't'> & {
  accountRef: string
  current?: GoUsage
  panelStyle: UsagePanelStyle
  compactPopover: boolean
}) {
  const snapshot = useUsageSnapshot(usageStore, accountRef)
  useEffect(() => {
    if (!current) void usageStore.readAccount(accountRef).catch(() => {})
  }, [usageStore, accountRef, current])
  const usage = current ?? snapshot?.reading?.usage
  if (!usage) return snapshot?.failure ? <span className={css.optionQuotaFailed}>{t('usageUnavailable')}</span> : null
  const level = worstTone(usage.rolling, usage.weekly, usage.monthly)
  const rollingTone = windowTone(usage.rolling)
  const weeklyTone = windowTone(usage.weekly)
  if (compactPopover && panelStyle === 'tonal') {
    const rollingWidth = usage.rolling.percent > 0 ? Math.max(8, clampPercent(usage.rolling.percent)) : 0
    const weeklyWidth = usage.weekly.percent > 0 ? Math.max(8, clampPercent(usage.weekly.percent)) : 0
    return <span className={css.optionQuota} data-level={level}>
      <span className={css.optionMiniItem}>
        <span>{t('usageRollingShort')}</span>
        <span className={css.optionMiniTrack} aria-hidden="true">
          <span className={css.optionMiniFill} data-level={rollingTone} style={{ width: `${rollingWidth}%` }} />
        </span>
        <span>{usage.rolling.percent}%</span>
      </span>
      <span className={css.optionMiniItem}>
        <span>{t('usageWeekShort')}</span>
        <span className={css.optionMiniTrack} aria-hidden="true">
          <span className={css.optionMiniFill} data-role="weekly" data-level={weeklyTone} style={{ width: `${weeklyWidth}%` }} />
        </span>
        <span>{usage.weekly.percent}%</span>
      </span>
    </span>
  }
  if (compactPopover && panelStyle === 'segmented') {
    return <span className={css.optionQuota} data-level={level}>
      <span>{t('usageRollingShort')} {usage.rolling.percent}%</span>
      <span className={css.optionQuotaSep} aria-hidden="true">/</span>
      <span>{t('usageWeekShort')} {usage.weekly.percent}%</span>
    </span>
  }
  return <span className={css.optionQuota} data-level={level}>
    {t('usageRollingShort')} {usage.rolling.percent}% · {t('usageWeekShort')} {usage.weekly.percent}%
  </span>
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
        const displayName = account.name || t('accountDefault')
        const isSelected = account.apiKeyEnv === activeRef
        const quota = <AccountQuota usageStore={usageStore} accountRef={account.apiKeyEnv} t={t}
          panelStyle={panelStyle} compactPopover={compactPopover}
          current={isSelected ? usage : undefined} />
        return <Fragment key={account.id}>
          {index ? <div className={css.divider} /> : null}
          <button type="button" role="option" aria-selected={isSelected}
            data-selected={isSelected ? '' : undefined}
            className={css.option} disabled={switching}
            tabIndex={index === roving ? 0 : -1}
            onFocus={() => { setRovingIndex(index) }}
            onClick={() => { switchTo(account.apiKeyEnv) }}>
            {compactPopover && panelStyle === 'tonal'
              ? <span className={css.optionAvatar} aria-hidden="true">{accountInitial(displayName)}</span>
              : compactPopover
                ? <span className={css.optionDot} aria-hidden="true" />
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
