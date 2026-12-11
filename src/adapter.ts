/** Request snapshots, SDK dispatch, deadlines and seamless account fallback. */
import {
  type OpencodeGoModelLimits,
  isModelEnabled,
  accountsOf,
  accountRefOf,
  assertProxyURL,
  type GoAccountSwitch,
  type ModelSource,
  FREE_PROVIDER_ID,
  FREE_DISPLAY_NAME,
  modelSettingsKey,
  defaultGoRetryPolicy,
} from './contracts.ts'
import { nextCatalogMultiplierTransitionMs, type PriceMultiplier } from './pricing.ts'
import { resolveActiveGoPlan, resolveModelCatalogBadge, type CatalogBadge } from './model-badge.ts'
import { normalizeContext } from 'opencode-go-pi-ai'
import { estimateContextTokens } from 'opencode-go-pi-ai/utils/estimate'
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
import type { Api, Model, Provider } from './sdk-types.ts'
import {
  type OpencodeGoConfig,
  DEFAULT_REQUEST_PREPARATION_TIMEOUT_MS,
  DEFAULT_REQUEST_TIMEOUT_MS,
} from './config.ts'
import {
  toPiContext,
  toStreamChunks,
  piContextUsageKey,
  requestImageTargetFor,
  type CompatibleImageRequestTarget,
  type PiImageRequestContext,
} from './conversion.ts'
import { GatewayDiagnostics, waitWithSignal, ProxyTransport } from './transport.ts'
import {
  reasoningChoices,
  reasoningIntent,
  reasoningRequest,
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
} from './accounts.ts'
import { FreeBunTransport, OPENCODE_FREE_USER_AGENT } from './free-transport.ts'
import { FreeChannelState } from './free-channel.ts'
import { accountGateway, credentialFingerprint, GoAccountHealth, type GoCooldown } from './go-account-health.ts'

const DEFAULT_MAX_TOKENS = 65_536
const DEFAULT_SESSION_TITLE_MAX_TOKENS = 1024
const OPENAI_RESPONSES_MIN_OUTPUT_TOKENS = 16

/** setTimeout's ceiling: a distant effective-date change is re-armed once it is this close. */
const BADGE_CLOCK_MAX_DELAY_MS = 2_147_483_647

/** Diagnostics observers must never turn a working request into a failure. */
function observe(observer: (() => void) | undefined): void {
  if (observer === undefined) return
  try { observer() } catch { /* Diagnostics cannot fail a request. */ }
}

/** Origin of a configured endpoint for diagnostics; never includes credentials. */
function endpointOrigin(raw: string): string {
  try { return new URL(raw).origin } catch { return '[invalid URL]' }
}

/**
 * Whether the Free route may reuse saved Go credentials. A saved key is bound
 * to the endpoint it was configured for: the official platform gateway over
 * HTTPS on its default port, or a free base sharing the Go gateway's origin
 * (one self-hosted or reverse-proxy deployment serving both routes). Any other
 * `freeBaseURL` gets public access only, so pointing it at a third party cannot
 * forward a stored paid key. The official hostname alone is not enough: a
 * plain-text or re-ported `opencode.ai` URL could be intercepted or served by
 * an unknown listener, so it must not receive saved credentials either.
 * This is a local decision: no network probe is made and no credential is read.
 * @param config - the mount configuration captured for this request.
 * @returns true when Free may send saved account credentials.
 */
export function freeReusesSavedKeys(config: Pick<OpencodeGoConfig, 'baseURL' | 'freeBaseURL'>): boolean {
  let free: URL
  try { free = new URL(config.freeBaseURL) } catch { return false }
  // WHATWG URL removes the default port, so an empty `port` is the only
  // spelling of the official HTTPS endpoint.
  if (free.hostname.toLowerCase() === 'opencode.ai') return free.protocol === 'https:' && free.port === ''
  try { return free.origin === new URL(config.baseURL).origin } catch { return false }
}

/**
 * Cap large models at 64k unless the caller or settings specify an allowance.
 * Per-model settings continue to cap explicit caller values.
 */
export function requestMaxTokens(
  model: { id: string; maxTokens: number; source?: ModelSource },
  limits: OpencodeGoModelLimits,
  requested?: number,
): number | undefined {
  const configured = limits[modelSettingsKey(model)]?.maxTokens ?? undefined
  const allowance = configured === undefined ? requested : Math.min(requested ?? configured, configured)
  return allowance ?? (model.maxTokens > DEFAULT_MAX_TOKENS ? DEFAULT_MAX_TOKENS : undefined)
}

/**
 * The attachment-service bridges one image request reads. Construction-time
 * (context-dependent); the config-dependent policy numbers are merged per
 * request from the current configuration.
 */
export interface OpencodeGoImageAccess {
  /** Resolve the optional durable attachment service at request time. */
  resolveAttachments: () => AttachmentStore | undefined
  /** Bridge one attachment reference into the current model-tool execution world. */
  resolveImageAccess: (attachments: AttachmentStore, ref: ImageAttachmentRef) => ImageAttachmentAccess | undefined
}

/** Host dependencies used by a single attempt, independent of account selection. */
export interface OpencodeGoRequestExecutorOptions {
  /** Free-only passive backoff; never consulted by the Go executor. */
  freeChannel?: FreeChannelState
  /** Resolve the credential reference captured with this call's endpoint; missing must fail loud. */
  resolveApiKey: (config: OpencodeGoConfig, signal?: AbortSignal) => Promise<string | undefined>
  /**
   * Image input machinery; absent refuses image content, which is the posture
   * for direct construction without a durable attachment service behind it.
   */
  imageAccess?: OpencodeGoImageAccess
  /** Observe assistant history degrading to provider-neutral conversion. */
  onReplayDegrade?: (reason: string) => void
  /**
   * Observe a configured thinking budget that was ignored or clamped for one
   * model. Configured budgets never fail resolution; this is the only visible
   * signal that a stale setting was dropped.
   */
  onModelWarning?: (detail: { model: string; reason: string }) => void
}

/** Inputs already resolved by the adapter, including one account and the wire session ID. */
export interface OpencodeGoRequestSnapshot {
  config: OpencodeGoConfig
  model: Model<Api>
  provider: Provider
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
  if (accountGateway(snapshot) !== accountGateway(current) || assertProxyURL(snapshot.proxyURL) !== assertProxyURL(current.proxyURL)) {
    throw new LlmError('OpenCode Go endpoint or proxy changed; prepare the model call again', 'INVALID_PREPARED_CALL')
  }
  if (!current.enabled) throw new LlmError('OpenCode Go is disabled', 'NO_ADAPTER')
}

/** Validate an explicit effort against the model's own levels, without clamping. */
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

/** Shares the adapter's transport without owning its lifetime or retrying accounts. */
export class OpencodeGoRequestExecutor {
  private readonly freeTransport: FreeBunTransport
  private readonly ownsFreeTransport: boolean

  constructor(
    private readonly options: OpencodeGoRequestExecutorOptions,
    private readonly transport: ProxyTransport,
    freeTransport?: FreeBunTransport,
  ) {
    // An injected transport belongs to its caller (the adapter or the Host);
    // only the executor's own default has no other owner to release it.
    this.ownsFreeTransport = freeTransport === undefined
    this.freeTransport = freeTransport ?? new FreeBunTransport()
  }

  /**
   * Release a Free transport this executor created itself. An injected
   * transport is released by its owner, so a direct construction is the only
   * caller for which this performs work.
   */
  async dispose(): Promise<void> {
    if (this.ownsFreeTransport) await this.freeTransport.dispose()
  }

  /** One account, one SDK attempt; host recovery still owns failures after output. */
  async *stream(options: GenerateOptions, snapshot: OpencodeGoRequestSnapshot): AsyncIterable<StreamChunk> {
    const state = snapshot.model.source === 'free' ? this.options.freeChannel : undefined
    if (!state) { yield* this.attempt(options, snapshot); return }
    options.signal?.throwIfAborted()
    state.assertReady(snapshot.config)
    const ticket = state.begin(snapshot.config)
    let diagnostics: GatewayDiagnostics | undefined
    let finished = false
    const record = async (outcome: 'success' | 'error' | 'aborted', code?: string): Promise<void> => {
      if (finished) return
      finished = true
      const failureCode = code === 'TIMEOUT' ? code
        : diagnostics ? await diagnostics.failureCode(code ?? 'PI_AI_ERROR') : code ?? 'UNKNOWN'
      state.finish(ticket, { outcome,
        code: outcome === 'error' ? failureCode : undefined, retryAt: diagnostics?.retryDeadline() })
    }
    try {
      for await (const chunk of this.attempt(options, snapshot, value => { diagnostics = value })) {
        if (chunk.type === 'finish') {
          await record(chunk.reason.kind === 'error' ? 'error' : chunk.reason.kind === 'aborted' ? 'aborted' : 'success',
            chunk.reason.kind === 'error' ? chunk.reason.failure.code : undefined)
        }
        yield chunk
      }
      if (!finished) await record('error', 'PI_AI_ERROR')
    } catch (error) {
      await record(options.signal?.aborted && !(error instanceof LlmError && error.code === 'TIMEOUT') ? 'aborted' : 'error',
        error instanceof LlmError ? error.code : 'UNKNOWN')
      throw error
    } finally {
      if (!finished) await record('aborted')
    }
  }

  private async *attempt(options: GenerateOptions, snapshot: OpencodeGoRequestSnapshot,
    onDiagnostics?: (diagnostics: GatewayDiagnostics) => void,
  ): AsyncIterable<StreamChunk> {
    if (options.stop !== undefined) {
      throw new LlmError('llm-opencode-go does not support GenerateOptions.stop', 'UNSUPPORTED_OPTION')
    }
    const { config, provider, model, sessionId } = snapshot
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
    let sendRejection: { error: unknown } | undefined

    try {
      const apiKey = snapshot.apiKey ?? await waitWithSignal(
        () => this.options.resolveApiKey(config, preparation.signal), preparation.signal,
      )
      if (!apiKey) throw new LlmError('llm-opencode-go: no credential resolved for the route', 'MISSING_CREDENTIAL')
      snapshot.checkApiKey?.(apiKey)
      // Image gate before any provider I/O: only catalog models declaring the
      // image modality accept one, and converting an attachment requires the
      // durable attachment service this executor was constructed with. The gate
      // rides inside the try so a concurrent caller abort classifies a
      // conversion failure as aborted, like every other conversion fault.
      const containsImage = options.messages.some(message => contentHasImage(message.content))
      if (containsImage && !model.input.includes('image')) {
        throw new LlmError(`opencode-go model "${model.id}" does not support image input`, 'UNSUPPORTED_CONTENT')
      }
      let imageRequest: PiImageRequestContext | undefined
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
      // The sync overload converts every message from the session log; the
      // images overload additionally converts attachment references through
      // the mounted attachment service. The degrade observer is isolated: a
      // throwing diagnostic callback must not fail the conversion.
      const onReplayDegrade = this.options.onReplayDegrade === undefined ? undefined
        : (reason: string): void => { observe(() => this.options.onReplayDegrade?.(reason)) }
      const context = await waitWithSignal(() => imageRequest === undefined
        ? Promise.resolve(toPiContext(options, undefined, onReplayDegrade))
        : toPiContext({ ...options, signal: preparation.signal }, imageRequest, onReplayDegrade), preparation.signal)
      preparation[Symbol.dispose]()
      watchdog.signal.throwIfAborted()
      // Direct providers accept a transcript, unlike Models which normalizes
      // Context itself. Preserve prompts and tool declarations on every host.
      const transcript = normalizeContext(context)
      const usageContext = piContextUsageKey(context, options.provider, model.id)
      const diagnostics = new GatewayDiagnostics({
        provider: String(options.provider), model: model.id, apiKey, proxyURL: config.proxyURL,
        free: model.source === 'free',
        // Free's SOCKS relay must outlive this request's own stream idle budget:
        // the budget is user-configurable and the relay must not classify the
        // stall as a network error before the stream watchdog fires.
        fetch: model.source === 'free'
          ? this.freeTransport.forProxy(config.proxyURL, config.streamIdleTimeoutMs)
          : this.transport.forProxy(config.proxyURL),
        contextWindow: model.contextWindow, maxTokens: maxTokens ?? model.maxTokens,
        get estimatedContextTokens(): number { return estimateContextTokens(transcript).tokens },
      })
      onDiagnostics?.(diagnostics)
      // GatewayDiagnostics classifies the HTTP response, but the finish failure
      // contract also carries the provider status and Retry-After. Observe the
      // non-ok status here; retryDeadline() already carries the parsed delay.
      const diagnosticsFetch = diagnostics.fetch
      let httpStatus: number | undefined
      let sent = false
      const observedFetch: typeof globalThis.fetch = async (input, init) => {
        if (!sent && snapshot.beforeSend) {
          try { snapshot.beforeSend() } catch (error) {
            sendRejection = { error }
            throw error
          }
          sent = true
        }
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
      const reasoningOptions = reasoningRequest(intent)
      // The Anthropic SDK adds thinking tokens to its answer allowance, up to the model cap.
      const requestModel = sessionTitle && model.api === 'anthropic-messages' && maxTokens !== undefined
        ? { ...model, maxTokens }
        : model
      const events = provider.streamSimple(requestModel, transcript, {
        apiKey,
        fetch: observedFetch,
        ...reasoningOptions,
        ...options.temperature === undefined ? {} : { temperature: options.temperature },
        ...maxTokens === undefined ? {} : { maxTokens },
        sessionId,
        signal: watchdog.signal,
        headers: model.source === 'free' ? {
          'x-opencode-session': sessionId,
          'user-agent': OPENCODE_FREE_USER_AGENT,
          authorization: `Bearer ${apiKey}`,
        } : {
          'x-opencode-session': sessionId,
          ...attributionHeaders(),
        },
        // The agent recovery layer owns visible attempts; one adapter call is
        // one SDK attempt.
        maxRetries: 0,
      })
      const iterator = toStreamChunks(events, model.contextWindow, options.signal, model.id, options.provider, maxTokens, usageContext)[Symbol.asyncIterator]()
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
          } catch (_abortedSdkTeardown) {
            // The stable signal already owns SDK termination; return-time abort cannot add an outcome.
          }
        }
      }
    } catch (error: unknown) {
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

/** Apply one request's capacities without changing the shared catalog or its fallbacks. */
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

/** One request's serving account, with the identity captured before discovery. */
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

/** Constructor inputs for {@link OpencodeGoAdapter}. */
export interface OpencodeGoAdapterOptions extends OpencodeGoRequestExecutorOptions {
  source?: ModelSource
  /**
   * Transport shared with the Host composition (usage reads, analytics and the
   * other route). Injected ownership stays with the caller: {@link OpencodeGoAdapter.dispose}
   * releases only this adapter's Free transport in that case.
   */
  transport?: ProxyTransport
  /** Mount-owned discovery; direct construction supplies its own manager. */
  catalog?: (config: OpencodeGoConfig) => OpencodeGoCatalog
  /**
   * The current configuration, re-read at every operation: a settings write
   * reaches the next request without a restart, and one operation never mixes
   * two configuration generations.
   */
  config: () => OpencodeGoConfig
  /** Observe discovery retaining its last successful directory. */
  onFallback?: (detail: { url: string; error: unknown; kept: number }) => void
  /** Observe chat rows with invalid or unsupported declarations. */
  onOmitted?: (ids: readonly string[]) => void
  onCatalogWarning?: (warning: string) => void
  /** Re-read picker models after a background catalog refresh commits. */
  onCatalogRefresh?: () => void
  /**
   * A published catalog badge is about to change with the clock (a tariff window
   * opening or closing). The mount asks open pickers to reread the catalog.
   */
  onBadgeStale?: () => void
  /** Host account-state version for actual requests, captured before asynchronous model discovery. */
  accountGeneration?: () => number
  goAccountHealth?: GoAccountHealth
  sessionAccount?: (sessionId: string, config: OpencodeGoConfig, options: GenerateOptions) => GoSessionRoute
  isSessionCurrent?: (sessionId: string, revision: number) => boolean
  canSettleSession?: (sessionId: string, options: GenerateOptions) => boolean
  /** Shared by both adapters so account settlement ordering spans both routes. */
  nextCallSequence?: () => number
  /** One outcome for both the displayed notice and the persisted selection. */
  onAccountSettled?: (event: GoAccountSettlement) => void
  /** Legacy notice observer. Hosts that persist selection should use onAccountSettled. */
  onAccountSwitch?: (notice: GoAccountSwitch | undefined, config: OpencodeGoConfig, seq: number) => void
  /**
   * Observe one Free request refusing to reuse saved credentials because its
   * `freeBaseURL` is not bound to them. The detail carries origins only, never a
   * credential; the Host may log it at info/debug level.
   */
  onFreeCredentialWithheld?: (detail: { reason: 'unbound-free-endpoint'; freeBaseURL: string }) => void
}

/** Configuration, model and provider captured together before discovery yields. */
interface OpencodeGoModelSnapshot {
  config: OpencodeGoConfig
  catalog: CatalogSnapshot
  model: Model<Api>
}

/** Only a request that can settle an account needs an account-state fence. */
interface OpencodeGoCallSnapshot extends OpencodeGoModelSnapshot {
  generation: number
}

/** One logical call's wire identity, shared by all account attempts and SDK cache keys. */
interface OpencodeGoDispatchSnapshot extends OpencodeGoCallSnapshot {
  sessionId: string
  routeSessionId?: string
  sessionAccount?: GoSessionRoute
}

interface AccountCandidate {
  ref: string
  apiKey?: string
  credentialVersion: number
  skippedRef?: string
}

/** Reserved output namespace; literal IDs in this namespace must be mapped too. */
const SESSION_HEADER_PREFIX = 'dsh-go-session-v1-'

/**
 * Keep visible ASCII IDs unless they occupy the mapped namespace. Hash every
 * other non-empty string without trimming or Unicode normalization, so special
 * IDs survive HTTP serialization without merging distinct conversations.
 * UTF-16LE preserves lone surrogates too; base64url keeps the result under the
 * SDK's 64-character prompt-cache-key limit. Missing IDs get a per-call UUID.
 */
function opencodeSessionValue(sessionId: string | undefined): string {
  if (sessionId === undefined || sessionId.length === 0) return randomUUID()
  if (!/[^\x21-\x7e]/.test(sessionId) && !sessionId.startsWith(SESSION_HEADER_PREFIX)) return sessionId
  return SESSION_HEADER_PREFIX + createHash('sha256').update(sessionId, 'utf16le').digest('base64url')
}

/**
 * One source's route adapter. The catalog snapshot freezes at each operation,
 * so a refresh between two requests never mixes model generations inside one
 * call.
 */
export class OpencodeGoAdapter extends LlmAdapter {
  private readonly source: ModelSource
  private readonly resolveCatalog: (config: OpencodeGoConfig) => OpencodeGoCatalog
  private readonly transport: ProxyTransport
  /** An injected transport is shared with the Host and must not be disposed here. */
  private readonly ownsTransport: boolean
  private readonly requestExecutor: OpencodeGoRequestExecutor
  private readonly freeTransport = new FreeBunTransport()
  private readonly freeChannel: FreeChannelState

  private readonly accountHealth: GoAccountHealth

  /** Monotonic sequence of the latest request this adapter started. */
  private callSeq = 0

  /** Pending reload for the next tariff-window flip; unref'd, so it never holds the Host open. */
  private badgeClock: ReturnType<typeof setTimeout> | undefined
  /** Schedules of the models the latest listing published a badge decision for. */
  private badgeSchedules: readonly (readonly PriceMultiplier[] | undefined)[] = []

  private nextCallSequence(): number { return this.options.nextCallSequence?.() ?? ++this.callSeq }

  constructor(private readonly options: OpencodeGoAdapterOptions) {
    super()
    this.source = options.source ?? 'go'
    this.accountHealth = (this.source === 'go' ? options.goAccountHealth : undefined) ?? new GoAccountHealth(this.source)
    this.freeChannel = options.freeChannel ?? new FreeChannelState()
    this.ownsTransport = options.transport === undefined
    this.transport = options.transport ?? new ProxyTransport()
    this.requestExecutor = new OpencodeGoRequestExecutor({ ...options, freeChannel: this.freeChannel }, this.transport, this.freeTransport)
    const catalogs = options.catalog ? undefined : new GoCatalogManager({
      transport: this.transport, onFallback: options.onFallback, onOmitted: options.onOmitted,
      onRefresh: options.onCatalogRefresh, onWarning: options.onCatalogWarning,
    })
    this.resolveCatalog = options.catalog ?? (config => catalogs!.forConfig(config, this.source))
  }

  /**
   * Release this adapter's own resources. The Host composition shares one
   * ProxyTransport across both adapters and its services, so only an
   * adapter-created transport is disposed here; the per-adapter Free transport
   * (Bun workers and SOCKS tunnels) always is.
   */
  async dispose(): Promise<void> {
    if (this.badgeClock !== undefined) clearTimeout(this.badgeClock)
    this.badgeClock = undefined
    await Promise.all([
      this.ownsTransport ? this.transport.dispose() : Promise.resolve(),
      this.freeTransport.dispose(),
    ])
  }

  /**
   * The catalog resolver for one configuration, rebuilding on the facts it
   * owns. Public for the plugin's discovery registration, which resolves the
   * current configuration the same way the adapter does.
   * @param config - the endpoint and refresh interval for the raw catalog.
   * @returns the resolver caching catalog values, independent of deployment limits.
   */
  catalogOf(config: OpencodeGoConfig): OpencodeGoCatalog {
    return this.resolveCatalog(config)
  }

  override providerInfo(provider: string): { id: string; name: string } {
    return { id: provider, name: this.source === 'go' ? DISPLAY_NAME : FREE_DISPLAY_NAME }
  }

  /**
   * Expose the Go route's configured retry policy so `@deepseek-ai/dsh-llm-retry`
   * honors longer upstream `Retry-After` delays instead of falling back to the
   * 10s host default. Free keeps its passive cooldown semantics.
   */
  override providerRetryPolicy(_provider: string): ResolvedRetryPolicy | undefined {
    if (this.source !== 'go') return undefined
    const config = this.options.config()
    return resolveRetryPolicy(config.retryPolicy ?? defaultGoRetryPolicy(), 'llm-opencode-go.retryPolicy')
  }

  /**
   * Report the exact request-image projection this route serializes: the
   * configured pixel budget decides the dimensions and the configured
   * encoded-byte target caps the bytes, matching conversion.ts's per-request
   * target. The token meter must price what is sent, not the normalized source.
   * Synchronous by contract; the live configuration is readable without I/O.
   */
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

  /**
   * Advertise the route's models, each Go row with the quota badge it carries right
   * now. `badge` travels only this catalog path: DSH 0.2.2+ hands it to whichever
   * contribution holds the single-occupant model-label slot, so Go rows keep their
   * badge even while another plugin renders the picker (#125). An older registry
   * drops the key, and exact-route resolution never carries it into a request.
   */
  override async listModels(_provider: string): Promise<readonly LlmModelInfo[]> {
    const config = this.options.config()
    // Picker notifications only change local visibility. Settings discovery
    // explicitly refreshes this same catalog before notifying open pickers.
    const snapshot = await this.catalogOf(config).snapshot()
    // DSH resolves every listed model before showing the provider. Unconfigured
    // ids belong in settings discovery diagnostics, not this selectable list.
    const listed = [...snapshot.models.values()]
      .filter(model => isModelEnabled({ id: model.id, source: this.source, ...snapshot.details.get(model.id) }, config.modelVisibility))
    const badgeOf = this.badgePublisherOf(config, snapshot)
    this.armBadgeClock(badgeOf === undefined ? [] : listed.map(model => snapshot.details.get(model.id)?.pricingMultipliers))
    return listed.map(model => ({
      provider: this.source === 'go' ? PROVIDER_ID : FREE_PROVIDER_ID,
      id: model.id,
      name: model.name,
      inputModalities: [...model.input],
      ...badgeOf?.(model),
    }))
  }

  /**
   * The badge publisher for one listing, or undefined while the route publishes
   * none: the Free route never does, and the Go route stops as soon as the reader
   * turns multipliers off. A published badge would otherwise come straight back
   * through the Host's own label fallback once this plugin vacates the slot.
   */
  private badgePublisherOf(config: OpencodeGoConfig, snapshot: CatalogSnapshot):
    ((model: Model<Api>) => { badge: CatalogBadge } | undefined) | undefined {
    if (this.source !== 'go' || config.showModelMultiplier === false) return undefined
    const plan = resolveActiveGoPlan(config)
    // One clock for the whole listing: a window that closes between two rows must
    // not decorate one row and leave its neighbour bare.
    const nowMs = Date.now()
    return model => {
      const badge = resolveModelCatalogBadge({ model: catalogGoModel(snapshot, model), plan, nowMs })
      // Spread, never a literal `badge` key: the pinned 0.2.1 Host types have no such
      // field on `LlmModelInfo`. `undefined` is "no badge"; a `null` would throw inside
      // the registry and take the whole provider out of the catalog.
      return badge === undefined ? undefined : { badge }
    }
  }

  /**
   * Published badges are a snapshot of the clock, so ask the pickers to reread the
   * catalog when the next tariff window flips. Every listing re-arms the clock from
   * the schedules of the rows it actually published a badge decision for (none while
   * the route publishes no badge), and the reload that follows arms the next window
   * by itself. A Host without the event (DSH 0.2.1) rereads nothing, which is also
   * where no badge exists to go stale.
   * @param schedules - when omitted, the clock restarts from the last listing's schedules.
   */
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
      try { this.options.onBadgeStale?.() } catch { /* Best effort: the badge then holds until the next reread. */ }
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

  /** Capture limits and protocol before discovery can yield to a settings update. */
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

  /** Keep capability resolution and eventual dispatch on the same configuration. */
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

  /** Report the same default allowance used by dispatch so the host can budget compaction. */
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
      provider: this.source === 'go' ? PROVIDER_ID : FREE_PROVIDER_ID,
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
    const captured = prepared ?? { generation: this.options.accountGeneration?.() ?? 0, config: structuredClone(this.options.config()) }
    const routeSessionId = options.sessionId === undefined ? undefined : String(options.sessionId) || undefined
    const sessionId = opencodeSessionValue(routeSessionId)
    using whole = deadline(options.signal, captured.config.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS, 'LLM_REQUEST_TIMEOUT')
    try {
      whole.signal.throwIfAborted()
      if (this.source === 'free') {
        this.freeChannel.assertReady(captured.config)
      }
      const routeConfig = this.source === 'go' ? structuredClone(this.options.config()) : captured.config
      if (this.source === 'go') assertGoNetwork(captured.config, routeConfig)
      const generation = this.source === 'go' ? this.options.accountGeneration?.() ?? 0 : captured.generation
      const sessionAccount = routeSessionId && this.source === 'go'
        ? this.options.sessionAccount?.(routeSessionId, routeConfig, options) : undefined
      const snapshot = prepared ?? {
        generation: captured.generation,
        ...await this.modelSnapshot(options.model, whole.signal, captured.config),
      }
      const call = { ...snapshot, generation, sessionId, routeSessionId, sessionAccount }
      const request = { ...options, signal: whole.signal }
      const stream = this.source === 'go'
        ? this.streamGoAccounts(request, call, routeConfig, seq, !options.purpose && (!routeSessionId || this.options.canSettleSession?.(routeSessionId, options) !== false))
        : this.streamFreeAccounts(request, call, seq)
      for await (const chunk of stream) {
        yield chunk
      }
    } catch (error) {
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
      // Equal retryable rate limits keep the earlier deadline; a later retry
      // must not turn a short wait into a long one.
      if (nextRank === currentRank && nextRank === failureRank('RATE_LIMIT')
        && (entry.retryUntil ?? Infinity) < (lastFailure.retryUntil ?? Infinity)) lastFailure = entry
    }

    const check = (ref: string, version?: number, fingerprint?: string): void => {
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
      if (fingerprint && attemptedKeys.has(fingerprint)) throw new GoAttemptSkipped('duplicate')
    }

    // A verified first step reserved the pool while none of its authorized
    // accounts was healthy. Return the pool's cooldown facts before dispatch.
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
          model: snapshot.model, provider: snapshot.catalog.provider, sessionId: snapshot.sessionId,
          checkApiKey: key => {
            fingerprint = credentialFingerprint(key)
            check(ref, candidateVersion, fingerprint)
            this.accountHealth.noteAttemptKey(ref, candidateVersion, fingerprint)
          },
          beforeSend: () => {
            check(ref, candidateVersion, fingerprint)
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
    // Among skipped candidates, severity wins first and the earlier deadline
    // breaks a tie; `until` alone must not let a credential cooldown outrank
    // an exhausted quota.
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
      // Two retryable rate limits keep the earlier deadline even when one came
      // from a failed attempt and the other from a skipped cooldown.
      if (skipRank === lastRank && lastCode === 'RATE_LIMIT'
        && bestSkip.until < (lastFailure.retryUntil ?? Infinity)) throw cooldownFailure(bestSkip)
    }
    if ('error' in lastFailure) throw lastFailure.error
    if (lastFailure.usage) yield lastFailure.usage
    yield lastFailure.chunk
  }

  /** Free keeps its own saved-key and public fallback policy. */
  private async *streamFreeAccounts(options: GenerateOptions, snapshot: OpencodeGoDispatchSnapshot, seq: number): AsyncIterable<StreamChunk> {
    const config = snapshot.config
    const streamPublic = () => this.requestExecutor.stream(options, { config, model: snapshot.model,
      provider: snapshot.catalog.provider, sessionId: snapshot.sessionId, apiKey: 'public' })
    if (!freeReusesSavedKeys(config)) {
      observe(() => this.options.onFreeCredentialWithheld?.({
        reason: 'unbound-free-endpoint', freeBaseURL: endpointOrigin(config.freeBaseURL),
      }))
      yield* streamPublic()
      return
    }
    const preferred = accountRefOf(config)
    const ordered = accountsOf(config).map(account => account.apiKeyEnv)
    const now = Date.now()
    const gateway = accountGateway(config, 'free')
    const usable = ordered.filter(ref => !this.accountHealth.cooldown(ref, gateway, now))
    const candidates = this.freeAccountCandidates(config, ordered, usable, options.signal)
    let candidate = await candidates.next()
    if (candidate.done) { yield* streamPublic(); return }
    let switchReason: GoAccountSwitch['reason'] | undefined
    let failedRef: string | undefined
    let publicFallback = false
    while (!candidate.done && !publicFallback) {
      const { ref, apiKey, credentialVersion, skippedRef } = candidate.value
      let emitted = false
      let usage: Extract<StreamChunk, { type: 'usage' }> | undefined
      let retry = false
      const retryFailure = async (failure: { code: string; providerRetryAfterMs?: number } | undefined): Promise<boolean> => {
        const reason = accountFallback({ failure, emitted, totalTokens: usage?.usage.totalTokens ?? 0,
          aborted: options.signal?.aborted === true, hasNext: true })
        const ttl = failure ? gatewayKeyRejectionTtlMs(failure) : undefined
        if (!emitted && !options.signal?.aborted && !usage?.usage.totalTokens && ttl !== undefined) {
          const rejectionReason = failure?.code === 'RATE_LIMIT' ? 'rate-limit' : failure?.code === 'QUOTA' ? 'quota' : 'credential'
          this.accountHealth.remember(ref, credentialVersion, gateway, ttl, rejectionReason)
        }
        if (!reason || !failure) return false
        if (config.autoSwitch) {
          const next = await candidates.next()
          if (!next.done) {
            switchReason ??= reason
            failedRef ??= ref
            candidate = next
            return true
          }
        }
        publicFallback = ['INVALID_CREDENTIAL', 'AUTH'].includes(failure.code)
        return publicFallback
      }
      const announce = (): void => {
        if (emitted) return
        const skippedMain = skippedRef === preferred ? this.accountHealth.cooldown(preferred, gateway) : undefined
        const replaced = skippedMain ? preferred : failedRef ?? skippedRef ?? preferred
        const notice: GoAccountSwitch | undefined = ref === preferred ? undefined : {
          fromRef: replaced, toRef: ref, at: Date.now(),
          reason: skippedMain?.reason ?? switchReason ?? this.accountHealth.cooldown(replaced, gateway)?.reason ?? 'credential',
        }
        observe(() => this.options.onAccountSettled?.({ seq, generation: snapshot.generation, config, ref, notice }))
        observe(() => this.options.onAccountSwitch?.(notice, config, seq))
      }
      try {
        for await (const chunk of this.requestExecutor.stream(options, {
          config: { ...config, apiKeyEnv: ref },
          model: snapshot.model, provider: snapshot.catalog.provider, sessionId: snapshot.sessionId,
          ...apiKey === undefined ? {} : { apiKey },
        })) {
          if (chunk.type === 'usage') { usage = chunk; continue }
          if (chunk.type === 'finish') {
            const failure = chunk.reason.kind === 'error' ? chunk.reason.failure : undefined
            if (await retryFailure(failure)) { retry = true; break }
            if (chunk.reason.kind === 'stop' || chunk.reason.kind === 'tool-calls' || chunk.reason.kind === 'max-tokens') announce()
            if (usage) yield usage
            yield chunk
            return
          }
          announce()
          emitted = true
          yield chunk
        }
        if (!retry) return
      } catch (error) {
        if (!await retryFailure(error instanceof LlmError ? error : undefined)) throw error
      }
    }
    if (publicFallback) yield* streamPublic()
  }

  private async *freeAccountCandidates(config: OpencodeGoConfig, ordered: readonly string[], usable: readonly string[], signal?: AbortSignal): AsyncGenerator<AccountCandidate> {
    const groups = config.autoSwitch ? [usable, ordered.filter(ref => !usable.includes(ref))] : [ordered]
    for (const refs of groups) {
      let found = false
      const skippedRef = refs === usable ? ordered.find(ref => !usable.includes(ref)) : undefined
      for (const ref of refs) {
        const credentialVersion = this.accountHealth.version(ref)
        let apiKey: string | undefined
        {
          // Dispose before yielding: inference must not consume a backup's preparation budget.
          using preparation = deadline(signal, config.requestPreparationTimeoutMs ?? DEFAULT_REQUEST_PREPARATION_TIMEOUT_MS, 'LLM_PREPARATION_TIMEOUT')
          try {
            apiKey = await waitWithSignal(() => this.options.resolveApiKey({ ...config, apiKeyEnv: ref }, preparation.signal), preparation.signal)
          } catch (error) {
            if (timeoutOf(preparation.signal, 'LLM_PREPARATION_TIMEOUT')) throw new LlmError('opencode-free credential preparation timeout', 'TIMEOUT', { cause: error })
            if (!(error instanceof LlmError) || !['MISSING_CREDENTIAL', 'INVALID_CREDENTIAL'].includes(error.code)) throw error
          }
        }
        if (!apiKey?.trim()) continue
        found = true
        yield { ref, apiKey, credentialVersion, skippedRef }
        if (!config.autoSwitch) return
      }
      // Revisit rejected keys only when every other saved key is unavailable.
      if (found) return
    }
  }

  /** A stored change outranks the gateway's last rejection of this reference. */
  forgetRejectedKey(ref: string, credentialChanged = true): void {
    if (!this.options.goAccountHealth || this.source === 'free') this.accountHealth.reconcile(this.options.config())
    this.accountHealth.forget(ref, credentialChanged)
  }
}
