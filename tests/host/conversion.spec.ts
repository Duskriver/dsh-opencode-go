import { vi, describe, expect, it } from 'vitest'
import {
  AttachmentId,
  type AttachmentStore,
  type ImageAttachmentRef,
} from '@deepseek-ai/dsh-attachment'
import {
  BlockAssembler,
  createAssistantMessage,
  createMessage,
  createSystemMessage,
  createUserMessage,
  createToolResultMessage,
  LlmError,
  ToolCallId,
  type ContentBlock,
} from '@deepseek-ai/dsh-llm'
import { AssistantStreamAccumulator } from '@deepseek-ai/dsh-llm/assistant-stream'
import { AIError, Message, type StreamEvent, type Usage } from '@opencode/ai'
import { mapUsage, toContext, toStreamChunks } from '../../src/host/llm/conversion.ts'
import { defaultGoRetryPolicy } from '../../src/shared/contracts.ts'
import type { ImageRequestContext } from '../../src/host/llm/images.ts'
import { contentKey, contextBudget } from '../../src/host/llm/replay.ts'
import { requestOf } from '../support/host.ts'

const convert = (options: ReturnType<typeof requestOf>, access?: ImageRequestContext) =>
  toContext(options, 'chat-completions', access)

function images(readImage = vi.fn()): ImageRequestContext {
  return {
    attachments: { readImage } as unknown as AttachmentStore,
    resolveImageAccess: () => undefined,
  }
}

describe('OpenCode stream outcomes', () => {
  async function chunks(...events: unknown[]) {
    async function* stream() { yield* events as StreamEvent[] }
    return Array.fromAsync(toStreamChunks(stream(), 'chat-completions', { model: 'test', provider: 'dsh-opencode-go', apiKey: 'fixture-key' }))
  }

  it('reports non-overlapping token components and preserves thinking tokens', () => {
    expect(mapUsage({ inputTokens: 11, outputTokens: 5, reasoningTokens: 3, cacheReadInputTokens: 4, cacheWriteInputTokens: 1 } as Usage))
      .toEqual({ inputTokens: 6, outputTokens: 5, totalTokens: 16, cacheReadTokens: 4, cacheWriteTokens: 1, reasoningTokens: 3 })
  })

  it.each([
    [{ totalTokens: 0, outputTokens: 5 }, { outputTokens: 5 }],
    [{ cacheReadInputTokens: 7 }, { cacheReadTokens: 7 }],
    [{ cacheWriteInputTokens: 3 }, { cacheWriteTokens: 3 }],
    [{ reasoningTokens: 2 }, { reasoningTokens: 2 }],
  ])('retains positive token components on an error even without a positive total (%j)', async (usage, expected) => {
    expect(await chunks({ type: 'finish', reason: 'stop', usage, message: Message.assistant([]) })).toMatchObject([
      { type: 'usage', usage: expected },
      { type: 'finish', reason: { kind: 'error' } },
    ])
  })

  it.each([['stop', 'EMPTY_RESPONSE'], ['length', 'INVALID_REQUEST']])('does not report empty %s as success', async (reason, code) => {
    expect(await chunks({ type: 'finish', reason, usage: { totalTokens: 0 }, message: Message.assistant([]) }))
      .toEqual([{ type: 'finish', reason: { kind: 'error', failure: { code, message: expect.any(String) } }, replayState: expect.any(Object) }])
  })

  it.each(['', '  \n\t', '\u200b\u200c\u200d\ufeff', ' \u2060\ufe0f\n'])('rejects blank text %j on stop and retains usage', async text => {
    const message = Message.assistant([{ type: 'text', text }])
    const result = await chunks(
      { type: 'text-start', id: 't' },
      { type: 'text-end', id: 't', text },
      { type: 'finish', reason: 'stop', usage: { totalTokens: 5 }, message },
    )
    expect(result.slice(-2)).toMatchObject([
      { type: 'usage', usage: { totalTokens: 5 } },
      { type: 'finish', reason: { kind: 'error', failure: { code: 'EMPTY_RESPONSE' } } },
    ])
  })

  it.each(['stop', 'tool-calls'])('accepts a tool call alongside reasoning on %s', async reason => {
    const message = Message.assistant([
      { type: 'reasoning', text: 'plan' },
      { type: 'tool-call', id: 'a', name: 'probe', input: {} },
    ])
    const result = await chunks(
      { type: 'reasoning-start', id: 'r' },
      { type: 'reasoning-end', id: 'r', text: 'plan' },
      { type: 'tool-call', id: 'a', name: 'probe', input: {} },
      { type: 'finish', reason, message },
    )
    const assembler = new BlockAssembler()
    for (const chunk of result) assembler.push(chunk)
    expect(assembler.blocks()).toMatchObject([{ type: 'reasoning' }, { type: 'tool-call', name: 'probe' }])
    expect(assembler.finish.kind).toBe('tool-calls')
  })

  it.each([
    { reason: 'stop', message: Message.assistant('summary only') },
    { reason: 'tool-calls', message: Message.assistant([{ type: 'tool-call', id: 'a', name: 'probe', input: {} }]) },
  ])('rejects $reason when only the finish summary contains output', async ({ reason, message }) => {
    const assembler = new BlockAssembler()
    for (const chunk of await chunks({ type: 'finish', reason, message })) assembler.push(chunk)
    expect(assembler.blocks()).toEqual([])
    expect(assembler.finish).toMatchObject({ kind: 'error', failure: { code: 'EMPTY_RESPONSE' } })
  })

  it('does not count a tool call present only in the finish summary after streamed reasoning', async () => {
    const result = await chunks(
      { type: 'reasoning-start', id: 'r' },
      { type: 'reasoning-end', id: 'r', text: 'plan' },
      { type: 'finish', reason: 'tool-calls', message: Message.assistant([
        { type: 'tool-call', id: 'a', name: 'probe', input: {} },
      ]) },
    )
    expect(result.at(-1)).toMatchObject({ reason: { kind: 'error', failure: { code: 'EMPTY_RESPONSE' } } })
  })

  it('rejects tool-calls with no blocks', async () => {
    expect((await chunks({ type: 'finish', reason: 'tool-calls', message: Message.assistant([]) })).at(-1))
      .toMatchObject({ reason: { kind: 'error', failure: { code: 'EMPTY_RESPONSE' } } })
  })

  it('maps stream finish reason content-filter to CONTENT_REFUSED', async () => {
    expect(await chunks({ type: 'finish', reason: 'content-filter', usage: { totalTokens: 0 }, message: Message.assistant([]) }))
      .toEqual([{ type: 'finish', reason: { kind: 'error', failure: { code: 'CONTENT_REFUSED', message: expect.any(String) } }, replayState: expect.any(Object) }])
  })

  it.each(['text-delta', 'text-end', 'reasoning-delta', 'reasoning-end', 'tool-input-delta'])(
    'returns a protocol failure for an orphan %s without exposing its payload', async type => {
      const result = await chunks({ type, id: 'private-id', text: 'private-text' })
      expect(result).toMatchObject([{ type: 'finish', reason: { kind: 'error', failure: {
        code: 'STREAM_PROTOCOL_ERROR', message: expect.stringContaining(type),
      } } }])
      expect(JSON.stringify(result)).not.toContain('private')
    },
  )

  it.each([
    [new LlmError('received HTTP 429', 'AMBIGUOUS_DELIVERY'), 'AMBIGUOUS_DELIVERY'],
    [new AIError({ reason: new AIError.RateLimit({ message: 'HTTP 401' }) }), 'RATE_LIMIT'],
    [new AIError({ reason: new AIError.Authentication({ message: 'denied', code: 'invalid_api_key' }) }), 'INVALID_CREDENTIAL'],
    [new Error('HTTP 401'), 'AUTH'],
    [new Error('socket terminated'), 'TRANSPORT'],
  ] as const)('prefers typed stream failures to message heuristics for %s', async (error, code) => {
    async function* failed(): AsyncGenerator<StreamEvent> { throw error }
    const events = await Array.fromAsync(toStreamChunks(failed(), 'chat-completions', { model: 'test', provider: 'dsh-opencode-go', apiKey: 'fixture-key' }))
    expect(events).toMatchObject([{ type: 'finish', reason: { kind: 'error', failure: { code } } }])
  })

  it('maps an unterminated stream to a failure', async () => {
    expect((await chunks()).at(-1)).toMatchObject({ reason: { kind: 'error', failure: { code: 'STREAM_CLOSED' } } })
  })

  it('keeps simultaneous text, reasoning and tool indices separate and uses authoritative end values', async () => {
    const result = await chunks({ type: 'text-start', id: 'a' }, { type: 'reasoning-start', id: 'a' },
      { type: 'text-delta', id: 'a', text: 'draft' }, { type: 'reasoning-delta', id: 'a', text: 'reason' },
      { type: 'reasoning-end', id: 'a' }, { type: 'text-end', id: 'a', text: 'answer' },
      { type: 'tool-call', id: 'a', name: 'probe', input: { x: 1 } },
      { type: 'finish', reason: 'tool-calls', message: Message.assistant('answer') })
    expect(result.filter(c => c.type === 'block-end')).toMatchObject([
      { index: 1, block: { type: 'reasoning', text: 'reason' } },
      { index: 0, block: { type: 'text', text: 'answer' } },
      { index: 2, block: { type: 'tool-call', arguments: '{"x":1}' } },
    ])
    expect(result.at(-1)).toMatchObject({ reason: { kind: 'tool-calls' } })
  })

  it('fails with INVALID_TOOL_ARGUMENTS on tool-input-error without emitting tool-call block-end or replayState', async () => {
    const result = await chunks(
      { type: 'reasoning-start', id: 'r1' },
      { type: 'reasoning-delta', id: 'r1', text: 'plan' },
      { type: 'reasoning-end', id: 'r1' },
      { type: 'tool-input-start', id: 'c1', name: 'bash' },
      { type: 'tool-input-delta', id: 'c1', text: '{"cmd": "ls' },
      { type: 'tool-input-error', id: 'c1', name: 'bash', raw: '{"cmd": "ls' },
      {
        type: 'finish',
        reason: 'tool-calls',
        usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
        message: Message.assistant([{ type: 'reasoning', text: 'plan' }]),
      },
    )
    expect(result.some(c => c.type === 'block-end' && c.block.type === 'tool-call')).toBe(false)
    expect(result).toContainEqual({ type: 'usage', usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } })
    const finish = result.at(-1)
    expect(finish).toMatchObject({
      type: 'finish',
      reason: {
        kind: 'error',
        failure: { code: 'INVALID_TOOL_ARGUMENTS', message: expect.stringContaining('bash') },
      },
    })
    expect(finish).not.toHaveProperty('replayState')

    const assembler = new BlockAssembler()
    for (const chunk of result) assembler.push(chunk)
    expect(assembler.finish).toMatchObject({
      kind: 'error',
      failure: { code: 'INVALID_TOOL_ARGUMENTS', message: expect.stringContaining('bash') },
    })
    expect(assembler.usage).toEqual({ inputTokens: 10, outputTokens: 5, totalTokens: 15 })
    expect(assembler.replayState).toBeUndefined()
  })

  it('fails cleanly with INVALID_TOOL_ARGUMENTS on an orphan tool-input-error without tool-input-start', async () => {
    const result = await chunks(
      { type: 'tool-input-error', id: 'orphan-1', name: 'read_file', raw: '{bad' },
      {
        type: 'finish',
        reason: 'tool-calls',
        usage: { inputTokens: 4, outputTokens: 2, totalTokens: 6 },
        message: Message.assistant([]),
      },
    )
    expect(result.some(c => c.type === 'block-end' && c.block.type === 'tool-call')).toBe(false)
    expect(result).toContainEqual({ type: 'usage', usage: { inputTokens: 4, outputTokens: 2, totalTokens: 6 } })
    const finish = result.at(-1)
    expect(finish).toMatchObject({
      type: 'finish',
      reason: {
        kind: 'error',
        failure: { code: 'INVALID_TOOL_ARGUMENTS', message: expect.stringContaining('read_file') },
      },
    })
    expect(finish).not.toHaveProperty('replayState')

    const assembler = new BlockAssembler()
    for (const chunk of result) assembler.push(chunk)
    expect(assembler.finish).toMatchObject({
      kind: 'error',
      failure: { code: 'INVALID_TOOL_ARGUMENTS' },
    })
  })

  it('includes INVALID_TOOL_ARGUMENTS and STREAM_CLOSED in defaultGoRetryPolicy retryableCodes', () => {
    expect(defaultGoRetryPolicy().retryableCodes).toContain('INVALID_TOOL_ARGUMENTS')
    expect(defaultGoRetryPolicy().retryableCodes).toContain('STREAM_CLOSED')
  })

  it('strips explicit undefined and non-JSON values from finish replayState so DSH stream accumulation accepts it', async () => {
    class CustomMeta {
      kept = 'ok'
      dropped = undefined
    }
    const circular: Record<string, unknown> = { ok: true }
    circular.self = circular
    const events: unknown[] = [
      { type: 'reasoning-start', id: '0' },
      { type: 'reasoning-delta', id: '0', text: 'plan' },
      { type: 'reasoning-end', id: '0' },
      { type: 'tool-call', id: 'call-1', name: 'lookup', input: { q: 'a' } },
      { type: 'text-start', id: '2' },
      { type: 'text-delta', id: '2', text: 'done' },
      { type: 'text-end', id: '2' },
      {
        type: 'finish',
        reason: 'tool-calls',
        message: Message.assistant([
          { type: 'reasoning', text: 'plan', native: { google: { interactionSignature: 'sig-1', omitted: undefined } } },
          { type: 'tool-call', id: 'call-1', name: 'lookup', input: { q: 'a' }, native: { google: { interactionSignature: undefined } } },
          {
            type: 'text',
            text: 'done',
            native: {
              anthropic: { blockType: 'web_search_tool_result', result: {}, nullable: null },
              custom: { negZero: -0, badNum: Number.NaN, list: [1, undefined, -0], meta: new CustomMeta(), circular },
            },
          },
        ]),
      },
    ]
    async function* stream() { yield* events as StreamEvent[] }
    const result = await Array.fromAsync(toStreamChunks(stream(), 'interactions', { model: 'gemini-4-argon', provider: 'dsh-opencode-go', apiKey: 'fixture-key' }))
    const accumulator = new AssistantStreamAccumulator()
    result.forEach((chunk, index) => accumulator.push({ time: index + 1, chunk }))

    const finish = result.at(-1)
    expect(finish?.type).toBe('finish')
    const blocks = (finish as Extract<typeof finish, { type: 'finish' }>).replayState?.blocks as Record<string, unknown>[]
    expect(blocks).toHaveLength(3)
    expect(blocks[0]).toEqual({ type: 'reasoning', native: { google: { interactionSignature: 'sig-1' } } })
    expect(blocks[1]).toEqual({ type: 'tool-call' })
    expect(Object.hasOwn(blocks[1]!, 'native')).toBe(false)
    expect(blocks[2]).toEqual({
      type: 'text',
      native: {
        anthropic: { blockType: 'web_search_tool_result', result: {}, nullable: null },
        custom: { negZero: 0, badNum: null, list: [1, null, 0], meta: { kept: 'ok' }, circular: { ok: true } },
      },
    })
  })

  it('omits undefined signature keys in GeminiSegments across unsigned and signed thought parts', async () => {
    const events: unknown[] = [
      { type: 'raw', data: { candidates: [{ content: { parts: [{ thought: true, text: 'part-1 ' }] } }] } },
      { type: 'raw', data: { candidates: [{ content: { parts: [{ thought: true, text: 'part-1b ' }] } }] } },
      { type: 'raw', data: { candidates: [{ content: { parts: [{ thought: true, text: 'part-2', thoughtSignature: 'sig-2' }] } }] } },
      { type: 'reasoning-start', id: '0' },
      { type: 'reasoning-delta', id: '0', text: 'part-1 part-1b part-2' },
      { type: 'reasoning-end', id: '0' },
      {
        type: 'finish',
        reason: 'stop',
        message: Message.assistant([{ type: 'reasoning', text: 'part-1 part-1b part-2' }]),
      },
    ]
    async function* stream() { yield* events as StreamEvent[] }
    const result = await Array.fromAsync(toStreamChunks(stream(), 'generate-content', { model: 'gemini-4-argon', provider: 'dsh-opencode-go', apiKey: 'fixture-key' }))
    const accumulator = new AssistantStreamAccumulator()
    result.forEach((chunk, index) => accumulator.push({ time: index + 1, chunk }))

    const finish = result.at(-1) as Extract<typeof result[number], { type: 'finish' }>
    const segments = (finish.replayState?.blocks as { segments?: Record<string, unknown>[] }[])[0]?.segments
    expect(segments).toEqual([{ length: 15 }, { length: 6, signature: 'sig-2' }])
    expect(Object.hasOwn(segments![0]!, 'signature')).toBe(false)
  })
})

describe('current history roles and durable replay', () => {
  const callId = ToolCallId('lookup-1')
  const system = (...texts: string[]) => createMessage({
    role: 'system', source: { kind: 'system-prompt' },
    content: texts.map(text => ({ type: 'text' as const, text })),
  })
  const user = (content: ContentBlock[]) => createUserMessage({ content, source: { kind: 'plugin', plugin: 'conversion-test' } })
  const assistant = () => createAssistantMessage({
    content: [{ type: 'reasoning', text: 'think' }, { type: 'text', text: 'checking' }, { type: 'tool-call', id: callId, name: 'lookup', arguments: '{"path":"a.txt"}' }],
    source: { provider: 'dsh-opencode-go', model: 'deepseek-v4.1-flash' },
  })

  it('omits an empty assistant text block before a tool call (M-1294)', async () => {
    const previous = createAssistantMessage({
      content: [
        { type: 'text', text: '' },
        { type: 'tool-call', id: callId, name: 'lookup', arguments: '{"path":"a.txt"}' },
      ],
      source: { provider: 'dsh-opencode-go', model: 'deepseek-v4.1-flash' },
    })
    const result = await convert(requestOf({ messages: [previous] }))
    expect(result.messages[0]).toMatchObject({
      role: 'assistant',
      content: [{ type: 'tool-call', id: callId, name: 'lookup', input: { path: 'a.txt' } }],
    })
    expect(result.messages[0]?.content).toHaveLength(1)
  })

  it.each([
    ['responses', 'chat-completions', 'openai'],
    ['chat-completions', 'responses', 'openai-compatible'],
  ] as const)('drops incompatible %s private metadata when converting to %s while preserving public blocks', async (saved, current, sourceKey) => {
    const { model, provider } = requestOf()
    const content = [
      { type: 'reasoning' as const, text: 'think' },
      { type: 'text' as const, text: 'checking' },
      { type: 'tool-call' as const, id: callId, name: 'lookup', arguments: '{"path":"a.txt"}' },
    ]
    const blocks = [
      { type: 'reasoning', native: { [sourceKey]: { itemId: 'rs_1', reasoningEncryptedContent: 'CIPHER_1', reasoningField: 'reasoning_content' } } },
      { type: 'text', native: { [sourceKey]: { itemId: 'msg_1', phase: 'final_answer' } } },
      { type: 'tool-call', native: { [sourceKey]: { itemId: 'fc_1' } } },
    ]
    const previous = createAssistantMessage({
      content,
      source: { model, provider, replayState: { response: { kind: 'opencode-ai', version: 1, api: saved, model, provider, contentKey: contentKey(content) }, blocks } },
    })
    const result = await toContext(requestOf({ messages: [previous] }), current)
    expect(result.messages[0]?.content).toMatchObject([
      { type: 'reasoning', text: 'think' },
      { type: 'text', text: 'checking' },
      { type: 'tool-call', id: callId, name: 'lookup', input: { path: 'a.txt' } },
    ])
    expect(JSON.stringify(result.messages)).not.toMatch(/CIPHER_1|rs_1|msg_1|fc_1|reasoningField|reasoningEncryptedContent/)
  })

  it('reads a dynamic actual-protocol getter when saving replay metadata at finish', async () => {
    let actual: 'responses' | 'chat-completions' = 'responses'
    const events = (async function* () {
      actual = 'chat-completions'
      yield { type: 'finish', reason: 'stop', message: Message.assistant([{ type: 'text', text: 'OK' }]) } as StreamEvent
    })()
    const chunks = await Array.fromAsync(toStreamChunks(events, () => actual, {
      model: 'deepseek-v4.1-flash', provider: 'dsh-opencode-go', apiKey: 'fixture-key',
    }))
    expect(chunks.at(-1)).toMatchObject({ type: 'finish', replayState: { response: { api: 'chat-completions' } } })
  })

  it('keeps an empty signature-bearing text block on generate-content (M-1294)', async () => {
    const { model, provider } = requestOf()
    const content = [
      { type: 'text' as const, text: '' },
      { type: 'tool-call' as const, id: callId, name: 'lookup', arguments: '{"path":"a.txt"}' },
    ]
    const blocks = [
      { type: 'text', native: { google: { thoughtSignature: 'sig-empty' } } },
      { type: 'tool-call' },
    ]
    const previous = createAssistantMessage({
      content,
      source: { model, provider, replayState: { response: { kind: 'opencode-ai', version: 1, api: 'generate-content', model, provider, contentKey: contentKey(content) }, blocks } },
    })
    const result = await toContext(requestOf({ messages: [previous] }), 'generate-content')
    expect(result.messages[0]?.content).toMatchObject([
      { type: 'text', text: '', native: { google: { thoughtSignature: 'sig-empty' } } },
      { type: 'tool-call', id: callId, name: 'lookup', input: { path: 'a.txt' } },
    ])
  })

  it.each(['text', 'images'] as const)('keeps tool identity, errors and ordering through the %s path', async mode => {
    const context = await convert(requestOf({ system: 'explicit', messages: [createSystemMessage('leading'), assistant(),
      createToolResultMessage({ callId, content: [{ type: 'text', text: 'read failed' }], isError: true }), createSystemMessage('later')],
      tools: [{ name: 'lookup', description: 'Read a file', parameters: { type: 'object' } }],
    }), mode === 'text' ? undefined : images())
    expect(context.system).toBe('explicit')
    expect(context.tools).toHaveLength(1)
    expect(context.messages).toMatchObject([
      { role: 'user', content: [{ text: 'leading' }] },
      { role: 'assistant', content: [{ type: 'reasoning', text: 'think' }, { type: 'text', text: 'checking' },
        { type: 'tool-call', id: callId, name: 'lookup', input: { path: 'a.txt' } }] },
      { role: 'tool', content: [{ type: 'tool-result', id: callId, name: 'lookup', result: { type: 'error', value: 'read failed' } }] },
      { role: 'user', content: [{ text: 'later' }] },
    ])
  })

  it('separates system prompt sections while preserving Markdown within each block', async () => {
    const context = await convert(requestOf({ messages: [
      system('Block A', '## Section\nBlock B', 'Block C'),
    ] }))
    expect(context.system).toBe('Block A\n\n## Section\nBlock B\n\nBlock C')
    expect(context.messages).toEqual([])
  })

  it('separates an in-history system notice from its replacement instructions', async () => {
    const context = await convert(requestOf({ system: 'explicit', messages: [
      user([{ type: 'text', text: 'continue' }]),
      system('Replace the earlier instructions.\n', '  ', '  New instructions.'),
    ] }))
    expect(context.system).toBe('explicit')
    expect(context.messages).toMatchObject([
      { role: 'user', content: [{ text: 'continue' }] },
      { role: 'user', content: [{ text: 'Replace the earlier instructions.\n\nNew instructions.' }] },
    ])
  })

  it('omits blank system prompts and updates without creating empty user turns', async () => {
    const context = await convert(requestOf({ messages: [
      system('', ' \n '), user([{ type: 'text', text: 'hello' }]), system(' ', ''),
    ] }))
    expect(context.system).toBeUndefined()
    expect(context.messages).toMatchObject([{ role: 'user', content: [{ text: 'hello' }] }])
  })

  it('joins user and tool text blocks without trimming whitespace or inserting separators', async () => {
    const content: ContentBlock[] = [{ type: 'text', text: '  first\n' }, { type: 'text', text: ' second ' }]
    const context = await convert(requestOf({ messages: [
      user(content), createToolResultMessage({ callId, content, isError: false }),
    ] }))
    expect(context.messages).toMatchObject([
      { role: 'user', content: [{ text: '  first\n second ' }] },
      { role: 'tool', content: [{ result: { value: '  first\n second ' } }] },
    ])
  })

  it('preserves system precedence and a tool with no output', async () => {
    const c = await convert(requestOf({ messages: [createSystemMessage('first'), createToolResultMessage({ callId, content: [], isError: false })] }))
    expect(c.system).toBe('first')
    expect(c.messages[0]).toMatchObject({ content: [{ name: 'unknown', result: { value: '(no output)' } }] })
  })

  it.each(['not-json', '[]', 'null', '123'])('handles invalid historical arguments %s', async args => {
    const previous = structuredClone(assistant())
    Object.assign(previous.content[2]!, { arguments: args })
    const result = await convert(requestOf({ messages: [previous] }))
    expect(result.messages[0]?.content[2]).toMatchObject({ input: {} })
  })

  it.each(['messages', 'generate-content'] as const)('ignores signatures from an unsupported %s replay version', async api => {
    const { model, provider } = requestOf()
    const previous = createAssistantMessage({
      content: [{ type: 'reasoning', text: 'think' }, { type: 'text', text: 'hi' }],
      source: { model, provider, replayState: { response: { kind: 'opencode-ai', version: 2, model, provider, api, stopReason: 'stop' },
        blocks: [{ type: 'reasoning', thinkingSignature: 'signed' }, { type: 'text' }] } },
    })
    const options = requestOf({ messages: [previous] })
    const warn = vi.fn()
    const result = await toContext(options, api, undefined, warn)
    expect(warn).toHaveBeenCalledWith('Unsupported replay version')
    expect(JSON.stringify(result.messages)).not.toContain('signed')
    expect(JSON.stringify((await toContext({ ...options, model: 'another' }, api)).messages)).not.toContain('signed')
  })

  it.each([null, {}, { response: { kind: 'opencode-ai', version: 99 } }, { response: {}, blocks: [] }])('degrades malformed replay %j', async replayState => {
    const previous = structuredClone(assistant())
    Object.assign(previous.source, { replayState })
    const warn = vi.fn()
    const result = await toContext(requestOf({ messages: [previous] }), 'chat-completions', undefined, warn)
    expect(warn).toHaveBeenCalledOnce()
    expect(result.messages[0]?.content[1]).toMatchObject({ text: 'checking' })
  })

  it.each([
    ['compatible-responses', 'openai'],
    ['compatible-responses', 'openai-compatible'],
    ['responses', 'openai'],
    ['responses', 'openai-compatible'],
  ] as const)('aligns %s replay native metadata from %s across transport keys', async (api, sourceKey) => {
    const { model, provider } = requestOf()
    const content = [
      { type: 'reasoning' as const, text: 'think' },
      { type: 'text' as const, text: 'checking' },
      { type: 'tool-call' as const, id: callId, name: 'lookup', arguments: '{"path":"a.txt"}' },
    ]
    const blocks = [
      { type: 'reasoning', native: { [sourceKey]: { itemId: 'rs_1', reasoningEncryptedContent: 'CIPHER_1' } } },
      { type: 'text', native: { [sourceKey]: { itemId: 'msg_1', phase: 'final_answer' } } },
      { type: 'tool-call', native: { [sourceKey]: { itemId: 'fc_1' } } },
    ]
    const previous = createAssistantMessage({
      content,
      source: { model, provider, replayState: { response: { kind: 'opencode-ai', version: 1, api, model, provider, contentKey: contentKey(content) }, blocks } },
    })
    const result = await toContext(requestOf({ messages: [previous] }), api)
    expect(result.messages[0]?.content).toMatchObject([
      { type: 'reasoning', native: { openai: blocks[0]!.native[sourceKey], 'openai-compatible': blocks[0]!.native[sourceKey] } },
      { type: 'text', native: { openai: blocks[1]!.native[sourceKey], 'openai-compatible': blocks[1]!.native[sourceKey] } },
      { type: 'tool-call', native: { openai: blocks[2]!.native[sourceKey], 'openai-compatible': blocks[2]!.native[sourceKey] } },
    ])
  })

  it.each(['text', 'images'] as const)('rejects unsupported history and deferred tools before I/O on the %s path', async mode => {
    for (const options of [
      requestOf({ messages: [{ role: 'developer', content: [], source: { kind: 'plugin', plugin: 'test' } } as never] }),
      requestOf({ messages: [{ role: 'unknown', content: [] } as never] }),
      requestOf({ messages: [user([{ type: 'tool-addition', toolName: 'lookup' }])] }),
      requestOf({ tools: [{ name: 'lookup', description: '', parameters: {}, deferLoading: true }] }),
    ]) {
      const access = images()
      await expect(Promise.resolve().then(() => mode === 'text' ? convert(options) : convert(options, access))).rejects.toMatchObject({ code: 'UNSUPPORTED_CONTENT' })
      expect(access.attachments.readImage).not.toHaveBeenCalled()
    }
  })
})

describe('image attachments and durable offloading', () => {
  const ref = (id = 1): ImageAttachmentRef => ({ attachmentId: AttachmentId('sha256:' + id.toString(16).padStart(64, '0')), mediaType: 'image/png', bytes: 3, width: 4096, height: 4096 })
  const user = (blocks: ContentBlock[]) => createUserMessage({ content: blocks, source: { kind: 'plugin', plugin: 'test' } })
  function fixture() {
    const read = vi.fn(async (attachment: ImageAttachmentRef) => ({
      ref: attachment, data: Uint8Array.of(1, 2, 3),
    }))
    return { read, access: images(read) }
  }

  it('invalidates the context measurement when an image is offloaded', () => {
    const image = ref()
    const estimate = (offloaded: boolean) => contextBudget(requestOf({ messages: [user([{ type: 'image', attachment: image, offloaded }])] })).tokens
    expect(estimate(true)).toBeLessThan(estimate(false))
  })

  it('prepares a repeated attachment once, preserving every occurrence', async () => {
    const { read, access } = fixture(), image = ref()
    const options = requestOf({ messages: [user([{ type: 'text', text: 'images' }, { type: 'image', attachment: image }, { type: 'image', attachment: image }])] })
    const result = await convert(options, access)
    expect(read).toHaveBeenCalledExactlyOnceWith(image, expect.any(AbortSignal))
    const content = result.messages[0]!.content
    const assets = content.flatMap(block => block.type === 'media' ? [block.media] : [])
    expect(assets.map(asset => asset.source.type)).toEqual(['bytes', 'bytes'])
    expect(assets.map(asset => asset.inline()?.dataUrl)).toEqual(['data:image/png;base64,AQID', 'data:image/png;base64,AQID'])
    expect(JSON.stringify(content)).toContain(image.attachmentId)
  })

  it('converts images in an independent tool result and retains its call identity', async () => {
    const { read, access } = fixture(), image = ref()
    const context = await convert(requestOf({ messages: [createToolResultMessage({ callId: ToolCallId('image-tool'), content: [{ type: 'image', attachment: image }], isError: false })] }), access)
    expect(read).toHaveBeenCalledOnce()
    expect(context.messages[0]).toMatchObject({ role: 'tool', content: [{ id: 'image-tool', result: { type: 'content', value: [{ type: 'text' }, { type: 'file', uri: 'data:image/png;base64,AQID' }] } }] })
  })

  it('projects durable offloaded occurrences to text and reads only retained attachments', async () => {
    const { read, access } = fixture(), old = ref(), recent = ref(2)
    const context = await convert(requestOf({ messages: [user([{ type: 'image', attachment: old, offloaded: true }, { type: 'image', attachment: recent }])] }), access)
    expect(read).toHaveBeenCalledExactlyOnceWith(recent, expect.any(AbortSignal))
    expect(JSON.stringify(context.messages)).toContain(old.attachmentId)
    expect((context.messages[0]!.content as any[]).filter(block => block.type === 'media')).toHaveLength(1)
  })

  it('does not read offloaded images and rejects retained images without attachment access', async () => {
    const { read, access } = fixture(), image = ref()
    const options = requestOf({ messages: [user([{ type: 'image', attachment: image, offloaded: true }])] })
    const context = await convert(options, access)
    expect(read).not.toHaveBeenCalled()
    expect(context.messages[0]!.content).toMatchObject([{ type: 'text' }])
    await expect(convert(requestOf({ messages: [user([{ type: 'image', attachment: image }])] }))).rejects.toThrow(/attachment access/)
  })

  it('cancels unfinished image reads on the first failure and never starts queued ones', async () => {
    const error = new Error('failed image')
    const stalled = new Promise<never>(() => {})
    const signals: AbortSignal[] = []
    const readImage = vi.fn(async (image: ImageAttachmentRef, signal: AbortSignal) => {
      signals.push(signal)
      if (image.attachmentId === ref(1).attachmentId) throw error
      return stalled
    })
    const options = requestOf({ messages: [user(Array.from({ length: 6 }, (_, index) => ({
      type: 'image', attachment: ref(index + 1),
    })))] })
    await expect(convert(options, images(readImage))).rejects.toBe(error)
    expect(readImage).toHaveBeenCalledTimes(4)
    expect(signals.every(signal => signal.aborted && signal.reason === error)).toBe(true)
  })

  it('bounds concurrent image preparation inside one request and observes cancellation', async () => {
    const { read, access } = fixture(), gate = Promise.withResolvers<void>()
    const normal = read.getMockImplementation()!
    let active = 0, peak = 0
    read.mockImplementation(async image => { active++; peak = Math.max(peak, active); await gate.promise; active--; return normal(image) })
    const options = requestOf({ messages: [user(Array.from({ length: 9 }, (_, index) => ({ type: 'image', attachment: ref(index + 1) })))] })
    const pending = convert(options, access)
    await vi.waitFor(() => { expect(read).toHaveBeenCalledTimes(4) })
    gate.resolve()
    await pending
    expect(peak).toBe(4)
    expect(read).toHaveBeenCalledTimes(9)
    const started = Promise.withResolvers<void>(), controller = new AbortController()
    read.mockImplementationOnce(async () => { started.resolve(); return new Promise(() => {}) })
    const cancelled = convert({ ...requestOf({ messages: [user([{ type: 'image', attachment: ref() }])] }), signal: controller.signal }, access)
    const outcome = cancelled.catch(error => error)
    await started.promise
    controller.abort(new Error('cancel image read'))
    expect(await outcome).toBe(controller.signal.reason)
  })
})

describe('context budget replay anchors', () => {
  const { model, provider } = requestOf()
  const content = [{ type: 'text' as const, text: 'answer' }]
  const usage = { input: 1_779, output: 1_487, cacheRead: 797_440, cacheWrite: 0, totalTokens: 800_706 }
  const user = (length: number) => createUserMessage({
    content: [{ type: 'text', text: 'u'.repeat(length) }], source: { kind: 'plugin', plugin: 'test' },
  })
  const assistant = (contextChars: number | undefined, text = 'answer') => createAssistantMessage({
    content: [{ type: 'text', text }],
    source: {
      model, provider,
      replayState: {
        response: {
          kind: 'opencode-ai', version: 1, api: 'chat-completions', model, provider,
          contentKey: contentKey(content), usage,
          ...(contextChars === undefined ? {} : { contextChars }),
        },
        blocks: [{ type: 'text' }],
      },
    },
  })
  const budget = (messages: GenerateOptions['messages']) => contextBudget(requestOf({ system: '', tools: [], messages }))

  it('keeps the last measured usage when tool-result pruning shrinks earlier content', () => {
    // Recorded anchor: 1_942_408 chars / 800_706 tokens. The pruner removes
    // 43_975 chars and a 601-char tool result is appended: 1_899_034 chars.
    // The plain chars/4 fallback (474_759) underestimates the prompt by
    // 315_104 tokens; the anchor-projected estimate stays at 789_863 tokens.
    const afterPrune = budget([user(1_898_425), assistant(1_942_408), user(601)])
    expect(afterPrune).toEqual({ chars: 1_899_034, tokens: 789_863 })
    // Two new user messages (+332 chars) before the next retry.
    expect(budget([user(1_898_425), assistant(1_942_408), user(601), user(332)]))
      .toEqual({ chars: 1_899_366, tokens: 789_946 })
  })

  it('keeps the original estimate when the recorded anchor still matches', () => {
    expect(budget([user(1_942_400), assistant(1_942_408)])).toEqual({ chars: 1_942_408, tokens: 800_706 })
  })

  it.each([
    ['an edited assistant response', () => [user(1_942_400), assistant(1_942_408, 'edited answer')] as GenerateOptions['messages']],
    ['a legacy record without contextChars', () => [user(1_942_400), assistant(undefined)] as GenerateOptions['messages']],
  ])('falls back to char density for %s', (_label, messages) => {
    const result = budget(messages())
    expect(result.tokens).toBe(Math.ceil(result.chars / 4))
  })

  it('does not let the anchor projection undercut the char-density floor', () => {
    const low = createAssistantMessage({
      content: [{ type: 'text', text: 'answer' }],
      source: {
        model, provider,
        replayState: {
          response: {
            kind: 'opencode-ai', version: 1, api: 'chat-completions', model, provider,
            contentKey: contentKey(content), usage: { ...usage, totalTokens: 1_000 }, contextChars: 1_942_408,
          },
          blocks: [{ type: 'text' }],
        },
      },
    })
    expect(budget([user(1_898_425), low, user(601)])).toEqual({ chars: 1_899_034, tokens: 474_759 })
  })
})
