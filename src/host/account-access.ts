import type { Context } from '@deepseek-ai/cordis'
import { assertProxyURL } from '../shared/contracts.ts'
import { assertBaseURL } from './config.ts'
import { ProxyTransport, waitWithSignal } from './transport.ts'

export interface AccountConnection {
  baseURL: () => string
  proxyURL?: () => string
  transport?: ProxyTransport
}

export interface AccountNetwork { baseURL: string; proxyURL: string }

export function accountTransport(ctx: Context, shared?: ProxyTransport): ProxyTransport {
  if (shared) return shared
  const transport = new ProxyTransport()
  ctx.effect(() => () => transport.dispose())
  return transport
}

export class InvalidAccountProxy extends Error {}

export function accountNetwork(options: AccountConnection): AccountNetwork {
  const baseURL = assertBaseURL(options.baseURL())
  try { return { baseURL, proxyURL: assertProxyURL(options.proxyURL?.()) } }
  catch { throw new InvalidAccountProxy('The OpenCode proxy address is invalid') }
}

export function sameNetwork(a: AccountNetwork | undefined, b: AccountNetwork): boolean {
  return a?.baseURL === b.baseURL && a.proxyURL === b.proxyURL
}

export async function accountKey(
  resolve: () => Promise<string | undefined>, signal?: AbortSignal,
): Promise<{ key: string } | { missing: boolean; cause?: unknown }> {
  try {
    const key = await waitWithSignal(resolve, signal)
    signal?.throwIfAborted()
    return key?.trim() && !/[\r\n\0]/.test(key) ? { key } : { missing: true }
  } catch (cause) {
    signal?.throwIfAborted()
    const missing = !!cause && typeof cause === 'object' && 'code' in cause && cause.code === 'MISSING_CREDENTIAL'
    return { missing, cause }
  }
}

export function temporaryStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500
}

/** Tracks per-account credential epochs and resolution order to reject stale resolutions. */
export class AccountResolutionTracker {
  private epoch = 0
  private seq = 0
  private readonly refEpochs = new Map<string, number>()
  private readonly committedSeqs = new Map<string, number>()

  begin(ref: string): { epoch: number; seq: number } {
    const epoch = this.refEpochs.get(ref) ?? 0
    if (!this.refEpochs.has(ref)) this.refEpochs.set(ref, epoch)
    return { epoch, seq: ++this.seq }
  }

  hasRef(ref: string): boolean {
    return this.refEpochs.has(ref)
  }

  invalidate(ref: string): void {
    this.refEpochs.set(ref, ++this.epoch)
  }

  isEpochCurrent(ref: string, attempt: { epoch: number }): boolean {
    return (this.refEpochs.get(ref) ?? 0) === attempt.epoch
  }

  isNewestPending(ref: string, attempt: { epoch: number; seq: number }): boolean {
    return this.isEpochCurrent(ref, attempt) && (this.committedSeqs.get(ref) ?? 0) < attempt.seq
  }

  isSuperseded(ref: string, attempt: { epoch: number; seq: number }): boolean {
    return !this.isEpochCurrent(ref, attempt) || (this.committedSeqs.get(ref) ?? 0) > attempt.seq
  }

  commit(ref: string, seq: number): void {
    const current = this.committedSeqs.get(ref) ?? 0
    if (seq > current) this.committedSeqs.set(ref, seq)
  }
}
