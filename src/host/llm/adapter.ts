import {
  type OpencodeGoConfig,
  accountAllowsBalance,
  accountModeOf,
  DEFAULT_REQUEST_PREPARATION_TIMEOUT_MS,
  DEFAULT_REQUEST_TIMEOUT_MS,
  isConsoleGatewayURL,
  isModelEnabled,
  modelDefaultEffortOf,
  assertProxyURL,
  effectiveContextWindow,
  ownEntry,
  resolveGoRetryPolicyInput,
} from '../../shared/contracts.ts'
import { isFreePrice, nextCatalogMultiplierTransitionMs, resolveModelCatalogBadge, type CatalogBadge, type PriceMultiplier } from '../../shared/pricing.ts'
import { observe, OpencodeGoRequestExecutor, type OpencodeGoRequestExecutorOptions } from './request.ts'
import {
  LlmError,
  RETRY_CODE_CHOICES,
  resolveRetryPolicy,
  type ResolvedRetryPolicy,
  type GenerateOptions,
  type StreamChunk,
  LlmAdapter,
  ReasoningEffortId,
  type LlmModelInfo,
  type LlmResolvedModelInfo,
} from '@deepseek-ai/dsh-llm'
import { deadline, MAX_TIMER_DELAY_MS, timeoutOf } from '@deepseek-ai/dsh-timeout'
import type { ImageAttachmentRef, ImageRequestTarget } from '@deepseek-ai/dsh-attachment'
import { imageTarget } from './image-policy.ts'
import type { DirectoryModel } from './directory.ts'
import { ProxyTransport } from '../transport.ts'
import {
  PROVIDER_ID,
  DISPLAY_NAME,
  OpencodeGoCatalog,
  type CatalogSnapshot,
  catalogGoModel,
  GoCatalogManager,
} from './catalog.ts'
import { createHash, randomUUID } from 'node:crypto'
import { createGoAccountRouter, GoAccountManager, type GoSessionRoute, type GoAccountRouter } from '../accounts/index.ts'
import {
  accountCandidates, accountFallback, accountSettlement, finalAccountFailure, gatewayKeyRejectionTtlMs, GoAttemptSkipped,
  hasGoOutput, hasPositiveUsage, preferCooldown, preferFailure, sameAccountEndpoint,
  type AccountCooldownSkip, type AccountTrace, type AttemptFailure, type UsageChunk,
} from './failover.ts'
import { accountGateway, credentialFingerprint, GoAccountHealth } from '../accounts/health.ts'
import type { AllowancePreflightResult } from '../usage.ts'

function assertGoProvider(provider: string): void {
  if (provider !== PROVIDER_ID) throw new LlmError('This provider cannot use the OpenCode Go route', 'NO_ADAPTER')
}

function assertGoNetwork(snapshot: OpencodeGoConfig, current: OpencodeGoConfig): void {
  if (snapshot.transport !== current.transport || accountGateway(snapshot) !== accountGateway(current) || assertProxyURL(snapshot.proxyURL) !== assertProxyURL(current.proxyURL)) {
    throw new LlmError('OpenCode Go endpoint or proxy changed; prepare the model call again', 'INVALID_PREPARED_CALL')
  }
  if (!current.enabled) throw new LlmError('OpenCode Go is disabled', 'NO_ADAPTER')
}

interface OpencodeGoAdapterOptions extends OpencodeGoRequestExecutorOptions {
  transport?: ProxyTransport
  catalog?: (config: OpencodeGoConfig) => OpencodeGoCatalog
  config: () => OpencodeGoConfig
  onFallback?: (detail: { url: string; error: unknown; kept: number }) => void
  onOmitted?: (ids: readonly string[]) => void
  onCatalogWarning?: (warning: string) => void
  onCatalogRefresh?: () => void
  onBadgeStale?: () => void
  accountRouter?: GoAccountRouter
  preflightAllowance?: (ref: string, signal?: AbortSignal) => Promise<AllowancePreflightResult>
}

interface OpencodeGoModelSnapshot {
  config: OpencodeGoConfig
  model: DirectoryModel
  /** Catalog window tightened by the per-model override for DSH metadata and compaction. */
  contextWindow: number
}

interface OpencodeGoDispatchSnapshot extends OpencodeGoModelSnapshot {
  generation: number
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
  private readonly poolRouter: GoAccountRouter

  private callSeq = 0

  private badgeClock: ReturnType<typeof setTimeout> | undefined
  private badgeSchedules: readonly (readonly PriceMultiplier[] | undefined)[] = []

  constructor(private readonly options: OpencodeGoAdapterOptions) {
    super()
    this.accountHealth = options.accountRouter?.health ?? new GoAccountHealth()
    this.poolRouter = options.accountRouter ?? createGoAccountRouter(
      new GoAccountManager(options.config, { warn: () => {} }, this.accountHealth),
    )
    this.ownsTransport = options.transport === undefined
    this.transport = options.transport ?? new ProxyTransport()
    this.requestExecutor = new OpencodeGoRequestExecutor(options, this.transport)
    if (options.catalog) {
      this.resolveCatalog = options.catalog
    } else {
      const catalogs = new GoCatalogManager({
        transport: this.transport, onFallback: options.onFallback, onOmitted: options.onOmitted,
        onRefresh: options.onCatalogRefresh, onWarning: options.onCatalogWarning,
      })
      this.resolveCatalog = config => catalogs.forConfig(config)
    }
  }

  override imageRequestTarget(_provider: string, _model: string, image: ImageAttachmentRef): ImageRequestTarget {
    return imageTarget(image)
  }

  async dispose(): Promise<void> {
    if (this.badgeClock !== undefined) clearTimeout(this.badgeClock)
    this.badgeClock = undefined
    await Promise.all([
      this.ownsTransport ? this.transport.dispose() : Promise.resolve(),
      this.requestExecutor.dispose(),
    ])
  }

  clearImageLimits(session: string): void { this.requestExecutor.imageLimits.clearSession(opencodeSessionValue(session)) }
  drainSession(session: string): void { this.requestExecutor.inference.drainSession(opencodeSessionValue(session)) }
  closeSession(session: string): void {
    this.clearImageLimits(session)
    this.requestExecutor.inference.closeSession(opencodeSessionValue(session))
  }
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
    const policy = resolveRetryPolicy(resolveGoRetryPolicyInput(config.retryPolicy), 'llm-opencode-go.retryPolicy')
    if (accountModeOf(config) !== 'single') return policy
    // DSH's "always" policy includes quota failures and has no exclusions.
    // Keep retrying transient errors, but never schedule a retry on exhausted quota.
    const codes = policy.mode === 'always' ? RETRY_CODE_CHOICES : policy.retryableCodes
    const retryableCodes = Object.freeze(codes.filter(code => code !== 'QUOTA'))
    return Object.freeze({
      ...policy, mode: 'normal' as const, retryableCodes,
      maxRetries: policy.mode === 'always' ? Number.MAX_SAFE_INTEGER : retryableCodes.length ? policy.maxRetries : 0,
    })
  }

  override async listModels(_provider: string): Promise<readonly LlmModelInfo[]> {
    const config = this.options.config()
    const snapshot = await this.catalogOf(config).snapshot()
    const listed = [...snapshot.models.values()]
      .filter(model => isModelEnabled({ id: model.id, ...snapshot.details.get(model.id) }, config))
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
    ((model: DirectoryModel) => { badge: CatalogBadge } | undefined) | undefined {
    if (config.showModelMultiplier === false) return undefined
    const nowMs = Date.now()
    return model => {
      const badge = resolveModelCatalogBadge({ model: catalogGoModel(snapshot, model), nowMs })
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
    }, Math.min(Math.max(1_000, next - Date.now() + 50), MAX_TIMER_DELAY_MS))
    clock.unref()
  }

  override async resolveModel(
    _provider: string,
    model: string,
    signal?: AbortSignal,
  ): Promise<LlmResolvedModelInfo> {
    const snapshot = await this.modelSnapshot(model, signal)
    return this.modelInfo(snapshot)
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
    return {
      config, model: resolved,
      contextWindow: effectiveContextWindow(resolved.contextWindow, ownEntry(config.modelContextWindows, model)) ?? resolved.contextWindow,
    }
  }

  override async prepareCall(provider: string, model: string, signal?: AbortSignal): Promise<{
    model: LlmResolvedModelInfo
    stream: (options: GenerateOptions) => AsyncIterable<StreamChunk>
  }> {
    assertGoProvider(provider)
    const snapshot = await this.modelSnapshot(model, signal)
    return {
      model: this.modelInfo(snapshot),
      stream: options => this.dispatch(options, snapshot),
    }
  }

  private modelInfo(snapshot: OpencodeGoModelSnapshot): LlmResolvedModelInfo {
    const { model, config } = snapshot
    const efforts = model.efforts.map(id => ({ id: ReasoningEffortId(id), name: id }))
    const defaultEffort = modelDefaultEffortOf(model, config)
    return {
      provider: PROVIDER_ID,
      id: model.id,
      name: model.name,
      inputModalities: [...model.input],
      context: { contextWindow: snapshot.contextWindow },
      ...efforts.length ? {
        reasoning: {
          efforts,
          ...defaultEffort === undefined ? {} : { defaultEffort: ReasoningEffortId(defaultEffort) },
        },
      } : {},
    }
  }

  override stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    return this.dispatch(options)
  }

  private async *dispatch(options: GenerateOptions, prepared?: OpencodeGoModelSnapshot): AsyncIterable<StreamChunk> {
    assertGoProvider(options.provider)
    if (prepared && options.model !== prepared.model.id) {
      throw new LlmError('OpenCode Go model changed; prepare the model call again', 'INVALID_PREPARED_CALL')
    }
    const seq = ++this.callSeq
    let routeConfig = structuredClone(this.options.config())
    const config = prepared?.config ?? routeConfig
    const routeSessionId = options.sessionId === undefined ? undefined : String(options.sessionId) || undefined
    const sessionId = opencodeSessionValue(routeSessionId)
    using whole = deadline(options.signal, config.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS, 'LLM_REQUEST_TIMEOUT')
    try {
      whole.signal.throwIfAborted()
      assertGoNetwork(config, routeConfig)
      const snapshot = prepared ?? await this.modelSnapshot(options.model, whole.signal, config)
      whole.signal.throwIfAborted()
      routeConfig = structuredClone(this.options.config())
      assertGoNetwork(config, routeConfig)
      // No await between choosing a new binding and reserving its first attempt.
      const generation = this.poolRouter.capture()
      const sessionAccount = routeSessionId ? this.poolRouter.session(routeSessionId, routeConfig, options) : undefined
      const call = { ...snapshot, generation, sessionId, routeSessionId, sessionAccount }
      const request = { ...options, signal: whole.signal }
      yield* this.streamGoAccounts(request, call, routeConfig, seq)
    } catch (error) {
      if (error instanceof LlmError && (error.code === 'AMBIGUOUS_DELIVERY' || error.code === 'STREAM_CLOSED')) throw error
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
    routeConfig: OpencodeGoConfig, seq: number,
  ): AsyncIterable<StreamChunk> {
    const gateway = accountGateway(snapshot.config)
    const { sessionAccount: session, routeSessionId } = snapshot
    const settle = !options.purpose
    if (accountModeOf(routeConfig) === 'single' && routeConfig.accounts.length
      && !routeConfig.accounts.some(account => account.id === routeConfig.singleAccountId)) {
      throw new LlmError('Select an account in OpenCode Go settings before sending a message', 'MISSING_CREDENTIAL')
    }
    // Free models and Console pay-as-you-go bypass Go plan allowance gating.
    const checkAllowance = !isFreePrice(snapshot.model.price) && !isConsoleGatewayURL(gateway)
    // Single-account mode never defers keys to a second pass.
    const preferAllowance = accountModeOf(routeConfig) !== 'single' && checkAllowance
    const pool = this.accountHealth.candidates(routeConfig, gateway, preferAllowance)
    const { preferred, roster, ordered } = accountCandidates(routeConfig, session, pool)
    let accountAttempt = 0
    const attemptedKeys = new Set<string>()
    let bestCooldown: AccountCooldownSkip | undefined
    let trace: AccountTrace | undefined
    let failure: AttemptFailure | undefined

    const remaining = new Set(ordered)
    const deferred = new Set<string>()
    let usingDeferred = false
    const check = (ref: string, version?: number, fingerprint?: string, replay = false): void => {
      options.signal?.throwIfAborted()
      const current = this.options.config()
      assertGoNetwork(snapshot.config, current)
      if (accountModeOf(current) !== accountModeOf(routeConfig)
        || (accountModeOf(current) === 'single' && current.singleAccountId !== routeConfig.singleAccountId)) {
        throw new LlmError('OpenCode Go routing changed; prepare the model call again', 'INVALID_PREPARED_CALL')
      }
      if (session && session.revision > 0 && routeSessionId && !this.poolRouter.isSessionCurrent(routeSessionId, session.revision)) {
        throw new LlmError('OpenCode Go session account changed; prepare the model call again', 'INVALID_PREPARED_CALL')
      }
      const live = current.accounts.find(account => account.apiKeyEnv === ref)
      if (!live || roster.get(ref) !== live.id || !this.accountHealth.canRoute(current, ref)
        || version !== undefined && !this.accountHealth.isCurrent(ref, version)) throw new GoAttemptSkipped('missing')
      const now = Date.now()
      const cooldown = this.accountHealth.cooldown(ref, gateway, now, fingerprint)
      if (cooldown) throw new GoAttemptSkipped({ cooldown })
      if (!replay && fingerprint && attemptedKeys.has(fingerprint)) throw new GoAttemptSkipped('duplicate')
      if (!replay && checkAllowance) {
        if (!accountAllowsBalance(live)) {
          const until = this.accountHealth.load.exhaustedUntil(ref, now)
          if (until !== undefined) {
            throw new GoAttemptSkipped({ cooldown: { until, reason: 'quota', balanceBlocked: true } })
          }
        } else if (preferAllowance && !usingDeferred && this.accountHealth.load.exhausted(ref, now)) {
          // A full Go allowance can still be accepted by the gateway using Console balance.
          throw new GoAttemptSkipped('deferred')
        }
      }
    }

    const balanceAllowed = new Set(routeConfig.accounts.filter(accountAllowsBalance).map(account => account.apiKeyEnv))
    while (remaining.size || deferred.size) {
      usingDeferred = !remaining.size
      const active = usingDeferred ? deferred : remaining
      const ref = preferred && active.has(preferred)
        ? preferred
        : this.accountHealth.order([...active], gateway, Date.now(), preferAllowance, balanceAllowed)[0]!
      active.delete(ref)
      // A deferred binding gets its own attempt. Its actual rejection decides whether to rebind.
      if (usingDeferred && ref === preferred) trace = undefined
      let usage: UsageChunk | undefined
      let billed = false
      let emitted = false
      let outputStarted = false
      let announced = false
      const pendingBlocks: StreamChunk[] = []
      let fingerprint: string | undefined
      let sent = false
      let version: number | undefined
      let retry = false
      // Use the same instant for the cooldown and the gateway failure's retry deadline.
      const reject = (failure: LlmError['failure'], now: number): boolean => {
        const reason = accountFallback({ failure, emitted: emitted || outputStarted, billed, aborted: options.signal?.aborted === true })
        if (!reason) return false
        const ttl = gatewayKeyRejectionTtlMs(failure)
        const current = this.options.config()
        if (version !== undefined && ttl !== undefined && sameAccountEndpoint(current, snapshot.config, ref, roster.get(ref))) {
          this.accountHealth.remember(ref, version, gateway, ttl, reason, fingerprint, now)
        }
        trace ??= { fromRef: ref, reason }
        return true
      }
      const announce = (): void => {
        if (!settle || announced || options.signal?.aborted) return
        announced = true
        observe(() => this.poolRouter.settle(accountSettlement(
          snapshot, { seq, config: routeConfig, ref, credentialVersion: version }, ref !== preferred ? trace : undefined, Date.now(),
        )))
      }
      let release: (() => void) | undefined
      try {
        check(ref)
        const liveAccount = this.options.config().accounts.find(account => account.apiKeyEnv === ref)
        if (
          checkAllowance
          && this.options.preflightAllowance
          && !accountAllowsBalance(liveAccount)
          && !this.accountHealth.load.hasFreshQuota(ref, Date.now())
        ) {
          const preflightVersion = this.accountHealth.version(ref)
          const preflight = await this.options.preflightAllowance(ref, options.signal)
          options.signal?.throwIfAborted()
          if (preflight.status === 'ok') {
            const current = this.options.config()
            if (this.accountHealth.isCurrent(ref, preflightVersion)
              && sameAccountEndpoint(current, snapshot.config, ref, roster.get(ref))
              && (this.accountHealth.credentialState(ref) === 'unknown' || this.accountHealth.hasKey(ref, preflight.key))) {
              if (this.accountHealth.credentialState(ref) === 'unknown') {
                this.accountHealth.noteAttemptKey(ref, preflightVersion, credentialFingerprint(preflight.key))
              }
              this.accountHealth.load.update(ref, preflight.usage)
            }
          } else if (preflight.status === 'no-go-subscription') {
            const now = Date.now()
            const noSubError = new LlmError(
              'This account has no active OpenCode Go subscription. Switch Gateway mode to “Console balance” in settings if you only want to use Console balance.',
              'QUOTA',
            )
            const current = this.options.config()
            const preflightFingerprint = preflight.key ? credentialFingerprint(preflight.key) : undefined
            if (sameAccountEndpoint(current, snapshot.config, ref, roster.get(ref))) {
              this.accountHealth.remember(
                ref, preflightVersion, gateway, gatewayKeyRejectionTtlMs(noSubError.failure)!, 'quota', preflightFingerprint, now,
              )
            }
            trace ??= { fromRef: ref, reason: 'quota' }
            failure = preferFailure(failure, { error: noSubError }, now)
            continue
          }
          check(ref)
        }
        release = this.accountHealth.load.reserve(ref, settle ? routeSessionId : undefined)
        version = this.accountHealth.version(ref)
        const candidateVersion = version
        for await (const chunk of this.requestExecutor.stream(options, {
          // Model limits are prepared, but credential lookup must use the roster that selected this ref.
          config: { ...snapshot.config, accounts: routeConfig.accounts, apiKeyEnv: ref },
          model: snapshot.model,
          accountAttempt: ++accountAttempt, credentialVersion: candidateVersion, sessionId: snapshot.sessionId,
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
          onOutputStarted: () => { outputStarted = true },
        })) {
          options.signal?.throwIfAborted()
          if (chunk.type === 'usage') {
            const positive = hasPositiveUsage(chunk.usage)
            if (positive || !billed) usage = chunk
            billed ||= positive
            continue
          }
          if (chunk.type === 'finish') {
            const now = Date.now()
            if (chunk.reason.kind === 'error' && reject(chunk.reason.failure, now)) {
              failure = preferFailure(failure, { chunk, usage }, now)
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
        if (error instanceof LlmError && (error.code === 'AMBIGUOUS_DELIVERY' || error.code === 'STREAM_CLOSED')) throw error
        options.signal?.throwIfAborted()
        if (error instanceof GoAttemptSkipped) {
          if (error.reason === 'deferred') {
            deferred.add(ref)
            if (ref === preferred) trace ??= { fromRef: ref, reason: 'quota' }
            continue
          }
          if (typeof error.reason === 'object') bestCooldown = preferCooldown(bestCooldown, error.reason.cooldown)
          if (ref === preferred && error.reason !== 'duplicate') {
            trace ??= { fromRef: ref, reason: error.reason === 'missing' ? 'credential' : error.reason.cooldown.reason }
          }
          continue
        }
        const now = Date.now()
        if (!(error instanceof LlmError) || !reject(error.failure, now)) {
          yield* pendingBlocks
          if (usage) yield usage
          throw error
        }
        failure = preferFailure(failure, { error }, now)
      } finally { release?.() }
    }
    options.signal?.throwIfAborted()
    const result = finalAccountFailure(failure, bestCooldown, Date.now())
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
