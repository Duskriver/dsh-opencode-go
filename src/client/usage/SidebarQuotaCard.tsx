import { Fragment, useId, useState, type RefObject } from 'react'
import { layoutOf, resolveQuotaPage, type Layout, type ModuleId } from '../../shared/quota-layout.ts'
import { windowTone, worstTone } from '../../shared/formatters.ts'
import { type AnalyticsRange, type SidebarQuotaStyle, type AccountPoolStatus, type GoAccount } from '../../shared/contracts.ts'
import { useAccountHistory } from './use-account-history.ts'
import { useAnalyticsReady } from './analytics-data.ts'
import { formatDateTime } from '../format.ts'
import { themeStyle } from '../theme/tokens.ts'
import { useGoThemeTokens } from '../theme/host-scheme.ts'
import { SidebarCollapseToggle, SidebarPlacementTitle, SidebarPlacementToggle, dragSurfaceProps, type SidebarPlacementChrome } from './SidebarFloatingFrame.tsx'
import { ChartIcon, ChevronRight, RefreshIcon, useQuotaPolling, type QuotaSurfaceSharedProps } from './usage-shared.tsx'
import { SidebarAccountPicker } from './SidebarAccountPicker.tsx'
import { type SidebarVariant, type SidebarPage } from './sidebar/types.ts'
import { useMonthlyForecast } from './sidebar/forecast.ts'
import { ForecastPanel } from './sidebar/SidebarForecast.tsx'
import { SidebarTrend, type TrendMetric } from './sidebar/SidebarTrend.tsx'
import { PoolSummary } from './sidebar/SidebarPool.tsx'
import { QuotaVisual } from './sidebar/QuotaVisual.tsx'
import { SidebarPageTabs, SidebarQuickTabs, NavigationIcon } from './sidebar/SidebarTabs.tsx'

import shared from './UsagePill.module.css'
import css from './SidebarQuota.module.css'

export { forgetQuotaPeriod, nextPeriod } from './sidebar/forecast.ts'
export { ForecastPanel } from './sidebar/SidebarForecast.tsx'
export { PoolVisual } from './sidebar/SidebarPool.tsx'
export { NavigationIcon, SidebarPageTabs, SidebarQuickTabs } from './sidebar/SidebarTabs.tsx'
export { QuotaVisual } from './sidebar/QuotaVisual.tsx'
export { SidebarSetup } from './sidebar/SidebarSetup.tsx'
export { SidebarTrend } from './sidebar/SidebarTrend.tsx'
export type { SidebarVariant } from './sidebar/types.ts'
export type { TrendMetric } from './sidebar/SidebarTrend.tsx'

export function SidebarQuotaCard({
  modules, openConsole, openSettings, navigationFailed,
  usageStore, readPool, readAnalytics, analyticsReady, quotaStyle, t, getLocale, accounts, activeRef, callingRef, analyticsOpen, onAnalyticsOpenChange,
  onViewAccount, variant, placementChrome, iconRef, rootRef,
}: {
  modules?: ModuleId[]
  openConsole?: () => void
  openSettings?: () => void
  navigationFailed?: boolean
  usageStore: QuotaSurfaceSharedProps['usageStore']
  readPool?: () => Promise<AccountPoolStatus>
  quotaStyle: SidebarQuotaStyle
  analyticsReady?: QuotaSurfaceSharedProps['analyticsReady']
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
  placementChrome?: SidebarPlacementChrome
  iconRef: RefObject<HTMLButtonElement | null>
  rootRef: RefObject<HTMLSpanElement | null>
}) {
  const custom = Array.isArray(modules) && modules.includes('content')
  const baseLayout = layoutOf(modules, quotaStyle === 'gauge')
  const pageOrderKey = baseLayout.pages.join(',')
  const [pageState, setPageState] = useState<{ key: string; page: SidebarPage | undefined }>({
    key: pageOrderKey,
    page: undefined,
  })
  if (pageState.key !== pageOrderKey) {
    setPageState({ key: pageOrderKey, page: undefined })
  }
  const activeSelection = pageState.key === pageOrderKey ? pageState.page : undefined
  const layout = resolveQuotaPage(baseLayout, { custom, style: quotaStyle, page: activeSelection })
  const { activePage: page, quickTabs } = layout
  const setPage = (next: SidebarPage) => { setPageState({ key: pageOrderKey, page: next }) }
  const extras = page !== 'trend'
  const hasForecast = layout.blocks.includes('forecast')
  const showPool = (!custom || extras) && layout.blocks.includes('pool') && readPool !== undefined && accounts.length > 1
  const needsQuota = variant === 'sidebar-icon' || placementChrome?.collapsed || layout.pages.includes('quota')
    || (extras && hasForecast) || showPool
  const { balanceOnly, current, usage, failure, stale, refreshing, refresh } = useQuotaPolling(usageStore, !needsQuota ? '' : accounts.length ? activeRef : undefined, false)
  const tabBaseId = useId()
  const [poolRefreshToken, setPoolRefreshToken] = useState(0)
  const tokens = useGoThemeTokens()
  const accountName = accounts.find(account => account.apiKeyEnv === activeRef)?.name || t('accountDefault')
  const staleUpdated = stale && !failure && current
    ? ` · ${t('usageLastUpdated')} ${formatDateTime(current.updatedAt, getLocale?.(), { hour: '2-digit', minute: '2-digit' })}`
    : ''
  const placeholder = balanceOnly ? t('usageBalanceShort') : failure ? t('usageUnavailable') : '…'
  const label = !needsQuota
    ? (layout.pages.includes('trend') ? t('sidebarQuotaTabTrend') : t('usageTitle'))
    : usage
    ? `${t('usageRollingShort')} ${usage.rolling.percent}% · ${t('usageWeekShort')} ${usage.weekly.percent}% · ${t('usage_monthly')} ${usage.monthly.percent}%${failure || stale ? ` · ${t('usageStaleShort')}` : ''}${staleUpdated}${accounts.length > 0 ? ` · ${accountName}` : ''}`
    : `${placeholder}${accounts.length > 0 ? ` · ${accountName}` : ''}`

  const locale = getLocale?.()
  const account = accounts.find(item => item.apiKeyEnv === activeRef)
  const forecast = useMonthlyForecast(!hasForecast || stale ? undefined : usage, activeRef,
    JSON.stringify([activeRef, account?.id]))
  const [range, setRange] = useState<AnalyticsRange>('7d')
  const [metric, setMetric] = useState<TrendMetric>('tokens')
  const available = useAnalyticsReady(analyticsReady)
  const { report, failure: trendError, loading: trendLoading, refresh: refreshTrend } = useAccountHistory(
    page === 'trend' && variant === 'sidebar' && !placementChrome?.collapsed && available,
    activeRef, range, readAnalytics,
  )
  const refreshAll = (): void => {
    refresh()
    if (showPool) setPoolRefreshToken(value => value + 1)
    if (page === 'trend') refreshTrend()
  }

  const statusBadge = failure
    ? <span className={css.sidebarStatus} role="status" title={failure.message}>{t('usageUnavailable')}</span>
    : !failure && stale && current
      ? <span className={css.sidebarStatus} data-stale="">{t('usageStaleShort')}</span>
      : null

  const dashboard = layout.blocks.includes('dashboard') && readAnalytics
  const footer = dashboard || statusBadge ? <span className={css.sidebarFoot}>
    {dashboard ? <button type="button" className={css.sidebarHistory}
      aria-label={t('sidebarAnalytics')} aria-haspopup="dialog"
      onClick={() => { onAnalyticsOpenChange(true) }}>
      <ChartIcon /><span>{t('analyticsOpen')}</span>{statusBadge === null ? <ChevronRight /> : null}
    </button> : null}
    {statusBadge}
  </span> : null

  const poolSummary = (compact = false) => showPool && !balanceOnly
    ? <PoolSummary store={usageStore} read={readPool} accounts={accounts} activeRef={activeRef}
      refreshToken={poolRefreshToken} t={t} compact={compact} />
    : null

  if (variant === 'sidebar' && placementChrome?.floating && placementChrome.collapsed) {
    const monthlyTone = usage ? windowTone(usage.monthly) : 'normal'
    const tone = worstTone(usage?.rolling, usage?.weekly, usage?.monthly)
    const warning = Boolean(failure || stale || tone !== 'normal')
    return <span className={[shared.root, css.sidebarRoot].join(' ')} data-wide="true" ref={rootRef} style={themeStyle(tokens)}>
      <div className={css.sidebarCompactPill} role="group"
        aria-label={`${t('usageTitle')}: ${label}`}
        data-stale={failure || stale ? '' : undefined}
        {...dragSurfaceProps(placementChrome, t)}>
        <span className={shared.pillStatus} data-warning={warning ? '' : undefined} data-level={failure || tone === 'limited' ? 'limited' : !balanceOnly && !usage && !stale ? 'unknown' : undefined} aria-hidden="true" />
        {usage ? <span className={css.sidebarCompactReading}>
          <span className={shared.unit}>{t('usageRollingShort')} </span>
          <span className={shared.valTone} data-level={windowTone(usage.rolling)}>{usage.rolling.percent}%</span>
          <span className={shared.sep}> · </span>
          <span className={shared.unit}>{t('usageWeekShort')} </span>
          <span className={shared.valTone} data-level={windowTone(usage.weekly)}>{usage.weekly.percent}%</span>
          {monthlyTone !== 'normal' ? <>
            <span className={shared.sep}> · </span>
            <span className={shared.monthAlert} data-level={monthlyTone}>{t('usageMonthShort')} {usage.monthly.percent}%</span>
          </> : null}
          {!failure && stale && current ? <span className={shared.stale}> · {t('usageStaleShort')}</span> : null}
        </span> : <span className={css.sidebarCompactMuted}>
          {placeholder}
        </span>}
        {accounts.length > 1 ? <span className={css.sidebarCompactAccount} title={accountName}>{accountName}</span> : null}
        <span className={css.sidebarCompactActions}>
          <SidebarCollapseToggle chrome={placementChrome} t={t} />
          <SidebarPlacementToggle chrome={placementChrome} t={t} />
        </span>
      </div>
    </span>
  }

  const floating = placementChrome?.floating
  const tools: Record<Layout['tools'][number], React.ReactNode> = {
    logo: <SidebarPlacementTitle iconTitle={t('usageTitle')} />,
    account: onViewAccount ? <SidebarAccountPicker accounts={accounts} activeRef={activeRef} callingRef={callingRef}
      accountName={accountName} fixed={placementChrome?.floating !== true} tokens={tokens}
      onSelect={onViewAccount} onReturnToMain={() => onViewAccount()} t={t} />
      : <span className={css.sidebarBadge} title={accountName}>{accounts.length ? accountName : 'Go'}</span>,
    refresh: balanceOnly && page !== 'trend' ? null : <button type="button" className={css.sidebarRefresh} disabled={refreshing}
      aria-label={t(refreshing ? 'usageRefreshing' : 'usageRefresh')}
      title={t(refreshing ? 'usageRefreshing' : 'usageRefresh')}
      onClick={refreshAll}>
      <RefreshIcon />
    </button>,
    float: !floating && placementChrome?.canFloat ? <SidebarPlacementToggle chrome={placementChrome} t={t} /> : null,
    console: <button type="button" className={css.sidebarRefresh} onClick={openConsole}
      title={t('editor_console')} aria-label={t('editor_console')}><NavigationIcon settings={false} /></button>,
    settings: <button type="button" className={css.sidebarRefresh} onClick={openSettings}
      title={t('editor_settings')} aria-label={t('editor_settings')}><NavigationIcon settings /></button>,
  }
  const visibleTools = layout.tools.filter(id => tools[id])
  const tabs = page && layout.pages.length > 1
    ? <SidebarPageTabs page={page} pages={layout.pages} onChange={setPage} t={t} idPrefix={tabBaseId} bottom={quotaStyle === 'gauge'} />
    : null
  const quota = balanceOnly
    ? <span className={css.sidebarSetupText}>{t('usageBalanceHint')}</span>
    : <QuotaVisual usage={usage} failed={!!failure} quotaStyle={quotaStyle} t={t} />
  const trend = <span className={css.sidebarTrendPage}>
    <SidebarTrend report={report} failure={trendError} loading={trendLoading}
      range={range} metric={metric} onRange={setRange} onMetric={setMetric}
      onRetry={refreshTrend} style={quotaStyle}
      t={t} locale={locale} />
  </span>
  const pool = poolSummary(quotaStyle === 'compact')
  const prediction = extras && hasForecast && forecast ? <ForecastPanel forecast={forecast} t={t} compact={quotaStyle === 'compact'} /> : null
  const stage = page ? <span className={css.sidebarStage} data-quota-stage={quotaStyle}
    data-pool={showPool ? '' : undefined} data-auto={custom ? page : undefined}
    role={tabs ? 'tabpanel' : undefined} aria-labelledby={tabs ? `${tabBaseId}-tab-${page}` : undefined}>
    {page === 'quota' ? <span className={css.sidebarQuotaPage}>
      {quota}
      {!custom && pool}
      {!custom && prediction}
    </span> : trend}
  </span> : null
  const blocks = { tabs, content: stage, pool, forecast: prediction, dashboard: footer }
  const visibleBlocks = layout.blocks.filter(id => blocks[id])
  const hasHead = visibleTools.length > 0 || floating
  if (variant === 'sidebar' && !hasHead && !visibleBlocks.length && !statusBadge) return null

  const iconOpensHistory = variant === 'sidebar-icon' && readAnalytics !== undefined
  const Trigger = iconOpensHistory ? 'button' : 'span'
  return <span className={[shared.root, css.sidebarRoot].join(' ')}
    data-wide={String(variant === 'sidebar')} ref={rootRef} style={themeStyle(tokens)}>
    <Trigger type={iconOpensHistory ? 'button' : undefined} role={!iconOpensHistory ? 'group' : undefined}
      ref={iconOpensHistory ? iconRef : undefined}
      className={variant === 'sidebar' ? css.sidebarCard : css.sidebarIcon}
      data-floating={placementChrome?.floating ? '' : undefined}
      data-quota-style={variant === 'sidebar' ? quotaStyle : undefined}
      aria-expanded={iconOpensHistory ? analyticsOpen : undefined}
      aria-haspopup={iconOpensHistory ? 'dialog' : undefined}
      data-stale={failure || stale ? '' : undefined}
      aria-label={iconOpensHistory ? t('sidebarAnalytics') : `${t('usageTitle')}: ${label}`} title={label}
      onClick={iconOpensHistory ? () => { onAnalyticsOpenChange(true) } : undefined}>
      {variant === 'sidebar' ? <>
        {hasHead && <span className={css.sidebarHead} {...dragSurfaceProps(placementChrome, t)}>
          {visibleTools[0] === 'logo' && tools.logo}
          <span className={css.sidebarHeadRight} data-custom={custom ? '' : undefined}>
            {quickTabs ? <SidebarQuickTabs page={page ?? 'quota'} onChange={setPage} t={t} idPrefix={tabBaseId} /> : null}
            {visibleTools.map((id, index) => id === 'logo' && !index ? null : <Fragment key={id}>{tools[id]}</Fragment>)}
            {floating && <>
              <SidebarCollapseToggle chrome={placementChrome} t={t} />
              <SidebarPlacementToggle chrome={placementChrome} t={t} />
            </>}
          </span>
        </span>}
        {navigationFailed && <span role="alert" className={css.sidebarSetupStatus}>{t('settingsNavigationUnavailable')}</span>}
        {(!custom || visibleBlocks.length > 0 || statusBadge) && <span className={css.sidebarCardBody} data-quota-body={quotaStyle}>
          {custom ? <>
            {visibleBlocks.map(id => <Fragment key={id}>{blocks[id]}</Fragment>)}
            {!layout.blocks.includes('dashboard') && statusBadge}
          </> : <>
            {quotaStyle === 'segmented' && tabs}
            {stage}
            {quotaStyle === 'gauge' && tabs}
            {footer}
          </>}
        </span>}
      </> : <ChartIcon />}
    </Trigger>
  </span>
}
