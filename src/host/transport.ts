import { redact } from './redaction.ts'
import { ProxyAgent, Socks5ProxyAgent, buildConnector, type Dispatcher } from 'undici'
import { assertProxyURL } from '../shared/contracts.ts'
import { setTimeout as delay } from 'node:timers/promises'
import { Readable, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGunzip } from 'node:zlib'
import { isContextWindowExceededError, isQuotaExceededError } from '@deepseek-ai/dsh-llm'

export function retryAfterDeadline(value: string | null, now = Date.now(), serverDate?: string | null): number | undefined {
  if (value === null) return undefined
  const raw = value.trim()
  let delay: number
  if (/^\d+$/.test(raw)) delay = Number(raw) * 1000
  else {
    if (!/^(?:[A-Za-z]{3},|[A-Za-z]+,|[A-Za-z]{3} [A-Za-z]{3} )/.test(raw)) return undefined
    const date = Date.parse(raw)
    const server = serverDate ? Date.parse(serverDate) : NaN
    delay = Math.max(0, date - (Number.isFinite(server) ? server : now))
  }
  const until = now + delay
  return Number.isSafeInteger(until) && until >= now && until <= 8.64e15 ? until : undefined
}

export function waitWithSignal<T>(work: () => PromiseLike<T>, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) return Promise.reject(signal.reason)
  return new Promise<T>((resolve, reject) => {
    const cleanup = (): void => { signal?.removeEventListener('abort', abort) }
    const abort = (): void => { cleanup(); reject(signal!.reason) }
    signal?.addEventListener('abort', abort, { once: true })
    Promise.resolve().then(() => {
      signal?.throwIfAborted()
      return work()
    }).then(value => { cleanup(); resolve(value) }, error => { cleanup(); reject(error) })
  })
}

export function bareHostConnector(connector: buildConnector.connector): buildConnector.connector {
  const bare = (host: string) => host.replace(/^\[|\]$/g, '')
  return (options, callback) => connector({ ...options, hostname: bare(options.hostname), host: options.host && bare(options.host) }, callback)
}

const socksProxyConnector = bareHostConnector(buildConnector({ timeout: 10_000 }))

export class ProxyTransport {
  private current: { address: string; dispatcher: Dispatcher } | undefined
  private readonly retired = new Set<Dispatcher>()
  private disposed = false

  dispatcherFor(raw?: string): Dispatcher | undefined {
    if (this.disposed) throw new Error('OpenCode Go proxy transport is disposed')
    const address = assertProxyURL(raw)
    if (!address) { this.retire(); return undefined }
    if (this.current?.address !== address) {
      const url = new URL(address)
      const dispatcher = url.protocol === 'socks5:' ? new Socks5ProxyAgent(url, { connect: socksProxyConnector }) : new ProxyAgent(address)
      this.retire()
      this.current = { address, dispatcher }
    }
    return this.current.dispatcher
  }

  forProxy(raw?: string): typeof globalThis.fetch | undefined {
    const address = assertProxyURL(raw)
    if (!address) { this.retire(); return undefined }
    return async (input, init) => {
      const options: RequestInit & { dispatcher?: Dispatcher } = { ...init, dispatcher: this.dispatcherFor(address) }
      return globalThis.fetch(input, options)
    }
  }

  private retire(): void {
    if (!this.current) return
    const { dispatcher } = this.current
    this.current = undefined
    this.retired.add(dispatcher)
    void dispatcher.close().catch(() => dispatcher.destroy()).catch(() => {})
      .finally(() => { this.retired.delete(dispatcher) })
  }

  async dispose(): Promise<void> {
    this.disposed = true
    const dispatchers = [...this.retired, ...(this.current ? [this.current.dispatcher] : [])]
    this.current = undefined
    this.retired.clear()
    await Promise.all(dispatchers.map(dispatcher => dispatcher.destroy().catch(() => {})))
  }
}

const RETRYABLE_CODES = new Set(['ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET', 'EAI_AGAIN'])

function errorCauses(error: unknown): object[] {
  const causes: object[] = []
  for (let depth = 0; depth < 5 && error !== null && typeof error === 'object'; depth += 1) {
    causes.push(error)
    error = 'cause' in error ? error.cause : undefined
  }
  return causes
}

function retryableTransportFailure(error: unknown): boolean {
  if (error instanceof SyntaxError || error instanceof RangeError) return false
  for (const cause of errorCauses(error)) {
    if (cause instanceof Error && (cause.name === 'TimeoutError' || cause.name === 'AbortError')) return false
    if ('code' in cause && typeof cause.code === 'string') return RETRYABLE_CODES.has(cause.code)
  }
  return false
}

export function transportFailure(error: unknown): string {
  const causes = errorCauses(error)
  if (causes.some(cause => cause instanceof Error && (cause.name === 'TimeoutError' || cause.name === 'AbortError'))) {
    return 'request timed out or was aborted'
  }
  for (const cause of causes) {
    if ('code' in cause && typeof cause.code === 'string' && /^[A-Z][A-Z0-9_]+$/.test(cause.code)) {
      return `network error (${cause.code})`
    }
  }
  return 'network request failed'
}

export async function fetchJsonResponse(
  url: string, init: RequestInit, maxBytes: number, encoding: 'identity' | 'gzip' = 'identity',
  fetcher: typeof globalThis.fetch = globalThis.fetch,
  readError?: (response: Response) => Promise<unknown>,
): Promise<{ response: Response; body: unknown }> {
  if ((init.method ?? 'GET').toUpperCase() !== 'GET') throw new TypeError('JSON requests must use GET')
  const headers = new Headers(init.headers)
  headers.set('accept-encoding', encoding)
  const options = { ...init, method: 'GET', headers }
  const signal = init.signal ?? undefined
  for (let attempt = 0; ; attempt += 1) {
    signal?.throwIfAborted()
    try {
      const response = await waitWithSignal(async () => {
        const response = await fetcher(url, options)
        if (signal?.aborted) {
          cancelResponse(response, signal.reason)
          signal.throwIfAborted()
        }
        return response
      }, signal)
      if (!response.ok) {
        if (readError) {
          let body: unknown
          try { body = await waitWithSignal(() => readError(response), signal) }
          catch {
            signal?.throwIfAborted()
          }
          finally { cancelResponse(response) }
          signal?.throwIfAborted()
          return { response, body }
        }
        cancelResponse(response)
        signal?.throwIfAborted()
        return { response, body: undefined }
      }
      const body = await readJsonResponse(response, maxBytes, { gzip: encoding === 'gzip', signal })
      signal?.throwIfAborted()
      return { response, body }
    } catch (error) {
      signal?.throwIfAborted()
      if (attempt > 0 || !retryableTransportFailure(error)) throw error
      await delay(150, undefined, { signal })
    }
  }
}

function cancelResponse(response: Response, reason?: unknown): void {
  void response.body?.cancel(reason).catch(() => {})
}

export async function readBoundedBody(response: Response, maxBytes: number, signal?: AbortSignal): Promise<Buffer> {
  if (signal?.aborted) { cancelResponse(response, signal.reason); signal.throwIfAborted() }
  if (response.body === null) return Buffer.alloc(0)
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await waitWithSignal(() => reader.read(), signal)
      signal?.throwIfAborted()
      if (done) return Buffer.concat(chunks, size)
      if (value.byteLength > maxBytes - size) {
        throw new RangeError(`Response body exceeds ${maxBytes} byte limit`)
      }
      size += value.byteLength
      chunks.push(value)
    }
  } catch (error) {
    void reader.cancel(error).catch(() => {})
    throw error
  } finally {
    reader.releaseLock()
  }
}

async function readGzipBody(bytes: Buffer, maxBytes: number, signal?: AbortSignal | null): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  await pipeline(Readable.from([bytes]), createGunzip(), new Writable({
    write(chunk: Buffer, _encoding, done) {
      if (chunk.length > maxBytes - size) {
        done(new RangeError(`Response body exceeds ${maxBytes} byte limit`))
        return
      }
      size += chunk.length
      chunks.push(chunk)
      done()
    },
  }), { signal: signal ?? undefined })
  return Buffer.concat(chunks, size)
}

export async function readJsonResponse(
  response: Response, maxBytes: number, options: { gzip?: boolean; signal?: AbortSignal | null } = {},
): Promise<unknown> {
  const signal = options.signal ?? undefined
  let bytes = await readBoundedBody(response, maxBytes, signal)
  if (options.gzip && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    try {
      bytes = await readGzipBody(bytes, maxBytes, signal)
    } catch (error) {
      options.signal?.throwIfAborted()
      if (error instanceof RangeError) throw error
      throw new SyntaxError('Response is not valid gzip', { cause: error })
    }
  }
  const body = await (() => {
    signal?.throwIfAborted()
    try {
      return JSON.parse(new TextDecoder().decode(bytes)) as unknown
    } catch (error) {
      throw new SyntaxError('Response is not valid JSON', { cause: error })
    }
  })()
  signal?.throwIfAborted()
  return body
}

interface GatewayContextBudget {
  contextWindow?: number
  maxTokens?: number
  estimatedContextTokens?: number
}

export function classifyGatewayError(status: number, body: string, budget: GatewayContextBudget = {}): string {
  let error: { type?: unknown; code?: unknown; message?: unknown } | undefined
  let modelOnly = false
  try {
    const parsed = JSON.parse(body)
    error = parsed?.error && typeof parsed.error === 'object' ? parsed.error : parsed
    modelOnly = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      && typeof parsed.model === 'string' && Object.keys(parsed).length === 1
  } catch {}
  const types = [error?.type, error?.code].filter((value): value is string => typeof value === 'string')
    .map(value => value.replace(/[^a-z0-9]/gi, '').toLowerCase())
  if (types.some(type => ['modelerror', 'modelnotfound', 'unknownmodel'].includes(type))) return 'UNKNOWN_MODEL'
  if (types.some(type => ['creditserror', 'monthlylimiterror', 'userlimiterror', 'gousagelimiterror',
    'insufficientquota', 'quotaexceeded'].includes(type))) return 'QUOTA'
  if (types.some(type => ['autherror', 'authenticationerror', 'invalidapikey', 'invalidkey'].includes(type))) return 'INVALID_CREDENTIAL'
  if (types.some(type => ['regionerror', 'datapolicyerror', 'permissionerror', 'permissiondenied'].includes(type))) return 'PERMISSION_DENIED'
  if (types.some(type => ['ratelimiterror', 'ratelimitexceeded'].includes(type))) return 'RATE_LIMIT'
  const message = typeof error?.message === 'string' ? error.message : body
  if ([401, 402, 403, 429].includes(status) && isQuotaExceededError(message)) return 'QUOTA'
  if ([401, 402, 403].includes(status)
    && /(?:invalid|incorrect|expired)[ _-]?(?:api[ _-]?)?key|invalid credential/i.test(message)) return 'INVALID_CREDENTIAL'
  if (status === 401) return 'AUTH'
  if (status === 402 || status === 403) return 'PERMISSION_DENIED'
  if (status === 404) return 'UNKNOWN_MODEL'
  if (status === 429) return 'RATE_LIMIT'
  if (status === 408 || status === 504) return 'TIMEOUT'
  if (status >= 500) return 'SERVER'
  if (status === 400 || status === 413 || status === 422) {
    if (isContextWindowExceededError([error?.type, error?.code, message].join(' '))) return 'CONTEXT_WINDOW_EXCEEDED'
    const { contextWindow, estimatedContextTokens, maxTokens = 0 } = budget
    if (status === 400 && modelOnly && contextWindow !== undefined && Number.isFinite(contextWindow) && contextWindow > 0
      && estimatedContextTokens !== undefined && Number.isFinite(estimatedContextTokens) && estimatedContextTokens >= 0
      && Number.isFinite(maxTokens) && maxTokens >= 0
      && estimatedContextTokens + maxTokens >= contextWindow * 0.8) return 'CONTEXT_WINDOW_EXCEEDED'
    return 'INVALID_REQUEST'
  }
  return 'AI_ERROR'
}

// A concrete gateway response supersedes message heuristics. A generic 4xx
// must not erase the SDK's more precise context-overflow diagnosis.
function mergeGatewayFailure(gateway: string | undefined, sdk: string): string {
  if (!gateway || gateway === 'AI_ERROR') return sdk
  if (gateway === 'INVALID_REQUEST' && sdk === 'CONTEXT_WINDOW_EXCEEDED') return sdk
  return gateway
}

const MAX_BODY_BYTES = 16 * 1024
const BODY_READ_TIMEOUT_MS = 1000

interface BodyPreview {
  text: string
  bytes: number
  truncated: boolean
  readFailed?: boolean
}

// The SDK still needs the original inference response. For usage we own the
// body, so stop at the cap without waiting for another possibly stalled read.
async function readBodyPreview(
  response: Response, mode: 'clone' | 'consume', callerSignal?: AbortSignal | null,
): Promise<BodyPreview> {
  const timeout = AbortSignal.timeout(BODY_READ_TIMEOUT_MS)
  const signal = callerSignal ? AbortSignal.any([callerSignal, timeout]) : timeout
  const chunks: Uint8Array[] = []
  let bytes = 0
  let truncated = false
  let readFailed = false
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  try {
    if (mode === 'clone') signal.throwIfAborted()
    reader = (mode === 'clone' ? response.clone() : response).body?.getReader()
    if (reader) {
      const current = reader
      while (true) {
        const { done, value } = await waitWithSignal(() => current.read(), signal)
        if (done) break
        const remaining = MAX_BODY_BYTES - bytes
        const count = Math.min(value.byteLength, remaining)
        if (count) chunks.push(value.slice(0, count))
        bytes += count
        if (value.byteLength > remaining || mode === 'consume' && bytes === MAX_BODY_BYTES) {
          truncated = true
          break
        }
      }
    }
  } catch {
    readFailed = true
  } finally {
    // Cancelling a cloned branch may wait for its peer to finish.
    if (reader) {
      void reader.cancel().catch(() => {})
      reader.releaseLock()
    }
  }
  const text = Buffer.concat(chunks, bytes).toString('utf8').replace(/\uFFFD$/, '')
  return { text, bytes, truncated, ...readFailed ? { readFailed } : {} }
}

export class GatewayDiagnostics {
  private retryAt: number | undefined
  private transportFailed = false
  private evidence: Promise<{ status: number; code: string; body: BodyPreview }> | undefined
  constructor(private readonly options: GatewayContextBudget & {
    provider: string
    model: string
    apiKey: string
    proxyURL?: string
    fetch?: typeof globalThis.fetch
  }) {}

  readonly fetch: typeof globalThis.fetch = async (input, init) => {
    let response: Response
    try { response = await (this.options.fetch ?? globalThis.fetch)(input, init) }
    catch (error) { this.transportFailed = true; throw error }
    if (!response.ok) {
      this.retryAt = retryAfterDeadline(response.headers.get('retry-after'), Date.now(), response.headers.get('date'))
      const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined)
      this.evidence = readBodyPreview(response, 'clone', signal).then(body => ({
        status: response.status,
        code: classifyGatewayError(response.status, body.text, this.options),
        body: { ...body, text: redact(body.text, this.options, !!(body.truncated || body.readFailed)) },
      }))
    }
    return response
  }

  async failureCode(fallback: string): Promise<string> {
    if (this.transportFailed) return 'NETWORK'
    return mergeGatewayFailure((await this.evidence)?.code, fallback)
  }

  retryDeadline(): number | undefined { return this.retryAt }

  async failureMessage(original: string): Promise<string> {
    let message = redact(original, this.options)
    const evidence = await this.evidence
    if (!evidence) return `${this.options.provider}/${this.options.model}: ${message}`
    const { status, body } = evidence
    if (body.bytes > 0 && message.includes('status code (no body)')) message = `${status} ${body.text.slice(0, 1024)}`
    const presence = body.bytes > 0 ? 'nonempty' : body.readFailed ? 'unavailable' : 'empty'
    message += ` [HTTP ${status}; response body: ${presence}${body.truncated ? ', truncated' : ''}${body.readFailed ? ', incomplete read' : ''}]`
    if ([400, 413, 422].includes(status)) {
      const { maxTokens, contextWindow } = this.options
      const allowance = typeof maxTokens === 'number' ? `max_tokens=${maxTokens}` : 'output allowance unavailable'
      const window = typeof contextWindow === 'number' ? `; context window=${contextWindow}` : ''
      message += ` [${allowance}${window}. For context capacity failures, compact the conversation (/compact) or lower this model's Max output in OpenCode Go settings, then retry.]`
    }
    return `${this.options.provider}/${this.options.model}: ${message}`
  }
}

const MAX_REASON_CHARS = 256

interface UsageErrorOptions {
  apiKey: string
  baseURL: string
  proxyURL: string
  signal: AbortSignal
}

function errorMessage(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const error = value as Record<string, unknown>
  for (const field of ['message', 'detail', 'reason', 'error_description']) {
    if (typeof error[field] === 'string' && error[field].trim()) return error[field]
  }
  return errorMessage(error.data) ?? (typeof error.type === 'string' ? error.type
    : typeof error.code === 'string' ? error.code : undefined)
}

export async function readUsageError(response: Response, options: UsageErrorOptions): Promise<string | undefined> {
  const preview = await readBodyPreview(response, 'consume', options.signal)
  const incomplete = !!(preview.readFailed || preview.truncated)
  let text = preview.text
  try {
    const body: unknown = JSON.parse(text)
    text = errorMessage(body && typeof body === 'object' && 'error' in body ? body.error : undefined)
      ?? errorMessage(body) ?? ''
  } catch {
    if (/^\s*[\[{]/.test(text)) return undefined
  }
  text = redact(text, options, incomplete)
    .replace(/<!--[\s\S]*?(?:-->|$)|<(script|style)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ').trim()
  return text ? text.slice(0, MAX_REASON_CHARS) + (text.length > MAX_REASON_CHARS || incomplete ? '…' : '') : undefined
}
