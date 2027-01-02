import { useEffect, useState } from 'react'
import { type GoUsage } from '../../../shared/contracts.ts'

const QUOTA_FORECAST_STORAGE_KEY = 'dsh-opencode-go:quota-period:v2'

export interface ForecastBaseline {
  account: string
  reset: string
  start?: string
}

export interface MonthlyForecast {
  percent: number
  resetsAt: string
  projected?: number
  pace?: number
  daysToLimit?: number
}

export function readForecastBaselines(): Record<string, ForecastBaseline> {
  try {
    if (typeof localStorage === 'undefined') return {}
    const parsed = JSON.parse(localStorage.getItem(QUOTA_FORECAST_STORAGE_KEY) ?? '{}') as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const result: Record<string, ForecastBaseline> = Object.create(null)
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue
      const row = value as Record<string, unknown>
      if (typeof row.reset !== 'string' || !Number.isFinite(Date.parse(row.reset))) continue
      if (row.start !== undefined && (typeof row.start !== 'string' || !Number.isFinite(Date.parse(row.start)))) continue
      if (typeof row.account !== 'string') continue
      result[key] = { account: row.account, reset: row.reset, ...(row.start === undefined ? {} : { start: row.start }) }
    }
    return result
  } catch { return {} }
}

const forecastSources = new Map<string, string>()

export function forgetQuotaPeriod(ref: string): void {
  const saved = readForecastBaselines()
  forecastSources.delete(ref)
  if (!Object.hasOwn(saved, ref)) return
  delete saved[ref]
  try { localStorage.setItem(QUOTA_FORECAST_STORAGE_KEY, JSON.stringify(saved)) } catch {}
}

const dayMs = 86_400_000

export function nextPeriod(previous: ForecastBaseline | undefined, account: string, reset: string, now: number): ForecastBaseline {
  const end = Date.parse(reset)
  if (!previous || previous.account !== account) return { account, reset }
  const start = Date.parse(previous.reset)
  if (end === start) return previous
  // A new reset date before the old boundary is a correction, not a renewal.
  const days = (end - start) / dayMs
  return start <= now && now < end && days >= 27 && days <= 32
    ? { account, reset, start: previous.reset } : { account, reset }
}

export function useMonthlyForecast(usage: GoUsage | undefined, ref: string, account: string): MonthlyForecast | undefined {
  const [baseline, setBaseline] = useState<ForecastBaseline>()
  const reset = usage?.monthly.resetsAt
  const source = usage?.source
  useEffect(() => {
    if (!reset || !Number.isFinite(Date.parse(reset))) return
    const saved = readForecastBaselines()
    // source is an opaque, per-host UUID. Never persist keys or proxy URLs.
    const known = forecastSources.get(ref)
    const previous = known && known !== source ? undefined : saved[ref]
    if (source) forecastSources.set(ref, source)
    const next = nextPeriod(previous, account, reset, Date.now())
    setBaseline(next)
    if (saved[ref] !== next) {
      saved[ref] = next
      try { localStorage.setItem(QUOTA_FORECAST_STORAGE_KEY, JSON.stringify(saved)) } catch {}
    }
  }, [account, ref, reset, source])
  if (usage === undefined) return undefined
  const monthly = usage.monthly
  const end = Date.parse(monthly.resetsAt)
  const start = baseline?.account === account && Date.parse(baseline.reset) === end && baseline.start
    ? Date.parse(baseline.start) : NaN
  const now = Date.now()
  const elapsed = now - start
  const total = end - start
  if (!Number.isFinite(elapsed) || !Number.isFinite(total) || total < 27 * dayMs || total > 32 * dayMs || elapsed < dayMs
    || now >= end || monthly.percent <= 0) {
    return { percent: monthly.percent, resetsAt: monthly.resetsAt }
  }
  const elapsedDays = elapsed / dayMs
  const totalDays = total / dayMs
  const pace = monthly.percent / elapsedDays
  const projected = pace * totalDays
  const daysToLimit = projected > 100 ? Math.max(0, (100 - monthly.percent) / pace) : undefined
  return {
    percent: monthly.percent,
    resetsAt: monthly.resetsAt,
    projected,
    pace,
    ...(daysToLimit === undefined ? {} : { daysToLimit }),
  }
}
