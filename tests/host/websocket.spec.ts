import { AttachmentId, type ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type { OpencodeGoImageAccess } from '../../src/host/llm/images.ts'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { WebSocketServer } from 'ws'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BlockAssembler, ReasoningEffortId, createToolResultMessage, createUserMessage, ToolCallId, type GenerateOptions } from '@deepseek-ai/dsh-llm'
import { DEFAULT_BASE_URL } from '../../src/shared/contracts.ts'
import { OpencodeGoAdapter } from '../../src/host/llm/adapter.ts'
import { connectSocket, selectTransport, usesResponsesWire, type SocketSettings } from '../../src/host/llm/inference.ts'
import { modelBaseURL, type DirectoryModel } from '../../src/host/llm/directory.ts'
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

function reasoningEvents(n: number, encryptedContent: string | null | undefined) {
  const result = events(n)
  const reasoning = {
    type: 'reasoning',
    id: 'rs_' + n,
    summary: [{ type: 'summary_text', text: 'thought' }],
    ...encryptedContent === undefined ? {} : { encrypted_content: encryptedContent },
  }
  const done = result.at(-1)!
  return [
    result[0],
    { type: 'response.output_item.added', output_index: 0, item: { ...reasoning, summary: [] } },
    { type: 'response.reasoning_summary_text.delta', item_id: reasoning.id, output_index: 0, summary_index: 0, delta: 'thought' },
    { type: 'response.output_item.done', output_index: 0, item: reasoning },
    ...result.slice(1, 4).map(event => ({ ...event, output_index: 1 })),
    { ...done, response: { ...done.response, output: [reasoning, ...done.response!.output] } },
  ]
}

type Action = 'http-413' | 'http-reason-cipher' | 'media-limit' | 'billed-media-limit' | 'media-output' | 'wrapped-usage' |
  'too-large' | 'late-1009' | 'close-1011' | 'reason-missing' | 'reason-null' | 'reason-encrypted' | 'reason-cipher' |
  'overload-hint' | 'overload' | 'nested-output' | 'normal' | 'handshake' | 'first_frame_timeout' | 'previous_response_not_found' | 'invalid_api_key' |
  'websocket_connection_limit_reached' | 'unsupported_transport' | 'unsupported_protocol' | 'unsupported_model' | 'websocket_not_supported' |
  'insufficient_quota' | 'BudgetLimitError' | 'content_policy_violation' | 'drop' | 'partial' | 'accepted' | 'usage' | 'nested-usage' | 'hang' | 'tool' | 'other' |
  'created-then-503' | 'created-then-failed-503' | 'created-then-string-error' | 'created-then-model-only-400' |
  'created-then-first-frame-timeout' | 'created-then-conn-limit' | 'keepalive-then-unsupported' |
  'partial-drop' | 'partial-close-1011' | 'partial-hang' | 'partial-server-500' | 'partial-content-refused' |
  'item-added-then-401' | 'partial-quota-402' | 'partial-429-retry-after' | 'created-then-429-retry-after'

async function gateway(protocol = 'chat-completions', settings: SocketSettings = {}, imageAccess?: OpencodeGoImageAccess, limit?: { context: number; output: number }) {
  const config = configOf(DEFAULT_BASE_URL, { apiKeyEnv: 'A',
    accounts: [{ id: 'a', name: 'A', apiKeyEnv: 'A' }, { id: 'b', name: 'B', apiKeyEnv: 'B' }] })
  const history: { method: string; body: Record<string, any>; bytes: number; auth?: string }[] = []
  const handshakes: { key: string; headers: Readonly<Record<string, string>>; url: string }[] = []
  const actions: (Action | (() => Promise<void>))[] = []
  const apiEntry = protocol === 'compatible-responses'
    ? protocolEntry('responses', { sdk: { opencodeai: '@opencode/ai/providers/openai-compatible/responses' } })
    : protocolEntry(protocol)
  const server = createServer(async (req, res) => {
    if (req.url?.endsWith('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(modelsDocument({
        deepseek: modelEntry({ family: 'deepseek', api: apiEntry, ...(limit && { limit }) }),
        'deepseek-v4.1-flash': modelEntry({ family: 'deepseek' }),
        'deepseek-v4.1-flash-fast': modelEntry({
          family: 'deepseek-flash-fast',
          capabilities: { reasoning: { supported: true, toggle: true, effort: ['low', 'high', 'max'] } },
        }),
        'longcat-2.5': modelEntry({
          family: 'longcat',
          capabilities: { reasoning: { supported: true, toggle: true } },
        }),
      })))
      return
    }
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const payload = Buffer.concat(chunks)
    history.push({ method: req.url!, body: JSON.parse(payload.toString()), bytes: payload.length, auth: req.headers.authorization })
    if (actions[0] === 'http-413') {
      actions.shift()
      res.writeHead(413, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'Request body too large' } }))
      return
    }
    const responseEvents = req.url?.endsWith('/responses')
      ? actions[0] === 'http-reason-cipher'
        ? (actions.shift(), reasoningEvents(history.length, 'CIPHER_1'))
        : events(history.length)
      : undefined
    const data = responseEvents ? responseEvents.map(e => JSON.stringify(e)) : textEvents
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
    socket.on('message', async raw => {
      const body = JSON.parse(raw.toString())
      const index = history.push({ method: 'ws', body, bytes: Buffer.byteLength(raw.toString()), auth: req.headers.authorization })
      const next = actions.shift() ?? 'normal'
      const action = typeof next === 'function' ? (await next(), 'normal' as const) : next
      if (socket.readyState !== socket.OPEN) return
      const send = (data: unknown) => socket.send(JSON.stringify(data))
      const result = events(index, action === 'tool')
      if (action === 'normal' || action === 'tool') { result.forEach(send); return }
      if (action === 'wrapped-usage') {
        send({ type: 'error', status: 400, error: { code: 'previous_response_not_found' },
          response: { error: { usageMetadata: { totalTokenCount: 1 } } } })
        return
      }
      if (action === 'media-limit' || action === 'billed-media-limit' || action === 'media-output') {
        send({ type: 'error', status: 400, error: { code: 'too_many_images', message: 'At most 2 images' },
          ...(action === 'media-output' && { choices: [{ delta: { content: 'partial' } }] }),
          ...(action === 'billed-media-limit' && { usage: { input_tokens: 1 } }) })
        return
      }
      if (action === 'too-large' || action === 'late-1009' || action === 'close-1011') {
        if (action === 'late-1009') send(result[0])
        socket.close(action === 'close-1011' ? 1011 : 1009, 'private close reason')
        return
      }
      if (action.startsWith('reason-')) {
        const encrypted = action === 'reason-missing' ? undefined
          : action === 'reason-null' ? null
          : action === 'reason-cipher' ? 'CIPHER_1' : 'opaque'
        reasoningEvents(1, encrypted).forEach(send)
        return
      }
      if (action === 'overload' || action === 'overload-hint') {
        send({ type: 'error', status: 429, error: { code: action === 'overload' ? 'server_error' : 'first_frame_timeout', message: 'The inference service is overloaded. Please try again later.' } })
        return
      }
      if (action === 'nested-output') {
        send({ type: 'error', status: 400, error: { code: 'previous_response_not_found', output: [{ type: 'message' }] } })
        return
      }
      if (action === 'content_policy_violation') {
        send({ type: 'error', status: 400, error: { code: 'content_policy_violation', message: 'Blocked by safety filter' } })
        return
      }
      if (action === 'hang') return
      if (action === 'drop') { socket.terminate(); return }
      if (action === 'created-then-503') {
        send(result[0])
        send({ type: 'error', status: 503, error: { type: 'server_error', message: 'Endpoint is unavailable' } })
        return
      }
      if (action === 'created-then-failed-503') {
        send(result[0])
        send({ type: 'response.in_progress', response: { id: 'resp_' + index, status: 'in_progress', output: [] } })
        send({ type: 'response.failed', status: 503, response: { id: 'resp_' + index, status: 'failed', output: [], error: { code: 'server_error', message: 'Endpoint is unavailable' } } })
        return
      }
      if (action === 'created-then-string-error') {
        send(result[0])
        send({ type: 'error', status: 503, error: 'Upstream gateway unavailable' })
        return
      }
      if (action === 'created-then-model-only-400') {
        send(result[0])
        send({ type: 'error', status: 400, error: { model: 'deepseek' } })
        return
      }
      if (action === 'created-then-first-frame-timeout' || action === 'created-then-conn-limit') {
        send(result[0])
        const code = action === 'created-then-first-frame-timeout' ? 'first_frame_timeout' : 'websocket_connection_limit_reached'
        send({ type: 'error', status: 429, error: { type: 'rate_limit_error', code, message: 'WS limit reached' } })
        return
      }
      if (action === 'keepalive-then-unsupported') {
        send({ type: 'ping' })
        send({ type: 'error', status: 400, error: { type: 'invalid_request_error', code: 'unsupported_transport', message: 'WS disabled' } })
        return
      }
      if (action === 'partial-drop' || action === 'partial-close-1011' || action === 'partial-hang') {
        result.slice(0, 3).forEach(send)
        if (action === 'partial-drop') socket.terminate()
        else if (action === 'partial-close-1011') socket.close(1011, 'server restart')
        return
      }
      if (action === 'partial-server-500') {
        result.slice(0, 3).forEach(send)
        send({ type: 'error', status: 500, error: { type: 'server_error', message: 'Upstream stream crashed' } })
        return
      }
      if (action === 'partial-content-refused') {
        result.slice(0, 3).forEach(send)
        send({ type: 'error', status: 400, error: { code: 'content_policy_violation', message: 'Blocked mid-stream' } })
        return
      }
      if (action === 'item-added-then-401') {
        result.slice(0, 2).forEach(send)
        send({ type: 'error', status: 401, error: { code: 'invalid_api_key', message: 'Revoked mid-stream' } })
        return
      }
      if (action === 'partial-quota-402') {
        result.slice(0, 3).forEach(send)
        send({ type: 'error', status: 402, error: { type: 'CreditsError', message: 'Credits exhausted mid-stream' } })
        return
      }
      if (action === 'partial-429-retry-after') {
        result.slice(0, 3).forEach(send)
        send({ type: 'error', status: 429, error: { type: 'rate_limit_error', message: 'Slow down mid-stream', retry_after: 12 } })
        return
      }
      if (action === 'created-then-429-retry-after') {
        send(result[0])
        send({ type: 'error', status: 429, error: { type: 'rate_limit_error', message: 'Slow down', retry_after: 12 } })
        return
      }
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
    imageAccess, transport, sockets: { ...settings, connect: (key, handshake) => {
      handshakes.push({ key, ...handshake })
      if (actions[0] === 'handshake') { actions.shift(); throw new Error('handshake failed') }
      return connectSocket(
        { ...handshake, url: 'ws://127.0.0.1:' + port + '/responses' },
        transport, config.proxyURL, new AbortController().signal,
        { heartbeatMs: settings.heartbeatMs, errorCloseGraceMs: settings.errorCloseGraceMs },
      )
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
  it.each(['reason-missing', 'reason-null', 'reason-encrypted'] as const)(
    'continues with the new input alone after %s without losing encrypted reasoning', async action => {
      const g = await gateway()
      g.actions.push(action)
      const previous = await g.answer()
      const messages = [...g.input.messages, previous, user('next')]
      await g.answer({ messages })
      expect(g.history[1].body).toMatchObject({ previous_response_id: 'resp_1', input: [{ role: 'user' }] })
      g.adapter.closeSession('session-a')
      await g.answer({ messages })
      expect(g.history[2].body.input).toContainEqual(expect.objectContaining({
        type: 'reasoning', encrypted_content: action === 'reason-encrypted' ? 'opaque' : null,
      }))
    },
  )

  const imageAccess: OpencodeGoImageAccess = {
    resolveImageAccess: () => undefined,
    resolveAttachments: () => ({
      async readImage(ref: ImageAttachmentRef) {
        return { ref, data: Buffer.alloc(ref.bytes, 1) }
      },
    }) as never,
  }
  const pictures = (sizes: number[]) => sizes.map((bytes, i) => ({
    type: 'image' as const, attachment: {
      attachmentId: AttachmentId('sha256:' + (bytes + i).toString(16).padStart(64, '0')),
      width: 1280, height: 1280, bytes, mediaType: 'image/jpeg' as const,
    },
  }))

  it('keeps the image prefix stable through a tool result, reconnect and another turn (#167)', async () => {
    const g = await gateway('chat-completions', {}, imageAccess)
    const model = 'deepseek-v4.1-flash'
    const first = createUserMessage({ content: pictures(Array(26).fill(927607)), source: { kind: 'plugin', plugin: 'test' } })
    const messages: GenerateOptions['messages'][number][] = [first]
    g.actions.push('tool')
    const call = await g.answer({ model, tools, messages })
    messages.push(call, createToolResultMessage({ callId: ToolCallId('call_probe'), isError: false,
      content: pictures([170437, 488706, 474617, 452547]) }))
    await g.answer({ model, tools, messages })
    g.adapter.closeSession('session-a')
    const response = await g.answer({ model, tools, messages })
    await g.answer({ model, tools, messages: [...messages, response, user('next')] })
    expect(g.history.map(row => row.method)).toEqual(['ws', 'ws', 'ws', 'ws'])
    expect(g.history.map(row => row.body.previous_response_id)).toEqual([undefined, 'resp_1', undefined, 'resp_3'])
    expect(g.history.map(row => JSON.stringify(row.body).split('data:image/').length - 1)).toEqual([16, 4, 20, 0])
    expect(g.history[2].bytes).toBeLessThan(22 * 1024 * 1024)
    expect(g.history[3].bytes).toBeLessThan(1024)
    expect(first.content.filter(b => b.type === 'image' && !b.offloaded)).toHaveLength(26)
  })

  it('rebuilds a smaller WS request after a classified first-frame image rejection', async () => {
    const g = await gateway('chat-completions', {}, imageAccess)
    g.actions.push('media-limit')
    const messages = [createUserMessage({ content: pictures([3, 4, 5]), source: { kind: 'plugin', plugin: 'test' } })]
    await g.answer({ messages })
    expect(g.history.map(row => row.method)).toEqual(['ws', 'ws'])
    expect(g.history.map(row => JSON.stringify(row.body).split('data:image/').length - 1)).toEqual([3, 1])
    expect(JSON.parse(g.timings[0])).toMatchObject({
      imageRecoveries: 1, wsFrameBytes: g.history[1].bytes, wsSentBytes: g.history[0].bytes + g.history[1].bytes,
    })
  })

  it('counts only the sent delta when the full WS retry exceeds the message limit', async () => {
    const limit = 17_200
    const g = await gateway('chat-completions', { maxMessageBytes: limit }, imageAccess)
    const first = await g.answer()
    g.actions.push('media-limit')
    const messages = [...g.input.messages, first,
      createUserMessage({ content: pictures([3, 4, 5]), source: { kind: 'plugin', plugin: 'test' } })]
    await g.answer({ messages })
    expect(g.history.map(h => h.method)).toEqual(['ws', 'ws', '/inference/go/openai/v1/chat/completions'])
    expect(g.history[1].body.previous_response_id).toBe('resp_1')
    const timing = JSON.parse(g.timings[1])
    expect(timing.wsFrameBytes).toBeGreaterThan(limit)
    expect(timing).toMatchObject({ transport: 'websocket→http', imageRecoveries: 1,
      wsSentBytes: g.history[1].bytes, httpBytes: g.history[2].bytes })
  })

  it('reprojects the full history with the HTTP budget on 1009, without reading attachments twice', async () => {
    const read = vi.fn(async (ref: ImageAttachmentRef) => ({ ref, data: Buffer.alloc(ref.bytes, 1) }))
    const g = await gateway('chat-completions', {}, { ...imageAccess, resolveAttachments: () => ({ readImage: read }) as never })
    const picture = pictures([3 * 1024 * 1024])[0]
    const messages = [createUserMessage({ content: Array(7).fill(picture), source: { kind: 'plugin', plugin: 'test' } })]
    g.actions.push('too-large')
    await g.answer({ messages })
    expect(read).toHaveBeenCalledTimes(1)
    expect(g.history.map(h => h.method)).toEqual(['ws', '/inference/go/openai/v1/chat/completions'])
    expect(g.history.map(row => JSON.stringify(row.body).split('data:image/').length - 1)).toEqual([3, 7])
    expect(g.history[1].bytes).toBeGreaterThan(28 * 1024 * 1024)
  })

  it('keeps 413 recovery on sticky fallback HTTP and isolates the learned cap from a fresh WS session', async () => {
    const g = await gateway('chat-completions', {}, imageAccess)
    const messages = [createUserMessage({ content: pictures([3, 3, 3, 3]), source: { kind: 'plugin', plugin: 'test' } })]
    g.actions.push('unsupported_transport', 'http-413')
    await g.answer({ messages })
    // Session stays on sticky HTTP with its learned HTTP cap instead of bouncing back to WS.
    await g.answer({ messages })
    // A separate session on WS keeps its own isolated 4-image WS cap.
    await g.answer({ messages, sessionId: 'session-b' as never })
    g.config.transport = 'http'
    await g.answer({ messages })
    const http = '/inference/go/openai/v1/chat/completions'
    expect(g.history.map(row => row.method)).toEqual(['ws', http, http, http, 'ws', http])
    expect(g.history.map(row => JSON.stringify(row.body).split('data:image/').length - 1)).toEqual([4, 4, 1, 1, 4, 1])
    expect(JSON.parse(g.timings[1]!)).toMatchObject({ transport: 'http', wsSticky: true, wsFallback: 'unsupported_transport' })
  })

  it('applies learned WS counts only to WS even when the configured transport stays WebSocket', async () => {
    const g = await gateway('chat-completions', {}, imageAccess)
    const messages = [createUserMessage({ content: pictures([3, 4, 5]), source: { kind: 'plugin', plugin: 'test' } })]
    g.actions.push('media-limit', 'normal', 'unsupported_transport')
    await g.answer({ messages })
    await g.answer({ messages })
    await g.answer({ messages, sessionId: undefined })
    expect(g.history.map(row => row.method === 'ws')).toEqual([true, true, true, false, false])
    expect(g.history.map(row => JSON.stringify(row.body).split('data:image/').length - 1)).toEqual([3, 1, 1, 3, 3])
  })

  it.each(['billed-media-limit', 'media-output', 'wrapped-usage'] as const)('never replays a WS rejection with %s', async action => {
    const g = await gateway('chat-completions', {}, imageAccess)
    g.actions.push(action)
    const messages = [createUserMessage({ content: pictures([3, 4, 5]), source: { kind: 'plugin', plugin: 'test' } })]
    expect((await g.run({ messages })).at(-1)).toMatchObject({ reason: { failure: { code: 'AMBIGUOUS_DELIVERY' } } })
    expect(g.history).toHaveLength(1)
  })

  it('limits the UTF-8 bytes of the final message, allowing small deltas until reconnect', async () => {
    const limit = 17_200
    const g = await gateway('chat-completions', { maxMessageBytes: limit })
    const first = await g.answer()
    const messages = [...g.input.messages, first, user('图'.repeat(200))]
    await g.answer({ messages })
    g.adapter.closeSession('session-a')
    await g.answer({ messages })
    expect(g.history.map(h => h.method)).toEqual(['ws', 'ws', '/inference/go/openai/v1/chat/completions'])
    expect(g.history[1].body.previous_response_id).toBe('resp_1')
    expect(g.history[2].body.messages).toHaveLength(3)
    const [initial, delta, fallback] = g.timings.map(line => JSON.parse(line))
    expect(initial).toMatchObject({ wsIncremental: false, wsSentBytes: g.history[0].bytes })
    expect(delta).toMatchObject({ wsIncremental: true, wsSentBytes: g.history[1].bytes })
    expect(fallback).toMatchObject({ transport: 'websocket→http', wsIncremental: false, wsSentBytes: 0,
      httpBytes: g.history[2].bytes, outcome: 'stop' })
    expect(fallback.ms.wsSend).toBeUndefined()
    expect(fallback.wsFrameBytes).toBeGreaterThan(limit)
    expect(fallback.wsFrameBytes - 2 * 200).toBeLessThan(limit)
  })

  it('skips an oversized delta on a reused connection and sends the entire conversation over HTTP once', async () => {
    const g = await gateway('chat-completions', { maxMessageBytes: 17_200 })
    const first = await g.answer()
    const text = '大'.repeat(6_000)
    await g.answer({ messages: [...g.input.messages, first, user(text)] })
    expect(g.history.map(h => h.method)).toEqual(['ws', '/inference/go/openai/v1/chat/completions'])
    expect(g.history[1].body.messages).toHaveLength(3)
    expect(g.history[1].body.messages[2].content).toBe(text)
    expect(JSON.parse(g.timings[1])).toMatchObject({
      wsIncremental: true, wsSentBytes: 0, reused: true, transport: 'websocket→http', httpBytes: g.history[1].bytes,
    })
  })

  it('retries once over HTTP after a 1009 rejection before any response', async () => {
    const g = await gateway()
    g.actions.push('too-large')
    await g.answer()
    expect(g.history.map(h => h.method)).toEqual(['ws', '/inference/go/openai/v1/chat/completions'])
    expect(JSON.parse(g.timings[0])).toMatchObject({ wsCloseCode: 1009, wsFallback: '1009', wsSentBytes: g.history[0].bytes,
      httpBytes: g.history[1].bytes, transport: 'websocket→http', outcome: 'stop' })
    expect(g.timings[0]).not.toContain('private close reason')
  })

  it.each(['late-1009', 'close-1011'] as const)('never replays an uncertain %s closure', async action => {
    const g = await gateway()
    g.actions.push(action)
    const chunks = await g.run()
    expect(chunks.at(-1)).toMatchObject({ reason: { kind: 'error', failure: { code: 'AMBIGUOUS_DELIVERY' } } })
    expect(g.history).toHaveLength(1)
    expect(JSON.parse(g.timings[0]).wsCloseCode).toBe(action === 'late-1009' ? 1009 : 1011)
    expect(JSON.stringify([chunks, g.timings])).not.toContain('private close reason')
  })

  it('maps Flash Off to Responses none and the native Chat switch on fallback', async () => {
    const g = await gateway()
    g.actions.push('unsupported_transport')
    await g.answer({ model: 'deepseek-v4.1-flash', reasoningEffort: ReasoningEffortId('off') })
    expect(g.history[0]).toMatchObject({ method: 'ws', body: { reasoning: { effort: 'none' } } })
    expect(g.history[1]?.body).toMatchObject({ thinking: { type: 'disabled' } })
    expect(g.history[1]?.body).not.toHaveProperty('reasoning_effort')
  })

  it.each([
    { model: 'longcat-2.5', nextEffort: undefined as string | undefined },
    { model: 'deepseek-v4.1-flash-fast', nextEffort: 'high' },
  ])('routes $model with effort off over HTTP chat-completions instead of WS /responses', async ({ model, nextEffort }) => {
    const g = await gateway()
    await g.answer({ model, reasoningEffort: ReasoningEffortId('off') })
    expect(g.handshakes).toHaveLength(0)
    expect(g.history).toHaveLength(1)
    expect(g.history[0]).toMatchObject({
      method: '/inference/go/openai/v1/chat/completions',
      body: { model, thinking: { type: 'disabled' } },
    })
    expect(g.history[0]?.body).not.toHaveProperty('reasoning_effort')
    expect(JSON.parse(g.timings[0]!)).toMatchObject({ transport: 'http', outcome: 'stop' })

    await g.answer({ model, ...(nextEffort ? { reasoningEffort: ReasoningEffortId(nextEffort) } : {}) })
    expect(g.handshakes).toHaveLength(1)
    expect(g.history[1]).toMatchObject({ method: 'ws', body: { model } })
    if (nextEffort) expect(g.history[1]?.body).toMatchObject({ reasoning: { effort: nextEffort } })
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

  it('adds an empty assistant text item to textless tool turns on full chat-completions replays', async () => {
    const g = await gateway('chat-completions')
    g.actions.push('tool', 'tool')
    const result = createToolResultMessage({ callId: ToolCallId('call_probe'), content: [{ type: 'text', text: 'done' }], isError: false })
    const messages: GenerateOptions['messages'] = [...g.input.messages]
    const first = await g.answer({ messages, tools })
    messages.push(first, result)
    const second = await g.answer({ messages, tools })
    messages.push(second, result)
    expect(g.history[1]?.body).toMatchObject({
      previous_response_id: 'resp_1', input: [{ type: 'function_call_output', call_id: 'call_probe' }],
    })
    g.adapter.closeSession('session-a')
    await g.answer({ messages, tools })
    expect(g.history.map(row => row.body.previous_response_id)).toEqual([undefined, 'resp_1', undefined])
    expect(g.history[2]?.body.input).toMatchObject([
      { type: 'message', role: 'user' },
      { type: 'function_call', call_id: 'call_probe' },
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '' }] },
      { type: 'function_call_output', call_id: 'call_probe' },
      { type: 'function_call', call_id: 'call_probe' },
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '' }] },
      { type: 'function_call_output', call_id: 'call_probe' },
    ])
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

  it.each(['handshake', 'first_frame_timeout'] as const)('sticks to HTTP for the active session after %s until cleared', async action => {
    const g = await gateway()
    const messages = action === 'handshake' ? g.input.messages : [...g.input.messages, await g.answer(), user('next')]
    g.actions.push(action)
    await g.answer({ messages })
    const last = g.history.at(-1)!
    expect(last.method).toMatch(/chat\/completions$/)
    expect(last.body.messages).toHaveLength(messages.length)
    expect(g.history).toHaveLength(action === 'handshake' ? 1 : 3)
    const handshakesBefore = g.handshakes.length
    await g.answer()
    expect(g.history.at(-1)?.method).toMatch(/chat\/completions$/)
    expect(g.handshakes).toHaveLength(handshakesBefore)
    expect(JSON.parse(g.timings.at(-1)!)).toMatchObject({ transport: 'http', wsSticky: true, wsFallback: action })
    g.adapter.clearSessionFallback('session-a')
    await g.answer()
    expect(g.history.at(-1)?.method).toBe('ws')
    expect(g.handshakes).toHaveLength(handshakesBefore + 1)
  })

  it('self-heals incremental previous_response_not_found with one full WS replay and resumes incremental sends', async () => {
    const g = await gateway()
    const first = await g.answer()
    const messages = [...g.input.messages, first, user('next')]
    g.actions.push('previous_response_not_found')
    const second = await g.answer({ messages })
    expect(g.history.map(row => row.method)).toEqual(['ws', 'ws', 'ws'])
    expect(g.history[1]?.body.previous_response_id).toBe('resp_1')
    expect(g.history[2]?.body.previous_response_id).toBeUndefined()
    expect(g.history[2]?.body.input).toHaveLength(3)
    expect(g.handshakes).toHaveLength(2)
    expect(JSON.parse(g.timings[1]!)).toMatchObject({
      transport: 'websocket', wsFullRetry: true, wsFallback: 'previous_response_not_found', outcome: 'stop',
    })
    await g.answer({ messages: [...messages, second, user('third')] })
    expect(g.history[3]).toMatchObject({ method: 'ws', body: { previous_response_id: 'resp_3', input: [{ role: 'user' }] } })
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

  it('surfaces CONTENT_REFUSED without HTTP fallback when a WebSocket first frame is rejected for content_policy_violation', async () => {
    const g = await gateway()
    g.actions.push('content_policy_violation')
    const chunks = await g.run()
    expect(chunks.at(-1)).toMatchObject({ reason: { kind: 'error', failure: { code: 'CONTENT_REFUSED' } } })
    expect(g.history).toHaveLength(1)
    expect(g.history[0]?.method).toBe('ws')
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

  it('recovers a lost Responses checkpoint via full WS replay, falling back to sticky HTTP if full WS also fails', async () => {
    const g = await gateway('responses')
    const first = await g.answer()
    const messages = [...g.input.messages, first, user('next')]
    g.actions.push('previous_response_not_found')
    await g.answer({ messages })
    expect(g.history.map(x => x.method)).toEqual(['ws', 'ws', 'ws'])
    expect(g.history[2]!.body.input).toHaveLength(3)
    expect(g.history[2]!.body.previous_response_id).toBeUndefined()

    g.actions.push('previous_response_not_found', 'handshake')
    await g.answer({ messages: [...messages, await g.answer({ messages }), user('third')] })
    expect(g.history.at(-1)?.method).toBe('/inference/go/openai/v1/responses')
    expect(g.history.at(-1)?.body.previous_response_id).toBeUndefined()
  })

  it('recovers an unclassified incremental rejection via full WS replay without switching protocol', async () => {
    const g = await gateway()
    const first = await g.answer()
    g.actions.push('other')
    await g.answer({ messages: [...g.input.messages, first, user('next')] })
    expect(g.history.map(x => x.method)).toEqual(['ws', 'ws', 'ws'])
    expect(g.history[1]!.body.previous_response_id).toBe('resp_1')
    expect(g.history[2]!.body.previous_response_id).toBeUndefined()
    expect(g.history[2]!.body.input).toHaveLength(3)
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

  it('keeps B active and warm when A is removed and apiKeyEnv shifts to B', async () => {
    const g = await gateway('responses')
    await g.answer()
    expect(g.history[0]?.auth).toBe('Bearer A-fixture')

    let releaseB!: () => void
    g.actions.push(() => new Promise<void>(resolve => { releaseB = resolve }))
    const sessionB = { sessionId: 'session-b' as never }
    const turnB = g.answer(sessionB)
    await vi.waitFor(() => expect(g.history).toHaveLength(2))
    expect(g.history[1]?.auth).toBe('Bearer B-fixture')
    expect(g.sockets.clients.size).toBe(2)

    g.config.apiKeyEnv = 'B'
    g.config.accounts = [g.config.accounts[1]!]
    g.adapter.syncConnections(g.config)

    await vi.waitFor(() => expect(g.sockets.clients.size).toBe(1))
    releaseB()
    const replyB = await turnB

    await g.answer({ ...sessionB, messages: [...g.input.messages, replyB, user('next on B')] })
    expect(g.handshakes).toHaveLength(2)
    expect(g.history[2]).toMatchObject({
      auth: 'Bearer B-fixture',
      body: { previous_response_id: 'resp_2', input: [{ role: 'user' }] },
    })
  })

  it('gracefully drains A when disabled and apiKeyEnv shifts to B without disrupting B', async () => {
    const g = await gateway('responses')
    let releaseA!: () => void
    let releaseB!: () => void
    g.actions.push(
      () => new Promise<void>(resolve => { releaseA = resolve }),
      () => new Promise<void>(resolve => { releaseB = resolve }),
    )

    const turnA = g.answer()
    await vi.waitFor(() => expect(g.history).toHaveLength(1))
    expect(g.history[0]?.auth).toBe('Bearer A-fixture')

    const sessionB = { sessionId: 'session-b' as never }
    const turnB = g.answer(sessionB)
    await vi.waitFor(() => expect(g.history).toHaveLength(2))
    expect(g.history[1]?.auth).toBe('Bearer B-fixture')
    expect(g.sockets.clients.size).toBe(2)

    g.config.apiKeyEnv = 'B'
    g.config.accounts = [{ ...g.config.accounts[0]!, enabled: false }, g.config.accounts[1]!]
    g.adapter.syncConnections(g.config)
    expect(g.sockets.clients.size).toBe(2)

    releaseB()
    releaseA()
    const [replyA, replyB] = await Promise.all([turnA, turnB])
    expect(replyA.content).toBeTruthy()

    await vi.waitFor(() => expect(g.sockets.clients.size).toBe(1))
    await g.answer({ ...sessionB, messages: [...g.input.messages, replyB, user('next on B')] })
    expect(g.handshakes).toHaveLength(2)
    expect(g.history[2]).toMatchObject({
      auth: 'Bearer B-fixture',
      body: { previous_response_id: 'resp_2', input: [{ role: 'user' }] },
    })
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

  it.each(['http', 'fallback'] as const)(
    'retains reasoning encrypted_content and itemId across compatible-responses WS -> %s transition', async mode => {
      const g = await gateway('compatible-responses')
      g.actions.push('reason-cipher')
      const first = await g.answer()
      const messages = [...g.input.messages, first, user('next')]
      if (mode === 'http') g.config.transport = 'http'
      else g.actions.push('unsupported_transport')
      await g.answer({ messages })
      const httpReq = g.history.find(row => row.method === '/inference/go/openai/v1/responses')
      expect(httpReq).toBeDefined()
      expect(httpReq!.body.input).toContainEqual({
        type: 'reasoning', id: 'rs_1',
        summary: [{ type: 'summary_text', text: 'thought' }],
        encrypted_content: 'CIPHER_1',
      })
      expect(httpReq!.body.input).toContainEqual(expect.objectContaining({
        type: 'message', id: 'msg_1', role: 'assistant',
      }))
    },
  )

  it('retains reasoning encrypted_content and itemId across compatible-responses HTTP -> WS transition', async () => {
    const g = await gateway('compatible-responses')
    g.config.transport = 'http'
    g.actions.push('http-reason-cipher')
    const first = await g.answer()
    expect(first.source.replayState.blocks[0].native['openai-compatible']).toMatchObject({
      itemId: 'rs_1', reasoningEncryptedContent: 'CIPHER_1',
    })
    g.config.transport = 'websocket'
    await g.answer({ messages: [...g.input.messages, first, user('next')] })
    expect(g.history.map(row => row.method)).toEqual(['/inference/go/openai/v1/responses', 'ws'])
    expect(g.history[1]!.body.input).toContainEqual({
      type: 'reasoning', id: 'rs_1',
      summary: [{ type: 'summary_text', text: 'thought' }],
      encrypted_content: 'CIPHER_1',
    })
    expect(g.history[1]!.body.input).toContainEqual(expect.objectContaining({
      type: 'message', id: 'msg_1', role: 'assistant',
    }))
  })

  it('preserves WS -> WS incremental continuation on a compatible-responses model', async () => {
    const g = await gateway('compatible-responses')
    g.actions.push('reason-cipher')
    const first = await g.answer()
    const messages = [...g.input.messages, first, user('next')]
    await g.answer({ messages })
    expect(g.history.map(row => row.method)).toEqual(['ws', 'ws'])
    expect(g.history[1]!.body).toMatchObject({
      previous_response_id: 'resp_1',
      input: [{ role: 'user' }],
    })
    g.adapter.closeSession('session-a')
    await g.answer({ messages })
    expect(g.history[2]!.body.input).toContainEqual({
      type: 'reasoning', id: 'rs_1',
      summary: [{ type: 'summary_text', text: 'thought' }],
      encrypted_content: 'CIPHER_1',
    })
    expect(g.history[2]!.body.input).toContainEqual(expect.objectContaining({
      type: 'message', id: 'msg_1', role: 'assistant',
    }))
  })

  it('clamps near-full context output budget to 16 on chat-completions over WebSocket Responses', async () => {
    const g = await gateway('chat-completions', {}, undefined, { context: 4096, output: 131072 })
    await g.answer({ messages: [user('hello')] })
    expect(g.history).toHaveLength(1)
    expect(g.history[0]?.method).toBe('ws')
    expect(g.history[0]?.body).toMatchObject({ max_output_tokens: 16 })
  })

  it('routes explicit tiny maxTokens on chat-completions over HTTP instead of WebSocket Responses', async () => {
    const g = await gateway('chat-completions')
    await g.answer({ maxTokens: 8 })
    expect(g.history).toHaveLength(1)
    expect(g.history[0]?.method).toBe('/inference/go/openai/v1/chat/completions')
    expect(g.history[0]?.body).toMatchObject({ max_tokens: 8 })
    expect(g.history[0]?.body).not.toHaveProperty('max_output_tokens')
  })

  it('routes non-empty stop on chat-completions over HTTP with stop forwarded and does not open WS', async () => {
    const g = await gateway('chat-completions')
    await g.answer({ model: 'deepseek-v4.1-flash', stop: ['END'] })
    expect(g.handshakes).toHaveLength(0)
    expect(g.history).toHaveLength(1)
    expect(g.history[0]?.method).toBe('/inference/go/openai/v1/chat/completions')
    expect(g.history[0]?.body).toMatchObject({ model: 'deepseek-v4.1-flash', stop: ['END'] })
    expect(JSON.parse(g.timings[0]!)).toMatchObject({ transport: 'http', outcome: 'stop' })

    await g.answer({ model: 'deepseek-v4.1-flash', stop: [] })
    await g.answer({ model: 'deepseek-v4.1-flash' })
    expect(g.handshakes).toHaveLength(1)
    expect(g.history.slice(1).map(row => row.method)).toEqual(['ws', 'ws'])
  })

  it('keeps native responses models on WebSocket even when stop is provided', async () => {
    const g = await gateway('responses')
    await g.answer({ stop: ['END'] })
    expect(g.handshakes).toHaveLength(1)
    expect(g.history).toHaveLength(1)
    expect(g.history[0]?.method).toBe('ws')
  })

  it.each(['created-then-503', 'created-then-failed-503', 'created-then-string-error'] as const)(
    'surfaces real SERVER 503 error instead of AMBIGUOUS_DELIVERY after %s', async action => {
      const g = await gateway()
      g.actions.push(action)
      const chunks = await g.run()
      const finish = chunks.at(-1)
      expect(finish).toMatchObject({ reason: { kind: 'error', failure: { code: 'SERVER', status: 503 } } })
      expect(JSON.stringify(finish)).not.toContain('AMBIGUOUS_DELIVERY')
      expect(JSON.stringify(finish)).toContain('unavailable')
      expect(g.history).toHaveLength(1)
      const timing = JSON.parse(g.timings[0]!)
      expect(timing.wsFrames).toBeGreaterThanOrEqual(2)
      expect(timing.wsLastEvent).toMatch(/^(error|response\.failed)$/)
    },
  )

  it('appends a large-context hint on 503 without reclassifying as CONTEXT_WINDOW_EXCEEDED', async () => {
    const g = await gateway('chat-completions', {}, undefined, { context: 100_000, output: 16_384 })
    g.actions.push('created-then-503')
    const chunks = await g.run({ messages: [user('x'.repeat(240_000))] })
    const finish = chunks.at(-1)
    expect(finish).toMatchObject({
      reason: { kind: 'error', failure: { code: 'SERVER', status: 503, message: expect.stringContaining('/compact') } },
    })
  })

  it('classifies a model-only 400 after response.created using context budget', async () => {
    const g = await gateway('chat-completions', {}, undefined, { context: 16_000, output: 8_192 })
    g.actions.push('created-then-model-only-400')
    const chunks = await g.run({ messages: [user('x'.repeat(56_000))] })
    expect(chunks.at(-1)).toMatchObject({ reason: { kind: 'error', failure: { code: 'CONTEXT_WINDOW_EXCEEDED', status: 400 } } })
  })

  it.each(['created-then-first-frame-timeout', 'created-then-conn-limit', 'keepalive-then-unsupported'] as const)(
    'falls back to sticky HTTP after %s when no output was produced', async action => {
      const g = await gateway()
      g.actions.push(action)
      await g.answer()
      expect(g.history.map(row => row.method)).toEqual(['ws', '/inference/go/openai/v1/chat/completions'])
      await g.answer()
      expect(g.history.at(-1)?.method).toBe('/inference/go/openai/v1/chat/completions')
      expect(g.handshakes).toHaveLength(1)
    },
  )

  it.each([
    { action: 'partial-drop' as const, expectedCode: 1006 },
    { action: 'partial-close-1011' as const, expectedCode: 1011 },
  ])('reports STREAM_CLOSED with close code $expectedCode on mid-stream $action without replay or rotation', async ({ action, expectedCode }) => {
    const g = await gateway()
    g.actions.push(action)
    const chunks = await g.run()
    expect(chunks.some(chunk => chunk.type === 'text-delta')).toBe(true)
    expect(chunks.at(-1)).toMatchObject({
      reason: { kind: 'error', failure: { code: 'STREAM_CLOSED', message: expect.stringContaining(String(expectedCode)) } },
    })
    expect(g.history).toHaveLength(1)
    expect(JSON.parse(g.timings[0]!)).toMatchObject({ wsCloseCode: expectedCode, outcome: 'STREAM_CLOSED' })
  })

  it('preserves wsCloseCode 1006 on abrupt pre-output drop', async () => {
    const g = await gateway()
    g.actions.push('drop')
    const chunks = await g.run()
    expect(chunks.at(-1)).toMatchObject({
      reason: { kind: 'error', failure: { code: 'AMBIGUOUS_DELIVERY', message: expect.stringContaining('1006') } },
    })
    expect(JSON.parse(g.timings[0]!)).toMatchObject({ wsCloseCode: 1006 })
  })

  it('reports STREAM_CLOSED on mid-stream idle timeout after partial output', async () => {
    const g = await gateway()
    g.config.streamIdleTimeoutMs = 200
    g.actions.push('partial-hang')
    await expect(g.run()).rejects.toMatchObject({ code: 'STREAM_CLOSED' })
    expect(g.history).toHaveLength(1)
  })

  it('wraps retryable post-output SERVER error frame as STREAM_CLOSED while preserving CONTENT_REFUSED', async () => {
    const g = await gateway()
    g.actions.push('partial-server-500')
    const serverChunks = await g.run()
    expect(serverChunks.at(-1)).toMatchObject({
      reason: { kind: 'error', failure: { code: 'STREAM_CLOSED', message: expect.stringContaining('Upstream stream crashed') } },
    })
    g.actions.push('partial-content-refused')
    const refusedChunks = await g.run()
    expect(refusedChunks.at(-1)).toMatchObject({
      reason: { kind: 'error', failure: { code: 'CONTENT_REFUSED' } },
    })
  })

  it('surfaces post-output 401/QUOTA without rotating or wrapping as STREAM_CLOSED, and preserves retry_after on 429', async () => {
    const g = await gateway()
    g.actions.push('item-added-then-401')
    const chunks = await g.run()
    expect(chunks.at(-1)).toMatchObject({
      reason: { kind: 'error', failure: { code: 'INVALID_CREDENTIAL', status: 401, message: expect.stringContaining('Revoked mid-stream') } },
    })
    expect(g.history).toHaveLength(1)

    g.actions.push('partial-quota-402')
    const quotaChunks = await g.run()
    expect(quotaChunks.at(-1)).toMatchObject({
      reason: { kind: 'error', failure: { code: 'QUOTA', status: 402, message: expect.stringContaining('Credits exhausted mid-stream') } },
    })
    expect(g.history).toHaveLength(2)

    g.actions.push('partial-429-retry-after')
    const partialRateLimited = await g.run()
    expect(partialRateLimited.at(-1)).toMatchObject({
      reason: {
        kind: 'error',
        failure: {
          code: 'STREAM_CLOSED',
          providerRetryAfterMs: 12_000,
          message: expect.stringContaining('Slow down mid-stream'),
        },
      },
    })
    expect(g.history).toHaveLength(3)

    g.config.accounts = g.config.accounts.slice(0, 1)
    g.actions.push('created-then-429-retry-after')
    const rateLimited = await g.run()
    expect(rateLimited.at(-1)).toMatchObject({
      reason: { kind: 'error', failure: { code: 'RATE_LIMIT', status: 429, providerRetryAfterMs: 12_000 } },
    })
  })

  it('logs accurate STREAM_CLOSED / AMBIGUOUS_DELIVERY timing outcome on requestTimeoutMs', async () => {
    const g = await gateway()
    g.config.requestTimeoutMs = 200
    g.actions.push('hang')
    await expect(g.run()).rejects.toMatchObject({ code: 'AMBIGUOUS_DELIVERY' })
    expect(JSON.parse(g.timings[0]!)).toMatchObject({ outcome: 'AMBIGUOUS_DELIVERY' })

    g.actions.push('partial-hang')
    await expect(g.run()).rejects.toMatchObject({ code: 'STREAM_CLOSED' })
    expect(JSON.parse(g.timings[1]!)).toMatchObject({ outcome: 'STREAM_CLOSED' })
  })

  it('fuses to sticky HTTP after consecutive WS drops and recovers after idle expiry', async () => {
    const g = await gateway('chat-completions', { closeIdleAfter: 250 })
    g.actions.push('partial-drop', 'partial-drop')
    await g.run()
    await g.run()
    // Third turn automatically starts on sticky HTTP without opening a failing WS socket.
    await g.answer()
    expect(g.history.at(-1)?.method).toBe('/inference/go/openai/v1/chat/completions')
    expect(g.handshakes).toHaveLength(2)
    expect(JSON.parse(g.timings.at(-1)!)).toMatchObject({ transport: 'http', wsSticky: true, wsFallback: 'stream-failures' })
    // After idle window expires, WS resumes automatically.
    await new Promise(resolve => setTimeout(resolve, 300))
    await g.answer()
    expect(g.history.at(-1)?.method).toBe('ws')
    expect(g.handshakes).toHaveLength(3)
  })

  it('does not mark sticky HTTP when a concurrent call bypasses an active WS connection', async () => {
    const g = await gateway('chat-completions')
    let release!: () => void
    g.actions.push(() => new Promise<void>(resolve => { release = resolve }))
    const primary = g.answer()
    try {
      await vi.waitFor(() => expect(g.history).toHaveLength(1))
      await g.answer()
      expect(g.history[1]?.method).toBe('/inference/go/openai/v1/chat/completions')
      expect(JSON.parse(g.timings[0]!)).toMatchObject({ transport: 'http', wsFallback: 'concurrent' })
      expect(JSON.parse(g.timings[0]!).wsSticky).toBeUndefined()
    } finally {
      release?.()
    }
    await primary
    await g.answer()
    expect(g.history[2]?.method).toBe('ws')
    expect(g.handshakes).toHaveLength(1)
  })

  it('drains an in-flight WS turn cleanly when drainSession is called during account switch', async () => {
    const g = await gateway('responses')
    let release!: () => void
    g.actions.push(() => new Promise<void>(resolve => { release = resolve }))
    const inFlight = g.answer()
    await vi.waitFor(() => expect(g.history).toHaveLength(1))
    expect(g.sockets.clients.size).toBe(1)

    g.adapter.drainSession('session-a')
    expect(g.sockets.clients.size).toBe(1)

    release()
    const reply = await inFlight
    expect(reply.content).toBeTruthy()
    await vi.waitFor(() => expect(g.sockets.clients.size).toBe(0))
  })

  it('keeps an idle WS connection alive via heartbeats, tolerates silent-pong proxies, and evicts zombie sockets that stop ponging', async () => {
    const g = await gateway('responses', { heartbeatMs: 40 })
    const first = await g.answer()
    await new Promise(resolve => setTimeout(resolve, 180))
    // Node ws responds to PING with PONG automatically, so the socket stays warm and reused.
    await g.answer({ messages: [...g.input.messages, first, user('after heartbeat')] })
    expect(g.handshakes).toHaveLength(1)
    expect(g.history[1]?.body.previous_response_id).toBe('resp_1')

    // 1) A proxy/peer that never replies to PING must NOT be falsely evicted while idle.
    const noPongServer = createServer()
    noPongServer.listen(0, '127.0.0.1')
    await once(noPongServer, 'listening')
    const { port: noPongPort } = noPongServer.address() as { port: number }
    const noPongWss = new WebSocketServer({ server: noPongServer, autoPong: false })
    let noPongPings = 0
    noPongWss.on('connection', socket => {
      socket.on('ping', () => { noPongPings++ })
    })
    cleanup.push(async () => {
      for (const client of noPongWss.clients) client.terminate()
      noPongWss.close()
      noPongServer.closeAllConnections()
      await new Promise<void>(resolve => noPongServer.close(() => resolve()))
    })
    const transport = new ProxyTransport()
    cleanup.push(() => transport.dispose())
    const silentChannel = await connectSocket(
      { url: 'ws://127.0.0.1:' + noPongPort + '/responses', headers: {} },
      transport, undefined, new AbortController().signal,
      { heartbeatMs: 25, isActive: () => false },
    )
    let silentClosed = false
    const drainSilent = (async () => {
      try { for await (const _ of silentChannel.receive) { /* drain */ } }
      catch { silentClosed = true }
    })()
    await new Promise(resolve => setTimeout(resolve, 130))
    expect(noPongPings).toBeGreaterThanOrEqual(3)
    expect(silentClosed).toBe(false)
    silentChannel.close()
    await drainSilent

    // 2) A peer that replies to PING once and then goes zombie (half-open) IS evicted with 1006.
    const zombieServer = createServer()
    zombieServer.listen(0, '127.0.0.1')
    await once(zombieServer, 'listening')
    const { port } = zombieServer.address() as { port: number }
    const zombieWss = new WebSocketServer({ server: zombieServer, autoPong: false })
    zombieWss.on('connection', socket => {
      socket.once('ping', data => { socket.pong(data) })
      socket.on('message', () => {
        events(1).forEach(frame => socket.send(JSON.stringify(frame)))
      })
    })
    cleanup.push(async () => {
      for (const client of zombieWss.clients) client.terminate()
      zombieWss.close()
      zombieServer.closeAllConnections()
      await new Promise<void>(resolve => zombieServer.close(() => resolve()))
    })
    const channel = await connectSocket(
      { url: 'ws://127.0.0.1:' + port + '/responses', headers: {} },
      transport, undefined, new AbortController().signal,
      { heartbeatMs: 30, isActive: () => false },
    )
    const consume = (async () => {
      for await (const _ of channel.receive) { /* drain */ }
    })()
    await expect(consume).rejects.toMatchObject({ reason: { code: '1006' } })
  })

  it('records a finish-less stream exit as a single WS drop rather than double-counting to sticky HTTP', async () => {
    const g = await gateway('chat-completions')
    const inference = (g.adapter as unknown as {
      requestExecutor: { inference: { run: (...args: unknown[]) => AsyncIterable<unknown> } }
    }).requestExecutor.inference
    vi.spyOn(inference, 'run').mockImplementationOnce(async function* () {
      yield { type: 'text-start', id: '1' }
      yield { type: 'text-delta', id: '1', text: 'partial' }
    })
    const first = await g.run()
    expect(first.at(-1)).toMatchObject({ reason: { kind: 'error', failure: { code: 'STREAM_CLOSED' } } })
    // A single finish-less drop must count as 1 (not 2), so Turn 2 still uses WebSocket.
    await g.answer()
    expect(g.history.at(-1)?.method).toBe('ws')
    expect(JSON.parse(g.timings.at(-1)!).wsSticky).toBeUndefined()
  })
})

describe('selectTransport capability rules', () => {
  const modelOf = (overrides: Partial<DirectoryModel> = {}): DirectoryModel => {
    const api = overrides.api ?? 'chat-completions'
    return {
      id: 'test-model',
      name: 'Test Model',
      api,
      endpoint: {},
      baseURL: modelBaseURL(api, DEFAULT_BASE_URL),
      input: ['text'],
      contextWindow: 128_000,
      maxTokens: 8192,
      efforts: ['off', 'low', 'high'],
      ...overrides,
    }
  }

  it('selects HTTP when chat-completions requests require features unsupported on Responses WebSocket', () => {
    const cfg = configOf(DEFAULT_BASE_URL)
    const chatModel = modelOf({ api: 'chat-completions', reasoningToggle: true })
    expect(selectTransport(cfg, chatModel, { stableSession: true })).toBe('websocket')
    expect(selectTransport(cfg, chatModel, { stableSession: true, reservedMaxTokens: 15 })).toBe('http')
    expect(selectTransport(cfg, chatModel, { stableSession: true, reservedMaxTokens: 16 })).toBe('websocket')
    expect(selectTransport(cfg, chatModel, { stableSession: true, effort: 'off' })).toBe('http')
    expect(selectTransport(cfg, chatModel, { stableSession: true, effort: 'high' })).toBe('websocket')
    expect(selectTransport(cfg, chatModel, { stableSession: true, hasStop: true })).toBe('http')
    expect(selectTransport(cfg, chatModel, { stableSession: false })).toBe('http')

    const responsesModel = modelOf({ api: 'responses' })
    expect(selectTransport(cfg, responsesModel, { stableSession: true, hasStop: true, reservedMaxTokens: 8 })).toBe('websocket')
    expect(usesResponsesWire(chatModel, 'websocket')).toBe(true)
    expect(usesResponsesWire(chatModel, 'http')).toBe(false)
    expect(usesResponsesWire(responsesModel, 'http')).toBe(true)
  })
})
