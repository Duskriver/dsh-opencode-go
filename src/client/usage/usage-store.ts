import { notifySubscribers } from '@deepseek-ai/dsh-client-store'
import { gatewayKind, previewRefOf, parseAccountSwitch, type GoAccountSwitch, type GoUsage, type OpencodeGoSettings } from '../../shared/contracts.ts'
import { endpointKeyOf } from '../models/model-catalog-store.ts'

export interface UsageFailure {
  goForbidden?: true
  message?: string
  retainPrevious: boolean
  source?: string
  lastSwitch?: GoAccountSwitch
}

function usageFailure(error: unknown): UsageFailure {
  if (error && typeof error === 'object' && 'code' in error && error.code === 'opencode-go/usage-unavailable') {
    const details = 'details' in error && error.details && typeof error.details === 'object'
      ? error.details as Record<string, unknown> : {}
    let lastSwitch: GoAccountSwitch | undefined
    try { if (details.lastSwitch) lastSwitch = parseAccountSwitch(details.lastSwitch) } catch {}
    const message = 'message' in error && typeof error.message === 'string' ? error.message : undefined
    return {
      ...(message ? { message: message.length > 512 ? message.slice(0, 512) + '…' : message } : {}),
      ...(details.goForbidden === true ? { goForbidden: true } : {}),
      retainPrevious: details.retryable === true && details.retainPrevious === true,
      ...(typeof details.source === 'string' ? { source: details.source } : {}),
      ...(lastSwitch ? { lastSwitch } : {}),
    }
  }
  return { retainPrevious: false }
}

export interface UsageReading {
  readonly usage: GoUsage
  readonly updatedAt: number
}

export interface UsageSnapshot {
  readonly balanceOnly?: true
  readonly reading?: UsageReading
  readonly failure?: UsageFailure
  readonly refreshing: boolean
  readonly stale?: boolean
}

export interface SharedUsageStore {
  readActive(force?: boolean): Promise<GoUsage | undefined>
  readAccount(ref: string, force?: boolean): Promise<GoUsage | undefined>
  getSnapshot(ref?: string): UsageSnapshot
  getRevision(): number
  subscribe(listener: () => void): () => void
  syncSettings(): void
  invalidate(ref?: string): void
  dispose(): void
}

const ACTIVE_KEY = Symbol('active')
type UsageKey = string | typeof ACTIVE_KEY
const IDLE: UsageSnapshot = { refreshing: false }
const BALANCE_ONLY: UsageSnapshot = { refreshing: false, balanceOnly: true }
const TIMED_OUT = Symbol('quota timed out')
const invalidated = () => new DOMException('Usage invalidated', 'AbortError')

interface Pending {
  promise: Promise<GoUsage>
  cancel(): void
}

function identity(settings: OpencodeGoSettings = {}) {
  return {
    endpoint: endpointKeyOf(settings),
    balanceOnly: gatewayKind(settings.baseURL) === 'console',
    active: previewRefOf(settings),
    ids: new Map(settings.accounts?.map(account => [account.apiKeyEnv, account.id])),
  }
}

export function createSharedUsageStore(
  readers: {
    readActive: () => Promise<GoUsage>
    readAccount: (ref: string) => Promise<GoUsage>
    settings?: () => OpencodeGoSettings | undefined
  },
  ttlMs = 10_000,
): SharedUsageStore {
  const snapshots = new Map<UsageKey, UsageSnapshot>()
  const inflight = new Map<UsageKey, Pending>()
  const listeners = new Set<() => void>()
  let context = identity(readers.settings?.())
  let revision = 0
  let disposed = false
  const publish = () => notifySubscribers(listeners, 'OpenCode Go usage')

  const clear = (keys: Iterable<UsageKey>) => {
    for (const key of keys) {
      inflight.get(key)?.cancel()
      inflight.delete(key)
      snapshots.delete(key)
    }
    revision++
    publish()
  }
  const invalidate = (ref?: string) => {
    if (ref === undefined) clear(snapshots.keys())
    else clear([ref, ACTIVE_KEY])
  }

  // Network changes retire every generation. Replacing an account id retires
  // just that reference. Labels, order and display preferences are inert.
  const syncSettings = () => {
    if (!readers.settings || disposed) return
    const previous = context
    context = identity(readers.settings())
    if (previous.endpoint !== context.endpoint) { invalidate(); return }
    const retired = new Set<UsageKey>()
    if (previous.active !== context.active) retired.add(ACTIVE_KEY)
    for (const ref of new Set([...previous.ids.keys(), ...context.ids.keys()])) {
      if (previous.ids.get(ref) === context.ids.get(ref)) continue
      retired.add(ref)
      if (ref === context.active) retired.add(ACTIVE_KEY)
    }
    if (retired.size) clear(retired)
  }

  const fetchKey = (key: UsageKey, force = false): Promise<GoUsage | undefined> => {
    if (disposed) return Promise.reject(invalidated())
    syncSettings()
    if (context.balanceOnly) return Promise.resolve(undefined)
    const previous = snapshots.get(key) ?? IDLE
    const pending = inflight.get(key)
    if (!force) {
      if (pending) return pending.promise
      if (previous.reading && !previous.failure && !previous.stale && Date.now() - previous.reading.updatedAt < ttlMs) {
        return Promise.resolve(previous.reading.usage)
      }
    }
    pending?.cancel()
    const endpoint = context.endpoint
    const stop = Promise.withResolvers<never>()
    const timer = setTimeout(() => stop.reject(TIMED_OUT), 30_000)
    // The pending object is the per-key generation, including A → B → A.
    const assertCurrent = () => {
      syncSettings()
      if (disposed || context.endpoint !== endpoint || inflight.get(key) !== request) throw invalidated()
    }
    const read = async () => key === ACTIVE_KEY ? readers.readActive() : readers.readAccount(key)
    const promise = Promise.race([read(), stop.promise]).then(usage => {
      assertCurrent()
      snapshots.set(key, { reading: { usage, updatedAt: Date.now() }, refreshing: false })
      return usage
    }, error => {
      assertCurrent()
      if (error === TIMED_OUT) {
        snapshots.set(key, { ...previous, stale: true, refreshing: false })
        throw new DOMException('Quota request timed out', 'TimeoutError')
      }
      const failure = usageFailure(error)
      const source = previous.reading?.usage.source
      const retain = failure.retainPrevious && source && source === failure.source
      snapshots.set(key, { refreshing: false, failure, ...(retain ? { reading: previous.reading } : {}) })
      throw error
    }).finally(() => {
      clearTimeout(timer)
      if (inflight.get(key) === request) {
        inflight.delete(key)
        publish()
      }
    })
    const request = { promise, cancel: () => { clearTimeout(timer); stop.reject(invalidated()) } }
    inflight.set(key, request)
    snapshots.set(key, { ...previous, refreshing: true })
    publish()
    return promise
  }

  return {
    readActive: force => fetchKey(ACTIVE_KEY, force),
    readAccount: (ref, force) => fetchKey(ref, force),
    getSnapshot: ref => context.balanceOnly ? BALANCE_ONLY : snapshots.get(ref ?? ACTIVE_KEY) ?? IDLE,
    getRevision: () => revision,
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener) } },
    syncSettings, invalidate,
    dispose: () => {
      disposed = true
      listeners.clear()
      invalidate()
    },
  }
}
