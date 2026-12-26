import { LlmError, attributionHeaders, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { deadline, idleWatchdog, timeoutOf } from '@deepseek-ai/dsh-timeout'
import { DEFAULT_REQUEST_PREPARATION_TIMEOUT_MS, modelDefaultEffortOf, type OpencodeGoConfig } from '../../shared/contracts.ts'
import type { DirectoryModel } from './directory.ts'
import { waitWithSignal, type ProxyTransport } from '../transport.ts'
import { toContext, toStreamChunks } from './conversion.ts'
import { hasGoOutput } from './failover.ts'
import { ImageProcessor } from './image-processor.ts'
import { ImageLimits } from './image-limits.ts'
import { imageContextForRequest, type OpencodeGoImageAccess } from './images.ts'
import {
  ambiguousDelivery,
  Inference,
  isResponsesApi,
  RESPONSES_MIN_OUTPUT_TOKENS,
  selectTransport,
  TransportTiming,
  type SocketSettings,
} from './inference.ts'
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
    let transport = selectTransport(config, model, Boolean(options.sessionId?.trim() && !options.purpose))
    let circuitReason: string | undefined
    if (transport === 'websocket') {
      circuitReason = this.inference.wsCircuitOpen(config)
      if (circuitReason !== undefined) transport = 'http'
    }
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
      pending: false,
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
      const limits = this.imageLimits.forRequest(sessionId, model, transport)
      const imageRequest = imageContextForRequest(options.messages, model, this.processor, limits, this.options.imageAccess)
      const onReplayDegrade = this.options.onReplayDegrade === undefined ? undefined
        : (reason: string): void => { observe(() => this.options.onReplayDegrade?.(reason)) }
      const context = await waitWithSignal(() => toContext({ ...options, signal: preparation.signal },
        model.api, imageRequest, onReplayDegrade), preparation.signal)
      preparation[Symbol.dispose]()
      watchdog.signal.throwIfAborted()
      const diagnostics = {
        provider: String(options.provider), model: model.id, apiKey, proxyURL: config.proxyURL,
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
      const events = this.inference.stream({
        timing, config, model, apiKey, credentialVersion: snapshot.credentialVersion,
        context,
        budget: { contextWindow: model.contextWindow, reservedMaxTokens, estimatedContextTokens: budget.tokens },
        delivery, effort, thinkingBudget, signal: watchdog.signal, beforeSend,
        transport,
        projectImages: imageRequest && (async (protocol, failure) => {
          const sent = imageRequest.sent
          if (imageRequest.limits?.transport !== protocol) {
            imageRequest.limits = this.imageLimits.forRequest(sessionId, model, protocol)
          }
          if (failure && (!sent || !imageRequest.limits.recover(failure, sent))) return
          const next = await toContext({ ...options, signal: watchdog.signal }, model.api, imageRequest, onReplayDegrade)
          if (failure && sent && imageRequest.sent!.count >= sent.count) return
          return next
        }),
        maxTokens,
        sessionId,
        headers: { ...attributionHeaders(), 'x-opencode-session': sessionId },
        temperature: options.temperature, stop: options.stop,
        fetch: (input, init) => {
          beforeSend()
          if (timing) {
            const body = init?.body
            if (typeof body === 'string') timing.httpBytes = Buffer.byteLength(body)
            else if (ArrayBuffer.isView(body) || body instanceof ArrayBuffer) timing.httpBytes = body.byteLength
          }
          timing?.mark('httpSend')
          const response = fetch(input, init)
          return timing ? response.then(value => { timing.mark('headers'); return value }) : response
        },
      })
      const iterator = toStreamChunks(events, model.api, diagnostics)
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
          if (!outputStarted && chunk.type !== 'finish' && chunk.type !== 'usage' && hasGoOutput(chunk)) {
            delivery.outputStarted = true
          }
          if (chunk.type === 'text-delta' && chunk.text) timing?.mark('text')
          if (chunk.type === 'finish') {
            // Once SSE has produced output, respect the user's mid-stream retry setting.
            if (delivery.outputStarted && chunk.reason.kind === 'error'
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
      timedOutOutcome = timedOut
      outcome = timedOut
        ? delivery.outputStarted ? 'STREAM_CLOSED' : delivery.pending ? 'AMBIGUOUS_DELIVERY' : 'TIMEOUT'
        : options.signal?.aborted ? 'aborted'
        : error instanceof LlmError ? error.code : 'error'
      // TIMEOUT is always retryable in Normal mode. A sent WebSocket turn may still be
      // executing; once output has started, report STREAM_CLOSED so retries obey the
      // user's STREAM_CLOSED retry policy (auto-retried by default, or manual Continue if off).
      if (delivery.outputStarted && timedOut) {
        throw new LlmError('OpenCode stream timed out after partial output', 'STREAM_CLOSED', { cause: error })
      }
      if (delivery.pending && timedOut) throw ambiguousDelivery()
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
    } finally {
      if (timing) {
        const marks = timing.marks
        const ws = marks.connect !== undefined || timing.wsFrameBytes !== undefined
        const transport = ws ? marks.httpSend === undefined ? 'websocket' : 'websocket→http'
          : marks.httpSend === undefined ? 'unsent' : 'http'
        observe(() => this.options.onTiming?.(JSON.stringify({
          model: model.id, transport, reused: timing.wsFrameBytes !== undefined && marks.connect === undefined,
          wsFrameBytes: timing.wsFrameBytes, wsSentBytes: timing.wsFrameBytes === undefined ? undefined : timing.wsSentBytes,
          imageRecoveries: timing.imageRecoveries,
          wsIncremental: timing.wsIncremental, wsCloseCode: timing.wsCloseCode,
          wsFrames: timing.wsFrames, wsLastEvent: timing.wsLastEvent,
          wsFallback: timing.wsFallback, wsFullRetry: timing.wsFullRetry, wsCircuitOpen: timing.wsCircuitOpen,
          httpBytes: timing.httpBytes,
          ms: { ...marks, total: timing.elapsed() }, outcome: options.signal?.aborted && !timedOutOutcome ? 'aborted' : outcome,
        })))
      }
    }
  }
}
