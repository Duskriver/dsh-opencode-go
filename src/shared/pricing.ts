import type { GoModel, GoModelPrice, GoModelPriceTier } from './models.ts'

export function validReleaseDate(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value
}

type Comparison<T> = { in?: T[]; eq?: T; gt?: T; gte?: T; lt?: T; lte?: T }

interface PricingCondition {
  all?: PricingCondition[]
  any?: PricingCondition[]
  utc_days?: Comparison<string>
  utc_hours?: Comparison<string>
  date?: Comparison<string>
}

export interface PriceMultiplier { when: PricingCondition; factor: number }

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid pricing object')
  return value as Record<string, unknown>
}

function rate(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new Error('invalid price')
  return value
}

const TTL_SECONDS: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400 }

function ttlSeconds(key: string): number {
  const match = /^(\d+)([smhd])$/.exec(key)
  if (!match) throw new Error('invalid cache write TTL')
  const count = Number(match[1])
  if (!Number.isSafeInteger(count) || count <= 0) throw new Error('invalid cache write TTL')
  return count * TTL_SECONDS[match[2]!]!
}

function cacheWriteRate(value: unknown): { rate: number; allZero: boolean } {
  if (typeof value === 'number') {
    const flat = rate(value)
    return { rate: flat, allZero: flat === 0 }
  }
  const map = object(value)
  const entries = Object.entries(map)
  if (entries.length === 0) throw new Error('empty cache write map')
  let shortestSeconds = Number.POSITIVE_INFINITY
  let shortestRate = 0
  let allZero = true
  for (const [ttl, raw] of entries) {
    const seconds = ttlSeconds(ttl)
    const price = rate(raw)
    if (price !== 0) allZero = false
    if (seconds < shortestSeconds) {
      shortestSeconds = seconds
      shortestRate = price
    }
  }
  return { rate: shortestRate, allZero }
}

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
const OPERATORS = ['in', 'eq', 'gt', 'gte', 'lt', 'lte']

function condition(value: unknown, depth = 0): PricingCondition {
  if (depth > 16) throw new Error('pricing condition is too deep')
  const row = object(value)
  if (Object.keys(row).length === 0) throw new Error('empty pricing condition')
  for (const [key, raw] of Object.entries(row)) {
    if (key === 'all' || key === 'any') {
      if (!Array.isArray(raw) || raw.length === 0 || raw.length > 64) throw new Error('invalid pricing condition list')
      raw.forEach(item => condition(item, depth + 1))
      continue
    }
    if (!['utc_days', 'utc_hours', 'date'].includes(key)) throw new Error('unknown pricing condition')
    const values = object(raw)
    if (Object.keys(values).length === 0) throw new Error('empty pricing comparison')
    const valid = (v: unknown): boolean => typeof v === 'string' && (key === 'utc_days' ? DAYS.includes(v)
      : key === 'utc_hours' ? /^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$/.test(v) : validReleaseDate(v))
    for (const [op, arg] of Object.entries(values)) {
      if (!OPERATORS.includes(op) || key === 'utc_days' && !['in', 'eq'].includes(op)
        || (op === 'in' ? !Array.isArray(arg) || arg.length === 0 || !arg.every(valid) : !valid(arg))) {
        throw new Error('invalid pricing comparison')
      }
    }
  }
  return row as PricingCondition
}

export function parsePricingMultipliers(value: unknown): PriceMultiplier[] {
  if (!Array.isArray(value)) throw new Error('invalid multipliers')
  return value.map(item => {
    const row = object(item)
    return { when: condition(row.when), factor: rate(row.factor) }
  })
}

function compareValue(actual: string, comparison: Comparison<string>): boolean {
  if (comparison.in !== undefined && !comparison.in.includes(actual)) return false
  if (comparison.eq !== undefined && actual !== comparison.eq) return false
  if (comparison.gt !== undefined && !(actual > comparison.gt)) return false
  if (comparison.gte !== undefined && !(actual >= comparison.gte)) return false
  if (comparison.lt !== undefined && !(actual < comparison.lt)) return false
  if (comparison.lte !== undefined && !(actual <= comparison.lte)) return false
  return true
}

function matchesCondition(node: PricingCondition, utcDay: string, utcHour: string, utcDate: string): boolean {
  if (node.all !== undefined && !node.all.every(child => matchesCondition(child, utcDay, utcHour, utcDate))) return false
  if (node.any !== undefined && !node.any.some(child => matchesCondition(child, utcDay, utcHour, utcDate))) return false
  if (node.utc_days !== undefined && !compareValue(utcDay, node.utc_days)) return false
  if (node.utc_hours !== undefined && !compareValue(utcHour, node.utc_hours)) return false
  if (node.date !== undefined && !compareValue(utcDate, node.date)) return false
  return true
}

function isRecurringMultiplierCondition(node: PricingCondition): boolean {
  if (node.utc_days !== undefined || node.utc_hours !== undefined) return true
  if (node.all?.some(isRecurringMultiplierCondition)) return true
  if (node.any?.some(isRecurringMultiplierCondition)) return true
  return false
}

interface MultiplierBreakdown {
  readonly total: number
  readonly recurring: number
  readonly dated: number
  readonly maxRecurringPeak?: number
  readonly upcomingDateChange?: { readonly date: string; readonly factor: number }
}

function collectDateBoundaries(node: PricingCondition, dates: Set<string>): void {
  if (node.date !== undefined) {
    for (const key of ['eq', 'gte', 'lt'] as const) {
      const value = node.date[key]
      if (value !== undefined) dates.add(value)
    }
    for (const key of ['gt', 'lte'] as const) {
      const value = node.date[key]
      if (value !== undefined) dates.add(addUtcDays(value, 1))
    }
    if (node.date.eq !== undefined) dates.add(addUtcDays(node.date.eq, 1))
    for (const value of node.date.in ?? []) {
      dates.add(value)
      dates.add(addUtcDays(value, 1))
    }
  }
  node.all?.forEach(child => collectDateBoundaries(child, dates))
  node.any?.forEach(child => collectDateBoundaries(child, dates))
}

function addUtcDays(isoDate: string, days: number): string {
  const ms = Date.parse(`${isoDate}T00:00:00Z`)
  if (!Number.isFinite(ms)) return isoDate
  return new Date(ms + days * 86_400_000).toISOString().slice(0, 10)
}

function utcClockParts(nowMs: number): { utcDay: string; utcHour: string; utcDate: string } {
  const now = new Date(nowMs)
  return {
    utcDay: DAYS[now.getUTCDay()]!,
    utcHour: `${String(now.getUTCHours()).padStart(2, '0')}:${String(now.getUTCMinutes()).padStart(2, '0')}`,
    utcDate: now.toISOString().slice(0, 10),
  }
}

function matchesDateConstraint(node: PricingCondition, utcDate: string): boolean {
  if (node.all !== undefined && !node.all.every(child => matchesDateConstraint(child, utcDate))) return false
  if (node.any !== undefined && !node.any.some(child => matchesDateConstraint(child, utcDate))) return false
  if (node.date !== undefined && !compareValue(utcDate, node.date)) return false
  return true
}

function hasDateConstraint(node: PricingCondition): boolean {
  if (node.date !== undefined) return true
  if (node.all?.some(hasDateConstraint)) return true
  if (node.any?.some(hasDateConstraint)) return true
  return false
}

function dateFactorsAt(
  datedRules: readonly PriceMultiplier[],
  utcDay: string,
  utcHour: string,
  utcDate: string,
): number {
  let factor = 1
  for (const rule of datedRules) {
    if (matchesCondition(rule.when, utcDay, utcHour, utcDate)) factor *= rule.factor
  }
  return factor
}

function findUpcomingDateChange(
  multipliers: readonly PriceMultiplier[],
  utcDate: string,
): { date: string; factor: number } | undefined {
  const datedRules = multipliers.filter(rule => hasDateConstraint(rule.when))
  if (datedRules.length === 0) return undefined

  const minutes = new Set<number>([0])
  const boundaryDates = new Set<string>()
  const flags = { hasDays: false, hasHours: false }
  for (const rule of datedRules) collectRuleBoundaries(rule.when, minutes, boundaryDates, flags)

  const futureBoundaries = [...boundaryDates].filter(date => date > utcDate)
  if (futureBoundaries.length === 0) return undefined

  const candidateDates = new Set<string>()
  for (const date of futureBoundaries) {
    if (!flags.hasDays) {
      candidateDates.add(date)
      continue
    }
    // A dated rule constrained by utc_days may first take effect up to 6 days after its date boundary.
    for (let offsetDay = 0; offsetDay < 7; offsetDay++) {
      candidateDates.add(addUtcDays(date, offsetDay))
    }
  }

  const slotHours = [...minutes]
    .filter(minute => minute >= 0 && minute < 1440)
    .sort((a, b) => a - b)
    .map(minute => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`)

  for (const date of [...candidateDates].sort()) {
    const dateMs = Date.parse(`${date}T00:00:00Z`)
    if (!Number.isFinite(dateMs)) continue
    const candidateDay = DAYS[new Date(dateMs).getUTCDay()]!
    let changedFactor: number | undefined
    for (const slotHour of slotHours) {
      const baseline = dateFactorsAt(datedRules, candidateDay, slotHour, utcDate)
      const next = dateFactorsAt(datedRules, candidateDay, slotHour, date)
      if (next !== baseline && (changedFactor === undefined || next > changedFactor)) {
        changedFactor = next
      }
    }
    if (changedFactor !== undefined) return { date, factor: changedFactor }
  }
  return undefined
}

export function evaluateMultiplierBreakdown(
  multipliers: readonly PriceMultiplier[] | undefined,
  nowMs = Date.now(),
): MultiplierBreakdown {
  if (!multipliers || multipliers.length === 0 || !Number.isFinite(nowMs)) {
    return { total: 1, recurring: 1, dated: 1 }
  }
  const { utcDay, utcHour, utcDate } = utcClockParts(nowMs)
  let recurring = 1
  let dated = 1
  let maxRecurringPeak: number | undefined
  for (const rule of multipliers) {
    const isRecurring = isRecurringMultiplierCondition(rule.when)
    const matched = matchesCondition(rule.when, utcDay, utcHour, utcDate)
    if (isRecurring) {
      const dateActive = matchesDateConstraint(rule.when, utcDate)
      if (dateActive && rule.factor > 1 && (maxRecurringPeak === undefined || rule.factor > maxRecurringPeak)) {
        maxRecurringPeak = rule.factor
      }
      if (matched) recurring *= rule.factor
    } else if (matched) {
      dated *= rule.factor
    }
  }
  const upcomingDateChange = findUpcomingDateChange(multipliers, utcDate)
  return {
    total: recurring * dated,
    recurring,
    dated,
    ...(maxRecurringPeak === undefined ? {} : { maxRecurringPeak }),
    ...(upcomingDateChange === undefined ? {} : { upcomingDateChange }),
  }
}

function collectBoundaryMinutes(comparison: Comparison<string>, minutes: Set<number>): void {
  const pushClock = (clock: string, plusOne: boolean): void => {
    const [hRaw, mRaw] = clock.split(':')
    const total = Number(hRaw) * 60 + Number(mRaw) + (plusOne ? 1 : 0)
    if (Number.isFinite(total)) minutes.add(Math.min(total, 1440))
  }
  if (comparison.gte !== undefined) pushClock(comparison.gte, false)
  if (comparison.lt !== undefined) pushClock(comparison.lt, false)
  if (comparison.gt !== undefined) pushClock(comparison.gt, true)
  if (comparison.lte !== undefined) pushClock(comparison.lte, true)
  if (comparison.eq !== undefined) { pushClock(comparison.eq, false); pushClock(comparison.eq, true) }
  for (const clock of comparison.in ?? []) { pushClock(clock, false); pushClock(clock, true) }
}

function collectRuleBoundaries(
  node: PricingCondition,
  minutes: Set<number>,
  dates: Set<string>,
  flags: { hasDays: boolean; hasHours: boolean },
): void {
  if (node.utc_days !== undefined) flags.hasDays = true
  if (node.utc_hours !== undefined) {
    flags.hasHours = true
    collectBoundaryMinutes(node.utc_hours, minutes)
  }
  if (node.date !== undefined) collectDateBoundaries({ date: node.date }, dates)
  node.all?.forEach(child => collectRuleBoundaries(child, minutes, dates, flags))
  node.any?.forEach(child => collectRuleBoundaries(child, minutes, dates, flags))
}

function scheduleFactorsAt(schedule: readonly PriceMultiplier[], ms: number): { recurring: number; dated: number } {
  const { utcDay, utcHour, utcDate } = utcClockParts(ms)
  let recurring = 1
  let dated = 1
  for (const rule of schedule) {
    if (!matchesCondition(rule.when, utcDay, utcHour, utcDate)) continue
    if (isRecurringMultiplierCondition(rule.when)) recurring *= rule.factor
    else dated *= rule.factor
  }
  return { recurring, dated }
}

function scheduleTransitionMs(
  schedule: readonly PriceMultiplier[],
  nowMs: number,
  dayStartMs: number,
  limitMs?: number,
): number | undefined {
  if (schedule.length === 0) return undefined
  const minutes = new Set<number>()
  const dates = new Set<string>()
  const flags = { hasDays: false, hasHours: false }
  for (const rule of schedule) collectRuleBoundaries(rule.when, minutes, dates, flags)
  if (minutes.size === 0 && dates.size === 0 && !flags.hasDays) return undefined
  // UTC midnight wraps utc_hours (e.g. { gte: '18:00' } / { lt: '06:00' }) as well as utc_days and dates.
  minutes.add(0)

  const candidates = new Set<number>()
  const addWindow = (anchorMs: number): void => {
    const days = flags.hasDays ? 7 : flags.hasHours ? 1 : 0
    for (let offsetDay = 0; offsetDay <= days; offsetDay++) {
      const base = anchorMs + offsetDay * 86_400_000
      for (const minute of minutes) {
        const ts = base + minute * 60_000
        if (Number.isFinite(ts) && ts > nowMs && (limitMs === undefined || ts < limitMs)) {
          candidates.add(ts)
        }
      }
    }
  }
  addWindow(dayStartMs)
  for (const date of dates) {
    const ts = Date.parse(`${date}T00:00:00Z`)
    if (Number.isFinite(ts) && ts >= dayStartMs) addWindow(ts)
  }
  if (candidates.size === 0) return undefined

  for (const ts of [...candidates].sort((a, b) => a - b)) {
    const before = scheduleFactorsAt(schedule, ts - 1)
    const after = scheduleFactorsAt(schedule, ts)
    if (before.recurring !== after.recurring || before.dated !== after.dated) return ts
  }
  return undefined
}

export function nextCatalogMultiplierTransitionMs(
  schedules: Iterable<readonly PriceMultiplier[] | undefined>,
  nowMs = Date.now(),
): number | undefined {
  if (!Number.isFinite(nowMs)) return undefined
  const now = new Date(nowMs)
  const dayStartMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  const seen = new Set<readonly PriceMultiplier[]>()
  let earliest: number | undefined
  for (const schedule of schedules) {
    if (!schedule || seen.has(schedule)) continue
    seen.add(schedule)
    const next = scheduleTransitionMs(schedule, nowMs, dayStartMs, earliest)
    if (next !== undefined && (earliest === undefined || next < earliest)) earliest = next
  }
  return earliest
}

type ModelCost = Omit<GoModelPrice, 'tiers' | 'multipliers'> & { tiers?: GoModelPriceTier[] }

interface ParsedCost { cost: ModelCost; multipliers?: PriceMultiplier[]; free: boolean }

export function readModelCost(value: unknown): ParsedCost | undefined {
  try {
    const raw = object(value), text = object(raw.text)
    const input = object(text.input), output = object(text.output)
    let hasNonZeroWrite = false
    const cache = (raw: unknown): { cacheRead?: number; cacheWrite?: number } => {
      if (raw === undefined) return {}
      const row = object(raw)
      const write = row.write === undefined ? undefined : cacheWriteRate(row.write)
      if (write && !write.allZero) hasNonZeroWrite = true
      return { ...(row.read === undefined ? {} : { cacheRead: rate(row.read) }),
        ...(write === undefined ? {} : { cacheWrite: write.rate }) }
    }
    const cost: ModelCost = { input: rate(input.price), output: rate(output.price), cacheRead: 0, cacheWrite: 0, ...cache(input.cache) }
    if (output.cache !== undefined) throw new Error('invalid output cache')
    type Patch = { threshold: number; rates: Partial<ModelCost> }
    const overrides = (raw: unknown, side: 'input' | 'output'): Patch[] => {
      if (raw === undefined) return []
      if (!Array.isArray(raw)) throw new Error('invalid context overrides')
      return raw.map(value => {
        const row = object(value), when = object(row.when), context = object(when.context)
        const keys = Object.keys(context)
        if (Object.keys(when).length !== 1 || keys.length !== 1 || !['gt', 'gte'].includes(keys[0]!)) throw new Error('invalid context threshold')
        const op = keys[0]!
        const rawThreshold = context[op]
        if (typeof rawThreshold !== 'number' || !Number.isSafeInteger(rawThreshold) || rawThreshold < 0) throw new Error('invalid context threshold')
        const threshold = rawThreshold - (op === 'gte' ? 1 : 0)
        if (threshold < 0) throw new Error('invalid context threshold')
        if (side === 'output' && row.cache !== undefined) throw new Error('invalid output cache')
        if (row.price === undefined && row.cache === undefined) throw new Error('empty context tariff')
        return { threshold,
          rates: { ...(row.price === undefined ? {} : { [side]: rate(row.price) }), ...cache(row.cache) } }
      })
    }
    const patches = [...overrides(input.overrides, 'input'), ...overrides(output.overrides, 'output')]
      .sort((a, b) => a.threshold - b.threshold)
    let current = { ...cost }
    for (const patch of patches) {
      current = { ...current, ...patch.rates }
      const tier = { ...current, inputTokensAbove: patch.threshold }
      cost.tiers ??= []
      if (cost.tiers.at(-1)?.inputTokensAbove === patch.threshold) cost.tiers[cost.tiers.length - 1] = tier
      else cost.tiers.push(tier)
    }
    const multipliers = raw.multipliers === undefined ? undefined : parsePricingMultipliers(raw.multipliers)
    return { cost, ...(multipliers === undefined ? {} : { multipliers }), free: !hasNonZeroWrite && isFreePrice(cost) }
  } catch { return undefined }
}

export function parseGoMonthlyUsage(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

export function formatQuotaMultiplier(value: number): string {
  if (!Number.isFinite(value) || value < 0) return ''
  if (value === 0) return '0×'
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

// Fixed token weights keep model comparisons independent of the selected account.
// One unit costs 1/50,000 of the monthly Go allowance at per-million token rates.
const WEIGHTS = { input: 1_000, cacheRead: 44_000, output: 450 }
const REFERENCE_SHARE = 1 / 50_000

export function modelPriceMultiplier(model: GoModel, nowMs = Date.now()) {
  const { price } = model
  if (isFreePrice(price)) return { kind: 'free' } as const
  const goMonthlyUsage = parseGoMonthlyUsage(model.goMonthlyUsage)
  if (!price || goMonthlyUsage === undefined) return undefined

  const context = WEIGHTS.input + WEIGHTS.cacheRead
  let rates = price
  for (const tier of price.tiers ?? []) {
    if (context > tier.inputTokensAbove) rates = tier
  }
  const weighted = WEIGHTS.input * rates.input + WEIGHTS.cacheRead * (rates.cacheRead || rates.input)
    + WEIGHTS.output * rates.output
  if (!Number.isFinite(weighted) || weighted <= 0) return undefined

  const { dated, recurring, maxRecurringPeak: peakFactor, upcomingDateChange } =
    evaluateMultiplierBreakdown(model.pricingMultipliers, nowMs)
  const unadjusted = weighted / (1_000_000 * goMonthlyUsage * REFERENCE_SHARE)
  const base = unadjusted * dated
  return {
    kind: 'go' as const,
    multiplier: base * recurring,
    base,
    unadjusted,
    isPeak: recurring > 1,
    peakFactor,
    upcomingDateChange,
  }
}

type CatalogBadgeTone = 'neutral' | 'info' | 'success' | 'warning'

export interface CatalogBadge {
  text: string | { readonly en: string; readonly [locale: string]: string }
  tone: CatalogBadgeTone
}

export const FREE_BADGE_TEXT: { readonly en: string; readonly zh: string } = { en: 'Free', zh: '免费' }

export function resolveModelCatalogBadge({ model, nowMs }: {
  model: GoModel
  nowMs?: number
}): CatalogBadge | undefined {
  const price = modelPriceMultiplier(model, nowMs)
  if (!price) return undefined
  if (price.kind === 'free') return { text: FREE_BADGE_TEXT, tone: 'success' }
  const value = formatQuotaMultiplier(price.multiplier)
  return value ? { text: value, tone: price.isPeak ? 'warning' : 'neutral' } : undefined
}
