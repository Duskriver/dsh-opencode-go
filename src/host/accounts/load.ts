import type { GoUsage } from '../../shared/contracts.ts'
import { USAGE_WINDOWS } from '../../shared/contracts.ts'

const ACTIVE_MS = 5 * 60_000
const QUOTA_FRESH_MS = 2 * 60_000

// Counts describe work in this host process. Idle sticky bindings don't consume capacity.
export class AccountLoadTracker {
  private readonly requests = new Map<string, number>()
  private readonly recent = new Map<string, { ref: string; at: number }>()
  private readonly quotas = new Map<string, { usage: GoUsage; at: number }>()
  private previous?: string

  reserve(ref: string, session?: string): () => void {
    this.requests.set(ref, this.inFlight(ref) + 1)
    if (session) this.recent.set(session, { ref, at: Date.now() })
    this.previous = ref
    return () => {
      const count = this.inFlight(ref) - 1
      if (count > 0) this.requests.set(ref, count)
      else this.requests.delete(ref)
    }
  }

  private inFlight(ref: string) { return this.requests.get(ref) ?? 0 }

  removeSession(id: string) { this.recent.delete(id) }
  invalidate(ref: string) { this.quotas.delete(ref) }
  update(ref: string, usage: GoUsage) { this.quotas.set(ref, { usage, at: Date.now() }) }

  private pressure(ref: string, now: number): number | undefined {
    const snapshot = this.quotas.get(ref)
    if (!snapshot || now - snapshot.at >= QUOTA_FRESH_MS) return undefined
    const windows = USAGE_WINDOWS.map(key => snapshot.usage[key]).filter(row => Date.parse(row.resetsAt) > now)
    return windows.length ? Math.max(...windows.map(row => row.status === 'rate-limited' ? 100 : row.percent)) : undefined
  }

  hasFreshQuota(ref: string, now = Date.now()): boolean {
    const snapshot = this.quotas.get(ref)
    return snapshot !== undefined && now - snapshot.at < QUOTA_FRESH_MS
  }

  exhaustedUntil(ref: string, now = Date.now()): number | undefined {
    const snapshot = this.quotas.get(ref)
    if (!snapshot || this.pressure(ref, now) !== 100) return undefined
    const resets = USAGE_WINDOWS.map(key => snapshot.usage[key])
      .filter(row => Date.parse(row.resetsAt) > now && (row.status === 'rate-limited' || row.percent >= 100))
      .map(row => Date.parse(row.resetsAt))
    if (!resets.length) return undefined
    return Math.min(Math.max(...resets), snapshot.at + QUOTA_FRESH_MS)
  }

  exhausted(ref: string, now = Date.now()): boolean {
    return this.pressure(ref, now) === 100
  }

  snapshot(refs: readonly string[], now = Date.now()) {
    const counts = new Map<string, number>()
    for (const [id, { ref, at }] of this.recent) {
      if (now - at >= ACTIVE_MS) this.recent.delete(id)
      else counts.set(ref, (counts.get(ref) ?? 0) + 1)
    }
    return refs.map(ref => ({ inFlight: this.inFlight(ref), sessions: counts.get(ref) ?? 0 }))
  }

  order(refs: readonly string[], now = Date.now()): string[] {
    const start = this.previous ? refs.indexOf(this.previous) + 1 : 0
    const rotated = [...refs.slice(start), ...refs.slice(0, start)]
    const loads = this.snapshot(rotated, now)
    const ranked = rotated.map((ref, i) => ({ ref, ...loads[i]!, pressure: this.pressure(ref, now) }))
    // A partial set of quota readings (e.g. just the sidebar) must not bias selection.
    const compareQuota = ranked.every(row => row.pressure !== undefined)
    return ranked.sort((a, b) => a.inFlight - b.inFlight || a.sessions - b.sessions
      || (compareQuota ? a.pressure! - b.pressure! : 0)).map(row => row.ref)
  }
}
