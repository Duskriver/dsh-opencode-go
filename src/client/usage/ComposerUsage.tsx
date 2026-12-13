import css from './ComposerUsage.module.css'
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import {
  accountsOf,
  accountRefOf,
  DEFAULT_OPENCODE_GO_THEME,
  DEFAULT_SHOW_COMPOSER_USAGE,
  type AnalyticsReport,
  type GoSessionAccount,
  type SessionUsageReport,
} from '../../shared/contracts.ts'
import { GoMark } from '../GoMark.tsx'
import { formatDateTime, themeStyle, useGoThemeTokens } from '../presentation.ts'
import { useAccountHistory, utcToday } from './use-account-history.ts'
import { AnalyticsDialog, cacheHitRateOf, dayText, historyMoney, historyNumber, useAnalyticsReady } from './AnalyticsDialog.tsx'
import {
  ChartIcon,
  ChevronDown,
  ChevronRight,
  RefreshIcon,
  useCredentialRevision,
  useSettingsSnapshot,
  useSidebarCredentials,
  type QuotaSurfaceSharedProps,
  type SidebarCredentialReader,
} from './usage-shared.tsx'

export interface ComposerUsageProps extends QuotaSurfaceSharedProps {
  activeConversation?: SnapshotStore<{ id: string; account?: GoSessionAccount } | undefined>
  sessionId: string
  readSessionUsage: (sessionId: string) => Promise<SessionUsageReport>
  describeCredentials?: SidebarCredentialReader
  openSettings?: () => boolean | Promise<boolean>
}

type ComposerTab = 'session' | 'today'

const noSubscription = () => () => {}
const noConversation = () => undefined

function compactNumber(value: string | number, locale?: string): string {
  const number = typeof value === 'string' ? Number(value) : value
  if (!Number.isFinite(number)) return '—'
  try {
    return new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 }).format(number)
  } catch { return String(number) }
}

function BarSpark({ values, label }: { values: readonly number[]; label: string }) {
  const max = values.reduce((top, value) => value > top ? value : top, 0)
  if (max <= 0) return null
  return <span className={css.spark} role="img" aria-label={label}>
    {values.map((value, index) => <span key={index} title={String(value)}>
      <i style={{ height: `${Math.max(value === 0 ? 0 : 4, value / max * 100)}%` }} />
    </span>)}
  </span>
}

function CostLine({ microCents, complete, t, locale }: {
  microCents?: number
  complete: boolean
  t: ComposerUsageProps['t']
  locale?: string
}) {
  if (microCents === undefined) return <small>{t('composerUsageNoCost')}</small>
  return <span className={css.costLine}>
    <strong>{historyMoney(String(microCents), locale)}</strong>
    <small>{complete ? t('composerUsageEstimateHint') : t('composerUsagePartialCost')}</small>
  </span>
}

function SessionPanel({ report, t, locale }: { report: SessionUsageReport; t: ComposerUsageProps['t']; locale?: string }) {
  const totals = report.totals
  const cacheBase = totals.inputTokens + totals.cacheReadTokens + totals.cacheWriteTokens
  const cacheHit = cacheBase === 0 ? undefined : totals.cacheReadTokens / cacheBase * 100
  const turnValues = report.byTurn.map(row => row.tokens)
  if (report.requests === 0) {
    return <div className={css.empty}><ChartIcon /><p>{t('composerUsageNoGo')}</p><small>{t('composerUsageSessionSource')}</small></div>
  }
  return <>
    <div className={css.hero}>
      <span className={css.heroLabel}>{t('composerUsageTotal')}</span>
      <strong>{compactNumber(totals.tokens, locale)}<small>tok</small></strong>
      <CostLine microCents={report.costMicroCents} complete={report.costComplete} t={t} locale={locale} />
    </div>
    <div className={css.metricGrid}>
      <span><small>{t('composerUsageRequests')}</small><strong>{historyNumber(String(report.requests), locale)}</strong></span>
      <span><small>{t('composerUsageTurns')}</small><strong>{historyNumber(String(report.turns), locale)}</strong></span>
      <span><small>{t('composerUsageCacheHit')}</small><strong>{cacheHit === undefined ? '—' : `${cacheHit.toFixed(1)}%`}</strong></span>
    </div>
    <div className={css.infoRows}>
      <span><small>{t('composerUsageUncachedInput')}</small><strong>{historyNumber(String(totals.inputTokens), locale, true)}</strong></span>
      <span><small>{t('composerUsageCacheRead')}</small><strong>{historyNumber(String(totals.cacheReadTokens), locale, true)}</strong></span>
      <span><small>{t('composerUsageCacheWrite')}</small><strong>{historyNumber(String(totals.cacheWriteTokens), locale, true)}</strong></span>
      <span><small>{t('composerUsageOutput')}</small><strong>{historyNumber(String(totals.outputTokens), locale, true)}</strong></span>
      {totals.reasoningTokens > 0 ? <span><small>{t('composerUsageReasoning')}</small><strong>{historyNumber(String(totals.reasoningTokens), locale, true)}</strong></span> : null}
      {report.startedAt !== undefined ? <span><small>{t('composerUsageSessionStart')}</small><strong>{formatDateTime(report.startedAt, locale, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</strong></span> : null}
    </div>
    {turnValues.length > 1 ? <div className={css.turnBlock}>
      <span className={css.turnHead}><span>{t('composerUsagePerTurn')}</span><small>{report.byTurn[0]!.turn}–{report.byTurn.at(-1)!.turn}</small></span>
      <BarSpark values={turnValues} label={t('composerUsagePerTurn')} />
    </div> : null}
    <p className={css.note}>{t('composerUsageNotAdditive')}</p>
  </>
}

function TodayPanel({ report, loading, failure, onRetry, t, locale }: {
  report: AnalyticsReport | null
  loading: boolean
  failure: unknown
  onRetry: () => void
  t: ComposerUsageProps['t']
  locale?: string
}) {
  if (failure) {
    return <div className={css.error} role="alert">
      <span>{t('composerUsageUnavailable')}</span>
      <button type="button" onClick={onRetry}>{t('composerUsageRetry')}</button>
    </div>
  }
  if (loading && report === null) return <div className={css.empty} role="status"><span className={css.spinner} /><p>{t('composerUsageLoading')}</p></div>
  if (report === null) return <div className={css.empty}><ChartIcon /><p>{t('composerUsageUnavailable')}</p></div>
  const today = report.byDay.find(row => row.day === utcToday())
  if (today === undefined) return <div className={css.empty}><ChartIcon /><p>{t('composerUsageTodayEmpty')}</p></div>
  const maximum = Math.max(1, ...report.byDay.map(row => Number(row.tokens)))
  const hasInput = BigInt(today.inputTokens) + BigInt(today.cacheReadTokens) + BigInt(today.cacheWriteTokens) > 0n
  return <>
    <div className={css.hero}>
      <span className={css.heroLabel}>{t('composerUsageTodayTab')} · <small>UTC</small></span>
      <strong>{compactNumber(today.tokens, locale)}<small>tok</small></strong>
      <span className={css.costLine}>
        <strong>{historyMoney(today.costMicroCents, locale)}</strong>
        <small>{t('composerUsageOfficialCost')}</small>
      </span>
    </div>
    <div className={css.metricGrid}>
      <span><small>{t('composerUsageRequests')}</small><strong>{historyNumber(today.requests, locale)}</strong></span>
      <span><small>{t('composerUsageCacheHit')}</small><strong>{hasInput ? cacheHitRateOf(today).toFixed(1) + '%' : '—'}</strong></span>
      <span><small>{t('composerUsageLast7')}</small><strong>{historyNumber(String(report.totals.tokens), locale, true)}</strong></span>
    </div>
    <div className={css.turnBlock}>
      <span className={css.turnHead}><span>{t('composerUsageLast7')}</span><small>UTC</small></span>
      <div className={css.todayBars}>
        {report.byDay.map(row => <span key={row.day} title={`${dayText(row.day, locale)} · ${historyNumber(row.tokens, locale)}`}>
          <i style={{ height: `${Math.max(Number(row.tokens) === 0 ? 0 : 4, Number(row.tokens) / maximum * 100)}%` }} />
          <small>{dayText(row.day, locale)}</small>
        </span>)}
      </div>
    </div>
    <p className={css.note}>{t('composerUsageTodayHint')}</p>
  </>
}

export function ComposerUsage({
  settings, sessionId, activeConversation, readSessionUsage, readAnalytics, analyticsReady, ...props
}: ComposerUsageProps) {
  const config = useSettingsSnapshot(settings)
  const panelId = useId()
  const credentialRevision = useCredentialRevision(props.credentialChanges)
  const active = useSyncExternalStore(activeConversation?.subscribe ?? noSubscription,
    activeConversation?.getSnapshot ?? noConversation, activeConversation?.getSnapshot ?? noConversation)
  const sessionAccount = active?.id === sessionId ? active.account : undefined
  const appearanceTheme = config.value?.appearanceTheme ?? DEFAULT_OPENCODE_GO_THEME
  const tokens = useGoThemeTokens(appearanceTheme)
  const locale = props.getLocale?.()
  const enabled = config.status === 'ready' && config.value?.enabled !== false
    && (config.value?.showComposerUsage ?? DEFAULT_SHOW_COMPOSER_USAGE)
  const accounts = accountsOf(config.value ?? {})
  const defaultRef = accountRefOf(config.value ?? {})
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
  const [sessionRevision, setSessionRevision] = useState(0)
  const [position, setPosition] = useState<{ left: number; top?: number; bottom?: number; width: number; maxHeight: number }>(
    { left: 12, bottom: 0, width: 340, maxHeight: 420 },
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
    const load = (manual = false) => {
      if (busy || (!manual && document.visibilityState === 'hidden')) return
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
      }).finally(() => {
        busy = false
        if (alive) setSessionLoading(false)
      })
    }
    load()
    const timer = setInterval(() => { load() }, 6000)
    const visible = () => { load() }
    document.addEventListener('visibilitychange', visible)
    return () => {
      alive = false
      clearInterval(timer)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [configured, enabled, sessionId, sessionRevision])

  const close = (restoreFocus = false): void => {
    cancelHover()
    setPinned(false)
    setPreview(false)
    if (restoreFocus) focusTrigger()
  }

  useLayoutEffect(() => {
    if (!open) return
    const place = (): void => {
      const trigger = triggerRef.current
      if (trigger === null || typeof window === 'undefined') return
      const rect = trigger.getBoundingClientRect()
      const width = Math.min(340, Math.max(0, window.innerWidth - 24))
      const left = Math.max(12, Math.min(window.innerWidth - width - 12, rect.left + rect.width / 2 - width / 2))
      const above = rect.top - 21
      const below = window.innerHeight - rect.bottom - 21
      const flip = above < 240 && below > above
      const maxHeight = Math.max(0, Math.min(560, flip ? below : above))
      const anchor = flip ? { top: Math.max(12, rect.bottom + 9) }
        : { bottom: Math.max(12, window.innerHeight - rect.top + 9) }
      setPosition({ left, ...anchor, width, maxHeight })
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    if (pinned && !panelRef.current?.contains(document.activeElement)) panelRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus({ preventScroll: true })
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
    const label = credentialState.status === 'loading' ? props.t('sidebarCredentialChecking')
      : credentialState.status === 'failed' ? props.t('sidebarCredentialRetry') : props.t('composerUsageUnconfigured')
    return <span className={css.root} ref={rootRef} style={themeStyle(tokens)}>
      <button type="button" className={css.trigger} aria-label={label} title={label}
        onClick={() => {
          if (credentialState.status === 'failed') setCredentialRetry(value => value + 1)
          else void props.openSettings?.()
        }}>
        <GoMark size={14} className={css.logo} />
        <span className={css.label}>{credentialState.status === 'unconfigured'
          ? props.t('composerUsageUnconfigured') : label}</span>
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
      onPointerDown={() => { cancelHover(); setPinned(true) }} id={panelId} className={css.panel} role="dialog" aria-label={props.t('composerUsageTitle')}
      tabIndex={-1} style={{ ...themeStyle(tokens), ...position }}>
      <div className={css.panelHead}>
        <span className={css.panelBrand}><GoMark size={16} className={css.logo} /><strong>{props.t('composerUsageTitle')}</strong></span>
        <span className={css.panelHeadRight}>
          <span className={css.accountChip} title={accountName}>{accountName}</span>
          <button type="button" className={css.iconButton}
            aria-label={props.t(refreshing ? 'usageRefreshing' : 'composerUsageRefresh')}
            title={props.t(refreshing ? 'usageRefreshing' : 'composerUsageRefresh')}
            disabled={refreshing}
            onClick={() => { if (tab === 'today') refreshToday(); else setSessionRevision(value => value + 1) }}>
            <RefreshIcon />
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
        <button type="button" role="tab" data-tab="session" aria-selected={tab === 'session'}
          tabIndex={tab === 'session' ? 0 : -1} onClick={() => { setTab('session') }}>
          {props.t('composerUsageSessionTab')}
        </button>
        <button type="button" role="tab" data-tab="today" aria-selected={tab === 'today'}
          tabIndex={tab === 'today' ? 0 : -1} onClick={() => { setTab('today') }}>
          {props.t('composerUsageTodayTab')} <small>UTC</small>
        </button>
      </div>
      <div className={css.panelBody} aria-busy={tab === 'session' ? sessionLoading : todayLoading}>
        {tab === 'session'
          ? currentFailure
            ? <div className={css.error} role="alert">
              <span>{props.t('composerUsageUnavailable')}</span>
              <button type="button" onClick={() => {
                setReport(null); setSessionFailure(null); setSessionRevision(value => value + 1)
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
          <ChartIcon /><span>{props.t('composerUsageOpenDetails')}</span><ChevronRight />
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
          setPinned(true)
        }
      }}
      onClick={() => { cancelHover(); if (pinned) close(true); else setPinned(true) }}>
      <GoMark size={14} className={css.logo} />
      <span className={css.label}>{props.t('composerUsageLabel')}</span>
      {currentReport
        ? <><strong className={css.value}>{compactNumber(currentReport.totals.tokens, locale)}</strong><span className={css.unit}>tok</span></>
        : <span className={css.value}>{currentFailure ? props.t('composerUsageUnavailable') : '…'}</span>}
      {currentReport?.costMicroCents !== undefined
        ? <span className={css.cost} title={props.t(currentReport.costComplete ? 'composerUsageEstimateHint' : 'composerUsagePartialCost')}>
          · ≈ {historyMoney(String(currentReport.costMicroCents), locale)}{currentReport.costComplete ? '' : '*'}
        </span> : null}
      <ChevronDown />
    </button>
    {panel}
    {details && readAnalytics ? <AnalyticsDialog open onClose={() => { setDetails(false); focusTrigger() }}
      analyticsReady={analyticsReady} readAnalytics={readAnalytics} exportAnalytics={props.exportAnalytics}
      readQuota={props.readAccountUsage} accounts={accounts} activeRef={callingRef} contextKey={identity}
      theme={appearanceTheme} t={props.t} getLocale={props.getLocale} /> : null}
  </span>
}
