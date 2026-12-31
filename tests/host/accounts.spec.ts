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
import { createGoAccountRouter, GoAccountManager } from '../../src/host/accounts/index.ts'
import { accountFallback, gatewayKeyRejectionTtlMs, isGatewayKeyRejection } from '../../src/host/llm/failover.ts'
import { accountGateway, credentialFingerprint, GoAccountHealth } from '../../src/host/accounts/health.ts'
import { apply } from '../../src/index.ts'
import { modelsDocument, pricedGoEntry } from '../support/data.ts'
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
    const config = configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A' })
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
    const host = accountHarness(configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A' }))
    const timings: string[] = []
    const adapter = new OpencodeGoAdapter({
      config: host.value, accountRouter: createGoAccountRouter(host.manager), resolveApiKey: async cfg => cfg.apiKeyEnv,
      onTiming: line => timings.push(line),
    })
    try {
      gateway.pushCompletions({ status: 429, body: JSON.stringify({ error: { type, message: 'denied' } }) })
      gateway.pushCompletions({ events: textEvents })
      expect((await drain(adapter.stream(request()))).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
      expect(host.manager.sessionAccount(request().sessionId)).toMatchObject({ ref, notice: { reason } })
      expect(timings.map(line => JSON.parse(line))).toMatchObject([
        { accountAttempt: 1, httpAttempts: 1, httpStatus: 429, outputStarted: false },
        { accountAttempt: 2, httpAttempts: 1, httpStatus: 200, outputStarted: true, outcome: 'stop' },
      ])
      expect(timings.join('')).not.toMatch(/ACCOUNT_A|ACCOUNT_B|account-session/)
      expect(gateway.headers.filter(h => h.authorization).map(h => h.authorization))
        .toEqual(['Bearer ACCOUNT_A', 'Bearer ACCOUNT_B'])
    } finally { await adapter.dispose(); host.disconnect() }
  })

  it('does not rotate accounts after a 429 with reported usage in the error body', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody([request().model]) })
    const config = configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A' })
    const adapter = new OpencodeGoAdapter({ config: () => config, resolveApiKey: async cfg => cfg.apiKeyEnv })
    try {
      gateway.pushCompletions({ status: 429, body: JSON.stringify({
        error: { type: 'RateLimitError', message: 'denied' }, usageMetadata: { promptTokenCount: 3 },
      }) })
      gateway.pushCompletions({ events: textEvents })
      expect((await drain(adapter.stream(request()))).at(-1)).toMatchObject({ reason: { failure: { code: 'AMBIGUOUS_DELIVERY' } } })
      expect(gateway.bodies).toHaveLength(1)
    } finally { await adapter.dispose() }
  })

  it('skips an unverified backup that resolves to the primary credential already cooling down', async () => {
    // Advance between every clock read so duplicate-key deadlines cannot tie by accident.
    let now = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => now++)
    const gateway = await mockGateway({ status: 200, body: listingBody([request().model]) })
    gateway.pushCompletions({ status: 429, headers: { 'retry-after': '20' }, body: JSON.stringify({ error: { message: 'Too many requests' } }) })
    const config = configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A' })
    const adapter = new OpencodeGoAdapter({ config: () => config, resolveApiKey: async () => 'shared-test-key' })
    try {
      expect((await drain(adapter.stream(request()))).at(-1)).toMatchObject({ reason: { kind: 'error', failure: { code: 'RATE_LIMIT' } } })
      await expect(drain(adapter.stream(request()))).rejects.toMatchObject({ code: 'RATE_LIMIT', failure: { providerRetryAfterMs: expect.any(Number) } })
      expect(gateway.bodies).toHaveLength(1)
    } finally { await adapter.dispose() }
  })

  it('reports the real 429 from the failed dispatch, then the earliest retry deadline without another send', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody([request().model]) })
    const now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now)
    const config = configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A' })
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
    const config = configOf(gateway.url, { accounts: [...accounts, { id: 'c', name: 'Third', apiKeyEnv: 'ACCOUNT_C' }], apiKeyEnv: 'ACCOUNT_A' })
    const blocked = Promise.withResolvers<string>()
    const resolveBackup = Promise.withResolvers<void>()
    const adapter = new OpencodeGoAdapter({ config: () => config, accountRouter: testAccountRouter({ health }),
      resolveApiKey: async cfg => {
        if (cfg.apiKeyEnv !== 'ACCOUNT_B') return cfg.apiKeyEnv
        resolveBackup.resolve()
        return blocked.promise
      },
    })
    const concurrent = new OpencodeGoAdapter({ config: () => ({ ...config, accounts: [accounts[1]!], apiKeyEnv: 'ACCOUNT_B' }),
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
    const config = configOf(gateway.url, { accounts: [accounts[0]!], apiKeyEnv: 'ACCOUNT_A' })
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
    expect(health.candidates(config, gateway)).toEqual(['ACCOUNT_A'])
    health.forget('ACCOUNT_A')
    health.remember('ACCOUNT_A', a, gateway, 50_000, 'quota')
    health.publish('ACCOUNT_A', a, { key: 'same-test-key' })
    expect(health.cooldown('ACCOUNT_B', gateway)).toEqual(first)
    expect(health.pool(config)).toMatchObject({ configuredCount: 1, accounts: [{ state: 'unknown' }, { state: 'configured' }] })
    health.publish('ACCOUNT_A', health.version('ACCOUNT_A'), { key: 'different-test-key' })
    expect(health.candidates(config, gateway)).toEqual(['ACCOUNT_A', 'ACCOUNT_B'])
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
    const config = configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A' })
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
    const config = configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A' })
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
    const config = configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A' })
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

  it('rechecks live cooldowns on prepared calls and resumes only the account whose rate limit expired', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody([request().model]) })
    const host = accountHarness({ baseURL: gateway.url, accounts })
    const adapter = new OpencodeGoAdapter({
      config: host.value, accountRouter: createGoAccountRouter(host.manager), resolveApiKey: async cfg => cfg.apiKeyEnv,
    })
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    try {
      const prepared = await adapter.prepareCall(request().provider, request().model)
      const url = accountGateway(host.value())
      host.health.remember('ACCOUNT_A', host.health.version('ACCOUNT_A'), url, 60_000, 'quota')
      host.health.remember('ACCOUNT_B', host.health.version('ACCOUNT_B'), url, 5_000, 'rate-limit')
      await expect(drain(prepared.stream(request()))).rejects.toMatchObject({
        code: 'RATE_LIMIT', failure: { providerRetryAfterMs: 5_000 },
      })
      expect(gateway.bodies).toHaveLength(0)
      clock.mockReturnValue(now + 5_001)
      gateway.pushCompletions({ events: textEvents })
      expect((await drain(prepared.stream(request()))).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
      expect(gateway.headers.filter(h => h.authorization).map(h => h.authorization)).toEqual(['Bearer ACCOUNT_B'])
    } finally { clock.mockRestore(); await adapter.dispose() }
  })

  it('keeps a primary quota cooldown over a failed missing backup credential', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody([request().model]) })
    const health = new GoAccountHealth()
    const config = configOf(gateway.url, { accounts: [accounts[0]!], apiKeyEnv: 'ACCOUNT_A' })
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
    const config = configOf(gateway.url, { accounts: [accounts[0]!], apiKeyEnv: 'ACCOUNT_A' })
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
    const adapter = new OpencodeGoAdapter({ config: () => configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A' }),
      resolveApiKey: async config => config.apiKeyEnv, accountRouter: testAccountRouter({ session: () => ({ ref: 'ACCOUNT_A', revision: 1 }), settle: onAccountSettled }) })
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
    const config = configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A' })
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
    const config = configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A' })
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

  it('bounds all-rejected attempts to the number of accounts', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody([request().model]) })
    const rejection = { status: 401, body: JSON.stringify({ error: { message: 'Invalid API key' } }) }
    const config = configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A' })
    const adapter = new OpencodeGoAdapter({ config: () => config, resolveApiKey: async config => config.apiKeyEnv })
    gateway.pushCompletions(rejection)
    gateway.pushCompletions(rejection)
    const chunks = await drain(adapter.stream(request()))
    expect(gateway.bodies).toHaveLength(2)
    expect(chunks.filter(chunk => chunk.type === 'finish')).toHaveLength(1)
  })

  it('does not replay a partially emitted response on another account', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody([request().model]) })
    gateway.pushCompletions({ events: textEvents.slice(0, 2) })
    const adapter = new OpencodeGoAdapter({ config: () => configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A' }),
      resolveApiKey: async config => config.apiKeyEnv })
    const chunks = await drain(adapter.stream(request()))
    expect(chunks.some(chunk => chunk.type === 'text-delta')).toBe(true)
    expect(chunks.at(-1)).toMatchObject({ reason: { kind: 'error' } })
    expect(gateway.bodies).toHaveLength(1)
  })

  it('waits for real content or a normal finish before announcing a backup', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody([request().model]) })
    const settled = vi.fn()
    const config = configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A' })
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
    const adapter = new OpencodeGoAdapter({ config: () => configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A' }),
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
    const config = configOf(gateway.url, { accounts: three, apiKeyEnv: 'ACCOUNT_A' })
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
    const config = configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A' })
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
      const config = configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A' })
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
    let config = configOf(first.url, { accounts, apiKeyEnv: 'ACCOUNT_A' })
    const adapter = new OpencodeGoAdapter({ config: () => config, resolveApiKey: async config => config.apiKeyEnv,
      accountRouter: testAccountRouter({ session: () => ({ ref: 'ACCOUNT_A', revision: 1 }) }) })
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
    let config = configOf(gateways[0]!.url, { accounts, apiKeyEnv: 'ACCOUNT_A' })
    const adapter = new OpencodeGoAdapter({ config: () => config, resolveApiKey: async config => config.apiKeyEnv,
      accountRouter: testAccountRouter({ session: () => ({ ref: 'ACCOUNT_A', revision: 1 }) }) })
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
    const adapter = new OpencodeGoAdapter({ config: () => configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A' }), resolveApiKey: resolve })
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
    const config = configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A' })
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
    const config = configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A' })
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
      config: () => configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A' }),
      resolveApiKey: async config => config.apiKeyEnv, accountRouter: testAccountRouter({ settle: settled }),
    })
    expect((await drain(adapter.stream(request()))).at(-1)).toMatchObject({ reason: { kind: 'error' } })
    expect(settled).not.toHaveBeenCalled()
  })

  it('keeps the first-output settlement when the response later fails', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody([request().model]) })
    gateway.pushCompletions({ events: textEvents.slice(0, 2) })
    const config = configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A' })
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
    const config = configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A' })
    const settled = vi.fn()
    const adapter = new OpencodeGoAdapter({
      config: () => config, resolveApiKey: async config => config.apiKeyEnv,
      accountRouter: testAccountRouter({ session: () => ({ ref: 'ACCOUNT_A', revision: 1 }), capture: () => 7, settle: settled }),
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
    const adapter = new OpencodeGoAdapter({ config: () => configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A' }),
      resolveApiKey: async config => config.apiKeyEnv, accountRouter: testAccountRouter({ session: () => ({ ref: 'ACCOUNT_A', revision: 1 }), settle: switched }) })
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
    const adapter = new OpencodeGoAdapter({ config: () => configOf(gateway.url, { accounts, apiKeyEnv: 'ACCOUNT_A' }),
      resolveApiKey: async config => config.apiKeyEnv, accountRouter: testAccountRouter({ settle: switched }) })
    expect((await drain(adapter.stream(request()))).at(-1)).toMatchObject({ reason: { kind: 'error', failure: { code: 'SERVER' } } })
    expect(gateway.bodies).toHaveLength(1)
    expect(switched).not.toHaveBeenCalled()

  })

  it.each([true, false])('preserves health tiers and per-tier quota balancing during failover retries (paid=%s)', async paid => {
    const body = paid ? modelsDocument({ [request().model]: pricedGoEntry() }) : listingBody([request().model])
    const gateway = await mockGateway({ status: 200, body })
    const three = [
      ...accounts,
      { id: 'c', name: 'Third', apiKeyEnv: 'ACCOUNT_C' },
    ]
    const four = [
      ...three,
      { id: 'd', name: 'Fourth', apiKeyEnv: 'ACCOUNT_D' },
    ]
    const health = new GoAccountHealth()
    let activeConfig = configOf(gateway.url, { accounts: three, apiKeyEnv: 'ACCOUNT_A' })
    const a = health.version('ACCOUNT_A')
    const b = health.version('ACCOUNT_B')
    health.publish('ACCOUNT_A', a, { key: 'k-a' })
    health.publish('ACCOUNT_B', b, { key: 'k-b' })
    // ACCOUNT_C remains unknown.

    // Case 1: configured ACCOUNT_B has inFlight = 1, unknown ACCOUNT_C has inFlight = 0.
    // After ACCOUNT_A fails, failover must prefer configured ACCOUNT_B over unknown ACCOUNT_C.
    const releaseB = health.load.reserve('ACCOUNT_B')
    const adapter = new OpencodeGoAdapter({
      config: () => activeConfig,
      accountRouter: testAccountRouter({ health, session: () => ({ ref: 'ACCOUNT_A', revision: 1 }) }),
      resolveApiKey: async cfg => cfg.apiKeyEnv,
    })
    try {
      gateway.pushCompletions({ status: 429, body: JSON.stringify({ error: { type: 'RateLimitError', message: 'denied' } }) })
      gateway.pushCompletions({ events: textEvents })
      expect((await drain(adapter.stream(request()))).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
      expect(gateway.headers.filter(h => h.authorization).map(h => h.authorization))
        .toEqual(['Bearer ACCOUNT_A', 'Bearer ACCOUNT_B'])
      releaseB()

      // Case 2: configured ACCOUNT_B (95% quota) vs configured ACCOUNT_D (5% quota) alongside unknown ACCOUNT_C.
      // Paid prefers 5% used, free prefers 95% used. Both prefer configured accounts over unknown C.
      activeConfig = configOf(gateway.url, { accounts: four, apiKeyEnv: 'ACCOUNT_A' })
      health.publish('ACCOUNT_D', health.version('ACCOUNT_D'), { key: 'k-d' })
      const now = Date.now()
      const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 60_000)
      try {
        const quota = (percent: number) => {
          const window = { percent, status: 'ok' as const, resetsAt: new Date(now + 600_000).toISOString() }
          return { rolling: window, weekly: window, monthly: window }
        }
        health.load.update('ACCOUNT_A', quota(10))
        health.load.update('ACCOUNT_B', quota(95))
        health.load.update('ACCOUNT_D', quota(5))
        gateway.pushCompletions({ status: 429, body: JSON.stringify({ error: { type: 'RateLimitError', message: 'denied' } }) })
        gateway.pushCompletions({ events: textEvents })
        expect((await drain(adapter.stream(request()))).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
        expect(gateway.headers.filter(h => h.authorization).slice(2).map(h => h.authorization))
          .toEqual(['Bearer ACCOUNT_A', paid ? 'Bearer ACCOUNT_D' : 'Bearer ACCOUNT_B'])
      } finally { clock.mockRestore() }
    } finally {
      releaseB()
      await adapter.dispose()
    }
  })

  it('partitions candidates by health tier before load ordering so unknown or cooling accounts do not break quota balancing', () => {
    const four = [
      ...accounts,
      { id: 'c', name: 'Third', apiKeyEnv: 'ACCOUNT_C' },
      { id: 'd', name: 'Fourth', apiKeyEnv: 'ACCOUNT_D' },
    ]
    const health = new GoAccountHealth()
    const config = configOf('https://test.example/v1/', { accounts: four, apiKeyEnv: 'ACCOUNT_A' })
    const gateway = accountGateway(config)
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    try {
      const quota = (percent: number) => {
        const window = { percent, status: 'ok' as const, resetsAt: new Date(now + 600_000).toISOString() }
        return { rolling: window, weekly: window, monthly: window }
      }
      health.publish('ACCOUNT_A', health.version('ACCOUNT_A'), { key: 'k-a' })
      health.publish('ACCOUNT_B', health.version('ACCOUNT_B'), { key: 'k-b' })
      // ACCOUNT_C stays 'unknown' with no quota reading; ACCOUNT_D is cooling with no quota reading.
      const d = health.version('ACCOUNT_D')
      health.publish('ACCOUNT_D', d, { key: 'k-d' })
      health.remember('ACCOUNT_D', d, gateway, 30_000, 'rate-limit', undefined, now)

      health.load.update('ACCOUNT_A', quota(95))
      health.load.update('ACCOUNT_B', quota(5))

      expect(health.candidates(config, gateway)).toEqual(['ACCOUNT_B', 'ACCOUNT_A', 'ACCOUNT_C', 'ACCOUNT_D'])

      // Within the same tier, partial quota readings still must not bias selection.
      health.publish('ACCOUNT_C', health.version('ACCOUNT_C'), { key: 'k-c' })
      expect(health.candidates(config, gateway)).toEqual(['ACCOUNT_A', 'ACCOUNT_B', 'ACCOUNT_C', 'ACCOUNT_D'])
    } finally { clock.mockRestore() }
  })

  it('keeps plan limits separate from gateway cooldown reasons and deadlines', () => {
    const health = new GoAccountHealth()
    const gateway = 'https://test.example/v1'
    const now = Date.now()
    const a = health.version('ACCOUNT_A')
    health.publish('ACCOUNT_A', a, { key: 'k-a' })
    const full = { percent: 100, status: 'rate-limited' as const, resetsAt: new Date(now + 60_000).toISOString() }
    health.load.update('ACCOUNT_A', { rolling: full, weekly: full, monthly: full })
    health.remember('ACCOUNT_A', a, gateway, 5_000, 'rate-limit', undefined, now)
    expect(health.cooldown('ACCOUNT_A', gateway, now)).toEqual({ until: now + 5_000, reason: 'rate-limit' })
    expect(health.cooldown('ACCOUNT_A', gateway, now + 5_000)).toBeUndefined()
    expect(health.load.exhausted('ACCOUNT_A', now + 5_000)).toBe(true)
    expect(health.load.exhausted('ACCOUNT_A', now + 60_000)).toBe(false)

    health.remember('ACCOUNT_A', a, gateway, 150_000, 'quota', undefined, now)
    health.remember('ACCOUNT_A', a, gateway, 60_000, 'credential', undefined, now)
    expect(health.cooldown('ACCOUNT_A', gateway, now)).toEqual({ until: now + 150_000, reason: 'credential' })
  })

  it('releases both credential and attempted fingerprints on invalidate() and forget() without breaking shared keys', () => {
    const health = new GoAccountHealth()
    const config = configOf('https://test.example/v1/', { accounts, apiKeyEnv: 'ACCOUNT_A' })
    const gateway = accountGateway(config)

    // 1) invalidate(): credentials has old-key (with cooldown), attemptedKeys has new-key (with cooldown).
    const a1 = health.version('ACCOUNT_A')
    health.publish('ACCOUNT_A', a1, { key: 'old-key' })
    health.remember('ACCOUNT_A', a1, gateway, 60_000, 'credential')
    health.noteAttemptKey('ACCOUNT_A', a1, credentialFingerprint('new-key'))
    health.remember('ACCOUNT_A', a1, gateway, 30_000, 'rate-limit')
    health.invalidate('ACCOUNT_A')
    // Re-publishing old-key must NOT inherit the old 'credential' cooldown.
    health.publish('ACCOUNT_A', health.version('ACCOUNT_A'), { key: 'old-key' })
    expect(health.cooldown('ACCOUNT_A', gateway)).toBeUndefined()

    // 2) forget(..., true): same divergence must release both fingerprints when unshared.
    const a2 = health.version('ACCOUNT_A')
    health.remember('ACCOUNT_A', a2, gateway, 60_000, 'credential')
    health.noteAttemptKey('ACCOUNT_A', a2, credentialFingerprint('new-key'))
    health.forget('ACCOUNT_A')
    health.publish('ACCOUNT_A', health.version('ACCOUNT_A'), { key: 'old-key' })
    expect(health.cooldown('ACCOUNT_A', gateway)).toBeUndefined()

    // 3) Shared old-key on ACCOUNT_B must survive invalidate('ACCOUNT_A') and forget('ACCOUNT_A'),
    //    while ACCOUNT_A's unshared attempted new-key cooldown is released.
    health.publish('ACCOUNT_A', health.version('ACCOUNT_A'), { key: 'shared-old-key' })
    health.publish('ACCOUNT_B', health.version('ACCOUNT_B'), { key: 'shared-old-key' })
    const a3 = health.version('ACCOUNT_A')
    health.remember('ACCOUNT_A', a3, gateway, 60_000, 'quota')
    health.noteAttemptKey('ACCOUNT_A', a3, credentialFingerprint('unshared-new-key'))
    health.remember('ACCOUNT_A', a3, gateway, 30_000, 'rate-limit')
    health.invalidate('ACCOUNT_A')
    expect(health.cooldown('ACCOUNT_B', gateway)).toMatchObject({ reason: 'quota' })
    health.publish('ACCOUNT_A', health.version('ACCOUNT_A'), { key: 'unshared-new-key' })
    expect(health.cooldown('ACCOUNT_A', gateway)).toBeUndefined()

    // 4) forget(..., false) clears rejections for both credential and attempted fingerprints.
    health.publish('ACCOUNT_A', health.version('ACCOUNT_A'), { key: 'clear-old-key' })
    const a4 = health.version('ACCOUNT_A')
    health.remember('ACCOUNT_A', a4, gateway, 60_000, 'credential')
    health.noteAttemptKey('ACCOUNT_A', a4, credentialFingerprint('clear-new-key'))
    health.remember('ACCOUNT_A', a4, gateway, 30_000, 'rate-limit')
    health.forget('ACCOUNT_A', false)
    expect(health.cooldown('ACCOUNT_A', gateway, Date.now(), credentialFingerprint('clear-old-key'))).toBeUndefined()
    expect(health.cooldown('ACCOUNT_A', gateway, Date.now(), credentialFingerprint('clear-new-key'))).toBeUndefined()
  })
})

describe('serialized account commands and session binding', () => {
  const addition = (id = 'a'.repeat(32), name = 'Work'): AccountCommand => ({ kind: 'add', id, name, key: 'synthetic-key-' + id[0] })
  const primary = { id: 'primary', name: 'Primary', apiKeyEnv: 'PRIMARY_KEY' }
  const backup = { id: 'backup', name: 'Backup', apiKeyEnv: 'BACKUP_KEY' }

  it.each([
    { kind: 'enable-pool' }, { kind: 'select', ref: 'A' }, { kind: 'move', ref: 'A', toIndex: 0 },
    { kind: 'auto-switch', value: true }, { kind: 'select-eligible-subagent-pool' }, { kind: 'clear-subagent-pool' },
    { kind: 'set-subagent-pool', ids: ['a'] }, { kind: 'set-auto-assign-subagents', value: true },
    { kind: 'set-exclude-default-from-subagent-pool', value: false },
    { kind: 'set-subagent-pool-participation', ref: 'A', value: true },
    { ...addition(), participate: true },
  ])('rejects retired command shapes before any side effect: %j', command => {
    const host = accountHarness()
    expect(() => host.manager.execute(command as never)).toThrow('Invalid account command')
    expect(host.settings.mutate).not.toHaveBeenCalled()
    expect(host.credentials.set).not.toHaveBeenCalled()
  })

  it('applies a concurrent rename and a membership change from the queue without losing either', async () => {
    const host = accountHarness({ accounts: [primary, backup] })
    const results = await Promise.all([
      host.manager.execute({ kind: 'rename', ref: backup.apiKeyEnv, name: 'Edited' }),
      host.manager.execute({ kind: 'set-account-enabled', ref: backup.apiKeyEnv, value: false }),
    ])
    expect(results).toEqual(['applied', 'applied'])
    expect(host.settings.mutate.mock.calls.map(call => call[2])).toEqual([0, 1])
    expect(host.value().accounts[1]).toMatchObject({ name: 'Edited', enabled: false })
    expect(await host.manager.execute({ kind: 'set-account-enabled', ref: 'gone', value: true })).toBe('rejected')
    expect(host.revision()).toBe(2)

  })

  it('recomputes distinct usable credentials in one revision per toggle', async () => {
    const duplicate = { id: 'dup', name: 'Duplicate', apiKeyEnv: 'DUPLICATE' }
    const missing = { id: 'missing', name: 'Missing', apiKeyEnv: 'MISSING' }
    const host = accountHarness({ accounts: [primary, backup, duplicate, missing] })
    for (const [ref, key] of [[primary.apiKeyEnv, 'a'], [backup.apiKeyEnv, 'b'], [duplicate.apiKeyEnv, 'b']]) {
      host.health.publish(ref, host.health.version(ref), { key })
    }
    host.health.publish(missing.apiKeyEnv, host.health.version(missing.apiKeyEnv), 'unavailable')
    expect(host.manager.readPool().eligibleRefs).toEqual([primary.apiKeyEnv, backup.apiKeyEnv])
    const toggle = (ref: string, value: boolean) => host.manager.execute({ kind: 'set-account-enabled', ref, value })
    expect(await toggle(backup.apiKeyEnv, false)).toBe('applied')
    expect(host.manager.readPool().eligibleRefs).toEqual([primary.apiKeyEnv, duplicate.apiKeyEnv])
    expect(await toggle(duplicate.apiKeyEnv, false)).toBe('applied')
    expect(host.manager.readPool().eligibleRefs).toEqual([primary.apiKeyEnv])
    expect(await toggle(backup.apiKeyEnv, true)).toBe('applied')
    expect(host.manager.readPool().eligibleRefs).toEqual([primary.apiKeyEnv, backup.apiKeyEnv])
    expect(host.settings.mutate).toHaveBeenCalledTimes(3)
    expect(host.revision()).toBe(3)
  })

  it('adds an enabled account atomically and never retries a stale revision with a newer revision number', async () => {
    const host = accountHarness({ accountMode: 'smart' })
    expect(() => parseAccountCommand({ ...addition(), participate: 'true' })).toThrow()
    expect(await host.manager.execute(addition())).toBe('applied')
    expect(host.value().accounts[0]).toMatchObject({ enabled: true })
    expect(host.revision()).toBe(1)
    const mutate = host.settings.mutate.getMockImplementation()!
    host.settings.mutate.mockImplementationOnce(async (...args) => {
      host.externalEdit({ accounts: host.value().accounts.map(account => ({ ...account, name: 'Changed' })) })
      await mutate(...args)
    })
    expect(await host.manager.execute({ kind: 'set-account-enabled', ref: host.value().accounts[0]!.apiKeyEnv, value: false })).not.toBe('applied')
    expect(host.value().accounts[0]).toMatchObject({ name: 'Changed', enabled: true })
    expect(host.settings.mutate).toHaveBeenCalledTimes(2)
  })

  it('adds, renames, rotates and removes accounts without storing keys in settings', async () => {
    const host = accountHarness()
    expect(await host.manager.execute(addition())).toBe('applied')
    expect(await host.manager.execute(addition('b'.repeat(32), 'Backup'))).toBe('applied')
    const [a, b] = host.value().accounts!
    expect(await host.manager.execute(addition())).toBe('applied')
    expect(host.credentials.set).toHaveBeenCalledTimes(2)
    expect(await host.manager.execute({ kind: 'rename', ref: b!.apiKeyEnv, name: ' Personal ' })).toBe('applied')
    expect(host.value().accounts?.map(account => account.name)).toEqual(['Work', 'Personal'])
    expect(await host.manager.execute({ kind: 'replace-key', ref: a!.apiKeyEnv, key: ' rotated-key ' })).toBe('applied')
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
    expect(() => host.manager.selectSession('s', 'OPENCODE_API_KEY')).toThrow()
    expect(await host.manager.execute(addition())).toBe('applied')
    expect(host.value().accounts).toHaveLength(1)
    expect(host.value().apiKeyEnv).toBe(ACCOUNT_REF_PREFIX + 'A'.repeat(32))
    expect(host.secrets.get('OPENCODE_API_KEY')).toBe('external')
  })

  it('enforces twenty accounts before changing credentials and refuses unknown references', async () => {
    const accounts = Array.from({ length: MAX_ACCOUNTS }, (_, i) => ({ id: String(i), name: `Account ${i}`, apiKeyEnv: `ACCOUNT_${i}` }))
    const host = accountHarness({ accounts, apiKeyEnv: accounts[0]!.apiKeyEnv })
    expect(await host.manager.execute(addition())).toBe('rejected')
    expect(await host.manager.execute({ kind: 'remove', ref: 'MISSING_KEY' })).toBe('rejected')
    expect(host.credentials.set).not.toHaveBeenCalled()
    expect(host.settings.mutate).not.toHaveBeenCalled()
  })

  it.each([
    { kind: 'add', id: 'not-an-id', name: 'Work', key: 'key' },
    { kind: 'add', id: 'a'.repeat(32), name: '', key: 'key' },
    { kind: 'replace-key', ref: 'A', key: ' ' },
    { kind: 'remove', ref: 'bad reference' },
    { kind: 'set-account-enabled', ref: 'A', value: false, extra: 1 },
    { kind: 'set-account-enabled', ref: 'A', value: 'yes' },
    { kind: 'remove', ref: 'A', key: 'unexpected' },
    { kind: 'set-plan', ref: 'A', plan: 'go' },
    { kind: 'add', id: 'a'.repeat(32), name: 'Work', key: 'key', plan: 'go' },
  ])('rejects malformed commands before any side effect: %j', command => {
    expect(() => parseAccountCommand(command)).toThrow()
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

  it('restores an owned credential if the connection disconnects while removing it', async () => {
    const host = accountHarness()
    expect(await host.manager.execute(addition())).toBe('applied')
    const ref = host.value().apiKeyEnv
    const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
    host.credentials.unset.mockImplementationOnce(async id => {
      started.resolve(); await release.promise; host.secrets.delete(id)
    })
    const removing = host.manager.execute({ kind: 'remove', ref })
    await started.promise
    host.disconnect()
    host.manager.connect(host.settings, host.credentials)
    release.resolve()
    expect(await removing).toBe('unknown')
    expect(host.value().accounts?.map(account => account.apiKeyEnv)).toEqual([ref])
    expect(host.secrets.get(ref)).toBe('synthetic-key-a')
  })

  it('restores an owned credential if settings.mutate fails after disconnecting during removal', async () => {
    const host = accountHarness()
    expect(await host.manager.execute(addition())).toBe('applied')
    const ref = host.value().apiKeyEnv
    const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
    host.settings.mutate.mockImplementationOnce(async () => {
      started.resolve(); await release.promise; throw new Error('SETTINGS_CONFLICT')
    })
    const removing = host.manager.execute({ kind: 'remove', ref })
    await started.promise
    host.disconnect()
    release.resolve()
    expect(await removing).toBe('unknown')
    expect(host.value().accounts?.map(account => account.apiKeyEnv)).toEqual([ref])
    expect(host.secrets.get(ref)).toBe('synthetic-key-a')
  })

  it('does not overwrite a newer key when rolling back a removal interrupted by disconnect', async () => {
    const host = accountHarness()
    expect(await host.manager.execute(addition())).toBe('applied')
    const ref = host.value().apiKeyEnv
    const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
    host.credentials.unset.mockImplementationOnce(async id => {
      started.resolve(); await release.promise; host.secrets.delete(id); host.secrets.set(id, 'replacement-key')
    })
    const removing = host.manager.execute({ kind: 'remove', ref })
    await started.promise
    host.disconnect()
    host.manager.connect(host.settings, host.credentials)
    release.resolve()
    expect(await removing).toBe('unknown')
    expect(host.secrets.get(ref)).toBe('replacement-key')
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
    const host = accountHarness({ accounts: [primary, backup], apiKeyEnv: primary.apiKeyEnv })
    const sessionId = 'session-a'
    const notice = { fromRef: primary.apiKeyEnv, toRef: backup.apiKeyEnv, reason: 'quota' as const, at: Date.now() }
    const outcome = { seq: 2, generation: host.manager.capture(), config: host.value(), ref: backup.apiKeyEnv, notice, sessionId, sessionRevision: host.manager.bindPoolSession(sessionId).revision }
    host.manager.settle(outcome)
    expect(host.manager.sessionAccount(sessionId)).toMatchObject({ ref: backup.apiKeyEnv, notice })
    expect(host.manager.sessionAccount('another-session').ref).toBe(primary.apiKeyEnv)
    const pendingRevision = host.manager.bindPoolSession(sessionId).revision
    host.manager.selectSession(sessionId, primary.apiKeyEnv)
    host.manager.settle({ ...outcome, seq: 3, sessionRevision: pendingRevision })
    expect(host.manager.sessionAccount(sessionId).ref).toBe(primary.apiKeyEnv)
    expect(host.value().apiKeyEnv).toBe(primary.apiKeyEnv)
    expect(host.value().accounts).toEqual([primary, backup])
    expect(host.settings.mutate).not.toHaveBeenCalled()
  })

  it('rescans a fully cooling pool at dispatch and binds after the cooldown expires', () => {
    const first = { ...primary, enabled: false }
    const second = backup
    const host = accountHarness({ accounts: [first, second], apiKeyEnv: first.apiKeyEnv })
    const publish = (ref: string, key: string) => host.health.publish(ref, host.health.version(ref), { key })
    publish(first.apiKeyEnv, 'first-fixture-key')
    publish(second.apiKeyEnv, 'second-fixture-key')
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    try {
      const gateway = accountGateway(host.value())
      host.health.remember(second.apiKeyEnv, host.health.version(second.apiKeyEnv), gateway, 5_000, 'rate-limit')
      expect(host.manager.readPool().coolingRefs).toEqual([second.apiKeyEnv])
      expect(host.manager.readPool().eligibleRefs).toEqual([second.apiKeyEnv])
      clock.mockReturnValue(now + 5_001)
      expect(host.manager.readPool().coolingRefs).toEqual([])
      expect(host.manager.bindPoolSession('cooling-child').ref).toBe(second.apiKeyEnv)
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

  it.each([
    'Bearer sk-go-12345',
    'bad key',
    'bad\nkey',
    'bad\tkey',
    'sk-\x00key',
    'sk-中文',
  ])('rejects illegal API key %j in add and replace-key before touching credentials or settings', badKey => {
    expect(() => parseAccountCommand({ kind: 'add', id: 'd'.repeat(32), name: 'Illegal', key: badKey })).toThrow()
    expect(() => parseAccountCommand({ kind: 'replace-key', ref: primary.apiKeyEnv, key: badKey })).toThrow()

    const host = accountHarness({ accounts: [primary], apiKeyEnv: primary.apiKeyEnv })
    host.secrets.set(primary.apiKeyEnv, 'valid-existing-key')
    host.health.publish(primary.apiKeyEnv, host.health.version(primary.apiKeyEnv), { key: 'valid-existing-key' })

    expect(() => host.manager.execute({ kind: 'replace-key', ref: primary.apiKeyEnv, key: badKey })).toThrow()
    expect(host.credentials.set).not.toHaveBeenCalled()
    expect(host.settings.mutate).not.toHaveBeenCalled()
    expect(host.secrets.get(primary.apiKeyEnv)).toBe('valid-existing-key')
    expect(host.health.credentialState(primary.apiKeyEnv)).toBe('configured')

    const id = 'd'.repeat(32)
    expect(() => host.manager.execute({ kind: 'add', id, name: 'Illegal', key: badKey })).toThrow()
    expect(host.credentials.set).not.toHaveBeenCalled()
    expect(host.settings.mutate).not.toHaveBeenCalled()
    expect(host.value().accounts).toEqual([primary])
  })

  it('accepts and trims legitimate API keys with leading or trailing whitespace', async () => {
    const host = accountHarness({ accounts: [primary], apiKeyEnv: primary.apiKeyEnv })
    expect(await host.manager.execute({ kind: 'replace-key', ref: primary.apiKeyEnv, key: '  sk-go-rotated-1  ' })).toBe('applied')
    expect(host.secrets.get(primary.apiKeyEnv)).toBe('sk-go-rotated-1')
    expect(host.health.credentialState(primary.apiKeyEnv)).toBe('configured')

    const id = 'e'.repeat(32)
    const ref = ACCOUNT_REF_PREFIX + id.toUpperCase()
    expect(await host.manager.execute({ kind: 'add', id, name: 'Trimmed', key: '\tsk-go-added-2\n' })).toBe('applied')
    expect(host.secrets.get(ref)).toBe('sk-go-added-2')
    expect(host.health.credentialState(ref)).toBe('configured')
  })

  it('keeps bindings through key rotation but fences a replacement reusing the same reference', () => {
    const host = accountHarness({ accounts: [primary, backup] })
    const { manager } = host
    const initial = manager.bindPoolSession('s')
    expect(initial.ref).toBe(primary.apiKeyEnv)
    host.health.forget(primary.apiKeyEnv)
    manager.credentialChanged()
    expect(manager.bindPoolSession('s')).toEqual(initial)
    host.externalEdit({ accounts: [{ ...primary, id: 'replacement' }, backup] })
    expect(manager.isSessionCurrent('s', initial.revision)).toBe(false)
    expect(manager.isSessionBound('s')).toBe(false)
    expect(manager.bindPoolSession('s').revision).toBeGreaterThan(initial.revision)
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
    const host = accountHarness({ accounts: [primary, backup], apiKeyEnv: primary.apiKeyEnv })
    const generation = host.manager.capture()
    const sessionRevision = host.manager.bindPoolSession('session-a').revision
    host.manager.selectSession('session-b', backup.apiKeyEnv)
    host.manager.removeSession('session-b')
    const notice = { fromRef: primary.apiKeyEnv, toRef: backup.apiKeyEnv, reason: 'quota' as const, at: Date.now() }

    host.manager.settle({ seq: 1, generation, config: host.value(), ref: backup.apiKeyEnv, notice,
      sessionId: 'session-a', sessionRevision })

    expect(host.manager.sessionAccount('session-a')).toMatchObject({ ref: backup.apiKeyEnv, notice })
    expect(host.manager.sessionAccount('session-b').ref).toBe(primary.apiKeyEnv)
  })

  it('ignores pending outcomes from a removed session even if its ID is reused', () => {
    const host = accountHarness({ accounts: [primary, backup], apiKeyEnv: primary.apiKeyEnv })
    const generation = host.manager.capture()
    const sessionId = 'session-a'
    const sessionRevision = host.manager.bindPoolSession(sessionId).revision
    const notice = { fromRef: primary.apiKeyEnv, toRef: backup.apiKeyEnv, reason: 'quota' as const, at: Date.now() }
    const outcome = { seq: 1, generation, config: host.value(), ref: backup.apiKeyEnv, notice, sessionId, sessionRevision }

    host.manager.removeSession(sessionId)
    host.manager.settle(outcome)
    expect(host.manager.sessionAccount(sessionId).ref).toBe(primary.apiKeyEnv)

    const freshRevision = host.manager.bindPoolSession(sessionId).revision
    host.manager.settle(outcome)
    expect(host.manager.sessionAccount(sessionId).ref).toBe(primary.apiKeyEnv)
    host.manager.settle({ ...outcome, seq: 2, sessionRevision: freshRevision })
    expect(host.manager.sessionAccount(sessionId)).toMatchObject({ ref: backup.apiKeyEnv, notice })
  })

  it('tries the manually selected second account, then scans the configured order', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody(['deepseek-v4.1-flash']) })
    const third = { id: 'third', name: 'Third', apiKeyEnv: 'THIRD_KEY' }
    const host = accountHarness({ baseURL: gateway.url, accounts: [primary, backup, third], apiKeyEnv: primary.apiKeyEnv })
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
    const host = accountHarness({ accounts: [primary, backup], apiKeyEnv: primary.apiKeyEnv })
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
    const host = accountHarness({ baseURL: gateway.url, accounts: [primary, backup], apiKeyEnv: primary.apiKeyEnv })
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
    const config = configOf(gateway.url, { accounts: [primary, backup], apiKeyEnv: primary.apiKeyEnv })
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

  it('keeps rotated credentials isolated during slow probes and prefers configured over unknown duplicates', () => {
    const pair = [
      { id: 'a', name: 'Primary', apiKeyEnv: 'ACCOUNT_A' },
      { id: 'b', name: 'Backup', apiKeyEnv: 'ACCOUNT_B' },
    ]
    const health = new GoAccountHealth()
    const config = configOf('https://test.example/v1', { accounts: pair, apiKeyEnv: 'ACCOUNT_A' })
    const gateway = accountGateway(config)
    health.reconcile(config)
    const va0 = health.version('ACCOUNT_A')
    const vb0 = health.version('ACCOUNT_B')
    health.publish('ACCOUNT_A', va0, { key: 'shared-k1' })
    health.publish('ACCOUNT_B', vb0, { key: 'shared-k1' })
    expect(health.canRoute(config, 'ACCOUNT_B')).toBe(false)

    // Account A rotates from shared-k1 to fresh-k2, probe is slow, attempt hits 429 on fresh-k2.
    health.invalidate('ACCOUNT_A')
    const va1 = health.version('ACCOUNT_A')
    const fp2 = credentialFingerprint('fresh-k2')
    health.noteAttemptKey('ACCOUNT_A', va1, fp2)
    health.remember('ACCOUNT_A', va1, gateway, 30_000, 'rate-limit', fp2)
    expect(health.canRoute(config, 'ACCOUNT_B')).toBe(true)
    expect(health.cooldown('ACCOUNT_A', gateway)?.reason).toBe('rate-limit')
    expect(health.cooldown('ACCOUNT_B', gateway)).toBeUndefined()

    // Once probe publishes fresh-k2, A keeps its cooldown and B remains clean.
    health.publish('ACCOUNT_A', va1, { key: 'fresh-k2' })
    expect(health.cooldown('ACCOUNT_A', gateway)?.reason).toBe('rate-limit')
    expect(health.cooldown('ACCOUNT_B', gateway)).toBeUndefined()

    // An unknown account with attemptedKey=K1 must not shadow a configured account with K1.
    const dup = new GoAccountHealth()
    dup.reconcile(config)
    dup.noteAttemptKey('ACCOUNT_A', dup.version('ACCOUNT_A'), credentialFingerprint('shared-k1'))
    dup.publish('ACCOUNT_B', dup.version('ACCOUNT_B'), { key: 'shared-k1' })
    expect(dup.pool(config)).toMatchObject({
      eligibleRefs: ['ACCOUNT_B'],
      configuredCount: 1,
      ready: true,
      accounts: [
        { ref: 'ACCOUNT_A', state: 'unknown', duplicateOf: 'ACCOUNT_B' },
        { ref: 'ACCOUNT_B', state: 'configured' },
      ],
    })
    expect(dup.canRoute(config, 'ACCOUNT_B')).toBe(true)
    expect(dup.canRoute(config, 'ACCOUNT_A')).toBe(false)
  })

  it('preserves a non-first top-level apiKeyEnv when removing another account from the pool', async () => {
    const three = [
      { id: 'a', name: 'A', apiKeyEnv: 'KEY_A', enabled: true },
      { id: 'b', name: 'B', apiKeyEnv: 'KEY_B', enabled: true },
      { id: 'c', name: 'C', apiKeyEnv: 'KEY_C', enabled: true },
    ]
    const host = accountHarness({ accounts: three, apiKeyEnv: 'KEY_B' })
    expect(await host.manager.execute({ kind: 'remove', ref: 'KEY_C' })).toBe('applied')
    expect(host.value().apiKeyEnv).toBe('KEY_B')
    expect(host.value().accounts.map(a => a.apiKeyEnv)).toEqual(['KEY_A', 'KEY_B'])
  })

  it.each(['unavailable', 'duplicate'] as const)('evicts an in-memory session binding and its load when the bound account becomes %s', async reason => {
    const gateway = await mockGateway({ status: 200, body: listingBody(['deepseek-v4.1-flash']) })
    const host = accountHarness(configOf(gateway.url, { accounts: [primary, backup], apiKeyEnv: primary.apiKeyEnv }))
    const adapter = new OpencodeGoAdapter({
      config: host.value, accountRouter: createGoAccountRouter(host.manager), resolveApiKey: async cfg => cfg.apiKeyEnv,
    })
    try {
      host.health.publish(primary.apiKeyEnv, host.health.version(primary.apiKeyEnv), { key: 'k1' })
      host.health.publish(backup.apiKeyEnv, host.health.version(backup.apiKeyEnv), { key: 'k2' })
      const watched = vi.fn()
      const releaseWatch = host.manager.watchSession('s1', watched)
      host.manager.selectSession('s1', backup.apiKeyEnv)
      const initial = host.manager.bindPoolSession('s1')
      expect(initial.ref).toBe(backup.apiKeyEnv)
      const releaseLoad = host.health.load.reserve(backup.apiKeyEnv, 's1')
      releaseLoad()
      expect(host.manager.readPool().loads.map(row => row.sessions)).toEqual([0, 1])

      host.health.publish(
        backup.apiKeyEnv,
        host.health.version(backup.apiKeyEnv),
        reason === 'unavailable' ? 'unavailable' : { key: 'k1' },
      )

      expect(host.manager.isSessionBound('s1')).toBe(false)
      expect(host.manager.isSessionCurrent('s1', initial.revision)).toBe(false)
      expect(host.manager.auxiliarySession('s1')).toEqual({ revision: 0 })
      expect(host.manager.sessionAccount('s1')).toEqual({ ref: primary.apiKeyEnv, revision: 0 })
      expect(host.manager.readPool().loads.map(row => row.sessions)).toEqual([0, 0])
      expect(watched.mock.lastCall?.[0]).toEqual({ ref: primary.apiKeyEnv })

      const rebound = host.manager.bindPoolSession('s1')
      expect(rebound.ref).toBe(primary.apiKeyEnv)
      expect(rebound.revision).toBeGreaterThan(initial.revision)

      gateway.pushCompletions({ events: textEvents })
      await drain(adapter.stream(requestOf({ sessionId: 's1' as GenerateOptions['sessionId'] })))
      expect(gateway.headers.filter(h => h.authorization).map(h => h.authorization)).toEqual([`Bearer ${primary.apiKeyEnv}`])
      expect(host.manager.sessionAccount('s1')).toEqual({ ref: primary.apiKeyEnv, revision: rebound.revision })
      releaseWatch()
    } finally { await adapter.dispose() }
  })

  it('falls back to a routable preview ref in sessionAccount when previewRefOf is unroutable', () => {
    const host = accountHarness({ accounts: [primary, backup], apiKeyEnv: primary.apiKeyEnv })
    host.health.publish(primary.apiKeyEnv, host.health.version(primary.apiKeyEnv), { key: 'k1' })
    host.health.publish(backup.apiKeyEnv, host.health.version(backup.apiKeyEnv), { key: 'k2' })
    const initial = host.manager.bindPoolSession('s1')
    expect(initial.ref).toBe(primary.apiKeyEnv)
    host.health.publish(primary.apiKeyEnv, host.health.version(primary.apiKeyEnv), 'unavailable')
    expect(host.manager.sessionAccount('s1')).toEqual({ ref: backup.apiKeyEnv, revision: 0 })
    expect(host.manager.sessionAccount('unbound')).toEqual({ ref: backup.apiKeyEnv, revision: 0 })
  })

  it('clears the previous account recent session load when selectSession switches accounts', () => {
    const host = accountHarness({ accounts: [primary, backup], apiKeyEnv: primary.apiKeyEnv })
    const bound = host.manager.bindPoolSession('s1')
    expect(bound.ref).toBe(primary.apiKeyEnv)
    const release = host.health.load.reserve(primary.apiKeyEnv, 's1')
    release()
    expect(host.manager.readPool().loads.map(row => row.sessions)).toEqual([1, 0])

    host.manager.selectSession('s1', backup.apiKeyEnv)
    expect(host.manager.readPool().loads.map(row => row.sessions)).toEqual([0, 0])
  })

  it('notifies unbound watchSession subscribers when only apiKeyEnv changes without settingsChanged while preserving bound sessions', () => {
    let config = PlainConfig({ accounts: [primary, backup], apiKeyEnv: primary.apiKeyEnv })
    const manager = new GoAccountManager(() => config, { warn: vi.fn() })
    const unbound = vi.fn()
    const bound = vi.fn()
    const stopUnbound = manager.watchSession('unbound', unbound)
    const stopBound = manager.watchSession('bound', bound)
    try {
      const initial = manager.bindPoolSession('bound')
      expect(initial.ref).toBe(primary.apiKeyEnv)
      expect(manager.sessionAccount('unbound')).toEqual({ ref: primary.apiKeyEnv, revision: 0 })

      // Simulate external hot-reload changing only config.apiKeyEnv without calling settingsChanged().
      config = { ...config, apiKeyEnv: backup.apiKeyEnv }
      manager.capture()

      expect(unbound).toHaveBeenCalledExactlyOnceWith({ ref: backup.apiKeyEnv })
      expect(manager.sessionAccount('unbound')).toEqual({ ref: backup.apiKeyEnv, revision: 0 })
      expect(manager.isSessionBound('bound')).toBe(true)
      expect(manager.isSessionCurrent('bound', initial.revision)).toBe(true)
      expect(manager.sessionAccount('bound')).toEqual({ ref: primary.apiKeyEnv, revision: initial.revision })
    } finally {
      stopUnbound()
      stopBound()
    }
  })
})
