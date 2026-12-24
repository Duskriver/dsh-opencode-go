import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'

export const COMPACTION_DEFAULT_THRESHOLD_RATIO = 0.8
export const COMPACTION_DEFAULT_HEADROOM_TOKENS = 65_536
export const COMPACTION_DEFAULT_RETAIN_RATIO = 0.16
export const MIN_CUSTOM_CONTEXT_WINDOW = 8_192

export const COMPACTION_UNAVAILABLE_REASONS = [
  'editor-unavailable', 'compaction-unavailable', 'compaction-ambiguous', 'unreadable',
] as const

export type CompactionUnavailableReason = typeof COMPACTION_UNAVAILABLE_REASONS[number]

export interface GoManagedCompactionEntry {
  /** Headroom value written by this plugin into DSH modelPolicies. */
  headroomTokens?: number
  /** Summary maxTokens guard value written by this plugin into DSH modelPolicies. */
  maxTokens?: number
  /** Pre-existing hand-authored headroomTokens saved before plugin override, restored on reset/relax. */
  previousHeadroomTokens?: number
}

export interface GoCompactionPolicyModel {
  retainTail?: boolean
  /** Explicit thresholdRatio from this model's DSH modelPolicies entry. Absent means inherit thresholdRatio. */
  thresholdRatio?: number
  /** Effective headroom: the model override when present, otherwise the global default. */
  headroomTokens: number
  /** True when this model's DSH modelPolicies entry explicitly defines headroomTokens. */
  headroomOverridden?: boolean
  /** Explicit per-model summary maxTokens override, when configured in DSH modelPolicies. */
  maxTokens?: number
  /** Explicit per-model retainRatio override, when configured in DSH modelPolicies. */
  retainRatio?: number
  /** Explicit per-model retainTokens override, when configured in DSH modelPolicies. */
  retainTokens?: number
}

export interface GoCompactionPolicySnapshot {
  /** Omitted by DSH 0.3 bridges, where tail retention is always enabled. */
  retainTail?: boolean
  available: boolean
  reason?: CompactionUnavailableReason
  /** Effective global thresholdRatio of the mounted dsh-compaction-basic entry. */
  thresholdRatio: number
  /** Effective global headroomTokens of the mounted dsh-compaction-basic entry. */
  headroomTokens: number
  /** Global retainRatio, for display and validation hints. */
  retainRatio: number
  /** Explicit global retainTokens when configured instead of retainRatio. */
  retainTokens?: number
  /** True when global dsh-compaction-basic config explicitly sets summary maxTokens. */
  explicitGlobalMaxTokens?: boolean
  /** Explicit model policies for this provider, keyed by model id. Other providers are omitted. */
  models: Readonly<Record<string, GoCompactionPolicyModel>>
}

export interface SetModelCompactionRatioInput {
  model: string
  /** Decimal ratio in (0, 1], null to remove thresholdRatio, or undefined to leave unchanged. */
  ratio?: number | null
  /** Non-negative integer headroom override, null to remove headroomTokens, or undefined to leave unchanged. */
  headroomTokens?: number | null
  /** Exact plugin-pinned maxTokens value to remove alongside clearing or restoring headroomTokens. */
  managedMaxTokens?: number
  /** True when restoring a saved hand-authored headroomTokens so plugin-pinned maxTokens is removed without re-pinning. */
  restoreHeadroom?: boolean
  /** Optimistic concurrency guard: expected explicit model headroomTokens (null = none) before applying changes. */
  expectedHeadroomTokens?: number | null
}

export type EffectiveCompactionRetention =
  | { kind: 'ratio'; ratio: number }
  | { kind: 'tokens'; tokens: number }

export interface ModelHeadroomPlan {
  /** Headroom write needed for DSH modelPolicies: number to set, null to clear, undefined to leave unchanged. */
  action: number | null | undefined
  /** Effective headroom that will be in force once the plan is saved. */
  effectiveHeadroom: number
  /** True when saving temporarily tightens a hand-authored headroomTokens that will be restored later. */
  overridesManualHeadroom?: boolean
  /** True when saving restores a previously snapshotted hand-authored headroomTokens. */
  restoresManualHeadroom?: boolean
  /** Hand-authored headroomTokens value to snapshot into managed metadata (or restore). */
  previousHeadroomTokens?: number
}

export function ownEntry<T>(record: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
  if (record === undefined || !Object.hasOwn(record, key)) return undefined
  return record[key]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isRatio(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 1
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= Number.MAX_SAFE_INTEGER
}

function validReason(value: unknown): value is CompactionUnavailableReason {
  return typeof value === 'string' && (COMPACTION_UNAVAILABLE_REASONS as readonly string[]).includes(value)
}

export function minCustomContextWindow(catalogContextWindow?: number): number {
  if (catalogContextWindow === undefined || !Number.isSafeInteger(catalogContextWindow) || catalogContextWindow <= 0) {
    return MIN_CUSTOM_CONTEXT_WINDOW
  }
  return Math.min(MIN_CUSTOM_CONTEXT_WINDOW, catalogContextWindow)
}

export function parseGoCompactionPolicySnapshot(value: unknown): GoCompactionPolicySnapshot {
  if (!isRecord(value) || typeof value.available !== 'boolean') throw new Error('Invalid OpenCode Go compaction policy')
  if (!isRatio(value.thresholdRatio) || !isNonNegativeInt(value.headroomTokens) || !isRatio(value.retainRatio)) {
    throw new Error('Invalid OpenCode Go compaction policy bounds')
  }
  if (value.retainTail !== undefined && typeof value.retainTail !== 'boolean') throw new Error('Invalid OpenCode Go retainTail')
  if (value.retainTokens !== undefined && !isNonNegativeInt(value.retainTokens)) {
    throw new Error('Invalid OpenCode Go compaction retainTokens')
  }
  if (value.explicitGlobalMaxTokens !== undefined && typeof value.explicitGlobalMaxTokens !== 'boolean') {
    throw new Error('Invalid OpenCode Go compaction maxTokens flag')
  }
  if (value.available && value.reason !== undefined) throw new Error('Invalid OpenCode Go compaction availability')
  if (!value.available && !validReason(value.reason)) throw new Error('Invalid OpenCode Go compaction unavailable reason')
  if (!isRecord(value.models)) throw new Error('Invalid OpenCode Go compaction model policies')
  const models: Array<[string, GoCompactionPolicyModel]> = []
  for (const [id, raw] of Object.entries(value.models)) {
    if (id.length === 0 || id.length > 512 || !isRecord(raw) || !isNonNegativeInt(raw.headroomTokens)) {
      throw new Error('Invalid OpenCode Go compaction model policy')
    }
    if (raw.retainTail !== undefined && typeof raw.retainTail !== 'boolean') throw new Error('Invalid OpenCode Go model retainTail')
    const ratio = raw.thresholdRatio
    if (ratio !== undefined && !isRatio(ratio)) throw new Error('Invalid OpenCode Go compaction model ratio')
    if (raw.headroomOverridden !== undefined && typeof raw.headroomOverridden !== 'boolean') {
      throw new Error('Invalid OpenCode Go compaction model headroom flag')
    }
    if (raw.maxTokens !== undefined && !isPositiveInt(raw.maxTokens)) {
      throw new Error('Invalid OpenCode Go compaction model maxTokens')
    }
    if (raw.retainRatio !== undefined && !isRatio(raw.retainRatio)) {
      throw new Error('Invalid OpenCode Go compaction model retainRatio')
    }
    if (raw.retainTokens !== undefined && !isNonNegativeInt(raw.retainTokens)) {
      throw new Error('Invalid OpenCode Go compaction model retainTokens')
    }
    models.push([id, {
      headroomTokens: raw.headroomTokens,
      ...(raw.retainTail === undefined ? {} : { retainTail: raw.retainTail }),
      ...(ratio === undefined ? {} : { thresholdRatio: ratio }),
      ...(raw.headroomOverridden ? { headroomOverridden: true } : {}),
      ...(raw.maxTokens === undefined ? {} : { maxTokens: raw.maxTokens }),
      ...(raw.retainRatio === undefined ? {} : { retainRatio: raw.retainRatio }),
      ...(raw.retainTokens === undefined ? {} : { retainTokens: raw.retainTokens }),
    }])
  }
  return {
    available: value.available,
    ...(value.retainTail === undefined ? {} : { retainTail: value.retainTail }),
    ...(value.available ? {} : { reason: value.reason as CompactionUnavailableReason }),
    thresholdRatio: value.thresholdRatio,
    headroomTokens: value.headroomTokens,
    retainRatio: value.retainRatio,
    ...(value.retainTokens === undefined ? {} : { retainTokens: value.retainTokens }),
    ...(value.explicitGlobalMaxTokens ? { explicitGlobalMaxTokens: true } : {}),
    models: Object.fromEntries(models),
  }
}

export function parseSetModelCompactionRatioInput(value: unknown): SetModelCompactionRatioInput {
  if (!isRecord(value)) throw new Error('Invalid OpenCode Go compaction ratio input')
  const { model, ratio, headroomTokens, managedMaxTokens, restoreHeadroom, expectedHeadroomTokens } = value
  if (typeof model !== 'string' || model.length === 0 || model.length > 512 || /[\u0000-\u001f\u007f]/.test(model)) {
    throw new Error('Invalid OpenCode Go compaction model id')
  }
  if (ratio === undefined && headroomTokens === undefined) {
    throw new Error('Compaction update must specify ratio or headroomTokens')
  }
  if (ratio !== undefined && ratio !== null && !isRatio(ratio)) {
    throw new Error('Compaction ratio must be greater than 0 and at most 1')
  }
  if (headroomTokens !== undefined && headroomTokens !== null && !isNonNegativeInt(headroomTokens)) {
    throw new Error('Compaction headroomTokens must be a non-negative integer')
  }
  if (managedMaxTokens !== undefined && !isPositiveInt(managedMaxTokens)) {
    throw new Error('Compaction managedMaxTokens must be a positive integer')
  }
  if (restoreHeadroom !== undefined && typeof restoreHeadroom !== 'boolean') {
    throw new Error('Compaction restoreHeadroom must be a boolean')
  }
  if (expectedHeadroomTokens !== undefined && expectedHeadroomTokens !== null && !isNonNegativeInt(expectedHeadroomTokens)) {
    throw new Error('Compaction expectedHeadroomTokens must be a non-negative integer or null')
  }
  return {
    model,
    ...(ratio === undefined ? {} : { ratio }),
    ...(headroomTokens === undefined ? {} : { headroomTokens }),
    ...(managedMaxTokens === undefined ? {} : { managedMaxTokens }),
    ...(restoreHeadroom ? { restoreHeadroom: true } : {}),
    ...(expectedHeadroomTokens === undefined ? {} : { expectedHeadroomTokens }),
  }
}

/** Effective per-model threshold ratio; a missing model policy inherits the global value. */
export function effectiveThresholdRatio(snapshot: GoCompactionPolicySnapshot, model: string): number {
  return ownEntry(snapshot.models, model)?.thresholdRatio ?? snapshot.thresholdRatio
}

/** Effective per-model headroom; a missing model policy inherits the global value. */
export function effectiveHeadroomTokens(snapshot: GoCompactionPolicySnapshot, model: string): number {
  return ownEntry(snapshot.models, model)?.headroomTokens ?? snapshot.headroomTokens
}

/** Whether the model's explicit headroom override matches the plugin-managed ownership record. */
export function isPluginManagedHeadroom(
  snapshot: GoCompactionPolicySnapshot | undefined,
  model: string,
  managed: GoManagedCompactionEntry | undefined,
): boolean {
  if (snapshot?.available !== true || managed?.headroomTokens === undefined) return false
  const entry = ownEntry(snapshot.models, model)
  return entry?.headroomOverridden === true && entry.headroomTokens === managed.headroomTokens
}

/** Effective retention rule for this model, matching DSH compaction-basic inheritance. */
export function effectiveRetention(snapshot: GoCompactionPolicySnapshot, model: string): EffectiveCompactionRetention {
  const entry = ownEntry(snapshot.models, model)
  if ((entry?.retainTail ?? snapshot.retainTail) === false) return { kind: 'tokens', tokens: 0 }
  if (entry?.retainTokens !== undefined) return { kind: 'tokens', tokens: entry.retainTokens }
  if (entry?.retainRatio !== undefined) return { kind: 'ratio', ratio: entry.retainRatio }
  if (snapshot.retainTokens !== undefined) return { kind: 'tokens', tokens: snapshot.retainTokens }
  return { kind: 'ratio', ratio: snapshot.retainRatio }
}

/** Concrete retained tail token budget, matching DSH resolveCompactSpec. */
export function effectiveRetainTokens(
  snapshot: GoCompactionPolicySnapshot,
  model: string,
  contextWindow: number,
  reservedOutputTokens = 0,
): number {
  if (!Number.isFinite(contextWindow) || contextWindow <= 0
    || !Number.isFinite(reservedOutputTokens) || reservedOutputTokens < 0) return 0
  const messageBudget = Math.max(0, contextWindow - reservedOutputTokens)
  const retention = effectiveRetention(snapshot, model)
  return retention.kind === 'tokens' ? retention.tokens : Math.floor(messageBudget * retention.ratio)
}

/**
 * Plan per-model headroom adjustment so DSH triggers at the user's target ratio
 * instead of being prematurely capped by the global 65,536-token default headroom.
 * Hand-authored lower headroom values in cordis.patch.yml are preserved untouched;
 * when a hand-authored higher headroom must be tightened to satisfy the user's budget,
 * its original value is snapshotted so reset or relaxation restores it losslessly.
 */
export function planModelHeadroom(
  snapshot: GoCompactionPolicySnapshot,
  model: string,
  contextWindow: number,
  targetRatio: number,
  clearAll: boolean,
  managed?: GoManagedCompactionEntry,
  reservedOutputTokens = 0,
): ModelHeadroomPlan {
  const entry = ownEntry(snapshot.models, model)
  const currentHeadroom = effectiveHeadroomTokens(snapshot, model)
  const managedHeadroom = isPluginManagedHeadroom(snapshot, model, managed)
  const savedPrevious = managedHeadroom ? managed?.previousHeadroomTokens : undefined
  const baselineHeadroom = savedPrevious ?? snapshot.headroomTokens
  if (clearAll) {
    if (!managedHeadroom) {
      return { action: undefined, effectiveHeadroom: currentHeadroom }
    }
    if (savedPrevious !== undefined) {
      return {
        action: savedPrevious,
        effectiveHeadroom: savedPrevious,
        restoresManualHeadroom: true,
        previousHeadroomTokens: savedPrevious,
      }
    }
    return { action: null, effectiveHeadroom: snapshot.headroomTokens }
  }
  const targetTokens = Math.floor(contextWindow * targetRatio)
  const maxAllowedHeadroom = Math.max(0, contextWindow - reservedOutputTokens - targetTokens)
  if (maxAllowedHeadroom < currentHeadroom) {
    const manualOverride = entry?.headroomOverridden === true && !managedHeadroom
    const previous = manualOverride ? currentHeadroom : savedPrevious
    return {
      action: maxAllowedHeadroom,
      effectiveHeadroom: maxAllowedHeadroom,
      ...(manualOverride ? { overridesManualHeadroom: true } : {}),
      ...(previous === undefined ? {} : { previousHeadroomTokens: previous }),
    }
  }
  if (managedHeadroom && currentHeadroom < baselineHeadroom) {
    if (maxAllowedHeadroom >= baselineHeadroom) {
      if (savedPrevious !== undefined) {
        return {
          action: savedPrevious,
          effectiveHeadroom: savedPrevious,
          restoresManualHeadroom: true,
          previousHeadroomTokens: savedPrevious,
        }
      }
      return { action: null, effectiveHeadroom: snapshot.headroomTokens }
    }
    if (maxAllowedHeadroom > currentHeadroom) {
      return {
        action: maxAllowedHeadroom,
        effectiveHeadroom: maxAllowedHeadroom,
        ...(savedPrevious === undefined ? {} : { previousHeadroomTokens: savedPrevious }),
      }
    }
  }
  return { action: undefined, effectiveHeadroom: currentHeadroom }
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
