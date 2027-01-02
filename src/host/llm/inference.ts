import { createHash } from 'node:crypto'
import { subscribe } from 'node:diagnostics_channel'
import { ReadableStream } from 'node:stream/web'
import { WebSocket as UndiciSocket, ping as pingSocket } from 'undici'
import { AI, AIError, WebSocket, type StreamEvent } from '@opencode/ai'
import { model as chat } from '@opencode/ai/providers/openai-compatible'
import { model as responses } from '@opencode/ai/providers/openai/responses'
import { model as anthropic } from '@opencode/ai/providers/anthropic'
import { model as google } from '@opencode/ai/providers/google'
import { model as interactions } from '@opencode/ai/providers/google/interactions'
import { model as compatibleResponses } from '@opencode/ai/providers/openai-compatible/responses'
import { LlmError } from '@deepseek-ai/dsh-llm'
import { accountsOf, enabledAccounts, type OpencodeGoConfig } from '../../shared/contracts.ts'
import type { ProxyTransport } from '../transport.ts'
import { gatewayCode, type ContextBudget } from './errors.ts'
import type { TransportTiming } from './timing.ts'
import { executionEvidence, LIFECYCLE_EVENTS } from './evidence.ts'
import { executionApi, isResponsesApi } from './transport-policy.ts'
import type { Api, DirectoryModel } from './directory.ts'
import type { ImageRejection, ImageTransport } from './image-limits.ts'
import type { InferenceContext } from './conversion.ts'
import { record } from './replay.ts'

const IDLE_MS = 10 * 60_000
const ROTATE_MS = 45 * 60_000
const MAX_WS_MESSAGE_BYTES = 32 * 1024 * 1024
const HEARTBEAT_MS = 25_000
const MAX_MISSED_IDLE_PONGS = 2
const ERROR_CLOSE_GRACE_MS = 100
const CIRCUIT_BREAKER_MS = 2 * 60_000

export interface SocketSettings {
  connect?: WebSocket.Connector['connect']
  rotateAfter?: number
  closeIdleAfter?: number
  maxMessageBytes?: number
  heartbeatMs?: number
  errorCloseGraceMs?: number
  circuitBreakerMs?: number
}

interface Request {
  timing?: TransportTiming
  model: DirectoryModel
  config: OpencodeGoConfig
  context: InferenceContext
  execution: { api: Api }
  budget?: ContextBudget
  transport: ImageTransport
  projectContext?: (transport: ImageTransport, failure?: ImageRejection) => Promise<InferenceContext | undefined>
  effort?: string
  thinkingBudget?: number
  sessionId: string
  apiKey: string
  credentialVersion: number
  maxTokens: number
  temperature?: number
  stop?: readonly string[]
  headers: Record<string, string>
  fetch: typeof globalThis.fetch
  signal: AbortSignal
  beforeSend: () => void
  delivery: { wsPending: boolean; outputStarted: boolean }
}

interface Attempt {
  request: Request
  incremental: boolean
  accepted: boolean
  outputStarted: boolean
  errorFrame?: string
  postOutputErrorFrame?: string
}

interface SessionConnection {
  readonly poolKey: string
  readonly session: string
  readonly account: string
  readonly network: string
  readonly fingerprint: string
  readonly lifetime: AbortController
  active?: Attempt
  draining?: boolean
}

interface CircuitBreaker {
  readonly network: string
  readonly reason: string
  readonly until: number
}

export interface ConnectSocketOptions {
  heartbeatMs?: number
  errorCloseGraceMs?: number
  isActive?: () => boolean
}

const pongHandlers = new WeakMap<object, () => void>()
let pongSubscribed = false

function watchPong(socket: UndiciSocket, onPong: () => void): () => void {
  if (!pongSubscribed) {
    pongSubscribed = true
    subscribe('undici:websocket:pong', (message: unknown) => {
      if (record(message) && message.websocket && typeof message.websocket === 'object') {
        pongHandlers.get(message.websocket)?.()
      }
    })
  }
  pongHandlers.set(socket, onPong)
  return () => { pongHandlers.delete(socket) }
}

export function connectSocket(
  handshake: WebSocket.Handshake, transport: ProxyTransport, proxy: string | undefined, signal: AbortSignal,
  options: ConnectSocketOptions = {},
): Promise<WebSocket.Channel> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const socket = new UndiciSocket(handshake.url, { headers: { ...handshake.headers }, dispatcher: transport.dispatcherFor(proxy) })
    socket.binaryType = 'arraybuffer'
    let opened = false
    let ended = false
    let peerCloseCode: number | undefined
    let socketFailed = false
    let endReceive: (() => void) | undefined
    let closeGraceTimer: ReturnType<typeof setTimeout> | undefined
    let heartbeatTimer: ReturnType<typeof setInterval> | undefined
    let unwatchPong: (() => void) | undefined
    let seenPong = false
    let missedIdlePongs = 0
    const heartbeatMs = options.heartbeatMs ?? HEARTBEAT_MS
    const errorCloseGraceMs = options.errorCloseGraceMs ?? ERROR_CLOSE_GRACE_MS

    const stopTimers = () => {
      if (closeGraceTimer !== undefined) { clearTimeout(closeGraceTimer); closeGraceTimer = undefined }
      if (heartbeatTimer !== undefined) { clearInterval(heartbeatTimer); heartbeatTimer = undefined }
      unwatchPong?.()
      unwatchPong = undefined
    }
    const finish = (code?: number, failed = false) => {
      if (ended) return
      ended = true
      if (code !== undefined) peerCloseCode = code
      if (failed) socketFailed = true
      stopTimers()
      signal.removeEventListener('abort', onAbort)
      endReceive?.()
      endReceive = undefined
      if (!opened) reject(new Error('WebSocket handshake failed'))
      if (socket.readyState < UndiciSocket.CLOSING) {
        try { socket.close() } catch {}
      }
    }
    const close = () => finish()
    const onAbort = () => finish()
    signal.addEventListener('abort', onAbort, { once: true })
    const messages = new ReadableStream<string | Uint8Array>({
      start(controller) {
        endReceive = () => controller.close()
        socket.addEventListener('message', ({ data }) => {
          missedIdlePongs = 0
          if (!ended) controller.enqueue(typeof data === 'string' ? data : new Uint8Array(data))
        })
        socket.addEventListener('error', () => {
          if (ended) return
          socketFailed = true
          if (!opened) {
            finish(undefined, true)
            return
          }
          // Wait briefly for the paired close event (typically 1006 on TCP reset)
          // so queued frames can drain and wsCloseCode is preserved.
          if (closeGraceTimer === undefined) {
            closeGraceTimer = setTimeout(() => finish(undefined, true), errorCloseGraceMs)
            closeGraceTimer.unref()
          }
        })
        socket.addEventListener('close', ({ code }) => {
          finish(code)
        })
      },
      cancel() { endReceive = undefined; close() },
    })
    // Drain queued responses first. Erroring the stream directly could discard
    // evidence of delivery and turn a late 1009 into an unsafe HTTP replay.
    async function* receive() {
      yield* messages
      if (peerCloseCode !== undefined) {
        throw new AIError({ reason: new AIError.Network({
          message: `WebSocket closed with code ${peerCloseCode}`, code: String(peerCloseCode),
          transport: 'websocket', operation: 'read', phase: 'close',
        }) })
      }
      if (socketFailed) {
        throw new AIError({ reason: new AIError.Network({
          message: 'WebSocket connection failed', code: 'connection-error',
          transport: 'websocket', operation: 'read', phase: 'receive',
        }) })
      }
    }
    socket.addEventListener('open', () => {
      opened = true
      if (ended) return
      if (heartbeatMs > 0) {
        unwatchPong = watchPong(socket, () => {
          seenPong = true
          missedIdlePongs = 0
        })
        heartbeatTimer = setInterval(() => {
          if (ended || socket.readyState !== UndiciSocket.OPEN) return
          const active = options.isActive?.() === true
          if (!active) {
            // Only evict an idle socket after this connection has proven PONG support,
            // so proxies that swallow PONG frames never shrink the 10-minute idle window.
            if (seenPong && missedIdlePongs >= MAX_MISSED_IDLE_PONGS) {
              finish(1006, true)
              return
            }
            if (seenPong) missedIdlePongs++
          } else {
            missedIdlePongs = 0
          }
          try { pingSocket(socket) } catch { finish(undefined, true) }
        }, heartbeatMs)
        heartbeatTimer.unref()
      }
      resolve({ receive: receive(), close, send(frame) {
        if (socket.readyState !== UndiciSocket.OPEN) throw new Error('WebSocket not open')
        socket.send(frame)
      } })
    })
  })
}

// This runs on the SDK's serialized message, after checkpoint selection. A
// small delta is valid even when the complete history would exceed the limit.
async function sendMessage(entry: SessionConnection, channel: WebSocket.Channel, frame: string, limit: number) {
  if (!entry.active) throw new Error('WebSocket session closed')
  const { timing, delivery } = entry.active.request
  const bytes = Buffer.byteLength(frame)
  let incremental = false
  if (frame.includes('"previous_response_id"')) {
    try { incremental = typeof JSON.parse(frame).previous_response_id === 'string' } catch {}
  }
  entry.active.incremental = incremental
  if (timing) {
    timing.wsFrameBytes = bytes
    timing.wsIncremental = incremental
  }
  if (bytes > limit) {
    throw new AIError({ reason: new AIError.Network({
      message: 'WebSocket message too large', transport: 'websocket', operation: 'write',
      phase: 'send', delivery: 'not-sent', code: 'message-too-large',
    }) })
  }
  delivery.wsPending = true
  timing?.mark('wsSend')
  await channel.send(frame)
  if (timing) timing.wsSentBytes += bytes
}

function route(api: Api, req: Request) {
  const { model: { id, baseURL }, apiKey, headers } = req
  const settings = { apiKey, headers, baseURL }
  switch (api) {
    case 'responses': {
      const model = responses(id, { ...settings, store: false })
      // The OpenAI preset adds medium effort for some names. Go owns the default.
      const native = { ...model.options?.native }
      delete native.reasoningEffort
      delete native.reasoningSummary
      return { ...model, options: { ...model.options, native } }
    }
    case 'compatible-responses': return compatibleResponses(id, settings)
    case 'chat-completions': {
      const body = req.model.disableThinking && req.effort === 'off' ? { thinking: { type: 'disabled' } }
        : req.thinkingBudget !== undefined ? { thinking_token_budget: req.thinkingBudget } : undefined
      const model = chat(id, { ...settings, body })
      const { reasoningField } = req.model
      // The generic SDK otherwise guesses the output field from the host name.
      return { ...model, compatibility: { ...model.compatibility, maxTokensField: 'max_tokens' as const, reasoningField } }
    }
    case 'messages': return anthropic(id, settings)
    case 'generate-content': return google(id, settings)
    case 'interactions': return interactions(id, settings)
  }
}

function nativeOptions(api: Api, { effort, thinkingBudget, model }: Request) {
  if (thinkingBudget !== undefined) {
    if (api === 'messages') return { thinking: { type: 'enabled', budgetTokens: thinkingBudget } }
    if (api === 'generate-content') return { thinkingConfig: { thinkingBudget } }
  }
  if (model.disableThinking && effort === 'off') {
    // Use the native switch so SDK defaults cannot reintroduce adaptive thinking.
    if (api === 'messages') return { thinking: { type: 'disabled' } }
    return api === 'chat-completions' ? {} : { reasoningEffort: 'none' }
  }
  if (effort === undefined) return {}
  switch (api) {
    case 'messages': return { thinking: { type: 'adaptive' }, effort }
    case 'generate-content': return { thinkingConfig: { thinkingLevel: effort.toUpperCase() } }
    case 'interactions': return { thinkingLevel: effort }
    case 'chat-completions': return { reasoningEffort: effort }
    case 'compatible-responses':
    case 'responses': return { reasoningEffort: effort, reasoningSummary: 'auto' }
  }
}

// Gateway-wide transport rejections that trip the short WS circuit breaker.
const CIRCUIT_BREAKER_CODES = new Set([
  'websocket_not_supported', 'unsupported_transport', 'unsupported_protocol',
])

// Model/capacity rejections that degrade to HTTP for this turn without tripping the breaker.
const TURN_FALLBACK_CODES = new Set([
  'unsupported_model', 'first_frame_timeout', 'websocket_connection_limit_reached',
])

// Transport-limit rejections that remain safe to fail over to HTTP after
// response.created when no output or usage evidence has been emitted.
const POST_ACCEPT_FALLBACK_CODES = new Set([
  'first_frame_timeout', 'websocket_connection_limit_reached',
])

// Deterministic non-retryable rejections safe to surface directly even after
// partial output (account rotation is separately blocked by delivery.outputStarted).
// Transient codes (SERVER, RATE_LIMIT, TIMEOUT, TRANSPORT) are wrapped as
// STREAM_CLOSED so post-output retries obey the user's STREAM_CLOSED retry policy.
const POST_OUTPUT_DIRECT_CODES = new Set([
  'AUTH', 'CONTENT_REFUSED', 'CONTEXT_WINDOW_EXCEEDED', 'INVALID_CREDENTIAL',
  'INVALID_REQUEST', 'PERMISSION_DENIED', 'QUOTA', 'UNKNOWN_MODEL',
])

const SAFE_EVENT_TYPE = /^[a-z][a-z0-9._-]{0,63}$/i
const SAFE_FALLBACK_REASON = /^(?:[a-z][a-z0-9._-]{0,63}|\d{4})$/i

function safeEventType(value: unknown): string | undefined {
  return typeof value === 'string' && SAFE_EVENT_TYPE.test(value) ? value : undefined
}

function safeFallbackReason(value: unknown): string | undefined {
  return typeof value === 'string' && SAFE_FALLBACK_REASON.test(value) ? value : undefined
}

// Parse each incoming WS frame once to classify delivery state and normalize
// absent reasoning ciphertext to null (matching SDK delta comparison).
function processReceivedFrame(attempt: Attempt | undefined, frame: string): string {
  let data: unknown
  try { data = JSON.parse(frame) } catch {
    if (attempt) {
      attempt.outputStarted = true
      attempt.request.delivery.outputStarted = true
    }
    return frame
  }
  if (!record(data)) {
    if (attempt) {
      attempt.outputStarted = true
      attempt.request.delivery.outputStarted = true
    }
    return frame
  }
  const type = typeof data.type === 'string' ? data.type : undefined
  if (attempt) {
    const { timing, delivery } = attempt.request
    const safeType = safeEventType(type)
    if (timing && safeType) timing.wsLastEvent = safeType

    if (type === 'error' || type === 'response.failed') {
      if (timing && executionEvidence(data) === 'usage') timing.positiveUsage = true
      if (!attempt.outputStarted) attempt.errorFrame ??= frame
      else attempt.postOutputErrorFrame ??= frame
    } else if (type !== undefined && LIFECYCLE_EVENTS.has(type)) {
      attempt.accepted = true
      if (timing) timing.responseLifecycle = true
      if (executionEvidence(data)) {
        attempt.outputStarted = true
        delivery.outputStarted = true
      }
    } else if (type === undefined || type.startsWith('response.') || executionEvidence(data)) {
      // Keepalives and provider notifications outside `response.*` carry no response
      // state (matching @opencode/ai open-responses-channel.js).
      attempt.outputStarted = true
      delivery.outputStarted = true
    }
  }
  const items = type === 'response.output_item.done' ? [data.item]
    : type === 'response.completed' && record(data.response) ? data.response.output : undefined
  if (!Array.isArray(items)) return frame
  let changed = false
  for (const item of items) {
    if (record(item) && item.type === 'reasoning' && item.encrypted_content === undefined) {
      item.encrypted_content = null
      changed = true
    }
  }
  return changed ? JSON.stringify(data) : frame
}

function wsCloseCodeOf(cause: unknown): number | undefined {
  const reason = cause instanceof AIError ? cause.reason : undefined
  if (reason?._tag === 'Network' && reason.phase === 'close' && /^\d{4}$/.test(reason.code ?? '')) {
    return Number(reason.code)
  }
  return undefined
}

function streamClosed(closeCode?: number, detail?: string, retryAfterMs?: number): LlmError {
  const message = detail ? `WebSocket stream interrupted: ${detail}`
    : closeCode !== undefined ? `WebSocket stream closed (code ${closeCode})`
    : 'WebSocket stream closed unexpectedly'
  return LlmError.fromFailure({
    code: 'STREAM_CLOSED', message,
    ...(retryAfterMs !== undefined ? { providerRetryAfterMs: retryAfterMs } : {}),
  })
}

function jsonRetryAfterMs(data: Record<string, unknown>, errorObj?: Record<string, unknown>): number | undefined {
  for (const source of [errorObj, data]) {
    if (!source) continue
    const rawMs = source.retry_after_ms
    if (typeof rawMs === 'number' && Number.isFinite(rawMs) && rawMs > 0) {
      const ms = Math.ceil(rawMs)
      if (Number.isSafeInteger(ms)) return ms
    }
    const rawSec = source.retry_after
    if (typeof rawSec === 'number' && Number.isFinite(rawSec) && rawSec > 0) {
      const ms = Math.ceil(rawSec * 1000)
      if (Number.isSafeInteger(ms)) return ms
    }
    if (typeof rawSec === 'string' && /^\d+(?:\.\d+)?$/.test(rawSec.trim())) {
      const sec = Number(rawSec.trim())
      if (Number.isFinite(sec) && sec > 0) {
        const ms = Math.ceil(sec * 1000)
        if (Number.isSafeInteger(ms)) return ms
      }
    }
  }
  return undefined
}

function extractFrameError(frame: string, cause: unknown, budget?: ContextBudget) {
  let data: unknown
  try { data = JSON.parse(frame) } catch { return undefined }
  if (!record(data)) return undefined
  if (data.type !== 'error' && data.type !== 'response.failed') return undefined
  const nestedResponse = record(data.response) ? data.response : undefined
  const rawError = data.error ?? nestedResponse?.error ?? data
  const errorObj = record(rawError) ? rawError : undefined
  const status = Number(data.status ?? data.status_code ?? errorObj?.status ?? 0)
  const reason = cause instanceof AIError ? cause.reason : undefined
  const code = gatewayCode(reason, status, errorObj ?? (typeof rawError === 'string' ? rawError : data), budget)
  const hint = typeof errorObj?.code === 'string' ? errorObj.code
    : typeof errorObj?.type === 'string' ? errorObj.type
    : typeof data.code === 'string' ? data.code : undefined
  const message = (typeof errorObj?.message === 'string' && errorObj.message)
    || (typeof rawError === 'string' && rawError)
    || (typeof data.message === 'string' && data.message)
    || (cause instanceof AIError && cause.message)
    || 'WebSocket request rejected'
  const errorType = typeof errorObj?.type === 'string' ? errorObj.type : undefined
  const sdkDelay = cause instanceof AIError && cause.retryAfterMs !== undefined
    && Number.isSafeInteger(cause.retryAfterMs) && cause.retryAfterMs > 0
    ? cause.retryAfterMs : undefined
  const retryAfterMs = sdkDelay ?? jsonRetryAfterMs(data, errorObj)
  return { data, status, code, hint, errorType, message: String(message), retryAfterMs }
}

type FrameError = NonNullable<ReturnType<typeof extractFrameError>>

function frameFailure(parsed: FrameError): LlmError {
  return LlmError.fromFailure({
    code: parsed.code, message: parsed.message,
    ...(parsed.status >= 400 ? { status: parsed.status } : {}),
    ...(parsed.retryAfterMs !== undefined ? { providerRetryAfterMs: parsed.retryAfterMs } : {}),
  })
}

const CHAT_RESPONSES_PROTOCOL_REJECTION = /(?:^|\s)\[invalid_value\] Invalid value for 'messages\[\d+\]\.content'(?=:|$)/

function isChatWebSocketAttempt(attempt: Attempt): boolean {
  return attempt.request.model.api === 'chat-completions' && attempt.request.transport === 'websocket'
}

function isChatResponsesProtocolRejection(attempt: Attempt, parsed: FrameError, cause: unknown): boolean {
  if (!isChatWebSocketAttempt(attempt) || attempt.accepted || attempt.outputStarted) return false
  if (parsed.status !== 400 || parsed.code !== 'INVALID_REQUEST') return false
  if (!CHAT_RESPONSES_PROTOCOL_REJECTION.test(parsed.message)) return false
  const reason = cause instanceof AIError ? cause.reason : undefined
  return parsed.errorType === 'invalid_request_error'
    || parsed.hint === 'invalid_request_error'
    || reason?._tag === 'InvalidRequest'
    || (reason?._tag === 'Network' && reason.delivery === 'rejected')
}

export function ambiguousDelivery(transport: 'WebSocket' | 'HTTP' = 'WebSocket', closeCode?: number): LlmError {
  const detail = closeCode !== undefined ? ` (code ${closeCode})` : ''
  return LlmError.fromFailure({
    code: 'AMBIGUOUS_DELIVERY', message: `${transport} delivery uncertain${detail}. Check this turn before retrying.`,
  })
}

function httpExecutionEvidence(error: unknown) {
  if (!(error instanceof AIError) || !error.reason.body) return
  let data: unknown
  try { data = JSON.parse(error.reason.body) } catch { return } // Plain-text 413s are valid rejections.
  return executionEvidence(data)
}

// Only a classified rejection can shrink the next request. Both transports
// check for output and usage before reaching this classification.
function imageRejection(cause: unknown): ImageRejection | undefined {
  if (!(cause instanceof AIError)) return
  const reason = cause.reason
  if (reason._tag !== 'MediaLimit' && reason._tag !== 'PayloadTooLarge') return
  const status = reason.http?.status
  if (status !== undefined && ![400, 413, 422].includes(status)) return
  const body = reason.body ?? ''
  if (gatewayCode(reason, status, body) !== 'INVALID_REQUEST') return
  if (reason._tag === 'PayloadTooLarge') return { kind: 'bytes' }
  const otherMedia = /\btoo_many_(?:pdfs|videos|audios)\b/i
  if (otherMedia.test(reason.code ?? '') || otherMedia.test(body)) return
  return { kind: 'count', detail: reason.message }
}

type ReplayAction =
  | { kind: 'retry-ws'; reason: string }
  | { kind: 'fallback-http'; reason: string; scope: 'turn' | 'session' | 'gateway' }

// Inspect classified frames and transport errors to decide whether a same-protocol
// WS full replay, a turn/circuit HTTP fallback, or a terminal error is safe.
function assertSafeReplay(attempt: Attempt, cause: unknown): ReplayAction {
  const { delivery, timing, budget } = attempt.request
  const reason = cause instanceof AIError ? cause.reason : undefined
  const closeCode = wsCloseCodeOf(cause)
  if (timing && closeCode !== undefined) timing.wsCloseCode = closeCode

  if (attempt.outputStarted) {
    if (attempt.postOutputErrorFrame !== undefined) {
      const parsed = extractFrameError(attempt.postOutputErrorFrame, cause, budget)
      if (parsed) {
        delivery.wsPending = false
        if (POST_OUTPUT_DIRECT_CODES.has(parsed.code)) {
          throw LlmError.fromFailure({
            code: parsed.code, message: parsed.message,
            ...(parsed.status >= 400 ? { status: parsed.status } : {}),
          })
        }
        throw streamClosed(closeCode, parsed.message, parsed.retryAfterMs)
      }
    }
    throw streamClosed(closeCode)
  }

  const outcome = reason?._tag === 'Network' ? reason.delivery : undefined
  if (attempt.errorFrame === undefined) {
    if (outcome === 'not-sent' || outcome === 'rejected') {
      const isHandshake = reason?._tag === 'Network' && reason.phase === 'connect'
      const fallbackReason = reason?._tag === 'Network'
        ? reason.code === 'message-too-large' ? 'message-too-large'
          : reason.code === '1009' ? '1009'
          : isHandshake ? 'handshake'
          : safeFallbackReason(reason.code) ?? outcome
        : outcome
      return { kind: 'fallback-http', reason: fallbackReason, scope: isHandshake ? 'gateway' : 'turn' }
    }
    throw delivery.wsPending ? ambiguousDelivery('WebSocket', closeCode) : cause
  }

  const parsed = extractFrameError(attempt.errorFrame, cause, budget)
  if (!parsed || executionEvidence(parsed.data)) throw ambiguousDelivery('WebSocket', closeCode)

  const { status, code, hint } = parsed
  if (code === 'INVALID_REQUEST' && imageRejection(cause)) {
    delivery.wsPending = false
    throw cause
  }

  // A chat-completions model cannot represent a textless assistant tool turn
  // through the gateway's Responses-to-Chat translation. Fall back to native
  // Chat HTTP once instead of replaying the same incompatible frame.
  if (isChatResponsesProtocolRejection(attempt, parsed, cause)) {
    return { kind: 'fallback-http', reason: 'protocol-rejected', scope: 'session' }
  }

  // Same-protocol WS full replay preserves the Responses wire format and prompt cache
  // when only an incremental checkpoint was lost (not a transport/protocol rejection).
  const isTransportReject = hint !== undefined && (CIRCUIT_BREAKER_CODES.has(hint) || TURN_FALLBACK_CODES.has(hint))
  if (!attempt.accepted && attempt.incremental && !isTransportReject
    && (hint === 'previous_response_not_found' || outcome === 'rejected')
    && (code === 'INVALID_REQUEST' || code === 'AI_ERROR')) {
    return { kind: 'retry-ws', reason: hint === 'previous_response_not_found' ? 'previous_response_not_found' : 'stale-checkpoint' }
  }

  // Never turn a server failure into a second inference, even with a stale checkpoint hint.
  const transportLimit = code === 'RATE_LIMIT' && status === 429
    && (hint === 'websocket_connection_limit_reached' || hint === 'first_frame_timeout')
  const eligibleFallback = transportLimit || code === 'INVALID_REQUEST' || code === 'AI_ERROR'
  if (eligibleFallback && hint !== undefined) {
    if (attempt.accepted) {
      if (POST_ACCEPT_FALLBACK_CODES.has(hint)) {
        return { kind: 'fallback-http', reason: hint, scope: 'turn' }
      }
    } else if (isChatWebSocketAttempt(attempt) && (hint === 'unsupported_protocol' || hint === 'unsupported_model')) {
      return { kind: 'fallback-http', reason: hint, scope: 'session' }
    } else if (CIRCUIT_BREAKER_CODES.has(hint)) {
      return { kind: 'fallback-http', reason: hint, scope: 'gateway' }
    } else if (TURN_FALLBACK_CODES.has(hint) || hint === 'previous_response_not_found') {
      return { kind: 'fallback-http', reason: hint, scope: 'turn' }
    }
  }
  // Stale incremental requests can lack a gateway code. Specific account and
  // model rejections must reach DSH instead of being retried over HTTP.
  if (!attempt.accepted && outcome === 'rejected' && (code === 'INVALID_REQUEST' || code === 'AI_ERROR')) {
    return { kind: 'fallback-http', reason: safeFallbackReason(hint) ?? 'rejected', scope: 'turn' }
  }
  delivery.wsPending = false
  throw frameFailure(parsed)
}

function digest(values: unknown[]): string {
  return createHash('sha256').update(JSON.stringify(values)).digest('hex')
}

function networkKey(config: OpencodeGoConfig): string {
  return digest([config.enabled, config.baseURL, config.proxyURL, config.transport])
}

type SessionRoute = Pick<Request, 'config' | 'model' | 'sessionId' | 'credentialVersion'>

function sessionFingerprint({ sessionId, config, model, credentialVersion }: SessionRoute, apiKey: string): string {
  return digest([sessionId, config.apiKeyEnv, credentialVersion, apiKey, model.id, model.api, model.baseURL, config.proxyURL])
}

const MAX_CHAT_COOLDOWNS = 128

type SocketOutcome =
  | { kind: 'completed' }
  | ReplayAction

export class Inference {
  private readonly sessions = new Map<string, SessionConnection>()
  private readonly byPoolKey = new Map<string, SessionConnection>()
  // A rejected socket is closed immediately. Keep only its route identity and deadline.
  private readonly chatCooldowns = new Map<string, CircuitBreaker & { account: string; fingerprint: string }>()
  private circuitBreaker?: CircuitBreaker
  private connSeq = 0
  private readonly circuitBreakerMs: number
  private readonly pool: WebSocket.Pool
  private readonly client: ReturnType<typeof AI.make>
  private disposed = false

  constructor(transport: ProxyTransport, settings: SocketSettings = {}) {
    this.circuitBreakerMs = settings.circuitBreakerMs ?? CIRCUIT_BREAKER_MS
    this.pool = WebSocket.pool({
      fallback: 'never', rotateAfter: settings.rotateAfter ?? ROTATE_MS,
      closeIdleAfter: settings.closeIdleAfter ?? IDLE_MS,
      // The SDK owns rotation, handshake timeout and idle expiry. This index maps
      // each DSH session to one opaque pool key. Rotation occurs mid-call.
      onEvent: ({ type, session: poolKey }) => {
        if (type !== 'close' && type !== 'protocol-failure') return
        const entry = this.byPoolKey.get(poolKey)
        if (!entry || entry.active) return
        if (type === 'protocol-failure') this.closeEntry(entry)
        else {
          this.byPoolKey.delete(poolKey)
          if (this.sessions.get(entry.session) === entry) this.sessions.delete(entry.session)
        }
      },
      connector: { connect: (poolKey, handshake) => {
        const entry = this.byPoolKey.get(poolKey)
        if (!entry?.active) throw new Error('WebSocket session closed')
        const { request } = entry.active
        request.beforeSend()
        request.timing?.mark('connect')
        const connecting = settings.connect ? settings.connect(poolKey, handshake)
          : connectSocket(handshake, transport, request.config.proxyURL, entry.lifetime.signal, {
            heartbeatMs: settings.heartbeatMs,
            errorCloseGraceMs: settings.errorCloseGraceMs,
            isActive: () => Boolean(entry.active),
          })
        return Promise.resolve(connecting).then(channel => {
          request.timing?.mark('open')
          return {
            receive: channel.receive, close: () => channel.close(),
            send: frame => sendMessage(entry, channel, frame, settings.maxMessageBytes ?? MAX_WS_MESSAGE_BYTES),
          }
        })
      } },
      onSend: ({ session: poolKey, frame }) => {
        const attempt = this.byPoolKey.get(poolKey)?.active
        if (!attempt) throw new Error('WebSocket session closed')
        attempt.request.beforeSend()
        return frame
      },
      onReceive: ({ session: poolKey, frame }) => {
        const attempt = this.byPoolKey.get(poolKey)?.active
        attempt?.request.timing?.mark('frame')
        return processReceivedFrame(attempt, frame)
      },
    })
    this.client = AI.make({ webSocket: this.pool })
  }

  private openEntry(session: string, account: string, network: string, fingerprint: string): SessionConnection {
    const entry: SessionConnection = {
      poolKey: 'ws-' + (++this.connSeq),
      session, account, network, fingerprint,
      lifetime: new AbortController(),
    }
    this.sessions.set(session, entry)
    this.byPoolKey.set(entry.poolKey, entry)
    return entry
  }

  private closeEntry(entry: SessionConnection): void {
    if (this.sessions.get(entry.session) === entry) this.sessions.delete(entry.session)
    if (this.byPoolKey.get(entry.poolKey) === entry) this.byPoolKey.delete(entry.poolKey)
    entry.lifetime.abort()
    void this.pool.close(entry.poolKey).catch(() => {})
  }

  wsCircuitOpen(config: OpencodeGoConfig): string | undefined {
    const breaker = this.circuitBreaker
    if (!breaker) return undefined
    if (breaker.network !== networkKey(config) || Date.now() >= breaker.until) {
      this.circuitBreaker = undefined
      return undefined
    }
    return breaker.reason
  }

  private tripCircuitBreaker(config: OpencodeGoConfig, reason: string): void {
    if (this.circuitBreakerMs <= 0) return
    this.circuitBreaker = {
      network: networkKey(config),
      reason: safeFallbackReason(reason) ?? 'fallback',
      until: Date.now() + this.circuitBreakerMs,
    }
  }

  chatCooldown(route: SessionRoute, apiKey: string): string | undefined {
    const cooldown = this.chatCooldowns.get(route.sessionId)
    if (!cooldown) return
    if (Date.now() < cooldown.until && cooldown.fingerprint === sessionFingerprint(route, apiKey)) {
      return cooldown.reason
    }
    this.chatCooldowns.delete(route.sessionId)
  }

  clearChatCooldown(session: string): void { this.chatCooldowns.delete(session) }

  private coolDownChat(entry: SessionConnection, reason: string): void {
    if (this.circuitBreakerMs <= 0 || entry.draining) return
    const { session, network, fingerprint, account } = entry
    this.chatCooldowns.delete(session)
    if (this.chatCooldowns.size >= MAX_CHAT_COOLDOWNS) {
      this.chatCooldowns.delete(this.chatCooldowns.keys().next().value!)
    }
    this.chatCooldowns.set(session, { account, network, fingerprint, reason, until: Date.now() + this.circuitBreakerMs })
  }

  drainSession(session: string): void {
    this.clearChatCooldown(session)
    const entry = this.sessions.get(session)
    if (!entry) return
    if (entry.active) entry.draining = true
    else this.closeEntry(entry)
  }

  closeSession(session: string): void {
    this.clearChatCooldown(session)
    const entry = this.sessions.get(session)
    if (entry) this.closeEntry(entry)
  }

  closeAccount(account: string): void {
    for (const [session, cooldown] of this.chatCooldowns) {
      if (cooldown.account === account) this.clearChatCooldown(session)
    }
    for (const entry of [...this.sessions.values()]) {
      if (entry.account === account) this.closeEntry(entry)
    }
  }

  clear(): void {
    this.chatCooldowns.clear()
    this.circuitBreaker = undefined
    for (const entry of [...this.sessions.values()]) this.closeEntry(entry)
  }

  sync(config: OpencodeGoConfig): void {
    const network = networkKey(config)
    if (this.circuitBreaker && this.circuitBreaker.network !== network) {
      this.circuitBreaker = undefined
    }
    const accounts = new Set(accountsOf(config).map(account => account.apiKeyEnv))
    const enabled = new Set(enabledAccounts(config).map(account => account.apiKeyEnv))
    for (const [session, cooldown] of this.chatCooldowns) {
      if (cooldown.network !== network || !enabled.has(cooldown.account)) this.clearChatCooldown(session)
    }
    for (const entry of [...this.sessions.values()]) {
      if (entry.network !== network || !accounts.has(entry.account)) this.closeEntry(entry)
      else if (!enabled.has(entry.account)) {
        if (entry.active) entry.draining = true
        else this.closeEntry(entry)
      }
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true
    this.clear()
    await this.pool.closeAll()
    await this.client.dispose()
  }

  private run(req: Request, poolKey?: string) {
    // Only `@opencode/ai/providers/openai/responses` provides OpenResponsesChannel WebSocket transport.
    const api = executionApi(req.model.api, poolKey ? 'websocket' : 'http')
    req.execution.api = api
    const native = nativeOptions(api, req)
    return this.client.stream({
      ...req.context, model: route(api, req), native, maxTokens: req.maxTokens,
      includeRaw: api === 'generate-content' || Boolean(req.timing && !poolKey && isResponsesApi(api)),
      temperature: req.model.temperature === false ? undefined : req.temperature,
      affinity: req.sessionId, stop: req.stop,
      http: { fetch: req.fetch, timeout: false },
    }, { signal: req.signal, webSocket: poolKey ? { session: poolKey, idleTimeout: false } : undefined })
  }

  async *stream(req: Request): AsyncGenerator<StreamEvent> {
    let wsFullRetried = false
    for (let retries = 0; ; retries++) {
      req.signal.throwIfAborted()
      if (this.disposed) throw new LlmError('OpenCode adapter disposed', 'NO_ADAPTER')
      let observed = false
      try {
        if (req.transport === 'websocket') {
          let outcome = yield* this.socketAttempt(req)
          if (outcome.kind === 'retry-ws' && !wsFullRetried) {
            wsFullRetried = true
            if (req.timing) {
              req.timing.wsFullRetry = true
              req.timing.wsFallback = safeFallbackReason(outcome.reason) ?? 'retry-ws'
            }
            req.signal.throwIfAborted()
            outcome = yield* this.socketAttempt(req)
          }
          if (outcome.kind === 'completed') return
          const reason = safeFallbackReason(outcome.reason) ?? 'fallback'
          if (req.timing) req.timing.wsFallback = reason
          if (outcome.kind === 'fallback-http' && outcome.scope === 'gateway') {
            this.tripCircuitBreaker(req.config, reason)
          }
          // Reproject the original history on a safe fallback. Once on HTTP,
          // keep any size recovery on HTTP for the remainder of this call.
          req.signal.throwIfAborted()
          const context = await req.projectContext?.('http') ?? req.context
          req = { ...req, transport: 'http', context }
        }
        for await (const event of this.run(req)) {
          if (event.type === 'raw' && isResponsesApi(req.model.api)) {
            if (req.timing && record(event.data) && typeof event.data.type === 'string' && LIFECYCLE_EVENTS.has(event.data.type)) {
              req.timing.responseLifecycle = true
            }
            continue
          }
          observed = true
          yield event
        }
        return
      } catch (error) {
        if (req.transport === 'http') {
          req.timing?.networkFailure(error)
          const evidence = httpExecutionEvidence(error)
          if (req.timing && evidence === 'usage') req.timing.positiveUsage = true
          if (evidence) throw ambiguousDelivery('HTTP')
        }
        if (observed || req.delivery.wsPending || !req.projectContext || retries >= 4) throw error
        req.signal.throwIfAborted()
        const failure = imageRejection(error)
        if (!failure) throw error
        const context = await req.projectContext(req.transport, failure)
        if (!context) throw error
        if (req.timing) req.timing.imageRecoveries = retries + 1
        req = { ...req, context }
      }
    }
  }

  private async *socketAttempt(req: Request): AsyncGenerator<StreamEvent, SocketOutcome> {
    const { sessionId, config, signal } = req
    const account = config.apiKeyEnv
    const fingerprint = sessionFingerprint(req, req.apiKey)
    const existing = this.sessions.get(sessionId)
    // Concurrent branches of one conversation must not share or disrupt an active checkpoint.
    if (existing?.active) return { kind: 'fallback-http', reason: 'concurrent', scope: 'turn' }
    if (existing && existing.fingerprint !== fingerprint) this.closeEntry(existing)
    const entry = existing && existing.fingerprint === fingerprint
      ? existing
      : this.openEntry(sessionId, account, networkKey(config), fingerprint)
    const attempt: Attempt = { request: req, incremental: false, accepted: false, outputStarted: false }
    if (req.timing) req.timing.responseLifecycle = false
    entry.active = attempt
    const abort = () => { if (this.sessions.get(sessionId) === entry) this.closeEntry(entry) }
    signal.addEventListener('abort', abort, { once: true })
    // Drain through SDK completion before exposing finish. DSH consumers may
    // stop at that event, which would otherwise abort the pending checkpoint.
    let finish: Extract<StreamEvent, { type: 'finish' }> | undefined
    let action: ReplayAction | undefined
    try {
      for await (const event of this.run(req, entry.poolKey)) {
        attempt.outputStarted = true
        req.delivery.outputStarted = true
        if (event.type === 'finish') finish = event
        else yield event
      }
      if (!finish) {
        throw attempt.outputStarted ? streamClosed() : ambiguousDelivery()
      }
    } catch (error) {
      finish = undefined
      signal.throwIfAborted()
      if (entry.lifetime.signal.aborted) {
        if (attempt.outputStarted) throw streamClosed(wsCloseCodeOf(error))
        if (req.delivery.wsPending) throw ambiguousDelivery()
        throw new LlmError('WebSocket session closed', 'INVALID_PREPARED_CALL')
      }
      action = assertSafeReplay(attempt, error)
      if (action.kind === 'fallback-http' && action.scope === 'session') {
        this.coolDownChat(entry, action.reason)
      }
      req.delivery.wsPending = false
    } finally {
      signal.removeEventListener('abort', abort)
      entry.active = undefined
      if (!finish || entry.draining) abort()
    }
    if (!finish) return action!
    yield finish
    return { kind: 'completed' }
  }
}
