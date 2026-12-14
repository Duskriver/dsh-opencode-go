import type { GoAccount } from '../../shared/contracts.ts'
import { useEffect } from 'react'
import { AnalyticsDashboard } from '../usage/AnalyticsDialog.tsx'
import { useAnalyticsReady } from '../usage/analytics-data.ts'
import { consumeUsageAccount, useUsageNavigation } from './nav.ts'
import type { PageViewProps } from './types.ts'
import css from './Page.module.css'

function toAccounts(entries: PageViewProps['state']['accounts']['entries']): GoAccount[] {
  return entries.map(({ id, name, apiKeyEnv }) => ({ id, name, apiKeyEnv }))
}

export function UsagePage(props: PageViewProps) {
  const { state, actions } = props
  const { analyticsReady, readAnalytics, exportAnalytics, usageStore } = actions.readers ?? {}
  const ready = useAnalyticsReady(analyticsReady)
  const request = useUsageNavigation()
  useEffect(() => {
    if (ready && readAnalytics) consumeUsageAccount(request)
  }, [ready, readAnalytics, request])
  if (!ready || readAnalytics === undefined) {
    return (
      <div className={css.usagePage}>
        <section className={css.usageUnavailable} role="status">
          <p>{actions.t('analyticsUnavailable')}</p>
        </section>
      </div>
    )
  }
  return (
    <div className={css.usagePage}>
      <AnalyticsDashboard
        key={request.revision}
        variant="page"
        readAnalytics={readAnalytics}
        exportAnalytics={exportAnalytics}
        usageStore={usageStore}
        accounts={toAccounts(state.accounts.entries)}
        activeRef={request.accountRef ?? state.accounts.activeRef}
        theme={state.appliedAppearanceTheme}
        t={actions.t}
        getLocale={actions.getLocale}
      />
    </div>
  )
}
