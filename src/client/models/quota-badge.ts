import { useEffect, useState } from 'react'
import type { GoModel, PriceMultiplier } from '../../shared/contracts.ts'
import { modelPriceMultiplier, formatQuotaMultiplier, nextCatalogMultiplierTransitionMs } from '../../shared/pricing.ts'
import { formatTokenCount, formatUsdAmount } from '../format.ts'
import type { Translate } from '../i18n/index.ts'

interface ModelMultiplierBadge {
  kind: 'free' | 'go'
  text: string
  lines: string[]
  tone: 'free' | 'normal' | 'peak'
  peak?: { offPeak: string; peak: string; active: boolean }
}

export function resolveModelMultiplierBadge(input: {
  model: GoModel
  t: Translate
  locale?: string
  nowMs?: number
}): ModelMultiplierBadge | undefined {
  const { model, t, locale, nowMs = Date.now() } = input
  const price = modelPriceMultiplier(model, nowMs)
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
  const lines = [t('modelMultiplierTooltip', { rate: text })]
  if (model.goMonthlyUsage !== undefined) {
    lines.push(t('modelMultiplierBasisNote', { allowance: formatUsdAmount(model.goMonthlyUsage, locale) }))
  }
  let peak: ModelMultiplierBadge['peak']
  if (price.peakFactor !== undefined) {
    const offPeak = formatQuotaMultiplier(price.base)
    const peakRate = formatQuotaMultiplier(price.base * price.peakFactor)
    peak = { offPeak, peak: peakRate, active: price.isPeak }
    lines.push(t(
      price.isPeak ? 'modelMultiplierPeakActiveNote' : 'modelMultiplierPeakScheduleNote',
      { factor: price.peakFactor, offPeak, peak: peakRate },
    ))
  }
  if (price.upcomingDateChange !== undefined) {
    const upcomingRate = price.unadjusted * price.upcomingDateChange.factor
    lines.push(t('modelMultiplierDateChangeNote', {
      date: price.upcomingDateChange.date,
      factor: price.upcomingDateChange.factor,
      rate: upcomingRate === 0 ? t('modelMultiplierFreeBadge') : formatQuotaMultiplier(upcomingRate),
    }))
  }
  const firstTier = model.price?.tiers?.[0]
  if (firstTier) {
    lines.push(t('modelMultiplierTierNote', {
      context: formatTokenCount(firstTier.inputTokensAbove, locale),
    }))
  }
  return {
    kind: 'go',
    text,
    lines,
    tone: price.isPeak ? 'peak' : 'normal',
    ...(peak ? { peak } : {}),
  }
}

const MAX_DELAY_MS = 2_147_483_647

function nextUtcMidnightMs(nowMs: number): number {
  const now = new Date(nowMs)
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)
}

export function useScheduledTransitionClock(
  schedules: readonly (readonly PriceMultiplier[] | undefined)[],
  includeUtcMidnight = false,
): number {
  const [now, setNow] = useState(Date.now)
  const scheduleKey = JSON.stringify(schedules.filter(Boolean))
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const scheduleNext = (currentMs: number): void => {
      const ruleNext = nextCatalogMultiplierTransitionMs(schedules, currentMs)
      const midnightNext = includeUtcMidnight ? nextUtcMidnightMs(currentMs) : undefined
      const target = ruleNext !== undefined && midnightNext !== undefined
        ? Math.min(ruleNext, midnightNext)
        : ruleNext ?? midnightNext
      if (target === undefined) return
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
  }, [scheduleKey, includeUtcMidnight])
  return now
}
