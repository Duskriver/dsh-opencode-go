import type { Context } from '@deepseek-ai/cordis'
import { APP_IDENTITY } from '@deepseek-ai/dsh-llm'
import type { ConfigEditor } from '@deepseek-ai/dsh-config-editor'
import { RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import {
  COMPACTION_DEFAULT_HEADROOM_TOKENS,
  COMPACTION_DEFAULT_RETAIN_RATIO,
  COMPACTION_DEFAULT_THRESHOLD_RATIO,
  parseSetModelCompactionRatioInput,
  type CompactionUnavailableReason,
  type GoCompactionPolicyModel,
  type GoCompactionPolicySnapshot,
  type SetModelCompactionRatioInput,
} from '../shared/compaction.ts'
import { PROVIDER_ID } from '../shared/contracts.ts'

export const COMPACTION_BASIC_PLUGIN_NAME = '@deepseek-ai/dsh-compaction-basic'

// DSH 0.3 always retains the tail. In 0.4 retention is opt-in and model policies can override it.
const defaultRetainTail = !APP_IDENTITY.version.startsWith('0.4.')

function retainsTail(config: Record<string, unknown>, model?: Record<string, unknown>): boolean {
  const enabled = model?.retainTail ?? config.retainTail
  return typeof enabled === 'boolean' ? enabled : defaultRetainTail
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function ratioOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 1 ? value : fallback
}

function optionalRatio(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 1 ? value : undefined
}

function optionalNonNegativeInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

function optionalPositiveInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
}

function headroomOr(value: unknown, fallback: number): number {
  return optionalNonNegativeInt(value) ?? fallback
}

function shallowEqualRecord(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const keysA = Object.keys(a)
  const keysB = Object.keys(b)
  if (keysA.length !== keysB.length) return false
  return keysA.every(key => Object.hasOwn(b, key) && Object.is(a[key], b[key]))
}

export function unavailableCompactionPolicy(reason: CompactionUnavailableReason): GoCompactionPolicySnapshot {
  return {
    available: false, reason,
    thresholdRatio: COMPACTION_DEFAULT_THRESHOLD_RATIO,
    headroomTokens: COMPACTION_DEFAULT_HEADROOM_TOKENS,
    retainRatio: COMPACTION_DEFAULT_RETAIN_RATIO,
    models: {},
  }
}

/** Project the active compaction-basic configuration into the small shape the settings UI needs. */
export function compactionPolicyFromConfig(raw: unknown): GoCompactionPolicySnapshot {
  const config = isRecord(raw) ? raw : {}
  const thresholdRatio = ratioOr(config.thresholdRatio, COMPACTION_DEFAULT_THRESHOLD_RATIO)
  const headroomTokens = headroomOr(config.headroomTokens, COMPACTION_DEFAULT_HEADROOM_TOKENS)
  const retainRatio = ratioOr(config.retainRatio, COMPACTION_DEFAULT_RETAIN_RATIO)
  const retainTokens = optionalNonNegativeInt(config.retainTokens)
  const retainTail = retainsTail(config)
  const models: Array<[string, GoCompactionPolicyModel]> = []
  if (Array.isArray(config.modelPolicies)) {
    const seen = new Set<string>()
    for (const row of config.modelPolicies) {
      if (!isRecord(row) || typeof row.provider !== 'string' || typeof row.model !== 'string' || row.model.length === 0) continue
      const pairKey = `${row.provider}\u0000${row.model}`
      if (seen.has(pairKey)) return unavailableCompactionPolicy('compaction-ambiguous')
      seen.add(pairKey)
      if (row.provider !== PROVIDER_ID) continue
      const modelRatio = optionalRatio(row.thresholdRatio)
      const explicitHeadroom = optionalNonNegativeInt(row.headroomTokens)
      const modelMaxTokens = optionalPositiveInt(row.maxTokens)
      const modelRetainRatio = optionalRatio(row.retainRatio)
      const modelRetainTokens = optionalNonNegativeInt(row.retainTokens)
      models.push([row.model, {
        ...(typeof row.retainTail === 'boolean' ? { retainTail: row.retainTail } : {}),
        ...(modelRatio === undefined ? {} : { thresholdRatio: modelRatio }),
        headroomTokens: explicitHeadroom ?? headroomTokens,
        ...(explicitHeadroom === undefined ? {} : { headroomOverridden: true }),
        ...(modelMaxTokens === undefined ? {} : { maxTokens: modelMaxTokens }),
        ...(modelRetainRatio === undefined ? {} : { retainRatio: modelRetainRatio }),
        ...(modelRetainTokens === undefined ? {} : { retainTokens: modelRetainTokens }),
      }])
    }
  }
  return {
    available: true, thresholdRatio, headroomTokens, retainRatio,
    ...(retainTail ? {} : { retainTail }),
    ...(retainTokens === undefined ? {} : { retainTokens }),
    ...(optionalPositiveInt(config.maxTokens) !== undefined ? { explicitGlobalMaxTokens: true } : {}),
    models: Object.fromEntries(models),
  }
}

/** Read the effective compaction-basic policy, or report why the ratio editor is unavailable. */
export function readCompactionPolicy(editor: ConfigEditor | undefined): GoCompactionPolicySnapshot {
  if (editor === undefined) return unavailableCompactionPolicy('editor-unavailable')
  let rows: ReturnType<ConfigEditor['configuration']>
  try { rows = editor.configuration() } catch { return unavailableCompactionPolicy('unreadable') }
  const matches = rows.filter(row => row.entry.options.name === COMPACTION_BASIC_PLUGIN_NAME)
  if (matches.length === 0) return unavailableCompactionPolicy('compaction-unavailable')
  if (matches.length > 1) return unavailableCompactionPolicy('compaction-ambiguous')
  return compactionPolicyFromConfig(matches[0]!.entry.options.config)
}

function validateUpdatedEntry(raw: Record<string, unknown>, entry: Record<string, unknown>): void {
  const globalThreshold = ratioOr(raw.thresholdRatio, COMPACTION_DEFAULT_THRESHOLD_RATIO)
  const globalHeadroom = headroomOr(raw.headroomTokens, COMPACTION_DEFAULT_HEADROOM_TOKENS)
  const globalMaxTokens = optionalPositiveInt(raw.maxTokens) ?? globalHeadroom
  const effectiveThreshold = optionalRatio(entry.thresholdRatio) ?? globalThreshold

  const hasModelRetainTokens = optionalNonNegativeInt(entry.retainTokens) !== undefined
  const modelRetainRatio = optionalRatio(entry.retainRatio)
  const hasGlobalRetainTokens = optionalNonNegativeInt(raw.retainTokens) !== undefined
  const effectiveRetainRatio = hasModelRetainTokens ? undefined
    : modelRetainRatio !== undefined ? modelRetainRatio
      : hasGlobalRetainTokens ? undefined
        : ratioOr(raw.retainRatio, COMPACTION_DEFAULT_RETAIN_RATIO)

  if (retainsTail(raw, entry) && effectiveRetainRatio !== undefined && effectiveRetainRatio >= effectiveThreshold) {
    throw new Error(
      `BasicCompactionConfig: retainRatio (${effectiveRetainRatio}) must be less than the resolved thresholdRatio (${effectiveThreshold})`,
    )
  }

  const effectiveHeadroom = optionalNonNegativeInt(entry.headroomTokens)
  const effectiveMaxTokens = optionalPositiveInt(entry.maxTokens)
    ?? (optionalPositiveInt(raw.maxTokens) === undefined && effectiveHeadroom !== undefined ? effectiveHeadroom : globalMaxTokens)
  if (!Number.isSafeInteger(effectiveMaxTokens) || effectiveMaxTokens <= 0) {
    throw new Error('BasicCompactionConfig: maxTokens (explicit or from headroomTokens) must be a positive integer')
  }
}

/**
 * Pure merge: update this provider/model's thresholdRatio and/or headroomTokens
 * while preserving unrelated fields, guarding DSH's summary maxTokens fallback,
 * and pre-validating DSH invariants before disk writes.
 */
export function updateCompactionPolicy(
  raw: Record<string, unknown>, input: SetModelCompactionRatioInput,
): Record<string, unknown> {
  const existing = raw.modelPolicies
  if (existing !== undefined && !Array.isArray(existing)) throw new Error('dsh-compaction-basic modelPolicies is not an array')
  const policies = Array.isArray(existing) ? existing.map(row => isRecord(row) ? { ...row } : row) : []
  const matches: number[] = []
  for (let i = 0; i < policies.length; i++) {
    const row = policies[i]
    if (isRecord(row) && row.provider === PROVIDER_ID && row.model === input.model) matches.push(i)
  }
  if (matches.length > 1) {
    throw new Error(`BasicCompactionConfig: duplicate model policy for ${PROVIDER_ID}/${input.model}`)
  }
  const index = matches[0] ?? -1
  const basePolicy = index >= 0 && isRecord(policies[index]) ? policies[index] : undefined

  if (input.expectedHeadroomTokens !== undefined) {
    const currentExplicit = optionalNonNegativeInt(basePolicy?.headroomTokens) ?? null
    if (currentExplicit !== input.expectedHeadroomTokens) {
      throw new Error(
        `BasicCompactionConfig: headroomTokens for ${PROVIDER_ID}/${input.model} changed externally (expected ${String(input.expectedHeadroomTokens)}, found ${String(currentExplicit)}); refresh and retry`,
      )
    }
  }

  const globalHeadroom = headroomOr(raw.headroomTokens, COMPACTION_DEFAULT_HEADROOM_TOKENS)
  const explicitGlobalMaxTokens = optionalPositiveInt(raw.maxTokens)

  const nextPolicy: Record<string, unknown> = basePolicy
    ? { ...basePolicy }
    : { provider: PROVIDER_ID, model: input.model }

  if (input.ratio === null) {
    delete nextPolicy.thresholdRatio
  } else if (input.ratio !== undefined) {
    nextPolicy.thresholdRatio = input.ratio
  }

  if (input.headroomTokens === null) {
    delete nextPolicy.headroomTokens
    if (input.managedMaxTokens !== undefined && nextPolicy.maxTokens === input.managedMaxTokens) {
      delete nextPolicy.maxTokens
    }
  } else if (input.headroomTokens !== undefined) {
    nextPolicy.headroomTokens = input.headroomTokens
    if (input.restoreHeadroom) {
      if (input.managedMaxTokens !== undefined && nextPolicy.maxTokens === input.managedMaxTokens) {
        delete nextPolicy.maxTokens
      }
    } else if (explicitGlobalMaxTokens === undefined && (!basePolicy || !Object.hasOwn(basePolicy, 'maxTokens'))) {
      // DSH compaction-basic falls back policy.maxTokens to policy.headroomTokens when
      // global maxTokens is omitted; pin maxTokens so lowering headroom never shrinks
      // the summarization budget or fails DSH's positive-integer check when headroom is 0.
      if (globalHeadroom <= 0) {
        throw new Error('BasicCompactionConfig: global headroomTokens is 0 without explicit maxTokens')
      }
      nextPolicy.maxTokens = globalHeadroom
    }
  }

  const isEmptyEntry = Object.keys(nextPolicy).length === 2
  if (!isEmptyEntry) validateUpdatedEntry(raw, nextPolicy)
  if (basePolicy === undefined && isEmptyEntry) return raw
  if (basePolicy !== undefined && !isEmptyEntry && shallowEqualRecord(basePolicy, nextPolicy)) {
    return raw
  }

  if (isEmptyEntry) {
    if (index >= 0) policies.splice(index, 1)
  } else if (index >= 0) {
    policies[index] = nextPolicy
  } else {
    policies.push(nextPolicy)
  }

  const next = { ...raw }
  if (policies.length === 0) delete next.modelPolicies
  else next.modelPolicies = policies
  return next
}

/** Convenience wrapper that updates only this provider/model's thresholdRatio. */
export function updateThresholdRatio(
  raw: Record<string, unknown>, model: string, ratio: number | null,
): Record<string, unknown> {
  return updateCompactionPolicy(raw, { model, ratio })
}

function badRequest(message: string, cause?: unknown): RemoteError<'gateway/bad-request'> {
  return new RemoteError('gateway/bad-request', message, {}, cause === undefined ? undefined : { cause })
}

function basicEntry(editor: ConfigEditor) {
  const matches = editor.configuration().filter(row => row.entry.options.name === COMPACTION_BASIC_PLUGIN_NAME)
  if (matches.length === 0) throw badRequest('DSH built-in automatic compaction (dsh-compaction-basic) is not mounted in this profile')
  if (matches.length > 1) throw badRequest('More than one dsh-compaction-basic entry is mounted; refusing to choose one')
  return matches[0]!.entry
}

export interface GoCompactionServiceOptions {
  editor: () => ConfigEditor | undefined
}

export class GoCompactionService extends TypertRemoteService {
  constructor(ctx: Context, private readonly options: GoCompactionServiceOptions) {
    super(ctx, 'opencodeGoCompaction')
  }

  async read(): Promise<GoCompactionPolicySnapshot> {
    return readCompactionPolicy(this.options.editor())
  }

  async setRatio(rawInput: SetModelCompactionRatioInput): Promise<GoCompactionPolicySnapshot> {
    if (this.ctx.invocation !== undefined && this.ctx.invocation.peer.principal.kind !== 'owner') {
      throw badRequest('OpenCode Go compaction settings require the host owner')
    }
    let input: SetModelCompactionRatioInput
    try { input = parseSetModelCompactionRatioInput(rawInput) }
    catch (error) { throw badRequest(error instanceof Error ? error.message : 'Invalid compaction ratio input', error) }
    const editor = this.options.editor()
    if (editor === undefined) throw badRequest('DSH configuration editing is unavailable in this deployment')
    try {
      const entry = basicEntry(editor)
      const current = isRecord(entry.options.config) ? entry.options.config : {}
      // Pre-validate against DSH invariants before touching disk or triggering Loader reload.
      if (updateCompactionPolicy(current, input) === current) {
        return readCompactionPolicy(editor)
      }
      await editor.edit(entry, next => updateCompactionPolicy(next, input))
    } catch (error) {
      if (error instanceof RemoteError) throw error
      const message = error instanceof Error ? error.message : String(error)
      throw badRequest(message.slice(0, 1024) || 'Could not update DSH compaction policy', error)
    }
    return readCompactionPolicy(editor)
  }
}
