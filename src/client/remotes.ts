import type { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { parseSessionAccount, type GoSessionAccount, type AnalyticsQuery } from '../shared/contracts.ts'
import type { PageReaders } from './pages/types.ts'
import type { ExecuteAccountCommand } from './settings/controller.ts'
import { createSharedUsageStore, type SharedUsageStore } from './usage/usage-store.ts'

export function createPageReaders(
  ctx: Context,
  endpointKey?: () => string,
): { readers: PageReaders; usageStore: () => SharedUsageStore | undefined } {
  const analyticsReady = createSnapshotStore(false)
  const readers: PageReaders = { analyticsReady }
  let sharedUsage: SharedUsageStore | undefined
  ctx.inject(['remote.opencodeGoUsage'], usageScope => {
    const remote = (usageScope as Context).remote
    const store = createSharedUsageStore({
      readActive: async () => {
        const result = await remote.opencodeGoUsage.read()
        if (!result.ok) throw result.error
        return result.value
      },
      readAccount: async (ref: string) => {
        const result = await remote.opencodeGoUsage.readAccount(ref)
        if (!result.ok) throw result.error
        return result.value
      },
      ...(endpointKey ? { endpointKey } : {}),
    })
    sharedUsage = store
    readers.readUsage = (force?: boolean) => store.readActive(force)
    readers.readAccountUsage = (ref: string, force?: boolean) => store.readAccount(ref, force)
    usageScope.inject(['remote.opencodeGoAnalytics'], analyticsScope => {
      readers.readAnalytics = async (query: AnalyticsQuery, signal?: AbortSignal) => {
        const result = await (analyticsScope as Context).remote.opencodeGoAnalytics.read(query, signal)
        if (!result.ok) throw result.error
        return result.value
      }
      readers.exportAnalytics = async (query: AnalyticsQuery, signal?: AbortSignal) => {
        const result = await (analyticsScope as Context).remote.opencodeGoAnalytics.exportCsv(query, signal)
        if (!result.ok) throw result.error
        return result.value
      }
      analyticsReady.set(true)
      analyticsScope.effect(() => () => {
        readers.readAnalytics = undefined
        readers.exportAnalytics = undefined
        analyticsReady.set(false)
      })
    })
  })
  return { readers, usageStore: () => sharedUsage }
}

export function accountCommands(ctx: Context,
  poolReader?: (read: Context['remote']['opencodeGoAccounts']['readSubagentPool'] | undefined) => void,
): ExecuteAccountCommand {
  const unavailable: ExecuteAccountCommand = async () => 'unknown'
  let execute = unavailable
  ctx.inject(['remote.opencodeGoAccounts'], ready => {
    ready.effect(() => {
      const connected: ExecuteAccountCommand = async command => {
        const result = await ready.remote.opencodeGoAccounts.execute(command)
        return result.ok ? result.value : 'unknown'
      }
      execute = connected
      const remote = ready.remote.opencodeGoAccounts
      poolReader?.(typeof remote.readSubagentPool === 'function' ? () => remote.readSubagentPool() : undefined)
      return () => {
        if (execute !== connected) return
        execute = unavailable
        poolReader?.(undefined)
      }
    })
  })
  return command => execute(command)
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
