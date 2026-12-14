import { createSnapshotStore, type ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { GoModel, GoModelCatalog, OpencodeGoSettings } from '../../shared/contracts.ts'

export const DEFAULT_CACHE_TTL_MS = 5 * 60_000
const FAILURE_COOLDOWN_MS = 15_000

export function endpointKeyOf(value: OpencodeGoSettings | undefined): string {
  return JSON.stringify([value?.baseURL ?? '', value?.proxyURL ?? ''])
}

export type OpencodeGoModels =
  | { readonly status: 'idle' }
  | { readonly status: 'loading' }
  | {
    readonly status: 'ready'
    readonly count: number
    readonly preview: readonly string[]
    readonly entries: readonly GoModel[]
    readonly stale?: boolean
    readonly message?: string
    readonly refreshing?: boolean
    readonly updatedAt?: number
    readonly warning?: string
  }
  | { readonly status: 'failed'; readonly message?: string; readonly updatedAt?: number }

export interface SharedModelCatalog extends ObservableSnapshot<OpencodeGoModels> {
  refresh(): Promise<void>
  ensureLoaded(ttlMs?: number): Promise<void>
  syncEndpoint(): void
  dispose(): void
}

function project(catalog: GoModelCatalog): OpencodeGoModels {
  const { models, stale, error, updatedAt, warning } = catalog
  if (stale && !models.length) return { status: 'failed', ...(error ? { message: error } : {}), updatedAt }
  return {
    status: 'ready', count: models.length, preview: models.map(model => model.name ?? model.id),
    entries: models, stale, updatedAt, warning, ...(error ? { message: error } : {}),
  }
}

export function createSharedModelCatalog(
  readModels: () => Promise<GoModelCatalog>,
  endpointKey: () => string,
): SharedModelCatalog {
  const store = createSnapshotStore<OpencodeGoModels>({ status: 'idle' })
  let endpoint = endpointKey()
  let generation = 0
  let fetchedAt: number | undefined
  let failedAt: number | undefined
  let inflight: Promise<void> | undefined
  let disposed = false

  const syncEndpoint = (): void => {
    const next = endpointKey()
    if (next === endpoint || disposed) return
    endpoint = next
    generation++
    fetchedAt = failedAt = inflight = undefined
    store.set({ status: 'idle' })
  }

  const refresh = (): Promise<void> => {
    syncEndpoint()
    if (disposed) return Promise.resolve()
    if (inflight) return inflight
    const previous = store.getSnapshot()
    const key = endpoint
    const token = generation
    const current = () => {
      syncEndpoint()
      return !disposed && token === generation && key === endpoint
    }
    const request = readModels().then(catalog => {
      if (!current()) return
      const state = project(catalog)
      if (state.status === 'failed') failedAt = Date.now()
      else { fetchedAt = Date.now(); failedAt = undefined }
      store.set(state)
    }, error => {
      if (!current()) return
      failedAt = Date.now()
      const message = error instanceof Error ? error.message : String(error?.message ?? error)
      store.set(previous.status === 'ready'
        ? { ...previous, refreshing: false, stale: true, message, warning: undefined }
        : { status: 'failed', message })
    }).finally(() => {
      if (inflight === request) inflight = undefined
    })
    inflight = request
    store.set(previous.status === 'ready' ? { ...previous, refreshing: true } : { status: 'loading' })
    return request
  }

  const ensureLoaded = (ttlMs = DEFAULT_CACHE_TTL_MS): Promise<void> => {
    syncEndpoint()
    if (inflight) return inflight
    const now = Date.now()
    if (failedAt !== undefined && now - failedAt < FAILURE_COOLDOWN_MS) return Promise.resolve()
    if (failedAt === undefined && fetchedAt !== undefined && now - fetchedAt < ttlMs) return Promise.resolve()
    return refresh()
  }

  return {
    getSnapshot: store.getSnapshot, subscribe: store.subscribe, refresh, ensureLoaded, syncEndpoint,
    dispose: () => { disposed = true; inflight = undefined },
  }
}
