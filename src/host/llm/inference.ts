import { createHash } from 'node:crypto'
import { ReadableStream } from 'node:stream/web'
import { WebSocket as UndiciSocket } from 'undici'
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
import { gatewayCode } from './errors.ts'
import { assertBaseURL } from '../config.ts'
import { modelBaseURL, type Api, type DirectoryModel } from './directory.ts'
import type { ImageRejection, ImageTransport } from './image-limits.ts'
import type { InferenceContext } from './conversion.ts'
import { record } from './replay.ts'
import { stabilizeFullReplay } from './wire-normalize.ts'

const IDLE_MS = 10 * 60_000
const ROTATE_MS = 45 * 60_000
const MAX_WS_MESSAGE_BYTES = 32 * 1024 * 1024

export interface SocketSettings {
  connect?: WebSocket.Connector['connect']
  rotateAfter?: number
  closeIdleAfter?: number
  maxMessageBytes?: number
}

// Monotonic offsets from the start of one account attempt. Never retain payloads or credentials.
export class TransportTiming {
  private readonly start = performance.now()
  readonly marks: Partial<Record<'connect' | 'open' | 'wsSend' | 'frame' | 'httpSend' | 'headers' | 'text', number>> = {}
  wsFrameBytes?: number
  wsSentBytes = 0
  wsIncremental?: boolean
  wsCloseCode?: number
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
  delivery: { pending: boolean }
}

interface Attempt {
  request: Request
  observed: boolean
  firstFrame?: string
}

interface Connection {
  session: string
  account: string
  network: string
  lifetime: AbortController
  active?: Attempt
  draining?: boolean
}

export function connectSocket(
  handshake: WebSocket.Handshake, transport: ProxyTransport, proxy: string | undefined, signal: AbortSignal,
): Promise<WebSocket.Channel> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const socket = new UndiciSocket(handshake.url, { headers: { ...handshake.headers }, dispatcher: transport.dispatcherFor(proxy) })
    socket.binaryType = 'arraybuffer'
    let ended = false
    let peerCloseCode: number | undefined
    let endReceive: (() => void) | undefined
    const close = () => {
      if (ended) return
      ended = true
      endReceive?.()
      signal.removeEventListener('abort', close)
      reject(new Error('WebSocket handshake failed'))
      if (socket.readyState < UndiciSocket.CLOSING) socket.close()
    }
    signal.addEventListener('abort', close, { once: true })
    const messages = new ReadableStream<string | Uint8Array>({
      start(controller) {
        endReceive = () => controller.close()
        socket.addEventListener('message', ({ data }) => {
          if (!ended) controller.enqueue(typeof data === 'string' ? data : new Uint8Array(data))
        })
        socket.addEventListener('error', () => {
          endReceive = undefined
          if (!ended) controller.error(new Error('WebSocket connection failed'))
          close()
        })
        socket.addEventListener('close', ({ code }) => {
          if (ended) return
          peerCloseCode = code
          close()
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
    }
    socket.addEventListener('open', () => {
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
  if (timing) {
    timing.wsFrameBytes = bytes
    timing.wsIncremental = frame.includes('"previous_response_id"') && typeof JSON.parse(frame).previous_response_id === 'string'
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

export function initialTransport(config: OpencodeGoConfig, model: DirectoryModel, stableSession: boolean): ImageTransport {
  return config.transport === 'websocket' && stableSession
    && (model.api === 'responses' || model.api === 'compatible-responses' || model.api === 'chat-completions')
    && assertBaseURL(config.baseURL) === DEFAULT_BASE_URL
    && model.baseURL === modelBaseURL(model.api, DEFAULT_BASE_URL)
    ? 'websocket' : 'http'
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

// Some Go gateways send a type without the code the SDK needs for recovery.
const HTTP_FALLBACK_CODES = new Set([
  'previous_response_not_found', 'first_frame_timeout', 'websocket_connection_limit_reached',
  'websocket_not_supported', 'unsupported_transport', 'unsupported_protocol', 'unsupported_model',
])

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

// Let the SDK decode normal frames. Only inspect a single rejected frame when
// deciding whether a full replay could repeat output or billable work.
function assertSafeReplay(attempt: Attempt, cause: unknown): void {
  const { delivery, timing } = attempt.request
  const reason = cause instanceof AIError ? cause.reason : undefined
  if (timing && reason?._tag === 'Network' && reason.phase === 'close' && /^\d{4}$/.test(reason.code ?? '')) {
    timing.wsCloseCode = Number(reason.code)
  }
  if (attempt.observed) throw delivery.pending ? ambiguousDelivery() : cause
  const outcome = reason?._tag === 'Network' ? reason.delivery : undefined
  if (attempt.firstFrame === undefined) {
    if (outcome === 'not-sent' || outcome === 'rejected') return
    throw delivery.pending ? ambiguousDelivery() : cause
  }
  let data
  try { data = JSON.parse(attempt.firstFrame) } catch { throw ambiguousDelivery() }
  const error = data?.error ?? data?.response?.error ?? data
  if ((data?.type !== 'error' && data?.type !== 'response.failed') || hasExecutionEvidence(data)) throw ambiguousDelivery()

  const status = Number(data.status ?? data.status_code ?? error.status ?? 0)
  const code = gatewayCode(reason, status, error)
  if (code === 'INVALID_REQUEST' && imageRejection(cause)) {
    delivery.pending = false
    throw cause
  }
  // Never turn a server failure into a second inference, even with a stale checkpoint hint.
  const hint = error.code ?? error.type
  const transportLimit = code === 'RATE_LIMIT' && status === 429
    && (hint === 'websocket_connection_limit_reached' || hint === 'first_frame_timeout')
  if (HTTP_FALLBACK_CODES.has(hint) && (transportLimit || code === 'INVALID_REQUEST' || code === 'AI_ERROR')) return
  // Stale incremental requests can lack a gateway code. Specific account and
  // model rejections must reach DSH instead of being retried over HTTP.
  if (outcome === 'rejected' && (code === 'INVALID_REQUEST' || code === 'AI_ERROR')) return
  delivery.pending = false
  throw LlmError.fromFailure({ code, message: String(error.message || 'WebSocket request rejected') })
}

function digest(values: unknown[]): string {
  return createHash('sha256').update(JSON.stringify(values)).digest('hex')
}

function networkKey(config: OpencodeGoConfig): string {
  return digest([config.enabled, config.baseURL, config.proxyURL, config.transport])
}

export function ambiguousDelivery(transport: 'WebSocket' | 'HTTP' = 'WebSocket'): LlmError {
  return LlmError.fromFailure({
    code: 'AMBIGUOUS_DELIVERY', message: `${transport} delivery uncertain. Check this turn before retrying.`,
  })
}

export class Inference {
  private readonly connections = new Map<string, Connection>()
  private readonly pool: WebSocket.Pool
  private readonly client: ReturnType<typeof AI.make>
  private disposed = false

  constructor(transport: ProxyTransport, settings: SocketSettings = {}) {
    this.pool = WebSocket.pool({
      fallback: 'never', rotateAfter: settings.rotateAfter ?? ROTATE_MS,
      closeIdleAfter: settings.closeIdleAfter ?? IDLE_MS,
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
          : connectSocket(handshake, transport, request.config.proxyURL, entry.lifetime.signal)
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
        attempt?.request.timing?.mark('frame')
        if (attempt && !attempt.observed) {
          if (attempt.firstFrame === undefined) attempt.firstFrame = frame
          else { attempt.observed = true; attempt.firstFrame = undefined }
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

  closeSession(session: string): void {
    for (const [key, entry] of this.connections) if (entry.session === session) this.close(key)
  }

  closeAccount(account: string): void {
    for (const [key, entry] of this.connections) if (entry.account === account) this.close(key)
  }

  clear(): void {
    for (const key of this.connections.keys()) this.close(key)
  }

  sync(config: OpencodeGoConfig): void {
    const network = networkKey(config)
    const accounts = new Map(accountsOf(config).map(account => [account.apiKeyEnv, account]))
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
    for (let retries = 0; ; retries++) {
      req.signal.throwIfAborted()
      if (this.disposed) throw new LlmError('OpenCode adapter disposed', 'NO_ADAPTER')
      let observed = false
      try {
        if (req.transport === 'websocket') {
          if (yield* this.socketAttempt(req)) return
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

  private async *socketAttempt(req: Request): AsyncGenerator<StreamEvent, boolean> {
    const { sessionId, config, model, signal } = req
    const account = config.apiKeyEnv
    const key = digest([sessionId, account, req.credentialVersion, req.apiKey, model.id, model.api, model.baseURL, config.proxyURL])
    // Concurrent branches of one conversation must not mutate one another's checkpoint.
    if (this.connections.get(key)?.active) return false
    for (const [other, entry] of this.connections) {
      if (other !== key && entry.session === sessionId && !entry.active) this.close(other)
    }
    const entry: Connection = this.connections.get(key) ?? {
      session: sessionId, account, network: networkKey(config), lifetime: new AbortController(),
    }
    const attempt: Attempt = { request: req, observed: false }
    entry.active = attempt
    this.connections.set(key, entry)
    const abort = () => { if (this.connections.get(key) === entry) this.close(key) }
    signal.addEventListener('abort', abort, { once: true })
    // Drain through SDK completion before exposing finish. DSH consumers may
    // stop at that event, which would otherwise abort the pending checkpoint.
    let finish: Extract<StreamEvent, { type: 'finish' }> | undefined
    try {
      for await (const event of this.run(req, key)) {
        attempt.observed = true
        attempt.firstFrame = undefined
        if (event.type === 'finish') finish = event
        else yield event
      }
      if (!finish) throw ambiguousDelivery()
    } catch (error) {
      finish = undefined
      signal.throwIfAborted()
      if (entry.lifetime.signal.aborted) {
        if (req.delivery.pending) throw ambiguousDelivery()
        throw new LlmError('WebSocket session closed', 'INVALID_PREPARED_CALL')
      }
      assertSafeReplay(attempt, error)
      req.delivery.pending = false
    } finally {
      signal.removeEventListener('abort', abort)
      entry.active = undefined
      if (!finish || entry.draining) abort()
    }
    if (!finish) return false
    yield finish
    return true
  }
}
