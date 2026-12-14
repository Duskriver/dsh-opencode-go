import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SessionAffinity } from '../../src/host/accounts/affinity.ts'
import { createGoAccountRouter, GoAccountManager } from '../../src/host/accounts/index.ts'
import { OpencodeGoAdapter } from '../../src/host/llm/adapter.ts'
import { parseAccountCommand, parseSubagentPoolStatus, usesAccountPool } from '../../src/shared/contracts.ts'
import { accountHarness, drain, requestOf } from '../support/host.ts'
import { mockGateway, listingBody, textEvents, closeMockGateways } from '../support/gateway.ts'

const accounts = ['A', 'B', 'C'].map(id => ({ id, name: id, apiKeyEnv: 'KEY_' + id, enabled: true }))
const request = (id: string) => requestOf({ sessionId: id as never })
afterEach(closeMockGateways)

describe('unified account pool', () => {
  it('requires an explicit migration of legacy backups and keeps disabled accounts out of manual routing', async () => {
    const legacy = accounts.map(({ enabled: _, ...row }) => row)
    const host = accountHarness({ accounts: legacy, autoSwitch: true, autoAssignSubagents: true })
    expect(usesAccountPool(host.value())).toBe(false)
    expect(await host.manager.execute({ kind: 'enable-pool' })).toBe('applied')
    expect(host.value()).toMatchObject({ accounts, autoSwitch: false, autoAssignSubagents: false })
    expect(host.revision()).toBe(1)
    expect(await host.manager.execute({ kind: 'set-account-enabled', ref: 'KEY_B', value: false })).toBe('applied')
    expect(() => host.manager.selectSession('session', 'KEY_B')).toThrow()
    expect(await host.manager.execute({ kind: 'enable-pool' })).toBe('rejected')
    expect(() => parseAccountCommand({ kind: 'set-account-enabled', ref: 'KEY_A', value: 'true' })).toThrow()
    expect(() => parseSubagentPoolStatus({ ...host.manager.subagentPool(), loads: [{ inFlight: -1 }] })).toThrow()
  })

  it('reserves simultaneous requests before credential resolution, sticks to sessions and drains on cancellation', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody([requestOf().model]) })
    const host = accountHarness({ accounts, baseURL: gateway.url })
    const barrier = Promise.withResolvers<void>()
    const resolveApiKey = vi.fn(async cfg => { await barrier.promise; return cfg.apiKeyEnv })
    const adapter = new OpencodeGoAdapter({ config: host.value, accountRouter: createGoAccountRouter(host.manager), resolveApiKey })
    const stop = new AbortController()
    const loads = () => host.manager.subagentPool().loads!.map(row => row.inFlight)
    try {
      const prepared = await adapter.prepareCall(requestOf().provider, requestOf().model)
      const calls = Array.from({ length: 9 }, (_, i) => drain(prepared.stream({ ...request('s' + i), signal: stop.signal })))
      await vi.waitFor(() => expect(resolveApiKey).toHaveBeenCalledTimes(9))
      expect(loads()).toEqual([3, 3, 3])
      const same = drain(prepared.stream({ ...request('s0'), signal: stop.signal }))
      await vi.waitFor(() => expect(loads()).toEqual([4, 3, 3]))
      expect(host.manager.subagentPool().loads!.map(row => row.sessions)).toEqual([3, 3, 3])
      stop.abort()
      await Promise.all([...calls, same])
      expect(loads()).toEqual([0, 0, 0])
      expect(gateway.bodies).toHaveLength(0)
    } finally { barrier.resolve(); await adapter.dispose() }
  })

  it.each([['RateLimitError', 'KEY_A'], ['BudgetLimitError', 'KEY_B']])('handles %s before output and preserves cache identity', async (type, expected) => {
    const gateway = await mockGateway({ status: 200, body: listingBody([requestOf().model]) })
    const host = accountHarness({ baseURL: gateway.url, accounts: accounts.slice(0, 2) })
    const adapter = new OpencodeGoAdapter({ config: host.value, accountRouter: createGoAccountRouter(host.manager),
      resolveApiKey: async cfg => cfg.apiKeyEnv })
    try {
      gateway.pushCompletions({ status: 429, body: JSON.stringify({ error: { type, message: 'denied' } }) })
      gateway.pushCompletions({ events: textEvents })
      await drain(adapter.stream(request('stable')))
      expect(host.manager.sessionAccount('stable').ref).toBe(expected)
      expect(gateway.headers.filter(h => h.authorization).map(h => [h.authorization, h['x-opencode-session']]))
        .toEqual([['Bearer KEY_A', 'stable'], ['Bearer KEY_B', 'stable']])
      expect(host.manager.subagentPool().loads!.map(row => row.inFlight)).toEqual([0, 0])
    } finally { await adapter.dispose() }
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
