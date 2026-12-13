import {
  type OpencodeGoConfig,
  type OpencodeGoModelLimits,
  DEFAULT_REQUEST_PREPARATION_TIMEOUT_MS,
  DEFAULT_REQUEST_TIMEOUT_MS,
  isModelEnabled,
  accountsOf,
  accountRefOf,
  assertProxyURL,
  type GoAccountSwitch,
  type ModelSource,
  modelSettingsKey,
  defaultGoRetryPolicy,
} from '../../shared/contracts.ts'
import { nextCatalogMultiplierTransitionMs, type PriceMultiplier } from '../../shared/pricing.ts'
import { resolveActiveGoPlan, resolveModelCatalogBadge, type CatalogBadge } from '../../shared/model-badge.ts'
import { contextBudget } from './replay.ts'
import { ambiguousDelivery, Inference, type SocketSettings } from './inference.ts'
import {
  LlmError,
  attributionHeaders,
  contentHasImage,
  resolveRetryPolicy,
  type ResolvedRetryPolicy,
  type GenerateOptions,
  type ImageAttachmentAccess,
  type StreamChunk,
  LlmAdapter,
  ReasoningEffortId,
  type LlmModelInfo,
  type LlmResolvedModelInfo,
} from '@deepseek-ai/dsh-llm'
import type { AttachmentStore, ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import { deadline, idleWatchdog, timeoutOf } from '@deepseek-ai/dsh-timeout'
import type { Api, Model } from '../../shared/sdk-types.ts'
import {
  toContext,
  toStreamChunks,
  requestImageTargetFor,
  type CompatibleImageRequestTarget,
  type ImageRequestContext,
} from './conversion.ts'
import { GatewayDiagnostics, waitWithSignal, ProxyTransport } from '../transport.ts'
import {
  reasoningChoices,
  reasoningIntent,
  THINKING_BUDGET_OUTPUT_RESERVE,
  PROVIDER_ID,
  DISPLAY_NAME,
  OpencodeGoCatalog,
  type CatalogSnapshot,
  catalogGoModel,
  GoCatalogManager,
} from './catalog.ts'
import { createHash, randomUUID } from 'node:crypto'
import {
  accountFallback,
  DEFAULT_RATE_LIMIT_KEY_TTL_MS,
  gatewayKeyRejectionTtlMs,
  type GoSessionRoute,
} from '../accounts/index.ts'
import { accountGateway, credentialFingerprint, GoAccountHealth, type GoCooldown } from '../accounts/health.ts'

const DEFAULT_MAX_TOKENS = 65_536
const DEFAULT_SESSION_TITLE_MAX_TOKENS = 1024
const OPENAI_RESPONSES_MIN_OUTPUT_TOKENS = 16

const BADGE_CLOCK_MAX_DELAY_MS = 2_147_483_647

function observe(observer: (() => void) | undefined): void {
  if (observer === undefined) return
  try { observer() } catch {}
}


export function requestMaxTokens(
  model: { id: string; maxTokens: number; source?: ModelSource },
  limits: OpencodeGoModelLimits,
  requested?: number,
): number | undefined {
  const configured = limits[modelSettingsKey(model)]?.maxTokens ?? undefined
  const allowance = configured === undefined ? requested : Math.min(requested ?? configured, configured)
  return allowance ?? (model.maxTokens > DEFAULT_MAX_TOKENS ? DEFAULT_MAX_TOKENS : undefined)
}

export interface OpencodeGoImageAccess {
  resolveAttachments: () => AttachmentStore | undefined
  resolveImageAccess: (attachments: AttachmentStore, ref: ImageAttachmentRef) => ImageAttachmentAccess | undefined
}

export interface OpencodeGoRequestExecutorOptions {
  sockets?: SocketSettings
  resolveApiKey: (config: OpencodeGoConfig, signal?: AbortSignal) => Promise<string | undefined>
  imageAccess?: OpencodeGoImageAccess
  onReplayDegrade?: (reason: string) => void
  onModelWarning?: (detail: { model: string; reason: string }) => void
}

export interface OpencodeGoRequestSnapshot {
  config: OpencodeGoConfig
  model: Model<Api>
  credentialVersion?: number
  sessionId: string
  apiKey?: string
  checkApiKey?: (key: string) => void
  beforeSend?: () => void
}

type AccountSkip = { cooldown: GoCooldown } | 'missing' | 'ineligible' | 'duplicate'
class GoAttemptSkipped extends Error {
  constructor(readonly reason: AccountSkip) { super('OpenCode Go account became unavailable during preparation') }
}

function hasGoOutput(chunk: Exclude<StreamChunk, { type: 'usage' | 'finish' }>): boolean {
  switch (chunk.type) {
    case 'block-start': return false
    case 'text-delta':
    case 'reasoning-delta': return chunk.text.length > 0
    case 'tool-call-delta': return chunk.name !== undefined || chunk.argumentsDelta.length > 0
    case 'block-end': return chunk.block.type !== 'text' && chunk.block.type !== 'reasoning' || Boolean(chunk.block.text)
  }
}

function cooldownFailure(cooldown: GoCooldown): LlmError {
  const code = cooldown.reason === 'rate-limit' ? 'RATE_LIMIT' : cooldown.reason === 'quota' ? 'QUOTA' : 'INVALID_CREDENTIAL'
  const message = cooldown.reason === 'rate-limit' ? 'OpenCode Go account was rate limited and is cooling down'
    : cooldown.reason === 'quota' ? 'OpenCode Go account quota is exhausted and cooling down'
      : 'OpenCode Go credential was rejected and is cooling down'
  return new LlmError(message, code, cooldown.reason === 'rate-limit'
    ? { providerRetryAfterMs: Math.max(1, cooldown.until - Date.now()) } : undefined)
}

function failureRank(code: string | undefined): number {
  switch (code) {
    case 'RATE_LIMIT': return 4
    case 'QUOTA': return 3
    case 'AUTH':
    case 'INVALID_CREDENTIAL': return 2
    case 'MISSING_CREDENTIAL': return 1
    default: return 0
  }
}

function cooldownRank(cooldown: GoCooldown): number {
  return failureRank(cooldown.reason === 'rate-limit' ? 'RATE_LIMIT'
    : cooldown.reason === 'quota' ? 'QUOTA' : 'INVALID_CREDENTIAL')
}

function assertGoNetwork(snapshot: OpencodeGoConfig, current: OpencodeGoConfig): void {
  if (snapshot.transport !== current.transport || accountGateway(snapshot) !== accountGateway(current) || assertProxyURL(snapshot.proxyURL) !== assertProxyURL(current.proxyURL)) {
    throw new LlmError('OpenCode Go endpoint or proxy changed; prepare the model call again', 'INVALID_PREPARED_CALL')
  }
  if (!current.enabled) throw new LlmError('OpenCode Go is disabled', 'NO_ADAPTER')
}

function resolveReasoningLevel(
  model: Model<Api>,
  effort: GenerateOptions['reasoningEffort'],
  onWarning?: (reason: string) => void,
  useLowest = false,
): string | undefined {
  if (effort === undefined && !useLowest) return undefined
  const supported = reasoningChoices(model, onWarning)
  if (effort === undefined) return supported[0]?.id
  if (supported.some(choice => choice.id === effort)) return effort
  throw new LlmError(
    `opencode-go model "${model.id}" does not support reasoning effort "${effort}"`,
    'UNSUPPORTED_REASONING_EFFORT',
  )
}

export class OpencodeGoRequestExecutor {
  readonly inference: Inference

  constructor(
    private readonly options: OpencodeGoRequestExecutorOptions,
    private readonly transport: ProxyTransport,
  ) {
    this.inference = new Inference(transport, options.sockets)
  }

  async dispose(): Promise<void> { await this.inference.dispose() }

  async *stream(options: GenerateOptions, snapshot: OpencodeGoRequestSnapshot): AsyncIterable<StreamChunk> {
    if (options.stop !== undefined) {
      throw new LlmError('llm-opencode-go does not support GenerateOptions.stop', 'UNSUPPORTED_OPTION')
    }
    const { config, model, sessionId } = snapshot
    const sessionTitle = options.purpose === 'session-title'
    const onWarning = (reason: string): void => observe(() => this.options.onModelWarning?.({ model: model.id, reason }))
    const reasoning = resolveReasoningLevel(model, options.reasoningEffort, onWarning, sessionTitle)
    const intent = reasoningIntent(model, reasoning, onWarning)
    let requested = options.maxTokens
    if (sessionTitle) {
      requested ??= intent.kind === 'budget'
        ? Math.max(DEFAULT_SESSION_TITLE_MAX_TOKENS, intent.tokens + THINKING_BUDGET_OUTPUT_RESERVE)
        : DEFAULT_SESSION_TITLE_MAX_TOKENS
      requested = Math.min(requested, model.maxTokens)
    }
    const maxTokens = requestMaxTokens(model, config.modelLimits, requested)
    // The Responses SDK rounds up to its protocol minimum.
    if (sessionTitle && model.api === 'openai-responses' && maxTokens !== undefined && maxTokens < OPENAI_RESPONSES_MIN_OUTPUT_TOKENS) {
      throw new LlmError(`OpenAI Responses needs a title output budget of at least ${OPENAI_RESPONSES_MIN_OUTPUT_TOKENS} tokens`, 'INVALID_REQUEST')
    }

    const consumer = new AbortController()
    const upstream = options.signal === undefined
      ? consumer.signal
      : AbortSignal.any([options.signal, consumer.signal])
    using watchdog = idleWatchdog(upstream, config.streamIdleTimeoutMs, 'LLM_STREAM_IDLE_TIMEOUT')
    using preparation = deadline(watchdog.signal, config.requestPreparationTimeoutMs ?? DEFAULT_REQUEST_PREPARATION_TIMEOUT_MS, 'LLM_PREPARATION_TIMEOUT')
    const delivery = { pending: false }
    let sendRejection: { error: unknown } | undefined

    try {
      const apiKey = snapshot.apiKey ?? await waitWithSignal(
        () => this.options.resolveApiKey(config, preparation.signal), preparation.signal,
      )
      if (!apiKey) throw new LlmError('llm-opencode-go: no credential resolved for the route', 'MISSING_CREDENTIAL')
      snapshot.checkApiKey?.(apiKey)
      const containsImage = options.messages.some(message => contentHasImage(message.content))
      if (containsImage && !model.input.includes('image')) {
        throw new LlmError(`opencode-go model "${model.id}" does not support image input`, 'UNSUPPORTED_CONTENT')
      }
      let imageRequest: ImageRequestContext | undefined
      if (containsImage) {
        const access = this.options.imageAccess
        const store = access?.resolveAttachments()
        if (access === undefined || store === undefined) {
          throw new LlmError('llm-opencode-go image input requires the durable attachment service', 'UNSUPPORTED_CONTENT')
        }
        imageRequest = {
          attachments: store,
          resolveImageAccess: ref => access.resolveImageAccess(store, ref),
          maxImages: config.maxImages ?? undefined,
          maxRequestImageBytes: config.maxRequestImageBytes,
          requestImagePolicy: {
            maxPixels: config.requestImagePixelBudget,
            maxBytes: config.requestImageMaxBytes,
          },
        }
      }
      const onReplayDegrade = this.options.onReplayDegrade === undefined ? undefined
        : (reason: string): void => { observe(() => this.options.onReplayDegrade?.(reason)) }
      const context = await waitWithSignal(() => toContext({ ...options, signal: preparation.signal },
        model.api, imageRequest, onReplayDegrade), preparation.signal)
      preparation[Symbol.dispose]()
      watchdog.signal.throwIfAborted()
      const budget = contextBudget(options)
      const diagnostics = new GatewayDiagnostics({
        provider: String(options.provider), model: model.id, apiKey, proxyURL: config.proxyURL,
        fetch: this.transport.forProxy(config.proxyURL),
        contextWindow: model.contextWindow, maxTokens: maxTokens ?? model.maxTokens,
        estimatedContextTokens: budget.tokens,
      })
      const diagnosticsFetch = diagnostics.fetch
      let httpStatus: number | undefined
      const beforeSend = (): void => {
        if (snapshot.beforeSend) {
          try { snapshot.beforeSend() } catch (error) {
            sendRejection = { error }
            throw error
          }
        }
      }
      const observedFetch: typeof globalThis.fetch = async (input, init) => {
        beforeSend()
        const response = await diagnosticsFetch(input, init)
        if (!response.ok) httpStatus = response.status
        return response
      }
      const failureFacts = (): { status?: number; providerRetryAfterMs?: number } => {
        const retryAt = diagnostics.retryDeadline()
        const retryAfterMs = retryAt === undefined ? undefined : retryAt - Date.now()
        return {
          ...httpStatus === undefined ? {} : { status: httpStatus },
          ...retryAfterMs === undefined || !Number.isFinite(retryAfterMs) || retryAfterMs <= 0
            ? {} : { providerRetryAfterMs: retryAfterMs },
        }
      }
      const events = this.inference.stream({
        ...snapshot,
        model: sessionTitle && maxTokens !== undefined ? { ...model, maxTokens } : model,
        apiKey, context, delivery, intent, signal: watchdog.signal, beforeSend,
        maxTokens: maxTokens ?? model.maxTokens, contextTokens: budget.tokens,
        sessionId, stableSession: Boolean(options.sessionId?.trim() && !options.purpose),
        headers: { ...attributionHeaders(), 'x-opencode-session': sessionId },
        temperature: options.temperature, fetch: observedFetch,
      })
      const iterator = toStreamChunks(events, model.api, model.id, options.provider, watchdog.signal,
        model.contextWindow, maxTokens, budget.key)[Symbol.asyncIterator]()
      let exhausted = false
      try {
        while (true) {
          const result = await waitWithSignal(() => watchdog.next(iterator), watchdog.signal)
          if (sendRejection) throw sendRejection.error
          if (timeoutOf(watchdog.signal, 'LLM_REQUEST_TIMEOUT')) throw new LlmError('opencode-go whole request timeout', 'TIMEOUT')
          if (timeoutOf(watchdog.signal, 'LLM_STREAM_IDLE_TIMEOUT') !== undefined) {
            throw new LlmError('opencode-go stream idle timeout', 'TIMEOUT')
          }
          if (result.done) {
            exhausted = true
            return
          }
          const chunk = result.value
          if (chunk.type === 'finish' && chunk.reason.kind === 'error') {
            const failure = chunk.reason.failure
            const message = await waitWithSignal(() => diagnostics.failureMessage(failure.message), watchdog.signal)
            const code = await waitWithSignal(() => diagnostics.failureCode(failure.code), watchdog.signal)
            const finished: StreamChunk = { ...chunk, reason: options.signal?.aborted
              ? { kind: 'aborted', failure: { code: 'ABORTED', message: 'opencode-go request aborted by caller' } }
              : { ...chunk.reason, failure: { ...chunk.reason.failure, message, code, ...failureFacts() } } }
            yield finished
          } else {
            yield chunk
          }
        }
      } finally {
        if (!exhausted) {
          consumer.abort('opencode-go stream consumer stopped')
          try {
            void iterator.return(undefined).catch(() => {})
          } catch (_abortedSdkTeardown) {}
        }
      }
    } catch (error: unknown) {
      // TIMEOUT is retryable in DSH. A sent WebSocket turn may still be executing.
      if (delivery.pending && (timeoutOf(watchdog.signal, 'LLM_STREAM_IDLE_TIMEOUT')
        || timeoutOf(watchdog.signal, 'LLM_REQUEST_TIMEOUT'))) throw ambiguousDelivery()
      if (timeoutOf(preparation.signal, 'LLM_PREPARATION_TIMEOUT')) {
        throw new LlmError('opencode-go credential/image preparation timeout', 'TIMEOUT', { cause: error })
      }
      if (timeoutOf(watchdog.signal, 'LLM_REQUEST_TIMEOUT')) {
        throw new LlmError('opencode-go whole request timeout', 'TIMEOUT', { cause: error })
      }
      if (timeoutOf(watchdog.signal, 'LLM_STREAM_IDLE_TIMEOUT') !== undefined) {
        throw new LlmError('opencode-go stream idle timeout', 'TIMEOUT', { cause: error })
      }
      if (options.signal?.aborted) {
        throw new LlmError('opencode-go request aborted by caller', 'ABORTED', { cause: error })
      }
      throw sendRejection ? sendRejection.error : error
    }
  }
}

function withModelLimit(model: Model<Api>, limits: OpencodeGoModelLimits): Model<Api> {
  const limit = limits[modelSettingsKey(model)]
  if (limit == null) return model
  return {
    ...model,
    contextWindow: limit.contextWindow ?? model.contextWindow,
    maxTokens: limit.maxTokens ?? model.maxTokens,
    reasoningBudgetPresets: limit.thinkingBudgets ?? undefined,
  }
}

export interface GoAccountSettlement {
  seq: number
  generation: number
  sessionId?: string
  sessionRevision?: number
  credentialVersion?: number
  config: OpencodeGoConfig
  ref: string
  notice?: GoAccountSwitch
}

export interface OpencodeGoAdapterOptions extends OpencodeGoRequestExecutorOptions {
  transport?: ProxyTransport
  catalog?: (config: OpencodeGoConfig) => OpencodeGoCatalog
  config: () => OpencodeGoConfig
  onFallback?: (detail: { url: string; error: unknown; kept: number }) => void
  onOmitted?: (ids: readonly string[]) => void
  onCatalogWarning?: (warning: string) => void
  onCatalogRefresh?: () => void
  onBadgeStale?: () => void
  accountGeneration?: () => number
  goAccountHealth?: GoAccountHealth
  sessionAccount?: (sessionId: string, config: OpencodeGoConfig, options: GenerateOptions) => GoSessionRoute
  isSessionCurrent?: (sessionId: string, revision: number) => boolean
  canSettleSession?: (sessionId: string, options: GenerateOptions) => boolean
  nextCallSequence?: () => number
  onAccountSettled?: (event: GoAccountSettlement) => void
  onAccountSwitch?: (notice: GoAccountSwitch | undefined, config: OpencodeGoConfig, seq: number) => void
}

interface OpencodeGoModelSnapshot {
  config: OpencodeGoConfig
  catalog: CatalogSnapshot
  model: Model<Api>
}

interface OpencodeGoCallSnapshot extends OpencodeGoModelSnapshot {
  generation: number
}

interface OpencodeGoDispatchSnapshot extends OpencodeGoCallSnapshot {
  sessionId: string
  routeSessionId?: string
  sessionAccount?: GoSessionRoute
}

const SESSION_HEADER_PREFIX = 'dsh-go-session-v1-'

function opencodeSessionValue(sessionId: string | undefined): string {
  if (sessionId === undefined || sessionId.length === 0) return randomUUID()
  if (!/[^\x21-\x7e]/.test(sessionId) && !sessionId.startsWith(SESSION_HEADER_PREFIX)) return sessionId
  return SESSION_HEADER_PREFIX + createHash('sha256').update(sessionId, 'utf16le').digest('base64url')
}

export class OpencodeGoAdapter extends LlmAdapter {
  private readonly resolveCatalog: (config: OpencodeGoConfig) => OpencodeGoCatalog
  private readonly transport: ProxyTransport
  private readonly ownsTransport: boolean
  private readonly requestExecutor: OpencodeGoRequestExecutor

  private readonly accountHealth: GoAccountHealth

  private callSeq = 0

  private badgeClock: ReturnType<typeof setTimeout> | undefined
  private badgeSchedules: readonly (readonly PriceMultiplier[] | undefined)[] = []

  private nextCallSequence(): number { return this.options.nextCallSequence?.() ?? ++this.callSeq }

  constructor(private readonly options: OpencodeGoAdapterOptions) {
    super()
    this.accountHealth = options.goAccountHealth ?? new GoAccountHealth()
    this.ownsTransport = options.transport === undefined
    this.transport = options.transport ?? new ProxyTransport()
    this.requestExecutor = new OpencodeGoRequestExecutor(options, this.transport)
    const catalogs = options.catalog ? undefined : new GoCatalogManager({
      transport: this.transport, onFallback: options.onFallback, onOmitted: options.onOmitted,
      onRefresh: options.onCatalogRefresh, onWarning: options.onCatalogWarning,
    })
    this.resolveCatalog = options.catalog ?? (config => catalogs!.forConfig(config))
  }

  async dispose(): Promise<void> {
    if (this.badgeClock !== undefined) clearTimeout(this.badgeClock)
    this.badgeClock = undefined
    await Promise.all([
      this.ownsTransport ? this.transport.dispose() : Promise.resolve(),
      this.requestExecutor.dispose(),
    ])
  }

  closeSession(session: string): void { this.requestExecutor.inference.closeSession(opencodeSessionValue(session)) }
  closeAccount(ref: string): void { this.requestExecutor.inference.closeAccount(ref) }
  clearConnections(): void { this.requestExecutor.inference.clear() }
  syncConnections(config: OpencodeGoConfig): void { this.requestExecutor.inference.sync(config) }

  catalogOf(config: OpencodeGoConfig): OpencodeGoCatalog {
    return this.resolveCatalog(config)
  }

  override providerInfo(provider: string): { id: string; name: string } {
    return { id: provider, name: DISPLAY_NAME }
  }

  override providerRetryPolicy(_provider: string): ResolvedRetryPolicy | undefined {
    const config = this.options.config()
    return resolveRetryPolicy(config.retryPolicy ?? defaultGoRetryPolicy(), 'llm-opencode-go.retryPolicy')
  }

  override imageRequestTarget(_provider: string, _model: string, image: ImageAttachmentRef): CompatibleImageRequestTarget {
    const config = this.options.config()
    const target = requestImageTargetFor(image, {
      maxPixels: config.requestImagePixelBudget,
      maxBytes: config.requestImageMaxBytes,
    })
    return {
      width: target.width,
      height: target.height,
      maxBytes: target.maxBytes,
      maxImageBytes: target.maxImageBytes,
      imageTargetBytes: target.imageTargetBytes,
    }
  }

  override async listModels(_provider: string): Promise<readonly LlmModelInfo[]> {
    const config = this.options.config()
    const snapshot = await this.catalogOf(config).snapshot()
    const listed = [...snapshot.models.values()]
      .filter(model => isModelEnabled({ id: model.id, source: 'go', ...snapshot.details.get(model.id) }, config.modelVisibility))
    const badgeOf = this.badgePublisherOf(config, snapshot)
    this.armBadgeClock(badgeOf === undefined ? [] : listed.map(model => snapshot.details.get(model.id)?.pricingMultipliers))
    return listed.map(model => ({
      provider: PROVIDER_ID,
      id: model.id,
      name: model.name,
      inputModalities: [...model.input],
      ...badgeOf?.(model),
    }))
  }

  private badgePublisherOf(config: OpencodeGoConfig, snapshot: CatalogSnapshot):
    ((model: Model<Api>) => { badge: CatalogBadge } | undefined) | undefined {
    if (config.showModelMultiplier === false) return undefined
    const plan = resolveActiveGoPlan(config)
    const nowMs = Date.now()
    return model => {
      const badge = resolveModelCatalogBadge({ model: catalogGoModel(snapshot, model), plan, nowMs })
      return badge === undefined ? undefined : { badge }
    }
  }

  private armBadgeClock(schedules?: readonly (readonly PriceMultiplier[] | undefined)[]): void {
    if (this.badgeClock !== undefined) clearTimeout(this.badgeClock)
    this.badgeClock = undefined
    if (schedules !== undefined) this.badgeSchedules = schedules
    if (this.options.onBadgeStale === undefined) return
    const next = nextCatalogMultiplierTransitionMs(this.badgeSchedules, Date.now())
    if (next === undefined) return
    const clock = this.badgeClock = setTimeout(() => {
      if (this.badgeClock === clock) this.badgeClock = undefined
      this.armBadgeClock()
      try { this.options.onBadgeStale?.() } catch {}
    }, Math.min(Math.max(1_000, next - Date.now() + 50), BADGE_CLOCK_MAX_DELAY_MS))
    clock.unref()
  }

  override async resolveModel(
    _provider: string,
    model: string,
    signal?: AbortSignal,
  ): Promise<LlmResolvedModelInfo> {
    const snapshot = await this.modelSnapshot(model, signal)
    return this.modelInfo(snapshot.model, snapshot.config.modelLimits)
  }

  private async modelSnapshot(model: string, signal?: AbortSignal,
    config = structuredClone(this.options.config()),
  ): Promise<OpencodeGoModelSnapshot> {
    using preparation = deadline(signal, config.requestPreparationTimeoutMs ?? DEFAULT_REQUEST_PREPARATION_TIMEOUT_MS, 'LLM_PREPARATION_TIMEOUT')
    let catalog: CatalogSnapshot
    try { catalog = await this.catalogOf(config).forModel(model, preparation.signal) }
    catch (error) {
      if (timeoutOf(preparation.signal, 'LLM_PREPARATION_TIMEOUT')) throw new LlmError('opencode-go discovery preparation timeout', 'TIMEOUT', { cause: error })
      throw error
    }
    const resolved = catalog.models.get(model)
    if (resolved === undefined) {
      throw new LlmError(`opencode-go has no model "${model}"`, 'UNKNOWN_MODEL')
    }
    return { config, catalog, model: withModelLimit(resolved, config.modelLimits) }
  }

  override async prepareCall(_provider: string, model: string, signal?: AbortSignal): Promise<{
    model: LlmResolvedModelInfo
    stream: (options: GenerateOptions) => AsyncIterable<StreamChunk>
  }> {
    const generation = this.options.accountGeneration?.() ?? 0
    const snapshot = { generation, ...await this.modelSnapshot(model, signal) }
    return {
      model: this.modelInfo(snapshot.model, snapshot.config.modelLimits),
      stream: options => this.streamWithSnapshot(options, snapshot),
    }
  }

  private modelInfo(model: Model<Api>, limits: OpencodeGoModelLimits): LlmResolvedModelInfo {
    const defaultMaxTokens = requestMaxTokens(model, limits)
    const reasoning: Pick<LlmResolvedModelInfo, 'reasoning'> = {}
    const choices = reasoningChoices(model, reason => observe(() => this.options.onModelWarning?.({ model: model.id, reason })))
    if (choices.length > 0) {
      reasoning.reasoning = {
        efforts: choices.map(choice => ({ ...choice, id: ReasoningEffortId(choice.id) })),
      }
    }
    return {
      provider: PROVIDER_ID,
      id: model.id,
      name: model.name,
      inputModalities: [...model.input],
      context: { contextWindow: model.contextWindow },
      ...defaultMaxTokens === undefined ? {} : { defaultMaxTokens },
      ...reasoning,
    }
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    if (options.stop !== undefined) {
      throw new LlmError('llm-opencode-go does not support GenerateOptions.stop', 'UNSUPPORTED_OPTION')
    }
    yield* this.dispatch(options, this.nextCallSequence())
  }

  private async *streamWithSnapshot(options: GenerateOptions, snapshot: OpencodeGoCallSnapshot): AsyncIterable<StreamChunk> {
    yield* this.dispatch(options, this.nextCallSequence(), snapshot)
  }

  private async *dispatch(options: GenerateOptions, seq: number, prepared?: OpencodeGoCallSnapshot): AsyncIterable<StreamChunk> {
    if (options.provider === 'dsh-opencode-free') throw new LlmError('This historical provider is unavailable', 'NO_ADAPTER')
    const captured = prepared ?? { generation: this.options.accountGeneration?.() ?? 0, config: structuredClone(this.options.config()) }
    const routeSessionId = options.sessionId === undefined ? undefined : String(options.sessionId) || undefined
    const sessionId = opencodeSessionValue(routeSessionId)
    using whole = deadline(options.signal, captured.config.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS, 'LLM_REQUEST_TIMEOUT')
    try {
      whole.signal.throwIfAborted()
      const routeConfig = structuredClone(this.options.config())
      assertGoNetwork(captured.config, routeConfig)
      const generation = this.options.accountGeneration?.() ?? 0
      const sessionAccount = routeSessionId
        ? this.options.sessionAccount?.(routeSessionId, routeConfig, options) : undefined
      const snapshot = prepared ?? {
        generation: captured.generation,
        ...await this.modelSnapshot(options.model, whole.signal, captured.config),
      }
      const call = { ...snapshot, generation, sessionId, routeSessionId, sessionAccount }
      const request = { ...options, signal: whole.signal }
      const stream = this.streamGoAccounts(request, call, routeConfig, seq,
        !options.purpose && (!routeSessionId || this.options.canSettleSession?.(routeSessionId, options) !== false))
      for await (const chunk of stream) {
        yield chunk
      }
    } catch (error) {
      if (error instanceof LlmError && error.code === 'AMBIGUOUS_DELIVERY') throw error
      if (timeoutOf(whole.signal, 'LLM_REQUEST_TIMEOUT')) {
        throw new LlmError('opencode-go whole request timeout', 'TIMEOUT', { cause: error })
      }
      if (options.signal?.aborted) {
        yield { type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED', message: 'opencode-go request aborted by caller' } } }
        return
      }
      throw error
    }
  }

  private async *streamGoAccounts(options: GenerateOptions, snapshot: OpencodeGoDispatchSnapshot,
    routeConfig: OpencodeGoConfig, seq: number, settle: boolean,
  ): AsyncIterable<StreamChunk> {
    type Finish = Extract<StreamChunk, { type: 'finish' }>
    type Usage = Extract<StreamChunk, { type: 'usage' }>
    const gateway = accountGateway(snapshot.config)
    const { sessionAccount: session, routeSessionId } = snapshot
    const pooled = session?.source === 'subagent-pool'
    const preferred = pooled ? session.ref : session?.ref ?? accountRefOf(routeConfig)
    const pool = pooled ? this.accountHealth.pool(routeConfig).eligibleRefs : []
    const roster = new Map(accountsOf(routeConfig).map(account => [account.apiKeyEnv, account.id]))
    const fallback = routeConfig.autoSwitch && preferred !== undefined
    const backups = pooled ? pool : [...roster.keys()]
    const ordered = preferred === undefined ? [] : [preferred, ...(fallback ? backups.filter(ref => ref !== preferred) : [])]
    const attemptedKeys = new Set<string>()
    const skips = new Map<string, AccountSkip>()
    let trace: { fromRef: string; reason: GoAccountSwitch['reason'] } | undefined
    let lastFailure: { chunk: Finish; usage: Usage | undefined; retryUntil?: number } | { error: unknown; retryUntil?: number } | undefined
    const failureOf = (entry: typeof lastFailure): LlmError['failure'] | undefined => {
      if (entry === undefined) return undefined
      if ('error' in entry) return entry.error instanceof LlmError ? entry.error.failure : undefined
      return entry.chunk.reason.kind === 'error' ? entry.chunk.reason.failure : undefined
    }
    const retryUntilOf = (failure: LlmError['failure'] | undefined): number | undefined =>
      failure?.code === 'RATE_LIMIT'
        ? Date.now() + (gatewayKeyRejectionTtlMs(failure) ?? DEFAULT_RATE_LIMIT_KEY_TTL_MS) : undefined
    const rememberFailure = (entry: NonNullable<typeof lastFailure>): void => {
      if (lastFailure === undefined) { lastFailure = entry; return }
      const nextRank = failureRank(failureOf(entry)?.code)
      const currentRank = failureRank(failureOf(lastFailure)?.code)
      if (nextRank > currentRank) { lastFailure = entry; return }
      if (nextRank === currentRank && nextRank === failureRank('RATE_LIMIT')
        && (entry.retryUntil ?? Infinity) < (lastFailure.retryUntil ?? Infinity)) lastFailure = entry
    }

    const check = (ref: string, version?: number, fingerprint?: string, replay = false): void => {
      options.signal?.throwIfAborted()
      const current = this.options.config()
      assertGoNetwork(snapshot.config, current)
      if (session && routeSessionId && this.options.isSessionCurrent?.(routeSessionId, session.revision) === false) {
        throw new LlmError('OpenCode Go session account changed; prepare the model call again', 'INVALID_PREPARED_CALL')
      }
      if (preferred !== ref && (!routeConfig.autoSwitch || !current.autoSwitch
        || (pooled && !this.accountHealth.pool(current).eligibleRefs.includes(ref))
        || (preferred !== undefined && !this.accountHealth.fallbackRefs(current, preferred).includes(ref)))) {
        throw new GoAttemptSkipped('ineligible')
      }
      const original = roster.get(ref)
      const live = accountsOf(current).find(account => account.apiKeyEnv === ref)
      if (original === undefined || original !== live?.id || (preferred === ref && session?.primaryRemoved)
        || this.accountHealth.credentialState(ref) === 'unavailable'
        || version !== undefined && !this.accountHealth.isCurrent(ref, version)) throw new GoAttemptSkipped('missing')
      const cooldown = this.accountHealth.cooldown(ref, gateway, Date.now(), fingerprint)
      if (cooldown) throw new GoAttemptSkipped({ cooldown })
      if (!replay && fingerprint && attemptedKeys.has(fingerprint)) throw new GoAttemptSkipped('duplicate')
    }

    if (preferred === undefined) {
      const now = Date.now()
      for (const ref of pool) {
        const cooldown = this.accountHealth.cooldown(ref, gateway, now)
          ?? session?.cooldowns?.find(entry => entry.ref === ref)?.cooldown
        skips.set(ref, cooldown ? { cooldown } : 'missing')
      }
    }

    for (const ref of ordered) {
      let usage: Usage | undefined
      let billed = false
      let emitted = false
      let announced = false
      const pendingBlocks: StreamChunk[] = []
      let fingerprint: string | undefined
      let sent = false
      let version: number | undefined
      let retry = false
      const reject = (failure: LlmError['failure']): boolean => {
        const reason = accountFallback({ failure, emitted, totalTokens: billed ? 1 : 0,
          aborted: options.signal?.aborted === true, hasNext: true })
        if (!reason) return false
        const ttl = gatewayKeyRejectionTtlMs(failure)
        const current = this.options.config()
        if (version !== undefined && ttl !== undefined && accountGateway(current) === gateway
          && assertProxyURL(current.proxyURL) === assertProxyURL(snapshot.config.proxyURL)
          && accountsOf(current).some(account => account.apiKeyEnv === ref && account.id === roster.get(ref))) {
          this.accountHealth.remember(ref, version, gateway, ttl, reason)
        }
        trace ??= { fromRef: ref, reason }
        return Boolean(fallback)
      }
      const announce = (): void => {
        if (!settle || announced || options.signal?.aborted) return
        announced = true
        const notice = trace && ref !== preferred ? { ...trace, toRef: ref, at: Date.now() } : undefined
        observe(() => this.options.onAccountSettled?.({
          seq, generation: snapshot.generation, config: routeConfig, ref, notice,
          ...(session && routeSessionId ? { sessionId: routeSessionId, sessionRevision: session.revision } : {}),
          ...(this.options.goAccountHealth && version !== undefined ? { credentialVersion: version } : {}),
        }))
        observe(() => this.options.onAccountSwitch?.(notice, routeConfig, seq))
      }
      try {
        check(ref)
        version = this.accountHealth.version(ref)
        const candidateVersion = version
        for await (const chunk of this.requestExecutor.stream(options, {
          config: { ...snapshot.config, apiKeyEnv: ref },
          model: snapshot.model, credentialVersion: candidateVersion, sessionId: snapshot.sessionId,
          checkApiKey: key => {
            fingerprint = credentialFingerprint(key)
            check(ref, candidateVersion, fingerprint)
            this.accountHealth.noteAttemptKey(ref, candidateVersion, fingerprint)
          },
          beforeSend: () => {
            check(ref, candidateVersion, fingerprint, sent)
            sent = true
            if (fingerprint !== undefined) attemptedKeys.add(fingerprint)
          },
        })) {
          options.signal?.throwIfAborted()
          if (chunk.type === 'usage') {
            const { inputTokens, outputTokens, totalTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens } = chunk.usage
            const positive = [inputTokens, outputTokens, totalTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens].some(tokens => (tokens ?? 0) > 0)
            if (positive || !billed) usage = chunk
            billed ||= positive
            continue
          }
          if (chunk.type === 'finish') {
            if (chunk.reason.kind === 'error' && reject(chunk.reason.failure)) {
              rememberFailure({ chunk, usage, retryUntil: retryUntilOf(chunk.reason.failure) })
              retry = true
              break
            }
            if (chunk.reason.kind === 'stop' || chunk.reason.kind === 'tool-calls' || chunk.reason.kind === 'max-tokens') announce()
            yield* pendingBlocks
            if (usage) yield usage
            yield chunk
            return
          }
          if (!emitted) {
            if (!hasGoOutput(chunk)) { pendingBlocks.push(chunk); continue }
            announce()
            emitted = true
            yield* pendingBlocks.splice(0)
          }
          yield chunk
        }
        if (!retry) { yield* pendingBlocks; if (usage) yield usage; return }
      } catch (error) {
        if (error instanceof LlmError && error.code === 'AMBIGUOUS_DELIVERY') throw error
        options.signal?.throwIfAborted()
        if (error instanceof GoAttemptSkipped) {
          skips.set(ref, error.reason)
          if (ref === preferred && error.reason !== 'ineligible' && error.reason !== 'duplicate') {
            trace ??= { fromRef: ref, reason: error.reason === 'missing' ? 'credential' : error.reason.cooldown.reason }
          }
          continue
        }
        if (!(error instanceof LlmError) || !reject(error.failure)) {
          yield* pendingBlocks
          if (usage) yield usage
          throw error
        }
        rememberFailure({ error, retryUntil: retryUntilOf(error.failure) })
      }
    }
    options.signal?.throwIfAborted()
    const cooldowns = [...skips.values()].flatMap(skip => typeof skip === 'object' ? [skip.cooldown] : [])
    const bestSkip = cooldowns.reduce<GoCooldown | undefined>((best, next) => {
      if (best === undefined) return next
      const rank = cooldownRank(next) - cooldownRank(best)
      return rank > 0 || (rank === 0 && next.until < best.until) ? next : best
    }, undefined)
    if (lastFailure === undefined) {
      if (bestSkip) throw cooldownFailure(bestSkip)
      throw new LlmError(session?.primaryRemoved && !routeConfig.autoSwitch
        ? 'The session account was removed; select an OpenCode Go account'
        : 'OpenCode Go has no usable credential for this request', 'MISSING_CREDENTIAL')
    }
    const lastCode = failureOf(lastFailure)?.code
    const lastRank = failureRank(lastCode)
    if (bestSkip) {
      const skipRank = cooldownRank(bestSkip)
      if (skipRank > lastRank) throw cooldownFailure(bestSkip)
      if (skipRank === lastRank && lastCode === 'RATE_LIMIT'
        && bestSkip.until < (lastFailure.retryUntil ?? Infinity)) throw cooldownFailure(bestSkip)
    }
    if ('error' in lastFailure) throw lastFailure.error
    if (lastFailure.usage) yield lastFailure.usage
    yield lastFailure.chunk
  }

  forgetRejectedKey(ref: string, credentialChanged = true): void {
    if (!this.options.goAccountHealth) this.accountHealth.reconcile(this.options.config())
    if (credentialChanged) this.closeAccount(ref)
    this.accountHealth.forget(ref, credentialChanged)
  }
}
