import { afterEach, describe, expect, it, vi } from 'vitest'
import { createGoAccountRouter, GoAccountsService } from '../../src/host/accounts/index.ts'
import { OpencodeGoAdapter } from '../../src/host/llm/adapter.ts'
import { parseRoutes } from '../../src/shared/routes.ts'
import { accountHarness, context, drain, invokeRemote, mountRemotes, requestOf } from '../support/host.ts'
import { closeMockGateways, listingBody, mockGateway, textEvents } from '../support/gateway.ts'

const accounts = ['A', 'B', 'C'].map(id => ({ id, name: id, apiKeyEnv: id }))
const chat = (sessionId: string) => requestOf({ sessionId: sessionId as never })

async function setup() {
  const gateway = await mockGateway({ status: 200, body: listingBody([requestOf().model]) })
  const host = accountHarness({ accounts, baseURL: gateway.url })
  const adapter = new OpencodeGoAdapter({
    config: host.value, accountRouter: createGoAccountRouter(host.manager), resolveApiKey: async cfg => cfg.apiKeyEnv,
  })
  return { ...host, adapter, gateway }
}
afterEach(closeMockGateways)

describe('session routes', () => {
  it('keeps the actual account through a live switch, then routes subsequent requests to the new choice', async () => {
    const { manager, adapter, gateway } = await setup()
    try {
      manager.activity.describe('s', undefined, 'Main')
      gateway.pushCompletions({ events: textEvents })
      const stream = adapter.stream(chat('s'))[Symbol.asyncIterator]()
      await stream.next()
      manager.selectSession('s', 'B')
      expect(parseRoutes(manager.readRoutes())).toMatchObject({
        sessions: [{ id: 's', title: 'Main', preferred: 'B', active: [{ ref: 'A', model: requestOf().model, reason: 'free' }] }],
        changes: [{ id: 's', fromRef: 'A', toRef: 'B', reason: 'manual' }],
      })
      expect((await drain({ [Symbol.asyncIterator]: () => stream })).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
      expect(manager.readRoutes().sessions[0]?.active).toEqual([])
      gateway.pushCompletions({ events: textEvents })
      await drain(adapter.stream(chat('s')))
      expect(manager.readRoutes().sessions[0]?.last).toMatchObject({ ref: 'B', reason: 'manual' })
      expect(gateway.headers.flatMap(h => h.authorization ?? [])).toEqual(['Bearer A', 'Bearer B'])
      manager.removeSession('s')
      expect(manager.readRoutes()).toMatchObject({ sessions: [], changes: [] })
    } finally { await adapter.dispose() }
  })

  it('shows a temporary fallback without promoting it and releases activity on early stream close', async () => {
    const { manager, adapter, gateway } = await setup()
    try {
      gateway.pushCompletions({ status: 429, body: JSON.stringify({ error: { type: 'RateLimitError' } }) })
      gateway.pushCompletions({ events: textEvents })
      const stream = adapter.stream(chat('child'))[Symbol.asyncIterator]()
      await stream.next()
      expect(manager.readRoutes()).toMatchObject({
        sessions: [{ id: 'child', preferred: 'A', active: [{ ref: 'B', reason: 'rate-limit' }] }],
        changes: [{ fromRef: 'A', toRef: 'B', reason: 'rate-limit' }],
      })
      await stream.return!()
      expect(manager.readRoutes().sessions[0]?.active).toEqual([])
      expect(manager.readRoutes().pool.loads?.every(row => !row.inFlight)).toBe(true)
    } finally { await adapter.dispose() }
  })

  it('returns session metadata over the owner RPC and clears the old binding and revision on reset', async () => {
    const ctx = context()
    const { manager, health, externalEdit } = accountHarness({ accounts })
    await mountRemotes(ctx)
    await ctx.plugin(GoAccountsService, { manager })
    const rpc = (method: string, args = {}) => invokeRemote(ctx, { namespace: 'opencodeGoAccounts', method, args })
    manager.selectSession('child', 'A')
    const { revision } = manager.bindPoolSession('child')
    manager.activity.describe('child', 'parent', 'Testing')
    const finish = manager.activity.begin('child', { ref: 'A', model: 'model', reason: 'manual' })
    const release = health.load.reserve('A')
    expect(parseRoutes(await rpc('readRoutes')).sessions).toMatchObject([{ id: 'child', parent: 'parent', title: 'Testing' }])
    expect(await rpc('resetSession', { sessionId: 'child' })).toBe('applied')
    expect(manager.isSessionCurrent('child', revision)).toBe(false)
    expect(manager.readRoutes().sessions[0]?.preferred).toBeUndefined()
    expect(manager.bindPoolSession('child').ref).toBe('B')
    finish()
    release()
    externalEdit({ accountMode: 'single', singleAccountId: 'A' })
    expect(await rpc('resetSession', { sessionId: 'child' })).toBe('rejected')
    expect(await rpc('readRoutes')).toMatchObject({ sessions: [], changes: [] })
  })

  it('counts an account as cooling only when both types of request are blocked', () => {
    const { manager, health, value } = accountHarness({ accounts })
    const version = health.version('A')
    health.publish('A', version, { key: 'test-key' })
    health.remember('A', version, value().baseURL, 60_000, 'quota', undefined, Date.now(), 'paid')
    const snapshot = parseRoutes(manager.readRoutes())
    expect(snapshot.pool.loads?.[0]?.cooldown?.scope).toBe('paid')
    expect(snapshot.pool.coolingRefs).toEqual([])
    health.remember('A', version, value().baseURL, 10_000, 'quota', undefined, Date.now(), 'free')
    expect(manager.readPool().coolingRefs).toEqual(['A'])
  })

  it('keeps the first child under a family lock after the display label cache rotates', () => {
    const { manager } = accountHarness({ accounts })
    manager.setRouteRule('root', { mode: 'lock', ref: 'C', children: true })
    for (let index = 0; index < 5000; index++) manager.activity.describe('agent-' + index, 'root', 'Worker ' + index)
    expect(manager.bindPoolSession('agent-0')).toMatchObject({ ref: 'C', control: 'lock' })
    expect(manager.bindPoolSession('agent-1999')).toMatchObject({ ref: 'C', control: 'lock' })
  })

  it('validates rule commands at the RPC boundary', async () => {
    const ctx = context()
    const { manager } = accountHarness({ accounts })
    await mountRemotes(ctx)
    await ctx.plugin(GoAccountsService, { manager })
    const rpc = (rule: unknown) => invokeRemote(ctx, {
      namespace: 'opencodeGoAccounts', method: 'setRouteRule', args: { sessionId: 'task', rule },
    })
    for (const rule of [{ mode: 'lock', children: true }, { mode: 'lock', ref: 'A', children: 'true' },
      { mode: 'auto', children: false, ref: 'A' }, { mode: 'auto', children: false, other: true }]) {
      await expect(rpc(rule)).rejects.toThrow()
    }
    expect(await rpc({ mode: 'lock', ref: 'A', children: true })).toBe('applied')
    expect(manager.bindPoolSession('task').control).toBe('lock')
  })

  it('keeps overlapping dispatches, expires only idle rows and bounds the change history', () => {
    const { manager } = accountHarness({ accounts })
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    try {
      const a = manager.activity.begin('main', { ref: 'A', model: 'one', reason: 'manual' })
      const b = manager.activity.begin('main', { ref: 'B', model: 'two', reason: 'rate-limit' })
      expect(manager.readRoutes().sessions[0]?.active).toHaveLength(2)
      a()
      clock.mockReturnValue(now + 310_000)
      expect(manager.readRoutes().sessions[0]?.active).toMatchObject([{ ref: 'B' }])
      b()
      for (let i = 0; i < 60; i++) manager.selectSession('main', i % 2 ? 'A' : 'B')
      expect(manager.readRoutes().changes).toHaveLength(50)
      clock.mockReturnValue(now + 620_000)
      expect(manager.readRoutes().sessions).toEqual([])
    } finally { clock.mockRestore() }
  })
})
