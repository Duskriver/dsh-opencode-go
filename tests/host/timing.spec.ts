import { describe, expect, it, vi } from 'vitest'
import { errors } from 'undici'
import { networkDiagnostic } from '../../src/host/network-errors.ts'
import { OpencodeGoAdapter } from '../../src/host/llm/adapter.ts'
import { modelEntry, modelsDocument, protocolEntry } from '../support/data.ts'
import { mockGateway, textEvents } from '../support/gateway.ts'
import { configOf, drain, requestOf } from '../support/host.ts'

const request = requestOf({ sessionId: 'private-session' as never })
const listing = modelsDocument({
  [request.model]: modelEntry(),
  'gpt-5': modelEntry({ family: 'gpt', api: protocolEntry('responses') }),
})

describe('inference diagnostics', () => {
  const networkCodeOf = (error: unknown) => networkDiagnostic(error)?.code

  it('distinguishes tunnel and dual-stack connection failures from ambiguous resets', () => {
    const reset = Object.assign(new Error('closed'), { code: 'UND_ERR_SOCKET' })
    const refused = Object.assign(new Error('refused'), { code: 'ECONNREFUSED' })
    const unreachable = Object.assign(new Error('unreachable'), { code: 'ENETUNREACH' })
    expect(networkCodeOf(new errors.ProxyConnectionError(reset))).toBe('UND_ERR_PRX_CONN')
    expect(networkCodeOf(new errors.Socks5ProxyError('private', 'UND_ERR_SOCKS5_REPLY_5'))).toBe('UND_ERR_SOCKS5_REPLY_5')
    expect(networkCodeOf(new errors.RequestAbortedError('Proxy response (502) !== 200 when HTTP Tunneling'))).toBe('PROXY_TUNNEL_REJECTED')
    expect(networkCodeOf(new errors.RequestAbortedError('client aborted'))).toBeUndefined()
    expect(networkCodeOf(new AggregateError([refused, refused]))).toBe('ECONNREFUSED')
    const connect = { code: 'ETIMEDOUT', syscall: 'connect' }
    const read = { code: 'ETIMEDOUT', syscall: 'read' }
    expect(networkDiagnostic(new AggregateError([unreachable, connect]))).toEqual({ code: 'MULTIPLE_CONNECT_FAILURES', connect: true })
    expect(networkDiagnostic(new AggregateError([connect, read]))).toEqual({ code: 'ETIMEDOUT', connect: false })
    expect(networkDiagnostic({ code: 'ETIMEDOUT' })?.connect).toBe(false)
    expect(networkDiagnostic(new AggregateError([unreachable, read]))?.connect).toBe(false)
    expect(networkCodeOf(new AggregateError([unreachable, refused]))).toBe('MULTIPLE_CONNECT_FAILURES')
    expect(networkCodeOf(new AggregateError([refused, reset]))).toBe('MULTIPLE_NETWORK_FAILURES')
  })
  it.each([
    ['UND_ERR_CONNECT_TIMEOUT', '', 'set its address'],
    ['ECONNREFUSED', 'http://private.invalid:8080', 'configured proxy'],
    ['ENOTFOUND', '', 'DNS'],
    ['UND_ERR_SOCKS5_AUTH_FAILED', '', 'SOCKS5'],
    ['UND_ERR_PRX_CONN', '', 'proxy tunnel'],
    ['ERR_TLS_HANDSHAKE_TIMEOUT', 'http://user:private-password@private.invalid:8080', 'configured proxy'],
  ])('reports a nested %s without exposing network details or changing retries', async (code, proxyURL, hint) => {
    const records: string[] = []
    const config = configOf('https://gateway.invalid', { proxyURL })
    const adapter = new OpencodeGoAdapter({
      config: () => config, resolveApiKey: async () => 'private-key', onTiming: line => records.push(line),
    })
    const post = vi.fn(async () => {
      const cause = Object.assign(new Error('private-address ' + proxyURL + ', timeout: 10000ms)'), { code })
      throw new TypeError('fetch failed', { cause })
    })
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) =>
      String(input).endsWith('/models') ? Response.json(listing) : post())
    try {
      const chunks = await drain(adapter.stream(request))
      expect(chunks.at(-1)).toMatchObject({ reason: { failure: { code: 'TRANSPORT', message: expect.stringContaining(hint) } } })
      if (code === 'UND_ERR_CONNECT_TIMEOUT') expect(JSON.stringify(chunks)).toContain('10000ms')
      expect(post).toHaveBeenCalledOnce()
      expect(records).toHaveLength(1)
      const record = JSON.parse(records[0]!)
      expect(record).not.toHaveProperty('httpStatus')
      expect(record.ms.total).toBeGreaterThanOrEqual(0)
      expect(record).toMatchObject({
        model: request.model, api: 'chat-completions', configuredTransport: 'websocket',
        actualTransport: 'http', transportReason: 'custom-endpoint', proxyConfigured: Boolean(proxyURL),
        accountAttempt: 1, httpAttempts: 1, wsSendAttempts: 0, phase: 'connect', networkCode: code,
        outputStarted: false, outcome: 'TRANSPORT',
      })
      expect(JSON.stringify([records, chunks])).not.toMatch(/private|Bearer|gateway\.invalid|hello/)
    } finally { await adapter.dispose() }
  })

  it.each([true, false])('preserves a usage-bearing HTTP rejection with timing=%s', async enabled => {
    const records: string[] = []
    const gateway = await mockGateway({ status: 200, body: listing })
    gateway.pushCompletions({ status: 429, body: JSON.stringify({ error: { message: 'rate limit' }, usage: { total_tokens: 123456 } }) })
    const adapter = new OpencodeGoAdapter({
      config: () => configOf(gateway.url), resolveApiKey: async () => 'test-key',
      onTiming: enabled ? line => records.push(line) : undefined,
    })
    try {
      expect((await drain(adapter.stream(request))).at(-1)).toMatchObject({ reason: { failure: { code: 'AMBIGUOUS_DELIVERY' } } })
      expect(gateway.bodies).toHaveLength(1)
      expect(records).toHaveLength(enabled ? 1 : 0)
      if (enabled) expect(JSON.parse(records[0]!)).toMatchObject({ positiveUsage: true, httpStatus: 429 })
      expect(records.join('')).not.toContain('123456')
    } finally { await adapter.dispose() }
  })

  it('omits arbitrary connector codes from the log', async () => {
    const records: string[] = []
    const gateway = await mockGateway({ status: 200, body: listing })
    const adapter = new OpencodeGoAdapter({
      config: () => configOf(gateway.url), resolveApiKey: async () => 'test-key', onTiming: line => records.push(line),
    })
    try {
      const prepared = await adapter.prepareCall(request.provider, request.model)
      vi.stubGlobal('fetch', async () => { throw Object.assign(new Error('fetch failed'), { code: 'PRIVATE_API_KEY' }) })
      await drain(prepared.stream(request))
      expect(JSON.parse(records[0]!)).not.toHaveProperty('networkCode')
      expect(records.join('')).not.toContain('PRIVATE_API_KEY')
    } finally { await adapter.dispose() }
  })

  it('records a lost connection after the gateway reads the entire POST without claiming it ran', async () => {
    const records: string[] = []
    const gateway = await mockGateway({ status: 200, body: listing })
    gateway.pushCompletions({ beforeHeaders: 'disconnect' })
    const adapter = new OpencodeGoAdapter({
      config: () => configOf(gateway.url), resolveApiKey: async () => 'test-key', onTiming: line => records.push(line),
    })
    try {
      const chunks = await drain(adapter.stream(request))
      expect(chunks.at(-1)).toMatchObject({ reason: { failure: { code: 'TRANSPORT' } } })
      expect(gateway.bodies).toHaveLength(1)
      expect(JSON.parse(records[0]!)).toMatchObject({
        httpAttempts: 1, phase: 'wait-headers', outputStarted: false,
        networkCode: expect.stringMatching(/^(UND_ERR_SOCKET|ECONNRESET)$/), outcome: 'TRANSPORT',
      })
    } finally { await adapter.dispose() }
  })

  it.each(['before headers', 'after headers', 'after output'])('identifies an HTTP stall %s', async stage => {
    const records: string[] = []
    const gateway = await mockGateway({ status: 200, body: listing })
    const output = stage === 'after output'
    const headers = stage !== 'before headers'
    const events = output ? textEvents.slice(0, 2) : []
    gateway.pushCompletions(headers ? { hangOpen: true, events } : { beforeHeaders: 'stall' })
    const adapter = new OpencodeGoAdapter({
      config: () => configOf(gateway.url, { streamIdleTimeoutMs: 300, transport: 'http' }),
      resolveApiKey: async () => 'test-key', onTiming: line => records.push(line),
    })
    try {
      const outcome = output ? 'STREAM_CLOSED' : 'TIMEOUT'
      await expect(drain(adapter.stream(request))).rejects.toMatchObject({ code: outcome })
      expect(gateway.bodies).toHaveLength(1)
      const record = JSON.parse(records[0]!)
      expect(record.httpStatus).toBe(headers ? 200 : undefined)
      expect(record).toMatchObject({
        actualTransport: 'http', transportReason: 'configured', httpAttempts: 1,
        phase: headers ? 'stream' : 'wait-headers', responseLifecycle: false, outputStarted: output, outcome,
      })
      expect(records.join('')).not.toMatch(/private|hello/)
    } finally { await adapter.dispose() }
  })

  it.each([true, false])('keeps the same host retry decision after response.created with timing=%s', async enabled => {
    const gateway = await mockGateway({ status: 200, body: listing })
    const records: string[] = []
    const adapter = new OpencodeGoAdapter({
      config: () => configOf(gateway.url, { streamIdleTimeoutMs: 300 }),
      resolveApiKey: async () => 'test-key', onTiming: enabled ? line => records.push(line) : undefined,
    })
    try {
      gateway.pushCompletions({ hangOpen: true, events: [JSON.stringify({
        type: 'response.created', response: { id: 'private-id', status: 'in_progress', output: [] },
      })] })
      await expect(drain(adapter.stream({ ...request, model: 'gpt-5' }))).rejects.toMatchObject({ code: 'TIMEOUT' })
      expect(adapter.providerRetryPolicy(request.provider)?.retryableCodes).toContain('TIMEOUT')
      expect(gateway.bodies).toHaveLength(1)
      expect(records).toHaveLength(enabled ? 1 : 0)
      expect(records.join('')).not.toContain('private-id')
      if (enabled) expect(JSON.parse(records[0]!)).toMatchObject({
        responseLifecycle: true, transportReason: 'custom-endpoint', outputStarted: false,
        outcome: 'TIMEOUT',
      })
    } finally { await adapter.dispose() }
  })
})
