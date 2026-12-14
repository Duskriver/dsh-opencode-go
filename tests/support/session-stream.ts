import { RemoteStream, RemoteStreamCarrierError, type RemoteStreamOptions } from '@deepseek-ai/dsh-api-gateway/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { vi } from 'vitest'
import type { GoSessionAccount } from '../../src/shared/accounts.ts'

/** Drive the installed Gateway supervisor with controllable physical connections. */
export function sessionTransport() {
  const generation = createSnapshotStore<number | undefined>(1, { flush: 'sync' })
  const snapshots = new Map<string, GoSessionAccount>()
  const open = new Map<AbortSignal, { id: string; stream: ReadableStreamDefaultController<unknown> }>()
  function publish(id: string, value: GoSessionAccount) {
    snapshots.set(id, value)
    for (const listener of open.values()) if (listener.id === id) listener.stream.enqueue(value)
  }
  const followSession = vi.fn((id: string, signal: AbortSignal) => new ReadableStream({
    start(stream) {
      open.set(signal, { id, stream })
      stream.enqueue(snapshots.get(id) ?? { ref: 'ACCOUNT_A' })
      signal.addEventListener('abort', () => {
        if (open.delete(signal)) stream.close()
      }, { once: true })
    },
    cancel() { open.delete(signal) },
  }))
  const selectSession = vi.fn(async (id: string, ref: string) => {
    publish(id, { ref })
    return { ok: true, value: { ref } }
  })
  function disconnect(error = new RemoteStreamCarrierError('offline')) {
    generation.set(undefined)
    for (const listener of open.values()) listener.stream.error(error)
    open.clear()
  }
  return {
    $stream: <T,>(options: RemoteStreamOptions<T>) => new RemoteStream({ generation } as never, options),
    accounts: { followSession, selectSession, readSession: vi.fn() },
    open, publish, disconnect, reconnect: () => generation.set(2),
  }
}
