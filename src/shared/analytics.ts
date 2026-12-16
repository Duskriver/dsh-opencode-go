import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { validReleaseDate } from './pricing.ts'
import { parseRef } from './accounts.ts'

export const ANALYTICS_RANGES = ['today', '7d', '30d', '90d'] as const
export type AnalyticsRange = typeof ANALYTICS_RANGES[number]

export interface AnalyticsQuery {
  accountRef: string
  range: AnalyticsRange
  refresh?: boolean
  includeDays?: boolean
}

export const ANALYTICS_TOTAL_FIELDS = ['requests', 'inputTokens', 'outputTokens', 'cacheReadTokens',
  'cacheWrite5mTokens', 'cacheWrite1hTokens', 'cacheWriteTokens', 'tokens', 'costMicroCents'] as const

export type AnalyticsTotals = Record<typeof ANALYTICS_TOTAL_FIELDS[number], string>

export interface AnalyticsModelRow extends AnalyticsTotals { provider: string; model: string }
export interface AnalyticsDayRow extends AnalyticsTotals { day: string }

export interface AnalyticsReport {
  accountRef: string
  source: string
  generatedAt: number
  period: AnalyticsRange
  range: { from: number; to: number }
  timeZone: 'UTC'
  totals: AnalyticsTotals
  byModel: AnalyticsModelRow[]
  byDay?: AnalyticsDayRow[]
}

export type AnalyticsFailureReason = 'invalid-query' | 'unknown-account' | 'missing-credential'
  | 'credential-unavailable' | 'unsupported-gateway' | 'invalid-proxy' | 'permission-denied'
  | 'upstream' | 'network' | 'timeout' | 'invalid-response'

function object(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid analytics ' + field)
  return value as Record<string, unknown>
}

function integer(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > 8_640_000_000_000_000) {
    throw new Error('Invalid analytics ' + field)
  }
  return value
}

function text(value: unknown, field: string, max = 128): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error('Invalid analytics ' + field)
  }
  return value
}

export function parseAnalyticsQuery(value: unknown): AnalyticsQuery {
  const row = object(value, 'query')
  const accountRef = parseRef(row.accountRef)
  if (!ANALYTICS_RANGES.includes(row.range as AnalyticsRange)) throw new Error('Invalid analytics range')
  if (row.refresh !== undefined && typeof row.refresh !== 'boolean') throw new Error('Invalid analytics refresh')
  if (row.includeDays !== undefined && typeof row.includeDays !== 'boolean') throw new Error('Invalid analytics includeDays')
  return { accountRef, range: row.range as AnalyticsRange,
    ...(row.refresh === undefined ? {} : { refresh: row.refresh }),
    ...(row.includeDays ? { includeDays: true } : {}) }
}

function analyticsTotals(value: unknown): AnalyticsTotals {
  const row = object(value, 'totals')
  const totals = {} as AnalyticsTotals
  for (const field of ANALYTICS_TOTAL_FIELDS) {
    if (typeof row[field] !== 'string' || !/^(?:0|[1-9]\d*)$/.test(row[field] as string)) {
      throw new Error('Invalid analytics ' + field)
    }
    totals[field] = row[field] as string
  }
  return totals
}

export function parseAnalyticsReport(value: unknown): AnalyticsReport {
  const row = object(value, 'report')
  const range = object(row.range, 'range')
  const from = integer(range.from, 'range.from'), to = integer(range.to, 'range.to')
  if (from > to || row.timeZone !== 'UTC' || !ANALYTICS_RANGES.includes(row.period as AnalyticsRange)
    || !Array.isArray(row.byModel)) {
    throw new Error('Invalid analytics report')
  }
  if (row.byDay !== undefined && (!Array.isArray(row.byDay) || row.byDay.length > 90)) throw new Error('Invalid analytics days')
  const byDay = row.byDay?.map(value => {
    const day = object(value, 'day')
    if (!validReleaseDate(day.day)) throw new Error('Invalid analytics day')
    return { day: day.day, ...analyticsTotals(day) }
  })
  return {
    ...(byDay ? { byDay } : {}),
    accountRef: parseRef(row.accountRef), source: text(row.source, 'source'),
    generatedAt: integer(row.generatedAt, 'generatedAt'), period: row.period as AnalyticsRange,
    range: { from, to }, timeZone: 'UTC', totals: analyticsTotals(row.totals),
    byModel: row.byModel.map(value => {
      const model = object(value, 'model')
      return { provider: text(model.provider, 'provider', 1024), model: text(model.model, 'model', 1024), ...analyticsTotals(model) }
    }),
  }
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    'opencode-go/analytics-unavailable': {
      readonly reason: AnalyticsFailureReason
      readonly retryable: boolean
      readonly retainPrevious?: boolean
      readonly source?: string
    }
  }
  interface TypertRemoteNamespaceMap {
    opencodeGoAnalytics: {
      read(query: AnalyticsQuery, signal?: AbortSignal): Promise<RemoteResult<AnalyticsReport>>
    }
  }
}
