import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'

export const COMPACTION_DEFAULT_THRESHOLD_RATIO = 0.8
export const COMPACTION_DEFAULT_HEADROOM_TOKENS = 65_536
export const COMPACTION_DEFAULT_RETAIN_RATIO = 0.16

export const COMPACTION_UNAVAILABLE_REASONS = [
  'editor-unavailable', 'compaction-unavailable', 'compaction-ambiguous', 'unreadable',
] as const

export type CompactionUnavailableReason = typeof COMPACTION_UNAVAILABLE_REASONS[number]

export interface GoCompactionPolicyModel {
  /** Explicit thresholdRatio from this model's DSH modelPolicies entry. Absent means inherit thresholdRatio. */
  thresholdRatio?: number
  /** Effective headroom: the model override when present, otherwise the global default. */
  headroomTokens: number
}

export interface GoCompactionPolicySnapshot {
  available: boolean
  reason?: CompactionUnavailableReason
  /** Effective global thresholdRatio of the mounted dsh-compaction-basic entry. */
  thresholdRatio: number
  /** Effective global headroomTokens of the mounted dsh-compaction-basic entry. */
  headroomTokens: number
  /** Global retainRatio, for display and validation hints. */
  retainRatio: number
  /** Explicit model policies for this provider, keyed by model id. Other providers are omitted. */
  models: Readonly<Record<string, GoCompactionPolicyModel>>
}

export interface SetModelCompactionRatioInput {
  model: string
  /** Decimal ratio in (0, 1], or null to remove the provider/model thresholdRatio override. */
  ratio: number | null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isRatio(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 1
}

function isHeadroom(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER
}

function validReason(value: unknown): value is CompactionUnavailableReason {
  return typeof value === 'string' && (COMPACTION_UNAVAILABLE_REASONS as readonly string[]).includes(value)
}

export function parseGoCompactionPolicySnapshot(value: unknown): GoCompactionPolicySnapshot {
  if (!isRecord(value) || typeof value.available !== 'boolean') throw new Error('Invalid OpenCode Go compaction policy')
  if (!isRatio(value.thresholdRatio) || !isHeadroom(value.headroomTokens) || !isRatio(value.retainRatio)) {
    throw new Error('Invalid OpenCode Go compaction policy bounds')
  }
  if (value.available && value.reason !== undefined) throw new Error('Invalid OpenCode Go compaction availability')
  if (!value.available && !validReason(value.reason)) throw new Error('Invalid OpenCode Go compaction unavailable reason')
  if (!isRecord(value.models)) throw new Error('Invalid OpenCode Go compaction model policies')
  const models: Array<[string, GoCompactionPolicyModel]> = []
  for (const [id, raw] of Object.entries(value.models)) {
    if (id.length === 0 || id.length > 512 || !isRecord(raw) || !isHeadroom(raw.headroomTokens)) {
      throw new Error('Invalid OpenCode Go compaction model policy')
    }
    const ratio = raw.thresholdRatio
    if (ratio !== undefined && !isRatio(ratio)) throw new Error('Invalid OpenCode Go compaction model ratio')
    models.push([id, {
      headroomTokens: raw.headroomTokens,
      ...(ratio === undefined ? {} : { thresholdRatio: ratio }),
    }])
  }
  return {
    available: value.available,
    ...(value.available ? {} : { reason: value.reason as CompactionUnavailableReason }),
    thresholdRatio: value.thresholdRatio,
    headroomTokens: value.headroomTokens,
    retainRatio: value.retainRatio,
    models: Object.fromEntries(models),
  }
}

export function parseSetModelCompactionRatioInput(value: unknown): SetModelCompactionRatioInput {
  if (!isRecord(value)) throw new Error('Invalid OpenCode Go compaction ratio input')
  const { model, ratio } = value
  if (typeof model !== 'string' || model.length === 0 || model.length > 512 || /[\u0000-\u001f\u007f]/.test(model)) {
    throw new Error('Invalid OpenCode Go compaction model id')
  }
  if (ratio !== null && !isRatio(ratio)) throw new Error('Compaction ratio must be greater than 0 and at most 1')
  return { model, ratio }
}

/** Effective per-model threshold ratio; a missing model policy inherits the global value. */
export function effectiveThresholdRatio(snapshot: GoCompactionPolicySnapshot, model: string): number {
  return snapshot.models[model]?.thresholdRatio ?? snapshot.thresholdRatio
}

/** Effective per-model headroom; a missing model policy inherits the global value. */
export function effectiveHeadroomTokens(snapshot: GoCompactionPolicySnapshot, model: string): number {
  return snapshot.models[model]?.headroomTokens ?? snapshot.headroomTokens
}

/** DSH's compaction-basic threshold: floor(min(W × ratio, W − reservedOutput − headroom)). */
export function compactionTriggerTokens(
  contextWindow: number,
  thresholdRatio: number,
  headroomTokens: number,
  reservedOutputTokens = 0,
): number {
  if (!Number.isFinite(contextWindow) || contextWindow <= 0
    || !Number.isFinite(thresholdRatio) || thresholdRatio <= 0
    || !Number.isFinite(headroomTokens) || headroomTokens < 0
    || !Number.isFinite(reservedOutputTokens) || reservedOutputTokens < 0) return 0
  return Math.max(0, Math.floor(Math.min(contextWindow * thresholdRatio, contextWindow - reservedOutputTokens - headroomTokens)))
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface TypertRemoteNamespaceMap {
    opencodeGoCompaction: {
      read(): Promise<RemoteResult<GoCompactionPolicySnapshot>>
      setRatio(input: SetModelCompactionRatioInput): Promise<RemoteResult<GoCompactionPolicySnapshot>>
    }
  }
}
