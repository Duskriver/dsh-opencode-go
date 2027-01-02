import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import segCss from '../Segmented.module.css'
import css from './ComposerUsage.module.css'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { enabledAccounts, previewRefOf, DEFAULT_SHOW_COMPOSER_USAGE, type GoSessionAccount, type SessionUsageBranchRow, type SessionUsageReport } from '../../shared/contracts.ts'
import type { WatchSessionUsage } from '../remotes.ts'
import { GoRowIcon } from '../GoMark.tsx'
import { themeStyle } from '../theme/tokens.ts'
import { HostSchemeProvider, useGoThemeTokens } from '../theme/host-scheme.ts'
import { useAccountHistory } from './use-account-history.ts'
import { AnalyticsDialog } from './AnalyticsDialog.tsx'
import { historyMoney } from '../../shared/formatters.ts'
import { useAnalyticsReady } from './analytics-data.ts'
import { ChartIcon, ChevronLeft, ChevronRight, formatTranslated, RefreshIcon, useUsageRevision, useSettingsSnapshot, useSidebarCredentials, type QuotaSurfaceSharedProps, type SidebarCredentialReader } from './usage-shared.tsx'
import { placeFlippablePopover } from '../popover/position.ts'
import { isOutsideElements, observePopoverPosition } from '../popover/lifecycle.ts'
import { fallbackBucket, hasTaskBranches, compactNumber, computeShareSegments, type ShareSegment } from './composer/composer-format.ts'
import { SessionPanel } from './composer/SessionPanel.tsx'
import { TodayPanel } from './composer/TodayPanel.tsx'

export interface ComposerUsageProps extends QuotaSurfaceSharedProps {
  activeConversation?: SnapshotStore<{ id: string; account?: GoSessionAccount } | undefined>
  sessionId: string
  readSessionUsage: (sessionId: string) => Promise<SessionUsageReport>
  watchSessionUsage?: WatchSessionUsage
  describeCredentials?: SidebarCredentialReader
  openSettings?: () => boolean | Promise<boolean>
}

type ComposerTab = 'session' | 'today'

const COMPOSER_PANEL_HEIGHT = 418
const COMPOSER_PANEL_TREE_HEIGHT = 480
const MAX_INSPECT_DEPTH = 12
const SHARE_SEGMENT_CLASS: Record<ShareSegment['key'], string> = {
  main: css.segMain,
  team: css.segTeam,
  subagent: css.segSubagent,
}

const noSubscription = () => () => {}
const noConversation = () => undefined

export function ComposerUsage(props: ComposerUsageProps) {
  return <HostSchemeProvider source={props.hostScheme}><ComposerUsageContent {...props} /></HostSchemeProvider>
}

function ComposerUsageContent({
  settings, sessionId, activeConversation, readSessionUsage, watchSessionUsage, readAnalytics, analyticsReady, ...props
}: ComposerUsageProps) {
  const config = useSettingsSnapshot(settings)
  const panelId = useId()
  const credentialRevision = useUsageRevision(props.usageStore)
  const active = useSyncExternalStore(activeConversation?.subscribe ?? noSubscription,
    activeConversation?.getSnapshot ?? noConversation, activeConversation?.getSnapshot ?? noConversation)
  const sessionAccount = active?.id === sessionId ? active.account : undefined
  const tokens = useGoThemeTokens()
  const locale = props.getLocale?.()
  const enabled = config.status === 'ready' && config.value?.enabled !== false
    && (config.value?.showComposerUsage ?? DEFAULT_SHOW_COMPOSER_USAGE)
  const accounts = enabledAccounts(config.value ?? {})
  const allDisabled = accounts.length === 0 && (config.value?.accounts?.length ?? 0) > 0
  const defaultRef = previewRefOf(config.value ?? {})
  const desiredRef = sessionAccount && accounts.some(account => account.apiKeyEnv === sessionAccount.ref)
    ? sessionAccount.ref : defaultRef
  const [credentialRetry, setCredentialRetry] = useState(0)
  const credentialState = useSidebarCredentials(enabled, accounts, credentialRevision, props.describeCredentials, credentialRetry)
  const configured = credentialState.status === 'ready'
  const callingRef = configured && !credentialState.configured.includes(desiredRef)
    ? credentialState.configured.includes(defaultRef) ? defaultRef : credentialState.configured[0]!
    : desiredRef
  const accountName = accounts.find(account => account.apiKeyEnv === callingRef)?.name || props.t('accountDefault')
  const rootRef = useRef<HTMLSpanElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const reader = useRef(readSessionUsage); reader.current = readSessionUsage
  const [pinned, setPinned] = useState(false)
  const [preview, setPreview] = useState(false)
  const [details, setDetails] = useState(false)
  const open = enabled && configured && (pinned || preview)
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const focusPanelOnPin = useRef(false)
  const cancelHover = () => clearTimeout(hoverTimer.current)
  const restoringFocus = useRef(false)
  const focusTrigger = () => {
    restoringFocus.current = true
    triggerRef.current?.focus({ preventScroll: true })
    restoringFocus.current = false
  }
  const enter = (pointerType: string) => {
    cancelHover()
    if (pointerType === 'mouse' && !open) hoverTimer.current = setTimeout(() => setPreview(true), 200)
  }
  const leave = () => {
    cancelHover()
    hoverTimer.current = setTimeout(() => setPreview(false), 180)
  }
  useEffect(() => {
    if (!enabled || credentialState.status === 'failed' || credentialState.status === 'unconfigured') {
      setPinned(false)
      setPreview(false)
      setDetails(false)
    }
    return () => clearTimeout(hoverTimer.current)
  }, [enabled, credentialState.status])

  const [tab, setTab] = useState<ComposerTab>('session')
  const [report, setReport] = useState<{ id: string; value: SessionUsageReport } | null>(null)
  const [sessionFailure, setSessionFailure] = useState<{ id: string; error: unknown } | null>(null)
  const [sessionLoading, setSessionLoading] = useState(false)
  const [inspectStack, setInspectStack] = useState<{ id: string; label: string }[]>([])
  const [inspectState, setInspectState] = useState<{ id: string; value?: SessionUsageReport; error?: unknown; loading: boolean } | null>(null)
  const [inspectRetry, setInspectRetry] = useState(0)
  const inspectSeq = useRef(0)
  const refreshSession = useRef<() => void>(() => {})
  const [position, setPosition] = useState<{ left: number; top?: number; bottom?: number; width: number; height: number; maxHeight: number }>(
    { left: 12, bottom: 0, width: 340, height: COMPOSER_PANEL_HEIGHT, maxHeight: COMPOSER_PANEL_HEIGHT },
  )
  const identity = JSON.stringify([credentialRevision, config.value?.baseURL, config.value?.proxyURL,
    accounts.find(account => account.apiKeyEnv === callingRef)?.id])
  const analyticsAvailable = useAnalyticsReady(analyticsReady)
  const { report: todayReport, loading: todayLoading, failure: todayError, refresh: refreshToday } =
    useAccountHistory(open && tab === 'today' && analyticsAvailable, callingRef, '7d', readAnalytics, identity)
  const currentReport = report?.id === sessionId ? report.value : null
  const currentFailure = sessionFailure?.id === sessionId ? sessionFailure.error : null
  const rootHasBranches = currentReport !== null && hasTaskBranches(currentReport)
  const targetPanelHeight = rootHasBranches || inspectStack.length > 0 ? COMPOSER_PANEL_TREE_HEIGHT : COMPOSER_PANEL_HEIGHT
  const activeInspect = inspectStack.at(-1)
  const inspectLive = useRef(false)
  inspectLive.current = open && activeInspect !== undefined

  useEffect(() => {
    setInspectStack([])
    setInspectState(null)
    inspectSeq.current++
  }, [sessionId])

  useEffect(() => {
    if (!open) {
      setInspectStack([])
      setInspectState(null)
      inspectSeq.current++
    }
  }, [open])

  useEffect(() => {
    if (!open || !activeInspect) return
    const targetId = activeInspect.id
    const seq = ++inspectSeq.current
    setInspectState(prev => prev?.id === targetId ? { ...prev, loading: true, error: undefined } : { id: targetId, loading: true })
    void reader.current(targetId).then(value => {
      if (inspectSeq.current !== seq) return
      if (value.sessionId !== targetId) throw new Error('Session identity mismatch')
      setInspectState({ id: targetId, value, loading: false })
    }).catch((error: unknown) => {
      if (inspectSeq.current !== seq) return
      setInspectState({ id: targetId, error, loading: false })
    })
  }, [open, activeInspect, inspectRetry])

  useEffect(() => {
    if (!enabled || !configured) return
    let alive = true
    let busy = false
    let pending = false
    let connected = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let stop: (() => void) | undefined
    const schedule = (delay: number) => {
      clearTimeout(timer)
      timer = setTimeout(load, delay)
    }
    const load = () => {
      clearTimeout(timer)
      timer = undefined
      if (!alive || document.visibilityState === 'hidden') return
      if (busy) { pending = true; return }
      pending = false
      busy = true
      setSessionLoading(true)
      void reader.current(sessionId).then(value => {
        if (!alive) return
        if (value.sessionId !== sessionId) throw new Error('Session identity mismatch')
        setReport({ id: sessionId, value })
        setSessionFailure(null)
        if (inspectLive.current) setInspectRetry(n => n + 1)
      }).catch((error: unknown) => {
        if (!alive) return
        setSessionFailure({ id: sessionId, error })
        if (document.visibilityState !== 'hidden') schedule(60_000)
      }).finally(() => {
        busy = false
        if (!alive) return
        setSessionLoading(false)
        if (document.visibilityState === 'hidden') return
        if (pending) schedule(250)
        else if (!connected) schedule(60_000)
      })
    }
    refreshSession.current = load
    const visible = () => {
      stop?.()
      stop = undefined
      clearTimeout(timer)
      connected = pending = false
      if (document.visibilityState === 'hidden') return
      if (!watchSessionUsage) { load(); return }
      // The initial frame doubles as a subscription barrier. Fall back if it never arrives.
      schedule(3000)
      stop = watchSessionUsage(sessionId, () => {
        if (!connected) {
          connected = true
          load()
        } else if (!pending) {
          pending = true
          if (!busy) schedule(250)
        }
      }, () => {
        if (connected && !pending && !busy) schedule(60_000)
        connected = false
      })
    }
    visible()
    document.addEventListener('visibilitychange', visible)
    return () => {
      alive = false
      stop?.()
      refreshSession.current = () => {}
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [configured, enabled, sessionId, watchSessionUsage, config.value?.baseURL, config.value?.proxyURL])

  const close = (restoreFocus = false): void => {
    cancelHover()
    focusPanelOnPin.current = false
    setPinned(false)
    setPreview(false)
    if (restoreFocus) focusTrigger()
  }

  useLayoutEffect(() => {
    if (!open) return
    const root = rootRef.current
    const place = (): void => {
      const trigger = triggerRef.current
      if (trigger === null || typeof window === 'undefined') return
      // The panel lives in document.body, outside the dock's container query.
      if (root && getComputedStyle(root).display === 'none') {
        close()
        return
      }
      const placed = placeFlippablePopover({
        anchor: trigger.getBoundingClientRect(),
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        preferredSide: 'above',
        align: 'center',
        fallbackWidth: 340,
        fallbackMinSpace: 240,
        maxHeightCap: 560,
        gap: 9,
        margin: 12,
      })
      const height = Math.min(targetPanelHeight, placed.maxHeight)
      setPosition({ left: placed.left, ...('top' in placed ? { top: placed.top } : { bottom: placed.bottom }), width: placed.width, height, maxHeight: placed.maxHeight })
    }
    return observePopoverPosition(place, {
      targets: [rootRef],
      ignoreScrollInside: () => panelRef.current,
    })
  }, [open, targetPanelHeight])

  useEffect(() => {
    if (!open) return
    if (pinned && focusPanelOnPin.current) {
      focusPanelOnPin.current = false
      if (!panelRef.current?.contains(document.activeElement)) {
        panelRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus({ preventScroll: true })
      }
    }
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      close(pinned)
    }
    const outside = (event: Event) => {
      if (isOutsideElements(event, [rootRef.current, panelRef.current])) close(false)
    }
    document.addEventListener('keydown', key)
    document.addEventListener('pointerdown', outside)
    return () => {
      document.removeEventListener('keydown', key)
      document.removeEventListener('pointerdown', outside)
    }
  }, [open, pinned])

  if (!enabled) return null

  if (!configured) {
    const isLoading = credentialState.status === 'loading'
    const label = isLoading ? props.t('sidebarCredentialChecking')
      : credentialState.status === 'failed' ? props.t('sidebarCredentialRetry')
        : allDisabled ? props.t('poolPaused')
          : props.t('composerUsageUnconfigured')
    return <span className={css.root} ref={rootRef} style={themeStyle(tokens)}>
      <button type="button" className={css.trigger} aria-label={label} title={label}
        aria-busy={isLoading ? true : undefined}
        disabled={isLoading}
        onClick={() => {
          if (isLoading) return
          if (credentialState.status === 'failed') setCredentialRetry(value => value + 1)
          else void props.openSettings?.()
        }}>
        <GoRowIcon size={15} className={css.logo} />
        <span className={css.label}>{label}</span>
      </button>
    </span>
  }

  const openDetails = (): void => {
    close(true)
    if (props.openUsagePage?.(callingRef) !== true && readAnalytics) setDetails(true)
  }

  const drillBlockedTitle = (branch: SessionUsageBranchRow): string | undefined => {
    if (branch.sessionId === sessionId || inspectStack.some(item => item.id === branch.sessionId)) {
      return props.t('composerUsageAlreadyViewing')
    }
    if (inspectStack.length >= MAX_INSPECT_DEPTH) {
      return formatTranslated(props.t, 'composerUsageMaxDepth', { max: MAX_INSPECT_DEPTH })
    }
    return undefined
  }

  const drillInto = (branch: SessionUsageBranchRow): void => {
    if (branch.status === 'external' || branch.status === 'missing') return
    if (drillBlockedTitle(branch) !== undefined) return
    cancelHover()
    focusPanelOnPin.current = false
    setPinned(true)
    setInspectStack(prev => {
      if (prev.length >= MAX_INSPECT_DEPTH || branch.sessionId === sessionId || prev.some(item => item.id === branch.sessionId)) return prev
      return [...prev, { id: branch.sessionId, label: branch.name || branch.label || branch.sessionId }]
    })
  }

  const shownReport = activeInspect
    ? (inspectState?.id === activeInspect.id ? inspectState.value ?? null : null)
    : currentReport
  const shownFailure = activeInspect
    ? (inspectState?.id === activeInspect.id ? inspectState.error ?? null : null)
    : currentFailure
  const shownLoading = activeInspect
    ? (inspectState?.id === activeInspect.id ? inspectState.loading : true)
    : sessionLoading

  const triggerBucket = currentReport ? (currentReport.task?.total ?? fallbackBucket(currentReport)) : null
  const triggerLabel = props.t(rootHasBranches ? 'composerUsageTaskLabel' : 'composerUsageLabel')
  const triggerIncomplete = triggerBucket !== null && !triggerBucket.costComplete
  const triggerSegments = rootHasBranches && currentReport
    ? computeShareSegments(currentReport, props.t).segments.filter(seg => seg.weight > 0)
    : []

  const refreshing = tab === 'today' ? todayLoading : shownLoading
  const panel = open && typeof document !== 'undefined' ? createPortal(
    <div ref={panelRef} onPointerEnter={cancelHover} onPointerLeave={leave}
      onPointerDown={() => { cancelHover(); focusPanelOnPin.current = false; setPinned(true) }} id={panelId} className={css.panel} role="dialog" aria-label={props.t('composerUsageTitle')}
      tabIndex={-1} style={{ ...themeStyle(tokens), ...position }}>
      <div className={css.panelHead}>
        <span className={css.panelBrand}><GoRowIcon size={17} className={css.logo} /><strong>{props.t('composerUsageTitle')}</strong></span>
        <span className={css.panelHeadRight}>
          <span className={css.accountChip} title={accountName}>{accountName}</span>
          <button type="button" className={css.iconButton}
            aria-label={props.t(refreshing ? 'usageRefreshing' : 'composerUsageRefresh')}
            title={props.t(refreshing ? 'usageRefreshing' : 'composerUsageRefresh')}
            disabled={refreshing}
            onClick={() => {
              if (tab === 'today') refreshToday()
              else if (activeInspect) setInspectRetry(value => value + 1)
              else refreshSession.current()
            }}>
            <RefreshIcon className={css.refreshIcon} />
          </button>
        </span>
      </div>
      <div className={`${segCss.track} ${css.tabs}`} role="tablist" aria-label={props.t('composerUsageTitle')}
        onKeyDown={event => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
          event.preventDefault()
          const next = event.key === 'ArrowLeft' || event.key === 'Home' ? 'session' : 'today'
          setTab(next)
          const button = panelRef.current?.querySelector<HTMLButtonElement>(`[role="tab"][data-tab="${next}"]`)
          button?.focus()
        }}>
        <button id={`${panelId}-tab-session`} type="button" role="tab" data-tab="session" aria-selected={tab === 'session'}
          tabIndex={tab === 'session' ? 0 : -1} onClick={() => { setTab('session') }}>
          {props.t(rootHasBranches ? 'composerUsageTaskLabel' : 'composerUsageSessionTab')}
        </button>
        <button id={`${panelId}-tab-today`} type="button" role="tab" data-tab="today" aria-selected={tab === 'today'}
          tabIndex={tab === 'today' ? 0 : -1} onClick={() => { setTab('today') }}>
          {props.t('composerUsageTodayTab')} <small>UTC</small>
        </button>
      </div>
      <div className={css.panelBody} role="tabpanel" aria-labelledby={`${panelId}-tab-${tab}`} aria-busy={tab === 'session' ? shownLoading : todayLoading}>
        {tab === 'session'
          ? <>
            {inspectStack.length > 0 ? <nav className={css.breadcrumb} aria-label={props.t('composerUsageBack')}>
              <button type="button" className={css.crumbButton} onClick={() => { setInspectStack([]); setInspectState(null) }}>
                <ChevronLeft className={css.crumbIcon} />
                <span>{props.t('composerUsageBreadcrumbRoot')}</span>
              </button>
              {inspectStack.map((item, index) => {
                const isLast = index === inspectStack.length - 1
                return <span key={item.id} className={css.crumbItem}>
                  <span className={css.crumbSep} aria-hidden="true">›</span>
                  {isLast
                    ? <span className={css.crumbCurrent} title={item.label}>{item.label}</span>
                    : <button type="button" className={css.crumbButton} title={item.label}
                      onClick={() => { setInspectStack(prev => prev.slice(0, index + 1)) }}>{item.label}</button>}
                </span>
              })}
            </nav> : null}
            {shownFailure
              ? <div className={css.error} role="alert">
                <span>{props.t('composerUsageUnavailable')}</span>
                <button type="button" onClick={() => {
                  if (activeInspect) {
                    setInspectRetry(value => value + 1)
                  } else {
                    setReport(null); setSessionFailure(null); refreshSession.current()
                  }
                }}>{props.t('composerUsageRetry')}</button>
              </div>
              : shownReport === null
                ? <div className={css.empty} role="status"><span className={css.spinner} /><p>{props.t('composerUsageLoading')}</p></div>
                : <SessionPanel report={shownReport} onDrill={drillInto} drillBlockedTitle={drillBlockedTitle} t={props.t} locale={locale} />}
          </>
          : <TodayPanel report={todayReport} loading={todayLoading} failure={todayError}
            onRetry={refreshToday}
            t={props.t} locale={locale} />}
      </div>
      <div className={css.panelFoot}>
        {props.openUsagePage || readAnalytics ? <button type="button" className={css.details} onClick={openDetails}>
          <ChartIcon className={css.detailsIcon} /><span>{props.t('composerUsageOpenDetails')}</span><ChevronRight className={css.detailsChevron} />
        </button> : <span />}
        {tab === 'session' ? <small title={props.t('composerUsageNotAdditive')}>{props.t('composerUsageSessionSource')}</small> : null}
      </div>
    </div>, document.body) : null

  return <span className={css.root} ref={rootRef} style={themeStyle(tokens)}>
    <button type="button" ref={triggerRef} className={css.trigger}
      aria-expanded={open} aria-haspopup="dialog" aria-controls={open ? panelId : undefined}
      data-stale={currentFailure ? '' : undefined}
      data-incomplete={triggerIncomplete ? '' : undefined}
      aria-label={`${props.t('composerUsageTitle')}: ${triggerBucket
        ? `${triggerLabel} ${compactNumber(triggerBucket.tokens, locale)} tok`
        : props.t(currentFailure ? 'composerUsageUnavailable' : 'composerUsageLoading')}`}
      onPointerEnter={event => enter(event.pointerType)} onPointerLeave={leave}
      onFocus={event => {
        if (!restoringFocus.current && event.currentTarget.matches(':focus-visible')) setPreview(true)
      }}
      onBlur={event => {
        if (!panelRef.current?.contains(event.relatedTarget)) setPreview(false)
      }}
      onKeyDown={event => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          cancelHover()
          focusPanelOnPin.current = true
          setPinned(true)
        }
      }}
      onClick={() => {
        cancelHover()
        if (pinned) close(true)
        else { focusPanelOnPin.current = true; setPinned(true) }
      }}>
      <GoRowIcon size={15} className={css.logo} />
      <span className={css.label}>{triggerLabel}</span>
      {triggerBucket
        ? <strong className={css.value}>{compactNumber(triggerBucket.tokens, locale)}</strong>
        : <span className={css.value}>{currentFailure ? props.t('composerUsageUnavailable') : '…'}</span>}
      {triggerBucket?.costMicroCents !== undefined
        ? <span className={css.cost} title={props.t(triggerBucket.costComplete ? 'composerUsageEstimateHint' : 'composerUsagePartialCost')}>
          · ≈{historyMoney(String(triggerBucket.costMicroCents), locale)}{triggerBucket.costComplete ? '' : '*'}
        </span> : null}
      {triggerSegments.length > 0 ? <span className={css.miniBar} aria-hidden="true">
        {triggerSegments.map(seg => <i key={seg.key} className={SHARE_SEGMENT_CLASS[seg.key]} style={{ flexGrow: seg.weight }} />)}
      </span> : null}
    </button>
    {panel}
    {details && readAnalytics ? <AnalyticsDialog open onClose={() => { setDetails(false); focusTrigger() }}
      analyticsReady={analyticsReady} readAnalytics={readAnalytics}
      usageStore={props.usageStore} accounts={accounts} activeRef={callingRef} contextKey={identity}
      t={props.t} getLocale={props.getLocale} /> : null}
  </span>
}
