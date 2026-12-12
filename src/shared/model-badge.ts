import {
  DEFAULT_GO_PLAN,
  GO_PLANS,
  accountPlanOf,
  accountsOf,
  type GoModel,
  type GoPlan,
  type OpencodeGoConfig,
} from './contracts.ts'
import { estimateModelQuota, formatQuotaMultiplier } from './quota-estimate.ts'

export type CatalogBadgeTone = 'neutral' | 'info' | 'success' | 'warning'

export interface CatalogBadge {
  text: string | { readonly en: string; readonly [locale: string]: string }
  tone: CatalogBadgeTone
}

export const FREE_BADGE_TEXT: { readonly en: string; readonly zh: string } = { en: 'Free', zh: '免费' }

export function resolveActiveGoPlan(settings?: Partial<OpencodeGoConfig>): GoPlan {
  const fallback: GoPlan = settings?.goPlan && (GO_PLANS as readonly string[]).includes(settings.goPlan)
    ? settings.goPlan : DEFAULT_GO_PLAN
  const active = accountsOf(settings ?? {})[0]
  return accountPlanOf(active, fallback)
}

export function resolveModelCatalogBadge(input: {
  model: GoModel
  plan: GoPlan
  nowMs?: number
}): CatalogBadge | undefined {
  const { model, plan, nowMs = Date.now() } = input
  if ((model.source ?? 'go') !== 'go') return undefined
  const estimate = estimateModelQuota({ model, plan, nowMs })
  if (!estimate) return undefined
  if (estimate.kind === 'free') return { text: FREE_BADGE_TEXT, tone: 'success' }
  const value = formatQuotaMultiplier(estimate.quotaMultiplier)
  return value ? { text: value, tone: estimate.isPeak ? 'warning' : 'neutral' } : undefined
}
