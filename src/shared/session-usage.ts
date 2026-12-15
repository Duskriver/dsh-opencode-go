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
}

export interface SessionUsageTurnRow {
  turn: number
  requests: number
  tokens: number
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
  costComplete: boolean
}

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
    return {
      provider: sessionUsageText(model.provider, 'provider', 128),
      model: sessionUsageText(model.model, 'model', 512),
      ...parseSessionUsageTotals(model),
      ...(cost === undefined ? {} : { costMicroCents: cost }),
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
  const startedAt = row.startedAt === undefined ? undefined : sessionUsageInteger(row.startedAt, 'startedAt')
  if (startedAt !== undefined && startedAt > 8_640_000_000_000_000) throw new Error('Invalid session usage startedAt')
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
    costComplete: row.costComplete,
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
