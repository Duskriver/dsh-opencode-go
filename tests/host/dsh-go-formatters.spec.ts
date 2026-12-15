import { describe, expect, it } from 'vitest'
import { formatMoney, formatNumber, quotaProgress, quotaTone } from '../../src/host/dsh-go/shared.ts'
import type { GoUsage, UsageWindow } from '../../src/shared/contracts.ts'

describe('native quota display', () => {
  it('preserves integers and four decimals below ten cents', () => {
    expect(formatMoney('5000000', 'en')).toBe('$0.0500')
    expect(formatMoney('10000000', 'en')).toBe('$0.10')
    expect(formatMoney('900719925474099300000000', 'en')).toBe('$9,007,199,254,740,993.00')
    expect(formatNumber('9007199254740993', 'en')).toBe('9,007,199,254,740,993')
  })

  it.each([[79.9, undefined], [80, 'warn'], [99.9, 'warn'], [100, 'bad']] as const)(
    'uses the raw value %s for both progress and composer alerts', (percent, tone) => {
      const row: UsageWindow = { percent, status: 'ok', resetsAt: new Date().toISOString() }
      const usage: GoUsage = { rolling: row, weekly: row, monthly: row }
      expect(quotaProgress(usage, 'zh', Date.now(), undefined)[0]?.tone).toBe(tone)
      expect(quotaTone(usage)).toBe(tone)
    })
})
