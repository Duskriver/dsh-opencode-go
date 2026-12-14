import { LlmError, type GenerateOptions } from '@deepseek-ai/dsh-llm'
import type { Api, Model, ModelThinkingLevel, ThinkingLevelMap } from '../../shared/sdk-types.ts'
import { type ThinkingBudgetRange, MAX_THINKING_BUDGET_TOKENS } from '../../shared/contracts.ts'

export const THINKING_LEVELS: readonly ModelThinkingLevel[] = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

const BUDGET_PRESETS = { minimal: 1024, low: 2048, medium: 8192, high: 16384 } as const

export function supportsThinkingBudget(api: Api, compat: Model<Api>['compat']): boolean {
  const options = compat as { forceAdaptiveThinking?: boolean; thinkingTokenBudgetField?: string; supportsThinkingTokenBudget?: boolean } | undefined
  return api === 'google-generative-ai' || (api === 'anthropic-messages' ? options?.forceAdaptiveThinking !== true
    : api === 'openai-completions' && Boolean(options?.thinkingTokenBudgetField || options?.supportsThinkingTokenBudget)
  )
}

export function reasoningBudgetRange(model: Model<Api>): ThinkingBudgetRange | undefined {
  if (!model.reasoning || !model.reasoningBudget) return undefined
  const max = Math.min(model.reasoningBudget.max, model.maxTokens - 1024)
  return max >= model.reasoningBudget.min ? { min: model.reasoningBudget.min, max } : undefined
}

export function getSupportedThinkingLevels(model: Model<Api>): ModelThinkingLevel[] {
  return THINKING_LEVELS.filter(level => model.thinkingLevelMap?.[level] !== null
    && (level === 'off' || model.thinkingLevelMap?.[level] !== undefined))
}

export function unsupportedThinkingLevels(): ThinkingLevelMap {
  return Object.fromEntries(THINKING_LEVELS.map(level => [level, null]))
}

function ignoredBudgetReason(model: Model<Api>, tokens: number, range: ThinkingBudgetRange | undefined): string {
  const value = Number.isFinite(tokens) ? String(tokens) : 'non-numeric'
  if (tokens > MAX_THINKING_BUDGET_TOKENS) {
    return `configured thinking budget ${value} is ignored: it exceeds the ${MAX_THINKING_BUDGET_TOKENS}-token cap`
  }
  if (range === undefined) {
    return `configured thinking budget ${value} is ignored: model "${model.id}" exposes no usable numeric thinking budget`
  }
  return `configured thinking budget ${value} is ignored: model "${model.id}" accepts ${range.min}-${range.max} tokens`
}

export function reasoningChoices(model: Model<Api>, onWarning?: (reason: string) => void): readonly { id: string; name: string }[] {
  if (!model.reasoning) {
    for (const tokens of new Set(model.reasoningBudgetPresets ?? [])) {
      onWarning?.(`configured thinking budget ${Number.isFinite(tokens) ? String(tokens) : 'non-numeric'} is ignored: model "${model.id}" exposes no reasoning controls`)
    }
    return []
  }
  const range = reasoningBudgetRange(model)
  const valid = (tokens: number): boolean => range !== undefined && Number.isSafeInteger(tokens)
    && tokens >= range.min && tokens <= range.max && tokens <= MAX_THINKING_BUDGET_TOKENS
  const presets: number[] = []
  for (const tokens of new Set(model.reasoningBudgetPresets ?? [])) {
    if (valid(tokens)) presets.push(tokens)
    else onWarning?.(ignoredBudgetReason(model, tokens, range))
  }
  presets.sort((a, b) => a - b)
  if (range && model.reasoningControl === 'budget') {
    const choices: { id: string; tokens: number }[] = Object.entries(BUDGET_PRESETS).filter(([, tokens]) => valid(tokens))
      .map(([id, tokens]) => ({ id, tokens }))
    const existing = new Set(choices.map(choice => choice.tokens))
    for (const tokens of new Set(presets.length > 0 || choices.length > 0 ? presets : [range.min])) {
      if (valid(tokens) && !existing.has(tokens)) { choices.push({ id: `budget:${tokens}`, tokens }); existing.add(tokens) }
    }
    const enabled = choices.sort((a, b) => a.tokens - b.tokens)
      .map(({ id, tokens }) => ({ id, name: `${tokens.toLocaleString('en-US')} tokens` }))
    return model.thinkingLevelMap?.off === null ? enabled : [{ id: 'off', name: 'Off' }, ...enabled]
  }
  return [...getSupportedThinkingLevels(model).map(id => ({
    id,
    name: model.reasoningControl === 'toggle' && id === 'high' ? 'On'
      : `${id.charAt(0).toUpperCase()}${id.slice(1)}`,
  })), ...range === undefined ? [] : presets
    .map(tokens => ({ id: `budget:${tokens}`, name: `${tokens.toLocaleString('en-US')} tokens` }))]
}

export type ReasoningIntent =
  | { kind: 'default' }
  | { kind: 'off' }
  | { kind: 'on' }
  | { kind: 'effort'; level: Exclude<ModelThinkingLevel, 'off'> }
  | { kind: 'budget'; tokens: number; min: number }

function clampThinkingBudget(range: ThinkingBudgetRange, requested: number | undefined): number {
  if (requested === undefined || !Number.isFinite(requested)) return range.min
  return Math.min(Math.max(Math.round(requested), range.min), range.max)
}

export function reasoningIntent(model: Model<Api>, level: string | undefined, onWarning?: (reason: string) => void): ReasoningIntent {
  if (level === undefined) return { kind: 'default' }
  if (level === 'off') return { kind: 'off' }
  const range = reasoningBudgetRange(model)
  if (range && (model.reasoningControl === 'budget' || level.startsWith('budget:'))) {
    const requested = level.startsWith('budget:') ? Number(level.slice(7))
      : BUDGET_PRESETS[level as keyof typeof BUDGET_PRESETS] as number | undefined
    const usable = requested !== undefined && Number.isSafeInteger(requested)
      && requested >= range.min && requested <= range.max
    const tokens = usable ? requested : clampThinkingBudget(range, requested)
    if (!usable) {
      onWarning?.(`selected thinking budget ${requested === undefined ? 'unavailable' : String(requested)} was clamped to ${tokens} tokens for model "${model.id}"`)
    }
    return { kind: 'budget', min: range.min, tokens }
  }
  return model.reasoningControl === 'toggle' ? { kind: 'on' }
    : { kind: 'effort', level: level as Exclude<ModelThinkingLevel, 'off'> }
}

export function resolveReasoningLevel(
  model: Model<Api>,
  effort: GenerateOptions['reasoningEffort'],
  onWarning?: (reason: string) => void,
): string | undefined {
  if (effort === undefined) return undefined
  const supported = reasoningChoices(model, onWarning).map(choice => choice.id)
  if (supported.some(level => level === effort)) return effort
  throw new LlmError(
    `opencode-go model "${model.id}" does not support reasoning effort "${effort}"`,
    'UNSUPPORTED_REASONING_EFFORT',
  )
}

// These are gateway declarations. SDK defaults inferred from a public model name
// cannot be used for aliases, especially for numeric budgets and native toggles.
export function reasoningRequest(model: Model, intent: ReasoningIntent, api: Api, requested?: number, room = model.contextWindow - 4096) {
  const enabled = intent.kind !== 'off'
  const effort = intent.kind === 'effort' ? model.thinkingLevelMap?.[intent.level] ?? intent.level
    : !enabled ? model.thinkingLevelMap?.off : undefined
  const limit = Math.max(1, Math.min(model.maxTokens, room))
  const budget = intent.kind === 'budget' ? Math.min(intent.tokens, limit - 1024)
    : intent.kind === 'on' && api === 'anthropic-messages' ? Math.min(16384, limit - 1024) : undefined
  if (budget !== undefined && budget < (intent.kind === 'budget' ? intent.min : 1024)) {
    throw new LlmError('Not enough space for the requested thinking budget', 'INVALID_REQUEST')
  }
  const maxTokens = budget === undefined ? Math.min(room, requested ?? model.maxTokens)
    : Math.min(limit, (requested ?? model.maxTokens) + budget)
  const body: Record<string, unknown> = {}
  const native: Record<string, unknown> = {}
  if (intent.kind === 'default') return { body, native, maxTokens }
  switch (api) {
    case 'openai-completions': {
      const format = model.compat?.thinkingFormat
      if (effort) native.reasoningEffort = effort
      if (format === 'qwen') body.enable_thinking = enabled
      if (format === 'qwen-chat-template') body.chat_template_kwargs = { enable_thinking: enabled, preserve_thinking: true }
      if (format === 'zai' || format === 'deepseek') body.thinking = { type: enabled ? 'enabled' : 'disabled' }
      if (budget) body[String(model.compat?.thinkingTokenBudgetField ?? 'thinking_token_budget')] = budget
      break
    }
    case 'openai-responses':
      if (budget) body.reasoning = { summary: 'auto', budget_tokens: budget }
      else {
        native.reasoningSummary = 'auto'
        if (effort || !enabled) native.reasoningEffort = effort || 'none'
      }
      break
    case 'anthropic-messages':
      // SDK native numeric budgets are capped at half of maxTokens. Go promises
      // the selected budget plus answer room, even when the budget is larger.
      if (budget) body.thinking = { type: 'enabled', budget_tokens: budget }
      else if (!enabled) native.thinking = { type: 'disabled' }
      else {
        native.thinking = { type: 'adaptive' }
        native.effort = effort
      }
      break
    case 'google-generative-ai':
      if (budget || !enabled) body.generationConfig = { thinkingConfig: budget
        ? { includeThoughts: true, thinkingBudget: budget } : { thinkingBudget: 0 } }
      else native.thinkingConfig = effort ? { thinkingLevel: effort.toUpperCase() } : { includeThoughts: true }
      break
  }
  return { body, native, maxTokens }
}
