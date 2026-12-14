import { expect, it, vi } from 'vitest'
import type { GoModelCatalog, GoUsage } from '../../src/shared/contracts.ts'
import { createSharedModelCatalog } from '../../src/client/models/model-catalog-store.ts'
import { createSharedUsageStore } from '../../src/client/usage/usage-store.ts'

const catalog = (id: string) => ({ stale: false, models: [{ id }] }) as GoModelCatalog
const usage = (source: string) => ({ source }) as GoUsage

it('never republishes a slow catalog across an A → B → A endpoint change', async () => {
  const slow = Promise.withResolvers<GoModelCatalog>()
  const read = vi.fn().mockReturnValueOnce(slow.promise).mockResolvedValue(catalog('current'))
  let endpoint = 'a'
  const shared = createSharedModelCatalog(read, () => endpoint)
  const first = shared.ensureLoaded()
  endpoint = 'b'
  shared.syncEndpoint()
  endpoint = 'a'
  await shared.ensureLoaded()
  slow.resolve(catalog('stale'))
  await first
  expect(shared.getSnapshot()).toMatchObject({ status: 'ready', entries: catalog('current').models })
})

it('keeps an account called __active__ distinct from the current account', async () => {
  const shared = createSharedUsageStore({ readActive: async () => usage('current'), readAccount: async () => usage('explicit') })
  await shared.readActive()
  expect(shared.getSnapshot('__active__').reading).toBeUndefined()
  await expect(shared.readAccount('__active__')).resolves.toEqual(usage('explicit'))
  await expect(shared.readActive()).resolves.toEqual(usage('current'))
})

it.each(['one', 'all', 'endpoint', 'forced'])('cannot repopulate usage after %s invalidation', async kind => {
  let endpoint = 'a'
  const slow = Promise.withResolvers<GoUsage>()
  const read = vi.fn().mockReturnValueOnce(slow.promise).mockResolvedValue(usage('current'))
  const shared = createSharedUsageStore({ readActive: read, readAccount: read, settings: () => ({ baseURL: endpoint }) })
  const previous = shared.readAccount('A').catch(() => {})
  if (kind === 'endpoint') {
    endpoint = 'b'
    shared.syncSettings()
    endpoint = 'a'
  } else if (kind !== 'forced') shared.invalidate(kind === 'one' ? 'A' : undefined)
  await shared.readAccount('A', kind === 'forced')
  slow.resolve(usage('stale'))
  await previous
  expect(shared.getSnapshot('A').reading?.usage).toEqual(usage('current'))
})

it('serves the pill and settings from one read-only model snapshot and coalesces refreshes', async () => {
  vi.useFakeTimers()
  const pending = Promise.withResolvers<GoModelCatalog>()
  const read = vi.fn().mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error('offline')).mockResolvedValue(catalog('next'))
  const shared = createSharedModelCatalog(read, () => 'a')
  expect('set' in shared).toBe(false)
  const snapshots: string[] = []
  const stop = shared.subscribe(() => snapshots.push(shared.getSnapshot().status))
  const pill = shared.ensureLoaded()
  expect(shared.refresh()).toBe(pill)
  expect(read).toHaveBeenCalledOnce()
  pending.resolve(catalog('first'))
  await pill
  expect(snapshots).toEqual(['loading', 'ready'])
  await shared.ensureLoaded()
  expect(read).toHaveBeenCalledOnce()
  const refresh = shared.refresh()
  expect(shared.getSnapshot()).toMatchObject({ status: 'ready', refreshing: true, entries: [{ id: 'first' }] })
  await refresh
  expect(shared.getSnapshot()).toMatchObject({ stale: true, refreshing: false, message: 'offline', entries: [{ id: 'first' }] })
  await shared.ensureLoaded()
  expect(read).toHaveBeenCalledTimes(2)
  vi.advanceTimersByTime(15_000)
  await shared.ensureLoaded()
  expect(shared.getSnapshot()).toMatchObject({ entries: [{ id: 'next' }] })
  stop()
  shared.dispose()
})

it.each(['error', 'success', 'dispose'])('ignores late catalog %s without a second read', async kind => {
  let endpoint = 'a'
  const slow = Promise.withResolvers<GoModelCatalog>()
  const shared = createSharedModelCatalog(() => slow.promise, () => endpoint)
  const previous = shared.refresh()
  const listener = vi.fn()
  shared.subscribe(listener)
  if (kind === 'dispose') shared.dispose()
  else endpoint = 'b'
  if (kind === 'error') slow.reject(new Error('offline'))
  else slow.resolve(catalog('retired'))
  await previous
  if (kind === 'dispose') expect(listener).not.toHaveBeenCalled()
  else expect(shared.getSnapshot()).toEqual({ status: 'idle' })
})

it('retires the correct keys for account changes, credential changes, and network changes', async () => {
  let config = {
    baseURL: 'a', apiKeyEnv: 'A', proxyURL: '',
    accounts: [{ id: '1', name: 'one', apiKeyEnv: 'A' }, { id: '2', name: 'two', apiKeyEnv: 'B' }],
  }
  const shared = createSharedUsageStore({
    settings: () => config, readActive: async () => usage(config.apiKeyEnv), readAccount: async ref => usage(ref),
  })
  const A = await shared.readAccount('A')
  const B = await shared.readAccount('B')
  await shared.readActive()
  const listener = vi.fn()
  const stop = shared.subscribe(listener)
  config = { ...config, accounts: [...config.accounts].reverse().map(account => ({ ...account, name: 'renamed' })) }
  shared.syncSettings()
  expect(listener).not.toHaveBeenCalled()
  config = { ...config, apiKeyEnv: 'B' }
  shared.syncSettings()
  expect(shared.getSnapshot().reading).toBeUndefined()
  expect(shared.getSnapshot('A').reading?.usage).toBe(A)
  expect(shared.getSnapshot('B').reading?.usage).toBe(B)
  config = { ...config, accounts: config.accounts.map(account => account.id === '1' ? { ...account, id: '3' } : account) }
  shared.syncSettings()
  expect(shared.getSnapshot('A').reading).toBeUndefined()
  expect(shared.getSnapshot('B').reading?.usage).toBe(B)
  await shared.readActive()
  await shared.readAccount('A')
  shared.invalidate('B')
  expect(shared.getSnapshot().reading).toBeUndefined()
  expect(shared.getSnapshot('B').reading).toBeUndefined()
  expect(shared.getSnapshot('A').reading?.usage).toEqual(A)
  config = { ...config, proxyURL: 'p' }
  shared.syncSettings()
  expect(shared.getSnapshot('A').reading).toBeUndefined()
  stop()
  listener.mockClear()
  await shared.readActive()
  expect(listener).not.toHaveBeenCalled()
})

it('publishes one pending request to multiple readers and ignores late failures across generations', async () => {
  const slow = Promise.withResolvers<GoUsage>()
  const read = vi.fn().mockReturnValueOnce(slow.promise).mockResolvedValue(usage('ok'))
  const store = createSharedUsageStore({ readActive: read, readAccount: read })
  const listener = vi.fn()
  store.subscribe(listener)
  const first = store.readAccount('A')
  expect(store.readAccount('A')).toBe(first)
  expect(store.getSnapshot('A')).toEqual({ refreshing: true })
  expect(read).toHaveBeenCalledOnce()
  store.invalidate('A')
  await expect(first).rejects.toMatchObject({ name: 'AbortError' })
  await store.readAccount('A')
  expect(listener).toHaveBeenCalledTimes(4)
  slow.reject(new Error('previous network failed'))
  await Promise.resolve()
  expect(store.getSnapshot('A')).toMatchObject({ reading: { usage: { source: 'ok' } }, refreshing: false })
  expect(store.getSnapshot('A').failure).toBeUndefined()
  expect(listener).toHaveBeenCalledTimes(4)
})

it('drops stalled quota reads, frees their timers and ignores the delayed response after disposal', async () => {
  vi.useFakeTimers()
  const pending = Promise.withResolvers<GoUsage>()
  const read = () => pending.promise
  const store = createSharedUsageStore({ readActive: read, readAccount: read })
  const listener = vi.fn()
  store.subscribe(listener)
  const request = store.readActive()
  store.dispose()
  await expect(request).rejects.toMatchObject({ name: 'AbortError' })
  pending.resolve(usage('retired'))
  expect(vi.getTimerCount()).toBe(0)
  expect(store.getSnapshot().reading).toBeUndefined()
  expect(listener).toHaveBeenCalledOnce()
})
