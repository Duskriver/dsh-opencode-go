import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { RefObject } from 'react'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import {
  enabledAccounts, type AccountPoolStatus,
  previewRefOf,
  DEFAULT_OPENCODE_GO_THEME,
  DEFAULT_SHOW_SIDEBAR_QUOTA,
  type GoAccount,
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
  useSettingsSnapshot,
  type QuotaSurfaceSharedProps,
  type SidebarCredentialReader,
} from './usage-shared.tsx'
import { SidebarSetup, SidebarQuotaCard, type SidebarVariant } from './SidebarQuotaCard.tsx'

export type SidebarQuotaProps = QuotaSurfaceSharedProps & {
  readPool?: () => Promise<AccountPoolStatus>
  wide: boolean
  activeConversation?: SnapshotStore<{ id: string; account?: GoSessionAccount } | undefined>
  surface?: 'docked' | 'overlay'
}

type SidebarQuotaOverlayProps = Omit<SidebarQuotaProps, 'wide' | 'surface'>

const noConversation = () => undefined
const noSubscription = () => () => {}

type SidebarCredentialState =
  | { status: 'idle' | 'loading' | 'unconfigured' | 'failed' }
  | { status: 'ready'; configured: readonly string[] }

const credentialRefreshTimeoutMs = 15_000
const credentialTimedOut = Symbol('sidebar-credential-timeout')

function candidateRefsOf(accounts: readonly GoAccount[]): string[] {
  return [...new Set(accounts.map(account => account.apiKeyEnv))]
}

function useSidebarCredentials(
  active: boolean,
  accounts: readonly GoAccount[],
  credentialRevision: number,
  describe: SidebarCredentialReader | undefined,
  retryToken: number,
): SidebarCredentialState {
  const refsKey = candidateRefsOf(accounts).sort().join('\n')
  const [state, setState] = useState<SidebarCredentialState>({ status: 'idle' })
  const generation = useRef(0)
  useEffect(() => {
    const generationId = ++generation.current
    const refs = refsKey.length === 0 ? [] : refsKey.split('\n')
    if (!active) {
      setState({ status: 'idle' })
      return
    }
    if (refs.length === 0) {
      setState({ status: 'unconfigured' })
      return
    }
    if (describe === undefined) {
      setState({ status: 'ready', configured: refs })
      return
    }
    setState({ status: 'loading' })
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => { reject(credentialTimedOut) }, credentialRefreshTimeoutMs)
    })
    Promise.race([describe(refs), timeout]).then(
      value => {
        if (generation.current !== generationId) return
        const configured = refs.filter(ref => value[ref]?.configured === true)
        setState(configured.length > 0 ? { status: 'ready', configured } : { status: 'unconfigured' })
      },
      () => {
        if (generation.current === generationId) setState({ status: 'failed' })
      },
    ).finally(() => { if (timer !== undefined) clearTimeout(timer) })
    return () => {
      if (generation.current === generationId) generation.current++
      if (timer !== undefined) clearTimeout(timer)
    }
  }, [active, refsKey, credentialRevision, describe, retryToken])
  return state
}

function usePlacementFocusHandoff(
  focusToken: number,
  active: boolean,
  targetRef: RefObject<HTMLElement | null>,
): void {
  const lastToken = useRef(focusToken)
  useLayoutEffect(() => {
    if (focusToken === lastToken.current) return
    lastToken.current = focusToken
    if (!active) return
    const target = targetRef.current
    if (target === null) return
    const timer = setTimeout(() => {
      if (target.isConnected) target.focus()
    }, 0)
    return () => { clearTimeout(timer) }
  }, [focusToken, active, targetRef])
}

function SidebarQuotaBoard({
  settings, usageStore, openUsagePage, sessionId, sessionAccount,
  describeCredentials, openSettings, placement, variant, surface, ...props
}: QuotaSurfaceSharedProps & Pick<SidebarQuotaProps, 'readPool'> & {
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

  const appearanceTheme = config.value?.appearanceTheme ?? DEFAULT_OPENCODE_GO_THEME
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

  const accounts = enabledAccounts(config.value ?? {})
  const defaultRef = previewRefOf(config.value ?? {})
  const credentialState = useSidebarCredentials(
    visible, accounts, credentialRevision, describeCredentials, credentialRetry,
  )
  const configured = credentialState.status === 'ready'
    ? new Set(credentialState.configured) : undefined
  const displayAccounts = configured === undefined ? accounts : accounts.filter(account => configured.has(account.apiKeyEnv))
  const sessionCallingRef = sessionAccount && accounts.some(account => account.apiKeyEnv === sessionAccount.ref)
    ? sessionAccount.ref : defaultRef
  const callingRef = configured === undefined ? sessionCallingRef
    : displayAccounts.some(account => account.apiKeyEnv === sessionCallingRef) ? sessionCallingRef
      : displayAccounts.some(account => account.apiKeyEnv === defaultRef) ? defaultRef
        : displayAccounts[0]?.apiKeyEnv ?? sessionCallingRef
  const viewContext = JSON.stringify([sessionId, callingRef, config.value?.baseURL, config.value?.proxyURL])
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
  const focusTarget = surface === 'docked' && variant === 'sidebar-icon' ? iconRef : toggleRef
  usePlacementFocusHandoff(placementSnapshot?.focusToken ?? 0, focusActive, focusTarget)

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
  const setupState = !accounts.length && config.value?.accounts?.length ? 'paused' : credentialState.status === 'failed' ? 'failed'
    : credentialState.status === 'unconfigured' ? 'unconfigured' : 'loading'

  const renderBoard = (chrome?: SidebarPlacementChrome) => credentialState.status === 'ready' && displayAccounts.length > 0 ? <>
    <SidebarQuotaCard
      key={JSON.stringify([sessionId, config.value?.baseURL, config.value?.proxyURL, credentialRevision, displayAccounts.map(a => [a.id, a.apiKeyEnv])])}
      usageStore={usageStore}
      readAnalytics={props.readAnalytics}
      t={props.t}
      getLocale={props.getLocale}
      readPool={props.readPool}
      accounts={displayAccounts}
      activeRef={activeRef}
      callingRef={callingRef}
      analyticsOpen={analyticsOpen}
      onAnalyticsOpenChange={openAnalytics}
      onViewAccount={variant === 'sidebar' && displayAccounts.length > 1
        ? account => { setView(account && account.apiKeyEnv !== callingRef ? { id: account.id, context: viewContext } : undefined) }
        : undefined}
      variant={variant}
      appearanceTheme={appearanceTheme}
      placementChrome={chrome}
      iconRef={iconRef}
      rootRef={rootRef} />
    {props.readAnalytics ? <AnalyticsDialog open={analyticsOpen} onClose={() => { setAnalyticsOpen(false) }}
      analyticsReady={props.analyticsReady}
      readAnalytics={props.readAnalytics} usageStore={usageStore}
      accounts={displayAccounts} activeRef={activeRef}
      contextKey={JSON.stringify([credentialRevision, config.value?.baseURL, config.value?.proxyURL])}
      theme={appearanceTheme} t={props.t} getLocale={props.getLocale} /> : null}
  </> : <SidebarSetup state={setupState} variant={variant} t={props.t} appearanceTheme={appearanceTheme}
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
    appearanceTheme={appearanceTheme}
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
