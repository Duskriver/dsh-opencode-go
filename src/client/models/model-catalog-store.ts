import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { GoModel, GoModelCatalog, OpencodeGoSettings } from '../../shared/contracts.ts'

export const DEFAULT_CACHE_TTL_MS = 5 * 60_000
const FAILURE_COOLDOWN_MS = 15_000

export function endpointKeyOf(value: OpencodeGoSettings | undefined): string {
  return JSON.stringify([value?.baseURL ?? '', value?.proxyURL ?? ''])
}

export interface SharedModelCatalog {
  readonly store: SnapshotStore<readonly GoModel[] | null>
  refresh(endpointKey: string): Promise<GoModelCatalog>
  ensureLoaded(endpointKey: string, ttlMs?: number): Promise<readonly GoModel[] | null>
  syncEndpoint(endpointKey: string): void
}

export function createSharedModelCatalog(readModels: () => Promise<GoModelCatalog>): SharedModelCatalog {
  const store = createSnapshotStore<readonly GoModel[] | null>(null)
  let currentEndpoint = ''
  let fetchedAt = 0
  let failedAt = 0
  let inflight: Promise<GoModelCatalog> | undefined

  const syncEndpoint = (endpointKey: string): void => {
    if (endpointKey === currentEndpoint) return
    currentEndpoint = endpointKey
    fetchedAt = 0
    failedAt = 0
    inflight = undefined
    if (store.getSnapshot() !== null) store.set(null)
  }

  const refresh = (endpointKey: string): Promise<GoModelCatalog> => {
    syncEndpoint(endpointKey)
    if (inflight) return inflight
    // Request identity also guards an A → B → A endpoint change.
    const request = readModels().then(catalog => {
      if (inflight !== request) throw new DOMException('Endpoint changed', 'AbortError')
      fetchedAt = Date.now()
      failedAt = 0
      store.set(catalog.models)
      return catalog
    }, error => {
      if (inflight === request) failedAt = Date.now()
      throw error
    }).finally(() => {
      if (inflight === request) inflight = undefined
    })
    inflight = request
    return request
  }

  const ensureLoaded = (endpointKey: string, ttlMs = DEFAULT_CACHE_TTL_MS): Promise<readonly GoModel[] | null> => {
    syncEndpoint(endpointKey)
    const now = Date.now()
    const current = store.getSnapshot()
    if (current !== null && now - fetchedAt < ttlMs) return Promise.resolve(current)
    if (current === null && failedAt > 0 && now - failedAt < FAILURE_COOLDOWN_MS) return Promise.resolve(null)
    return refresh(endpointKey).then(catalog => catalog.models, () => store.getSnapshot())
  }

  return { store, refresh, ensureLoaded, syncEndpoint }
}
