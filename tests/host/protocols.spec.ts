import LlmRuntime, { createAssistantMessage, createUserMessage, createToolResultMessage, ReasoningEffortId, ToolCallId, type GenerateOptions, type StreamChunk, BlockAssembler, userAgent } from '@deepseek-ai/dsh-llm'
import { AssistantStreamAccumulator } from '@deepseek-ai/dsh-llm/assistant-stream'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AI, Message } from '@opencode/ai'
import { model as google } from '@opencode/ai/providers/google'
import { AttachmentId } from '@deepseek-ai/dsh-attachment'
import { OpencodeGoAdapter } from '../../src/host/llm/adapter.ts'
import { discoverSettingsModels } from '../../src/host/llm/catalog.ts'
import { modelBaseURL, readModelDirectory } from '../../src/host/llm/directory.ts'
import { configOf, drain, requestOf } from '../support/host.ts'
import { closeMockGateways, listingBody, mockGateway, textEvents, googleTextEvents } from '../support/gateway.ts'
import { modelsDocument, modelEntry, protocolEntry } from '../support/data.ts'

const parsed = (entry: Record<string, unknown>) => readModelDirectory(modelsDocument({ future: entry }), 'https://gateway.example/v1').models.get('future')!
const anthropicEvents = (id: string) => [
  { type: 'message_start', message: { id: 'msg_fixture', type: 'message', role: 'assistant', model: id,
    content: [], stop_reason: null, usage: { input_tokens: 3, output_tokens: 0 } } },
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hello' } },
  { type: 'content_block_stop', index: 0 },
  { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } },
  { type: 'message_stop' },
].map(event => JSON.stringify(event))

describe('reasoning declarations', () => {
  it.each([
    { supported: true }, { supported: false, toggle: true }, { supported: true, budget: { min: 1024 } },
    { supported: false, effort: ['low'] },
  ])('does not synthesize levels for %j', reasoning => {
    expect(parsed(modelEntry({ family: 'deepseek', capabilities: { reasoning } })).efforts).toEqual([])
  })
  it('preserves native IDs in gateway order even for new levels and mixed capabilities', () => {
    const reasoning = { supported: true, effort: ['none', 'future', null, 'low', '', 'future'], budget: {}, toggle: true }
    expect(parsed(modelEntry({ capabilities: { reasoning } })).efforts).toEqual(['none', 'future', 'low'])
  })
  it('exposes off for any chat-completions model with reasoning.toggle === true unless none is declared', () => {
    const flashFast = parsed(modelEntry({
      family: 'deepseek-flash-fast',
      capabilities: { reasoning: { supported: true, toggle: true, effort: ['low', 'high', 'max'] } },
    }))
    const longcat = parsed(modelEntry({
      family: 'longcat',
      capabilities: { reasoning: { supported: true, toggle: true } },
    }))
    expect(flashFast.efforts).toEqual(['off', 'low', 'high', 'max'])
    expect(longcat.efforts).toEqual(['off'])
  })
})

describe('reasoning through Harness and SDK', () => {
  afterEach(closeMockGateways)

  it.each([
    { id: 'deepseek-v4.1-flash-fast', family: 'deepseek-flash-fast', levels: ['low', 'high', 'max'] },
    { id: 'longcat-2.5', family: 'longcat', levels: [] as string[] },
  ])('sends thinking disabled for %s with effort off and session-title on chat-completions', async ({ id, family, levels }) => {
    const gateway = await mockGateway({ status: 200, body: modelsDocument({ [id]: modelEntry({
      family,
      capabilities: { reasoning: { supported: true, toggle: true, ...(levels.length ? { effort: levels } : {}) } },
    }) }) })
    const adapter = new OpencodeGoAdapter({ config: () => configOf(gateway.url), resolveApiKey: async () => 'key' })
    try {
      const info = await adapter.resolveModel('dsh-opencode-go', id)
      expect(info.reasoning?.efforts.map(level => level.id)).toEqual(['off', ...levels])

      gateway.pushCompletions({ events: textEvents })
      const offChunks = await drain(adapter.stream(requestOf({ model: id, reasoningEffort: ReasoningEffortId('off') })))
      expect(offChunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
      expect(gateway.paths.at(-1)).toBe('/chat/completions')
      expect(gateway.bodies.at(-1)).toMatchObject({ thinking: { type: 'disabled' } })
      expect(gateway.bodies.at(-1)).not.toHaveProperty('reasoning_effort')

      gateway.pushCompletions({ events: textEvents })
      const titleChunks = await drain(adapter.stream(requestOf({ model: id, purpose: 'session-title', maxTokens: 64 })))
      expect(titleChunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
      expect(gateway.paths.at(-1)).toBe('/chat/completions')
      expect(gateway.bodies.at(-1)).toMatchObject({ max_tokens: 64, thinking: { type: 'disabled' } })
      expect(gateway.bodies.at(-1)).not.toHaveProperty('reasoning_effort')

      if (levels.length) {
        gateway.pushCompletions({ events: textEvents })
        await drain(adapter.stream(requestOf({ model: id, reasoningEffort: ReasoningEffortId('high') })))
        expect(gateway.bodies.at(-1)).toHaveProperty('reasoning_effort', 'high')
        expect(gateway.bodies.at(-1)).not.toHaveProperty('thinking')
      } else {
        await expect(drain(adapter.stream(requestOf({ model: id, reasoningEffort: ReasoningEffortId('high') }))))
          .rejects.toMatchObject({ code: 'UNSUPPORTED_REASONING_EFFORT' })
      }
    } finally { await adapter.dispose() }
  })

  it.each(['claude-haiku-5-5', 'qwen4-max', 'minimax-m3'])('uses the native Messages switch for %s without leaking effort defaults', async model => {
    const levels = model === 'minimax-m3' ? [] : ['low', 'high', 'xhigh']
    const gateway = await mockGateway({ status: 200, body: modelsDocument({ [model]: modelEntry({
      api: protocolEntry('messages'), capabilities: { reasoning: { supported: true, toggle: true, effort: levels } },
    }) }) })
    const adapter = new OpencodeGoAdapter({ config: () => configOf(gateway.url), resolveApiKey: async () => 'key' })
    const info = await adapter.resolveModel('dsh-opencode-go', model)
    expect(info.reasoning?.efforts.map(level => level.id)).toEqual(['off', ...levels])
    for (const effort of ['off', ...levels, 'off', undefined]) {
      gateway.pushCompletions({ events: anthropicEvents(model), namedEvents: true })
      const chunks = await drain(adapter.stream(requestOf({ model, maxTokens: 12288,
        ...effort ? { reasoningEffort: ReasoningEffortId(effort) } : {} })))
      expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
      const body = gateway.bodies.at(-1)
      expect(body).toHaveProperty('max_tokens', 12288)
      if (effort === 'off') {
        expect(body?.thinking).toEqual({ type: 'disabled' })
        expect(body).not.toHaveProperty('output_config')
      } else if (effort) {
        expect(body).toMatchObject({ thinking: { type: 'adaptive' }, output_config: { effort } })
      } else {
        expect(body?.thinking).not.toEqual({ type: 'disabled' })
      }
    }
    gateway.pushCompletions({ events: anthropicEvents(model), namedEvents: true })
    await drain(adapter.stream(requestOf({ model, purpose: 'session-title', maxTokens: 64 })))
    expect(gateway.bodies.at(-1)).toMatchObject({ max_tokens: 64, thinking: { type: 'disabled' } })
  })

  it('keeps Anthropic thinking inside the host title budget', async () => {
    const model = 'anthropic-title'
    const gateway = await mockGateway({ status: 200, body: modelsDocument({ [model]: modelEntry({
      api: protocolEntry('messages'),
      capabilities: { reasoning: { supported: true, budget: { min: 1024, max: 8192 } } },
    }) }) })
    gateway.pushCompletions({ events: anthropicEvents(model), namedEvents: true })
    const adapter = new OpencodeGoAdapter({ config: () => configOf(gateway.url), resolveApiKey: async () => 'key' })
    const chunks = await drain(adapter.stream(requestOf({ model, purpose: 'session-title', maxTokens: 2500 })))
    expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
    expect(gateway.bodies[0]).toMatchObject({ max_tokens: 2500, thinking: { type: 'enabled', budget_tokens: 1024 } })
  })
  it('rejects a title cap below the Responses protocol minimum before generation', async () => {
    const model = 'responses-title'
    const gateway = await mockGateway({ status: 200, body: modelsDocument({ [model]: modelEntry({
      api: protocolEntry('responses'),
    }) }) })
    const adapter = new OpencodeGoAdapter({ config: () => configOf(gateway.url), resolveApiKey: async () => 'key' })
    await expect(drain(adapter.stream(requestOf({ model, purpose: 'session-title', maxTokens: 8 }))))
      .rejects.toMatchObject({ code: 'INVALID_REQUEST' })
    expect(gateway.bodies).toHaveLength(0)
  })

  it.each(['chat-completions', 'messages'])('serializes inherited effort with partial %s reasoning capabilities', async protocol => {
    const id = 'partial-reasoning'
    const gateway = await mockGateway({ status: 200, body: modelsDocument({ [id]: modelEntry({
      capabilities: { reasoning: { supported: true, effort: ['low', 'high'] } },
      api: protocolEntry(protocol, { capabilities: { reasoning: { toggle: true } } }),
    }) }) })
    const adapter = new OpencodeGoAdapter({ config: () => configOf(gateway.url), resolveApiKey: async () => 'key' })
    expect((await adapter.resolveModel('dsh-opencode-go', id)).reasoning?.efforts).toContainEqual({ id: 'high', name: 'high' })
    gateway.pushCompletions({ events: protocol === 'messages' ? anthropicEvents(id) : textEvents, namedEvents: protocol === 'messages' })
    expect((await drain(adapter.stream(requestOf({ model: id, reasoningEffort: ReasoningEffortId('high') })))).at(-1))
      .toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
    const body = gateway.bodies.at(-1)
    if (protocol === 'messages') {
      expect(body).toMatchObject({ thinking: { type: 'adaptive' }, output_config: { effort: 'high' } })
      expect(body).not.toHaveProperty('thinking.budget_tokens')
    } else expect(body).toHaveProperty('reasoning_effort', 'high')
  })
  it.each([false, true])('passes original effort IDs through DSH and the SDK, cached outage=%s', async outage => {
    const id = 'future-effort'
    const gateway = await mockGateway({ status: 200, body: modelsDocument({ [id]: modelEntry({
      family: 'kimi', capabilities: { reasoning: { supported: true, effort: ['none', 'future', 'max'], toggle: true, budget: {} },
        temperature: false },
    }) }) })
    const config = configOf(gateway.url)
    const adapter = new OpencodeGoAdapter({ config: () => config, resolveApiKey: async () => 'key' })
    const ctx = new Context(); await ctx.plugin(LlmRuntime); ctx.llm.registerAdapter(['dsh-opencode-go'], adapter)
    try {
      await adapter.catalogOf(config).snapshot(true)
      if (outage) { gateway.setModelListing(503, {}); await adapter.catalogOf(config).snapshot(true) }
      const info = await ctx.llm.resolveModelInfo('dsh-opencode-go', id)
      expect(info.reasoning?.efforts).toEqual(['none', 'future', 'max'].map(id => ({ id, name: id })))
      for (const effort of ['none', 'future', 'max']) {
        gateway.pushCompletions({ events: textEvents })
        await drain(ctx.llm.stream(requestOf({ model: id, temperature: 0.5, maxTokens: 2048, reasoningEffort: ReasoningEffortId(effort) })))
        const sent = gateway.bodies.at(-1)
        expect(sent).toMatchObject({ reasoning_effort: effort, max_tokens: 2048 })
        expect(sent).not.toHaveProperty('thinking')
        expect(sent).not.toHaveProperty('temperature')
      }
      for (const effort of ['off', 'high', 'budget:4096']) {
        const chunks = await drain(ctx.llm.stream(requestOf({ model: id, reasoningEffort: ReasoningEffortId(effort) })))
        expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'error', failure: { code: 'UNSUPPORTED_REASONING_EFFORT' } } })
      }
      expect(gateway.bodies).toHaveLength(3)
    } finally { await ctx.fiber.dispose() }
  })
  it.each([1500, 32768])('leaves a toggle and budget model unset by default at %i output tokens', async output => {
    const gateway = await mockGateway({ status: 200, body: modelsDocument({ budget: modelEntry({
      api: protocolEntry('messages'), limit: { context: 100000, output },
      capabilities: { reasoning: { supported: true, toggle: true, budget: { min: 1024, max: 20000 } } },
    }) }) })
    const adapter = new OpencodeGoAdapter({ config: () => configOf(gateway.url), resolveApiKey: async () => 'key' })
    const prepared = await adapter.prepareCall('dsh-opencode-go', 'budget')
    expect(prepared.model.reasoning?.efforts.map(level => level.id)).toEqual(['off'])
    gateway.pushCompletions({ events: anthropicEvents('budget'), namedEvents: true })
    await drain(prepared.stream(requestOf({ model: 'budget', maxTokens: 2048, stop: ['done'] })))
    expect(gateway.paths.at(-1)?.split('?')[0]).toBe('/messages')
    expect(gateway.bodies[0]).toMatchObject({ max_tokens: Math.min(output, 2048), stop_sequences: ['done'] })
    expect(gateway.bodies[0]).not.toHaveProperty('thinking')
    expect(gateway.bodies[0]).not.toHaveProperty('output_config')
  })
  it.each([false, true])('serializes adaptive thinking for any Anthropic effort model with cached outage=%s', async outage => {
    const id = 'future-anthropic'
    const gateway = await mockGateway({ status: 200, body: modelsDocument({ [id]: modelEntry({ api: protocolEntry('messages'),
      capabilities: { reasoning: { supported: true, toggle: true, effort: ['low', 'medium', 'high', 'xhigh', 'max'] }, temperature: false } }) }) })
    const config = configOf(gateway.url), adapter = new OpencodeGoAdapter({ config: () => config, resolveApiKey: async () => 'key' })
    await adapter.catalogOf(config).snapshot(true)
    if (outage) { gateway.setModelListing(503, {}); await adapter.catalogOf(config).snapshot(true) }
    for (const effort of [undefined, 'low', 'medium', 'high', 'xhigh', 'max']) {
      gateway.pushCompletions({ events: anthropicEvents(id), namedEvents: true })
      const chunks = await drain(adapter.stream(requestOf({ model: id, temperature: 0.5, ...effort === undefined ? {} : { reasoningEffort: ReasoningEffortId(effort) } })))
      expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
      const body = gateway.bodies.at(-1)
      if (effort === undefined) expect(body).not.toHaveProperty('thinking')
      else expect(body).toMatchObject({ thinking: { type: 'adaptive' } })
      expect(body).not.toHaveProperty('thinking.budget_tokens')
      expect(body).not.toHaveProperty('temperature')
      if (effort === undefined) expect(body).not.toHaveProperty('output_config')
      else expect(body).toMatchObject({ output_config: { effort } })
    }
  })
  it.each(['mimo-v2.6-flash', 'future-effort'])('keeps Default separate from declared none for %s and refuses unadvertised levels', async id => {
    const gateway = await mockGateway({ status: 200, body: modelsDocument({ [id]: modelEntry({ capabilities: { reasoning: { supported: true, effort: ['none', 'low', 'medium', 'high'] } } }) }) })
    const config = configOf(gateway.url), adapter = new OpencodeGoAdapter({ config: () => config, resolveApiKey: async () => 'key' })
    const shared = (await adapter.catalogOf(config).snapshot()).models.get(id)!
    const map = shared.efforts
    for (const effort of [undefined, 'none', 'low', 'medium', 'high', 'none', undefined]) {
      gateway.pushCompletions({ events: textEvents })
      expect((await drain(adapter.stream(requestOf({ model: id, ...effort === undefined ? {} : { reasoningEffort: ReasoningEffortId(effort) } })))).at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
      const body = gateway.bodies.at(-1)
      if (effort === undefined) expect(body).not.toHaveProperty('reasoning_effort')
      else expect(body).toHaveProperty('reasoning_effort', effort)
      expect(body).not.toHaveProperty('thinking'); expect(body).not.toHaveProperty('enable_thinking')
      expect(shared.efforts).toBe(map)
    }
    const count = gateway.bodies.length
    for (const level of ['minimal', 'xhigh', 'max']) await expect(drain(adapter.stream(requestOf({ model: id, reasoningEffort: ReasoningEffortId(level) })))).rejects.toMatchObject({ code: 'UNSUPPORTED_REASONING_EFFORT' })
    expect(gateway.bodies).toHaveLength(count)
  })
})

describe('declared Responses routing', () => {
  const tool = { name: 'probe', description: 'Probe', parameters: { type: 'object', properties: {} } }

  const user = (text: string) => createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'plugin', plugin: 'test' } })

  const request = (extra: Partial<GenerateOptions> = {}): GenerateOptions => ({
    provider: 'dsh-opencode-go', model: 'future-responses', messages: [user('hello')], sessionId: 'declared-session' as never, ...extra,
  })

  async function drain(stream: AsyncIterable<StreamChunk>) {
    const chunks: StreamChunk[] = []
    for await (const chunk of stream) chunks.push(chunk)
    return chunks
  }

  function responsesEvents(callingTool = false): string[] {
    const reasoning = { id: 'rs_probe', type: 'reasoning', summary: [{ type: 'summary_text', text: 'visible thought' }], encrypted_content: 'OPAQUE_REASONING' }
    const item = callingTool
      ? { id: 'fc_probe', type: 'function_call', call_id: 'call_probe', name: tool.name, arguments: '{}', status: 'completed' }
      : { id: 'msg_probe', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'hello', annotations: [] }] }
    return [
      { type: 'response.created', response: { id: 'resp_probe' } },
      { type: 'response.output_item.added', output_index: 0, item: { ...reasoning, summary: [], encrypted_content: null } },
      { type: 'response.reasoning_summary_text.delta', item_id: 'rs_probe', output_index: 0, summary_index: 0, delta: 'visible thought' },
      { type: 'response.output_item.done', output_index: 0, item: reasoning },
      { type: 'response.output_item.added', output_index: 1, item: callingTool ? { ...item, arguments: '' } : { ...item, content: [] } },
      callingTool ? { type: 'response.function_call_arguments.delta', item_id: 'fc_probe', output_index: 1, delta: '{}' }
        : { type: 'response.output_text.delta', item_id: 'msg_probe', output_index: 1, content_index: 0, delta: 'hello' },
      { type: 'response.output_item.done', output_index: 1, item },
      { type: 'response.completed', response: { id: 'resp_probe', status: 'completed', output: [reasoning, item],
        usage: { input_tokens: 10, output_tokens: 3, total_tokens: 13, input_tokens_details: { cached_tokens: 4 }, output_tokens_details: { reasoning_tokens: 2 } } } },
    ].map(event => JSON.stringify(event))
  }

  const chatToolEvents = [
    JSON.stringify({ choices: [{ delta: { role: 'assistant', reasoning_content: 'visible thought', tool_calls: [
      { index: 0, id: 'call_probe', type: 'function', function: { name: tool.name, arguments: '{}' } },
    ] }, index: 0, finish_reason: null }] }),
    JSON.stringify({ choices: [{ delta: {}, index: 0, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 3, completion_tokens: 1 } }),
    '[DONE]',
  ]

  afterEach(closeMockGateways)

  it.each([false, true])('uses declared Responses for text/tools=%s with replay and session affinity', async callingTool => {
    const gateway = await mockGateway({ status: 200, body: modelsDocument({ 'future-responses': modelEntry({ api: protocolEntry('responses') }) }) })
    const adapter = new OpencodeGoAdapter({ config: () => configOf(gateway.url), resolveApiKey: async () => 'fixture-key' })
    gateway.pushCompletions({ events: responsesEvents(callingTool) })
    const assembler = new BlockAssembler()
    for await (const chunk of adapter.stream(request({ tools: [tool], maxTokens: 1234, reasoningEffort: ReasoningEffortId('high') }))) assembler.push(chunk)
    expect(assembler.finish.kind).toBe(callingTool ? 'tool-calls' : 'stop')
    expect(gateway.paths.at(-1)).toBe('/responses')
    expect(gateway.bodies[0]).toMatchObject({ model: 'future-responses', max_output_tokens: 1234, reasoning: { effort: 'high' } })
    expect(gateway.bodies[0]).not.toHaveProperty('max_tokens')
    expect(gateway.headers.at(-1)?.['x-opencode-session']).toBe('declared-session')
    expect(gateway.headers.at(-1)?.authorization).toBe('Bearer fixture-key')
    expect(assembler.replayState).toBeDefined()
    const replay = JSON.parse(JSON.stringify(assembler.replayState))
    expect(JSON.stringify(replay)).toContain('OPAQUE_REASONING')
  })
  it.each(['openai', 'openai-compatible'])('leaves default effort unset on %s Responses even for GPT-5 aliases', async provider => {
    const model = 'gpt-5.6-luna'
    const gateway = await mockGateway({ status: 200, body: modelsDocument({ [model]: modelEntry({
      api: protocolEntry('responses', { sdk: { opencodeai: `@opencode/ai/providers/${provider}/responses` } }),
    }) }) })
    const adapter = new OpencodeGoAdapter({ config: () => configOf(gateway.url), resolveApiKey: async () => 'key' })
    try {
      for (const effort of [undefined, 'high']) {
        gateway.pushCompletions({ events: responsesEvents() })
        const result = await drain(adapter.stream(request({ model, ...effort ? { reasoningEffort: ReasoningEffortId(effort) } : {} })))
        expect(result.at(-1)).toMatchObject({ reason: { kind: 'stop' } })
        if (effort) expect(gateway.bodies.at(-1)).toHaveProperty('reasoning.effort', effort)
        else expect(gateway.bodies.at(-1)).not.toHaveProperty('reasoning')
      }
    } finally { await adapter.dispose() }
  })

  it.each([undefined, 'low', 'high', 'max'])('serializes declared Responses effort=%s with limits, usage and private replay', async effort => {
    const gateway = await mockGateway({ status: 200, body: modelsDocument({ 'future-responses': modelEntry({ api: protocolEntry('responses') }) }) })
    gateway.pushCompletions({ events: responsesEvents() })
    const adapter = new OpencodeGoAdapter({ config: () => configOf(gateway.url), resolveApiKey: async () => 'fixture-key' })
    expect((await adapter.resolveModel('dsh-opencode-go', 'future-responses')).reasoning?.efforts.map(effort => effort.id)).toEqual(['low', 'high', 'max'])
    const chunks = await drain(adapter.stream(request({ maxTokens: 1234, ...effort === undefined ? {} : { reasoningEffort: ReasoningEffortId(effort) } })))
    expect(gateway.paths).toEqual(['/models', '/responses'])
    expect(gateway.headers[1]).toMatchObject({ 'x-opencode-session': 'declared-session', 'user-agent': userAgent(), authorization: 'Bearer fixture-key' })
    expect(gateway.headers[1]?.session_id).toBeUndefined()
    const body = gateway.bodies[0] as Record<string, unknown>
    expect(body).toMatchObject({ model: 'future-responses', stream: true, store: false, max_output_tokens: 1234, prompt_cache_key: 'declared-session' })
    if (effort === undefined) expect(body.reasoning).toBeUndefined()
    else expect(body).toMatchObject({ reasoning: { effort, summary: 'auto' }, include: ['reasoning.encrypted_content'] })
    expect(body).not.toHaveProperty('max_tokens')
    expect(chunks).toContainEqual(expect.objectContaining({ type: 'text-delta', text: 'hello' }))
    expect(chunks.find(chunk => chunk.type === 'usage')).toMatchObject({ usage: { inputTokens: 6, cacheReadTokens: 4, outputTokens: 3, totalTokens: 13 } })
    expect(chunks.at(-1)).toMatchObject({ reason: { kind: 'stop' }, replayState: { response: { api: 'responses' } } })
  })
  it.each([undefined, '', '会话\r\n-a', '   '])('shares a safe Responses cache key across account retry, session=%j', async sessionId => {
    const gateway = await mockGateway({ status: 200, body: modelsDocument({ 'future-responses': modelEntry({ api: protocolEntry('responses') }) }) })
    gateway.pushCompletions({ status: 401, body: '{"error":{"message":"Invalid API key"}}' }); gateway.pushCompletions({ events: responsesEvents() })
    const adapter = new OpencodeGoAdapter({ config: () => configOf(gateway.url, { apiKeyEnv: 'A', accounts: [
      { id: 'a', name: 'A', apiKeyEnv: 'A' }, { id: 'b', name: 'B', apiKeyEnv: 'B' },
    ] }), resolveApiKey: async config => `${config.apiKeyEnv}-fixture` })
    const input = Object.freeze(request({ sessionId: sessionId as GenerateOptions['sessionId'] }))
    expect((await drain(adapter.stream(input))).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
    expect(gateway.paths).toEqual(['/models', '/responses', '/responses'])
    const attempts = gateway.headers.filter(header => header.authorization), identity = attempts[0]?.['x-opencode-session']
    expect(identity).toMatch(/^[\x21-\x7e]+$/)
    expect(attempts[1]?.['x-opencode-session']).toBe(identity)
    for (const body of gateway.bodies) expect(body).toHaveProperty('prompt_cache_key', identity)
    expect(input.sessionId).toBe(sessionId)
  })
  it.each(['responses', 'compatible-responses'])('lets the SDK bound %s cache affinity without shortening the session header', async protocol => {
    const model = 'long-session', sessionId = 'a'.repeat(96) as GenerateOptions['sessionId']
    const gateway = await mockGateway({ status: 200, body: modelsDocument({ [model]: modelEntry({ api: protocolEntry(protocol) }) }) })
    gateway.pushCompletions({ events: responsesEvents() })
    const adapter = new OpencodeGoAdapter({ config: () => configOf(gateway.url), resolveApiKey: async () => 'fixture-key' })
    try {
      const chunks = await drain(adapter.stream(request({ model, sessionId })))
      expect(chunks.at(-1)).toMatchObject({ reason: { kind: 'stop' }, replayState: { response: { api: protocol } } })
      expect(gateway.headers.at(-1)?.['x-opencode-session']).toBe(sessionId)
      expect(gateway.bodies.at(-1)).toHaveProperty('prompt_cache_key', 'a'.repeat(64))
    } finally { await adapter.dispose() }
  })

  it('normalizes durable image attachments for declared Responses models', async () => {
    const gateway = await mockGateway({ status: 200, body: modelsDocument({ 'future-responses': modelEntry({ api: protocolEntry('responses') }) }) })
    gateway.pushCompletions({ events: responsesEvents() })
    const attachment = { attachmentId: AttachmentId(`sha256:${'a'.repeat(64)}`), mediaType: 'image/png', bytes: 1, width: 1, height: 1 }
    const adapter = new OpencodeGoAdapter({ config: () => configOf(gateway.url), resolveApiKey: async () => 'fixture-key',
      imageAccess: { resolveImageAccess: () => undefined, resolveAttachments: () => ({ readImage: async () => ({ ref: attachment, data: Uint8Array.of(1) }) }) as never } })
    await drain(adapter.stream(request({ messages: [createUserMessage({ content: [{ type: 'image', attachment }], source: { kind: 'plugin', plugin: 'test' } })] })))
    expect(gateway.bodies[0]).toMatchObject({ input: [expect.objectContaining({ role: 'user', content: expect.arrayContaining([
      expect.objectContaining({ type: 'input_image', image_url: 'data:image/png;base64,AQ==' }),
    ]) })] })
  })

  it('captures prepared protocols while refreshing the next call from a changed directory', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody(['future-responses']) })
    const config = configOf(gateway.url), adapter = new OpencodeGoAdapter({ config: () => config, resolveApiKey: async () => 'fixture-key' })
    const prepared = await adapter.prepareCall('dsh-opencode-go', 'future-responses')
    const raw = (await adapter.catalogOf(config).snapshot()).models.get('future-responses')!
    gateway.setModelListing(200, modelsDocument({ 'future-responses': modelEntry({ api: protocolEntry('responses') }) }))
    await adapter.catalogOf(config).snapshot(true)
    gateway.pushCompletions({ events: textEvents }); await drain(prepared.stream(request()))
    expect(gateway.paths.at(-1)).toBe('/chat/completions')
    gateway.pushCompletions({ events: responsesEvents() }); await drain(adapter.stream(request()))
    expect(gateway.paths.at(-1)).toBe('/responses')
    expect(raw.api).toBe('chat-completions')
  })
  it('surfaces an unsupported-protocol rejection without trying another protocol or account', async () => {
    const gateway = await mockGateway({ status: 200, body: modelsDocument({ 'future-responses': modelEntry({ api: protocolEntry('responses') }) }) })
    gateway.pushCompletions({ status: 400, body: '{"error":{"message":"unsupported protocol"}}' })
    const adapter = new OpencodeGoAdapter({ config: () => configOf(gateway.url, { apiKeyEnv: 'A', accounts: [
      { id: 'a', name: 'A', apiKeyEnv: 'A' }, { id: 'b', name: 'B', apiKeyEnv: 'B' },
    ] }), resolveApiKey: async () => 'fixture-key' })
    expect((await drain(adapter.stream(request()))).at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'error' } })
    expect(gateway.bodies).toHaveLength(1)
    expect(gateway.paths.at(-1)).toBe('/responses')
  })

  it.each(['chat-completions', 'responses', 'messages', 'generate-content'])(
    'round-trips images, reasoning and tool results over native %s', async protocol => {
      const model = 'mixed'
      const gateway = await mockGateway({ status: 200, body: modelsDocument({
        [model]: modelEntry({ family: 'deepseek', api: protocolEntry(protocol) }),
      }) })
      const attachment = { attachmentId: AttachmentId('sha256:' + 'a'.repeat(64)), mediaType: 'image/png', bytes: 1, width: 1, height: 1 }
      const adapter = new OpencodeGoAdapter({
        config: () => configOf(gateway.url, { transport: 'websocket' }), resolveApiKey: async () => 'fixture-key',
        imageAccess: { resolveImageAccess: () => undefined, resolveAttachments: () => ({ readImage: async () => ({ ref: attachment, data: Uint8Array.of(1) }) }) as never },
      })
      const callId = ToolCallId('call_probe')
      const namedEvents = protocol === 'messages'
      const anthroTool = [
        anthropicEvents(model).map(row => JSON.parse(row))[0],
        { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'visible thought' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'test-signature' } },
        { type: 'content_block_stop', index: 0 },
        { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: callId, name: tool.name, input: {} } },
        { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{}' } },
        { type: 'content_block_stop', index: 1 },
        { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 1 } },
        { type: 'message_stop' },
      ].map(event => JSON.stringify(event))
      const geminiTool = [JSON.stringify({
        candidates: [{ content: { role: 'model', parts: [{ text: 'visible thought', thought: true }, {
          functionCall: { id: callId, name: tool.name, args: {} }, thoughtSignature: 'test-signature',
        }] }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 2, totalTokenCount: 5 },
      })]
      gateway.pushCompletions({ namedEvents, events: protocol === 'responses' ? responsesEvents(true) : namedEvents
        ? anthroTool : protocol === 'generate-content' ? geminiTool : chatToolEvents })
      gateway.pushCompletions({ namedEvents, events: protocol === 'responses' ? responsesEvents() : namedEvents
        ? anthropicEvents(model) : protocol === 'generate-content' ? googleTextEvents : textEvents })
      try {
        const options = request({ model, tools: [tool], messages: [createUserMessage({
          content: [{ type: 'text', text: 'inspect' }, { type: 'image', attachment }], source: { kind: 'plugin', plugin: 'test' },
        })] })
        const first = await drain(adapter.stream(options))
        expect(first.at(-1)).toMatchObject({ reason: { kind: 'tool-calls' }, replayState: { response: { kind: 'opencode-ai' } } })
        expect(first).toContainEqual(expect.objectContaining({ type: 'reasoning-delta', text: 'visible thought' }))
        expect(first).toContainEqual(expect.objectContaining({ type: 'tool-call-delta', id: callId }))
        const assembler = new BlockAssembler()
        for (const chunk of first) assembler.push(chunk)
        const previous = JSON.parse(JSON.stringify(assembler.message({ provider: options.provider, model, replayState: assembler.replayState })))
        const result = createToolResultMessage({ callId, content: [{ type: 'text', text: 'probe output' }], isError: false })
        const second = await drain(adapter.stream({ ...options, messages: [...options.messages, previous, result] }))
        expect(second.at(-1)).toMatchObject({ reason: { kind: 'stop' } })
        expect(second).toContainEqual(expect.objectContaining({ type: 'text-delta', text: 'hello' }))
        expect(second).toContainEqual(expect.objectContaining({ type: 'usage' }))
        expect(gateway.bodies).toHaveLength(2)
        const replay = JSON.stringify(gateway.bodies[1])
        expect(replay).toContain('AQ==')
        expect(replay).toContain('probe output')
        expect(replay).toContain(protocol === 'responses' ? 'OPAQUE_REASONING'
          : protocol === 'chat-completions' ? 'visible thought' : 'test-signature')
      } finally { await adapter.dispose() }
    },
  )

  it.each(['responses', 'compatible-responses'])('clamps near-full context output budget to the 16-token Responses minimum on %s', async protocol => {
    const model = 'near-full-responses'
    const gateway = await mockGateway({ status: 200, body: modelsDocument({ [model]: modelEntry({
      api: protocolEntry(protocol), limit: { context: 4096, output: 131072 },
    }) }) })
    const adapter = new OpencodeGoAdapter({ config: () => configOf(gateway.url), resolveApiKey: async () => 'fixture-key' })
    try {
      gateway.pushCompletions({ events: responsesEvents() })
      const ok = await drain(adapter.stream(request({ model })))
      expect(ok.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
      expect(gateway.bodies[0]).toMatchObject({ max_output_tokens: 16 })

      gateway.pushCompletions({ status: 400, body: JSON.stringify({
        error: { code: 'context_length_exceeded', message: 'Your input exceeds the context window of this model.' },
      }) })
      const overflow = await drain(adapter.stream(request({ model })))
      expect(gateway.bodies[1]).toMatchObject({ max_output_tokens: 16 })
      expect(overflow.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'error', failure: { code: 'CONTEXT_WINDOW_EXCEEDED' } } })
    } finally { await adapter.dispose() }
  })

  it.each(['responses', 'compatible-responses'])('rejects a non-title cap below the Responses protocol minimum before generation on %s', async protocol => {
    const model = 'tiny-responses'
    const gateway = await mockGateway({ status: 200, body: modelsDocument({ [model]: modelEntry({
      api: protocolEntry(protocol),
    }) }) })
    const adapter = new OpencodeGoAdapter({ config: () => configOf(gateway.url), resolveApiKey: async () => 'fixture-key' })
    try {
      await expect(drain(adapter.stream(request({ model, maxTokens: 8 }))))
        .rejects.toMatchObject({ code: 'INVALID_REQUEST' })
      expect(gateway.bodies).toHaveLength(0)
    } finally { await adapter.dispose() }
  })
})
describe("Google transport and replay", () => {
  const id = 'gemini-4-argon'

  const metadata = modelsDocument({ [id]: modelEntry({
    name: 'Gemini 4 Argon', api: protocolEntry('generate-content'),
    capabilities: { reasoning: { supported: true, effort: ['low', 'medium', 'high'] } },
    limit: { context: 1048576, output: 65536 }, release_date: '2026-10-13',
  }) })

  const adapters: OpencodeGoAdapter[] = []

  afterEach(async () => {
    await Promise.all(adapters.splice(0).map(adapter => adapter.dispose()))
    await closeMockGateways()
  })

  it.each([
    'https://opencode.ai/zen/go/v1', 'https://opencode.ai/zen/go/v1/',
    'https://opencode.ai/inference/go/v1', 'https://opencode.ai/inference/go/v1/',
  ])('selects the documented protocol base from the official gateway %s', base => {
    expect(readModelDirectory(metadata, base).models.get(id)?.baseURL)
      .toBe('https://opencode.ai/inference/go/google/v1beta')
    expect(modelBaseURL('generate-content', base)).toBe('https://opencode.ai/inference/go/google/v1beta')
    expect(modelBaseURL('chat-completions', base)).toBe('https://opencode.ai/inference/go/openai/v1')
    expect(modelBaseURL('responses', base)).toBe('https://opencode.ai/inference/go/openai/v1')
    expect(modelBaseURL('messages', base)).toBe('https://opencode.ai/inference/go/anthropic/v1')
  })

  it('preserves custom gateways for every protocol', () => {
    expect(modelBaseURL('generate-content', 'https://gateway.example/zen/go/v1')).toBe('https://gateway.example/zen/go/v1')
    expect(modelBaseURL('generate-content', 'http://127.0.0.1:1234/v1')).toBe('http://127.0.0.1:1234/v1')
    expect(modelBaseURL('chat-completions', 'https://gateway.example/v1/')).toBe('https://gateway.example/v1')
    expect(modelBaseURL('responses', 'https://gateway.example/v1/')).toBe('https://gateway.example/v1')
    expect(modelBaseURL('messages', 'https://gateway.example/v1/')).toBe('https://gateway.example/v1')
    expect(modelBaseURL('messages', 'https://gateway.example/custom')).toBe('https://gateway.example/custom')
  })

  async function setup(overrides: Parameters<typeof configOf>[1] = {}) {
    const gateway = await mockGateway({ status: 200, body: metadata })
    const config = configOf(`${gateway.url}/v1`, overrides)
    const adapter = new OpencodeGoAdapter({ config: () => config, resolveApiKey: async () => 'go-key' })
    adapters.push(adapter)
    const options = {
      provider: 'dsh-opencode-go', model: id, sessionId: 'google-session' as never,
      system: 'Google system prompt', maxTokens: 128,
      messages: [createUserMessage({ content: [{ type: 'text' as const, text: 'hi' }], source: { kind: 'plugin', plugin: 'test' } })],
      tools: [{ name: 'lookup', description: 'Look up a value', parameters: {
        type: 'object', properties: { query: { type: 'string' } }, required: ['query'],
      } }],
    }
    return { adapter, config, gateway, options }
  }

  it('enables the advertised Gemini model and offers only its declared thinking levels', async () => {
    const { adapter, config } = await setup()
    const catalog = await discoverSettingsModels(adapter.catalogOf(config))
    expect(catalog.models).toContainEqual(expect.objectContaining({ id, name: 'Gemini 4 Argon', releaseDate: '2026-10-13' }))
    expect(catalog.models[0]?.configurationMissing).not.toBe(true)
    const info = await adapter.resolveModel('dsh-opencode-go', id)
    expect(info.reasoning?.efforts.map(effort => effort.id)).toEqual(['low', 'medium', 'high'])
    expect(info.reasoning).not.toHaveProperty('defaultEffort')
  })

  it.each(['GOOGLE_GENAI_USE_VERTEXAI', 'GOOGLE_GENAI_USE_ENTERPRISE'])(
    'keeps the gateway Gemini endpoint when %s enables another Google backend', async flag => {
      vi.stubEnv('GOOGLE_GENAI_USE_VERTEXAI', undefined)
      vi.stubEnv('GOOGLE_GENAI_USE_ENTERPRISE', undefined)
      vi.stubEnv(flag, 'true')
      const { adapter, gateway, options } = await setup()
      gateway.pushCompletions({ events: googleTextEvents })
      const chunks = await Array.fromAsync(adapter.stream(options))
      expect(chunks.find(chunk => chunk.type === 'finish')).toMatchObject({ reason: { kind: 'stop' } })
      expect(gateway.paths.map(path => path.split('?')[0])).toEqual(['/v1/models', `/v1/models/${id}:streamGenerateContent`])
      expect(process.env[flag]).toBe('true')
    },
  )

  it.each([undefined, 'low', 'medium', 'high'] as const)('streams Gemini through the gateway with thinking=%s', async effort => {
    const { adapter, gateway, options } = await setup()
    gateway.pushCompletions({ events: googleTextEvents })
    const chunks = await Array.fromAsync(adapter.stream({ ...options,
      ...effort === undefined ? {} : { reasoningEffort: ReasoningEffortId(effort) },
    }))
    expect(chunks).toContainEqual(expect.objectContaining({ type: 'text-delta', text: 'hello' }))
    expect(chunks).toContainEqual(expect.objectContaining({ type: 'reasoning-delta', text: 'thought' }))
    expect(chunks.find(chunk => chunk.type === 'finish')).toMatchObject({ reason: { kind: 'stop' } })
    expect(gateway.paths.map(path => path.split('?')[0])).toEqual(['/v1/models', `/v1/models/${id}:streamGenerateContent`])
    expect(gateway.headers[1]?.['x-goog-api-key']).toBe('go-key')
    expect(gateway.headers[1]?.['x-opencode-session']).toBe('google-session')
    expect(gateway.headers[1]?.['user-agent']).toMatch(/^deepseek-harness\//)
    const body = gateway.bodies[0]
    expect(body).toMatchObject({
      contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
      systemInstruction: { parts: [{ text: 'Google system prompt' }] },
      tools: [{ functionDeclarations: [{ name: 'lookup' }] }],
      generationConfig: { maxOutputTokens: 128 },
    })
    if (effort === undefined) expect(body).not.toHaveProperty('generationConfig.thinkingConfig')
    else expect(body).toHaveProperty('generationConfig.thinkingConfig', { includeThoughts: true, thinkingLevel: effort.toUpperCase() })
  })

  it('classifies Google gateway quota failures using the captured HTTP response', async () => {
    const { adapter, gateway, options } = await setup()
    gateway.pushCompletions({ status: 401, body: JSON.stringify({ error: { type: 'GoUsageLimitError', message: 'Subscription usage limit' } }) })
    const chunks = await Array.fromAsync(adapter.stream(options))
    expect(chunks.find(chunk => chunk.type === 'finish')).toMatchObject({ reason: { kind: 'error', failure: { code: 'QUOTA' } } })
    expect(gateway.bodies).toHaveLength(1)
  })

  it('cancels an open Google stream through the normal request signal', async () => {
    const { adapter, gateway, options } = await setup()
    gateway.pushCompletions({ events: [googleTextEvents[1]!], hangOpen: true })
    const controller = new AbortController()
    const chunks = []
    for await (const chunk of adapter.stream({ ...options, signal: controller.signal })) {
      chunks.push(chunk)
      if (chunk.type === 'text-delta') controller.abort()
    }
    expect(chunks.find(chunk => chunk.type === 'finish')).toMatchObject({ reason: { kind: 'aborted' } })
  })

  it('keeps simultaneous Google requests on their own fetch binding without replacing global fetch', async () => {
    const sdk = AI.make()
    const run = (apiKey: string, fetch: typeof globalThis.fetch) => sdk.stream({
      model: google(id, { apiKey, baseURL: 'https://gateway.invalid/v1' }), messages: [Message.user('hi')], http: { fetch },
    })
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const events = googleTextEvents.map(event => `data: ${event}\n\n`).join('')
    const first = vi.fn(async () => { entered.resolve(); await release.promise; return new Response(events) })
    const second = vi.fn(async () => new Response(events))
    const globalFetch = globalThis.fetch
    const a = Array.fromAsync(run('a', first))
    await entered.promise
    const b = await Array.fromAsync(run('b', second))
    release.resolve()
    await sdk.dispose()
    expect((await a).at(-1)?.type).toBe('finish')
    expect(b.at(-1)?.type).toBe('finish')
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(1)
    expect(globalThis.fetch).toBe(globalFetch)
  })

  it('streams the recommended Google Interactions endpoint and passes its native effort', async () => {
    const api = { ...protocolEntry('generate-content'), ...protocolEntry('interactions') }
    const gateway = await mockGateway({ status: 200, body: modelsDocument({
      alias: modelEntry({ api, recommended_api: 'interactions' }),
    }) })
    const adapter = new OpencodeGoAdapter({ config: () => configOf(gateway.url), resolveApiKey: async () => 'key' })
    adapters.push(adapter)
    gateway.pushCompletions({ events: [
      { event_type: 'step.start', index: 0, step: { type: 'model_output' } },
      { event_type: 'step.delta', index: 0, delta: { type: 'text', text: 'ok' } },
      { event_type: 'step.stop', index: 0 },
      { event_type: 'interaction.completed', interaction: { id: 'test', status: 'completed' } },
    ].map(event => JSON.stringify(event)) })
    const chunks = await drain(adapter.stream(requestOf({ model: 'alias', maxTokens: 2048, reasoningEffort: ReasoningEffortId('high') })))
    expect(gateway.paths.at(-1)).toBe('/interactions')
    expect(gateway.bodies[0]).toMatchObject({ store: false, generation_config: { thinking_level: 'high', max_output_tokens: 2048 } })
    expect(chunks).toContainEqual(expect.objectContaining({ type: 'text-delta', text: 'ok' }))
    expect(chunks.at(-1)).toMatchObject({ reason: { kind: 'stop' } })
  })

  it('produces lossless JSON chunks and replays signatures for Google Interactions tool calls', async () => {
    const api = { ...protocolEntry('generate-content'), ...protocolEntry('interactions') }
    const gateway = await mockGateway({ status: 200, body: modelsDocument({
      [id]: modelEntry({ api, recommended_api: 'interactions', capabilities: { reasoning: { supported: true, effort: ['low', 'medium', 'high'] } } }),
    }) })
    const adapter = new OpencodeGoAdapter({ config: () => configOf(gateway.url), resolveApiKey: async () => 'key' })
    adapters.push(adapter)
    const thoughtSig = Buffer.from('interactions-thought-signature').toString('base64')
    const call1 = ToolCallId('call-read-1')
    const call2 = ToolCallId('call-read-2')
    gateway.pushCompletions({ events: [
      { event_type: 'step.start', index: 0, step: { type: 'thought' } },
      { event_type: 'step.delta', index: 0, delta: { type: 'thought_summary', content: { type: 'text', text: 'checking files' } } },
      { event_type: 'step.delta', index: 0, delta: { type: 'thought_signature', signature: thoughtSig } },
      { event_type: 'step.stop', index: 0 },
      { event_type: 'step.start', index: 1, step: { type: 'function_call', id: call1, name: 'read_file', arguments: { path: 'a.ts' } } },
      { event_type: 'step.stop', index: 1 },
      { event_type: 'step.start', index: 2, step: { type: 'function_call', id: call2, name: 'read_file', arguments: { path: 'b.ts' } } },
      { event_type: 'step.stop', index: 2 },
      {
        event_type: 'interaction.completed',
        interaction: {
          id: 'inter-1',
          status: 'requires_action',
          usage: { total_input_tokens: 20, total_output_tokens: 10, total_thought_tokens: 4, total_tokens: 34 },
        },
      },
    ].map(event => JSON.stringify(event)) })

    const baseRequest = requestOf({
      model: id,
      reasoningEffort: ReasoningEffortId('low'),
      tools: [{ name: 'read_file', description: 'Read file', parameters: { type: 'object', properties: { path: { type: 'string' } } } }],
    })
    const accumulator = new AssistantStreamAccumulator()
    const assembler = new BlockAssembler()
    let time = 1
    for await (const chunk of adapter.stream(baseRequest)) {
      accumulator.push({ time: time++, chunk })
      assembler.push(chunk)
    }
    expect(assembler.finish).toEqual({ kind: 'tool-calls' })
    const replayBlocks = assembler.replayState?.blocks as Record<string, unknown>[]
    expect(replayBlocks).toEqual([
      { type: 'reasoning', native: { google: { interactionSignature: thoughtSig } } },
      { type: 'tool-call' },
      { type: 'tool-call' },
    ])

    const assistant = assembler.message({
      kind: 'model', provider: baseRequest.provider as never, model: id,
      replayState: assembler.replayState,
    })
    gateway.pushCompletions({ events: [
      { event_type: 'step.start', index: 0, step: { type: 'thought' } },
      { event_type: 'step.delta', index: 0, delta: { type: 'thought_summary', content: { type: 'text', text: 'unsigned thought' } } },
      { event_type: 'step.stop', index: 0 },
      { event_type: 'step.start', index: 1, step: { type: 'model_output' } },
      { event_type: 'step.delta', index: 1, delta: { type: 'text', text: 'all done' } },
      { event_type: 'step.stop', index: 1 },
      { event_type: 'interaction.completed', interaction: { id: 'inter-2', status: 'completed' } },
    ].map(event => JSON.stringify(event)) })

    const followUpAccumulator = new AssistantStreamAccumulator()
    const followUpChunks: StreamChunk[] = []
    for await (const chunk of adapter.stream({
      ...baseRequest,
      messages: [
        ...baseRequest.messages,
        assistant,
        createToolResultMessage({ callId: call1, content: [{ type: 'text', text: 'file a' }], isError: false }),
        createToolResultMessage({ callId: call2, content: [{ type: 'text', text: 'file b' }], isError: false }),
      ],
    })) {
      followUpAccumulator.push({ time: time++, chunk })
      followUpChunks.push(chunk)
    }
    expect(followUpChunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
    const replayedInput = gateway.bodies[1]?.input as Record<string, unknown>[]
    expect(replayedInput).toContainEqual({ type: 'thought', signature: thoughtSig, summary: [{ type: 'text', text: 'checking files' }] })
    expect(replayedInput).toContainEqual({ type: 'function_call', id: call1, name: 'read_file', arguments: { path: 'a.ts' } })
    expect(replayedInput).toContainEqual({ type: 'function_call', id: call2, name: 'read_file', arguments: { path: 'b.ts' } })
  })

  it('uses declared Google effort levels for a new alias instead of an SDK-invented token budget', async () => {
    const modelId = 'new-google-effort-alias'
    const gateway = await mockGateway({ status: 200, body: modelsDocument({ [modelId]: modelEntry({ api: protocolEntry('generate-content'),
      capabilities: { reasoning: { supported: true, effort: ['low', 'medium', 'high'] } } }) }) })
    const adapter = new OpencodeGoAdapter({ config: () => configOf(gateway.url), resolveApiKey: async () => 'key' }); adapters.push(adapter)
    gateway.pushCompletions({ events: googleTextEvents })
    expect((await drain(adapter.stream(requestOf({ model: modelId, reasoningEffort: ReasoningEffortId('medium') })))).at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
    expect(gateway.bodies[0]).toHaveProperty('generationConfig.thinkingConfig.thinkingLevel', 'MEDIUM')
    expect(gateway.bodies[0]).not.toHaveProperty('generationConfig.thinkingConfig.thinkingBudget')
  })

  it('honors declared Google toggles without inventing an effort level', async () => {
    const modelId = 'new-google-toggle-alias'
    const gateway = await mockGateway({ status: 200, body: modelsDocument({ [modelId]: modelEntry({ api: protocolEntry('generate-content'),
      capabilities: { reasoning: { supported: true, toggle: true } } }) }) })
    const adapter = new OpencodeGoAdapter({ config: () => configOf(gateway.url), resolveApiKey: async () => 'key' }); adapters.push(adapter)
    expect((await adapter.resolveModel('dsh-opencode-go', modelId)).reasoning).toBeUndefined()
    gateway.pushCompletions({ events: googleTextEvents })
    await drain(adapter.stream(requestOf({ model: modelId })))
    expect(gateway.bodies[0]).not.toHaveProperty('generationConfig.thinkingConfig')
  })

  const signatureA = Buffer.from('first-signature').toString('base64')

  const signatureB = Buffer.from('second-signature').toString('base64')

  const signedA = { text: 'first text part', thoughtSignature: signatureA }

  const signedB = { text: 'second text part', thoughtSignature: signatureB }

  const unsigned = { text: 'unsigned text' }

  const emptySigned = { text: '', thoughtSignature: signatureB }

  it('bypasses signature validation for an unsigned historical Gemini function call', async () => {
    const { adapter, gateway, options } = await setup()
    const callId = ToolCallId('web-fetch-1')
    const assistant = createAssistantMessage({
      content: [{ type: 'tool-call', id: callId, name: 'default_api:web_fetch', arguments: '{"url":"https://example.com"}' }],
      source: { provider: options.provider as never, model: id },
    })
    gateway.pushCompletions({ events: googleTextEvents })
    const resumed = await Array.fromAsync(adapter.stream({ ...options, messages: [
      ...options.messages, assistant,
      createToolResultMessage({ callId, content: [{ type: 'text', text: 'page contents' }], isError: false }),
    ] }))
    expect(resumed.find(chunk => chunk.type === 'finish')).toMatchObject({ reason: { kind: 'stop' } })
    const replayed = gateway.bodies[0]?.contents.find((message: { role: string }) => message.role === 'model')
    expect(replayed?.parts).toEqual([{
      functionCall: { id: callId, name: 'default_api_web_fetch', args: { url: 'https://example.com' } },
      thoughtSignature: 'skip_thought_signature_validator',
    }])
  })

  it('replays a Gemini function call with its required thought signature after the tool result', async () => {
    const { adapter, gateway, options } = await setup()
    const callId = ToolCallId('web-fetch-1')
    gateway.pushCompletions({ events: [JSON.stringify({
      candidates: [{ content: { role: 'model', parts: [{
        functionCall: { id: callId, name: 'default_api_web_fetch', args: { url: 'https://example.com' } },
        thoughtSignature: signatureA,
      }] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 2, totalTokenCount: 5 },
    })] })
    const accumulator = new AssistantStreamAccumulator()
    const assembler = new BlockAssembler()
    let time = 1
    for await (const chunk of adapter.stream(options)) {
      accumulator.push({ time: time++, chunk })
      assembler.push(chunk)
    }
    expect(assembler.finish.kind).toBe('tool-calls')
    const assistant = JSON.parse(JSON.stringify(assembler.message({
      kind: 'model', provider: options.provider as never, model: id,
      replayState: assembler.replayState,
    })))

    gateway.pushCompletions({ events: googleTextEvents })
    const resumed = await Array.fromAsync(adapter.stream({ ...options, messages: [
      ...options.messages, assistant,
      createToolResultMessage({ callId, content: [{ type: 'text', text: 'page contents' }], isError: false }),
    ] }))
    expect(resumed.find(chunk => chunk.type === 'finish')).toMatchObject({ reason: { kind: 'stop' } })
    const replayed = gateway.bodies[1]?.contents.find((message: { role: string }) => message.role === 'model')
    expect(replayed?.parts).toEqual([{
      functionCall: { id: callId, name: 'default_api_web_fetch', args: { url: 'https://example.com' } },
      thoughtSignature: signatureA,
    }])
  })

  it.each([
    { label: 'two signed text parts in one chunk', chunks: [[signedA, signedB]], expected: [signedA, signedB] },
    { label: 'signed then unsigned parts', chunks: [[signedA, unsigned]], expected: [signedA, unsigned] },
    { label: 'unsigned then signed parts', chunks: [[unsigned, signedB]], expected: [unsigned, signedB] },
    { label: 'two signed thinking parts', reasoningOnly: true,
      chunks: [[{ ...signedA, thought: true }, { ...signedB, thought: true }]],
      expected: [{ ...signedA, thought: true }, { ...signedB, thought: true }] },
    { label: 'a separate signature-only text part', chunks: [[signedA, emptySigned]], expected: [signedA, emptySigned] },
    { label: 'a signature-only part before text', chunks: [[emptySigned, unsigned]], expected: [emptySigned, unsigned] },
    { label: 'different signatures in successive chunks', chunks: [[signedA], [signedB]], expected: [signedA, signedB] },
    { label: 'a signature sent before continuing text deltas', chunks: [[signedA], [unsigned]],
      expected: [{ text: signedA.text + unsigned.text, thoughtSignature: signatureA }] },
    { label: 'a signature repeated on continuing text deltas', chunks: [[signedA], [{ ...unsigned, thoughtSignature: signatureA }]],
      expected: [{ text: signedA.text + unsigned.text, thoughtSignature: signatureA }] },
    { label: 'a final empty delta carrying the current part signature', chunks: [[unsigned], [emptySigned]],
      expected: [{ text: unsigned.text, thoughtSignature: signatureB }] },
  ])('preserves Google part signatures through assembled, JSON-restored history: $label', async ({ chunks: partsByChunk, expected, reasoningOnly }) => {
    const { adapter, gateway, options } = await setup()
    gateway.pushCompletions({ events: partsByChunk.map((parts, index) => JSON.stringify({
      candidates: [{ content: { role: 'model', parts },
        ...index === partsByChunk.length - 1 ? { finishReason: 'STOP' } : {},
      }],
      ...index === partsByChunk.length - 1 ? { usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 2, totalTokenCount: 5 } } : {},
    })) })
    const accumulator = new AssistantStreamAccumulator()
    const assembler = new BlockAssembler()
    let time = 1
    for await (const chunk of adapter.stream(options)) {
      accumulator.push({ time: time++, chunk })
      assembler.push(chunk)
    }
    expect(assembler.finish).toMatchObject(reasoningOnly
      ? { kind: 'error', failure: { code: 'EMPTY_RESPONSE' } }
      : { kind: 'stop' })
    const assistant = JSON.parse(JSON.stringify(assembler.message({
      kind: 'model', provider: options.provider as never, model: id,
      replayState: assembler.replayState,
    })))
    gateway.pushCompletions({ events: googleTextEvents })
    const resumed = await Array.fromAsync(adapter.stream({ ...options, messages: [
      ...options.messages, assistant,
      createUserMessage({ content: [{ type: 'text', text: 'continue' }], source: { kind: 'plugin', plugin: 'test' } }),
    ] }))
    expect(resumed.find(chunk => chunk.type === 'finish')).toMatchObject({ reason: { kind: 'stop' } })
    const replayed = gateway.bodies[1]?.contents.find((message: { role: string }) => message.role === 'model')
    expect(replayed?.parts).toEqual(expected)
  })
})
