import { networkDiagnostic } from './network-errors.ts'
import { redact } from './redaction.ts'
import { Dispatcher1Wrapper, ProxyAgent, Socks5ProxyAgent, buildConnector, getGlobalDispatcher, type Dispatcher } from 'undici'
import { assertProxyURL, DEFAULT_BASE_URL } from '../shared/contracts.ts'
import { setTimeout as delay } from 'node:timers/promises'
import { Readable, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGunzip } from 'node:zlib'

export function waitWithSignal<T>(
  work: () => PromiseLike<T>,
  signal?: AbortSignal,
  abortReason: (signal: AbortSignal) => unknown = signal => signal.reason,
): Promise<T> {
  if (!signal) return Promise.resolve().then(work)
  if (signal.aborted) return Promise.reject(abortReason(signal))
  return new Promise<T>((resolve, reject) => {
    const cleanup = (): void => { signal.removeEventListener('abort', abort) }
    const abort = (): void => { cleanup(); reject(abortReason(signal)) }
    signal.addEventListener('abort', abort, { once: true })
    Promise.resolve().then(() => {
      signal.throwIfAborted()
      return work()
    }).then(value => { cleanup(); resolve(value) }, error => { cleanup(); reject(error) })
  })
}

export function bareHostConnector(connector: buildConnector.connector): buildConnector.connector {
  const bare = (host: string) => host.replace(/^\[|\]$/g, '')
  return (options, callback) => connector({ ...options, hostname: bare(options.hostname), host: options.host && bare(options.host) }, callback)
}

const socksProxyConnector = bareHostConnector(buildConnector({ timeout: 10_000 }))
const goOrigin = new URL(DEFAULT_BASE_URL).origin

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
      const agent = url.protocol === 'socks5:'
        ? new Socks5ProxyAgent(url, { connect: socksProxyConnector })
        : new ProxyAgent({ uri: address, proxyTunnel: true })
      // Adapt Node 24 fetch handlers and share the HTTP/1.1 tunnel with WebSocket upgrades.
      const dispatcher = new Dispatcher1Wrapper(agent)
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

  forInference(baseURL: string, proxyURL?: string): typeof globalThis.fetch {
    const proxied = this.forProxy(proxyURL)
    if (proxied) return proxied
    if (new URL(baseURL).origin !== goOrigin) return globalThis.fetch
    // Go SSE can reset HTTP/2 streams before headers (#220). As for proxy tunnels,
    // Undici's v1 wrapper sets allowH2=false and supports both Node 24 and 26 fetch.
    // Keep the host's dispatcher (including its proxy settings) and connection pool.
    return (input, init) => {
      const options: RequestInit & { dispatcher: Dispatcher } = {
        ...init, dispatcher: new Dispatcher1Wrapper(getGlobalDispatcher()),
      }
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

// Do not render the full error chain: connector messages can include credentials.
function transportCause(error: unknown) {
  let code: string | undefined
  for (let depth = 0; depth < 5 && error !== null && typeof error === 'object'; depth++) {
    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) return { timeout: true }
    if ('code' in error && typeof error.code === 'string') code ??= error.code
    error = 'cause' in error ? error.cause : undefined
  }
  return { code }
}

function retryableTransportFailure(error: unknown): boolean {
  return !(error instanceof SyntaxError || error instanceof RangeError) && RETRYABLE_CODES.has(transportCause(error).code ?? '')
}

export function transportFailure(error: unknown): string {
  const { timeout } = transportCause(error)
  if (timeout) return 'request timed out or was aborted'
  const code = networkDiagnostic(error)?.code
  return code ? 'network error (' + code + ')' : 'network request failed'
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

async function readBody(response: Response, maxBytes: number, signal: AbortSignal | undefined, preview: boolean) {
  const chunks: Uint8Array[] = []
  let size = 0
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  try {
    signal?.throwIfAborted()
    reader = response.body?.getReader()
    if (!reader) return { bytes: Buffer.alloc(0), incomplete: false }
    const read = reader.read.bind(reader)
    while (true) {
      const { done, value } = await waitWithSignal(read, signal)
      signal?.throwIfAborted()
      if (done) break
      const remaining = maxBytes - size
      if (preview && value.byteLength >= remaining) {
        chunks.push(value.subarray(0, remaining))
        void reader.cancel().catch(() => {})
        return { bytes: Buffer.concat(chunks, maxBytes), incomplete: true }
      }
      if (value.byteLength > remaining) throw new RangeError(`Response body exceeds ${maxBytes} byte limit`)
      size += value.byteLength
      chunks.push(value)
    }
    return { bytes: Buffer.concat(chunks, size), incomplete: false }
  } catch (error) {
    if (reader) void reader.cancel(error).catch(() => {})
    else cancelResponse(response, error)
    if (!preview) throw error
    return { bytes: Buffer.concat(chunks, size), incomplete: true }
  } finally { reader?.releaseLock() }
}

export async function readBoundedBody(response: Response, maxBytes: number, signal?: AbortSignal): Promise<Buffer> {
  return (await readBody(response, maxBytes, signal, false)).bytes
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
  signal?.throwIfAborted()
  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as unknown
  } catch (error) {
    throw new SyntaxError('Response is not valid JSON', { cause: error })
  }
}

const MAX_BODY_BYTES = 16 * 1024
const BODY_READ_TIMEOUT_MS = 1000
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
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(BODY_READ_TIMEOUT_MS)])
  const { bytes, incomplete } = await readBody(response, MAX_BODY_BYTES, signal, true)
  let text = bytes.toString('utf8').replace(/\uFFFD$/, '')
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
