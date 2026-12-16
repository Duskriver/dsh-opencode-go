import { LlmError, attributionHeaders, type GenerateOptions, type StreamChunk, type TokenUsage } from '@deepseek-ai/dsh-llm'
import { deadline, idleWatchdog, timeoutOf } from '@deepseek-ai/dsh-timeout'
import { DEFAULT_REQUEST_PREPARATION_TIMEOUT_MS, type OpencodeGoConfig } from '../../shared/contracts.ts'
import type { DirectoryModel } from './directory.ts'
import { waitWithSignal, type ProxyTransport } from '../transport.ts'
import { toContext, toStreamChunks } from './conversion.ts'
import { imageContextForRequest, type ImageRequestContext, type OpencodeGoImageAccess } from './images.ts'
import { ambiguousDelivery, Inference, TransportTiming, type SocketSettings } from './inference.ts'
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
  resolveImageTarget: ImageRequestContext['resolveImageTarget']
  checkApiKey: (key: string) => void
  beforeSend: () => void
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
    const { config, model, sessionId } = snapshot
    const title = options.purpose === 'session-title'
    const thinkingBudget = title ? model.titleThinkingBudget : undefined
    const requested = options.maxTokens ?? (title ? TITLE_OUTPUT_RESERVE + (thinkingBudget ?? 0) : undefined)
    const effort = options.reasoningEffort ?? (title ? titleEffort(model) : undefined)
    if (options.reasoningEffort !== undefined && !model.efforts.includes(options.reasoningEffort)) {
      throw new LlmError(`opencode-go model "${model.id}" does not support reasoning effort "${effort}"`, 'UNSUPPORTED_REASONING_EFFORT')
    }

    const budget = contextBudget(options)
    const room = Math.max(1, model.contextWindow - budget.tokens - CONTEXT_MARGIN)
    const reservedMaxTokens = requested === undefined ? undefined : Math.min(requested, model.maxTokens)
    const maxTokens = Math.min(reservedMaxTokens ?? model.maxTokens, room)
    if (title) {
      if ((model.api === 'responses' || model.api === 'compatible-responses') && maxTokens < 16) {
        throw new LlmError('OpenAI Responses needs a title output budget of at least 16 tokens', 'INVALID_REQUEST')
      }
      if (thinkingBudget !== undefined && maxTokens < thinkingBudget + TITLE_OUTPUT_RESERVE) {
        throw new LlmError('Insufficient title output budget for mandatory thinking', 'INVALID_REQUEST')
      }
    }
    const consumer = new AbortController()
    const upstream = options.signal === undefined
      ? consumer.signal
      : AbortSignal.any([options.signal, consumer.signal])
    using watchdog = idleWatchdog(upstream, config.streamIdleTimeoutMs, 'LLM_STREAM_IDLE_TIMEOUT')
    using preparation = deadline(watchdog.signal, config.requestPreparationTimeoutMs ?? DEFAULT_REQUEST_PREPARATION_TIMEOUT_MS, 'LLM_PREPARATION_TIMEOUT')
    const timing = this.options.onTiming ? new TransportTiming() : undefined
    let usage: TokenUsage | undefined
    let outcome = 'interrupted'
    const delivery = { pending: false }
    let sendRejection: { error: unknown } | undefined

    try {
      const apiKey = await waitWithSignal(
        () => this.options.resolveApiKey(config, preparation.signal), preparation.signal,
      )
      if (!apiKey) throw new LlmError('llm-opencode-go: no credential resolved for the route', 'MISSING_CREDENTIAL')
      snapshot.checkApiKey(apiKey)
      const imageRequest = imageContextForRequest(options.messages, model, snapshot.resolveImageTarget, this.options.imageAccess)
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
      const fetch = this.transport.forProxy(config.proxyURL) ?? globalThis.fetch
      const beforeSend = (): void => {
        try { snapshot.beforeSend() } catch (error) {
          sendRejection = { error }
          throw error
        }
      }
      const events = this.inference.stream({
        timing, config, model, apiKey, credentialVersion: snapshot.credentialVersion,
        context, delivery, effort, thinkingBudget, signal: watchdog.signal, beforeSend,
        maxTokens,
        sessionId, stableSession: Boolean(options.sessionId?.trim() && !options.purpose),
        headers: { ...attributionHeaders(), 'x-opencode-session': sessionId },
        temperature: options.temperature, stop: options.stop,
        fetch: (input, init) => {
          beforeSend()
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
          if (chunk.type === 'text-delta' && chunk.text) timing?.mark('text')
          if (timing && chunk.type === 'usage') {
            const { inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens, reasoningTokens, totalTokens } = chunk.usage
            usage = { inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens, reasoningTokens, totalTokens }
          }
          if (chunk.type === 'finish') outcome = chunk.reason.kind === 'error' ? chunk.reason.failure.code : chunk.reason.kind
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
      outcome = options.signal?.aborted ? 'aborted'
        : timeoutOf(watchdog.signal, 'LLM_REQUEST_TIMEOUT') || timeoutOf(watchdog.signal, 'LLM_STREAM_IDLE_TIMEOUT')
          ? delivery.pending ? 'AMBIGUOUS_DELIVERY' : 'TIMEOUT'
          : error instanceof LlmError ? error.code : 'error'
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
    } finally {
      if (timing) {
        const marks = timing.marks
        const ws = timing.wsOversizeBytes !== undefined || marks.connect !== undefined || marks.wsSend !== undefined
        const transport = ws ? marks.httpSend === undefined ? 'websocket' : 'websocket→http'
          : marks.httpSend === undefined ? 'unsent' : 'http'
        observe(() => this.options.onTiming?.(JSON.stringify({
          model: model.id, transport, reused: marks.wsSend !== undefined && marks.connect === undefined,
          contextWindow: model.contextWindow, usage,
          wsBytes: timing.wsBytes, wsOversizeBytes: timing.wsOversizeBytes, wsCloseCode: timing.wsCloseCode,
          ms: { ...marks, total: timing.elapsed() }, outcome: options.signal?.aborted ? 'aborted' : outcome,
        })))
      }
    }
  }
}
