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
import { accountsOf, DEFAULT_BASE_URL, type OpencodeGoConfig } from '../../shared/contracts.ts'
import type { ProxyTransport } from '../transport.ts'
import { gatewayCode, type ContextBudget } from './errors.ts'
import { assertBaseURL } from '../config.ts'
import { modelBaseURL, type Api, type DirectoryModel } from './directory.ts'
import type { ImageRejection, ImageTransport } from './image-limits.ts'
import type { InferenceContext } from './conversion.ts'
import { record } from './replay.ts'
import { stabilizeFullReplay } from './wire-normalize.ts'

const IDLE_MS = 10 * 60_000
const ROTATE_MS = 45 * 60_000
const MAX_WS_MESSAGE_BYTES = 32 * 1024 * 1024
const HEARTBEAT_MS = 25_000
const MAX_MISSED_IDLE_PONGS = 2
const ERROR_CLOSE_GRACE_MS = 100
const MAX_CONSECUTIVE_WS_DROPS = 2
const MAX_STICKY_ENTRIES = 512

export interface SocketSettings {
  connect?: WebSocket.Connector['connect']
  rotateAfter?: number
  closeIdleAfter?: number
  maxMessageBytes?: number
  heartbeatMs?: number
  errorCloseGraceMs?: number
}

// Monotonic offsets from the start of one account attempt. Never retain payloads or credentials.
export class TransportTiming {
  private readonly start = performance.now()
  readonly marks: Partial<Record<'connect' | 'open' | 'wsSend' | 'frame' | 'httpSend' | 'headers' | 'text', number>> = {}
  wsFrameBytes?: number
  wsSentBytes = 0
  wsIncremental?: boolean
  wsCloseCode?: number
  wsFrames?: number
  wsLastEvent?: string
  wsFallback?: string
  wsFullRetry?: boolean
  wsSticky?: boolean
  httpBytes?: number
  imageRecoveries?: number
  elapsed() { return Math.round(performance.now() - this.start) }
  mark(stage: keyof TransportTiming['marks']) { this.marks[stage] ??= this.elapsed() }
}

interface Request {
  timing?: TransportTiming
  model: DirectoryModel
  config: OpencodeGoConfig
  context: InferenceContext
  budget?: ContextBudget
  transport: ImageTransport
  projectImages?: (transport: ImageTransport, failure?: ImageRejection) => Promise<InferenceContext | undefined>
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
  delivery: { pending: boolean; outputStarted: boolean }
}

interface Attempt {
  request: Request
  incremental: boolean
  accepted: boolean
  outputStarted: boolean
  errorFrame?: string
  postOutputErrorFrame?: string
}

interface Connection {
  session: string
  account: string
  network: string
  lifetime: AbortController
  active?: Attempt
  draining?: boolean
}

interface StickyFallbackEntry {
  session: string
  account: string
  network: string
  reason: string
  touchedAt: number
}

interface DropCounterEntry {
  session: string
  account: string
  network: string
  count: number
  touchedAt: number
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

// The SDK replays an absent reasoning ciphertext as null, but compares the
// emitted item (or the completion's output) literally when selecting a delta.
function normalizeReasoning(frame: string): string {
  if (!frame.includes('"reasoning"') || !(frame.includes('"response.output_item.done"') || frame.includes('"response.completed"'))) return frame
  let event
  try { event = JSON.parse(frame) } catch { return frame }
  const items = event?.type === 'response.output_item.done' ? [event.item]
    : event?.type === 'response.completed' ? event.response?.output : undefined
  if (!Array.isArray(items)) return frame
  let changed = false
  for (const item of items) {
    if (item?.type === 'reasoning' && item.encrypted_content === undefined) {
      item.encrypted_content = null
      changed = true
    }
  }
  return changed ? JSON.stringify(event) : frame
}

// This runs on the SDK's serialized message, after checkpoint selection. A
// small delta is valid even when the complete history would exceed the limit.
async function sendMessage(entry: Connection, channel: WebSocket.Channel, frame: string, limit: number) {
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
  delivery.pending = true
  timing?.mark('wsSend')
  await channel.send(frame)
  if (timing) timing.wsSentBytes += bytes
}

export const RESPONSES_MIN_OUTPUT_TOKENS = 16

export interface TransportRequestConstraints {
  stableSession: boolean
  reservedMaxTokens?: number
  effort?: string
  hasStop?: boolean
}

/**
 * Whether a Chat Completions model request must use native HTTP because the
 * OpenAI Responses WebSocket wire protocol cannot represent it faithfully.
 */
function requiresNativeChatHttp(model: DirectoryModel, req: TransportRequestConstraints): boolean {
  if (model.api !== 'chat-completions') return false
  return (req.reservedMaxTokens !== undefined && req.reservedMaxTokens < RESPONSES_MIN_OUTPUT_TOKENS)
    || (Boolean(model.reasoningToggle) && req.effort === 'off')
    || Boolean(req.hasStop)
}

export function selectTransport(
  config: OpencodeGoConfig,
  model: DirectoryModel,
  req: TransportRequestConstraints,
): ImageTransport {
  if (config.transport !== 'websocket' || !req.stableSession) return 'http'
  if (model.api !== 'responses' && model.api !== 'compatible-responses' && model.api !== 'chat-completions') return 'http'
  if (assertBaseURL(config.baseURL) !== DEFAULT_BASE_URL || model.baseURL !== modelBaseURL(model.api, DEFAULT_BASE_URL)) return 'http'
  return requiresNativeChatHttp(model, req) ? 'http' : 'websocket'
}

export function usesResponsesWire(model: DirectoryModel, transport: ImageTransport): boolean {
  return transport === 'websocket' || model.api === 'responses' || model.api === 'compatible-responses'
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

// Transport/protocol rejections that must degrade directly to HTTP instead of
// attempting a same-protocol WebSocket full replay.
const HTTP_ONLY_FALLBACK_CODES = new Set([
  'first_frame_timeout', 'websocket_connection_limit_reached',
  'websocket_not_supported', 'unsupported_transport', 'unsupported_protocol', 'unsupported_model',
])

// Some Go gateways send a type without the code the SDK needs for recovery.
const HTTP_FALLBACK_CODES = new Set(['previous_response_not_found', ...HTTP_ONLY_FALLBACK_CODES])

// Transport-limit rejections that remain safe to fail over to HTTP after
// response.created when no output or usage evidence has been emitted.
// Protocol/transport capability errors (unsupported_*) occur before acceptance.
const POST_ACCEPT_FALLBACK_CODES = new Set([
  'first_frame_timeout', 'websocket_connection_limit_reached',
])

const LIFECYCLE_EVENTS = new Set([
  'response.created', 'response.in_progress', 'response.queued',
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

function classifyReceivedFrame(attempt: Attempt, frame: string): void {
  const { timing, delivery } = attempt.request
  let data: unknown
  try { data = JSON.parse(frame) } catch {
    attempt.outputStarted = true
    delivery.outputStarted = true
    return
  }
  if (!record(data)) {
    attempt.outputStarted = true
    delivery.outputStarted = true
    return
  }
  const type = typeof data.type === 'string' ? data.type : undefined
  const safeType = safeEventType(type)
  if (timing && safeType) timing.wsLastEvent = safeType

  if (type === 'error' || type === 'response.failed') {
    if (!attempt.outputStarted) {
      attempt.errorFrame ??= frame
    } else {
      attempt.postOutputErrorFrame ??= frame
    }
    return
  }
  if (type !== undefined && LIFECYCLE_EVENTS.has(type)) {
    attempt.accepted = true
    if (hasExecutionEvidence(data)) {
      attempt.outputStarted = true
      delivery.outputStarted = true
    }
    return
  }
  // Keepalives and provider notifications outside `response.*` carry no response
  // state (matching @opencode/ai open-responses-channel.js).
  if (type !== undefined && !type.startsWith('response.') && !hasExecutionEvidence(data)) {
    return
  }
  attempt.outputStarted = true
  delivery.outputStarted = true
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
  const sdkDelay = cause instanceof AIError && cause.retryAfterMs !== undefined
    && Number.isSafeInteger(cause.retryAfterMs) && cause.retryAfterMs > 0
    ? cause.retryAfterMs : undefined
  const retryAfterMs = sdkDelay ?? jsonRetryAfterMs(data, errorObj)
  return { data, status, code, hint, message: String(message), retryAfterMs }
}

// A rejected raw frame may only report cache or reasoning counts under
// token details. Inspect those before allowing any transport replay.
function hasReportedUsage(usage: unknown): boolean {
  const pending = [usage]
  while (pending.length) {
    const value = pending.pop()
    if ((typeof value === 'number' || typeof value === 'string') && Number(value) > 0) return true
    if (value && typeof value === 'object') {
      for (const child of Object.values(value)) pending.push(child)
    }
  }
  return false
}

// The SDK may classify a rejection before emitting any stream events. Inspect
// provider response envelopes only, never the request or prompt echoed by a proxy.
function hasExecutionEvidence(data: unknown): boolean {
  const pending = [data]
  while (pending.length) {
    const item = pending.pop()
    if (Array.isArray(item)) {
      for (const child of item) pending.push(child)
      continue
    }
    if (!record(item)) continue
    if (hasReportedUsage(item.usage) || hasReportedUsage(item.usageMetadata) || hasReportedUsage(item.usage_metadata)) return true
    // Responses, Chat Completions, Messages, Generate Content and Interactions.
    for (const output of [item.output, item.output_text, item.choices, item.content, item.tool_calls,
      item.candidates, item.outputs, item.steps, item.step, item.delta, item.content_block]) {
      if (typeof output === 'string' || Array.isArray(output)) {
        if (output.length) return true
      } else if (record(output) && Object.keys(output).length) return true
    }
    pending.push(item.error, item.errors, item.response, item.interaction, item.message)
  }
  return false
}

function httpExecutionReported(error: unknown): boolean {
  if (!(error instanceof AIError) || !error.reason.body) return false
  let data: unknown
  try { data = JSON.parse(error.reason.body) } catch { return false } // Plain-text 413s are valid rejections.
  return hasExecutionEvidence(data)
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
  // The SDK exposes the first code, which may be a generic outer error.
  const otherMedia = /\btoo_many_(?:pdfs|videos|audios)\b/i
  if (otherMedia.test(reason.code ?? '') || otherMedia.test(body)) return
  return { kind: 'count', detail: reason.message }
}

type ReplayAction =
  | { kind: 'retry-ws'; reason: string }
  | { kind: 'fallback-http'; reason: string; sticky: boolean }

// Inspect classified frames and transport errors to decide whether a same-protocol
// WS full replay, a sticky HTTP fallback, or a terminal error is safe.
function assertSafeReplay(attempt: Attempt, cause: unknown): ReplayAction {
  const { delivery, timing, budget } = attempt.request
  const reason = cause instanceof AIError ? cause.reason : undefined
  const closeCode = wsCloseCodeOf(cause)
  if (timing && closeCode !== undefined) timing.wsCloseCode = closeCode

  if (attempt.outputStarted) {
    if (attempt.postOutputErrorFrame !== undefined) {
      const parsed = extractFrameError(attempt.postOutputErrorFrame, cause, budget)
      if (parsed) {
        delivery.pending = false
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
      const fallbackReason = reason?._tag === 'Network'
        ? reason.code === 'message-too-large' ? 'message-too-large'
          : reason.code === '1009' ? '1009'
          : reason.phase === 'connect' ? 'handshake'
          : safeFallbackReason(reason.code) ?? outcome
        : outcome
      return { kind: 'fallback-http', reason: fallbackReason, sticky: true }
    }
    throw delivery.pending ? ambiguousDelivery('WebSocket', closeCode) : cause
  }

  const parsed = extractFrameError(attempt.errorFrame, cause, budget)
  if (!parsed || hasExecutionEvidence(parsed.data)) throw ambiguousDelivery('WebSocket', closeCode)

  const { status, code, hint, message, retryAfterMs } = parsed
  if (code === 'INVALID_REQUEST' && imageRejection(cause)) {
    delivery.pending = false
    throw cause
  }

  // Same-protocol WS full replay preserves the Responses wire format and prompt cache
  // when only an incremental checkpoint was lost (not a transport/protocol rejection).
  const transportRejection = hint !== undefined && HTTP_ONLY_FALLBACK_CODES.has(hint)
  if (!attempt.accepted && attempt.incremental && !transportRejection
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
        return { kind: 'fallback-http', reason: hint, sticky: true }
      }
    } else if (HTTP_FALLBACK_CODES.has(hint)) {
      return { kind: 'fallback-http', reason: hint, sticky: true }
    }
  }
  // Stale incremental requests can lack a gateway code. Specific account and
  // model rejections must reach DSH instead of being retried over HTTP.
  if (!attempt.accepted && outcome === 'rejected' && (code === 'INVALID_REQUEST' || code === 'AI_ERROR')) {
    return { kind: 'fallback-http', reason: safeFallbackReason(hint) ?? 'rejected', sticky: true }
  }
  delivery.pending = false
  throw LlmError.fromFailure({
    code, message,
    ...(status >= 400 ? { status } : {}),
    ...(retryAfterMs !== undefined ? { providerRetryAfterMs: retryAfterMs } : {}),
  })
}

function digest(values: unknown[]): string {
  return createHash('sha256').update(JSON.stringify(values)).digest('hex')
}

function networkKey(config: OpencodeGoConfig): string {
  return digest([config.enabled, config.baseURL, config.proxyURL, config.transport])
}

function stickyKey(sessionId: string, account: string, modelId: string, network: string): string {
  return digest([sessionId, account, modelId, network])
}

function rememberBounded<K, V>(map: Map<K, V>, key: K, value: V): void {
  map.delete(key)
  map.set(key, value)
  if (map.size > MAX_STICKY_ENTRIES) map.delete(map.keys().next().value!)
}

export function ambiguousDelivery(transport: 'WebSocket' | 'HTTP' = 'WebSocket', closeCode?: number): LlmError {
  const detail = closeCode !== undefined ? ` (code ${closeCode})` : ''
  return LlmError.fromFailure({
    code: 'AMBIGUOUS_DELIVERY', message: `${transport} delivery uncertain${detail}. Check this turn before retrying.`,
  })
}

type SocketOutcome =
  | { kind: 'completed' }
  | ReplayAction

export class Inference {
  private readonly connections = new Map<string, Connection>()
  private readonly httpFallbacks = new Map<string, StickyFallbackEntry>()
  private readonly wsDrops = new Map<string, DropCounterEntry>()
  private readonly idleMs: number
  private readonly pool: WebSocket.Pool
  private readonly client: ReturnType<typeof AI.make>
  private disposed = false

  constructor(transport: ProxyTransport, settings: SocketSettings = {}) {
    this.idleMs = settings.closeIdleAfter ?? IDLE_MS
    this.pool = WebSocket.pool({
      fallback: 'never', rotateAfter: settings.rotateAfter ?? ROTATE_MS,
      closeIdleAfter: this.idleMs,
      // The SDK owns rotation, handshake timeout and idle expiry. This index only
      // maps DSH sessions/accounts to its opaque keys. Rotation occurs mid-call.
      onEvent: ({ type, session }) => {
        if (type !== 'close' && type !== 'protocol-failure') return
        const entry = this.connections.get(session)
        if (!entry || entry.active) return
        if (type === 'protocol-failure') this.close(session)
        else this.connections.delete(session)
      },
      connector: { connect: (session, handshake) => {
        const entry = this.connections.get(session)
        if (!entry?.active) throw new Error('WebSocket session closed')
        const { request } = entry.active
        request.beforeSend()
        request.timing?.mark('connect')
        const connecting = settings.connect ? settings.connect(session, handshake)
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
      onSend: ({ session, frame }) => {
        const attempt = this.connections.get(session)?.active
        if (!attempt) throw new Error('WebSocket session closed')
        attempt.request.beforeSend()
        return stabilizeFullReplay(frame, attempt.request.model.api)
      },
      onReceive: ({ session, frame }) => {
        const attempt = this.connections.get(session)?.active
        if (attempt) {
          const { timing } = attempt.request
          timing?.mark('frame')
          if (timing) timing.wsFrames = (timing.wsFrames ?? 0) + 1
          classifyReceivedFrame(attempt, frame)
        }
        return normalizeReasoning(frame)
      },
    })
    this.client = AI.make({ webSocket: this.pool })
  }

  private close(key: string): void {
    const entry = this.connections.get(key)
    if (!entry) return
    this.connections.delete(key)
    entry.lifetime.abort()
    void this.pool.close(key).catch(() => {})
  }

  stickyFallback(sessionId: string, config: OpencodeGoConfig, model: DirectoryModel): string | undefined {
    const key = stickyKey(sessionId, config.apiKeyEnv, model.id, networkKey(config))
    const entry = this.httpFallbacks.get(key)
    if (!entry) return undefined
    const now = Date.now()
    if (now - entry.touchedAt >= this.idleMs) {
      this.httpFallbacks.delete(key)
      return undefined
    }
    entry.touchedAt = now
    rememberBounded(this.httpFallbacks, key, entry)
    return entry.reason
  }

  private markHttpFallback(req: Request, reason: string): void {
    const network = networkKey(req.config)
    const account = req.config.apiKeyEnv
    const key = stickyKey(req.sessionId, account, req.model.id, network)
    const safeReason = safeFallbackReason(reason) ?? 'fallback'
    this.wsDrops.delete(key)
    rememberBounded(this.httpFallbacks, key, {
      session: req.sessionId, account, network, reason: safeReason, touchedAt: Date.now(),
    })
  }

  private recordWsDrop(req: Request): void {
    const network = networkKey(req.config)
    const account = req.config.apiKeyEnv
    const key = stickyKey(req.sessionId, account, req.model.id, network)
    const now = Date.now()
    const previous = this.wsDrops.get(key)
    const count = previous && now - previous.touchedAt < this.idleMs ? previous.count + 1 : 1
    if (count >= MAX_CONSECUTIVE_WS_DROPS) {
      this.markHttpFallback(req, 'stream-failures')
      return
    }
    rememberBounded(this.wsDrops, key, {
      session: req.sessionId, account, network, count, touchedAt: now,
    })
  }

  private clearWsDrops(req: Request): void {
    const key = stickyKey(req.sessionId, req.config.apiKeyEnv, req.model.id, networkKey(req.config))
    this.wsDrops.delete(key)
  }

  clearSessionFallback(session: string): void {
    for (const [key, entry] of this.httpFallbacks) if (entry.session === session) this.httpFallbacks.delete(key)
    for (const [key, entry] of this.wsDrops) if (entry.session === session) this.wsDrops.delete(key)
  }

  drainSession(session: string): void {
    this.clearSessionFallback(session)
    for (const [key, entry] of this.connections) {
      if (entry.session !== session) continue
      if (entry.active) entry.draining = true
      else this.close(key)
    }
  }

  closeSession(session: string): void {
    this.clearSessionFallback(session)
    for (const [key, entry] of this.connections) if (entry.session === session) this.close(key)
  }

  closeAccount(account: string): void {
    for (const [key, entry] of this.httpFallbacks) if (entry.account === account) this.httpFallbacks.delete(key)
    for (const [key, entry] of this.wsDrops) if (entry.account === account) this.wsDrops.delete(key)
    for (const [key, entry] of this.connections) if (entry.account === account) this.close(key)
  }

  clear(): void {
    this.httpFallbacks.clear()
    this.wsDrops.clear()
    for (const key of this.connections.keys()) this.close(key)
  }

  sync(config: OpencodeGoConfig): void {
    const network = networkKey(config)
    const accounts = new Map(accountsOf(config).map(account => [account.apiKeyEnv, account]))
    for (const [key, entry] of this.httpFallbacks) {
      const account = accounts.get(entry.account)
      if (entry.network !== network || !account || account.enabled === false) this.httpFallbacks.delete(key)
    }
    for (const [key, entry] of this.wsDrops) {
      const account = accounts.get(entry.account)
      if (entry.network !== network || !account || account.enabled === false) this.wsDrops.delete(key)
    }
    for (const [key, entry] of this.connections) {
      const account = accounts.get(entry.account)
      if (entry.network !== network || !account) this.close(key)
      else if (account.enabled === false) {
        if (entry.active) entry.draining = true
        else this.close(key)
      }
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true
    this.clear()
    await this.pool.closeAll()
    await this.client.dispose()
  }

  private run(req: Request, key?: string) {
    const api = key ? 'responses' : req.model.api
    const native = nativeOptions(api, req)
    return this.client.stream({
      ...req.context, model: route(api, req), native, maxTokens: req.maxTokens, includeRaw: api === 'generate-content',
      temperature: req.model.temperature === false ? undefined : req.temperature,
      affinity: req.sessionId, stop: req.stop,
      http: { fetch: req.fetch, timeout: false },
    }, { signal: req.signal, webSocket: key ? { session: key, idleTimeout: false } : undefined })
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
          const sticky = outcome.kind === 'fallback-http' ? outcome.sticky : true
          if (req.timing) req.timing.wsFallback = reason
          if (sticky) this.markHttpFallback(req, reason)
          // Reproject the original history on a safe fallback. Once on HTTP,
          // keep any size recovery on HTTP for the remainder of this call.
          req.signal.throwIfAborted()
          const context = await req.projectImages?.('http') ?? req.context
          req = { ...req, transport: 'http', context }
        }
        for await (const event of this.run(req)) {
          observed = true
          yield event
        }
        return
      } catch (error) {
        // Block account failover as well as image retries, including on text-only calls.
        if (req.transport === 'http' && httpExecutionReported(error)) throw ambiguousDelivery('HTTP')
        if (observed || req.delivery.pending || !req.projectImages || retries >= 4) throw error
        req.signal.throwIfAborted()
        const failure = imageRejection(error)
        if (!failure) throw error
        const context = await req.projectImages(req.transport, failure)
        if (!context) throw error
        if (req.timing) req.timing.imageRecoveries = retries + 1
        req = { ...req, context }
      }
    }
  }

  private async *socketAttempt(req: Request): AsyncGenerator<StreamEvent, SocketOutcome> {
    const { sessionId, config, model, signal } = req
    const account = config.apiKeyEnv
    const key = digest([sessionId, account, req.credentialVersion, req.apiKey, model.id, model.api, model.baseURL, config.proxyURL])
    // Concurrent branches of one conversation must not mutate one another's checkpoint.
    if (this.connections.get(key)?.active) return { kind: 'fallback-http', reason: 'concurrent', sticky: false }
    for (const [other, entry] of this.connections) {
      if (other !== key && entry.session === sessionId && !entry.active) this.close(other)
    }
    const entry: Connection = this.connections.get(key) ?? {
      session: sessionId, account, network: networkKey(config), lifetime: new AbortController(),
    }
    const attempt: Attempt = { request: req, incremental: false, accepted: false, outputStarted: false }
    entry.active = attempt
    this.connections.set(key, entry)
    const abort = () => { if (this.connections.get(key) === entry) this.close(key) }
    signal.addEventListener('abort', abort, { once: true })
    // Drain through SDK completion before exposing finish. DSH consumers may
    // stop at that event, which would otherwise abort the pending checkpoint.
    let finish: Extract<StreamEvent, { type: 'finish' }> | undefined
    let action: ReplayAction | undefined
    try {
      for await (const event of this.run(req, key)) {
        attempt.outputStarted = true
        req.delivery.outputStarted = true
        if (event.type === 'finish') finish = event
        else yield event
      }
      if (!finish) {
        throw attempt.outputStarted ? streamClosed() : ambiguousDelivery()
      }
      this.clearWsDrops(req)
    } catch (error) {
      finish = undefined
      signal.throwIfAborted()
      if (entry.lifetime.signal.aborted) {
        if (attempt.outputStarted) throw streamClosed(wsCloseCodeOf(error))
        if (req.delivery.pending) throw ambiguousDelivery()
        throw new LlmError('WebSocket session closed', 'INVALID_PREPARED_CALL')
      }
      try {
        action = assertSafeReplay(attempt, error)
      } catch (terminal) {
        const dropped = attempt.outputStarted ? attempt.postOutputErrorFrame === undefined : attempt.errorFrame === undefined
        if (dropped) this.recordWsDrop(req)
        throw terminal
      }
      req.delivery.pending = false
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
