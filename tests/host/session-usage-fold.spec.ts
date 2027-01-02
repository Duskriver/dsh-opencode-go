import { describe, expect, it } from 'vitest'
import {
  foldEventsIntoFacts,
  parseCatalogEvent,
  summarizeSessionUsage as foldSummarize,
  type SessionModelPrice,
  type SessionUsageEvent,
} from '../../src/host/session-usage-fold.ts'
import { summarizeSessionUsage as entrySummarize } from '../../src/host/session-usage.ts'

const TIME = Date.UTC(2026, 11, 14, 12, 0, 0)

function call(seq: number, tokens: number, model = 'deepseek-v4.1-flash'): SessionUsageEvent {
  return {
    seq,
    type: 'assistant/message',
    time: TIME + seq * 1000,
    data: {
      turn: seq + 1,
      message: { source: { kind: 'model', provider: 'dsh-opencode-go', model } },
      usage: { inputTokens: tokens, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    },
  }
}

describe('session-usage-fold pure module', () => {
  it('re-exports the exact summarizeSessionUsage reference from host/session-usage entry', () => {
    expect(entrySummarize).toBe(foldSummarize)
  })

  it('folds events sorted by seq with duplicate and minSeq filtering and tracks turn state', () => {
    const events: SessionUsageEvent[] = [
      call(3, 100),
      { seq: 1, type: 'turn/start', time: TIME, data: {} },
      call(3, 999), // duplicate seq ignored
      { seq: 4, type: 'turn/end', time: TIME, data: {} },
      call(5, 50),
    ]
    const facts = foldEventsIntoFacts(events)
    expect(facts.seq).toBe(5)
    expect(facts.inTurn).toBe(false)
    expect(facts.assistant.requests).toBe(2)
    expect(facts.assistant.tokens).toBe(150)

    const partial = foldEventsIntoFacts(events, 4)
    expect(partial.assistant.requests).toBe(1)
    expect(partial.assistant.tokens).toBe(50)
    expect(partial.inTurn).toBe(false)
    expect(foldEventsIntoFacts([{ seq: 1, type: 'turn/start', time: TIME, data: {} }]).inTurn).toBe(true)
  })

  it('sanitizes control characters in catalog child labels and validates catalog events', () => {
    expect(parseCatalogEvent({ seq: 1, type: 'subagent/catalog', time: TIME, data: {} })).toBeUndefined()
    const entry = parseCatalogEvent({
      seq: 2,
      type: 'subagent/catalog',
      time: TIME,
      data: { childId: 'child-1', mode: 'bogus-mode', label: '  hello\u0000world  ', childCreatedAt: 123 },
    })
    expect(entry).toEqual({ childId: 'child-1', childCreatedAt: 123, mode: 'unknown', label: 'hello world' })
  })

  it('splits recurring peak surcharge in pure fold without any persistence service', () => {
    const price: SessionModelPrice = {
      price: { input: 1, output: 0, cacheRead: 0, cacheWrite: 0 },
      multipliers: [{ factor: 2, when: { utc_hours: { gte: '08:00', lt: '18:00' } } }],
    }
    const report = foldSummarize('pure-peak', [call(0, 1_000_000)], {
      now: () => TIME,
      priceOf: () => price,
    })
    // Call time is 12:00 UTC (+1s), inside the 08:00-18:00 recurring peak window.
    expect(report.generatedAt).toBe(TIME)
    expect(report.costComplete).toBe(true)
    expect(report.peakExtraMicroCents).toBeGreaterThan(0)
    expect(report.peakExtraMicroCents!).toBeLessThanOrEqual(report.costMicroCents!)
  })

  it('caps unpriced model detail gaps at 10 and reports remaining models as a count-only gap', () => {
    const events = Array.from({ length: 12 }, (_, i) => call(i, 10, 'unpriced-model-' + String(i).padStart(2, '0')))
    const report = foldSummarize('many-unpriced', events, { now: () => TIME })
    expect(report.costComplete).toBe(false)
    const gaps = report.gaps.filter(g => g.kind === 'unpriced-model')
    expect(gaps).toHaveLength(11)
    expect(gaps.slice(0, 10).every(g => g.detail !== undefined && g.count === 1)).toBe(true)
    expect(gaps[10]).toEqual({ kind: 'unpriced-model', count: 2 })
  })
})
