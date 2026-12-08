/** Sidebar quota board (docked footer, floating card and collapsible compact floating pill). */
import css from './UsagePill.module.css'
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { RefObject } from 'react'
import { createPortal } from 'react-dom'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import {
  accountsOf,
  accountRefOf,
  DEFAULT_OPENCODE_GO_THEME,
  DEFAULT_SHOW_SIDEBAR_QUOTA,
  type GoAccount,
  type GoSessionAccount,
  type GoUsage,
  type OpencodeGoTheme,
} from '../contracts.ts'
import { AnalyticsDialog } from './AnalyticsDialog.tsx'
import { formatDateTime, themeStyle, useGoThemeTokens, type GoThemeTokens } from './presentation.ts'
import {
  fitsFloatingChrome,
  isSidebarQuotaFloating,
  SIDEBAR_QUOTA_VIEWPORT_MARGIN,
  sidebarQuotaTopMargin,
  sidebarQuotaViewport,
} from './sidebar-quota-placement.ts'
import {
  SidebarCollapseToggle,
  SidebarFloatingFrame,
  SidebarPlacementTitle,
  SidebarPlacementToggle,
  type SidebarPlacementChrome,
} from './SidebarFloatingFrame.tsx'
import {
  ChartIcon,
  ChevronDown,
  ChevronRight,
  RefreshIcon,
  ReturnIcon,
  Tick,
  usageLevel,
  useCredentialRevision,
  useQuotaPolling,
  useSettingsSnapshot,
  windowTone,
  worstTone,
  type QuotaSurfaceSharedProps,
  type SidebarCredentialReader,
} from './usage-shared.tsx'

/** A root sidebar entry receives its width mode from the host slot owner. */
export type SidebarQuotaProps = QuotaSurfaceSharedProps & {
  wide: boolean
  activeConversation?: SnapshotStore<{ id: string; account?: GoSessionAccount } | undefined>
  /** Which mount point renders this face: the footer or the root overlay. */
  surface?: 'docked' | 'overlay'
}

/** The standalone overlay mount omits the footer-only width mode. */
export type SidebarQuotaOverlayProps = Omit<SidebarQuotaProps, 'wide' | 'surface'>

type SidebarVariant = 'sidebar' | 'sidebar-icon'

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

/** Move keyboard focus to the newly active surface after a dock/float toggle unmounts the old one. */
function usePlacementFocusHandoff(
  focusToken: number,
  active: boolean,
  targetRef: RefObject<HTMLElement>,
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

function dragSurfaceProps(chrome: SidebarPlacementChrome | undefined, t: QuotaSurfaceSharedProps['t']) {
  if (chrome === undefined || !chrome.floating) return {}
  return {
    ...chrome.dragHandlers,
    'data-draggable': '',
    'data-dragging': chrome.dragging ? '' : undefined,
    tabIndex: 0,
    title: t('sidebarQuotaDragHandle'),
  }
}

function SidebarSetup({
  state, variant, t, appearanceTheme, openSettings, retry, navigationFailed, openPending, chrome, iconRef, rootRef,
}: {
  state: 'loading' | 'unconfigured' | 'failed'
  variant: SidebarVariant
  t: QuotaSurfaceSharedProps['t']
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
  if (chrome?.floating && chrome.collapsed) {
    return <span ref={rootRef} className={[css.root, css.sidebarRoot].join(' ')} data-wide="true" style={themeStyle(tokens)}>
      <div className={css.sidebarCompactPill} role="group" aria-label={t('usageTitle')} aria-busy={state === 'loading'}
        {...dragSurfaceProps(chrome, t)}>
        <span className={css.pillStatus} data-warning="" aria-hidden="true" />
        <strong className={css.sidebarCompactTitle}>OpenCode Go</strong>
        {state === 'loading' ? <span className={css.sidebarCompactMuted} role="status">{t('sidebarCredentialChecking')}</span> : null}
        {state === 'unconfigured' ? <button type="button" className={css.sidebarCompactAction} disabled={openPending}
          onClick={openSettings}>{t(openPending ? 'sidebarQuotaOpeningSettings' : 'sidebarQuotaConfigure')}</button> : null}
        {state === 'failed' ? <button type="button" className={css.sidebarCompactAction}
          onClick={retry}>{t('sidebarCredentialRetry')}</button> : null}
        <span className={css.sidebarCompactActions}>
          <SidebarCollapseToggle chrome={chrome} t={t} />
          <SidebarPlacementToggle chrome={chrome} t={t} />
        </span>
      </div>
    </span>
  }
  return <span ref={rootRef} className={[css.root, css.sidebarRoot].filter(Boolean).join(' ')} data-wide="true" style={themeStyle(tokens)}>
    <div className={css.sidebarCard} data-floating={chrome?.floating ? '' : undefined}
      role="group" aria-label={t('usageTitle')} aria-busy={state === 'loading'}>
      <span className={css.sidebarHead} {...dragSurfaceProps(chrome, t)}>
        <SidebarPlacementTitle />
        <span className={css.sidebarHeadRight}>
          <SidebarCollapseToggle chrome={chrome} t={t} />
          <SidebarPlacementToggle chrome={chrome} t={t} />
        </span>
      </span>
      <div className={css.sidebarCardBody}>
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
    </div>
  </span>
}

function SidebarAccountPicker({ accounts, activeRef, callingRef, accountName, t, fixed, tokens, onSelect, onReturnToMain }: {
  accounts: readonly GoAccount[]
  activeRef: string
  callingRef: string
  accountName: string
  t: QuotaSurfaceSharedProps['t']
  /** Portal a docked menu to the viewport so the host's clipped sidebar cannot scroll it into view. */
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

function SidebarQuotaCard({
  readUsage, readAnalytics, t, getLocale, accounts, activeRef, callingRef, analyticsOpen, onAnalyticsOpenChange,
  onViewAccount, variant, appearanceTheme, placementChrome, iconRef, rootRef,
}: {
  readUsage: (force?: boolean) => Promise<GoUsage>
  readAnalytics?: QuotaSurfaceSharedProps['readAnalytics']
  t: QuotaSurfaceSharedProps['t']
  getLocale?: () => string
  accounts: readonly GoAccount[]
  activeRef: string
  callingRef: string
  analyticsOpen: boolean
  onAnalyticsOpenChange: (open: boolean) => void
  onViewAccount?: (account?: GoAccount) => void
  variant: SidebarVariant
  appearanceTheme: OpencodeGoTheme
  placementChrome?: SidebarPlacementChrome
  iconRef: RefObject<HTMLButtonElement>
  rootRef: RefObject<HTMLSpanElement>
}) {
  const { current, usage, failure, stale, refreshing, refresh } = useQuotaPolling(readUsage, false)
  const tokens = useGoThemeTokens(appearanceTheme)
  const accountName = accounts.find(account => account.apiKeyEnv === activeRef)?.name || t('accountDefault')
  const staleUpdated = stale && !failure && current
    ? ` · ${t('usageLastUpdated')} ${formatDateTime(current.updatedAt, getLocale?.(), { hour: '2-digit', minute: '2-digit' })}`
    : ''
  const label = usage
    ? `${t('usageRollingShort')} ${usage.rolling.percent}% · ${t('usageWeekShort')} ${usage.weekly.percent}% · ${t('usage_monthly')} ${usage.monthly.percent}%${failure || stale ? ` · ${t('usageStaleShort')}` : ''}${staleUpdated}${accounts.length > 0 ? ` · ${accountName}` : ''}`
    : `${failure ? t('usageUnavailable') : '…'}${accounts.length > 0 ? ` · ${accountName}` : ''}`

  if (variant === 'sidebar' && placementChrome?.floating && placementChrome.collapsed) {
    const monthlyTone = usage ? windowTone(usage.monthly) : 'normal'
    const tone = worstTone(usage?.rolling, usage?.weekly, usage?.monthly)
    const warning = Boolean(failure || stale || tone !== 'normal')
    return <span className={[css.root, css.sidebarRoot].join(' ')} data-wide="true" ref={rootRef} style={themeStyle(tokens)}>
      <div className={css.sidebarCompactPill} role="group"
        aria-label={`${t('usageTitle')}: ${label}`}
        data-stale={failure || stale ? '' : undefined}
        {...dragSurfaceProps(placementChrome, t)}>
        <span className={css.pillStatus} data-warning={warning ? '' : undefined} data-level={failure || tone === 'limited' ? 'limited' : undefined} aria-hidden="true" />
        {usage ? <span className={css.sidebarCompactReading}>
          <span className={css.unit}>{t('usageRollingShort')} </span>
          <span className={css.valTone} data-level={windowTone(usage.rolling)}>{usage.rolling.percent}%</span>
          <span className={css.sep}> · </span>
          <span className={css.unit}>{t('usageWeekShort')} </span>
          <span className={css.valTone} data-level={windowTone(usage.weekly)}>{usage.weekly.percent}%</span>
          {monthlyTone !== 'normal' ? <span className={css.monthAlert} data-level={monthlyTone}>
            {' · '}{t('usageMonthShort')} {usage.monthly.percent}%
          </span> : null}
          {!failure && stale && current ? <span className={css.stale}> · {t('usageStaleShort')}</span> : null}
        </span> : <span className={css.sidebarCompactMuted}>
          {failure ? t('usageUnavailable') : '…'}
        </span>}
        {accounts.length > 1 ? <span className={css.sidebarCompactAccount} title={accountName}>{accountName}</span> : null}
        <span className={css.sidebarCompactActions}>
          <SidebarCollapseToggle chrome={placementChrome} t={t} />
          <SidebarPlacementToggle chrome={placementChrome} t={t} />
        </span>
      </div>
    </span>
  }

  const iconOpensHistory = variant === 'sidebar-icon' && readAnalytics !== undefined
  const Trigger = iconOpensHistory ? 'button' : 'span'
  return <span className={[css.root, css.sidebarRoot].join(' ')}
    data-wide={String(variant === 'sidebar')} ref={rootRef} style={themeStyle(tokens)}>
    <Trigger type={iconOpensHistory ? 'button' : undefined} role={!iconOpensHistory ? 'group' : undefined}
      ref={iconOpensHistory ? iconRef : undefined}
      className={variant === 'sidebar' ? css.sidebarCard : css.sidebarIcon}
      data-floating={placementChrome?.floating ? '' : undefined}
      aria-expanded={iconOpensHistory ? analyticsOpen : undefined}
      aria-haspopup={iconOpensHistory ? 'dialog' : undefined}
      data-stale={failure || stale ? '' : undefined}
      aria-label={iconOpensHistory ? t('sidebarAnalytics') : `${t('usageTitle')}: ${label}`} title={label}
      onClick={iconOpensHistory ? () => { onAnalyticsOpenChange(true) } : undefined}>
      {variant === 'sidebar' ? <>
        <span className={css.sidebarHead} {...dragSurfaceProps(placementChrome, t)}>
          <SidebarPlacementTitle />
          <span className={css.sidebarHeadRight}>
            {onViewAccount ? <SidebarAccountPicker accounts={accounts} activeRef={activeRef} callingRef={callingRef}
              accountName={accountName} fixed={placementChrome?.floating !== true} tokens={tokens}
              onSelect={onViewAccount} onReturnToMain={() => onViewAccount()} t={t} />
              : <span className={css.sidebarBadge} title={accountName}>{accounts.length ? accountName : 'Go'}</span>}
            <button type="button" className={css.sidebarRefresh} disabled={refreshing}
              aria-label={t(refreshing ? 'usageRefreshing' : 'usageRefresh')}
              title={t(refreshing ? 'usageRefreshing' : 'usageRefresh')}
              onClick={refresh}>
              <RefreshIcon />
            </button>
            <SidebarCollapseToggle chrome={placementChrome} t={t} />
            <SidebarPlacementToggle chrome={placementChrome} t={t} />
          </span>
        </span>
        <span className={css.sidebarCardBody}>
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
        </span>
      </> : <ChartIcon />}
    </Trigger>
  </span>
}

function SidebarQuotaBoard({
  settings, credentialChanges, readAccountUsage, openUsagePage, sessionId, sessionAccount,
  describeCredentials, openSettings, placement, variant, surface, ...props
}: QuotaSurfaceSharedProps & {
  variant: SidebarVariant
  surface: 'docked' | 'overlay'
}) {
  const config = useSettingsSnapshot(settings)
  const credentialRevision = useCredentialRevision(credentialChanges)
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

  const accounts = accountsOf(config.value ?? {})
  const defaultRef = accountRefOf(config.value ?? {})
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
  const viewedAccount = variant === 'sidebar' && readAccountUsage && view?.context === viewContext
    ? displayAccounts.find(account => account.id === view.id) : undefined
  const activeRef = viewedAccount?.apiKeyEnv ?? callingRef

  useEffect(() => {
    setView(previous => previous?.context === viewContext ? previous : undefined)
  }, [viewContext])
  useEffect(() => { setNavigationFailed(false) }, [openSettings])

  const explicitRef = displayAccounts.length ? activeRef : undefined
  const readSurfaceUsage = useCallback((force?: boolean) => explicitRef && readAccountUsage
    ? (force ? readAccountUsage(explicitRef, true) : readAccountUsage(explicitRef))
    : (force ? props.readUsage(true) : props.readUsage()), [explicitRef, readAccountUsage, props.readUsage])

  const openAnalytics = useCallback((next: boolean): void => {
    // Prefer the sidebar console page whenever its entry is registered; only
    // fall back to the standalone dialog when the page is unavailable.
    if (next && openUsagePage?.(activeRef) === true) return
    setAnalyticsOpen(next)
  }, [activeRef, openUsagePage])

  const readDialogQuota = useCallback((ref: string): Promise<GoUsage> => {
    if (readAccountUsage) return readAccountUsage(ref)
    if (ref === defaultRef) return props.readUsage()
    return Promise.reject(new Error('Quota is unavailable for the selected account'))
  }, [readAccountUsage, defaultRef, props.readUsage])

  const collapsed = placement !== undefined ? placementSnapshot?.collapsed === true : localCollapsed
  const setCollapsedState = useCallback((next: boolean): void => {
    if (placement !== undefined) placement.setCollapsed(next)
    else setLocalCollapsed(next)
  }, [placement])

  const openSettingsPage = useCallback(async (): Promise<void> => {
    const fail = (): void => {
      setNavigationFailed(true)
      // Expand a collapsed floating setup pill so the manual navigation notice is visible.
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
  const setupState = credentialState.status === 'failed' ? 'failed'
    : credentialState.status === 'unconfigured' ? 'unconfigured' : 'loading'

  const renderBoard = (chrome?: SidebarPlacementChrome) => credentialState.status === 'ready' ? <>
    <SidebarQuotaCard
      key={JSON.stringify([sessionId, config.value?.baseURL, config.value?.proxyURL, credentialRevision, displayAccounts.map(a => [a.id, a.apiKeyEnv])])}
      readUsage={readSurfaceUsage}
      readAnalytics={props.readAnalytics}
      t={props.t}
      getLocale={props.getLocale}
      accounts={displayAccounts}
      activeRef={activeRef}
      callingRef={callingRef}
      analyticsOpen={analyticsOpen}
      onAnalyticsOpenChange={openAnalytics}
      onViewAccount={variant === 'sidebar' && readAccountUsage && displayAccounts.length > 1
        ? account => { setView(account && account.apiKeyEnv !== callingRef ? { id: account.id, context: viewContext } : undefined) }
        : undefined}
      variant={variant}
      appearanceTheme={appearanceTheme}
      placementChrome={chrome}
      iconRef={iconRef}
      rootRef={rootRef} />
    {props.readAnalytics ? <AnalyticsDialog open={analyticsOpen} onClose={() => { setAnalyticsOpen(false) }}
      analyticsReady={props.analyticsReady}
      readAnalytics={props.readAnalytics} exportAnalytics={props.exportAnalytics} readQuota={readDialogQuota}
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

export function SidebarQuota({ wide, activeConversation, ...props }: SidebarQuotaProps) {
  const active = useSyncExternalStore(activeConversation?.subscribe ?? noSubscription,
    activeConversation?.getSnapshot ?? noConversation, activeConversation?.getSnapshot ?? noConversation)
  return <SidebarQuotaBoard {...props} sessionId={active?.id} sessionAccount={active?.account}
    variant={wide ? 'sidebar' : 'sidebar-icon'} surface="docked" />
}

/** The root overlay face: expanded or collapsed compact pill, sharing the footer's state. */
export function SidebarQuotaOverlay({ activeConversation, ...props }: SidebarQuotaOverlayProps) {
  const active = useSyncExternalStore(activeConversation?.subscribe ?? noSubscription,
    activeConversation?.getSnapshot ?? noConversation, activeConversation?.getSnapshot ?? noConversation)
  return <SidebarQuotaBoard {...props} sessionId={active?.id} sessionAccount={active?.account}
    variant="sidebar" surface="overlay" />
}
