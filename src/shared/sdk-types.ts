import type { PriceMultiplier } from './pricing.ts'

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
  contextWindow: number
  maxTokens: number
  input: ('text' | 'image')[]
  cost: ModelCost
  reasoning: boolean
  thinkingLevelMap?: ThinkingLevelMap
  compat?: {
    thinkingFormat?: 'openai' | 'deepseek' | 'zai' | 'qwen' | 'qwen-chat-template'
    thinkingTokenBudgetField?: 'thinking_budget' | 'thinking_budget_tokens' | 'thinking_token_budget'
    forceAdaptiveThinking?: boolean
    supportsTemperature?: boolean
  }
  reasoningControl?: 'toggle' | 'effort' | 'budget'
  reasoningBudget?: { min: number; max: number }
  reasoningBudgetPresets?: readonly number[]
  multipliers?: readonly PriceMultiplier[]
}
