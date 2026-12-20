import type { Api } from './directory.ts'
import { record } from './replay.ts'

// For chat-completions models, the Go gateway groups consecutive assistant items
// into one message and rejects empty content with `invalid_value`. On full WebSocket
// replays (no `previous_response_id`), add one empty text item per textless group.
// Incremental frames pass through unchanged. The gateway can still return the same
// error on the first incremental tool result after a textless turn, triggering the
// existing WebSocket-to-HTTP fallback. Incremental WebSocket requests can resume
// once the gateway accepts a full replay after reconnecting.
function assistantTurnItem(value: unknown): boolean {
  if (!record(value)) return false
  if (value.type === 'reasoning' || value.type === 'function_call' || value.type === 'custom_tool_call') return true
  return value.type === 'message' && value.role === 'assistant'
}

// A string (even empty) or a non-empty part array is valid chat content; [] is what
// the gateway rejects on the translated assistant message.
function hasValidAssistantContent(value: unknown): boolean {
  if (!record(value) || value.type !== 'message' || value.role !== 'assistant') return false
  return typeof value.content === 'string' || (Array.isArray(value.content) && value.content.length > 0)
}

export function stabilizeFullReplay(frame: string, api: Api): string {
  if (api !== 'chat-completions') return frame
  // The item types below are JSON string values, so this skips frames without any
  // assistant reasoning or tool-call item before parsing. It must not test for
  // `previous_response_id`: that literal may appear in a tool schema or message text.
  if (!frame.includes('"reasoning"') && !frame.includes('"function_call"') && !frame.includes('"custom_tool_call"')) return frame
  let body: unknown
  try { body = JSON.parse(frame) } catch { return frame }
  if (!record(body) || !Array.isArray(body.input)) return frame
  if (typeof body.previous_response_id === 'string' && body.previous_response_id.length > 0) return frame
  const input: unknown[] = body.input
  const repaired: unknown[] = []
  let changed = false
  for (let index = 0; index < input.length;) {
    const item = input[index]
    if (!assistantTurnItem(item)) { repaired.push(item); index++; continue }
    const start = index
    let hasContent = false
    while (index < input.length) {
      const current = input[index]
      if (!assistantTurnItem(current)) break
      if (hasValidAssistantContent(current)) hasContent = true
      index++
    }
    repaired.push(...input.slice(start, index))
    if (!hasContent) {
      repaired.push({ type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: '' }] })
      changed = true
    }
  }
  return changed ? JSON.stringify({ ...body, input: repaired }) : frame
}
