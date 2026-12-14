import { GeminiSegments, contentKey, usageKey, record, type Segment } from './replay.ts'
import {
  LlmError,
  type Message as HistoryMessage,
  type ReplayEnvelope,
  requiredImageOffload,
  projectOffloadedImages,
  IMAGE_OFFLOAD_REQUIRED_CODE,
  type RequestMessage as Message,
  contentHasImage,
  offloadedImageText,
  requestImageHandleText,
  type ContentBlock,
  type GenerateOptions,
  type ImageAttachmentAccessResolver,
  type ToolCallId,
  CONTEXT_WINDOW_EXCEEDED_CODE,
  EMPTY_RESPONSE_CODE,
  isContextWindowExceededError,
  isQuotaExceededError,
  QUOTA_EXCEEDED_CODE,
  type FinishReason,
  type StreamChunk,
  type TokenUsage,
} from '@deepseek-ai/dsh-llm'
import { AIError, Message as AIMessage, Media, tool, type AssistantMessage, type StreamEvent, type Usage } from '@opencode/ai'
import type { Api } from '../../shared/sdk-types.ts'
import {
  type ImageAttachmentRef,
  type AttachmentId,
  type AttachmentStore,
  type ImageRequestTarget,
  type RequestImageAttachment,
  requestImageDimensions,
} from '@deepseek-ai/dsh-attachment'
import { brandString } from '@deepseek-ai/dsh-brand'
import { DEFAULT_REQUEST_IMAGE_MAX_BYTES, DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET } from '../../shared/contracts.ts'
import { waitWithSignal } from '../transport.ts'

interface TextContent { type: 'text'; text: string }
interface ImageContent { type: 'image'; data: string; mimeType: string }

function parseArguments(raw: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(raw)
    if (record(value)) return value
  } catch {}
  return {}
}

type ReplayPart = { segments?: Segment[]; type: string; native?: Extract<AssistantMessage['content'][number], { type: 'text' }>['native']; encrypted?: string }

function replayBlocks(message: HistoryMessage, api: Api, options: GenerateOptions, warn?: (reason: string) => void): ReplayPart[] {
  const source = message.source
  if (source.kind !== 'model' || source.replayState === undefined) return []
  const degrade = (reason: string): [] => { warn?.(reason); return [] }
  if (!record(source.replayState)) return degrade('Invalid replay envelope')
  const { response, blocks } = source.replayState
  if (!record(response) || !Array.isArray(blocks)) return degrade('Invalid replay envelope')
  if (response.provider !== source.provider || response.model !== source.model) return degrade('Replay provider or model mismatch')
  if (source.model !== options.model || source.provider !== options.provider || response.api !== api) return []
  const legacy = response.kind === 'pi-ai' && response.version === 2
  if (!legacy && !(response.kind === 'opencode-ai' && response.version === 1)) return degrade('Unsupported replay version')
  if (blocks.length !== message.content.length || !blocks.every((part, index) =>
    record(part) && part.type === message.content[index]?.type
      && (part.segments === undefined || Array.isArray(part.segments) && part.segments.every((piece: unknown) =>
        record(piece) && typeof piece.length === 'number' && Number.isSafeInteger(piece.length) && piece.length >= 0
          && (piece.signature === undefined || typeof piece.signature === 'string')))
      && (part.encrypted === undefined || typeof part.encrypted === 'string')
      && (part.native === undefined || record(part.native) && Object.values(part.native).every(record)))) {
    return degrade('Replay blocks do not match assistant content')
  }
  if (!legacy && response.contentKey !== contentKey(message.content)) return degrade('Edited assistant content')
  if (!legacy) return blocks as ReplayPart[]
  // Only portable signatures can be recovered from the previous provider's opaque state.
  return blocks.map((part): ReplayPart => {
    if (api === 'anthropic-messages' && part.type === 'reasoning' && typeof part.thinkingSignature === 'string') {
      return part.redacted ? { type: part.type, native: { anthropic: { data: part.thinkingSignature } } }
        : { type: part.type, encrypted: part.thinkingSignature }
    }
    const signature = part.thoughtSignature ?? part.thinkingSignature ?? part.textSignature
    if (api === 'google-generative-ai' && typeof signature === 'string') {
      return { type: part.type, native: { google: { thoughtSignature: signature } } }
    }
    return { type: part.type }
  })
}

function replayState(message: AssistantMessage, api: Api, model: string, provider: string, segments: GeminiSegments,
  key: string | undefined, output: readonly ContentBlock[], usage?: TokenUsage,
): ReplayEnvelope {
  return {
    response: { kind: 'opencode-ai', version: 1, api, model, provider, contentKey: contentKey(output),
      ...(usage?.totalTokens && key ? {
        usage: { input: usage.inputTokens, output: usage.outputTokens, cacheRead: usage.cacheReadTokens ?? 0,
          cacheWrite: usage.cacheWriteTokens ?? 0, totalTokens: usage.totalTokens },
        usageContext: usageKey(key, output),
      } : {}),
    },
    blocks: message.content.map((part, index) => ({
      type: part.type,
      ...(segments.forBlock(index, part.type) && { segments: segments.forBlock(index, part.type) }),
      ...('native' in part && part.native && { native: part.native }),
      ...(part.type === 'reasoning' && part.encrypted !== undefined && { encrypted: part.encrypted }),
    })),
  }
}

interface ImageProjectionPolicy {
  maxImages?: number
  maxBytes?: number
  byteLength: (ref: ImageAttachmentRef) => number
  placeholder: (ref: ImageAttachmentRef) => string
  exact: boolean
}

export function projectRequestImages(messages: readonly Message[], policy: ImageProjectionPolicy): readonly Message[] {
  if ((policy.exact && policy.maxBytes !== undefined) || policy.maxImages !== undefined) {
    const offloadImages = requiredImageOffload(messages,
      { representation: 'base64', maxBytes: policy.exact ? policy.maxBytes : undefined, maxImages: policy.maxImages, countQuantum: 1 },
      block => policy.exact ? policy.byteLength(block.attachment) : 0)
    if (offloadImages > 0) throw new LlmError(
      `OpenCode request images exceed the configured image count or base64 payload bound; ${offloadImages} more oldest occurrence(s) must be offloaded.`,
      IMAGE_OFFLOAD_REQUIRED_CODE, { offloadImages })
  }
  return policy.exact ? projectOffloadedImages(messages, policy.placeholder) : messages
}

function flattenText(message: Message): string {
  return message.content
    .filter(block => block.type === 'text')
    .map(block => block.text)
    .join('')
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

async function userContent(
  blocks: readonly ContentBlock[],
  requestImages: ReadonlyMap<AttachmentId, RequestImageAttachment>,
  resolveImageAccess: ImageAttachmentAccessResolver,
): Promise<string | (TextContent | ImageContent)[]> {
  const content: (TextContent | ImageContent)[] = []
  for (const block of blocks) {
    switch (block.type) {
      case 'text':
        if (block.text.length > 0) content.push({ type: 'text', text: block.text })
        break
      case 'image': {
        const version = requestImages.get(block.attachment.attachmentId) as RequestImageAttachment
        content.push({
          type: 'text',
          text: requestImageHandleText(block.attachment, version, resolveImageAccess(block.attachment)),
        })
        content.push({
          type: 'image',
          data: Buffer.from(version.data).toString('base64'),
          mimeType: version.mediaType,
        })
        break
      }
      default:
        break
    }
  }
  if (content.every(block => block.type === 'text')) return content.map(block => block.text).join('')
  return content
}

function collectImageRefs(
  blocks: readonly ContentBlock[],
  refs: Map<AttachmentId, ImageAttachmentRef>,
  occurrences: Map<AttachmentId, number>,
): void {
  for (const block of blocks) {
    if (block.type === 'image') {
      if (block.offloaded !== true) {
        refs.set(block.attachment.attachmentId, block.attachment)
        occurrences.set(block.attachment.attachmentId, (occurrences.get(block.attachment.attachmentId) ?? 0) + 1)
      }
    }
  }
}

async function prepareRequestImages(
  messages: readonly Message[],
  attachments: AttachmentStore,
  budget: ImageRequestBudget,
  signal?: AbortSignal,
  maxEncodedBytes?: number,
  checkBudget?: (versions: ReadonlyMap<AttachmentId, RequestImageAttachment>) => void,
): Promise<Map<AttachmentId, RequestImageAttachment>> {
  const refs = new Map<AttachmentId, ImageAttachmentRef>()
  const occurrences = new Map<AttachmentId, number>()
  for (const message of messages) collectImageRefs(message.content, refs, occurrences)
  const orderedRefs = [...refs.values()]
  const versions = new Map<AttachmentId, RequestImageAttachment>()
  const cancelled = new AbortController()
  const preparationSignal = signal ? AbortSignal.any([signal, cancelled.signal]) : cancelled.signal
  let next = 0
  let failed = false
  let failure: unknown
  let encodedBytes = 0
  const worker = async (): Promise<void> => {
    try {
      while (next < orderedRefs.length) {
        preparationSignal.throwIfAborted()
        const ref = orderedRefs[next++]!
        const image = await waitWithSignal(() => attachments.readImageRequest(ref, requestImageTargetFor(ref, budget), preparationSignal), preparationSignal)
        preparationSignal.throwIfAborted()
        versions.set(ref.attachmentId, image)
        encodedBytes += Math.ceil(image.bytes / 3) * 4 * occurrences.get(ref.attachmentId)!
        if (maxEncodedBytes !== undefined && encodedBytes > maxEncodedBytes) checkBudget?.(versions)
      }
    } catch (error) {
      if (!failed) { failed = true; failure = error; cancelled.abort(error) }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, orderedRefs.length) }, worker))
  if (failed) throw failure
  return versions
}

interface SystemPromptSplit {
  systemPrompt: string | undefined
  messages: readonly Message[]
}

function splitSystemPrompt(options: GenerateOptions): SystemPromptSplit {
  if (options.system !== undefined) return { systemPrompt: options.system, messages: options.messages }
  const [first, ...rest] = options.messages
  if (first?.role !== 'system') return { systemPrompt: undefined, messages: options.messages }
  const text = flattenText(first)
  return { systemPrompt: text.length > 0 ? text : undefined, messages: rest }
}

export interface ImageRequestContext {
  attachments: AttachmentStore
  resolveImageAccess: ImageAttachmentAccessResolver
  maxImages?: number
  maxRequestImageBytes?: number
  requestImagePolicy?: ImageRequestBudget
}

export interface ImageRequestBudget {
  maxPixels: number
  maxBytes: number
}

export type CompatibleImageRequestTarget = ImageRequestTarget & {
  maxBytes: number
  maxImageBytes: number
  imageTargetBytes: number
}

export function requestImageTargetFor(
  ref: ImageAttachmentRef,
  budget: ImageRequestBudget,
): CompatibleImageRequestTarget & ImageRequestBudget {
  return {
    ...requestImageDimensions(ref.width, ref.height, budget.maxPixels),
    maxPixels: budget.maxPixels,
    maxBytes: budget.maxBytes,
    maxImageBytes: budget.maxBytes,
    imageTargetBytes: budget.maxBytes,
  }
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
  let exactMessages = split.messages
  let requestImages = new Map<AttachmentId, RequestImageAttachment>()
  const resolveImageAccess = images?.resolveImageAccess ?? (() => undefined)
  if (images) {
    const { attachments, maxImages, maxRequestImageBytes } = images
    const requestImagePolicy = images.requestImagePolicy ?? {
      maxPixels: DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET,
      maxBytes: DEFAULT_REQUEST_IMAGE_MAX_BYTES,
    }
    const projection = {
      maxImages,
      maxBytes: maxRequestImageBytes,
      placeholder: (ref: ImageAttachmentRef) => offloadedImageText(ref, resolveImageAccess(ref)),
    }
    const requestMessages = projectRequestImages(split.messages, {
      ...projection, exact: false,
      byteLength: ref => Math.min(ref.bytes, requestImagePolicy.maxBytes),
    })
    requestImages = await prepareRequestImages(requestMessages, attachments, requestImagePolicy, options.signal, maxRequestImageBytes, versions => {
      projectRequestImages(requestMessages, { ...projection, exact: true,
        byteLength: ref => versions.get(ref.attachmentId)?.bytes ?? 0 })
    })
    exactMessages = projectRequestImages(requestMessages, {
      ...projection, exact: true,
      byteLength: ref => (requestImages.get(ref.attachmentId) as RequestImageAttachment).bytes,
    })
  } else if (options.messages.some(message => contentHasImage(message.content))) {
    throw new LlmError('Image input requires attachment access', 'UNSUPPORTED_CONTENT')
  }
  const messages: AIMessage[] = []
  const toolNames = new Map<string, string>()
  for (const message of exactMessages) {
    if (message.role === 'assistant') {
      const metadata = replayBlocks(message, api, options, warn)
      const parts: AssistantMessage['content'][number][] = []
      message.content.forEach((block, index) => {
        const { native, encrypted, segments } = metadata[index] ?? {}
        if (api === 'google-generative-ai' && segments && (block.type === 'text' || block.type === 'reasoning')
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
          case 'text': parts.push({ type: 'text', text: block.text, native }); break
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
    const content = await userContent(message.content, requestImages, resolveImageAccess)
    if (message.role === 'tool') {
      const args = { id: message.toolCallId, name: toolNames.get(message.toolCallId) ?? 'unknown' }
      messages.push(typeof content === 'string'
        ? AIMessage.tool({ ...args, resultType: message.isError ? 'error' : 'text', result: content || '(no output)' })
        : AIMessage.tool({ ...args, resultType: 'content', result: content.map(part => part.type === 'text' ? part
          : { type: 'file', mime: part.mimeType, uri: 'data:' + part.mimeType + ';base64,' + part.data }) }))
    } else {
      messages.push(AIMessage.user(typeof content === 'string' ? content : content.map(part => part.type === 'text' ? part
        : { type: 'media', media: Media.base64(part.data, part.mimeType) })))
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

function classifyError(error: unknown, message: string): string {
  if (error instanceof LlmError) return error.code
  if (error instanceof AIError) {
    switch (error.reason._tag) {
      case 'ContextOverflow': return CONTEXT_WINDOW_EXCEEDED_CODE
      case 'QuotaExceeded': return QUOTA_EXCEEDED_CODE
      case 'RateLimit': return 'RATE_LIMIT'
      case 'Authentication': return 'AUTH'
      case 'Timeout': return 'TIMEOUT'
      case 'Network': return 'TRANSPORT'
      case 'PayloadTooLarge':
      case 'InvalidReasoning':
      case 'MediaLimit': return 'INVALID_REQUEST'
    }
  }
  if (isContextWindowExceededError(message)) return CONTEXT_WINDOW_EXCEEDED_CODE
  if (isQuotaExceededError(message)) return QUOTA_EXCEEDED_CODE
  if (/\b(?:401|403)\b/.test(message)) return 'AUTH'
  if (/\b429\b|rate.?limit/i.test(message)) return 'RATE_LIMIT'
  if (/\b413\b|failed to buffer the request body:\s*length limit exceeded|payload too large|request body too large/i.test(message)) return 'INVALID_REQUEST'
  if (/\b400\b|invalid.?request/i.test(message)) return 'INVALID_REQUEST'
  if (/\b5\d\d\b/.test(message)) return 'SERVER'
  if (/\btime(?:d)?\s*out\b|timeout/i.test(message)) return 'TIMEOUT'
  if (/stream ended (?:before|without)\b/i.test(message)) return 'TRANSPORT'
  if (/\b(?:network|connection|socket|fetch)\b|\bECONN[A-Z]+\b/i.test(message)
    || /\b(?:other side closed|HTTP2 request did not get a response|WebSocket closed unexpectedly)\b/i.test(message)
    || /\bterminated\b|premature close/i.test(message)) {
    return 'TRANSPORT'
  }
  return 'AI_ERROR'
}

const MIN_ANSWER_ALLOWANCE = 1_024

type Finish = Extract<StreamEvent, { type: 'finish' }>

function mapStopReason(event: Finish, model: string, contextWindow?: number, reservedMaxTokens?: number): FinishReason {
  switch (event.reason) {
    case 'stop':
      if (!event.message?.content.length) {
        return {
          kind: 'error',
          failure: {
            message: `model "${model}" returned a completed response with no content`,
            code: EMPTY_RESPONSE_CODE,
          },
        }
      }
      return { kind: 'stop' }
    case 'length':
      if (!event.message?.content.length) {
        const raiseOutputLimit = reservedMaxTokens !== undefined
          && (reservedMaxTokens <= MIN_ANSWER_ALLOWANCE || (event.usage?.outputTokens ?? 0) >= reservedMaxTokens)
        return {
          kind: 'error',
          failure: {
            message: raiseOutputLimit
              ? `model "${model}" produced no content at its ${reservedMaxTokens}-token output`
                + ' allowance. Increase this model\'s "max output" in the plugin settings, then retry'
              : `model "${model}" produced no content at the output cap`
                + `${contextWindow === undefined ? '' : ` in a ${contextWindow}-token window`}`
                + '. The prompt may leave too little room for an answer. Compact the context (/compact)'
                + ' or lower this model\'s "max output" in the plugin settings, then retry',
            code: 'INVALID_REQUEST',
          },
        }
      }
      return { kind: 'max-tokens' }
    case 'tool-calls': return { kind: 'tool-calls' }
    default: return { kind: 'error', failure: { code: 'AI_ERROR', message: 'OpenCode stream ended with ' + event.reason } }
  }
}

export async function* toStreamChunks(
  events: AsyncIterable<StreamEvent>, api: Api, model: string, provider: string, signal?: AbortSignal,
  contextWindow?: number, reservedMaxTokens?: number, key?: string,
): AsyncGenerator<StreamChunk> {
  const segments = new GeminiSegments()
  const output: ContentBlock[] = []
  const active = new Map<string, { index: number; text: string }>()
  const started = (key: string, event: StreamEvent['type']) => {
    const part = active.get(key)
    if (!part) throw new LlmError(`OpenCode stream received ${event} without its start event`, 'STREAM_PROTOCOL_ERROR')
    return part
  }
  let next = 0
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
        case 'tool-call':
        case 'tool-input-error': {
          const part = active.get('tool-call' + event.id)
          active.delete('tool-call' + event.id)
          const index = part?.index ?? next++
          const id = brandString<ToolCallId>(event.id)
          const args = event.type === 'tool-call' ? JSON.stringify(event.input) : event.raw
          if (!part) yield { type: 'block-start', index, blockType: 'tool-call' }
          if (!part?.text) yield { type: 'tool-call-delta', index, id, name: event.name, argumentsDelta: args }
          const block = output[index] = { type: 'tool-call', id, name: event.name, arguments: args }
          yield { type: 'block-end', index, block }
          break
        }
        case 'finish': {
          const reason = mapStopReason(event, model, contextWindow, reservedMaxTokens)
          const usage = event.usage && mapUsage(event.usage)
          if (usage && (reason.kind !== 'error' || usage.totalTokens)) yield { type: 'usage', usage }
          yield { type: 'finish', reason, replayState: event.message && replayState(event.message, api, model, provider, segments, key, output, usage) }
          return
        }
      }
    }
    throw new LlmError('OpenCode stream ended without finish', 'STREAM_CLOSED')
  } catch (error) {
    signal?.throwIfAborted()
    const message = error instanceof Error ? error.message : String(error)
    const code = classifyError(error, message)
    yield { type: 'finish', reason: { kind: 'error', failure: { code, message } } }
  }
}
