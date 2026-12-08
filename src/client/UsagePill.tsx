/** Conversation composer quota indicator, account switcher popover and preview widget. */
import css from './UsagePill.module.css'
import { Fragment, useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ModelDirectoryState } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import {
  accountPlanOf,
  accountsOf,
  accountRefOf,
  DEFAULT_GO_PLAN,
  DEFAULT_OPENCODE_GO_THEME,
  DEFAULT_USAGE_DISPLAY,
  GO_PLANS,
  PROVIDER_ID,
  resolveUsagePillAppearance,
  type GoAccount,
  type GoAccountSwitch,
  type GoModel,
  type GoPlan,
  type GoUsage,
  type OpencodeGoTheme,
  type UsagePillStyle,
  type UsageWindow,
} from '../contracts.ts'
import { AnalyticsDialog } from './AnalyticsDialog.tsx'
import { formatDateTime, formatTokenCount, themeStyle, useGoThemeTokens } from './presentation.ts'
import { estimateModelQuota } from '../quota-estimate.ts'
import {
  ChartIcon,
  ChevronDown,
  ChevronLeft,
  clampPercent,
  formatTranslated,
  panelClock,
  panelDateTime,
  resetCountdown,
  Tick,
  usageLevel,
  useCredentialRevision,
  useQuotaPolling,
  useSettingsSnapshot,
  windowTone,
  worstTone,
  type QuotaSurfaceSharedProps,
} from './usage-shared.tsx'

export type { SidebarCredentialReader } from './usage-shared.tsx'
export {
  SidebarQuota,
  SidebarQuotaOverlay,
  type SidebarQuotaOverlayProps,
  type SidebarQuotaProps,
} from './SidebarQuota.tsx'

export interface UsagePillProps extends QuotaSurfaceSharedProps {
  directory: SnapshotStore<ModelDirectoryState>
}

const noSubscription = () => () => {}

/** Descendants a non-modal popover may hand focus to when it opens. */
const focusableSelector = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/** Compute SVG stroke dash parameters; nonzero values keep a 12-o'clock starter cap. */
function ringArc(radius: number, percent: number): { c: string; offset: string } {
  const circumference = 2 * Math.PI * radius
  const clamped = clampPercent(percent)
  const dash = clamped === 0 ? 0 : Math.max(circumference * 0.045, (clamped / 100) * circumference)
  return { c: circumference.toFixed(2), offset: (circumference - dash).toFixed(2) }
}

function MiniRing({ window, role, size = 14, stroke = 2 }: {
  window: UsageWindow; role: 'rolling' | 'weekly'; size?: number; stroke?: number
}) {
  const radius = (size - stroke) / 2
  const center = size / 2
  const tone = windowTone(window)
  const { c, offset } = ringArc(radius, window.percent)
  return <svg className={css.ring} width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
    <circle cx={center} cy={center} r={radius} className={css.ringTrack} strokeWidth={stroke} />
    {window.percent > 0 || window.status === 'rate-limited'
      ? <circle cx={center} cy={center} r={radius} className={css.ringArc} data-role={role}
        data-level={tone} strokeWidth={stroke} strokeDasharray={c} strokeDashoffset={offset} />
      : null}
  </svg>
}

function ConcentricRings({ rolling, weekly, size = 18 }: {
  rolling: UsageWindow; weekly: UsageWindow; size?: number
}) {
  const center = size / 2
  const outerR = center - 2
  const innerR = outerR - 3.1
  const outer = ringArc(outerR, rolling.percent)
  const inner = ringArc(innerR, weekly.percent)
  return <svg className={css.ring} width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
    <circle cx={center} cy={center} r={outerR} className={css.ringTrack} strokeWidth={2} />
    {rolling.percent > 0 || rolling.status === 'rate-limited'
      ? <circle cx={center} cy={center} r={outerR} className={css.ringArc} data-role="rolling"
        data-level={windowTone(rolling)} strokeWidth={2} strokeDasharray={outer.c} strokeDashoffset={outer.offset} />
      : null}
    <circle cx={center} cy={center} r={innerR} className={css.ringTrack} strokeWidth={2} />
    {weekly.percent > 0 || weekly.status === 'rate-limited'
      ? <circle cx={center} cy={center} r={innerR} className={css.ringArc} data-role="weekly"
        data-level={windowTone(weekly)} strokeWidth={2} strokeDasharray={inner.c} strokeDashoffset={inner.offset} />
      : null}
  </svg>
}

interface UsageTriggerContentProps {
  style: UsagePillStyle
  rolling: UsageWindow
  weekly: UsageWindow
  monthly?: UsageWindow
  rollingShort: string
  weekShort: string
  monthShort?: string
  accountName?: string
  stale?: boolean
  staleLabel?: string
  fallback?: boolean
  fallbackLabel?: string
}

function LimitMark({ window }: { window: UsageWindow }) {
  return window.status === 'rate-limited' ? <span className={css.limitMark} aria-hidden="true">!</span> : null
}

function UsageTriggerSuffix({ monthly, monthShort, stale, staleLabel, fallback, fallbackLabel, accountName }: Pick<
  UsageTriggerContentProps, 'monthly' | 'monthShort' | 'stale' | 'staleLabel' | 'fallback' | 'fallbackLabel' | 'accountName'
>) {
  const monthlyTone = monthly ? windowTone(monthly) : 'normal'
  return <>
    {monthly && monthlyTone !== 'normal' && monthShort
      ? <span className={css.monthAlert} data-level={monthlyTone}>
        {' · '}{monthShort} {monthly.percent}%<LimitMark window={monthly} />
      </span>
      : null}
    {stale && staleLabel ? <span className={css.stale}> · {staleLabel}</span> : null}
    {fallback && fallbackLabel ? <span className={css.fallback}> · {fallbackLabel}</span> : null}
    {accountName ? <>{' · '}<span className={css.account}>{accountName}</span></> : null}
  </>
}

function UsageTriggerContent(props: UsageTriggerContentProps) {
  const { style, rolling, weekly, monthly, rollingShort, weekShort, stale, fallback } = props
  const tone = worstTone(rolling, weekly, monthly)
  const warning = Boolean(stale || fallback) || tone !== 'normal'
  const suffix = <UsageTriggerSuffix {...props} />
  if (style === 'concentric') {
    return <>
      <ConcentricRings rolling={rolling} weekly={weekly} />
      <span className={css.reading} data-stale={stale ? '' : undefined}>
        <span className={css.valTone} data-level={windowTone(rolling)}>{rolling.percent}%<LimitMark window={rolling} /></span>
        <span className={css.sep}> / </span>
        <span className={css.valTone} data-level={windowTone(weekly)}>{weekly.percent}%<LimitMark window={weekly} /></span>
      </span>
      {suffix}
    </>
  }
  if (style === 'rings') {
    return <>
      <span className={css.ringsGroup} data-stale={stale ? '' : undefined}>
        <span className={css.ringItem}>
          <MiniRing window={rolling} role="rolling" />
          <span className={`${css.reading} ${css.valTone}`} data-level={windowTone(rolling)}>
            {rolling.percent}%<LimitMark window={rolling} />
          </span>
        </span>
        <span className={css.sep}>·</span>
        <span className={css.ringItem}>
          <MiniRing window={weekly} role="weekly" />
          <span className={`${css.reading} ${css.valTone}`} data-level={windowTone(weekly)}>
            {weekly.percent}%<LimitMark window={weekly} />
          </span>
        </span>
      </span>
      {suffix}
    </>
  }
  if (style === 'bars') {
    return <>
      <span className={css.barsGroup} data-stale={stale ? '' : undefined}>
        <span className={css.barItem}>
          <span className={css.barMeta}>
            <span className={css.unit}>{rollingShort}</span>
            <span className={`${css.barVal} ${css.valTone}`} data-level={windowTone(rolling)}>
              {rolling.percent}%<LimitMark window={rolling} />
            </span>
          </span>
          <progress className={[css.miniProgress, css.progressRolling, usageLevel(rolling)].filter(Boolean).join(' ')}
            max={100} value={clampPercent(rolling.percent)} aria-hidden="true" />
        </span>
        <span className={css.barItem} data-kind="weekly">
          <span className={css.barMeta}>
            <span className={css.unit}>{weekShort}</span>
            <span className={`${css.barVal} ${css.valTone}`} data-level={windowTone(weekly)}>
              {weekly.percent}%<LimitMark window={weekly} />
            </span>
          </span>
          <progress className={[css.miniProgress, css.progressWeekly, usageLevel(weekly)].filter(Boolean).join(' ')}
            max={100} value={clampPercent(weekly.percent)} aria-hidden="true" />
        </span>
      </span>
      {suffix}
    </>
  }
  const reading = <>
    <span className={css.pillStatus} data-warning={warning ? '' : undefined} data-level={tone === 'limited' ? 'limited' : undefined} aria-hidden="true" />
    <span className={css.reading} data-stale={stale ? '' : undefined}>
      <span className={css.unit}>{rollingShort} </span>{rolling.percent}%
      {' · '}
      <span className={css.unit}>{weekShort} </span>{weekly.percent}%
    </span>
    {suffix}
  </>
  if (style === 'fill') {
    return <>
      <span className={css.fillTrack} aria-hidden="true">
        <span className={css.fillBar} data-level={windowTone(rolling)} style={{ width: `${clampPercent(rolling.percent)}%` }} />
      </span>
      <span className={css.fillBottom} data-level={windowTone(weekly)} style={{ width: `${clampPercent(weekly.percent)}%` }} aria-hidden="true" />
      <span className={css.fillContent}>{reading}</span>
    </>
  }
  return reading
}

const PREVIEW_WINDOWS = {
  rolling: { status: 'ok' as const, percent: 24, resetsAt: '2026-11-17T00:00:00Z' },
  weekly: { status: 'ok' as const, percent: 48, resetsAt: '2026-11-24T00:00:00Z' },
}

/** Render a live, non-interactive quota trigger sample for Settings and Console appearance cards. */
export function UsageTriggerPreview({
  style, border, rollingShort, weekShort, monthShort, rolling, weekly, monthly, accountName, className,
}: {
  style: UsagePillStyle
  border: boolean
  rollingShort: string
  weekShort: string
  monthShort?: string
  rolling?: UsageWindow
  weekly?: UsageWindow
  monthly?: UsageWindow
  accountName?: string
  className?: string
}) {
  return <span className={[css.trigger, !border ? css.plain : undefined, className].filter(Boolean).join(' ')}
    data-pill-style={style} data-pill-border={String(border)}>
    <UsageTriggerContent
      style={style}
      rolling={rolling ?? PREVIEW_WINDOWS.rolling}
      weekly={weekly ?? PREVIEW_WINDOWS.weekly}
      monthly={monthly}
      rollingShort={rollingShort}
      weekShort={weekShort}
      monthShort={monthShort}
      accountName={accountName}
    />
  </span>
}

/** Only a visible, enabled input indicator mounts the usage poller. */
export function UsagePill({
  directory, settings, credentialChanges, readAccountUsage, openUsagePage, sessionId, sessionAccount, ...props
}: UsagePillProps) {
  const state = useSyncExternalStore(directory.subscribe, directory.getSnapshot, directory.getSnapshot)
  const config = useSettingsSnapshot(settings)
  const credentialRevision = useCredentialRevision(credentialChanges)
  // Keep analyticsOpen above the keyed poller so credential/endpoint remounts never close the dialog.
  const [analyticsOpen, setAnalyticsOpen] = useState(false)

  const provider = state.current?.provider
  const selectedModel = state.current?.model
  const mode = config.value?.usageDisplay ?? DEFAULT_USAGE_DISPLAY
  const appearanceTheme = config.value?.appearanceTheme ?? DEFAULT_OPENCODE_GO_THEME
  const visible = config.status === 'ready' && config.value?.enabled !== false
    && (mode === 'always' || mode === 'auto' && provider === PROVIDER_ID)

  const accounts = accountsOf(config.value ?? {})
  const defaultRef = accountRefOf(config.value ?? {})
  const callingRef = sessionAccount && accounts.some(account => account.apiKeyEnv === sessionAccount.ref)
    ? sessionAccount.ref : defaultRef
  const explicitRef = sessionId !== undefined && accounts.length ? callingRef : undefined
  const readSurfaceUsage = useCallback((force?: boolean) => explicitRef && readAccountUsage
    ? (force ? readAccountUsage(explicitRef, true) : readAccountUsage(explicitRef))
    : (force ? props.readUsage(true) : props.readUsage()), [explicitRef, readAccountUsage, props.readUsage])

  const openAnalytics = useCallback((next: boolean): void => {
    // Prefer the sidebar console page whenever its entry is registered; only
    // fall back to the standalone dialog when the page is unavailable.
    if (next && openUsagePage?.(callingRef) === true) return
    setAnalyticsOpen(next)
  }, [callingRef, openUsagePage])

  const readDialogQuota = useCallback((ref: string): Promise<GoUsage> => {
    if (readAccountUsage) return readAccountUsage(ref)
    if (ref === defaultRef) return props.readUsage()
    return Promise.reject(new Error('Quota is unavailable for the selected account'))
  }, [readAccountUsage, defaultRef, props.readUsage])

  const hasExplicitBorder = config.user
    ? Object.hasOwn(config.user, 'usagePillBorder')
    : config.value?.usagePillBorder !== undefined
  const pillAppearance = resolveUsagePillAppearance(
    config.value?.usagePillStyle,
    config.value?.usagePillBorder,
    hasExplicitBorder,
  )
  const configPlan: GoPlan = (GO_PLANS as readonly string[]).includes(config.value?.goPlan ?? '')
    ? (config.value!.goPlan as GoPlan) : DEFAULT_GO_PLAN
  const goPlan = accountPlanOf(accounts.find(account => account.apiKeyEnv === callingRef),
    callingRef === defaultRef ? configPlan : DEFAULT_GO_PLAN)
  const endpointKey = JSON.stringify([config.value?.baseURL ?? '', config.value?.freeBaseURL ?? '', config.value?.proxyURL ?? ''])

  if (!visible) return null
  return <>
    <ComposerUsagePill
      key={JSON.stringify([callingRef, config.value?.baseURL, config.value?.proxyURL, credentialRevision, accounts.map(a => [a.id, a.apiKeyEnv])])}
      readUsage={readSurfaceUsage}
      readAccountUsage={readAccountUsage}
      readModels={props.readModels}
      catalog={props.catalog}
      readAnalytics={props.readAnalytics}
      t={props.t}
      getLocale={props.getLocale}
      accounts={accounts}
      activeRef={callingRef}
      callingRef={callingRef}
      writable={config.writable}
      selectAccount={props.selectAccount}
      sessionNotice={sessionAccount?.notice}
      pillStyle={pillAppearance.style}
      pillBorder={pillAppearance.border}
      appearanceTheme={appearanceTheme}
      onAnalyticsOpenChange={openAnalytics}
      goPlan={goPlan}
      endpointKey={endpointKey}
      activeModelId={provider === PROVIDER_ID ? selectedModel : undefined} />
    {props.readAnalytics ? <AnalyticsDialog open={analyticsOpen} onClose={() => { setAnalyticsOpen(false) }}
      analyticsReady={props.analyticsReady}
      readAnalytics={props.readAnalytics} exportAnalytics={props.exportAnalytics} readQuota={readDialogQuota}
      accounts={accounts} activeRef={callingRef}
      contextKey={JSON.stringify([credentialRevision, config.value?.baseURL, config.value?.proxyURL])}
      theme={appearanceTheme} t={props.t} getLocale={props.getLocale} /> : null}
  </>
}

function ComposerUsagePill({
  readUsage, readAccountUsage, readModels, catalog, readAnalytics, t, getLocale, accounts, activeRef, callingRef,
  sessionNotice, writable, selectAccount, onAnalyticsOpenChange, pillStyle, pillBorder, appearanceTheme,
  goPlan, endpointKey, activeModelId,
}: Omit<QuotaSurfaceSharedProps, 'settings' | 'describeCredentials' | 'openSettings' | 'placement' | 'openUsagePage'> & {
  accounts: readonly GoAccount[]
  activeRef: string
  callingRef: string
  sessionNotice?: GoAccountSwitch
  writable: boolean
  onAnalyticsOpenChange: (open: boolean) => void
  pillStyle: UsagePillStyle
  pillBorder: boolean
  appearanceTheme: OpencodeGoTheme
  goPlan: GoPlan
  endpointKey: string
  activeModelId?: string
}) {
  const { current, usage, failure, stale, refreshing, refresh } = useQuotaPolling(readUsage, true)
  const [open, setOpen] = useState(false)
  const [switching, setSwitching] = useState(false)
  const [switchFailed, setSwitchFailed] = useState(false)
  const [view, setView] = useState<'usage' | 'accounts'>('usage')
  const [rovingIndex, setRovingIndex] = useState(0)
  const [accountQuotas, setAccountQuotas] = useState<Readonly<Record<string, GoUsage | 'failed'>>>({})
  const [panelShiftX, setPanelShiftX] = useState(0)
  const [localCatalogModels, setLocalCatalogModels] = useState<readonly GoModel[] | null>(null)
  const readSharedCatalog = useCallback(() => catalog?.store.getSnapshot() ?? null, [catalog])
  const subscribeSharedCatalog = useCallback(
    (listener: () => void) => catalog?.store.subscribe(listener) ?? noSubscription(),
    [catalog],
  )
  const sharedCatalogModels = useSyncExternalStore(subscribeSharedCatalog, readSharedCatalog, readSharedCatalog)
  const catalogModels = catalog ? sharedCatalogModels : localCatalogModels
  const tokens = useGoThemeTokens(appearanceTheme)
  const root = useRef<HTMLSpanElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const panelId = useId()
  const focusTrigger = useCallback(() => { triggerRef.current?.focus() }, [])
  // Returning focus to the trigger while the panel is still open pushed keyboard
  // users out of the dialog they were browsing; keep them inside instead.
  const focusPanel = useCallback(() => {
    const panel = panelRef.current
    if (!panel) return
    const first = panel.querySelector<HTMLElement>(focusableSelector)
    ;(first ?? panel).focus()
  }, [])

  const notice = sessionNotice ?? usage?.lastSwitch ?? failure?.lastSwitch
  const accountName = accounts.find(account => account.apiKeyEnv === activeRef)?.name || t('accountDefault')
  const accountsView = view === 'accounts' && accounts.length > 1
  const selectedIndex = Math.max(0, accounts.findIndex(account => account.apiKeyEnv === activeRef))
  const roving = Math.min(rovingIndex, Math.max(0, accounts.length - 1))

  useEffect(() => {
    if (!open) return
    const click = (event: MouseEvent) => {
      if (root.current?.contains(event.target as Node)) return
      const target = event.target as HTMLElement | null
      const clickedFocusable = target?.closest?.(
        'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [contenteditable="true"], [contenteditable=""], [tabindex]:not([tabindex="-1"])',
      ) != null
      setOpen(false)
      if (!clickedFocusable) focusTrigger()
    }
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setOpen(false)
      focusTrigger()
    }
    document.addEventListener('mousedown', click)
    document.addEventListener('keydown', key)
    return () => { document.removeEventListener('mousedown', click); document.removeEventListener('keydown', key) }
  }, [open, focusTrigger])

  useEffect(() => {
    if (!open || !activeModelId) return
    if (catalog) {
      catalog.syncEndpoint(endpointKey)
      void catalog.ensureLoaded(endpointKey)
      return
    }
    if (!readModels || localCatalogModels) return
    let alive = true
    void readModels().then(result => { if (alive) setLocalCatalogModels(result.models) }).catch(() => {})
    return () => { alive = false }
  }, [open, catalog, endpointKey, readModels, activeModelId, localCatalogModels])

  useEffect(() => {
    if (!open) return
    const panel = panelRef.current
    if (!panel) return
    const first = panel.querySelector<HTMLElement>(focusableSelector)
    ;(first ?? panel).focus()
  }, [open])

  // Returning from the account list swaps the panel's contents; focusing before
  // that commit lands on an option that is about to unmount, so move focus once
  // the reading view is actually on screen.
  useEffect(() => {
    if (!open || accountsView) return
    focusPanel()
  }, [open, accountsView, focusPanel])

  useEffect(() => {
    if (!open || !accountsView) return
    const panel = panelRef.current
    if (!panel) return
    const options = Array.from(panel.querySelectorAll<HTMLElement>('[role="option"]'))
    const index = Math.max(0, Math.min(selectedIndex, options.length - 1))
    setRovingIndex(index)
    ;(options[index] ?? panel).focus()
  }, [open, accountsView, selectedIndex])

  useEffect(() => {
    if (!open) { setPanelShiftX(0); return }
    const clamp = (): void => {
      const panel = panelRef.current
      if (!panel || typeof window === 'undefined') return
      // Measure the untransformed box: measuring the already-shifted panel made
      // each resize step chase its own offset and bounce the popover.
      const applied = panel.style.transform
      if (applied) panel.style.transform = 'none'
      const rect = panel.getBoundingClientRect()
      if (applied) panel.style.transform = applied
      if (rect.width === 0) return
      const margin = 12
      let shift = 0
      if (rect.left < margin) shift = margin - rect.left
      else if (rect.right > window.innerWidth - margin) shift = (window.innerWidth - margin) - rect.right
      setPanelShiftX(previous => (Math.abs(previous - shift) < 1 ? previous : Math.round(shift)))
    }
    clamp()
    window.addEventListener('resize', clamp)
    return () => { window.removeEventListener('resize', clamp) }
  }, [open, accountsView])

  useEffect(() => {
    if (!open || !accountsView || !readAccountUsage) return
    let alive = true
    for (const account of accounts) {
      const ref = account.apiKeyEnv
      if (ref === activeRef && usage) {
        setAccountQuotas(previous => (previous[ref] === usage ? previous : { ...previous, [ref]: usage }))
        continue
      }
      void readAccountUsage(ref).then(
        result => { if (alive) setAccountQuotas(previous => ({ ...previous, [ref]: result })) },
        () => { if (alive) setAccountQuotas(previous => ({ ...previous, [ref]: 'failed' })) },
      )
    }
    return () => { alive = false }
  }, [open, accountsView, readAccountUsage, accounts, activeRef, usage])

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

  return <span className={css.root} ref={root} style={themeStyle(tokens)}>
    <button type="button" ref={triggerRef}
      className={[css.trigger, !pillBorder ? css.plain : undefined].filter(Boolean).join(' ')}
      data-pill-style={pillStyle} data-pill-border={String(pillBorder)}
      aria-expanded={open} aria-controls={panelId} aria-haspopup="dialog"
      data-fallback={notice ? '' : undefined} data-stale={failure || stale ? '' : undefined}
      aria-label={`${t('usageTitle')}: ${label}`} title={label}
      onClick={() => {
        if (open) { setOpen(false); focusTrigger() } else { setView('usage'); setOpen(true) }
      }}>
      {usage ? <UsageTriggerContent style={pillStyle} rolling={usage.rolling} weekly={usage.weekly} monthly={usage.monthly}
        rollingShort={t('usageRollingShort')} weekShort={t('usageWeekShort')} monthShort={t('usageMonthShort')}
        accountName={accounts.length > 0 ? accountName : undefined}
        stale={Boolean(failure || stale)} staleLabel={t('usageStaleShort')}
        fallback={Boolean(notice)} fallbackLabel={t('usageFallbackShort')} />
        : unavailableSegments}
    </button>
    {open && <div className={css.panel} id={panelId} ref={panelRef} role="dialog"
      style={panelShiftX !== 0 ? { transform: `translateX(${panelShiftX}px)` } : undefined}
      aria-label={t('usageTitle')} aria-busy={refreshing} tabIndex={-1}>
      <div className={css.material} aria-hidden="true" />
      <div className={css.body}>
        {accountsView ? <>
          <div className={css.panelHead}>
            <button type="button" className={css.back} aria-label={t('accountSwitchBack')}
              onClick={() => { setView('usage') }}>
              <ChevronLeft />
            </button>
            <strong>{t('accountSwitchTitle')}</strong>
          </div>
          <div className={css.list} role="listbox" aria-label={t('accountSwitchTitle')} aria-orientation="vertical"
            onKeyDown={event => {
              if (event.key === 'Escape') { event.stopPropagation(); setView('usage'); return }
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
              const preview = accountQuotas[account.apiKeyEnv]
              const rowUsage = preview && preview !== 'failed' ? preview : undefined
              const rowTone = rowUsage
                ? (windowTone(rowUsage.rolling) === 'limited' || windowTone(rowUsage.weekly) === 'limited' || windowTone(rowUsage.monthly) === 'limited'
                  ? 'limited'
                  : windowTone(rowUsage.rolling) === 'high' || windowTone(rowUsage.weekly) === 'high' || windowTone(rowUsage.monthly) === 'high'
                    ? 'high' : 'normal')
                : undefined
              return <Fragment key={account.id}>
                {index ? <div className={css.divider} /> : null}
                <button type="button" role="option" aria-selected={account.apiKeyEnv === activeRef}
                  data-selected={account.apiKeyEnv === activeRef ? '' : undefined}
                  className={css.option} disabled={switching}
                  tabIndex={index === roving ? 0 : -1}
                  onFocus={() => { setRovingIndex(index) }}
                  onClick={() => { switchTo(account.apiKeyEnv) }}>
                  <span className={css.optionName}>{account.name || t('accountDefault')}</span>
                  {rowUsage ? <span className={css.optionQuota} data-level={rowTone}>
                    {t('usageRollingShort')} {rowUsage.rolling.percent}% · {t('usageWeekShort')} {rowUsage.weekly.percent}%
                  </span> : preview === 'failed' ? <span className={css.optionQuotaFailed}>{t('usageUnavailable')}</span> : null}
                  {account.apiKeyEnv === activeRef ? <Tick /> : null}
                </button>
              </Fragment>
            })}
          </div>
          {switchFailed ? <p className={css.warning} role="alert">{t('accountSwitchFailed')}</p> : null}
          <p className={css.hint}>{t('accountSwitchHint')}</p>
        </> : <>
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
          {usage ? <div className={css.windows}>
            {(['rolling', 'weekly', 'monthly'] as const).map(key => <div className={css.win} key={key}>
              <div className={css.meta}>
                <span className={css.winLabel}>{t(`usage_${key}`)}</span>
                <span className={css.winReset} title={`${t('usageResets')} ${panelDateTime(usage[key].resetsAt, getLocale?.())}`}>{resetCountdown(usage[key].resetsAt, t)}</span>
                <strong className={css.winPercent}>{usage[key].percent}%</strong>
              </div>
              <progress className={[usageLevel(usage[key]), key === 'rolling' ? css.progressRolling : key === 'weekly' ? css.progressWeekly : css.progressMonthly].filter(Boolean).join(' ')}
                aria-label={t(`usage_${key}`)} max={100} value={Math.min(100, usage[key].percent)} />
              {usage[key].status === 'rate-limited' && <div className={css.limitedText}>{t('usageLimited')}</div>}
            </div>)}
          </div> : failure ? null : <p className={css.hint}>{t('usageLoading')}</p>}
          {usage && catalogModels && activeModelId ? (() => {
            const activeEntry = catalogModels.find(entry => entry.id === activeModelId && (entry.source ?? 'go') === 'go')
            if (!activeEntry) return null
            const estimate = estimateModelQuota({ model: activeEntry, plan: goPlan, usage, nowMs: Date.now() })
            if (estimate?.kind !== 'go' || estimate.remainingRequests === undefined) return null
            const locale = getLocale?.()
            const callText = estimate.limited
              ? t('quotaPillModelLimited')
              : formatTranslated(t, 'quotaPillRemainingCalls', {
                count: formatTokenCount(estimate.remainingRequests, locale),
              })
            return <div className={css.modelSection}>
              <div className={css.modelEstimateRow} data-active="">
                <span className={css.modelEstimateName} title={activeEntry.name ?? activeEntry.id}>
                  {activeEntry.name ?? activeEntry.id}
                </span>
                {estimate.isPeak
                  ? <span className={css.modelEstimatePeak}
                    title={formatTranslated(t, 'quotaPillPeakTitle', { factor: estimate.peakFactor ?? estimate.multiplier })}>
                    {t('quotaPillPeakBadge')}
                  </span>
                  : estimate.peakFactor !== undefined
                    ? <span className={css.modelEstimateOffPeak} title={t('quotaPillOffPeakTitle')}>
                      {t('quotaPillOffPeakBadge')}
                    </span>
                    : null}
                <strong className={css.modelEstimateVal}>{callText}</strong>
              </div>
              {estimate.bottleneck ? <div className={css.modelBottleneck}>
                {t(`quotaBottleneck_${estimate.bottleneck}`)}
              </div> : null}
            </div>
          })() : null}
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
    </div>}
  </span>
}
