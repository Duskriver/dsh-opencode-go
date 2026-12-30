import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { RefObject } from 'react'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import {
  accountModeOf, visibleAccounts, enabledAccounts, isConsoleGatewayURL, type AccountPoolStatus,
  previewRefOf,
  DEFAULT_SHOW_SIDEBAR_QUOTA,
  resolveSidebarQuotaStyle,
  type GoSessionAccount,
} from '../../shared/contracts.ts'
import { AnalyticsDialog } from './AnalyticsDialog.tsx'
import { HostSchemeProvider } from '../theme/host-scheme.ts'
import {
  fitsFloatingChrome,
  isSidebarQuotaFloating,
  SIDEBAR_QUOTA_VIEWPORT_MARGIN,
  sidebarQuotaTopMargin,
  sidebarQuotaViewport,
} from './sidebar-quota-placement.ts'
import { SidebarFloatingFrame, type SidebarPlacementChrome } from './SidebarFloatingFrame.tsx'
import {
  useUsageRevision,
  useSidebarCredentials,
  useSettingsSnapshot,
  type QuotaSurfaceSharedProps,
} from './usage-shared.tsx'
import { SidebarSetup, SidebarQuotaCard, type SidebarVariant } from './SidebarQuotaCard.tsx'

export type SidebarQuotaProps = QuotaSurfaceSharedProps & {
  readPool?: () => Promise<AccountPoolStatus>
  openConsole?: () => boolean
  wide: boolean
  activeConversation?: SnapshotStore<{ id: string; account?: GoSessionAccount } | undefined>
  surface?: 'docked' | 'overlay'
}

type SidebarQuotaOverlayProps = Omit<SidebarQuotaProps, 'wide' | 'surface'>

const noConversation = () => undefined
const noSubscription = () => () => {}

function usePlacementFocusHandoff(
  focusToken: number,
  active: boolean,
  ready: boolean,
  targetRef: RefObject<HTMLElement | null>,
): void {
  const lastToken = useRef(focusToken)
  const deferred = useRef(false)
  useLayoutEffect(() => {
    if (focusToken === lastToken.current && !deferred.current) return
    if (!active) {
      lastToken.current = focusToken
      deferred.current = false
      return
    }
    if (!ready) {
      lastToken.current = focusToken
      deferred.current = true
      return
    }
    const wasDeferred = deferred.current
    lastToken.current = focusToken
    deferred.current = false
    const target = targetRef.current
    if (target === null) return
    if (wasDeferred) {
      if (target.isConnected) target.focus()
      return
    }
    const timer = setTimeout(() => {
      if (targetRef.current?.isConnected) targetRef.current.focus()
    }, 0)
    return () => { clearTimeout(timer) }
  }, [focusToken, active, ready, targetRef])
}

function SidebarQuotaBoard({
  settings, usageStore, openUsagePage, sessionId, sessionAccount,
  describeCredentials, openSettings, placement, variant, surface, ...props
}: QuotaSurfaceSharedProps & Pick<SidebarQuotaProps, 'readPool' | 'openConsole'> & {
  variant: SidebarVariant
  surface: 'docked' | 'overlay'
}) {
  const config = useSettingsSnapshot(settings)
  const credentialRevision = useUsageRevision(usageStore)
  const readPlacement = useCallback(() => placement?.getSnapshot(), [placement])
  const subscribePlacement = useCallback((listener: () => void) => placement?.subscribe(listener) ?? noSubscription(), [placement])
  const placementSnapshot = useSyncExternalStore(subscribePlacement, readPlacement, readPlacement)

  const [analyticsOpen, setAnalyticsOpen] = useState(false)
  const [view, setView] = useState<{ id: string; context: string }>()
  const [credentialRetry, setCredentialRetry] = useState(0)
  const [navigationFailed, setNavigationFailed] = useState(false)
  const [settingsPending, setSettingsPending] = useState(false)
  const [localCollapsed, setLocalCollapsed] = useState(false)

  const rootRef = useRef<HTMLSpanElement>(null)
  const toggleRef = useRef<HTMLButtonElement>(null)
  const collapseRef = useRef<HTMLButtonElement>(null)
  const iconRef = useRef<HTMLButtonElement>(null)

  const visible = config.status === 'ready' && config.value?.enabled !== false
    && (config.value?.showSidebarQuota ?? DEFAULT_SHOW_SIDEBAR_QUOTA)
  const overlayFloating = placementSnapshot !== undefined && isSidebarQuotaFloating(placementSnapshot)
  const viewport = sidebarQuotaViewport()
  const frameTop = surface === 'overlay' ? sidebarQuotaTopMargin() : SIDEBAR_QUOTA_VIEWPORT_MARGIN
  const hasFloatingRoom = surface !== 'overlay' || fitsFloatingChrome(viewport, frameTop)

  useLayoutEffect(() => {
    if (surface === 'overlay' && overlayFloating && !hasFloatingRoom) placement?.setMode('docked')
  }, [surface, overlayFloating, hasFloatingRoom, placement])

  const shouldRender = surface === 'overlay'
    ? hasFloatingRoom && (placement === undefined || overlayFloating)
    : !(placement !== undefined && overlayFloating)
  const renderable = visible && shouldRender

  const cfg = config.value ?? {}
  const balanceGateway = isConsoleGatewayURL(cfg.baseURL)
  const single = accountModeOf(cfg) === 'single'
  const defaultRef = previewRefOf(cfg)
  const accounts = single && defaultRef ? visibleAccounts(cfg) : enabledAccounts(cfg)
  const credentialState = useSidebarCredentials(
    renderable, accounts, credentialRevision, describeCredentials, credentialRetry,
  )
  const configured = credentialState.status === 'ready'
    ? new Set(credentialState.configured) : undefined
  const displayAccounts = configured === undefined ? accounts
    : single && !configured.has(defaultRef) ? []
      : accounts.filter(account => configured.has(account.apiKeyEnv))
  const sessionCallingRef = !single && sessionAccount && accounts.some(account => account.apiKeyEnv === sessionAccount.ref)
    ? sessionAccount.ref : defaultRef
  const callingRef = single || configured === undefined ? sessionCallingRef
    : displayAccounts.some(account => account.apiKeyEnv === sessionCallingRef) ? sessionCallingRef
      : displayAccounts.some(account => account.apiKeyEnv === defaultRef) ? defaultRef
        : displayAccounts[0]?.apiKeyEnv ?? sessionCallingRef
  const modules = config.value?.sidebarQuotaModules
  const viewContext = JSON.stringify([modules?.length && !modules.includes('account'), sessionId, callingRef, config.value?.baseURL, config.value?.proxyURL])
  const viewedAccount = variant === 'sidebar' && view?.context === viewContext
    ? displayAccounts.find(account => account.id === view.id) : undefined
  const activeRef = viewedAccount?.apiKeyEnv ?? callingRef
  const viewedAvailable = view !== undefined && view.context === viewContext
    && displayAccounts.some(account => account.id === view.id)

  useEffect(() => {
    if (view !== undefined && !viewedAvailable) setView(undefined)
  }, [view, viewedAvailable])
  useEffect(() => { setNavigationFailed(false) }, [openSettings])

  const openAnalytics = useCallback((next: boolean): void => {
    if (next && openUsagePage?.(activeRef) === true) return
    setAnalyticsOpen(next)
  }, [activeRef, openUsagePage])

  const collapsed = placement !== undefined ? placementSnapshot?.collapsed === true : localCollapsed
  const setCollapsedState = useCallback((next: boolean): void => {
    if (placement !== undefined) placement.setCollapsed(next)
    else setLocalCollapsed(next)
  }, [placement])

  const openSettingsPage = useCallback(async (): Promise<void> => {
    const fail = (): void => {
      setNavigationFailed(true)
      if (surface === 'overlay' && collapsed) setCollapsedState(false)
    }
    if (openSettings === undefined) { fail(); return }
    setSettingsPending(true)
    try {
      const opened = (await openSettings()) === true
      if (opened) setNavigationFailed(false)
      else fail()
    } catch {
      fail()
    } finally {
      setSettingsPending(false)
    }
  }, [collapsed, openSettings, setCollapsedState, surface])
  const retryCredentials = useCallback((): void => { setCredentialRetry(value => value + 1) }, [])

  const focusActive = surface === 'overlay' ? overlayFloating : !overlayFloating
  const focusReady = credentialState.status !== 'loading'
  const focusTarget = surface === 'docked' && variant === 'sidebar-icon' ? iconRef : toggleRef
  usePlacementFocusHandoff(placementSnapshot?.focusToken ?? 0, focusActive, focusReady, focusTarget)

  const toggleCollapsed = useCallback((): void => {
    const restoreFocus = document.activeElement === collapseRef.current
    setCollapsedState(!collapsed)
    if (restoreFocus) {
      setTimeout(() => {
        if (collapseRef.current?.isConnected) collapseRef.current.focus()
      }, 0)
    }
  }, [collapsed, setCollapsedState])

  const togglePlacement = (): void => {
    if (placement === undefined) return
    if (overlayFloating) { placement.setMode('docked'); return }
    if (!fitsFloatingChrome(sidebarQuotaViewport(), sidebarQuotaTopMargin())) return
    const rect = rootRef.current?.getBoundingClientRect()
    placement.setMode('floating', rect !== undefined ? { x: rect.left, y: rect.top } : undefined)
  }

  const canFloat = placement !== undefined && (surface === 'overlay' || placementSnapshot?.overlayReady === true)
  const setupState = !accounts.length && cfg.accounts?.length ? single ? 'unselected' : 'paused'
    : credentialState.status === 'failed' ? 'failed'
    : single && configured && !displayAccounts.length ? 'unconfigured'
    : credentialState.status === 'unconfigured' ? 'unconfigured' : 'loading'

  const renderBoard = (chrome?: SidebarPlacementChrome) => credentialState.status === 'ready' && displayAccounts.length > 0 ? <>
    <SidebarQuotaCard
      key={JSON.stringify([config.value?.baseURL, config.value?.proxyURL, credentialRevision,
        displayAccounts.map(a => [a.id, a.apiKeyEnv])])}
      usageStore={usageStore}
      readAnalytics={props.readAnalytics}
      analyticsReady={props.analyticsReady}
      modules={modules}
      openConsole={() => { if (!props.openConsole?.()) void openSettingsPage() }}
      openSettings={() => { void openSettingsPage() }}
      navigationFailed={navigationFailed}
      quotaStyle={resolveSidebarQuotaStyle(config.value?.sidebarQuotaStyle)}
      t={props.t}
      getLocale={props.getLocale}
      readPool={single ? undefined : props.readPool}
      balanceGateway={balanceGateway}
      accounts={displayAccounts}
      activeRef={activeRef}
      callingRef={callingRef}
      analyticsOpen={analyticsOpen}
      onAnalyticsOpenChange={openAnalytics}
      onViewAccount={variant === 'sidebar' && displayAccounts.length > 1
        ? account => { setView(account && account.apiKeyEnv !== callingRef ? { id: account.id, context: viewContext } : undefined) }
        : undefined}
      variant={variant}
      placementChrome={chrome}
      iconRef={iconRef}
      rootRef={rootRef} />
    {props.readAnalytics ? <AnalyticsDialog open={analyticsOpen} onClose={() => { setAnalyticsOpen(false) }}
      analyticsReady={props.analyticsReady}
      readAnalytics={props.readAnalytics} usageStore={usageStore}
      accounts={displayAccounts} activeRef={activeRef}
      contextKey={JSON.stringify([credentialRevision, config.value?.baseURL, config.value?.proxyURL])}
      t={props.t} getLocale={props.getLocale} /> : null}
  </> : <SidebarSetup state={setupState} variant={variant} t={props.t}
    openSettings={() => { void openSettingsPage() }} retry={retryCredentials}
    navigationFailed={navigationFailed} openPending={settingsPending}
    chrome={chrome} iconRef={iconRef} rootRef={rootRef} />

  if (!renderable) return null

  if (surface === 'docked') {
    const dockedChrome: SidebarPlacementChrome | undefined = variant === 'sidebar'
      ? { floating: false, canFloat, collapsed: false, dragging: false, toggle: togglePlacement, toggleRef }
      : undefined
    return renderBoard(dockedChrome)
  }

  return <SidebarFloatingFrame
    placement={placement}
    placementSnapshot={placementSnapshot}
    contentRef={rootRef}
    collapsed={collapsed}
    onToggleCollapsed={toggleCollapsed}
    t={props.t}>
    {({ dragging, dragHandlers }) => renderBoard({
      floating: true,
      canFloat,
      collapsed,
      dragging,
      toggle: togglePlacement,
      toggleCollapsed,
      toggleRef,
      collapseRef,
      dragHandlers,
    })}
  </SidebarFloatingFrame>
}

export function SidebarQuota({ wide, surface = 'docked', activeConversation, ...props }: SidebarQuotaProps) {
  const active = useSyncExternalStore(activeConversation?.subscribe ?? noSubscription,
    activeConversation?.getSnapshot ?? noConversation, activeConversation?.getSnapshot ?? noConversation)
  return <HostSchemeProvider source={props.hostScheme}>
    <SidebarQuotaBoard {...props} sessionId={active?.id} sessionAccount={active?.account}
      variant={wide ? 'sidebar' : 'sidebar-icon'} surface={surface} />
  </HostSchemeProvider>
}

export function SidebarQuotaOverlay(props: SidebarQuotaOverlayProps) {
  return <SidebarQuota {...props} wide surface="overlay" />
}
