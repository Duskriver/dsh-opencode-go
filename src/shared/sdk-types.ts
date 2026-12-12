import type { PriceMultiplier } from './pricing.ts'
import type { ModelSource } from './contracts.ts'

/** Gateway declarations remain authoritative even for models unknown to the SDK. */
export type Api = 'openai-completions' | 'openai-responses' | 'anthropic-messages' | 'google-generative-ai'
export type ModelThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'
export type ThinkingLevelMap = Partial<Record<ModelThinkingLevel, string | null>>

interface Rates { input: number; output: number; cacheRead: number; cacheWrite: number }
export interface ModelCost extends Rates { tiers?: (Rates & { inputTokensAbove: number })[] }

export interface Model<TApi extends Api = Api> {
  id: string
  name: string
  baseUrl: string
  api: TApi
  source?: ModelSource
  contextWindow: number
  maxTokens: number
  input: ('text' | 'image')[]
  cost: ModelCost
  reasoning: boolean
  thinkingLevelMap?: ThinkingLevelMap
  compat?: Record<string, unknown>
  reasoningControl?: 'toggle' | 'effort' | 'budget'
  reasoningBudget?: { min: number; max: number }
  reasoningBudgetPresets?: readonly number[]
  multipliers?: readonly PriceMultiplier[]
}
