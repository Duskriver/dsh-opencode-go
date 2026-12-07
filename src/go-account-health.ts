import { createHash } from 'node:crypto'
import { assertBaseURL } from './config.ts'
import { accountRefOf, accountsOf, type AccountSettings, type GoAccountSwitch, type SubagentPoolStatus } from './contracts.ts'

type CredentialState = { state: 'configured'; fingerprint: string } | { state: 'unavailable' | 'unknown' }
export type GoCooldown = { until: number; reason: GoAccountSwitch['reason'] }
const UNKNOWN: CredentialState = { state: 'unknown' }
const MAX_TRACKED_REFS = 64

const SEVERITY: Record<GoCooldown['reason'], number> = { 'rate-limit': 1, quota: 2, credential: 3 }

export function credentialFingerprint(key: string): string {
  return createHash('sha256').update(key.trim()).digest('hex')
}

export function accountGateway(config: { baseURL: string; freeBaseURL: string }, source: 'go' | 'free' = 'go'): string {
  return source === 'go' ? assertBaseURL(config.baseURL) : assertBaseURL(config.freeBaseURL, 'freeBaseURL')
}

/** Merge cooldowns for the same account: the later deadline keeps the higher-severity reason. */
function mergeCooldown(current: GoCooldown | undefined, next: GoCooldown): GoCooldown {
  if (current === undefined) return next
  return {
    until: Math.max(current.until, next.until),
    reason: SEVERITY[next.reason] > SEVERITY[current.reason] ? next.reason : current.reason,
  }
}

/** Mount-local credential and cooldown state. Free uses a separate instance. */
export class GoAccountHealth {
  private epoch = 0
  private readonly versions = new Map<string, number>()
  private readonly credentials = new Map<string, CredentialState>()
  private readonly attemptedKeys = new Map<string, string>()
  /** Go cooldowns keyed by credential fingerprint, shared by every ref using that key. */
  private readonly rejections = new Map<string, Map<string, GoCooldown>>()
  /** Fallback cooldowns for a ref whose key fingerprint is not known yet. */
  private readonly unboundRejections = new Map<string, Map<string, GoCooldown>>()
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
      this.unboundRejections.delete(ref)
    }
  }

  /** Fence an older credential read without discarding the last verified state. */
  invalidate(ref: string): void {
    this.versions.set(ref, ++this.epoch)
    this.unboundRejections.delete(ref)
    this.pruneVersions(ref)
  }

  /** Drop one ref's cooldown binding; a key shared with other accounts keeps its cooldown. */
  forget(ref: string, credentialChanged = true): void {
    this.versions.set(ref, ++this.epoch)
    this.unboundRejections.delete(ref)
    if (credentialChanged) {
      const previous = this.fingerprint(ref)
      this.credentials.delete(ref)
      this.attemptedKeys.delete(ref)
      if (previous !== undefined) this.release(previous)
    } else {
      // A manual selection clears the rejection of the key it points at now.
      const current = this.fingerprint(ref)
      if (current !== undefined) this.rejections.delete(current)
    }
    this.pruneVersions(ref)
  }

  /** Remove a fingerprint's cooldown once no tracked ref still points at it. */
  private release(fingerprint: string): void {
    for (const [ref, credential] of this.credentials) {
      if (ref !== undefined && credential.state === 'configured' && credential.fingerprint === fingerprint) return
    }
    for (const candidate of this.attemptedKeys.values()) if (candidate === fingerprint) return
    this.rejections.delete(fingerprint)
  }

  publish(ref: string, version: number, result: { key: string } | 'unavailable' | 'unknown'): void {
    if (this.versions.get(ref) !== version) return
    const previousKey = this.fingerprint(ref)
    const next: CredentialState = typeof result === 'string' ? { state: result } : { state: 'configured', fingerprint: credentialFingerprint(result.key) }
    if (previousKey !== undefined && next.state !== 'unknown'
      && (next.state !== 'configured' || next.fingerprint !== previousKey)) {
      this.versions.set(ref, ++this.epoch)
      this.credentials.delete(ref)
      this.attemptedKeys.delete(ref)
      this.unboundRejections.delete(ref)
      this.release(previousKey)
    }
    this.credentials.set(ref, next)
    if (next.state === 'configured') this.adopt(ref, next.fingerprint)
  }

  private fingerprint(ref: string): string | undefined {
    const credential = this.credentials.get(ref)
    return credential?.state === 'configured' ? credential.fingerprint : this.attemptedKeys.get(ref)
  }

  /** Move fallback cooldowns onto the fingerprint once the key becomes known. */
  private adopt(ref: string, fingerprint: string): void {
    const pending = this.unboundRejections.get(ref)
    if (pending === undefined) return
    this.unboundRejections.delete(ref)
    const now = Date.now()
    const gateways = this.rejections.get(fingerprint) ?? new Map<string, GoCooldown>()
    for (const [gateway, cooldown] of pending) {
      if (cooldown.until <= now) continue
      const existing = gateways.get(gateway)
      gateways.set(gateway, mergeCooldown(existing && existing.until > now ? existing : undefined, cooldown))
    }
    if (gateways.size > 0) this.rejections.set(fingerprint, gateways)
  }

  noteAttemptKey(ref: string, version: number, fingerprint: string): void {
    if (this.versions.get(ref) !== version) return
    this.attemptedKeys.set(ref, fingerprint)
    this.adopt(ref, fingerprint)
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
    const key = this.source === 'go' ? fingerprint : undefined
    const bound = key === undefined ? undefined : this.rejections.get(key)?.get(gateway)
    const pending = this.unboundRejections.get(ref)?.get(gateway)
    const active = (value: GoCooldown | undefined): GoCooldown | undefined =>
      value !== undefined && value.until > now ? value : undefined
    const current = active(bound)
    const fallback = active(pending)
    return current === undefined ? fallback : fallback === undefined ? current : mergeCooldown(current, fallback)
  }

  remember(ref: string, version: number, gateway: string, ttlMs: number, reason: GoCooldown['reason']): void {
    if (this.versions.get(ref) !== version) return
    const now = Date.now()
    this.pruneExpired(now)
    const next = { until: now + ttlMs, reason }
    if (this.source === 'free') {
      const gateways = this.unboundRejections.get(ref) ?? new Map<string, GoCooldown>()
      gateways.set(gateway, next)
      this.unboundRejections.set(ref, gateways)
      return
    }
    const fingerprint = this.fingerprint(ref)
    if (fingerprint === undefined) {
      const gateways = this.unboundRejections.get(ref) ?? new Map<string, GoCooldown>()
      gateways.set(gateway, mergeCooldown(gateways.get(gateway), next))
      this.unboundRejections.set(ref, gateways)
      return
    }
    this.adopt(ref, fingerprint)
    const gateways = this.rejections.get(fingerprint) ?? new Map<string, GoCooldown>()
    gateways.set(gateway, mergeCooldown(gateways.get(gateway), next))
    this.rejections.set(fingerprint, gateways)
  }

  private pruneExpired(now: number): void {
    for (const records of [this.rejections, this.unboundRejections]) {
      for (const [key, gateways] of records) {
        for (const [url, { until }] of gateways) if (now >= until) gateways.delete(url)
        if (gateways.size === 0) records.delete(key)
      }
    }
  }
}
