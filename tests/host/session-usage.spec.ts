import { createSession, mountSessions } from '../support/sessions.ts'
import type { PeerScope } from '@deepseek-ai/dsh-typert-protocol'
import { describe, expect, it, vi } from 'vitest'
import { GoSessionUsageService, summarizeSessionUsage, type SessionUsageEvent } from '../../src/host/session-usage.ts'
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
})
