/** Conversation and sidebar quota indicators, account selection and analytics. */
import css from './UsagePill.module.css'
import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { CSSProperties, PointerEvent as ReactPointerEvent, ReactNode, RefObject } from 'react'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ModelDirectoryState } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import {
  parseAccountSwitch,
  accountPlanOf,
  DEFAULT_GO_PLAN,
  GO_PLANS,
  type GoModel,
  type GoModelCatalog,
  type GoPlan,
  type GoUsage,
  type UsageWindow,
  PROVIDER_ID,
  DEFAULT_USAGE_DISPLAY,
  DEFAULT_SHOW_SIDEBAR_QUOTA,
  resolveUsagePillAppearance,
  DEFAULT_OPENCODE_GO_THEME,
  type OpencodeGoTheme,
  type UsagePillStyle,
  accountsOf,
  accountRefOf,
  type GoAccount,
  type GoSessionAccount,
  type GoAccountSwitch,
  type AnalyticsQuery,
  type AnalyticsReport,
  type AnalyticsExport,
} from '../contracts.ts'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { OpencodeGoSettings } from './controller.ts'
import { AnalyticsDialog } from './AnalyticsDialog.tsx'
import type { SharedModelCatalog } from './model-catalog-store.ts'
import { formatDateTime, formatTokenCount, themeStyle, useGoThemeTokens } from './presentation.ts'
import {
  clampSidebarQuotaPosition,
  clampSidebarQuotaSize,
  isSidebarQuotaFloating,
  resizeSidebarQuotaRect,
  sidebarQuotaTopMargin,
  SIDEBAR_QUOTA_DEFAULT_WIDTH,
  SIDEBAR_QUOTA_VIEWPORT_MARGIN,
  type SidebarQuotaCardSize,
  type SidebarQuotaPlacement,
  type SidebarQuotaPoint,
  type SidebarQuotaRect,
  type SidebarQuotaResizeDirection,
} from './sidebar-quota-placement.ts'
import { estimateModelQuota } from '../quota-estimate.ts'

/** Batch credential-state reader shared by both sidebar quota mount points. */
export type SidebarCredentialReader = (
  refs: readonly string[],
) => Promise<Readonly<Record<string, { configured?: boolean } | undefined>>>


export interface UsagePillProps {
  directory: SnapshotStore<ModelDirectoryState>
  settings: ConfigForm<OpencodeGoSettings>
  readUsage: (force?: boolean) => Promise<GoUsage>
  readAccountUsage?: (ref: string, force?: boolean) => Promise<GoUsage>
  readModels?: () => Promise<GoModelCatalog>
  /** Shared client-side model catalog cache; falls back to `readModels` when omitted. */
  catalog?: SharedModelCatalog
  /** Optional so an embedded/test render can omit the dashboard. */
  readAnalytics?: (query: AnalyticsQuery, signal?: AbortSignal) => Promise<AnalyticsReport>
  exportAnalytics?: (query: AnalyticsQuery, signal?: AbortSignal) => Promise<AnalyticsExport>
  t: (key: string, params?: Record<string, unknown>) => string
  getLocale?: () => string
  credentialChanges?: SnapshotStore<number>
  selectAccount?: (ref: string) => Promise<boolean>
  sessionId?: string
  sessionAccount?: GoSessionAccount
  /**
   * Open the console page instead of the in-place dialog. Set by the client
   * registration once the host declares a sidebar panel; omitted hosts (and
   * tests) keep the self-contained dialog. Returns whether navigation happened,
   * so a page withdrawn since the face was built still opens the dialog.
   */
  openUsagePage?: () => boolean
  /** Batch credential-state reader; omitted embedded faces keep their old usage-only behaviour. */
  describeCredentials?: SidebarCredentialReader
  /** Bring the reader to Settings → OpenCode Go; false means navigation was unavailable. */
  openSettings?: () => boolean | Promise<boolean>
  /** Shared local dock/floating state; omitted surfaces stay docked and never float. */
  placement?: SidebarQuotaPlacement
}

/** A root sidebar entry receives its width mode from the host slot owner. */
export type SidebarQuotaProps = Omit<UsagePillProps, 'directory'> & {
  wide: boolean
  activeConversation?: SnapshotStore<{ id: string; account?: GoSessionAccount } | undefined>
  /** Which mount point renders this face: the footer or the root overlay. */
  surface?: 'docked' | 'overlay'
}

/** The standalone overlay mount omits the footer-only width mode. */
export type SidebarQuotaOverlayProps = Omit<SidebarQuotaProps, 'wide' | 'surface'>

type UsageVariant = 'pill' | 'sidebar' | 'sidebar-icon'

const unchanged = () => 0
const noConversation = () => undefined

const noSubscription = () => () => {}

interface UsageFailure {
  message?: string
  retainPrevious: boolean
  source?: string
  lastSwitch?: GoAccountSwitch
}

/** Only the Host's domain failure message is approved for display. */
function usageFailure(error: unknown): UsageFailure {
  if (error && typeof error === 'object' && 'code' in error && error.code === 'opencode-go/usage-unavailable'
    && 'details' in error && error.details && typeof error.details === 'object') {
    const details = error.details as Record<string, unknown>
    let lastSwitch: GoAccountSwitch | undefined
    try { if (details.lastSwitch) lastSwitch = parseAccountSwitch(details.lastSwitch) } catch { /* Ignore malformed notices. */ }
    return {
      ...('message' in error && typeof error.message === 'string' ? { message: error.message } : {}),
      retainPrevious: details.retryable === true && details.retainPrevious === true,
      ...(typeof details.source === 'string' ? { source: details.source } : {}),
      ...(lastSwitch ? { lastSwitch } : {}),
    }
  }
  return { retainPrevious: false }
}

/** A hung readUsage must not hold the refresh latch forever: after this long the
 *  cycle gives up, keeping the last reading but flagging it stale, so the minute
 *  timer and visibility refreshes regain their turn. */
const usageRefreshTimeoutMs = 30_000

const refreshTimedOut = Symbol('usage-refresh-timed-out')

/** Descendants a non-modal popover may hand focus to when it opens. */
const focusableSelector = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

function withRefreshTimeout(read: () => Promise<GoUsage>): Promise<GoUsage> {
  return new Promise<GoUsage>((resolve, reject) => {
    const timeout = setTimeout(() => reject(refreshTimedOut), usageRefreshTimeoutMs)
    read().then(
      value => { clearTimeout(timeout); resolve(value) },
      error => { clearTimeout(timeout); reject(error) },
    )
  })
}

/** Panel timestamps keep the date and minutes: seconds only add noise at this size. */
function panelDateTime(value: string | number, locale?: string): string {
  return formatDateTime(value, locale, {
    year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
  })
}

/** Clamp quota percentage into [0, 100] for SVG arcs and progress elements. */
function clampPercent(value: number): number {
  return Math.min(100, Math.max(0, value))
}

/** Semantic severity tone for rings, fills and bars. */
function windowTone(window: UsageWindow): 'normal' | 'high' | 'limited' {
  if (window.status === 'rate-limited' || window.percent >= 100) return 'limited'
  return window.percent >= 80 ? 'high' : 'normal'
}

/** Bars turn amber near the limit and red once the window is exhausted. */
function usageLevel(window: UsageWindow): string | undefined {
  const tone = windowTone(window)
  return tone === 'limited' ? css.limited : tone === 'high' ? css.high : undefined
}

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

function LimitMark({ window }: { window: UsageWindow }) {
  return window.status === 'rate-limited' ? <span className={css.limitMark} aria-hidden="true">!</span> : null
}

function UsageTriggerContent(props: UsageTriggerContentProps) {
  const { style, rolling, weekly, monthly, rollingShort, weekShort, stale, fallback } = props
  const monthlyAlert = monthly ? windowTone(monthly) !== 'normal' : false
  const warning = Boolean(stale || fallback || monthlyAlert)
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
    <span className={css.pillStatus} data-warning={warning ? '' : undefined} aria-hidden="true" />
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

/** The panel's own glyphs: no host icon set is required, and each one carries its meaning in text. */
function ChevronLeft() {
  return <svg className={css.icon} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><path d="M10 4 6 8l4 4" /></svg>
}

/** Hooked left arrow: leave a viewed backup account and follow the session main again. */
function ReturnIcon() {
  return <svg className={css.icon} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M13 4.5v3A2.5 2.5 0 0 1 10.5 10H4.5" /><path d="m7 6.5-3 3.5 3 3.5" /></svg>
}

function ChevronRight() {
  return <svg className={css.icon} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><path d="M6 4l4 4-4 4" /></svg>
}

function ChevronDown() {
  return <svg className={css.icon} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><path d="M4 6l4 4 4-4" /></svg>
}

function ChartIcon() {
  return <svg className={css.icon} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><path d="M2.5 13.5h11M4.5 11V8M8 11V4M11.5 11V6" /></svg>
}

function Tick() {
  return <svg className={css.tick} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="M3.5 8.5 6.5 11.5 12.5 4.5" /></svg>
}

function RefreshIcon() {
  return <svg className={css.icon} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M13 7.5A5 5 0 1 1 11.2 4" /><path d="M13 3v3.5H9.5" /></svg>
}

function FloatIcon() {
  return <svg className={css.icon} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="2.5" y="2.5" width="7" height="7" rx="1" /><path d="M6.5 13.5h6a1 1 0 0 0 1-1v-6" /></svg>
}

function DockIcon() {
  return <svg className={css.icon} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="2.5" y="2.5" width="11" height="11" rx="1.5" /><path d="M2.5 10.5h11M6 6l2 2 2-2" /></svg>
}

/** Only a visible, enabled input indicator mounts the usage poller. */
export function UsagePill({ directory, ...props }: UsagePillProps) {
  const state = useSyncExternalStore(directory.subscribe, directory.getSnapshot, directory.getSnapshot)
  return <UsageSurface {...props} variant="pill" provider={state.current?.provider} selectedModel={state.current?.model} />
}

export function SidebarQuota({ wide, activeConversation, ...props }: SidebarQuotaProps) {
  const active = useSyncExternalStore(activeConversation?.subscribe ?? noSubscription,
    activeConversation?.getSnapshot ?? noConversation, activeConversation?.getSnapshot ?? noConversation)
  return <UsageSurface {...props} sessionId={active?.id} sessionAccount={active?.account}
    variant={wide ? 'sidebar' : 'sidebar-icon'} surface="docked" />
}

/** The root overlay face: expanded and floating, sharing the footer's state. */
export function SidebarQuotaOverlay({ activeConversation, ...props }: SidebarQuotaOverlayProps) {
  const active = useSyncExternalStore(activeConversation?.subscribe ?? noSubscription,
    activeConversation?.getSnapshot ?? noConversation, activeConversation?.getSnapshot ?? noConversation)
  return <UsageSurface {...props} sessionId={active?.id} sessionAccount={active?.account}
    variant="sidebar" surface="overlay" />
}

type SidebarCredentialState =
  | { status: 'idle' | 'loading' | 'unconfigured' | 'failed' }
  | { status: 'ready'; configured: readonly string[] }

const credentialRefreshTimeoutMs = 15_000
const credentialTimedOut = Symbol('sidebar-credential-timeout')

/** Resolve candidates once per ref set so polling does not restart on re-render. */
function candidateRefsOf(accounts: readonly GoAccount[]): string[] {
  return [...new Set(accounts.map(account => account.apiKeyEnv))]
}

/**
 * Describe every candidate reference as one batch. Missing accounts answer
 * immediately; a failed or timed-out describe is a retryable state, never an
 * unconfigured verdict.
 */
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
    // Embedded/test faces without a credential reader keep the historical
    // usage-only behaviour; the plugin registration always supplies one.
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

interface SidebarPlacementChrome {
  floating: boolean
  canFloat: boolean
  dragging: boolean
  toggle: () => void
  toggleRef: RefObject<HTMLButtonElement>
  dragHandlers: {
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void
    onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void
    onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void
    onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void
    onLostPointerCapture: (event: ReactPointerEvent<HTMLElement>) => void
  }
}

function SidebarPlacementTitle() {
  return <strong className={css.sidebarTitle}>OpenCode Go</strong>
}

/** The floating card's only drag hot zone: a centered three-line grip. */
function SidebarDragGrip({ chrome, t }: { chrome?: SidebarPlacementChrome; t: UsagePillProps['t'] }) {
  if (chrome === undefined || !chrome.floating) return null
  return <span className={css.sidebarDragGrip} role="img"
    aria-label={t('sidebarQuotaDragHandle')} title={t('sidebarQuotaDragHandle')}
    data-dragging={chrome.dragging ? '' : undefined} {...chrome.dragHandlers}>
    <i aria-hidden="true" /><i aria-hidden="true" /><i aria-hidden="true" />
  </span>
}

function SidebarPlacementToggle({ chrome, t }: { chrome?: SidebarPlacementChrome; t: UsagePillProps['t'] }) {
  if (chrome === undefined || !chrome.canFloat) return null
  return <button ref={chrome.toggleRef} type="button" className={css.sidebarFloat}
    aria-label={t(chrome.floating ? 'sidebarQuotaDock' : 'sidebarQuotaFloat')}
    title={t(chrome.floating ? 'sidebarQuotaDock' : 'sidebarQuotaFloat')}
    onClick={chrome.toggle}>
    {chrome.floating ? <DockIcon /> : <FloatIcon />}
  </button>
}

function SidebarSetup({ state, variant, t, appearanceTheme, openSettings, retry, navigationFailed, openPending, chrome, iconRef, rootRef }:
  {
    state: 'loading' | 'unconfigured' | 'failed'
    variant: UsageVariant
    t: UsagePillProps['t']
    appearanceTheme: OpencodeGoTheme
    openSettings?: () => void
    retry: () => void
    navigationFailed: boolean
    openPending: boolean
    chrome?: SidebarPlacementChrome
    iconRef: RefObject<HTMLButtonElement>
    rootRef: RefObject<HTMLSpanElement>
  }) {
  const tokens = useGoThemeTokens(appearanceTheme)
  if (variant === 'sidebar-icon') {
    if (state === 'loading') {
      return <span ref={rootRef} className={css.root} style={themeStyle(tokens)}>
        <span className={[css.sidebarIcon, css.sidebarIconIdle].join(' ')} role="img"
          aria-label={t('sidebarCredentialChecking')} aria-busy="true"><ChartIcon /></span>
      </span>
    }
    const label = state === 'failed' ? t('sidebarCredentialRetry')
      : navigationFailed ? t('settingsNavigationUnavailable') : t('sidebarQuotaConfigure')
    return <span ref={rootRef} className={css.root} style={themeStyle(tokens)}>
      <button ref={iconRef} type="button" className={css.sidebarIcon} aria-label={label} title={label}
        disabled={openPending} onClick={state === 'failed' ? retry : openSettings}>
        {state === 'failed' ? <RefreshIcon /> : <ChartIcon />}
      </button>
    </span>
  }
  return <span ref={rootRef} className={[css.root, css.sidebarRoot].filter(Boolean).join(' ')} data-wide="true" style={themeStyle(tokens)}>
    <div className={css.sidebarCard} data-floating={chrome?.floating ? '' : undefined}
      role="group" aria-label={t('usageTitle')} aria-busy={state === 'loading'}>
      <span className={css.sidebarHead}>
        <SidebarPlacementTitle />
        <span className={css.sidebarHeadRight}>
          <SidebarPlacementToggle chrome={chrome} t={t} />
        </span>
      </span>
      {state === 'loading' ? <p className={css.sidebarSetupText} role="status">{t('sidebarCredentialChecking')}</p> : null}
      {state === 'unconfigured' ? <>
        <p className={css.sidebarSetupText}>{t('sidebarQuotaSetupHint')}</p>
        <button type="button" className={css.sidebarSetupAction} disabled={openPending}
          onClick={openSettings}>{t(openPending ? 'sidebarQuotaOpeningSettings' : 'sidebarQuotaConfigure')}</button>
      </> : null}
      {state === 'failed' ? <>
        <p className={css.sidebarSetupText} role="alert">{t('sidebarCredentialFailed')}</p>
        <button type="button" className={css.sidebarSetupAction} onClick={retry}>{t('sidebarCredentialRetry')}</button>
      </> : null}
      {navigationFailed ? <p className={css.sidebarSetupStatus} role="status">{t('settingsNavigationUnavailable')}</p> : null}
    </div>
  </span>
}

/** The overlay's viewport layer; the card alone opts back into pointer events. */
function SidebarFloatingLayer({ layerRef, children }: {
  layerRef: RefObject<HTMLDivElement>
  children: ReactNode
}) {
  return <div ref={layerRef} className={css.sidebarFloatLayer} style={{ pointerEvents: 'none' }}>{children}</div>
}

const SIDEBAR_RESIZE_DIRECTIONS: readonly SidebarQuotaResizeDirection[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']

/** Fallback until the real title/account content can be measured. */
const FALLBACK_MIN_FLOATING_SIZE: SidebarQuotaCardSize = { width: 240, height: 64 }
// Room for borders/padding, the header controls and a scrollable setup action.
// The account and title can ellipsize before these fixed controls run out of room.
const MIN_FLOATING_CHROME: SidebarQuotaCardSize = { width: 110, height: 78 }

function sidebarQuotaViewport() {
  return {
    width: typeof window === 'undefined' ? 1024 : window.innerWidth || 1024,
    height: typeof window === 'undefined' ? 768 : window.innerHeight || 768,
  }
}

function fitsFloatingChrome(viewport: SidebarQuotaCardSize, topMargin: number): boolean {
  return viewport.width - SIDEBAR_QUOTA_VIEWPORT_MARGIN * 2 >= MIN_FLOATING_CHROME.width
    && viewport.height - topMargin - SIDEBAR_QUOTA_VIEWPORT_MARGIN >= MIN_FLOATING_CHROME.height
}

function clampResizeRect(
  rect: SidebarQuotaRect,
  minimum: SidebarQuotaCardSize,
  viewport: ReturnType<typeof sidebarQuotaViewport>,
  topMargin: number,
): SidebarQuotaRect {
  const size = clampSidebarQuotaSize(rect, minimum, viewport, topMargin)
  const bounds = { width: size.width, height: size.height ?? rect.height }
  return { ...clampSidebarQuotaPosition(rect, bounds, viewport, topMargin), ...bounds }
}

function cssPixels(value: string): number {
  const parsed = Number.parseFloat(value)
  return Number.isFinite(parsed) ? parsed : 0
}

/**
 * Measure the smallest readable floating card from real content: the title row
 * sets the minimum width. Measure the setup copy, action and status at the
 * width the card is displaying. Quota rows stay excluded so they can scroll.
 */
export function measureSidebarQuotaMinSize(root: HTMLElement | null): SidebarQuotaCardSize {
  const card = root?.querySelector<HTMLElement>(`.${css.sidebarCard}`)
  if (card === null || card === undefined) return FALLBACK_MIN_FLOATING_SIZE
  const head = card.querySelector<HTMLElement>(`.${css.sidebarHead}`)
  if (head === null) return FALLBACK_MIN_FLOATING_SIZE
  const setupText = card.querySelector<HTMLElement>(`.${css.sidebarSetupText}`)
  const setupAction = card.querySelector<HTMLElement>(`.${css.sidebarSetupAction}`)
  const setupStatus = card.querySelector<HTMLElement>(`.${css.sidebarSetupStatus}`)
  const setupElements = [setupText, setupAction, setupStatus].filter((element): element is HTMLElement => element !== null)
  const styles = typeof getComputedStyle === 'function' ? getComputedStyle(card) : undefined
  const horizontalPadding = cssPixels(styles?.paddingLeft ?? '') + cssPixels(styles?.paddingRight ?? '')
  const verticalPadding = cssPixels(styles?.paddingTop ?? '') + cssPixels(styles?.paddingBottom ?? '')
  const borderWidth = cssPixels(styles?.borderLeftWidth ?? '') + cssPixels(styles?.borderRightWidth ?? '')
  const borderHeight = cssPixels(styles?.borderTopWidth ?? '') + cssPixels(styles?.borderBottomWidth ?? '')
  const gap = cssPixels(styles?.rowGap ?? '') || 11
  const previousOverflow = card.style.overflowY
  const previousHeadWidth = head.style.width
  try {
    // Use the same scrollbar reservation for the width and wrapped-height measurements.
    card.style.overflowY = 'scroll'
    const scrollbar = Math.max(0, card.offsetWidth - card.clientWidth - borderWidth)
    head.style.width = 'max-content'
    const headerWidth = head.getBoundingClientRect().width
    head.style.width = previousHeadWidth
    if (headerWidth <= 0) return FALLBACK_MIN_FLOATING_SIZE
    const width = Math.ceil(headerWidth + horizontalPadding + borderWidth + scrollbar)
    const measured = [head, ...setupElements].map(element => {
      const elementStyles = typeof getComputedStyle === 'function' ? getComputedStyle(element) : undefined
      return {
        height: element.getBoundingClientRect().height,
        margin: cssPixels(elementStyles?.marginTop ?? '') + cssPixels(elementStyles?.marginBottom ?? ''),
      }
    })
    const contentHeight = measured.reduce((sum, item) => sum + item.height + item.margin, 0)
      + gap * Math.max(0, measured.length - 1)
    const height = Math.ceil(contentHeight + verticalPadding + borderHeight)
    if (height <= 0) return FALLBACK_MIN_FLOATING_SIZE
    return { width, height }
  } finally {
    card.style.overflowY = previousOverflow
    head.style.width = previousHeadWidth
  }
}

function SidebarResizeHandles({ t, handlers }: {
  t: UsagePillProps['t']
  handlers: {
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void
    onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void
    onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void
    onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void
    onLostPointerCapture: (event: ReactPointerEvent<HTMLElement>) => void
  }
}) {
  const label = t('sidebarQuotaResizeHandle')
  return <>{SIDEBAR_RESIZE_DIRECTIONS.map(direction => <span key={direction}
    className={css.sidebarResizeHandle} data-resize={direction} role="separator" aria-label={label}
    {...handlers} />)}</>
}


/** The sidebar's viewed account is independent of the profile's request order. */
function UsageSurface({
  settings, credentialChanges, variant, provider, selectedModel, readAccountUsage, openUsagePage,
  sessionId, sessionAccount, describeCredentials, openSettings, placement, surface, ...props
}: Omit<UsagePillProps, 'directory'> & {
  variant: UsageVariant
  provider?: string
  selectedModel?: string
  surface?: 'docked' | 'overlay'
}) {
  // The Host scope is a class instance whose methods read their own state, so
  // React has to reach them through this receiver: a reference handed over as a
  // plain value loses it and throws on the pill's first render.
  const readSettings = useCallback(() => settings.getSnapshot(), [settings])
  const subscribeSettings = useCallback((listener: () => void) => settings.subscribe(listener), [settings])
  const config = useSyncExternalStore(subscribeSettings, readSettings, readSettings)
  const readChanges = useCallback(() => credentialChanges?.getSnapshot() ?? unchanged(), [credentialChanges])
  const subscribeChanges = useCallback((listener: () => void) => credentialChanges?.subscribe(listener) ?? noSubscription(), [credentialChanges])
  const credentialRevision = useSyncExternalStore(subscribeChanges, readChanges, readChanges)
  const readPlacement = useCallback(() => placement?.getSnapshot(), [placement])
  const subscribePlacement = useCallback((listener: () => void) => placement?.subscribe(listener) ?? noSubscription(), [placement])
  const placementSnapshot = useSyncExternalStore(subscribePlacement, readPlacement, readPlacement)
  // The dashboard's open state lives above the remount key: a credential, account,
  // endpoint or roster change remounts the polling subtree, and that must not close
  // an open dashboard or drop its in-flight report.
  const [analyticsOpen, setAnalyticsOpen] = useState(false)
  const [view, setView] = useState<{ id: string; context: string }>()
  const [credentialRetry, setCredentialRetry] = useState(0)
  const [navigationFailed, setNavigationFailed] = useState(false)
  const [settingsPending, setSettingsPending] = useState(false)
  const mode = config.value?.usageDisplay ?? DEFAULT_USAGE_DISPLAY
  const appearanceTheme = config.value?.appearanceTheme ?? DEFAULT_OPENCODE_GO_THEME
  // The floating wrapper paints the grip, which sits outside the card's own
  // themed root; publish the same tokens on the wrapper for that one control.
  const tokens = useGoThemeTokens(appearanceTheme)
  const sidebar = variant !== 'pill'
  const visible = config.status === 'ready' && config.value?.enabled !== false
    && (variant === 'pill'
      ? mode === 'always' || mode === 'auto' && provider === PROVIDER_ID
      : config.value?.showSidebarQuota ?? DEFAULT_SHOW_SIDEBAR_QUOTA)
  const overlayFloating = placementSnapshot !== undefined && isSidebarQuotaFloating(placementSnapshot)
  const viewport = sidebarQuotaViewport()
  const { width: viewportWidth, height: viewportHeight } = viewport
  const frameTop = surface === 'overlay' ? sidebarQuotaTopMargin() : SIDEBAR_QUOTA_VIEWPORT_MARGIN
  const hasFloatingRoom = surface !== 'overlay' || fitsFloatingChrome(viewport, frameTop)
  // Exactly one sidebar board renders: a usable overlay owns the floating board
  // and the footer leaves its slot empty; a missing/withdrawn overlay falls back
  // to the docked card even if the remembered mode says floating. The composer
  // pill has no dock/overlay surface and is never gated by placement state.
  const sidebarSurface = surface === 'docked' || surface === 'overlay'
  const shouldRender = !sidebarSurface || (surface === 'overlay'
    ? hasFloatingRoom && (placement === undefined || overlayFloating)
    : !(placement !== undefined && overlayFloating))
  const renderable = visible && shouldRender
  const accounts = accountsOf(config.value ?? {})
  const defaultRef = accountRefOf(config.value ?? {})
  // Both mount points keep credential state current even while one is hidden,
  // so switching dock/floating cannot flash or restart the status read.
  const credentialState = useSidebarCredentials(
    visible && sidebar, accounts, credentialRevision, describeCredentials, credentialRetry,
  )
  const configured = credentialState.status === 'ready'
    ? new Set(credentialState.configured) : undefined
  const displayAccounts = configured === undefined ? accounts : accounts.filter(account => configured.has(account.apiKeyEnv))
  const accountNamesKey = displayAccounts.map(account => `${account.id}:${account.name}`).join('\n')
  const sessionCallingRef = sessionAccount && accounts.some(account => account.apiKeyEnv === sessionAccount.ref)
    ? sessionAccount.ref : defaultRef
  // Mixed rosters show a configured account: preview, then session main/default,
  // then the first configured in profile order. This never reorders the roster.
  const callingRef = !sidebar || configured === undefined ? sessionCallingRef
    : displayAccounts.some(account => account.apiKeyEnv === sessionCallingRef) ? sessionCallingRef
      : displayAccounts.some(account => account.apiKeyEnv === defaultRef) ? defaultRef
        : displayAccounts[0]?.apiKeyEnv ?? sessionCallingRef
  const viewContext = JSON.stringify([sessionId, callingRef, config.value?.baseURL, config.value?.proxyURL])
  const viewedAccount = variant === 'sidebar' && readAccountUsage && view?.context === viewContext
    ? displayAccounts.find(account => account.id === view.id) : undefined
  const activeRef = viewedAccount?.apiKeyEnv ?? callingRef
  useEffect(() => {
    setView(previous => previous?.context === viewContext ? previous : undefined)
  }, [viewContext])
  useEffect(() => { setNavigationFailed(false) }, [openSettings])
  const explicitRef = (variant !== 'pill' || sessionId !== undefined) && displayAccounts.length ? activeRef : undefined
  const readSurfaceUsage = useCallback((force?: boolean) => explicitRef && readAccountUsage
    ? (force ? readAccountUsage(explicitRef, true) : readAccountUsage(explicitRef))
    : (force ? props.readUsage(true) : props.readUsage()), [explicitRef, readAccountUsage, props.readUsage])
  const analyticsRef = variant === 'pill' ? callingRef : activeRef
  const openAnalytics = useCallback((next: boolean): void => {
    if (next && analyticsRef === defaultRef && openUsagePage?.() === true) return
    setAnalyticsOpen(next)
  }, [analyticsRef, defaultRef, openUsagePage])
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
  const goPlan = accountPlanOf(displayAccounts.find(account => account.apiKeyEnv === activeRef),
    activeRef === defaultRef ? configPlan : DEFAULT_GO_PLAN)
  const endpointKey = JSON.stringify([config.value?.baseURL ?? '', config.value?.freeBaseURL ?? '', config.value?.proxyURL ?? ''])

  const openSettingsPage = useCallback(async (): Promise<void> => {
    if (openSettings === undefined) { setNavigationFailed(true); return }
    setSettingsPending(true)
    try {
      setNavigationFailed((await openSettings()) !== true)
    } catch {
      setNavigationFailed(true)
    } finally {
      setSettingsPending(false)
    }
  }, [openSettings])
  const retryCredentials = useCallback((): void => { setCredentialRetry(value => value + 1) }, [])

  const root = useRef<HTMLSpanElement>(null)
  const layerRef = useRef<HTMLDivElement>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  const toggleRef = useRef<HTMLButtonElement>(null)
  const iconRef = useRef<HTMLButtonElement>(null)
  const [floatPoint, setFloatPoint] = useState<SidebarQuotaPoint>()
  const [floatSize, setFloatSize] = useState<{ width: number; height?: number }>()
  const [minSize, setMinSize] = useState<SidebarQuotaCardSize>(FALLBACK_MIN_FLOATING_SIZE)
  const [floatReady, setFloatReady] = useState(false)
  const [layerOrigin, setLayerOrigin] = useState<SidebarQuotaPoint>({ x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)
  const [resizing, setResizing] = useState(false)
  const dragRef = useRef<{
    pointerId: number
    pointerX: number
    pointerY: number
    start: SidebarQuotaPoint
  } | null>(null)
  const resizeRef = useRef<{
    pointerId: number
    pointerX: number
    pointerY: number
    direction: SidebarQuotaResizeDirection
    start: SidebarQuotaRect
    startSize: { width: number; height?: number }
    delta: SidebarQuotaPoint
  } | null>(null)
  const pendingResizeCommit = useRef<Partial<SidebarQuotaCardSize>>()
  const pointRef = useRef<SidebarQuotaPoint>()
  const sizeRef = useRef<{ width: number; height?: number }>()
  const dockForViewport = useCallback((): void => {
    dragRef.current = null
    resizeRef.current = null
    pendingResizeCommit.current = undefined
    pointRef.current = undefined
    setDragging(false)
    setResizing(false)
    placement?.setMode('docked')
  }, [placement])
  useLayoutEffect(() => {
    if (surface === 'overlay' && overlayFloating && !hasFloatingRoom) dockForViewport()
  }, [surface, overlayFloating, hasFloatingRoom, dockForViewport])
  const applyFloatingPoint = useCallback((point: SidebarQuotaPoint): void => {
    pointRef.current = point
    setFloatPoint(point)
  }, [])
  const clampToViewport = useCallback((point: SidebarQuotaPoint): SidebarQuotaPoint => {
    const rect = (cardRef.current ?? root.current)?.getBoundingClientRect()
    const layer = layerRef.current?.getBoundingClientRect()
    if (layer !== undefined && (layer.left !== 0 || layer.top !== 0)) {
      setLayerOrigin(previous => previous.x === layer.left && previous.y === layer.top
        ? previous : { x: layer.left, y: layer.top })
    }
    const viewport = sidebarQuotaViewport()
    const card = {
      width: rect !== undefined && rect.width > 0 ? rect.width : sizeRef.current?.width ?? SIDEBAR_QUOTA_DEFAULT_WIDTH,
      height: rect !== undefined && rect.height > 0 ? rect.height : sizeRef.current?.height ?? 200,
    }
    const clamped = clampSidebarQuotaPosition(point, card, viewport, sidebarQuotaTopMargin())
    applyFloatingPoint(clamped)
    return clamped
  }, [applyFloatingPoint])
  const applyFloatingSize = useCallback((next: { width: number; height?: number }): void => {
    sizeRef.current = next
    setFloatSize(previous => previous !== undefined && previous.width === next.width && previous.height === next.height
      ? previous : { ...next })
  }, [])
  const applyResize = useCallback((resize: NonNullable<typeof resizeRef.current>) => {
    const viewport = sidebarQuotaViewport()
    const topMargin = sidebarQuotaTopMargin()
    const start = clampResizeRect(resize.start, minSize, viewport, topMargin)
    const next = resizeSidebarQuotaRect(start, resize.delta, resize.direction, minSize, viewport, topMargin)
    // Compare against the start clamped in the same viewport, so a window
    // resize alone cannot turn a missing axis into a saved size.
    const adjustedSize: { width?: number; height?: number } = {}
    if (resize.delta.x !== 0 && next.width !== start.width) adjustedSize.width = next.width
    if (resize.delta.y !== 0 && next.height !== start.height) adjustedSize.height = next.height
    const size = { ...clampSidebarQuotaSize(resize.startSize, minSize, viewport, topMargin), ...adjustedSize }
    const renderedHeight = cardRef.current?.getBoundingClientRect().height
    const height = size.height ?? (renderedHeight || next.height)
    applyFloatingPoint(clampSidebarQuotaPosition(next, { width: size.width, height }, viewport, topMargin))
    applyFloatingSize(size)
    return adjustedSize
  }, [minSize, applyFloatingPoint, applyFloatingSize])
  const measureMinimum = useCallback((): void => {
    const next = measureSidebarQuotaMinSize(root.current)
    setMinSize(previous => previous.width === next.width && previous.height === next.height ? previous : next)
  }, [])
  const storedX = placementSnapshot?.x
  const storedY = placementSnapshot?.y
  const storedWidth = placementSnapshot?.width
  const storedHeight = placementSnapshot?.height
  const anchorX = placementSnapshot?.anchor?.x
  const anchorY = placementSnapshot?.anchor?.y
  useLayoutEffect(() => {
    if (surface !== 'overlay' || !overlayFloating || !hasFloatingRoom) return
    if (resizeRef.current !== null) {
      applyResize(resizeRef.current)
      return
    }
    applyFloatingSize(clampSidebarQuotaSize({
      width: typeof storedWidth === 'number' ? storedWidth : SIDEBAR_QUOTA_DEFAULT_WIDTH,
      height: storedHeight,
    }, minSize, sidebarQuotaViewport(), sidebarQuotaTopMargin()))
  }, [surface, overlayFloating, hasFloatingRoom, storedWidth, storedHeight, minSize, applyFloatingSize, applyResize])
  useLayoutEffect(() => {
    if (surface === 'overlay' && overlayFloating) measureMinimum()
  }, [surface, overlayFloating, measureMinimum, viewportWidth, floatSize?.width, credentialState.status, accountNamesKey,
    navigationFailed, settingsPending, appearanceTheme])
  useLayoutEffect(() => {
    if (surface !== 'overlay' || !overlayFloating) return
    const card = root.current?.querySelector<HTMLElement>(`.${css.sidebarCard}`)
    const targets = [
      card?.querySelector<HTMLElement>(`.${css.sidebarHead}`),
      card?.querySelector<HTMLElement>(`.${css.sidebarSetupText}`),
      card?.querySelector<HTMLElement>(`.${css.sidebarSetupAction}`),
      card?.querySelector<HTMLElement>(`.${css.sidebarSetupStatus}`),
    ].filter((element): element is HTMLElement => element !== null && element !== undefined)
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { measureMinimum() }) : undefined
    for (const target of targets) observer?.observe(target)
    const mutations = typeof MutationObserver === 'undefined' || card === null || card === undefined ? undefined
      : new MutationObserver(() => { queueMicrotask(measureMinimum) })
    mutations?.observe(card!, { childList: true, subtree: true, characterData: true })
    return () => {
      observer?.disconnect()
      mutations?.disconnect()
    }
  }, [surface, overlayFloating, measureMinimum, credentialState.status, accountNamesKey,
    navigationFailed, settingsPending, appearanceTheme])
  useLayoutEffect(() => {
    if (surface !== 'overlay' || !overlayFloating || !hasFloatingRoom) return
    const remembered = pointRef.current
      ?? (typeof storedX === 'number' && typeof storedY === 'number' ? { x: storedX, y: storedY } : undefined)
      ?? (typeof anchorX === 'number' && typeof anchorY === 'number' ? { x: anchorX, y: anchorY } : undefined)
      ?? { x: SIDEBAR_QUOTA_VIEWPORT_MARGIN, y: (typeof window === 'undefined' ? 768 : window.innerHeight || 768) - 220 }
    clampToViewport(remembered)
    setFloatReady(true)
  }, [surface, overlayFloating, hasFloatingRoom, storedX, storedY, anchorX, anchorY, clampToViewport])
  useLayoutEffect(() => {
    if (surface !== 'overlay' || !overlayFloating || !hasFloatingRoom || pointRef.current === undefined) return
    const point = clampToViewport(pointRef.current)
    const adjustedSize = pendingResizeCommit.current
    if (adjustedSize !== undefined) {
      pendingResizeCommit.current = undefined
      placement?.setGeometry(point, adjustedSize)
    }
  }, [surface, overlayFloating, hasFloatingRoom, viewportWidth, viewportHeight, frameTop, floatSize?.width, floatSize?.height,
    minSize, resizing, credentialState.status, clampToViewport, placement])
  useLayoutEffect(() => {
    if (surface !== 'overlay' || !overlayFloating) { setFloatReady(false); return }
    const measure = (): void => {
      const viewport = sidebarQuotaViewport()
      const topMargin = sidebarQuotaTopMargin()
      if (!fitsFloatingChrome(viewport, topMargin)) {
        dockForViewport()
        return
      }
      const layer = layerRef.current?.getBoundingClientRect()
      if (layer !== undefined) {
        setLayerOrigin(previous => previous.x === layer.left && previous.y === layer.top
          ? previous : { x: layer.left, y: layer.top })
      }
      if (resizeRef.current !== null) {
        applyResize(resizeRef.current)
        return
      }
      applyFloatingSize(clampSidebarQuotaSize({
        width: typeof storedWidth === 'number' ? storedWidth : SIDEBAR_QUOTA_DEFAULT_WIDTH,
        height: storedHeight,
      }, minSize, viewport, topMargin))
      if (pointRef.current !== undefined) clampToViewport(pointRef.current)
    }
    window.addEventListener('resize', measure)
    window.visualViewport?.addEventListener('resize', measure)
    document.addEventListener('fullscreenchange', measure)
    const observer = typeof ResizeObserver === 'function' && cardRef.current !== null
      ? new ResizeObserver(measure) : undefined
    if (cardRef.current !== null) observer?.observe(cardRef.current)
    return () => {
      window.removeEventListener('resize', measure)
      window.visualViewport?.removeEventListener('resize', measure)
      document.removeEventListener('fullscreenchange', measure)
      observer?.disconnect()
    }
  }, [surface, overlayFloating, clampToViewport, minSize, applyFloatingSize, applyResize, storedWidth, storedHeight,
    dockForViewport])
  const lastFocusToken = useRef(placementSnapshot?.focusToken ?? 0)
  useLayoutEffect(() => {
    const token = placementSnapshot?.focusToken ?? 0
    if (token === lastFocusToken.current) return
    lastFocusToken.current = token
    let target: HTMLElement | null = null
    if (surface === 'overlay' && overlayFloating) target = toggleRef.current
    else if (surface !== 'overlay' && !overlayFloating) {
      target = variant === 'sidebar' ? toggleRef.current : iconRef.current
    }
    if (target === null) return
    // The surface that owned focus unmounts in this same commit; focus the
    // target after React has removed it so the browser cannot drop focus to body.
    const timer = setTimeout(() => {
      if (target.isConnected) target.focus()
    }, 0)
    return () => { clearTimeout(timer) }
  }, [placementSnapshot?.focusToken, overlayFloating, surface, variant])
  useEffect(() => () => { dragRef.current = null; resizeRef.current = null }, [])
  const dragPoint = (event: ReactPointerEvent<HTMLElement>, start: SidebarQuotaPoint): SidebarQuotaPoint => ({
    x: start.x + event.clientX - dragRef.current!.pointerX,
    y: start.y + event.clientY - dragRef.current!.pointerY,
  })
  const dragHandlers: SidebarPlacementChrome['dragHandlers'] = {
    onPointerDown: event => {
      if (!overlayFloating || event.button !== 0 || pointRef.current === undefined) return
      event.preventDefault()
      event.currentTarget.setPointerCapture?.(event.pointerId)
      dragRef.current = {
        pointerId: event.pointerId,
        pointerX: event.clientX,
        pointerY: event.clientY,
        start: clampToViewport(pointRef.current),
      }
      setDragging(true)
    },
    onPointerMove: event => {
      const drag = dragRef.current
      if (drag === null || drag.pointerId !== event.pointerId) return
      event.preventDefault()
      clampToViewport(dragPoint(event, drag.start))
    },
    onPointerUp: event => {
      const drag = dragRef.current
      if (drag === null || drag.pointerId !== event.pointerId) return
      const point = clampToViewport(dragPoint(event, drag.start))
      dragRef.current = null
      setDragging(false)
      event.currentTarget.releasePointerCapture?.(event.pointerId)
      placement?.setPosition(point)
    },
    onPointerCancel: event => {
      const drag = dragRef.current
      if (drag === null || drag.pointerId !== event.pointerId) return
      dragRef.current = null
      setDragging(false)
      clampToViewport(drag.start)
    },
    onLostPointerCapture: event => {
      const drag = dragRef.current
      if (drag === null || drag.pointerId !== event.pointerId) return
      dragRef.current = null
      setDragging(false)
      clampToViewport(drag.start)
    },
  }
  const resizeDelta = (resize: NonNullable<typeof resizeRef.current>, event: ReactPointerEvent<HTMLElement>): SidebarQuotaPoint => ({
    x: event.clientX - resize.pointerX,
    y: event.clientY - resize.pointerY,
  })
  const restoreResizeStart = (resize: NonNullable<typeof resizeRef.current>): void => {
    resizeRef.current = null
    setResizing(false)
    resize.delta = { x: 0, y: 0 }
    applyResize(resize)
  }
  const resizeHandlers = {
    onPointerDown(event: ReactPointerEvent<HTMLElement>): void {
      if (!overlayFloating || event.button !== 0 || resizeRef.current !== null) return
      const direction = event.currentTarget.dataset.resize as SidebarQuotaResizeDirection | undefined
      if (direction === undefined) return
      const rect = cardRef.current?.getBoundingClientRect()
      if (rect === undefined || rect.width <= 0 || rect.height <= 0) return
      event.preventDefault()
      event.stopPropagation()
      event.currentTarget.setPointerCapture?.(event.pointerId)
      const start = clampResizeRect({ x: rect.left, y: rect.top, width: rect.width, height: rect.height },
        minSize, sidebarQuotaViewport(), sidebarQuotaTopMargin())
      resizeRef.current = {
        pointerId: event.pointerId,
        pointerX: event.clientX,
        pointerY: event.clientY,
        direction,
        start,
        startSize: { width: storedWidth ?? SIDEBAR_QUOTA_DEFAULT_WIDTH, height: storedHeight },
        delta: { x: 0, y: 0 },
      }
      setResizing(true)
    },
    onPointerMove(event: ReactPointerEvent<HTMLElement>): void {
      const resize = resizeRef.current
      if (resize === null || resize.pointerId !== event.pointerId) return
      event.preventDefault()
      resize.delta = resizeDelta(resize, event)
      applyResize(resize)
    },
    onPointerUp(event: ReactPointerEvent<HTMLElement>): void {
      const resize = resizeRef.current
      if (resize === null || resize.pointerId !== event.pointerId) return
      resize.delta = resizeDelta(resize, event)
      resizeRef.current = null
      setResizing(false)
      event.currentTarget.releasePointerCapture?.(event.pointerId)
      const adjustedSize = applyResize(resize)
      if (adjustedSize.width !== undefined || adjustedSize.height !== undefined) {
        // The release sample may change width and reflow natural-height content.
        // Save the position only after the final size has been laid out.
        pendingResizeCommit.current = adjustedSize
      }
    },
    onPointerCancel(event: ReactPointerEvent<HTMLElement>): void {
      const resize = resizeRef.current
      if (resize === null || resize.pointerId !== event.pointerId) return
      restoreResizeStart(resize)
    },
    onLostPointerCapture(event: ReactPointerEvent<HTMLElement>): void {
      const resize = resizeRef.current
      if (resize === null || resize.pointerId !== event.pointerId) return
      restoreResizeStart(resize)
    },
  }
  const togglePlacement = (): void => {
    if (placement === undefined) return
    if (overlayFloating) { placement.setMode('docked'); return }
    if (!fitsFloatingChrome(sidebarQuotaViewport(), sidebarQuotaTopMargin())) return
    const rect = root.current?.getBoundingClientRect()
    placement.setMode('floating', rect !== undefined ? { x: rect.left, y: rect.top } : undefined)
  }
  const canFloat = placement !== undefined && (surface === 'overlay' || placementSnapshot?.overlayReady === true)
  const placementChrome: SidebarPlacementChrome | undefined = sidebar && variant === 'sidebar'
    ? {
      floating: surface === 'overlay',
      canFloat,
      dragging,
      toggle: togglePlacement,
      toggleRef,
      dragHandlers,
    }
    : undefined
  const setupState = credentialState.status === 'failed' ? 'failed'
    : credentialState.status === 'unconfigured' ? 'unconfigured' : 'loading'
  const content = !sidebar || credentialState.status === 'ready' ? <>
    <ActiveUsage key={JSON.stringify([variant === 'pill' ? activeRef : sessionId, config.value?.baseURL, config.value?.proxyURL, credentialRevision, displayAccounts.map(a => [a.id, a.apiKeyEnv])])}
      {...props} readUsage={readSurfaceUsage}
      readAccountUsage={readAccountUsage}
      accounts={displayAccounts} activeRef={activeRef} callingRef={callingRef} writable={config.writable}
      sessionNotice={variant === 'pill' ? sessionAccount?.notice : undefined}
      onViewAccount={variant === 'sidebar' && readAccountUsage && displayAccounts.length > 1
        ? account => { setView(account && account.apiKeyEnv !== callingRef ? { id: account.id, context: viewContext } : undefined) }
        : undefined}
      variant={variant} pillStyle={pillAppearance.style} pillBorder={pillAppearance.border}
      appearanceTheme={appearanceTheme} analyticsOpen={analyticsOpen} onAnalyticsOpenChange={openAnalytics}
      goPlan={goPlan} endpointKey={endpointKey} activeModelId={provider === PROVIDER_ID ? selectedModel : undefined}
      placementChrome={placementChrome} iconRef={iconRef} rootRef={root} />
    {/* Mounted outside the keyed subtree so remounts cannot unmount it; it paints
        its own theme tokens, so leaving the pill's themed span costs no styling.
        It must stay mounted even when the console page offers itself: a page
        withdrawn after this face was built reports the miss from openUsagePage()
        and falls back to this dialog, which could not appear if it were absent. */}
    {props.readAnalytics ? <AnalyticsDialog open={analyticsOpen} onClose={() => { setAnalyticsOpen(false) }}
      readAnalytics={props.readAnalytics} exportAnalytics={props.exportAnalytics} readQuota={readDialogQuota}
      accounts={displayAccounts} activeRef={analyticsRef}
      contextKey={JSON.stringify([credentialRevision, config.value?.baseURL, config.value?.proxyURL])}
      theme={appearanceTheme} t={props.t} getLocale={props.getLocale} /> : null}
  </> : <SidebarSetup state={setupState} variant={variant} t={props.t} appearanceTheme={appearanceTheme}
    openSettings={() => { void openSettingsPage() }} retry={retryCredentials}
    navigationFailed={navigationFailed} openPending={settingsPending}
    chrome={placementChrome} iconRef={iconRef} rootRef={root} />
  if (!renderable) return null
  if (surface !== 'overlay') return content
  const verticalInsets = frameTop + SIDEBAR_QUOTA_VIEWPORT_MARGIN
  const availableHeight = viewportHeight - verticalInsets
  const appliedMinWidth = Math.min(minSize.width, Math.max(1, viewportWidth - SIDEBAR_QUOTA_VIEWPORT_MARGIN * 2))
  const appliedMinHeight = Math.min(minSize.height, availableHeight)
  const top = Math.max(frameTop, floatPoint?.y ?? frameTop)
  const cardStyle = {
    position: 'absolute',
    left: (floatPoint?.x ?? 0) - layerOrigin.x,
    top: top - layerOrigin.y,
    width: floatSize?.width ?? SIDEBAR_QUOTA_DEFAULT_WIDTH,
    minWidth: appliedMinWidth,
    '--sidebar-quota-max-height': `max(0px, calc(100vh - ${verticalInsets}px))`,
    '--sidebar-quota-bottom-room': `calc(100vh - ${top + SIDEBAR_QUOTA_VIEWPORT_MARGIN}px)`,
    ...(floatSize?.height !== undefined ? { height: floatSize.height, minHeight: appliedMinHeight } : {}),
    visibility: floatReady ? 'visible' : 'hidden',
    pointerEvents: 'auto',
  } as CSSProperties
  return <SidebarFloatingLayer layerRef={layerRef}>
    <div ref={cardRef} className={css.sidebarFloatCard}
      data-dragging={dragging ? '' : undefined}
      data-resizing={resizing ? '' : undefined}
      data-sized={floatSize?.height !== undefined ? '' : undefined}
      style={{ ...themeStyle(tokens), ...cardStyle }}>
      <SidebarDragGrip chrome={placementChrome} t={props.t} />
      <SidebarResizeHandles t={props.t} handlers={resizeHandlers} />
      {content}
    </div>
  </SidebarFloatingLayer>
}

function formatTranslated(t: UsagePillProps['t'], key: string, params: Record<string, unknown>): string {
  let text = t(key, params)
  for (const [name, value] of Object.entries(params)) {
    text = text.replaceAll(`{${name}}`, String(value))
  }
  return text
}

function SidebarAccountPicker({ accounts, activeRef, callingRef, accountName, t, onSelect, onReturnToMain }: {
  accounts: readonly GoAccount[]
  activeRef: string
  callingRef: string
  accountName: string
  t: UsagePillProps['t']
  onSelect: (account: GoAccount) => void
  /** Reset the panel to the session's main account; omitted in read-only hosts. */
  onReturnToMain?: () => void
}) {
  const [open, setOpen] = useState(false)
  const [openUp, setOpenUp] = useState(true)
  const [query, setQuery] = useState('')
  const trigger = useRef<HTMLButtonElement>(null)
  const picker = useRef<HTMLSpanElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const id = useId()
  const close = (restore: boolean) => {
    setOpen(false)
    if (restore) trigger.current?.focus()
  }
  /** A floating card near the top opens its picker downward; the docked footer opens upward. */
  const toggle = (): void => {
    if (!open && typeof window !== 'undefined') {
      const rect = trigger.current?.getBoundingClientRect()
      if (rect !== undefined) {
        const below = window.innerHeight - rect.bottom
        setOpenUp(rect.top >= Math.min(216, window.innerHeight * 0.35) || below < rect.top)
      }
    }
    setQuery('')
    setOpen(!open)
  }
  useEffect(() => {
    if (!open) return
    search.current?.focus()
    const outside = (event: Event) => {
      if (!picker.current?.contains(event.target as Node)) setOpen(false)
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
  // The card follows the session main until a backup is viewed; only then does
  // the chip split into account picker + return segment (proposal A).
  const following = activeRef === callingRef
  return <span className={css.sidebarPicker} ref={picker} onKeyDown={event => {
    if (!open) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close(true)
      return
    }
    const buttons = Array.from(picker.current?.querySelectorAll<HTMLButtonElement>('[aria-pressed]') ?? [])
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
        onClick={() => { setOpen(false); onReturnToMain(); trigger.current?.focus() }}>
        <ReturnIcon />
      </button> : null}
    </span>
    {open ? <span role="group" className={css.sidebarPickerMenu} id={id} aria-label={t('sidebarChooseAccount')}
      data-drop={openUp ? 'above' : 'below'}>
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
    </span> : null}
  </span>
}

function ActiveUsage({ readUsage, readAccountUsage, readModels, catalog, readAnalytics, t, getLocale, accounts, activeRef, callingRef, sessionNotice, writable, selectAccount, analyticsOpen, onAnalyticsOpenChange, onViewAccount, variant, pillStyle, pillBorder, appearanceTheme, goPlan, endpointKey, activeModelId, placementChrome, iconRef, rootRef }:
  Omit<UsagePillProps, 'directory' | 'settings'> & {
    accounts: readonly GoAccount[]; activeRef: string; callingRef: string; sessionNotice?: GoAccountSwitch; writable: boolean
    analyticsOpen: boolean; onAnalyticsOpenChange: (open: boolean) => void
    onViewAccount?: (account?: GoAccount) => void
    variant: UsageVariant; pillStyle: UsagePillStyle; pillBorder: boolean; appearanceTheme: OpencodeGoTheme
    goPlan: GoPlan; endpointKey: string; activeModelId?: string
    placementChrome?: SidebarPlacementChrome
    iconRef?: RefObject<HTMLButtonElement>
    rootRef?: RefObject<HTMLSpanElement>
  }) {
  const sidebar = variant !== 'pill'
  const [snapshot, setSnapshot] = useState<{ reader: typeof readUsage; usage: GoUsage; updatedAt: number } | null>(null)
  const [failed, setFailed] = useState<{ reader: typeof readUsage; failure: UsageFailure } | null>(null)
  const [stale, setStale] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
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
  const retry = useRef<() => void>(() => {})
  const focusTrigger = useCallback(() => { triggerRef.current?.focus() }, [])
  const current = snapshot?.reader === readUsage ? snapshot : null
  const usage = current?.usage
  const failure = failed?.reader === readUsage ? failed.failure : null
  const notice = sessionNotice ?? usage?.lastSwitch ?? failure?.lastSwitch
  const accountName = accounts.find(account => account.apiKeyEnv === activeRef)?.name || t('accountDefault')
  // The account list is the user's own choice of which account to spend, not the
  // fallback order the Settings page owns: it stays a drill-down inside the panel.
  const accountsView = view === 'accounts' && accounts.length > 1
  const selectedIndex = Math.max(0, accounts.findIndex(account => account.apiKeyEnv === activeRef))
  const roving = Math.min(rovingIndex, Math.max(0, accounts.length - 1))
  useEffect(() => {
    let alive = true
    let busy = false
    setSnapshot(null)
    setFailed(null)
    setStale(false)
    setRefreshing(false)
    const refresh = async (manual = false) => {
      if (busy || !manual && document.visibilityState === 'hidden') return
      busy = true
      setRefreshing(true)
      try {
        const value = await withRefreshTimeout(() => (manual ? readUsage(true) : readUsage()))
        if (alive) {
          setSnapshot({ reader: readUsage, usage: value, updatedAt: Date.now() })
          setFailed(null)
          setStale(false)
        }
      } catch (error: unknown) {
        if (alive) {
          if (error === refreshTimedOut) {
            // A timed-out read is not a failure: keep the last successful reading
            // (when there is one) and mark it stale until a later read succeeds.
            setStale(true)
          } else {
            const failure = usageFailure(error)
            setFailed({ reader: readUsage, failure })
            setSnapshot(previous => !sidebar && previous?.reader === readUsage && failure.retainPrevious
              && typeof previous.usage.source === 'string' && previous.usage.source.length > 0
              && previous.usage.source === failure.source ? previous : null)
            setStale(false)
          }
        }
      } finally {
        busy = false
        if (alive) setRefreshing(false)
      }
    }
    retry.current = () => { void refresh(true) }
    void refresh()
    const timer = setInterval(() => { void refresh() }, 60_000)
    const visible = () => { void refresh() }
    document.addEventListener('visibilitychange', visible)
    return () => {
      alive = false
      retry.current = () => {}
      clearInterval(timer)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [readUsage, sidebar])
  useEffect(() => {
    if (!open) return
    const click = (event: MouseEvent) => {
      if (root.current?.contains(event.target as Node)) return
      const target = event.target as HTMLElement | null
      const clickedFocusable = target?.closest?.(
        'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [contenteditable="true"], [contenteditable=""], [tabindex]:not([tabindex="-1"])',
      ) != null
      setOpen(false)
      // Clicking inert backdrop returns focus so focus is not stranded on body;
      // clicking another interactive target (e.g. composer textarea) must keep focus there.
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
    if (sidebar || !open || !activeModelId) return
    if (catalog) {
      catalog.syncEndpoint(endpointKey)
      void catalog.ensureLoaded(endpointKey)
      return
    }
    if (!readModels || localCatalogModels) return
    let alive = true
    void readModels().then(result => { if (alive) setLocalCatalogModels(result.models) }).catch(() => {})
    return () => { alive = false }
  }, [sidebar, open, catalog, endpointKey, readModels, activeModelId, localCatalogModels])
  // The popover is non-modal, but opening it must land focus inside: on the first
  // action of the reading view, or on the current account of the drill-down list.
  useEffect(() => {
    if (!open) return
    const panel = panelRef.current
    if (!panel) return
    const first = panel.querySelector<HTMLElement>(focusableSelector)
    ;(first ?? panel).focus()
  }, [open])
  useEffect(() => {
    if (!open || !accountsView) return
    const panel = panelRef.current
    if (!panel) return
    const options = Array.from(panel.querySelectorAll<HTMLElement>('[role="option"]'))
    const index = Math.max(0, Math.min(selectedIndex, options.length - 1))
    setRovingIndex(index)
    ;(options[index] ?? panel).focus()
  }, [open, accountsView, selectedIndex])
  // Keep the non-modal popover inside viewport bounds on narrow windows so it
  // never clips past the left/right viewport edges.
  useEffect(() => {
    if (sidebar || !open) { setPanelShiftX(0); return }
    const clamp = (): void => {
      const panel = panelRef.current
      if (!panel || typeof window === 'undefined') return
      const rect = panel.getBoundingClientRect()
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
  }, [sidebar, open, accountsView])
  // Lazily load per-account quota previews when opening the switcher drill-down
  // so the user can compare backup headroom before switching accounts.
  useEffect(() => {
    if (sidebar || !open || !accountsView || !readAccountUsage) return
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
  }, [sidebar, open, accountsView, readAccountUsage, accounts, activeRef, usage])
  const switchable = accounts.length > 1 && writable && selectAccount !== undefined
  const switchTo = (ref: string): void => {
    if (ref === callingRef) { setView('usage'); focusTrigger(); return }
    setSwitching(true)
    setSwitchFailed(false)
    void selectAccount?.(ref).then(accepted => {
      setSwitchFailed(!accepted)
      if (accepted) setView('usage')
      // The activated option is unmounted (success) or busy (failure); a keyboard
      // user goes back to the trigger instead of losing focus to the document.
      focusTrigger()
    }).catch(() => { setSwitchFailed(true); focusTrigger() }).finally(() => { setSwitching(false) })
  }
  /** A timed-out refresh keeps the last reading but must say when it was taken.
   *  Existing copy only: the panel's own `usageLastUpdated` label plus a clock time. */
  const staleUpdated = stale && !failure && current
    ? ` · ${t('usageLastUpdated')} ${formatDateTime(current.updatedAt, getLocale?.(), { hour: '2-digit', minute: '2-digit' })}`
    : ''
  const monthlyAlert = Boolean(usage && windowTone(usage.monthly) !== 'normal')
  const label = usage
    ? `${t('usageRollingShort')} ${usage.rolling.percent}% · ${t('usageWeekShort')} ${usage.weekly.percent}%${sidebar ? ` · ${t('usage_monthly')} ${usage.monthly.percent}%` : monthlyAlert ? ` · ${t('usageMonthShort')} ${usage.monthly.percent}%` : ''}${failure || stale ? ` · ${t('usageStaleShort')}` : ''}${staleUpdated}${notice ? ` · ${t('usageFallbackShort')}` : ''}${accounts.length > 0 ? ` · ${accountName}` : ''}`
    : `${failure ? t('usageUnavailable') : '…'}${notice ? ` · ${t('usageFallbackShort')}` : ''}${accounts.length > 0 ? ` · ${accountName}` : ''}`
  /** The pill's segments concatenate to exactly `label`: the two readings, the optional stale and
   *  fallback wording, and the active account's full name once a second account exists. The
   *  @container tiers in UsagePill.module.css can hide the unit words and the stale/fallback
   *  wording, while the account name truncates with an ellipsis instead of pushing the readings
   *  out. jsdom does not evaluate container queries, so the tests below exercise the full label
   *  in every tier. */
  const unavailableSegments = <>
    <span className={css.pillStatus} data-warning={failure || stale || notice ? '' : undefined} aria-hidden="true" />
    {failure ? t('usageUnavailable') : '…'}
    {notice ? <span className={css.fallback}> · {t('usageFallbackShort')}</span> : null}
    {accounts.length > 0 ? <>{' · '}<span className={css.account}>{accountName}</span></> : null}
  </>
  const triggerClass = variant === 'sidebar' ? css.sidebarCard : variant === 'sidebar-icon' ? css.sidebarIcon
    : [css.trigger, !pillBorder ? css.plain : undefined].filter(Boolean).join(' ')
  const iconOpensHistory = variant === 'sidebar-icon' && readAnalytics !== undefined
  const Trigger = !sidebar || iconOpensHistory ? 'button' : 'span'
  return <span className={[css.root, sidebar ? css.sidebarRoot : undefined].filter(Boolean).join(' ')}
    data-wide={sidebar ? String(variant === 'sidebar') : undefined} ref={rootRef ?? root} style={themeStyle(tokens)}>
    <Trigger type={!sidebar || iconOpensHistory ? 'button' : undefined} role={sidebar && !iconOpensHistory ? 'group' : undefined}
      ref={!sidebar ? triggerRef : iconOpensHistory ? iconRef : undefined} className={triggerClass}
      data-pill-style={!sidebar ? pillStyle : undefined}
      data-pill-border={!sidebar ? String(pillBorder) : undefined}
      data-floating={placementChrome?.floating ? '' : undefined}
      aria-expanded={iconOpensHistory ? analyticsOpen : sidebar ? undefined : open}
      aria-controls={!sidebar ? panelId : undefined}
      aria-haspopup={!sidebar || iconOpensHistory ? 'dialog' : undefined} data-fallback={notice ? '' : undefined}
      data-stale={failure || stale ? '' : undefined}
      aria-label={iconOpensHistory ? t('sidebarAnalytics') : `${t('usageTitle')}: ${label}`} title={label}
      onClick={iconOpensHistory ? () => { onAnalyticsOpenChange(true) } : sidebar ? undefined : () => {
        if (open) { setOpen(false); focusTrigger() } else { setView('usage'); setOpen(true) }
      }}>
      {variant === 'sidebar' ? <>
        <span className={css.sidebarHead}>
          <SidebarPlacementTitle />
          <span className={css.sidebarHeadRight}>
            <SidebarPlacementToggle chrome={placementChrome} t={t} />
            {onViewAccount ? <SidebarAccountPicker accounts={accounts} activeRef={activeRef} callingRef={callingRef}
              accountName={accountName} onSelect={onViewAccount} onReturnToMain={() => onViewAccount()} t={t} />
              : <span className={css.sidebarBadge} title={accountName}>{accounts.length ? accountName : 'Go'}</span>}
            <button type="button" className={css.sidebarRefresh} disabled={refreshing}
              aria-label={t(refreshing ? 'usageRefreshing' : 'usageRefresh')}
              title={t(refreshing ? 'usageRefreshing' : 'usageRefresh')}
              onClick={() => { retry.current() }}>
              <RefreshIcon />
            </button>
          </span>
        </span>
        {(['rolling', 'weekly', 'monthly'] as const).map(key => <span className={css.sidebarWindow} key={key}>
          <span>{t(`usage_${key}`)}</span>
          <progress aria-label={t(`usage_${key}`)} max={100} value={usage ? Math.min(100, Math.max(0, usage[key].percent)) : 0}
            className={[key === 'rolling' ? css.progressRolling : key === 'weekly' ? css.progressWeekly : css.progressMonthly, usage ? usageLevel(usage[key]) : undefined].filter(Boolean).join(' ')} />
          <strong>{usage ? `${usage[key].percent}%` : failure ? '—' : '…'}</strong>
        </span>)}
        {failure ? <span className={css.sidebarStatus} role="status" title={failure.message}>{t('usageUnavailable')}</span> : null}
        {!failure && stale && current ? <span className={css.sidebarStatus} data-stale="">{t('usageStaleShort')}</span> : null}
        {readAnalytics ? <button type="button" className={css.sidebarHistory} aria-label={t('sidebarAnalytics')} aria-haspopup="dialog"
          onClick={() => { onAnalyticsOpenChange(true) }}>
          <ChartIcon /><span>{t('analyticsOpen')}</span><ChevronRight />
        </button> : null}
      </> : variant === 'sidebar-icon' ? <ChartIcon />
        : usage ? <UsageTriggerContent style={pillStyle} rolling={usage.rolling} weekly={usage.weekly} monthly={usage.monthly}
          rollingShort={t('usageRollingShort')} weekShort={t('usageWeekShort')} monthShort={t('usageMonthShort')}
          accountName={accounts.length > 0 ? accountName : undefined}
          stale={Boolean(failure || stale)} staleLabel={t('usageStaleShort')}
          fallback={Boolean(notice)} fallbackLabel={t('usageFallbackShort')} />
        : unavailableSegments}
    </Trigger>
    {!sidebar && open && <div className={css.panel} id={panelId} ref={panelRef} role="dialog"
      style={panelShiftX !== 0 ? { transform: `translateX(${panelShiftX}px)` } : undefined}
      aria-label={t('usageTitle')} aria-busy={refreshing} tabIndex={-1}>
      {/* Keep the surface separate from the scroller so its border stays fixed. */}
      <div className={css.material} aria-hidden="true" />
      <div className={css.body}>
      {accountsView ? <>
        <div className={css.panelHead}>
          <button type="button" className={css.back} aria-label={t('accountSwitchBack')}
            onClick={() => { setView('usage'); focusTrigger() }}>
            <ChevronLeft />
          </button>
          <strong>{t('accountSwitchTitle')}</strong>
        </div>
        <div className={css.list} role="listbox" aria-label={t('accountSwitchTitle')} aria-orientation="vertical"
          onKeyDown={event => {
            if (event.key === 'Escape') { event.stopPropagation(); setView('usage'); focusTrigger(); return }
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
          {' · '}{panelDateTime(notice.at, getLocale?.())}
        </p> : null}
        {failure ? <div className={css.warning} role="alert">
          <strong>{t('usageRefreshFailed')}</strong>
          <p>{failure.message ?? t('usageUnavailable')}</p>
          {usage ? <p>{t('usageStaleHint')}</p> : null}
        </div> : null}
        {failure ? <button type="button" className={css.retry} disabled={refreshing}
          onClick={() => { retry.current() }}>{t(refreshing ? 'usageRefreshing' : 'usageRetry')}</button> : null}
        {usage ? <div className={css.windows}>
          {(['rolling', 'weekly', 'monthly'] as const).map(key => <div className={css.win} key={key}>
            <div className={css.meta}>
              <span className={css.winLabel}>{t(`usage_${key}`)}</span>
              <span className={css.winReset}>{t('usageResets')} {panelDateTime(usage[key].resetsAt, getLocale?.())}</span>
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
            ? <span className={css.updated}>{t('usageLastUpdated')} {panelDateTime(current.updatedAt, getLocale?.())}</span>
            : <span className={css.updated} />}
          {current && !failure ? <button type="button" className={css.refresh} disabled={refreshing}
            onClick={() => { retry.current() }}>{t(refreshing ? 'usageRefreshing' : 'usageRefresh')}</button> : null}
        </div> : null}
      </>}
      </div>
    </div>}
  </span>
}
