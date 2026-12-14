import { setImmediate as flush } from 'node:timers/promises'
import { describe, expect, it, vi } from 'vitest'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import { apply, PROVIDER_ID } from '../../src/index.ts'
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
  const pool = () => invokeRemote(ctx, { namespace: 'opencodeGoAccounts', method: 'readSubagentPool', args: {} })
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
})
