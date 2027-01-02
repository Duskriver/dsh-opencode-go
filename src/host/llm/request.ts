import { LlmError, attributionHeaders, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { deadline, idleWatchdog, timeoutOf } from '@deepseek-ai/dsh-timeout'
import { DEFAULT_REQUEST_PREPARATION_TIMEOUT_MS, modelDefaultEffortOf, type OpencodeGoConfig } from '../../shared/contracts.ts'
import type { DirectoryModel } from './directory.ts'
import { waitWithSignal, type ProxyTransport } from '../transport.ts'
import { toContext, toStreamChunks } from './conversion.ts'
import { hasGoOutput, hasPositiveUsage } from './failover.ts'
import { ImageProcessor } from './image-processor.ts'
import { ImageLimits, type ImageRejection } from './image-limits.ts'
import { imageContextForRequest, type OpencodeGoImageAccess } from './images.ts'
import { ambiguousDelivery, Inference, type SocketSettings } from './inference.ts'
import { TransportTiming } from './timing.ts'
import { executionApi, isResponsesApi, RESPONSES_MIN_OUTPUT_TOKENS, selectTransport } from './transport-policy.ts'
import { contextBudget } from './replay.ts'

const CONTEXT_MARGIN = 4_096
const TITLE_OUTPUT_RESERVE = 1024

function titleEffort(model: DirectoryModel): string | undefined {
  if (model.disableThinking) return 'off'
  const levels = ['off', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
  return levels.find(level => model.efforts.includes(level)) ?? model.efforts[0]
}

export function observe(observer: (() => void) | undefined): void {
  if (observer === undefined) return
  try { observer() } catch {}
}

export interface OpencodeGoRequestExecutorOptions {
  sockets?: SocketSettings
  resolveApiKey: (config: OpencodeGoConfig, signal?: AbortSignal) => Promise<string | undefined>
  imageAccess?: OpencodeGoImageAccess
  onTiming?: (record: string) => void
  onReplayDegrade?: (reason: string) => void
}

interface OpencodeGoRequestSnapshot {
  config: OpencodeGoConfig
  model: DirectoryModel
  accountAttempt: number
  credentialVersion: number
  sessionId: string
  checkApiKey: (key: string) => void
  beforeSend: () => void
  onOutputStarted?: () => void
}

export class OpencodeGoRequestExecutor {
  readonly inference: Inference
  readonly imageLimits = new ImageLimits()
  private readonly processor = new ImageProcessor()

  constructor(
    private readonly options: OpencodeGoRequestExecutorOptions,
    private readonly transport: ProxyTransport,
  ) {
    this.inference = new Inference(transport, options.sockets)
  }

  async dispose(): Promise<void> { await Promise.all([this.inference.dispose(), this.processor.dispose()]) }

  async *stream(options: GenerateOptions, snapshot: OpencodeGoRequestSnapshot): AsyncIterable<StreamChunk> {
    const { config, model, sessionId } = snapshot
    const title = options.purpose === 'session-title'
    const thinkingBudget = title ? model.titleThinkingBudget : undefined
    const requested = options.maxTokens ?? (title ? TITLE_OUTPUT_RESERVE + (thinkingBudget ?? 0) : undefined)
    const effort = options.reasoningEffort ?? (title ? titleEffort(model) : modelDefaultEffortOf(model, config))
    if (options.reasoningEffort !== undefined && !model.efforts.includes(options.reasoningEffort)) {
      throw new LlmError(`opencode-go model "${model.id}" does not support reasoning effort "${effort}"`, 'UNSUPPORTED_REASONING_EFFORT')
    }

    const budget = contextBudget(options)
    const reservedMaxTokens = requested === undefined ? undefined : Math.min(requested, model.maxTokens)
    const usesResponses = isResponsesApi(model.api)
    const minRoom = usesResponses ? Math.min(RESPONSES_MIN_OUTPUT_TOKENS, model.maxTokens) : 1
    // Keep upstream request protection and gateway error diagnostics anchored to the model's real catalog capacity.
    const room = Math.max(minRoom, model.contextWindow - budget.tokens - CONTEXT_MARGIN)
    const maxTokens = Math.min(reservedMaxTokens ?? model.maxTokens, room)
    if (usesResponses && maxTokens < RESPONSES_MIN_OUTPUT_TOKENS) {
      throw new LlmError(
        title ? 'OpenAI Responses needs a title output budget of at least 16 tokens'
          : 'OpenAI Responses needs an output budget of at least 16 tokens',
        'INVALID_REQUEST',
      )
    }
    if (title && thinkingBudget !== undefined && maxTokens < thinkingBudget + TITLE_OUTPUT_RESERVE) {
      throw new LlmError('Insufficient title output budget for mandatory thinking', 'INVALID_REQUEST')
    }
    const choice = selectTransport(config, model, {
      stableSession: Boolean(options.sessionId?.trim() && !options.purpose),
      maxTokens, effort, thinkingBudget,
      hasStop: Boolean(options.stop?.length),
    })
    const circuitReason = choice.transport === 'websocket' ? this.inference.wsCircuitOpen(config) : undefined
    const consumer = new AbortController()
    const upstream = options.signal === undefined
      ? consumer.signal
      : AbortSignal.any([options.signal, consumer.signal])
    using watchdog = idleWatchdog(upstream, config.streamIdleTimeoutMs, 'LLM_STREAM_IDLE_TIMEOUT')
    using preparation = deadline(watchdog.signal, config.requestPreparationTimeoutMs ?? DEFAULT_REQUEST_PREPARATION_TIMEOUT_MS, 'LLM_PREPARATION_TIMEOUT')
    const timing = this.options.onTiming ? new TransportTiming() : undefined
    if (timing && circuitReason !== undefined) {
      timing.wsCircuitOpen = true
      timing.wsFallback = circuitReason
    }
    let outcome = 'interrupted'
    let timedOutOutcome = false
    let outputStarted = false
    const delivery = {
      wsPending: false,
      get outputStarted() { return outputStarted },
      set outputStarted(value: boolean) {
        if (value && !outputStarted) {
          outputStarted = true
          snapshot.onOutputStarted?.()
        }
      },
    }
    let sendRejection: { error: unknown } | undefined

    try {
      const apiKey = await waitWithSignal(
        () => this.options.resolveApiKey(config, preparation.signal), preparation.signal,
      )
      if (!apiKey) throw new LlmError('llm-opencode-go: no credential resolved for the route', 'MISSING_CREDENTIAL')
      snapshot.checkApiKey(apiKey)
      const cooldown = options.purpose ? undefined : this.inference.chatCooldown(snapshot, apiKey)
      const transport = circuitReason || cooldown ? 'http' : choice.transport
      const effectiveApi = executionApi(model.api, transport)
      if (timing && cooldown && !circuitReason && choice.transport === 'websocket') {
        timing.wsSessionCooldown = true
        timing.wsFallback = cooldown
      }
      const limits = this.imageLimits.forRequest(sessionId, model, transport)
      const imageRequest = imageContextForRequest(options.messages, model, this.processor, limits, this.options.imageAccess)
      const onReplayDegrade = this.options.onReplayDegrade === undefined ? undefined
        : (reason: string): void => { observe(() => this.options.onReplayDegrade?.(reason)) }
      let projectedApi = effectiveApi
      let projectedTransport = transport
      const projectContext = async (nextTransport: 'http' | 'websocket', failure?: ImageRejection) => {
        const nextApi = executionApi(model.api, nextTransport)
        if (!imageRequest) {
          if (nextApi === projectedApi) return undefined
          const next = await toContext({ ...options, signal: watchdog.signal }, nextApi, undefined, onReplayDegrade)
          projectedApi = nextApi
          projectedTransport = nextTransport
          return next
        }
        if (imageRequest.limits?.transport !== nextTransport) {
          imageRequest.limits = this.imageLimits.forRequest(sessionId, model, nextTransport)
        }
        const sent = imageRequest.sent
        if (failure && (!sent || !imageRequest.limits.recover(failure, sent))) return undefined
        if (!failure && nextApi === projectedApi && nextTransport === projectedTransport) return undefined
        const next = await toContext({ ...options, signal: watchdog.signal }, nextApi, imageRequest, onReplayDegrade)
        if (failure && sent && imageRequest.sent!.count >= sent.count) return undefined
        projectedApi = nextApi
        projectedTransport = nextTransport
        return next
      }
      const context = await waitWithSignal(() => toContext({ ...options, signal: preparation.signal },
        effectiveApi, imageRequest, onReplayDegrade), preparation.signal)
      preparation[Symbol.dispose]()
      watchdog.signal.throwIfAborted()
      const diagnostics = {
        provider: String(options.provider), model: model.id, apiKey, baseURL: config.baseURL, proxyURL: config.proxyURL,
        contextWindow: model.contextWindow, maxTokens, estimatedContextTokens: budget.tokens,
        reservedMaxTokens,
        inputChars: budget.chars, signal: watchdog.signal,
      }
      const fetch = this.transport.forInference(model.baseURL, config.proxyURL)
      const beforeSend = (): void => {
        try { snapshot.beforeSend() } catch (error) {
          sendRejection = { error }
          throw error
        }
      }
      const execution = { api: effectiveApi }
      const events = this.inference.stream({
        timing, config, model, apiKey, credentialVersion: snapshot.credentialVersion,
        context,
        execution,
        budget: { contextWindow: model.contextWindow, reservedMaxTokens, estimatedContextTokens: budget.tokens },
        delivery, effort, thinkingBudget, signal: watchdog.signal, beforeSend,
        transport,
        projectContext,
        maxTokens,
        sessionId,
        headers: { ...attributionHeaders(), 'x-opencode-session': sessionId },
        temperature: options.temperature, stop: options.stop,
        fetch: (input, init) => {
          beforeSend()
          if (!timing) return fetch(input, init)
          timing.httpSend(init?.body)
          return fetch(input, init).then(value => {
            timing.headers(value.status)
            return value
          })
        },
      })
      const iterator = toStreamChunks(events, () => execution.api, diagnostics)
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
          if (timing && chunk.type === 'usage' && hasPositiveUsage(chunk.usage)) timing.positiveUsage = true
          if (!outputStarted && chunk.type !== 'finish' && chunk.type !== 'usage' && hasGoOutput(chunk)) {
            delivery.outputStarted = true
          }
          if (chunk.type === 'text-delta' && chunk.text) timing?.mark('text')
          if (chunk.type === 'finish') {
            if (outputStarted && chunk.reason.kind === 'error'
              && (chunk.reason.failure.code === 'TRANSPORT' || chunk.reason.failure.code === 'TIMEOUT')) {
              chunk.reason.failure = { ...chunk.reason.failure, code: 'STREAM_CLOSED' }
            }
            const { kind } = chunk.reason
            outcome = kind === 'error' ? chunk.reason.failure.code : kind
            // A successful text-only retry tells us nothing about which images would fit.
            if (imageRequest?.sent?.count && (kind === 'stop' || kind === 'tool-calls' || kind === 'max-tokens')) {
              imageRequest.limits?.commit()
            }
          }
          yield chunk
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
      const timedOut = timeoutOf(watchdog.signal, 'LLM_REQUEST_TIMEOUT') !== undefined
        || timeoutOf(watchdog.signal, 'LLM_STREAM_IDLE_TIMEOUT') !== undefined
      const preparationTimedOut = timeoutOf(preparation.signal, 'LLM_PREPARATION_TIMEOUT') !== undefined
      timedOutOutcome = timedOut || preparationTimedOut
      outcome = timedOutOutcome
        ? outputStarted ? 'STREAM_CLOSED' : delivery.wsPending ? 'AMBIGUOUS_DELIVERY' : 'TIMEOUT'
        : options.signal?.aborted ? 'aborted'
        : error instanceof LlmError ? error.code : 'error'
      if (outputStarted && timedOut) {
        throw new LlmError('OpenCode stream timed out after partial output', 'STREAM_CLOSED', { cause: error })
      }
      if (delivery.wsPending && timedOut) throw ambiguousDelivery()
      if (preparationTimedOut) {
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
    } finally {
      if (timing) {
        const result = options.signal?.aborted && !timedOutOutcome ? 'aborted' : outcome
        observe(() => this.options.onTiming?.(timing.record(model, config, choice, snapshot.accountAttempt, outputStarted, result)))
      }
    }
  }
}
