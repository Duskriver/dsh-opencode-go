import type { TokenUsage } from '@deepseek-ai/dsh-llm'

// A provider can report billed work even when it omits or zeroes the total.
export function hasPositiveUsage(usage: TokenUsage): boolean {
  const { inputTokens, outputTokens, totalTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens } = usage
  return [inputTokens, outputTokens, totalTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens]
    .some(tokens => (tokens ?? 0) > 0)
}
