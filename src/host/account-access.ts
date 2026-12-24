import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { assertProxyURL, PROFILE_ENTRY_ID } from '../shared/contracts.ts'
import { assertBaseURL } from './config.ts'
import { ProxyTransport, waitWithSignal } from './transport.ts'

export interface AccountConnection {
  baseURL: () => string
  proxyURL?: () => string
  transport?: ProxyTransport
}

export interface AccountNetwork { baseURL: string; proxyURL: string }

export interface AccountIdentity extends AccountNetwork {
  readonly ref: string
  readonly key: string
  readonly source: string
  readonly controller: AbortController
}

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

export interface AccountIdentityRegistryOptions {
  accountRefs?: () => readonly string[]
  network: () => AccountNetwork
  resolveApiKey: (ref?: string) => Promise<string | undefined>
  cancelled: (source?: string) => RemoteError
  missingCredential: (missing: boolean, cause?: unknown) => RemoteError
  verifyAfterResolve: (ref: string | undefined, network: AccountNetwork) => void
  beforeResolve?: (ref: string | undefined) => void
  forgetDefaultOnCredentialUpdate?: () => boolean
  onForget: (identity: AccountIdentity) => void
  onDispose?: () => void
}

/**
 * Coordinates per-account credential identities, rotation races, network
 * invalidations, and disposal cancellation across host account services.
 */
export class AccountIdentityRegistry {
  private epoch = 0
  private seq = 0
  private _disposed = false
  private readonly lifetime = new AbortController()
  private readonly identities = new Map<string, AccountIdentity>()
  private readonly refEpochs = new Map<string, number>()
  private readonly committedSeqs = new Map<string, number>()
  private readonly inFlight = new Map<string, number>()

  constructor(ctx: Context, private readonly options: AccountIdentityRegistryOptions) {
    ctx.on('credentials/reference-updated', ref => {
      this.forget(ref)
      if (options.forgetDefaultOnCredentialUpdate && (this.has('') || options.forgetDefaultOnCredentialUpdate())) {
        this.forget('')
      }
    })
    ctx.on('loader/volatile-update', () => this.invalidateChanged())
    ctx.on('settings/document-updated', ns => { if (ns === PROFILE_ENTRY_ID) this.invalidateChanged() })
    ctx.effect(() => () => {
      this._disposed = true
      this.lifetime.abort(this.options.cancelled())
      for (const ref of [...this.identities.keys()]) this.forget(ref)
      this.refEpochs.clear()
      this.committedSeqs.clear()
      this.options.onDispose?.()
    })
  }

  get disposed(): boolean {
    return this._disposed
  }

  has(ref: string): boolean {
    return this.identities.has(ref) || this.refEpochs.has(ref)
  }

  isCurrent(identity: AccountIdentity): boolean {
    return this.identities.get(identity.ref) === identity
  }

  /** Exposed for diagnostics and tests verifying removed-account cleanup. */
  trackedRefCount(): number {
    return this.refEpochs.size
  }

  forget(ref: string, expected?: AccountIdentity): void {
    if (expected === undefined) this.refEpochs.set(ref, ++this.epoch)
    const identity = this.identities.get(ref)
    if (identity && (expected === undefined || identity === expected)) {
      this.identities.delete(ref)
      identity.controller.abort(this.options.cancelled(identity.source))
      this.options.onForget(identity)
    }
    this.pruneRef(ref)
  }

  invalidateChanged(): void {
    const refs = this.options.accountRefs?.()
    let current: AccountNetwork | undefined
    try { current = this.options.network() } catch { /* An invalid endpoint or proxy also cancels old requests. */ }
    for (const [ref, identity] of [...this.identities]) {
      if ((ref && refs && !refs.includes(ref)) || !sameNetwork(current, identity)) this.forget(ref)
    }
    this.pruneRemovedRefs(refs)
  }

  async resolve(ref: string | undefined, signal?: AbortSignal): Promise<AccountIdentity> {
    signal?.throwIfAborted()
    if (this._disposed) throw this.options.cancelled()
    const key = ref ?? ''
    this.invalidateChanged()
    this.options.beforeResolve?.(ref)
    const network = this.options.network()
    const attempt = this.begin(key)
    const previous = this.identities.get(key)
    const resolveSignal = signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal
    try {
      const credential = await accountKey(() => this.options.resolveApiKey(ref), resolveSignal)
      signal?.throwIfAborted()
      if (this._disposed) throw this.options.cancelled()
      if ('missing' in credential) {
        if (!this.isEpochCurrent(key, attempt)) throw this.options.cancelled(this.identities.get(key)?.source)
        if (this.isNewestPending(key, attempt)) {
          if (credential.missing) this.commit(key, attempt.seq)
          if (previous) this.forget(key, previous)
        }
        throw this.options.missingCredential(credential.missing, credential.cause)
      }
      try {
        this.options.verifyAfterResolve(ref, network)
      } catch (error) {
        this.invalidateChanged()
        if (previous && this.isNewestPending(key, attempt)) this.forget(key, previous)
        throw error
      }
      if (!this.isEpochCurrent(key, attempt)) throw this.options.cancelled(this.identities.get(key)?.source)
      const { key: secret } = credential
      let identity = this.identities.get(key)
      if (this.isSuperseded(key, attempt)) {
        if (identity && identity.key === secret && sameNetwork(identity, network)) return identity
        throw this.options.cancelled(identity?.source)
      }
      this.commit(key, attempt.seq)
      if (identity?.key !== secret || !sameNetwork(identity, network)) {
        if (identity) this.forget(key, identity)
        identity = { ref: key, ...network, key: secret, source: randomUUID(), controller: new AbortController() }
        this.identities.set(key, identity)
      }
      return identity
    } finally {
      this.end(key)
    }
  }

  private begin(ref: string): { epoch: number; seq: number } {
    const epoch = this.refEpochs.get(ref) ?? 0
    if (!this.refEpochs.has(ref)) this.refEpochs.set(ref, epoch)
    this.inFlight.set(ref, (this.inFlight.get(ref) ?? 0) + 1)
    return { epoch, seq: ++this.seq }
  }

  private end(ref: string): void {
    const remaining = (this.inFlight.get(ref) ?? 1) - 1
    if (remaining > 0) {
      this.inFlight.set(ref, remaining)
      return
    }
    this.inFlight.delete(ref)
    this.pruneRef(ref)
  }

  private isEpochCurrent(ref: string, attempt: { epoch: number }): boolean {
    return (this.refEpochs.get(ref) ?? 0) === attempt.epoch
  }

  private isNewestPending(ref: string, attempt: { epoch: number; seq: number }): boolean {
    return this.isEpochCurrent(ref, attempt) && (this.committedSeqs.get(ref) ?? 0) < attempt.seq
  }

  private isSuperseded(ref: string, attempt: { epoch: number; seq: number }): boolean {
    return !this.isEpochCurrent(ref, attempt) || (this.committedSeqs.get(ref) ?? 0) > attempt.seq
  }

  private commit(ref: string, seq: number): void {
    const current = this.committedSeqs.get(ref) ?? 0
    if (seq > current) this.committedSeqs.set(ref, seq)
  }

  private pruneRemovedRefs(refs: readonly string[] | undefined): void {
    if (!refs) return
    const active = new Set(refs)
    for (const ref of [...this.refEpochs.keys()]) {
      if (ref && !active.has(ref)) this.pruneRef(ref, active)
    }
  }

  private pruneRef(ref: string, activeRefs?: ReadonlySet<string>): void {
    if (this._disposed) return
    if (this.identities.has(ref) || (this.inFlight.get(ref) ?? 0) > 0) return
    if (!ref) return
    const refs = activeRefs ?? (this.options.accountRefs ? new Set(this.options.accountRefs()) : undefined)
    if (refs && !refs.has(ref)) {
      this.refEpochs.delete(ref)
      this.committedSeqs.delete(ref)
    }
  }
}
