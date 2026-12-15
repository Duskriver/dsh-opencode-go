import { describe, expect, it } from 'vitest'
import { resolveModelMultiplierBadge } from '../../src/client/models/quota-badge.ts'
import { resolveModelCatalogBadge } from '../../src/shared/pricing.ts'
import { en as enCopy, zh as zhCopy } from '../../src/client/i18n/index.ts'
import { translator } from '../support/client.ts'
import type { GoModel } from '../../src/shared/contracts.ts'

describe('DSH native catalog badge', () => {
  const t = translator('en')

  const deepseekFlash: GoModel = {
    id: 'deepseek-v4.1-flash',
    name: 'DeepSeek V4.1 Flash',
    price: { input: 0.27, output: 1.08, cacheRead: 0.027, cacheWrite: 0, multipliers: true },
    goMonthlyUsage: 100,
    pricingMultipliers: [{
      when: { utc_days: { in: ['mon'] }, utc_hours: { gte: '01:00', lt: '04:00' } },
      factor: 2,
    }],
  }

  const deepseekPro: GoModel = {
    id: 'deepseek-v4-pro',
    name: 'DeepSeek V4 Pro',
    price: { input: 0.66, output: 1.98, cacheRead: 0.022, cacheWrite: 0, multipliers: true },
    goMonthlyUsage: 15,
    pricingMultipliers: [{
      when: { utc_days: { in: ['mon'] }, utc_hours: { gte: '01:00', lt: '04:00' } },
      factor: 2,
    }],
  }

  const goFree: GoModel = {
    id: 'beam-free',
    name: 'Beam Free',
    price: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  }

  const unpriced: GoModel = {
    id: 'unpriced',
    name: 'Unpriced Model',
  }

  it('matches the settings badge across pricing transitions', () => {
    const toneOf = { free: 'success', normal: 'neutral', peak: 'warning' } as const
    const moments = [Date.parse('2026-11-16T00:59:30Z'), Date.parse('2026-11-16T02:00:00Z'), Date.parse('2026-11-22T12:00:00Z')]
    for (const model of [deepseekPro, deepseekFlash, goFree, unpriced]) {
      for (const nowMs of moments) {
        const live = resolveModelMultiplierBadge({ model, t, locale: 'en', nowMs })
        expect(resolveModelCatalogBadge({ model, nowMs })).toEqual(live === undefined ? undefined : {
          tone: toneOf[live.tone],
          text: live.kind === 'free' ? { en: enCopy.modelMultiplierFreeBadge, zh: zhCopy.modelMultiplierFreeBadge } : live.text,
        })
      }
    }
    expect([enCopy.modelMultiplierFreeBadge, zhCopy.modelMultiplierFreeBadge]).toEqual(['Free', '免费'])
  })

  it('computes the post-expiry tooltip rate from the unadjusted base when a dated surcharge ends', () => {
    const ending: GoModel = {
      id: 'ending-promo',
      name: 'Ending Surcharge',
      price: { input: 0.66, output: 1.98, cacheRead: 0.022, cacheWrite: 0, multipliers: true },
      goMonthlyUsage: 15,
      pricingMultipliers: [{ when: { date: { lt: '2026-12-20' } }, factor: 2 }],
    }
    const during = resolveModelMultiplierBadge({ model: ending, t, locale: 'en', nowMs: Date.parse('2026-12-15T12:00:00Z') })!
    const after = resolveModelMultiplierBadge({ model: ending, t, locale: 'en', nowMs: Date.parse('2026-12-20T00:00:00Z') })!
    expect(during.text).toBe('16.8×')
    expect(after.text).toBe('8.40×')
    expect(during.lines).toContain(`From 2026-12-20: 1× (${after.text})`)
  })
})
