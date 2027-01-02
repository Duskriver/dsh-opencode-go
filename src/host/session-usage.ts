import { type Context } from '@deepseek-ai/cordis'
import { type Session, type SessionEvent, type SessionLogOffset, type SessionStore } from '@deepseek-ai/dsh-session'
import { RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { requireHostOwner } from './rpc-auth.ts'
import { parseSessionUsageReport, type SessionUsageBranchCategory, type SessionUsageBranchMode, type SessionUsageBranchRow, type SessionUsageBranchStatus, type SessionUsageReport, type SessionUsageTaskStatus } from '../shared/contracts.ts'
import {
  VALID_MODES,
  addBucket,
  applyEvent,
  assistantIdentity,
  buildGaps,
  compactionIdentity,
  emptyBucket,
  emptyFacts,
  emptyGaps,
  finalizeBucket,
  foldEventsIntoFacts,
  isValidUsageText,
  normalizeEventTime,
  parseCatalogEvent,
  recordSummaryGaps,
  sanitizeText,
  summarizeFacts,
  type CatalogChildFact,
  type DescriptorFact,
  type MutableBucket,
  type SessionFacts,
  type SessionModelPrice,
  type SessionUsageEvent,
  type TeamTaskFact,
} from './session-usage-fold.ts'

export { summarizeSessionUsage } from './session-usage-fold.ts'
export type { SessionModelPrice, SessionUsageEvent } from './session-usage-fold.ts'

export interface PersistedSessionHeaderLike {
  readonly id?: string
  readonly parentSession?: string
  readonly origin?: string
  readonly createdAt?: number
}

export interface PersistedSessionStatLike {
  readonly header?: PersistedSessionHeaderLike
  readonly revision: unknown
}

export interface PersistedSessionReadResultLike {
  readonly events: readonly SessionUsageEvent[]
}

export interface PersistedSessionHandleLike {
  readonly id: string
  readonly header?: PersistedSessionHeaderLike
  readonly inheritedEventCount?: number
  read(offset?: number, length?: number): Promise<PersistedSessionReadResultLike | readonly SessionUsageEvent[]>
  close(): Promise<void> | void
}

export interface SessionPersistenceLike {
  readonly identity?: symbol
  stat(id: string): Promise<PersistedSessionStatLike | undefined>
  open(id: string, mode: 'read'): Promise<PersistedSessionHandleLike>
}

export interface SessionUsageOptions {
  sessions: () => SessionStore | undefined
  sessionPersistence?: () => SessionPersistenceLike | undefined
  priceOf?: (model: string) => SessionModelPrice | undefined
  now?: () => number
}

const MAX_TREE_DEPTH = 12
const MAX_TREE_SESSIONS = 256
const MAX_REPORT_BRANCHES = 64
const MAX_PERSISTED_CACHE_PER_SERVICE = 512
const MAX_PARENT_MAP = 4096

function isOwnEvent(session: { isOwnSeq?: (seq: never) => boolean }, seq: number): boolean {
  return typeof session.isOwnSeq === 'function' ? session.isOwnSeq(seq as never) : true
}

function pickMemberTask(tasks: readonly TeamTaskFact[]): TeamTaskFact | undefined {
  if (tasks.length === 0) return undefined
  const priority = (status: TeamTaskFact['status']): number =>
    status === 'in_progress' ? 3 : status === 'pending' ? 2 : status === 'completed' ? 1 : 0
  return [...tasks].sort((a, b) => priority(b.status) - priority(a.status) || b.order - a.order)[0]
}

interface PersistedFactsEntry {
  identity: symbol | undefined
  revision: unknown
  facts: SessionFacts
}

type LoadResult =
  | { status: 'ok'; facts: SessionFacts; live: boolean; running: boolean }
  | { status: 'corrupt' }
  | { status: 'unavailable' }

declare module '@deepseek-ai/cordis' {
  interface Events {
    'opencode-go/prices-ready'(): void
  }
}

function lruSet<K, V>(map: Map<K, V>, key: K, value: V, limit: number): void {
  if (map.has(key)) map.delete(key)
  map.set(key, value)
  if (map.size > limit) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) map.delete(oldest)
  }
}

function isCorruptOrUnsupportedError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const name = (error as { name?: unknown }).name
  return name === 'SessionPersistenceCorruptionError' || name === 'SessionFormatUnsupportedError'
}

export class GoSessionUsageService extends TypertRemoteService {
  private readonly liveCache = new WeakMap<Session, SessionFacts>()
  private readonly persistedCaches = new WeakMap<object, Map<string, PersistedFactsEntry>>()
  private readonly parentOf = new Map<string, string>()
  private readonly listeners = new Map<string, Set<() => void>>()
  private readonly lifetime = new AbortController()
  private readonly now: () => number

  constructor(ctx: Context, private readonly options: SessionUsageOptions) {
    super(ctx, 'opencodeGoSessionUsage')
    this.now = options.now ?? Date.now
    ctx.effect(() => () => this.lifetime.abort())
    ctx.on('session/event', (session, event) => {
      if (!isOwnEvent(session, event.seq)) return
      const type = String(event.type)
      if (type === 'assistant/message') {
        if (assistantIdentity(event)) this.notifyAncestors(session.id)
        return
      }
      if (type === 'compaction/summary') {
        if (compactionIdentity(event)) this.notifyAncestors(session.id)
        return
      }
      if (type === 'subagent/catalog') {
        const entry = parseCatalogEvent(event)
        if (entry && entry.mode !== 'external') this.recordParent(entry.childId, session.id)
        this.notifyAncestors(session.id)
        return
      }
      if (type === 'team/mode' || type === 'team/member' || type === 'team/task') {
        this.notifyAncestors(session.id)
        return
      }
      if (type === 'turn/start' || type === 'turn/end') {
        const parentId = this.parentOf.get(session.id)
          ?? (session.header?.origin === 'subagent' && typeof session.header.parentSession === 'string'
            ? session.header.parentSession : undefined)
        if (parentId) this.notifyAncestors(parentId)
      }
    })
    ctx.on('session/created', session => {
      const header = session.header
      if (header?.origin === 'subagent' && typeof header.parentSession === 'string' && header.parentSession.length > 0) {
        this.recordParent(session.id, header.parentSession)
      }
      this.notifyAncestors(session.id)
    })
    ctx.on('session/disposed', session => {
      this.notifyAncestors(session.id)
    })
    ctx.on('opencode-go/prices-ready', () => {
      for (const listeners of this.listeners.values()) for (const notify of listeners) notify()
    })
  }

  private recordParent(childId: string, parentId: string): void {
    if (!childId || !parentId || childId === parentId) return
    lruSet(this.parentOf, childId, parentId, MAX_PARENT_MAP)
  }

  private notifyAncestors(startId: string): void {
    let current: string | undefined = startId
    const seen = new Set<string>()
    for (let depth = 0; current && depth <= MAX_TREE_DEPTH + 4; depth++) {
      if (seen.has(current)) break
      seen.add(current)
      const listeners = this.listeners.get(current)
      if (listeners) for (const notify of listeners) notify()
      current = this.parentOf.get(current)
    }
  }

  changes(sessionId: string, signal: AbortSignal): AsyncIterable<string> {
    requireHostOwner(this.ctx, 'OpenCode Go usage updates require the host owner')
    return this.watch(sessionId, AbortSignal.any([signal, this.lifetime.signal]))
  }

  // A single pending invalidation covers any number of commits under backpressure.
  // Register before the initial frame so the first read and reconnect cannot miss a reply.
  private async *watch(id: string, signal: AbortSignal): AsyncIterable<string> {
    if (signal.aborted) return
    const listeners = this.listeners.get(id) ?? new Set<() => void>()
    this.listeners.set(id, listeners)
    let pending = true
    let wake: (() => void) | undefined
    const notify = () => { pending = true; wake?.() }
    const release = () => {
      if (listeners.delete(notify) && !listeners.size) this.listeners.delete(id)
      wake?.()
    }
    listeners.add(notify)
    signal.addEventListener('abort', release, { once: true })
    try {
      while (!signal.aborted) {
        if (!pending) {
          await new Promise<void>(resolve => { wake = resolve })
          wake = undefined
          continue
        }
        pending = false
        yield id
      }
    } finally {
      signal.removeEventListener('abort', release)
      release()
    }
  }

  private async loadLiveFacts(session: Session): Promise<SessionFacts> {
    const rawInherited = (session as { inheritedEventCount?: unknown }).inheritedEventCount
    const inherited = typeof rawInherited === 'number' && Number.isSafeInteger(rawInherited) && rawInherited >= 0
      ? rawInherited : 0
    let facts = this.liveCache.get(session)
    if (facts === undefined || facts.seq > session.seq) {
      facts = emptyFacts(inherited)
      this.liveCache.set(session, facts)
    }
    const end = session.seq
    if (end > facts.seq) {
      // Snapshot the upper bound before awaiting. Concurrent readers can cover the same range.
      const source = session as Session & {
        readEvents?: (from: SessionLogOffset, to: SessionLogOffset) => Promise<readonly SessionEvent[]>
      }
      const from = facts.seq as SessionLogOffset
      const events = source.readEvents ? await source.readEvents(from, end) : session.snapshotEvents(from, end)
      for (const event of events) {
        if (event.seq < facts.seq || !isOwnEvent(session, event.seq)) continue
        applyEvent(facts, {
          seq: event.seq,
          type: event.type,
          time: event.time,
          data: event.data,
        })
      }
      facts.seq = Math.max(facts.seq, end)
    }
    return facts
  }

  private async loadPersistedFacts(id: string): Promise<LoadResult> {
    const persistence = this.options.sessionPersistence?.()
    if (persistence === undefined) return { status: 'unavailable' }
    let stat: PersistedSessionStatLike | undefined
    try {
      stat = await persistence.stat(id)
    } catch (error) {
      return isCorruptOrUnsupportedError(error) ? { status: 'corrupt' } : { status: 'unavailable' }
    }
    if (stat === undefined) return { status: 'unavailable' }

    let cache = this.persistedCaches.get(persistence)
    if (!cache) {
      cache = new Map()
      this.persistedCaches.set(persistence, cache)
    }
    const cached = cache.get(id)
    if (cached && cached.identity === persistence.identity && stat.revision !== undefined && cached.revision === stat.revision) {
      lruSet(cache, id, cached, MAX_PERSISTED_CACHE_PER_SERVICE)
      return { status: 'ok', facts: cached.facts, live: false, running: false }
    }

    let handle: PersistedSessionHandleLike | undefined
    try {
      handle = await persistence.open(id, 'read')
      const inherited = typeof handle.inheritedEventCount === 'number'
        && Number.isSafeInteger(handle.inheritedEventCount)
        && handle.inheritedEventCount >= 0
        ? handle.inheritedEventCount : 0
      const readResult = await handle.read(inherited)
      const events = Array.isArray(readResult) ? readResult : (readResult as PersistedSessionReadResultLike).events
      const facts = foldEventsIntoFacts(events, inherited)
      lruSet(cache, id, { identity: persistence.identity, revision: stat.revision, facts }, MAX_PERSISTED_CACHE_PER_SERVICE)
      return { status: 'ok', facts, live: false, running: false }
    } catch (error) {
      return isCorruptOrUnsupportedError(error) ? { status: 'corrupt' } : { status: 'unavailable' }
    } finally {
      if (handle !== undefined) {
        try {
          await handle.close()
        } catch {
          // Closing a read handle must not fail report generation.
        }
      }
    }
  }

  private async loadNode(id: string, sessions: SessionStore | undefined): Promise<LoadResult> {
    const live = sessions?.get(id as never)
    if (live !== undefined) {
      const facts = await this.loadLiveFacts(live)
      const running = facts.inTurn || (live as { status?: unknown }).status === 'running'
      return { status: 'ok', facts, live: true, running }
    }
    return this.loadPersistedFacts(id)
  }

  private discoverDirectChildren(
    parentId: string,
    facts: SessionFacts,
    liveChildrenByParent: Map<string, Session[]>,
  ): CatalogChildFact[] {
    const merged = new Map<string, CatalogChildFact>()
    for (const entry of facts.catalog.values()) {
      merged.set(entry.childId, entry)
    }
    for (const liveChild of liveChildrenByParent.get(parentId) ?? []) {
      if (merged.has(liveChild.id)) continue
      merged.set(liveChild.id, {
        childId: liveChild.id,
        childCreatedAt: liveChild.header?.createdAt ?? 0,
        mode: 'unknown',
      })
    }
    return [...merged.values()]
  }

  private indexLiveSubagents(sessions: SessionStore | undefined): Map<string, Session[]> {
    const byParent = new Map<string, Session[]>()
    if (!sessions || typeof sessions.list !== 'function') return byParent
    for (const session of sessions.list()) {
      const header = session.header
      if (header?.origin !== 'subagent') continue
      const parentId = header.parentSession
      if (!isValidUsageText(session.id, 512) || !isValidUsageText(parentId, 512)) continue
      this.recordParent(session.id, parentId)
      const list = byParent.get(parentId)
      if (list) list.push(session)
      else byParent.set(parentId, [session])
    }
    return byParent
  }

  async read(sessionId: string): Promise<SessionUsageReport> {
    requireHostOwner(this.ctx, 'OpenCode Go usage updates require the host owner', { allowInProcess: true })
    if (!isValidUsageText(sessionId, 512)) {
      throw new RemoteError('gateway/bad-request', 'Invalid OpenCode Go session id', {})
    }
    const sessions = this.options.sessions()
    const persistence = this.options.sessionPersistence?.()
    if (sessions === undefined && persistence === undefined) {
      throw new RemoteError('gateway/internal', 'The session store is unavailable in this deployment', {})
    }

    const rootLoaded = await this.loadNode(sessionId, sessions)
    if (rootLoaded.status === 'unavailable') {
      throw new RemoteError('gateway/bad-request', 'Unknown OpenCode Go session', {})
    }
    if (rootLoaded.status === 'corrupt') {
      throw new RemoteError('gateway/internal', 'Session log is unreadable or unsupported', {})
    }

    const rootFacts = rootLoaded.facts
    const priceOf = this.options.priceOf
    const rootSummary = summarizeFacts(rootFacts, priceOf)
    const liveChildrenByParent = this.indexLiveSubagents(sessions)

    const gapAcc = emptyGaps()
    recordSummaryGaps(gapAcc, rootSummary)

    const taskTotal = emptyBucket()
    addBucket(taskTotal, rootSummary.total)
    const taskCompaction = emptyBucket()
    addBucket(taskCompaction, rootSummary.compaction)

    const teamTotal = emptyBucket()
    let teamMembers = 0
    let teamSessions = 0

    const subagentsTotal = emptyBucket()
    let subagentBranches = 0
    let subagentSessions = 0

    const visited = new Set<string>([sessionId])
    let totalSessions = 1
    let treeTruncated = false

    const hasActiveTeamTasks = [...rootFacts.team.tasks.values()].some(task => task.status !== 'deleted')
    const teamActive = rootFacts.team.enabled === true
      || (rootFacts.team.enabled === undefined && (hasActiveTeamTasks || rootFacts.team.members.size > 0))
    const tasksByOwner = new Map<string, TeamTaskFact[]>()
    if (teamActive) {
      for (const task of rootFacts.team.tasks.values()) {
        if (task.status === 'deleted' || !task.ownerId) continue
        const list = tasksByOwner.get(task.ownerId)
        if (list) list.push(task)
        else tasksByOwner.set(task.ownerId, [task])
      }
    }

    const visitSubtree = async (
      child: CatalogChildFact,
      depth: number,
    ): Promise<{
      own: MutableBucket
      subtree: MutableBucket
      compaction: MutableBucket
      sessionsCount: number
      descendantCount: number
      status: SessionUsageBranchStatus
      descriptor?: DescriptorFact
      mode: SessionUsageBranchMode
    }> => {
      const own = emptyBucket()
      const subtree = emptyBucket()
      const compaction = emptyBucket()

      if (child.mode === 'external') {
        own.costComplete = false
        subtree.costComplete = false
        gapAcc.externalSubagent++
        return { own, subtree, compaction, sessionsCount: 0, descendantCount: 0, status: 'external', mode: 'external' }
      }

      if (visited.has(child.childId)) {
        return { own, subtree, compaction, sessionsCount: 0, descendantCount: 0, status: 'inactive', mode: child.mode }
      }
      if (totalSessions >= MAX_TREE_SESSIONS) {
        own.costComplete = false
        subtree.costComplete = false
        gapAcc.truncated++
        treeTruncated = true
        return { own, subtree, compaction, sessionsCount: 0, descendantCount: 0, status: 'missing', mode: child.mode }
      }

      visited.add(child.childId)
      const loaded = await this.loadNode(child.childId, sessions)
      if (loaded.status !== 'ok') {
        own.costComplete = false
        subtree.costComplete = false
        if (loaded.status === 'corrupt') gapAcc.sessionCorrupt++
        else gapAcc.sessionUnavailable++
        return { own, subtree, compaction, sessionsCount: 0, descendantCount: 0, status: 'missing', mode: child.mode }
      }

      totalSessions++
      const summary = summarizeFacts(loaded.facts, priceOf)
      recordSummaryGaps(gapAcc, summary)
      addBucket(own, summary.total)
      addBucket(subtree, summary.total)
      addBucket(compaction, summary.compaction)

      let sessionsCount = 1
      let descendantCount = 0

      const grandchildren = this.discoverDirectChildren(child.childId, loaded.facts, liveChildrenByParent)
      for (const grand of grandchildren) {
        if (grand.mode !== 'external') this.recordParent(grand.childId, child.childId)
      }

      if (grandchildren.length > 0) {
        if (depth >= MAX_TREE_DEPTH) {
          subtree.costComplete = false
          gapAcc.truncated += grandchildren.length
          treeTruncated = true
        } else {
          for (const grand of grandchildren) {
            if (grand.mode !== 'external' && visited.has(grand.childId)) continue
            const sub = await visitSubtree(grand, depth + 1)
            addBucket(subtree, sub.subtree)
            addBucket(compaction, sub.compaction)
            sessionsCount += sub.sessionsCount
            descendantCount += sub.sessionsCount > 0 ? sub.sessionsCount : 1
          }
        }
      }

      const mode: SessionUsageBranchMode = child.mode !== 'unknown'
        ? child.mode
        : loaded.facts.descriptor?.mode && VALID_MODES.has(loaded.facts.descriptor.mode)
          ? loaded.facts.descriptor.mode as SessionUsageBranchMode
          : 'unknown'

      return {
        own,
        subtree,
        compaction,
        sessionsCount,
        descendantCount,
        status: loaded.running ? 'running' : 'inactive',
        descriptor: loaded.facts.descriptor,
        mode,
      }
    }

    const directChildren = this.discoverDirectChildren(sessionId, rootFacts, liveChildrenByParent)
    for (const child of directChildren) {
      if (child.mode !== 'external') this.recordParent(child.childId, sessionId)
    }

    const allBranches: SessionUsageBranchRow[] = []
    for (const child of directChildren) {
      const sub = await visitSubtree(child, 1)
      const ownerTasks = tasksByOwner.get(child.childId)
      const isTeamMember = teamActive && (
        sub.mode === 'continuable'
        || rootFacts.team.members.has(child.childId)
        || (ownerTasks !== undefined && ownerTasks.length > 0)
      )
      const category: SessionUsageBranchCategory = isTeamMember ? 'team' : 'subagent'

      // Fold every visited branch into category & task totals BEFORE slicing to MAX_REPORT_BRANCHES.
      addBucket(taskTotal, sub.subtree)
      addBucket(taskCompaction, sub.compaction)
      if (category === 'team') {
        teamMembers++
        teamSessions += sub.sessionsCount
        addBucket(teamTotal, sub.subtree)
      } else {
        subagentBranches++
        subagentSessions += sub.sessionsCount
        addBucket(subagentsTotal, sub.subtree)
      }

      const memberInfo = rootFacts.team.members.get(child.childId)
      const name = sanitizeText(child.name ?? memberInfo?.name, 256)
      const label = sanitizeText(child.label ?? sub.descriptor?.label ?? memberInfo?.description, 256)
      const pickedTask = ownerTasks ? pickMemberTask(ownerTasks) : undefined
      const taskStatus: SessionUsageTaskStatus | undefined = pickedTask && pickedTask.status !== 'deleted'
        ? pickedTask.status : undefined
      const taskTitle = pickedTask ? sanitizeText(pickedTask.subject, 256) : undefined

      allBranches.push({
        sessionId: child.childId,
        ...(name === undefined ? {} : { name }),
        ...(label === undefined ? {} : { label }),
        mode: sub.mode,
        category,
        status: sub.status,
        ...(taskStatus === undefined ? {} : { taskStatus }),
        ...(taskTitle === undefined ? {} : { taskTitle }),
        descendantCount: sub.descendantCount,
        own: finalizeBucket(sub.own),
        subtree: finalizeBucket(sub.subtree),
        compaction: finalizeBucket(sub.compaction),
      })
    }

    const sortedBranches = [...allBranches].sort((left, right) => right.subtree.tokens - left.subtree.tokens
      || right.subtree.requests - left.subtree.requests
      || left.sessionId.localeCompare(right.sessionId))
    const branches = sortedBranches.length > MAX_REPORT_BRANCHES
      ? sortedBranches.slice(0, MAX_REPORT_BRANCHES)
      : sortedBranches

    if (treeTruncated || gapAcc.externalSubagent > 0 || gapAcc.sessionUnavailable > 0 || gapAcc.sessionCorrupt > 0) {
      taskTotal.costComplete = false
    }

    const mainAssistant = finalizeBucket(rootSummary.assistant)
    const mainCompaction = finalizeBucket(rootSummary.compaction)
    const mainTotal = finalizeBucket(rootSummary.total)
    const finalTaskTotal = finalizeBucket(taskTotal)
    const finalTaskCompaction = finalizeBucket(taskCompaction)
    const gaps = buildGaps(gapAcc)

    const report: SessionUsageReport = {
      sessionId,
      generatedAt: normalizeEventTime(this.now()),
      ...(rootSummary.startedAt === undefined ? {} : { startedAt: rootSummary.startedAt }),
      requests: mainTotal.requests,
      turns: rootSummary.turnCount,
      totals: {
        requests: mainTotal.requests,
        inputTokens: mainTotal.inputTokens,
        outputTokens: mainTotal.outputTokens,
        cacheReadTokens: mainTotal.cacheReadTokens,
        cacheWriteTokens: mainTotal.cacheWriteTokens,
        reasoningTokens: mainTotal.reasoningTokens,
        tokens: mainTotal.tokens,
      },
      byModel: rootSummary.byModel,
      byTurn: rootSummary.byTurn,
      ...(mainTotal.costMicroCents === undefined ? {} : { costMicroCents: mainTotal.costMicroCents }),
      ...(mainTotal.peakExtraMicroCents === undefined ? {} : { peakExtraMicroCents: mainTotal.peakExtraMicroCents }),
      costComplete: mainTotal.costComplete,
      main: {
        assistant: mainAssistant,
        compaction: mainCompaction,
        total: mainTotal,
      },
      task: {
        total: finalTaskTotal,
        compaction: finalTaskCompaction,
        sessions: totalSessions,
        branchCount: directChildren.length,
      },
      ...(teamMembers > 0 ? {
        team: {
          members: teamMembers,
          sessions: teamSessions,
          total: finalizeBucket(teamTotal),
        },
      } : {}),
      ...(subagentBranches > 0 ? {
        subagents: {
          branches: subagentBranches,
          sessions: subagentSessions,
          total: finalizeBucket(subagentsTotal),
        },
      } : {}),
      branches,
      gaps,
    }
    return parseSessionUsageReport(report)
  }
}
