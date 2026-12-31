import { gzipSync } from 'node:zlib'
import { createServer, type RequestListener } from 'node:http'
import { once } from 'node:events'
import { Socket } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AI, AIError } from '@opencode/ai'
import { model as chat } from '@opencode/ai/providers/openai-compatible'
import { toStreamChunks } from '../../src/host/llm/conversion.ts'
import { diagnosticURL, redact } from '../../src/host/redaction.ts'
import {
  bareHostConnector,
  fetchJsonResponse,
  readJsonResponse,
  transportFailure,
  ProxyTransport,
} from '../../src/host/transport.ts'
import { Context } from '@deepseek-ai/cordis'
import { gatewayFailure } from '../../src/host/llm/errors.ts'
import { createUserMessage, LlmError } from '@deepseek-ai/dsh-llm'
import { OpencodeGoAdapter } from '../../src/host/llm/adapter.ts'
import { assertProxyURL } from '../../src/shared/contracts.ts'
import { GoUsageService } from '../../src/host/usage.ts'
import { configOf } from '../support/host.ts'
import { mockProxy } from '../support/proxy.ts'
import { closeMockGateways, googleTextEvents, listingBody, mockGateway, textEvents } from '../support/gateway.ts'
import { modelsDocument, modelEntry, protocolEntry } from '../support/data.ts'

describe("bounded HTTP", () => {
  const cleanups: Array<() => Promise<unknown>> = []

  afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

  async function localEndpoint(listener: RequestListener): Promise<string> {
    const server = createServer(listener)
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    cleanups.push(() => new Promise<void>((resolve, reject) => {
      server.closeAllConnections()
      server.close(error => error ? reject(error) : resolve())
    }))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('missing server address')
    return `http://127.0.0.1:${address.port}/models`
  }

  describe('readJsonResponse', () => {
    it('accepts ordinary UTF-8 JSON, including a leading BOM', async () => {
      const document = { name: '模型', data: ['a', 'b'] }
      const body = Buffer.from(JSON.stringify(document))

      await expect(readJsonResponse(new Response(body), 1024)).resolves.toEqual(document)
      await expect(readJsonResponse(new Response(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), body])), 1024))
        .resolves.toEqual(document)
    })

    it('allows the exact input byte limit and counts UTF-8 bytes', async () => {
      const document = { name: '模型' }
      const body = Buffer.from(JSON.stringify(document))

      await expect(readJsonResponse(new Response(body), body.byteLength)).resolves.toEqual(document)
      await expect(readJsonResponse(new Response(body), body.byteLength - 1))
        .rejects.toThrow(/exceeds.*byte limit/i)
    })

    it.each([
      { description: 'missing Content-Length', headers: undefined },
      { description: 'dishonest Content-Length', headers: { 'content-length': '1' } },
    ])('cancels an oversized stream early with $description', async ({ headers }) => {
      let reads = 0
      let cancelled = false
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          reads += 1
          controller.enqueue(Buffer.from('0123456789'))
          if (reads === 3) controller.close()
        },
        cancel() { cancelled = true },
      }, { highWaterMark: 0 })

      const result = readJsonResponse(new Response(body, { headers }), 16)

      await expect(result).rejects.toBeInstanceOf(RangeError)
      await expect(result).rejects.toThrow(/exceeds.*byte limit/i)
      expect(cancelled).toBe(true)
      expect(reads).toBe(2)
    })

    it.each([
      { description: 'malformed JSON', body: Buffer.from('{"private-token": broken}') },
      { description: 'an HTML error page', body: Buffer.from('<html>upstream error</html>') },
      { description: 'unlabeled compressed bytes', body: gzipSync(Buffer.from('{"data":[]}')) },
    ])('reports $description without echoing the response body', async ({ body }) => {
      const error: unknown = await readJsonResponse(new Response(body), 1024).catch(error => error)
      expect(error).toBeInstanceOf(SyntaxError)
      expect((error as Error).message).toBe('Response is not valid JSON')
      expect((error as Error).cause).toBeInstanceOf(SyntaxError)
    })

    it('rejects an oversized body without waiting for stream cancellation', async () => {
      const cancelled = Promise.withResolvers<void>()
      const response = new Response(new ReadableStream({
        start(stream) { stream.enqueue(new TextEncoder().encode('{"ok":true}')) },
        cancel() { return cancelled.promise },
      }))
      const pending = readJsonResponse(response, 1).catch(error => error)
      try {
        expect(await Promise.race([pending, delay(200, 'still waiting')])).toBeInstanceOf(RangeError)
        expect(response.body!.locked).toBe(false)
      } finally { cancelled.resolve(); await pending }
    })
  })

  describe('fetchJsonResponse', () => {
    it('bounds a fetcher that ignores cancellation and cancels its late response', async () => {
      const headers = Promise.withResolvers<Response>()
      const started = Promise.withResolvers<void>()
      const cancel = vi.fn()
      const fetcher = vi.fn(() => { started.resolve(); return headers.promise })
      const controller = new AbortController()
      const reason = new DOMException('fixture deadline', 'TimeoutError')
      const pending = fetchJsonResponse('https://fixture.invalid/models', { signal: controller.signal }, 1024, 'identity', fetcher)
      const outcome = pending.catch(error => error)
      await started.promise
      controller.abort(reason)
      try {
        expect(await Promise.race([outcome, delay(200, 'still waiting')])).toBe(reason)
      } finally {
        let stream!: ReadableStreamDefaultController<Uint8Array>
        headers.resolve(new Response(new ReadableStream({
          start(controller) { stream = controller; controller.enqueue(new TextEncoder().encode('{"ok":true}')) }, cancel,
        })))
        await Promise.race([outcome, delay(50)])
        if (cancel.mock.calls.length === 0) stream.close()
        await outcome
      }
      await expect.poll(() => cancel.mock.calls.length).toBe(1)
      expect(fetcher).toHaveBeenCalledOnce()
    })

    it('bounds a stalled body even when stream cancellation never settles', async () => {
      const reading = Promise.withResolvers<void>()
      const cancelled = Promise.withResolvers<void>()
      let stream!: ReadableStreamDefaultController<Uint8Array>
      const cancel = vi.fn(() => cancelled.promise)
      const response = new Response(new ReadableStream<Uint8Array>({
        start(controller) { stream = controller; controller.enqueue(new TextEncoder().encode('{"ok":true}')) },
        pull() { reading.resolve() }, cancel,
      }, { highWaterMark: 0 }))
      const controller = new AbortController()
      const reason = new DOMException('fixture deadline', 'TimeoutError')
      const fetcher = vi.fn().mockResolvedValue(response)
      const pending = fetchJsonResponse('https://fixture.invalid/models', { signal: controller.signal }, 1024, 'identity', fetcher)
      const outcome = pending.catch(error => error)
      await reading.promise
      controller.abort(reason)
      try {
        expect(await Promise.race([outcome, delay(200, 'still waiting')])).toBe(reason)
        expect(cancel).toHaveBeenCalledOnce()
        expect(response.body!.locked).toBe(false)
        expect(fetcher).toHaveBeenCalledOnce()
      } finally {
        if (cancel.mock.calls.length === 0) stream.close()
        cancelled.resolve()
        await outcome
      }
    })

    it('does not wait for a failed HTTP response to finish cancellation', async () => {
      const cancelled = Promise.withResolvers<void>()
      const cancel = vi.fn(() => cancelled.promise)
      const response = new Response(new ReadableStream({ cancel }), { status: 503 })
      const fetcher = vi.fn().mockResolvedValue(response)
      const pending = fetchJsonResponse('https://fixture.invalid/models', {}, 1024, 'identity', fetcher)
      try {
        expect(await Promise.race([pending, delay(200, 'still waiting')])).toEqual({ response, body: undefined })
        expect(cancel).toHaveBeenCalledOnce()
        expect(fetcher).toHaveBeenCalledOnce()
      } finally { cancelled.resolve(); await pending }
    })

    it('bounds an error-body reader that ignores the request signal', async () => {
      const reading = Promise.withResolvers<void>()
      const body = Promise.withResolvers<unknown>()
      const response = new Response(new ReadableStream(), { status: 403 })
      const controller = new AbortController()
      const reason = new DOMException('fixture deadline', 'TimeoutError')
      const fetcher = vi.fn().mockResolvedValue(response)
      const pending = fetchJsonResponse('https://fixture.invalid/usage', { signal: controller.signal }, 1024, 'identity', fetcher,
        () => { reading.resolve(); return body.promise })
      const outcome = pending.catch(error => error)
      await reading.promise
      controller.abort(reason)
      try {
        expect(await Promise.race([outcome, delay(200, 'still waiting')])).toBe(reason)
        expect(fetcher).toHaveBeenCalledOnce()
      } finally { body.resolve(undefined); await outcome }
    })

    it('accepts gzip already decoded by Fetch without decompressing it twice', async () => {
      const document = { data: [{ id: 'compressed-model' }] }
      const endpoint = await localEndpoint((request, response) => {
        expect(request.headers['accept-encoding']).toBe('gzip')
        response.writeHead(200, { 'content-encoding': 'gzip', etag: '"compressed-version"' })
        response.end(gzipSync(Buffer.from(JSON.stringify(document))))
      })
      const result = await fetchJsonResponse(endpoint, { signal: AbortSignal.timeout(2000) }, 1024, 'gzip')
      expect(result.body).toEqual(document)
      expect(result.response.headers.get('etag')).toBe('"compressed-version"')
    })

    it.each([undefined, { 'content-encoding': 'gzip' }])('bounds recovered gzip output with headers %j', async (headers) => {
      const document = { data: 'x'.repeat(4096) }
      const plain = Buffer.from(JSON.stringify(document))
      const compressed = gzipSync(plain)
      expect(compressed.length).toBeLessThan(plain.length - 1)
      const fetch = vi.fn().mockImplementation(() => Promise.resolve(new Response(compressed, { headers })))
      vi.stubGlobal('fetch', fetch)
      expect((await fetchJsonResponse('https://fixture.invalid/metadata', {}, plain.length, 'gzip')).body).toEqual(document)
      await expect(fetchJsonResponse('https://fixture.invalid/metadata', {}, plain.length - 1, 'gzip'))
        .rejects.toBeInstanceOf(RangeError)
      expect(fetch).toHaveBeenCalledTimes(2)
    })

    it('bounds the raw gzip input before decompression', async () => {
      const compressed = gzipSync(Buffer.from('{"ok":true}'))
      const fetch = vi.fn().mockResolvedValue(new Response(compressed))
      vi.stubGlobal('fetch', fetch)
      await expect(fetchJsonResponse('https://fixture.invalid/metadata', {}, compressed.length - 1, 'gzip'))
        .rejects.toBeInstanceOf(RangeError)
      expect(fetch).toHaveBeenCalledOnce()
    })

    it.each([
      { description: 'truncated gzip', body: gzipSync(Buffer.from('{"private":"upstream text"}')).subarray(0, 12), message: 'Response is not valid gzip' },
      { description: 'gzip containing invalid JSON', body: gzipSync(Buffer.from('{"private":invalid}')), message: 'Response is not valid JSON' },
    ])('does not retry or expose $description', async ({ body, message }) => {
      const fetch = vi.fn().mockResolvedValue(new Response(body))
      vi.stubGlobal('fetch', fetch)
      await expect(fetchJsonResponse('https://fixture.invalid/metadata', {}, 1024, 'gzip'))
        .rejects.toMatchObject({ name: 'SyntaxError', message })
      expect(fetch).toHaveBeenCalledOnce()
    })

    it('cancels raw gzip recovery with the original request signal', async () => {
      const compressed = gzipSync(Buffer.from(JSON.stringify({ data: 'x'.repeat(8 * 1024 * 1024) })))
      const fetch = vi.fn().mockResolvedValue(new Response(compressed))
      vi.stubGlobal('fetch', fetch)
      const controller = new AbortController()
      const reason = new DOMException('fixture cancellation', 'AbortError')
      const pending = fetchJsonResponse('https://fixture.invalid/metadata', { signal: controller.signal }, 16 * 1024 * 1024, 'gzip')
      const result = expect(pending).rejects.toBe(reason)
      setImmediate(() => controller.abort(reason))
      await result
      expect(fetch).toHaveBeenCalledOnce()
    })

    it('recovers a GET when the first connection closes before headers arrive', async () => {
      let requests = 0
      const endpoint = await localEndpoint((request, response) => {
        requests += 1
        expect(request.headers['accept-encoding']).toBe('identity')
        expect(request.headers.authorization).toBe('Bearer fixture-key')
        if (requests === 1) { response.destroy(); return }
        response.setHeader('content-type', 'application/json')
        response.setHeader('etag', '"fixture-version"')
        response.end('{"data":[{"id":"recovered"}]}')
      })
      const headers = new Headers({ authorization: 'Bearer fixture-key', 'accept-encoding': 'gzip' })
      const result = await fetchJsonResponse(endpoint, { method: 'GET', headers, signal: AbortSignal.timeout(2000) }, 1024)
      expect(result.body).toEqual({ data: [{ id: 'recovered' }] })
      expect(result.response.headers.get('etag')).toBe('"fixture-version"')
      expect(requests).toBe(2)
      expect(headers.get('accept-encoding')).toBe('gzip')
    })

    it('retries a connection lost during the response body, after headers have arrived', async () => {
      let requests = 0
      let receivedHeaders = 0
      const originalFetch = globalThis.fetch
      vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
        const response = await originalFetch(input, init)
        receivedHeaders += 1
        return response
      })
      const endpoint = await localEndpoint((_request, response) => {
        requests += 1
        response.writeHead(200, { 'content-type': 'application/json' })
        if (requests === 1) {
          response.write('{"data":')
          setTimeout(() => response.destroy(), 20)
        } else response.end('{"data":[]}')
      })
      expect((await fetchJsonResponse(endpoint, { signal: AbortSignal.timeout(2000) }, 1024)).body).toEqual({ data: [] })
      expect(receivedHeaders).toBe(2)
      expect(requests).toBe(2)
    })

    it('stops after two attempts when the endpoint keeps disconnecting', async () => {
      let requests = 0
      const endpoint = await localEndpoint((_request, response) => { requests += 1; response.destroy() })
      await expect(fetchJsonResponse(endpoint, { signal: AbortSignal.timeout(2000) }, 1024)).rejects.toBeInstanceOf(Error)
      expect(requests).toBe(2)
    })

    it.each([304, 401, 503])('returns HTTP %i without retrying or parsing the error body', async (status) => {
      const cancel = vi.fn()
      const response = new Response(status === 304 ? null : new ReadableStream({
        start(controller) { controller.enqueue(new TextEncoder().encode('upstream private text')) },
        cancel,
      }), { status })
      const fetch = vi.fn().mockResolvedValue(response)
      vi.stubGlobal('fetch', fetch)
      expect(await fetchJsonResponse('https://fixture.invalid/models', {}, 1024)).toEqual({ response, body: undefined })
      expect(fetch).toHaveBeenCalledTimes(1)
      expect(cancel).toHaveBeenCalledTimes(status === 304 ? 0 : 1)
    })

    it.each(['throw', 'reject'])('keeps the HTTP status and cancels the body when an error reader fails by %s', async mode => {
      const cancel = vi.fn()
      const response = new Response(new ReadableStream({ cancel }), { status: 403 })
      const fetcher = vi.fn().mockResolvedValue(response)
      const failure = Object.assign(new Error('private diagnostic failure'), { code: 'ECONNRESET' })
      const readError = () => { if (mode === 'throw') throw failure; return Promise.reject(failure) }
      expect(await fetchJsonResponse('https://fixture.invalid/usage', {}, 1024, 'identity', fetcher, readError))
        .toEqual({ response, body: undefined })
      expect(fetcher).toHaveBeenCalledOnce()
      expect(cancel).toHaveBeenCalledOnce()
    })

    it.each([
      { body: '{"private":invalid}', maxBytes: 1024, error: SyntaxError },
      { body: '{"data":"oversized"}', maxBytes: 2, error: RangeError },
    ])('does not retry JSON parsing or response limits: $error.name', async ({ body, maxBytes, error }) => {
      const fetch = vi.fn().mockImplementation(() => Promise.resolve(new Response(body)))
      vi.stubGlobal('fetch', fetch)
      await expect(fetchJsonResponse('https://fixture.invalid/models', {}, maxBytes)).rejects.toBeInstanceOf(error)
      expect(fetch).toHaveBeenCalledTimes(1)
    })

    it.each(['ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET', 'EAI_AGAIN'])('recovers the nested transient transport code %s', async (code) => {
      const cause = new Error('private upstream detail', { cause: Object.assign(new Error('private transport detail'), { code }) })
      const fetch = vi.fn().mockRejectedValueOnce(new TypeError('fetch failed', { cause })).mockResolvedValue(Response.json({ ok: true }))
      vi.stubGlobal('fetch', fetch)
      const signal = AbortSignal.timeout(2000)
      expect((await fetchJsonResponse('https://fixture.invalid/models', { signal }, 1024)).body).toEqual({ ok: true })
      expect(fetch).toHaveBeenCalledTimes(2)
      expect(fetch.mock.calls.every(([, options]) => options.signal === signal)).toBe(true)
    })

    it.each(['CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'ENOTFOUND', 'ECONNREFUSED'])('does not retry %s', async (code) => {
      const error = new TypeError('fetch failed', { cause: Object.assign(new Error('private transport detail'), { code }) })
      const fetch = vi.fn().mockRejectedValue(error)
      vi.stubGlobal('fetch', fetch)
      await expect(fetchJsonResponse('https://fixture.invalid/models', {}, 1024)).rejects.toBe(error)
      expect(fetch).toHaveBeenCalledTimes(1)
    })

    it('does not follow more than five error objects in a cause chain', async () => {
      let error = Object.assign(new Error('socket closed'), { code: 'ECONNRESET' }) as Error
      for (let depth = 0; depth < 5; depth += 1) error = new Error('wrapped', { cause: error })
      const fetch = vi.fn().mockRejectedValue(error)
      vi.stubGlobal('fetch', fetch)
      await expect(fetchJsonResponse('https://fixture.invalid/models', {}, 1024)).rejects.toBe(error)
      expect(fetch).toHaveBeenCalledTimes(1)
    })

    it('cancels the backoff without starting a second request when the caller aborts', async () => {
      const controller = new AbortController()
      const fetch = vi.fn().mockRejectedValue(Object.assign(new Error('closed'), { code: 'ECONNRESET' }))
      vi.stubGlobal('fetch', fetch)
      const pending = fetchJsonResponse('https://fixture.invalid/models', { signal: controller.signal }, 1024)
      const result = expect(pending).rejects.toMatchObject({ name: 'AbortError' })
      await delay(20)
      controller.abort()
      await result
      await delay(170)
      expect(fetch).toHaveBeenCalledTimes(1)
    })

    it('uses the original deadline while reading the retried response body', async () => {
      let requests = 0
      const endpoint = await localEndpoint((_request, response) => {
        requests += 1
        if (requests === 1) { response.destroy(); return }
        response.writeHead(200, { 'content-type': 'application/json' })
        response.write('{"data":')
      })
      const signal = AbortSignal.timeout(500)
      const error: unknown = await fetchJsonResponse(endpoint, { signal }, 1024).catch(error => error)
      expect(signal.aborted).toBe(true)
      expect(error).toBe(signal.reason)
      expect(requests).toBe(2)
    })

    it('rejects methods other than GET before issuing any request', async () => {
      const fetch = vi.fn()
      vi.stubGlobal('fetch', fetch)
      await expect(fetchJsonResponse('https://fixture.invalid/models', { method: 'POST' }, 1024)).rejects.toThrow('must use GET')
      expect(fetch).not.toHaveBeenCalled()
    })
  })

  describe('safe transport diagnostics', () => {
    it('keeps nested error codes but never includes the original error message', () => {
      const error = new TypeError('private fetch detail', { cause: new Error('private wrapper', {
        cause: Object.assign(new Error('secret credential'), { code: 'ECONNRESET' }),
      }) })
      expect(transportFailure(error)).toBe('network error (ECONNRESET)')
      expect(transportFailure(new AggregateError([error, error]))).toBe('network error (ECONNRESET)')
      expect(transportFailure({ code: 'PRIVATE_CREDENTIAL' })).toBe('network request failed')
      expect(transportFailure(new Error('secret credential'))).toBe('network request failed')
      expect(transportFailure(new DOMException('secret credential', 'TimeoutError'))).toBe('request timed out or was aborted')
    })

    it('strips credentials, query strings and fragments from diagnostic URLs', () => {
      expect(diagnosticURL('https://user:password@example.invalid/v1/models?key=secret#private'))
        .toBe('https://example.invalid/v1/models')
      expect(diagnosticURL('wss://user:secret@gw.example/v1/ws?sig=tok123#frag'))
        .toBe('wss://gw.example/v1/ws')
      expect(diagnosticURL('ws://user:secret@gw.example:8080/v1/ws?sig=tok123#frag'))
        .toBe('ws://gw.example:8080/v1/ws')
      expect(diagnosticURL('socks5h://user:pass@proxy.invalid:1080?x=1#frag'))
        .toBe('socks5h://proxy.invalid:1080')
      expect(diagnosticURL('socks4://user@proxy.invalid:1080?x=1'))
        .toBe('socks4://proxy.invalid:1080')
      expect(diagnosticURL('socks4a://user@proxy.invalid:1080?x=1'))
        .toBe('socks4a://proxy.invalid:1080')
    })
  })
})

const diagnostics = { provider: 'test', model: 'test', apiKey: 'fixture-key' }

async function sdkFailure(fetch: typeof globalThis.fetch) {
  const client = AI.make({ fetch })
  try {
    const model = chat('test', { apiKey: diagnostics.apiKey, baseURL: 'https://gateway.invalid/v1' })
    const events = client.stream({ model, prompt: 'hello' })
    for await (const chunk of toStreamChunks(events, 'chat-completions', diagnostics)) {
      if (chunk.type === 'finish' && chunk.reason.kind === 'error') return chunk.reason.failure
    }
    throw new Error('Expected the SDK request to fail')
  } finally { await client.dispose() }
}

describe('gateway evidence', () => {
  it.each([0, 1])('uses one SDK body read, distinguishing an exact 16 KiB preview from %d extra bytes', async extra => {
    const text = 'x'.repeat(16 * 1024 + extra)
    const response = new Response(text, { status: 500 })
    const clone = vi.spyOn(response, 'clone')
    const failure = await sdkFailure(async () => response)
    expect(failure.message.includes('truncated')).toBe(extra > 0)
    expect(failure.message).toContain('response body: nonempty')
    expect(failure.code).toBe('SERVER')
    expect(response.bodyUsed).toBe(true)
    expect(clone).not.toHaveBeenCalled()
  })

  it('falls back to SDK errors without gateway evidence and prioritizes a failed fetch', async () => {
    expect(gatewayFailure(diagnostics, new LlmError('failed', 'STREAM_PROTOCOL_ERROR')).code).toBe('STREAM_PROTOCOL_ERROR')
    expect((await sdkFailure(async () => { throw new Error('network request failed') })).code).toBe('TRANSPORT')
  })

  it.each(['UND_ERR_SOCKET', 'ECONNRESET', 'EPIPE', 'EAI_AGAIN', 'ERR_HTTP2_STREAM_ERROR'])(
    'routes SDK network failures before headers (%s) through the host transport policy', async code => {
      const failure = await sdkFailure(async () => {
        throw new TypeError('fetch failed', { cause: Object.assign(new Error('connection dropped'), { code }) })
      })
      expect(failure).toMatchObject({ code: 'TRANSPORT', message: expect.stringContaining(code) })
    },
  )

  it.each(['CERT_HAS_EXPIRED', 'ERR_TLS_CERT_ALTNAME_INVALID', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
    'DEPTH_ZERO_SELF_SIGNED_CERT', 'self-signed certificate in certificate chain'])(
    'keeps certificate failure %s outside the default retry policy', async detail => {
      const failure = await sdkFailure(async () => {
        const cause = Object.assign(new Error(detail), { code: detail.includes(' ') ? undefined : detail })
        throw new TypeError('fetch failed', { cause })
      })
      expect(failure.code).toBe('NETWORK')
    },
  )

  it('respects an explicit no-retry hint on an HTTP network failure', () => {
    const reason = new AIError.Network({
      message: 'reset', transport: 'http', operation: 'request', code: 'ECONNRESET',
      http: { status: 503, url: 'https://gateway.invalid', headers: { 'x-should-retry': 'false' } },
    })
    expect(gatewayFailure(diagnostics, new AIError({ reason })).code).toBe('NETWORK')
  })

  it('does not expose the SDK raw body or HTTP headers on the error finish', async () => {
    const failure = await sdkFailure(async () => Response.json({
      error: { message: 'Access denied for fixture-key', details: 'private-body' },
    }, { status: 403, headers: { 'x-private': 'private-header' } }))
    expect(failure).toMatchObject({ status: 403, code: 'PERMISSION_DENIED' })
    expect(JSON.stringify(failure)).not.toMatch(/fixture-key|private-header|private-body/)
  })

  it('corrects a Retry-After date for server clock skew', async () => {
    const headers = { date: 'Wed, 21 Oct 2015 07:28:00 GMT', 'retry-after': 'Wed, 21 Oct 2015 07:28:30 GMT' }
    const failure = await sdkFailure(async () => Response.json({}, { status: 429, headers }))
    expect(failure.providerRetryAfterMs).toBe(30_000)
  })

  it('handles malformed Unicode in a credential without throwing during error reporting', () => {
    const apiKey = 'bad-key-\ud800'
    const message = apiKey + ' ' + JSON.stringify(apiKey) + ' ' + encodeURIComponent(apiKey.toWellFormed())
    expect(gatewayFailure({ ...diagnostics, apiKey }, new LlmError(message, 'AUTH')).message).not.toContain('bad-key')
  })
})

type ErrorTag = 'Authentication' | 'QuotaExceeded' | 'InvalidRequest' | 'Provider' | 'ContextOverflow' | 'InvalidOutput' | 'ContentFilter'
function httpError(status: number, body: unknown, tag: ErrorTag = 'InvalidRequest', message = 'error') {
  const context = { message, body: JSON.stringify(body), http: { status, headers: {}, url: 'https://gateway.invalid' } }
  const reason = tag === 'Provider' ? new AIError.Provider({ ...context, problem: 'internal' }) : new AIError[tag](context)
  return new AIError({ reason })
}

describe("HTTP classification", () => {
  it.each(['accepted', 'ambiguous'] as const)('does not retry a reset with %s HTTP delivery by default', delivery => {
    const reason = new AIError.Network({
      message: 'Stream closed', transport: 'http', operation: 'request', code: 'ERR_HTTP2_STREAM_ERROR', delivery,
    })
    expect(gatewayFailure(diagnostics, new AIError({ reason })).code).toBe('AMBIGUOUS_DELIVERY')
  })

  it.each([
    [500, { error: { message: 'upstream request 401 did not complete' } }, 'Authentication', 'SERVER'],
    [500, { error: { message: 'Diagnostic: previous request had insufficient credits' } }, 'QuotaExceeded', 'SERVER'],
    [502, 'insufficient credits', 'QuotaExceeded', 'SERVER'],
    [504, { error: { message: 'insufficient credits' } }, 'QuotaExceeded', 'TIMEOUT'],
    [400, { error: { message: 'insufficient credits' } }, 'QuotaExceeded', 'INVALID_REQUEST'],
    [500, { error: { type: 'CreditsError', message: 'Limit reached' } }, 'Provider', 'QUOTA'],
    [402, { error: { message: 'insufficient credits' } }, 'Authentication', 'QUOTA'],
    [401, { error: { type: 'ModelError', message: 'invalid API key for this model' } }, 'Authentication', 'UNKNOWN_MODEL'],
    [401, { error: { type: 'AuthError', message: 'Access denied' } }, 'InvalidOutput', 'INVALID_CREDENTIAL'],
    [403, { error: { type: 'RegionError', message: 'Unavailable in region' } }, 'Authentication', 'PERMISSION_DENIED'],
    [403, { error: { type: 'DataPolicyError', message: 'Privacy policy restriction' } }, 'Authentication', 'PERMISSION_DENIED'],
    [402, { error: { type: 'PermissionError', message: 'Access denied' } }, 'Authentication', 'PERMISSION_DENIED'],
    [403, { error: { code: 'permission_denied', message: 'Access denied' } }, 'Authentication', 'PERMISSION_DENIED'],
    [403, { error: { message: 'Access denied' } }, 'Authentication', 'PERMISSION_DENIED'],
    [402, { message: 'Payment required' }, 'Authentication', 'PERMISSION_DENIED'],
    [402, { message: 'Permission required' }, 'QuotaExceeded', 'PERMISSION_DENIED'],
    [402, { message: 'insufficient credits' }, 'QuotaExceeded', 'QUOTA'],
    [403, { error: { message: 'Invalid API key' } }, 'Authentication', 'INVALID_CREDENTIAL'],
    [402, { error: { message: 'Expired key' } }, 'Authentication', 'INVALID_CREDENTIAL'],
    [401, { error: { message: 'insufficient credits' } }, 'Authentication', 'QUOTA'],
    [401, {}, 'Authentication', 'AUTH'],
    [429, { error: { code: 'server_error', message: 'The inference service is overloaded. Please try again later.' } }, 'RateLimit', 'SERVER'],
    [429, { error: { type: 'overloaded_error' } }, 'RateLimit', 'SERVER'],
    [429, { error: { code: 'server_error' } }, 'RateLimit', 'RATE_LIMIT'],
    [429, { error: { type: 'RateLimitError' } }, 'InvalidOutput', 'RATE_LIMIT'],
    [429, { error: { type: 'RateLimitError' } }, 'QuotaExceeded', 'QUOTA'],
    [400, {}, 'ContextOverflow', 'CONTEXT_WINDOW_EXCEEDED'],
    [400, { error: { code: 'context_length_exceeded', message: 'Limit reached' } }, 'InvalidRequest', 'CONTEXT_WINDOW_EXCEEDED'],
    [422, { error: { type: 'context_window_exceeded', message: 'Limit reached' } }, 'InvalidRequest', 'CONTEXT_WINDOW_EXCEEDED'],
    [400, { message: 'Prompt exceeds the model context window' }, 'InvalidRequest', 'CONTEXT_WINDOW_EXCEEDED'],
    [413, 'request body too large', 'InvalidRequest', 'INVALID_REQUEST'],
    [400, { model: 'deepseek-v4.1-flash' }, 'InvalidRequest', 'INVALID_REQUEST'],
    [502, { error: { message: 'previous request: context_length_exceeded' } }, 'ContextOverflow', 'SERVER'],
    [504, {}, 'Provider', 'TIMEOUT'],
  ] as const)('classifies HTTP %s from captured response evidence', (status, body, tag, expected) => {
    expect(gatewayFailure(diagnostics, httpError(status, body, tag)).code).toBe(expected)
  })

  it('suggests Console balance only for subscription failures on the Go gateway', () => {
    const go = { ...diagnostics, baseURL: 'https://opencode.ai/inference/go/v1' }
    const expired = httpError(403, { error: { type: 'EntitlementError' } }, 'Authentication')
    expect(gatewayFailure(go, expired).message).toContain('Console balance')
    expect(gatewayFailure(go, httpError(403, 'Access denied')).message).not.toContain('Console balance')
    expect(gatewayFailure({ ...go, baseURL: 'https://opencode.ai/inference/v1' }, expired).message).not.toContain('Console balance')
  })

  it('reports a 413 as a request size limit without suggesting a smaller output budget', () => {
    const failure = gatewayFailure(diagnostics, httpError(413, 'request body too large'))
    expect(failure).toMatchObject({ code: 'INVALID_REQUEST', status: 413 })
    expect(failure.message).toContain('Reduce attachment sizes')
    expect(failure.message).not.toContain('max_tokens=')
  })

  it.each(
    [400, 401, 402, 403, 429].flatMap(status => [
      'BudgetLimitError',
      'FreeUsageLimitError',
      'FreeLimitGoActiveError',
      'BillingError',
      'CreditLimitExceeded',
      'UsageNotIncluded',
      'CreditsError',
      'GoUsageLimitError',
    ].map(type => [status, type] as const)),
  )('classifies SDK quota error %s on HTTP %s as QUOTA for failover', (status, type) => {
    const error = httpError(status, { error: { type, message: 'Blocked by account quota' } }, 'QuotaExceeded')
    expect(gatewayFailure(diagnostics, error).code).toBe('QUOTA')
  })

  it('keeps SDK QuotaExceeded on 401/403 as QUOTA when body lacks prose keywords', () => {
    expect(gatewayFailure(diagnostics, httpError(403, { error: { message: 'Blocked' } }, 'QuotaExceeded')).code).toBe('QUOTA')
    expect(gatewayFailure(diagnostics, httpError(401, { error: { message: 'Blocked' } }, 'QuotaExceeded')).code).toBe('QUOTA')
  })

  it.each([
    { estimatedContextTokens: 70_000, reservedMaxTokens: 10_000, contextWindow: 100_000, expected: 'CONTEXT_WINDOW_EXCEEDED' },
    { estimatedContextTokens: 79_999, reservedMaxTokens: 0, contextWindow: 100_000, expected: 'INVALID_REQUEST' },
    { estimatedContextTokens: 80_000, reservedMaxTokens: 0, contextWindow: 100_000, expected: 'CONTEXT_WINDOW_EXCEEDED' },
    { estimatedContextTokens: 95_000, reservedMaxTokens: 10_000, contextWindow: 100_000, expected: 'CONTEXT_WINDOW_EXCEEDED' },
    { estimatedContextTokens: 1_000, reservedMaxTokens: 10_000, contextWindow: 100_000, expected: 'INVALID_REQUEST' },
    { estimatedContextTokens: 95_000, reservedMaxTokens: undefined, contextWindow: 100_000, expected: 'CONTEXT_WINDOW_EXCEEDED' },
    { estimatedContextTokens: 95_000, reservedMaxTokens: 10_000, contextWindow: undefined, expected: 'INVALID_REQUEST' },
    { estimatedContextTokens: undefined, reservedMaxTokens: 100_000, contextWindow: 100_000, expected: 'INVALID_REQUEST' },
    { estimatedContextTokens: 95_000, reservedMaxTokens: 10_000, contextWindow: 0, expected: 'INVALID_REQUEST' },
  ])('uses reserved output and estimated input to classify a model-only 400: %j', ({ expected, ...budget }) => {
    expect(gatewayFailure({ ...diagnostics, ...budget }, httpError(400, { model: 'test' })).code).toBe(expected)
  })

  it.each([
    { status: 400, body: { model: 'test', message: 'Invalid parameter' }, expected: 'INVALID_REQUEST' },
    { status: 400, body: { model: 'test', error: {} }, expected: 'INVALID_REQUEST' },
    { status: 400, body: { model: 'test', message: '' }, expected: 'INVALID_REQUEST' },
    { status: 400, body: {}, expected: 'INVALID_REQUEST' },
    { status: 400, body: { model: 123 }, expected: 'INVALID_REQUEST' },
    { status: 413, body: { model: 'test' }, expected: 'INVALID_REQUEST' },
    { status: 422, body: { model: 'test' }, expected: 'INVALID_REQUEST' },
    { status: 500, body: { model: 'test' }, expected: 'SERVER' },
  ])('keeps unrelated failures unchanged near capacity: %j', ({ status, body, expected }) => {
    expect(gatewayFailure({ ...diagnostics, estimatedContextTokens: 95_000, reservedMaxTokens: 10_000, contextWindow: 100_000 },
      httpError(status, body)).code).toBe(expected)
  })

  it('classifies mid-stream RateLimit overload without HTTP or on HTTP 200 as SERVER without status 200', () => {
    const body = '{"error":{"type":"overloaded_error","message":"The inference service is overloaded"}}'
    const noHttp = gatewayFailure(diagnostics, new AIError({
      reason: new AIError.RateLimit({ message: 'overloaded', body }),
    }))
    expect(noHttp.code).toBe('SERVER')
    expect(noHttp.status).toBeUndefined()

    const sse200 = gatewayFailure(diagnostics, new AIError({
      reason: new AIError.RateLimit({
        message: 'overloaded',
        body,
        http: { status: 200, headers: {}, url: 'https://gateway.invalid' },
      }),
    }))
    expect(sse200.code).toBe('SERVER')
    expect(sse200.status).toBeUndefined()
    expect(sse200.message).not.toContain('[HTTP 200')
  })

  it('preserves providerRetryAfterMs on mid-stream RateLimit without HTTP', () => {
    const failure = gatewayFailure(diagnostics, new AIError({
      reason: new AIError.RateLimit({ message: 'Too many requests', retryAfterMs: 12_000 }),
    }))
    expect(failure.code).toBe('RATE_LIMIT')
    expect(failure.providerRetryAfterMs).toBe(12_000)
  })

  it('classifies mid-stream RateLimit GoUsageLimitError on HTTP 200 as QUOTA', () => {
    const failure = gatewayFailure(diagnostics, new AIError({
      reason: new AIError.RateLimit({
        message: 'Monthly limit reached',
        body: '{"error":{"type":"GoUsageLimitError","message":"Monthly limit reached"}}',
        http: { status: 200, headers: {}, url: 'https://gateway.invalid' },
      }),
    }))
    expect(failure.code).toBe('QUOTA')
    expect(failure.status).toBeUndefined()
  })

  it('classifies mid-stream Authentication without HTTP or body using reason.message', () => {
    const failure = gatewayFailure(diagnostics, new AIError({
      reason: new AIError.Authentication({ message: 'Invalid API key provided' }),
    }))
    expect(failure.code).toBe('INVALID_CREDENTIAL')
  })

  it('classifies mid-stream InvalidRequest context overflow on HTTP 200 as CONTEXT_WINDOW_EXCEEDED', () => {
    const failure = gatewayFailure(diagnostics, new AIError({
      reason: new AIError.InvalidRequest({
        message: 'context length exceeded',
        body: '{"error":{"message":"context length exceeded"}}',
        http: { status: 200, headers: {}, url: 'https://gateway.invalid' },
      }),
    }))
    expect(failure.code).toBe('CONTEXT_WINDOW_EXCEEDED')
    expect(failure.status).toBeUndefined()
  })

  it('classifies HTTP 500 ContentFilter (sensitive_words_detected) as CONTENT_REFUSED rather than SERVER', () => {
    const failure = gatewayFailure(
      diagnostics,
      httpError(500, { error: { code: 'sensitive_words_detected', message: 'Sensitive words detected' } }, 'ContentFilter'),
    )
    expect(failure.code).toBe('CONTENT_REFUSED')
    expect(failure.status).toBe(500)
  })

  it.each([400, 422])('classifies HTTP %s ContentFilter as CONTENT_REFUSED without a /compact hint', status => {
    const failure = gatewayFailure(
      diagnostics,
      httpError(status, { error: { code: 'content_policy_violation', message: 'Blocked by safety policy' } }, 'ContentFilter'),
    )
    expect(failure.code).toBe('CONTENT_REFUSED')
    expect(failure.status).toBe(status)
    expect(failure.message).not.toContain('/compact')
  })

  it('classifies status-0 / no-HTTP ContentFilter as CONTENT_REFUSED', () => {
    const failure = gatewayFailure(diagnostics, new AIError({
      reason: new AIError.ContentFilter({
        message: 'Content blocked by safety filter',
        code: 'content_policy_violation',
      }),
    }))
    expect(failure.code).toBe('CONTENT_REFUSED')
    expect(failure.status).toBeUndefined()
  })
})

it('scrubs credential variants and arbitrary URL parameters from gateway messages', () => {
  const apiKey = 'api/"ke+y'
  const basic = Buffer.from('user:pass@word').toString('base64')
  const secrets = [apiKey, encodeURIComponent(apiKey), JSON.stringify(apiKey).slice(1, -1), basic, 'pass@word', 'pass%40word']
  const message = [...secrets, 'https://host.invalid/path?tenant=hidden-query#hidden-fragment',
    'https://[bad?tenant=hidden-invalid', 'Bearer hidden-bearer'].join(' ')
  const detail = gatewayFailure({ ...diagnostics, apiKey, proxyURL: 'http://user:pass%40word@proxy.test' }, httpError(401, message, 'Authentication', message)).message
  expect(detail).toContain('https://host.invalid/path')
  expect(detail).not.toContain('hidden-')
  for (const secret of secrets) expect(detail).not.toContain(secret)
})

it('redacts mixed-case URI and form encodings and JSON-escaped URL parameters', () => {
  const apiKey = 'fixture/a+b!~'
  const encodings = [
    'fixture%2fa%2Bb!~', 'fixture%2Fa%2bb%21~', new URLSearchParams({ key: apiKey }).toString().slice(4),
  ]
  const message = [...encodings, 'https:\\/\\/edge.invalid\\/v1?tenant=hidden-query#hidden-fragment'].join(' ')
  const detail = gatewayFailure({ ...diagnostics, apiKey }, httpError(403, message, 'Authentication', message)).message
  expect(detail).not.toMatch(/fixture|hidden-/)
  expect(detail).toContain('https://edge.invalid/v1')
})

it('redacts ws, wss, and socks URLs and preserves trailing prose punctuation', () => {
  const message = [
    'Failed at (wss://user:secret@gw.example/v1/ws?sig=tok123).',
    'Fallback ws://wsuser:wssecret@gw.example:8080/ws?token=ws-tok,',
    'proxy [socks5h://puser:ppass@proxy.invalid:1080?x=1];',
    'alt socks4://s4user@proxy.invalid:1080?y=2.',
    'and socks4a://s4auser@proxy.invalid:1080?z=3',
    'ipv6 [wss://[::1]:8443/ws?sig=v6secret]',
  ].join(' ')
  const redacted = redact(message, { apiKey: 'fixture-key' })
  expect(redacted).toContain('(wss://gw.example/v1/ws).')
  expect(redacted).toContain('ws://gw.example:8080/ws,')
  expect(redacted).toContain('[socks5h://proxy.invalid:1080];')
  expect(redacted).toContain('socks4://proxy.invalid:1080.')
  expect(redacted).toContain('socks4a://proxy.invalid:1080')
  expect(redacted).toContain('[wss://[::1]:8443/ws]')
  expect(redacted).not.toMatch(/secret|tok123|wsuser|ws-tok|puser|ppass|x=1|s4user|y=2|s4auser|z=3|v6secret/)
})

it('redacts Bearer and Basic tokens containing colons without truncating at the colon', () => {
  const message = [
    'first Bearer tok:secret:123,',
    'second (Bearer a:b:c).',
    'third Basic user:secret;',
    'fourth Basic dXNlcjpwYXNz',
    'header Authorization: Bearer header:tok:val',
  ].join(' ')
  const redacted = redact(message, { apiKey: 'fixture-key' })
  expect(redacted).toContain('first Bearer [REDACTED],')
  expect(redacted).toContain('second (Bearer [REDACTED]).')
  expect(redacted).toContain('third Basic [REDACTED];')
  expect(redacted).toContain('fourth Basic [REDACTED]')
  expect(redacted).toContain('Authorization: [REDACTED]')
  expect(redacted).not.toMatch(/tok|secret|123|a:b:c|user|dXNlcjpwYXNz|header:tok:val/)
})

describe("proxy dispatch", () => {
  const cleanups: Array<() => Promise<unknown>> = []

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
    await closeMockGateways()
  })

  const anthropicEvents = [
    { type: 'message_start', message: { id: 'msg', type: 'message', role: 'assistant', model: 'future', content: [], stop_reason: null, usage: { input_tokens: 3, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hello' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ].map(event => JSON.stringify(event))

  const responseMessage = { id: 'msg', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'hello', annotations: [] }] }

  const responseEvents = [
    { type: 'response.created', response: { id: 'resp' } },
    { type: 'response.output_item.added', output_index: 0, item: { ...responseMessage, content: [] } },
    { type: 'response.output_text.delta', item_id: 'msg', output_index: 0, content_index: 0, delta: 'hello' },
    { type: 'response.output_item.done', output_index: 0, item: responseMessage },
    { type: 'response.completed', response: { id: 'resp', status: 'completed', output: [responseMessage], usage: { input_tokens: 3, output_tokens: 1, total_tokens: 4 } } },
  ].map(event => JSON.stringify(event))

  async function generate(adapter: OpencodeGoAdapter) {
    return Array.fromAsync(adapter.stream({
      provider: 'dsh-opencode-go', model: 'future', sessionId: 'proxy-session' as never,
      messages: [createUserMessage({ content: [{ type: 'text', text: 'hi' }], source: { kind: 'plugin', plugin: 'test' } })],
    }))
  }

  describe('proxy address validation', () => {
    it('accepts supported addresses and blank, and never echoes credentials in errors', () => {
      expect(assertProxyURL('  ')).toBe('')
      expect(assertProxyURL(' http://localhost:7890 ')).toBe('http://localhost:7890/')
      expect(assertProxyURL('https://localhost')).toBe('https://localhost/')
      expect(assertProxyURL('socks5://user:password@localhost:1080')).toContain('socks5:')
      expect(assertProxyURL('http://user:p%3Fss@127.0.0.1:7890')).toBe('http://user:p%3Fss@127.0.0.1:7890/')
      expect(assertProxyURL('http://user:p%23ss@127.0.0.1:7890')).toBe('http://user:p%23ss@127.0.0.1:7890/')
      for (const value of ['localhost:7890', 'socks4://localhost', 'http://localhost:0', 'socks5://',
        'http://user:private-password@localhost/path', 'http://localhost?x=1', 'http://localhost#x',
        'http://127.0.0.1:7890?', 'http://127.0.0.1:7890#', 'http://127.0.0.1:7890?#',
        'http://%zz:password@localhost']) {
        expect(() => assertProxyURL(value)).toThrow()
        try { assertProxyURL(value) } catch (error) { expect(String(error)).not.toContain('private-password') }
      }
    })
  })

  describe('SOCKS5 proxy connector', () => {
    it('hands the proxy connector IPv6 literals without their URL brackets', () => {
      const seen: { hostname: string; host?: string }[] = []
      const socket = new Socket()
      const connector = bareHostConnector((options, callback) => { seen.push(options); callback(null, socket) })
      connector({ hostname: '[::1]', host: '[::1]', port: 1080, protocol: 'http:' }, () => {})
      connector({ hostname: '[2001:db8::1]', port: 1080, protocol: 'http:' }, () => {})
      connector({ hostname: '127.0.0.1', port: 1080, protocol: 'http:' }, () => {})
      expect(seen).toEqual([
        { hostname: '::1', host: '::1', port: 1080, protocol: 'http:' },
        { hostname: '2001:db8::1', host: undefined, port: 1080, protocol: 'http:' },
        { hostname: '127.0.0.1', host: undefined, port: 1080, protocol: 'http:' },
      ])
    })
  })

  describe.each(['http', 'socks5'] as const)('%s proxy', protocol => {

    it.each([
      { npm: '@ai-sdk/openai-compatible', path: '/v1/chat/completions', events: textEvents, namedEvents: false },
      { npm: '@ai-sdk/anthropic', path: '/v1/messages', events: anthropicEvents, namedEvents: true },
      { npm: '@ai-sdk/openai', path: '/v1/responses', events: responseEvents, namedEvents: false },
      { npm: '@ai-sdk/google', path: '/v1/models/future:streamGenerateContent', events: googleTextEvents, namedEvents: false },
    ])('streams $path and discovers models through an authenticated proxy', async ({ npm, path, events, namedEvents }) => {
      const wire = npm === '@ai-sdk/anthropic' ? 'messages' : npm === '@ai-sdk/openai' ? 'responses' : npm === '@ai-sdk/google' ? 'generate-content' : 'chat-completions'
      const gateway = await mockGateway({ status: 200, body: modelsDocument({ future: modelEntry({ api: protocolEntry(wire), capabilities: { reasoning: { supported: false } } }) }) })
      gateway.pushCompletions({ events, namedEvents })
      const proxy = await mockProxy(protocol, { target: gateway.url, username: 'user', password: 'p@ss' })
      cleanups.push(proxy.close)
      const adapter = new OpencodeGoAdapter({
        config: () => configOf('http://gateway.invalid:4321/v1', { proxyURL: proxy.url.replace('://', '://user:p%40ss@') }),
        resolveApiKey: async () => 'test-key',
        onFallback: ({ error }) => { throw error },
      })
      cleanups.push(() => adapter.dispose())
      const chunks = await generate(adapter)
      expect(chunks).toContainEqual(expect.objectContaining({ type: 'text-delta', text: 'hello' }))
      expect(gateway.paths.map(path => path.split('?')[0])).toEqual(['/v1/models', path])
      expect(proxy.destinations.length).toBeGreaterThan(0)
      expect(proxy.destinations.every(destination => destination === 'gateway.invalid:4321')).toBe(true)
      expect(proxy.authorizations).toContain(protocol === 'http' ? `Basic ${Buffer.from('user:p@ss').toString('base64')}` : 'user:p@ss')
      expect(gateway.headers[1]?.['x-opencode-session']).toBe('proxy-session')
      expect(gateway.headers[1]?.['proxy-authorization']).toBeUndefined()
      expect(JSON.stringify(gateway.headers)).not.toContain('p@ss')
    })

    it('routes usage and model metadata through the proxy, and resets usage identity on change', async () => {
      const window = { status: 'ok', percent: 10, resetsAt: '2026-10-07T00:00:00Z' }
      const usage = { rolling: window, weekly: window, monthly: window }
      const paths: string[] = []
      const server = createServer((req, res) => {
        paths.push(req.url!)
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify(req.url === '/v1/models' ? modelsDocument() : { usage }))
      })
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
      cleanups.push(() => new Promise<void>(resolve => server.close(() => resolve())))
      const address = server.address() as { port: number }
      const proxy = await mockProxy(protocol, { target: `http://127.0.0.1:${address.port}` })
      cleanups.push(proxy.close)
      const transport = new ProxyTransport()
      cleanups.push(() => transport.dispose())
      const ctx = new Context()
      cleanups.push(() => ctx.fiber.dispose())
      let proxyURL = proxy.url
      const service = new GoUsageService(ctx, {
        baseURL: () => 'http://gateway.invalid:4321/v1', proxyURL: () => proxyURL,
        transport, resolveApiKey: async () => 'test-key',
      })
      const first = await service.read()
      expect(first.rolling.percent).toBe(10)
      const { OpencodeGoCatalog } = await import('../../src/host/llm/catalog.ts')
      await new OpencodeGoCatalog('http://gateway.invalid:4321/v1', 60_000,
        () => {}, () => {}, () => {}, transport.forProxy(proxyURL)).snapshot(true)
      expect(paths).toContain('/v1/models')
      expect(proxy.destinations).toContain('gateway.invalid:4321')
      const secondProxy = await mockProxy(protocol, { target: `http://127.0.0.1:${address.port}` })
      cleanups.push(secondProxy.close)
      proxyURL = secondProxy.url
      const second = await service.read()
      expect(second.source).not.toBe(first.source)
      expect(secondProxy.destinations).toContain('gateway.invalid:4321')
    })

    it('reaches a proxy whose address is an IPv6 literal', async () => {
      const gateway = await mockGateway({ status: 200, body: listingBody(['future']) })
      const proxy = await mockProxy(protocol, { host: '::1', target: gateway.url })
      cleanups.push(proxy.close)
      expect(new URL(proxy.url).hostname).toBe('[::1]')
      const transport = new ProxyTransport()
      cleanups.push(() => transport.dispose())
      await (await transport.forProxy(proxy.url)('http://gateway.invalid:4321/models')).json()
      expect(proxy.destinations).toEqual(['gateway.invalid:4321'])
    })

    it('does not fall back to a direct connection when the proxy is unavailable', async () => {
      const gateway = await mockGateway({ status: 200, body: listingBody(['future']) })
      const proxy = await mockProxy(protocol)
      await proxy.close()
      const transport = new ProxyTransport()
      cleanups.push(() => transport.dispose())
      await expect(transport.forProxy(proxy.url)!(gateway.url)).rejects.toThrow()
      expect(gateway.paths).toEqual([])
    })

    it('preserves an active response when switching proxies and cancels stream reads on abort', async () => {
      const gateway = await mockGateway({ status: 200, body: listingBody(['future']) })
      const first = await mockProxy(protocol)
      const second = await mockProxy(protocol)
      cleanups.push(first.close, second.close)
      const transport = new ProxyTransport()
      cleanups.push(() => transport.dispose())
      gateway.pushCompletions({ events: ['hello'], delayMs: 20 })
      const response = await transport.forProxy(first.url)!(gateway.url + '/chat/completions', { method: 'POST', body: '{}' })
      await (await transport.forProxy(second.url)!(gateway.url + '/models')).json()
      expect(await response.text()).toBe('data: hello\n\n')
      gateway.pushCompletions({ events: ['started'], hangOpen: true })
      const controller = new AbortController()
      const pending = await transport.forProxy(first.url)!(gateway.url + '/chat/completions', {
        method: 'POST', body: '{}', signal: controller.signal,
      })
      const reader = pending.body!.getReader()
      await reader.read()
      const read = reader.read()
      controller.abort()
      await expect(read).rejects.toMatchObject({ name: 'AbortError' })
    })
  })

  it('switches proxies and clears the address without a restart, while preserving captured calls', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody(['future']) })
    const first = await mockProxy('http')
    const second = await mockProxy('socks5')
    cleanups.push(first.close, second.close)
    let config = configOf(gateway.url, { proxyURL: first.url })
    const adapter = new OpencodeGoAdapter({ config: () => config, resolveApiKey: async () => 'test-key' })
    cleanups.push(() => adapter.dispose())
    for (const proxyURL of [first.url, second.url, '']) {
      config = { ...config, proxyURL }
      gateway.pushCompletions({ events: textEvents })
      expect(await generate(adapter)).toContainEqual(expect.objectContaining({ type: 'text-delta', text: 'hello' }))
    }
    expect(gateway.modelListings).toBe(3)
    expect(first.destinations.length).toBeGreaterThan(0)
    expect(second.destinations.length).toBeGreaterThan(0)
    const transport = new ProxyTransport()
    cleanups.push(() => transport.dispose())
    const captured = transport.forProxy(first.url)!
    await (await captured(gateway.url + '/models')).json()
    await (await transport.forProxy(second.url)!(gateway.url + '/models')).json()
    const before = first.destinations.length
    await (await captured(gateway.url + '/models')).json()
    expect(first.destinations.length).toBeGreaterThan(before)
    expect(transport.forProxy('')).toBeUndefined()
  })
})
