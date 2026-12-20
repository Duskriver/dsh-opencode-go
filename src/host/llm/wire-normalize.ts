import type { Api } from './directory.ts'
import { record } from './replay.ts'

// The Go gateway lowers Responses input into chat messages for models whose native
// protocol is chat-completions. An assistant turn that carries only reasoning and tool
// calls lowers to a chat message with empty content, which the gateway rejects with
// `invalid_value` on `messages[N].content`. Incremental continuations send only the new
// tool output, so only a full replay needs the turn to carry an assistant text item.
function assistantTurnItem(value: unknown): boolean {
  if (!record(value)) return false
  if (value.type === 'reasoning' || value.type === 'function_call' || value.type === 'custom_tool_call') return true
  return value.type === 'message' && value.role === 'assistant'
}

function hasAssistantContent(value: unknown): boolean {
  if (!record(value) || value.type !== 'message' || value.role !== 'assistant') return false
  if (typeof value.content === 'string') return true
  return Array.isArray(value.content) && value.content.length > 0
}

export function stabilizeFullReplay(frame: string, api: Api): string {
  if (api !== 'chat-completions' || frame.includes('"previous_response_id"')) return frame
  if (!frame.includes('"reasoning"') && !frame.includes('"function_call"') && !frame.includes('"custom_tool_call"')) return frame
  let body: unknown
  try { body = JSON.parse(frame) } catch { return frame }
  if (!record(body) || body.previous_response_id !== undefined || !Array.isArray(body.input)) return frame
  const input = body.input as unknown[]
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
      if (hasAssistantContent(current)) hasContent = true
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
