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
  expect(shared.peek('__active__')).toBeUndefined()
  await expect(shared.readAccount('__active__')).resolves.toEqual(usage('explicit'))
  await expect(shared.readActive()).resolves.toEqual(usage('current'))
})

it.each(['one', 'all', 'endpoint', 'forced'])('cannot repopulate usage after %s invalidation', async kind => {
  let endpoint = 'a'
  const slow = Promise.withResolvers<GoUsage>()
  const read = vi.fn().mockReturnValueOnce(slow.promise).mockResolvedValue(usage('current'))
  const shared = createSharedUsageStore({ readActive: read, readAccount: read, endpointKey: () => endpoint })
  const previous = shared.readAccount('A').catch(() => {})
  if (kind === 'endpoint') {
    endpoint = 'b'
    shared.peek('A')
    endpoint = 'a'
  } else if (kind !== 'forced') shared.invalidate(kind === 'one' ? 'A' : undefined)
  await shared.readAccount('A', kind === 'forced')
  slow.resolve(usage('stale'))
  await previous
  expect(shared.peek('A')?.usage).toEqual(usage('current'))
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
