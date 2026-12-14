import { shallowEqual } from '@deepseek-ai/dsh-client-store'
import type { SettingsPathOpView } from '@deepseek-ai/dsh-api-remotes/client'
import { SETTING_LIMITS, type NumericFieldLimit } from '../../shared/setting-limits.ts'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import {
  DEFAULT_TRANSPORT,
  DEFAULT_USAGE_DISPLAY,
  USAGE_DISPLAY_MODES,
  DEFAULT_USAGE_PILL_STYLE,
  USAGE_PILL_STYLES,
  DEFAULT_USAGE_PILL_BORDER,
  DEFAULT_SHOW_MODEL_MULTIPLIER,
  DEFAULT_SHOW_SIDEBAR_QUOTA,
  type UsagePillStyle,
  DEFAULT_OPENCODE_GO_THEME,
  OPENCODE_GO_THEMES,
  type OpencodeGoTheme,
  isGoPlan,
  resolveGoPlan,
  RETRY_MODES,
  DEFAULT_RETRY_INITIAL_DELAY_MS,
  DEFAULT_RETRY_MAX_RETRIES,
  DEFAULT_RETRY_MAX_DELAY_MS,
  resolveGoRetryFields,
  mergeGoRetryPolicy,
  type RetryMode,
  type OpencodeGoConfig,
  type OpencodeGoSettings,
  type OpencodeGoModelLimit,
  type OpencodeGoModelLimits,
  assertProxyURL,
} from '../../shared/contracts.ts'

export const IMMEDIATE_TEXT_FIELDS = ['usageDisplay', 'usagePillStyle', 'usagePillBorder', 'appearanceTheme', 'goPlan', 'showSidebarQuota', 'showModelMultiplier'] as const

export type ImmediateTextField = typeof IMMEDIATE_TEXT_FIELDS[number]

export const STAGED_TEXT_FIELDS = ['baseURL', 'transport', 'proxyURL', 'refreshMinutes',
  'streamIdleTimeoutMs', 'requestPreparationTimeoutMs', 'requestTimeoutMs',
  'retryMode', 'retryMaxRetries', 'retryMaxDelayMs',
  'maxImages', 'maxRequestImageBytes', 'requestImagePixelBudget', 'requestImageMaxBytes'] as const

const RETRY_UI_FIELDS = ['retryMode', 'retryMaxRetries', 'retryMaxDelayMs'] as const

type RetryUiField = typeof RETRY_UI_FIELDS[number]

function isRetryUiField(field: EditableField): field is RetryUiField {
  return (RETRY_UI_FIELDS as readonly string[]).includes(field)
}

export type StagedTextField = typeof STAGED_TEXT_FIELDS[number]

export const TEXT_FIELDS = [...IMMEDIATE_TEXT_FIELDS, ...STAGED_TEXT_FIELDS] as const

export type TextField = typeof TEXT_FIELDS[number]

export type ImmediateField = ImmediateTextField | 'modelLimits'

export const editableKeys = [...TEXT_FIELDS, 'modelLimits'] as const

export type EditableField = typeof editableKeys[number]

export interface FieldState { text: string; overridden: boolean; invalid: boolean }

export type Draft = { kind: 'text'; text: string } | { kind: 'clear' }
export type FieldWrite = { kind: 'set'; value: unknown } | { kind: 'clear' }
type Drafts = ReadonlyMap<StagedTextField, Draft>
type Snapshot = ConfigFormSnapshot<OpencodeGoSettings>

export const NUMERIC_FIELD_LIMITS: Partial<Record<TextField, NumericFieldLimit>> = {
  ...SETTING_LIMITS,
  retryMaxRetries: { step: 1, min: 0, max: Number.MAX_SAFE_INTEGER, unit: 'count', defaultValue: DEFAULT_RETRY_MAX_RETRIES },
  retryMaxDelayMs: { step: 'any', min: 1, max: MAX_TIMER_DELAY_MS, unit: 'ms', defaultValue: DEFAULT_RETRY_MAX_DELAY_MS },
}

function formatField(field: TextField, value: unknown): string {
  if (field === 'usageDisplay') return typeof value === 'string' ? value : DEFAULT_USAGE_DISPLAY
  if (field === 'usagePillStyle') {
    return typeof value === 'string' && (USAGE_PILL_STYLES as readonly string[]).includes(value)
      ? value : DEFAULT_USAGE_PILL_STYLE
  }
  if (field === 'usagePillBorder') return String(typeof value === 'boolean' ? value : DEFAULT_USAGE_PILL_BORDER)
  if (field === 'showModelMultiplier') return String(typeof value === 'boolean' ? value : DEFAULT_SHOW_MODEL_MULTIPLIER)
  if (field === 'appearanceTheme') return typeof value === 'string' ? value : DEFAULT_OPENCODE_GO_THEME
  if (field === 'goPlan') return resolveGoPlan(value)
  if (field === 'showSidebarQuota') return String(typeof value === 'boolean' ? value : DEFAULT_SHOW_SIDEBAR_QUOTA)
  if (field === 'transport') return value === 'http' || value === 'websocket' ? value : DEFAULT_TRANSPORT
  return typeof value === 'string' || typeof value === 'number' ? String(value) : ''
}

export function parseField(field: TextField, text: string, retryInitialDelayMs = DEFAULT_RETRY_INITIAL_DELAY_MS): FieldWrite | undefined {
  if (field === 'usageDisplay') return USAGE_DISPLAY_MODES.some(mode => mode === text) ? { kind: 'set', value: text as OpencodeGoConfig['usageDisplay'] } : undefined
  if (field === 'usagePillStyle') return USAGE_PILL_STYLES.some(style => style === text) ? { kind: 'set', value: text as UsagePillStyle } : undefined
  if (field === 'usagePillBorder') return text === 'true' || text === 'false' ? { kind: 'set', value: text === 'true' } : undefined
  if (field === 'appearanceTheme') return OPENCODE_GO_THEMES.some(theme => theme === text) ? { kind: 'set', value: text as OpencodeGoTheme } : undefined
  if (field === 'goPlan') return isGoPlan(text) ? { kind: 'set', value: text } : undefined
  if (field === 'showSidebarQuota' || field === 'showModelMultiplier') return text === 'true' || text === 'false' ? { kind: 'set', value: text === 'true' } : undefined
  if (field === 'transport') return text === 'http' || text === 'websocket' ? { kind: 'set', value: text } : undefined
  if (field === 'retryMode') return RETRY_MODES.some(mode => mode === text) ? { kind: 'set', value: text as RetryMode } : undefined
  const trimmed = text.trim()
  if (field === 'proxyURL') {
    try { assertProxyURL(trimmed); return { kind: 'set', value: trimmed } }
    catch { return undefined }
  }
  if (!trimmed) return { kind: 'clear' }
  if (field === 'baseURL') {
    try {
      const url = new URL(trimmed)
      return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash
        ? { kind: 'set', value: trimmed } : undefined
    } catch { return undefined }
  }
  const limit = NUMERIC_FIELD_LIMITS[field]
  if (limit === undefined) return undefined
  const value = Number(trimmed)
  if (!Number.isFinite(value) || limit.step === 1 && !Number.isSafeInteger(value)
    || value < limit.min || limit.max !== undefined && value > limit.max) return undefined
  if (field === 'retryMaxDelayMs' && value < retryInitialDelayMs) return undefined
  return { kind: 'set', value }
}

export function isImmediateTextField(field: TextField): field is ImmediateTextField {
  return (IMMEDIATE_TEXT_FIELDS as readonly string[]).includes(field)
}

function overridden(snapshot: Snapshot, field: keyof OpencodeGoSettings): boolean {
  return !!snapshot.user && Object.hasOwn(snapshot.user, field)
}

export function editDraft(current: Drafts, field: StagedTextField, draft: Draft) {
  const next = new Map(current)
  next.set(field, draft)
  if (field === 'retryMode' && draft.kind === 'text' && draft.text === 'always') {
    const retries = next.get('retryMaxRetries')
    if (retries?.kind === 'text' && !parseField('retryMaxRetries', retries.text)) next.delete('retryMaxRetries')
  }
  return next
}

function retrySnapshotPlan(snapshot: Snapshot, drafts: Drafts): {
  fields: Record<RetryUiField, FieldState>
  initialDelayMs: number
  invalid: boolean
  op?: SettingsPathOpView
  draftEntries: Array<readonly [RetryUiField, Draft]>
} {
  const currentPolicy = snapshot.value?.retryPolicy
  const basePolicy = (snapshot.base as OpencodeGoSettings | undefined)?.retryPolicy
  const currentFields = resolveGoRetryFields(currentPolicy)
  const baseFields = resolveGoRetryFields(basePolicy)
  const stored = overridden(snapshot, 'retryPolicy')

  const resolve = <T extends number | RetryMode>(
    field: RetryUiField, current: T, base: T, isOverridden: boolean, enabled = true,
  ) => {
    const draft = drafts.get(field)
    const reset = draft?.kind === 'clear'
    const text = draft?.kind === 'text' ? draft.text : String(reset ? base : current)
    const write = reset ? draft : parseField(field, text, currentFields.initialDelayMs)
    const changed = draft?.kind === 'text' && text !== String(current)
    return {
      value: write?.kind === 'set' ? write.value as T : write?.kind === 'clear' ? base : current,
      state: {
        text, invalid: enabled && !!draft && !write,
        overridden: !reset && (changed ? enabled && write?.kind === 'set' : stored && isOverridden),
      },
    }
  }
  const { value: effectiveMode, state: retryMode } = resolve(
    'retryMode', currentFields.mode, baseFields.mode, currentFields.mode !== baseFields.mode,
  )
  const { value: effectiveMaxRetries, state: retryMaxRetries } = resolve(
    'retryMaxRetries', currentFields.maxRetries, baseFields.maxRetries,
    currentFields.mode === 'normal' && (baseFields.mode !== 'normal' || currentFields.maxRetries !== baseFields.maxRetries),
    effectiveMode === 'normal',
  )
  const { value: effectiveMaxDelayMs, state: retryMaxDelayMs } = resolve(
    'retryMaxDelayMs', currentFields.maxDelayMs, baseFields.maxDelayMs, currentFields.maxDelayMs !== baseFields.maxDelayMs,
  )
  const fields = { retryMode, retryMaxRetries, retryMaxDelayMs }
  const draftEntries = RETRY_UI_FIELDS.flatMap(field => {
    const draft = drafts.get(field)
    return draft === undefined ? [] : [[field, draft] as const]
  })
  const invalid = RETRY_UI_FIELDS.some(field => fields[field].invalid)
  const result = { fields, invalid, draftEntries, initialDelayMs: currentFields.initialDelayMs }
  if (!draftEntries.length || invalid) return result

  const preservedRetryableCodes = currentPolicy?.mode === 'normal'
    ? currentFields.retryableCodes
    : baseFields.retryableCodes

  const matchesBase = effectiveMode === baseFields.mode
    && effectiveMaxDelayMs === baseFields.maxDelayMs
    && (effectiveMode === 'always' || effectiveMaxRetries === baseFields.maxRetries)
    && currentFields.initialDelayMs === baseFields.initialDelayMs
    && currentFields.jitterRatio === baseFields.jitterRatio
    && shallowEqual(preservedRetryableCodes, baseFields.retryableCodes)
  const matchesCurrent = currentPolicy !== undefined
    && effectiveMode === currentFields.mode
    && effectiveMaxDelayMs === currentFields.maxDelayMs
    && (effectiveMode === 'always' || effectiveMaxRetries === currentFields.maxRetries)

  let op: SettingsPathOpView | undefined
  if (matchesBase) {
    if (stored) op = { op: 'unset', path: ['retryPolicy'] }
  } else if (!matchesCurrent) {
    const nextPolicy = mergeGoRetryPolicy(currentPolicy, {
      mode: effectiveMode,
      maxRetries: effectiveMaxRetries,
      maxDelayMs: effectiveMaxDelayMs,
      retryableCodes: preservedRetryableCodes,
    })
    op = { op: 'set', path: ['retryPolicy'], value: nextPolicy as unknown as Extract<SettingsPathOpView, { op: 'set' }>['value'] }
  }
  return { ...result, op }
}

export function planDraft(snapshot: Snapshot, drafts: Drafts) {
  const retry = retrySnapshotPlan(snapshot, drafts)
  const fields = {} as Record<TextField, FieldState>
  const ops: SettingsPathOpView[] = []
  const writes = new Map<TextField, FieldWrite>()
  const applied: Array<readonly [StagedTextField, Draft]> = []
  let invalid = retry.invalid

  for (const field of TEXT_FIELDS) {
    if (isRetryUiField(field)) {
      fields[field] = retry.fields[field]
      continue
    }
    const draft = isImmediateTextField(field) ? undefined : drafts.get(field)
    const current = formatField(field, snapshot.value?.[field])
    const text = draft?.kind === 'text' ? draft.text : draft?.kind === 'clear'
      ? formatField(field, (snapshot.base as OpencodeGoSettings | undefined)?.[field]) : current
    const stored = overridden(snapshot, field)
    const changed = draft?.kind === 'text' && current !== text
    const write = draft?.kind === 'clear' ? draft : draft ? parseField(field, text) : undefined
    const bad = !!draft && !write
    fields[field] = {
      text, invalid: bad,
      overridden: draft?.kind === 'clear' ? false : changed ? write?.kind === 'set' : stored,
    }
    if (bad) invalid = true
    if (write && (changed || draft?.kind === 'clear' && stored)) writes.set(field, write)
  }

  // Preserve edit order. A single CAS writes the staged fields and the combined policy.
  for (const [field, draft] of drafts) {
    const write = writes.get(field)
    if (!write) continue
    ops.push(write.kind === 'clear' ? { op: 'unset', path: [field] }
      : { op: 'set', path: [field], value: write.value as Extract<SettingsPathOpView, { op: 'set' }>['value'] })
    applied.push([field, draft])
  }
  if (retry.op) ops.push(retry.op)
  applied.push(...retry.draftEntries)
  return {
    fields, retryInitialDelayMs: retry.initialDelayMs, ops, applied, dirty: invalid || ops.length > 0, invalid,
    modelLimits: { overridden: overridden(snapshot, 'modelLimits'), invalid: false },
    modelLimitDraft: modelLimitsOf(snapshot.value?.modelLimits),
  }
}

function modelLimitsOf(value: unknown): OpencodeGoModelLimits {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {}
  const limits: OpencodeGoModelLimits = {}
  for (const [id, entry] of Object.entries(value as Record<string, unknown>)) {
    if (entry === null) { limits[id] = null; continue }
    if (typeof entry !== 'object' || Array.isArray(entry)) continue
    const fields = entry as Record<string, unknown>
    const limit: OpencodeGoModelLimit = {}
    if (fields.contextWindow === null) limit.contextWindow = null
    if (fields.maxTokens === null) limit.maxTokens = null
    if (fields.thinkingBudgets === null) limit.thinkingBudgets = null
    if (Array.isArray(fields.thinkingBudgets) && fields.thinkingBudgets.length <= 16
      && fields.thinkingBudgets.every(value => typeof value === 'number' && Number.isSafeInteger(value) && value > 0)) {
      limit.thinkingBudgets = fields.thinkingBudgets
    }
    if (typeof fields.contextWindow === 'number' && Number.isSafeInteger(fields.contextWindow) && fields.contextWindow > 0) {
      limit.contextWindow = fields.contextWindow
    }
    if (typeof fields.maxTokens === 'number' && Number.isSafeInteger(fields.maxTokens) && fields.maxTokens > 0) {
      limit.maxTokens = fields.maxTokens
    }
    if (limit.contextWindow !== undefined || limit.maxTokens !== undefined || limit.thinkingBudgets !== undefined) limits[id] = limit
  }
  return limits
}
