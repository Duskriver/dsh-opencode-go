import { accountHarness, testAccountRouter, requestOf, drain, configOf } from '../support/host.ts'
import {
  ACCOUNT_REF_PREFIX,
  MAX_ACCOUNTS,
  parseAccountCommand,
  type AccountCommand,
  accountsOf,
  assertAccounts,
} from '../../src/shared/contracts.ts'
import { describe, afterEach, expect, it, vi } from 'vitest'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import { createUserMessage, LlmError, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { Context } from '@deepseek-ai/cordis'
import { Config, PlainConfig, type LiveConfig, type OpencodeGoConfig } from '../../src/host/config.ts'
import { OpencodeGoAdapter } from '../../src/host/llm/adapter.ts'
import { OpencodeGoRequestExecutor } from '../../src/host/llm/request.ts'
import { createGoAccountRouter } from '../../src/host/accounts/index.ts'
import { accountFallback, gatewayKeyRejectionTtlMs, isGatewayKeyRejection } from '../../src/host/llm/failover.ts'
import { accountGateway, credentialFingerprint, GoAccountHealth } from '../../src/host/accounts/health.ts'
import { apply } from '../../src/index.ts'
import { mockGateway, listingBody, textEvents, closeMockGateways } from '../support/gateway.ts'

describe("seamless account fallback", () => {
  const accounts = [
    { id: 'a', name: 'Primary', apiKeyEnv: 'ACCOUNT_A' },
    { id: 'b', name: 'Backup', apiKeyEnv: 'ACCOUNT_B' },
  ]

  const request = () => ({ provider: 'dsh-opencode-go', model: 'deepseek-v4.1-flash', sessionId: 'account-session' as never,
    messages: [createUserMessage({ content: [{ type: 'text', text: 'hello' }], source: { kind: 'plugin', plugin: 'test' } })] })

  const drain = async (stream: AsyncIterable<StreamChunk>) => { const chunks: StreamChunk[] = []; for await (const chunk of stream) chunks.push(chunk); return chunks }

  afterEach(closeMockGateways)

  it('returns the real failure when the resolved fallback key duplicates an attempted key', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody([request().model]) })
    const rejection = { status: 401, body: JSON.stringify({ error: { message: 'Invalid API key' } }) }
    gateway.pushCompletions(rejection)
    const config = configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A', autoSwitch: true })
    let backupKey = 'same-test-key'
    const resolveApiKey = vi.fn(async (config: OpencodeGoConfig) => config.apiKeyEnv === 'ACCOUNT_A' ? 'same-test-key' : backupKey)
    const adapter = new OpencodeGoAdapter({ config: () => config, resolveApiKey })
    try {
      expect((await drain(adapter.stream(request()))).at(-1)).toMatchObject({ reason: { kind: 'error', failure: { code: 'INVALID_CREDENTIAL' } } })
      expect(resolveApiKey).toHaveBeenCalledTimes(2)
      expect(gateway.bodies).toHaveLength(1)
      backupKey = 'different-test-key'
      adapter.forgetRejectedKey('ACCOUNT_A')
      adapter.forgetRejectedKey('ACCOUNT_B')
      gateway.pushCompletions(rejection)
      gateway.pushCompletions({ events: textEvents })
      expect((await drain(adapter.stream(request()))).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
      expect(gateway.headers.filter(header => header.authorization).map(header => header.authorization))
        .toEqual(['Bearer same-test-key', 'Bearer same-test-key', 'Bearer different-test-key'])
    } finally { await adapter.dispose() }
  })

  it.each([
    ['BudgetLimitError', 'quota', 'ACCOUNT_B'],
    ['GoUsageLimitError', 'quota', 'ACCOUNT_B'],
    ['RateLimitError', 'rate-limit', 'ACCOUNT_A'],
  ])('settles the correct session primary after HTTP 429 %s', async (type, reason, ref) => {
    const gateway = await mockGateway({ status: 200, body: listingBody([request().model]) })
    const host = accountHarness(configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A', autoSwitch: true }))
    const adapter = new OpencodeGoAdapter({
      config: host.value, accountRouter: createGoAccountRouter(host.manager), resolveApiKey: async cfg => cfg.apiKeyEnv,
    })
    try {
      gateway.pushCompletions({ status: 429, body: JSON.stringify({ error: { type, message: 'denied' } }) })
      gateway.pushCompletions({ events: textEvents })
      expect((await drain(adapter.stream(request()))).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
      expect(host.manager.sessionAccount(request().sessionId)).toMatchObject({ ref, notice: { reason } })
      expect(gateway.headers.filter(h => h.authorization).map(h => h.authorization))
        .toEqual(['Bearer ACCOUNT_A', 'Bearer ACCOUNT_B'])
    } finally { await adapter.dispose(); host.disconnect() }
  })

  it('skips an unverified backup that resolves to the primary credential already cooling down', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody([request().model]) })
    gateway.pushCompletions({ status: 429, headers: { 'retry-after': '20' }, body: JSON.stringify({ error: { message: 'Too many requests' } }) })
    let config = configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A' })
    const adapter = new OpencodeGoAdapter({ config: () => config, resolveApiKey: async () => 'shared-test-key' })
    try {
      expect((await drain(adapter.stream(request()))).at(-1)).toMatchObject({ reason: { kind: 'error', failure: { code: 'RATE_LIMIT' } } })
      config = { ...config, autoSwitch: true }
      await expect(drain(adapter.stream(request()))).rejects.toMatchObject({ code: 'RATE_LIMIT', failure: { providerRetryAfterMs: expect.any(Number) } })
      expect(gateway.bodies).toHaveLength(1)
    } finally { await adapter.dispose() }
  })

  it('reports the real 429 from the failed dispatch, then the earliest retry deadline without another send', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody([request().model]) })
    const now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now)
    const config = configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A', autoSwitch: true })
    const adapter = new OpencodeGoAdapter({ config: () => config, resolveApiKey: async cfg => cfg.apiKeyEnv })
    try {
      for (const retry of ['8', '20']) gateway.pushCompletions({ status: 429, headers: { 'retry-after': retry },
        body: JSON.stringify({ error: { message: 'Too many requests' } }) })
      expect((await drain(adapter.stream(request()))).at(-1)).toMatchObject({ reason: { kind: 'error', failure: { code: 'RATE_LIMIT', providerRetryAfterMs: 8_000 } } })
      await expect(drain(adapter.stream(request()))).rejects.toMatchObject({ code: 'RATE_LIMIT', failure: { providerRetryAfterMs: 8_000 } })
      expect(gateway.bodies).toHaveLength(2)
    } finally { await adapter.dispose() }
  })

  it('checks cooling again after a backup credential is resolved asynchronously', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody([request().model]) })
    const health = new GoAccountHealth()
    const config = configOf(gateway.url, { accounts: [...accounts, { id: 'c', name: 'Third', apiKeyEnv: 'ACCOUNT_C' }], apiKeyEnv: 'ACCOUNT_A', autoSwitch: true })
    const blocked = Promise.withResolvers<string>()
    const resolveBackup = Promise.withResolvers<void>()
    const adapter = new OpencodeGoAdapter({ config: () => config, accountRouter: testAccountRouter({ health }),
      resolveApiKey: async cfg => {
        if (cfg.apiKeyEnv !== 'ACCOUNT_B') return cfg.apiKeyEnv
        resolveBackup.resolve()
        return blocked.promise
      },
    })
    const concurrent = new OpencodeGoAdapter({ config: () => ({ ...config, apiKeyEnv: 'ACCOUNT_B', autoSwitch: false }),
      accountRouter: testAccountRouter({ health }), resolveApiKey: async cfg => cfg.apiKeyEnv,
    })
    const rejection = { status: 429, body: JSON.stringify({ error: { message: 'Too many requests' } }) }
    gateway.pushCompletions(rejection)
    const first = drain(adapter.stream(request()))
    try {
      await resolveBackup.promise
      gateway.pushCompletions(rejection)
      expect((await drain(concurrent.stream(request()))).at(-1)).toMatchObject({ reason: { kind: 'error', failure: { code: 'RATE_LIMIT' } } })
      gateway.pushCompletions({ events: textEvents })
      blocked.resolve('ACCOUNT_B')
      expect((await first).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
      expect(gateway.headers.filter(header => header.authorization).map(header => header.authorization))
        .toEqual(['Bearer ACCOUNT_A', 'Bearer ACCOUNT_B', 'Bearer ACCOUNT_C'])
    } finally { blocked.resolve('ACCOUNT_B'); await Promise.all([adapter.dispose(), concurrent.dispose()]) }
  })

  it('fences a resolved credential rotated during request preparation', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody([request().model]) })
    const health = new GoAccountHealth()
    const config = configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A', autoSwitch: false })
    const old = Promise.withResolvers<string>()
    const waiting = Promise.withResolvers<void>()
    let rotated = false
    const adapter = new OpencodeGoAdapter({ config: () => config, accountRouter: testAccountRouter({ health }), resolveApiKey: async () => {
      if (rotated) return 'new-fixture-key'
      waiting.resolve()
      return old.promise
    } })
    const stale = drain(adapter.stream(request()))
    try {
      await waiting.promise
      rotated = true
      adapter.forgetRejectedKey('ACCOUNT_A')
      old.resolve('old-fixture-key')
      await expect(stale).rejects.toMatchObject({ code: 'MISSING_CREDENTIAL' })
      expect(gateway.bodies).toHaveLength(0)
      gateway.pushCompletions({ events: textEvents })
      expect((await drain(adapter.stream(request()))).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
      expect(gateway.headers.at(-1)?.authorization).toBe('Bearer new-fixture-key')
    } finally { old.resolve('old-fixture-key'); await adapter.dispose() }
  })

  it('keeps cooldowns scoped by gateway, merges deadlines, and rejects stale credential writes', () => {
    const health = new GoAccountHealth()
    const config = configOf('https://test.example/v1/', { apiKeyEnv: 'ACCOUNT_A', accounts })
    const gateway = accountGateway(config)
    health.reconcile(config)
    const a = health.version('ACCOUNT_A')
    const b = health.version('ACCOUNT_B')
    health.publish('ACCOUNT_A', a, { key: 'same-test-key' })
    health.publish('ACCOUNT_B', b, { key: 'same-test-key' })
    health.remember('ACCOUNT_A', a, gateway, 50_000, 'quota')
    const first = health.cooldown('ACCOUNT_A', gateway)
    health.remember('ACCOUNT_A', a, gateway, 1_000, 'rate-limit')
    expect(health.cooldown('ACCOUNT_B', gateway)).toEqual(first)
    expect(health.cooldown('ACCOUNT_A', 'https://other.example/v1')).toBeUndefined()
    expect(health.fallbackRefs(config, 'ACCOUNT_B')).toEqual(['ACCOUNT_B'])
    health.forget('ACCOUNT_A')
    health.remember('ACCOUNT_A', a, gateway, 50_000, 'quota')
    health.publish('ACCOUNT_A', a, { key: 'same-test-key' })
    expect(health.cooldown('ACCOUNT_B', gateway)).toEqual(first)
    expect(health.pool(config)).toMatchObject({ configuredCount: 1, accounts: [{ state: 'unknown' }, { state: 'configured' }] })
    health.publish('ACCOUNT_A', health.version('ACCOUNT_A'), { key: 'different-test-key' })
    expect(health.fallbackRefs(config, 'ACCOUNT_B')).toEqual(['ACCOUNT_B', 'ACCOUNT_A'])
    health.reconcile({ ...config, accounts: [] })
    health.reconcile(config)
    health.publish('ACCOUNT_B', b, { key: 'same-test-key' })
    expect(health.pool(config).configuredCount).toBe(0)
  })

  it('takes the earliest of two skipped rate-limit cooldowns', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody([request().model]) })
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    const health = new GoAccountHealth()
    const config = configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A', autoSwitch: true })
    const url = accountGateway(config)
    const a = health.version('ACCOUNT_A')
    const b = health.version('ACCOUNT_B')
    health.publish('ACCOUNT_A', a, { key: 'first-key' })
    health.publish('ACCOUNT_B', b, { key: 'second-key' })
    health.remember('ACCOUNT_A', a, url, 30_000, 'rate-limit')
    health.remember('ACCOUNT_B', b, url, 8_000, 'rate-limit')
    const adapter = new OpencodeGoAdapter({ config: () => config, accountRouter: testAccountRouter({ health }),
      resolveApiKey: async cfg => cfg.apiKeyEnv })
    try {
      await expect(drain(adapter.stream(request()))).rejects.toMatchObject({
        code: 'RATE_LIMIT', failure: { providerRetryAfterMs: 8_000 },
      })
      expect(gateway.headers.filter(header => header.authorization)).toHaveLength(0)
    } finally { clock.mockRestore(); await adapter.dispose() }
  })

  it('keeps a primary rate limit when a backup key is rejected', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody([request().model]) })
    const config = configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A', autoSwitch: true })
    gateway.pushCompletions({ status: 429, headers: { 'retry-after': '20' }, body: JSON.stringify({ error: { message: 'Too many requests' } }) })
    gateway.pushCompletions({ status: 401, body: JSON.stringify({ error: { message: 'Invalid API key' } }) })
    const adapter = new OpencodeGoAdapter({ config: () => config, resolveApiKey: async cfg => cfg.apiKeyEnv })
    try {
      expect((await drain(adapter.stream(request()))).at(-1)).toMatchObject({
        reason: { kind: 'error', failure: { code: 'RATE_LIMIT', providerRetryAfterMs: expect.any(Number) } },
      })
      expect(gateway.headers.filter(header => header.authorization).map(header => header.authorization))
        .toEqual(['Bearer ACCOUNT_A', 'Bearer ACCOUNT_B'])
    } finally { await adapter.dispose() }
  })

  it('lets a retryable backup rate limit override a failed missing credential', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody([request().model]) })
    const config = configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A', autoSwitch: true })
    gateway.pushCompletions({ status: 429, headers: { 'retry-after': '20' }, body: JSON.stringify({ error: { message: 'Too many requests' } }) })
    const adapter = new OpencodeGoAdapter({ config: () => config,
      resolveApiKey: async cfg => {
        if (cfg.apiKeyEnv === 'ACCOUNT_A') throw new LlmError('missing', 'MISSING_CREDENTIAL')
        return cfg.apiKeyEnv
      } })
    try {
      expect((await drain(adapter.stream(request()))).at(-1)).toMatchObject({
        reason: { kind: 'error', failure: { code: 'RATE_LIMIT', providerRetryAfterMs: expect.any(Number) } },
      })
      expect(gateway.headers.filter(header => header.authorization).map(header => header.authorization))
        .toEqual(['Bearer ACCOUNT_B'])
    } finally { await adapter.dispose() }
  })

  it('keeps a binding-time cooldown snapshot retryable after it expires before dispatch', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody([request().model]) })
    const first = { ...accounts[0]!, participateInSubagentPool: true }
    const second = { ...accounts[1]!, participateInSubagentPool: true }
    const host = accountHarness({ baseURL: gateway.url, accounts: [first, second], apiKeyEnv: 'ACCOUNT_A',
      autoAssignSubagents: true, excludeDefaultFromSubagentPool: true })
    const publish = (ref: string, key: string) => host.health.publish(ref, host.health.version(ref), { key })
    publish(first.apiKeyEnv, 'first-fixture-key')
    publish(second.apiKeyEnv, 'second-fixture-key')
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    const url = accountGateway(host.value())
    host.health.remember(second.apiKeyEnv, host.health.version(second.apiKeyEnv), url, 5_000, 'rate-limit')
    const route = host.manager.bindSubagentSession('boundary-child')
    expect(route).toMatchObject({ revision: 0, source: 'subagent-pool',
      cooldowns: [{ ref: second.apiKeyEnv, cooldown: { reason: 'rate-limit' } }] })
    clock.mockReturnValue(now + 5_001)
    const adapter = new OpencodeGoAdapter({ config: host.value,
      accountRouter: testAccountRouter({ health: host.health, session: () => route }), resolveApiKey: async cfg => cfg.apiKeyEnv })
    try {
      await expect(drain(adapter.stream(request()))).rejects.toMatchObject({
        code: 'RATE_LIMIT', failure: { providerRetryAfterMs: 1 },
      })
      expect(gateway.headers.filter(header => header.authorization)).toHaveLength(0)
    } finally { clock.mockRestore(); await adapter.dispose() }
  })

  it('prefers a mixed snapshot rate-limit over a live quota cooldown', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody([request().model]) })
    const third = { id: 'c', name: 'Third', apiKeyEnv: 'ACCOUNT_C', participateInSubagentPool: true }
    const host = accountHarness({ baseURL: gateway.url, accounts: [
      { ...accounts[0]!, participateInSubagentPool: true },
      { ...accounts[1]!, participateInSubagentPool: true },
      third,
    ], apiKeyEnv: 'ACCOUNT_A', autoAssignSubagents: true, excludeDefaultFromSubagentPool: true })
    const publish = (ref: string, key: string) => host.health.publish(ref, host.health.version(ref), { key })
    for (const account of host.value().accounts!) publish(account.apiKeyEnv, `key-${account.apiKeyEnv}`)
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    const url = accountGateway(host.value())
    host.health.remember('ACCOUNT_B', host.health.version('ACCOUNT_B'), url, 5_000, 'rate-limit')
    host.health.remember('ACCOUNT_C', host.health.version('ACCOUNT_C'), url, 60_000, 'quota')
    const route = host.manager.bindSubagentSession('mixed-child')
    expect(route).toMatchObject({ revision: 0, source: 'subagent-pool',
      cooldowns: expect.arrayContaining([
        expect.objectContaining({ ref: 'ACCOUNT_B', cooldown: expect.objectContaining({ reason: 'rate-limit' }) }),
        expect.objectContaining({ ref: 'ACCOUNT_C', cooldown: expect.objectContaining({ reason: 'quota' }) }),
      ]) })
    clock.mockReturnValue(now + 5_001)
    const adapter = new OpencodeGoAdapter({ config: host.value,
      accountRouter: testAccountRouter({ health: host.health, session: () => route }), resolveApiKey: async cfg => cfg.apiKeyEnv })
    try {
      await expect(drain(adapter.stream(request()))).rejects.toMatchObject({
        code: 'RATE_LIMIT', failure: { providerRetryAfterMs: 1 },
      })
      expect(gateway.headers.filter(header => header.authorization)).toHaveLength(0)
    } finally { clock.mockRestore(); await adapter.dispose() }
  })

  it('keeps a primary quota cooldown over a failed missing backup credential', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody([request().model]) })
    const health = new GoAccountHealth()
    const config = configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A', autoSwitch: true })
    const url = accountGateway(config)
    const version = health.version('ACCOUNT_A')
    health.publish('ACCOUNT_A', version, { key: 'quota-key' })
    health.remember('ACCOUNT_A', version, url, 60_000, 'quota')
    const adapter = new OpencodeGoAdapter({ config: () => config, accountRouter: testAccountRouter({ health }),
      resolveApiKey: async cfg => {
        if (cfg.apiKeyEnv === 'ACCOUNT_B') throw new LlmError('missing', 'MISSING_CREDENTIAL')
        return cfg.apiKeyEnv
      } })
    try {
      await expect(drain(adapter.stream(request()))).rejects.toMatchObject({ code: 'QUOTA' })
      expect(gateway.headers.filter(header => header.authorization)).toHaveLength(0)
    } finally { await adapter.dispose() }
  })

  it.each([
    ['rate-limit', 'RATE_LIMIT', /rate limited/],
    ['quota', 'QUOTA', /quota/],
    ['credential', 'INVALID_CREDENTIAL', /credential/],
  ] as const)('uses a distinct %s cooldown message', async (reason, code, message) => {
    const gateway = await mockGateway({ status: 200, body: listingBody([request().model]) })
    const health = new GoAccountHealth()
    const config = configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A' })
    const url = accountGateway(config)
    const version = health.version('ACCOUNT_A')
    health.publish('ACCOUNT_A', version, { key: 'cooling-key' })
    health.remember('ACCOUNT_A', version, url, 60_000, reason)
    const adapter = new OpencodeGoAdapter({ config: () => config, accountRouter: testAccountRouter({ health }),
      resolveApiKey: async cfg => cfg.apiKeyEnv })
    try {
      await expect(drain(adapter.stream(request()))).rejects.toMatchObject({ code, message: expect.stringMatching(message) })
      expect(gateway.headers.filter(header => header.authorization)).toHaveLength(0)
    } finally { await adapter.dispose() }
  })

  it('shares a key cooldown across refs and only unbinds the ref that rotates or leaves', () => {
    const health = new GoAccountHealth()
    const third = { id: 'c', name: 'Third', apiKeyEnv: 'ACCOUNT_C' }
    const config = configOf('https://test.example/v1/', { apiKeyEnv: 'ACCOUNT_A', accounts: [...accounts, third] })
    const gateway = accountGateway(config)
    health.reconcile(config)
    const a = health.version('ACCOUNT_A')
    const b = health.version('ACCOUNT_B')
    const c = health.version('ACCOUNT_C')
    health.publish('ACCOUNT_A', a, { key: 'shared-test-key' })
    health.publish('ACCOUNT_B', b, { key: 'shared-test-key' })
    health.publish('ACCOUNT_C', c, { key: 'shared-test-key' })
    health.remember('ACCOUNT_A', a, gateway, 50_000, 'quota')
    const shared = health.cooldown('ACCOUNT_B', gateway)
    expect(shared).toMatchObject({ reason: 'quota' })
    expect(health.cooldown('ACCOUNT_C', gateway)).toEqual(shared)

    health.forget('ACCOUNT_A')
    expect(health.cooldown('ACCOUNT_B', gateway)).toEqual(shared)
    expect(health.cooldown('ACCOUNT_C', gateway)).toEqual(shared)
    health.publish('ACCOUNT_A', health.version('ACCOUNT_A'), { key: 'rotated-test-key' })
    expect(health.cooldown('ACCOUNT_A', gateway)).toBeUndefined()
    expect(health.cooldown('ACCOUNT_B', gateway)).toEqual(shared)
    expect(health.cooldown('ACCOUNT_C', gateway)).toEqual(shared)

    health.forget('ACCOUNT_B', false)
    expect(health.cooldown('ACCOUNT_B', gateway)).toBeUndefined()
    expect(health.cooldown('ACCOUNT_C', gateway)).toBeUndefined()
    expect(health.cooldown('ACCOUNT_A', gateway)).toBeUndefined()
  })

  it('migrates a ref fallback cooldown to the shared key and keeps the higher severity', () => {
    const health = new GoAccountHealth()
    const config = configOf('https://test.example/v1/', { apiKeyEnv: 'ACCOUNT_A', accounts })
    const gateway = accountGateway(config)
    health.reconcile(config)
    const a = health.version('ACCOUNT_A')
    const b = health.version('ACCOUNT_B')
    health.remember('ACCOUNT_A', a, gateway, 30_000, 'credential')
    expect(health.cooldown('ACCOUNT_A', gateway)).toMatchObject({ reason: 'credential' })
    health.publish('ACCOUNT_A', a, { key: 'shared-test-key' })
    health.publish('ACCOUNT_B', b, { key: 'shared-test-key' })
    expect(health.cooldown('ACCOUNT_B', gateway)).toMatchObject({ reason: 'credential' })

    const merged = health.cooldown('ACCOUNT_A', gateway)!
    health.remember('ACCOUNT_B', b, gateway, 300_000, 'rate-limit')
    const next = health.cooldown('ACCOUNT_A', gateway)!
    expect(next.reason).toBe('credential')
    expect(next.until).toBeGreaterThanOrEqual(merged.until)
  })

  it('drops expired fallback cooldowns instead of merging their severity', () => {
    const health = new GoAccountHealth()
    const config = configOf('https://test.example/v1/', { apiKeyEnv: 'ACCOUNT_A', accounts })
    const gateway = accountGateway(config)
    health.reconcile(config)
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    try {
      const a = health.version('ACCOUNT_A')
      health.remember('ACCOUNT_A', a, gateway, 5_000, 'credential')
      clock.mockReturnValue(now + 6_000)
      health.publish('ACCOUNT_A', a, { key: 'shared-test-key' })
      health.remember('ACCOUNT_A', a, gateway, 30_000, 'rate-limit')
      expect(health.cooldown('ACCOUNT_A', gateway)).toMatchObject({ reason: 'rate-limit' })
    } finally { clock.mockRestore() }
  })

  it('does not merge an expired key record while adopting a fallback', () => {
    const health = new GoAccountHealth()
    const config = configOf('https://test.example/v1/', { apiKeyEnv: 'ACCOUNT_A', accounts })
    const gateway = accountGateway(config)
    health.reconcile(config)
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    try {
      const a = health.version('ACCOUNT_A')
      const b = health.version('ACCOUNT_B')
      health.remember('ACCOUNT_B', b, gateway, 60_000, 'rate-limit')
      health.publish('ACCOUNT_A', a, { key: 'shared-test-key' })
      health.remember('ACCOUNT_A', a, gateway, 5_000, 'credential')
      clock.mockReturnValue(now + 6_000)
      health.publish('ACCOUNT_B', b, { key: 'shared-test-key' })
      expect(health.cooldown('ACCOUNT_B', gateway)).toMatchObject({ reason: 'rate-limit' })
    } finally { clock.mockRestore() }
  })

  it('does not migrate a fallback cooldown from an old key after invalidation', () => {
    const health = new GoAccountHealth()
    const config = configOf('https://test.example/v1/', { apiKeyEnv: 'ACCOUNT_A', accounts })
    const gateway = accountGateway(config)
    health.reconcile(config)
    const a = health.version('ACCOUNT_A')
    health.remember('ACCOUNT_A', a, gateway, 60_000, 'quota')
    health.invalidate('ACCOUNT_A')
    health.publish('ACCOUNT_A', health.version('ACCOUNT_A'), { key: 'replacement-key' })
    expect(health.cooldown('ACCOUNT_A', gateway)).toBeUndefined()
  })

  it('keeps cooldown reads free of migration side effects', () => {
    const health = new GoAccountHealth()
    const config = configOf('https://test.example/v1/', { apiKeyEnv: 'ACCOUNT_A', accounts })
    const gateway = accountGateway(config)
    health.reconcile(config)
    const a = health.version('ACCOUNT_A')
    const b = health.version('ACCOUNT_B')
    health.remember('ACCOUNT_A', a, gateway, 60_000, 'credential')
    expect(health.cooldown('ACCOUNT_A', gateway, Date.now(), credentialFingerprint('shared-test-key'))).toMatchObject({ reason: 'credential' })
    health.publish('ACCOUNT_B', b, { key: 'shared-test-key' })
    expect(health.cooldown('ACCOUNT_B', gateway)).toBeUndefined()
  })

  it('keeps model permission failures out of account fallback and key cooldown', () => {
    const failure = { code: 'PERMISSION_DENIED' }
    expect(accountFallback({ failure, emitted: false, billed: false, aborted: false })).toBeUndefined()
    expect(isGatewayKeyRejection(failure)).toBe(false)
  })

  it.each([
    { status: 403, error: { type: 'RegionError', message: 'Unavailable in region' } },
    { status: 403, error: { type: 'DataPolicyError', message: 'Privacy policy restriction' } },
    { status: 403, error: { message: 'permission denied' } },
    { status: 402, error: { message: 'Permission required' } },
  ])('preserves model permissions and reuses the valid key on the next request: %j', async ({ status, error }) => {
    const gateway = await mockGateway({ status: 200, body: listingBody([request().model]) })
    gateway.pushCompletions({ status, body: JSON.stringify({ error }) })
    gateway.pushCompletions({ events: textEvents })
    const onAccountSettled = vi.fn()
    const adapter = new OpencodeGoAdapter({ config: () => configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A', autoSwitch: true }),
      resolveApiKey: async config => config.apiKeyEnv, accountRouter: testAccountRouter({ settle: onAccountSettled }) })
    expect((await drain(adapter.stream(request()))).at(-1)).toMatchObject({ reason: { kind: 'error', failure: {
      code: 'PERMISSION_DENIED', message: expect.stringContaining(error.message),
    } } })
    expect(gateway.bodies).toHaveLength(1)
    expect(onAccountSettled).not.toHaveBeenCalled()
    expect((await drain(adapter.stream(request()))).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
    expect(gateway.headers.filter(header => header.authorization).map(header => header.authorization)).toEqual(['Bearer ACCOUNT_A', 'Bearer ACCOUNT_A'])
  })

  it('uses only declared accounts, including when a default environment credential exists', () => {
    expect(PlainConfig().accounts).toEqual([])
    expect(accountsOf(PlainConfig())).toEqual([])
    expect(accountsOf({ accounts: [], apiKeyEnv: 'ACCOUNT_A' })).toEqual([])
    expect(accountsOf({ accounts, apiKeyEnv: 'ACCOUNT_A' })).toEqual(accounts)
    expect(() => assertAccounts([...accounts, { ...accounts[0]!, id: 'duplicate' }])).toThrow(/duplicate/)
    expect(() => assertAccounts([{ ...accounts[0]!, apiKeyEnv: 'not a reference' }])).toThrow(/Invalid/)
    expect(() => assertAccounts(Array.from({ length: 21 }, (_, i) => ({ id: String(i), name: String(i), apiKeyEnv: `KEY_${i}` })))).toThrow(/20/)
  })

  it.each([
    { status: 401, message: 'Invalid API key', reason: 'credential' },
    { status: 429, message: 'Too many requests', reason: 'rate-limit' },
    { status: 429, message: 'Monthly usage limit exceeded', reason: 'quota' },
  ])('tries the next account before output after $message, preserving model, transcript and session identity', async failure => {
    const gateway = await mockGateway({ status: 200, body: listingBody([request().model]) })
    gateway.pushCompletions({ status: failure.status, body: JSON.stringify({ error: { message: failure.message } }) })
    gateway.pushCompletions({ events: textEvents })
    const config = configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A', autoSwitch: true })
    const switched = vi.fn()
    const adapter = new OpencodeGoAdapter({
      config: () => config, resolveApiKey: async config => `${config.apiKeyEnv}-secret`,
      accountRouter: testAccountRouter({ settle: switched }),
    })
    const chunks = await drain(adapter.stream(request()))
    expect(chunks.filter(chunk => chunk.type === 'finish')).toEqual([expect.objectContaining({ reason: { kind: 'stop' } })])
    expect(chunks.filter(chunk => chunk.type === 'usage')).toHaveLength(1)
    const headers = gateway.headers.filter(header => header.authorization)
    expect(headers.map(header => header.authorization)).toEqual(['Bearer ACCOUNT_A-secret', 'Bearer ACCOUNT_B-secret'])
    expect(headers.map(header => header['x-opencode-session'])).toEqual(['account-session', 'account-session'])
    expect(gateway.bodies[0]).toEqual(gateway.bodies[1])
    expect(config.apiKeyEnv).toBe('ACCOUNT_A')
    expect(switched).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      notice: { fromRef: 'ACCOUNT_A', toRef: 'ACCOUNT_B', reason: failure.reason, at: expect.any(Number) },
      config: expect.any(Object), seq: expect.any(Number),
    }))
    expect(JSON.stringify(switched.mock.calls)).not.toContain('secret')
  })

  it.each([
    { mode: 'direct', sessionId: undefined },
    { mode: 'direct', sessionId: '' },
    { mode: 'prepared', sessionId: undefined },
    { mode: 'prepared', sessionId: '' },
  ])('keeps one fallback session across account attempts for $mode calls with sessionId=$sessionId', async ({ mode, sessionId }) => {
    const gateway = await mockGateway({ status: 200, body: listingBody([request().model]) })
    gateway.pushCompletions({ status: 401, body: JSON.stringify({ error: { message: 'Invalid API key' } }) })
    gateway.pushCompletions({ events: textEvents })
    const config = configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A', autoSwitch: true })
    const adapter = new OpencodeGoAdapter({ config: () => config, resolveApiKey: async config => `${config.apiKeyEnv}-secret` })
    const input = Object.freeze({ ...request(), sessionId: sessionId as GenerateOptions['sessionId'] })
    try {
      const stream = mode === 'prepared'
        ? (await adapter.prepareCall(input.provider, input.model)).stream
        : adapter.stream.bind(adapter)
      expect((await drain(stream(input))).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
      const attempts = gateway.headers.filter(header => header.authorization)
      expect(attempts.map(header => header.authorization)).toEqual(['Bearer ACCOUNT_A-secret', 'Bearer ACCOUNT_B-secret'])
      const identity = attempts[0]?.['x-opencode-session']
      expect(identity).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
      expect(attempts[1]?.['x-opencode-session']).toBe(identity)

      gateway.pushCompletions({ events: textEvents })
      expect((await drain(stream(input))).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
      expect(gateway.headers.at(-1)?.['x-opencode-session']).not.toBe(identity)
      expect(input.sessionId).toBe(sessionId)
    } finally { await adapter.dispose() }
  })

  it('leaves automatic fallback off by default and bounds all-rejected attempts to the number of accounts', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody([request().model]) })
    const rejection = { status: 401, body: JSON.stringify({ error: { message: 'Invalid API key' } }) }
    gateway.pushCompletions(rejection)
    let config = configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A' })
    const adapter = new OpencodeGoAdapter({ config: () => config, resolveApiKey: async config => config.apiKeyEnv })
    expect((await drain(adapter.stream(request()))).at(-1)).toMatchObject({ reason: { kind: 'error' } })
    expect(gateway.bodies).toHaveLength(1)
    config = { ...config, autoSwitch: true }
    adapter.forgetRejectedKey('ACCOUNT_A')
    gateway.pushCompletions(rejection)
    gateway.pushCompletions(rejection)
    const chunks = await drain(adapter.stream(request()))
    expect(gateway.bodies).toHaveLength(3)
    expect(chunks.filter(chunk => chunk.type === 'finish')).toHaveLength(1)
  })

  it('does not replay a partially emitted response on another account', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody([request().model]) })
    gateway.pushCompletions({ events: textEvents.slice(0, 2) })
    const adapter = new OpencodeGoAdapter({ config: () => configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A', autoSwitch: true }),
      resolveApiKey: async config => config.apiKeyEnv })
    const chunks = await drain(adapter.stream(request()))
    expect(chunks.some(chunk => chunk.type === 'text-delta')).toBe(true)
    expect(chunks.at(-1)).toMatchObject({ reason: { kind: 'error' } })
    expect(gateway.bodies).toHaveLength(1)
  })

  it('waits for real content or a normal finish before announcing a backup', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody([request().model]) })
    const settled = vi.fn()
    const config = configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A', autoSwitch: true })
    const adapter = new OpencodeGoAdapter({
      config: () => config, resolveApiKey: async cfg => cfg.apiKeyEnv,
      accountRouter: testAccountRouter({ settle: settled }),
    })
    const stream = vi.spyOn(OpencodeGoRequestExecutor.prototype, 'stream').mockImplementation(async function* (_options, snapshot): AsyncIterable<StreamChunk> {
      yield { type: 'block-start', index: 0, blockType: 'text' }
      if (snapshot.config.apiKeyEnv === 'ACCOUNT_A') {
        yield { type: 'finish', reason: { kind: 'error', failure: { code: 'QUOTA', message: 'Monthly usage limit exceeded' } } }
        return
      }
      expect(settled).not.toHaveBeenCalled()
      yield { type: 'text-delta', index: 0, text: 'served' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    })
    try {
      expect((await drain(adapter.stream(request()))).map(chunk => chunk.type)).toEqual(['block-start', 'text-delta', 'finish'])
      expect(settled).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ref: 'ACCOUNT_B', notice: expect.objectContaining({ reason: 'quota' }) }))
    } finally { stream.mockRestore(); await adapter.dispose() }
  })

  it.each(['finish', 'throw'])('does not retry billed work after usage is received and the attempt fails by %s', async failureMode => {
    const gateway = await mockGateway({ status: 200, body: listingBody([request().model]) })
    const adapter = new OpencodeGoAdapter({ config: () => configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A', autoSwitch: true }),
      resolveApiKey: async config => config.apiKeyEnv })
    const attempt = vi.spyOn(OpencodeGoRequestExecutor.prototype, 'stream').mockImplementation(async function* (): AsyncIterable<StreamChunk> {
      yield { type: 'usage', usage: { inputTokens: 3, outputTokens: 0, totalTokens: 3 } }
      yield { type: 'usage', usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } }
      if (failureMode === 'throw') throw new LlmError('Monthly usage limit exceeded', 'QUOTA')
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'QUOTA', message: 'Monthly usage limit exceeded' } } }
    })
    try {
      if (failureMode === 'throw') await expect(drain(adapter.stream(request()))).rejects.toMatchObject({ code: 'QUOTA' })
      else expect((await drain(adapter.stream(request()))).at(-1)).toMatchObject({ reason: { kind: 'error', failure: { code: 'QUOTA' } } })
      expect(attempt).toHaveBeenCalledTimes(1)
    } finally { attempt.mockRestore() }
  })

  it('attributes a multi-hop fallback notice to the first account that failed', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody([request().model]) })
    gateway.pushCompletions({ status: 429, body: JSON.stringify({ error: { message: 'Monthly usage limit exceeded' } }) })
    gateway.pushCompletions({ status: 401, body: JSON.stringify({ error: { message: 'Invalid API key' } }) })
    gateway.pushCompletions({ events: textEvents })
    const three = [...accounts, { id: 'c', name: 'Third', apiKeyEnv: 'ACCOUNT_C' }]
    const config = configOf(gateway.url, { accounts: three, apiKeyEnv: 'ACCOUNT_A', autoSwitch: true })
    const switched = vi.fn()
    const adapter = new OpencodeGoAdapter({
      config: () => config, resolveApiKey: async config => config.apiKeyEnv,
      accountRouter: testAccountRouter({ settle: switched }),
    })
    expect((await drain(adapter.stream(request()))).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
    expect(switched).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      notice: { fromRef: 'ACCOUNT_A', toRef: 'ACCOUNT_C', reason: 'quota', at: expect.any(Number) },
      config: expect.any(Object), seq: expect.any(Number),
    }))
  })

  it('skips a gateway-rejected key on later requests until the credential changes', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody([request().model]) })
    const rejection = { status: 401, body: JSON.stringify({ error: { message: 'Invalid API key' } }) }
    gateway.pushCompletions(rejection)
    gateway.pushCompletions({ events: textEvents })
    const config = configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A', autoSwitch: true })
    const adapter = new OpencodeGoAdapter({ config: () => config, resolveApiKey: async config => config.apiKeyEnv })
    expect((await drain(adapter.stream(request()))).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
    expect(gateway.bodies).toHaveLength(2)
    gateway.pushCompletions({ events: textEvents })
    expect((await drain(adapter.stream(request()))).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
    expect(gateway.bodies).toHaveLength(3)
    expect(gateway.headers.filter(header => header.authorization).at(-1)!.authorization).toBe('Bearer ACCOUNT_B')
    adapter.forgetRejectedKey('ACCOUNT_A')
    gateway.pushCompletions(rejection)
    gateway.pushCompletions({ events: textEvents })
    expect((await drain(adapter.stream(request()))).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
    expect(gateway.bodies).toHaveLength(5)
  })

  it.each(['ACCOUNT_A', 'ACCOUNT_B'] as const)(
    'fences late credential rejections only for the reference that changed (%s)', async changedRef => {
      const gateway = await mockGateway({ status: 200, body: listingBody([request().model]) })
      gateway.pushCompletions({ status: 401, body: JSON.stringify({ error: { message: 'Invalid API key' } }) })
      gateway.pushCompletions({ events: textEvents })
      gateway.pushCompletions({ events: textEvents })
      const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
      const fetcher = globalThis.fetch
      vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
        if (new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)).get('Authorization') === 'Bearer old-key') {
          started.resolve()
          await release.promise
        }
        return fetcher(input, init)
      })
      let keyA = 'old-key', generation = 0
      const config = configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A', autoSwitch: true })
      const adapter = new OpencodeGoAdapter({ config: () => config, accountRouter: testAccountRouter({ capture: () => generation }),
        resolveApiKey: async config => config.apiKeyEnv === 'ACCOUNT_A' ? keyA : 'backup-key' })
      const old = drain(adapter.stream(request()))
      try {
        await started.promise
        if (changedRef === 'ACCOUNT_A') keyA = 'new-key'
        generation++
        adapter.forgetRejectedKey(changedRef)
      } finally { release.resolve() }
      expect((await old).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
      try {
        expect((await drain(adapter.stream(request()))).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
        expect(gateway.headers.filter(header => header.authorization).map(header => header.authorization)).toEqual([
          'Bearer old-key', 'Bearer backup-key', changedRef === 'ACCOUNT_A' ? 'Bearer new-key' : 'Bearer backup-key',
        ])
      } finally { await adapter.dispose() }
    },
  )

  it('isolates rejected credentials by gateway while retaining each gateway rejection', async () => {
    const first = await mockGateway({ status: 200, body: listingBody([request().model]) })
    const second = await mockGateway({ status: 200, body: listingBody([request().model]) })
    first.pushCompletions({ status: 401, body: JSON.stringify({ error: { message: 'Invalid API key' } }) })
    first.pushCompletions({ events: textEvents })
    let config = configOf(first.url, { accounts, apiKeyEnv: 'ACCOUNT_A', autoSwitch: true })
    const adapter = new OpencodeGoAdapter({ config: () => config, resolveApiKey: async config => config.apiKeyEnv })
    expect((await drain(adapter.stream(request()))).at(-1)).toMatchObject({ reason: { kind: 'stop' } })

    config = { ...config, baseURL: second.url }
    second.pushCompletions({ events: textEvents })
    expect((await drain(adapter.stream(request()))).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
    expect(second.headers.filter(header => header.authorization).map(header => header.authorization)).toEqual(['Bearer ACCOUNT_A'])

    config = { ...config, baseURL: first.url + '/' }
    first.pushCompletions({ events: textEvents })
    expect((await drain(adapter.stream(request()))).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
    expect(first.headers.filter(header => header.authorization).map(header => header.authorization)).toEqual([
      'Bearer ACCOUNT_A', 'Bearer ACCOUNT_B', 'Bearer ACCOUNT_B',
    ])
  })

  it('invalidates a changed credential on every gateway where it was rejected', async () => {
    const gateways = await Promise.all([0, 1].map(() => mockGateway({ status: 200, body: listingBody([request().model]) })))
    let config = configOf(gateways[0]!.url, { accounts, apiKeyEnv: 'ACCOUNT_A', autoSwitch: true })
    const adapter = new OpencodeGoAdapter({ config: () => config, resolveApiKey: async config => config.apiKeyEnv })
    for (const gateway of gateways) {
      config = { ...config, baseURL: gateway.url }
      gateway.pushCompletions({ status: 401, body: JSON.stringify({ error: { message: 'Invalid API key' } }) })
      gateway.pushCompletions({ events: textEvents })
      expect((await drain(adapter.stream(request()))).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
    }
    adapter.forgetRejectedKey('ACCOUNT_A')
    for (const gateway of gateways) {
      config = { ...config, baseURL: gateway.url }
      gateway.pushCompletions({ events: textEvents })
      expect((await drain(adapter.stream(request()))).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
      expect(gateway.headers.filter(header => header.authorization).map(header => header.authorization)).toEqual([
        'Bearer ACCOUNT_A', 'Bearer ACCOUNT_B', 'Bearer ACCOUNT_A',
      ])
    }
  })

  it('can use a backup when the preferred credential is missing and stops fallback on cancellation', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody([request().model]) })
    gateway.pushCompletions({ events: textEvents })
    const signal = new AbortController()
    let cancel = false
    const resolve = vi.fn(async (config: OpencodeGoConfig) => {
      if (cancel) signal.abort()
      if (config.apiKeyEnv === 'ACCOUNT_A') throw new LlmError('missing', 'MISSING_CREDENTIAL')
      return 'backup-secret'
    })
    const adapter = new OpencodeGoAdapter({ config: () => configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A', autoSwitch: true }), resolveApiKey: resolve })
    expect((await drain(adapter.stream(request()))).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
    cancel = true
    resolve.mockClear()
    expect((await drain(adapter.stream({ ...request(), signal: signal.signal }))).at(-1)).toMatchObject({ reason: { kind: 'aborted', failure: { code: 'ABORTED' } } })
    expect(resolve).toHaveBeenCalledTimes(1)
  })

  it('ignores an old credential check after the user switches the active reference', async () => {
    let config = configOf('https://example.test/v1', { accounts, apiKeyEnv: 'ACCOUNT_A' })
    const oldChecks: Array<(value: { configured: boolean; writable: boolean }) => void> = []
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    ctx.provide('credentials', {
      describe: (ref: string) => ref === 'ACCOUNT_A' ? new Promise(resolve => { oldChecks.push(resolve) }) : Promise.resolve({ configured: true, writable: true }),
      resolve: async () => ({ value: 'test', source: 'test' }),
    })
    const live = Object.fromEntries(Object.keys(Config()).map(key => [key, { get: () => config[key as keyof OpencodeGoConfig] }])) as LiveConfig
    apply(ctx, live)
    try {
      config = { ...config, apiKeyEnv: 'ACCOUNT_B' }
      ctx.emit('loader/volatile-update', [])
      await vi.waitFor(() => { expect(ctx.llm.listProviders().some(provider => provider.id === 'dsh-opencode-go')).toBe(true) })
      for (const settle of oldChecks) settle({ configured: false, writable: true })
      await Promise.resolve()
      expect(ctx.llm.listProviders().some(provider => provider.id === 'dsh-opencode-go')).toBe(true)
    } finally { await ctx.fiber.dispose() }
  })

  it('settles a pre-output fallback once with its captured identity and notice', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody([request().model]) })
    gateway.pushCompletions({ status: 429, body: JSON.stringify({ error: { message: 'Monthly usage limit exceeded' } }) })
    gateway.pushCompletions({ events: textEvents })
    const config = configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A', autoSwitch: true })
    const settled = vi.fn()
    const adapter = new OpencodeGoAdapter({
      config: () => config, resolveApiKey: async config => config.apiKeyEnv,
      accountRouter: testAccountRouter({ capture: () => 7, settle: settled }),
    })
    expect((await drain(adapter.stream(request()))).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
    expect(settled).toHaveBeenCalledExactlyOnceWith({
      sessionId: 'account-session', sessionRevision: 1, credentialVersion: expect.any(Number),
      seq: 1, generation: 7, config, ref: 'ACCOUNT_B',
      notice: { fromRef: 'ACCOUNT_A', toRef: 'ACCOUNT_B', reason: 'quota', at: expect.any(Number) },
    })
  })

  it('settles a preferred-account success once without a fallback notice', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody([request().model]) })
    gateway.pushCompletions({ events: textEvents })
    const config = configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A', autoSwitch: true })
    const settled = vi.fn()
    const adapter = new OpencodeGoAdapter({
      config: () => config, resolveApiKey: async config => config.apiKeyEnv,
      accountRouter: testAccountRouter({ capture: () => 7, settle: settled }),
    })
    expect((await drain(adapter.stream(request()))).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
    expect(settled).toHaveBeenCalledExactlyOnceWith({
      sessionId: 'account-session', sessionRevision: 1, credentialVersion: expect.any(Number),
      seq: 1, generation: 7, config, ref: 'ACCOUNT_A', notice: undefined,
    })
  })

  it('settles no account when every account fails before output', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody([request().model]) })
    const rejection = { status: 401, body: JSON.stringify({ error: { message: 'Invalid API key' } }) }
    gateway.pushCompletions(rejection)
    gateway.pushCompletions(rejection)
    const settled = vi.fn()
    const adapter = new OpencodeGoAdapter({
      config: () => configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A', autoSwitch: true }),
      resolveApiKey: async config => config.apiKeyEnv, accountRouter: testAccountRouter({ settle: settled }),
    })
    expect((await drain(adapter.stream(request()))).at(-1)).toMatchObject({ reason: { kind: 'error' } })
    expect(settled).not.toHaveBeenCalled()
  })

  it('keeps the first-output settlement when the response later fails', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody([request().model]) })
    gateway.pushCompletions({ events: textEvents.slice(0, 2) })
    const config = configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A', autoSwitch: true })
    const settled = vi.fn()
    const adapter = new OpencodeGoAdapter({
      config: () => config, resolveApiKey: async config => config.apiKeyEnv,
      accountRouter: testAccountRouter({ capture: () => 7, settle: settled }),
    })
    const chunks = await drain(adapter.stream(request()))
    expect(chunks.some(chunk => chunk.type === 'text-delta')).toBe(true)
    expect(chunks.at(-1)).toMatchObject({ reason: { kind: 'error' } })
    expect(settled).toHaveBeenCalledExactlyOnceWith({
      sessionId: 'account-session', sessionRevision: 1, credentialVersion: expect.any(Number),
      seq: 1, generation: 7, config, ref: 'ACCOUNT_A', notice: undefined,
    })
  })

  it('settles the backup even when a remembered rejection made it the first candidate', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody([request().model]) })
    gateway.pushCompletions({ status: 401, body: JSON.stringify({ error: { message: 'Invalid API key' } }) })
    gateway.pushCompletions({ events: textEvents })
    const config = configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A', autoSwitch: true })
    const settled = vi.fn()
    const adapter = new OpencodeGoAdapter({
      config: () => config, resolveApiKey: async config => config.apiKeyEnv,
      accountRouter: testAccountRouter({ capture: () => 7, settle: settled }),
    })
    expect((await drain(adapter.stream(request()))).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
    expect(settled).toHaveBeenCalledExactlyOnceWith({
      sessionId: 'account-session', sessionRevision: 1, credentialVersion: expect.any(Number),
      seq: 1, generation: 7, config, ref: 'ACCOUNT_B',
      notice: { fromRef: 'ACCOUNT_A', toRef: 'ACCOUNT_B', reason: 'credential', at: expect.any(Number) },
    })
    settled.mockClear()
    gateway.pushCompletions({ events: textEvents })
    expect((await drain(adapter.stream(request()))).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
    expect(settled).toHaveBeenCalledExactlyOnceWith({
      sessionId: 'account-session', sessionRevision: 1, credentialVersion: expect.any(Number),
      seq: 2, generation: 7, config, ref: 'ACCOUNT_B',
      notice: { fromRef: 'ACCOUNT_A', toRef: 'ACCOUNT_B', reason: 'credential', at: expect.any(Number) },
    })
  })

  it('does not switch or remember a key rejection for a 401 ModelError', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody([request().model]) })
    gateway.pushCompletions({ status: 401, body: JSON.stringify({ error: { type: 'ModelError', message: 'Model not supported' } }) })
    gateway.pushCompletions({ events: textEvents })
    const switched = vi.fn()
    const adapter = new OpencodeGoAdapter({ config: () => configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A', autoSwitch: true }),
      resolveApiKey: async config => config.apiKeyEnv, accountRouter: testAccountRouter({ settle: switched }) })
    expect((await drain(adapter.stream(request()))).at(-1)).toMatchObject({ reason: { kind: 'error', failure: { code: 'UNKNOWN_MODEL' } } })
    expect(gateway.bodies).toHaveLength(1)
    expect(switched).not.toHaveBeenCalled()
    expect((await drain(adapter.stream(request()))).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
    expect(gateway.headers.filter(header => header.authorization).map(header => header.authorization)).toEqual(['Bearer ACCOUNT_A', 'Bearer ACCOUNT_A'])
  })

  it('does not switch accounts for an untyped 500 quoting a previous quota failure', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody([request().model]) })
    gateway.pushCompletions({ status: 500, body: JSON.stringify({ error: { message: 'Previous request had insufficient credits' } }) })
    const switched = vi.fn(), trace = vi.fn()
    const adapter = new OpencodeGoAdapter({ config: () => configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A', autoSwitch: true }),
      resolveApiKey: async config => config.apiKeyEnv, accountRouter: testAccountRouter({ settle: switched }) })
    expect((await drain(adapter.stream(request()))).at(-1)).toMatchObject({ reason: { kind: 'error', failure: { code: 'SERVER' } } })
    expect(gateway.bodies).toHaveLength(1)
    expect(switched).not.toHaveBeenCalled()

  })
})

describe('serialized account commands and primary selection', () => {
  const addition = (id = 'a'.repeat(32), name = 'Work'): AccountCommand => ({ kind: 'add', id, name, key: 'synthetic-key-' + id[0] })
  const primary = { id: 'primary', name: 'Primary', apiKeyEnv: 'PRIMARY_KEY' }
  const backup = { id: 'backup', name: 'Backup', apiKeyEnv: 'BACKUP_KEY' }

  it('validates new commands strictly and writes participation on the serialized profile', async () => {
    const host = accountHarness({ autoSwitch: true, accounts: [{ id: 'a', name: 'A', apiKeyEnv: 'OPENCODE_API_KEY' }] })
    expect(host.settings.mutate).not.toHaveBeenCalled()
    for (const invalid of [
      { kind: 'set-auto-assign-subagents', value: 'true' },
      { kind: 'set-exclude-default-from-subagent-pool' },
      { kind: 'set-subagent-pool-participation', value: true },
      { kind: 'set-subagent-pool-participation', ref: 'OPENCODE_API_KEY', value: true, extra: 1 },
    ]) expect(() => parseAccountCommand(invalid)).toThrow()
    expect(await host.manager.execute({ kind: 'set-subagent-pool-participation', ref: 'ABSENT', value: true })).toBe('rejected')
    await expect(Promise.all([
      host.manager.execute({ kind: 'set-subagent-pool-participation', ref: 'OPENCODE_API_KEY', value: true }),
      host.manager.execute({ kind: 'set-auto-assign-subagents', value: true }),
      host.manager.execute({ kind: 'set-exclude-default-from-subagent-pool', value: true }),
    ])).resolves.toEqual(['applied', 'rejected', 'applied'])
    expect(host.value()).toMatchObject({ autoSwitch: true, autoAssignSubagents: false, excludeDefaultFromSubagentPool: true,
      accounts: [{ apiKeyEnv: 'OPENCODE_API_KEY', participateInSubagentPool: true }] })
    expect(host.credentials.set).not.toHaveBeenCalled()
  })

  it('applies a concurrent rename and a membership change from the queue without losing either', async () => {
    const host = accountHarness({ accounts: [primary, backup] })
    const results = await Promise.all([
      host.manager.execute({ kind: 'rename', ref: backup.apiKeyEnv, name: 'Edited' }),
      host.manager.execute({ kind: 'set-subagent-pool', ids: [backup.id] }),
    ])
    expect(results).toEqual(['applied', 'applied'])
    expect(host.settings.mutate.mock.calls.map(call => call[2])).toEqual([0, 1])
    expect(host.value().accounts[1]).toMatchObject({ name: 'Edited', participateInSubagentPool: true })
    expect(await host.manager.execute({ kind: 'set-subagent-pool', ids: ['gone'] })).toBe('rejected')
    expect(host.revision()).toBe(2)
    expect(await host.manager.execute({ kind: 'set-subagent-pool', ids: [] })).toBe('applied')
    expect(host.value().accounts.some(row => row.participateInSubagentPool)).toBe(false)
    for (const ids of [null, 'a', ['a', 2], [''], ['a', 'a'], Array(21).fill('a')]) {
      expect(() => parseAccountCommand({ kind: 'set-subagent-pool', ids })).toThrow()
    }
  })

  it('enables, fills, clears and selects the pool in one revision per gesture', async () => {
    const duplicate = { id: 'dup', name: 'Duplicate', apiKeyEnv: 'DUPLICATE' }
    const missing = { id: 'missing', name: 'Missing', apiKeyEnv: 'MISSING' }
    const host = accountHarness({ accounts: [primary, backup, duplicate, missing], excludeDefaultFromSubagentPool: true })
    for (const [ref, key] of [[primary.apiKeyEnv, 'a'], [backup.apiKeyEnv, 'b'], [duplicate.apiKeyEnv, 'b']]) {
      host.health.publish(ref, host.health.version(ref), { key })
    }
    host.health.publish(missing.apiKeyEnv, host.health.version(missing.apiKeyEnv), 'unavailable')
    const selected = () => host.value().accounts.filter(row => row.participateInSubagentPool).map(row => row.id)
    expect(await host.manager.execute({ kind: 'set-auto-assign-subagents', value: true })).toBe('applied')
    expect(selected()).toEqual([backup.id])
    expect(host.value().autoAssignSubagents).toBe(true)
    expect(await host.manager.execute({ kind: 'clear-subagent-pool' })).toBe('applied')
    expect(selected()).toEqual([])
    expect(await host.manager.execute({ kind: 'select-eligible-subagent-pool' })).toBe('applied')
    expect(selected()).toEqual([backup.id])
    expect(await host.manager.execute({ kind: 'set-subagent-pool', ids: [duplicate.id] })).toBe('rejected')
    expect(host.settings.mutate).toHaveBeenCalledTimes(3)
    expect(host.revision()).toBe(3)
  })

  it('adds a participant atomically and never retries a stale revision with a newer revision number', async () => {
    const host = accountHarness()
    expect(() => parseAccountCommand({ ...addition(), participate: 'true' })).toThrow()
    expect(await host.manager.execute({ ...addition(), kind: 'add', participate: true })).toBe('applied')
    expect(host.value().accounts[0]).toMatchObject({ participateInSubagentPool: true })
    expect(host.revision()).toBe(1)
    const mutate = host.settings.mutate.getMockImplementation()!
    host.settings.mutate.mockImplementationOnce(async (...args) => {
      host.externalEdit({ accounts: host.value().accounts.map(account => ({ ...account, name: 'Changed' })) })
      await mutate(...args)
    })
    expect(await host.manager.execute({ kind: 'clear-subagent-pool' })).not.toBe('applied')
    expect(host.value().accounts[0]).toMatchObject({ name: 'Changed', participateInSubagentPool: true })
    expect(host.settings.mutate).toHaveBeenCalledTimes(2)
  })

  it('adds, renames, reorders, selects, rotates and removes accounts without storing keys in settings', async () => {
    const host = accountHarness()
    expect(await host.manager.execute(addition())).toBe('applied')
    expect(await host.manager.execute(addition('b'.repeat(32), 'Backup'))).toBe('applied')
    const [a, b] = host.value().accounts!
    expect(await host.manager.execute(addition())).toBe('applied')
    expect(host.credentials.set).toHaveBeenCalledTimes(2)
    expect(await host.manager.execute({ kind: 'rename', ref: b!.apiKeyEnv, name: ' Personal ' })).toBe('applied')
    expect(await host.manager.execute({ kind: 'move', ref: b!.apiKeyEnv, toIndex: 0 })).toBe('applied')
    expect(host.value().accounts?.map(account => account.name)).toEqual(['Personal', 'Work'])
    expect(host.value().apiKeyEnv).toBe(b!.apiKeyEnv)
    expect(await host.manager.execute({ kind: 'select', ref: a!.apiKeyEnv })).toBe('applied')
    expect(await host.manager.execute({ kind: 'replace-key', ref: a!.apiKeyEnv, key: ' rotated-key ' })).toBe('applied')
    expect(await host.manager.execute({ kind: 'auto-switch', value: true })).toBe('applied')
    expect(host.value().autoSwitch).toBe(true)
    expect(host.secrets.get(a!.apiKeyEnv)).toBe('rotated-key')
    expect(await host.manager.execute({ kind: 'remove', ref: a!.apiKeyEnv })).toBe('applied')
    expect(host.value().accounts).toEqual([{ ...b!, name: 'Personal' }])
    expect(host.value().apiKeyEnv).toBe(b!.apiKeyEnv)
    expect(host.secrets.has(a!.apiKeyEnv)).toBe(false)
    expect(JSON.stringify([host.value(), host.settings.mutate.mock.calls, host.warn.mock.calls])).not.toMatch(/synthetic-key|rotated-key/)
    expect(Object.hasOwn(host.value(), 'accountOperations')).toBe(false)
  })

  it('does not synthesize or allow selecting an undeclared environment credential', async () => {
    const host = accountHarness({ apiKeyEnv: 'OPENCODE_API_KEY' })
    host.secrets.set('OPENCODE_API_KEY', 'external')
    expect(await host.manager.execute({ kind: 'select', ref: 'OPENCODE_API_KEY' })).toBe('rejected')
    expect(await host.manager.execute(addition())).toBe('applied')
    expect(host.value().accounts).toHaveLength(1)
    expect(host.value().apiKeyEnv).toBe(ACCOUNT_REF_PREFIX + 'A'.repeat(32))
    expect(host.secrets.get('OPENCODE_API_KEY')).toBe('external')
  })

  it('enforces twenty accounts before changing credentials and refuses unknown references', async () => {
    const accounts = Array.from({ length: MAX_ACCOUNTS }, (_, i) => ({ id: String(i), name: `Account ${i}`, apiKeyEnv: `ACCOUNT_${i}` }))
    const host = accountHarness({ accounts, apiKeyEnv: accounts[0]!.apiKeyEnv })
    expect(await host.manager.execute(addition())).toBe('rejected')
    expect(await host.manager.execute({ kind: 'select', ref: 'MISSING_KEY' })).toBe('rejected')
    expect(host.credentials.set).not.toHaveBeenCalled()
    expect(host.settings.mutate).not.toHaveBeenCalled()
  })

  it.each([
    { kind: 'add', id: 'not-an-id', name: 'Work', key: 'key' },
    { kind: 'add', id: 'a'.repeat(32), name: '', key: 'key' },
    { kind: 'replace-key', ref: 'A', key: ' ' },
    { kind: 'select', ref: 'bad reference' },
    { kind: 'move', ref: 'A', toIndex: -1 },
    { kind: 'auto-switch', value: 'yes' },
    { kind: 'remove', ref: 'A', key: 'unexpected' },
    { kind: 'set-plan', ref: 'A', plan: 'enterprise' },
  ])('rejects malformed commands before any side effect: %j', command => {
    expect(() => parseAccountCommand(command)).toThrow()
  })

  it('stores per-account display plans and syncs the selected plan', async () => {
    const multi = accountHarness({
      apiKeyEnv: 'ACCOUNT_A',
      accounts: [
        { id: 'a', name: 'Primary', apiKeyEnv: 'ACCOUNT_A' },
        { id: 'b', name: 'Backup', apiKeyEnv: 'ACCOUNT_B' },
      ],
    })
    expect(await multi.manager.execute({ kind: 'set-plan', ref: 'ACCOUNT_B', plan: 'go-teams' })).toBe('applied')
    expect(multi.value().accounts?.find(a => a.apiKeyEnv === 'ACCOUNT_B')?.plan).toBe('go-teams')
    expect(await multi.manager.execute({ kind: 'set-plan', ref: 'ACCOUNT_A', plan: 'go-plus' })).toBe('applied')
    expect(multi.value().goPlan).toBe('go-plus')
    expect(await multi.manager.execute({ kind: 'add', id: 'c'.repeat(32), name: 'Third', key: 'synthetic-key-c' })).toBe('applied')
    const thirdRef = multi.value().accounts?.find(a => a.id === 'c'.repeat(32))?.apiKeyEnv
    expect(thirdRef).toBeTruthy()
    expect(await multi.manager.execute({ kind: 'select', ref: thirdRef! })).toBe('applied')
    expect(multi.value().goPlan).toBe('go')
    expect(await multi.manager.execute({ kind: 'set-plan', ref: 'MISSING', plan: 'go' })).toBe('rejected')
  })

  it('serializes actual storage writes while callers add accounts concurrently', async () => {
    const host = accountHarness()
    const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
    host.credentials.set.mockImplementationOnce(async (ref, key) => {
      started.resolve(); await release.promise; host.secrets.set(ref, key)
    })
    const a = host.manager.execute(addition())
    await started.promise
    const b = host.manager.execute(addition('b'.repeat(32)))
    expect(host.settings.mutate).not.toHaveBeenCalled()
    expect(host.credentials.set).toHaveBeenCalledTimes(1)
    release.resolve()
    expect(await Promise.all([a, b])).toEqual(['applied', 'applied'])
    expect(host.value().accounts).toHaveLength(2)
    expect(host.value().accounts?.map(account => account.id)).toEqual(['a'.repeat(32), 'b'.repeat(32)])
  })

  it('keeps the queue occupied through reconnects and rejects commands captured by an old connection', async () => {
    const host = accountHarness()
    const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
    host.credentials.set.mockImplementationOnce(async (ref, key) => {
      started.resolve(); await release.promise; host.secrets.set(ref, key)
    })
    const first = host.manager.execute(addition())
    await started.promise
    const queued = host.manager.execute(addition('b'.repeat(32)))
    host.disconnect()
    host.manager.connect(host.settings, host.credentials)
    const next = host.manager.execute(addition('c'.repeat(32)))
    expect(host.credentials.set).toHaveBeenCalledTimes(1)
    release.resolve()
    expect(await Promise.all([first, queued, next])).toEqual(['unknown', 'rejected', 'applied'])
    expect(host.value().accounts?.map(account => account.id)).toEqual(['c'.repeat(32)])
    expect(host.secrets.has(ACCOUNT_REF_PREFIX + 'A'.repeat(32))).toBe(false)
  })

  it('preserves an account and selection edited while a new credential is being stored', async () => {
    const host = accountHarness()
    host.credentials.set.mockImplementationOnce(async (ref, key) => {
      host.secrets.set(ref, key)
      host.externalEdit({ accounts: [backup], apiKeyEnv: backup.apiKeyEnv })
    })
    expect(await host.manager.execute(addition())).toBe('applied')
    expect(host.value().accounts?.[0]).toEqual(backup)
    expect(host.value().accounts).toHaveLength(2)
    expect(host.value().apiKeyEnv).toBe(backup.apiKeyEnv)
  })

  it('cleans up a new key after a refused metadata write and permits an explicit retry', async () => {
    const host = accountHarness()
    host.settings.mutate.mockRejectedValueOnce(new Error('SETTINGS_CONFLICT'))
    expect(await host.manager.execute(addition())).toBe('unknown')
    expect(host.value().accounts).toEqual([])
    expect(host.secrets.size).toBe(0)
    expect(host.settings.mutate).toHaveBeenCalledTimes(1)
    expect(await host.manager.execute(addition())).toBe('applied')
    expect(host.value().accounts).toHaveLength(1)
  })

  it('rejects an add that would overwrite an existing credential outside the account list', async () => {
    const host = accountHarness()
    const ref = ACCOUNT_REF_PREFIX + 'A'.repeat(32)
    host.secrets.set(ref, 'existing-key')
    expect(await host.manager.execute(addition())).toBe('rejected')
    expect(host.credentials.set).not.toHaveBeenCalled()
    expect(host.secrets.get(ref)).toBe('existing-key')
    expect(host.settings.mutate).not.toHaveBeenCalled()
  })

  it('does not clean up a newer credential when the original account add loses a settings race', async () => {
    const host = accountHarness()
    const ref = ACCOUNT_REF_PREFIX + 'A'.repeat(32)
    host.settings.mutate.mockImplementationOnce(async () => {
      host.secrets.set(ref, 'replacement-key')
      throw new Error('SETTINGS_CONFLICT')
    })
    expect(await host.manager.execute(addition())).toBe('unknown')
    expect(host.secrets.get(ref)).toBe('replacement-key')
  })

  it('keeps a stored key when a concurrent settings edit has already adopted its ref', async () => {
    const host = accountHarness()
    const ref = ACCOUNT_REF_PREFIX + 'A'.repeat(32)
    host.settings.mutate.mockImplementationOnce(async () => {
      host.externalEdit({ accounts: [{ id: 'different-owner', name: 'Another row', apiKeyEnv: ref }] })
      throw new Error('SETTINGS_CONFLICT')
    })
    expect(await host.manager.execute(addition())).toBe('unknown')
    expect(host.secrets.get(ref)).toBe('synthetic-key-a')
    expect(host.credentials.unset).not.toHaveBeenCalled()
  })

  it('does not overwrite a newer key when rolling back a refused removal', async () => {
    const host = accountHarness()
    await host.manager.execute(addition())
    const ref = host.value().apiKeyEnv
    host.settings.mutate.mockImplementationOnce(async () => {
      host.secrets.set(ref, 'replacement-key')
      throw new Error('SETTINGS_CONFLICT')
    })
    expect(await host.manager.execute({ kind: 'remove', ref })).toBe('unknown')
    expect(host.secrets.get(ref)).toBe('replacement-key')
  })

  it('keeps a replacement row that reuses the reference during credential removal', async () => {
    const host = accountHarness()
    await host.manager.execute(addition())
    const ref = host.value().apiKeyEnv
    const replacement = { id: 'different-owner', name: 'Replacement', apiKeyEnv: ref }
    host.credentials.unset.mockImplementationOnce(async () => {
      host.externalEdit({ accounts: [replacement] })
      host.secrets.set(ref, 'replacement-key')
    })
    expect(await host.manager.execute({ kind: 'remove', ref })).not.toBe('applied')
    expect(host.value().accounts).toEqual([replacement])
    expect(host.secrets.get(ref)).toBe('replacement-key')
  })

  it('restores an owned credential if removing its metadata is refused', async () => {
    const host = accountHarness()
    await host.manager.execute(addition())
    const ref = host.value().apiKeyEnv
    host.settings.mutate.mockRejectedValueOnce(new Error('write refused'))
    expect(await host.manager.execute({ kind: 'remove', ref })).toBe('unknown')
    expect(host.value().accounts).toHaveLength(1)
    expect(host.secrets.get(ref)).toBe('synthetic-key-a')
  })

  it('does not delete external credentials, and respects read-only keys during replacement and removal', async () => {
    const host = accountHarness({ accounts: [primary, backup], apiKeyEnv: primary.apiKeyEnv })
    host.secrets.set(primary.apiKeyEnv, 'external-key')
    expect(await host.manager.execute({ kind: 'remove', ref: primary.apiKeyEnv })).toBe('applied')
    expect(host.secrets.get(primary.apiKeyEnv)).toBe('external-key')
    expect(host.credentials.unset).not.toHaveBeenCalled()
    await host.manager.execute(addition())
    const owned = host.value().accounts!.find(account => account.id === 'a'.repeat(32))!
    host.writable.set(owned.apiKeyEnv, false)
    expect(await host.manager.execute({ kind: 'replace-key', ref: owned.apiKeyEnv, key: 'new-key' })).toBe('rejected')
    expect(await host.manager.execute({ kind: 'remove', ref: owned.apiKeyEnv })).toBe('rejected')
    expect(host.secrets.get(owned.apiKeyEnv)).toBe('synthetic-key-a')
  })

  it('cannot recreate a removed account with a late key-replacement check', async () => {
    const host = accountHarness({ accounts: [primary], apiKeyEnv: primary.apiKeyEnv })
    const described = Promise.withResolvers<{ ref: string; configured: boolean; writable: boolean }>()
    host.credentials.describe.mockReturnValueOnce(described.promise)
    const replacing = host.manager.execute({ kind: 'replace-key', ref: primary.apiKeyEnv, key: 'new-key' })
    await vi.waitFor(() => { expect(host.credentials.describe).toHaveBeenCalled() })
    host.externalEdit({ accounts: [] })
    described.resolve({ ref: primary.apiKeyEnv, configured: true, writable: true })
    expect(await replacing).toBe('rejected')
    expect(host.credentials.set).not.toHaveBeenCalled()
  })

  it('promotes only the current session and fences late outcomes after a manual switch', () => {
    const host = accountHarness({ accounts: [primary, backup], apiKeyEnv: primary.apiKeyEnv, autoSwitch: true })
    const sessionId = 'session-a'
    const notice = { fromRef: primary.apiKeyEnv, toRef: backup.apiKeyEnv, reason: 'quota' as const, at: Date.now() }
    const outcome = { seq: 2, generation: host.manager.capture(), config: host.value(), ref: backup.apiKeyEnv, notice, sessionId, sessionRevision: host.manager.captureSession(sessionId).revision }
    host.manager.settle(outcome)
    expect(host.manager.sessionAccount(sessionId)).toMatchObject({ ref: backup.apiKeyEnv, notice })
    expect(host.manager.sessionAccount('another-session').ref).toBe(primary.apiKeyEnv)
    const pendingRevision = host.manager.captureSession(sessionId).revision
    host.manager.selectSession(sessionId, primary.apiKeyEnv)
    host.manager.settle({ ...outcome, seq: 3, sessionRevision: pendingRevision })
    expect(host.manager.sessionAccount(sessionId).ref).toBe(primary.apiKeyEnv)
    expect(host.value().apiKeyEnv).toBe(primary.apiKeyEnv)
    expect(host.value().accounts).toEqual([primary, backup])
    expect(host.settings.mutate).not.toHaveBeenCalled()
  })

  it('rescans a fully cooling pool at dispatch and binds after the cooldown expires', () => {
    const first = { ...primary, participateInSubagentPool: true }
    const second = { ...backup, participateInSubagentPool: true }
    const host = accountHarness({ accounts: [first, second], apiKeyEnv: first.apiKeyEnv,
      autoAssignSubagents: true, excludeDefaultFromSubagentPool: true })
    const publish = (ref: string, key: string) => host.health.publish(ref, host.health.version(ref), { key })
    publish(first.apiKeyEnv, 'first-fixture-key')
    publish(second.apiKeyEnv, 'second-fixture-key')
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    try {
      const gateway = accountGateway(host.value())
      host.health.remember(second.apiKeyEnv, host.health.version(second.apiKeyEnv), gateway, 5_000, 'rate-limit')
      expect(host.manager.bindSubagentSession('cooling-child')).toMatchObject({ revision: 0, source: 'subagent-pool' })
      expect(host.manager.sessionAccount('cooling-child')).toEqual({ ref: first.apiKeyEnv, revision: 0 })
      clock.mockReturnValue(now + 5_001)
      expect(host.manager.bindSubagentSession('cooling-child')).toMatchObject({
        ref: second.apiKeyEnv, source: 'subagent-pool',
      })
    } finally { clock.mockRestore() }
  })

  it('publishes an added or replaced key immediately from the stored credential', async () => {
    const host = accountHarness({ accounts: [primary], apiKeyEnv: primary.apiKeyEnv })
    expect(await host.manager.execute({ kind: 'replace-key', ref: primary.apiKeyEnv, key: 'rotated-key' })).toBe('applied')
    expect(host.health.pool(host.value()).accounts).toEqual([{ ref: primary.apiKeyEnv, state: 'configured' }])
    const id = 'c'.repeat(32)
    const ref = ACCOUNT_REF_PREFIX + id.toUpperCase()
    expect(await host.manager.execute({ kind: 'add', id, name: 'Added', key: 'added-key' })).toBe('applied')
    expect(host.health.credentialState(ref)).toBe('configured')
    expect(host.health.pool(host.value())).toMatchObject({ configuredCount: 2 })
  })

  it('publishes an illegal stored key as unavailable instead of configured', async () => {
    const host = accountHarness({ accounts: [primary], apiKeyEnv: primary.apiKeyEnv })
    expect(await host.manager.execute({ kind: 'replace-key', ref: primary.apiKeyEnv, key: 'bad key' })).toBe('applied')
    expect(host.health.credentialState(primary.apiKeyEnv)).toBe('unavailable')
    expect(host.health.pool(host.value()).accounts).toEqual([{ ref: primary.apiKeyEnv, state: 'unavailable' }])
    const id = 'd'.repeat(32)
    const ref = ACCOUNT_REF_PREFIX + id.toUpperCase()
    expect(await host.manager.execute({ kind: 'add', id, name: 'Illegal', key: 'bad\nkey' })).toBe('applied')
    expect(host.health.credentialState(ref)).toBe('unavailable')
  })

  it('preserves pool provenance through participant changes, key rotation and replacement of the bound row', () => {
    const first = { ...primary, participateInSubagentPool: true }
    const second = { ...backup, participateInSubagentPool: true }
    const host = accountHarness({ accounts: [first, second], apiKeyEnv: first.apiKeyEnv, autoAssignSubagents: true, autoSwitch: true })
    const { health, manager } = host
    const publish = (ref: string, key: string) => health.publish(ref, health.version(ref), { key })
    publish(first.apiKeyEnv, 'first-fixture-key')
    publish(second.apiKeyEnv, 'second-fixture-key')
    const sessionId = 'assigned'
    const initial = manager.bindSubagentSession(sessionId)
    expect(manager.bindSubagentSession(sessionId)).toEqual(initial)
    const settle = (version: number, route = initial) => manager.settle({ generation: manager.capture(), config: host.value(),
      seq: 3, sessionId, sessionRevision: route.revision, credentialVersion: version, ref: second.apiKeyEnv,
      notice: { fromRef: first.apiKeyEnv, toRef: second.apiKeyEnv, reason: 'quota', at: Date.now() },
    })
    const oldVersion = health.version(second.apiKeyEnv)
    host.externalEdit({ accounts: [first, { ...second, participateInSubagentPool: false }] })
    settle(oldVersion)
    expect(manager.captureSession(sessionId)).toEqual(initial)
    host.externalEdit({ accounts: [first, second], autoAssignSubagents: false })
    health.forget(second.apiKeyEnv)
    publish(second.apiKeyEnv, 'rotated-fixture-key')
    settle(oldVersion)
    expect(manager.captureSession(sessionId)).toEqual(initial)

    host.externalEdit({ accounts: [{ ...first, id: 'different-row' }, second] })
    const removed = manager.captureSession(sessionId)
    expect(removed).toMatchObject({ ref: first.apiKeyEnv, source: 'subagent-pool', primaryRemoved: true })
    expect(removed.revision).not.toBe(initial.revision)
    settle(health.version(second.apiKeyEnv))
    expect(manager.captureSession(sessionId)).toEqual(removed)
    settle(health.version(second.apiKeyEnv), removed)
    expect(manager.captureSession(sessionId)).toMatchObject({ ref: second.apiKeyEnv, source: 'subagent-pool' })
    expect(manager.captureSession(sessionId).primaryRemoved).toBeUndefined()
  })

  it('uses a new settlement sequence and live account policy for each prepared dispatch', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody(['deepseek-v4.1-flash']) })
    const host = accountHarness(configOf(gateway.url, { accounts: [primary, backup], apiKeyEnv: primary.apiKeyEnv }))
    const observed = vi.fn()
    const adapter = new OpencodeGoAdapter({ config: host.value, resolveApiKey: async config => config.apiKeyEnv,
      accountRouter: {
        ...createGoAccountRouter(host.manager),
        settle: event => { observed(event.seq); host.manager.settle(event) },
      },
    })
    const options = requestOf({ sessionId: 'prepared-again' as never })
    try {
      const prepared = await adapter.prepareCall(options.provider, options.model)
      gateway.pushCompletions({ events: textEvents })
      await drain(prepared.stream(options))
      host.externalEdit({ apiKeyEnv: backup.apiKeyEnv, accounts: [backup] })
      gateway.pushCompletions({ events: textEvents })
      await drain(prepared.stream(options))
      expect(observed.mock.calls).toEqual([[1], [2]])
      expect(gateway.headers.filter(header => header.authorization).map(header => header.authorization))
        .toEqual([`Bearer ${primary.apiKeyEnv}`, `Bearer ${backup.apiKeyEnv}`])
    } finally { await adapter.dispose() }
  })

  it('keeps a pending fallback valid when a session is removed', () => {
    const host = accountHarness({ accounts: [primary, backup], apiKeyEnv: primary.apiKeyEnv, autoSwitch: true })
    const generation = host.manager.capture()
    const sessionRevision = host.manager.captureSession('session-a').revision
    host.manager.selectSession('session-b', backup.apiKeyEnv)
    host.manager.removeSession('session-b')
    const notice = { fromRef: primary.apiKeyEnv, toRef: backup.apiKeyEnv, reason: 'quota' as const, at: Date.now() }

    host.manager.settle({ seq: 1, generation, config: host.value(), ref: backup.apiKeyEnv, notice,
      sessionId: 'session-a', sessionRevision })

    expect(host.manager.sessionAccount('session-a')).toMatchObject({ ref: backup.apiKeyEnv, notice })
    expect(host.manager.sessionAccount('session-b').ref).toBe(primary.apiKeyEnv)
  })

  it('ignores pending outcomes from a removed session even if its ID is reused', () => {
    const host = accountHarness({ accounts: [primary, backup], apiKeyEnv: primary.apiKeyEnv, autoSwitch: true })
    const generation = host.manager.capture()
    const sessionId = 'session-a'
    const sessionRevision = host.manager.captureSession(sessionId).revision
    const notice = { fromRef: primary.apiKeyEnv, toRef: backup.apiKeyEnv, reason: 'quota' as const, at: Date.now() }
    const outcome = { seq: 1, generation, config: host.value(), ref: backup.apiKeyEnv, notice, sessionId, sessionRevision }

    host.manager.removeSession(sessionId)
    host.manager.settle(outcome)
    expect(host.manager.sessionAccount(sessionId).ref).toBe(primary.apiKeyEnv)

    const freshRevision = host.manager.captureSession(sessionId).revision
    host.manager.settle(outcome)
    expect(host.manager.sessionAccount(sessionId).ref).toBe(primary.apiKeyEnv)
    host.manager.settle({ ...outcome, seq: 2, sessionRevision: freshRevision })
    expect(host.manager.sessionAccount(sessionId)).toMatchObject({ ref: backup.apiKeyEnv, notice })
  })

  it('tries the manually selected second account, then scans the configured order', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody(['deepseek-v4.1-flash']) })
    const third = { id: 'third', name: 'Third', apiKeyEnv: 'THIRD_KEY' }
    const host = accountHarness({ baseURL: gateway.url, accounts: [primary, backup, third], apiKeyEnv: primary.apiKeyEnv, autoSwitch: true })
    const adapter = new OpencodeGoAdapter({
      config: host.value, resolveApiKey: async config => config.apiKeyEnv,
      accountRouter: createGoAccountRouter(host.manager),
    })
    const request = requestOf({ sessionId: 'session-a' as GenerateOptions['sessionId'] })
    try {
      host.manager.selectSession('session-a', backup.apiKeyEnv)
      gateway.pushCompletions({ status: 429, body: JSON.stringify({ error: { message: 'Monthly usage limit exceeded' } }) })
      gateway.pushCompletions({ status: 401, body: JSON.stringify({ error: { message: 'Invalid API key' } }) })
      gateway.pushCompletions({ events: textEvents })
      expect((await drain(adapter.stream(request))).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
      expect(gateway.headers.filter(header => header.authorization).map(header => header.authorization))
        .toEqual(['Bearer BACKUP_KEY', 'Bearer PRIMARY_KEY', 'Bearer THIRD_KEY'])
      expect(host.manager.sessionAccount('session-a').ref).toBe(third.apiKeyEnv)
      expect(host.manager.sessionAccount('session-b').ref).toBe(primary.apiKeyEnv)
      expect(host.value().accounts).toEqual([primary, backup, third])
    } finally { await adapter.dispose() }
  })

  it('rejects a stale fallback settlement after an external A -> C -> A edit without a capture in between', async () => {
    const host = accountHarness({ accounts: [primary, backup], apiKeyEnv: primary.apiKeyEnv, autoSwitch: true })
    const generation = host.manager.capture()
    const config = host.value()
    const describe = vi.spyOn(host.settings, 'describe')
    host.externalEdit({ accounts: [backup, primary], apiKeyEnv: backup.apiKeyEnv })
    host.externalEdit({ accounts: [primary, backup], apiKeyEnv: primary.apiKeyEnv })
    expect(host.value()).toEqual(config)
    const notice = { fromRef: primary.apiKeyEnv, toRef: backup.apiKeyEnv, reason: 'quota' as const, at: Date.now() }
    host.manager.settle({ seq: 1, generation, config, ref: backup.apiKeyEnv, notice })
    await Promise.resolve()
    expect(host.settings.mutate).not.toHaveBeenCalled()
    expect(host.value().apiKeyEnv).toBe(primary.apiKeyEnv)
    expect(host.manager.lastSwitch()).toBeUndefined()
    expect(describe).not.toHaveBeenCalled()
  })

  it.each([
    { status: 401, message: 'unauthorized', promote: true, reason: 'credential' },
    { status: 403, message: 'invalid API key', promote: true, reason: 'credential' },
    { status: 429, message: 'rate limit reached', promote: false, reason: 'rate-limit' },
    { status: 403, message: 'Monthly usage limit exceeded', promote: true, reason: 'quota' },
  ])('handles backup promotion after HTTP $status $message before output (promote=$promote)', async failure => {
    const gateway = await mockGateway({ status: 200, body: listingBody(['deepseek-v4.1-flash']) })
    gateway.pushCompletions({ status: failure.status, body: JSON.stringify({ error: { message: failure.message } }) })
    gateway.pushCompletions({ events: textEvents })
    const host = accountHarness({ baseURL: gateway.url, accounts: [primary, backup], apiKeyEnv: primary.apiKeyEnv, autoSwitch: true })
    const adapter = new OpencodeGoAdapter({
      config: host.value, resolveApiKey: async config => config.apiKeyEnv,
      accountRouter: createGoAccountRouter(host.manager),
    })
    try {
      const chunks = await drain(adapter.stream(requestOf({ sessionId: 'session-a' as GenerateOptions['sessionId'] })))
      expect(chunks.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.text).join('')).toBe('hello')
      expect(chunks.at(-1)).toMatchObject({ reason: { kind: 'stop' } })
      expect(host.manager.sessionAccount('session-a')).toMatchObject({
        ref: failure.promote ? backup.apiKeyEnv : primary.apiKeyEnv,
        notice: { fromRef: primary.apiKeyEnv, toRef: backup.apiKeyEnv, reason: failure.reason },
      })
      expect(host.value().apiKeyEnv).toBe(primary.apiKeyEnv)
      expect(host.settings.mutate).not.toHaveBeenCalled()
      expect(gateway.headers.filter(header => header.authorization).map(header => header.authorization)).toEqual(['Bearer PRIMARY_KEY', 'Bearer BACKUP_KEY'])
      if (!failure.promote) {
        gateway.pushCompletions({ events: textEvents })
        await drain(adapter.stream(requestOf({ sessionId: 'session-a' as GenerateOptions['sessionId'] })))
        expect(host.manager.sessionAccount('session-a')).toMatchObject({ ref: primary.apiKeyEnv, notice: { reason: 'rate-limit' } })
      }
    } finally { await adapter.dispose() }
  })

  it.each([
    { status: 401, message: 'rejected', ttlMs: 5 * 60_000 },
    { status: 403, message: 'invalid API key', ttlMs: 5 * 60_000 },
    { status: 429, message: 'Monthly usage limit exceeded', ttlMs: 5 * 60_000 },
    { status: 429, message: 'Too many requests', ttlMs: 15_000 },
    { status: 429, message: 'Too many requests', headers: { 'retry-after': '8' }, ttlMs: 8_000 },
  ])('expires the cooldown ($ttlMs ms) for HTTP $status ($message) without replaying a rejected key during the window', async ({ status, message, headers, ttlMs }) => {
    const gateway = await mockGateway({ status: 200, body: listingBody(['deepseek-v4.1-flash']) })
    const now = Date.now(), clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    const config = configOf(gateway.url, { accounts: [primary, backup], apiKeyEnv: primary.apiKeyEnv, autoSwitch: true })
    const adapter = new OpencodeGoAdapter({ config: () => config, resolveApiKey: async config => config.apiKeyEnv })
    try {
      expect(gatewayKeyRejectionTtlMs({ code: 'RATE_LIMIT', providerRetryAfterMs: 8_000 })).toBe(8_000)
      expect(gatewayKeyRejectionTtlMs({ code: 'RATE_LIMIT' })).toBe(15_000)
      expect(gatewayKeyRejectionTtlMs({ code: 'QUOTA', providerRetryAfterMs: 8_000 })).toBe(5 * 60_000)
      gateway.pushCompletions({ status, ...(headers ? { headers } : {}), body: JSON.stringify({ error: { message } }) })
      gateway.pushCompletions({ events: textEvents }); await drain(adapter.stream(requestOf()))
      clock.mockReturnValue(now + ttlMs - 1)
      gateway.pushCompletions({ events: textEvents }); await drain(adapter.stream(requestOf()))
      expect(gateway.headers.filter(header => header.authorization).map(header => header.authorization)).toEqual(['Bearer PRIMARY_KEY', 'Bearer BACKUP_KEY', 'Bearer BACKUP_KEY'])
      clock.mockReturnValue(now + ttlMs + 1)
      gateway.pushCompletions({ events: textEvents }); await drain(adapter.stream(requestOf()))
      expect(gateway.headers.at(-1)?.authorization).toBe('Bearer PRIMARY_KEY')
    } finally { await adapter.dispose() }
  })
})
