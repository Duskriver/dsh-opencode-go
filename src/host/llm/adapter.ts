import {
  type OpencodeGoConfig,
  type OpencodeGoModelLimits,
  DEFAULT_REQUEST_PREPARATION_TIMEOUT_MS,
  DEFAULT_REQUEST_TIMEOUT_MS,
  isModelEnabled,
  accountsOf,
  assertProxyURL,
  defaultGoRetryPolicy,
} from '../../shared/contracts.ts'
import { nextCatalogMultiplierTransitionMs, type PriceMultiplier } from '../../shared/pricing.ts'
import { resolveActiveGoPlan, resolveModelCatalogBadge, type CatalogBadge } from '../../shared/model-badge.ts'
import { observe, OpencodeGoRequestExecutor, requestMaxTokens, type OpencodeGoRequestExecutorOptions } from './request.ts'
import {
  LlmError,
  resolveRetryPolicy,
  type ResolvedRetryPolicy,
  type GenerateOptions,
  type StreamChunk,
  LlmAdapter,
  ReasoningEffortId,
  type LlmModelInfo,
  type LlmResolvedModelInfo,
} from '@deepseek-ai/dsh-llm'
import type { ImageAttachmentRef, ImageRequestTarget } from '@deepseek-ai/dsh-attachment'
import { deadline, timeoutOf } from '@deepseek-ai/dsh-timeout'
import type { Api, Model } from '../../shared/sdk-types.ts'
import { requestImageTargetFor } from './images.ts'
import { ProxyTransport } from '../transport.ts'
import { reasoningChoices } from './reasoning.ts'
import {
  PROVIDER_ID,
  DISPLAY_NAME,
  OpencodeGoCatalog,
  type CatalogSnapshot,
  catalogGoModel,
  GoCatalogManager,
} from './catalog.ts'
import { createHash, randomUUID } from 'node:crypto'
import type { GoSessionRoute, GoAccountRouter } from '../accounts/index.ts'
import {
  accountCandidates, accountFallback, accountSettlement, finalAccountFailure, gatewayKeyRejectionTtlMs, GoAttemptSkipped,
  hasGoOutput, hasPositiveUsage, preferCooldown, preferFailure, sameAccountEndpoint,
  type AccountTrace, type AttemptFailure, type UsageChunk,
} from './failover.ts'
import { accountGateway, credentialFingerprint, GoAccountHealth, type GoCooldown } from '../accounts/health.ts'

const BADGE_CLOCK_MAX_DELAY_MS = 2_147_483_647

function assertGoProvider(provider: string): void {
  if (provider !== PROVIDER_ID) throw new LlmError('This provider cannot use the OpenCode Go route', 'NO_ADAPTER')
}

function assertGoNetwork(snapshot: OpencodeGoConfig, current: OpencodeGoConfig): void {
  if (snapshot.transport !== current.transport || accountGateway(snapshot) !== accountGateway(current) || assertProxyURL(snapshot.proxyURL) !== assertProxyURL(current.proxyURL)) {
    throw new LlmError('OpenCode Go endpoint or proxy changed; prepare the model call again', 'INVALID_PREPARED_CALL')
  }
  if (!current.enabled) throw new LlmError('OpenCode Go is disabled', 'NO_ADAPTER')
}

function withModelLimit(model: Model<Api>, limits: OpencodeGoModelLimits): Model<Api> {
  const limit = limits[model.id]
  if (limit == null) return model
  return {
    ...model,
    contextWindow: limit.contextWindow ?? model.contextWindow,
    maxTokens: limit.maxTokens ?? model.maxTokens,
    reasoningBudgetPresets: limit.thinkingBudgets ?? undefined,
  }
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
  accountRouter?: GoAccountRouter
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

  constructor(private readonly options: OpencodeGoAdapterOptions) {
    super()
    this.accountHealth = options.accountRouter?.health ?? new GoAccountHealth()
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

  override imageRequestTarget(_provider: string, _model: string, image: ImageAttachmentRef): ImageRequestTarget {
    const config = this.options.config()
    return requestImageTargetFor(image, {
      maxPixels: config.requestImagePixelBudget,
      maxBytes: config.requestImageMaxBytes,
    })
  }

  override async listModels(_provider: string): Promise<readonly LlmModelInfo[]> {
    const config = this.options.config()
    const snapshot = await this.catalogOf(config).snapshot()
    const listed = [...snapshot.models.values()]
      .filter(model => isModelEnabled({ id: model.id, ...snapshot.details.get(model.id) }, config.modelVisibility))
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

  override async prepareCall(provider: string, model: string, signal?: AbortSignal): Promise<{
    model: LlmResolvedModelInfo
    stream: (options: GenerateOptions) => AsyncIterable<StreamChunk>
  }> {
    assertGoProvider(provider)
    const generation = this.options.accountRouter?.capture() ?? 0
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
    yield* this.dispatch(options, ++this.callSeq)
  }

  private async *streamWithSnapshot(options: GenerateOptions, snapshot: OpencodeGoCallSnapshot): AsyncIterable<StreamChunk> {
    yield* this.dispatch(options, ++this.callSeq, snapshot)
  }

  private async *dispatch(options: GenerateOptions, seq: number, prepared?: OpencodeGoCallSnapshot): AsyncIterable<StreamChunk> {
    assertGoProvider(options.provider)
    if (prepared && options.model !== prepared.model.id) {
      throw new LlmError('OpenCode Go model changed; prepare the model call again', 'INVALID_PREPARED_CALL')
    }
    const captured = prepared ?? { generation: this.options.accountRouter?.capture() ?? 0, config: structuredClone(this.options.config()) }
    const routeSessionId = options.sessionId === undefined ? undefined : String(options.sessionId) || undefined
    const sessionId = opencodeSessionValue(routeSessionId)
    using whole = deadline(options.signal, captured.config.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS, 'LLM_REQUEST_TIMEOUT')
    try {
      whole.signal.throwIfAborted()
      const routeConfig = structuredClone(this.options.config())
      assertGoNetwork(captured.config, routeConfig)
      const generation = this.options.accountRouter?.capture() ?? 0
      const sessionAccount = routeSessionId
        ? this.options.accountRouter?.session(routeSessionId, routeConfig, options) : undefined
      const snapshot = prepared ?? {
        generation: captured.generation,
        ...await this.modelSnapshot(options.model, whole.signal, captured.config),
      }
      const call = { ...snapshot, generation, sessionId, routeSessionId, sessionAccount }
      const request = { ...options, signal: whole.signal }
      const stream = this.streamGoAccounts(request, call, routeConfig, seq,
        !options.purpose && (!routeSessionId || this.options.accountRouter?.canSettleSession(routeSessionId, options) !== false))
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
    const gateway = accountGateway(snapshot.config)
    const { sessionAccount: session, routeSessionId } = snapshot
    const pool = session?.source === 'subagent-pool' ? this.accountHealth.pool(routeConfig).eligibleRefs : []
    const { pooled, preferred, roster, fallback, ordered } = accountCandidates(routeConfig, session, pool)
    const attemptedKeys = new Set<string>()
    let bestCooldown: GoCooldown | undefined
    let trace: AccountTrace | undefined
    let failure: AttemptFailure | undefined

    const check = (ref: string, version?: number, fingerprint?: string, replay = false): void => {
      options.signal?.throwIfAborted()
      const current = this.options.config()
      assertGoNetwork(snapshot.config, current)
      if (session && routeSessionId && this.options.accountRouter?.isSessionCurrent(routeSessionId, session.revision) === false) {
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
        const skipped = this.accountHealth.cooldown(ref, gateway, now)
          ?? session?.cooldowns?.find(entry => entry.ref === ref)?.cooldown
        bestCooldown = preferCooldown(bestCooldown, skipped)
      }
    }

    for (const ref of ordered) {
      let usage: UsageChunk | undefined
      let billed = false
      let emitted = false
      let announced = false
      const pendingBlocks: StreamChunk[] = []
      let fingerprint: string | undefined
      let sent = false
      let version: number | undefined
      let retry = false
      const reject = (failure: LlmError['failure']): boolean => {
        const reason = accountFallback({ failure, emitted, billed, aborted: options.signal?.aborted === true })
        if (!reason) return false
        const ttl = gatewayKeyRejectionTtlMs(failure)
        const current = this.options.config()
        if (version !== undefined && ttl !== undefined && sameAccountEndpoint(current, snapshot.config, ref, roster.get(ref))) {
          this.accountHealth.remember(ref, version, gateway, ttl, reason)
        }
        trace ??= { fromRef: ref, reason }
        return fallback
      }
      const announce = (): void => {
        if (!settle || announced || options.signal?.aborted) return
        announced = true
        observe(() => this.options.accountRouter?.settle(accountSettlement(
          snapshot, { seq, config: routeConfig, ref, credentialVersion: version }, ref !== preferred ? trace : undefined, Date.now(),
        )))
      }
      try {
        check(ref)
        version = this.accountHealth.version(ref)
        const candidateVersion = version
        for await (const chunk of this.requestExecutor.stream(options, {
          // Model limits are prepared, but credential lookup must use the roster that selected this ref.
          config: { ...snapshot.config, accounts: routeConfig.accounts, apiKeyEnv: ref },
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
            const positive = hasPositiveUsage(chunk.usage)
            if (positive || !billed) usage = chunk
            billed ||= positive
            continue
          }
          if (chunk.type === 'finish') {
            if (chunk.reason.kind === 'error' && reject(chunk.reason.failure)) {
              failure = preferFailure(failure, { chunk, usage }, Date.now())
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
          if (typeof error.reason === 'object') bestCooldown = preferCooldown(bestCooldown, error.reason.cooldown)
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
        failure = preferFailure(failure, { error }, Date.now())
      }
    }
    options.signal?.throwIfAborted()
    const result = finalAccountFailure(failure, bestCooldown, !!session?.primaryRemoved && !routeConfig.autoSwitch, Date.now())
    if ('error' in result) throw result.error
    if (result.usage) yield result.usage
    yield result.chunk
  }

  forgetRejectedKey(ref: string, credentialChanged = true): void {
    if (!this.options.accountRouter) this.accountHealth.reconcile(this.options.config())
    if (credentialChanged) this.closeAccount(ref)
    this.accountHealth.forget(ref, credentialChanged)
  }
}
