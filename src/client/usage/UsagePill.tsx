import { windowTone, worstTone } from '../../shared/formatters.ts'
import { GoRowIcon } from '../GoMark.tsx'
import css from './UsagePill.module.css'
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ModelDirectoryState } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import {
  enabledAccounts,
  previewRefOf,
  DEFAULT_OPENCODE_GO_THEME,
  DEFAULT_USAGE_DISPLAY,
  PROVIDER_ID,
  DEFAULT_USAGE_PILL_STYLE,
  DEFAULT_USAGE_PILL_BORDER,
  type GoAccount,
  type GoAccountSwitch,
  type OpencodeGoTheme,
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
  useUsageRevision,
  useQuotaPolling,
  useSettingsSnapshot,
  type QuotaSurfaceSharedProps,
} from './usage-shared.tsx'
import { UsageTriggerContent } from './UsageTrigger.tsx'
import { UsageAccountList } from './UsageAccountList.tsx'
import { UsageDetails } from './UsageDetails.tsx'

export interface UsagePillProps extends QuotaSurfaceSharedProps {
  directory: SnapshotStore<ModelDirectoryState>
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
  const appearanceTheme = config.value?.appearanceTheme ?? DEFAULT_OPENCODE_GO_THEME
  const visible = config.status === 'ready' && config.value?.enabled !== false
    && (mode === 'always' || mode === 'auto' && provider === PROVIDER_ID)

  const accounts = enabledAccounts(config.value ?? {})
  const defaultRef = previewRefOf(config.value ?? {})
  const callingRef = sessionAccount && accounts.some(account => account.apiKeyEnv === sessionAccount.ref)
    ? sessionAccount.ref : defaultRef
  const explicitRef = sessionId !== undefined && accounts.length ? callingRef : undefined
  const openAnalytics = useCallback((next: boolean): void => {
    if (next && openUsagePage?.(callingRef) === true) return
    setAnalyticsOpen(next)
  }, [callingRef, openUsagePage])

  if (!visible || !accounts.length && config.value?.accounts?.length) return null
  return <HostSchemeProvider source={props.hostScheme}>
    <ComposerUsagePill
      key={JSON.stringify([callingRef, config.value?.baseURL, config.value?.proxyURL, credentialRevision, accounts.map(a => [a.id, a.apiKeyEnv])])}
      usageStore={usageStore} usageRef={explicitRef}
      readAnalytics={props.readAnalytics}
      t={props.t}
      getLocale={props.getLocale}
      accounts={accounts}
      callingRef={callingRef}
      writable={config.writable}
      selectAccount={props.selectAccount}
      sessionNotice={sessionAccount?.notice}
      pillStyle={config.value?.usagePillStyle ?? DEFAULT_USAGE_PILL_STYLE}
      pillBorder={config.value?.usagePillBorder ?? DEFAULT_USAGE_PILL_BORDER}
      appearanceTheme={appearanceTheme}
      onAnalyticsOpenChange={openAnalytics} />
    {props.readAnalytics ? <AnalyticsDialog open={analyticsOpen} onClose={() => { setAnalyticsOpen(false) }}
      analyticsReady={props.analyticsReady}
      readAnalytics={props.readAnalytics} usageStore={usageStore}
      accounts={accounts} activeRef={callingRef}
      contextKey={JSON.stringify([credentialRevision, config.value?.baseURL, config.value?.proxyURL])}
      theme={appearanceTheme} t={props.t} getLocale={props.getLocale} /> : null}
  </HostSchemeProvider>
}

function ComposerUsagePill({
  usageStore, usageRef, readAnalytics, t, getLocale, accounts, callingRef,
  sessionNotice, writable, selectAccount, onAnalyticsOpenChange, pillStyle, pillBorder, appearanceTheme,
}: Pick<QuotaSurfaceSharedProps, 'usageStore' | 'readAnalytics' | 't' | 'getLocale' | 'selectAccount'> & {
  usageRef?: string
  accounts: readonly GoAccount[]
  callingRef: string
  sessionNotice?: GoAccountSwitch
  writable: boolean
  onAnalyticsOpenChange: (open: boolean) => void
  pillStyle: UsagePillStyle
  pillBorder: boolean
  appearanceTheme: OpencodeGoTheme
}) {
  const { current, usage, failure, stale, refreshing, refresh } = useQuotaPolling(usageStore, usageRef, true)
  const [open, setOpen] = useState(false)
  const [switching, setSwitching] = useState(false)
  const [switchFailed, setSwitchFailed] = useState(false)
  const [view, setView] = useState<'usage' | 'accounts'>('usage')
  const [position, setPosition] = useState<{ left: number; top?: number; bottom?: number; maxHeight?: number }>({
    left: 12,
    bottom: 12,
  })
  const tokens = useGoThemeTokens(appearanceTheme)
  const root = useRef<HTMLSpanElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const panelId = useId()
  const focusTrigger = useCallback(() => { triggerRef.current?.focus() }, [])

  const notice = sessionNotice ?? usage?.lastSwitch ?? failure?.lastSwitch
  const accountName = accounts.find(account => account.apiKeyEnv === callingRef)?.name || t('accountDefault')
  const accountsView = view === 'accounts' && accounts.length > 1

  useEffect(() => {
    if (!open) return
    let pointerDismissed = false
    const isInside = (target: Node | null): boolean => Boolean(
      target && (root.current?.contains(target) || panelRef.current?.contains(target)),
    )
    const dismissOutside = (event: MouseEvent | PointerEvent) => {
      if (pointerDismissed) return
      const target = event.target as HTMLElement | null
      if (isInside(target)) return
      pointerDismissed = true
      const clickedFocusable = target?.closest?.(
        'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [contenteditable="true"], [contenteditable=""], [tabindex]:not([tabindex="-1"])',
      ) != null
      setOpen(false)
      if (!clickedFocusable) focusTrigger()
    }
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target as Node | null
      if (!target || isInside(target)) return
      setOpen(false)
    }
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== 'Escape') return
      if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return
      event.preventDefault()
      event.stopPropagation()
      const target = event.target as HTMLElement | null
      if (accountsView && target?.closest?.('[role="listbox"]')) {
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
      const first = panel.querySelector<HTMLElement>(focusableSelector)
      ;(first ?? panel).focus()
    }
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
        : Math.min(352, Math.max(0, window.innerWidth - margin * 2))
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
  }, [open, accountsView])

  const switchable = accounts.length > 1 && writable && selectAccount !== undefined
  const switchTo = (ref: string): void => {
    if (ref === callingRef) { setView('usage'); return }
    setSwitching(true)
    setSwitchFailed(false)
    void selectAccount?.(ref).then(accepted => {
      setSwitchFailed(!accepted)
      if (accepted) setView('usage')
    }).catch(() => { setSwitchFailed(true) }).finally(() => { setSwitching(false) })
  }

  const staleUpdated = stale && !failure && current
    ? ` · ${t('usageLastUpdated')} ${formatDateTime(current.updatedAt, getLocale?.(), { hour: '2-digit', minute: '2-digit' })}`
    : ''
  const monthlyAlert = Boolean(usage && windowTone(usage.monthly) !== 'normal')
  const label = usage
    ? `${t('usageRollingShort')} ${usage.rolling.percent}% · ${t('usageWeekShort')} ${usage.weekly.percent}%${monthlyAlert ? ` · ${t('usageMonthShort')} ${usage.monthly.percent}%` : ''}${failure || stale ? ` · ${t('usageStaleShort')}` : ''}${staleUpdated}${notice ? ` · ${t('usageFallbackShort')}` : ''}${accounts.length > 0 ? ` · ${accountName}` : ''}`
    : `${failure ? t('usageUnavailable') : '…'}${notice ? ` · ${t('usageFallbackShort')}` : ''}${accounts.length > 0 ? ` · ${accountName}` : ''}`

  const unavailableSegments = <>
    <span className={css.pillStatus} data-warning={failure || stale || notice ? '' : undefined} data-level={failure ? 'limited' : undefined} aria-hidden="true" />
    {failure ? t('usageUnavailable') : '…'}
    {notice ? <span className={css.fallback}> · {t('usageFallbackShort')}</span> : null}
    {accounts.length > 0 ? <>{' · '}<span className={css.account}>{accountName}</span></> : null}
  </>

  const panel = open && typeof document !== 'undefined' ? createPortal(
    <div className={css.panel} id={panelId} ref={panelRef} role="dialog"
      style={{ ...themeStyle(tokens), ...position }}
      aria-label={t('usageTitle')} aria-busy={refreshing} tabIndex={-1}>
      <div className={css.material} aria-hidden="true" />
      <div className={css.body}>
        {accountsView ? <UsageAccountList accounts={accounts} activeRef={callingRef} usageStore={usageStore}
          switching={switching} switchFailed={switchFailed} switchTo={switchTo} t={t} usage={usage}
          onBack={() => { setView('usage') }} /> : <>
          <div className={css.panelHead}>
            <strong>{t('usageTitle')}</strong>
            {accounts.length ? (switchable
              ? <button type="button" className={css.accChip} aria-haspopup="listbox" disabled={switching}
                aria-label={`${t('accountSwitchAction')} · ${accountName} · ${t('accountSessionMain')}`}
                onClick={() => { setView('accounts') }}>
                <span className={css.dot} />
                <span className={css.accChipName}>{accountName}</span>
                {accounts.length > 1 ? <span className={css.tag}>{t('accountSessionMain')}</span> : null}
                <ChevronDown />
              </button>
              : <span className={css.accChip}>
                <span className={css.dot} />
                <span className={css.accChipName}>{accountName}</span>
                {accounts.length > 1 ? <span className={css.tag}>{t('accountSessionMain')}</span> : null}
              </span>)
              : null}
          </div>
          {switchFailed ? <p className={css.warning} role="alert">{t('accountSwitchFailed')}</p> : null}
          {notice ? <p className={css.warning} role="status">
            {t(notice.reason === 'quota' ? 'accountFallbackQuota'
              : notice.reason === 'rate-limit' ? 'accountFallbackRateLimit' : 'accountFallbackCredential')}{' '}
            {accounts.find(account => account.apiKeyEnv === notice.toRef)?.name || t('accountDefault')}
            {' · '}{panelClock(notice.at, getLocale?.())}
          </p> : null}
          {failure ? <div className={css.warning} role="alert">
            <strong>{t('usageRefreshFailed')}</strong>
            <p>{failure.message ?? t('usageUnavailable')}</p>
            {usage ? <p>{t('usageStaleHint')}</p> : null}
          </div> : null}
          {failure ? <button type="button" className={css.retry} disabled={refreshing}
            onClick={refresh}>{t(refreshing ? 'usageRefreshing' : 'usageRetry')}</button> : null}
          {usage ? <UsageDetails usage={usage} t={t} getLocale={getLocale} /> : failure ? null : <p className={css.hint}>{t('usageLoading')}</p>}
          {readAnalytics || current ? <div className={css.actions}>
            {readAnalytics ? <button type="button" className={css.hist} aria-haspopup="dialog"
              onClick={() => { setOpen(false); onAnalyticsOpenChange(true) }}>
              <ChartIcon />
              <span>{t('analyticsOpen')}</span>
            </button> : null}
            {current
              ? <span className={css.updated} title={`${t('usageLastUpdated')} ${panelDateTime(current.updatedAt, getLocale?.())}`}>{t('usageLastUpdated')} {panelClock(current.updatedAt, getLocale?.())}</span>
              : <span className={css.updated} />}
            {current && !failure ? <button type="button" className={css.refresh} disabled={refreshing}
              onClick={refresh}>{t(refreshing ? 'usageRefreshing' : 'usageRefresh')}</button> : null}
          </div> : null}
        </>}
      </div>
    </div>,
    document.body,
  ) : null

  return <span className={css.root} ref={root} style={themeStyle(tokens)}>
    <button type="button" ref={triggerRef}
      className={[css.trigger, !pillBorder ? css.borderless : undefined].filter(Boolean).join(' ')}
      data-pill-style={pillStyle} data-pill-border={String(pillBorder)}
      aria-expanded={open} aria-controls={panelId} aria-haspopup="dialog"
      data-fallback={notice ? '' : undefined} data-stale={failure || stale ? '' : undefined}
      aria-label={`${t('usageTitle')}: ${label}`} title={label}
      onClick={() => {
        if (open) { setOpen(false); focusTrigger() } else { setView('usage'); setOpen(true) }
      }}>
      <span className={css.compactIcon} aria-hidden="true"
        data-level={failure ? 'limited' : worstTone(usage?.rolling, usage?.weekly, usage?.monthly)}>
        <GoRowIcon size={16} />
      </span>
      <span className={css.fullReading}>
        {usage ? <UsageTriggerContent style={pillStyle} rolling={usage.rolling} weekly={usage.weekly} monthly={usage.monthly}
          rollingShort={t('usageRollingShort')} weekShort={t('usageWeekShort')} monthShort={t('usageMonthShort')}
          accountName={accounts.length > 0 ? accountName : undefined}
          stale={Boolean(failure || stale)} staleLabel={t('usageStaleShort')}
          fallback={Boolean(notice)} fallbackLabel={t('usageFallbackShort')} />
          : unavailableSegments}
      </span>
    </button>
    {panel}
  </span>
}
