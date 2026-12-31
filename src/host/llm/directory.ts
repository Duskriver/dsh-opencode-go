import {
  gatewayKind,
  normalizeInputModalities,
  validReleaseDate,
  type GoModel,
  type GoModelPrice,
} from '../../shared/contracts.ts'
import { assertBaseURL } from '../config.ts'
import { isFreePrice, parseGoMonthlyUsage, readModelCost } from '../../shared/pricing.ts'

const PROTOCOLS = ['chat-completions', 'responses', 'compatible-responses', 'messages', 'generate-content', 'interactions'] as const
export type Api = typeof PROTOCOLS[number]

export interface DirectoryModel {
  id: string
  name: string
  baseURL: string
  api: Api
  contextWindow: number
  maxTokens: number
  input: ('text' | 'image')[]
  imageMediaTypes?: readonly string[]
  price?: GoModelPrice
  efforts: readonly string[]
  disableThinking?: boolean
  titleThinkingBudget?: number
  temperature?: boolean
  reasoningField?: string
}

type ModelDetails = Pick<GoModel, 'deprecated' | 'releaseDate' | 'inputModalities' | 'goMonthlyUsage' | 'pricingMultipliers'>

export interface ModelDirectory {
  readonly models: ReadonlyMap<string, DirectoryModel>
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

export function modelBaseURL(api: Api, baseURL: string, declared?: unknown): string {
  const base = assertBaseURL(baseURL)
  if (gatewayKind(base) === 'custom') return base
  if (typeof declared === 'string') return assertBaseURL(declared)
  const path = api === 'messages' ? 'anthropic/v1'
    : api === 'generate-content' || api === 'interactions' ? 'google/v1beta' : 'openai/v1'
  return new URL(path, base).href
}

function readEndpoint(data: Record<string, unknown>, baseURL: string) {
  const entries = record(data.api)
  const supported = (name: unknown): name is Api =>
    typeof name === 'string' && PROTOCOLS.some(protocol => protocol === name) && object(entries[name]) !== undefined
  const protocol = supported(data.recommended_api) ? data.recommended_api : Object.keys(entries).find(supported)
  if (!protocol) throw new Error('missing or unsupported model protocol')
  const endpoint = record(entries[protocol])
  // Only select installed SDK modules. A listing never supplies executable imports.
  const sdk = record(endpoint.sdk).opencodeai
  const api: Api = protocol === 'responses' && sdk === '@opencode/ai/providers/openai-compatible/responses'
    ? 'compatible-responses' : protocol
  const modelCaps = record(data.capabilities), apiCaps = record(endpoint.capabilities)
  const reasoning = { ...record(modelCaps.reasoning), ...record(apiCaps.reasoning) }
  const efforts = reasoning.supported === true && Array.isArray(reasoning.effort)
    ? [...new Set(reasoning.effort.filter((id): id is string => typeof id === 'string' && id.trim().length > 0))]
    : []
  // The official Flash route supports disabled thinking even when the listing omits its toggle.
  const flash = data.id === 'deepseek-v4.1-flash' && gatewayKind(baseURL) !== 'custom'
  const chatToggle = api === 'chat-completions' && reasoning.toggle === true && !efforts.includes('none')
  const messagesToggle = api === 'messages' && reasoning.toggle === true
  const disableThinking = reasoning.supported === true && (messagesToggle || chatToggle || api === 'chat-completions' && flash)
  if (disableThinking && !efforts.includes('off')) efforts.unshift('off')
  const { min, max } = record(reasoning.budget)
  const mandatoryBudget = reasoning.supported === true && reasoning.toggle !== true && !efforts.length
    && (api === 'messages' || api === 'generate-content' || api === 'chat-completions' && data.family === 'qwen')
    && typeof min === 'number' && Number.isSafeInteger(min) && min > 0
    && typeof max === 'number' && Number.isSafeInteger(max) && max >= min
  const temperature = apiCaps.temperature ?? modelCaps.temperature
  const field = record(endpoint.compatibility).reasoning_field ?? record(data.compatibility).reasoning_field
  return { api, endpoint, efforts,
    ...disableThinking ? { disableThinking } : {},
    ...mandatoryBudget ? { titleThinkingBudget: min } : {},
    ...typeof temperature === 'boolean' ? { temperature } : {},
    ...api === 'chat-completions' && typeof field === 'string' && field ? { reasoningField: field } : {},
  }
}

function listingRows(body: unknown) {
  const data = record(body).data
  if (!Array.isArray(data)) throw new Error('the model listing has no "data" array')
  const rows: Record<string, unknown>[] = [], invalid: number[] = []
  for (const [index, entry] of data.entries()) {
    const row = record(entry)
    if (typeof row.id === 'string' && row.id.trim().length > 0) rows.push(row)
    else invalid.push(index + 1)
  }
  if (data.length > 0 && rows.length === 0) throw new Error('the nonempty model listing has no valid model ids')
  const warning = invalid.length === 0 ? undefined : `Model listing ignored ${invalid.length} of ${data.length} rows with invalid model ids (rows ${invalid.slice(0, 8).join(', ')}${invalid.length > 8 ? ', …' : ''}); the listing may be incomplete`
  return { rows, warning }
}

function readImageMediaTypes(rawInput: unknown): readonly string[] | undefined {
  if (!Array.isArray(rawInput)) return undefined
  const normalized = rawInput
    .filter((item): item is string => typeof item === 'string')
    .map(item => item.trim().toLowerCase().split(';')[0]!.trim())
    .filter(item => item.length > 0)
  if (normalized.includes('image') || normalized.includes('image/*')) return undefined
  const mediaTypes = [...new Set(
    normalized
      .filter(item => item.startsWith('image/'))
      .map(item => item === 'image/jpg' ? 'image/jpeg' : item),
  )]
  return mediaTypes.length > 0 ? mediaTypes : undefined
}

// Interactive Console requests never opt into batch or special service tiers.
// Keep date/time rules and leave unknown conditions to the strict price parser.
function consoleChatCost(raw: unknown): unknown {
  const cost = record(raw)
  if (!Array.isArray(cost.multipliers)) return raw
  const multipliers = cost.multipliers.filter(rule => {
    const when = record(record(rule).when)
    const tier = record(when.service_tier).equals
    if (record(when.batch).equals === true) return false
    return typeof tier !== 'string' || !['priority', 'flex', 'fast', 'ultrafast'].includes(tier)
  })
  return { ...cost, multipliers: multipliers.length ? multipliers : undefined }
}

export function readModelDirectory(body: unknown, baseURL: string): ModelDirectory {
  const models = new Map<string, DirectoryModel>(), details = new Map<string, ModelDetails>(), errors = new Map<string, string>()
  const { rows, warning } = listingRows(body)
  const consoleBalance = gatewayKind(baseURL) === 'console'
  for (const data of rows) {
    if (data.type !== 'chat') continue
    const id = data.id as string
    const pricing = readModelCost(consoleBalance ? consoleChatCost(data.cost) : data.cost)
    // OpenCode blocks free-tier Console chat models for external harnesses (HTTP 403).
    if (consoleBalance && pricing?.free) continue
    if (details.has(id)) continue
    const rawInput = record(data.modalities).input
    const input = normalizeInputModalities(rawInput)
    const imageMediaTypes = readImageMediaTypes(rawInput)
    const goMonthlyUsage = consoleBalance ? undefined : parseGoMonthlyUsage(record(record(data.go).monthly_usage).go)
    details.set(id, { deprecated: data.status === 'deprecated' || data.deprecated === true,
      ...validReleaseDate(data.release_date) ? { releaseDate: data.release_date } : {},
      ...input === undefined ? {} : { inputModalities: input },
      ...goMonthlyUsage === undefined ? {} : { goMonthlyUsage },
      ...pricing?.multipliers?.length ? { pricingMultipliers: pricing.multipliers } : {},
    })
    try {
      const { endpoint, ...route } = readEndpoint(data, baseURL)
      if (!input?.includes('text')) throw new Error('missing text input modality')
      models.set(id, {
        id, name: typeof data.name === 'string' && data.name.length > 0 ? data.name : id,
        ...route, baseURL: modelBaseURL(route.api, baseURL, endpoint.base_url),
        input: input.filter((modality): modality is 'text' | 'image' => modality === 'text' || modality === 'image'),
        ...imageMediaTypes === undefined ? {} : { imageMediaTypes },
        contextWindow: positiveInteger(record(data.limit).context, 'context limit'),
        maxTokens: positiveInteger(record(data.limit).output, 'output limit'),
        // Free short-lived cache writes can hide a paid longer TTL.
        ...pricing && (pricing.free || !isFreePrice(pricing.cost)) ? {
          price: { ...pricing.cost, ...pricing.multipliers === undefined ? {} : { multipliers: true } },
        } : {},
      })
    } catch (error) { errors.set(id, error instanceof Error ? error.message : String(error)) }
  }
  return { models, details, errors, ...warning === undefined ? {} : { warning } }
}
