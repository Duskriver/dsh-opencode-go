import { AccountLoadTracker } from './load.ts'
import { createHash } from 'node:crypto'
import { assertBaseURL } from '../config.ts'
import { accountModeOf, accountsOf, enabledAccounts, type AccountSettings, type GoAccountSwitch, type AccountPoolStatus } from '../../shared/contracts.ts'

type CredentialState = { state: 'configured'; fingerprint?: string } | { state: 'unavailable' | 'unknown' }
export type GoCooldown = { until: number; reason: GoAccountSwitch['reason'] }
// Gateway URLs cannot contain a literal NUL. Use independent buckets so a
// quota rejection never overwrites a simultaneous shared credential/rate limit.
type QuotaScope = 'free' | 'paid'
const quotaBucket = (gateway: string, scope: QuotaScope) => gateway + '\0' + scope
const UNKNOWN: CredentialState = { state: 'unknown' }
const MAX_TRACKED_REFS = 64

const SEVERITY: Record<GoCooldown['reason'], number> = { 'rate-limit': 1, quota: 2, credential: 3 }

export function credentialFingerprint(key: string): string {
  return createHash('sha256').update(key.trim()).digest('hex')
}

export function accountGateway(config: { baseURL: string }): string {
  return assertBaseURL(config.baseURL)
}

function mergeCooldown(current: GoCooldown | undefined, next: GoCooldown): GoCooldown {
  if (current === undefined) return next
  return {
    until: Math.max(current.until, next.until),
    reason: SEVERITY[next.reason] > SEVERITY[current.reason] ? next.reason : current.reason,
  }
}

export class GoAccountHealth {
  readonly load = new AccountLoadTracker()
  private epoch = 0
  private readonly versions = new Map<string, number>()
  private readonly credentials = new Map<string, CredentialState>()
  private readonly attemptedKeys = new Map<string, string>()
  private readonly rejections = new Map<string, Map<string, GoCooldown>>()
  private readonly unboundRejections = new Map<string, Map<string, GoCooldown>>()
  private roster = new Map<string, string>()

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
      const stale = this.fingerprints(ref)
      this.versions.delete(ref)
      this.credentials.delete(ref)
      this.attemptedKeys.delete(ref)
      this.unboundRejections.delete(ref)
      for (const fp of stale) this.release(fp)
    }
  }

  invalidate(ref: string): void {
    this.load.invalidate(ref)
    this.versions.set(ref, ++this.epoch)
    this.unboundRejections.delete(ref)
    const previous = this.fingerprints(ref)
    if (this.credentials.get(ref)?.state === 'configured') this.credentials.set(ref, { state: 'configured' })
    this.attemptedKeys.delete(ref)
    for (const fp of previous) this.release(fp)
    this.pruneVersions(ref)
  }

  forget(ref: string, credentialChanged = true): void {
    this.load.invalidate(ref)
    this.versions.set(ref, ++this.epoch)
    this.unboundRejections.delete(ref)
    const previous = this.fingerprints(ref)
    if (credentialChanged) {
      this.credentials.delete(ref)
      this.attemptedKeys.delete(ref)
      for (const fp of previous) this.release(fp)
    } else {
      for (const fp of previous) this.rejections.delete(fp)
    }
    this.pruneVersions(ref)
  }

  private release(fingerprint: string): void {
    for (const [ref, credential] of this.credentials) {
      if (ref !== undefined && credential.state === 'configured' && credential.fingerprint === fingerprint) return
    }
    for (const candidate of this.attemptedKeys.values()) if (candidate === fingerprint) return
    this.rejections.delete(fingerprint)
  }

  publish(ref: string, version: number, result: { key: string } | 'unavailable' | 'unknown'): void {
    if (this.versions.get(ref) !== version) return
    const existing = this.credentials.get(ref)
    const previousConfigured = existing?.state === 'configured' ? existing.fingerprint : undefined
    const previousAttempted = this.attemptedKeys.get(ref)
    const next: CredentialState = typeof result === 'string' ? { state: result } : { state: 'configured', fingerprint: credentialFingerprint(result.key) }
    const nextFingerprint = next.state === 'configured' ? next.fingerprint : undefined
    const changed = next.state !== 'unknown' && (
      (previousConfigured !== undefined && previousConfigured !== nextFingerprint)
      || (previousAttempted !== undefined && previousAttempted !== nextFingerprint)
    )
    if (changed) {
      this.load.invalidate(ref)
      this.versions.set(ref, ++this.epoch)
      this.credentials.delete(ref)
      this.attemptedKeys.delete(ref)
      this.unboundRejections.delete(ref)
      if (previousConfigured !== undefined && previousConfigured !== nextFingerprint) this.release(previousConfigured)
      if (previousAttempted !== undefined && previousAttempted !== nextFingerprint && previousAttempted !== previousConfigured) {
        this.release(previousAttempted)
      }
    }
    this.credentials.set(ref, next)
    if (next.state !== 'unknown') this.attemptedKeys.delete(ref)
    if (next.state === 'configured' && next.fingerprint !== undefined) this.adopt(ref, next.fingerprint)
  }

  hasKey(ref: string, key: string) { return this.fingerprint(ref) === credentialFingerprint(key) }

  private fingerprint(ref: string): string | undefined {
    const attempted = this.attemptedKeys.get(ref)
    if (attempted !== undefined) return attempted
    const credential = this.credentials.get(ref)
    return credential?.state === 'configured' ? credential.fingerprint : undefined
  }

  private fingerprints(ref: string): string[] {
    const seen = new Set<string>()
    const attempted = this.attemptedKeys.get(ref)
    if (attempted !== undefined) seen.add(attempted)
    const credential = this.credentials.get(ref)
    if (credential?.state === 'configured' && credential.fingerprint !== undefined) seen.add(credential.fingerprint)
    return [...seen]
  }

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

  pool(settings: AccountSettings): AccountPoolStatus {
    const list = accountsOf(settings)
    const enabled = new Set(enabledAccounts(settings).map(account => account.apiKeyEnv))
    const canonical = new Map<string, string>()
    for (const preferConfigured of [true, false]) {
      for (const account of list) {
        if (!enabled.has(account.apiKeyEnv)) continue
        const ref = account.apiKeyEnv
        if ((this.credentialState(ref) === 'configured') !== preferConfigured) continue
        const fingerprint = this.fingerprint(ref)
        if (fingerprint !== undefined && !canonical.has(fingerprint)) canonical.set(fingerprint, ref)
      }
    }
    const eligibleRefs: string[] = []
    const accounts = list.map(account => {
      const ref = account.apiKeyEnv
      const state = this.credentialState(ref)
      const fingerprint = this.fingerprint(ref)
      const disabled = !enabled.has(ref)
      const duplicateOf = disabled || fingerprint === undefined || canonical.get(fingerprint) === ref
        ? undefined : canonical.get(fingerprint)
      if (!disabled && duplicateOf === undefined && state === 'configured') {
        eligibleRefs.push(ref)
      }
      return { ref, state, ...(duplicateOf === undefined ? {} : { duplicateOf }) }
    })
    return { accounts, eligibleRefs, configuredCount: eligibleRefs.length, ready: eligibleRefs.length > 0 }
  }

  canRoute(settings: AccountSettings, ref: string): boolean {
    const accounts = settings.accounts ?? []
    if (accountModeOf(settings) === 'single') {
      return this.credentialState(ref) !== 'unavailable'
        && accounts.some(account => account.id === settings.singleAccountId && account.apiKeyEnv === ref)
    }
    const index = accounts.findIndex(account => account.apiKeyEnv === ref)
    if (index < 0 || accounts[index]!.enabled === false || this.credentialState(ref) === 'unavailable') return false
    const key = this.fingerprint(ref)
    if (!key) return true
    const configured = this.credentialState(ref) === 'configured'
    return !accounts.some((row, i) => {
      if (i === index || row.enabled === false || this.fingerprint(row.apiKeyEnv) !== key) return false
      const otherConfigured = this.credentialState(row.apiKeyEnv) === 'configured'
      return otherConfigured !== configured ? otherConfigured : i < index
    })
  }

  // Unknown credentials are verified by the request executor, after known working keys.
  candidates(settings: AccountSettings, gateway: string, free = false): string[] {
    const refs = accountsOf(settings).map(account => account.apiKeyEnv).filter(ref => this.canRoute(settings, ref))
    return this.order(refs, gateway, Date.now(), free)
  }

  order(refs: readonly string[], gateway: string, now = Date.now(), free = false): string[] {
    // Go allowance readings are scheduling hints. Only the gateway can reject balance use.
    const tiers: [string[], string[], string[], string[]] = [[], [], [], []]
    const paidBlocked = new Set<string>()
    for (const ref of refs) {
      if (free && this.cooldown(ref, gateway, now, undefined, 'paid')?.reason === 'quota') paidBlocked.add(ref)
      const tier = this.cooldown(ref, gateway, now, undefined, free ? 'free' : 'paid') ? 3
        : !free && this.load.exhausted(ref, now) ? 2
          : this.credentialState(ref) === 'unknown' ? 1 : 0
      tiers[tier]!.push(ref)
    }
    return tiers.flatMap(group => group.length ? this.load.order(group, now, free, paidBlocked) : [])
  }

  poolCooldown(ref: string, gateway: string, now: number): (GoCooldown & { scope?: QuotaScope }) | undefined {
    const key = this.fingerprint(ref)
    const shared = this.activeCooldown(ref, gateway, now, key)
    if (shared) return shared
    const paid = this.activeCooldown(ref, quotaBucket(gateway, 'paid'), now, key)
    const free = this.activeCooldown(ref, quotaBucket(gateway, 'free'), now, key)
    if (paid && free) return { reason: 'quota', until: Math.min(paid.until, free.until) }
    if (paid) return { ...paid, scope: 'paid' }
    if (free) return { ...free, scope: 'free' }
  }

  cooldown(ref: string, gateway: string, now = Date.now(), fingerprint = this.fingerprint(ref), scope?: QuotaScope): GoCooldown | undefined {
    const buckets = scope ? [gateway, quotaBucket(gateway, scope)]
      : [gateway, quotaBucket(gateway, 'paid'), quotaBucket(gateway, 'free')]
    let current: GoCooldown | undefined
    for (const bucket of buckets) {
      const next = this.activeCooldown(ref, bucket, now, fingerprint)
      if (next) current = mergeCooldown(current, next)
    }
    return current
  }

  private activeCooldown(ref: string, gateway: string, now: number, key?: string): GoCooldown | undefined {
    const bound = key === undefined ? undefined : this.rejections.get(key)?.get(gateway)
    const pending = this.unboundRejections.get(ref)?.get(gateway)
    const active = (value: GoCooldown | undefined): GoCooldown | undefined =>
      value !== undefined && value.until > now ? value : undefined
    const current = active(bound)
    const fallback = active(pending)
    return current === undefined ? fallback : fallback === undefined ? current : mergeCooldown(current, fallback)
  }

  remember(
    ref: string, version: number, gateway: string, ttlMs: number, reason: GoCooldown['reason'],
    fingerprint = this.fingerprint(ref), now = Date.now(), scope?: QuotaScope,
  ): void {
    if (this.versions.get(ref) !== version) return
    if (reason === 'quota' && scope) gateway = quotaBucket(gateway, scope)
    this.pruneExpired(now)
    const next = { until: now + ttlMs, reason }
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
