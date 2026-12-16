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
import type { InferenceContext } from './conversion.ts'

const IDLE_MS = 10 * 60_000
const ROTATE_MS = 45 * 60_000
const MAX_WS_BYTES = 32 * 1024 * 1024

export interface SocketSettings {
  connect?: WebSocket.Connector['connect']
  maxMessageBytes?: number
  rotateAfter?: number
  closeIdleAfter?: number
}

// Monotonic offsets from the start of one account attempt. Never retain payloads or credentials.
export class TransportTiming {
  wsBytes?: number
  wsCloseCode?: number
  wsOversizeBytes?: number
  private readonly start = performance.now()
  readonly marks: Partial<Record<'connect' | 'open' | 'wsSend' | 'frame' | 'httpSend' | 'headers' | 'text', number>> = {}
  elapsed() { return Math.round(performance.now() - this.start) }
  mark(stage: keyof TransportTiming['marks']) { this.marks[stage] ??= this.elapsed() }
}

interface Request {
  timing?: TransportTiming
  model: DirectoryModel
  config: OpencodeGoConfig
  context: InferenceContext
  effort?: string
  thinkingBudget?: number
  sessionId: string
  stableSession: boolean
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
    let received = false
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
    const receive = new ReadableStream<string | Uint8Array>({
      start(controller) {
        endReceive = () => controller.close()
        socket.addEventListener('message', ({ data }) => {
          received = true
          if (!ended) controller.enqueue(typeof data === 'string' ? data : new Uint8Array(data))
        })
        socket.addEventListener('error', () => {
          endReceive = undefined
          if (!ended) controller.error(new Error('WebSocket connection failed'))
          close()
        })
        socket.addEventListener('close', ({ code }) => {
          // Do not discard buffered response frames or turn a late close into a rejection.
          if (!ended && !received) {
            endReceive = undefined
            controller.error(new AIError({ reason: new AIError.Network({
              message: 'WebSocket closed', transport: 'websocket', operation: 'read', phase: 'close', code: String(code),
            }) }))
          }
          close()
        })
      },
      cancel() { endReceive = undefined; close() },
    })
    socket.addEventListener('open', () => {
      resolve({ receive, close, send(frame) {
        if (socket.readyState !== UndiciSocket.OPEN) throw new Error('WebSocket not open')
        received = false
        socket.send(frame)
      } })
    })
  })
}

function socketEligible({ stableSession, model, config }: Request): boolean {
  return config.transport === 'websocket' && stableSession
    && (model.api === 'responses' || model.api === 'compatible-responses' || model.api === 'chat-completions')
    && assertBaseURL(config.baseURL) === DEFAULT_BASE_URL
    && model.baseURL === modelBaseURL(model.api, DEFAULT_BASE_URL)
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

// Let the SDK decode normal frames. Only inspect a single rejected frame when
// deciding whether a full replay could repeat output or billable work.
function assertSafeReplay(attempt: Attempt, cause: unknown): void {
  const { delivery } = attempt.request
  if (attempt.observed) throw delivery.pending ? ambiguousDelivery() : cause
  const reason = cause instanceof AIError ? cause.reason : undefined
  const outcome = reason?._tag === 'Network' ? reason.delivery : undefined
  if (attempt.firstFrame === undefined) {
    if (outcome === 'not-sent' || outcome === 'rejected') return
    throw delivery.pending ? ambiguousDelivery() : cause
  }
  let data
  try { data = JSON.parse(attempt.firstFrame) } catch { throw ambiguousDelivery() }
  const error = data?.error ?? data?.response?.error ?? data
  if ((data?.type !== 'error' && data?.type !== 'response.failed') || data?.output?.length || data?.response?.output?.length || error?.output?.length
    || hasReportedUsage(data.usage) || hasReportedUsage(data.response?.usage) || hasReportedUsage(error?.usage)) throw ambiguousDelivery()

  const status = Number(data.status ?? data.status_code ?? error.status ?? 0)
  const code = gatewayCode(reason, status, error)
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

export function ambiguousDelivery(): LlmError {
  return LlmError.fromFailure({
    code: 'AMBIGUOUS_DELIVERY', message: 'WebSocket delivery uncertain. Check this turn before retrying.',
  })
}

// The SDK replays absent reasoning ciphertext as null, but compares the
// original output against that replay literally when choosing a checkpoint.
function normalizeReasoning(frame: string): string {
  if (!frame.includes('reasoning') || (!frame.includes('response.output_item.done') && !frame.includes('response.completed'))) return frame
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

// Reject frames above the gateway message ceiling before writing to the wire
// so the turn can safely fall back to native HTTP without uploading an oversize payload.
function boundedChannel(
  channel: WebSocket.Channel,
  active: () => Request | undefined,
  maxMessageBytes = MAX_WS_BYTES,
): WebSocket.Channel {
  return {
    receive: channel.receive,
    close: () => channel.close(),
    send(frame) {
      const request = active()
      if (!request) throw new Error('WebSocket session closed')
      const bytes = Buffer.byteLength(frame)
      if (bytes > maxMessageBytes) {
        if (request.timing) request.timing.wsOversizeBytes = bytes
        throw new AIError({ reason: new AIError.Network({
          message: 'WebSocket message too large', transport: 'websocket', operation: 'write',
          phase: 'send', delivery: 'not-sent',
        }) })
      }
      request.beforeSend()
      if (request.timing) {
        request.timing.mark('wsSend')
        request.timing.wsBytes = bytes
      }
      request.delivery.pending = true
      return channel.send(frame)
    },
  }
}

export class Inference {
  private readonly connections = new Map<string, Connection>()
  private readonly pool: WebSocket.Pool
  private readonly client: ReturnType<typeof AI.make>
  private network?: string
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
          return boundedChannel(channel, () => entry.lifetime.signal.aborted ? undefined : entry.active?.request,
            settings.maxMessageBytes)
        })
      } },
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
    const network = digest([config.enabled, config.baseURL, config.proxyURL, config.transport, config.apiKeyEnv])
    if (this.network !== network) this.clear()
    this.network = network
    const accounts = new Map(accountsOf(config).map(account => [account.apiKeyEnv, account]))
    for (const [key, entry] of this.connections) {
      const account = accounts.get(entry.account)
      if (!account) this.close(key)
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
    req.signal.throwIfAborted()
    if (this.disposed) throw new LlmError('OpenCode adapter disposed', 'NO_ADAPTER')
    if (!socketEligible(req)) { yield* this.run(req); return }
    const { sessionId, config, model, signal } = req
    const account = config.apiKeyEnv
    const key = digest([sessionId, account, req.credentialVersion, req.apiKey, model.id, model.api, model.baseURL, config.proxyURL])
    // Concurrent branches of one conversation must not mutate one another's checkpoint.
    if (this.connections.get(key)?.active) { yield* this.run(req); return }
    for (const [other, entry] of this.connections) {
      if (other !== key && entry.session === sessionId && !entry.active) this.close(other)
    }
    const entry: Connection = this.connections.get(key) ?? { session: sessionId, account, lifetime: new AbortController() }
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
      if (req.timing && error instanceof AIError && error.reason._tag === 'Network'
        && error.reason.phase === 'close' && /^\d{4}$/.test(error.reason.code ?? '')) {
        req.timing.wsCloseCode = Number(error.reason.code)
      }
      assertSafeReplay(attempt, error)
      req.delivery.pending = false
    } finally {
      signal.removeEventListener('abort', abort)
      entry.active = undefined
      if (!finish || entry.draining) abort()
    }
    if (finish) { yield finish; return }
    // A confirmed rejection is the only post-send path back to native HTTP.
    signal.throwIfAborted()
    yield* this.run(req)
  }
}
