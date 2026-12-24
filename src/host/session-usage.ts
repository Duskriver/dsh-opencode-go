import type { Context } from '@deepseek-ai/cordis'
import type { Session, SessionEvent, SessionLogOffset, SessionStore } from '@deepseek-ai/dsh-session'
import { RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import {
  PROVIDER_ID,
  parseSessionUsageReport,
  type GoModelPrice,
  type SessionUsageBranchCategory,
  type SessionUsageBranchMode,
  type SessionUsageBranchRow,
  type SessionUsageBranchStatus,
  type SessionUsageBucket,
  type SessionUsageGap,
  type SessionUsageGapKind,
  type SessionUsageModelRow,
  type SessionUsageReport,
  type SessionUsageTaskStatus,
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

type UsageCounts = Omit<SessionUsageTotals, 'requests'>

interface MutableTotals extends SessionUsageTotals {}

interface MutableQuote {
  priceKey: string
  count: number
  microCents: number
  peakExtraMicroCents: number
}

interface MutableCall {
  time: number
  usage: UsageCounts
}

interface MutableModel {
  provider: string
  model: string
  assistant: MutableTotals
  compaction: MutableTotals
  // Keep only billing inputs. Reprice historical calls when the catalog becomes available or changes.
  assistantCalls: MutableCall[]
  compactionCalls: MutableCall[]
  assistantQuote?: MutableQuote
  compactionQuote?: MutableQuote
}

interface MutableTurn {
  turn: number
  requests: number
  tokens: number
}

interface CatalogChildFact {
  childId: string
  childCreatedAt: number
  mode: SessionUsageBranchMode
  label?: string
  name?: string
}

interface DescriptorFact {
  mode?: string
  label?: string
}

interface TeamMemberFact {
  name?: string
  description?: string
}

type RawTaskStatus = SessionUsageTaskStatus | 'deleted'

interface TeamTaskFact {
  id: string
  revision: number
  subject: string
  status: RawTaskStatus
  ownerId?: string
  ownerName?: string
  order: number
}

interface TeamFacts {
  enabled?: boolean
  members: Map<string, TeamMemberFact>
  tasks: Map<string, TeamTaskFact>
  taskOrder: number
}

interface SessionFacts {
  seq: number
  startedAt?: number
  inTurn: boolean
  assistant: MutableTotals
  compaction: MutableTotals
  models: Map<string, MutableModel>
  turns: Map<number, MutableTurn>
  turnCount: number
  catalog: Map<string, CatalogChildFact>
  descriptor?: DescriptorFact
  team: TeamFacts
}

interface MutableBucket extends MutableTotals {
  costMicroCents: number
  peakExtraMicroCents: number
  hasPriced: boolean
  costComplete: boolean
}

interface GapAccumulator {
  unpricedModels: Map<string, number>
  missingUsage: number
  externalSubagent: number
  sessionUnavailable: number
  sessionCorrupt: number
  truncated: number
}

interface NodeSummary {
  assistant: MutableBucket
  compaction: MutableBucket
  total: MutableBucket
  byModel: SessionUsageModelRow[]
  byTurn: SessionUsageTurnRow[]
  turnCount: number
  startedAt?: number
  missingUsage: number
  unpricedModels: Map<string, number>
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

const MAX_BY_MODEL = 64
const MAX_BY_TURN = 100
const MAX_TREE_DEPTH = 12
const MAX_TREE_SESSIONS = 256
const MAX_REPORT_BRANCHES = 64
const MAX_REPORT_GAPS = 32
const MAX_PERSISTED_CACHE_PER_SERVICE = 512
const MAX_PARENT_MAP = 4096
const MAX_UNPRICED_DETAIL_GAPS = 10
const MAX_USAGE_INT = 8_640_000_000_000_000
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/

const VALID_MODES = new Set<string>(['one-shot', 'continuable', 'external', 'unknown'])
const VALID_TASK_STATUSES = new Set<string>(['pending', 'in_progress', 'completed', 'deleted'])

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

function emptyBucket(): MutableBucket {
  return {
    ...emptyTotals(),
    costMicroCents: 0,
    peakExtraMicroCents: 0,
    hasPriced: false,
    costComplete: true,
  }
}

function emptyFacts(seq = -1): SessionFacts {
  return {
    seq,
    inTurn: false,
    assistant: emptyTotals(),
    compaction: emptyTotals(),
    models: new Map(),
    turns: new Map(),
    turnCount: 0,
    catalog: new Map(),
    team: {
      members: new Map(),
      tasks: new Map(),
      taskOrder: 0,
    },
  }
}

function emptyGaps(): GapAccumulator {
  return {
    unpricedModels: new Map(),
    missingUsage: 0,
    externalSubagent: 0,
    sessionUnavailable: 0,
    sessionCorrupt: 0,
    truncated: 0,
  }
}

function isValidUsageText(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max && !CONTROL_CHARS_RE.test(value)
}

function sanitizeText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim()
  if (cleaned.length === 0) return undefined
  return cleaned.length > max ? cleaned.slice(0, max) : cleaned
}

function normalizeModelName(value: unknown): string | undefined {
  if (isValidUsageText(value, 512)) return value
  return sanitizeText(value, 512)
}

function normalizeEventTime(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= MAX_USAGE_INT) {
    return Math.trunc(value)
  }
  return Math.trunc(Date.now())
}

function isValidUsageInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= MAX_USAGE_INT
}

function clampUsageInt(value: number): number {
  if (Number.isNaN(value) || value <= 0) return 0
  if (!Number.isFinite(value) || value >= MAX_USAGE_INT) return MAX_USAGE_INT
  return Math.round(value)
}

function isOwnEvent(session: { isOwnSeq?: (seq: never) => boolean }, seq: number): boolean {
  return typeof session.isOwnSeq === 'function' ? session.isOwnSeq(seq as never) : true
}

function usageOf(usage: unknown): UsageCounts | undefined {
  if (!usage || typeof usage !== 'object' || Array.isArray(usage)) return undefined
  const row = usage as Record<string, unknown>
  const cacheReadRaw = row.cacheReadTokens ?? 0
  const cacheWriteRaw = row.cacheWriteTokens ?? 0
  if (!isValidUsageInt(row.inputTokens) || !isValidUsageInt(row.outputTokens)
    || !isValidUsageInt(cacheReadRaw) || !isValidUsageInt(cacheWriteRaw)) {
    return undefined
  }
  if (row.reasoningTokens !== undefined && row.reasoningTokens !== null && !isValidUsageInt(row.reasoningTokens)) {
    return undefined
  }
  const inputTokens = row.inputTokens
  const outputTokens = row.outputTokens
  const cacheReadTokens = cacheReadRaw
  const cacheWriteTokens = cacheWriteRaw
  const reasoningTokens = isValidUsageInt(row.reasoningTokens) ? row.reasoningTokens : 0
  const tokens = inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens
  if (!Number.isSafeInteger(tokens) || tokens > MAX_USAGE_INT) return undefined
  return {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    reasoningTokens,
    tokens,
  }
}

function addTotals(target: MutableTotals, usage: UsageCounts): void {
  target.inputTokens = clampUsageInt(target.inputTokens + usage.inputTokens)
  target.outputTokens = clampUsageInt(target.outputTokens + usage.outputTokens)
  target.cacheReadTokens = clampUsageInt(target.cacheReadTokens + usage.cacheReadTokens)
  target.cacheWriteTokens = clampUsageInt(target.cacheWriteTokens + usage.cacheWriteTokens)
  target.reasoningTokens = clampUsageInt(target.reasoningTokens + usage.reasoningTokens)
  target.tokens = clampUsageInt(target.tokens + usage.tokens)
}

function addBucket(target: MutableBucket, source: MutableBucket): void {
  target.requests = clampUsageInt(target.requests + source.requests)
  target.inputTokens = clampUsageInt(target.inputTokens + source.inputTokens)
  target.outputTokens = clampUsageInt(target.outputTokens + source.outputTokens)
  target.cacheReadTokens = clampUsageInt(target.cacheReadTokens + source.cacheReadTokens)
  target.cacheWriteTokens = clampUsageInt(target.cacheWriteTokens + source.cacheWriteTokens)
  target.reasoningTokens = clampUsageInt(target.reasoningTokens + source.reasoningTokens)
  target.tokens = clampUsageInt(target.tokens + source.tokens)
  if (source.hasPriced) {
    target.hasPriced = true
    target.costMicroCents += source.costMicroCents
    target.peakExtraMicroCents += source.peakExtraMicroCents
  }
  if (!source.costComplete) target.costComplete = false
}

function finalizeBucket(bucket: MutableBucket): SessionUsageBucket {
  const cost = bucket.hasPriced ? clampUsageInt(bucket.costMicroCents) : undefined
  const rawPeak = bucket.hasPriced ? clampUsageInt(bucket.peakExtraMicroCents) : 0
  const peak = cost !== undefined && rawPeak > 0 ? Math.min(cost, rawPeak) : undefined
  return {
    requests: clampUsageInt(bucket.requests),
    inputTokens: clampUsageInt(bucket.inputTokens),
    outputTokens: clampUsageInt(bucket.outputTokens),
    cacheReadTokens: clampUsageInt(bucket.cacheReadTokens),
    cacheWriteTokens: clampUsageInt(bucket.cacheWriteTokens),
    reasoningTokens: clampUsageInt(bucket.reasoningTokens),
    tokens: clampUsageInt(bucket.tokens),
    ...(cost === undefined ? {} : { costMicroCents: cost }),
    ...(peak === undefined ? {} : { peakExtraMicroCents: peak }),
    costComplete: bucket.costComplete,
  }
}

function assistantIdentity(event: SessionUsageEvent): {
  provider: string
  model: string
  turn: number
  usage: UsageCounts | undefined
} | undefined {
  if (event.type !== 'assistant/message' || !event.data || typeof event.data !== 'object') return undefined
  const data = event.data as Record<string, unknown>
  const message = data.message
  if (!message || typeof message !== 'object') return undefined
  const source = (message as Record<string, unknown>).source
  if (!source || typeof source !== 'object') return undefined
  const modelSource = source as Record<string, unknown>
  if (modelSource.kind !== 'model' || modelSource.provider !== PROVIDER_ID) return undefined
  const model = normalizeModelName(modelSource.model)
  if (!model) return undefined
  const turn = typeof data.turn === 'number' && Number.isSafeInteger(data.turn) && data.turn >= 0 ? data.turn : 0
  return { provider: PROVIDER_ID, model, turn, usage: usageOf(data.usage) }
}

function compactionIdentity(event: SessionUsageEvent): {
  provider: string
  model: string
  usage: UsageCounts | undefined
} | undefined {
  if (event.type !== 'compaction/summary' || !event.data || typeof event.data !== 'object') return undefined
  const data = event.data as Record<string, unknown>
  if (data.provider !== PROVIDER_ID) return undefined
  const model = normalizeModelName(data.model)
  if (!model) return undefined
  const usage = usageOf(data.usage)
  if (data.llmStreamCall !== true && usage === undefined) return undefined
  return { provider: PROVIDER_ID, model, usage }
}

function parseCatalogEvent(event: SessionUsageEvent): CatalogChildFact | undefined {
  if (event.type !== 'subagent/catalog' || !event.data || typeof event.data !== 'object') return undefined
  const data = event.data as Record<string, unknown>
  const childId = isValidUsageText(data.childId, 512) ? data.childId : undefined
  if (!childId) return undefined
  const mode: SessionUsageBranchMode = typeof data.mode === 'string' && VALID_MODES.has(data.mode)
    ? data.mode as SessionUsageBranchMode : 'unknown'
  const childCreatedAt = typeof data.childCreatedAt === 'number' && Number.isFinite(data.childCreatedAt)
    ? data.childCreatedAt : 0
  const label = sanitizeText(data.label, 256)
  const name = sanitizeText(data.name, 256)
  return {
    childId,
    childCreatedAt,
    mode,
    ...(label === undefined ? {} : { label }),
    ...(name === undefined ? {} : { name }),
  }
}

function modelOf(facts: SessionFacts, provider: string, modelName: string): MutableModel {
  const key = provider + '\u0000' + modelName
  let model = facts.models.get(key)
  if (!model) {
    model = {
      provider,
      model: modelName,
      assistant: emptyTotals(),
      compaction: emptyTotals(),
      assistantCalls: [],
      compactionCalls: [],
    }
    facts.models.set(key, model)
  }
  return model
}

function applyEvent(facts: SessionFacts, event: SessionUsageEvent): void {
  if (event.type === 'turn/start') {
    facts.inTurn = true
    return
  }

  if (event.type === 'turn/end') {
    facts.inTurn = false
    return
  }

  if (event.type === 'assistant/message') {
    const identity = assistantIdentity(event)
    if (!identity) return
    const time = normalizeEventTime(event.time)
    facts.startedAt ??= time
    facts.assistant.requests = clampUsageInt(facts.assistant.requests + 1)
    let turn = facts.turns.get(identity.turn)
    if (!turn) {
      turn = { turn: identity.turn, requests: 0, tokens: 0 }
      facts.turns.set(identity.turn, turn)
      facts.turnCount++
    }
    turn.requests = clampUsageInt(turn.requests + 1)
    const model = modelOf(facts, identity.provider, identity.model)
    model.assistant.requests = clampUsageInt(model.assistant.requests + 1)
    if (identity.usage) {
      addTotals(facts.assistant, identity.usage)
      addTotals(model.assistant, identity.usage)
      turn.tokens = clampUsageInt(turn.tokens + identity.usage.tokens)
      model.assistantCalls.push({ time, usage: identity.usage })
    }
    return
  }

  if (event.type === 'compaction/summary') {
    const identity = compactionIdentity(event)
    if (!identity) return
    const time = normalizeEventTime(event.time)
    facts.startedAt ??= time
    facts.compaction.requests = clampUsageInt(facts.compaction.requests + 1)
    const model = modelOf(facts, identity.provider, identity.model)
    model.compaction.requests = clampUsageInt(model.compaction.requests + 1)
    if (identity.usage) {
      addTotals(facts.compaction, identity.usage)
      addTotals(model.compaction, identity.usage)
      model.compactionCalls.push({ time, usage: identity.usage })
    }
    return
  }

  if (event.type === 'subagent/catalog') {
    const entry = parseCatalogEvent(event)
    if (!entry) return
    const existing = facts.catalog.get(entry.childId)
    if (!existing) {
      facts.catalog.set(entry.childId, entry)
    } else {
      facts.catalog.set(entry.childId, {
        childId: existing.childId,
        childCreatedAt: entry.childCreatedAt || existing.childCreatedAt,
        mode: entry.mode !== 'unknown' ? entry.mode : existing.mode,
        label: entry.label ?? existing.label,
        name: entry.name ?? existing.name,
      })
    }
    return
  }

  if (event.type === 'subagent/descriptor') {
    if (facts.descriptor !== undefined || !event.data || typeof event.data !== 'object') return
    const data = event.data as Record<string, unknown>
    const mode = typeof data.mode === 'string' && VALID_MODES.has(data.mode) ? data.mode : undefined
    const label = sanitizeText(data.label, 256)
    facts.descriptor = {
      ...(mode === undefined ? {} : { mode }),
      ...(label === undefined ? {} : { label }),
    }
    return
  }

  if (event.type === 'team/mode') {
    if (!event.data || typeof event.data !== 'object') return
    const data = event.data as Record<string, unknown>
    if (typeof data.enabled === 'boolean') facts.team.enabled = data.enabled
    return
  }

  if (event.type === 'team/member') {
    if (!event.data || typeof event.data !== 'object') return
    const data = event.data as Record<string, unknown>
    const member = data.member
    if (!member || typeof member !== 'object' || Array.isArray(member)) return
    const row = member as Record<string, unknown>
    const id = isValidUsageText(row.id, 512) ? row.id : undefined
    if (!id) return
    const name = sanitizeText(row.name, 256)
    const description = sanitizeText(row.description, 256)
    facts.team.members.set(id, {
      ...(name === undefined ? {} : { name }),
      ...(description === undefined ? {} : { description }),
    })
    return
  }

  if (event.type === 'team/task') {
    if (!event.data || typeof event.data !== 'object') return
    const data = event.data as Record<string, unknown>
    const task = data.task
    if (!task || typeof task !== 'object' || Array.isArray(task)) return
    const row = task as Record<string, unknown>
    const id = typeof row.id === 'string' && row.id.length > 0 && row.id.length <= 256 ? row.id : undefined
    if (!id) return
    const status = typeof row.status === 'string' && VALID_TASK_STATUSES.has(row.status)
      ? row.status as RawTaskStatus : undefined
    if (!status) return
    const revision = typeof row.revision === 'number' && Number.isSafeInteger(row.revision) && row.revision >= 0
      ? row.revision : -1
    const existing = facts.team.tasks.get(id)
    if (existing && revision >= 0 && existing.revision > revision) return
    const subject = sanitizeText(row.subject, 256) ?? existing?.subject ?? id
    const ownerId = isValidUsageText(row.ownerId, 512) ? row.ownerId : undefined
    const ownerName = sanitizeText(row.ownerName, 256)
    facts.team.tasks.set(id, {
      id,
      revision,
      subject,
      status,
      ...(ownerId === undefined ? {} : { ownerId }),
      ...(ownerName === undefined ? {} : { ownerName }),
      order: ++facts.team.taskOrder,
    })
  }
}

function priced(value: UsageCounts, price: GoModelPrice): number {
  const input = value.inputTokens + value.cacheReadTokens + value.cacheWriteTokens
  let rate = price
  for (const tier of price.tiers ?? []) {
    if (input > tier.inputTokensAbove) rate = tier
  }
  const usd = (value.inputTokens * rate.input + value.cacheReadTokens * rate.cacheRead
    + value.cacheWriteTokens * rate.cacheWrite + value.outputTokens * rate.output) / 1_000_000
  return usd * 100_000_000
}

function quoteCalls(
  calls: readonly MutableCall[],
  prev: MutableQuote | undefined,
  rate: SessionModelPrice,
  priceKey: string,
): { quote: MutableQuote; cost: number; peakExtra: number } {
  const quote: MutableQuote = prev?.priceKey === priceKey
    ? prev
    : { priceKey, count: 0, microCents: 0, peakExtraMicroCents: 0 }
  for (; quote.count < calls.length; quote.count++) {
    const { time, usage } = calls[quote.count]!
    const breakdown = evaluateMultiplierBreakdown(rate.multipliers, time)
    const raw = priced(usage, rate.price)
    const datedCost = raw * breakdown.dated
    const totalCost = raw * breakdown.total
    quote.microCents += totalCost
    if (breakdown.recurring > 1) {
      quote.peakExtraMicroCents += totalCost - datedCost
    }
  }
  const cost = clampUsageInt(quote.microCents)
  const peakExtra = Math.min(cost, clampUsageInt(quote.peakExtraMicroCents))
  return { quote, cost, peakExtra }
}

function summarizeFacts(
  facts: SessionFacts,
  priceOfModel?: (model: string) => SessionModelPrice | undefined,
): NodeSummary {
  const assistant = emptyBucket()
  const compaction = emptyBucket()
  assistant.requests = facts.assistant.requests
  assistant.inputTokens = facts.assistant.inputTokens
  assistant.outputTokens = facts.assistant.outputTokens
  assistant.cacheReadTokens = facts.assistant.cacheReadTokens
  assistant.cacheWriteTokens = facts.assistant.cacheWriteTokens
  assistant.reasoningTokens = facts.assistant.reasoningTokens
  assistant.tokens = facts.assistant.tokens

  compaction.requests = facts.compaction.requests
  compaction.inputTokens = facts.compaction.inputTokens
  compaction.outputTokens = facts.compaction.outputTokens
  compaction.cacheReadTokens = facts.compaction.cacheReadTokens
  compaction.cacheWriteTokens = facts.compaction.cacheWriteTokens
  compaction.reasoningTokens = facts.compaction.reasoningTokens
  compaction.tokens = facts.compaction.tokens

  let missingUsage = 0
  const unpricedModels = new Map<string, number>()
  const modelRows: {
    sortTokens: number
    sortModel: string
    row: SessionUsageModelRow
  }[] = []

  for (const model of facts.models.values()) {
    const aMissing = model.assistant.requests - model.assistantCalls.length
    const cMissing = model.compaction.requests - model.compactionCalls.length
    missingUsage += aMissing + cMissing
    if (aMissing > 0) assistant.costComplete = false
    if (cMissing > 0) compaction.costComplete = false

    const rate = priceOfModel?.(model.model)
    let modelCost = 0
    let modelPeak = 0
    let modelHasPriced = false

    if (!rate) {
      if (model.assistant.requests > 0) assistant.costComplete = false
      if (model.compaction.requests > 0) compaction.costComplete = false
      const unpricedCalls = model.assistant.requests + model.compaction.requests
      if (unpricedCalls > 0) {
        unpricedModels.set(model.model, (unpricedModels.get(model.model) ?? 0) + unpricedCalls)
      }
    } else {
      const priceKey = JSON.stringify(rate)
      if (model.assistantCalls.length > 0) {
        const res = quoteCalls(model.assistantCalls, model.assistantQuote, rate, priceKey)
        model.assistantQuote = res.quote
        assistant.hasPriced = true
        assistant.costMicroCents += res.cost
        assistant.peakExtraMicroCents += res.peakExtra
        modelHasPriced = true
        modelCost += res.cost
        modelPeak += res.peakExtra
      }
      if (model.compactionCalls.length > 0) {
        const res = quoteCalls(model.compactionCalls, model.compactionQuote, rate, priceKey)
        model.compactionQuote = res.quote
        compaction.hasPriced = true
        compaction.costMicroCents += res.cost
        compaction.peakExtraMicroCents += res.peakExtra
        modelHasPriced = true
        modelCost += res.cost
        modelPeak += res.peakExtra
      }
    }

    const combinedTokens = clampUsageInt(model.assistant.tokens + model.compaction.tokens)
    const clampedModelCost = clampUsageInt(modelCost)
    const clampedPeak = Math.min(clampedModelCost, clampUsageInt(modelPeak))
    modelRows.push({
      sortTokens: combinedTokens,
      sortModel: model.model,
      row: {
        provider: model.provider,
        model: model.model,
        requests: clampUsageInt(model.assistant.requests + model.compaction.requests),
        inputTokens: clampUsageInt(model.assistant.inputTokens + model.compaction.inputTokens),
        outputTokens: clampUsageInt(model.assistant.outputTokens + model.compaction.outputTokens),
        cacheReadTokens: clampUsageInt(model.assistant.cacheReadTokens + model.compaction.cacheReadTokens),
        cacheWriteTokens: clampUsageInt(model.assistant.cacheWriteTokens + model.compaction.cacheWriteTokens),
        reasoningTokens: clampUsageInt(model.assistant.reasoningTokens + model.compaction.reasoningTokens),
        tokens: combinedTokens,
        ...(modelHasPriced ? { costMicroCents: clampedModelCost } : {}),
        ...(modelHasPriced && clampedPeak > 0 ? { peakExtraMicroCents: clampedPeak } : {}),
      },
    })
  }

  const total = emptyBucket()
  addBucket(total, assistant)
  addBucket(total, compaction)

  const byModel = modelRows
    .sort((left, right) => right.sortTokens - left.sortTokens || left.sortModel.localeCompare(right.sortModel))
    .slice(0, MAX_BY_MODEL)
    .map(entry => entry.row)

  const byTurn: SessionUsageTurnRow[] = [...facts.turns.values()]
    .sort((left, right) => left.turn - right.turn)
    .slice(-MAX_BY_TURN)
    .map(row => ({ ...row }))

  return {
    assistant,
    compaction,
    total,
    byModel,
    byTurn,
    turnCount: facts.turnCount,
    ...(facts.startedAt === undefined ? {} : { startedAt: facts.startedAt }),
    missingUsage,
    unpricedModels,
  }
}

function recordSummaryGaps(gaps: GapAccumulator, summary: NodeSummary): void {
  gaps.missingUsage += summary.missingUsage
  for (const [model, calls] of summary.unpricedModels.entries()) {
    gaps.unpricedModels.set(model, (gaps.unpricedModels.get(model) ?? 0) + calls)
  }
}

function buildGaps(acc: GapAccumulator): SessionUsageGap[] {
  const result: SessionUsageGap[] = []
  if (acc.unpricedModels.size > 0) {
    const entries = [...acc.unpricedModels.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    const shown = entries.slice(0, MAX_UNPRICED_DETAIL_GAPS)
    for (const [model, count] of shown) {
      const detail = sanitizeText(model, 128)
      result.push({
        kind: 'unpriced-model',
        count,
        ...(detail === undefined ? {} : { detail }),
      })
    }
    if (entries.length > MAX_UNPRICED_DETAIL_GAPS) {
      result.push({ kind: 'unpriced-model', count: entries.length - MAX_UNPRICED_DETAIL_GAPS })
    }
  }
  const simple: [SessionUsageGapKind, number][] = [
    ['missing-usage', acc.missingUsage],
    ['external-subagent', acc.externalSubagent],
    ['session-unavailable', acc.sessionUnavailable],
    ['session-corrupt', acc.sessionCorrupt],
    ['truncated', acc.truncated],
  ]
  for (const [kind, count] of simple) {
    if (count > 0) result.push({ kind, count })
  }
  return result.slice(0, MAX_REPORT_GAPS)
}

function pickMemberTask(tasks: readonly TeamTaskFact[]): TeamTaskFact | undefined {
  if (tasks.length === 0) return undefined
  const priority = (status: RawTaskStatus): number => status === 'in_progress' ? 3 : status === 'pending' ? 2 : status === 'completed' ? 1 : 0
  return [...tasks].sort((a, b) => priority(b.status) - priority(a.status) || b.order - a.order)[0]
}

function foldEventsIntoFacts(events: readonly SessionUsageEvent[], minSeq = 0): SessionFacts {
  const facts = emptyFacts(events.at(-1)?.seq ?? -1)
  let previous: number | undefined
  for (const event of [...events].sort((left, right) => left.seq - right.seq)) {
    if (event.seq < minSeq || event.seq === previous) continue
    applyEvent(facts, event)
    previous = event.seq
  }
  return facts
}

function singleSessionReport(
  facts: SessionFacts,
  sessionId: string,
  generatedAt: number,
  priceOfModel?: (model: string) => SessionModelPrice | undefined,
): SessionUsageReport {
  const summary = summarizeFacts(facts, priceOfModel)
  const mainAssistant = finalizeBucket(summary.assistant)
  const mainCompaction = finalizeBucket(summary.compaction)
  const mainTotal = finalizeBucket(summary.total)
  const gapAcc = emptyGaps()
  recordSummaryGaps(gapAcc, summary)
  const gaps = buildGaps(gapAcc)
  return {
    sessionId,
    generatedAt,
    ...(summary.startedAt === undefined ? {} : { startedAt: summary.startedAt }),
    requests: mainTotal.requests,
    turns: summary.turnCount,
    totals: {
      requests: mainTotal.requests,
      inputTokens: mainTotal.inputTokens,
      outputTokens: mainTotal.outputTokens,
      cacheReadTokens: mainTotal.cacheReadTokens,
      cacheWriteTokens: mainTotal.cacheWriteTokens,
      reasoningTokens: mainTotal.reasoningTokens,
      tokens: mainTotal.tokens,
    },
    byModel: summary.byModel,
    byTurn: summary.byTurn,
    ...(mainTotal.costMicroCents === undefined ? {} : { costMicroCents: mainTotal.costMicroCents }),
    ...(mainTotal.peakExtraMicroCents === undefined ? {} : { peakExtraMicroCents: mainTotal.peakExtraMicroCents }),
    costComplete: mainTotal.costComplete,
    main: {
      assistant: mainAssistant,
      compaction: mainCompaction,
      total: mainTotal,
    },
    task: {
      total: mainTotal,
      compaction: mainCompaction,
      sessions: 1,
      branchCount: 0,
    },
    branches: [],
    gaps,
  }
}

/**
 * Fold a single session's own events into the numeric Go usage summary shown
 * below the composer. Inherited history and child sessions are handled by the
 * caller and GoSessionUsageService tree builder.
 */
export function summarizeSessionUsage(
  sessionId: string,
  events: readonly SessionUsageEvent[],
  options: { priceOf?: (model: string) => SessionModelPrice | undefined; now?: () => number } = {},
): SessionUsageReport {
  const facts = foldEventsIntoFacts(events, 0)
  return singleSessionReport(facts, sessionId, normalizeEventTime((options.now ?? Date.now)()), options.priceOf)
}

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
    // Direct in-process host calls have no Remote invocation; any RPC caller must be the owner.
    if (this.ctx.invocation !== undefined && this.ctx.invocation.peer.principal.kind !== 'owner') {
      throw new RemoteError('gateway/bad-request', 'OpenCode Go usage updates require the host owner', {})
    }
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
