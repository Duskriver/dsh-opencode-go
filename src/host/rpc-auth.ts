import type { Context } from '@deepseek-ai/cordis'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'

/**
 * Enforce host-owner authorization on a TypertRemoteService RPC call.
 *
 * When `allowInProcess` is true, direct in-process host calls (where
 * `ctx.invocation === undefined`) are allowed while any remote RPC caller
 * must carry an `'owner'` principal. Otherwise an active owner RPC invocation
 * is required (fail-closed).
 */
export function requireHostOwner(
  ctx: Context,
  message: string,
  { allowInProcess = false }: { allowInProcess?: boolean } = {},
): void {
  const invocation = ctx.invocation
  if (invocation === undefined) {
    if (allowInProcess) return
    throw new RemoteError('gateway/bad-request', message, {})
  }
  if (invocation.peer.principal.kind !== 'owner') {
    throw new RemoteError('gateway/bad-request', message, {})
  }
}
