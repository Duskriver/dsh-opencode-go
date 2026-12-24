import type { RemoteResult, RemoteStreamHandle } from '@deepseek-ai/dsh-typert-protocol'

export interface SessionUsageTotals {
  requests: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  reasoningTokens: number
  tokens: number
}

export interface SessionUsageModelRow extends SessionUsageTotals {
  provider: string
  model: string
  costMicroCents?: number
  peakExtraMicroCents?: number
}

export interface SessionUsageTurnRow {
  turn: number
  requests: number
  tokens: number
}

export type SessionUsageGapKind =
  | 'unpriced-model'
  | 'missing-usage'
  | 'external-subagent'
  | 'session-unavailable'
  | 'session-corrupt'
  | 'truncated'

export interface SessionUsageGap {
  kind: SessionUsageGapKind
  count: number
  detail?: string
}

export interface SessionUsageBucket extends SessionUsageTotals {
  costMicroCents?: number
  peakExtraMicroCents?: number
  costComplete: boolean
}

export type SessionUsageBranchCategory = 'subagent' | 'team'
export type SessionUsageBranchMode = 'one-shot' | 'continuable' | 'external' | 'unknown'
export type SessionUsageBranchStatus = 'running' | 'inactive' | 'external' | 'missing'
export type SessionUsageTaskStatus = 'pending' | 'in_progress' | 'completed'

export interface SessionUsageBranchRow {
  sessionId: string
  name?: string
  label?: string
  mode: SessionUsageBranchMode
  category: SessionUsageBranchCategory
  status: SessionUsageBranchStatus
  taskStatus?: SessionUsageTaskStatus
  taskTitle?: string
  descendantCount: number
  own: SessionUsageBucket
  subtree: SessionUsageBucket
  compaction: SessionUsageBucket
}

export interface SessionUsageReport {
  sessionId: string
  generatedAt: number
  startedAt?: number
  requests: number
  turns: number
  totals: SessionUsageTotals
  byModel: SessionUsageModelRow[]
  byTurn: SessionUsageTurnRow[]
  costMicroCents?: number
  peakExtraMicroCents?: number
  costComplete: boolean
  main?: {
    assistant: SessionUsageBucket
    compaction: SessionUsageBucket
    total: SessionUsageBucket
  }
  task?: {
    total: SessionUsageBucket
    compaction: SessionUsageBucket
    sessions: number
    branchCount: number
  }
  team?: {
    members: number
    sessions: number
    total: SessionUsageBucket
  }
  subagents?: {
    branches: number
    sessions: number
    total: SessionUsageBucket
  }
  branches?: SessionUsageBranchRow[]
  gaps?: SessionUsageGap[]
}

const GAP_KINDS = new Set<string>([
  'unpriced-model',
  'missing-usage',
  'external-subagent',
  'session-unavailable',
  'session-corrupt',
  'truncated',
])
const BRANCH_CATEGORIES = new Set<string>(['subagent', 'team'])
const BRANCH_MODES = new Set<string>(['one-shot', 'continuable', 'external', 'unknown'])
const BRANCH_STATUSES = new Set<string>(['running', 'inactive', 'external', 'missing'])
const TASK_STATUSES = new Set<string>(['pending', 'in_progress', 'completed'])

const MAX_REPORT_BRANCHES = 64
const MAX_REPORT_GAPS = 32

function sessionUsageInteger(value: unknown, field: string, max = 8_640_000_000_000_000): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > max) {
    throw new Error('Invalid session usage ' + field)
  }
  return value
}

function sessionUsageText(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error('Invalid session usage ' + field)
  }
  return value
}

function sessionUsageEnum<T extends string>(value: unknown, allowed: Set<string>, field: string): T {
  if (typeof value !== 'string' || !allowed.has(value)) throw new Error('Invalid session usage ' + field)
  return value as T
}

function parsePeakExtra(value: unknown, cost: number | undefined, field: string): number | undefined {
  if (value === undefined) return undefined
  const peak = sessionUsageInteger(value, field)
  if (cost === undefined || peak > cost) throw new Error('Invalid session usage ' + field)
  return peak
}

function parseSessionUsageTotals(value: unknown): SessionUsageTotals {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid session usage totals')
  const row = value as Record<string, unknown>
  return {
    requests: sessionUsageInteger(row.requests, 'requests'),
    inputTokens: sessionUsageInteger(row.inputTokens, 'inputTokens'),
    outputTokens: sessionUsageInteger(row.outputTokens, 'outputTokens'),
    cacheReadTokens: sessionUsageInteger(row.cacheReadTokens, 'cacheReadTokens'),
    cacheWriteTokens: sessionUsageInteger(row.cacheWriteTokens, 'cacheWriteTokens'),
    reasoningTokens: sessionUsageInteger(row.reasoningTokens, 'reasoningTokens'),
    tokens: sessionUsageInteger(row.tokens, 'tokens'),
  }
}

function parseSessionUsageBucket(value: unknown, field: string): SessionUsageBucket {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid session usage ' + field)
  const row = value as Record<string, unknown>
  if (typeof row.costComplete !== 'boolean') throw new Error('Invalid session usage ' + field)
  const cost = row.costMicroCents === undefined ? undefined : sessionUsageInteger(row.costMicroCents, field + 'Cost')
  const peak = parsePeakExtra(row.peakExtraMicroCents, cost, field + 'PeakExtra')
  return {
    ...parseSessionUsageTotals(row),
    ...(cost === undefined ? {} : { costMicroCents: cost }),
    ...(peak === undefined ? {} : { peakExtraMicroCents: peak }),
    costComplete: row.costComplete,
  }
}

function parseSessionUsageBranch(value: unknown): SessionUsageBranchRow {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid session usage branch')
  const row = value as Record<string, unknown>
  const name = row.name === undefined ? undefined : sessionUsageText(row.name, 'branchName', 256)
  const label = row.label === undefined ? undefined : sessionUsageText(row.label, 'branchLabel', 256)
  const taskStatus = row.taskStatus === undefined ? undefined : sessionUsageEnum<SessionUsageTaskStatus>(row.taskStatus, TASK_STATUSES, 'taskStatus')
  const taskTitle = row.taskTitle === undefined ? undefined : sessionUsageText(row.taskTitle, 'taskTitle', 256)
  return {
    sessionId: parseSessionUsageId(row.sessionId),
    ...(name === undefined ? {} : { name }),
    ...(label === undefined ? {} : { label }),
    mode: sessionUsageEnum<SessionUsageBranchMode>(row.mode, BRANCH_MODES, 'branchMode'),
    category: sessionUsageEnum<SessionUsageBranchCategory>(row.category, BRANCH_CATEGORIES, 'branchCategory'),
    status: sessionUsageEnum<SessionUsageBranchStatus>(row.status, BRANCH_STATUSES, 'branchStatus'),
    ...(taskStatus === undefined ? {} : { taskStatus }),
    ...(taskTitle === undefined ? {} : { taskTitle }),
    descendantCount: sessionUsageInteger(row.descendantCount, 'descendantCount', Number.MAX_SAFE_INTEGER),
    own: parseSessionUsageBucket(row.own, 'branchOwn'),
    subtree: parseSessionUsageBucket(row.subtree, 'branchSubtree'),
    compaction: parseSessionUsageBucket(row.compaction, 'branchCompaction'),
  }
}

function parseSessionUsageGap(value: unknown): SessionUsageGap {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid session usage gap')
  const row = value as Record<string, unknown>
  const count = sessionUsageInteger(row.count, 'gapCount', Number.MAX_SAFE_INTEGER)
  if (count < 1) throw new Error('Invalid session usage gapCount')
  const detail = row.detail === undefined ? undefined : sessionUsageText(row.detail, 'gapDetail', 128)
  return {
    kind: sessionUsageEnum<SessionUsageGapKind>(row.kind, GAP_KINDS, 'gapKind'),
    count,
    ...(detail === undefined ? {} : { detail }),
  }
}

export function parseSessionUsageId(value: unknown): string {
  return sessionUsageText(value, 'sessionId', 512)
}

export function parseSessionUsageReport(value: unknown): SessionUsageReport {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid session usage report')
  const row = value as Record<string, unknown>
  if (!Array.isArray(row.byModel) || row.byModel.length > 64
    || !Array.isArray(row.byTurn) || row.byTurn.length > 100
    || typeof row.costComplete !== 'boolean') throw new Error('Invalid session usage report')
  const byModel = row.byModel.map(entry => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('Invalid session usage model')
    const model = entry as Record<string, unknown>
    const cost = model.costMicroCents === undefined ? undefined : sessionUsageInteger(model.costMicroCents, 'modelCost')
    const peak = parsePeakExtra(model.peakExtraMicroCents, cost, 'modelPeakExtra')
    return {
      provider: sessionUsageText(model.provider, 'provider', 128),
      model: sessionUsageText(model.model, 'model', 512),
      ...parseSessionUsageTotals(model),
      ...(cost === undefined ? {} : { costMicroCents: cost }),
      ...(peak === undefined ? {} : { peakExtraMicroCents: peak }),
    }
  })
  const byTurn = row.byTurn.map(entry => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('Invalid session usage turn')
    const turn = entry as Record<string, unknown>
    return {
      turn: sessionUsageInteger(turn.turn, 'turn', Number.MAX_SAFE_INTEGER),
      requests: sessionUsageInteger(turn.requests, 'turnRequests'),
      tokens: sessionUsageInteger(turn.tokens, 'turnTokens'),
    }
  })
  const cost = row.costMicroCents === undefined ? undefined : sessionUsageInteger(row.costMicroCents, 'cost')
  const peak = parsePeakExtra(row.peakExtraMicroCents, cost, 'peakExtra')
  const startedAt = row.startedAt === undefined ? undefined : sessionUsageInteger(row.startedAt, 'startedAt')
  if (startedAt !== undefined && startedAt > 8_640_000_000_000_000) throw new Error('Invalid session usage startedAt')

  let main: SessionUsageReport['main']
  if (row.main !== undefined) {
    if (!row.main || typeof row.main !== 'object' || Array.isArray(row.main)) throw new Error('Invalid session usage main')
    const m = row.main as Record<string, unknown>
    main = {
      assistant: parseSessionUsageBucket(m.assistant, 'mainAssistant'),
      compaction: parseSessionUsageBucket(m.compaction, 'mainCompaction'),
      total: parseSessionUsageBucket(m.total, 'mainTotal'),
    }
  }

  let task: SessionUsageReport['task']
  if (row.task !== undefined) {
    if (!row.task || typeof row.task !== 'object' || Array.isArray(row.task)) throw new Error('Invalid session usage task')
    const t = row.task as Record<string, unknown>
    const sessions = sessionUsageInteger(t.sessions, 'taskSessions', Number.MAX_SAFE_INTEGER)
    if (sessions < 1) throw new Error('Invalid session usage taskSessions')
    task = {
      total: parseSessionUsageBucket(t.total, 'taskTotal'),
      compaction: parseSessionUsageBucket(t.compaction, 'taskCompaction'),
      sessions,
      branchCount: sessionUsageInteger(t.branchCount, 'taskBranchCount', Number.MAX_SAFE_INTEGER),
    }
  }

  let team: SessionUsageReport['team']
  if (row.team !== undefined) {
    if (!row.team || typeof row.team !== 'object' || Array.isArray(row.team)) throw new Error('Invalid session usage team')
    const tm = row.team as Record<string, unknown>
    team = {
      members: sessionUsageInteger(tm.members, 'teamMembers', Number.MAX_SAFE_INTEGER),
      sessions: sessionUsageInteger(tm.sessions, 'teamSessions', Number.MAX_SAFE_INTEGER),
      total: parseSessionUsageBucket(tm.total, 'teamTotal'),
    }
  }

  let subagents: SessionUsageReport['subagents']
  if (row.subagents !== undefined) {
    if (!row.subagents || typeof row.subagents !== 'object' || Array.isArray(row.subagents)) throw new Error('Invalid session usage subagents')
    const sa = row.subagents as Record<string, unknown>
    subagents = {
      branches: sessionUsageInteger(sa.branches, 'subagentsBranches', Number.MAX_SAFE_INTEGER),
      sessions: sessionUsageInteger(sa.sessions, 'subagentsSessions', Number.MAX_SAFE_INTEGER),
      total: parseSessionUsageBucket(sa.total, 'subagentsTotal'),
    }
  }

  let branches: SessionUsageBranchRow[] | undefined
  if (row.branches !== undefined) {
    if (!Array.isArray(row.branches) || row.branches.length > MAX_REPORT_BRANCHES) throw new Error('Invalid session usage branches')
    branches = row.branches.map(parseSessionUsageBranch)
  }

  let gaps: SessionUsageGap[] | undefined
  if (row.gaps !== undefined) {
    if (!Array.isArray(row.gaps) || row.gaps.length > MAX_REPORT_GAPS) throw new Error('Invalid session usage gaps')
    gaps = row.gaps.map(parseSessionUsageGap)
  }

  return {
    sessionId: parseSessionUsageId(row.sessionId),
    generatedAt: sessionUsageInteger(row.generatedAt, 'generatedAt'),
    ...(startedAt === undefined ? {} : { startedAt }),
    requests: sessionUsageInteger(row.requests, 'requests'),
    turns: sessionUsageInteger(row.turns, 'turns', Number.MAX_SAFE_INTEGER),
    totals: parseSessionUsageTotals(row.totals),
    byModel,
    byTurn,
    ...(cost === undefined ? {} : { costMicroCents: cost }),
    ...(peak === undefined ? {} : { peakExtraMicroCents: peak }),
    costComplete: row.costComplete,
    ...(main === undefined ? {} : { main }),
    ...(task === undefined ? {} : { task }),
    ...(team === undefined ? {} : { team }),
    ...(subagents === undefined ? {} : { subagents }),
    ...(branches === undefined ? {} : { branches }),
    ...(gaps === undefined ? {} : { gaps }),
  }
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface TypertRemoteNamespaceMap {
    opencodeGoSessionUsage: {
      read(sessionId: string): Promise<RemoteResult<SessionUsageReport>>
      changes(sessionId: string, signal?: AbortSignal): RemoteStreamHandle<string, never>
    }
  }
}
