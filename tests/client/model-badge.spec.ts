import { describe, expect, it } from 'vitest'
import { resolveModelMultiplierBadge } from '../../src/client/models/quota-badge.ts'
import { resolveModelCatalogBadge } from '../../src/shared/model-badge.ts'
import { en as enCopy, zh as zhCopy } from '../../src/client/presentation.ts'
import { translator } from '../support/client.ts'
import type { GoModel } from '../../src/shared/contracts.ts'

describe('DSH native catalog badge', () => {
  const t = translator('en')

  const deepseekFlash: GoModel = {
    id: 'deepseek-v4.1-flash',
    name: 'DeepSeek V4.1 Flash',
    price: { input: 0.27, output: 1.08, cacheRead: 0.027, cacheWrite: 0, multipliers: true },
    goMonthlyUsage: { go: 100, 'go-plus': 200, 'go-teams': 105 },
    pricingMultipliers: [{
      when: { utc_days: { in: ['mon'] }, utc_hours: { gte: '01:00', lt: '04:00' } },
      factor: 2,
    }],
  }

  const deepseekPro: GoModel = {
    id: 'deepseek-v4-pro',
    name: 'DeepSeek V4 Pro',
    price: { input: 0.66, output: 1.98, cacheRead: 0.022, cacheWrite: 0, multipliers: true },
    goMonthlyUsage: { go: 15, 'go-plus': 60, 'go-teams': 20 },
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

  it('matches the settings badge across plans and pricing transitions', () => {
    const toneOf = { free: 'success', normal: 'neutral', peak: 'warning' } as const
    const moments = [Date.parse('2026-11-16T00:59:30Z'), Date.parse('2026-11-16T02:00:00Z'), Date.parse('2026-11-22T12:00:00Z')]
    for (const model of [deepseekPro, deepseekFlash, goFree, unpriced]) {
      for (const plan of ['go', 'go-plus', 'go-teams'] as const) {
        for (const nowMs of moments) {
          const live = resolveModelMultiplierBadge({ model, plan, t, locale: 'en', nowMs })
          expect(resolveModelCatalogBadge({ model, plan, nowMs })).toEqual(live === undefined ? undefined : {
            tone: toneOf[live.tone],
            text: live.kind === 'free' ? { en: enCopy.modelMultiplierFreeBadge, zh: zhCopy.modelMultiplierFreeBadge } : live.text,
          })
        }
      }
    }
    expect([enCopy.modelMultiplierFreeBadge, zhCopy.modelMultiplierFreeBadge]).toEqual(['Free', '免费'])
  })
})
