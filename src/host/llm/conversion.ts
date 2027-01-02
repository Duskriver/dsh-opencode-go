import { gatewayFailure, type GatewayDiagnostics } from './errors.ts'
import { hasPositiveUsage } from './failover.ts'
import { GeminiSegments, contentKey, contentChars, record, sanitizeReplayNative, type Segment } from './replay.ts'
import {
  LlmError,
  type Message as HistoryMessage,
  type ReplayEnvelope,
  type RequestMessage as Message,
  contentHasImage,
  requestImageHandleText,
  type ContentBlock,
  type GenerateOptions,
  type ImageAttachmentAccessResolver,
  type ToolCallId,
  EMPTY_RESPONSE_CODE,
  type FinishReason,
  type StreamChunk,
  type TokenUsage,
} from '@deepseek-ai/dsh-llm'
import { extractTextContent } from '@deepseek-ai/dsh-llm/message'
import {
  Message as AIMessage,
  Media,
  tool,
  type AssistantMessage,
  type MediaPart,
  type TextPart,
  type StreamEvent,
  type Usage,
} from '@opencode/ai'
import type { Api } from './directory.ts'
import type { RequestImage } from './image-policy.ts'
import type { AttachmentId } from '@deepseek-ai/dsh-attachment'
import { brandString } from '@deepseek-ai/dsh-brand'
import { prepareMessageImages, type ImageRequestContext } from './images.ts'

function parseArguments(raw: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(raw)
    if (record(value)) return value
  } catch {}
  return {}
}

type ReplayPart = { segments?: Segment[]; type: string; native?: Extract<AssistantMessage['content'][number], { type: 'text' }>['native']; encrypted?: string }

function replayNative(api: Api, native: ReplayPart['native']): ReplayPart['native'] {
  if (!native || (api !== 'compatible-responses' && api !== 'responses')) return native
  const metadata = native['openai-compatible'] ?? native.openai
  if (!metadata) return native
  return {
    ...native,
    openai: native.openai ?? metadata,
    'openai-compatible': native['openai-compatible'] ?? metadata,
  }
}

function replayApiCompatible(saved: unknown, current: Api): boolean {
  if (saved === current) return true
  const responsesFamily = (api: unknown) => api === 'responses' || api === 'compatible-responses'
  return responsesFamily(saved) && responsesFamily(current)
}

function replayBlocks(message: HistoryMessage, api: Api, options: GenerateOptions, warn?: (reason: string) => void): ReplayPart[] {
  const source = message.source
  if (source.kind !== 'model' || source.replayState === undefined) return []
  const degrade = (reason: string): [] => { warn?.(reason); return [] }
  if (!record(source.replayState)) return degrade('Invalid replay envelope')
  const { response, blocks } = source.replayState
  if (!record(response) || !Array.isArray(blocks)) return degrade('Invalid replay envelope')
  if (response.provider !== source.provider || response.model !== source.model) return degrade('Replay provider or model mismatch')
  if (source.model !== options.model || source.provider !== options.provider || !replayApiCompatible(response.api, api)) return []
  if (response.kind !== 'opencode-ai' || response.version !== 1) return degrade('Unsupported replay version')
  if (blocks.length !== message.content.length || !blocks.every((part, index) =>
    record(part) && part.type === message.content[index]?.type
      && (part.segments === undefined || Array.isArray(part.segments) && part.segments.every((piece: unknown) =>
        record(piece) && typeof piece.length === 'number' && Number.isSafeInteger(piece.length) && piece.length >= 0
          && (piece.signature === undefined || typeof piece.signature === 'string')))
      && (part.encrypted === undefined || typeof part.encrypted === 'string')
      && (part.native === undefined || record(part.native) && Object.values(part.native).every(record)))) {
    return degrade('Replay blocks do not match assistant content')
  }
  if (response.contentKey !== contentKey(message.content)) return degrade('Edited assistant content')
  return blocks as ReplayPart[]
}

function replayState(message: AssistantMessage, api: Api, model: string, provider: string, segments: GeminiSegments,
  inputChars: number | undefined, output: readonly ContentBlock[], usage?: TokenUsage,
): ReplayEnvelope {
  return {
    response: { kind: 'opencode-ai', version: 1, api, model, provider, contentKey: contentKey(output),
      ...(usage?.totalTokens && inputChars !== undefined ? {
        usage: { input: usage.inputTokens, output: usage.outputTokens, cacheRead: usage.cacheReadTokens ?? 0,
          cacheWrite: usage.cacheWriteTokens ?? 0, totalTokens: usage.totalTokens },
        contextChars: inputChars + contentChars(output),
      } : {}),
    },
    blocks: message.content.map((part, index) => {
      const partSegments = segments.forBlock(index, part.type)
      const native = 'native' in part ? sanitizeReplayNative(part.native) : undefined
      return {
        type: part.type,
        ...(partSegments && { segments: partSegments }),
        ...(native && { native }),
        ...(part.type === 'reasoning' && part.encrypted !== undefined && { encrypted: part.encrypted }),
      }
    }),
  }
}

function assertSupportedHistory(messages: readonly Message[]): void {
  for (const message of messages) {
    if ((message as { role: string }).role === 'developer') throw new LlmError('Developer messages are not supported yet', 'UNSUPPORTED_CONTENT')
    if (!['system', 'user', 'assistant', 'tool'].includes((message as { role: string }).role)) {
      throw new LlmError(`Unsupported message role: ${message.role}`, 'UNSUPPORTED_CONTENT')
    }
    if ((message.content as readonly { type: string }[]).some(block => block.type === 'tool-addition' || block.type === 'tool-removal')) {
      throw new LlmError('Tool-change blocks require developer role', 'UNSUPPORTED_CONTENT')
    }
    if (message.role !== 'user' && message.role !== 'tool' && contentHasImage(message.content)) {
      throw new LlmError(
        `OpenCode cannot represent an image in an in-history ${message.role} message`,
        'UNSUPPORTED_CONTENT',
      )
    }
  }
}

function userContent(
  blocks: readonly ContentBlock[],
  requestImages: ReadonlyMap<AttachmentId, RequestImage | null>,
  resolveImageAccess: ImageAttachmentAccessResolver,
): string | (TextPart | MediaPart)[] {
  if (!contentHasImage(blocks)) return extractTextContent(blocks)
  const content: (TextPart | MediaPart)[] = []
  for (const block of blocks) {
    switch (block.type) {
      case 'text':
        if (block.text.length > 0) content.push({ type: 'text', text: block.text })
        break
      case 'image': {
        const version = requestImages.get(block.attachment.attachmentId)!
        content.push({
          type: 'text',
          text: requestImageHandleText(block.attachment, version, resolveImageAccess(block.attachment)),
        })
        content.push({ type: 'media', media: Media.bytes(version.data, version.mediaType) })
        break
      }
      default:
        break
    }
  }
  return content
}

interface SystemPromptSplit {
  systemPrompt: string | undefined
  messages: readonly Message[]
}

// DSH emits each system section and update notice as a separate text block.
function systemText(content: readonly ContentBlock[]): string {
  return extractTextContent(content, { separator: '\n\n', trim: true })
}

function splitSystemPrompt(options: GenerateOptions): SystemPromptSplit {
  if (options.system !== undefined) return { systemPrompt: options.system, messages: options.messages }
  const [first, ...rest] = options.messages
  if (first?.role !== 'system') return { systemPrompt: undefined, messages: options.messages }
  const text = systemText(first.content)
  return { systemPrompt: text.length > 0 ? text : undefined, messages: rest }
}

export interface InferenceContext {
  messages: AIMessage[]
  system?: string
  tools?: ReturnType<typeof tool>[]
}

export async function toContext(options: GenerateOptions, api: Api, images?: ImageRequestContext, warn?: (reason: string) => void): Promise<InferenceContext> {
  if ((options.tools as readonly { deferLoading?: unknown }[] | undefined)?.some(tool => tool.deferLoading === true)) {
    throw new LlmError('Deferred tool loading is not supported yet', 'UNSUPPORTED_CONTENT')
  }
  assertSupportedHistory(options.messages)
  const split = splitSystemPrompt(options)
  const { exactMessages, requestImages, resolveImageAccess } = await prepareMessageImages(split.messages, images, options.signal)
  const messages: AIMessage[] = []
  const toolNames = new Map<string, string>()
  for (const message of exactMessages) {
    if (message.role === 'system') {
      const text = systemText(message.content)
      if (text) messages.push(AIMessage.user(text))
      continue
    }
    if (message.role === 'assistant') {
      const metadata = replayBlocks(message, api, options, warn)
      const parts: AssistantMessage['content'][number][] = []
      message.content.forEach((block, index) => {
        const { native: rawNative, encrypted, segments } = metadata[index] ?? {}
        const native = replayNative(api, rawNative)
        if (api === 'generate-content' && segments && (block.type === 'text' || block.type === 'reasoning')
          && segments.reduce((n, part) => n + part.length, 0) === block.text.length) {
          let start = 0
          for (const { length, signature } of segments) {
            parts.push({ type: block.type, text: block.text.slice(start, start + length),
              native: signature ? { google: { thoughtSignature: signature } } : undefined })
            start += length
          }
          return
        }
        switch (block.type) {
          case 'text':
            // An empty text block alongside tool-calls becomes content: "" on
            // the wire, which OpenAI-compatible providers reject (messages[].content
            // must be a string, non-empty content array, or null). Omit it so the
            // adapter serializes content: null when tool_calls exist (M-1294).
            // Google APIs keep replay signatures on text parts, so preserve
            // empty blocks there instead of dropping the signature.
            if (block.text.length > 0 || api === 'generate-content' || api === 'interactions') {
              parts.push({ type: 'text', text: block.text, native })
            }
            break
          case 'reasoning': parts.push({ type: 'reasoning', text: block.text, native, encrypted }); break
          case 'tool-call':
            toolNames.set(block.id, block.name)
            parts.push({ type: 'tool-call', name: block.name, id: block.id, input: parseArguments(block.arguments), native })
            break
        }
      })
      if (parts.length) messages.push(AIMessage.assistant(parts))
      continue
    }
    const content = userContent(message.content, requestImages, resolveImageAccess)
    if (message.role === 'tool') {
      const args = { id: message.toolCallId, name: toolNames.get(message.toolCallId) ?? 'unknown' }
      messages.push(typeof content === 'string'
        ? AIMessage.tool({ ...args, resultType: message.isError ? 'error' : 'text', result: content || '(no output)' })
        : AIMessage.tool({ ...args, resultType: 'content', result: content.map(part => part.type === 'text' ? part
          : { type: 'file', mime: part.media.mediaType, uri: part.media.inline()!.dataUrl }) }))
    } else {
      messages.push(AIMessage.user(content))
    }
  }
  const tools = options.tools?.map(({ name, description, parameters }) => tool({ name, description, input: parameters }))
  return { system: split.systemPrompt, messages, tools }
}

export function mapUsage(usage: Usage): TokenUsage {
  const read = usage.cacheReadInputTokens ?? 0
  const write = usage.cacheWriteInputTokens ?? 0
  return {
    inputTokens: usage.nonCachedInputTokens ?? Math.max(0, (usage.inputTokens ?? 0) - read - write),
    outputTokens: usage.outputTokens ?? 0,
    totalTokens: usage.totalTokens ?? (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0),
    ...(read && { cacheReadTokens: read }),
    ...(write && { cacheWriteTokens: write }),
    ...(usage.reasoningTokens && { reasoningTokens: usage.reasoningTokens }),
  }
}

const MIN_ANSWER_ALLOWANCE = 1_024

type Finish = Extract<StreamEvent, { type: 'finish' }>

const VISIBLE_CHAR = /[^\s\p{Default_Ignorable_Code_Point}]/u

function mapStopReason(
  event: Finish, output: readonly ContentBlock[], model: string, contextWindow?: number, reservedMaxTokens?: number,
): FinishReason {
  switch (event.reason) {
    case 'stop':
    case 'tool-calls':
      // DSH only receives streamed blocks. The SDK finish summary cannot supply missing output.
      if (output.some(block => block.type === 'tool-call')) return { kind: 'tool-calls' }
      if (output.some(block => block.type === 'text' && VISIBLE_CHAR.test(block.text))) return { kind: 'stop' }
      return {
        kind: 'error',
        failure: {
          message: `model "${model}" stopped without an answer or tool call`,
          code: EMPTY_RESPONSE_CODE,
        },
      }
    case 'length':
      if (!event.message?.content.length) {
        const raiseOutputLimit = reservedMaxTokens !== undefined
          && (reservedMaxTokens <= MIN_ANSWER_ALLOWANCE || (event.usage?.outputTokens ?? 0) >= reservedMaxTokens)
        return {
          kind: 'error',
          failure: {
            message: raiseOutputLimit
              ? `model "${model}" produced no content at its ${reservedMaxTokens}-token output`
                + ' allowance. Retry with a larger output allowance'
              : `model "${model}" produced no content at the output cap`
                + `${contextWindow === undefined ? '' : ` in a ${contextWindow}-token window`}`
                + '. The prompt may leave too little room for an answer. Compact the context (/compact), then retry',
            code: 'INVALID_REQUEST',
          },
        }
      }
      return { kind: 'max-tokens' }
    case 'content-filter':
      return {
        kind: 'error',
        failure: {
          code: 'CONTENT_REFUSED',
          message: `model "${model}" refused to complete the request due to content filtering`,
        },
      }
    default: return { kind: 'error', failure: { code: 'AI_ERROR', message: 'OpenCode stream ended with ' + event.reason } }
  }
}

export async function* toStreamChunks(
  events: AsyncIterable<StreamEvent>, api: Api | (() => Api),
  diagnostics: GatewayDiagnostics & { signal?: AbortSignal; inputChars?: number },
): AsyncGenerator<StreamChunk> {
  const { model, provider, signal, contextWindow, reservedMaxTokens, inputChars } = diagnostics
  const segments = new GeminiSegments()
  const output: ContentBlock[] = []
  const active = new Map<string, { index: number; text: string }>()
  const started = (key: string, event: StreamEvent['type']) => {
    const part = active.get(key)
    if (!part) throw LlmError.fromFailure({
      code: 'STREAM_PROTOCOL_ERROR', message: `OpenCode stream received ${event} without its start event`,
    })
    return part
  }
  let next = 0
  let invalidToolName: string | undefined
  try {
    for await (const event of events) {
      switch (event.type) {
        case 'raw': segments.collect(event.data); break
        case 'text-start':
        case 'reasoning-start':
        case 'tool-input-start': {
          const blockType = event.type === 'text-start' ? 'text' : event.type === 'reasoning-start' ? 'reasoning' : 'tool-call'
          const index = next++
          active.set(blockType + event.id, { index, text: '' })
          yield { type: 'block-start', index, blockType }
          if (event.type === 'tool-input-start') {
            yield { type: 'tool-call-delta', index, id: brandString<ToolCallId>(event.id), name: event.name, argumentsDelta: '' }
          }
          break
        }
        case 'text-delta':
        case 'reasoning-delta':
        case 'text-end':
        case 'reasoning-end': {
          const type = event.type === 'text-delta' || event.type === 'text-end' ? 'text' : 'reasoning'
          const key = type + event.id
          const part = started(key, event.type)
          if (event.type === 'text-end' || event.type === 'reasoning-end') {
            active.delete(key)
            const block = output[part.index] = { type, text: event.text ?? part.text }
            yield { type: 'block-end', index: part.index, block }
          } else {
            part.text += event.text
            yield { type: event.type, index: part.index, text: event.text }
          }
          break
        }
        case 'tool-input-delta': {
          const part = started('tool-call' + event.id, event.type)
          part.text += event.text
          yield { type: 'tool-call-delta', index: part.index, id: brandString<ToolCallId>(event.id), argumentsDelta: event.text }
          break
        }
        case 'tool-call': {
          const part = active.get('tool-call' + event.id)
          active.delete('tool-call' + event.id)
          const index = part?.index ?? next++
          const id = brandString<ToolCallId>(event.id)
          const args = JSON.stringify(event.input) ?? '{}'
          if (!part) yield { type: 'block-start', index, blockType: 'tool-call' }
          if (!part?.text) yield { type: 'tool-call-delta', index, id, name: event.name, argumentsDelta: args }
          const block = output[index] = { type: 'tool-call', id, name: event.name, arguments: args }
          yield { type: 'block-end', index, block }
          break
        }
        case 'tool-input-error': {
          active.delete('tool-call' + event.id)
          invalidToolName ??= event.name
          break
        }
        case 'finish': {
          const reason: FinishReason = invalidToolName !== undefined
            ? {
                kind: 'error',
                failure: {
                  code: 'INVALID_TOOL_ARGUMENTS',
                  message: `model "${model}" emitted invalid JSON arguments for tool "${invalidToolName}"`,
                },
              }
            : mapStopReason(event, output, model, contextWindow, reservedMaxTokens)
          if (reason.kind === 'error') reason.failure = gatewayFailure(diagnostics, LlmError.fromFailure(reason.failure))
          const usage = event.usage && mapUsage(event.usage)
          if (usage && (reason.kind !== 'error' || hasPositiveUsage(usage))) yield { type: 'usage', usage }
          const actualApi = typeof api === 'function' ? api() : api
          yield {
            type: 'finish',
            reason,
            ...(invalidToolName === undefined && event.message && {
              replayState: replayState(event.message, actualApi, model, provider, segments, inputChars, output, usage),
            }),
          }
          return
        }
      }
    }
    throw new LlmError('OpenCode stream ended without finish', 'STREAM_CLOSED')
  } catch (error) {
    signal?.throwIfAborted()
    yield { type: 'finish', reason: { kind: 'error', failure: gatewayFailure(diagnostics, error) } }
  }
}
