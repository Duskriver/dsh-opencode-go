import { Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { DEFAULT_OPENCODE_GO_THEME, type AnalyticsRange } from '../../shared/contracts.ts'
import { formatDateTime } from '../format.ts'
import { themeStyle } from '../theme/tokens.ts'
import { useGoThemeTokens } from '../theme/host-scheme.ts'
import type { en } from '../i18n/index.ts'
import css from './AnalyticsDialog.module.css'
import { type AnalyticsDashboardDataProps, useAnalyticsData, errorText } from './analytics-data.ts'
import { Kpis, QuotaStrip } from './AnalyticsSummary.tsx'
import { AnalyticsModels } from './AnalyticsModels.tsx'
import { AnalyticsTrend } from './AnalyticsTrend.tsx'

const RANGES: AnalyticsRange[] = ['today', '7d', '30d', '90d']
const RANGE_LABELS = {
  today: 'analyticsRangeToday',
  '7d': 'analyticsRange7d',
  '30d': 'analyticsRange30d',
  '90d': 'analyticsRange90d',
} as const satisfies Record<AnalyticsRange, keyof typeof en>
function Icon({ name }: { name: 'close' | 'refresh' | 'download' | 'chart' }) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {name === 'close' ? (
        <path d="m5 5 10 10M15 5 5 15" />
      ) : name === 'refresh' ? (
        <>
          <path d="M16.5 9A6.5 6.5 0 1 1 14 4.8" />
          <path d="M16.5 3v4h-4" />
        </>
      ) : name === 'download' ? (
        <>
          <path d="M10 3v9m-3-3 3 3 3-3M4 13v4h12v-4" />
        </>
      ) : (
        <>
          <path d="M3 3v14h14M6 13V9m4 4V5m4 8V7" />
        </>
      )}
    </svg>
  )
}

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
  const { accounts, exportAnalytics, onClose, t, getLocale, theme = DEFAULT_OPENCODE_GO_THEME, variant = 'dialog' } = props
  const tokens = useGoThemeTokens(theme)
  const locale = getLocale?.()
  const {
    accountRef,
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
    exportState,
    download,
  } = useAnalyticsData(props)
  const exporting = exportState === 'busy'
  const exported = exportState === 'done'
  const HeadingTag = variant === 'page' ? 'h2' : 'h1'
  return (
    <div className={css.dashboard} style={themeStyle(tokens)} aria-busy={loading} data-variant={variant}>
      <header className={css.header}>
        <div className={css.brand}>
          <span className={css.brandIcon}>
            <Icon name="chart" />
          </span>
          <span>{t('titleLabel')}</span>
        </div>
        {onClose ? (
          <button type="button" className={css.iconButton} onClick={onClose} aria-label={t('analyticsClose')}>
            <Icon name="close" />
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
        <label className={css.accountSelect}>
          <span>{t('analyticsAccount')}</span>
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
                {a.name || t('accountDefault')}
              </option>
            ))}
          </select>
        </label>
        <div className={css.rangeGroup} role="group" aria-label={t('analyticsRange')}>
          {RANGES.map(value => (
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
            onClick={refresh}
            disabled={!ready || loading || !accountRef}
            aria-label={t('analyticsRefresh')}
            title={t('analyticsRefresh')}
          >
            <Icon name="refresh" />
          </button>
          {exportAnalytics ? (
            <button
              type="button"
              className={css.exportButton}
              data-exported={exported ? 'true' : undefined}
              onClick={() => {
                void download()
              }}
              disabled={!ready || exporting || !report}
              title={t('analyticsExportHint')}
            >
              <Icon name="download" />
              {exporting ? t('analyticsExporting') : exported ? t('analyticsExported') : t('analyticsExport')}
            </button>
          ) : null}
        </div>
      </div>
      <div className={css.statusRow} aria-live="polite">
        <span>
          {report
            ? `${t('analyticsRefreshed')} ${formatDateTime(report.generatedAt, locale, { timeZone: 'UTC', hour: '2-digit', minute: '2-digit' })} UTC`
            : ''}
        </span>
        {loading && report ? <span>{t('analyticsRefreshing')}</span> : null}
      </div>
      {exportState === 'failed' ? (
        <p className={css.notice} role="alert">
          {t('analyticsExportFailed')}
        </p>
      ) : null}
      {!accountRef ? (
        <div className={css.state}>
          <Icon name="chart" />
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
      {report ? <Kpis report={report} t={t} locale={locale} /> : null}
      {quota?.reading && !quota.failure ? (
        <QuotaStrip quota={quota.reading.usage} t={t} locale={locale} />
      ) : quota?.failure ? (
        <p className={css.quotaUnavailable}>{t('analyticsQuotaFailed')}</p>
      ) : null}
      {report ? (
        <>
          {report.totals.requests === '0' ? (
            <div className={css.empty}>
              <Icon name="chart" />
              <p>{t('analyticsEmpty')}</p>
            </div>
          ) : (
            <>
              <AnalyticsTrend key={key} days={report.byDay} t={t} locale={locale} />
              <AnalyticsModels key={`${key}:models`} rows={report.byModel} totals={report.totals} t={t} locale={locale} />
            </>
          )}
        </>
      ) : null}
      <footer className={css.footer}>
        <span>
          {t('analyticsKicker')} · {t('analyticsLagHint')}
        </span>
        <span>{t('analyticsAmountHint')}</span>
      </footer>
    </div>
  )
}
