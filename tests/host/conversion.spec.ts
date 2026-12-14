import { vi, describe, expect, it } from 'vitest'
import {
  AttachmentId,
  ImageVariantId,
  type AttachmentStore,
  type ImageAttachmentRef,
} from '@deepseek-ai/dsh-attachment'
import {
  createAssistantMessage,
  createSystemMessage,
  createUserMessage,
  createToolResultMessage,
  LlmError,
  ToolCallId,
  type ContentBlock,
} from '@deepseek-ai/dsh-llm'
import { AIError, Message, type StreamEvent, type Usage } from '@opencode/ai'
import { mapUsage, toContext, toStreamChunks } from '../../src/host/llm/conversion.ts'
import type { ImageRequestContext } from '../../src/host/llm/images.ts'
import { contextBudget } from '../../src/host/llm/replay.ts'
import { requestOf } from '../support/host.ts'

const convert = (options: ReturnType<typeof requestOf>, access?: ImageRequestContext) =>
  toContext(options, 'openai-completions', access)

describe('OpenCode stream outcomes', () => {
  async function chunks(...events: unknown[]) {
    async function* stream() { yield* events as StreamEvent[] }
    return Array.fromAsync(toStreamChunks(stream(), 'openai-completions', { model: 'test', provider: 'dsh-opencode-go', apiKey: 'fixture-key' }))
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
    [new Error('HTTP 401'), 'AUTH'],
    [new Error('socket terminated'), 'TRANSPORT'],
  ] as const)('prefers typed stream failures to message heuristics for %s', async (error, code) => {
    async function* failed(): AsyncGenerator<StreamEvent> { throw error }
    const events = await Array.fromAsync(toStreamChunks(failed(), 'openai-completions', { model: 'test', provider: 'dsh-opencode-go', apiKey: 'fixture-key' }))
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
})

describe('current history roles and durable replay', () => {
  const callId = ToolCallId('lookup-1')
  const user = (content: ContentBlock[]) => createUserMessage({ content, source: { kind: 'plugin', plugin: 'conversion-test' } })
  const assistant = () => createAssistantMessage({
    content: [{ type: 'reasoning', text: 'think' }, { type: 'text', text: 'checking' }, { type: 'tool-call', id: callId, name: 'lookup', arguments: '{"path":"a.txt"}' }],
    source: { provider: 'dsh-opencode-go', model: 'deepseek-v4.1-flash' },
  })
  const images = (): ImageRequestContext => ({ attachments: { readImageRequest: vi.fn() } as unknown as AttachmentStore, resolveImageAccess: () => undefined })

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

  it.each(['anthropic-messages', 'google-generative-ai'] as const)('recovers portable %s signatures from legacy v2 history', async api => {
    const { model, provider } = requestOf()
    const previous = createAssistantMessage({
      content: [{ type: 'reasoning', text: 'think' }, { type: 'text', text: 'hi' }],
      source: { model, provider, replayState: { response: { kind: 'pi-ai', version: 2, model, provider, api, stopReason: 'stop' },
        blocks: [{ type: 'reasoning', thinkingSignature: 'signed' }, { type: 'text' }] } },
    })
    const options = requestOf({ messages: [previous] })
    expect(JSON.stringify((await toContext(options, api)).messages)).toContain('signed')
    expect(JSON.stringify((await toContext({ ...options, model: 'another' }, api)).messages)).not.toContain('signed')
  })

  it.each([null, {}, { response: { kind: 'pi-ai', version: 99 } }, { response: {}, blocks: [] }])('degrades malformed replay %j', async replayState => {
    const previous = structuredClone(assistant())
    Object.assign(previous.source, { replayState })
    const warn = vi.fn()
    const result = await toContext(requestOf({ messages: [previous] }), 'openai-completions', undefined, warn)
    expect(warn).toHaveBeenCalledOnce()
    expect(result.messages[0]?.content[1]).toMatchObject({ text: 'checking' })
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
      expect(access.attachments.readImageRequest).not.toHaveBeenCalled()
    }
  })
})

describe('request-local image budgets and durable offloading', () => {
  const ref = (id = 1): ImageAttachmentRef => ({ attachmentId: AttachmentId('sha256:' + id.toString(16).padStart(64, '0')), mediaType: 'image/png', bytes: 3, width: 4096, height: 4096 })
  const user = (blocks: ContentBlock[]) => createUserMessage({ content: blocks, source: { kind: 'plugin', plugin: 'test' } })
  function fixture() {
    const read = vi.fn(async (attachment: ImageAttachmentRef) => ({
      variantId: ImageVariantId('sha256:' + 'b'.repeat(64)), attachment, data: Uint8Array.of(1, 2, 3), bytes: 3,
      mediaType: attachment.mediaType, width: 2048, height: 2048, depth: 'uchar' as const, space: 'srgb' as const, hasAlpha: true,
    }))
    return { read, access: { attachments: { readImageRequest: read } as unknown as AttachmentStore, resolveImageAccess: () => undefined } satisfies ImageRequestContext }
  }

  it('invalidates the context measurement when an image is offloaded', () => {
    const image = ref()
    const key = (offloaded: boolean) => contextBudget(requestOf({ messages: [user([{ type: 'image', attachment: image, offloaded }])] })).key
    expect(key(true)).not.toBe(key(false))
  })

  it('prepares a repeated attachment once, preserving every occurrence and the configured normalization target', async () => {
    const { read, access } = fixture(), image = ref()
    const options = requestOf({ messages: [user([{ type: 'text', text: 'images' }, { type: 'image', attachment: image }, { type: 'image', attachment: image }])] })
    const result = await convert(options, { ...access, requestImagePolicy: { maxPixels: 1024 * 1024, maxBytes: 1024 } })
    expect(read).toHaveBeenCalledExactlyOnceWith(image, {
      width: 1024,
      height: 1024,
      maxImageBytes: 1024,
      imageTargetBytes: 1024,
    }, expect.any(AbortSignal))
    const content = result.messages[0]!.content as any[]
    expect(content.filter(block => block.type === 'media').map(block => block.media.source.data)).toEqual(['AQID', 'AQID'])
    expect(JSON.stringify(content)).toContain(image.attachmentId)
  })

  it('converts images in an independent tool result and retains its call identity', async () => {
    const { read, access } = fixture(), image = ref()
    const context = await convert(requestOf({ messages: [createToolResultMessage({ callId: ToolCallId('image-tool'), content: [{ type: 'image', attachment: image }], isError: false })] }), access)
    expect(read).toHaveBeenCalledOnce()
    expect(context.messages[0]).toMatchObject({ role: 'tool', content: [{ id: 'image-tool', result: { type: 'content', value: [{ type: 'text' }, { type: 'file', uri: 'data:image/png;base64,AQID' }] } }] })
  })

  it('requests count offloading before reading attachments and never edits the original history', async () => {
    const { read, access } = fixture(), image = ref()
    const options = requestOf({ messages: [user([{ type: 'image', attachment: image }, { type: 'image', attachment: image }])] })
    await expect(convert(options, { ...access, maxImages: 1 })).rejects.toMatchObject({ code: 'IMAGE_OFFLOAD_REQUIRED', failure: { offloadImages: 1 } })
    expect(read).not.toHaveBeenCalled()
    expect(options.messages[0]!.content.every(block => !('offloaded' in block))).toBe(true)
  })

  it('keeps encoded bytes exactly at the cap and requests the oldest occurrence when the cap is exceeded', async () => {
    const { read, access } = fixture(), image = ref()
    const options = requestOf({ messages: [user([{ type: 'image', attachment: image }, { type: 'image', attachment: image }])] })
    await expect(convert(options, { ...access, maxRequestImageBytes: 8 })).resolves.toBeDefined()
    expect(read).toHaveBeenCalledTimes(1)
    await expect(convert(options, { ...access, maxRequestImageBytes: 7 })).rejects.toMatchObject({ code: 'IMAGE_OFFLOAD_REQUIRED', failure: { offloadImages: 1 } })
  })

  it('projects durable offloaded occurrences to text and reads only retained attachments', async () => {
    const { read, access } = fixture(), old = ref(), recent = ref(2)
    const context = await convert(requestOf({ messages: [user([{ type: 'image', attachment: old, offloaded: true }, { type: 'image', attachment: recent }])] }), { ...access, maxImages: 1 })
    expect(read).toHaveBeenCalledExactlyOnceWith(recent, expect.any(Object), expect.any(AbortSignal))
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
    const readImageRequest = vi.fn(async (image: ImageAttachmentRef, _policy: unknown, signal: AbortSignal) => {
      signals.push(signal)
      if (image.attachmentId === ref(1).attachmentId) throw error
      return stalled
    })
    const options = requestOf({ messages: [user(Array.from({ length: 6 }, (_, index) => ({
      type: 'image', attachment: ref(index + 1),
    })))] })
    await expect(convert(options, {
      attachments: { readImageRequest } as unknown as AttachmentStore, resolveImageAccess: () => undefined,
    })).rejects.toBe(error)
    expect(readImageRequest).toHaveBeenCalledTimes(4)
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
