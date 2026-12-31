import type { RouteAttempt, RouteChange, RouteSession } from '../../shared/routes.ts'
import { ACTIVE_MS } from './load.ts'

interface Activity {
  at: number
  last: RouteAttempt
  active: Set<RouteAttempt>
}

// Track actual dispatches separately from the sticky account. Multiple requests
// can overlap in the same session, including temporary rate-limit failovers.
export class RouteActivity {
  private readonly recent = new Map<string, Activity>()
  private changes: RouteChange[] = []
  constructor(private readonly link: (id: string, parent: string) => void) {}

  private readonly labels = new Map<string, Pick<RouteSession, 'title' | 'parent'>>()

  // Only retain display metadata, never session events or prompt text.
  describe(id: string, parent?: string, title?: unknown) {
    const label = typeof title === 'string' ? title.trim().slice(0, 160) : undefined
    const ancestor = parent && parent !== id && parent.length <= 512 ? parent : undefined
    if ((!label && !ancestor) || !id || id.length > 512) return
    if (ancestor) this.link(id, ancestor)
    const previous = this.labels.get(id)
    this.labels.delete(id)
    this.labels.set(id, { title: label || previous?.title, parent: ancestor ?? previous?.parent })
    if (this.labels.size > 4096) this.labels.delete(this.labels.keys().next().value!)
  }

  begin(id: string, attempt: RouteAttempt): () => void {
    const now = Date.now()
    this.prune(now)
    const row = this.recent.get(id) ?? { active: new Set<RouteAttempt>(), last: attempt, at: now }
    row.last = attempt
    row.active.add(attempt)
    this.recent.set(id, row)
    return () => {
      row.active.delete(attempt)
      row.at = Date.now()
    }
  }

  record(change: RouteChange) {
    if (change.fromRef === change.toRef || change.id.length > 512) return
    this.changes.unshift(change)
    if (this.changes.length > 50) this.changes.pop()
  }

  remove(id: string) {
    this.recent.delete(id)
    this.labels.delete(id)
    this.changes = this.changes.filter(item => item.id !== id)
  }

  private prune(now: number) {
    for (const [id, row] of this.recent) {
      if (!row.active.size && now - row.at >= ACTIVE_MS) this.recent.delete(id)
    }
  }

  snapshot(explicit: Iterable<string>) {
    this.prune(Date.now())
    const sessions: RouteSession[] = []
    for (const id of new Set([...explicit, ...this.recent.keys()])) {
      const row = this.recent.get(id)
      sessions.push({ id, ...this.labels.get(id), last: row?.last, active: row ? [...row.active] : [] })
    }
    return { sessions, changes: [...this.changes] }
  }
}
