import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { clampPercent, poolAveragePercents } from '../../../shared/formatters.ts'
import { USAGE_WINDOWS, type AccountPoolStatus, type GoAccount } from '../../../shared/contracts.ts'
import { formatTranslated, useUsageRevision, type QuotaSurfaceSharedProps } from '../usage-shared.tsx'

import css from '../SidebarQuota.module.css'

function percentTone(percent: number): 'normal' | 'high' | 'limited' {
  if (percent >= 100) return 'limited'
  return percent >= 80 ? 'high' : 'normal'
}

const poolWindowLabel = { rolling: 'usageRollingShort', weekly: 'usageWeekShort', monthly: 'usageMonthShort' } as const

export function PoolSummary({ store, read, accounts, activeRef, refreshToken, t, compact = false }: {
  store: QuotaSurfaceSharedProps['usageStore']
  read: () => Promise<AccountPoolStatus>
  accounts: readonly GoAccount[]
  activeRef: string
  refreshToken: number
  t: QuotaSurfaceSharedProps['t']
  compact?: boolean
}) {
  const refs = accounts.map(row => row.apiKeyEnv).join(',')
  const revision = useUsageRevision(store)
  const [poolState, setPoolState] = useState<{ eligible: readonly string[]; ready: number }>({ eligible: [], ready: 0 })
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
        const cooling = (pool.coolingRefs ?? []).filter(ref => nextEligible.includes(ref))
        const nextReady = Math.max(0, nextEligible.length - cooling.length)
        setPoolState(previous =>
          previous.ready === nextReady
          && previous.eligible.length === nextEligible.length
          && previous.eligible.every((ref, i) => ref === nextEligible[i])
            ? previous : { eligible: nextEligible, ready: nextReady },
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
        if (!stopped && currentRun === run) setPoolState({ eligible: [], ready: 0 })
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
    const averages = poolAveragePercents(poolState.eligible, ref => {
      const snapshot = store.getSnapshot(ref)
      return snapshot.reading && !snapshot.failure ? snapshot.reading.usage : undefined
    })
    return averages ? averages.join(',') : ''
  }, () => '')

  if (!summary) return null
  const values = summary.split(',').map(Number)
  const total = poolState.eligible.length
  return <PoolVisual values={values} total={total} ready={poolState.ready} compact={compact} t={t} />
}

export function PoolVisual({ values, total, ready, compact, t }: {
  values: number[]
  total: number
  ready: number
  compact: boolean
  t: QuotaSurfaceSharedProps['t']
}) {
  const dotTone = ready === 0 ? 'limited' : ready < total ? 'warn' : 'ok'
  const availability = formatTranslated(t, 'poolAvailability', { ready, total })
  const summaryLabel = `${t('poolUsed')}: ${USAGE_WINDOWS.map((key, index) => `${t(`usage_${key}`)} ${values[index]}%`).join(' · ')} (${availability})`

  if (compact) {
    return <span className={css.poolCompact} title={`${t('poolAverageHint')} · ${availability}`} aria-label={summaryLabel}>
      <span className={css.poolCompactHead}>
        <span className={css.poolDot} data-tone={dotTone} aria-hidden="true" />
        <strong className={css.poolCompactLabel}>{t('poolUsedShort')}</strong>
        <span className={css.poolCount} data-tone={dotTone}>{ready}/{total}</span>
      </span>
      <span className={css.poolCompactValues}>
        {USAGE_WINDOWS.map((key, index) => {
          const percent = values[index]!
          const tone = percentTone(percent)
          return <span className={css.poolCompactItem} key={key} data-level={tone}>
            <small>{t(poolWindowLabel[key])}</small>
            <b>{percent}%</b>
          </span>
        })}
      </span>
    </span>
  }

  return <span className={css.poolCard} title={t('poolAverageHint')} aria-label={summaryLabel}>
    <span className={css.poolHead}>
      <span className={css.poolLabel}>
        <span className={css.poolDot} data-tone={dotTone} aria-hidden="true" />
        <strong>{t('poolUsed')}</strong>
      </span>
      <span className={css.poolCount} data-tone={dotTone}>{availability}</span>
    </span>
    <span className={css.poolMetrics}>
      {USAGE_WINDOWS.map((key, index) => {
        const percent = values[index]!
        const tone = percentTone(percent)
        return <span className={css.poolMetric} key={key}>
          <span className={css.poolMetricTop}>
            <span className={css.poolMetricName}>{t(`usage_${key}`)}</span>
            <span className={css.poolMetricShort} aria-hidden="true">{t(poolWindowLabel[key])}</span>
            <strong data-level={tone}>{percent}%</strong>
          </span>
          <span className={css.poolBar} aria-hidden="true">
            <i className={css.poolBarFill} data-level={tone} style={{ width: `${clampPercent(percent)}%` }} />
          </span>
        </span>
      })}
    </span>
  </span>
}
