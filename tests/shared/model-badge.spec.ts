import { describe, expect, it } from 'vitest'
import { FREE_BADGE_TEXT, resolveModelCatalogBadge } from '../../src/shared/pricing.ts'
import type { GoModel } from '../../src/shared/contracts.ts'
import { peakMultipliers } from '../support/data.ts'

const MONDAY_OFF_PEAK = Date.parse('2026-11-16T00:59:30Z')
const MONDAY_PEAK = Date.parse('2026-11-16T01:00:00Z')
const SUNDAY = Date.parse('2026-11-22T12:00:00Z')

const priced: GoModel = {
  id: 'priced', name: 'Priced',
  price: { input: 0.66, output: 1.98, cacheRead: 0.022, cacheWrite: 0, multipliers: true },
  goMonthlyUsage: 15,
  pricingMultipliers: peakMultipliers,
}
const free: GoModel = { id: 'free', name: 'Free', price: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }

describe('resolveModelCatalogBadge', () => {
  it('distinguishes free, off-peak and peak rates', () => {
    expect(FREE_BADGE_TEXT).toEqual({ en: 'Free', zh: '免费' })
    expect(resolveModelCatalogBadge({ model: free })).toEqual({ text: { en: 'Free', zh: '免费' }, tone: 'success' })
    expect(resolveModelCatalogBadge({ model: priced, nowMs: MONDAY_OFF_PEAK })).toEqual({ text: '8.40×', tone: 'neutral' })
    expect(resolveModelCatalogBadge({ model: priced, nowMs: MONDAY_PEAK })).toEqual({ text: '16.8×', tone: 'warning' })
    expect(resolveModelCatalogBadge({ model: priced, nowMs: SUNDAY })).toEqual({ text: '8.40×', tone: 'neutral' })
  })

  it.each([[0.2, '0.30×'], [2 / 3, '1.00×'], [5 / 3, '2.50×']] as const)(
    'normalizes a published output price of %s to %s', (output, text) => {
      const model = { id: 'output', goMonthlyUsage: 15, price: { input: 0, output, cacheRead: 0, cacheWrite: 0 } }
      expect(resolveModelCatalogBadge({ model })).toEqual({ text, tone: 'neutral' })
    },
  )

  it('shows a 0× badge during an active factor: 0 window', () => {
    const promo: GoModel = {
      id: 'promo-zero',
      name: 'Promo Zero',
      price: { input: 0.66, output: 1.98, cacheRead: 0.022, cacheWrite: 0, multipliers: true },
      goMonthlyUsage: 15,
      pricingMultipliers: [{ when: { date: { gte: '2026-05-01', lt: '2026-05-08' } }, factor: 0 }],
    }
    expect(resolveModelCatalogBadge({ model: promo, nowMs: Date.parse('2026-05-02T12:00:00Z') }))
      .toEqual({ text: '0×', tone: 'neutral' })
  })

  it('carries no badge for unpriced models, models without a Go allowance', () => {
    expect(resolveModelCatalogBadge({ model: { ...priced, goMonthlyUsage: undefined } })).toBeUndefined()
    expect(resolveModelCatalogBadge({ model: { id: 'bare' } })).toBeUndefined()
  })
})
