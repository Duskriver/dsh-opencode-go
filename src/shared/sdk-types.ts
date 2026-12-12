import type { Api as SdkApi, Model as SdkModel } from 'opencode-go-pi-ai'
import type { PriceMultiplier } from './pricing.ts'
import type { ModelSource } from './contracts.ts'

export type {
  Api, Provider, ModelThinkingLevel, ThinkingLevelMap, ThinkingBudgets, ModelCost,
  AssistantMessage, AssistantMessageEvent, Usage, ToolCall,
  Context, ImageContent, Message, TextContent, Tool, SimpleStreamOptions, StreamFunction,
} from 'opencode-go-pi-ai'

export type Model<TApi extends SdkApi> = SdkModel<TApi> & {
  source?: ModelSource
  reasoningControl?: 'toggle' | 'effort' | 'budget'
  reasoningBudget?: { min: number; max: number }
  reasoningBudgetPresets?: readonly number[]
  multipliers?: readonly PriceMultiplier[]
}
