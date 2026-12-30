import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { GoUsageService, type AllowancePreflightResult } from '../../src/host/usage.ts'
import { accountGateway } from '../../src/host/accounts/health.ts'
import { OpencodeGoAdapter } from '../../src/host/llm/adapter.ts'
import { createGoAccountRouter } from '../../src/host/accounts/index.ts'
import { accountHarness, drain, requestOf } from '../support/host.ts'
import { mockGateway, textEvents, closeMockGateways } from '../support/gateway.ts'
import { modelEntry, modelsDocument, pricedGoEntry } from '../support/data.ts'

const FREE_MODEL = 'subq-savant-1.4-free'
const PAID_MODEL = 'paid-model'
const accountsOf = (allowBalance?: boolean) => ['ACCOUNT_A', 'ACCOUNT_B', 'ACCOUNT_C', 'ACCOUNT_D'].map(id => ({
  id, name: id, apiKeyEnv: id, ...(allowBalance ? { allowBalance: true } : {}),
}))
afterEach(closeMockGateways)

async function setup(options: {
  onResolve?: (ref: string) => void
  allowBalance?: boolean
  preflightAllowance?: (ref: string, signal?: AbortSignal) => Promise<AllowancePreflightResult>
} = {}) {
  const gateway = await mockGateway({
    status: 200,
    body: modelsDocument({
      [FREE_MODEL]: modelEntry({ name: 'SubQ Savant 1.4 Free' }),
      [PAID_MODEL]: pricedGoEntry({ name: 'Paid Model' }),
    }),
  })
  const rows = accountsOf(options.allowBalance)
  const host = accountHarness({ baseURL: gateway.url, accounts: rows, apiKeyEnv: 'ACCOUNT_A' })
  const adapter = new OpencodeGoAdapter({
    config: host.value, accountRouter: createGoAccountRouter(host.manager),
    resolveApiKey: async cfg => { options.onResolve?.(cfg.apiKeyEnv); return cfg.apiKeyEnv },
    ...(options.preflightAllowance ? { preflightAllowance: options.preflightAllowance } : {}),
  })
  return { gateway, host, adapter, accounts: rows }
}

const sessionId = 'quota-session'
const request = (model = FREE_MODEL) => requestOf({ model, sessionId: sessionId as never })
const exhausted = () => {
  const window = { status: 'rate-limited' as const, percent: 100, resetsAt: new Date(Date.now() + 3_600_000).toISOString() }
  return { rolling: window, weekly: window, monthly: window }
}
const availableUsage = () => {
  const window = { status: 'ok' as const, percent: 25, resetsAt: new Date(Date.now() + 3_600_000).toISOString() }
  return { rolling: window, weekly: window, monthly: window }
}

describe('Go allowance routing (#189, #212, #239)', () => {
  it('still sends a zero-price model when every account has exhausted paid Go usage and allowBalance is off', async () => {
    const { gateway, host, adapter, accounts } = await setup()
    try {
      for (const account of accounts) host.health.load.update(account.apiKeyEnv, exhausted())
      expect(host.health.load.exhausted('ACCOUNT_A')).toBe(true)

      gateway.pushCompletions({ events: textEvents })
      const chunks = await drain(adapter.stream(request()))
      expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
      expect(gateway.headers.filter(h => h.authorization).map(h => h.authorization)).toEqual(['Bearer ACCOUNT_A'])
    } finally { await adapter.dispose() }
  })

  it('blocks paid models locally with a clear Allow balance message when every account is exhausted and allowBalance is off by default', async () => {
    const { gateway, host, adapter, accounts } = await setup()
    try {
      for (const account of accounts) {
        host.health.publish(account.apiKeyEnv, host.health.version(account.apiKeyEnv), { key: account.apiKeyEnv })
        host.health.load.update(account.apiKeyEnv, exhausted())
      }
      await expect(drain(adapter.stream(request(PAID_MODEL)))).rejects.toMatchObject({
        code: 'QUOTA',
        message: expect.stringContaining('Allow balance'),
      })
      expect(gateway.headers.filter(h => h.authorization)).toEqual([])
      expect(host.manager.readPool().coolingRefs).toEqual(accounts.map(row => row.apiKeyEnv))
    } finally { await adapter.dispose() }
  })

  it('blocks single-account paid calls when allowBalance is off, and unblocks after toggling allowBalance on', async () => {
    const { gateway, host, adapter } = await setup()
    try {
      host.externalEdit({ accountMode: 'single', singleAccountId: 'ACCOUNT_B' })
      host.health.load.update('ACCOUNT_B', exhausted())

      await expect(drain(adapter.stream(request(PAID_MODEL)))).rejects.toMatchObject({
        code: 'QUOTA',
        message: expect.stringContaining('Allow balance'),
      })
      expect(gateway.headers.flatMap(h => h.authorization ?? [])).toEqual([])

      // Free model still works with allowBalance off.
      gateway.pushCompletions({ events: textEvents })
      expect((await drain(adapter.stream(request(FREE_MODEL)))).at(-1)).toMatchObject({ reason: { kind: 'stop' } })

      // Enabling allowBalance lets paid requests fall back to Console balance immediately.
      expect(await host.manager.execute({ kind: 'set-account-allow-balance', ref: 'ACCOUNT_B', value: true })).toBe('applied')
      gateway.pushCompletions({ events: textEvents })
      expect((await drain(adapter.stream(request(PAID_MODEL)))).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
      expect(gateway.headers.flatMap(h => h.authorization ?? [])).toEqual(['Bearer ACCOUNT_B', 'Bearer ACCOUNT_B'])
    } finally { await adapter.dispose() }
  })

  it('skips exhausted accounts without allowBalance and falls back only to accounts with allowBalance enabled', async () => {
    const { gateway, host, adapter, accounts } = await setup()
    try {
      for (const account of accounts) {
        host.health.publish(account.apiKeyEnv, host.health.version(account.apiKeyEnv), { key: account.apiKeyEnv })
        host.health.load.update(account.apiKeyEnv, exhausted())
      }
      expect(await host.manager.execute({ kind: 'set-account-allow-balance', ref: 'ACCOUNT_C', value: true })).toBe('applied')

      const pool = host.manager.readPool()
      expect(pool.coolingRefs).toEqual(['ACCOUNT_A', 'ACCOUNT_B', 'ACCOUNT_D'])
      gateway.pushCompletions({ events: textEvents })
      expect((await drain(adapter.stream(request(PAID_MODEL)))).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
      expect(gateway.headers.flatMap(h => h.authorization ?? [])).toEqual(['Bearer ACCOUNT_C'])
    } finally { await adapter.dispose() }
  })

  it('preflights /usage on cold start when allowBalance is off and blocks exhausted paid requests before hitting inference', async () => {
    const preflight = vi.fn(async (ref: string): Promise<AllowancePreflightResult> => ({
      status: 'ok', usage: exhausted(), key: ref,
    }))
    const { gateway, host, adapter } = await setup({ preflightAllowance: preflight })
    try {
      host.externalEdit({ accountMode: 'single', singleAccountId: 'ACCOUNT_B' })
      // Cold start: credential not yet probed and no fresh quota snapshot.
      expect(host.health.load.hasFreshQuota('ACCOUNT_B')).toBe(false)
      await expect(drain(adapter.stream(request(PAID_MODEL)))).rejects.toMatchObject({
        code: 'QUOTA',
        message: expect.stringContaining('Allow balance'),
      })
      expect(preflight).toHaveBeenCalledTimes(1)
      expect(preflight).toHaveBeenCalledWith('ACCOUNT_B', expect.any(AbortSignal))
      expect(gateway.headers.flatMap(h => h.authorization ?? [])).toEqual([])
      expect(host.health.load.hasFreshQuota('ACCOUNT_B')).toBe(true)

      // Subsequent call within 2 min uses the fresh cache directly with zero extra preflight calls.
      await expect(drain(adapter.stream(request(PAID_MODEL)))).rejects.toMatchObject({
        code: 'QUOTA',
        message: expect.stringContaining('Allow balance'),
      })
      expect(preflight).toHaveBeenCalledTimes(1)
    } finally { await adapter.dispose() }
  })

  it('skips preflight when allowBalance is on, for free models, or when fresh quota already exists; fails open on preflight unavailable', async () => {
    const preflight = vi.fn(async (ref: string): Promise<AllowancePreflightResult> => {
      if (ref === 'ACCOUNT_A') return { status: 'no-go-subscription', key: ref }
      if (ref === 'ACCOUNT_B') return { status: 'unavailable' }
      return { status: 'ok', usage: availableUsage(), key: ref }
    })
    const { gateway, host, adapter } = await setup({ preflightAllowance: preflight })
    try {
      // Free model never triggers preflight.
      gateway.pushCompletions({ events: textEvents })
      expect((await drain(adapter.stream(request(FREE_MODEL)))).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
      expect(preflight).not.toHaveBeenCalled()

      // Smart routing paid call: ACCOUNT_A fails preflight with no-go-subscription (skipped without inference),
      // ACCOUNT_B returns unavailable (fails open and sends inference).
      gateway.pushCompletions({ events: textEvents })
      expect((await drain(adapter.stream(request(PAID_MODEL)))).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
      expect(preflight.mock.calls.map(call => call[0])).toEqual(['ACCOUNT_A', 'ACCOUNT_B'])
      expect(gateway.headers.flatMap(h => h.authorization ?? [])).toEqual(['Bearer ACCOUNT_A', 'Bearer ACCOUNT_B'])
      expect(host.health.cooldown('ACCOUNT_A', accountGateway(host.value()))?.reason).toBe('quota')

      // Account with allowBalance enabled skips preflight even on cold start.
      preflight.mockClear()
      expect(await host.manager.execute({ kind: 'set-account-allow-balance', ref: 'ACCOUNT_C', value: true })).toBe('applied')
      host.externalEdit({ accountMode: 'single', singleAccountId: 'ACCOUNT_C' })
      gateway.pushCompletions({ events: textEvents })
      expect((await drain(adapter.stream(request(PAID_MODEL)))).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
      expect(preflight).not.toHaveBeenCalled()
    } finally { await adapter.dispose() }
  })

  it('keeps preferring an account with paid usage remaining for a paid model', async () => {
    const { gateway, host, adapter } = await setup({ allowBalance: true })
    try {
      host.health.load.update('ACCOUNT_A', exhausted())
      gateway.pushCompletions({ events: textEvents })
      const chunks = await drain(adapter.stream(request(PAID_MODEL)))
      expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
      expect(gateway.headers.filter(h => h.authorization).map(h => h.authorization)).toEqual(['Bearer ACCOUNT_B'])
    } finally { await adapter.dispose() }
  })

  it.each([FREE_MODEL, PAID_MODEL])('sends %s after /usage reports every plan is full when allowBalance is enabled', async model => {
    const { gateway, host, adapter, accounts } = await setup({ allowBalance: true })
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

describe('Console balance fallback (#212, #239)', () => {
  it('sends only the selected key when allowBalance is enabled and honors a real gateway quota rejection until cooldown expires', async () => {
    const { gateway, host, adapter } = await setup({ allowBalance: true })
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

      // Toggling allowBalance off then back on clears a prior gateway quota cooldown.
      expect(await host.manager.execute({ kind: 'set-account-allow-balance', ref: 'ACCOUNT_B', value: false })).toBe('applied')
      expect(await host.manager.execute({ kind: 'set-account-allow-balance', ref: 'ACCOUNT_B', value: true })).toBe('applied')
      gateway.pushCompletions({ events: textEvents })
      expect((await paid()).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
      expect(gateway.headers.flatMap(h => h.authorization ?? [])).toEqual(['Bearer ACCOUNT_B', 'Bearer ACCOUNT_B', 'Bearer ACCOUNT_B'])
    } finally { await adapter.dispose() }
  })

  it('keeps free calls on the binding but moves paid calls to an account with allowance', async () => {
    const { gateway, host, adapter } = await setup({ allowBalance: true })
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
    const { gateway, host, adapter } = await setup({
      allowBalance: true,
      onResolve: ref => { if (ref === 'ACCOUNT_A') host.health.load.update(ref, exhausted()) },
    })
    try {
      host.manager.selectSession(sessionId, 'ACCOUNT_A')
      gateway.pushCompletions({ events: textEvents })
      expect((await drain(adapter.stream(request(PAID_MODEL)))).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
      expect(gateway.headers.flatMap(h => h.authorization ?? [])).toEqual(['Bearer ACCOUNT_B'])
      expect(host.manager.readPool().loads.every(load => load.inFlight === 0)).toBe(true)
    } finally { await adapter.dispose() }
  })

  it('tries each balance-enabled key at most once and preserves gateway errors when no balance is available', async () => {
    const { gateway, host, adapter, accounts } = await setup({ allowBalance: true })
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
    const { gateway, host, adapter } = await setup({ allowBalance: true })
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
  ] as const)('uses the actual %s rejection for failover when every plan is full and allowBalance is enabled', async (status, type, reason, binding) => {
    const { gateway, host, adapter, accounts } = await setup({ allowBalance: true })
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

  it.each([
    { label: 'EntitlementError', body: { error: { type: 'EntitlementError', message: 'OpenCode Go subscription required.' } } },
    { label: 'ended Go subscription message', body: { error: { message: 'Your OpenCode Go subscription has ended. Get it back at https://opencode.ai/console/org_test/go.' } } },
    { label: 'PermissionError with inactive Go subscription', body: { error: { type: 'PermissionError', message: 'Go subscription is inactive' } } },
  ])('fails over in smart routing on HTTP 403 $label', async ({ body }) => {
    const { gateway, host, adapter } = await setup()
    try {
      gateway.pushCompletions({ status: 403, body: JSON.stringify(body) })
      gateway.pushCompletions({ events: textEvents })
      expect((await drain(adapter.stream(request(PAID_MODEL)))).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
      expect(gateway.headers.flatMap(h => h.authorization ?? [])).toEqual(['Bearer ACCOUNT_A', 'Bearer ACCOUNT_B'])
      expect(host.health.cooldown('ACCOUNT_A', accountGateway(host.value()))?.reason).toBe('quota')
      expect(host.manager.sessionAccount(sessionId)).toMatchObject({
        ref: 'ACCOUNT_B',
        notice: { fromRef: 'ACCOUNT_A', toRef: 'ACCOUNT_B', reason: 'quota' },
      })
    } finally { await adapter.dispose() }
  })
})
