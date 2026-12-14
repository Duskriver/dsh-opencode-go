import type { Context } from '@deepseek-ai/cordis'
import { attributionHeaders } from '@deepseek-ai/dsh-llm'
import { TypertRemoteService, RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { randomUUID } from 'node:crypto'
import { assertProxyURL, parseGoUsage, type GoAccountSwitch, type GoUsage } from '../shared/contracts.ts'
import { assertBaseURL } from './config.ts'
import { diagnosticURL } from './redaction.ts'
import { fetchJsonResponse, transportFailure, ProxyTransport, readUsageError } from './transport.ts'

const USAGE_MAX_BYTES = 1024 * 1024

interface UsageOptions {
  baseURL: () => string
  proxyURL?: () => string
  transport?: ProxyTransport
  resolveApiKey: (ref?: string) => Promise<string | undefined>
  activeRef?: () => string
  accountRefs?: () => readonly string[]
  onUsage?: (ref: string, key: string, baseURL: string, usage: GoUsage) => void
  lastSwitch?: () => GoAccountSwitch | undefined
}

export class GoUsageService extends TypertRemoteService {
  private readonly identities = new Map<string, { baseURL: string; proxyURL: string; key: string; source: string }>()
  private readonly pending = new Map<string, Promise<GoUsage>>()
  private readonly transport: ProxyTransport

  constructor(ctx: Context, private readonly options: UsageOptions) {
    super(ctx, 'opencodeGoUsage')
    this.transport = options.transport ?? new ProxyTransport()
    if (!options.transport) ctx.effect(() => () => this.transport.dispose())
  }

  async read(): Promise<GoUsage> {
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
    if (!this.options.accountRefs?.().includes(ref)) {
      throw new RemoteError('gateway/bad-request', 'Unknown OpenCode Go account', {})
    }
    return this.readRef(ref)
  }

  private async readRef(ref?: string): Promise<GoUsage> {
    const identityKey = ref ?? ''
    const refs = this.options.accountRefs?.()
    if (refs) for (const saved of this.identities.keys()) {
      if (saved && !refs.includes(saved)) this.identities.delete(saved)
    }
    const baseURL = assertBaseURL(this.options.baseURL()).replace(/\/$/, '')
    const proxyURL = assertProxyURL(this.options.proxyURL?.())
    let key: string | undefined
    try {
      key = await this.options.resolveApiKey(ref)
    } catch (error: unknown) {
      this.identities.delete(identityKey)
      const missing = error instanceof Error && 'code' in error && error.code === 'MISSING_CREDENTIAL'
      throw new RemoteError('opencode-go/usage-unavailable', missing
        ? 'OpenCode Go API key is not configured' : 'Could not resolve the OpenCode Go API key', {
        retryable: !missing, retainPrevious: false, ...(missing ? { missingCredential: true } : {}),
      }, { cause: error })
    }
    if (!key) {
      this.identities.delete(identityKey)
      throw new RemoteError('opencode-go/usage-unavailable', 'OpenCode Go API key is not configured', {
        retryable: false, retainPrevious: false, missingCredential: true,
      })
    }
    let identity = this.identities.get(identityKey)
    if (identity?.baseURL !== baseURL || identity.proxyURL !== proxyURL || identity.key !== key) {
      identity = { baseURL, proxyURL, key, source: randomUUID() }
      this.identities.set(identityKey, identity)
    }
    const { source } = identity
    const shared = this.pending.get(source)
    if (shared) return shared
    const pending = this.fetchUsage(baseURL, key, source, proxyURL, this.transport.forProxy(proxyURL))
    this.pending.set(source, pending)
    try {
      const usage = await pending
      if (ref && this.identities.get(identityKey) === identity) this.options.onUsage?.(ref, key, baseURL, usage)
      return usage
    } finally { this.pending.delete(source) }
  }

  private async fetchUsage(baseURL: string, key: string, source: string, proxyURL: string, fetcher?: typeof globalThis.fetch): Promise<GoUsage> {
    const endpoint = diagnosticURL(`${baseURL}/usage`)
    const signal = AbortSignal.timeout(10_000)
    let result: Awaited<ReturnType<typeof fetchJsonResponse>>
    try {
      result = await fetchJsonResponse(`${baseURL}/usage`, {
        headers: { ...attributionHeaders(), Authorization: `Bearer ${key}`, Accept: 'application/json' },
        signal,
        redirect: 'error',
      }, USAGE_MAX_BYTES, 'identity', fetcher,
      response => readUsageError(response, { apiKey: key, baseURL, proxyURL, signal }))
    } catch (error: unknown) {
      const invalid = error instanceof SyntaxError || error instanceof RangeError
      const detail = error instanceof SyntaxError ? 'invalid JSON response'
        : error instanceof RangeError ? `response exceeds the ${USAGE_MAX_BYTES} byte limit`
          : transportFailure(error)
      throw new RemoteError('opencode-go/usage-unavailable', `Could not read ${endpoint}: ${detail}`, {
        retryable: true, retainPrevious: !invalid, source,
      }, { cause: error })
    }
    const { response, body } = result
    if (!response.ok) {
      const temporary = response.status === 408 || response.status === 429 || response.status >= 500
      const hint = response.status === 403 ? '. Check your API key and Go subscription permissions.' : ''
      const reason = typeof body === 'string' && body ? ` Upstream: ${body}` : ''
      throw new RemoteError('opencode-go/usage-unavailable', `OpenCode Go usage unavailable (HTTP ${response.status})${hint}${reason}`, {
        retryable: temporary, retainPrevious: temporary, source,
      })
    }
    try {
      const usage = parseGoUsage(body && typeof body === 'object' ? (body as { usage?: unknown }).usage : undefined)
      return { ...usage, source }
    } catch (error: unknown) {
      throw new RemoteError('opencode-go/usage-unavailable', 'Invalid OpenCode Go usage response', {
        retryable: true, retainPrevious: false, source,
      }, { cause: error })
    }
  }
}
