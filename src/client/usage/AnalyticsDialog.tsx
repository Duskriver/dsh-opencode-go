import { Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { ANALYTICS_RANGES, DEFAULT_OPENCODE_GO_THEME, type AnalyticsRange } from '../../shared/contracts.ts'
import { formatDateTime } from '../format.ts'
import { GoRowIcon } from '../GoMark.tsx'
import { themeStyle } from '../theme/tokens.ts'
import { useGoThemeTokens } from '../theme/host-scheme.ts'
import type { en } from '../i18n/index.ts'
import css from './AnalyticsDialog.module.css'
import { type AnalyticsDashboardDataProps, useAnalyticsData, errorText } from './analytics-data.ts'
import { AnalyticsIcon } from './AnalyticsIcons.tsx'
import { OverviewBand, QuotaPanel } from './AnalyticsSummary.tsx'
import { AnalyticsTrend } from './AnalyticsTrend.tsx'
import { AnalyticsModels } from './AnalyticsModels.tsx'

const RANGE_LABELS = {
  today: 'analyticsRangeToday',
  '7d': 'analyticsRange7d',
  '30d': 'analyticsRange30d',
  '90d': 'analyticsRange90d',
} as const satisfies Record<AnalyticsRange, keyof typeof en>

export interface AnalyticsDashboardProps extends AnalyticsDashboardDataProps {
  variant?: 'dialog' | 'page'
  onClose?: () => void
}

export interface AnalyticsDialogProps extends AnalyticsDashboardDataProps {
  open: boolean
  onClose: () => void
  contextKey?: string | number
}

export function AnalyticsDialog(props: AnalyticsDialogProps) {
  const { open, onClose, contextKey, ...dashboard } = props
  return (
    <Modal open={open} onClose={onClose} title={props.t('analyticsTitle')} headless className={css.shell}>
      {open ? <AnalyticsDashboard key={contextKey} {...dashboard} variant="dialog" onClose={onClose} /> : null}
    </Modal>
  )
}

export function AnalyticsDashboard(props: AnalyticsDashboardProps) {
  const { accounts, onClose, t, getLocale, theme = DEFAULT_OPENCODE_GO_THEME, variant = 'dialog' } = props
  const tokens = useGoThemeTokens(theme)
  const locale = getLocale?.()
  const {
    accountRef,
    accountName,
    accountEnabled,
    setSelected,
    range,
    setRange,
    ready,
    key,
    report,
    error,
    quota,
    loading,
    refresh,
  } = useAnalyticsData(props)
  const HeadingTag = variant === 'page' ? 'h2' : 'h1'
  const currentQuota = accountEnabled && quota?.reading && !quota.failure ? quota.reading.usage : null
  const quotaFailed = accountEnabled && Boolean(quota?.failure)
  const showQuotaSlot = currentQuota !== null || quotaFailed
  const statusText = report
    ? `${t('analyticsRefreshed')} ${formatDateTime(report.generatedAt, locale, { timeZone: 'UTC', hour: '2-digit', minute: '2-digit' })} UTC`
    : ''

  return (
    <div className={css.dashboard} style={themeStyle(tokens)} aria-busy={loading} data-variant={variant}>
      <header className={css.header}>
        <div className={css.brand}>
          <span className={css.brandIcon}>
            <GoRowIcon size={17} />
          </span>
          <span>{t('titleLabel')}</span>
        </div>
        {onClose ? (
          <button type="button" className={css.iconButton} onClick={onClose} aria-label={t('analyticsClose')}>
            <AnalyticsIcon name="close" />
          </button>
        ) : null}
      </header>

      <div className={css.heading}>
        <div>
          <HeadingTag className={css.headingTitle}>{t('analyticsTitle')}</HeadingTag>
          <p>{t('analyticsSubtitle')}</p>
        </div>
        <span className={css.source}>
          <i />
          {t('analyticsKicker')}
        </span>
      </div>

      <div className={css.toolbar}>
        <div className={css.toolbarLeft}>
          <label className={css.accountSelect}>
            <span className={css.accountLabel}>{t('analyticsAccountShort')}</span>
            <span className={css.accountSep} aria-hidden="true" />
            <select
              aria-label={t('analyticsAccount')}
              value={accountRef}
              onChange={event => {
                setSelected(event.target.value)
              }}
              disabled={!accounts.length}
            >
              {accounts.map(a => (
                <option key={a.apiKeyEnv} value={a.apiKeyEnv}>
                  {a.enabled === false ? `${a.name || t('accountDefault')} (${t('poolOff')})` : (a.name || t('accountDefault'))}
                </option>
              ))}
            </select>
            <span className={css.accountChevron} aria-hidden="true">
              <AnalyticsIcon name="chevronDown" />
            </span>
          </label>
          <div className={css.statusStamp} aria-live="polite">
            {statusText ? <span>{statusText}</span> : null}
            {loading && report ? <span>{t('analyticsRefreshing')}</span> : null}
          </div>
        </div>

        <div className={css.toolbarRight}>
          <div className={css.rangeGroup} role="group" aria-label={t('analyticsRange')}>
            {ANALYTICS_RANGES.map(value => (
              <button
                type="button"
                key={value}
                aria-pressed={value === range}
                onClick={() => {
                  setRange(value)
                }}
              >
                {t(RANGE_LABELS[value])}
              </button>
            ))}
          </div>
          <span className={css.utc}>UTC</span>
          <div className={css.toolbarActions}>
            <button
              type="button"
              className={css.iconButton}
              data-loading={loading ? 'true' : undefined}
              onClick={refresh}
              disabled={!ready || loading || !accountRef}
              aria-label={t('analyticsRefresh')}
              title={t('analyticsRefresh')}
            >
              <AnalyticsIcon name="refresh" />
            </button>
          </div>
        </div>
      </div>

      {!accountRef ? (
        <div className={css.state}>
          <AnalyticsIcon name="chart" />
          <p>{t('analyticsNoAccounts')}</p>
        </div>
      ) : null}
      {accountRef && !ready ? (
        <div className={css.state} role="status">
          <p>{t('analyticsUnavailable')}</p>
        </div>
      ) : null}
      {error ? (
        <div className={css.notice} role="alert">
          <span>{report ? t('analyticsStale') : errorText(error, t)}</span>
          <button type="button" onClick={refresh} disabled={loading}>
            {t('analyticsRetry')}
          </button>
        </div>
      ) : null}
      {loading && !report && accountRef ? (
        <div className={css.state} role="status">
          <span className={css.spinner} />
          <p>{t('analyticsLoading')}</p>
        </div>
      ) : null}

      {report ? (
        <OverviewBand
          report={report}
          range={range}
          quota={currentQuota}
          quotaFailed={quotaFailed}
          showQuotaSlot={showQuotaSlot}
          accountName={accountName}
          t={t}
          locale={locale}
        />
      ) : showQuotaSlot ? (
        <section className={css.quotaStandalone} aria-label={t('analyticsQuota')}>
          <QuotaPanel
            quota={currentQuota}
            quotaFailed={quotaFailed}
            accountName={accountName}
            t={t}
            locale={locale}
          />
        </section>
      ) : null}

      {report ? (
        report.totals.requests === '0' ? (
          <div className={css.empty}>
            <AnalyticsIcon name="chart" />
            <p>{t('analyticsEmpty')}</p>
          </div>
        ) : (
          <>
            {report.byDay && report.byDay.length > 0 ? (
              <AnalyticsTrend key={key} days={report.byDay} t={t} locale={locale} />
            ) : null}
            <AnalyticsModels key={`${key}:models`} rows={report.byModel} totals={report.totals} t={t} locale={locale} />
          </>
        )
      ) : null}

      <footer className={css.footer}>
        <span>{t('analyticsKicker')} · {t('analyticsLagHint')}</span>
        <span>{t('analyticsAmountHint')}</span>
      </footer>
    </div>
  )
}
