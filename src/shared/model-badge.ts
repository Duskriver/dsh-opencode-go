import {
  resolveGoPlan,
  accountPlanOf,
  accountsOf, previewRefOf,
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
  const ref = previewRefOf(settings ?? {})
  return accountPlanOf(accountsOf(settings ?? {}).find(account => account.apiKeyEnv === ref), resolveGoPlan(settings?.goPlan))
}

export function resolveModelCatalogBadge(input: {
  model: GoModel
  plan: GoPlan
  nowMs?: number
}): CatalogBadge | undefined {
  const { model, plan, nowMs = Date.now() } = input
  const estimate = estimateModelQuota({ model, plan, nowMs })
  if (!estimate) return undefined
  if (estimate.kind === 'free') return { text: FREE_BADGE_TEXT, tone: 'success' }
  const value = formatQuotaMultiplier(estimate.quotaMultiplier)
  return value ? { text: value, tone: estimate.isPeak ? 'warning' : 'neutral' } : undefined
}
