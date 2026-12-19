import css from './ComposerUsage.module.css'
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import {
  enabledAccounts,
  previewRefOf,
  DEFAULT_OPENCODE_GO_THEME,
  DEFAULT_SHOW_COMPOSER_USAGE,
  type GoSessionAccount,
  type SessionUsageReport,
} from '../../shared/contracts.ts'
import { GoRowIcon } from '../GoMark.tsx'
import type { WatchSessionUsage } from '../remotes.ts'
import { formatDateTime, dayText } from '../format.ts'
import { themeStyle } from '../theme/tokens.ts'
import { HostSchemeProvider, useGoThemeTokens } from '../theme/host-scheme.ts'
import { type DailyReport, useAccountHistory, utcToday } from './use-account-history.ts'
import { AnalyticsDialog } from './AnalyticsDialog.tsx'
import { cacheHitRateOf, historyMoney, historyNumber } from '../../shared/formatters.ts'
import { useAnalyticsReady } from './analytics-data.ts'
import {
  ChartIcon,
  ChevronRight,
  formatTranslated,
  RefreshIcon,
  useUsageRevision,
  useSettingsSnapshot,
  useSidebarCredentials,
  type QuotaSurfaceSharedProps,
  type SidebarCredentialReader,
} from './usage-shared.tsx'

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

const noSubscription = () => () => {}
const noConversation = () => undefined

function compactNumber(value: string | number, locale?: string): string {
  const number = typeof value === 'string' ? Number(value) : value
  if (!Number.isFinite(number)) return '—'
  try {
    return new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 }).format(number)
  } catch { return String(number) }
}

function BarSpark({ turns, label, t, locale, activeIndex, onActiveIndex }: {
  turns: readonly { turn: number; tokens: number }[]
  label: string
  t: ComposerUsageProps['t']
  locale?: string
  activeIndex: number | null
  onActiveIndex: (index: number | null) => void
}) {
  const max = turns.reduce((top, row) => row.tokens > top ? row.tokens : top, 0)
  if (max <= 0) return null
  return <div className={css.spark} role="img" aria-label={label} onPointerLeave={() => { onActiveIndex(null) }}>
    {turns.map((row, index) => {
      const text = `${formatTranslated(t, 'composerUsageTurnLabel', { turn: row.turn })} · ${compactNumber(row.tokens, locale)}`
      return <button key={row.turn} type="button" className={css.barButton} title={text} aria-label={text}
        data-latest={index === turns.length - 1 ? '' : undefined}
        data-active={activeIndex === index ? '' : undefined}
        onPointerEnter={() => { onActiveIndex(index) }}
        onFocus={() => { onActiveIndex(index) }}
        onBlur={() => { onActiveIndex(null) }}>
        {row.tokens === 0
          ? <em className={css.zeroDot} aria-hidden="true" />
          : <i style={{ height: `${Math.max(4, row.tokens / max * 100)}%` }} />}
      </button>
    })}
  </div>
}

function CostHero({ microCents, complete, t, locale }: {
  microCents?: number
  complete: boolean
  t: ComposerUsageProps['t']
  locale?: string
}) {
  if (microCents === undefined) {
    return <span className={css.heroRight}><small className={css.costSub}>{t('composerUsageNoCost')}</small></span>
  }
  return <span className={css.heroRight}>
    <strong className={css.costPill}>≈ {historyMoney(String(microCents), locale)}{complete ? '' : '*'}</strong>
    <small className={css.costSub}>{complete ? t('composerUsageEstimateHint') : t('composerUsagePartialCost')}</small>
  </span>
}

function SessionPanel({ report, t, locale }: { report: SessionUsageReport; t: ComposerUsageProps['t']; locale?: string }) {
  const [activeTurn, setActiveTurn] = useState<number | null>(null)
  useEffect(() => { setActiveTurn(null) }, [report.sessionId, report.byTurn.length])
  const totals = report.totals
  const cacheBase = totals.inputTokens + totals.cacheReadTokens + totals.cacheWriteTokens
  const cacheHit = cacheBase === 0 ? undefined : totals.cacheReadTokens / cacheBase * 100
  if (report.requests === 0) {
    return <div className={css.empty}><ChartIcon className={css.emptyIcon} /><p>{t('composerUsageNoGo')}</p><small>{t('composerUsageSessionSource')}</small></div>
  }
  const turns = report.byTurn
  const inspected = activeTurn !== null ? turns[activeTurn] : turns.at(-1)
  return <>
    <div className={css.heroCard}>
      <span className={css.heroLeft}>
        <span className={css.heroLabel}><span className={css.scopeDot} aria-hidden="true" />{t('composerUsageTotal')}</span>
        <strong className={css.heroValue}>{compactNumber(totals.tokens, locale)}<small>tok</small></strong>
      </span>
      <CostHero microCents={report.costMicroCents} complete={report.costComplete} t={t} locale={locale} />
    </div>
    <div className={css.metricGrid}>
      <span><small>{t('composerUsageRequests')}</small><strong>{historyNumber(String(report.requests), locale)}</strong></span>
      <span><small>{t('composerUsageTurns')}</small><strong>{historyNumber(String(report.turns), locale)}</strong></span>
      <span><small>{t('composerUsageCacheHit')}</small><strong>{cacheHit === undefined ? '—' : `${cacheHit.toFixed(1)}%`}</strong></span>
    </div>
    <div className={css.infoRows}>
      <span><small>{t('composerUsageUncachedInput')}</small><strong>{historyNumber(String(totals.inputTokens), locale, true)}</strong></span>
      <span><small>{t('composerUsageOutput')}</small><strong>{historyNumber(String(totals.outputTokens), locale, true)}</strong></span>
      <span><small>{t('composerUsageCacheRead')}</small><strong>{historyNumber(String(totals.cacheReadTokens), locale, true)}</strong></span>
      <span><small>{t('composerUsageCacheWrite')}</small><strong>{historyNumber(String(totals.cacheWriteTokens), locale, true)}</strong></span>
      {totals.reasoningTokens > 0 ? <span><small>{t('composerUsageReasoning')}</small><strong>{historyNumber(String(totals.reasoningTokens), locale, true)}</strong></span> : null}
      {report.startedAt !== undefined ? <span><small>{t('composerUsageSessionStart')}</small><strong>{formatDateTime(report.startedAt, locale, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</strong></span> : null}
    </div>
    {turns.length > 1 ? <div className={css.turnBlock}>
      <span className={css.turnHead}>
        <span>{t('composerUsagePerTurn')}</span>
        {inspected ? <small className={css.turnReadout}>
          {formatTranslated(t, 'composerUsageTurnLabel', { turn: inspected.turn })} · {compactNumber(inspected.tokens, locale)}
        </small> : null}
      </span>
      <BarSpark turns={turns} label={t('composerUsagePerTurn')} t={t} locale={locale}
        activeIndex={activeTurn} onActiveIndex={setActiveTurn} />
      <span className={css.chartAxis}>
        <span>{formatTranslated(t, 'composerUsageTurnLabel', { turn: turns[0]!.turn })}</span>
        {turns.length > 2 ? <span>{formatTranslated(t, 'composerUsageTurnLabel', { turn: turns[Math.floor(turns.length / 2)]!.turn })}</span> : <span />}
        <span>{formatTranslated(t, 'composerUsageTurnLabel', { turn: turns.at(-1)!.turn })}</span>
      </span>
    </div> : null}
    <p className={css.note}>{t('composerUsageNotAdditive')}</p>
  </>
}

function TodayPanel({ report, loading, failure, onRetry, t, locale }: {
  report: DailyReport | null
  loading: boolean
  failure: unknown
  onRetry: () => void
  t: ComposerUsageProps['t']
  locale?: string
}) {
  const [activeDay, setActiveDay] = useState<number | null>(null)
  useEffect(() => { setActiveDay(null) }, [report])
  if (failure) {
    return <div className={css.error} role="alert">
      <span>{t('composerUsageUnavailable')}</span>
      <button type="button" onClick={onRetry}>{t('composerUsageRetry')}</button>
    </div>
  }
  if (loading && report === null) return <div className={css.empty} role="status"><span className={css.spinner} /><p>{t('composerUsageLoading')}</p></div>
  if (report === null) return <div className={css.empty}><ChartIcon className={css.emptyIcon} /><p>{t('composerUsageUnavailable')}</p></div>
  const today = report.byDay.find(row => row.day === utcToday())
  if (today === undefined) return <div className={css.empty}><ChartIcon className={css.emptyIcon} /><p>{t('composerUsageTodayEmpty')}</p></div>
  const maximum = Math.max(1, ...report.byDay.map(row => Number(row.tokens)))
  const hasInput = BigInt(today.inputTokens) + BigInt(today.cacheReadTokens) + BigInt(today.cacheWriteTokens) > 0n
  const inspected = activeDay !== null ? report.byDay[activeDay] : report.byDay.at(-1)
  return <>
    <div className={css.heroCard}>
      <span className={css.heroLeft}>
        <span className={css.heroLabel}><span className={`${css.scopeDot} ${css.scopeToday}`} aria-hidden="true" />{t('composerUsageTodayTab')} · <small>UTC</small></span>
        <strong className={css.heroValue}>{compactNumber(today.tokens, locale)}<small>tok</small></strong>
      </span>
      <span className={css.heroRight}>
        <strong className={css.costPill}>{historyMoney(today.costMicroCents, locale)}</strong>
        <small className={css.costSub}>{t('composerUsageOfficialCost')}</small>
      </span>
    </div>
    <div className={css.metricGrid}>
      <span><small>{t('composerUsageRequests')}</small><strong>{historyNumber(today.requests, locale)}</strong></span>
      <span><small>{t('composerUsageCacheHit')}</small><strong>{hasInput ? cacheHitRateOf(today).toFixed(1) + '%' : '—'}</strong></span>
      <span><small>{t('composerUsageLast7')}</small><strong>{historyNumber(String(report.totals.tokens), locale, true)}</strong></span>
    </div>
    <div className={css.turnBlock}>
      <span className={css.turnHead}>
        <span>{t('composerUsageLast7')}</span>
        {inspected ? <small className={css.turnReadout}>
          {dayText(inspected.day, locale)} · {compactNumber(inspected.tokens, locale)}
        </small> : <small>UTC</small>}
      </span>
      <div className={css.todayBars} onPointerLeave={() => { setActiveDay(null) }}>
        {report.byDay.map((row, index) => {
          const tokens = Number(row.tokens)
          const label = `${dayText(row.day, locale)} · ${historyNumber(row.tokens, locale)}`
          return <button key={row.day} type="button" className={css.barButton} title={label} aria-label={label}
            data-latest={index === report.byDay.length - 1 ? '' : undefined}
            data-active={activeDay === index ? '' : undefined}
            onPointerEnter={() => { setActiveDay(index) }}
            onFocus={() => { setActiveDay(index) }}
            onBlur={() => { setActiveDay(null) }}>
            {tokens === 0
              ? <em className={css.zeroDot} aria-hidden="true" />
              : <i style={{ height: `${Math.max(4, tokens / maximum * 100)}%` }} />}
          </button>
        })}
      </div>
      <span className={css.chartAxis}>
        <span>{dayText(report.byDay[0]!.day, locale)}</span>
        {report.byDay.length > 2 ? <span>{dayText(report.byDay[Math.floor(report.byDay.length / 2)]!.day, locale)}</span> : <span />}
        <span>{dayText(report.byDay.at(-1)!.day, locale)}</span>
      </span>
    </div>
    <p className={css.note}>{t('composerUsageTodayHint')}</p>
  </>
}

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
  const appearanceTheme = config.value?.appearanceTheme ?? DEFAULT_OPENCODE_GO_THEME
  const tokens = useGoThemeTokens(appearanceTheme)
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
      const rect = trigger.getBoundingClientRect()
      const width = Math.min(340, Math.max(0, window.innerWidth - 24))
      const left = Math.max(12, Math.min(window.innerWidth - width - 12, rect.left + rect.width / 2 - width / 2))
      const above = rect.top - 21
      const below = window.innerHeight - rect.bottom - 21
      const flip = above < 240 && below > above
      const maxHeight = Math.max(0, Math.min(560, flip ? below : above))
      const height = Math.min(COMPOSER_PANEL_HEIGHT, maxHeight)
      const anchor = flip ? { top: Math.max(12, rect.bottom + 9) }
        : { bottom: Math.max(12, window.innerHeight - rect.top + 9) }
      setPosition({ left, ...anchor, width, height, maxHeight })
    }
    place()
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(place) : undefined
    if (root) observer?.observe(root)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [open])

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
      const target = event.target as Node
      if (rootRef.current?.contains(target) || panelRef.current?.contains(target)) return
      close(false)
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

  const refreshing = tab === 'today' ? todayLoading : sessionLoading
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
            onClick={() => { if (tab === 'today') refreshToday(); else refreshSession.current() }}>
            <RefreshIcon className={css.refreshIcon} />
          </button>
        </span>
      </div>
      <div className={css.tabs} role="tablist" aria-label={props.t('composerUsageTitle')}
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
          {props.t('composerUsageSessionTab')}
        </button>
        <button id={`${panelId}-tab-today`} type="button" role="tab" data-tab="today" aria-selected={tab === 'today'}
          tabIndex={tab === 'today' ? 0 : -1} onClick={() => { setTab('today') }}>
          {props.t('composerUsageTodayTab')} <small>UTC</small>
        </button>
      </div>
      <div className={css.panelBody} role="tabpanel" aria-labelledby={`${panelId}-tab-${tab}`} aria-busy={tab === 'session' ? sessionLoading : todayLoading}>
        {tab === 'session'
          ? currentFailure
            ? <div className={css.error} role="alert">
              <span>{props.t('composerUsageUnavailable')}</span>
              <button type="button" onClick={() => {
                setReport(null); setSessionFailure(null); refreshSession.current()
              }}>{props.t('composerUsageRetry')}</button>
            </div>
            : currentReport === null
              ? <div className={css.empty} role="status"><span className={css.spinner} /><p>{props.t('composerUsageLoading')}</p></div>
              : <SessionPanel report={currentReport} t={props.t} locale={locale} />
          : <TodayPanel report={todayReport} loading={todayLoading} failure={todayError}
            onRetry={refreshToday}
            t={props.t} locale={locale} />}
      </div>
      <div className={css.panelFoot}>
        {props.openUsagePage || readAnalytics ? <button type="button" className={css.details} onClick={openDetails}>
          <ChartIcon className={css.detailsIcon} /><span>{props.t('composerUsageOpenDetails')}</span><ChevronRight className={css.detailsChevron} />
        </button> : <span />}
        {tab === 'session' ? <small>{props.t('composerUsageSessionSource')}</small> : null}
      </div>
    </div>, document.body) : null

  return <span className={css.root} ref={rootRef} style={themeStyle(tokens)}>
    <button type="button" ref={triggerRef} className={css.trigger}
      aria-expanded={open} aria-haspopup="dialog" aria-controls={open ? panelId : undefined}
      data-stale={currentFailure ? '' : undefined}
      aria-label={`${props.t('composerUsageTitle')}: ${currentReport
        ? `${props.t('composerUsageLabel')} ${compactNumber(currentReport.totals.tokens, locale)} tok`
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
      <span className={css.label}>{props.t('composerUsageLabel')}</span>
      {currentReport
        ? <strong className={css.value}>{compactNumber(currentReport.totals.tokens, locale)}</strong>
        : <span className={css.value}>{currentFailure ? props.t('composerUsageUnavailable') : '…'}</span>}
      {currentReport?.costMicroCents !== undefined
        ? <span className={css.cost} title={props.t(currentReport.costComplete ? 'composerUsageEstimateHint' : 'composerUsagePartialCost')}>
          · ≈{historyMoney(String(currentReport.costMicroCents), locale)}{currentReport.costComplete ? '' : '*'}
        </span> : null}
    </button>
    {panel}
    {details && readAnalytics ? <AnalyticsDialog open onClose={() => { setDetails(false); focusTrigger() }}
      analyticsReady={analyticsReady} readAnalytics={readAnalytics}
      usageStore={props.usageStore} accounts={accounts} activeRef={callingRef} contextKey={identity}
      theme={appearanceTheme} t={props.t} getLocale={props.getLocale} /> : null}
  </span>
}
