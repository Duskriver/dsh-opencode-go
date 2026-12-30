import { record } from './replay.ts'

export const LIFECYCLE_EVENTS = new Set([
  'response.created', 'response.in_progress', 'response.queued',
])

// A rejected raw frame may only report cache or reasoning counts under
// token details. Inspect those before allowing any transport replay.
function hasReportedUsage(usage: unknown): boolean {
  if (usage == null) return false
  const pending = [usage]
  while (pending.length) {
    const value = pending.pop()
    if ((typeof value === 'number' || typeof value === 'string') && Number(value) > 0) return true
    if (value && typeof value === 'object') {
      for (const child of Object.values(value)) pending.push(child)
    }
  }
  return false
}

export function hasUsage(item: Record<string, unknown>): boolean {
  return hasReportedUsage(item.usage) || hasReportedUsage(item.usageMetadata) || hasReportedUsage(item.usage_metadata)
}

// The SDK may classify a rejection before emitting any stream events. Inspect
// provider response envelopes only, never the request or prompt echoed by a proxy.
export function executionEvidence(data: unknown): 'usage' | 'output' | undefined {
  // Output still blocks replay, but a deeper envelope may also report usage.
  let outputSeen = false
  const pending = [data]
  while (pending.length) {
    const item = pending.pop()
    if (Array.isArray(item)) {
      for (const child of item) pending.push(child)
      continue
    }
    if (!record(item)) continue
    if (hasUsage(item)) return 'usage'
    for (const output of [item.output, item.output_text, item.choices, item.content, item.tool_calls,
      item.candidates, item.outputs, item.steps, item.step, item.delta, item.content_block]) {
      if (typeof output === 'string' || Array.isArray(output)) {
        if (output.length) outputSeen = true
      } else if (record(output) && Object.keys(output).length) outputSeen = true
    }
    pending.push(item.error, item.errors, item.response, item.interaction, item.message)
  }
  return outputSeen ? 'output' : undefined
}
