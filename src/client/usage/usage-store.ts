import type { GoUsage } from '../../shared/contracts.ts'

export interface UsageReading {
  readonly usage: GoUsage
  readonly updatedAt: number
}

export interface SharedUsageStore {
  readActive(force?: boolean): Promise<GoUsage>
  readAccount(ref: string, force?: boolean): Promise<GoUsage>
  peek(ref: string): UsageReading | undefined
  invalidate(ref?: string): void
}

const DEFAULT_USAGE_TTL_MS = 10_000
const ACTIVE_KEY = Symbol('active')
type UsageKey = string | typeof ACTIVE_KEY

export function createSharedUsageStore(
  readers: {
    readActive: () => Promise<GoUsage>
    readAccount: (ref: string) => Promise<GoUsage>
    endpointKey?: () => string
  },
  ttlMs = DEFAULT_USAGE_TTL_MS,
): SharedUsageStore {
  const cache = new Map<UsageKey, UsageReading>()
  const inflight = new Map<UsageKey, Promise<GoUsage>>()
  let currentEndpoint = readers.endpointKey?.() ?? ''

  const syncEndpoint = (): void => {
    const next = readers.endpointKey?.() ?? ''
    if (next === currentEndpoint) return
    currentEndpoint = next
    cache.clear()
    inflight.clear()
  }

  const fetchKey = (key: UsageKey, loader: () => Promise<GoUsage>, force = false): Promise<GoUsage> => {
    syncEndpoint()
    const now = Date.now()
    if (!force) {
      const cached = cache.get(key)
      if (cached !== undefined && now - cached.updatedAt < ttlMs) {
        return Promise.resolve(cached.usage)
      }
      const pending = inflight.get(key)
      if (pending !== undefined) return pending
    }
    const request = loader().then(usage => {
      syncEndpoint()
      if (inflight.get(key) !== request) throw new DOMException('Usage invalidated', 'AbortError')
      cache.set(key, { usage, updatedAt: Date.now() })
      return usage
    }).finally(() => {
      if (inflight.get(key) === request) inflight.delete(key)
    })
    inflight.set(key, request)
    return request
  }

  return {
    readActive: (force = false) => fetchKey(ACTIVE_KEY, readers.readActive, force),
    readAccount: (ref: string, force = false) => fetchKey(ref, () => readers.readAccount(ref), force),
    peek: (ref: string) => { syncEndpoint(); return cache.get(ref) },
    invalidate: (ref?: string) => {
      if (ref === undefined) {
        cache.clear()
        inflight.clear()
        return
      }
      cache.delete(ref)
      cache.delete(ACTIVE_KEY)
      inflight.delete(ref)
      inflight.delete(ACTIVE_KEY)
    },
  }
}
