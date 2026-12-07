/** Overview tab: live KPIs, current account with inline switcher, cold-start guide and interactive 7-day chart. */
import css from './OverviewPage.module.css'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Button, Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import { isModelEnabled, type AnalyticsReport, type GoUsage } from '../../contracts.ts'
import { historyMoney, historyNumber } from '../AnalyticsDialog.tsx'
import { formatDateTime, type en } from '../presentation.ts'
import { HintMark } from '../Section.tsx'
import { subagentPoolBlocker, subagentPoolCooling, subagentPoolProblem } from '../controller.ts'
import type { PageTranslate, PageViewProps } from './types.ts'

/** The three quota windows, in the order the gateway reports them. */
const WINDOWS = ['rolling', 'weekly', 'monthly'] as const

/** Copy key of each window's label. */
const WINDOW_COPY = {
  rolling: 'usage_rolling', weekly: 'usage_weekly', monthly: 'usage_monthly',
} as const satisfies Record<typeof WINDOWS[number], keyof typeof en>

/** Percent of a whole on the dashboard's own scale: three decimals before display. */
function percentOf(part: bigint, total: bigint): number {
  return total === 0n ? 0 : Number(part * 100_000n / total) / 1000
}

/** The bar reading: amber from 80%, red once the window is spent. */
function quotaLevel(window: GoUsage['rolling']): 'ok' | 'high' | 'limited' {
  if (window.status === 'rate-limited' || window.percent >= 100) return 'limited'
  return window.percent >= 80 ? 'high' : 'ok'
}

/**
 * The rolling window's reset as a countdown. The settings section keeps its own
 * copy of this helper private; the overview states the one number beside each bar.
 * @param resetsAt - ISO timestamp the gateway reported.
 * @param t - page translator.
 * @returns the countdown text.
 */
function resetText(resetsAt: string, t: PageTranslate): string {
  const remaining = Date.parse(resetsAt) - Date.now()
  if (!Number.isFinite(remaining)) return t('usageResetUnknown')
  if (remaining <= 0) return t('usageResetDue')
  const minutes = Math.max(1, Math.round(remaining / 60_000))
  if (minutes < 60) return t('usageResetMinutes', { minutes })
  const hours = Math.round(minutes / 60)
  if (hours < 24) return t('usageResetHours', { hours })
  return t('usageResetDays', { days: Math.round(hours / 24) })
}

/** UTC calendar day, the granularity the official summaries are reported at. */
function dayText(day: string, locale?: string): string {
  return formatDateTime(day + 'T00:00:00Z', locale, { month: 'short', day: 'numeric', timeZone: 'UTC' })
}

/** One KPI card: label, the big number and its one-line context. */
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

/**
 * Render the Overview tab.
 * @param props - the snapshot, the business face, the locale and the tab switcher.
 * @returns the KPI row, current-account / cold-start card, provider & workspace stack and interactive 7-day chart.
 */
export function OverviewPage({ state, actions, locale, go }: PageViewProps): ReactNode {
  const t = actions.t
  const readAnalytics = actions.readers?.readAnalytics
  const readUsage = actions.readers?.readUsage
  const accountRef = state.accounts.activeRef
  const analyticsReady = readAnalytics !== undefined
  const usageReady = readUsage !== undefined
  const [report, setReport] = useState<AnalyticsReport | null>(null)
  const [reportFailed, setReportFailed] = useState(false)
  const [reportLoading, setReportLoading] = useState(false)
  const [quota, setQuota] = useState<{ value: GoUsage; updatedAt: number } | null>(null)
  const [quotaFailed, setQuotaFailed] = useState(false)
  const [quotaRevision, setQuotaRevision] = useState(0)
  const [hoveredDay, setHoveredDay] = useState<string | null>(null)
  const [pinnedDay, setPinnedDay] = useState<string | null>(null)
  // The injected face is rebuilt on some host events (a locale change, for one),
  // so the readers travel through a ref and only the identity of the data being
  // read may restart these requests.
  const readers = useRef({ readAnalytics, readUsage })
  readers.current = { readAnalytics, readUsage }
  useEffect(() => {
    const read = readers.current.readAnalytics
    if (read === undefined || !accountRef) {
      // Nothing to read: a host without the analytics remote, or no account yet.
      // Clear the cards instead of leaving another account's report on screen.
      setReport(null)
      setReportFailed(false)
      setReportLoading(false)
      setHoveredDay(null)
      setPinnedDay(null)
      return
    }
    const controller = new AbortController()
    let stopped = false
    setReport(null)
    setReportFailed(false)
    setReportLoading(true)
    setHoveredDay(null)
    setPinnedDay(null)
    void read({ accountRef, range: '7d' }, controller.signal).then(next => {
      if (stopped) return
      // A report naming another identity cannot describe this card.
      if (next.accountRef !== accountRef || next.period !== '7d') throw new Error('History identity mismatch')
      setReport(next)
    }).catch(() => {
      if (!stopped && !controller.signal.aborted) {
        setReport(null)
        setReportFailed(true)
      }
    }).finally(() => { if (!stopped) setReportLoading(false) })
    return () => { stopped = true; controller.abort() }
  }, [accountRef, analyticsReady])
  useEffect(() => {
    if (quotaRevision === 0) setQuota(null)
    setQuotaFailed(false)
    const read = readers.current.readUsage
    if (read === undefined) return
    let stopped = false
    void (quotaRevision > 0 ? read(true) : read()).then(
      next => { if (!stopped) setQuota({ value: next, updatedAt: Date.now() }) },
      () => { if (!stopped) setQuotaFailed(true) },
    )
    return () => { stopped = true }
  }, [accountRef, usageReady, quotaRevision])
  const loadAccounts = useRef(actions.loadAccounts)
  loadAccounts.current = actions.loadAccounts
  // The overview is the landing tab, so it seeds the account rows the other tabs
  // reuse instead of leaving them empty until the accounts tab is opened.
  useEffect(() => { loadAccounts.current() }, [])
  const accounts = state.accounts.entries
  const active = accounts.find(entry => entry.apiKeyEnv === accountRef)
  const currentName = active === undefined ? '' : (active.name || t('accountDefault'))
  const readyCount = accounts.filter(entry => entry.configured === true).length
  const unreadable = accounts.filter(entry => entry.failed === true).length
  const availability = unreadable > 0
    ? t('accountsAvailabilityFailed', { ready: readyCount, total: accounts.length, failed: unreadable })
    : t('accountsAvailability', { ready: readyCount, total: accounts.length })
  const fallbackOrder = accounts.length === 0
    ? t('accountsSummaryEmpty')
    : accounts.map(entry => entry.name || t('accountDefault')).join(' → ')
  const switchDisabled = state.accounts.busy || state.accounts.blocked || !state.writable
  const assignSubagents = actions.setAutoAssignSubagents
  const poolBlocker = subagentPoolBlocker(state.accounts, state.writable)
  const poolProblem = subagentPoolProblem(state.accounts, state.writable)
  const poolPaused = state.accounts.autoAssignSubagents && state.accounts.subagentPool?.ready === false
  const poolCooling = subagentPoolCooling(state.accounts)
  // Prefer whichever reading (the refreshed account row or the direct active-quota
  // read) is newer, so clicking "Refresh quota" always updates the bars as well as
  // the timestamp.
  const activeUpdatedAt = active?.updatedAt ?? 0
  const usage = active?.usage && (!quota || activeUpdatedAt >= quota.updatedAt)
    ? active.usage
    : quota?.value ?? active?.usage ?? null
  const usageUpdatedAt = Math.max(activeUpdatedAt, quota?.updatedAt ?? 0)
  const refreshQuota = (): void => {
    setQuotaRevision(value => value + 1)
    actions.loadAccounts()
  }
  const usageNote = readUsage === undefined || quotaFailed ? t('usageUnavailable') : t('usageLoading')
  const totals = report?.totals
  // The overview fetches a 7-day report once to power both the sparkline and
  // the today KPIs; pick the UTC calendar day matching generatedAt (fallback to
  // the final day row) rather than using the 7-day aggregate totals.
  const utcToday = report !== null && Number.isFinite(report.generatedAt)
    ? new Date(report.generatedAt).toISOString().slice(0, 10)
    : undefined
  const today = report === null ? undefined
    : (utcToday === undefined ? undefined : report.byDay.find(row => row.day === utcToday)) ?? report.byDay.at(-1)
  const dayCount = report === null ? 1 : Math.max(1, report.byDay.length)
  const cacheRead = today === undefined ? 0n : BigInt(today.cacheReadTokens)
  const cacheTotal = today === undefined ? 0n
    : cacheRead + BigInt(today.inputTokens) + BigInt(today.cacheWriteTokens)
  const cacheRate = percentOf(cacheRead, cacheTotal)
  const recent = report === null ? [] : report.byDay.slice(-7)
  const maximum = recent.reduce((max, day) => { const tokens = BigInt(day.tokens); return tokens > max ? tokens : max }, 0n)
  const activeDayKey = hoveredDay ?? pinnedDay
  const inspectedDay = activeDayKey === null ? undefined : recent.find(row => row.day === activeDayKey)
  // First, middle and last day label the axis; a 2-day range repeats the middle
  // sample, so the Set keeps one span per day (a duplicate React key otherwise).
  const axis = recent.length === 0 ? [] : [...new Set([
    recent[0].day, recent[Math.floor((recent.length - 1) / 2)].day, recent[recent.length - 1].day,
  ])]
  const reportNote = reportLoading ? t('overviewLoading') : reportFailed ? t('analyticsFailed') : t('overviewNoReport')
  const modelEntries = state.models.status === 'ready' ? state.models.entries : undefined
  const enabledModels = modelEntries ? modelEntries.filter(model => isModelEnabled(model, state.modelVisibility)).length : 0
  return <div className={css.overview}>
    <section className={css.kpis} aria-busy={reportLoading}>
      <Kpi label={t('overviewTodayRequests')}
        value={today === undefined ? '—' : historyNumber(today.requests, locale)}
        title={today === undefined ? undefined : historyNumber(today.requests, locale)}
        foot={today === undefined || totals === undefined ? undefined
          : t('overviewRequestsFoot', {
            day: dayText(today.day, locale),
            count: historyNumber(String(BigInt(totals.requests) / BigInt(dayCount)), locale),
          })} />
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
    {report === null ? <p className={css.note} role={reportLoading ? 'status' : undefined}>{reportNote}</p> : null}
    <div className={css.mainGrid}>
      <section className={css.card}>
        <div className={css.cardHead}>
          <h2 className={css.cardTitle}>{t('overviewCurrentAccount')}</h2>
          <div className={css.cardHeadActions}>
            {accounts.length > 1 ? <select className={css.accountSelect}
              aria-label={t('overviewSwitchAccount')}
              value={accountRef}
              disabled={switchDisabled}
              onChange={event => { void actions.selectAccount(event.target.value) }}>
              {accounts.map(entry => <option key={entry.id} value={entry.apiKeyEnv}>
                {entry.name || t('accountDefault')}
              </option>)}
            </select> : null}
            <Button variant="outline" size="sm" onClick={() => { go('accounts') }}>{t('overviewManageAccounts')}</Button>
          </div>
        </div>
        {active === undefined ? <div className={css.onboard} data-overview-onboarding="">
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
                {availability} · {t(active.configured === undefined ? 'usageLoading'
                  : active.configured ? 'keyConfigured' : 'keyMissing')}
              </span>
            </div>
          </div>
          {usage === null ? <p className={css.note}>{usageNote}</p> : <div className={css.quotas}>
            {WINDOWS.map(window => {
              const item = usage[window]
              const level = quotaLevel(item)
              const percent = Math.min(100, item.percent)
              return <div key={window} className={css.quota}>
                <div className={css.quotaMeta}>
                  <span className={css.quotaName}>{t(WINDOW_COPY[window])}</span>
                  <span className={css.quotaReset}>{resetText(item.resetsAt, t)}</span>
                  <span className={css.quotaPct}>{item.percent}%</span>
                </div>
                <div className={css.bar} data-level={level} role="progressbar"
                  aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}
                  aria-label={t(WINDOW_COPY[window]) + ' ' + item.percent + '%'}>
                  <span className={css.barFill} style={{ width: percent + '%' }} />
                </div>
              </div>
            })}
          </div>}
          {accounts.length > 1 ? <div className={css.fallbackChain}>
            <span className={css.fallbackLabel}>{t('overviewFallbackOrder')}</span>
            <span className={css.fallbackValue} title={fallbackOrder}>{fallbackOrder}</span>
          </div> : null}
        </>}
        {/* With no account the onboarding card owns the whole card: a divider,
            a fallback switch and a second primary CTA under it would compete
            with "Add first account" and promise quota that cannot exist yet. */}
        {active === undefined ? null : <>
          <div className={css.divider} />
          <div className={css.switchRow}>
            <div className={css.switchText}>
              <span className={css.switchTitle}>{t('accountAutoSwitch')}</span>
              <span className={css.switchHint}>{t('accountAutoSwitchHint')}</span>
            </div>
            <Switch checked={state.accounts.autoSwitch} label={t('accountAutoSwitch')}
              disabled={switchDisabled}
              onChange={next => { void actions.setAutoSwitch(next) }} />
          </div>
          {assignSubagents ? <div className={css.switchRow}>
            <div className={css.switchText}>
              <span className={css.switchTitle}>{t('subagentAutoAssign')}</span>
              <span className={css.switchHint}>{t('subagentAutoAssignHint')}</span>
              {poolBlocker || (state.accounts.autoAssignSubagents && (poolProblem || poolCooling)) ? <span className={css.switchHint} role="status">
                {poolPaused ? <strong>{t('subagentPoolPaused')} · </strong> : null}
                {t(poolBlocker ?? poolProblem ?? 'subagentPoolCooling')}
              </span> : null}
            </div>
            <Switch checked={state.accounts.autoAssignSubagents} label={t('subagentAutoAssign')}
              disabled={switchDisabled || (!state.accounts.autoAssignSubagents && poolBlocker !== undefined)}
              onChange={next => { void assignSubagents(next) }} />
          </div> : null}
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
              <span className={css.switchTitle}>{t('enabledLabel')}</span>
              <span className={css.switchHint}>{state.enabled ? t('enabledHint') : t('enabledOff')}</span>
            </div>
            <Switch checked={state.enabled} label={t('enabledLabel')}
              disabled={!state.writable || state.saving || state.pickerSaving}
              onChange={next => { actions.setEnabled(next) }} />
          </div>
          {state.enabledFailed ? <p className={css.failed} role="alert">{t('enabledFailed')}</p> : null}
          <div className={css.switchRow}>
            <div className={css.switchText}>
              <span className={css.switchTitleRow}>
                <span className={css.switchTitle}>{t('freeEnabledLabel')}</span>
                <HintMark hint={t('freeEnabledHint')} />
              </span>
              <span className={css.switchHint}>{t('freeEnabledSummary')}</span>
            </div>
            <Switch checked={state.freeEnabled.text === 'true'} label={t('freeEnabledLabel')}
              disabled={!state.writable || state.saving}
              onChange={next => { actions.edit('freeEnabled', String(next)) }} />
          </div>
          {/* The free channel writes immediately, so its refusal is reported here
              instead of in the shell's staged-draft save bar. */}
          {state.writeFailed === 'freeEnabled'
            ? <p className={css.failed} role="alert">{t('immediateWriteFailed')}</p> : null}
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
            <span className={css.statLabel}>{t('overviewWorkspaceTheme')}</span>
            <span className={css.statValue}>{t(`appearanceTheme_${state.appliedAppearanceTheme}`)}</span>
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
    <section className={css.card + ' ' + css.recentCard}>
      <div className={css.cardHead}>
        <div>
          <h2 className={css.cardTitle}>{t('overviewRecent')}</h2>
          <p className={css.cardSub}>{t('overviewRecentSub')}</p>
        </div>
        <div className={css.recentHeadRight}>
          {recent.length > 0 && maximum > 0n
            ? <span className={css.sparkPeak}>{t('overviewRecentPeak', { tokens: historyNumber(String(maximum), locale, true) })}</span>
            : null}
          <Button variant="ghost" size="sm" onClick={() => { go('usage') }}>
            {t('overviewDetails')}
          </Button>
        </div>
      </div>
      {recent.length === 0 ? <p className={css.note}>{reportNote}</p> : <>
        <p className={css.sparkReadout} role="status" aria-live="polite">
          {inspectedDay
            ? t('overviewRecentReadout', {
              day: dayText(inspectedDay.day, locale),
              tokens: historyNumber(inspectedDay.tokens, locale, true),
              requests: historyNumber(inspectedDay.requests, locale),
              spend: historyMoney(inspectedDay.costMicroCents, locale),
            })
            : t('overviewRecentSelectHint')}
        </p>
        <div className={css.spark} role="group" aria-label={t('overviewRecent') + ' · ' + t('overviewRecentSub')}
          onMouseLeave={() => { setHoveredDay(null) }}>
          {recent.map((day, index) => {
            const tokens = BigInt(day.tokens)
            const empty = tokens === 0n
            const heightPct = empty || maximum === 0n ? 0 : Math.max(4, percentOf(tokens, maximum))
            const selected = activeDayKey === day.day
            const label = t('overviewRecentReadout', {
              day: dayText(day.day, locale),
              tokens: historyNumber(day.tokens, locale, true),
              requests: historyNumber(day.requests, locale),
              spend: historyMoney(day.costMicroCents, locale),
            })
            return <button key={day.day} type="button" className={css.sparkBarBtn}
              aria-label={label}
              aria-pressed={pinnedDay === day.day}
              data-hi={tokens === maximum && maximum > 0n ? 'true' : undefined}
              data-selected={selected ? 'true' : undefined}
              data-empty={empty ? 'true' : undefined}
              onMouseEnter={() => { setHoveredDay(day.day) }}
              onFocus={() => { setHoveredDay(day.day) }}
              onBlur={() => { setHoveredDay(current => current === day.day ? null : current) }}
              onClick={() => { setPinnedDay(current => current === day.day ? null : day.day) }}
              onKeyDown={event => {
                if (event.key === 'Escape') { setPinnedDay(null); setHoveredDay(null); return }
                if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
                event.preventDefault()
                const next = (index + (event.key === 'ArrowRight' ? 1 : recent.length - 1)) % recent.length
                const buttons = event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('button')
                buttons?.[next]?.focus()
              }}>
              <span className={css.sparkBarTrack} aria-hidden="true">
                {empty
                  ? <span className={css.sparkZeroDot} />
                  : <span className={css.sparkBarFill} style={{ height: `${heightPct}%` }} />}
              </span>
            </button>
          })}
        </div>
        <div className={css.sparkAxis} aria-hidden="true">
          {axis.map(day => <span key={day}>{dayText(day, locale)}</span>)}
        </div>
      </>}
    </section>
    <p className={css.footnote}>{t('pageDataNote')}</p>
  </div>
}
