import type { Context } from '@deepseek-ai/cordis'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import {
  parseAnalyticsExport, parseAnalyticsReport, parseGoModelCatalog, parseGoUsage, parseProbeEndpointResult,
  parseSessionAccount, parseSubagentPoolStatus, parseWriteResult,
  type AnalyticsQuery, type ConnectionProbeInput, type GoSessionAccount, type OpencodeGoSettings,
} from '../shared/contracts.ts'
import type { PageReaders } from './pages/types.ts'
import type { ExecuteAccountCommand } from './settings/account-actions.ts'
import { createSharedModelCatalog, endpointKeyOf } from './models/model-catalog-store.ts'
import { createSharedUsageStore } from './usage/usage-store.ts'

function decode<T>(result: RemoteResult<T>, parse: (value: unknown) => T): T {
  if (!result.ok) throw result.error
  return parse(result.value)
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
    return result.ok ? parseWriteResult(result.value) : 'unknown'
  }
  const readSubagentPool = async () => {
    await ready()
    const result = await ctx.remote.opencodeGoAccounts.readSubagentPool()
    return result.ok ? { ok: true as const, value: parseSubagentPoolStatus(result.value) } : result
  }
  const readModels = async () => {
    await ready()
    return decode(await ctx.remote.opencodeGoModels.read(), parseGoModelCatalog)
  }
  const probeConnection = async (input: ConnectionProbeInput) => {
    await ready()
    return decode(await ctx.remote.opencodeGoModels.probe(input), parseProbeEndpointResult)
  }
  const usage = createSharedUsageStore({
    settings,
    readActive: async () => {
      await ready()
      return decode(await ctx.remote.opencodeGoUsage.read(), parseGoUsage)
    },
    readAccount: async ref => {
      await ready()
      return decode(await ctx.remote.opencodeGoUsage.readAccount(ref), parseGoUsage)
    },
  })

  const analyticsReady = createSnapshotStore(false)
  let analytics: Context['remote']['opencodeGoAnalytics'] | undefined
  ctx.inject(['remote.opencodeGoAnalytics'], child => {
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
      const report = decode(await analyticsService().read(query, signal), parseAnalyticsReport)
      if (report.accountRef !== query.accountRef || report.period !== query.range) throw new Error('Analytics identity mismatch')
      return report
    },
    exportAnalytics: async (query: AnalyticsQuery, signal?: AbortSignal) => {
      await ready()
      return decode(await analyticsService().exportCsv(query, signal), parseAnalyticsExport)
    },
  } satisfies PageReaders
  const describeCredentials: Context['remote']['credentials']['describe'] = refs => ctx.remote.credentials.describe(refs)
  return {
    readers, usage, catalog: createSharedModelCatalog(readModels, () => endpointKeyOf(settings())),
    probeConnection, describeCredentials, readSubagentPool, execute, sessions: createSessionRemote(ctx, mounted),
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
        const snapshot = parseSessionAccount(frame.value)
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
    return result.ok && parseSessionAccount(result.value).ref === ref
  }
  return { follow, select }
}
