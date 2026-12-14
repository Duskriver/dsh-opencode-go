import { LlmError, ToolCallId, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { describe, expect, it } from 'vitest'
import {
  accountCandidates, accountFallback, finalAccountFailure, hasGoOutput, hasPositiveUsage,
  preferCooldown, preferFailure, type AttemptFailure,
} from '../../src/host/llm/failover.ts'
import { configOf } from '../support/host.ts'

describe('account failover decisions', () => {
  it('orders a sticky primary before the eligible pool and does not broaden an empty pool', () => {
    const accounts = ['A', 'B', 'C'].map(id => ({ id, name: id, apiKeyEnv: id }))
    const config = configOf('https://test.invalid', { accounts, apiKeyEnv: 'A', autoSwitch: true })
    const bound = { revision: 1, source: 'subagent-pool' as const, ref: 'B' }
    expect(accountCandidates(config, bound, ['C', 'B']).ordered).toEqual(['B', 'C'])
    expect(accountCandidates(config, { ...bound, ref: undefined }, []).ordered).toEqual([])
    expect(accountCandidates(config, { ...bound, source: 'manual' }, []).ordered).toEqual(['B', 'A', 'C'])
    expect(accountCandidates({ ...config, autoSwitch: false }, bound, ['C']).ordered).toEqual(['B'])
  })

  it('treats tool identity, whitespace tokens and nonempty authoritative blocks as output', () => {
    const output: Exclude<StreamChunk, { type: 'usage' | 'finish' }>[] = [
      { type: 'tool-call-delta', index: 0, id: ToolCallId('tool'), name: 'lookup', argumentsDelta: '' },
      { type: 'text-delta', index: 0, text: ' ' },
      { type: 'reasoning-delta', index: 0, text: 'thinking' },
      { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'complete' } },
      { type: 'block-end', index: 0, block: { type: 'text', text: 'complete' } },
      { type: 'block-end', index: 0, block: { type: 'tool-call', id: ToolCallId('tool'), name: 'lookup', arguments: '{}' } },
    ]
    expect(output.every(hasGoOutput)).toBe(true)
    expect(hasGoOutput({ type: 'block-start', index: 0, blockType: 'text' })).toBe(false)
    expect(hasGoOutput({ type: 'block-end', index: 0, block: { type: 'text', text: '' } })).toBe(false)
  })

  it('blocks fallback for any billing component, cancellation, prior output or uncertain delivery', () => {
    const idle = { failure: { code: 'QUOTA' }, billed: false, aborted: false, emitted: false }
    expect(accountFallback(idle)).toBe('quota')
    for (const key of ['inputTokens', 'outputTokens', 'totalTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens']) {
      const billed = hasPositiveUsage({ inputTokens: 0, outputTokens: 0, totalTokens: 0, [key]: 1 })
      expect(accountFallback({ ...idle, billed })).toBeUndefined()
    }
    expect(accountFallback({ ...idle, aborted: true })).toBeUndefined()
    expect(accountFallback({ ...idle, emitted: true })).toBeUndefined()
    expect(accountFallback({ ...idle, failure: { code: 'AMBIGUOUS_DELIVERY' } })).toBeUndefined()
  })

  it('compares actual and skipped rate limits by absolute deadline, keeping an actual failure on a tie', () => {
    const limited = (delay: number): AttemptFailure => ({
      error: new LlmError('throttled', 'RATE_LIMIT', { providerRetryAfterMs: delay }),
    })
    const first = preferFailure(undefined, limited(5_000), 1_000)
    expect(preferFailure(first, limited(3_000), 4_000)).toBe(first)
    const earlier = preferFailure(first, limited(1_000), 4_000)
    expect(earlier.retryUntil).toBe(5_000)
    const skipped = preferCooldown({ reason: 'quota', until: 4_100 }, { reason: 'rate-limit', until: 5_000 })
    expect(finalAccountFailure(earlier, skipped, false, 4_500)).toBe(earlier)
    expect(finalAccountFailure(first, skipped, false, 4_500)).toMatchObject({
      error: { code: 'RATE_LIMIT', failure: { providerRetryAfterMs: 500 } },
    })
  })
})
