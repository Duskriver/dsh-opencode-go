import { once } from 'node:events'
import { createServer } from 'node:http'
import { WebSocketServer } from 'ws'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BlockAssembler, ReasoningEffortId, createToolResultMessage, createUserMessage, ToolCallId, type GenerateOptions } from '@deepseek-ai/dsh-llm'
import { DEFAULT_BASE_URL } from '../../src/shared/contracts.ts'
import { OpencodeGoAdapter } from '../../src/host/llm/adapter.ts'
import { connectSocket, type SocketSettings } from '../../src/host/llm/inference.ts'
import { ProxyTransport } from '../../src/host/transport.ts'
import { configOf, drain, requestOf } from '../support/host.ts'
import { modelsDocument, modelEntry, protocolEntry } from '../support/data.ts'
import { mockProxy } from '../support/proxy.ts'
import { textEvents } from '../support/gateway.ts'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close() })

const user = (text: string) => createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'plugin', plugin: 'test' } })
const tools = [{ name: 'probe', description: 'probe', parameters: { type: 'object', properties: {} } }]

function events(n: number, tool = false) {
  const id = 'resp_' + n
  const item = tool
    ? { type: 'function_call', id: 'fc_' + n, call_id: 'call_probe', name: 'probe', arguments: '{}', status: 'completed' }
    : { type: 'message', id: 'msg_' + n, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'OK', annotations: [] }] }
  return [
    { type: 'response.created', response: { id, status: 'in_progress', output: [] } },
    { type: 'response.output_item.added', output_index: 0, item: tool ? { ...item, arguments: '' } : { ...item, content: [] } },
    tool ? { type: 'response.function_call_arguments.delta', output_index: 0, item_id: item.id, delta: '{}' }
      : { type: 'response.output_text.delta', output_index: 0, item_id: item.id, content_index: 0, delta: 'OK' },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: { id, status: 'completed', output: [item], usage: { input_tokens: 10, output_tokens: 1, total_tokens: 11 } } },
  ]
}

type Action = 'large' | 'accepted-large' | 'reason' | 'cipher' | 'counts' | 'overload-hint' | 'overload' | 'nested-output' | 'normal' | 'handshake' | 'first_frame_timeout' | 'previous_response_not_found' | 'invalid_api_key' |
  'websocket_connection_limit_reached' | 'unsupported_transport' | 'unsupported_protocol' | 'unsupported_model' | 'websocket_not_supported' |
  'insufficient_quota' | 'BudgetLimitError' | 'drop' | 'partial' | 'accepted' | 'usage' | 'nested-usage' | 'hang' | 'tool' | 'other'

async function gateway(protocol = 'chat-completions', settings: SocketSettings = {}) {
  const config = configOf(DEFAULT_BASE_URL, { apiKeyEnv: 'A',
    accounts: [{ id: 'a', name: 'A', apiKeyEnv: 'A' }, { id: 'b', name: 'B', apiKeyEnv: 'B' }] })
  const history: { method: string; body: Record<string, any>; bytes: number; auth?: string }[] = []
  const handshakes: { key: string; headers: Readonly<Record<string, string>>; url: string }[] = []
  const actions: Action[] = []
  const server = createServer(async (req, res) => {
    if (req.url?.endsWith('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(modelsDocument({
        deepseek: modelEntry({ family: 'deepseek', api: protocolEntry(protocol) }),
        'deepseek-v4.1-flash': modelEntry({ family: 'deepseek' }),
      })))
      return
    }
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const payload = Buffer.concat(chunks)
    history.push({ method: req.url!, body: JSON.parse(payload.toString()), bytes: payload.length, auth: req.headers.authorization })
    const data = req.url?.endsWith('/responses') ? events(history.length).map(e => JSON.stringify(e)) : textEvents
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end(data.map(row => 'data: ' + row + '\n\n').join(''))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address() as { port: number }
  const origin = 'http://127.0.0.1:' + port
  const localFetch = globalThis.fetch
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init)
    const url = new URL(req.url)
    return localFetch(new Request(origin + url.pathname + url.search, req), { dispatcher: (init as any)?.dispatcher } as RequestInit)
  })
  const sockets = new WebSocketServer({ server })
  sockets.on('connection', (socket, req) => {
    socket.on('message', raw => {
      const body = JSON.parse(raw.toString())
      history.push({ method: 'ws', body, bytes: Buffer.byteLength(raw.toString()), auth: req.headers.authorization })
      const action = actions.shift() ?? 'normal'
      const send = (data: unknown) => socket.send(JSON.stringify(data))
      const result = events(history.length, action === 'tool')
      if (action === 'large' || action === 'accepted-large') {
        if (action === 'accepted-large') send(result[0])
        socket.close(1009, 'fixture')
        return
      }
      if (action === 'counts') {
        Object.assign(result.at(-1)!.response!.usage!, { input_tokens: 593749, output_tokens: 2492, total_tokens: 596241,
          input_tokens_details: { cached_tokens: 591488 }, output_tokens_details: { reasoning_tokens: 1577 } })
        result.forEach(send)
        return
      }
      if (action === 'reason' || action === 'cipher') {
        const item = { id: 'rs_probe', type: 'reasoning', summary: [{ type: 'summary_text', text: 'visible thought' }],
          ...(action === 'cipher' && { encrypted_content: 'OPAQUE_REASONING' }) }
        send(result[0])
        send({ type: 'response.output_item.added', output_index: 0, item: { ...item, summary: [] } })
        send({ type: 'response.reasoning_summary_text.delta', item_id: item.id, output_index: 0, summary_index: 0, delta: 'visible thought' })
        send({ type: 'response.output_item.done', output_index: 0, item })
        for (const part of result.slice(1, -1)) send({ ...part, output_index: 1 })
        const response = result.at(-1)!.response!
        send({ type: 'response.completed', response: { ...response, output: [item, ...response.output] } })
        return
      }
      if (action === 'normal' || action === 'tool') { result.forEach(send); return }
      if (action === 'overload' || action === 'overload-hint') {
        send({ type: 'error', status: 429, error: { code: action === 'overload' ? 'server_error' : 'first_frame_timeout', message: 'The inference service is overloaded. Please try again later.' } })
        return
      }
      if (action === 'nested-output') {
        send({ type: 'error', status: 400, error: { code: 'previous_response_not_found', output: [{ type: 'message' }] } })
        return
      }
      if (action === 'hang') return
      if (action === 'drop') { socket.terminate(); return }
      if (action === 'accepted' || action === 'partial') result.slice(0, action === 'accepted' ? 1 : 3).forEach(send)
      const code = ['partial', 'usage', 'nested-usage', 'accepted'].includes(action) ? 'previous_response_not_found' : action
      const status = ['BudgetLimitError', 'websocket_connection_limit_reached'].includes(action) ? 429 : 400
      send({ type: 'error', status, ...(action === 'usage' && { usage: { total_tokens: 1 } }),
        ...(action === 'nested-usage' && { usage: { total_tokens: 0, output_tokens_details: { reasoning_tokens: 2 } } }),
        error: { type: 'invalid_request_error', code, param: action, message: 'gateway rejection A-fixture' } })
    })
  })
  const transport = new ProxyTransport()
  const timings: string[] = []
  const adapter = new OpencodeGoAdapter({ onTiming: record => timings.push(record), config: () => config, resolveApiKey: async c => c.apiKeyEnv + '-fixture',
    imageAccess: { resolveImageAccess: () => undefined, resolveAttachments: () => ({ readImageRequest: async (attachment: import('@deepseek-ai/dsh-attachment').ImageAttachmentRef) => ({
      variantId: attachment.attachmentId, attachment, data: new Uint8Array(attachment.bytes), mediaType: 'image/png', bytes: attachment.bytes,
      width: 1, height: 1, depth: 'uchar', space: 'srgb', hasAlpha: true,
    }) }) as never },
    transport, sockets: { ...settings, connect: (key, handshake) => {
      handshakes.push({ key, ...handshake })
      if (actions[0] === 'handshake') { actions.shift(); throw new Error('handshake failed') }
      return connectSocket({ ...handshake, url: 'ws://127.0.0.1:' + port + '/responses' }, transport, config.proxyURL, new AbortController().signal)
    } },
  })
  cleanup.push(async () => {
    await adapter.dispose()
    await transport.dispose()
    for (const socket of sockets.clients) socket.terminate()
    sockets.close()
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
  })
  const input = requestOf({ model: 'deepseek', sessionId: 'session-a' as never, messages: [user('context '.repeat(2048))] })
  const run = async (opts: Partial<GenerateOptions> = {}) => drain(adapter.stream({ ...input, ...opts }))
  const answer = async (opts: Partial<GenerateOptions> = {}) => {
    const assembler = new BlockAssembler()
    for (const chunk of await run(opts)) assembler.push(chunk)
    expect(assembler.finish, JSON.stringify(assembler.finish)).toMatchObject({ kind: expect.stringMatching(/^(stop|tool-calls)$/) })
    return JSON.parse(JSON.stringify(assembler.message({ provider: input.provider, model: input.model, replayState: assembler.replayState })))
  }
  return { timings, config, adapter, sockets, actions, history, input, run, answer, handshakes, origin }
}

describe('Go WebSocket transport', () => {
  it('maps Flash Off to Responses none and the native Chat switch on fallback', async () => {
    const g = await gateway()
    g.actions.push('unsupported_transport')
    await g.answer({ model: 'deepseek-v4.1-flash', reasoningEffort: ReasoningEffortId('off') })
    expect(g.history[0]).toMatchObject({ method: 'ws', body: { reasoning: { effort: 'none' } } })
    expect(g.history[1]?.body).toMatchObject({ thinking: { type: 'disabled' } })
    expect(g.history[1]?.body).not.toHaveProperty('reasoning_effort')
  })

  it('keeps the same raw effort across a WebSocket rejection and Chat HTTP fallback', async () => {
    const g = await gateway()
    const previous = await g.answer()
    g.actions.push('previous_response_not_found')
    await g.answer({ messages: [...g.input.messages, previous, user('next')], reasoningEffort: ReasoningEffortId('high') })
    expect(g.history[1]?.body.reasoning?.effort).toBe('high')
    expect(g.history[2]?.body.reasoning_effort).toBe('high')
    expect(g.history[2]?.body).not.toHaveProperty('thinking')
  })

  it.each(['responses', 'chat-completions'])('reuses one connection for %s, sends only the new turn and detects edits', async protocol => {
    const g = await gateway(protocol)
    const previous = await g.answer()
    const messages = [...g.input.messages, previous, user('next')]
    await g.answer({ messages })
    expect(g.handshakes).toHaveLength(1)
    const { key, headers, url } = g.handshakes[0]!
    expect(key).not.toContain('fixture')
    expect(url).toBe('wss://opencode.ai/inference/go/openai/v1/responses')
    expect(new Headers(headers).get('x-opencode-session')).toBe('session-a')
    expect(new Headers(headers).get('user-agent')).toBeTruthy()
    expect(g.history[0]?.body).toMatchObject({ store: false, type: 'response.create', prompt_cache_key: 'session-a' })
    expect(g.history[1]?.body).toMatchObject({ previous_response_id: 'resp_1', input: [{ role: 'user' }] })
    expect(g.history[1]!.bytes).toBeLessThan(g.history[0]!.bytes / 4)
    await g.answer({ messages: [user('edited original'), previous, user('next')] })
    expect(g.history[2]?.body.previous_response_id).toBeUndefined()
    expect(g.history[2]?.body.input).toHaveLength(3)
    expect(g.history).toHaveLength(3)
  })

  it('continues with the tool result alone', async () => {
    const g = await gateway()
    g.actions.push('tool')
    const assistant = await g.answer({ tools })
    const result = createToolResultMessage({ callId: ToolCallId('call_probe'), content: [{ type: 'text', text: 'done' }], isError: false })
    await g.answer({ tools, messages: [...g.input.messages, assistant, result] })
    expect(g.history[1]?.body).toMatchObject({ previous_response_id: 'resp_1', input: [{ type: 'function_call_output', call_id: 'call_probe' }] })
  })

  it.each(['unsupported_transport', 'unsupported_protocol', 'unsupported_model', 'websocket_not_supported', 'first_frame_timeout', 'websocket_connection_limit_reached'] as const)(
    'retries the original HTTP protocol once when the gateway rejects the first WebSocket request with %s', async action => {
      const g = await gateway()
      g.actions.push(action)
      await g.answer()
      expect(g.history.map(row => row.method)).toEqual(['ws', '/inference/go/openai/v1/chat/completions'])
      expect(g.history[1]?.body.messages).toHaveLength(1)
      expect(g.history[1]?.auth).toBe(g.history[0]?.auth)
      expect(g.handshakes).toHaveLength(1)
    },
  )

  it.each(['handshake', 'previous_response_not_found', 'first_frame_timeout'] as const)('falls back exactly once after %s', async action => {
    const g = await gateway()
    const messages = action === 'handshake' ? g.input.messages : [...g.input.messages, await g.answer(), user('next')]
    g.actions.push(action)
    await g.answer({ messages })
    const last = g.history.at(-1)!
    expect(last.method).toMatch(/chat\/completions$/)
    expect(last.body.messages).toHaveLength(messages.length)
    expect(g.history).toHaveLength(action === 'handshake' ? 1 : 3)
    await g.answer()
    expect(g.history.at(-1)?.body.previous_response_id).toBeUndefined()
    expect(g.handshakes).toHaveLength(2)
  })

  it.each(['nested-output', 'drop', 'accepted', 'partial', 'usage', 'nested-usage', 'other'] as const)('does not replay after %s', async action => {
    const g = await gateway()
    g.actions.push(action)
    const chunks = await g.run()
    expect(chunks.at(-1)).toMatchObject({ reason: { kind: 'error' } })
    expect(JSON.stringify(chunks)).not.toContain('A-fixture')
    expect(g.history).toHaveLength(1)
    expect(g.handshakes).toHaveLength(1)
    await g.answer()
    expect(g.handshakes).toHaveLength(2)
  })

  it('reports timing for fresh, reused and fallback requests without request data', async () => {
    const g = await gateway()
    await g.answer()
    await g.answer()
    g.actions.push('unsupported_transport')
    await g.answer()
    const records = g.timings.map(line => JSON.parse(line))
    expect(records[0]).toMatchObject({ transport: 'websocket', reused: false, outcome: 'stop',
      ms: { connect: expect.any(Number), open: expect.any(Number), frame: expect.any(Number), text: expect.any(Number) } })
    expect(records[1]).toMatchObject({ transport: 'websocket', reused: true })
    expect(records[2]).toMatchObject({ transport: 'websocket→http', ms: { httpSend: expect.any(Number), headers: expect.any(Number) } })
    expect(g.timings.join('')).not.toMatch(/session-a|fixture|context |Bearer/)
  })

  it.each(['overload', 'overload-hint'] as const)('does not rotate, cool down or replay on %s', async action => {
    const g = await gateway()
    g.actions.push(action)
    expect((await g.run()).at(-1)).toMatchObject({ reason: { kind: 'error', failure: { code: 'SERVER' } } })
    expect(g.history).toHaveLength(1)
    await g.answer()
    expect(g.history.map(x => x.method)).toEqual(['ws', 'ws'])
    expect(g.history[1]?.auth).toBe(g.history[0]?.auth)
  })

  it('keeps a typed SDK quota rejection on WebSocket even with a generic 429 status', async () => {
    const g = await gateway()
    g.config.accounts = g.config.accounts.slice(0, 1)
    g.actions.push('BudgetLimitError')
    expect((await g.run()).at(-1)).toMatchObject({ reason: { kind: 'error', failure: { code: 'QUOTA' } } })
    expect(g.history).toHaveLength(1)
  })

  it.each(['invalid_api_key', 'insufficient_quota', 'BudgetLimitError'] as const)('restarts with full context on another account after %s', async action => {
    const g = await gateway()
    const first = await g.answer()
    g.actions.push(action)
    await g.answer({ messages: [...g.input.messages, first, user('next')] })
    expect(g.history.map(x => x.auth)).toEqual(['Bearer A-fixture', 'Bearer A-fixture', 'Bearer B-fixture'])
    expect(g.history[2]?.body.input).toHaveLength(3)
    expect(g.history[2]?.body.previous_response_id).toBeUndefined()
  })
})


describe('WebSocket lifecycle and policy', () => {
  it('limits upgrades to stable sessions on the official gateway', async () => {
    const g = await gateway()
    await g.answer({ sessionId: undefined })
    await g.answer({ sessionId: '  ' as never })
    g.config.transport = 'http'
    await g.answer()
    g.config.transport = 'websocket'
    g.config.baseURL = g.origin + '/v1'
    await g.answer()
    expect(g.history.every(x => x.method.endsWith('/chat/completions'))).toBe(true)
    expect(g.handshakes).toHaveLength(0)
  })

  it.each(['messages', 'generate-content'])('leaves %s on HTTP even at the official endpoint', async protocol => {
    const g = await gateway(protocol)
    await g.run()
    expect(g.handshakes).toHaveLength(0)
    expect(g.history[0]?.method).toContain(protocol === 'messages' ? '/messages' : ':streamGenerateContent')
  })

  it('uses full HTTP Responses after losing a Responses checkpoint', async () => {
    const g = await gateway('responses')
    const first = await g.answer()
    g.actions.push('previous_response_not_found')
    await g.answer({ messages: [...g.input.messages, first, user('next')] })
    expect(g.history.map(x => x.method)).toEqual(['ws', 'ws', '/inference/go/openai/v1/responses'])
    expect(g.history[2]!.body.input).toHaveLength(3)
    expect(g.history[2]!.body.previous_response_id).toBeUndefined()
  })

  it('uses full HTTP context when the SDK confirms an invalid incremental request was rejected', async () => {
    const g = await gateway()
    const first = await g.answer()
    g.actions.push('other')
    await g.answer({ messages: [...g.input.messages, first, user('next')] })
    expect(g.history.map(x => x.method)).toEqual(['ws', 'ws', '/inference/go/openai/v1/chat/completions'])
    expect(g.history[1]!.body.previous_response_id).toBe('resp_1')
    expect(g.history[2]!.body.messages).toHaveLength(3)
  })

  it('isolates concurrent sessions and clears the selected connection on deletion and credential changes', async () => {
    const g = await gateway()
    const b = { sessionId: 'session-b' as never }
    await Promise.all([g.answer(), g.answer(b)])
    expect(new Set(g.handshakes.map(h => h.key)).size).toBe(2)
    g.adapter.closeSession('session-a')
    await Promise.all([g.answer(), g.answer(b)])
    expect(g.handshakes).toHaveLength(3)
    g.adapter.forgetRejectedKey('A')
    await vi.waitFor(() => expect(g.sockets.clients.size).toBe(1))
    await g.answer(b)
    expect(g.handshakes).toHaveLength(3)
    await g.answer()
    expect(g.handshakes).toHaveLength(4)
    expect(g.history.at(-1)?.body.previous_response_id).toBeUndefined()
    g.adapter.syncConnections({ ...g.config, transport: 'http' })
    await vi.waitFor(() => expect(g.sockets.clients.size).toBe(0))
  })

  it('rotates expired connections and frees idle sockets', async () => {
    const g = await gateway('responses', { rotateAfter: 10, closeIdleAfter: 300 })
    const answer = await g.answer()
    await new Promise(resolve => setTimeout(resolve, 25))
    await g.answer({ messages: [...g.input.messages, answer, user('next')] })
    expect(g.handshakes).toHaveLength(2)
    expect(g.history[1]!.body.previous_response_id).toBeUndefined()
    await vi.waitFor(() => expect(g.sockets.clients.size).toBe(0))
  })

  it('starts fresh after SDK idle eviction and then resumes incremental sends', async () => {
    const g = await gateway('responses', { closeIdleAfter: 250 })
    const first = await g.answer()
    await vi.waitFor(() => expect(g.sockets.clients.size).toBe(0))
    const messages = [...g.input.messages, first, user('after idle')]
    const second = await g.answer({ messages })
    await g.answer({ messages: [...messages, second, user('continue')] })
    expect(g.handshakes).toHaveLength(2)
    expect(g.history[1].body.previous_response_id).toBeUndefined()
    expect(g.history[1].body.input).toHaveLength(3)
    expect(g.history[2].body.previous_response_id).toBe('resp_2')
    expect(g.history[2].body.input).toHaveLength(1)
  })

  it.each(['streamIdleTimeoutMs', 'requestTimeoutMs'] as const)('never reports retryable %s after sending', async timeout => {
    const g = await gateway()
    await g.answer()
    g.config[timeout] = 200
    g.actions.push('hang')
    await expect(g.run()).rejects.toMatchObject({ code: 'AMBIGUOUS_DELIVERY' })
    expect(g.history).toHaveLength(2)
    await vi.waitFor(() => expect(g.sockets.clients.size).toBe(0))
  })

  it.each(['dsh-opencode-free', 'opencode-go', 'another-provider'])(
    'rejects %s on direct and prepared calls before opening an inference connection', async provider => {
      const g = await gateway()
      const failure = { code: 'NO_ADAPTER' }
      await expect(g.run({ provider })).rejects.toMatchObject(failure)
      await expect(g.adapter.prepareCall(provider, g.input.model)).rejects.toMatchObject(failure)
      const prepared = await g.adapter.prepareCall(g.input.provider, g.input.model)
      await expect(drain(prepared.stream({ ...g.input, provider }))).rejects.toMatchObject(failure)
      expect(g.history).toEqual([])
      expect(g.handshakes).toEqual([])
    },
  )

  it('rejects a different requested model on a prepared call before dispatch', async () => {
    const g = await gateway()
    const prepared = await g.adapter.prepareCall(g.input.provider, g.input.model)
    await expect(drain(prepared.stream({ ...g.input, model: 'another-model' })))
      .rejects.toMatchObject({ code: 'INVALID_PREPARED_CALL' })
    expect(g.history).toEqual([])
    expect(g.handshakes).toEqual([])
  })

  it('cancels a sent request without an HTTP or account replay', async () => {
    const g = await gateway()
    const controller = new AbortController()
    g.actions.push('hang')
    const outcome = g.run({ signal: controller.signal })
    await vi.waitFor(() => expect(g.history).toHaveLength(1))
    controller.abort()
    expect((await outcome).at(-1)).toMatchObject({ reason: { kind: 'aborted' } })
    await vi.waitFor(() => expect(g.sockets.clients.size).toBe(0))
    expect(g.history).toHaveLength(1)
  })

  it.each(['http', 'socks5'] as const)('authenticates through %s without bypassing proxy failures', async protocol => {
    const g = await gateway()
    const proxy = await mockProxy(protocol, { target: g.origin, username: 'alice', password: 'p@ss' })
    cleanup.unshift(proxy.close)
    g.config.proxyURL = proxy.url.replace('://', '://alice:p%40ss@')
    await g.answer()
    expect(g.history[0]?.method).toBe('ws')
    expect(proxy.destinations).toHaveLength(1)
    expect(proxy.authorizations).toHaveLength(1)
    expect(g.handshakes[0]?.key).not.toContain('alice')
    g.config.proxyURL = g.config.proxyURL.replace('alice', 'wrong')
    const failure = (await g.run()).at(-1)
    expect(failure).toMatchObject({ reason: { kind: 'error' } })
    expect(JSON.stringify(failure)).not.toContain('p@ss')
    expect(g.history).toHaveLength(1)
    expect(proxy.authorizations.length).toBeGreaterThanOrEqual(2)
  })

  it('measures payload bytes, duplicate sends and connection reuse on the same conversation', async () => {
    const g = await gateway('responses')
    for (const mode of ['http', 'websocket'] as const) {
      g.config.transport = mode
      const messages = [...g.input.messages]
      for (let i = 0; i < 3; i++) {
        const reply = await g.answer({ messages: [...messages] })
        messages.push(reply, user('turn ' + i))
      }
    }
    const http = g.history.filter(row => row.method !== 'ws')
    const ws = g.history.filter(row => row.method === 'ws')
    const metrics = {
      httpBytes: http.map(row => row.bytes), wsBytes: ws.map(row => row.bytes),
      connections: g.handshakes.length, reused: ws.length - g.handshakes.length,
      incremental: ws.filter(row => row.body.previous_response_id).length,
      fallback: http.length - 3, duplicates: g.history.length - 6,
    }
    console.info('Local gateway payloads', JSON.stringify(metrics))
    expect(metrics).toMatchObject({ connections: 1, reused: 2, incremental: 2, fallback: 0, duplicates: 0 })
    expect(metrics.wsBytes[2]!).toBeLessThan(metrics.httpBytes[2]! / 4)
  })
})

describe('WebSocket history and delivery safeguards', () => {
  it('emits disjoint input and cache counts once per incremental request', async () => {
    const g = await gateway()
    const previous = await g.answer()
    g.actions.push('counts')
    const chunks = await g.run({ messages: [...g.input.messages, previous, user('next')] })
    expect(g.history[1]?.body.previous_response_id).toBe('resp_1')
    expect(JSON.parse(g.timings.at(-1)!)).toMatchObject({ wsBytes: g.history[1]?.bytes, contextWindow: 262144,
      usage: { inputTokens: 2261, cacheReadTokens: 591488, outputTokens: 2492, totalTokens: 596241 } })
    expect(chunks.filter(c => c.type === 'usage')).toEqual([{ type: 'usage', usage: {
      inputTokens: 2261, cacheReadTokens: 591488, outputTokens: 2492, reasoningTokens: 1577, totalTokens: 596241,
    } }])
  })

  it.each(['reason', 'cipher'] as const)('reuses reasoning with missing or present ciphertext (%s) and respects edits', async action => {
    const g = await gateway()
    g.actions.push(action)
    const previous = await g.answer()
    await g.answer({ messages: [...g.input.messages, previous, user('next')] })
    expect(g.history[1]?.body.previous_response_id).toBe('resp_1')
    await g.answer({ messages: [user('edited'), previous, user('next')] })
    expect(g.history[2]?.body.previous_response_id).toBeUndefined()
    if (action === 'cipher') expect(g.history[2]?.body.input[1].encrypted_content).toBe('OPAQUE_REASONING')
  })

  it.each(['large', 'accepted-large'] as const)('retries a 1009 close only before the first response frame (%s)', async action => {
    const g = await gateway()
    g.actions.push(action)
    const chunks = await g.run()
    if (action === 'large') {
      expect(g.history.map(h => h.method)).toEqual(['ws', '/inference/go/openai/v1/chat/completions'])
      expect(g.history[1]?.auth).toBe(g.history[0]?.auth)
      expect(JSON.parse(g.timings.at(-1)!)).toMatchObject({ wsCloseCode: 1009, outcome: 'stop' })
    } else {
      expect(chunks.at(-1)).toMatchObject({ reason: { failure: { code: 'AMBIGUOUS_DELIVERY' } } })
      expect(g.history).toHaveLength(1)
    }
  })

  it('falls back to HTTP before writing an oversize WebSocket frame', async () => {
    const g = await gateway('chat-completions', { maxMessageBytes: 1550 })
    await g.answer({ messages: [user('short')] })
    expect(g.history.map(h => h.method)).toEqual(['ws'])
    await g.answer({ messages: [user('甲'.repeat(600))] })
    expect(g.history.map(h => h.method)).toEqual(['ws', '/inference/go/openai/v1/chat/completions'])
    const record = JSON.parse(g.timings.at(-1)!)
    expect(record).toMatchObject({ transport: 'websocket→http', outcome: 'stop' })
    expect(record.wsOversizeBytes).toBeGreaterThan(1550)
    expect(record.wsBytes).toBeUndefined()
  })

  it('falls back once to HTTP on a 30-image reconnect above the 32 MiB WebSocket ceiling', async () => {
    const g = await gateway()
    g.config.streamIdleTimeoutMs = 30_000
    const img = (bytes: number, i: number) => ({ type: 'image' as const, attachment: {
      attachmentId: ('sha256:' + (i + 1).toString(16).padStart(64, '0')) as never, width: 1, height: 1, mediaType: 'image/png', bytes,
    } })
    const original = createUserMessage({ content: Array.from({ length: 26 }, (_, i) => img(927607, i)), source: { kind: 'plugin', plugin: 'test' } })
    g.actions.push('tool')
    const assistant = await g.answer({ tools, messages: [original] })
    const result = createToolResultMessage({ callId: ToolCallId('call_probe'), content: [170437, 488706, 474617, 452547].map((n, i) => img(n, i + 26)), isError: false })
    const opts = { tools, messages: [original, assistant, result] }
    await g.answer(opts)
    g.adapter.closeSession('session-a')
    await g.answer(opts)
    expect(g.history[1]?.body.previous_response_id).toBe('resp_1')
    expect(g.history[1]!.bytes).toBeLessThan(3 * 1024 * 1024)
    expect(g.history.map(h => h.method)).toEqual(['ws', 'ws', '/inference/go/openai/v1/chat/completions'])
    const record = JSON.parse(g.timings.at(-1)!)
    expect(record).toMatchObject({ transport: 'websocket→http', outcome: 'stop' })
    expect(record.wsOversizeBytes).toBeGreaterThan(32 * 1024 * 1024)
    expect(record.wsBytes).toBeUndefined()
    expect(g.history[2]!.bytes).toBeGreaterThan(32 * 1024 * 1024)
  }, 60_000)
})
