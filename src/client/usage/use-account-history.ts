import { useEffect, useRef, useState } from 'react'
import type { AnalyticsRange, AnalyticsReport } from '../../shared/contracts.ts'
import type { QuotaSurfaceSharedProps } from './usage-shared.tsx'

export type DailyReport = AnalyticsReport & Required<Pick<AnalyticsReport, 'byDay'>>

const DAY_MS = 86_400_000

export function utcToday(): string {
  return new Date().toISOString().slice(0, 10)
}

/** A visible overview owns one request. Never carry yesterday's or another identity's rows forward. */
export function useAccountHistory(
  active: boolean,
  accountRef: string,
  range: AnalyticsRange,
  read: QuotaSurfaceSharedProps['readAnalytics'],
  identity = '',
) {
  const reader = useRef(read)
  reader.current = read
  const [snapshot, setSnapshot] = useState<{ key: string; report?: DailyReport; failure?: unknown; loading: boolean }>()
  const reload = useRef<() => void>(() => {})
  const key = JSON.stringify([identity, accountRef, range])
  const enabled = active && !!read && !!accountRef
  useEffect(() => {
    if (!enabled) return
    let pending: AbortController | undefined
    let timer: ReturnType<typeof setTimeout>
    const load = (force = false) => {
      clearTimeout(timer)
      pending?.abort()
      if ((!force && document.visibilityState === 'hidden') || !reader.current) return
      const controller = new AbortController()
      pending = controller
      const day = utcToday()
      const requestKey = key + day
      setSnapshot(old => ({ key: requestKey, loading: true, report: old?.key === requestKey ? old.report : undefined }))
      const query = { accountRef, range, includeDays: true, ...(force ? { refresh: true } : {}) }
      void reader.current(query, controller.signal).then(report => {
        if (controller.signal.aborted || day !== utcToday()) return
        if (report.accountRef !== accountRef || report.period !== range) throw new Error('History identity mismatch')
        if (!report.byDay?.length) throw new Error('Missing daily usage history')
        setSnapshot({ key: requestKey, report: { ...report, byDay: report.byDay }, loading: false })
      }).catch((failure: unknown) => {
        if (!controller.signal.aborted) setSnapshot({ key: requestKey, failure, loading: false })
      })
      timer = setTimeout(load, Math.min(60_000, DAY_MS - Date.now() % DAY_MS))
    }
    const visibility = () => load()
    reload.current = () => load(true)
    document.addEventListener('visibilitychange', visibility)
    load()
    return () => {
      reload.current = () => {}
      clearTimeout(timer)
      pending?.abort()
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [enabled, accountRef, key, range])
  const current = enabled && snapshot?.key === key + utcToday() ? snapshot : undefined
  return {
    report: current?.report ?? null, loading: current?.loading ?? enabled,
    failure: current?.failure, refresh: () => reload.current(),
  }
}
