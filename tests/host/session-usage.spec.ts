import { createSession, mountSessions } from '../support/sessions.ts'
import type { PeerScope } from '@deepseek-ai/dsh-typert-protocol'
import { describe, expect, it, vi } from 'vitest'
import { parseSessionUsageReport } from '../../src/shared/session-usage.ts'
import {
  GoSessionUsageService,
  summarizeSessionUsage,
  type PersistedSessionHandleLike,
  type SessionPersistenceLike,
  type SessionUsageEvent,
} from '../../src/host/session-usage.ts'
import { context, invokeRemote, mountRemotes } from '../support/host.ts'

const base = (seq: number, overrides: Record<string, unknown> = {}): SessionUsageEvent => ({
  seq,
  type: 'assistant/message',
  time: Date.UTC(2026, 11, 13, 9, 0, 0) + seq * 1000,
  data: {
    turn: 1,
    message: { source: { kind: 'model', provider: 'dsh-opencode-go', model: 'deepseek-v4.1-flash' } },
    usage: { inputTokens: 1000, outputTokens: 500, cacheReadTokens: 2000, cacheWriteTokens: 0 },
    ...overrides,
  },
})

describe('session usage summary', () => {
  it('invalidates only matching Go replies and price updates without reading history for the stream', async () => {
    const ctx = context()
    await mountSessions(ctx)
    await mountRemotes(ctx)
    const service = await ctx.plugin(GoSessionUsageService, { sessions: () => ctx.sessions })
    const session = await createSession(ctx, 'one' as never)
    const other = await createSession(ctx, 'two' as never)
    const reads = vi.spyOn(session, 'readEvents')
    const peer: PeerScope = {
      id: 'usage-owner' as PeerScope['id'], ctx, principal: { kind: 'owner' },
      signal: new AbortController().signal, interactions: 'none', dispose: () => ctx.fiber.dispose(),
    }
    const request = { namespace: 'opencodeGoSessionUsage', args: { sessionId: session.id } }
    const stream = (await ctx.typertGateway.stream({ ...request, method: 'changes', peer }))[Symbol.asyncIterator]()
    expect(await stream.next()).toEqual({ done: false, value: session.id })
    const received = vi.fn()
    const next = stream.next().then(received)
    other.append('assistant/message', base(0).data as never, { surfaceOp: 'append' })
    session.append('assistant/message', base(0, { message: { source: { kind: 'model', provider: 'other' } } }).data as never, { surfaceOp: 'append' })
    await new Promise(resolve => setImmediate(resolve))
    expect(received).not.toHaveBeenCalled()
    session.append('assistant/message', base(1).data as never, { surfaceOp: 'append' })
    await next
    expect(received).toHaveBeenCalledWith({ done: false, value: session.id })
    expect(reads).not.toHaveBeenCalled()
    const read = () => invokeRemote(ctx, { ...request, method: 'read' })
    expect(await read()).toMatchObject({ requests: 1 })
    ctx.emit('opencode-go/prices-ready')
    expect(await stream.next()).toEqual({ done: false, value: session.id })
    expect(await read()).toMatchObject({ requests: 1 })
    expect(reads).toHaveBeenCalledOnce()
    const closed = stream.next()
    await service.dispose()
    expect((await closed).done).toBe(true)
  })

  it('sums only Go assistant replies, keeps turns and prices known models', () => {
    const events: SessionUsageEvent[] = [
      base(0),
      base(1, { turn: 2, usage: { inputTokens: 2000, outputTokens: 1000, cacheReadTokens: 0, cacheWriteTokens: 100 } }),
      { seq: 2, type: 'assistant/message', time: 1, data: {
        turn: 2,
        message: { source: { kind: 'model', provider: 'deepseek-ai', model: 'other' } },
        usage: { inputTokens: 9999, outputTokens: 9999 },
      } },
      { seq: 3, type: 'assistant/message', time: 2, data: {
        turn: 2,
        message: { source: { kind: 'model', provider: 'dsh-opencode-go', model: 'deepseek-v4.1-flash' } },
      } },
    ]
    const result = summarizeSessionUsage('s1', events, {
      now: () => Date.UTC(2026, 11, 13, 10, 0, 0),
      priceOf: () => ({ price: { input: 1, output: 4, cacheRead: 0.1, cacheWrite: 1.25 } }),
    })
    expect(result.requests).toBe(3)
    expect(result.turns).toBe(2)
    expect(result.totals).toMatchObject({
      inputTokens: 3000, outputTokens: 1500, cacheReadTokens: 2000, cacheWriteTokens: 100, tokens: 6600,
    })
    expect(result.byModel).toHaveLength(1)
    expect(result.byModel[0]).toMatchObject({ model: 'deepseek-v4.1-flash', requests: 3, tokens: 6600 })
    expect(result.costComplete).toBe(false)
    expect(result.costMicroCents).toBe(932_500)
    expect(result.byTurn).toEqual([
      { turn: 1, requests: 1, tokens: 3500 },
      { turn: 2, requests: 2, tokens: 3100 },
    ])
    expect(result.startedAt).toBe(events[0]!.time)
  })

  it('reports partial cost when a model has no published price', () => {
    const result = summarizeSessionUsage('s1', [base(0)], {
      priceOf: () => undefined,
    })
    expect(result.costComplete).toBe(false)
    expect(result.byModel[0]?.costMicroCents).toBeUndefined()
    expect(result.totals.tokens).toBe(3500)
  })

  it('serves the summary through the remote and advances by session sequence', async () => {
    const ctx = context()
    await mountRemotes(ctx)
    const events: SessionUsageEvent[] = [base(0)]
    const session = {
      seq: events.length,
      snapshotEvents: (from = 0) => events.slice(from),
      isOwnSeq: () => true,
    }
    ctx.provide('sessions', { get: (id: string) => id === 's1' ? session : undefined } as never)
    await ctx.plugin(GoSessionUsageService, {
      sessions: () => ctx.get('sessions'),
      priceOf: () => ({ price: { input: 1, output: 4, cacheRead: 0.1, cacheWrite: 1.25 } }),
    })
    const first = await invokeRemote(ctx, {
      namespace: 'opencodeGoSessionUsage', method: 'read', args: { sessionId: 's1' },
    }) as { requests: number; totals: { tokens: number } }
    expect(first.requests).toBe(1)
    expect(first.totals.tokens).toBe(3500)
    events.push(base(1, { turn: 2, usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 } }))
    session.seq = events.length
    const second = await invokeRemote(ctx, {
      namespace: 'opencodeGoSessionUsage', method: 'read', args: { sessionId: 's1' },
    }) as { requests: number; turns: number; totals: { tokens: number } }
    expect(second.requests).toBe(2)
    expect(second.turns).toBe(2)
    expect(second.totals.tokens).toBe(3515)
  })

  it('rejects non-owner RPC calls to read without reading session data, while allowing owner RPC and direct host calls', async () => {
    const ctx = context()
    await mountRemotes(ctx)
    const session = {
      seq: 1,
      readEvents: vi.fn(async () => [base(0)]),
      snapshotEvents: vi.fn(() => [base(0)]),
      isOwnSeq: () => true,
    }
    const sessionsGetter = vi.fn(() => ({ get: () => session }) as never)
    await ctx.plugin(GoSessionUsageService, {
      sessions: sessionsGetter,
      priceOf: () => ({ price: { input: 1, output: 4, cacheRead: 0.1, cacheWrite: 1.25 } }),
    })
    const service = ctx.get('opencodeGoSessionUsage') as GoSessionUsageService
    vi.spyOn(ctx.remoteAccess, 'decide').mockReturnValue({ kind: 'allow' })
    const guestPeer: PeerScope = {
      id: 'usage-guest' as PeerScope['id'], ctx, principal: { kind: 'guest' } as never,
      signal: new AbortController().signal, interactions: 'none', dispose: () => ctx.fiber.dispose(),
    }

    await expect(ctx.typertGateway.invoke({
      namespace: 'opencodeGoSessionUsage', method: 'read', args: { sessionId: 's1' }, peer: guestPeer,
    })).rejects.toMatchObject({ code: 'gateway/bad-request', message: expect.stringMatching(/owner/) })
    expect(sessionsGetter).not.toHaveBeenCalled()
    expect(session.readEvents).not.toHaveBeenCalled()
    expect(session.snapshotEvents).not.toHaveBeenCalled()

    await expect(invokeRemote(ctx, {
      namespace: 'opencodeGoSessionUsage', method: 'read', args: { sessionId: 's1' },
    })).resolves.toMatchObject({ requests: 1 })
    await expect(service.read('s1')).resolves.toMatchObject({ requests: 1 })
  })

  it('ignores inherited or non-assistant event types', () => {
    const result = summarizeSessionUsage('s1', [
      { seq: 0, type: 'user/message', time: 1, data: {} },
      { seq: 1, type: 'assistant/attempt', time: 2, data: {} },
    ])
    expect(result.requests).toBe(0)
    expect(result.totals.tokens).toBe(0)
    expect(result.costComplete).toBe(true)
  })

  const price = { input: 1, output: 4, cacheRead: 0.1, cacheWrite: 1.25 }
  const call = (seq: number, inputTokens: number) => base(seq, { usage: { inputTokens, outputTokens: 0 } })

  it('chooses tiers per request even within one turn and ignores repeated sequences', () => {
    const priceOf = () => ({ price: { ...price, tiers: [{ ...price, inputTokensAbove: 100_000, input: 3 }] } })
    const calls = [call(1, 60_000), call(2, 60_000), call(2, 60_000)]
    expect(summarizeSessionUsage('s', calls, { priceOf })).toMatchObject({
      requests: 2, turns: 1, costComplete: true, costMicroCents: 12_000_000,
    })
    expect(summarizeSessionUsage('s', [...calls, call(3, 120_000)], { priceOf }).costMicroCents).toBe(48_000_000)
  })

  it('distinguishes missing usage from a billed zero', () => {
    const priceOf = () => ({ price })
    for (const usage of [undefined, {}, { inputTokens: -1, outputTokens: 0 }]) {
      const report = summarizeSessionUsage('s', [base(0, { usage })], { priceOf })
      expect(report.costComplete).toBe(false)
      expect(report.costMicroCents).toBeUndefined()
    }
    expect(summarizeSessionUsage('s', [call(0, 0)], { priceOf })).toMatchObject({ costComplete: true, costMicroCents: 0 })
  })

  it('reprices after catalog readiness and refresh, excluding inherited events and overlapping reads', async () => {
    const events = [call(0, 5_000), call(1, 60_000)]
    const session = {
      seq: 2, isOwnSeq: (seq: number) => seq >= 1,
      readEvents: vi.fn(async (from: number, to: number) => events.slice(from, to)),
    }
    let factor = 0
    const service = new GoSessionUsageService(context(), {
      sessions: () => ({ get: () => session }) as never,
      priceOf: () => factor ? { price, multipliers: [{ factor, when: { date: { gte: '2026-01-01' } } }] } : undefined,
    })
    const pair = await Promise.all([service.read('s'), service.read('s')])
    for (const report of pair) expect(report).toMatchObject({ requests: 1, costComplete: false })
    factor = 2
    expect(await service.read('s')).toMatchObject({ costComplete: true, costMicroCents: 12_000_000 })
    factor = 1
    expect((await service.read('s')).costMicroCents).toBe(6_000_000)
    expect(session.readEvents).toHaveBeenCalledTimes(2)
  })

  it('folds compaction/summary events separately from turns and enforces provider/llmStreamCall/usage rules', () => {
    const events: SessionUsageEvent[] = [
      base(0, { turn: 1, usage: { inputTokens: 1000, outputTokens: 200 } }),
      {
        seq: 1, type: 'compaction/summary', time: Date.UTC(2026, 11, 13, 9, 1, 0),
        data: { compactionId: 'c1', provider: 'dsh-opencode-go', model: 'deepseek-v4.1-flash', llmStreamCall: true, usage: { inputTokens: 500, outputTokens: 100 } },
      },
      // Non-Go provider: ignored
      {
        seq: 2, type: 'compaction/summary', time: Date.UTC(2026, 11, 13, 9, 2, 0),
        data: { compactionId: 'c2', provider: 'other', model: 'foo', llmStreamCall: true, usage: { inputTokens: 9999, outputTokens: 9999 } },
      },
      // Template summary (no llmStreamCall, no usage): ignored
      {
        seq: 3, type: 'compaction/summary', time: Date.UTC(2026, 11, 13, 9, 3, 0),
        data: { compactionId: 'c3', provider: 'dsh-opencode-go', model: 'deepseek-v4.1-flash' },
      },
      // Real LLM compaction call with missing usage: counted as missing-usage gap
      {
        seq: 4, type: 'compaction/summary', time: Date.UTC(2026, 11, 13, 9, 4, 0),
        data: { compactionId: 'c4', provider: 'dsh-opencode-go', model: 'deepseek-v4.1-flash', llmStreamCall: true },
      },
    ]
    const report = summarizeSessionUsage('s-compact', events, { priceOf: () => ({ price }) })
    expect(report.turns).toBe(1)
    expect(report.byTurn).toEqual([{ turn: 1, requests: 1, tokens: 1200 }])
    expect(report.main?.assistant).toMatchObject({ requests: 1, tokens: 1200, costComplete: true })
    expect(report.main?.compaction).toMatchObject({ requests: 2, tokens: 600, costComplete: false })
    expect(report.main?.total).toMatchObject({ requests: 3, tokens: 1800, costComplete: false })
    expect(report.task?.compaction).toMatchObject({ requests: 2, tokens: 600, costComplete: false })
    expect(report.gaps).toEqual([{ kind: 'missing-usage', count: 1 }])
  })

  it('rolls up a 3-level nested tree and supports drilling into intermediate children', async () => {
    const mk = (id: string, events: SessionUsageEvent[], extra: Record<string, unknown> = {}) => ({
      id,
      header: { id, ...extra },
      seq: events.length,
      isOwnSeq: () => true,
      readEvents: vi.fn(async (from: number, to: number) => events.slice(from, to)),
      snapshotEvents: (from = 0, to = events.length) => events.slice(from, to),
    })
    const sessionsMap = new Map<string, ReturnType<typeof mk>>()
    const main = mk('main', [
      base(0, { usage: { inputTokens: 1000, outputTokens: 0 } }),
      { seq: 1, type: 'subagent/catalog', time: 10, data: { childId: 'c1', childCreatedAt: 10, version: 3, mode: 'one-shot', label: 'Child 1', name: 'c1' } },
      { seq: 2, type: 'subagent/catalog', time: 11, data: { childId: 'c2', childCreatedAt: 11, version: 3, mode: 'one-shot', label: 'Child 2', name: 'c2' } },
    ])
    const c1 = mk('c1', [
      base(0, { usage: { inputTokens: 2000, outputTokens: 0 } }),
      { seq: 1, type: 'subagent/catalog', time: 12, data: { childId: 'g1a', childCreatedAt: 12, version: 1, mode: 'one-shot', label: 'G1A' } },
      { seq: 2, type: 'subagent/catalog', time: 13, data: { childId: 'g1b', childCreatedAt: 13, version: 1, mode: 'one-shot', label: 'G1B' } },
      { seq: 3, type: 'subagent/catalog', time: 14, data: { childId: 'g1c', childCreatedAt: 14, version: 1, mode: 'one-shot', label: 'G1C' } },
    ], { origin: 'subagent', parentSession: 'main' })
    const g1a = mk('g1a', [base(0, { usage: { inputTokens: 500, outputTokens: 0 } })])
    const g1b = mk('g1b', [
      { seq: 0, type: 'compaction/summary', time: 15, data: { compactionId: 'cg', provider: 'dsh-opencode-go', model: 'deepseek-v4.1-flash', llmStreamCall: true, usage: { inputTokens: 300, outputTokens: 0 } } },
    ])
    const g1c = mk('g1c', [base(0, { usage: { inputTokens: 200, outputTokens: 0 } })])
    const c2 = mk('c2', [base(0, { usage: { inputTokens: 4000, outputTokens: 0 } })])
    for (const s of [main, c1, g1a, g1b, g1c, c2]) sessionsMap.set(s.id, s)

    const service = new GoSessionUsageService(context(), {
      sessions: () => ({ get: (id: string) => sessionsMap.get(id), list: () => [...sessionsMap.values()] }) as never,
      priceOf: () => ({ price }),
    })

    const rootReport = await service.read('main')
    expect(rootReport.main?.total.tokens).toBe(1000)
    expect(rootReport.task?.sessions).toBe(6)
    expect(rootReport.task?.total.tokens).toBe(8000)
    expect(rootReport.task?.compaction.tokens).toBe(300)
    expect(rootReport.subagents?.branches).toBe(2)
    expect(rootReport.subagents?.sessions).toBe(5)
    const c1Branch = rootReport.branches?.find(b => b.sessionId === 'c1')
    expect(c1Branch).toMatchObject({ descendantCount: 3, own: { tokens: 2000 }, subtree: { tokens: 3000 }, compaction: { tokens: 300 } })

    const childReport = await service.read('c1')
    expect(childReport.main?.total.tokens).toBe(2000)
    expect(childReport.task?.total.tokens).toBe(3000)
    expect(childReport.task?.sessions).toBe(4)
    expect(childReport.branches).toHaveLength(3)
    expect(childReport.branches?.every(b => b.descendantCount === 0)).toBe(true)
  })

  it('reads cold sessions from persistence, caches by revision per instance, closes handles, and handles errors', async () => {
    const mkPersistence = (identity: symbol, store: Map<string, { rev: string; inherited?: number; events: SessionUsageEvent[]; throwOnRead?: Error }>) => {
      const openCalls: string[] = []
      const closeCalls: string[] = []
      const service: SessionPersistenceLike = {
        identity,
        stat: async (id: string) => {
          const item = store.get(id)
          return item ? { header: { id }, revision: item.rev } : undefined
        },
        open: async (id: string): Promise<PersistedSessionHandleLike> => {
          openCalls.push(id)
          const item = store.get(id)!
          return {
            id,
            inheritedEventCount: item.inherited ?? 0,
            read: async (offset = 0) => {
              if (item.throwOnRead) throw item.throwOnRead
              return { events: item.events.filter(e => e.seq >= offset) }
            },
            close: async () => { closeCalls.push(id) },
          }
        },
      }
      return { service, openCalls, closeCalls }
    }

    const corruptErr = new Error('bad jsonl')
    corruptErr.name = 'SessionPersistenceCorruptionError'

    const storeA = new Map<string, { rev: string; inherited?: number; events: SessionUsageEvent[]; throwOnRead?: Error }>([
      ['cold-root', {
        rev: 'r1',
        inherited: 1,
        events: [
          base(0, { usage: { inputTokens: 9999, outputTokens: 0 } }), // fork-inherited, must be excluded
          base(1, { usage: { inputTokens: 1000, outputTokens: 0 } }),
          { seq: 2, type: 'subagent/catalog', time: 2, data: { childId: 'cold-child', childCreatedAt: 2, version: 1, mode: 'one-shot', label: 'Cold Child' } },
          { seq: 3, type: 'subagent/catalog', time: 3, data: { childId: 'bad-child', childCreatedAt: 3, version: 1, mode: 'one-shot' } },
          { seq: 4, type: 'subagent/catalog', time: 4, data: { childId: 'gone-child', childCreatedAt: 4, version: 1, mode: 'one-shot' } },
        ],
      }],
      ['cold-child', { rev: 'c1', events: [base(0, { usage: { inputTokens: 500, outputTokens: 0 } })] }],
      ['bad-child', { rev: 'b1', events: [], throwOnRead: corruptErr }],
    ])
    const storeB = new Map<string, { rev: string; inherited?: number; events: SessionUsageEvent[]; throwOnRead?: Error }>([
      ['cold-root', { rev: 'r1', events: [base(0, { usage: { inputTokens: 7777, outputTokens: 0 } })] }],
    ])
    const pA = mkPersistence(Symbol('A'), storeA)
    const pB = mkPersistence(Symbol('B'), storeB)
    let activePersistence = pA.service

    const service = new GoSessionUsageService(context(), {
      sessions: () => ({ get: () => undefined, list: () => [] }) as never,
      sessionPersistence: () => activePersistence,
      priceOf: () => ({ price }),
    })

    const r1 = await service.read('cold-root')
    expect(r1.main?.total.tokens).toBe(1000)
    expect(r1.task?.total.tokens).toBe(1500)
    expect(r1.task?.total.costComplete).toBe(false)
    expect(r1.gaps).toEqual([
      { kind: 'session-unavailable', count: 1 },
      { kind: 'session-corrupt', count: 1 },
    ])
    expect(pA.openCalls).toEqual(['cold-root', 'cold-child', 'bad-child'])
    expect(pA.closeCalls).toEqual(['cold-root', 'cold-child', 'bad-child'])

    // Revision unchanged -> no new open()
    await service.read('cold-root')
    expect(pA.openCalls).toEqual(['cold-root', 'cold-child', 'bad-child', 'bad-child'])

    // Revision changed -> re-opens cold-child
    storeA.set('cold-child', { rev: 'c2', events: [base(0, { usage: { inputTokens: 800, outputTokens: 0 } })] })
    const r2 = await service.read('cold-root')
    expect(r2.task?.total.tokens).toBe(1800)

    // Different persistence instance with same revision 'r1' -> cache isolated!
    activePersistence = pB.service
    const rB = await service.read('cold-root')
    expect(rB.main?.total.tokens).toBe(7777)
    expect(pB.openCalls).toEqual(['cold-root'])

    // Unknown root in both live and persistence -> bad-request error
    await expect(service.read('unknown-root')).rejects.toMatchObject({
      code: 'gateway/bad-request',
      message: 'Unknown OpenCode Go session',
    })
  })

  it('filters side/rewind sessions in live fallback, handles external children, cycles, and truncation accurately', async () => {
    const mk = (id: string, events: SessionUsageEvent[], header: Record<string, unknown> = {}) => ({
      id,
      header: { id, ...header },
      seq: events.length,
      isOwnSeq: () => true,
      snapshotEvents: (from = 0, to = events.length) => events.slice(from, to),
    })
    const sessionsMap = new Map<string, ReturnType<typeof mk>>()
    const mainEvents: SessionUsageEvent[] = [
      base(0, { usage: { inputTokens: 1000, outputTokens: 0 } }),
      { seq: 1, type: 'subagent/catalog', time: 1, data: { childId: 'ext-1', childCreatedAt: 1, version: 3, mode: 'external', label: 'External Run', name: 'ext' } },
    ]
    for (let i = 0; i < 70; i++) {
      mainEvents.push({
        seq: 2 + i, type: 'subagent/catalog', time: 2 + i,
        data: { childId: `sub-${i}`, childCreatedAt: 2 + i, version: 1, mode: 'one-shot' },
      })
      sessionsMap.set(`sub-${i}`, mk(`sub-${i}`, [base(0, { usage: { inputTokens: 10 + i, outputTokens: 0 } })]))
    }
    // Live fallback subagent + side + rewind (only subagent must be included!)
    sessionsMap.set('live-sub', mk('live-sub', [base(0, { usage: { inputTokens: 500, outputTokens: 0 } })], { origin: 'subagent', parentSession: 'root' }))
    sessionsMap.set('live-side', mk('live-side', [base(0, { usage: { inputTokens: 99999, outputTokens: 0 } })], { origin: 'side', parentSession: 'root' }))
    sessionsMap.set('live-rewind', mk('live-rewind', [base(0, { usage: { inputTokens: 88888, outputTokens: 0 } })], { origin: 'rewind', parentSession: 'root' }))
    // Cycle reference back to root from sub-0
    sessionsMap.set('sub-0', mk('sub-0', [
      base(0, { usage: { inputTokens: 10, outputTokens: 0 } }),
      { seq: 1, type: 'subagent/catalog', time: 99, data: { childId: 'root', childCreatedAt: 99, version: 1, mode: 'one-shot' } },
    ]))
    sessionsMap.set('root', mk('root', mainEvents))

    const openSpy = vi.fn()
    const service = new GoSessionUsageService(context(), {
      sessions: () => ({ get: (id: string) => sessionsMap.get(id), list: () => [...sessionsMap.values()] }) as never,
      sessionPersistence: () => ({ stat: async () => { openSpy(); return undefined }, open: openSpy }) as never,
      priceOf: () => ({ price }),
    })

    const report = await service.read('root')
    // 70 * (10 + 79)/2 = 3115 + 1000 (root) + 500 (live-sub) = 4615
    expect(report.task?.total.tokens).toBe(4615)
    expect(report.task?.branchCount).toBe(72) // ext-1 + 70 sub + live-sub
    expect(report.branches).toHaveLength(64)
    expect(report.branches?.[0]?.sessionId).toBe('live-sub')
    expect(report.task?.sessions).toBe(72) // root + 70 sub + live-sub
    expect(report.gaps).toEqual([
      { kind: 'external-subagent', count: 1 },
    ])
    expect(openSpy).not.toHaveBeenCalled()
  })

  it('marks true depth-limit truncation as incomplete, tracks turn running status, and counts unpriced calls', async () => {
    const mk = (id: string, events: SessionUsageEvent[], header: Record<string, unknown> = {}) => ({
      id,
      header: { id, ...header },
      seq: events.length,
      isOwnSeq: () => true,
      snapshotEvents: (from = 0, to = events.length) => events.slice(from, to),
    })
    const sessionsMap = new Map<string, ReturnType<typeof mk>>()
    // Build a chain of depth 13: d0 -> d1 -> ... -> d13 (d13 exceeds MAX_TREE_DEPTH=12)
    for (let depth = 0; depth <= 13; depth++) {
      const evs: SessionUsageEvent[] = [
        { seq: 0, type: 'turn/start', time: depth, data: { turn: 1 } },
        base(1, {
          message: { source: { kind: 'model', provider: 'dsh-opencode-go', model: 'unpriced-x' } },
          usage: { inputTokens: 100, outputTokens: 0 },
        }),
      ]
      if (depth !== 1) evs.push({ seq: 2, type: 'turn/end', time: depth + 1, data: { turn: 1, reason: { kind: 'completed' } } })
      if (depth < 13) {
        evs.push({
          seq: 3, type: 'subagent/catalog', time: depth + 2,
          data: { childId: `d${depth + 1}`, childCreatedAt: depth + 2, version: 1, mode: 'one-shot' },
        })
      }
      sessionsMap.set(`d${depth}`, mk(`d${depth}`, evs, depth > 0 ? { origin: 'subagent', parentSession: `d${depth - 1}` } : {}))
    }
    const service = new GoSessionUsageService(context(), {
      sessions: () => ({ get: (id: string) => sessionsMap.get(id), list: () => [...sessionsMap.values()] }) as never,
      priceOf: () => undefined,
    })
    const report = await service.read('d0')
    expect(report.task?.sessions).toBe(13) // d0..d12
    expect(report.task?.total.costComplete).toBe(false)
    expect(report.branches?.[0]).toMatchObject({ sessionId: 'd1', status: 'running', descendantCount: 11 })
    expect(report.gaps).toEqual([
      { kind: 'unpriced-model', count: 13, detail: 'unpriced-x' },
      { kind: 'truncated', count: 1 },
    ])
  })

  it('classifies team members and tasks accurately when team/mode is enabled', async () => {
    const mk = (id: string, events: SessionUsageEvent[]) => ({
      id,
      header: { id },
      seq: events.length,
      isOwnSeq: () => true,
      snapshotEvents: (from = 0, to = events.length) => events.slice(from, to),
    })
    const sessionsMap = new Map<string, ReturnType<typeof mk>>([
      ['lead', mk('lead', [
        base(0, { usage: { inputTokens: 1000, outputTokens: 0 } }),
        { seq: 1, type: 'team/mode', time: 1, data: { enabled: true } },
        { seq: 2, type: 'subagent/catalog', time: 2, data: { childId: 'm1', childCreatedAt: 2, version: 3, mode: 'continuable', label: 'Backend', name: 'be' } },
        { seq: 3, type: 'subagent/catalog', time: 3, data: { childId: 's1', childCreatedAt: 3, version: 1, mode: 'one-shot', label: 'Helper' } },
        { seq: 4, type: 'team/task', time: 4, data: { version: 2, teamId: 't1', task: { id: 't-1', revision: 1, subject: 'Build API', status: 'in_progress', ownerId: 'm1' } } },
        { seq: 5, type: 'team/task', time: 5, data: { version: 2, teamId: 't1', task: { id: 't-2', revision: 1, subject: 'Old task', status: 'pending', ownerId: 's1' } } },
        { seq: 6, type: 'team/task', time: 6, data: { version: 2, teamId: 't1', task: { id: 't-2', revision: 2, subject: 'Old task', status: 'deleted', ownerId: 's1' } } },
      ])],
      ['m1', mk('m1', [
        base(0, { usage: { inputTokens: 2000, outputTokens: 0 } }),
        { seq: 1, type: 'subagent/catalog', time: 7, data: { childId: 'm1-sub', childCreatedAt: 7, version: 1, mode: 'one-shot' } },
      ])],
      ['m1-sub', mk('m1-sub', [base(0, { usage: { inputTokens: 500, outputTokens: 0 } })])],
      ['s1', mk('s1', [base(0, { usage: { inputTokens: 300, outputTokens: 0 } })])],
    ])
    const service = new GoSessionUsageService(context(), {
      sessions: () => ({ get: (id: string) => sessionsMap.get(id), list: () => [...sessionsMap.values()] }) as never,
      priceOf: () => ({ price }),
    })

    const report = await service.read('lead')
    expect(report.team).toMatchObject({ members: 1, sessions: 2, total: { tokens: 2500 } })
    expect(report.subagents).toMatchObject({ branches: 1, sessions: 1, total: { tokens: 300 } })
    expect(report.branches?.find(b => b.sessionId === 'm1')).toMatchObject({
      category: 'team',
      taskStatus: 'in_progress',
      taskTitle: 'Build API',
      descendantCount: 1,
    })
    expect(report.branches?.find(b => b.sessionId === 's1')).toMatchObject({
      category: 'subagent',
    })
    expect(report.branches?.find(b => b.sessionId === 's1')?.taskStatus).toBeUndefined()

    // Drilling into member perspective resets team grouping
    const memberReport = await service.read('m1')
    expect(memberReport.team).toBeUndefined()
    expect(memberReport.subagents).toMatchObject({ branches: 1, sessions: 1, total: { tokens: 500 } })
  })

  it('splits recurring peak surcharge accurately and omits it when off-peak or dated-only', () => {
    const peakTime = Date.UTC(2026, 11, 14, 10, 0, 0) // Monday 10:00 UTC
    const offPeakTime = Date.UTC(2026, 11, 14, 2, 0, 0) // Monday 02:00 UTC
    const priceOf = () => ({
      price,
      multipliers: [
        { factor: 0.5, when: { date: { gte: '2026-01-01' } } }, // dated discount
        { factor: 2, when: { utc_hours: { gte: '08:00', lt: '18:00' } } }, // recurring peak
      ],
    })
    const events: SessionUsageEvent[] = [
      { ...call(0, 1_000_000), time: peakTime }, // raw = 100M, dated = 50M, total = 100M, peakExtra = 50M
      { ...call(1, 1_000_000), time: offPeakTime }, // raw = 100M, dated = 50M, total = 50M, peakExtra = 0
    ]
    const report = summarizeSessionUsage('peak', events, { priceOf })
    expect(report.costMicroCents).toBe(150_000_000)
    expect(report.peakExtraMicroCents).toBe(50_000_000)
    expect(report.byModel[0]?.peakExtraMicroCents).toBe(50_000_000)

    const offPeakOnly = summarizeSessionUsage('offpeak', [{ ...call(0, 1_000_000), time: offPeakTime }], { priceOf })
    expect(offPeakOnly.costMicroCents).toBe(50_000_000)
    expect(offPeakOnly.peakExtraMicroCents).toBeUndefined()
  })

  it('notifies watched ancestors on descendant events without reading history', async () => {
    const ctx = context()
    await mountSessions(ctx)
    await mountRemotes(ctx)
    await ctx.plugin(GoSessionUsageService, { sessions: () => ctx.sessions })
    const root = await createSession(ctx, 'watch-root' as never)
    const child = await createSession(ctx, 'watch-child' as never, { meta: { origin: 'subagent', parentSession: root.id } })
    const grand = await createSession(ctx, 'watch-grand' as never, { meta: { origin: 'subagent', parentSession: child.id } })
    const side = await createSession(ctx, 'watch-side' as never, { meta: { origin: 'side', parentSession: root.id } })
    const readSpy = vi.spyOn(root, 'readEvents')

    const peer: PeerScope = {
      id: 'usage-owner-tree' as PeerScope['id'], ctx, principal: { kind: 'owner' },
      signal: new AbortController().signal, interactions: 'none', dispose: () => ctx.fiber.dispose(),
    }
    const stream = (await ctx.typertGateway.stream({
      namespace: 'opencodeGoSessionUsage', method: 'changes', args: { sessionId: root.id }, peer,
    }))[Symbol.asyncIterator]()
    expect(await stream.next()).toEqual({ done: false, value: root.id })

    const received = vi.fn()
    const next = stream.next().then(received)

    // Side session events must NOT trigger root watcher
    side.append('assistant/message', base(0).data as never, { surfaceOp: 'append' })
    await new Promise(resolve => setImmediate(resolve))
    expect(received).not.toHaveBeenCalled()

    // Grandchild Go reply MUST notify root watcher
    grand.append('assistant/message', base(0).data as never, { surfaceOp: 'append' })
    await next
    expect(received).toHaveBeenCalledWith({ done: false, value: root.id })
    expect(readSpy).not.toHaveBeenCalled()
  })

  it('validates extended session usage report fields strictly', () => {
    const valid = summarizeSessionUsage('s1', [base(0)], { priceOf: () => ({ price }) })
    expect(() => parseSessionUsageReport(valid)).not.toThrow()
    expect(() => parseSessionUsageReport({ ...valid, peakExtraMicroCents: (valid.costMicroCents ?? 0) + 1 })).toThrow()
    expect(() => parseSessionUsageReport({ ...valid, gaps: [{ kind: 'missing-usage', count: 0 }] })).toThrow()
    expect(() => parseSessionUsageReport({ ...valid, gaps: [{ kind: 'unknown-gap', count: 1 }] })).toThrow()
  })

  it('tolerates malformed optional plugin events without crashing read() and does not cache undefined persisted revisions', async () => {
    const hugeInt = 8_640_000_000_000_001
    const mk = (id: string, events: SessionUsageEvent[], header: Record<string, unknown> = {}) => ({
      id,
      header: { id, ...header },
      seq: events.length,
      isOwnSeq: () => true,
      snapshotEvents: (from = 0, to = events.length) => events.slice(from, to),
    })
    const sessionsMap = new Map<string, ReturnType<typeof mk>>([
      ['root', mk('root', [
        // Float time + control char in model
        {
          seq: 0,
          type: 'assistant/message',
          time: 1_700_000_000_000.75,
          data: {
            turn: 1,
            message: { source: { kind: 'model', provider: 'dsh-opencode-go', model: 'glm-5\nbad' } },
            usage: { inputTokens: 100, outputTokens: 50 },
          },
        },
        // Negative time + over-512-char model in compaction + out-of-range usage -> missing-usage
        {
          seq: 1,
          type: 'compaction/summary',
          time: -50,
          data: {
            provider: 'dsh-opencode-go',
            model: 'm'.repeat(600),
            llmStreamCall: true,
            usage: { inputTokens: hugeInt, outputTokens: 0 },
          },
        },
        // Sum exceeding MAX_USAGE_INT -> missing-usage
        {
          seq: 2,
          type: 'assistant/message',
          time: hugeInt,
          data: {
            turn: 2,
            message: { source: { kind: 'model', provider: 'dsh-opencode-go', model: 'deepseek-v4.1-flash' } },
            usage: { inputTokens: 5_000_000_000_000_000, outputTokens: 5_000_000_000_000_000 },
          },
        },
        // Malformed catalog childId with control char -> ignored
        {
          seq: 3,
          type: 'subagent/catalog',
          time: 1000,
          data: { childId: 'ext\u0007bad', childCreatedAt: 1000, mode: 'external', label: 'Bad' },
        },
        // Valid external child still counted
        {
          seq: 4,
          type: 'subagent/catalog',
          time: 1001,
          data: { childId: 'ext-ok', childCreatedAt: 1001, mode: 'external', label: 'Good' },
        },
      ])],
      // Live subagent with control char in id -> ignored by indexLiveSubagents
      ['live\nbad', mk('live\nbad', [base(0)], { origin: 'subagent', parentSession: 'root' })],
    ])
    let readCount = 0
    const persistence: SessionPersistenceLike = {
      identity: Symbol('undef-rev'),
      stat: async () => ({ revision: undefined }),
      open: async (id: string) => ({
        id,
        read: async () => {
          readCount++
          return { events: [base(0, { usage: { inputTokens: readCount * 100, outputTokens: 0 } })] }
        },
        close: () => {},
      }),
    }
    const service = new GoSessionUsageService(context(), {
      sessions: () => ({ get: (id: string) => sessionsMap.get(id), list: () => [...sessionsMap.values()] }) as never,
      sessionPersistence: () => persistence,
      priceOf: model => model === 'deepseek-v4.1-flash' ? { price } : undefined,
      now: () => 1_700_000_001_000.9,
    })

    const report = await service.read('root')
    expect(report.startedAt).toBe(1_700_000_000_000)
    expect(report.generatedAt).toBe(1_700_000_001_000)
    expect(report.byModel.map(row => row.model)).toContain('glm-5 bad')
    expect(report.byModel.some(row => row.model.length === 512)).toBe(true)
    expect(report.branches?.map(b => b.sessionId)).toEqual(['ext-ok'])
    expect(report.gaps).toEqual(expect.arrayContaining([
      { kind: 'missing-usage', count: 2 },
      { kind: 'external-subagent', count: 1 },
    ]))

    await expect(service.read('bad\nsession')).rejects.toMatchObject({ code: 'gateway/bad-request' })

    const persisted1 = await service.read('persisted-no-rev')
    const persisted2 = await service.read('persisted-no-rev')
    expect(persisted1.totals.tokens).toBe(100)
    expect(persisted2.totals.tokens).toBe(200)
  })
})
