import type { GoUsage } from '../../shared/contracts.ts'
import { USAGE_WINDOWS } from '../../shared/contracts.ts'

export const ACTIVE_MS = 5 * 60_000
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

  private monthlyUsed(ref: string, now: number): number | undefined {
    const snapshot = this.quotas.get(ref)
    if (!snapshot || now - snapshot.at >= QUOTA_FRESH_MS) return undefined
    const month = snapshot.usage.monthly
    return Date.parse(month.resetsAt) > now ? month.percent : undefined
  }

  order(refs: readonly string[], now = Date.now(), free = false, paidBlocked?: ReadonlySet<string>): string[] {
    const start = this.previous ? refs.indexOf(this.previous) + 1 : 0
    const rotated = [...refs.slice(start), ...refs.slice(0, start)]
    const loads = this.snapshot(rotated, now)
    const ranked = rotated.map((ref, i) => {
      const pressure = this.pressure(ref, now)
      return {
        ref, ...loads[i]!, pressure, monthly: free ? this.monthlyUsed(ref, now) : undefined,
        exhausted: pressure === 100 || paidBlocked?.has(ref) === true,
      }
    })
    // A partial set of quota readings (e.g. just the sidebar) must not bias selection.
    const compareQuota = ranked.every(row => row.pressure !== undefined)
    const compareMonth = ranked.every(row => row.monthly !== undefined)
    // Keep live and recent load ahead of quota preferences, including on free requests.
    return ranked.sort((a, b) => a.inFlight - b.inFlight || a.sessions - b.sessions
      || (free ? Number(b.exhausted) - Number(a.exhausted) || (compareMonth ? b.monthly! - a.monthly! : 0)
        : compareQuota ? a.pressure! - b.pressure! : 0)).map(row => row.ref)
  }
}
