import { createHash } from 'node:crypto'
import type { ContentBlock, GenerateOptions } from '@deepseek-ai/dsh-llm'

export function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function defineJsonProperty(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  })
}

function sanitizeJsonValue(value: unknown, ancestors: Set<object>): unknown {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null
    return value === 0 ? 0 : value
  }
  if (typeof value !== 'object') return undefined
  if (ancestors.has(value)) return undefined
  if (Array.isArray(value)) {
    ancestors.add(value)
    try {
      const result: unknown[] = []
      for (let index = 0; index < value.length; index++) {
        const item = sanitizeJsonValue(value[index], ancestors)
        result.push(item === undefined ? null : item)
      }
      return result
    } finally {
      ancestors.delete(value)
    }
  }
  const toJSON = (value as { toJSON?: unknown }).toJSON
  if (typeof toJSON === 'function') {
    ancestors.add(value)
    try {
      const converted = toJSON.call(value)
      if (converted !== value) return sanitizeJsonValue(converted, ancestors)
    } catch {
      return undefined
    } finally {
      ancestors.delete(value)
    }
  }
  ancestors.add(value)
  try {
    const result: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value)) {
      const sanitized = sanitizeJsonValue(entry, ancestors)
      if (sanitized !== undefined) defineJsonProperty(result, key, sanitized)
    }
    return result
  } finally {
    ancestors.delete(value)
  }
}

// DSH validates every stream chunk with strict lossless-JSON checks. Upstream
// SDK metadata (e.g. Google Interactions tool-call `interactionSignature`) can
// carry explicit `undefined` own properties, which must be stripped before
// placing `native` into `finish.replayState`.
export function sanitizeReplayNative(native: unknown): Record<string, Record<string, unknown>> | undefined {
  if (!record(native)) return undefined
  const ancestors = new Set<object>([native])
  const result: Record<string, Record<string, unknown>> = {}
  let hasEntries = false
  for (const [provider, metadata] of Object.entries(native)) {
    if (!record(metadata)) continue
    const sanitized = sanitizeJsonValue(metadata, ancestors)
    if (record(sanitized) && Object.keys(sanitized).length > 0) {
      defineJsonProperty(result, provider, sanitized)
      hasEntries = true
    }
  }
  return hasEntries ? result : undefined
}

export interface Segment { length: number; signature?: string }

// Gemini can sign adjacent parts separately. The SDK combines them into one
// block, so retain the boundaries without storing another copy of the text.
export class GeminiSegments {
  private groups: { type: string; parts: Segment[] }[] = []

  collect(data: unknown): void {
    if (!record(data) || !Array.isArray(data.candidates)) return
    const parts = data.candidates[0]?.content?.parts
    if (!Array.isArray(parts)) return
    for (const [index, part] of parts.entries()) {
      if (!record(part) || typeof part.text !== 'string') {
        this.groups.push({ type: 'tool-call', parts: [] })
        continue
      }
      const type = part.thought ? 'reasoning' : 'text'
      if (this.groups.at(-1)?.type !== type) this.groups.push({ type, parts: [] })
      const group = this.groups.at(-1)!.parts
      const signature = typeof part.thoughtSignature === 'string' ? part.thoughtSignature : undefined
      const last = group.at(-1)
      if (index === 0 && last && (!signature || last.signature === signature || !last.signature && !part.text)) {
        last.length += part.text.length
        if (signature !== undefined) last.signature ??= signature
      } else {
        group.push(signature === undefined ? { length: part.text.length } : { length: part.text.length, signature })
      }
    }
  }

  forBlock(index: number, type: string): Segment[] | undefined {
    const group = this.groups[index]
    return group?.type === type && group.parts.length > 1 ? group.parts : undefined
  }
}

export function contentKey(content: readonly ContentBlock[]): string {
  const parts = content.map(block => {
    switch (block.type) {
      case 'text': case 'reasoning': return [block.type, block.text]
      case 'tool-call': return [block.type, block.id, block.name, block.arguments]
      case 'image': return [block.type, block.attachment.attachmentId, block.offloaded]
      default: return block
    }
  })
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

export function contentChars(content: readonly ContentBlock[]): number {
  let chars = 0
  for (const block of content) {
    switch (block.type) {
      case 'text': case 'reasoning': chars += block.text.length; break
      case 'tool-call': chars += block.name.length + block.arguments.length + block.id.length; break
      case 'image': chars += block.offloaded ? 0 : block.attachment.attachmentId.length; break
    }
  }
  return chars
}

// A length change (e.g. compaction or tool-result pruning) makes the recorded
// contextChars stale, but the last measured usage still anchors the unchanged
// messages before it. Price the character delta from the recorded anchor and
// never go below the plain char-density floor. An edited assistant message
// (contentKey mismatch) or a legacy record without contextChars is discarded.
export function contextBudget(options: GenerateOptions) {
  let chars = (options.system?.length ?? 0) + (JSON.stringify(options.tools)?.length ?? 0)
  let measured = 0, measuredAt = 0
  for (const message of options.messages) {
    chars += contentChars(message.content)
    if (message.role !== 'assistant' || message.source.kind !== 'model') continue
    const replay = message.source.replayState
    const response = record(replay) && record(replay.response) ? replay.response : undefined
    if (response?.kind !== 'opencode-ai' || response.version !== 1 || response.model !== options.model
      || response.provider !== options.provider || !record(response.usage)) continue
    const anchoredAt = response.contextChars
    if (typeof anchoredAt !== 'number' || !Number.isFinite(anchoredAt) || anchoredAt < 0
      || response.contentKey !== contentKey(message.content)) continue
    const total = response.usage.totalTokens
    if (typeof total === 'number' && Number.isSafeInteger(total) && total > 0) {
      measured = total
      measuredAt = anchoredAt
    }
  }
  return { chars, tokens: Math.max(measured + Math.ceil((chars - measuredAt) / 4), Math.ceil(chars / 4)) }
}
