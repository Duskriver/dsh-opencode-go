import type { Context } from '@deepseek-ai/cordis'
import type { Session, SessionEvent, SessionLogOffset, SessionStore } from '@deepseek-ai/dsh-session'
import { RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import {
  PROVIDER_ID,
  parseSessionUsageReport,
  type GoModelPrice,
  type SessionUsageModelRow,
  type SessionUsageReport,
  type SessionUsageTotals,
  type SessionUsageTurnRow,
} from '../shared/contracts.ts'
import {
  evaluateMultiplierBreakdown,
  type PriceMultiplier,
} from '../shared/pricing.ts'

export interface SessionModelPrice {
  price: GoModelPrice
  multipliers?: readonly PriceMultiplier[]
}

export interface SessionUsageEvent {
  seq: number
  type: string
  time: number
  data: unknown
}

export interface SessionUsageOptions {
  sessions: () => SessionStore | undefined
  priceOf?: (model: string) => SessionModelPrice | undefined
  now?: () => number
}

interface MutableTotals {
  requests: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  reasoningTokens: number
  tokens: number
}

interface MutableModel extends MutableTotals {
  provider: string
  model: string
  // Keep only billing inputs. Reprice historical calls when the catalog becomes available or changes.
  calls: { time: number; usage: NonNullable<ReturnType<typeof usageOf>> }[]
  quote?: { priceKey: string; count: number; microCents: number }
}

interface MutableTurn {
  turn: number
  requests: number
  tokens: number
}

interface SessionCache {
  seq: number
  startedAt?: number
  totals: MutableTotals
  models: Map<string, MutableModel>
  turns: Map<number, MutableTurn>
  turnCount: number
  priceOfModel?: (model: string) => SessionModelPrice | undefined
}

const MAX_BY_MODEL = 64
const MAX_BY_TURN = 100

function emptyTotals(): MutableTotals {
  return {
    requests: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
    tokens: 0,
  }
}

function usageOf(usage: unknown): {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  reasoningTokens: number
  tokens: number
} | undefined {
  if (!usage || typeof usage !== 'object' || Array.isArray(usage)) return undefined
  const row = usage as Record<string, unknown>
  const count = (value: unknown): number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0
  if (![row.inputTokens, row.outputTokens, row.cacheReadTokens ?? 0, row.cacheWriteTokens ?? 0]
    .every(value => typeof value === 'number' && count(value) === value)) return undefined
  const inputTokens = count(row.inputTokens)
  const outputTokens = count(row.outputTokens)
  const cacheReadTokens = count(row.cacheReadTokens)
  const cacheWriteTokens = count(row.cacheWriteTokens)
  const reasoningTokens = count(row.reasoningTokens)
  return {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    reasoningTokens,
    tokens: inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens,
  }
}

function eventIdentity(event: SessionUsageEvent): {
  provider: string
  model: string
  turn: number
  usage: ReturnType<typeof usageOf>
} | undefined {
  if (event.type !== 'assistant/message' || !event.data || typeof event.data !== 'object') return undefined
  const data = event.data as Record<string, unknown>
  const message = data.message
  if (!message || typeof message !== 'object') return undefined
  const source = (message as Record<string, unknown>).source
  if (!source || typeof source !== 'object') return undefined
  const modelSource = source as Record<string, unknown>
  if (modelSource.kind !== 'model' || modelSource.provider !== PROVIDER_ID) return undefined
  const model = typeof modelSource.model === 'string' ? modelSource.model : ''
  if (!model) return undefined
  const turn = typeof data.turn === 'number' && Number.isSafeInteger(data.turn) && data.turn >= 0 ? data.turn : 0
  return { provider: PROVIDER_ID, model, turn, usage: usageOf(data.usage) }
}

function applyEvent(cache: SessionCache, event: SessionUsageEvent): void {
  const identity = eventIdentity(event)
  if (!identity) return
  const usage = identity.usage
  const time = Number.isFinite(event.time) ? event.time : Date.now()
  cache.startedAt ??= time
  cache.totals.requests++
  const turn = cache.turns.get(identity.turn) ?? { turn: identity.turn, requests: 0, tokens: 0 }
  if (!cache.turns.has(identity.turn)) {
    cache.turns.set(identity.turn, turn)
    cache.turnCount++
  }
  turn.requests++
  if (usage) {
    cache.totals.inputTokens += usage.inputTokens
    cache.totals.outputTokens += usage.outputTokens
    cache.totals.cacheReadTokens += usage.cacheReadTokens
    cache.totals.cacheWriteTokens += usage.cacheWriteTokens
    cache.totals.reasoningTokens += usage.reasoningTokens
    cache.totals.tokens += usage.tokens
    turn.tokens += usage.tokens
  }
  const key = identity.provider + '\u0000' + identity.model
  let model = cache.models.get(key)
  if (!model) {
    model = { provider: identity.provider, model: identity.model, ...emptyTotals(), calls: [] }
    cache.models.set(key, model)
  }
  model.requests++
  if (!usage) return
  model.inputTokens += usage.inputTokens
  model.outputTokens += usage.outputTokens
  model.cacheReadTokens += usage.cacheReadTokens
  model.cacheWriteTokens += usage.cacheWriteTokens
  model.reasoningTokens += usage.reasoningTokens
  model.tokens += usage.tokens
  model.calls.push({ time, usage })
}

function priced(value: NonNullable<ReturnType<typeof usageOf>>, price: GoModelPrice): number {
  const input = value.inputTokens + value.cacheReadTokens + value.cacheWriteTokens
  let rate = price
  for (const tier of price.tiers ?? []) {
    if (input > tier.inputTokensAbove) rate = tier
  }
  const usd = (value.inputTokens * rate.input + value.cacheReadTokens * rate.cacheRead
    + value.cacheWriteTokens * rate.cacheWrite + value.outputTokens * rate.output) / 1_000_000
  return usd * 100_000_000
}

function modelQuote(model: MutableModel, rate: SessionModelPrice): number {
  const priceKey = JSON.stringify(rate)
  const quote = model.quote?.priceKey === priceKey ? model.quote : { priceKey, count: 0, microCents: 0 }
  for (; quote.count < model.calls.length; quote.count++) {
    const { time, usage } = model.calls[quote.count]!
    quote.microCents += priced(usage, rate.price) * evaluateMultiplierBreakdown(rate.multipliers, time).total
  }
  model.quote = quote
  return Math.round(quote.microCents)
}

function buildReport(cache: SessionCache, sessionId: string, generatedAt: number): SessionUsageReport {
  const totals: SessionUsageTotals = {
    requests: cache.totals.requests,
    inputTokens: cache.totals.inputTokens,
    outputTokens: cache.totals.outputTokens,
    cacheReadTokens: cache.totals.cacheReadTokens,
    cacheWriteTokens: cache.totals.cacheWriteTokens,
    reasoningTokens: cache.totals.reasoningTokens,
    tokens: cache.totals.tokens,
  }
  let costMicroCents = 0
  let costComplete = true
  let pricedModels = 0
  const costs = new Map<string, number | undefined>()
  for (const model of cache.models.values()) {
    if (model.calls.length < model.requests) costComplete = false
    const price = cache.priceOfModel?.(model.model)
    if (!price || model.calls.length === 0) {
      costComplete = false
      continue
    }
    pricedModels++
    const modelCost = modelQuote(model, price)
    costMicroCents += modelCost
    costs.set(model.model, modelCost)
  }
  const byModel: SessionUsageModelRow[] = [...cache.models.values()].sort((left, right) => right.tokens - left.tokens
    || left.model.localeCompare(right.model)).slice(0, MAX_BY_MODEL).map(model => {
    const modelCost = costs.get(model.model)
    return {
      provider: model.provider,
      model: model.model,
      requests: model.requests,
      inputTokens: model.inputTokens,
      outputTokens: model.outputTokens,
      cacheReadTokens: model.cacheReadTokens,
      cacheWriteTokens: model.cacheWriteTokens,
      reasoningTokens: model.reasoningTokens,
      tokens: model.tokens,
      ...(modelCost === undefined ? {} : { costMicroCents: modelCost }),
    }
  })
  const byTurn: SessionUsageTurnRow[] = [...cache.turns.values()]
    .sort((left, right) => left.turn - right.turn)
    .slice(-MAX_BY_TURN)
    .map(row => ({ ...row }))
  return {
    sessionId,
    generatedAt,
    ...(cache.startedAt === undefined ? {} : { startedAt: cache.startedAt }),
    requests: cache.totals.requests,
    turns: cache.turnCount,
    totals,
    byModel,
    byTurn,
    ...(cache.models.size === 0 || pricedModels === 0 ? {} : { costMicroCents }),
    costComplete,
  }
}

/**
 * Fold session events into the numeric Go usage summary shown below the composer.
 * Only the Go provider route is counted; inherited history and child sessions are
 * supplied by the caller, never parsed from message bodies.
 */
export function summarizeSessionUsage(
  sessionId: string,
  events: readonly SessionUsageEvent[],
  options: { priceOf?: (model: string) => SessionModelPrice | undefined; now?: () => number } = {},
): SessionUsageReport {
  const cache = {
    seq: events.at(-1)?.seq ?? -1,
    totals: emptyTotals(),
    models: new Map<string, MutableModel>(),
    turns: new Map<number, MutableTurn>(),
    turnCount: 0,
    priceOfModel: options.priceOf,
  } as SessionCache
  let previous: number | undefined
  for (const event of [...events].sort((left, right) => left.seq - right.seq)) {
    if (event.seq !== previous) applyEvent(cache, event)
    previous = event.seq
  }
  return buildReport(cache, sessionId, (options.now ?? Date.now)())
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    'opencode-go/prices-ready'(): void
  }
}

export class GoSessionUsageService extends TypertRemoteService {
  private readonly cache = new WeakMap<Session, SessionCache>()
  private readonly listeners = new Map<string, Set<() => void>>()
  private readonly lifetime = new AbortController()
  private readonly now: () => number

  constructor(ctx: Context, private readonly options: SessionUsageOptions) {
    super(ctx, 'opencodeGoSessionUsage')
    this.now = options.now ?? Date.now
    ctx.effect(() => () => this.lifetime.abort())
    ctx.on('session/event', (session, event) => {
      if (event.type !== 'assistant/message') return
      const listeners = this.listeners.get(session.id)
      if (listeners && eventIdentity(event)) for (const notify of listeners) notify()
    })
    ctx.on('session/created', session => {
      for (const notify of this.listeners.get(session.id) ?? []) notify()
    })
    ctx.on('opencode-go/prices-ready', () => {
      for (const listeners of this.listeners.values()) for (const notify of listeners) notify()
    })
  }

  changes(sessionId: string, signal: AbortSignal): AsyncIterable<string> {
    if (this.ctx.invocation?.peer.principal.kind !== 'owner') {
      throw new RemoteError('gateway/bad-request', 'OpenCode Go usage updates require the host owner', {})
    }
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

  async read(sessionId: string): Promise<SessionUsageReport> {
    // Direct in-process host calls have no Remote invocation; any RPC caller must be the owner.
    if (this.ctx.invocation !== undefined && this.ctx.invocation.peer.principal.kind !== 'owner') {
      throw new RemoteError('gateway/bad-request', 'OpenCode Go usage updates require the host owner', {})
    }
    if (typeof sessionId !== 'string' || sessionId.length === 0 || sessionId.length > 512) {
      throw new RemoteError('gateway/bad-request', 'Invalid OpenCode Go session id', {})
    }
    const sessions = this.options.sessions()
    if (sessions === undefined) {
      throw new RemoteError('gateway/internal', 'The session store is unavailable in this deployment', {})
    }
    const session = sessions.get(sessionId as never)
    if (session === undefined) {
      throw new RemoteError('gateway/bad-request', 'Unknown OpenCode Go session', {})
    }
    let cache = this.cache.get(session)
    if (cache === undefined || cache.seq > session.seq) {
      cache = {
        seq: 0,
        totals: emptyTotals(),
        models: new Map(),
        turns: new Map(),
        turnCount: 0,
        priceOfModel: this.options.priceOf,
      }
      this.cache.set(session, cache)
    }
    cache.priceOfModel = this.options.priceOf
    const end = session.seq
    if (end > cache.seq) {
      // Snapshot the upper bound before awaiting. Concurrent readers can cover the same range.
      const source = session as Session & {
        readEvents?: (from: SessionLogOffset, to: SessionLogOffset) => Promise<readonly SessionEvent[]>
      }
      const from = cache.seq as SessionLogOffset
      const events = source.readEvents ? await source.readEvents(from, end) : session.snapshotEvents(from, end)
      for (const event of events) {
        if (event.seq < cache.seq || !session.isOwnSeq(event.seq)) continue
        applyEvent(cache, {
          seq: event.seq,
          type: event.type,
          time: event.time,
          data: event.data,
        })
      }
      cache.seq = Math.max(cache.seq, end)
    }
    return parseSessionUsageReport(buildReport(cache, sessionId, this.now()))
  }
}
