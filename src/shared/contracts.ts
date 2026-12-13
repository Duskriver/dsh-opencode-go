import type { RemoteResult, TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { parsePricingMultipliers, validReleaseDate, type PriceMultiplier } from './pricing.ts'

export { validReleaseDate, type PriceMultiplier }

export const PROVIDER_ID = 'dsh-opencode-go'

export const DISPLAY_NAME = 'DSH OpenCode Go'

export const FREE_PROVIDER_ID = 'dsh-opencode-free'

export const FREE_DISPLAY_NAME = 'DSH OpenCode Free'

export type ModelSource = 'go' | 'free'

export const LEGAL_API_KEY = /^[\x21-\x7E]+$/

export function isLegalApiKey(raw: string): boolean {
  return LEGAL_API_KEY.test(raw.trim())
}

export function modelSettingsKey(model: { id: string; source?: ModelSource }): string {
  return model.source === 'free' ? `${FREE_PROVIDER_ID}/${model.id}` : model.id
}

export const SDK_PROVIDER_ID = 'opencode-go'

export const DEFAULT_BASE_URL = 'https://opencode.ai/inference/go/v1'

export const DEFAULT_FREE_BASE_URL = 'https://opencode.ai/inference/v1'

export const DEFAULT_REFRESH_MINUTES = 60

export const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 300_000

export const DEFAULT_REQUEST_PREPARATION_TIMEOUT_MS = 60_000

export const DEFAULT_REQUEST_TIMEOUT_MS = 30 * 60_000

export function migrateGatewayBaseURL(baseURL: string): string {
  return baseURL.replace(/\/+$/, '') === 'https://opencode.ai/zen/go/v1'
    ? DEFAULT_BASE_URL : baseURL
}

export function assertProxyURL(raw: string | undefined): string {
  const value = raw?.trim() ?? ''
  if (!value) return ''
  let url: URL
  try { url = new URL(value) }
  catch { throw new Error('OpenCode Go: proxy address must be a valid URL') }
  if (!['http:', 'https:', 'socks5:'].includes(url.protocol)) {
    throw new Error('OpenCode Go: proxy address must use http://, https:// or socks5://')
  }
  if (!url.hostname || url.port === '0' || (url.pathname !== '' && url.pathname !== '/') || url.search || url.hash) {
    throw new Error('OpenCode Go: proxy address must contain a host and optional port, without a path, query or fragment')
  }
  try { decodeURIComponent(url.username); decodeURIComponent(url.password) }
  catch { throw new Error('OpenCode Go: proxy credentials contain invalid URL encoding') }
  return url.href
}

export const USAGE_DISPLAY_MODES = ['auto', 'always', 'off'] as const

export type UsageDisplayMode = typeof USAGE_DISPLAY_MODES[number]

export const DEFAULT_USAGE_DISPLAY: UsageDisplayMode = 'auto'

export const USAGE_PILL_STYLES = ['badge', 'concentric', 'fill', 'bars', 'rings'] as const

export type UsagePillStyle = typeof USAGE_PILL_STYLES[number]

export const DEFAULT_USAGE_PILL_STYLE: UsagePillStyle = 'badge'

export const DEFAULT_USAGE_PILL_BORDER = true

export const DEFAULT_SHOW_MODEL_MULTIPLIER = true

export const DEFAULT_SHOW_SIDEBAR_QUOTA = false

export const DEFAULT_SHOW_COMPOSER_USAGE = true

export const SIDEBAR_QUOTA_STYLES = ['segmented', 'gauge', 'compact'] as const

export type SidebarQuotaStyle = typeof SIDEBAR_QUOTA_STYLES[number]

export const DEFAULT_SIDEBAR_QUOTA_STYLE: SidebarQuotaStyle = 'segmented'

export function resolveSidebarQuotaStyle(value: unknown): SidebarQuotaStyle {
  return (SIDEBAR_QUOTA_STYLES as readonly string[]).includes(String(value))
    ? value as SidebarQuotaStyle : DEFAULT_SIDEBAR_QUOTA_STYLE
}

export const LEGACY_USAGE_PILL_STYLE = 'plain' as const

export function resolveUsagePillAppearance(
  style: unknown,
  border: unknown,
  hasExplicitBorder = border !== undefined,
): { style: UsagePillStyle; border: boolean } {
  if (style === LEGACY_USAGE_PILL_STYLE) {
    return {
      style: DEFAULT_USAGE_PILL_STYLE,
      border: hasExplicitBorder && typeof border === 'boolean' ? border : false,
    }
  }
  const resolvedStyle = (USAGE_PILL_STYLES as readonly string[]).includes(String(style))
    ? (style as UsagePillStyle)
    : DEFAULT_USAGE_PILL_STYLE
  return {
    style: resolvedStyle,
    border: typeof border === 'boolean' ? border : DEFAULT_USAGE_PILL_BORDER,
  }
}

export const OPENCODE_GO_THEMES = ['native', 'classic'] as const

export type OpencodeGoTheme = typeof OPENCODE_GO_THEMES[number]

export const DEFAULT_OPENCODE_GO_THEME: OpencodeGoTheme = 'native'

export const GO_PLANS = ['go', 'go-plus', 'go-teams'] as const

export type GoPlan = typeof GO_PLANS[number]

export const DEFAULT_GO_PLAN: GoPlan = 'go'

export function isGoPlan(value: unknown): value is GoPlan {
  return GO_PLANS.some(plan => plan === value)
}

export function resolveGoPlan(value: unknown, fallback: GoPlan = DEFAULT_GO_PLAN): GoPlan {
  return isGoPlan(value) ? value : fallback
}

export type GoMonthlyUsage = Record<GoPlan, number>

export type GoAccount = {
  id: string
  name: string
  apiKeyEnv: string
  plan?: GoPlan
  participateInSubagentPool?: boolean
}

export function accountPlanOf(account: Pick<GoAccount, 'plan'> | undefined, fallback: GoPlan = DEFAULT_GO_PLAN): GoPlan {
  return resolveGoPlan(account?.plan, fallback)
}

export const MAX_ACCOUNTS = 20

export const MAX_THINKING_BUDGET_TOKENS = 1_000_000

export const ACCOUNT_REF_PREFIX = 'DSH_OPENCODE_GO_ACCOUNT_'

export const DEFAULT_ACCOUNT_REF = 'OPENCODE_API_KEY'

export const ACCOUNT_REF_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/

export interface AccountSettings {
  apiKeyEnv?: string
  accounts?: readonly GoAccount[] | null
  autoSwitch?: boolean
  autoAssignSubagents?: boolean
  excludeDefaultFromSubagentPool?: boolean
  goPlan?: GoPlan
}

export function accountRefOf(settings: AccountSettings): string {
  return settings.apiKeyEnv || DEFAULT_ACCOUNT_REF
}

export function moveAccountFirst(accounts: readonly GoAccount[], ref: string): readonly GoAccount[] {
  const index = accounts.findIndex(account => account.apiKeyEnv === ref)
  return index <= 0 ? accounts : [accounts[index]!, ...accounts.slice(0, index), ...accounts.slice(index + 1)]
}

export function accountsOf(settings: AccountSettings): readonly GoAccount[] {
  const ref = accountRefOf(settings)
  if (settings.accounts?.length === 0) return []
  const accounts = settings.accounts ?? []
  return accounts.some(account => account.apiKeyEnv === ref) ? moveAccountFirst(accounts, ref) : [
    { id: `legacy:${ref}`, name: '', apiKeyEnv: ref }, ...accounts,
  ]
}

export function assertAccounts(accounts: readonly GoAccount[] | null | undefined, selectedRef?: string): void {
  if (accounts == null) return
  if (!Array.isArray(accounts) || accounts.length > MAX_ACCOUNTS
    || accounts.length === MAX_ACCOUNTS && selectedRef && !accounts.some(account => account.apiKeyEnv === selectedRef)) {
    throw new Error(`OpenCode Go supports at most ${MAX_ACCOUNTS} accounts, including the selected reference`)
  }
  const ids = new Set<string>()
  const refs = new Set<string>()
  for (const account of accounts) {
    if (!account || typeof account.id !== 'string' || !account.id || account.id.length > 128
      || account.id.startsWith('legacy:') && account.id !== `legacy:${account.apiKeyEnv}`
      || typeof account.name !== 'string' || (!account.name.trim() && account.id !== `legacy:${account.apiKeyEnv}`) || account.name.length > 80
      || typeof account.apiKeyEnv !== 'string' || !ACCOUNT_REF_PATTERN.test(account.apiKeyEnv)
      || (account.plan !== undefined && !isGoPlan(account.plan))
      || (account.participateInSubagentPool !== undefined && typeof account.participateInSubagentPool !== 'boolean')
      || ids.has(account.id) || refs.has(account.apiKeyEnv)) throw new Error('Invalid or duplicate OpenCode Go account')
    ids.add(account.id)
    refs.add(account.apiKeyEnv)
  }
}

export interface GoAccountSwitch {
  fromRef: string
  toRef: string
  reason: 'quota' | 'rate-limit' | 'credential'
  at: number
}

export const SETTINGS_NAMESPACE = 'llm-opencode-go'

export const PROFILE_ENTRY_ID = 'opencode-go'

export interface OpencodeGoModelLimit {
  contextWindow?: number | null
  maxTokens?: number | null
  thinkingBudgets?: number[] | null
}

export type OpencodeGoModelLimits = Record<string, OpencodeGoModelLimit | null>

export const RETRY_MODES = ['normal', 'always'] as const

export type RetryMode = typeof RETRY_MODES[number]

export const DEFAULT_RETRY_MODE: RetryMode = 'normal'

export const DEFAULT_RETRY_MAX_RETRIES = 5

export const DEFAULT_RETRY_INITIAL_DELAY_MS = 500

export const DEFAULT_RETRY_MAX_DELAY_MS = 30_000

export const DEFAULT_RETRY_JITTER_RATIO = 0.1

export const DEFAULT_RETRYABLE_CODES = ['EMPTY_RESPONSE', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT'] as const

export interface GoRetryBackoffConfig {
  initialDelayMs?: number
  maxDelayMs?: number
  jitterRatio?: number
}

export type GoRetryPolicyConfig =
  | {
    mode: 'normal'
    maxRetries?: number
    retryableCodes?: string[]
    backoff?: GoRetryBackoffConfig
  }
  | {
    mode: 'always'
    backoff?: GoRetryBackoffConfig
  }

export function defaultGoRetryPolicy(): GoRetryPolicyConfig {
  return {
    mode: DEFAULT_RETRY_MODE,
    maxRetries: DEFAULT_RETRY_MAX_RETRIES,
    retryableCodes: [...DEFAULT_RETRYABLE_CODES],
    backoff: {
      initialDelayMs: DEFAULT_RETRY_INITIAL_DELAY_MS,
      maxDelayMs: DEFAULT_RETRY_MAX_DELAY_MS,
      jitterRatio: DEFAULT_RETRY_JITTER_RATIO,
    },
  }
}

export interface ResolvedGoRetryFields {
  mode: RetryMode
  maxRetries: number
  initialDelayMs: number
  maxDelayMs: number
  jitterRatio: number
  retryableCodes: string[]
}

export function resolveGoRetryFields(policy?: GoRetryPolicyConfig): ResolvedGoRetryFields {
  const mode: RetryMode = policy?.mode === 'always' ? 'always' : DEFAULT_RETRY_MODE
  const maxRetries = policy?.mode === 'normal' && typeof policy.maxRetries === 'number'
    ? policy.maxRetries
    : DEFAULT_RETRY_MAX_RETRIES
  const retryableCodes = policy?.mode === 'normal' && Array.isArray(policy.retryableCodes)
    ? [...policy.retryableCodes]
    : [...DEFAULT_RETRYABLE_CODES]
  return {
    mode,
    maxRetries,
    initialDelayMs: policy?.backoff?.initialDelayMs ?? DEFAULT_RETRY_INITIAL_DELAY_MS,
    maxDelayMs: policy?.backoff?.maxDelayMs ?? DEFAULT_RETRY_MAX_DELAY_MS,
    jitterRatio: policy?.backoff?.jitterRatio ?? DEFAULT_RETRY_JITTER_RATIO,
    retryableCodes,
  }
}

export function mergeGoRetryPolicy(
  base: GoRetryPolicyConfig | undefined,
  patch: { mode?: RetryMode; maxRetries?: number; maxDelayMs?: number; retryableCodes?: readonly string[] },
): GoRetryPolicyConfig {
  const resolved = resolveGoRetryFields(base)
  const mode = patch.mode ?? resolved.mode
  const backoff: GoRetryBackoffConfig = {
    initialDelayMs: resolved.initialDelayMs,
    maxDelayMs: patch.maxDelayMs ?? resolved.maxDelayMs,
    jitterRatio: resolved.jitterRatio,
  }
  if (mode === 'always') return { mode: 'always', backoff }
  return {
    mode: 'normal',
    maxRetries: patch.maxRetries ?? resolved.maxRetries,
    retryableCodes: patch.retryableCodes ? [...patch.retryableCodes] : resolved.retryableCodes,
    backoff,
  }
}

export interface OpencodeGoConfig {
  enabled: boolean
  freeEnabled: boolean
  sidebarEntry: boolean
  usageDisplay: UsageDisplayMode
  showSidebarQuota: boolean
  showComposerQuota: boolean
  showComposerUsage: boolean
  sidebarQuotaStyle: SidebarQuotaStyle
  showModelMultiplier: boolean
  usagePillStyle: UsagePillStyle
  usagePillBorder: boolean
  appearanceTheme: OpencodeGoTheme
  goPlan: GoPlan
  modelVisibility?: Record<string, boolean>
  apiKeyEnv: string
  accounts?: GoAccount[] | null
  autoSwitch?: boolean
  autoAssignSubagents?: boolean
  excludeDefaultFromSubagentPool?: boolean
  baseURL: string
  freeBaseURL: string
  proxyURL: string
  refreshMinutes: number
  streamIdleTimeoutMs: number
  requestPreparationTimeoutMs?: number
  requestTimeoutMs?: number
  retryPolicy?: GoRetryPolicyConfig
  maxImages?: number | null
  maxRequestImageBytes: number
  requestImagePixelBudget: number
  requestImageMaxBytes: number
  modelLimits: OpencodeGoModelLimits
}

export type OpencodeGoSettings = Partial<OpencodeGoConfig>

export interface GoModel {
  id: string
  source?: ModelSource
  name?: string
  contextWindow?: number
  maxTokens?: number
  reasoningBudget?: ThinkingBudgetRange
  deprecated?: boolean
  releaseDate?: string
  inputModalities?: readonly InputModality[]
  price?: GoModelPrice
  goMonthlyUsage?: GoMonthlyUsage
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

export interface ThinkingBudgetRange {
  min: number
  max: number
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
        || typeof threshold !== 'number' || !Number.isSafeInteger(threshold) || threshold <= 0) return price
      tiers.push({ inputTokensAbove: threshold, input: tierRates[0]!, output: tierRates[1]!,
        cacheRead: tierRates[2]!, cacheWrite: tierRates[3]! })
    }
    price.tiers = tiers
  }
  return price
}

export function parseGoMonthlyUsage(value: unknown): GoMonthlyUsage | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const row = value as Record<string, unknown>
  const parsed = {} as GoMonthlyUsage
  for (const plan of GO_PLANS) {
    const limit = row[plan]
    if (typeof limit !== 'number' || !Number.isFinite(limit) || limit <= 0) return undefined
    parsed[plan] = limit
  }
  return parsed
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

export interface GoCatalogSourceStatus {
  readonly updatedAt?: number
  readonly error?: string
  readonly warning?: string
}

export interface GoModelCatalog {
  readonly models: readonly GoModel[]
  readonly stale: boolean
  readonly error?: string
  readonly sources?: { readonly go: GoCatalogSourceStatus; readonly free: GoCatalogSourceStatus }
}

export function isModelEnabled(
  model: Pick<GoModel, 'id' | 'source' | 'deprecated' | 'configurationMissing'>,
  modelVisibility?: Readonly<Record<string, boolean>>,
): boolean {
  if (model.configurationMissing) return false
  const key = modelSettingsKey(model)
  const enabled = modelVisibility && Object.hasOwn(modelVisibility, key) ? modelVisibility[key] : undefined
  return typeof enabled === 'boolean' ? enabled : !model.deprecated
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

export function parseGoModels(value: unknown): GoModel[] {
  if (!Array.isArray(value)) throw new Error('Invalid OpenCode Go model list')
  return value.map((entry: unknown) => {
    if (!entry || typeof entry !== 'object') throw new Error('Invalid OpenCode Go model')
    const row = entry as Record<string, unknown>
    if (typeof row.id !== 'string' || !row.id) throw new Error('Missing OpenCode Go model id')
    const model: GoModel = { id: row.id }
    if (row.source !== undefined) {
      if (row.source !== 'go' && row.source !== 'free') throw new Error('Invalid OpenCode model source')
      model.source = row.source
    }
    if (typeof row.name === 'string') model.name = row.name
    for (const key of ['contextWindow', 'maxTokens'] as const) {
      if (typeof row[key] === 'number' && Number.isSafeInteger(row[key]) && row[key] > 0) model[key] = row[key]
    }
    if (row.reasoningBudget !== null && typeof row.reasoningBudget === 'object') {
      const { min, max } = row.reasoningBudget as Record<string, unknown>
      if (typeof min === 'number' && Number.isSafeInteger(min) && min > 0
        && typeof max === 'number' && Number.isSafeInteger(max) && max >= min) model.reasoningBudget = { min, max }
    }
    if (typeof row.deprecated === 'boolean') model.deprecated = row.deprecated
    if (typeof row.configurationMissing === 'boolean') model.configurationMissing = row.configurationMissing
    if (validReleaseDate(row.releaseDate)) model.releaseDate = row.releaseDate
    const modalities = normalizeInputModalities(row.inputModalities)
    if (modalities !== undefined) model.inputModalities = modalities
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
  return {
    models: parseGoModels(catalog.models), stale: catalog.stale,
    ...(catalog.error === undefined ? {} : { error: catalog.error as string }),
    ...(catalog.sources === undefined ? {} : { sources: parseSources(catalog.sources) }),
  }
}

function parseSources(value: unknown): NonNullable<GoModelCatalog['sources']> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid OpenCode Go catalog sources')
  const sources = value as Record<string, unknown>
  const parse = (value: unknown): GoCatalogSourceStatus => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid OpenCode Go catalog source status')
    const source = value as Record<string, unknown>
    if (source.updatedAt !== undefined && (typeof source.updatedAt !== 'number'
      || !Number.isSafeInteger(source.updatedAt) || source.updatedAt < 0 || source.updatedAt > 8_640_000_000_000_000)) {
      throw new Error('Invalid OpenCode Go catalog source timestamp')
    }
    if (source.error !== undefined && typeof source.error !== 'string') throw new Error('Invalid OpenCode Go catalog source error')
    if (source.warning !== undefined && typeof source.warning !== 'string') throw new Error('Invalid OpenCode Go catalog source warning')
    return {
      ...(source.updatedAt === undefined ? {} : { updatedAt: source.updatedAt as number }),
      ...(source.error === undefined ? {} : { error: source.error as string }),
      ...(source.warning === undefined ? {} : { warning: source.warning as string }),
    }
  }
  return { go: parse(sources.go), free: parse(sources.free) }
}

export interface ConnectionProbeInput {
  baseURL?: string
  freeBaseURL?: string
  proxyURL?: string
  includeFree?: boolean
}

export interface ProbeEndpointResult {
  readonly ok: boolean
  readonly url?: string
  readonly status?: number
  readonly latencyMs: number
  readonly modelCount?: number
  readonly error?: string
}

export interface ConnectionProbeResult {
  readonly go: ProbeEndpointResult
  readonly free?: ProbeEndpointResult
}

export function parseConnectionProbeInput(value: unknown): ConnectionProbeInput {
  if (value === undefined || value === null) return {}
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid connection probe input')
  const row = value as Record<string, unknown>
  const allowed = ['baseURL', 'freeBaseURL', 'proxyURL', 'includeFree']
  if (Object.keys(row).some(key => !allowed.includes(key))) throw new Error('Invalid connection probe input')
  const result: ConnectionProbeInput = {}
  for (const key of ['baseURL', 'freeBaseURL', 'proxyURL'] as const) {
    if (row[key] !== undefined) {
      if (typeof row[key] !== 'string' || row[key].length > 2048) throw new Error(`Invalid probe ${key}`)
      result[key] = row[key]
    }
  }
  if (row.includeFree !== undefined) {
    if (typeof row.includeFree !== 'boolean') throw new Error('Invalid probe includeFree')
    result.includeFree = row.includeFree
  }
  return result
}

function parseProbeEndpointResult(value: unknown): ProbeEndpointResult {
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

export function parseConnectionProbeResult(value: unknown): ConnectionProbeResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid connection probe result')
  const row = value as Record<string, unknown>
  return {
    go: parseProbeEndpointResult(row.go),
    ...(row.free === undefined ? {} : { free: parseProbeEndpointResult(row.free) }),
  }
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface TypertRemoteNamespaceMap {
    opencodeGoModels: {
      read(): Promise<RemoteResult<GoModelCatalog>>
      probe(input: ConnectionProbeInput): Promise<RemoteResult<ConnectionProbeResult>>
    }
  }
}

const codec = { mode: 'strict' as const, typeSymbol: 'dsh-opencode-go#GoModelCatalog',
  schema: { parse: parseGoModelCatalog }, create: () => ({ parse: parseGoModelCatalog }) }

const probeInputCodec = { mode: 'strict' as const, typeSymbol: 'dsh-opencode-go#ConnectionProbeInput',
  schema: { parse: parseConnectionProbeInput }, create: () => ({ parse: parseConnectionProbeInput }) }

const probeResultCodec = { mode: 'strict' as const, typeSymbol: 'dsh-opencode-go#ConnectionProbeResult',
  schema: { parse: parseConnectionProbeResult }, create: () => ({ parse: parseConnectionProbeResult }) }

export const modelsRemote: TypertRemoteContribution = {
  package: 'dsh-opencode-go',
  descriptors: [{ id: 'dsh-opencode-go#opencodeGoModels/read', service: 'opencodeGoModels',
    namespace: 'opencodeGoModels', method: 'read', invocation: { kind: 'direct' }, parameters: [], result: codec },
  { id: 'dsh-opencode-go#opencodeGoModels/probe', service: 'opencodeGoModels',
    namespace: 'opencodeGoModels', method: 'probe', invocation: { kind: 'direct' },
    parameters: [{ name: 'input', wire: 'input', source: 'json', codec: probeInputCodec }], result: probeResultCodec }],
}

export const USAGE_WINDOWS = ['rolling', 'weekly', 'monthly'] as const

export interface UsageWindow {
  status: 'ok' | 'rate-limited'
  percent: number
  resetsAt: string
}

export interface GoUsage {
  source?: string
  lastSwitch?: GoAccountSwitch
  rolling: UsageWindow
  weekly: UsageWindow
  monthly: UsageWindow
}

export function parseAccountSwitch(value: unknown): GoAccountSwitch {
  const notice = value as Partial<GoAccountSwitch> | null
  if (!notice || typeof notice.fromRef !== 'string' || typeof notice.toRef !== 'string'
    || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(notice.fromRef) || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(notice.toRef)
    || (notice.reason !== 'quota' && notice.reason !== 'rate-limit' && notice.reason !== 'credential')
    || typeof notice.at !== 'number' || !Number.isSafeInteger(notice.at) || notice.at < 0
    || notice.at > 8_640_000_000_000_000) throw new Error('Invalid account switch notice')
  return { fromRef: notice.fromRef, toRef: notice.toRef, reason: notice.reason, at: notice.at }
}

export function parseGoUsage(value: unknown): GoUsage {
  if (!value || typeof value !== 'object') throw new Error('Invalid OpenCode Go usage response')
  const source = value as Record<string, unknown>
  const result = {} as GoUsage
  if (source.source !== undefined) {
    if (typeof source.source !== 'string' || source.source.length === 0 || source.source.length > 128) {
      throw new Error('Invalid OpenCode Go usage source')
    }
    result.source = source.source
  }
  if (source.lastSwitch !== undefined) {
    result.lastSwitch = parseAccountSwitch(source.lastSwitch)
  }
  for (const key of USAGE_WINDOWS) {
    const row = source[key] as Partial<UsageWindow> | undefined
    if (!row || (row.status !== 'ok' && row.status !== 'rate-limited')
      || typeof row.percent !== 'number' || !Number.isFinite(row.percent) || row.percent < 0 || row.percent > 100
      || typeof row.resetsAt !== 'string' || !Number.isFinite(Date.parse(row.resetsAt))) {
      throw new Error('Invalid OpenCode Go usage response')
    }
    result[key] = { status: row.status, percent: row.percent, resetsAt: row.resetsAt }
  }
  return result
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    'opencode-go/usage-unavailable': {
      readonly retryable: boolean
      readonly retainPrevious: boolean
      readonly missingCredential?: true
      readonly source?: string
      readonly lastSwitch?: GoAccountSwitch
    }
  }
  interface TypertRemoteNamespaceMap {
    opencodeGoUsage: {
      read(): Promise<RemoteResult<GoUsage>>
      readAccount(ref: string): Promise<RemoteResult<GoUsage>>
    }
  }
}

const usageCodec = {
  mode: 'strict' as const, typeSymbol: 'dsh-opencode-go#GoUsage',
  schema: { parse: parseGoUsage }, create: () => ({ parse: parseGoUsage }),
}

const parseRef = (value: unknown): string => {
  if (typeof value !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) throw new Error('Invalid account reference')
  return value
}

const refCodec = { mode: 'strict' as const, typeSymbol: 'dsh-opencode-go#AccountRef',
  schema: { parse: parseRef }, create: () => ({ parse: parseRef }) }

export const usageRemote: TypertRemoteContribution = {
  package: 'dsh-opencode-go',
  descriptors: [{
    id: 'dsh-opencode-go#opencodeGoUsage/read',
    service: 'opencodeGoUsage', namespace: 'opencodeGoUsage', method: 'read',
    invocation: { kind: 'direct' }, parameters: [],
    result: usageCodec,
  }, {
    id: 'dsh-opencode-go#opencodeGoUsage/readAccount',
    service: 'opencodeGoUsage', namespace: 'opencodeGoUsage', method: 'readAccount',
    invocation: { kind: 'direct' }, parameters: [{ name: 'ref', wire: 'ref', source: 'json', codec: refCodec }],
    result: usageCodec,
  }],
}

export interface SessionUsageTotals {
  requests: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  reasoningTokens: number
  tokens: number
}

export interface SessionUsageModelRow extends SessionUsageTotals {
  provider: string
  model: string
  costMicroCents?: number
}

export interface SessionUsageTurnRow {
  turn: number
  requests: number
  tokens: number
}

export interface SessionUsageReport {
  sessionId: string
  generatedAt: number
  startedAt?: number
  requests: number
  turns: number
  totals: SessionUsageTotals
  byModel: SessionUsageModelRow[]
  byTurn: SessionUsageTurnRow[]
  costMicroCents?: number
  costComplete: boolean
}

function sessionUsageInteger(value: unknown, field: string, max = 8_640_000_000_000_000): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > max) {
    throw new Error('Invalid session usage ' + field)
  }
  return value
}

function sessionUsageText(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error('Invalid session usage ' + field)
  }
  return value
}

function parseSessionUsageTotals(value: unknown): SessionUsageTotals {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid session usage totals')
  const row = value as Record<string, unknown>
  return {
    requests: sessionUsageInteger(row.requests, 'requests'),
    inputTokens: sessionUsageInteger(row.inputTokens, 'inputTokens'),
    outputTokens: sessionUsageInteger(row.outputTokens, 'outputTokens'),
    cacheReadTokens: sessionUsageInteger(row.cacheReadTokens, 'cacheReadTokens'),
    cacheWriteTokens: sessionUsageInteger(row.cacheWriteTokens, 'cacheWriteTokens'),
    reasoningTokens: sessionUsageInteger(row.reasoningTokens, 'reasoningTokens'),
    tokens: sessionUsageInteger(row.tokens, 'tokens'),
  }
}

export function parseSessionUsageReport(value: unknown): SessionUsageReport {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid session usage report')
  const row = value as Record<string, unknown>
  if (!Array.isArray(row.byModel) || row.byModel.length > 64
    || !Array.isArray(row.byTurn) || row.byTurn.length > 100
    || typeof row.costComplete !== 'boolean') throw new Error('Invalid session usage report')
  const byModel = row.byModel.map(entry => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('Invalid session usage model')
    const model = entry as Record<string, unknown>
    const cost = model.costMicroCents === undefined ? undefined : sessionUsageInteger(model.costMicroCents, 'modelCost')
    return {
      provider: sessionUsageText(model.provider, 'provider', 128),
      model: sessionUsageText(model.model, 'model', 512),
      ...parseSessionUsageTotals(model),
      ...(cost === undefined ? {} : { costMicroCents: cost }),
    }
  })
  const byTurn = row.byTurn.map(entry => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('Invalid session usage turn')
    const turn = entry as Record<string, unknown>
    return {
      turn: sessionUsageInteger(turn.turn, 'turn', Number.MAX_SAFE_INTEGER),
      requests: sessionUsageInteger(turn.requests, 'turnRequests'),
      tokens: sessionUsageInteger(turn.tokens, 'turnTokens'),
    }
  })
  const cost = row.costMicroCents === undefined ? undefined : sessionUsageInteger(row.costMicroCents, 'cost')
  const startedAt = row.startedAt === undefined ? undefined : sessionUsageInteger(row.startedAt, 'startedAt')
  if (startedAt !== undefined && startedAt > 8_640_000_000_000_000) throw new Error('Invalid session usage startedAt')
  return {
    sessionId: sessionUsageText(row.sessionId, 'sessionId', 512),
    generatedAt: sessionUsageInteger(row.generatedAt, 'generatedAt'),
    ...(startedAt === undefined ? {} : { startedAt }),
    requests: sessionUsageInteger(row.requests, 'requests'),
    turns: sessionUsageInteger(row.turns, 'turns', Number.MAX_SAFE_INTEGER),
    totals: parseSessionUsageTotals(row.totals),
    byModel,
    byTurn,
    ...(cost === undefined ? {} : { costMicroCents: cost }),
    costComplete: row.costComplete,
  }
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface TypertRemoteNamespaceMap {
    opencodeGoSessionUsage: {
      read(sessionId: string): Promise<RemoteResult<SessionUsageReport>>
    }
  }
}

const sessionUsageReportCodec = {
  mode: 'strict' as const,
  typeSymbol: 'dsh-opencode-go#SessionUsageReport',
  schema: { parse: parseSessionUsageReport },
  create: () => ({ parse: parseSessionUsageReport }),
}

const parseSessionUsageId = (value: unknown): string => sessionUsageText(value, 'sessionId', 512)

const sessionUsageIdCodec = {
  mode: 'strict' as const,
  typeSymbol: 'dsh-opencode-go#SessionUsageId',
  schema: { parse: parseSessionUsageId },
  create: () => ({ parse: parseSessionUsageId }),
}

export const sessionUsageRemote: TypertRemoteContribution = {
  package: 'dsh-opencode-go',
  descriptors: [{
    id: 'dsh-opencode-go#opencodeGoSessionUsage/read',
    service: 'opencodeGoSessionUsage',
    namespace: 'opencodeGoSessionUsage',
    method: 'read',
    invocation: { kind: 'direct' },
    parameters: [{ name: 'sessionId', wire: 'sessionId', source: 'json', codec: sessionUsageIdCodec }],
    result: sessionUsageReportCodec,
  }],
}

export type AccountCommand =
  | { kind: 'add'; id: string; name: string; key: string; plan?: GoPlan }
  | { kind: 'remove'; ref: string }
  | { kind: 'select'; ref: string }
  | { kind: 'rename'; ref: string; name: string }
  | { kind: 'replace-key'; ref: string; key: string }
  | { kind: 'move'; ref: string; toIndex: number }
  | { kind: 'auto-switch'; value: boolean }
  | { kind: 'set-auto-assign-subagents'; value: boolean }
  | { kind: 'set-exclude-default-from-subagent-pool'; value: boolean }
  | { kind: 'set-subagent-pool-participation'; ref: string; value: boolean }
  | { kind: 'set-plan'; ref: string; plan: GoPlan }

export function parseAccountCommand(value: unknown): AccountCommand {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid account command')
  const row = value as Record<string, unknown>
  const fields: Record<string, string[]> = {
    add: ['kind', 'id', 'name', 'key'], remove: ['kind', 'ref'], select: ['kind', 'ref'],
    rename: ['kind', 'ref', 'name'], 'replace-key': ['kind', 'ref', 'key'],
    move: ['kind', 'ref', 'toIndex'], 'auto-switch': ['kind', 'value'],
    'set-auto-assign-subagents': ['kind', 'value'],
    'set-exclude-default-from-subagent-pool': ['kind', 'value'],
    'set-subagent-pool-participation': ['kind', 'ref', 'value'],
    'set-plan': ['kind', 'ref', 'plan'],
  }
  const optionalFields: Partial<Record<string, string[]>> = {
    add: ['plan'],
  }
  if (typeof row.kind !== 'string' || !Object.hasOwn(fields, row.kind)
    || Object.keys(row).some(key => !fields[row.kind as string]!.includes(key) && !(optionalFields[row.kind as string]?.includes(key) ?? false))
    || fields[row.kind]!.some(key => !Object.hasOwn(row, key))) throw new Error('Invalid account command')
  if ('ref' in row && (typeof row.ref !== 'string' || !ACCOUNT_REF_PATTERN.test(row.ref))) throw new Error('Invalid account reference')
  if ('name' in row && (typeof row.name !== 'string' || !row.name.trim() || row.name.trim().length > 80)) throw new Error('Invalid account name')
  if ('key' in row && (typeof row.key !== 'string' || !row.key.trim())) throw new Error('Missing account credential')
  if (row.kind === 'add' && (typeof row.id !== 'string' || !/^[a-f0-9]{32}$/.test(row.id))) throw new Error('Invalid account operation ID')
  if (row.kind === 'add' && row.plan !== undefined && !isGoPlan(row.plan)) throw new Error('Invalid account plan')
  if (row.kind === 'move' && (!Number.isInteger(row.toIndex) || (row.toIndex as number) < 0)) throw new Error('Invalid account position')
  if (fields[row.kind]!.includes('value') && typeof row.value !== 'boolean') throw new Error('Invalid account switch')
  if (row.kind === 'set-plan' && !isGoPlan(row.plan)) throw new Error('Invalid account plan')
  return { ...row } as AccountCommand
}

function parseResult(value: unknown): SettingsWriteResult {
  if (value !== 'applied' && value !== 'rejected' && value !== 'unknown') throw new Error('Invalid account command result')
  return value
}

export interface SubagentPoolStatus {
  accounts: { ref: string; state: 'configured' | 'unavailable' | 'unknown'; duplicateOf?: string }[]
  eligibleRefs: string[]
  configuredCount: number
  ready: boolean
  coolingRefs?: string[]
}

function parseSubagentPoolStatus(value: unknown): SubagentPoolStatus {
  if (!value || typeof value !== 'object') throw new Error('Invalid subagent pool status')
  const { accounts, eligibleRefs, configuredCount, ready, coolingRefs } = value as Record<string, unknown>
  if (!Array.isArray(accounts) || accounts.length > MAX_ACCOUNTS || !Array.isArray(eligibleRefs) || eligibleRefs.length > MAX_ACCOUNTS
    || typeof configuredCount !== 'number' || !Number.isInteger(configuredCount) || configuredCount < 0 || configuredCount > accounts.length
    || typeof ready !== 'boolean' || coolingRefs !== undefined && (!Array.isArray(coolingRefs) || coolingRefs.length > eligibleRefs.length)) {
    throw new Error('Invalid subagent pool status')
  }
  const eligible = eligibleRefs.map(parseRef)
  const cooling = coolingRefs?.map(parseRef)
  if (cooling?.some(ref => !eligible.includes(ref)) || cooling && new Set(cooling).size !== cooling.length) throw new Error('Invalid subagent pool cooldown')
  return {
    accounts: accounts.map((row: unknown) => {
      if (!row || typeof row !== 'object') throw new Error('Invalid subagent pool account')
      const { ref, state, duplicateOf } = row as Record<string, unknown>
      if (state !== 'configured' && state !== 'unavailable' && state !== 'unknown') throw new Error('Invalid credential state')
      return { ref: parseRef(ref), state, ...(duplicateOf === undefined ? {} : { duplicateOf: parseRef(duplicateOf) }) }
    }),
    eligibleRefs: eligible, configuredCount, ready,
    ...(cooling === undefined ? {} : { coolingRefs: cooling }),
  }
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface TypertRemoteNamespaceMap {
    opencodeGoAccounts: {
      execute(command: AccountCommand): Promise<RemoteResult<SettingsWriteResult>>
      readSubagentPool(): Promise<RemoteResult<SubagentPoolStatus>>
      readSession(sessionId: string): Promise<RemoteResult<GoSessionAccount>>
      selectSession(sessionId: string, ref: string): Promise<RemoteResult<GoSessionAccount>>
    }
  }
}

export interface GoSessionAccount {
  ref: string
  notice?: GoAccountSwitch
}

function parseSessionId(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 512) throw new Error('Invalid session ID')
  return value
}

function parseSessionAccount(value: unknown): GoSessionAccount {
  if (value === null || typeof value !== 'object') throw new Error('Invalid session account')
  const { ref, notice } = value as Record<string, unknown>
  return { ref: parseRef(ref), ...(notice === undefined ? {} : { notice: parseAccountSwitch(notice) }) }
}

const sessionIdCodec = { mode: 'strict' as const, typeSymbol: 'dsh-opencode-go#SessionId',
  schema: { parse: parseSessionId }, create: () => ({ parse: parseSessionId }) }

const sessionAccountCodec = { mode: 'strict' as const, typeSymbol: 'dsh-opencode-go#SessionAccount',
  schema: { parse: parseSessionAccount }, create: () => ({ parse: parseSessionAccount }) }

const sessionParameter = { name: 'sessionId', wire: 'sessionId', source: 'json' as const, codec: sessionIdCodec }

const commandCodec = { mode: 'strict' as const, typeSymbol: 'dsh-opencode-go#AccountCommand',
  schema: { parse: parseAccountCommand }, create: () => ({ parse: parseAccountCommand }) }

const resultCodec = { mode: 'strict' as const, typeSymbol: 'dsh-opencode-go#AccountCommandResult',
  schema: { parse: parseResult }, create: () => ({ parse: parseResult }) }
const subagentPoolCodec = { mode: 'strict' as const, typeSymbol: 'dsh-opencode-go#SubagentPoolStatus',
  schema: { parse: parseSubagentPoolStatus }, create: () => ({ parse: parseSubagentPoolStatus }) }

export const accountsRemote: TypertRemoteContribution = {
  package: 'dsh-opencode-go', descriptors: [{ id: 'dsh-opencode-go#opencodeGoAccounts/execute',
    service: 'opencodeGoAccounts', namespace: 'opencodeGoAccounts', method: 'execute', invocation: { kind: 'direct' },
    parameters: [{ name: 'command', wire: 'command', source: 'json', codec: commandCodec }], result: resultCodec }, {
    id: 'dsh-opencode-go#opencodeGoAccounts/readSubagentPool',
    service: 'opencodeGoAccounts', namespace: 'opencodeGoAccounts', method: 'readSubagentPool', invocation: { kind: 'direct' },
    parameters: [], result: subagentPoolCodec,
  }, {
    id: 'dsh-opencode-go#opencodeGoAccounts/readSession',
    service: 'opencodeGoAccounts', namespace: 'opencodeGoAccounts', method: 'readSession', invocation: { kind: 'direct' },
    parameters: [sessionParameter], result: sessionAccountCodec,
  }, {
    id: 'dsh-opencode-go#opencodeGoAccounts/selectSession',
    service: 'opencodeGoAccounts', namespace: 'opencodeGoAccounts', method: 'selectSession', invocation: { kind: 'direct' },
    parameters: [sessionParameter, { name: 'ref', wire: 'ref', source: 'json', codec: refCodec }], result: sessionAccountCodec,
  }],
}

export type SettingsWriteResult = 'applied' | 'rejected' | 'unknown'

export type AnalyticsRange = 'today' | '7d' | '30d' | '90d'

export interface AnalyticsQuery {
  accountRef: string
  range: AnalyticsRange
  refresh?: boolean
}

export interface AnalyticsTotals {
  requests: string
  inputTokens: string
  outputTokens: string
  cacheReadTokens: string
  cacheWrite5mTokens: string
  cacheWrite1hTokens: string
  cacheWriteTokens: string
  tokens: string
  costMicroCents: string
}

export interface AnalyticsModelRow extends AnalyticsTotals { provider: string; model: string }

export interface AnalyticsDayRow extends AnalyticsTotals { day: string }

export interface AnalyticsReport {
  accountRef: string
  source: string
  generatedAt: number
  period: AnalyticsRange
  range: { from: number; to: number }
  timeZone: 'UTC'
  totals: AnalyticsTotals
  byModel: AnalyticsModelRow[]
  byDay: AnalyticsDayRow[]
}

export interface AnalyticsExport { filename: string; csv: string }

export type AnalyticsFailureReason = 'invalid-query' | 'unknown-account' | 'missing-credential'
  | 'credential-unavailable' | 'unsupported-gateway' | 'invalid-proxy' | 'permission-denied'
  | 'upstream' | 'network' | 'timeout' | 'invalid-response'

const ANALYTICS_RANGES: readonly AnalyticsRange[] = ['today', '7d', '30d', '90d']

const ANALYTICS_TOTAL_FIELDS = ['requests', 'inputTokens', 'outputTokens', 'cacheReadTokens',
  'cacheWrite5mTokens', 'cacheWrite1hTokens', 'cacheWriteTokens', 'tokens', 'costMicroCents'] as const

function object(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid analytics ' + field)
  return value as Record<string, unknown>
}

function integer(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > 8_640_000_000_000_000) {
    throw new Error('Invalid analytics ' + field)
  }
  return value
}

function text(value: unknown, field: string, max = 128): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error('Invalid analytics ' + field)
  }
  return value
}

export function parseAnalyticsQuery(value: unknown): AnalyticsQuery {
  const row = object(value, 'query')
  const accountRef = parseRef(row.accountRef)
  if (!ANALYTICS_RANGES.includes(row.range as AnalyticsRange)) throw new Error('Invalid analytics range')
  if (row.refresh !== undefined && typeof row.refresh !== 'boolean') throw new Error('Invalid analytics refresh')
  return { accountRef, range: row.range as AnalyticsRange, ...(row.refresh === undefined ? {} : { refresh: row.refresh }) }
}

function analyticsTotals(value: unknown): AnalyticsTotals {
  const row = object(value, 'totals')
  const totals = {} as AnalyticsTotals
  for (const field of ANALYTICS_TOTAL_FIELDS) {
    if (typeof row[field] !== 'string' || !/^(?:0|[1-9]\d*)$/.test(row[field] as string)) {
      throw new Error('Invalid analytics ' + field)
    }
    totals[field] = row[field] as string
  }
  return totals
}

export function parseAnalyticsReport(value: unknown): AnalyticsReport {
  const row = object(value, 'report')
  const range = object(row.range, 'range')
  const from = integer(range.from, 'range.from'), to = integer(range.to, 'range.to')
  if (from > to || row.timeZone !== 'UTC' || !ANALYTICS_RANGES.includes(row.period as AnalyticsRange)
    || !Array.isArray(row.byModel) || !Array.isArray(row.byDay)) {
    throw new Error('Invalid analytics report')
  }
  return {
    accountRef: parseRef(row.accountRef), source: text(row.source, 'source'),
    generatedAt: integer(row.generatedAt, 'generatedAt'), period: row.period as AnalyticsRange,
    range: { from, to }, timeZone: 'UTC', totals: analyticsTotals(row.totals),
    byModel: row.byModel.map(value => {
      const model = object(value, 'model')
      return { provider: text(model.provider, 'provider', 1024), model: text(model.model, 'model', 1024), ...analyticsTotals(model) }
    }),
    byDay: row.byDay.map(value => {
      const day = object(value, 'day')
      if (!validReleaseDate(day.day)) throw new Error('Invalid analytics day')
      return { day: day.day, ...analyticsTotals(day) }
    }),
  }
}

export function parseAnalyticsExport(value: unknown): AnalyticsExport {
  const row = object(value, 'export')
  const filename = text(row.filename, 'filename', 256)
  if (!/^[A-Za-z0-9_.-]+\.csv$/.test(filename) || typeof row.csv !== 'string') throw new Error('Invalid analytics export')
  return { filename, csv: row.csv }
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    'opencode-go/analytics-unavailable': {
      readonly reason: AnalyticsFailureReason
      readonly retryable: boolean
      readonly retainPrevious?: boolean
      readonly source?: string
    }
  }
  interface TypertRemoteNamespaceMap {
    opencodeGoAnalytics: {
      read(query: AnalyticsQuery, signal?: AbortSignal): Promise<RemoteResult<AnalyticsReport>>
      exportCsv(query: AnalyticsQuery, signal?: AbortSignal): Promise<RemoteResult<AnalyticsExport>>
    }
  }
}

const queryCodec = {
  mode: 'strict' as const,
  typeSymbol: 'dsh-opencode-go#AnalyticsQuery',
  schema: { parse: parseAnalyticsQuery },
  create: () => ({ parse: parseAnalyticsQuery }),
}

const reportCodec = {
  mode: 'strict' as const,
  typeSymbol: 'dsh-opencode-go#AnalyticsReport',
  schema: { parse: parseAnalyticsReport },
  create: () => ({ parse: parseAnalyticsReport }),
}

const exportCodec = {
  mode: 'strict' as const,
  typeSymbol: 'dsh-opencode-go#AnalyticsExport',
  schema: { parse: parseAnalyticsExport },
  create: () => ({ parse: parseAnalyticsExport }),
}

export const analyticsRemote: TypertRemoteContribution = {
  package: 'dsh-opencode-go',
  descriptors: [{
    id: 'dsh-opencode-go#opencodeGoAnalytics/read',
    service: 'opencodeGoAnalytics',
    namespace: 'opencodeGoAnalytics',
    method: 'read',
    invocation: { kind: 'direct' },
    parameters: [{ name: 'query', wire: 'query', source: 'json', codec: queryCodec }],
    cancellation: { parameter: 'signal' },
    result: reportCodec,
  }, {
    id: 'dsh-opencode-go#opencodeGoAnalytics/exportCsv',
    service: 'opencodeGoAnalytics', namespace: 'opencodeGoAnalytics', method: 'exportCsv',
    invocation: { kind: 'direct' },
    parameters: [{ name: 'query', wire: 'query', source: 'json', codec: queryCodec }],
    cancellation: { parameter: 'signal' }, result: exportCodec,
  }],
}

export const goRemote: TypertRemoteContribution = {
  package: 'dsh-opencode-go',
  descriptors: [...usageRemote.descriptors, ...modelsRemote.descriptors, ...accountsRemote.descriptors,
    ...analyticsRemote.descriptors, ...sessionUsageRemote.descriptors],
}

export const DEFAULT_MAX_REQUEST_IMAGE_BYTES = 20 * 1024 * 1024

export const DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET = 2048 * 2048

export const DEFAULT_REQUEST_IMAGE_MAX_BYTES = 1024 * 1024
