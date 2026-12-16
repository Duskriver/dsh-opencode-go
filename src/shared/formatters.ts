import type { AnalyticsTotals } from './analytics.ts'
import type { GoUsage, UsageWindow } from './usage.ts'

const numberFormatters = new Map<string, Intl.NumberFormat>()

function getNumberFormat(locale?: string, compact = false): Intl.NumberFormat {
  const key = `${locale ?? ''}:${compact ? 'compact' : 'standard'}`
  let fmt = numberFormatters.get(key)
  if (!fmt) {
    fmt = new Intl.NumberFormat(locale, compact ? { notation: 'compact', maximumFractionDigits: 1 } : {})
    numberFormatters.set(key, fmt)
  }
  return fmt
}

function getMoneyFormat(locale?: string, digits = 2): Intl.NumberFormat {
  const key = `${locale ?? ''}:money:${digits}`
  let fmt = numberFormatters.get(key)
  if (!fmt) {
    fmt = new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD', minimumFractionDigits: digits, maximumFractionDigits: digits })
    numberFormatters.set(key, fmt)
  }
  return fmt
}

export function historyNumber(value: string, locale?: string, compact = false): string {
  return getNumberFormat(locale, compact).format(BigInt(value))
}

export function historyMoneyParts(value: string, locale?: string): Intl.NumberFormatPart[] {
  const raw = BigInt(value), digits = raw < 10_000_000n ? 4 : 2
  const unit = 10n ** BigInt(8 - digits), base = 10n ** BigInt(digits)
  const rounded = (raw + unit / 2n) / unit
  const fraction = String(rounded % base).padStart(digits, '0')
  return getMoneyFormat(locale, digits)
    .formatToParts(rounded / base)
    .map(part => part.type === 'fraction' ? { ...part, value: fraction } : part)
}

export function historyMoney(value: string, locale?: string): string {
  return historyMoneyParts(value, locale).map(part => part.value).join('')
}

export function historyCompactParts(value: string, locale?: string): { num: string; unit: string } {
  const parts = getNumberFormat(locale, true).formatToParts(BigInt(value))
  let num = ''
  let unit = ''
  for (const part of parts) {
    if (part.type === 'compact') unit += part.value
    else num += part.value
  }
  return { num, unit }
}

export function formatShare(pct: number): string {
  return pct > 0 && pct < 0.1 ? '<0.1%' : `${pct.toFixed(1)}%`
}

export function niceCeilingBigInt(val: bigint): bigint {
  if (val <= 0n) return 0n
  if (val < 12n) return val <= 3n ? 3n : ((val + 2n) / 3n) * 3n
  const target = (val * 106n + 99n) / 100n
  const digits = String(target).length
  const mag = 10n ** BigInt(digits - 1)
  const scaled10 = (target * 10n + mag - 1n) / mag
  const steps = [12n, 15n, 18n, 21n, 24n, 30n, 33n, 36n, 45n, 60n, 75n, 90n, 105n, 120n] as const
  const chosen = steps.find(step => step >= scaled10) ?? ((scaled10 + 2n) / 3n) * 3n
  return (chosen * mag) / 10n
}

export function percentOf(part: bigint | string, total: bigint | string): number {
  const denominator = BigInt(total)
  return denominator === 0n ? 0 : Number(BigInt(part) * 100_000n / denominator) / 1000
}

export function cacheHitRateOf(row: Pick<AnalyticsTotals, 'inputTokens' | 'cacheReadTokens' | 'cacheWriteTokens'>): number {
  const input = BigInt(row.inputTokens) + BigInt(row.cacheReadTokens) + BigInt(row.cacheWriteTokens)
  return percentOf(row.cacheReadTokens, input)
}

export function clampPercent(value: number): number {
  return Math.min(100, Math.max(0, value))
}

export function usedPercent(window: UsageWindow): number {
  if (window.status === 'rate-limited' || window.percent >= 100) return 100
  return clampPercent(window.percent)
}

export function poolAveragePercents(
  eligibleRefs: readonly string[],
  readUsage: (ref: string) => GoUsage | undefined,
): [number, number, number] | undefined {
  if (eligibleRefs.length < 2) return undefined
  const usages: GoUsage[] = []
  for (const ref of eligibleRefs) {
    const usage = readUsage(ref)
    if (!usage) return undefined
    usages.push(usage)
  }
  return [
    Math.round(usages.reduce((sum, usage) => sum + usedPercent(usage.rolling), 0) / usages.length),
    Math.round(usages.reduce((sum, usage) => sum + usedPercent(usage.weekly), 0) / usages.length),
    Math.round(usages.reduce((sum, usage) => sum + usedPercent(usage.monthly), 0) / usages.length),
  ]
}

export function windowTone(window: UsageWindow): 'normal' | 'high' | 'limited' {
  if (window.status === 'rate-limited' || window.percent >= 100) return 'limited'
  return window.percent >= 80 ? 'high' : 'normal'
}

export function worstTone(...windows: (UsageWindow | undefined)[]): 'normal' | 'high' | 'limited' {
  let worst = 0
  for (const window of windows) {
    if (window === undefined) continue
    const tone = windowTone(window)
    const rank = tone === 'limited' ? 2 : tone === 'high' ? 1 : 0
    if (rank > worst) worst = rank
  }
  return worst === 2 ? 'limited' : worst === 1 ? 'high' : 'normal'
}

export function resetInterval(resetsAt: string, now: number) {
  const remaining = Date.parse(resetsAt) - now
  if (!Number.isFinite(remaining)) return { unit: 'unknown' } as const
  if (remaining <= 0) return { unit: 'due' } as const
  const minutes = Math.max(1, Math.round(remaining / 60_000))
  if (minutes < 60) return { unit: 'minutes', value: minutes } as const
  const hours = Math.round(minutes / 60)
  if (hours < 24) return { unit: 'hours', value: hours } as const
  return { unit: 'days', value: Math.round(hours / 24) } as const
}
