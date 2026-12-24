import { useEffect, useState } from 'react'
import type { GoModel } from '../../shared/contracts.ts'
import { GO_MONTHLY_PRICE_USD, modelPriceMultiplier, formatQuotaMultiplier } from '../../shared/pricing.ts'
import type { Translate } from '../i18n/index.ts'

interface ModelMultiplierBadge {
  kind: 'free' | 'go'
  text: string
  lines: string[]
  tone: 'free' | 'normal'
}

export function resolveModelMultiplierBadge(input: {
  model: GoModel
  t: Translate
}): ModelMultiplierBadge | undefined {
  const { model, t } = input
  const price = modelPriceMultiplier(model)
  if (!price) return undefined
  if (price.kind === 'free') {
    return {
      kind: 'free',
      text: t('modelMultiplierFreeBadge'),
      lines: [t('modelMultiplierFreeTitle')],
      tone: 'free',
    }
  }
  const text = formatQuotaMultiplier(price.multiplier)
  if (!text) return undefined
  const lines = [t('modelMultiplierTooltip', { rate: text, fee: GO_MONTHLY_PRICE_USD, allowance: model.goMonthlyUsage })]
  return {
    kind: 'go',
    text,
    lines,
    tone: 'normal',
  }
}

const MAX_DELAY_MS = 2_147_483_647

function nextUtcMidnightMs(nowMs: number): number {
  const now = new Date(nowMs)
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)
}

export function useUtcMidnightClock(): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const scheduleNext = (currentMs: number): void => {
      const target = nextUtcMidnightMs(currentMs)
      const delay = Math.min(Math.max(100, target - currentMs + 50), MAX_DELAY_MS)
      timer = setTimeout(() => {
        const nextMs = Date.now()
        setNow(nextMs)
        scheduleNext(nextMs)
      }, delay)
    }
    const onVisible = (): void => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      if (timer !== undefined) clearTimeout(timer)
      const nextMs = Date.now()
      setNow(nextMs)
      scheduleNext(nextMs)
    }
    scheduleNext(Date.now())
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible)
    return () => {
      if (timer !== undefined) clearTimeout(timer)
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])
  return now
}
