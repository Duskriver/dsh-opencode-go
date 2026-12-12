import type {
  GoModel,
  GoModelPrice,
  GoPlan,
  GoUsage,
} from './contracts.ts'
import { evaluateMultiplierBreakdown } from './pricing.ts'

export const GO_ROLLING_SHARE = 0.2
export const GO_WEEKLY_SHARE = 0.5
export const GO_MONTHLY_SHARE = 1.0

export const STANDARD_QUOTA_SHARE = 1 / 50_000

export const QUOTA_WORKLOAD_PROFILES = ['chat', 'coding', 'agent'] as const

export type QuotaWorkloadProfile = typeof QUOTA_WORKLOAD_PROFILES[number]

export const QUOTA_WORKLOAD_TOKENS: Record<QuotaWorkloadProfile, {
  readonly input: number
  readonly cacheRead: number
  readonly output: number
}> = {
  chat: { input: 800, cacheRead: 4_000, output: 350 },
  coding: { input: 1_000, cacheRead: 44_000, output: 450 },
  agent: { input: 2_000, cacheRead: 120_000, output: 900 },
}

export const TYPICAL_REQUEST_TOKENS = QUOTA_WORKLOAD_TOKENS.coding

export type QuotaWindowKey = 'rolling' | 'weekly' | 'monthly'

export interface EffectiveRemainingQuota {
  readonly ratio: number
  readonly bottleneck: QuotaWindowKey
  readonly limited: boolean
}

export interface WindowRequestEstimate {
  readonly rolling: number
  readonly weekly: number
  readonly monthly: number
}

export type ModelQuotaEstimate =
  | { readonly kind: 'free' }
  | {
    readonly kind: 'go'
    readonly plan: GoPlan
    readonly monthlyUsd: number
    readonly requestUsd: number
    readonly fullRequests: WindowRequestEstimate
    readonly peakFactor?: number
    readonly isPeak: boolean
    readonly multiplier: number
    readonly quotaMultiplier: number
    readonly baseQuotaMultiplier: number
    readonly peakQuotaMultiplier?: number
    readonly hasContextTiers: boolean
    readonly minTierThreshold?: number
    readonly upcomingDateChange?: {
      readonly date: string
      readonly factor: number
      readonly quotaMultiplier: number
    }
    readonly bottleneck?: QuotaWindowKey
    readonly limited: boolean
    readonly remainingRequests?: number
  }

export function formatQuotaMultiplier(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return ''
  if (value < 0.01) return '<0.01×'
  if (value < 9.995) return `${value.toFixed(2)}×`
  if (value < 99.95) return `${value.toFixed(1)}×`
  return `${Math.round(value)}×`
}

export function isFreePrice(price: GoModelPrice | undefined): boolean {
  if (price === undefined) return false
  return [price, ...price.tiers ?? []].every(rates =>
    rates.input === 0 && rates.output === 0 && rates.cacheRead === 0 && rates.cacheWrite === 0)
}

export function effectiveUsageRemainingRatio(usage: GoUsage): EffectiveRemainingQuota {
  const candidates: Array<{ key: QuotaWindowKey; ratio: number; limited: boolean }> = (
    [
      ['rolling', GO_ROLLING_SHARE],
      ['weekly', GO_WEEKLY_SHARE],
      ['monthly', GO_MONTHLY_SHARE],
    ] as const
  ).map(([key, share]) => {
    const win = usage[key]
    const limited = win.status === 'rate-limited' || win.percent >= 100
    const remaining = limited ? 0 : Math.max(0, 100 - win.percent) / 100
    return { key, ratio: share * remaining, limited }
  })

  let chosen = candidates[0]!
  for (const candidate of candidates.slice(1)) {
    if (candidate.ratio < chosen.ratio || (candidate.ratio === chosen.ratio && candidate.limited && !chosen.limited)) {
      chosen = candidate
    }
  }
  return {
    ratio: chosen.ratio,
    bottleneck: chosen.key,
    limited: chosen.limited || chosen.ratio <= 0,
  }
}

export function estimateRequestCostUsd(
  price: GoModelPrice | undefined,
  profile: QuotaWorkloadProfile = 'coding',
): number | undefined {
  if (!price) return undefined
  const tokens = QUOTA_WORKLOAD_TOKENS[profile]
  const totalInput = tokens.input + tokens.cacheRead
  let rates: Pick<GoModelPrice, 'input' | 'output' | 'cacheRead'> = price
  if (price.tiers && price.tiers.length > 0) {
    for (const tier of price.tiers) {
      if (totalInput > tier.inputTokensAbove) rates = tier
    }
  }
  const cacheReadRate = rates.cacheRead > 0 ? rates.cacheRead : rates.input
  const usd = (
    tokens.input * rates.input
    + tokens.cacheRead * cacheReadRate
    + tokens.output * rates.output
  ) / 1_000_000
  if (!Number.isFinite(usd) || usd <= 0) return undefined
  return usd
}

function usdToRequests(budgetUsd: number, requestUsd: number, multiplier: number): number {
  if (!Number.isFinite(budgetUsd) || budgetUsd <= 0 || !Number.isFinite(multiplier) || multiplier <= 0) return 0
  return Math.floor(budgetUsd / (requestUsd * multiplier))
}

export function estimateModelQuota(input: {
  model: GoModel
  plan: GoPlan
  usage?: GoUsage
  nowMs?: number
  profile?: QuotaWorkloadProfile
}): ModelQuotaEstimate | undefined {
  const { model, plan, usage, nowMs = Date.now(), profile = 'coding' } = input
  if (isFreePrice(model.price) || model.source === 'free') return { kind: 'free' }
  const monthlyUsd = model.goMonthlyUsage?.[plan]
  if (monthlyUsd === undefined || !Number.isFinite(monthlyUsd) || monthlyUsd <= 0) return undefined
  const requestUsd = estimateRequestCostUsd(model.price, profile)
  if (requestUsd === undefined) return undefined

  const breakdown = evaluateMultiplierBreakdown(model.pricingMultipliers, nowMs)
  const multiplier = breakdown.total
  const peakFactor = breakdown.maxRecurringPeak
  const baseQuotaMultiplier = (requestUsd * breakdown.dated) / (monthlyUsd * STANDARD_QUOTA_SHARE)
  const quotaMultiplier = baseQuotaMultiplier * breakdown.recurring
  const peakQuotaMultiplier = peakFactor === undefined ? undefined : baseQuotaMultiplier * peakFactor
  const tiers = model.price?.tiers
  const minTierThreshold = tiers && tiers.length > 0
    ? Math.min(...tiers.map(tier => tier.inputTokensAbove))
    : undefined
  const remaining = usage ? effectiveUsageRemainingRatio(usage) : undefined
  const limited = remaining?.limited ?? false
  const remainingRequests = remaining
    ? (limited ? 0 : usdToRequests(monthlyUsd * remaining.ratio, requestUsd, multiplier))
    : undefined

  return {
    kind: 'go',
    plan,
    monthlyUsd,
    requestUsd,
    fullRequests: {
      rolling: usdToRequests(monthlyUsd * GO_ROLLING_SHARE, requestUsd, breakdown.dated),
      weekly: usdToRequests(monthlyUsd * GO_WEEKLY_SHARE, requestUsd, breakdown.dated),
      monthly: usdToRequests(monthlyUsd * GO_MONTHLY_SHARE, requestUsd, breakdown.dated),
    },
    ...(peakFactor === undefined ? {} : { peakFactor }),
    isPeak: breakdown.recurring > 1,
    multiplier,
    quotaMultiplier,
    baseQuotaMultiplier,
    ...(peakQuotaMultiplier === undefined ? {} : { peakQuotaMultiplier }),
    hasContextTiers: minTierThreshold !== undefined,
    ...(minTierThreshold === undefined ? {} : { minTierThreshold }),
    ...(breakdown.upcomingDateChange === undefined ? {} : {
      upcomingDateChange: {
        date: breakdown.upcomingDateChange.date,
        factor: breakdown.upcomingDateChange.factor,
        quotaMultiplier: baseQuotaMultiplier * breakdown.upcomingDateChange.factor,
      },
    }),
    ...(remaining === undefined ? {} : { bottleneck: remaining.bottleneck }),
    limited,
    ...(remainingRequests === undefined ? {} : { remainingRequests }),
  }
}
