import type { Context } from '@deepseek-ai/cordis'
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function ratioOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 1 ? value : fallback
}

function headroomOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : fallback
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
  const models: Array<[string, GoCompactionPolicyModel]> = []
  if (Array.isArray(config.modelPolicies)) {
    for (const row of config.modelPolicies) {
      if (!isRecord(row) || row.provider !== PROVIDER_ID || typeof row.model !== 'string' || row.model.length === 0) continue
      const rawRatio = row.thresholdRatio
      const modelRatio = typeof rawRatio === 'number' && Number.isFinite(rawRatio) && rawRatio > 0 && rawRatio <= 1 ? rawRatio : undefined
      models.push([row.model, {
        ...(modelRatio === undefined ? {} : { thresholdRatio: modelRatio }),
        headroomTokens: headroomOr(row.headroomTokens, headroomTokens),
      }])
    }
  }
  return {
    available: true, thresholdRatio, headroomTokens, retainRatio,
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

/** Pure merge: change only this provider/model's thresholdRatio and preserve every unrelated field. */
export function updateThresholdRatio(
  raw: Record<string, unknown>, model: string, ratio: number | null,
): Record<string, unknown> {
  const existing = raw.modelPolicies
  if (existing !== undefined && !Array.isArray(existing)) throw new Error('dsh-compaction-basic modelPolicies is not an array')
  const policies = Array.isArray(existing) ? existing.map(row => isRecord(row) ? { ...row } : row) : []
  const index = policies.findIndex(row => isRecord(row) && row.provider === PROVIDER_ID && row.model === model)
  if (ratio === null) {
    if (index < 0) return raw
    const policy = policies[index]
    if (!isRecord(policy) || !Object.hasOwn(policy, 'thresholdRatio')) return raw
    const next = { ...policy }
    delete next.thresholdRatio
    if (Object.keys(next).length === 2) policies.splice(index, 1)
    else policies[index] = next
  } else {
    if (index >= 0) {
      const policy = policies[index]
      if (isRecord(policy) && policy.thresholdRatio === ratio) return raw
      policies[index] = { ...(isRecord(policy) ? policy : {}), provider: PROVIDER_ID, model, thresholdRatio: ratio }
    } else {
      policies.push({ provider: PROVIDER_ID, model, thresholdRatio: ratio })
    }
  }
  const next = { ...raw }
  if (policies.length === 0) delete next.modelPolicies
  else next.modelPolicies = policies
  return next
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
      if (updateThresholdRatio(current, input.model, input.ratio) === current) {
        return readCompactionPolicy(editor)
      }
      await editor.edit(entry, next => updateThresholdRatio(next, input.model, input.ratio))
    } catch (error) {
      if (error instanceof RemoteError) throw error
      const message = error instanceof Error ? error.message : String(error)
      throw badRequest(message.slice(0, 1024) || 'Could not update DSH compaction policy', error)
    }
    return readCompactionPolicy(editor)
  }
}
