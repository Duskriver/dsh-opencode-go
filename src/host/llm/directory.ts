import type { Api, Model, ModelThinkingLevel } from '../../shared/sdk-types.ts'
import {
  normalizeInputModalities,
  validReleaseDate,
  type GoModel,
  parseGoMonthlyUsage,
  DEFAULT_BASE_URL,
} from '../../shared/contracts.ts'
import { assertBaseURL } from '../config.ts'
import { readModelCost } from '../../shared/pricing.ts'
import { THINKING_LEVELS, supportsThinkingBudget, unsupportedThinkingLevels } from './reasoning.ts'

const NATIVE_THINKING_FLAGS: ReadonlySet<string> = new Set(['deepseek', 'zai', 'qwen', 'qwen-chat-template'])

export type ModelDetails = Pick<GoModel, 'deprecated' | 'releaseDate' | 'inputModalities' | 'goMonthlyUsage' | 'pricingMultipliers'>
  & { readonly costKnown?: false }

export interface ModelDirectory {
  readonly models: ReadonlyMap<string, Model<Api>>
  readonly details: ReadonlyMap<string, ModelDetails>
  readonly errors: ReadonlyMap<string, string>
  readonly warning?: string
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined
}

function record(value: unknown): Record<string, unknown> { return object(value) ?? {} }

function positiveInteger(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) throw new Error(`missing or invalid ${field}`)
  return value
}

const PROTOCOLS = {
  'chat-completions': 'openai-completions',
  responses: 'openai-responses',
  messages: 'anthropic-messages',
  'generate-content': 'google-generative-ai',
} as const

export function modelBaseURL(api: Api, baseURL: string, declared?: unknown): string {
  const base = assertBaseURL(baseURL)
  const official = base === DEFAULT_BASE_URL
  let endpoint = base
  if (official) {
    if (typeof declared === 'string') endpoint = assertBaseURL(declared)
    else {
      const prefix = base.replace(/\/v1$/, '')
      endpoint = api === 'anthropic-messages' ? `${prefix}/anthropic/v1`
        : api === 'google-generative-ai' ? `${prefix}/google/v1beta` : `${prefix}/openai/v1`
    }
  }
  return api === 'anthropic-messages' ? endpoint.replace(/\/v1$/, '') : endpoint
}

function compatibility(api: Api, data: Record<string, unknown>, endpoint: Record<string, unknown>): Model<Api>['compat'] {
  const capabilities = record(data.capabilities)
  const tools = record(capabilities.tools)
  const wire = { ...record(data.compatibility), ...record(endpoint.compatibility) }
  const reasoning = record(capabilities.reasoning)
  const family = `${String(data.family ?? '')} ${String(data.canonical_id ?? '')}`.toLowerCase()
  const system = capabilities.system_updates === true
  const updates = tools.updates === true
  if (api === 'openai-completions') {
    const format = /deepseek|moonshot|kimi|longcat|meituan/.test(family) ? 'deepseek'
      : /zhipu|\bglm/.test(family) ? 'zai' : /qwen|alibaba/.test(family) ? 'qwen' : 'openai'
    const budgetField = ['thinking_budget', 'thinking_budget_tokens', 'thinking_token_budget'].includes(String(wire.thinking_budget_field))
      ? wire.thinking_budget_field as 'thinking_budget' | 'thinking_budget_tokens' | 'thinking_token_budget'
      : object(reasoning.budget) ? 'thinking_token_budget' : undefined
    return {
      supportsStore: false, supportsDeveloperRole: false, maxTokensField: 'max_tokens',
      supportsReasoningEffort: Array.isArray(reasoning.effort) && reasoning.effort.length > 0,
      supportsStrictMode: tools.strict === true,
      supportsMidConvoSystemMessages: system, supportsMidConvoToolAdditions: updates,
      requiresReasoningContentOnAssistantMessages: wire.reasoning_field === 'reasoning_content',
      thinkingFormat: format,
      ...(budgetField === undefined ? {} : { thinkingTokenBudgetField: budgetField }),
    }
  }
  if (api === 'openai-responses') return {
    sessionAffinityFormat: 'openai-nosession', supportsStrictMode: tools.strict === true,
    supportsMidConvoSystemMessages: system, supportsAdditionalTools: updates,
    supportsMidConvoEffort: capabilities.effort_updates === true,
  }
  if (api === 'anthropic-messages') return {
    forceAdaptiveThinking: reasoning.supported === true && Array.isArray(reasoning.effort) && reasoning.effort.length > 0 && !object(reasoning.budget),
    supportsTemperature: capabilities.temperature !== false,
    supportsStrictTools: tools.strict === true,
    supportsMidConvoSystemMessages: system, supportsMidConvoToolChanges: updates,
    supportsMidConvoEffort: capabilities.effort_updates === true,
    .../qwen|alibaba/.test(family) ? { allowEmptySignature: true } : {},
  }
  return undefined
}

function reasoningControls(api: Api, data: Record<string, unknown>, compat: Model<Api>['compat']): Pick<Model<Api>, 'reasoning' | 'thinkingLevelMap' | 'reasoningControl' | 'reasoningBudget'> {
  const reasoning = record(record(data.capabilities).reasoning)
  const map = unsupportedThinkingLevels()
  if (reasoning.supported !== true) return { reasoning: false, thinkingLevelMap: map }
  const efforts = Array.isArray(reasoning.effort) ? reasoning.effort : []
  for (const value of efforts) {
    const level = value === 'none' ? 'off' : value
    if (THINKING_LEVELS.includes(level as ModelThinkingLevel)) map[level as ModelThinkingLevel] = String(value)
  }
  const format = (compat as { thinkingFormat?: string } | undefined)?.thinkingFormat
  const native = api === 'anthropic-messages' || api === 'google-generative-ai' || NATIVE_THINKING_FLAGS.has(format ?? '')
  const budget = object(reasoning.budget)
  const tokenBudget = budget !== undefined && supportsThinkingBudget(api, compat)
  if (efforts.length === 0 && (native && reasoning.toggle === true || tokenBudget)) map.high = 'high'
  if (native && reasoning.toggle === true && map.off === null) delete map.off
  return { reasoning: true, thinkingLevelMap: map,
    reasoningControl: tokenBudget && efforts.length === 0 ? 'budget'
      : native && efforts.length === 0 && reasoning.toggle === true ? 'toggle' : 'effort',
    ...tokenBudget ? { reasoningBudget: {
      min: Math.max(api === 'anthropic-messages' ? 1024 : 1, budget.min === undefined ? 1 : positiveInteger(budget.min, 'reasoning budget minimum')),
      max: budget.max === undefined ? Number.MAX_SAFE_INTEGER : positiveInteger(budget.max, 'reasoning budget maximum'),
    } } : {},
  }
}

function listingRows(body: unknown, onInvalidRows?: (warning: string) => void): Record<string, unknown>[] {
  const data = record(body).data
  if (!Array.isArray(data)) throw new Error('the model listing has no "data" array')
  const rows: Record<string, unknown>[] = [], invalid: number[] = []
  for (const [index, entry] of data.entries()) {
    const row = record(entry)
    if (typeof row.id === 'string' && row.id.trim().length > 0) rows.push(row)
    else invalid.push(index + 1)
  }
  if (data.length > 0 && rows.length === 0) throw new Error('the nonempty model listing has no valid model ids')
  if (invalid.length > 0) onInvalidRows?.(`Model listing ignored ${invalid.length} of ${data.length} rows with invalid model ids (rows ${invalid.slice(0, 8).join(', ')}${invalid.length > 8 ? ', …' : ''}); the listing may be incomplete`)
  return rows
}

export function readLiveModelIds(body: unknown, onInvalidRows?: (warning: string) => void): readonly string[] {
  return [...new Set(listingRows(body, onInvalidRows).filter(row => row.type === 'chat').map(row => row.id as string))]
}

export function readModelDirectory(body: unknown, baseURL: string): ModelDirectory {
  const models = new Map<string, Model<Api>>(), details = new Map<string, ModelDetails>(), errors = new Map<string, string>()
  let warning: string | undefined
  for (const data of listingRows(body, value => { warning = value })) {
    if (data.type !== 'chat') continue
    const id = data.id as string, pricing = readModelCost(data.cost)
    if (details.has(id)) continue
    const input = normalizeInputModalities(record(data.modalities).input)
    const goMonthlyUsage = parseGoMonthlyUsage(record(data.go).monthly_usage)
    details.set(id, { deprecated: data.status === 'deprecated' || data.deprecated === true,
      ...validReleaseDate(data.release_date) ? { releaseDate: data.release_date } : {},
      ...input === undefined ? {} : { inputModalities: input },
      ...pricing === undefined ? { costKnown: false } : {},
      ...goMonthlyUsage === undefined ? {} : { goMonthlyUsage },
      ...pricing?.multipliers?.length ? { pricingMultipliers: pricing.multipliers } : {},
    })
    try {
      const declaration = record(data.api)
      const selected = Object.keys(declaration).find(key => Object.hasOwn(PROTOCOLS, key) && object(declaration[key])) as keyof typeof PROTOCOLS | undefined
      if (!selected) throw new Error('missing or unsupported model protocol')
      const api = PROTOCOLS[selected], endpoint = record(declaration[selected])
      const modelCapabilities = record(data.capabilities), endpointCapabilities = record(endpoint.capabilities)
      const capabilities = { ...modelCapabilities, ...endpointCapabilities,
        reasoning: { ...record(modelCapabilities.reasoning), ...record(endpointCapabilities.reasoning) },
        tools: { ...record(modelCapabilities.tools), ...record(endpointCapabilities.tools) } }
      const merged = { ...data, capabilities }, compat = compatibility(api, merged, endpoint)
      if (!input?.includes('text')) throw new Error('missing text input modality')
      const controls = reasoningControls(api, merged, compat)
      if (controls.reasoningBudget && controls.reasoningBudget.max < controls.reasoningBudget.min) throw new Error('invalid reasoning budget range')
      models.set(id, {
        id, name: typeof data.name === 'string' && data.name.length > 0 ? data.name : id,
        api,
        baseUrl: modelBaseURL(api, baseURL, endpoint.base_url), compat,
        ...controls, input: input.filter((modality): modality is 'text' | 'image' => modality === 'text' || modality === 'image'),
        contextWindow: positiveInteger(record(data.limit).context, 'context limit'),
        maxTokens: positiveInteger(record(data.limit).output, 'output limit'),
        cost: pricing?.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        ...pricing?.multipliers === undefined ? {} : { multipliers: pricing.multipliers },
      })
    } catch (error) { errors.set(id, error instanceof Error ? error.message : String(error)) }
  }
  return { models, details, errors, ...warning === undefined ? {} : { warning } }
}
