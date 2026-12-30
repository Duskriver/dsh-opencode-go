import css from './OverviewPage.module.css'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Button, Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { isModelEnabled, USAGE_WINDOWS, type AnalyticsReport } from '../../shared/contracts.ts'
import { quotaLevel, resetCountdown, useUsageRevision, useUsageSnapshot } from '../usage/usage-shared.tsx'
import { useAnalyticsReady } from '../usage/analytics-data.ts'
import { cacheHitRateOf, historyMoney, historyNumber } from '../../shared/formatters.ts'
import { dayText, formatDateTime } from '../format.ts'
import { poolSummary } from '../settings/pool-summary.ts'
import { useLoadModels } from '../settings/Section.tsx'
import { AccountSelect } from '../AccountSelect.tsx'
import type { PageViewProps } from './types.ts'

function Kpi({ label, value, foot, title }: {
  label: string
  value: ReactNode
  foot?: ReactNode
  title?: string
}): ReactNode {
  return <div className={css.kpi}>
    <span className={css.kpiLabel}>{label}</span>
    <strong className={css.kpiValue} title={title}>{value}</strong>
    {foot === undefined ? null : <span className={css.kpiFoot}>{foot}</span>}
  </div>
}

export function OverviewPage({ state, actions, locale, go }: PageViewProps): ReactNode {
  const t = actions.t
  const readAnalytics = actions.readers?.readAnalytics
  const usageStore = actions.readers?.usageStore
  const { entries: accounts } = state.accounts
  const [preview, setPreview] = useState<string>()
  const accountRef = preview && accounts.some(row => row.apiKeyEnv === preview) ? preview : state.accounts.activeRef
  const canRead = accounts.some(entry => entry.apiKeyEnv === accountRef && entry.enabled !== false)
  const pool = poolSummary(state.accounts, t)
  const analyticsReady = useAnalyticsReady(actions.readers?.analyticsReady) && readAnalytics !== undefined
  const revision = useUsageRevision(usageStore)
  const quota = useUsageSnapshot(usageStore, accountRef)
  const reportKey = JSON.stringify([accountRef, revision])
  const [history, setHistory] = useState<{ key: string; report: AnalyticsReport } | null>(null)
  const report = analyticsReady && history?.key === reportKey ? history.report : null
  const [reportFailed, setReportFailed] = useState(false)
  const [reportLoading, setReportLoading] = useState(false)
  const readers = useRef(readAnalytics)
  readers.current = readAnalytics
  useEffect(() => {
    const read = readers.current
    if (!analyticsReady || read === undefined || !accountRef || !canRead) {
      setHistory(null)
      setReportFailed(false)
      setReportLoading(false)
      return
    }
    const controller = new AbortController()
    let stopped = false
    setHistory(null)
    setReportFailed(false)
    setReportLoading(true)
    void read({ accountRef, range: 'today' }, controller.signal).then(next => {
      if (stopped) return
      if (next.accountRef !== accountRef || next.period !== 'today') throw new Error('History identity mismatch')
      setHistory({ key: reportKey, report: next })
    }).catch(() => {
      if (!stopped && !controller.signal.aborted) {
        setHistory(null)
        setReportFailed(true)
      }
    }).finally(() => { if (!stopped) setReportLoading(false) })
    return () => { stopped = true; controller.abort() }
  }, [accountRef, analyticsReady, reportKey, canRead])
  useLoadModels(state, actions.loadModels)
  const loadAccounts = useRef(actions.loadAccounts)
  loadAccounts.current = actions.loadAccounts
  useEffect(() => { loadAccounts.current() }, [])
  useEffect(() => {
    if (accounts.length < 2) return
    const timer = setInterval(() => { if (document.visibilityState !== 'hidden') actions.refreshPool() }, 3000)
    return () => clearInterval(timer)
  }, [accounts.length, actions.refreshPool])
  const active = accounts.find(entry => entry.apiKeyEnv === accountRef)
  const currentName = active === undefined ? '' : (active.name || t('accountDefault'))
  const balanceOnly = state.accounts.balanceGateway === true
    || quota?.failure?.reason === 'balance-only'
    || active?.usageReason === 'balance-only'
  const noGoSubscription = !balanceOnly && (
    quota?.failure?.reason === 'no-go-subscription' || active?.usageReason === 'no-go-subscription'
  )
  const reading = usageStore ? quota?.reading : active
  const usage = balanceOnly || active?.enabled === false ? undefined : reading?.usage
  const usageUpdatedAt = balanceOnly ? 0 : reading?.updatedAt ?? 0
  const refreshQuota = () => actions.loadAccounts()
  const usageNote = active?.enabled === false ? t('poolOff')
    : balanceOnly ? t('usageBalanceOnlyHint')
      : noGoSubscription ? t('usageNoGoSubscriptionHint')
        : !usageStore || quota?.failure || active?.failed || state.accounts.failure === 'read' ? t('usageUnavailable')
          : t('usageLoading')
  const today = report?.totals
  const cacheRate = today === undefined ? 0 : cacheHitRateOf(today)
  const showReportNote = report === null && active !== undefined && canRead && state.enabled
  const reportNote = reportLoading ? t('overviewLoading')
    : reportFailed ? t('analyticsFailed')
      : readAnalytics !== undefined && !analyticsReady ? t('analyticsUnavailable')
        : t('overviewNoReport')
  const modelEntries = state.models.status === 'ready' ? state.models.entries : undefined
  const enabledModels = modelEntries?.filter(model => isModelEnabled(model, state)).length ?? 0
  return <div>
    <section className={css.kpis} aria-busy={reportLoading}>
      <Kpi label={t('overviewTodayRequests')}
        value={today === undefined ? '—' : historyNumber(today.requests, locale)}
        title={today === undefined ? undefined : historyNumber(today.requests, locale)}
        foot={report ? dayText(new Date(report.generatedAt).toISOString().slice(0, 10), locale) + ' UTC' : undefined} />
      <Kpi label={t('overviewTodayTokens')}
        value={today === undefined ? '—' : historyNumber(today.tokens, locale, true)}
        title={today === undefined ? undefined : historyNumber(today.tokens, locale)}
        foot={today === undefined ? undefined
          : t('overviewTokensFoot', { input: historyNumber(today.inputTokens, locale, true), output: historyNumber(today.outputTokens, locale, true) })} />
      <Kpi label={t('overviewCacheHitRate')}
        value={today === undefined ? '—' : <>{cacheRate.toFixed(1)}<em className={css.kpiUnit}>%</em></>}
        foot={today === undefined ? undefined : t('overviewCacheFoot', { tokens: historyNumber(today.cacheReadTokens, locale, true) })} />
      <Kpi label={t('overviewTodaySpend')}
        value={today === undefined ? '—' : historyMoney(today.costMicroCents, locale)}
        foot={today === undefined ? undefined : t('overviewSpendFoot')} />
    </section>
    {showReportNote ? <p className={css.note} role={reportLoading ? 'status' : undefined}>{reportNote}</p> : null}
    <div className={css.mainGrid}>
      <section className={css.card}>
        <div className={css.cardHead}>
          <h2 className={css.cardTitle}>{t('poolPreview')}</h2>
          <div className={css.cardHeadActions}>
            {accounts.length > 1 ? <AccountSelect
              size="sm"
              accounts={accounts}
              value={accountRef}
              onChange={setPreview}
              label={t('analyticsAccountShort')}
              ariaLabel={t('poolPreview')}
              defaultName={t('accountDefault')}
              disabledLabel={t('poolOff')}
            /> : null}
            <Button variant="outline" size="sm" onClick={() => { go('accounts') }}>{t('overviewManageAccounts')}</Button>
          </div>
        </div>
        {accounts.length > 0 && !state.accounts.activeRef && !active ? <p className={css.note}>{t('singleMissing')}</p>
          : active === undefined ? <div className={css.onboard} data-overview-onboarding="">
          <h3 className={css.onboardTitle}>{t('overviewOnboardTitle')}</h3>
          <p className={css.onboardSub}>{t('overviewOnboardSub')}</p>
          <ol className={css.onboardSteps}>
            <li><span className={css.stepNum}>1</span><span>{t('overviewOnboardStep1')}</span></li>
            <li><span className={css.stepNum}>2</span><span>{t('overviewOnboardStep2')}</span></li>
            <li><span className={css.stepNum}>3</span><span>{t('overviewOnboardStep3')}</span></li>
          </ol>
          <div className={css.onboardActions}>
            <Button variant="primary" size="sm" onClick={() => { go('accounts') }}>{t('overviewOnboardCta')}</Button>
          </div>
        </div> : <>
          <div className={css.accountHead}>
            <span className={css.avatar} aria-hidden="true">
              {(active.name || t('accountDefault')).trim().charAt(0).toUpperCase()}
            </span>
            <div className={css.accountIdentity}>
              <div className={css.accountNameRow}>
                <span className={css.accountName} title={currentName}>{currentName}</span>
              </div>
              <span className={css.accountMeta}>
                {pool.availability} · {t(active.configured === true ? 'keyConfigured'
                  : active.configured === false ? 'keyMissing'
                    : state.accounts.failure === 'read' || active.failed ? 'accountsStatusUnknown'
                      : 'usageLoading')}
              </span>
            </div>
          </div>
          {usage === undefined ? <p className={css.note}>{usageNote}</p> : <div className={css.quotas}>
            {USAGE_WINDOWS.map(window => {
              const item = usage[window]
              const level = quotaLevel(item)
              const percent = Math.min(100, item.percent)
              return <div key={window}>
                <div className={css.quotaMeta}>
                  <span className={css.quotaName}>{t(`usage_${window}`)}</span>
                  <span className={css.quotaReset}>{resetCountdown(item.resetsAt, t)}</span>
                  <span className={css.quotaPct} data-level={level}>{item.percent}%</span>
                </div>
                <div className={css.bar} data-level={level} role="progressbar"
                  aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}
                  aria-label={t(`usage_${window}`) + ' ' + item.percent + '%'}>
                  <span className={css.barFill} style={{ width: percent + '%' }} />
                </div>
              </div>
            })}
          </div>}
        </>}
        {active === undefined ? null : <>
          <div className={css.divider} />
          <div className={css.switchText}>
            {accounts.length > 1 ? <span className={css.switchTitle} title={t('poolRecent')}>{pool.activity}</span> : null}
            {accounts.length > 1 || !pool.enabled ? <span className={css.switchHint}>{pool.status}</span> : null}
          </div>
          <div className={css.cardActions}>
            {usageUpdatedAt === 0 ? null : <span className={css.stamp}>
              {t('usageLastUpdated')} {formatDateTime(usageUpdatedAt, locale, { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
            </span>}
            <Button variant="outline" size="sm" disabled={state.accounts.refreshing}
              onClick={refreshQuota}>{t(state.accounts.refreshing ? 'usageRefreshing' : 'usageRefresh')}</Button>
            <Button variant="outline" size="sm" onClick={() => { go('usage') }}>{t('overviewOpenUsage')}</Button>
          </div>
        </>}
      </section>
      <div className={css.stack}>
        <section className={css.card}>
          <div className={css.cardHead}>
            <h2 className={css.cardTitle}>{t('overviewProviderStatus')}</h2>
          </div>
          <div className={css.switchRow}>
            <div className={css.switchText}>
              <span className={css.serviceLabel}>{t('enabledLabel')}</span>
              {!state.enabled ? <span className={css.switchHint}>{t('enabledOff')}</span> : null}
            </div>
            <Switch checked={state.enabled} label={t('enabledLabel')}
              disabled={!state.writable || state.saving || state.pickerSaving}
              onChange={next => { actions.setEnabled(next) }} />
          </div>
          {state.enabledFailed ? <p className={css.failed} role="alert">{t('enabledFailed')}</p> : null}
        </section>
        <section className={css.card}>
          <div className={css.cardHead}>
            <h2 className={css.cardTitle}>{t('overviewWorkspaceTitle')}</h2>
          </div>
          <div className={css.statRow}>
            <span className={css.statLabel}>{t('overviewWorkspaceModels')}</span>
            <span className={css.statValue}>
              {modelEntries ? t('overviewWorkspaceModelsCount', { enabled: enabledModels, total: modelEntries.length }) : t('aboutNa')}
            </span>
          </div>
          <div className={css.statRow}>
            <span className={css.statLabel}>{t('usageDisplayLabel')}</span>
            <span className={css.statValue}>{t(`usageDisplay_${state.usageDisplay.text as 'auto' | 'always' | 'off'}`)}</span>
          </div>
          <div className={css.cardActions}>
            <Button variant="outline" size="sm" onClick={() => { go('models') }}>{t('overviewOpenModels')}</Button>
            <Button variant="outline" size="sm" onClick={() => { go('appearance') }}>{t('overviewOpenAppearance')}</Button>
          </div>
        </section>
      </div>
    </div>
    <p className={css.footnote}>{t('pageDataNote')}</p>
  </div>
}
