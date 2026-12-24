import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { parseGoMonthlyUsage, parsePricingMultipliers, validReleaseDate, type PriceMultiplier } from './pricing.ts'

export interface GoModel {
  id: string
  name?: string
  contextWindow?: number
  maxTokens?: number
  deprecated?: boolean
  releaseDate?: string
  inputModalities?: readonly InputModality[]
  efforts?: readonly string[]
  price?: GoModelPrice
  goMonthlyUsage?: number
  pricingMultipliers?: readonly PriceMultiplier[]
  configurationMissing?: boolean
}

export interface GoModelPrice {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  tiers?: readonly GoModelPriceTier[]
  multipliers?: boolean
}

export interface GoModelPriceTier {
  inputTokensAbove: number
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

const PRICE_RATES = ['input', 'output', 'cacheRead', 'cacheWrite'] as const

function priceRate(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

function parseGoModelPrice(value: unknown): GoModelPrice | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const row = value as Record<string, unknown>
  const rates = PRICE_RATES.map(key => priceRate(row[key]))
  if (rates.some(rate => rate === undefined)) return undefined
  const price: GoModelPrice = { input: rates[0]!, output: rates[1]!, cacheRead: rates[2]!, cacheWrite: rates[3]! }
  if (row.multipliers === true) price.multipliers = true
  if (Array.isArray(row.tiers) && row.tiers.length > 0) {
    const tiers: GoModelPriceTier[] = []
    for (const entry of row.tiers) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return price
      const tier = entry as Record<string, unknown>
      const tierRates = PRICE_RATES.map(key => priceRate(tier[key]))
      const threshold = tier.inputTokensAbove
      if (tierRates.some(rate => rate === undefined)
        || typeof threshold !== 'number' || !Number.isSafeInteger(threshold) || threshold < 0) return price
      tiers.push({ inputTokensAbove: threshold, input: tierRates[0]!, output: tierRates[1]!,
        cacheRead: tierRates[2]!, cacheWrite: tierRates[3]! })
    }
    price.tiers = tiers
  }
  return price
}

export const INPUT_MODALITIES = ['text', 'image', 'audio', 'video', 'pdf'] as const

export type InputModality = typeof INPUT_MODALITIES[number]

export function normalizeInputModalities(value: unknown): readonly InputModality[] | undefined {
  if (!Array.isArray(value)) return undefined
  const declared = new Set(value
    .filter((item): item is string => typeof item === 'string')
    .map(item => item.trim().toLowerCase().split(';')[0]!)
    .map(item => item.startsWith('image/') ? 'image' : item.startsWith('audio/') ? 'audio'
      : item.startsWith('video/') ? 'video' : item === 'application/pdf' ? 'pdf'
        : item.startsWith('text/') ? 'text' : item))
  const ordered = INPUT_MODALITIES.filter(modality => declared.has(modality))
  return ordered.length === 0 ? undefined : ordered
}

export interface GoModelCatalog {
  readonly models: readonly GoModel[]
  readonly stale: boolean
  readonly updatedAt?: number
  readonly error?: string
  readonly warning?: string
}

export interface ModelVisibilitySettings {
  autoEnableNewModels?: boolean
  knownModelIds?: readonly string[]
  deferredModelIds?: readonly string[]
  modelVisibility?: Readonly<Record<string, boolean>>
}

export interface ModelEffortSettings {
  modelDefaultEffort?: Readonly<Record<string, string>>
}

export function modelDefaultEffortOf(
  model: Pick<GoModel, 'id' | 'efforts'>,
  settings?: ModelEffortSettings,
): string | undefined {
  const map = settings?.modelDefaultEffort
  if (!map || !Object.hasOwn(map, model.id)) return undefined
  const raw = map[model.id]
  if (typeof raw !== 'string') return undefined
  const effort = raw.trim()
  if (!effort) return undefined
  return model.efforts?.includes(effort) ? effort : undefined
}

export function isModelEnabled(
  model: Pick<GoModel, 'id' | 'deprecated' | 'configurationMissing'>,
  settings: ModelVisibilitySettings = {},
): boolean {
  if (model.configurationMissing) return false
  const { modelVisibility, autoEnableNewModels, knownModelIds, deferredModelIds } = settings
  if (modelVisibility && Object.hasOwn(modelVisibility, model.id)) {
    const enabled = modelVisibility[model.id]
    if (typeof enabled === 'boolean') return enabled
  }
  if (model.deprecated || deferredModelIds?.includes(model.id)) return false
  return autoEnableNewModels !== false || knownModelIds?.includes(model.id) === true
}

export const MIN_CUSTOM_CONTEXT_WINDOW = 8_192

export function ownEntry<T>(record: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
  if (record === undefined || !Object.hasOwn(record, key)) return undefined
  return record[key]
}

export function minCustomContextWindow(catalogContextWindow?: number): number {
  if (catalogContextWindow === undefined || !Number.isSafeInteger(catalogContextWindow) || catalogContextWindow <= 0) {
    return MIN_CUSTOM_CONTEXT_WINDOW
  }
  return Math.min(MIN_CUSTOM_CONTEXT_WINDOW, catalogContextWindow)
}

/** Per-model effective context: an override can tighten the catalog window, never exceed it. */
export function effectiveContextWindow(
  catalogContextWindow: number | undefined,
  override: number | undefined,
): number | undefined {
  if (override === undefined) return catalogContextWindow
  if (catalogContextWindow === undefined) return override
  return Math.min(catalogContextWindow, override)
}

// Snapshot currently enabled models without turning automatic defaults into manual overrides.
export function autoEnableModelOps(
  models: readonly GoModel[],
  settings: ModelVisibilitySettings,
  autoEnable: boolean,
) {
  const ops: Array<{ op: 'set'; path: string[]; value: boolean | string[] }> = [
    { op: 'set', path: ['autoEnableNewModels'], value: autoEnable },
  ]
  if (autoEnable === (settings.autoEnableNewModels !== false)) return ops
  if (!autoEnable) {
    ops.push({
      op: 'set',
      path: ['knownModelIds'],
      value: models.filter(model => isModelEnabled(model, settings)).map(model => model.id),
    })
    return ops
  }

  // Only defer usable, non-deprecated additions still present when automatic enablement resumes.
  const known = new Set(settings.knownModelIds)
  const deferred = new Set(settings.deferredModelIds)
  const previousSize = deferred.size
  for (const model of models) {
    if (!model.configurationMissing && !model.deprecated && !known.has(model.id)
      && !Object.hasOwn(settings.modelVisibility ?? {}, model.id)) {
      deferred.add(model.id)
    }
  }
  ops.push({ op: 'set', path: ['knownModelIds'], value: [] })
  if (deferred.size !== previousSize) {
    ops.push({ op: 'set', path: ['deferredModelIds'], value: [...deferred] })
  }
  return ops
}

export function isNewModel(model: GoModel, now = Date.now()): boolean {
  if (model.deprecated || !validReleaseDate(model.releaseDate)) return false
  const days = Math.floor(now / 86_400_000) - Date.parse(model.releaseDate) / 86_400_000
  return days >= 0 && days < 7
}

export function sortModels(models: readonly GoModel[], now = Date.now()): GoModel[] {
  const rank = (model: GoModel): number => model.deprecated ? 2 : isNewModel(model, now) ? 0 : 1
  return [...models].sort((a, b) => rank(a) - rank(b)
    || (isNewModel(a, now) && isNewModel(b, now) ? b.releaseDate!.localeCompare(a.releaseDate!) : 0))
}

function parseGoModels(value: unknown): GoModel[] {
  if (!Array.isArray(value)) throw new Error('Invalid OpenCode Go model list')
  return value.map((entry: unknown) => {
    if (!entry || typeof entry !== 'object') throw new Error('Invalid OpenCode Go model')
    const row = entry as Record<string, unknown>
    if (typeof row.id !== 'string' || !row.id) throw new Error('Missing OpenCode Go model id')
    const model: GoModel = { id: row.id }
    if (typeof row.name === 'string') model.name = row.name
    for (const key of ['contextWindow', 'maxTokens'] as const) {
      if (typeof row[key] === 'number' && Number.isSafeInteger(row[key]) && row[key] > 0) model[key] = row[key]
    }
    if (typeof row.deprecated === 'boolean') model.deprecated = row.deprecated
    if (typeof row.configurationMissing === 'boolean') model.configurationMissing = row.configurationMissing
    if (validReleaseDate(row.releaseDate)) model.releaseDate = row.releaseDate
    const modalities = normalizeInputModalities(row.inputModalities)
    if (modalities !== undefined) model.inputModalities = modalities
    if (Array.isArray(row.efforts)) {
      const efforts = [...new Set(row.efforts
        .filter((item): item is string => typeof item === 'string')
        .map(item => item.trim())
        .filter(item => item.length > 0))]
      if (efforts.length > 0) model.efforts = efforts
    }
    const price = parseGoModelPrice(row.price)
    if (price !== undefined) model.price = price
    const goMonthlyUsage = parseGoMonthlyUsage(row.goMonthlyUsage)
    if (goMonthlyUsage !== undefined) model.goMonthlyUsage = goMonthlyUsage
    if (row.pricingMultipliers !== undefined) {
      try {
        const parsed = parsePricingMultipliers(row.pricingMultipliers)
        if (parsed.length > 0) model.pricingMultipliers = parsed
      } catch {}
    }
    return model
  })
}

export function parseGoModelCatalog(value: unknown): GoModelCatalog {
  if (!value || typeof value !== 'object') throw new Error('Invalid OpenCode Go model catalog')
  const catalog = value as Record<string, unknown>
  if (typeof catalog.stale !== 'boolean' || (catalog.error !== undefined && typeof catalog.error !== 'string')) {
    throw new Error('Invalid OpenCode Go model catalog status')
  }
  const { updatedAt, warning } = catalog
  if (updatedAt !== undefined && (typeof updatedAt !== 'number' || !Number.isSafeInteger(updatedAt)
    || updatedAt < 0 || updatedAt > 8_640_000_000_000_000)) {
    throw new Error('Invalid OpenCode Go catalog timestamp')
  }
  if (warning !== undefined && typeof warning !== 'string') throw new Error('Invalid OpenCode Go catalog warning')
  return {
    models: parseGoModels(catalog.models), stale: catalog.stale,
    ...(catalog.error === undefined ? {} : { error: catalog.error }),
    ...(updatedAt === undefined ? {} : { updatedAt }),
    ...(warning === undefined ? {} : { warning }),
  }
}

export interface ConnectionProbeInput {
  baseURL?: string
  proxyURL?: string
}

export interface ProbeEndpointResult {
  readonly ok: boolean
  readonly url?: string
  readonly status?: number
  readonly latencyMs: number
  readonly modelCount?: number
  readonly error?: string
}

export function parseConnectionProbeInput(value: unknown): ConnectionProbeInput {
  if (value === undefined || value === null) return {}
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid connection probe input')
  const row = value as Record<string, unknown>
  const allowed = ['baseURL', 'proxyURL']
  if (Object.keys(row).some(key => !allowed.includes(key))) throw new Error('Invalid connection probe input')
  const result: ConnectionProbeInput = {}
  for (const key of ['baseURL', 'proxyURL'] as const) {
    if (row[key] !== undefined) {
      if (typeof row[key] !== 'string' || row[key].length > 2048) throw new Error(`Invalid probe ${key}`)
      result[key] = row[key]
    }
  }
  return result
}

export function parseProbeEndpointResult(value: unknown): ProbeEndpointResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid probe endpoint result')
  const row = value as Record<string, unknown>
  if (typeof row.ok !== 'boolean' || typeof row.latencyMs !== 'number'
    || !Number.isSafeInteger(row.latencyMs) || row.latencyMs < 0) {
    throw new Error('Invalid probe endpoint result')
  }
  if (row.url !== undefined && (typeof row.url !== 'string' || row.url.length > 2048)) throw new Error('Invalid probe url')
  if (row.status !== undefined && (typeof row.status !== 'number' || !Number.isSafeInteger(row.status) || row.status <= 0)) {
    throw new Error('Invalid probe status')
  }
  if (row.modelCount !== undefined && (typeof row.modelCount !== 'number' || !Number.isSafeInteger(row.modelCount) || row.modelCount < 0)) {
    throw new Error('Invalid probe modelCount')
  }
  if (row.error !== undefined && (typeof row.error !== 'string' || row.error.length > 1024)) throw new Error('Invalid probe error')
  return {
    ok: row.ok,
    latencyMs: row.latencyMs,
    ...(row.url === undefined ? {} : { url: row.url }),
    ...(row.status === undefined ? {} : { status: row.status }),
    ...(row.modelCount === undefined ? {} : { modelCount: row.modelCount }),
    ...(row.error === undefined ? {} : { error: row.error }),
  }
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface TypertRemoteNamespaceMap {
    opencodeGoModels: {
      read(): Promise<RemoteResult<GoModelCatalog>>
      probe(input: ConnectionProbeInput): Promise<RemoteResult<ProbeEndpointResult>>
    }
  }
}
