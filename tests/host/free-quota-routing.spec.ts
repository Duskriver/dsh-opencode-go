import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { GoUsageService } from '../../src/host/usage.ts'
import { accountGateway } from '../../src/host/accounts/health.ts'
import { OpencodeGoAdapter } from '../../src/host/llm/adapter.ts'
import { createGoAccountRouter } from '../../src/host/accounts/index.ts'
import { accountHarness, drain, requestOf } from '../support/host.ts'
import { mockGateway, textEvents, closeMockGateways } from '../support/gateway.ts'
import { modelEntry, modelsDocument, pricedGoEntry } from '../support/data.ts'

const FREE_MODEL = 'subq-savant-1.4-free'
const PAID_MODEL = 'paid-model'
const accounts = ['ACCOUNT_A', 'ACCOUNT_B', 'ACCOUNT_C', 'ACCOUNT_D'].map(id => ({ id, name: id, apiKeyEnv: id }))
afterEach(closeMockGateways)

async function setup(onResolve?: (ref: string) => void) {
  const gateway = await mockGateway({
    status: 200,
    body: modelsDocument({
      [FREE_MODEL]: modelEntry({ name: 'SubQ Savant 1.4 Free' }),
      [PAID_MODEL]: pricedGoEntry({ name: 'Paid Model' }),
    }),
  })
  const host = accountHarness({ baseURL: gateway.url, accounts, apiKeyEnv: 'ACCOUNT_A' })
  const adapter = new OpencodeGoAdapter({
    config: host.value, accountRouter: createGoAccountRouter(host.manager),
    resolveApiKey: async cfg => { onResolve?.(cfg.apiKeyEnv); return cfg.apiKeyEnv },
  })
  return { gateway, host, adapter }
}

const sessionId = 'quota-session'
const request = (model = FREE_MODEL) => requestOf({ model, sessionId: sessionId as never })
const exhausted = () => {
  const window = { status: 'rate-limited' as const, percent: 100, resetsAt: new Date(Date.now() + 3_600_000).toISOString() }
  return { rolling: window, weekly: window, monthly: window }
}

describe('Go allowance routing (#189, #212)', () => {
  it('still sends a zero-price model when every account has exhausted paid Go usage', async () => {
    const { gateway, host, adapter } = await setup()
    try {
      for (const account of accounts) host.health.load.update(account.apiKeyEnv, exhausted())
      expect(host.health.load.exhausted('ACCOUNT_A')).toBe(true)

      gateway.pushCompletions({ events: textEvents })
      const chunks = await drain(adapter.stream(request()))
      expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
      expect(gateway.headers.filter(h => h.authorization).map(h => h.authorization)).toEqual(['Bearer ACCOUNT_A'])
    } finally { await adapter.dispose() }
  })

  it('keeps preferring an account with paid usage remaining for a paid model', async () => {
    const { gateway, host, adapter } = await setup()
    try {
      host.health.load.update('ACCOUNT_A', exhausted())
      gateway.pushCompletions({ events: textEvents })
      const chunks = await drain(adapter.stream(request(PAID_MODEL)))
      expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
      expect(gateway.headers.filter(h => h.authorization).map(h => h.authorization)).toEqual(['Bearer ACCOUNT_B'])
    } finally { await adapter.dispose() }
  })

  it.each([FREE_MODEL, PAID_MODEL])('sends %s after /usage reports every plan is full', async model => {
    const { gateway, host, adapter } = await setup()
    const ctx = new Context()
    try {
      for (const account of accounts) {
        const ref = account.apiKeyEnv
        host.health.publish(ref, host.health.version(ref), { key: ref })
      }
      const now = Date.now()
      const limited = { status: 'rate-limited', percent: 100, resetsAt: new Date(now + 3_600_000).toISOString() }
      const ok = { status: 'ok', percent: 10, resetsAt: new Date(now + 3_600_000).toISOString() }
      const usage = { rolling: limited, weekly: ok, monthly: ok }
      await ctx.plugin(GoUsageService, {
        baseURL: () => gateway.url, proxyURL: () => '',
        resolveApiKey: async (ref?: string) => ref ?? 'ACCOUNT_A',
        activeRef: () => 'ACCOUNT_A',
        accountRefs: () => accounts.map(account => account.apiKeyEnv),
        onUsage: (ref, key, baseURL, value) => {
          if (baseURL === accountGateway(host.value()) && host.health.hasKey(ref, key)) host.health.load.update(ref, value)
        },
      })
      const service = ctx.get('opencodeGoUsage') as GoUsageService
      for (const account of accounts) {
        gateway.pushCompletions({ status: 200, body: JSON.stringify({ usage }) })
        await service.readAccount(account.apiKeyEnv)
        expect(host.health.load.exhausted(account.apiKeyEnv)).toBe(true)
      }

      const pool = host.manager.readPool()
      expect(pool.eligibleRefs).toHaveLength(accounts.length)
      expect(pool.coolingRefs).toEqual([])
      expect(pool.loads.every(load => !load.cooldown)).toBe(true)
      gateway.pushCompletions({ events: textEvents })
      const chunks = await drain(adapter.stream(request(model)))
      expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
      expect(gateway.headers.filter(h => h.authorization).map(h => h.authorization))
        .toEqual(['Bearer ACCOUNT_A', 'Bearer ACCOUNT_B', 'Bearer ACCOUNT_C', 'Bearer ACCOUNT_D', 'Bearer ACCOUNT_A'])
      expect(gateway.paths).toContain('/usage')
      expect(gateway.paths.some(path => path.includes('chat/completions'))).toBe(true)
    } finally {
      await ctx.fiber.dispose()
      await adapter.dispose()
    }
  })
})

describe('Console balance fallback (#212)', () => {
  it('sends only the selected key and honors a real gateway quota rejection until cooldown expires', async () => {
    const { gateway, host, adapter } = await setup()
    try {
      host.externalEdit({ accountMode: 'single', singleAccountId: 'ACCOUNT_B' })
      host.health.load.update('ACCOUNT_B', exhausted())
      gateway.pushCompletions({ events: textEvents })
      const paid = () => drain(adapter.stream(request(PAID_MODEL)))
      expect((await paid()).at(-1)).toMatchObject({ reason: { kind: 'stop' } })

      gateway.pushCompletions({ status: 403, body: JSON.stringify({ error: { type: 'BudgetLimitError', message: 'denied' } }) })
      expect((await paid()).at(-1)).toMatchObject({ reason: { failure: { code: 'QUOTA', status: 403 } } })
      await expect(paid()).rejects.toMatchObject({ code: 'QUOTA' })
      expect(gateway.headers.flatMap(h => h.authorization ?? [])).toEqual(['Bearer ACCOUNT_B', 'Bearer ACCOUNT_B'])
    } finally { await adapter.dispose() }
  })

  it('keeps free calls on the binding but moves paid calls to an account with allowance', async () => {
    const { gateway, host, adapter } = await setup()
    try {
      host.manager.selectSession(sessionId, 'ACCOUNT_A')
      host.health.load.update('ACCOUNT_A', exhausted())
      gateway.pushCompletions({ events: textEvents })
      await drain(adapter.stream(request()))
      expect(host.manager.sessionAccount(sessionId).ref).toBe('ACCOUNT_A')
      gateway.pushCompletions({ events: textEvents })
      await drain(adapter.stream(request(PAID_MODEL)))
      expect(gateway.headers.flatMap(h => h.authorization ?? [])).toEqual(['Bearer ACCOUNT_A', 'Bearer ACCOUNT_B'])
      expect(host.manager.sessionAccount(sessionId)).toMatchObject({
        ref: 'ACCOUNT_B', notice: { fromRef: 'ACCOUNT_A', toRef: 'ACCOUNT_B', reason: 'quota' },
      })
    } finally { await adapter.dispose() }
  })

  it('rechecks the plan before sending when usage changes during credential lookup', async () => {
    const { gateway, host, adapter } = await setup(ref => {
      if (ref === 'ACCOUNT_A') host.health.load.update(ref, exhausted())
    })
    try {
      host.manager.selectSession(sessionId, 'ACCOUNT_A')
      gateway.pushCompletions({ events: textEvents })
      expect((await drain(adapter.stream(request(PAID_MODEL)))).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
      expect(gateway.headers.flatMap(h => h.authorization ?? [])).toEqual(['Bearer ACCOUNT_B'])
      expect(host.manager.readPool().loads.every(load => load.inFlight === 0)).toBe(true)
    } finally { await adapter.dispose() }
  })

  it('tries each key at most once and preserves gateway errors when no balance is available', async () => {
    const { gateway, host, adapter } = await setup()
    try {
      for (const { apiKeyEnv } of accounts) {
        host.health.load.update(apiKeyEnv, exhausted())
        gateway.pushCompletions({ status: 402, body: JSON.stringify({ error: { type: 'CreditsError', message: 'No credit' } }) })
      }
      const paid = () => drain(adapter.stream(request(PAID_MODEL)))
      expect((await paid()).at(-1)).toMatchObject({ reason: { failure: { code: 'QUOTA', status: 402 } } })
      await expect(paid()).rejects.toMatchObject({ code: 'QUOTA' })
      expect(gateway.headers.flatMap(h => h.authorization ?? []).sort()).toEqual(accounts.map(row => 'Bearer ' + row.apiKeyEnv))
    } finally { await adapter.dispose() }
  })

  it('returns to the bound key after the only remaining plan is rejected, without a false switch notice', async () => {
    const { gateway, host, adapter } = await setup()
    try {
      host.manager.selectSession(sessionId, 'ACCOUNT_D')
      for (const ref of ['ACCOUNT_A', 'ACCOUNT_C', 'ACCOUNT_D']) host.health.load.update(ref, exhausted())
      gateway.pushCompletions({ status: 403, body: JSON.stringify({ error: { type: 'BudgetLimitError', message: 'denied' } }) })
      gateway.pushCompletions({ events: textEvents })
      expect((await drain(adapter.stream(request(PAID_MODEL)))).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
      expect(gateway.headers.flatMap(h => h.authorization ?? [])).toEqual(['Bearer ACCOUNT_B', 'Bearer ACCOUNT_D'])
      const session = host.manager.sessionAccount(sessionId)
      expect(session.ref).toBe('ACCOUNT_D')
      expect(session.notice).toBeUndefined()
    } finally { await adapter.dispose() }
  })

  it.each([
    [429, 'RateLimitError', 'rate-limit', 'ACCOUNT_D'],
    [403, 'BudgetLimitError', 'quota', 'ACCOUNT_A'],
    [401, 'AuthError', 'credential', 'ACCOUNT_A'],
  ] as const)('uses the actual %s rejection for failover when every plan is full', async (status, type, reason, binding) => {
    const { gateway, host, adapter } = await setup()
    try {
      host.manager.selectSession(sessionId, 'ACCOUNT_D')
      for (const account of accounts) host.health.load.update(account.apiKeyEnv, exhausted())
      gateway.pushCompletions({ status, body: JSON.stringify({ error: { type, message: 'denied' } }) })
      gateway.pushCompletions({ events: textEvents })
      expect((await drain(adapter.stream(request(PAID_MODEL)))).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
      expect(gateway.headers.flatMap(h => h.authorization ?? [])).toEqual(['Bearer ACCOUNT_D', 'Bearer ACCOUNT_A'])
      expect(host.manager.sessionAccount(sessionId)).toMatchObject({
        ref: binding, notice: { fromRef: 'ACCOUNT_D', toRef: 'ACCOUNT_A', reason },
      })
      expect(host.health.cooldown('ACCOUNT_D', accountGateway(host.value()))?.reason).toBe(reason)
    } finally { await adapter.dispose() }
  })
})

describe('free and paid scheduling (#251)', () => {
  it('assigns new free sessions to exhausted plans first, then the least monthly allowance, after balancing load', async () => {
    const { gateway, host, adapter } = await setup()
    try {
      const window = (percent: number) => ({ ...exhausted().monthly, percent, status: 'ok' as const })
      for (const [index, used] of [20, 90, 10, 50].entries()) {
        host.health.load.update(accounts[index]!.id, {
          rolling: window(index === 0 ? 99 : 10), weekly: window(index === 3 ? 100 : 0), monthly: window(used),
        })
      }
      for (const id of ['child1', 'child2', 'child3', 'child4']) {
        gateway.pushCompletions({ events: textEvents })
        await drain(adapter.stream(requestOf({ model: FREE_MODEL, sessionId: id as never })))
      }
      expect(gateway.headers.flatMap(h => h.authorization ?? [])).toEqual(
        ['D', 'B', 'A', 'C'].map(id => 'Bearer ACCOUNT_' + id))
    } finally { await adapter.dispose() }
  })

  it.each(['single', 'smart'] as const)('does not block free requests after a paid gateway rejection in %s mode', async mode => {
    const { gateway, host, adapter } = await setup()
    try {
      host.externalEdit({ accountMode: mode, singleAccountId: 'ACCOUNT_A', accounts: accounts.slice(0, 2) })
      gateway.pushCompletions({ status: 403, body: JSON.stringify({ error: { type: 'BudgetLimitError' } }) })
      gateway.pushCompletions({ events: textEvents })
      gateway.pushCompletions({ events: textEvents })
      await drain(adapter.stream(request(PAID_MODEL)))
      expect(host.manager.readPool().loads[0]?.cooldown).toMatchObject({ reason: 'quota', scope: 'paid' })
      if (mode === 'smart') host.manager.selectSession(sessionId, 'ACCOUNT_A')
      expect((await drain(adapter.stream(request()))).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
      expect(gateway.headers.at(-1)?.authorization).toBe('Bearer ACCOUNT_A')
      if (mode === 'single') await expect(drain(adapter.stream(request(PAID_MODEL)))).rejects.toMatchObject({ code: 'QUOTA' })
      else {
        gateway.pushCompletions({ events: textEvents })
        await drain(adapter.stream(request(PAID_MODEL)))
        expect(gateway.headers.at(-1)?.authorization).toBe('Bearer ACCOUNT_B')
      }
    } finally { await adapter.dispose() }
  })

  it('honors independent free limits and shared throttling even with a longer paid rejection', async () => {
    const { gateway, host, adapter } = await setup()
    try {
      host.externalEdit({ accountMode: 'single', singleAccountId: 'ACCOUNT_A' })
      gateway.pushCompletions({ status: 403, body: JSON.stringify({ error: { type: 'FreeUsageLimitError' } }) })
      await drain(adapter.stream(request()))
      await expect(drain(adapter.stream(request()))).rejects.toMatchObject({ code: 'QUOTA' })
      gateway.pushCompletions({ events: textEvents })
      await drain(adapter.stream(request(PAID_MODEL)))
      const ref = 'ACCOUNT_B'
      const version = host.health.version(ref)
      host.health.remember(ref, version, gateway.url, 1000, 'quota', undefined, 100, 'paid')
      host.health.remember(ref, version, gateway.url, 100, 'rate-limit', undefined, 100)
      expect(host.health.cooldown(ref, gateway.url, 150, undefined, 'free')?.reason).toBe('rate-limit')
      expect(host.health.cooldown(ref, gateway.url, 300, undefined, 'free')).toBeUndefined()
      expect(host.health.cooldown(ref, gateway.url, 300, undefined, 'paid')?.reason).toBe('quota')
    } finally { await adapter.dispose() }
  })
})

describe('explicit account locks and parent routing (#251)', () => {
  const lock = { mode: 'lock', ref: 'ACCOUNT_A', children: true } as const
  const child = (id: string, model = FREE_MODEL) => requestOf({ sessionId: id as never, model })
  const automatic = { mode: 'auto', children: false } as const

  it('applies a synchronized lock to existing and future descendants, including auxiliary calls, until explicitly removed', async () => {
    const { gateway, host: { manager, health }, adapter } = await setup()
    try {
      manager.activity.describe('child', sessionId)
      manager.selectSession('child', 'ACCOUNT_B')
      expect(manager.setRouteRule(sessionId, lock)).toBe('applied')
      manager.activity.describe('nested', 'child')
      health.load.update('ACCOUNT_A', exhausted())
      for (const req of [request(), child('child'), child('nested'), { ...child('nested'), purpose: 'session-title' } as never]) {
        gateway.pushCompletions({ events: textEvents })
        await drain(adapter.stream(req))
      }
      expect(gateway.headers.flatMap(h => h.authorization ?? [])).toEqual(Array(4).fill('Bearer ACCOUNT_A'))
      expect(manager.readRoutes().sessions.find(s => s.id === 'nested')).toMatchObject({
        preferred: 'ACCOUNT_A', control: { inheritedFrom: sessionId, mode: 'lock' }, last: { reason: 'lock' },
      })
      await expect(drain(adapter.stream(child('child', PAID_MODEL)))).rejects.toMatchObject({ code: 'QUOTA' })
      expect(gateway.headers.filter(h => h.authorization)).toHaveLength(4)
      expect(() => manager.selectSession('nested', 'ACCOUNT_B')).toThrow()
      expect(manager.resetSession('child')).toBe('rejected')
      expect(manager.setRouteRule('child', automatic)).toBe('rejected')
      expect(manager.setRouteRule(sessionId, { ...lock, ref: 'ACCOUNT_C' })).toBe('applied')
      expect(manager.sessionAccount('nested').ref).toBe('ACCOUNT_C')
      expect(manager.setRouteRule(sessionId, automatic)).toBe('applied')
      expect(manager.sessionAccount('child').ref).toBe('ACCOUNT_B')
      expect(manager.bindPoolSession('nested').control).toBeUndefined()
    } finally { await adapter.dispose() }
  })

  it.each([[429, 'RateLimitError'], [403, 'BudgetLimitError'], [401, 'AuthError']] as const)(
    'never borrows another account after a locked %s rejection', async (status, type) => {
      const { gateway, host: { manager }, adapter } = await setup()
      try {
        manager.setRouteRule(sessionId, lock)
        gateway.pushCompletions({ status, body: JSON.stringify({ error: { type } }) })
        gateway.pushCompletions({ events: textEvents })
        expect((await drain(adapter.stream(request(PAID_MODEL)))).at(-1)).toMatchObject({ reason: { kind: 'error' } })
        expect(gateway.headers.flatMap(h => h.authorization ?? [])).toEqual(['Bearer ACCOUNT_A'])
        await drain(adapter.stream(child('independent', PAID_MODEL)))
        expect(gateway.headers.at(-1)?.authorization).toBe('Bearer ACCOUNT_B')
      } finally { await adapter.dispose() }
    })

  it('fails closed when the locked identity is disabled, removed or replaced under the same ref', async () => {
    const { gateway, host: { manager, externalEdit }, adapter } = await setup()
    try {
      manager.setRouteRule(sessionId, lock)
      for (const roster of [[{ ...accounts[0]!, enabled: false }, ...accounts.slice(1)], accounts.slice(1),
        [{ ...accounts[0]!, id: 'replacement' }, ...accounts.slice(1)]]) {
        externalEdit({ accounts: roster })
        await expect(drain(adapter.stream(request()))).rejects.toMatchObject({ code: 'MISSING_CREDENTIAL' })
        expect(manager.readRoutes().sessions[0]?.control).toMatchObject({ mode: 'lock', unavailable: true })
      }
      expect(gateway.headers.filter(h => h.authorization)).toHaveLength(0)
      expect(manager.setRouteRule(sessionId, automatic)).toBe('applied')
      gateway.pushCompletions({ events: textEvents })
      await drain(adapter.stream(request()))
    } finally { await adapter.dispose() }
  })

  it('keeps a soft follower on its parent across free requests, paid fallback, and manual parent switches', async () => {
    const { gateway, host: { manager, health }, adapter } = await setup()
    try {
      manager.selectSession(sessionId, 'ACCOUNT_A')
      manager.activity.describe('child', sessionId)
      manager.activity.describe('other', sessionId)
      manager.selectSession('other', 'ACCOUNT_C')
      expect(manager.setRouteRule('child', { mode: 'follow', children: false })).toBe('applied')
      health.load.update('ACCOUNT_A', exhausted())
      for (const model of [FREE_MODEL, PAID_MODEL, FREE_MODEL]) {
        gateway.pushCompletions({ events: textEvents })
        await drain(adapter.stream(child('child', model)))
      }
      expect(gateway.headers.flatMap(h => h.authorization ?? [])).toEqual(['Bearer ACCOUNT_A', 'Bearer ACCOUNT_B', 'Bearer ACCOUNT_A'])
      manager.selectSession(sessionId, 'ACCOUNT_D')
      expect(manager.sessionAccount('child').ref).toBe('ACCOUNT_D')
      expect(manager.sessionAccount('other').ref).toBe('ACCOUNT_C')
      manager.setRouteRule(sessionId, { ...automatic, children: true })
      expect(manager.sessionAccount('other').ref).toBe('ACCOUNT_D')
      manager.setRouteRule(sessionId, { ...lock, children: false })
      expect(manager.sessionAccount('other').ref).toBe('ACCOUNT_C')
      expect(manager.bindPoolSession('child')).toMatchObject({ control: 'follow', ref: 'ACCOUNT_A' })
    } finally { await adapter.dispose() }
  })
})
