import { describe, expect, it } from 'vitest'
import { parseGoModelCatalog } from '../../src/shared/models.ts'
import {
  evaluateMultiplierBreakdown,
  formatQuotaMultiplier,
  modelPriceMultiplier,
  nextCatalogMultiplierTransitionMs,
  readModelCost,
} from '../../src/shared/pricing.ts'
import { peakMultipliers, zeroCost } from '../support/data.ts'

describe('gateway text tariff validation', () => {
  it.each([undefined, null, 'free', 0, [], {}, { text: {} }, { text: { input: { price: 0 } } },
    { text: { input: { price: '0' }, output: { price: 0 } } }, { text: { input: { price: 0 }, output: { price: null } } },
  ])('never classifies a missing or malformed tariff as free: %j', cost => {
    expect(readModelCost(cost)).toBeUndefined()
  })
  it.each([NaN, Infinity, -1, '0', null])('rejects illegal rates at every billable location: %s', invalid => {
    const tariffs = [
      { text: { input: { price: invalid }, output: { price: 0 } } },
      { text: { input: { price: 0 }, output: { price: invalid } } },
      { text: { input: { price: 0, cache: { read: invalid } }, output: { price: 0 } } },
      { text: { input: { price: 0, cache: { write: invalid } }, output: { price: 0 } } },
      { text: { input: { price: 0, overrides: [{ when: { context: { gt: 10 } }, price: invalid }] }, output: { price: 0 } } },
      { text: { input: { price: 0 }, output: { price: 0, overrides: [{ when: { context: { gt: 10 } }, price: invalid }] } } },
      { text: { input: { price: 0, overrides: [{ when: { context: { gt: 10 } }, cache: { read: invalid } }] }, output: { price: 0 } } },
      { text: { input: { price: 0, overrides: [{ when: { context: { gt: 10 } }, cache: { write: invalid } }] }, output: { price: 0 } } },
    ]
    for (const tariff of tariffs) expect(readModelCost(tariff)).toBeUndefined()
  })
  it('accepts explicitly published zero base prices with omitted caches and zero tiers', () => {
    const parsed = readModelCost({ text: { input: { price: 0, overrides: [{ when: { context: { gt: 10 } }, price: 0 }] }, output: { price: 0 } } })!
    expect(parsed.free).toBe(true)
    expect(parsed.cost).toEqual({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0,
      tiers: [{ inputTokensAbove: 10, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }] })
  })
  it('combines independent input/output/cache thresholds with inherited rates and exact boundaries', () => {
    const parsed = readModelCost({ text: {
      input: { price: 1, cache: { read: 0.1, write: 1.25 }, overrides: [
        { when: { context: { gt: 200000 } }, price: 2, cache: { read: 0.2 } },
        { when: { context: { gte: 300001 } }, cache: { write: 5 } },
      ] },
      output: { price: 4, overrides: [{ when: { context: { gt: 250000 } }, price: 8 }] },
    } })!
    expect(parsed.cost.tiers).toEqual([
      { inputTokensAbove: 200000, input: 2, output: 4, cacheRead: 0.2, cacheWrite: 1.25 },
      { inputTokensAbove: 250000, input: 2, output: 8, cacheRead: 0.2, cacheWrite: 1.25 },
      { inputTokensAbove: 300000, input: 2, output: 8, cacheRead: 0.2, cacheWrite: 5 },
    ])
  })
  it.each([null, {}, [{ when: { context: { gt: -1 } }, price: 0 }], [{ when: { context: { gte: 0 } }, price: 0 }],
    [{ when: { context: { gt: 1.5 } }, price: 0 }],
    [{ when: { context: { gt: 1 }, unknown: {} }, price: 0 }], [{ when: { context: { gt: 1 } } }],
  ])('rejects malformed optional context overrides: %j', overrides => {
    expect(readModelCost({ text: { input: { price: 0, overrides }, output: { price: 0 } } })).toBeUndefined()
  })
  it.each([
    [{ gte: 1 }, 0],
    [{ gt: 0 }, 0],
    [{ gte: 200_000 }, 199_999],
  ] as const)('round-trips valid context threshold %j through parseGoModelCatalog without dropping tiers', (context, expectedAbove) => {
    const parsed = readModelCost({
      text: {
        input: { price: 1, overrides: [{ when: { context }, price: 2 }] },
        output: { price: 4 },
      },
    })
    expect(parsed?.cost.tiers).toEqual([
      { inputTokensAbove: expectedAbove, input: 2, output: 4, cacheRead: 0, cacheWrite: 0 },
    ])
    const catalog = parseGoModelCatalog({
      models: [{ id: 'tiered', price: parsed!.cost }],
      stale: false,
    })
    expect(catalog.models[0]?.price?.tiers).toEqual(parsed!.cost.tiers)
  })
})

describe('gateway multiplier validation', () => {
  it('keeps a published zero tariff free with valid weekday, date and combined conditions', () => {
    expect(readModelCost({ ...zeroCost(), multipliers: peakMultipliers })?.free).toBe(true)
    const parsed = readModelCost({ ...zeroCost(), multipliers: [
      { when: { date: { gte: '2026-12-01' } }, factor: 2 },
      { when: { all: [{ date: { lt: '2027-01-01' } }, { utc_hours: { gte: '06:00', lt: '10:00' } }] }, factor: 1.5 },
    ] })!
    expect(parsed.free).toBe(true)
  })
  it.each([null, {}, [{ factor: -1, when: { date: { gte: '2026-12-01' } } }],
    [{ factor: 2, when: {} }], [{ factor: 2, when: { unknown: {} } }], [{ factor: 2, when: { any: [] } }],
    [{ factor: 2, when: { date: { gte: '2026-02-30' } } }], [{ factor: 2, when: { utc_hours: { gt: '25:00' } } }],
    [{ factor: 2, when: { utc_days: { in: ['monday'] } } }],
  ])('rejects malformed multipliers, including for zero-cost entries: %j', multipliers => {
    expect(readModelCost({ ...zeroCost(), multipliers })).toBeUndefined()
  })
  it('evaluates weekday UTC hours and date-based multiplier schedules', () => {
    expect(evaluateMultiplierBreakdown(peakMultipliers, Date.parse('2026-11-16T02:30:00Z')).total).toBe(2)
    expect(evaluateMultiplierBreakdown(peakMultipliers, Date.parse('2026-11-16T05:30:00Z')).total).toBe(1)
    expect(evaluateMultiplierBreakdown(peakMultipliers, Date.parse('2026-11-14T02:30:00Z')).total).toBe(1)
    const scheduled = [{ when: { date: { gte: '2026-12-01' } }, factor: 2 }]
    expect(evaluateMultiplierBreakdown(scheduled, Date.parse('2026-11-30T23:59:00Z')).total).toBe(1)
    expect(evaluateMultiplierBreakdown(scheduled, Date.parse('2026-12-01T00:00:00Z')).total).toBe(2)

    expect(evaluateMultiplierBreakdown(scheduled, Date.parse('2026-11-30T23:59:00Z'))).toEqual({
      total: 1,
      recurring: 1,
      dated: 1,
      upcomingDateChange: { date: '2026-12-01', factor: 2 },
    })
    expect(evaluateMultiplierBreakdown(scheduled, Date.parse('2026-12-01T00:00:00Z'))).toEqual({
      total: 2,
      recurring: 1,
      dated: 2,
    })
    expect(evaluateMultiplierBreakdown(peakMultipliers, Date.parse('2026-11-16T02:30:00Z'))).toEqual({
      total: 2,
      recurring: 2,
      dated: 1,
      maxRecurringPeak: 2,
    })
    const datedRecurring = [{
      when: { all: [{ date: { gte: '2026-12-01' } }, { utc_hours: { gte: '01:00', lt: '04:00' } }] },
      factor: 2,
    }]
    expect(evaluateMultiplierBreakdown(datedRecurring, Date.parse('2026-11-30T02:30:00Z'))).toEqual({
      total: 1,
      recurring: 1,
      dated: 1,
      upcomingDateChange: { date: '2026-12-01', factor: 2 },
    })
    expect(evaluateMultiplierBreakdown(datedRecurring, Date.parse('2026-12-01T02:30:00Z'))).toEqual({
      total: 2,
      recurring: 2,
      dated: 1,
      maxRecurringPeak: 2,
    })

    expect(nextCatalogMultiplierTransitionMs([peakMultipliers], Date.parse('2026-11-16T00:59:30Z')))
      .toBe(Date.parse('2026-11-16T01:00:00Z'))
    expect(nextCatalogMultiplierTransitionMs([peakMultipliers], Date.parse('2026-11-16T01:00:00Z')))
      .toBe(Date.parse('2026-11-16T04:00:00Z'))
    expect(nextCatalogMultiplierTransitionMs(
      [[{ when: { utc_hours: { gte: '01:00', lte: '03:59' } }, factor: 2 }]],
      Date.parse('2026-11-16T03:59:00Z'),
    )).toBe(Date.parse('2026-11-16T04:00:00Z'))
    expect(nextCatalogMultiplierTransitionMs([scheduled], Date.parse('2026-11-30T23:00:00Z')))
      .toBe(Date.parse('2026-12-01T00:00:00Z'))
    expect(nextCatalogMultiplierTransitionMs([undefined], Date.parse('2026-11-16T00:00:00Z'))).toBeUndefined()
  })

  it('reports upcomingDateChange for active lt, lte, bounded range, chained, single-day, and nested date endings', () => {
    const now = Date.parse('2026-12-15T12:00:00Z')
    expect(evaluateMultiplierBreakdown(
      [{ when: { date: { lt: '2026-12-20' } }, factor: 2 }], now,
    )).toEqual({
      total: 2, recurring: 1, dated: 2,
      upcomingDateChange: { date: '2026-12-20', factor: 1 },
    })

    const bounded = [{ when: { date: { gte: '2026-12-01', lte: '2026-12-20' } }, factor: 2 }]
    expect(evaluateMultiplierBreakdown(bounded, now)).toEqual({
      total: 2, recurring: 1, dated: 2,
      upcomingDateChange: { date: '2026-12-21', factor: 1 },
    })
    expect(evaluateMultiplierBreakdown(bounded, Date.parse('2026-11-25T12:00:00Z'))).toEqual({
      total: 1, recurring: 1, dated: 1,
      upcomingDateChange: { date: '2026-12-01', factor: 2 },
    })

    const chained = [
      { when: { date: { lt: '2026-12-20' } }, factor: 2 },
      { when: { date: { gte: '2026-12-20' } }, factor: 3 },
    ]
    expect(evaluateMultiplierBreakdown(chained, now)).toEqual({
      total: 2, recurring: 1, dated: 2,
      upcomingDateChange: { date: '2026-12-20', factor: 3 },
    })

    expect(evaluateMultiplierBreakdown(
      [{ when: { date: { eq: '2026-12-15' } }, factor: 2 }], now,
    )).toEqual({
      total: 2, recurring: 1, dated: 2,
      upcomingDateChange: { date: '2026-12-16', factor: 1 },
    })
    expect(nextCatalogMultiplierTransitionMs(
      [[{ when: { date: { eq: '2026-12-15' } }, factor: 2 }]], now,
    )).toBe(Date.parse('2026-12-16T00:00:00Z'))

    expect(evaluateMultiplierBreakdown(
      [{ when: { date: { in: ['2026-12-15', '2026-12-16'] } }, factor: 2 }], now,
    )).toEqual({
      total: 2, recurring: 1, dated: 2,
      upcomingDateChange: { date: '2026-12-17', factor: 1 },
    })

    const nestedAny = [{
      when: { any: [{ date: { lt: '2026-12-20' } }, { date: { gte: '2026-12-25' } }] },
      factor: 2,
    }]
    expect(evaluateMultiplierBreakdown(nestedAny, now).upcomingDateChange).toEqual({ date: '2026-12-20', factor: 1 })
    expect(evaluateMultiplierBreakdown(nestedAny, Date.parse('2026-12-21T12:00:00Z')).upcomingDateChange)
      .toEqual({ date: '2026-12-25', factor: 2 })

    const nestedRecurring = [{
      when: { all: [{ date: { lte: '2026-12-20' } }, { utc_hours: { gte: '01:00', lt: '04:00' } }] },
      factor: 2,
    }]
    expect(evaluateMultiplierBreakdown(nestedRecurring, Date.parse('2026-12-15T02:30:00Z'))).toEqual({
      total: 2, recurring: 2, dated: 1, maxRecurringPeak: 2,
      upcomingDateChange: { date: '2026-12-21', factor: 1 },
    })
  })

  it('evaluates utc_hours and utc_days accurately when computing upcomingDateChange', () => {
    const before = Date.parse('2026-04-30T12:00:00Z') // Thursday

    const splitDay = [
      { when: { all: [{ date: { gte: '2026-05-01' } }, { utc_hours: { lt: '12:00' } }] }, factor: 1.5 },
      { when: { all: [{ date: { gte: '2026-05-01' } }, { utc_hours: { gte: '12:00' } }] }, factor: 1.5 },
    ]
    expect(evaluateMultiplierBreakdown(splitDay, before).upcomingDateChange)
      .toEqual({ date: '2026-05-01', factor: 1.5 })

    const splitWeek = [
      { when: { date: { gte: '2026-05-01' }, utc_days: { in: ['mon', 'tue', 'wed', 'thu', 'fri'] } }, factor: 2 },
      { when: { date: { gte: '2026-05-01' }, utc_days: { in: ['sat', 'sun'] } }, factor: 0.5 },
    ]
    expect(evaluateMultiplierBreakdown(splitWeek, before).upcomingDateChange)
      .toEqual({ date: '2026-05-01', factor: 2 })

    const overlappingSameSlot = [
      { when: { date: { gte: '2026-05-01' }, utc_hours: { gte: '08:00', lt: '16:00' } }, factor: 2 },
      { when: { date: { gte: '2026-05-01' }, utc_hours: { gte: '10:00', lt: '18:00' } }, factor: 1.5 },
    ]
    expect(evaluateMultiplierBreakdown(overlappingSameSlot, before).upcomingDateChange)
      .toEqual({ date: '2026-05-01', factor: 3 })

    const overlappingDatedAndDay = [
      { when: { date: { gte: '2026-05-01' } }, factor: 2 },
      { when: { date: { gte: '2026-05-01' }, utc_days: { in: ['fri'] } }, factor: 1.5 },
    ]
    expect(evaluateMultiplierBreakdown(overlappingDatedAndDay, before).upcomingDateChange)
      .toEqual({ date: '2026-05-01', factor: 3 })

    const mondayOnlyFromFriday = [
      { when: { date: { gte: '2026-05-01' }, utc_days: { in: ['mon'] } }, factor: 2 },
    ]
    expect(evaluateMultiplierBreakdown(mondayOnlyFromFriday, before).upcomingDateChange)
      .toEqual({ date: '2026-05-04', factor: 2 })

    const mondayExpiring = [
      { when: { date: { gte: '2026-05-01', lt: '2026-05-10' }, utc_days: { in: ['mon'] } }, factor: 2 },
    ]
    expect(evaluateMultiplierBreakdown(mondayExpiring, Date.parse('2026-05-05T12:00:00Z')).upcomingDateChange)
      .toEqual({ date: '2026-05-11', factor: 1 })

    const impossibleWindow = [
      { when: { date: { gte: '2026-05-01', lte: '2026-05-03' }, utc_days: { in: ['mon'] } }, factor: 2 },
    ]
    expect(evaluateMultiplierBreakdown(impossibleWindow, before).upcomingDateChange).toBeUndefined()

    const withUndatedPeak = [
      ...peakMultipliers,
      { when: { date: { gte: '2026-05-01' }, utc_days: { in: ['mon', 'tue', 'wed', 'thu', 'fri'] } }, factor: 1.5 },
    ]
    expect(evaluateMultiplierBreakdown(withUndatedPeak, before).upcomingDateChange)
      .toEqual({ date: '2026-05-01', factor: 1.5 })
  })

  it('computes exact nextCatalogMultiplierTransitionMs for one-sided hours, 24:00, sub-minute bounds, and constant rules', () => {
    const assertTransition = (
      schedule: Parameters<typeof evaluateMultiplierBreakdown>[0],
      nowIso: string,
      expectedIso: string,
    ) => {
      const nowMs = Date.parse(nowIso)
      const expectedMs = Date.parse(expectedIso)
      const actualMs = nextCatalogMultiplierTransitionMs([schedule], nowMs)
      expect(actualMs).toBe(expectedMs)
      expect(evaluateMultiplierBreakdown(schedule, actualMs! - 1).total)
        .not.toBe(evaluateMultiplierBreakdown(schedule, actualMs!).total)
    }

    assertTransition(
      [{ when: { utc_hours: { gte: '18:00' } }, factor: 2 }],
      '2026-11-16T20:00:00Z',
      '2026-11-17T00:00:00.000Z',
    )
    assertTransition(
      [{ when: { utc_hours: { gt: '18:00' } }, factor: 2 }],
      '2026-11-16T18:00:30Z',
      '2026-11-16T18:01:00.000Z',
    )
    assertTransition(
      [{ when: { utc_hours: { gt: '18:00' } }, factor: 2 }],
      '2026-11-16T20:00:00Z',
      '2026-11-17T00:00:00.000Z',
    )
    assertTransition(
      [{ when: { utc_hours: { lt: '06:00' } }, factor: 2 }],
      '2026-11-16T10:00:00Z',
      '2026-11-17T00:00:00.000Z',
    )
    assertTransition(
      [{ when: { utc_hours: { lte: '06:00' } }, factor: 2 }],
      '2026-11-16T06:00:30Z',
      '2026-11-16T06:01:00.000Z',
    )
    assertTransition(
      [{ when: { utc_hours: { lte: '06:00' } }, factor: 2 }],
      '2026-11-16T10:00:00Z',
      '2026-11-17T00:00:00.000Z',
    )
    assertTransition(
      [{ when: { utc_hours: { gte: '18:00', lte: '24:00' } }, factor: 2 }],
      '2026-11-16T23:59:30Z',
      '2026-11-17T00:00:00.000Z',
    )
    assertTransition(
      [{ when: { utc_hours: { gte: '18:00', lte: '23:59' } }, factor: 2 }],
      '2026-11-16T23:59:30Z',
      '2026-11-17T00:00:00.000Z',
    )
    assertTransition(
      [{ when: { utc_hours: { gte: '18:00', lt: '24:00' } }, factor: 2 }],
      '2026-11-16T23:59:30Z',
      '2026-11-17T00:00:00.000Z',
    )
    assertTransition(
      [{ when: { utc_hours: { in: ['23:59', '00:00'] } }, factor: 2 }],
      '2026-11-16T23:59:30Z',
      '2026-11-17T00:01:00.000Z',
    )
    assertTransition(
      [{ when: { utc_days: { in: ['mon', 'tue'] } }, factor: 2 }],
      '2026-11-16T12:00:00Z',
      '2026-11-18T00:00:00.000Z',
    )
    assertTransition(
      peakMultipliers,
      '2026-11-14T12:00:00Z',
      '2026-11-16T01:00:00.000Z',
    )

    for (const constantRule of [
      [{ when: { utc_hours: { gte: '00:00', lte: '24:00' } }, factor: 2 }],
      [{ when: { utc_hours: { gte: '00:00', lt: '24:00' } }, factor: 2 }],
      [{ when: { utc_hours: { gte: '00:00' } }, factor: 2 }],
      [{ when: { utc_hours: { lte: '23:59' } }, factor: 2 }],
      [{ when: { utc_hours: { gt: '23:59' } }, factor: 2 }],
      [{ when: { utc_hours: { eq: '24:00' } }, factor: 2 }],
      [{ when: { utc_hours: { gte: '18:00' } }, factor: 1 }],
    ]) {
      expect(nextCatalogMultiplierTransitionMs([constantRule], Date.parse('2026-11-16T23:59:30Z')))
        .toBeUndefined()
    }
  })
})

describe('TTL-keyed cache write pricing', () => {
  it('picks the shortest TTL rate for TTL-keyed cache.write maps and keeps non-zero maps paid', () => {
    const qwen = readModelCost({
      text: {
        input: { price: 1.5, cache: { read: 0.075, write: { '1h': 3, '5m': 1.875 } } },
        output: { price: 4.5 },
      },
    })!
    expect(qwen.free).toBe(false)
    expect(qwen.cost.cacheWrite).toBe(1.875)

    const gpt = readModelCost({
      text: {
        input: { price: 0.2, cache: { read: 0.02, write: { '30m': 0.25, '12h': 0.5 } } },
        output: { price: 1.2 },
      },
    })!
    expect(gpt.cost.cacheWrite).toBe(0.25)

    const partialZero = readModelCost({
      text: {
        input: { price: 0, cache: { write: { '5m': 0, '1h': 1 } } },
        output: { price: 0 },
      },
    })!
    expect(partialZero.free).toBe(false)
  })
  it.each([{}, { '5m': -1 }, { forever: 1 }, { '0m': 1 }])('rejects invalid cache.write TTL maps: %j', write => {
    expect(readModelCost({ text: { input: { price: 1, cache: { write } }, output: { price: 2 } } })).toBeUndefined()
  })
})

describe('relative model price', () => {
  const price = { input: 0.66, output: 1.98, cacheRead: 0.022, cacheWrite: 0 }
  const model = { id: 'priced', price, goMonthlyUsage: 15, pricingMultipliers: peakMultipliers }

  it('uses fixed weights, normalizes to Go and stacks date and peak factors', () => {
    const before = Date.parse('2026-11-15T02:00:00Z')
    const peak = Date.parse('2026-11-16T02:00:00Z')
    const scheduled = { ...model, pricingMultipliers: [
      ...peakMultipliers, { when: { date: { gte: '2026-11-16' } }, factor: 3 },
    ] }
    const base = (1_000 * 0.66 + 44_000 * 0.022 + 450 * 1.98) / 1_000_000 * 50_000 / 15
    expect(modelPriceMultiplier(scheduled, before)).toMatchObject({
      kind: 'go', isPeak: false, multiplier: expect.closeTo(base, 8), peakFactor: 2,
      upcomingDateChange: { date: '2026-11-16', factor: 3 },
    })
    expect(modelPriceMultiplier(scheduled, peak)).toMatchObject({
      isPeak: true, base: expect.closeTo(base * 3, 8), multiplier: expect.closeTo(base * 6, 8),
    })
  })

  it('uses the input rate without a cache price and applies tiers strictly above their threshold', () => {
    const tier = { input: 2, output: 3, cacheRead: 0, cacheWrite: 0 }
    const resolve = (inputTokensAbove: number) => modelPriceMultiplier({
      id: 'tiered', goMonthlyUsage: 15, price: { ...price, tiers: [{ ...tier, inputTokensAbove }] },
    })
    expect(resolve(44_999)).toMatchObject({ multiplier: expect.closeTo((45_000 * 2 + 450 * 3) / 300, 8) })
    expect(resolve(45_000)).toMatchObject({ multiplier: expect.closeTo(8.39666667, 8) })
  })

  it('formats quota multipliers with compact precision tiers', () => {
    expect(formatQuotaMultiplier(0)).toBe('0×')
    expect(formatQuotaMultiplier(-1)).toBe('')
    expect(formatQuotaMultiplier(0.004)).toBe('<0.01×')
    expect(formatQuotaMultiplier(0.304)).toBe('0.30×')
    expect(formatQuotaMultiplier(8.396)).toBe('8.40×')
    expect(formatQuotaMultiplier(9.996)).toBe('10.0×')
    expect(formatQuotaMultiplier(42.14)).toBe('42.1×')
    expect(formatQuotaMultiplier(99.96)).toBe('100×')
  })

  it('round-trips factor: 0 pricingMultipliers through parseGoModelCatalog and evaluates active and upcoming windows', () => {
    const schedule = [{ when: { date: { gte: '2026-05-01', lt: '2026-05-08' } }, factor: 0 }]
    const parsed = readModelCost({
      text: { input: { price: 0.66, cache: { read: 0.022 } }, output: { price: 1.98 } },
      multipliers: schedule,
    })!
    expect(parsed.free).toBe(false)
    expect(parsed.multipliers).toEqual(schedule)

    const catalog = parseGoModelCatalog({
      models: [{
        id: 'promo-zero',
        price: parsed.cost,
        goMonthlyUsage: 15,
        pricingMultipliers: parsed.multipliers,
      }],
      stale: false,
    })
    const promo = catalog.models[0]!
    expect(promo.pricingMultipliers).toEqual(schedule)

    expect(modelPriceMultiplier(promo, Date.parse('2026-04-30T12:00:00Z'))).toMatchObject({
      kind: 'go',
      isPeak: false,
      upcomingDateChange: { date: '2026-05-01', factor: 0 },
    })
    expect(modelPriceMultiplier(promo, Date.parse('2026-05-02T12:00:00Z'))).toMatchObject({
      kind: 'go',
      isPeak: false,
      multiplier: 0,
      base: 0,
      upcomingDateChange: { date: '2026-05-08', factor: 1 },
    })
  })
})
