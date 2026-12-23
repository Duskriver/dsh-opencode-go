import { describe, expect, it } from 'vitest'
import { FREE_BADGE_TEXT, resolveModelCatalogBadge } from '../../src/shared/pricing.ts'
import type { GoModel } from '../../src/shared/contracts.ts'
import { peakMultipliers } from '../support/data.ts'

const priced: GoModel = {
  id: 'priced', name: 'Priced',
  price: { input: 0.66, output: 1.98, cacheRead: 0.022, cacheWrite: 0, multipliers: true },
  goMonthlyUsage: 15,
  pricingMultipliers: peakMultipliers,
}
const free: GoModel = { id: 'free', name: 'Free', price: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }

describe('resolveModelCatalogBadge', () => {
  it('distinguishes free and Go plan rates', () => {
    expect(FREE_BADGE_TEXT).toEqual({ en: 'Free', zh: '免费' })
    expect(resolveModelCatalogBadge({ model: free })).toEqual({ text: { en: 'Free', zh: '免费' }, tone: 'success' })
    expect(resolveModelCatalogBadge({ model: priced })).toEqual({ text: '0.67×', tone: 'neutral' })
  })

  it.each([[10, '1.00×'], [15, '0.67×'], [20, '0.50×'], [100, '0.10×']] as const)(
    'uses the Go allowance of $%s to show %s', (goMonthlyUsage, text) => {
      const model = { id: 'allowance', goMonthlyUsage, price: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0 } }
      expect(resolveModelCatalogBadge({ model })).toEqual({ text, tone: 'neutral' })
    },
  )

  it('shows one plan rate even with active time-based pricing rules', () => {
    const promo: GoModel = {
      id: 'promo-zero',
      name: 'Promo Zero',
      price: { input: 0.66, output: 1.98, cacheRead: 0.022, cacheWrite: 0, multipliers: true },
      goMonthlyUsage: 15,
      pricingMultipliers: [
        ...peakMultipliers,
        { when: { date: { gte: '2026-05-01', lt: '2026-05-08' } }, factor: 0 },
      ],
    }
    expect(resolveModelCatalogBadge({ model: promo })).toEqual({ text: '0.67×', tone: 'neutral' })
  })

  it('carries no badge for unpriced models, models without a Go allowance', () => {
    expect(resolveModelCatalogBadge({ model: { ...priced, goMonthlyUsage: undefined } })).toBeUndefined()
    expect(resolveModelCatalogBadge({ model: { id: 'bare' } })).toBeUndefined()
  })
})
