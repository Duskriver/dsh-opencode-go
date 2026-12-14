import { LlmError, attributionHeaders, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { deadline, idleWatchdog, timeoutOf } from '@deepseek-ai/dsh-timeout'
import { DEFAULT_REQUEST_PREPARATION_TIMEOUT_MS, type OpencodeGoConfig, type OpencodeGoModelLimits } from '../../shared/contracts.ts'
import type { Api, Model } from '../../shared/sdk-types.ts'
import { GatewayDiagnostics, waitWithSignal, type ProxyTransport } from '../transport.ts'
import { toContext, toStreamChunks } from './conversion.ts'
import { imageContextForRequest, type OpencodeGoImageAccess } from './images.ts'
import { ambiguousDelivery, Inference, type SocketSettings } from './inference.ts'
import { reasoningIntent, resolveReasoningLevel } from './reasoning.ts'
import { contextBudget } from './replay.ts'

const DEFAULT_MAX_TOKENS = 65_536

export function observe(observer: (() => void) | undefined): void {
  if (observer === undefined) return
  try { observer() } catch {}
}

export function requestMaxTokens(
  model: { id: string; maxTokens: number },
  limits: OpencodeGoModelLimits,
  requested?: number,
): number | undefined {
  const configured = limits[model.id]?.maxTokens ?? undefined
  const allowance = configured === undefined ? requested : Math.min(requested ?? configured, configured)
  return allowance ?? (model.maxTokens > DEFAULT_MAX_TOKENS ? DEFAULT_MAX_TOKENS : undefined)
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
    const maxTokens = requestMaxTokens(model, config.modelLimits, options.maxTokens)
    const reasoning = resolveReasoningLevel(model, options.reasoningEffort, reason => observe(() => this.options.onModelWarning?.({ model: model.id, reason })))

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
      const imageRequest = imageContextForRequest(options.messages, model, config, this.options.imageAccess)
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
      const intent = reasoningIntent(model, reasoning, reason => observe(() => this.options.onModelWarning?.({ model: model.id, reason })))
      const events = this.inference.stream({
        ...snapshot, apiKey, context, delivery, intent, signal: watchdog.signal, beforeSend,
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
