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

  it('matches the settings badge for free and Go models', () => {
    const toneOf = { free: 'success', normal: 'neutral' } as const
    for (const model of [deepseekPro, deepseekFlash, goFree, unpriced]) {
      const live = resolveModelMultiplierBadge({ model, t })
      expect(resolveModelCatalogBadge({ model })).toEqual(live === undefined ? undefined : {
        tone: toneOf[live.tone],
        text: live.kind === 'free' ? { en: enCopy.modelMultiplierFreeBadge, zh: zhCopy.modelMultiplierFreeBadge } : live.text,
      })
    }
    expect([enCopy.modelMultiplierFreeBadge, zhCopy.modelMultiplierFreeBadge]).toEqual(['Free', '免费'])
  })

  it('shows one plan rate regardless of official time-based pricing rules', () => {
    const ending: GoModel = {
      id: 'ending-promo',
      name: 'Ending Surcharge',
      price: { input: 0.66, output: 1.98, cacheRead: 0.022, cacheWrite: 0, multipliers: true },
      goMonthlyUsage: 15,
      pricingMultipliers: [{ when: { date: { lt: '2026-12-20' } }, factor: 2 }],
    }
    const live = resolveModelMultiplierBadge({ model: ending, t })!
    expect(live).toMatchObject({ kind: 'go', text: '0.67×', tone: 'normal' })
    expect(live.lines).toEqual([t('modelMultiplierTooltip', { rate: '0.67×', fee: 10, allowance: 15 })])
  })

  it('renders one localized plan multiplier tooltip without additional time or tier notes', () => {
    const tZh = translator('zh')
    const promo: GoModel = {
      id: 'promo-zero',
      name: 'Promo Zero',
      price: { input: 0.66, output: 1.98, cacheRead: 0.022, cacheWrite: 0, multipliers: true },
      goMonthlyUsage: 15,
      pricingMultipliers: [{ when: { date: { gte: '2026-05-01', lt: '2026-05-08' } }, factor: 0 }],
    }

    const en = resolveModelMultiplierBadge({ model: promo, t })!
    const zh = resolveModelMultiplierBadge({ model: promo, t: tZh })!
    expect(en).toMatchObject({ kind: 'go', text: '0.67×', tone: 'normal' })
    expect(en.lines).toEqual(['Go plan multiplier 0.67× ($10 monthly fee ÷ $15 monthly model allowance)'])
    expect(zh).toMatchObject({ kind: 'go', text: '0.67×', tone: 'normal' })
    expect(zh.lines).toEqual(['Go 套餐兑换倍率 0.67×（月费 $10 ÷ 模型月额度 $15）'])
  })
})
