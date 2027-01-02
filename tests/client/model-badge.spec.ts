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

  it('keeps peak badge data minimal without the unconsumed offPeak field while retaining tooltip copy', () => {
    const offPeak = resolveModelMultiplierBadge({ model: deepseekPro, t, locale: 'en', nowMs: Date.parse('2026-11-16T00:30:00Z') })!
    expect(Object.keys(offPeak.peak!).sort()).toEqual(['active', 'peak'])
    expect(offPeak.peak).toEqual({ peak: '16.8×', active: false })
    expect(offPeak.lines).toContain(t('modelMultiplierPeakScheduleNote', { factor: 2, offPeak: '8.40×', peak: '16.8×' }))
    const peak = resolveModelMultiplierBadge({ model: deepseekPro, t, locale: 'en', nowMs: Date.parse('2026-11-16T02:00:00Z') })!
    expect(peak.peak).toEqual({ peak: '16.8×', active: true })
  })

  it('renders active and upcoming factor: 0 promotions cleanly in en and zh without empty parentheses', () => {
    const tZh = translator('zh')
    const promo: GoModel = {
      id: 'promo-zero',
      name: 'Promo Zero',
      price: { input: 0.66, output: 1.98, cacheRead: 0.022, cacheWrite: 0, multipliers: true },
      goMonthlyUsage: 15,
      pricingMultipliers: [{ when: { date: { gte: '2026-05-01', lt: '2026-05-08' } }, factor: 0 }],
    }
    const beforeMs = Date.parse('2026-04-30T12:00:00Z')
    const duringMs = Date.parse('2026-05-02T12:00:00Z')

    const beforeEn = resolveModelMultiplierBadge({ model: promo, t, locale: 'en', nowMs: beforeMs })!
    const beforeZh = resolveModelMultiplierBadge({ model: promo, t: tZh, locale: 'zh', nowMs: beforeMs })!
    expect(beforeEn.lines).toContain('From 2026-05-01: 0× (Free)')
    expect(beforeZh.lines).toContain('自 2026-05-01 起 0×（免费）')

    const duringEn = resolveModelMultiplierBadge({ model: promo, t, locale: 'en', nowMs: duringMs })!
    const duringZh = resolveModelMultiplierBadge({ model: promo, t: tZh, locale: 'zh', nowMs: duringMs })!
    expect(duringEn).toMatchObject({ kind: 'go', text: '0×', tone: 'normal' })
    expect(duringEn.lines).toContain('Quota burn rate 0× (lower uses less Go quota)')
    expect(duringEn.lines).toContain('Go monthly allowance $15 · based on 1K input + 44K cache read + 450 output per turn (1.00× ≈ 50K turns/mo)')
    expect(duringEn.lines).toContain('From 2026-05-08: 1× (8.40×)')
    expect(duringZh).toMatchObject({ kind: 'go', text: '0×', tone: 'normal' })
    expect(duringZh.lines).toContain('额度消耗倍率 0×（越低越省 Go 额度）')
    expect(duringZh.lines).toContain('Go 月额度 $15 · 按典型单轮（1K 输入 + 44K 缓存读取 + 450 输出）估算（1.00× ≈ 满月 5 万轮）')
    expect(duringZh.lines).toContain('自 2026-05-08 起 1×（8.40×）')
  })
})
