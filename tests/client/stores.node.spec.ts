import { expect, it, vi } from 'vitest'
import type { GoModelCatalog, GoUsage } from '../../src/shared/contracts.ts'
import { createSharedModelCatalog } from '../../src/client/models/model-catalog-store.ts'
import { createSharedUsageStore } from '../../src/client/usage/usage-store.ts'

const catalog = (id: string) => ({ stale: false, models: [{ id }] }) as GoModelCatalog
const usage = (source: string) => ({ source }) as GoUsage

it('never republishes a slow catalog across an A → B → A endpoint change', async () => {
  const slow = Promise.withResolvers<GoModelCatalog>()
  const read = vi.fn().mockReturnValueOnce(slow.promise).mockResolvedValue(catalog('current'))
  const shared = createSharedModelCatalog(read)
  const first = shared.ensureLoaded('a')
  shared.syncEndpoint('b')
  await shared.ensureLoaded('a')
  slow.resolve(catalog('stale'))
  await first
  expect(shared.store.getSnapshot()).toEqual(catalog('current').models)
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
