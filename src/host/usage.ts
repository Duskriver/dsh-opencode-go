import type { Context } from '@deepseek-ai/cordis'
import { attributionHeaders } from '@deepseek-ai/dsh-llm'
import { TypertRemoteService, RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { randomUUID } from 'node:crypto'
import { parseGoUsage, PROFILE_ENTRY_ID, type GoAccountSwitch, type GoUsage } from '../shared/contracts.ts'
import {
  accountKey, accountNetwork, AccountResolutionTracker, accountTransport, InvalidAccountProxy, sameNetwork, temporaryStatus,
  type AccountConnection, type AccountNetwork,
} from './account-access.ts'
import { diagnosticURL } from './redaction.ts'
import { requireHostOwner } from './rpc-auth.ts'
import { fetchJsonResponse, transportFailure, type ProxyTransport, readUsageError } from './transport.ts'

const USAGE_MAX_BYTES = 1024 * 1024

interface Identity extends AccountNetwork { key: string; source: string; controller: AbortController }

interface UsageOptions extends AccountConnection {
  resolveApiKey: (ref?: string) => Promise<string | undefined>
  activeRef?: () => string
  accountRefs?: () => readonly string[]
  onUsage?: (ref: string, key: string, baseURL: string, usage: GoUsage) => void
  lastSwitch?: () => GoAccountSwitch | undefined
}

export class GoUsageService extends TypertRemoteService {
  private readonly identities = new Map<string, Identity>()
  private readonly pending = new Map<string, Promise<GoUsage>>()
  private readonly tracker = new AccountResolutionTracker()
  private readonly lifetime = new AbortController()
  private readonly transport: ProxyTransport
  private disposed = false

  constructor(ctx: Context, private readonly options: UsageOptions) {
    super(ctx, 'opencodeGoUsage')
    this.transport = accountTransport(ctx, options.transport)
    ctx.on('credentials/reference-updated', ref => {
      this.forget(ref)
      if (!this.options.activeRef || this.identities.has('') || this.tracker.hasRef('')) this.forget('')
    })
    ctx.on('loader/volatile-update', () => this.invalidateChanged())
    ctx.on('settings/document-updated', ns => { if (ns === PROFILE_ENTRY_ID) this.invalidateChanged() })
    ctx.effect(() => () => {
      this.disposed = true
      this.lifetime.abort(this.cancelled())
      for (const ref of [...this.identities.keys()]) this.forget(ref)
      this.pending.clear()
    })
  }

  private cancelled(source?: string): RemoteError {
    return new RemoteError('opencode-go/usage-unavailable',
      'The OpenCode Go usage request was superseded by an account, credential or connection change; retry it', {
      retryable: true, retainPrevious: false, ...(source ? { source } : {}),
    })
  }

  private forget(ref: string, expected?: Identity): void {
    if (expected === undefined) this.tracker.invalidate(ref)
    const identity = this.identities.get(ref)
    if (!identity || (expected !== undefined && identity !== expected)) return
    this.identities.delete(ref)
    identity.controller.abort(this.cancelled(identity.source))
    this.pending.delete(identity.source)
  }

  private network(): AccountNetwork {
    try {
      return accountNetwork(this.options)
    } catch (error: unknown) {
      const message = error instanceof InvalidAccountProxy
        ? error.message
        : error instanceof Error && error.message.startsWith('llm-opencode-go: baseURL')
          ? error.message
          : 'The OpenCode Go gateway address is invalid'
      throw new RemoteError('opencode-go/usage-unavailable', message, {
        retryable: false, retainPrevious: false,
      }, { cause: error })
    }
  }

  private invalidateChanged(): void {
    const refs = this.options.accountRefs?.()
    let current: AccountNetwork | undefined
    try { current = this.network() } catch { /* An invalid endpoint or proxy also cancels old requests. */ }
    for (const [ref, identity] of [...this.identities]) {
      if ((ref && refs && !refs.includes(ref)) || !sameNetwork(current, identity)) this.forget(ref)
    }
  }

  async read(): Promise<GoUsage> {
    requireHostOwner(this.ctx, 'OpenCode Go usage access requires the host owner', { allowInProcess: true })
    try {
      const usage = await this.readRef(this.options.activeRef?.())
      const lastSwitch = this.options.lastSwitch?.()
      return lastSwitch ? { ...usage, lastSwitch } : usage
    } catch (error) {
      const lastSwitch = this.options.lastSwitch?.()
      if (lastSwitch && error instanceof RemoteError && error.code === 'opencode-go/usage-unavailable') {
        throw new RemoteError('opencode-go/usage-unavailable', error.message,
          { ...(error as RemoteError<'opencode-go/usage-unavailable'>).details, lastSwitch }, { cause: error })
      }
      throw error
    }
  }

  async readAccount(ref: string): Promise<GoUsage> {
    requireHostOwner(this.ctx, 'OpenCode Go usage access requires the host owner', { allowInProcess: true })
    if (!this.options.accountRefs?.().includes(ref)) {
      throw new RemoteError('gateway/bad-request', 'Unknown OpenCode Go account', {})
    }
    return this.readRef(ref)
  }

  private async readRef(ref?: string): Promise<GoUsage> {
    if (this.disposed) throw this.cancelled()
    const identityKey = ref ?? ''
    const refs = this.options.accountRefs?.()
    if (refs) for (const saved of [...this.identities.keys()]) {
      if (saved && !refs.includes(saved)) this.forget(saved)
    }
    const network = this.network()
    const attempt = this.tracker.begin(identityKey)
    const previous = this.identities.get(identityKey)
    const credential = await accountKey(() => this.options.resolveApiKey(ref), this.lifetime.signal)
    if (this.disposed) throw this.cancelled()
    if ('missing' in credential) {
      if (!this.tracker.isEpochCurrent(identityKey, attempt)) throw this.cancelled(this.identities.get(identityKey)?.source)
      if (this.tracker.isNewestPending(identityKey, attempt)) {
        if (credential.missing) this.tracker.commit(identityKey, attempt.seq)
        if (previous) this.forget(identityKey, previous)
      }
      const { missing, cause } = credential
      throw new RemoteError('opencode-go/usage-unavailable', missing
        ? 'OpenCode Go API key is not configured' : 'Could not resolve the OpenCode Go API key', {
        retryable: !missing, retainPrevious: false, ...(missing ? { missingCredential: true } : {}),
      }, { cause })
    }
    let currentNetwork: AccountNetwork | undefined
    try { currentNetwork = this.network() } catch {}
    if (!sameNetwork(currentNetwork, network) || (ref && this.options.accountRefs && !this.options.accountRefs().includes(ref))) {
      this.invalidateChanged()
      if (previous && this.tracker.isNewestPending(identityKey, attempt)) this.forget(identityKey, previous)
      throw new RemoteError('opencode-go/usage-unavailable', 'The OpenCode account or connection changed', {
        retryable: true, retainPrevious: false,
      })
    }
    if (!this.tracker.isEpochCurrent(identityKey, attempt)) throw this.cancelled(this.identities.get(identityKey)?.source)
    const { key } = credential
    let identity = this.identities.get(identityKey)
    if (this.tracker.isSuperseded(identityKey, attempt)) {
      if (!identity || identity.key !== key || !sameNetwork(identity, network)) {
        throw this.cancelled(identity?.source)
      }
    } else {
      this.tracker.commit(identityKey, attempt.seq)
      if (identity?.key !== key || !sameNetwork(identity, network)) {
        if (identity) this.forget(identityKey, identity)
        identity = { ...network, key, source: randomUUID(), controller: new AbortController() }
        this.identities.set(identityKey, identity)
      }
    }
    const { source } = identity
    const shared = this.pending.get(source)
    if (shared) {
      const usage = await shared
      if (this.disposed || identity.controller.signal.aborted) throw this.cancelled(source)
      return usage
    }
    const pending = this.fetchUsage(identity)
    void pending.catch(() => {})
    this.pending.set(source, pending)
    try {
      const usage = await pending
      if (this.disposed || identity.controller.signal.aborted) throw this.cancelled(source)
      if (ref && this.identities.get(identityKey) === identity) this.options.onUsage?.(ref, key, network.baseURL, usage)
      return usage
    } finally {
      if (this.pending.get(source) === pending) this.pending.delete(source)
    }
  }

  private async fetchUsage({ baseURL, key, source, proxyURL, controller }: Identity): Promise<GoUsage> {
    const endpoint = diagnosticURL(`${baseURL}/usage`)
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)])
    let result: Awaited<ReturnType<typeof fetchJsonResponse>>
    try {
      result = await fetchJsonResponse(`${baseURL}/usage`, {
        headers: { ...attributionHeaders(), Authorization: `Bearer ${key}`, Accept: 'application/json' },
        signal,
        redirect: 'error',
      }, USAGE_MAX_BYTES, 'identity', this.transport.forProxy(proxyURL),
      response => readUsageError(response, { apiKey: key, baseURL, proxyURL, signal }))
    } catch (error: unknown) {
      if (controller.signal.aborted) {
        const reason = controller.signal.reason
        throw reason instanceof RemoteError ? reason : this.cancelled(source)
      }
      const invalid = error instanceof SyntaxError || error instanceof RangeError
      const detail = error instanceof SyntaxError ? 'invalid JSON response'
        : error instanceof RangeError ? `response exceeds the ${USAGE_MAX_BYTES} byte limit`
          : transportFailure(error)
      throw new RemoteError('opencode-go/usage-unavailable', `Could not read ${endpoint}: ${detail}`, {
        retryable: true, retainPrevious: !invalid, source,
      }, { cause: error })
    }
    if (controller.signal.aborted) {
      const reason = controller.signal.reason
      throw reason instanceof RemoteError ? reason : this.cancelled(source)
    }
    const { response, body } = result
    if (!response.ok) {
      const temporary = temporaryStatus(response.status)
      const hint = response.status === 403 ? '. Check your API key and Go subscription permissions.' : ''
      const reason = typeof body === 'string' && body ? ` Upstream: ${body}` : ''
      throw new RemoteError('opencode-go/usage-unavailable', `OpenCode Go usage unavailable (HTTP ${response.status})${hint}${reason}`, {
        retryable: temporary, retainPrevious: temporary, source,
      })
    }
    try {
      const usage = parseGoUsage(body && typeof body === 'object' ? (body as { usage?: unknown }).usage : undefined)
      delete usage.lastSwitch
      if (this.disposed || controller.signal.aborted) throw this.cancelled(source)
      return { ...usage, source }
    } catch (error: unknown) {
      if (error instanceof RemoteError) throw error
      throw new RemoteError('opencode-go/usage-unavailable', 'Invalid OpenCode Go usage response', {
        retryable: true, retainPrevious: false, source,
      }, { cause: error })
    }
  }
}
