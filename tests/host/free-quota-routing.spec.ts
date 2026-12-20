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

async function setup() {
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
    resolveApiKey: async cfg => cfg.apiKeyEnv,
  })
  return { gateway, host, adapter }
}

const request = (model = FREE_MODEL) => requestOf({ model, sessionId: 'issue189-session' as never })
const exhausted = () => {
  const window = { status: 'rate-limited' as const, percent: 100, resetsAt: new Date(Date.now() + 3_600_000).toISOString() }
  return { rolling: window, weekly: window, monthly: window }
}

describe('free-model quota routing (#189)', () => {
  it('still sends a zero-price model when every account has exhausted paid Go usage', async () => {
    const { gateway, host, adapter } = await setup()
    try {
      for (const account of accounts) host.health.load.update(account.apiKeyEnv, exhausted())
      // The paid allowance is still exhausted in the pool view.
      expect(host.health.poolCooldown('ACCOUNT_A', accountGateway(host.value()))).toMatchObject({ reason: 'quota' })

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

  it('keeps the free-model request working after real /usage reads are written back', async () => {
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
        expect(host.health.poolCooldown(account.apiKeyEnv, accountGateway(host.value()))).toMatchObject({ reason: 'quota' })
      }

      gateway.pushCompletions({ events: textEvents })
      const chunks = await drain(adapter.stream(request()))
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
