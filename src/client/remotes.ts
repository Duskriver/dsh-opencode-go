import { Inject, type Context } from '@deepseek-ai/cordis'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import {
  sessionAccountCodec,
  type AnalyticsQuery, type ConnectionProbeInput, type GoCompactionPolicySnapshot, type GoSessionAccount,
  type OpencodeGoSettings, type SetModelCompactionRatioInput,
} from '../shared/contracts.ts'
import type { PageReaders } from './pages/types.ts'
import type { ExecuteAccountCommand } from './settings/account-actions.ts'
import { createSharedModelCatalog, endpointKeyOf } from './models/model-catalog-store.ts'
import { createSharedUsageStore } from './usage/usage-store.ts'

// Cordis resolves associated services as remote.name on DSH 0.3 and remote:name on 0.4.
export function remoteKeys(...names: `remote.${keyof Context['remote'] & string}`[]): string[] {
  return Object.keys(Inject.resolve(names))
}

function unwrap<T>(result: RemoteResult<T>): T {
  if (!result.ok) throw result.error
  return result.value
}

export function createGoRemotes(ctx: Context, mounted: Promise<unknown>, settings: () => OpencodeGoSettings | undefined) {
  let live = true
  ctx.effect(() => () => { live = false })
  const ready = async () => {
    await mounted
    if (!live) throw new DOMException('OpenCode Go disconnected', 'AbortError')
  }

  const execute: ExecuteAccountCommand = async command => {
    await mounted
    if (!live) return 'unknown'
    const result = await ctx.remote.opencodeGoAccounts.execute(command)
    return result.ok ? result.value : 'unknown'
  }
  const readPool = async () => {
    await ready()
    return ctx.remote.opencodeGoAccounts.readPool()
  }
  const readModels = async () => {
    await ready()
    return unwrap(await ctx.remote.opencodeGoModels.read())
  }
  const probeConnection = async (input: ConnectionProbeInput) => {
    await ready()
    return unwrap(await ctx.remote.opencodeGoModels.probe(input))
  }
  const readCompactionPolicy = async (): Promise<GoCompactionPolicySnapshot> => {
    await ready()
    return unwrap(await ctx.remote.opencodeGoCompaction.read())
  }
  const setCompactionRatio = async (input: SetModelCompactionRatioInput): Promise<GoCompactionPolicySnapshot> => {
    await ready()
    return unwrap(await ctx.remote.opencodeGoCompaction.setRatio(input))
  }
  const usage = createSharedUsageStore({
    settings,
    readActive: async () => {
      await ready()
      return unwrap(await ctx.remote.opencodeGoUsage.read())
    },
    readAccount: async ref => {
      await ready()
      return unwrap(await ctx.remote.opencodeGoUsage.readAccount(ref))
    },
  })

  const analyticsReady = createSnapshotStore(false)
  let analytics: Context['remote']['opencodeGoAnalytics'] | undefined
  ctx.inject(remoteKeys('remote.opencodeGoAnalytics'), child => {
    analytics = child.remote.opencodeGoAnalytics
    analyticsReady.set(true)
    child.effect(() => () => {
      analytics = undefined
      analyticsReady.set(false)
    })
  })
  const analyticsService = () => {
    if (!analytics) throw Object.assign(new Error('OpenCode Go analytics is unavailable in this session'), {
      code: 'opencode-go/analytics-unavailable', details: { reason: 'unavailable', retryable: false },
    })
    return analytics
  }
  const readers = {
    analyticsReady, usageStore: usage,
    readAnalytics: async (query: AnalyticsQuery, signal?: AbortSignal) => {
      await ready()
      const report = unwrap(await analyticsService().read(query, signal))
      if (report.accountRef !== query.accountRef || report.period !== query.range) throw new Error('Analytics identity mismatch')
      return report
    },
  } satisfies PageReaders
  const describeCredentials: Context['remote']['credentials']['describe'] = refs => ctx.remote.credentials.describe(refs)
  return {
    readers, usage, catalog: createSharedModelCatalog(readModels, () => endpointKeyOf(settings())),
    probeConnection, readCompactionPolicy, setCompactionRatio,
    describeCredentials, readPool, execute, sessions: createSessionRemote(ctx, mounted),
  }
}

export type WatchSessionUsage = (id: string, changed: () => void, unavailable: () => void) => () => void

export function createUsageWatcher(ctx: Context, mounted: Promise<unknown>): WatchSessionUsage {
  return (id, changed, unavailable) => {
    let closed = false
    let stream: import('@deepseek-ai/dsh-api-gateway/client').RemoteStream<string> | undefined
    const consume = async () => {
      await mounted
      if (closed) return
      stream = ctx.remote.$stream({
        name: 'OpenCode Go usage',
        open: signal => ctx.remote.opencodeGoSessionUsage.changes(id, signal),
        ended: () => new Error('OpenCode Go usage stream ended'),
        carrierFailed: () => { if (!closed) unavailable() },
      })
      for await (const frame of stream) {
        if (closed || frame.signal.aborted) continue
        if (frame.value !== id) throw new Error('Session identity mismatch')
        frame.accept()
        changed()
      }
    }
    void consume().catch(() => { if (!closed) unavailable() })
    return () => {
      closed = true
      void stream?.dispose()
    }
  }
}

export function createSessionRemote(ctx: Context, mounted: Promise<unknown>) {
  function follow(sessionId: string, receive: (snapshot?: GoSessionAccount) => void): () => void {
    let closed = false
    let stream: import('@deepseek-ai/dsh-api-gateway/client').RemoteStream<GoSessionAccount> | undefined
    const consume = async () => {
      await mounted
      if (closed) return
      stream = ctx.remote.$stream({
        name: 'OpenCode Go session',
        open: signal => ctx.remote.opencodeGoAccounts.followSession(sessionId, signal),
        // Gateway reopens on carrier loss. A normal end means the owner service stopped.
        ended: () => new Error('OpenCode Go session stream ended'),
        carrierFailed: () => { if (!closed) receive() },
      })
      for await (const frame of stream) {
        if (closed || frame.signal.aborted) continue
        // Stream frames bypass Typert's unary decoder. Validate before acknowledging.
        const snapshot = sessionAccountCodec.decode(frame.value)
        frame.accept()
        receive(snapshot)
      }
    }
    void consume().catch(() => { if (!closed) receive() })
    return () => {
      closed = true
      void stream?.dispose()
    }
  }
  async function select(sessionId: string, ref: string): Promise<boolean> {
    await mounted
    const result = await ctx.remote.opencodeGoAccounts.selectSession(sessionId, ref)
    // Only the stream may publish a selection. A late acknowledgement can be obsolete.
    return result.ok && result.value.ref === ref
  }
  return { follow, select }
}
