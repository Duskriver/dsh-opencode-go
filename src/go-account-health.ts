import { createHash } from 'node:crypto'
import { assertBaseURL } from './config.ts'
import { accountRefOf, accountsOf, type AccountSettings, type GoAccountSwitch, type SubagentPoolStatus } from './contracts.ts'

type CredentialState = { state: 'configured'; fingerprint: string } | { state: 'unavailable' | 'unknown' }
export type GoCooldown = { until: number; reason: GoAccountSwitch['reason'] }
const UNKNOWN: CredentialState = { state: 'unknown' }
const MAX_TRACKED_REFS = 64

export function credentialFingerprint(key: string): string {
  return createHash('sha256').update(key.trim()).digest('hex')
}

export function accountGateway(config: { baseURL: string; freeBaseURL: string }, source: 'go' | 'free' = 'go'): string {
  return source === 'go' ? assertBaseURL(config.baseURL) : assertBaseURL(config.freeBaseURL, 'freeBaseURL')
}

/** Mount-local credential and cooldown state. Free uses a separate instance. */
export class GoAccountHealth {
  private epoch = 0
  private readonly versions = new Map<string, number>()
  private readonly credentials = new Map<string, CredentialState>()
  private readonly attemptedKeys = new Map<string, string>()
  private readonly rejections = new Map<string, Map<string, GoCooldown>>()
  private roster = new Map<string, string>()

  constructor(private readonly source: 'go' | 'free' = 'go') {}

  reconcile(settings: AccountSettings): void {
    const next = new Map(accountsOf(settings).map(account => [account.apiKeyEnv, account.id]))
    const previous = this.roster
    this.roster = next
    for (const [ref, id] of previous) {
      if (next.get(ref) !== id) this.forget(ref)
    }
  }

  version(ref: string): number {
    const current = this.versions.get(ref)
    if (current !== undefined) return current
    const version = ++this.epoch
    this.versions.set(ref, version)
    this.pruneVersions(ref)
    return version
  }

  private pruneVersions(preserve: string): void {
    for (const ref of this.versions.keys()) {
      if (this.versions.size <= MAX_TRACKED_REFS) break
      if (this.roster.has(ref) || ref === preserve) continue
      this.versions.delete(ref)
      this.credentials.delete(ref)
      this.attemptedKeys.delete(ref)
      this.rejections.delete(ref)
    }
  }

  forget(ref: string, credentialChanged = true): void {
    this.versions.set(ref, ++this.epoch)
    this.rejections.delete(ref)
    if (credentialChanged) {
      this.credentials.delete(ref)
      this.attemptedKeys.delete(ref)
    }
    this.pruneVersions(ref)
  }

  publish(ref: string, version: number, result: { key: string } | 'unavailable' | 'unknown'): void {
    if (this.versions.get(ref) !== version) return
    const previousKey = this.fingerprint(ref)
    const next: CredentialState = typeof result === 'string' ? { state: result } : { state: 'configured', fingerprint: credentialFingerprint(result.key) }
    if (previousKey !== undefined && next.state !== 'unknown'
      && (next.state !== 'configured' || next.fingerprint !== previousKey)) this.forget(ref)
    this.credentials.set(ref, next)
  }

  private fingerprint(ref: string): string | undefined {
    const credential = this.credentials.get(ref)
    return credential?.state === 'configured' ? credential.fingerprint : this.attemptedKeys.get(ref)
  }

  noteAttemptKey(ref: string, version: number, fingerprint: string): void {
    if (this.versions.get(ref) === version) this.attemptedKeys.set(ref, fingerprint)
  }

  credentialState(ref: string): CredentialState['state'] {
    return (this.credentials.get(ref) ?? UNKNOWN).state
  }

  isCurrent(ref: string, version: number): boolean {
    return this.versions.get(ref) === version
  }

  pool(settings: AccountSettings): SubagentPoolStatus {
    const seen = new Map<string, string>()
    const eligibleRefs: string[] = []
    const excluded = settings.excludeDefaultFromSubagentPool ? accountRefOf(settings) : undefined
    const accounts = accountsOf(settings).map(account => {
      const ref = account.apiKeyEnv
      const credential = this.credentials.get(ref) ?? UNKNOWN
      const state = credential.state
      const fingerprint = credential.state === 'configured' ? credential.fingerprint : undefined
      const duplicateOf = fingerprint === undefined ? undefined : seen.get(fingerprint)
      if (fingerprint !== undefined && duplicateOf === undefined) {
        seen.set(fingerprint, ref)
        if (account.participateInSubagentPool && ref !== excluded) eligibleRefs.push(ref)
      }
      return { ref, state, ...(duplicateOf === undefined ? {} : { duplicateOf }) }
    })
    return { accounts, eligibleRefs, configuredCount: seen.size, ready: seen.size >= 2 && eligibleRefs.length > 0 }
  }

  /** Explicit primaries keep their slot, even if they share a key with an earlier row. */
  fallbackRefs(settings: AccountSettings, preferred: string): string[] {
    const seen = new Set<string>()
    const primaryKey = this.fingerprint(preferred)
    const candidates = [preferred]
    for (const { apiKeyEnv: ref } of accountsOf(settings)) {
      const fingerprint = this.fingerprint(ref)
      if (ref !== preferred && (fingerprint === undefined || (fingerprint !== primaryKey && !seen.has(fingerprint)))) candidates.push(ref)
      if (fingerprint !== undefined) seen.add(fingerprint)
    }
    return candidates
  }

  cooldown(ref: string, gateway: string, now = Date.now(), fingerprint = this.fingerprint(ref)): GoCooldown | undefined {
    let cooldown = this.rejections.get(ref)?.get(gateway)
    const key = this.source === 'go' ? fingerprint : undefined
    if (key !== undefined) {
      for (const [other, gateways] of this.rejections) {
        const rejection = gateways.get(gateway)
        if (this.fingerprint(other) === key && rejection && rejection.until > (cooldown?.until ?? 0)) cooldown = rejection
      }
    }
    return cooldown && cooldown.until > now ? cooldown : undefined
  }

  remember(ref: string, version: number, gateway: string, ttlMs: number, reason: GoCooldown['reason']): void {
    if (this.versions.get(ref) !== version) return
    const now = Date.now()
    for (const [other, gateways] of this.rejections) {
      for (const [url, { until }] of gateways) if (now >= until) gateways.delete(url)
      if (gateways.size === 0) this.rejections.delete(other)
    }
    const gateways = this.rejections.get(ref) ?? new Map<string, GoCooldown>()
    const until = now + ttlMs
    if (this.source === 'free' || until >= (gateways.get(gateway)?.until ?? 0)) gateways.set(gateway, { until, reason })
    this.rejections.set(ref, gateways)
  }
}
