import { remainingPercent, windowTone, worstTone } from '../../shared/formatters.ts'
import shared from './UsagePill.module.css'
import css from './SidebarQuota.module.css'
import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react'
import { USAGE_WINDOWS, type AccountPoolStatus, type GoAccount, type GoUsage, type OpencodeGoTheme } from '../../shared/contracts.ts'
import { formatDateTime } from '../format.ts'
import { themeStyle } from '../theme/tokens.ts'
import { useGoThemeTokens } from '../theme/host-scheme.ts'
import {
  SidebarCollapseToggle,
  SidebarPlacementTitle,
  SidebarPlacementToggle,
  type SidebarPlacementChrome,
} from './SidebarFloatingFrame.tsx'
import {
  ChartIcon,
  ChevronRight,
  RefreshIcon,
  useQuotaPolling,
  useUsageRevision,
  type QuotaSurfaceSharedProps,
} from './usage-shared.tsx'
import { SidebarAccountPicker } from './SidebarAccountPicker.tsx'

export type SidebarVariant = 'sidebar' | 'sidebar-icon'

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

export function SidebarSetup({
  state, variant, t, appearanceTheme, openSettings, retry, navigationFailed, openPending, chrome, iconRef, rootRef,
}: {
  state: 'loading' | 'unconfigured' | 'failed' | 'paused'
  variant: SidebarVariant
  t: QuotaSurfaceSharedProps['t']
  appearanceTheme: OpencodeGoTheme
  openSettings?: () => void
  retry: () => void
  navigationFailed: boolean
  openPending: boolean
  chrome?: SidebarPlacementChrome
  iconRef: RefObject<HTMLButtonElement | null>
  rootRef: RefObject<HTMLSpanElement | null>
}) {
  const tokens = useGoThemeTokens(appearanceTheme)
  if (variant === 'sidebar-icon') {
    if (state === 'loading') {
      return <span ref={rootRef} className={shared.root} style={themeStyle(tokens)}>
        <span className={[css.sidebarIcon, css.sidebarIconIdle].join(' ')} role="img"
          aria-label={t('sidebarCredentialChecking')} aria-busy="true"><ChartIcon /></span>
      </span>
    }
    const label = state === 'failed' ? t('sidebarCredentialRetry')
      : navigationFailed ? t('settingsNavigationUnavailable') : t('sidebarQuotaConfigure')
    return <span ref={rootRef} className={shared.root} style={themeStyle(tokens)}>
      <button ref={iconRef} type="button" className={css.sidebarIcon} aria-label={label} title={label}
        disabled={openPending} onClick={state === 'failed' ? retry : openSettings}>
        {state === 'failed' ? <RefreshIcon /> : <ChartIcon />}
      </button>
    </span>
  }
  if (chrome?.floating && chrome.collapsed) {
    return <span ref={rootRef} className={[shared.root, css.sidebarRoot].join(' ')} data-wide="true" style={themeStyle(tokens)}>
      <div className={css.sidebarCompactPill} role="group" aria-label={t('usageTitle')} aria-busy={state === 'loading'}
        {...dragSurfaceProps(chrome, t)}>
        <span className={shared.pillStatus} data-warning="" aria-hidden="true" />
        <strong className={css.sidebarCompactTitle}>OpenCode Go</strong>
        {state === 'loading' ? <span className={css.sidebarCompactMuted} role="status">{t('sidebarCredentialChecking')}</span> : null}
        {state === 'unconfigured' || state === 'paused' ? <button type="button" className={css.sidebarCompactAction} disabled={openPending}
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
  return <span ref={rootRef} className={[shared.root, css.sidebarRoot].filter(Boolean).join(' ')} data-wide="true" style={themeStyle(tokens)}>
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
        {state === 'unconfigured' || state === 'paused' ? <>
          <p className={css.sidebarSetupText}>{t(state === 'paused' ? 'poolPaused' : 'sidebarQuotaSetupHint')}</p>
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

function PoolRemaining({ store, read, accounts, activeRef, refreshToken, t }: {
  store: QuotaSurfaceSharedProps['usageStore']
  read: () => Promise<AccountPoolStatus>
  accounts: readonly GoAccount[]
  activeRef: string
  refreshToken: number
  t: QuotaSurfaceSharedProps['t']
}) {
  const refs = accounts.map(row => row.apiKeyEnv).join(',')
  const revision = useUsageRevision(store)
  const [eligible, setEligible] = useState<readonly string[]>([])
  const lastRefresh = useRef(refreshToken)
  const active = useRef(activeRef)
  active.current = activeRef

  useEffect(() => {
    const forced = refreshToken !== lastRefresh.current
    lastRefresh.current = refreshToken
    let stopped = false
    let run = 0
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    const refList = refs ? refs.split(',') : []

    const update = async (force = false) => {
      if (!force && document.visibilityState === 'hidden') return
      const currentRun = ++run
      if (retryTimer !== undefined) { clearTimeout(retryTimer); retryTimer = undefined }
      try {
        const pool = await read()
        if (stopped || currentRun !== run) return
        const nextEligible = pool.eligibleRefs.filter(ref => refList.includes(ref))
        setEligible(previous =>
          previous.length === nextEligible.length && previous.every((ref, i) => ref === nextEligible[i])
            ? previous : nextEligible,
        )
        if (nextEligible.length < 2) {
          const probing = refList.length >= 2
            && (!pool.ready || pool.accounts.some(row => refList.includes(row.ref) && row.state === 'unknown'))
          if (probing) retryTimer = setTimeout(() => { void update(false) }, 1_000)
          return
        }
        await Promise.allSettled(nextEligible.map(ref =>
          store.readAccount(ref, force && ref !== active.current),
        ))
      } catch {
        if (!stopped && currentRun === run) setEligible([])
      }
    }

    void update(forced)
    const timer = setInterval(() => { void update(false) }, 60_000)
    const onVisible = () => { void update(false) }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      stopped = true
      run++
      clearInterval(timer)
      if (retryTimer !== undefined) clearTimeout(retryTimer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [store, read, refs, revision, refreshToken])

  const summary = useSyncExternalStore(store.subscribe, () => {
    if (eligible.length < 2) return ''
    const usages: GoUsage[] = []
    for (const ref of eligible) {
      const snapshot = store.getSnapshot(ref)
      if (!snapshot.reading || snapshot.failure) return ''
      usages.push(snapshot.reading.usage)
    }
    return USAGE_WINDOWS.map(key =>
      Math.round(usages.reduce((sum, usage) => sum + remainingPercent(usage[key]), 0) / usages.length),
    ).join(',')
  }, () => '')

  if (!summary) return null
  const remaining = summary.split(',')
  return <span className={css.poolRemaining} title={t('poolAverageHint')}>
    <strong>{t('poolRemaining')}</strong>
    <span>{USAGE_WINDOWS.map((key, index) => t(`usage_${key}`) + ' ' + remaining[index] + '%').join(' · ')}</span>
  </span>
}

export function SidebarQuotaCard({
  usageStore, readPool, readAnalytics, t, getLocale, accounts, activeRef, callingRef, analyticsOpen, onAnalyticsOpenChange,
  onViewAccount, variant, appearanceTheme, placementChrome, iconRef, rootRef,
}: {
  usageStore: QuotaSurfaceSharedProps['usageStore']
  readPool?: () => Promise<AccountPoolStatus>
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
  iconRef: RefObject<HTMLButtonElement | null>
  rootRef: RefObject<HTMLSpanElement | null>
}) {
  const { current, usage, failure, stale, refreshing, refresh } = useQuotaPolling(usageStore, accounts.length ? activeRef : undefined, false)
  const [poolRefreshToken, setPoolRefreshToken] = useState(0)
  const refreshAll = () => {
    refresh()
    if (readPool && accounts.length > 1) setPoolRefreshToken(value => value + 1)
  }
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
    return <span className={[shared.root, css.sidebarRoot].join(' ')} data-wide="true" ref={rootRef} style={themeStyle(tokens)}>
      <div className={css.sidebarCompactPill} role="group"
        aria-label={`${t('usageTitle')}: ${label}`}
        data-stale={failure || stale ? '' : undefined}
        {...dragSurfaceProps(placementChrome, t)}>
        <span className={shared.pillStatus} data-warning={warning ? '' : undefined} data-level={failure || tone === 'limited' ? 'limited' : undefined} aria-hidden="true" />
        {usage ? <span className={css.sidebarCompactReading}>
          <span className={shared.unit}>{t('usageRollingShort')} </span>
          <span className={shared.valTone} data-level={windowTone(usage.rolling)}>{usage.rolling.percent}%</span>
          <span className={shared.sep}> · </span>
          <span className={shared.unit}>{t('usageWeekShort')} </span>
          <span className={shared.valTone} data-level={windowTone(usage.weekly)}>{usage.weekly.percent}%</span>
          {monthlyTone !== 'normal' ? <span className={shared.monthAlert} data-level={monthlyTone}>
            {' · '}{t('usageMonthShort')} {usage.monthly.percent}%
          </span> : null}
          {!failure && stale && current ? <span className={shared.stale}> · {t('usageStaleShort')}</span> : null}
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
  return <span className={[shared.root, css.sidebarRoot].join(' ')}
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
              onClick={refreshAll}>
              <RefreshIcon />
            </button>
            <SidebarCollapseToggle chrome={placementChrome} t={t} />
            <SidebarPlacementToggle chrome={placementChrome} t={t} />
          </span>
        </span>
        <span className={css.sidebarCardBody}>
          {USAGE_WINDOWS.map(key => <span className={css.sidebarWindow} key={key}>
            <span>{t(`usage_${key}`)}</span>
            <progress aria-label={t(`usage_${key}`)} max={100} value={usage ? Math.min(100, Math.max(0, usage[key].percent)) : 0}
              data-level={usage ? windowTone(usage[key]) : undefined}
              className={key === 'rolling' ? shared.progressRolling : key === 'weekly' ? shared.progressWeekly : shared.progressMonthly} />
            <strong>{usage ? `${usage[key].percent}%` : failure ? '—' : '…'}</strong>
          </span>)}
          {failure ? <span className={css.sidebarStatus} role="status" title={failure.message}>{t('usageUnavailable')}</span> : null}
          {!failure && stale && current ? <span className={css.sidebarStatus} data-stale="">{t('usageStaleShort')}</span> : null}
          {readPool && accounts.length > 1
            ? <PoolRemaining store={usageStore} read={readPool} accounts={accounts} activeRef={activeRef}
              refreshToken={poolRefreshToken} t={t} />
            : null}
          {readAnalytics ? <button type="button" className={css.sidebarHistory} aria-label={t('sidebarAnalytics')} aria-haspopup="dialog"
            onClick={() => { onAnalyticsOpenChange(true) }}>
            <ChartIcon /><span>{t('analyticsOpen')}</span><ChevronRight />
          </button> : null}
        </span>
      </> : <ChartIcon />}
    </Trigger>
  </span>
}
