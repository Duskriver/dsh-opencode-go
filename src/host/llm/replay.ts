import { createHash } from 'node:crypto'
import type { ContentBlock, GenerateOptions } from '@deepseek-ai/dsh-llm'

export function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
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
        last.signature ??= signature
      } else group.push({ length: part.text.length, signature })
    }
  }

  forBlock(index: number, type: string): Segment[] | undefined {
    const group = this.groups[index]
    return group?.type === type && group.parts.length > 1 ? group.parts : undefined
  }
}

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

export function contentKey(content: readonly ContentBlock[]): string {
  return digest(content.map(block => {
    switch (block.type) {
      case 'text': case 'reasoning': return [block.type, block.text]
      case 'tool-call': return [block.type, block.id, block.name, block.arguments]
      case 'image': return [block.type, block.attachment.attachmentId, block.offloaded]
      default: return block
    }
  }))
}

export function usageKey(prefix: string, content: readonly ContentBlock[]): string {
  return digest([prefix, contentKey(content)])
}

// Trust a measured token count only for its unchanged prefix. Estimate just
// the unmeasured suffix for the local output cap and overflow diagnostics.
export function contextBudget(options: GenerateOptions) {
  let key = digest([options.provider, options.model, options.system, options.tools])
  let chars = (options.system?.length ?? 0) + (JSON.stringify(options.tools)?.length ?? 0)
  let measured = 0
  for (const message of options.messages) {
    const prev = key
    const content = contentKey(message.content)
    key = digest([prev, message.role, content, message.role === 'tool' ? [message.toolCallId, message.isError] : null])
    if (message.role === 'assistant' && message.source.kind === 'model') {
      const replay = message.source.replayState
      const response = record(replay) && record(replay.response) ? replay.response : undefined
      if (response?.kind === 'opencode-ai' && response.version === 1 && response.model === options.model
        && response.provider === options.provider && response.usageContext === digest([prev, content])
        && record(response.usage) && typeof response.usage.totalTokens === 'number'
        && Number.isSafeInteger(response.usage.totalTokens) && response.usage.totalTokens > 0) {
        measured = response.usage.totalTokens
        chars = 0
        continue
      }
    }
    for (const block of message.content) {
      chars += block.type === 'text' || block.type === 'reasoning' ? block.text.length : JSON.stringify(block).length
    }
  }
  return { key, tokens: measured + Math.ceil(chars / 4) }
}
