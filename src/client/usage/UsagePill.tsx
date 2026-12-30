import { usedPercent, worstTone } from '../../shared/formatters.ts'
import { GoRowIcon } from '../GoMark.tsx'
import css from './UsagePill.module.css'
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ModelDirectoryState } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import {
  accountModeOf, visibleAccounts, enabledAccounts, isConsoleGatewayURL,
  previewRefOf,
  DEFAULT_USAGE_DISPLAY,
  PROVIDER_ID,
  DEFAULT_USAGE_PILL_STYLE,
  DEFAULT_USAGE_PILL_BORDER,
  resolveUsagePillMonthlyBorder,
  type UsagePillMonthlyBorderMode,
  resolveUsagePanelStyle,
  type GoAccount,
  type GoAccountSwitch,
  type UsagePanelStyle,
  type UsagePillStyle,
} from '../../shared/contracts.ts'
import { AnalyticsDialog } from './AnalyticsDialog.tsx'
import { formatDateTime } from '../format.ts'
import { themeStyle } from '../theme/tokens.ts'
import { HostSchemeProvider, useGoThemeTokens } from '../theme/host-scheme.ts'
import {
  ChartIcon,
  ChevronDown,
  panelClock,
  panelDateTime,
  RefreshIcon,
  useUsageRevision,
  useQuotaPolling,
  useSettingsSnapshot,
  type QuotaSurfaceSharedProps,
} from './usage-shared.tsx'
import { MonthlyBorder, UsageTriggerContent } from './UsageTrigger.tsx'
import { UsageAccountList } from './UsageAccountList.tsx'
import { UsageDetails } from './UsageDetails.tsx'

export interface UsagePillProps extends QuotaSurfaceSharedProps {
  directory: SnapshotStore<ModelDirectoryState>
  enableSmartRouting?: () => Promise<boolean>
}

const focusableSelector = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

export function UsagePill({
  directory, settings, usageStore, openUsagePage, sessionId, sessionAccount, ...props
}: UsagePillProps) {
  const state = useSyncExternalStore(directory.subscribe, directory.getSnapshot, directory.getSnapshot)
  const config = useSettingsSnapshot(settings)
  const credentialRevision = useUsageRevision(usageStore)
  const [analyticsOpen, setAnalyticsOpen] = useState(false)

  const provider = state.current?.provider
  const mode = config.value?.usageDisplay ?? DEFAULT_USAGE_DISPLAY
  const visible = config.status === 'ready' && config.value?.enabled !== false
    && (mode === 'always' || mode === 'auto' && provider === PROVIDER_ID)

  const cfg = config.value ?? {}
  const balanceGateway = isConsoleGatewayURL(cfg.baseURL)
  const single = accountModeOf(cfg) === 'single'
  const accounts = single ? visibleAccounts(cfg) : enabledAccounts(cfg)
  const defaultRef = previewRefOf(config.value ?? {})
  const callingRef = !single && sessionAccount && accounts.some(account => account.apiKeyEnv === sessionAccount.ref)
    ? sessionAccount.ref : defaultRef
  const explicitRef = (single || sessionId !== undefined) && accounts.length ? callingRef : undefined
  const activeAllowBalance = accounts.find(account => account.apiKeyEnv === callingRef)?.allowBalance === true
  const openAnalytics = useCallback((next: boolean): void => {
    if (next && openUsagePage?.(callingRef) === true) return
    setAnalyticsOpen(next)
  }, [callingRef, openUsagePage])

  if (!visible || !accounts.length && config.value?.accounts?.length) return null
  return <HostSchemeProvider source={props.hostScheme}>
    <ComposerUsagePill
      usageStore={usageStore} usageRef={explicitRef}
      readAnalytics={props.readAnalytics}
      t={props.t}
      getLocale={props.getLocale}
      accounts={accounts}
      single={single}
      balanceGateway={balanceGateway}
      activeAllowBalance={activeAllowBalance}
      callingRef={callingRef}
      selectAccount={props.selectAccount}
      enableSmartRouting={props.enableSmartRouting}
      sessionNotice={sessionAccount?.notice}
      pillStyle={config.value?.usagePillStyle ?? DEFAULT_USAGE_PILL_STYLE}
      panelStyle={resolveUsagePanelStyle(config.value?.usagePanelStyle)}
      pillBorder={config.value?.usagePillBorder ?? DEFAULT_USAGE_PILL_BORDER}
      pillBorderMode={resolveUsagePillMonthlyBorder(config.value?.usagePillMonthlyBorder)}
      onAnalyticsOpenChange={openAnalytics} />
    {props.readAnalytics ? <AnalyticsDialog open={analyticsOpen} onClose={() => { setAnalyticsOpen(false) }}
      analyticsReady={props.analyticsReady}
      readAnalytics={props.readAnalytics} usageStore={usageStore}
      accounts={accounts} activeRef={callingRef}
      contextKey={JSON.stringify([credentialRevision, config.value?.baseURL, config.value?.proxyURL])}
      t={props.t} getLocale={props.getLocale} /> : null}
  </HostSchemeProvider>
}

function ComposerUsagePill({
  usageStore, usageRef, readAnalytics, t, getLocale, accounts, callingRef,
  single, balanceGateway, activeAllowBalance, sessionNotice, selectAccount, enableSmartRouting, onAnalyticsOpenChange, pillStyle, panelStyle, pillBorder, pillBorderMode,
}: Pick<QuotaSurfaceSharedProps, 'usageStore' | 'readAnalytics' | 't' | 'getLocale' | 'selectAccount'> & {
  usageRef?: string
  accounts: readonly GoAccount[]
  callingRef: string
  single: boolean
  balanceGateway: boolean
  activeAllowBalance: boolean
  enableSmartRouting?: () => Promise<boolean>
  sessionNotice?: GoAccountSwitch
  onAnalyticsOpenChange: (open: boolean) => void
  pillStyle: UsagePillStyle
  panelStyle: UsagePanelStyle
  pillBorder: boolean
  pillBorderMode: UsagePillMonthlyBorderMode
}) {
  const { current, usage, failure, stale, refreshing, refresh } = useQuotaPolling(usageStore, usageRef, true)
  const balanceOnly = balanceGateway || failure?.reason === 'balance-only'
  const effectiveFailure = balanceOnly ? undefined : failure
  const [open, setOpen] = useState(false)
  const [switching, setSwitching] = useState(false)
  const [switchFailed, setSwitchFailed] = useState(false)
  const [view, setView] = useState<'usage' | 'accounts'>('usage')
  const [position, setPosition] = useState<{ left: number; top?: number; bottom?: number; maxHeight?: number }>({
    left: 12,
    bottom: 12,
  })
  const [accountPosition, setAccountPosition] = useState<{ left: number; top?: number; bottom?: number; maxHeight?: number }>({
    left: 12,
    top: 12,
  })
  const tokens = useGoThemeTokens()
  const root = useRef<HTMLSpanElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const accountChipRef = useRef<HTMLButtonElement>(null)
  const accountPopoverRef = useRef<HTMLDivElement>(null)
  const wasAccountsOpen = useRef(false)
  const panelId = useId()
  const accountListId = useId()
  const focusTrigger = useCallback(() => { triggerRef.current?.focus() }, [])

  const notice = single ? undefined : sessionNotice ?? usage?.lastSwitch ?? failure?.lastSwitch
  const accountName = accounts.find(account => account.apiKeyEnv === callingRef)?.name || t(single && !callingRef ? 'singleChoose' : 'accountDefault')
  const canPick = accounts.length > 1 || (single && !callingRef && accounts.length > 0)
  const accountsView = view === 'accounts' && canPick
  const statusTone = effectiveFailure ? 'limited' : balanceOnly ? 'normal' : !usage ? 'unknown' : worstTone(usage.rolling, usage.weekly, usage.monthly)

  useEffect(() => { setSwitchFailed(false) }, [callingRef])

  useEffect(() => {
    if (!open) return
    let pointerDismissed = false
    const isInsidePanel = (target: Node | null): boolean => Boolean(
      target && (root.current?.contains(target) || panelRef.current?.contains(target) || accountPopoverRef.current?.contains(target)),
    )
    const dismissOutside = (event: MouseEvent | PointerEvent) => {
      if (pointerDismissed) return
      const target = event.target as HTMLElement | null
      if (isInsidePanel(target)) {
        // Clicking the main quota panel while the floating switcher is open closes only the switcher.
        if (accountsView && target && !accountPopoverRef.current?.contains(target) && !accountChipRef.current?.contains(target)) {
          pointerDismissed = true
          setView('usage')
        }
        return
      }
      pointerDismissed = true
      const clickedFocusable = target?.closest?.(
        'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [contenteditable="true"], [contenteditable=""], [tabindex]:not([tabindex="-1"])',
      ) != null
      setOpen(false)
      if (!clickedFocusable) focusTrigger()
    }
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target as Node | null
      if (!target || isInsidePanel(target)) return
      setOpen(false)
    }
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== 'Escape') return
      if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return
      event.preventDefault()
      event.stopPropagation()
      if (accountsView) {
        setView('usage')
        return
      }
      pointerDismissed = true
      setOpen(false)
      focusTrigger()
    }
    document.addEventListener('pointerdown', dismissOutside)
    document.addEventListener('mousedown', dismissOutside)
    document.addEventListener('focusin', onFocusIn)
    document.addEventListener('keydown', key, { capture: true })
    return () => {
      document.removeEventListener('pointerdown', dismissOutside)
      document.removeEventListener('mousedown', dismissOutside)
      document.removeEventListener('focusin', onFocusIn)
      document.removeEventListener('keydown', key, { capture: true })
    }
  }, [open, accountsView, focusTrigger])

  useEffect(() => {
    const panel = panelRef.current
    if (open && !accountsView && panel) {
      if (wasAccountsOpen.current) {
        accountChipRef.current?.focus()
      } else {
        const first = panel.querySelector<HTMLElement>(focusableSelector)
        ;(first ?? panel).focus()
      }
    }
    wasAccountsOpen.current = open && accountsView
  }, [open, accountsView])

  useLayoutEffect(() => {
    if (!open) return
    const place = (): void => {
      const trigger = triggerRef.current
      const panel = panelRef.current
      if (!trigger || typeof window === 'undefined') return
      const rootEl = root.current
      if (rootEl && getComputedStyle(rootEl).display === 'none') {
        setOpen(false)
        return
      }
      const rect = trigger.getBoundingClientRect()
      const margin = 12
      const gap = 9
      const panelRect = panel?.getBoundingClientRect()
      const width = panelRect && panelRect.width > 0
        ? panelRect.width
        : Math.min(328, Math.max(0, window.innerWidth - margin * 2))
      const left = Math.round(Math.max(margin, Math.min(window.innerWidth - width - margin, rect.right - width)))
      const above = rect.top - gap - margin
      const below = window.innerHeight - rect.bottom - gap - margin
      const panelHeight = panelRect?.height ?? 0
      const flip = panelHeight > 0 ? (panelHeight > above && below > above) : (above < 240 && below > above)
      const maxHeight = Math.max(0, Math.min(Math.round(window.innerHeight * 0.72), Math.round(flip ? below : above)))
      const anchor = flip
        ? { top: Math.round(Math.max(margin, rect.bottom + gap)) }
        : { bottom: Math.round(Math.max(margin, window.innerHeight - rect.top + gap)) }
      setPosition(previous => (
        previous.left === left
        && previous.top === anchor.top
        && previous.bottom === anchor.bottom
        && previous.maxHeight === maxHeight
          ? previous
          : { left, ...anchor, maxHeight }
      ))
    }
    place()
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(place) : undefined
    if (triggerRef.current) observer?.observe(triggerRef.current)
    if (panelRef.current) observer?.observe(panelRef.current)
    window.addEventListener('resize', place)
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && panelRef.current?.contains(event.target)) return
      place()
    }
    window.addEventListener('scroll', onScroll, true)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [open, panelStyle])

  useLayoutEffect(() => {
    if (!open || !accountsView) return
    const placeAccountPopover = (): void => {
      const chip = accountChipRef.current
      const popover = accountPopoverRef.current
      if (!chip || typeof window === 'undefined') return
      const rect = chip.getBoundingClientRect()
      const margin = 12
      const gap = 6
      const fallbackWidth = panelStyle === 'tonal' ? 268 : panelStyle === 'segmented' ? 248 : 256
      const popRect = popover?.getBoundingClientRect()
      const width = popRect && popRect.width > 0
        ? popRect.width
        : Math.min(fallbackWidth, Math.max(0, window.innerWidth - margin * 2))
      const left = Math.round(Math.max(margin, Math.min(window.innerWidth - width - margin, rect.right - width)))
      const below = window.innerHeight - rect.bottom - gap - margin
      const above = rect.top - gap - margin
      const popHeight = popRect?.height ?? 0
      const flip = popHeight > 0 ? (popHeight > below && above > below) : (below < 160 && above > below)
      const maxHeight = Math.max(0, Math.min(Math.round(window.innerHeight * 0.6), Math.round(flip ? above : below)))
      const anchor = flip
        ? { bottom: Math.round(Math.max(margin, window.innerHeight - rect.top + gap)) }
        : { top: Math.round(Math.max(margin, rect.bottom + gap)) }
      setAccountPosition(previous => (
        previous.left === left
        && previous.top === anchor.top
        && previous.bottom === anchor.bottom
        && previous.maxHeight === maxHeight
          ? previous
          : { left, ...anchor, maxHeight }
      ))
    }
    placeAccountPopover()
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(placeAccountPopover) : undefined
    if (accountChipRef.current) observer?.observe(accountChipRef.current)
    if (accountPopoverRef.current) observer?.observe(accountPopoverRef.current)
    window.addEventListener('resize', placeAccountPopover)
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && accountPopoverRef.current?.contains(event.target)) return
      placeAccountPopover()
    }
    window.addEventListener('scroll', onScroll, true)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', placeAccountPopover)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [open, accountsView, panelStyle])

  const switchable = canPick && selectAccount !== undefined
  const applySwitch = (change: Promise<boolean>): void => {
    setSwitching(true)
    setSwitchFailed(false)
    void change.then(accepted => {
      setSwitching(false)
      setSwitchFailed(!accepted)
      if (accepted) setView('usage')
    }, () => {
      setSwitching(false)
      setSwitchFailed(true)
    })
  }

  const switchTo = (ref: string): void => {
    if (ref === callingRef) { setView('usage'); return }
    if (selectAccount) applySwitch(selectAccount(ref))
  }
  const exhausted = !balanceOnly && single && usage && !stale && !effectiveFailure && [usage.rolling, usage.weekly, usage.monthly]
    .some(row => (row.status === 'rate-limited' || row.percent >= 100) && Date.parse(row.resetsAt) > Date.now())

  const staleUpdated = !balanceOnly && stale && !effectiveFailure && current
    ? ` · ${t('usageLastUpdated')} ${formatDateTime(current.updatedAt, getLocale?.(), { hour: '2-digit', minute: '2-digit' })}`
    : ''
  const monthlyUsed = usage ? usedPercent(usage.monthly) : 0
  const monthlyAlert = Boolean(usage && monthlyUsed > 50)
  const monthlyBorderActive = Boolean(usage && pillBorderMode !== 'off'
    && (pillBorderMode === 'always' || monthlyUsed > 50))
  const monthlyStrokeDrawn = Boolean(monthlyBorderActive && (pillBorder || monthlyUsed > 0))
  const showMonthlyLabel = monthlyAlert || (monthlyBorderActive && monthlyUsed > 0)
  const label = !balanceOnly && usage
    ? `${t('usageRollingShort')} ${usage.rolling.percent}% · ${t('usageWeekShort')} ${usage.weekly.percent}%${showMonthlyLabel ? ` · ${t('usageMonthShort')} ${Math.round(monthlyUsed)}%` : ''}${effectiveFailure || stale ? ` · ${t('usageStaleShort')}` : ''}${staleUpdated}${notice ? ` · ${t('usageFallbackShort')}` : ''}${accounts.length > 0 ? ` · ${accountName}` : ''}`
    : `${balanceOnly ? t('usageBalanceShort') : effectiveFailure ? t('usageUnavailable') : '…'}${notice ? ` · ${t('usageFallbackShort')}` : ''}${accounts.length > 0 ? ` · ${accountName}` : ''}`

  const showPillAccount = accounts.length > 1
  const unavailableSegments = <>
    <span className={css.pillStatus} data-warning={effectiveFailure || (!balanceOnly && stale) || notice ? '' : undefined} data-level={effectiveFailure ? 'limited' : balanceOnly ? undefined : stale || notice ? undefined : 'unknown'} aria-hidden="true" />
    {!callingRef ? t('singleChoose') : balanceOnly ? t('usageBalanceShort') : effectiveFailure ? t('usageUnavailable') : '…'}
    {notice ? <span className={css.fallback}> · {t('usageFallbackShort')}</span> : null}
    {showPillAccount && callingRef ? <><span className={css.accountSep}> · </span><span className={css.account}>{accountName}</span></> : null}
  </>

  const accountPopover = open && accountsView && typeof document !== 'undefined' ? createPortal(
    <UsageAccountList single={single} accounts={accounts} activeRef={callingRef} usageStore={usageStore}
      switching={switching} switchFailed={switchFailed} switchTo={switchTo} t={t} usage={usage}
      variant="popover" panelStyle={panelStyle} listId={accountListId}
      popoverRef={accountPopoverRef}
      popoverStyle={{ ...themeStyle(tokens), ...accountPosition }}
      onBack={() => { setView('usage') }} />,
    document.body,
  ) : null

  const panel = open && typeof document !== 'undefined' ? createPortal(
    <div className={css.panel} id={panelId} ref={panelRef} role="dialog"
      data-panel-style={panelStyle}
      style={{ ...themeStyle(tokens), ...position }}
      aria-label={t('usageTitle')} aria-busy={refreshing} tabIndex={-1}>
      <div className={css.material} aria-hidden="true" />
      <div className={css.body}>
        <div className={css.panelHead}>
          <strong>{t('usageTitle')}</strong>
          {accounts.length ? (switchable
            ? <button ref={accountChipRef} type="button" className={css.accChip}
              aria-haspopup="listbox" aria-expanded={accountsView}
              aria-controls={accountsView ? accountListId : undefined}
              disabled={switching}
              aria-label={`${t('accountSwitchAction')} · ${accountName} · ${t(single ? 'modeSingle' : 'accountSessionMain')}`}
              onClick={() => { setView(currentView => currentView === 'accounts' ? 'usage' : 'accounts') }}>
              <span className={css.dot} data-level={statusTone === 'normal' ? undefined : statusTone} />
              <span className={css.accChipName}>{accountName}</span>
              {accounts.length > 1 ? <span className={css.tag}>{t(single ? 'modeSingle' : 'accountSessionMain')}</span> : null}
              <ChevronDown />
            </button>
            : <span className={css.accChip}>
              <span className={css.dot} data-level={statusTone === 'normal' ? undefined : statusTone} />
              <span className={css.accChipName}>{accountName}</span>
              {accounts.length > 1 ? <span className={css.tag}>{t(single ? 'modeSingle' : 'accountSessionMain')}</span> : null}
            </span>)
            : null}
        </div>
        {switchFailed && !accountsView ? <p className={css.warning} role="alert">{t('accountSwitchFailed')}</p> : null}
        {single && !callingRef ? <p className={css.warning} role="status">{t('singleMissing')}</p> : null}
        {exhausted ? <p className={css.warning} role="status">{t(activeAllowBalance ? 'singleExhaustedBalance' : 'singleExhausted')}</p> : null}
        {single && (exhausted || !callingRef) && (switchable || enableSmartRouting) ? <div className={css.modeActions}>
          {switchable ? <button type="button" disabled={switching} onClick={() => setView('accounts')}>{t('accountSwitchTitle')}</button> : null}
          {enableSmartRouting ? <button type="button" disabled={switching} onClick={() => applySwitch(enableSmartRouting())}>{t('enableSmartRouting')}</button> : null}
        </div> : null}
        {notice ? <p className={css.warning} role="status">
          {t(notice.reason === 'quota' ? 'accountFallbackQuota'
            : notice.reason === 'rate-limit' ? 'accountFallbackRateLimit' : 'accountFallbackCredential')}{' '}
          {accounts.find(account => account.apiKeyEnv === notice.toRef)?.name || t('accountDefault')}
          {' · '}{panelClock(notice.at, getLocale?.())}
        </p> : null}
        {effectiveFailure ? <div className={css.warning} role="alert">
          <strong>{t('usageRefreshFailed')}</strong>
          <p>{effectiveFailure.message ?? t('usageUnavailable')}</p>
          {effectiveFailure.reason === 'no-go-subscription' ? <p>{t('usageNoGoSubscriptionHint')}</p> : null}
          {usage ? <p>{t('usageStaleHint')}</p> : null}
        </div> : null}
        {effectiveFailure ? <button type="button" className={css.retry} disabled={refreshing}
          onClick={refresh}>{t(refreshing ? 'usageRefreshing' : 'usageRetry')}</button> : null}
        {balanceOnly ? <p className={css.hint}>{t('usageBalanceOnlyHint')}</p>
          : usage ? <UsageDetails usage={usage} t={t} getLocale={getLocale} panelStyle={panelStyle} />
          : effectiveFailure || !callingRef ? null : <p className={css.hint}>{t('usageLoading')}</p>}
        {readAnalytics || (!balanceOnly && current) ? <div className={css.actions}>
          {readAnalytics ? <button type="button" className={css.hist} aria-haspopup="dialog"
            onClick={() => { setOpen(false); onAnalyticsOpenChange(true) }}>
            <ChartIcon />
            <span>{t('analyticsOpen')}</span>
          </button> : null}
          {!balanceOnly && current
            ? <span className={css.updated} title={`${t('usageLastUpdated')} ${panelDateTime(current.updatedAt, getLocale?.())}`}><span className={css.srOnly}>{t('usageLastUpdated')} </span>{panelClock(current.updatedAt, getLocale?.())}</span>
            : <span className={css.updated} />}
          {!balanceOnly && current && !effectiveFailure && panelStyle === 'precision' ? <span className={css.actionsSep} aria-hidden="true" /> : null}
          {!balanceOnly && current && !effectiveFailure ? <button type="button" className={css.refresh} disabled={refreshing}
            onClick={refresh}>
            <RefreshIcon />
            <span>{t(refreshing ? 'usageRefreshing' : 'usageRefresh')}</span>
          </button> : null}
        </div> : null}
      </div>
    </div>,
    document.body,
  ) : null

  return <span className={css.root} ref={root} style={themeStyle(tokens)}>
    <button type="button" ref={triggerRef}
      className={[css.trigger, !pillBorder ? css.borderless : undefined].filter(Boolean).join(' ')}
      data-pill-style={pillStyle} data-pill-border={String(pillBorder)}
      data-monthly-border={monthlyBorderActive ? '' : undefined}
      data-monthly-stroke={monthlyStrokeDrawn ? '' : undefined}
      aria-expanded={open} aria-controls={panelId} aria-haspopup="dialog"
      data-fallback={notice ? '' : undefined} data-stale={effectiveFailure || (!balanceOnly && stale) ? '' : undefined}
      aria-label={`${t('usageTitle')}: ${label}`} title={label}
      onClick={() => {
        if (open) { setOpen(false); focusTrigger() } else { setView('usage'); setOpen(true) }
      }}>
      <span className={css.compactIcon} aria-hidden="true"
        data-level={effectiveFailure ? 'limited' : balanceOnly ? 'normal' : worstTone(usage?.rolling, usage?.weekly, usage?.monthly)}>
        <GoRowIcon size={16} />
      </span>
      <span className={css.fullReading}>
        {!balanceOnly && usage ? <UsageTriggerContent style={pillStyle} rolling={usage.rolling} weekly={usage.weekly} monthly={usage.monthly}
          rollingShort={t('usageRollingShort')} weekShort={t('usageWeekShort')}
          accountName={showPillAccount ? accountName : undefined}
          stale={Boolean(effectiveFailure || stale)} staleLabel={t('usageStaleShort')}
          fallback={Boolean(notice)} fallbackLabel={t('usageFallbackShort')} />
          : unavailableSegments}
      </span>
    </button>
    <MonthlyBorder monthly={balanceOnly ? undefined : usage?.monthly} active={!balanceOnly && monthlyBorderActive} track={pillBorder}
      measureKey={`${pillStyle}:${String(pillBorder)}`} />
    {panel}
    {accountPopover}
  </span>
}
