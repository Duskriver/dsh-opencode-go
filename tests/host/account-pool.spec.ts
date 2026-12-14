import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SessionAffinity } from '../../src/host/accounts/affinity.ts'
import { createGoAccountRouter, GoAccountManager } from '../../src/host/accounts/index.ts'
import { OpencodeGoAdapter } from '../../src/host/llm/adapter.ts'
import { parseAccountCommand, parseAccountPoolStatus, enabledAccounts } from '../../src/shared/contracts.ts'
import { accountHarness, drain, requestOf } from '../support/host.ts'
import { mockGateway, listingBody, textEvents, closeMockGateways } from '../support/gateway.ts'

const accounts = ['A', 'B', 'C'].map(id => ({ id, name: id, apiKeyEnv: 'KEY_' + id, enabled: true }))
const request = (id: string) => requestOf({ sessionId: id as never })
afterEach(closeMockGateways)

describe('unified account pool', () => {
  it('enables legacy accounts without a write and excludes disabled accounts from manual routing', async () => {
    const legacy = accounts.map(({ enabled: _, ...row }) => row)
    const host = accountHarness({ accounts: legacy, apiKeyEnv: 'KEY_C' })
    expect(enabledAccounts(host.value())).toEqual(legacy)
    expect(host.manager.bindPoolSession('session').ref).toBe('KEY_A')
    expect(host.revision()).toBe(0)
    expect(await host.manager.execute({ kind: 'set-account-enabled', ref: 'KEY_B', value: false })).toBe('applied')
    expect(enabledAccounts(host.value())).toEqual([legacy[0], legacy[2]])
    expect(() => host.manager.selectSession('session', 'KEY_B')).toThrow()
    expect(() => parseAccountCommand({ kind: 'set-account-enabled', ref: 'KEY_A', value: 'true' })).toThrow()
    expect(() => parseAccountPoolStatus({ ...host.manager.readPool(), loads: [{ inFlight: -1 }] })).toThrow()
  })

  it.each([true, undefined])('balances simultaneous requests before key resolution and drains on cancellation (enabled=%s)', async enabled => {
    const gateway = await mockGateway({ status: 200, body: listingBody([requestOf().model]) })
    const host = accountHarness({ accounts: accounts.map(row => ({ ...row, enabled })), baseURL: gateway.url })
    const barrier = Promise.withResolvers<void>()
    const resolveApiKey = vi.fn(async cfg => { await barrier.promise; return cfg.apiKeyEnv })
    const adapter = new OpencodeGoAdapter({ config: host.value, accountRouter: createGoAccountRouter(host.manager), resolveApiKey })
    const stop = new AbortController()
    const loads = () => host.manager.readPool().loads.map(row => row.inFlight)
    try {
      const prepared = await adapter.prepareCall(requestOf().provider, requestOf().model)
      const calls = Array.from({ length: 9 }, (_, i) => drain(prepared.stream({ ...request('s' + i), signal: stop.signal })))
      await vi.waitFor(() => expect(resolveApiKey).toHaveBeenCalledTimes(9))
      expect(loads()).toEqual([3, 3, 3])
      const same = drain(prepared.stream({ ...request('s0'), signal: stop.signal }))
      await vi.waitFor(() => expect(loads()).toEqual([4, 3, 3]))
      expect(host.manager.readPool().loads.map(row => row.sessions)).toEqual([3, 3, 3])
      stop.abort()
      await Promise.all([...calls, same])
      expect(loads()).toEqual([0, 0, 0])
      expect(gateway.bodies).toHaveLength(0)
    } finally { barrier.resolve(); await adapter.dispose() }
  })

  it.each([['RateLimitError', 'KEY_A'], ['BudgetLimitError', 'KEY_B']])('handles %s before output and preserves cache identity', async (type, expected) => {
    const gateway = await mockGateway({ status: 200, body: listingBody([requestOf().model]) })
    const dir = await mkdtemp(join(tmpdir(), 'dsh-failover-'))
    const file = join(dir, 'sessions.json')
    const cache = new SessionAffinity(file)
    const { value } = accountHarness({ baseURL: gateway.url, accounts: accounts.slice(0, 2) })
    const manager = new GoAccountManager(value, { warn: vi.fn() }, undefined, undefined, cache)
    const adapter = new OpencodeGoAdapter({ config: value, accountRouter: createGoAccountRouter(manager),
      resolveApiKey: async cfg => cfg.apiKeyEnv })
    try {
      gateway.pushCompletions({ status: 429, body: JSON.stringify({ error: { type, message: 'denied' } }) })
      gateway.pushCompletions({ events: textEvents })
      const chunks = await drain(adapter.stream(request('stable')))
      expect(chunks.filter(chunk => chunk.type === 'finish')).toEqual([expect.objectContaining({ reason: { kind: 'stop' } })])
      expect(manager.sessionAccount('stable').ref).toBe(expected)
      expect(gateway.headers.filter(h => h.authorization).map(h => [h.authorization, h['x-opencode-session']]))
        .toEqual([['Bearer KEY_A', 'stable'], ['Bearer KEY_B', 'stable']])
      expect(manager.readPool().loads.map(row => row.inFlight)).toEqual([0, 0])

      await cache.flush()
      expect(await readFile(file, 'utf8')).not.toMatch(/stable|KEY_[AB]/)
      const restored = new SessionAffinity(file)
      const next = new GoAccountManager(value, { warn: vi.fn() }, undefined, undefined, restored)
      // Keep the saved account busy so a cold start would choose the other account.
      const other = expected === 'KEY_A' ? 'KEY_B' : 'KEY_A'
      const release = next.health.load.reserve(expected)
      try {
        expect(next.health.candidates(value(), gateway.url)[0]).toBe(other)
        expect(next.bindPoolSession('stable').ref).toBe(expected)
      } finally { release() }
      next.removeSession('stable')
      await restored.flush()
      expect(new SessionAffinity(file).restore('stable', gateway.url, value().accounts)).toBeUndefined()
    } finally {
      await adapter.dispose()
      await cache.flush()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('never sends to a disabled key, even on prepared calls, and does not migrate back on re-enable', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody([requestOf().model]) })
    const host = accountHarness({ baseURL: gateway.url, accounts: accounts.slice(0, 2) })
    const adapter = new OpencodeGoAdapter({ config: host.value, accountRouter: createGoAccountRouter(host.manager),
      resolveApiKey: async cfg => cfg.apiKeyEnv })
    const toggle = (ref: string, value: boolean) => host.manager.execute({ kind: 'set-account-enabled', ref, value })
    try {
      const prepared = await adapter.prepareCall(requestOf().provider, requestOf().model)
      host.manager.selectSession('s', 'KEY_A')
      await toggle('KEY_A', false)
      gateway.pushCompletions({ events: textEvents })
      await drain(prepared.stream(request('s')))
      await toggle('KEY_A', true)
      gateway.pushCompletions({ events: textEvents })
      await drain(prepared.stream(request('s')))
      await toggle('KEY_A', false)
      await toggle('KEY_B', false)
      await expect(drain(prepared.stream(request('s')))).rejects.toMatchObject({ code: 'MISSING_CREDENTIAL' })
      expect(gateway.headers.filter(h => h.authorization).map(h => h.authorization)).toEqual(['Bearer KEY_B', 'Bearer KEY_B'])
    } finally { await adapter.dispose() }
  })

  it('uses fresh quota to break load ties, respects exhaustion and expires old readings', () => {
    const { health, value } = accountHarness({ accounts })
    const config = value()
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    try {
      const quota = (percent: number) => {
        const window = { percent, status: 'ok' as const, resetsAt: new Date(now + 600_000).toISOString() }
        return { rolling: window, weekly: window, monthly: window }
      }
      health.load.update('KEY_A', quota(90))
      expect(health.candidates(config, config.baseURL)[0]).toBe('KEY_A')
      health.load.update('KEY_B', quota(100))
      health.load.update('KEY_C', quota(20))
      expect(health.candidates(config, config.baseURL)).toEqual(['KEY_C', 'KEY_A', 'KEY_B'])
      expect(health.poolCooldown('KEY_B', config.baseURL)?.reason).toBe('quota')
      const release = health.load.reserve('KEY_C', 'busy')
      expect(health.candidates(config, config.baseURL)[0]).toBe('KEY_A')
      release()
      clock.mockReturnValue(now + 300_001)
      expect(health.poolCooldown('KEY_B', config.baseURL)).toBeUndefined()
      expect(health.load.snapshot(['KEY_C'])).toEqual([{ sessions: 0, inFlight: 0 }])
    } finally { clock.mockRestore() }
  })

  it('flushes changes queued during a write to the default session cache', async () => {
    const cache = new SessionAffinity()
    cache.save('first', 'gateway', accounts[0]!)
    cache.save('second', 'gateway', accounts[1]!)
    cache.forget('first')
    cache.save('second', 'gateway', accounts[2]!)
    await cache.flush()
    const restored = new SessionAffinity()
    expect(restored.restore('first', 'gateway', accounts)).toBeUndefined()
    expect(restored.restore('second', 'gateway', accounts)).toBe('KEY_C')
    expect(restored.restore('second', 'other', accounts)).toBeUndefined()
  })

  it('restores only matching, enabled accounts across restarts without persisting raw identifiers', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-affinity-'))
    try {
      const path = join(dir, 'sessions.json')
      const host = accountHarness({ accounts })
      const cache = new SessionAffinity(path)
      const manager = new GoAccountManager(host.value, { warn: vi.fn() }, host.health, undefined, cache)
      manager.selectSession('private-session', 'KEY_C')
      await cache.flush()
      expect(await readFile(path, 'utf8')).not.toMatch(/private-session|KEY_C/)
      const next = new GoAccountManager(host.value, { warn: vi.fn() }, host.health, undefined, new SessionAffinity(path))
      expect(next.bindPoolSession('private-session').ref).toBe('KEY_C')
      host.externalEdit({ accounts: accounts.map(a => ({ ...a, enabled: a.id !== 'C' })) })
      const last = new GoAccountManager(host.value, { warn: vi.fn() }, host.health, undefined, new SessionAffinity(path))
      expect(last.bindPoolSession('private-session').ref).not.toBe('KEY_C')
    } finally { await rm(dir, { recursive: true, force: true }) }
  })
})
