import { setImmediate as flush } from 'node:timers/promises'
import { describe, expect, it, vi } from 'vitest'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import { apply, Config, PROVIDER_ID } from '../../src/index.ts'
import type { LiveConfig, OpencodeGoConfig } from '../../src/host/config.ts'
import { resolveGoApiKey } from '../../src/host/route-sync.ts'
import { configOf, context, invokeRemote, mountRemotes } from '../support/host.ts'

const accounts = ['PRIMARY', 'BACKUP'].map(id => ({ id, name: id, apiKeyEnv: 'TEST_' + id }))
type Credential = { value: string; source: string }

async function host(resolve: (ref: string) => Promise<Credential | undefined>, count = 1) {
  const ctx = context()
  await ctx.plugin(LlmRuntime)
  await mountRemotes(ctx, false)
  const release = ctx.provide('credentials', { describe: async () => ({ configured: true }), resolve } as never)
  const plugin = await ctx.plugin({
    inject: ['llm'],
    apply: child => apply(child, configOf('https://gateway.invalid/v1', { accounts: accounts.slice(0, count) })),
  })
  const pool = () => invokeRemote(ctx, { namespace: 'opencodeGoAccounts', method: 'readPool', args: {} })
  const active = () => ctx.llm.listProviders().some(row => row.id === PROVIDER_ID)
  return { ctx, plugin, pool, active, release }
}

describe('credential probes and route lifetime', () => {
  it('normalizes credentials and rejects malformed keys without exposing their contents', async () => {
    const ctx = context()
    const config = configOf('https://gateway.invalid/v1')
    let value = '  fixture-secret\n'
    ctx.provide('credentials', { resolve: async () => ({ value, source: 'test' }) } as never)
    await expect(resolveGoApiKey(ctx, config)).resolves.toBe('fixture-secret')
    for (value of ['fixture-secret key', 'fixture-secret\tkey', 'fixture-secret密钥', '   ']) {
      await expect(resolveGoApiKey(ctx, config)).rejects.toMatchObject({
        code: 'INVALID_CREDENTIAL', message: expect.not.stringContaining('fixture-secret'),
      })
    }
  })

  it('activates a usable backup while the primary is pending and retains it through a failed check', async () => {
    const primary = Promise.withResolvers<Credential>()
    const { active, pool } = await host(async ref => ref === 'TEST_PRIMARY'
      ? primary.promise : { value: 'backup-key', source: 'test' }, 2)
    await expect.poll(active).toBe(true)
    expect(await pool()).toMatchObject({ accounts: [{ state: 'unknown' }, { state: 'configured' }] })
    primary.reject(new Error('temporary failure'))
    await flush()
    expect(active()).toBe(true)
  })

  it('updates an open accounts-only panel after a delayed credential check without a quota request', async () => {
    const pending = Promise.withResolvers<Credential>()
    const resolve = vi.fn(async () => pending.promise)
    const { ctx, active } = await host(resolve)
    const panels = new Map()
    ctx.provide('dshGo', { panel: (id, panel) => panels.set(id, panel), strip: vi.fn() })
    await vi.waitFor(() => expect(panels.has('go-accounts')).toBe(true))
    const emit = vi.fn()
    const close = panels.get('go-accounts').data({}, emit, { locale: 'en-US' })
    expect(emit.mock.lastCall?.[0].focusedAccount.state).toBe('unknown')
    pending.resolve({ value: 'fixture', source: 'test' })
    await expect.poll(active).toBe(true)
    expect(emit.mock.lastCall?.[0].focusedAccount.state).toBe('configured')
    expect(resolve).toHaveBeenCalledOnce()
    close()
  })

  it('cannot register a route after the plugin has been disposed', async () => {
    const pending = Promise.withResolvers<Credential>()
    const resolve = vi.fn(async () => pending.promise)
    const { plugin, active } = await host(resolve)
    await expect.poll(() => resolve.mock.calls.length).toBeGreaterThan(0)
    await plugin.dispose()
    pending.resolve({ value: 'late-key', source: 'test' })
    await flush()
    expect(active()).toBe(false)
  })

  it('discards late completions from a replaced credentials provider', async () => {
    const pending = Promise.withResolvers<Credential>()
    const resolve = vi.fn(async () => pending.promise)
    const { ctx, active, pool } = await host(resolve)
    await expect.poll(() => resolve.mock.calls.length).toBeGreaterThan(0)
    ctx.set('credentials', { describe: async () => ({ configured: false }) } as never)
    ctx.emit('loader/volatile-update', [['appearanceTheme']])
    await expect.poll(pool).toMatchObject({ accounts: [{ state: 'unavailable' }] })
    pending.resolve({ value: 'previous-key', source: 'test' })
    await flush()
    expect(active()).toBe(false)
    expect(await pool()).toMatchObject({ accounts: [{ state: 'unavailable' }] })
  })

  it('checks a credential once at mount and again for each newly registered provider', async () => {
    const resolve = vi.fn(async () => ({ value: 'available-key', source: 'test' }))
    const { ctx, active, release } = await host(resolve)
    await expect.poll(active).toBe(true)
    expect(resolve).toHaveBeenCalledOnce()
    await release()
    expect(active()).toBe(false)
    ctx.provide('credentials', { describe: async () => ({ configured: true }), resolve } as never)
    await expect.poll(active).toBe(true)
    expect(resolve).toHaveBeenCalledTimes(2)
  })

  it('forgets a removed provider even when no settings change arrives', async () => {
    const pending = Promise.withResolvers<Credential>()
    const resolve = vi.fn(async () => pending.promise)
    const { release, active, pool } = await host(resolve)
    await expect.poll(() => resolve.mock.calls.length).toBeGreaterThan(0)
    await release()
    await flush()
    pending.resolve({ value: 'removed-key', source: 'test' })
    await flush()
    expect(active()).toBe(false)
    expect(await pool()).toMatchObject({ accounts: [{ state: 'unavailable' }] })
  })

  it('prevents superseded checks on the same ref from overwriting a newer confirmed result', async () => {
    const pending = Promise.withResolvers<Credential>()
    let missing = false
    const resolve = vi.fn(async () => missing ? undefined : pending.promise)
    const { ctx, active, pool } = await host(resolve)
    await expect.poll(() => resolve.mock.calls.length).toBeGreaterThan(0)
    missing = true
    ctx.emit('loader/volatile-update', [['appearanceTheme']])
    await expect.poll(pool).toMatchObject({ accounts: [{ state: 'unavailable' }] })
    pending.resolve({ value: 'stale-key', source: 'test' })
    await flush()
    expect(await pool()).toMatchObject({ accounts: [{ state: 'unavailable' }] })
    ctx.emit('loader/volatile-update', [['appearanceTheme']])
    await flush()
    expect(active()).toBe(false)
  })

  it.each(['unavailable', 'duplicate'] as const)('evicts session bindings and updates followSession when a probe discovers %s', async kind => {
    const backupProbe = Promise.withResolvers<Credential | undefined>()
    let delayed = true
    const secrets = new Map([['TEST_PRIMARY', 'key-primary'], ['TEST_BACKUP', 'key-backup']])
    const { ctx, pool } = await host(async ref => {
      if (delayed && ref === 'TEST_BACKUP') return backupProbe.promise
      return secrets.has(ref) ? { value: secrets.get(ref)!, source: 'test' } : undefined
    }, 2)
    await expect.poll(pool).toMatchObject({ accounts: [{ state: 'configured' }, { state: 'unknown' }], ready: true })

    await invokeRemote(ctx, { namespace: 'opencodeGoAccounts', method: 'selectSession', args: { sessionId: 's1', ref: 'TEST_BACKUP' } })
    const peer = {
      id: 'stream-owner' as never, ctx, principal: { kind: 'owner' as const },
      signal: new AbortController().signal, interactions: 'none' as const, dispose: () => ctx.fiber.dispose(),
    }
    const controller = new AbortController()
    const stream = (await ctx.typertGateway.stream({
      namespace: 'opencodeGoAccounts', method: 'followSession', args: { sessionId: 's1' }, peer, signal: controller.signal,
    }))[Symbol.asyncIterator]()
    expect((await stream.next()).value).toEqual({ ref: 'TEST_BACKUP' })

    delayed = false
    backupProbe.resolve(kind === 'unavailable' ? undefined : { value: 'key-primary', source: 'test' })

    expect((await stream.next()).value).toEqual({ ref: 'TEST_PRIMARY' })
    await expect(invokeRemote(ctx, { namespace: 'opencodeGoAccounts', method: 'readSession', args: { sessionId: 's1' } }))
      .resolves.toEqual({ ref: 'TEST_PRIMARY' })

    // Also verify credentials/reference-updated triggers eviction after probe confirms unavailability/duplication.
    secrets.set('TEST_BACKUP', 'key-backup')
    ctx.emit('credentials/reference-updated', 'TEST_BACKUP')
    await expect.poll(pool).toMatchObject({ configuredCount: 2, ready: true })
    await invokeRemote(ctx, { namespace: 'opencodeGoAccounts', method: 'selectSession', args: { sessionId: 's1', ref: 'TEST_BACKUP' } })
    expect((await stream.next()).value).toEqual({ ref: 'TEST_BACKUP' })

    if (kind === 'unavailable') secrets.delete('TEST_BACKUP')
    else secrets.set('TEST_BACKUP', 'key-primary')
    ctx.emit('credentials/reference-updated', 'TEST_BACKUP')
    // Wait past any frame emitted by the pre-probe invalidation to ensure the post-probe eviction frame arrives.
    await expect.poll(() => invokeRemote(ctx, { namespace: 'opencodeGoAccounts', method: 'readSession', args: { sessionId: 's1' } }))
      .toEqual({ ref: 'TEST_PRIMARY' })
    const frames: unknown[] = []
    while (frames.at(-1) === undefined || (frames.at(-1) as { ref: string }).ref !== 'TEST_PRIMARY') {
      frames.push((await stream.next()).value)
    }
    expect(frames.at(-1)).toEqual({ ref: 'TEST_PRIMARY' })
    controller.abort()
    await stream.next().catch(() => {})
  })

  it('does not reset followSession notices when an unrelated account transitions from unknown to configured', async () => {
    const backup = Promise.withResolvers<Credential>()
    const { ctx } = await host(async ref => ref === 'TEST_PRIMARY' ? { value: 'key-primary', source: 'test' } : backup.promise, 2)
    const peer = {
      id: 'stream-owner' as never, ctx, principal: { kind: 'owner' as const },
      signal: new AbortController().signal, interactions: 'none' as const, dispose: () => ctx.fiber.dispose(),
    }
    const controller = new AbortController()
    const stream = (await ctx.typertGateway.stream({
      namespace: 'opencodeGoAccounts', method: 'followSession', args: { sessionId: 's1' }, peer, signal: controller.signal,
    }))[Symbol.asyncIterator]()
    expect((await stream.next()).value).toEqual({ ref: 'TEST_PRIMARY' })

    backup.resolve({ value: 'key-backup', source: 'test' })
    await flush()
    const raced = await Promise.race([
      stream.next().then(res => res.value),
      flush().then(() => 'idle'),
    ])
    expect(raced).toBe('idle')
    controller.abort()
    await stream.next().catch(() => {})
  })

  it('forgets a disabled account credential state and refreshes panels when its credential is updated or deleted', async () => {
    const ctx = context()
    await ctx.plugin(LlmRuntime)
    await mountRemotes(ctx, false)
    const secrets = new Map([['TEST_PRIMARY', 'shared-key'], ['TEST_BACKUP', 'backup-key']])
    const resolve = vi.fn(async (ref: string) => secrets.has(ref) ? { value: secrets.get(ref)!, source: 'test' } : undefined)
    const describe = vi.fn(async (ref: string) => ({ configured: secrets.has(ref), writable: true }))
    ctx.provide('credentials', { describe, resolve } as never)
    const config = configOf('https://gateway.invalid/v1', { accounts })
    const live = Object.fromEntries(Object.keys(Config()).map(key =>
      [key, { get: () => config[key as keyof OpencodeGoConfig] }])) as LiveConfig
    await ctx.plugin({ inject: ['llm'], apply: child => apply(child, live) })

    const panels = new Map()
    ctx.provide('dshGo', { panel: (id, panel) => panels.set(id, panel), strip: vi.fn() })
    await vi.waitFor(() => expect(panels.has('go-accounts')).toBe(true))
    const emit = vi.fn()
    const scope = {}
    const close = panels.get('go-accounts').data(scope, emit, { locale: 'en-US' })

    const pool = () => invokeRemote(ctx, { namespace: 'opencodeGoAccounts', method: 'readPool', args: {} })
    try {
      await expect.poll(pool).toMatchObject({
        accounts: [{ ref: 'TEST_PRIMARY', state: 'configured' }, { ref: 'TEST_BACKUP', state: 'configured' }],
        configuredCount: 2,
        eligibleRefs: ['TEST_PRIMARY', 'TEST_BACKUP'],
        ready: true,
      })

      await panels.get('go-accounts').actions['focus-account'](scope, { value: { id: 'BACKUP' }, locale: 'en-US' })
      expect(emit.mock.lastCall?.[0].focusedAccount.state).toBe('configured')

      // Disable BACKUP, then delete its credential and emit credentials/reference-updated.
      config.accounts = [accounts[0]!, { ...accounts[1]!, enabled: false }]
      ctx.emit('loader/volatile-update', [['accounts']])
      await expect.poll(pool).toMatchObject({
        configuredCount: 1,
        eligibleRefs: ['TEST_PRIMARY'],
      })

      resolve.mockClear()
      describe.mockClear()
      secrets.delete('TEST_BACKUP')
      ctx.emit('credentials/reference-updated', 'TEST_BACKUP')
      await flush()

      expect(resolve).not.toHaveBeenCalled()
      expect(describe).not.toHaveBeenCalled()
      expect(await pool()).toEqual(expect.objectContaining({
        accounts: [{ ref: 'TEST_PRIMARY', state: 'configured' }, { ref: 'TEST_BACKUP', state: 'unknown' }],
        configuredCount: 1,
        eligibleRefs: ['TEST_PRIMARY'],
        ready: true,
      }))
      expect(emit.mock.lastCall?.[0].focusedAccount.state).toBe('unknown')

      // Re-enabling the account probes it and discovers the deleted credential is unavailable.
      config.accounts = accounts
      ctx.emit('loader/volatile-update', [['accounts']])
      await expect.poll(pool).toMatchObject({
        accounts: [{ ref: 'TEST_PRIMARY', state: 'configured' }, { ref: 'TEST_BACKUP', state: 'unavailable' }],
        configuredCount: 1,
        eligibleRefs: ['TEST_PRIMARY'],
        ready: true,
      })
    } finally {
      close()
    }
  })
})
