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
  DEFAULT_USAGE_PANEL_STYLE,
  USAGE_PANEL_STYLES,
  DEFAULT_USAGE_PILL_BORDER,
  USAGE_PILL_MONTHLY_BORDER_MODES,
  resolveUsagePillMonthlyBorder,
  DEFAULT_SHOW_MODEL_MULTIPLIER,
  DEFAULT_SHOW_SIDEBAR_QUOTA,
  DEFAULT_SHOW_COMPOSER_USAGE,
  DEFAULT_SIDEBAR_QUOTA_STYLE,
  SIDEBAR_QUOTA_STYLES,
  type UsagePillStyle,
  type UsagePillMonthlyBorderMode,
  DEFAULT_OPENCODE_GO_THEME,
  OPENCODE_GO_THEMES,
  type OpencodeGoTheme,
  RETRY_MODES,
  STREAM_CLOSED_RETRY_CODE,
  DEFAULT_RETRY_INITIAL_DELAY_MS,
  DEFAULT_RETRY_MAX_RETRIES,
  DEFAULT_RETRY_MAX_DELAY_MS,
  resolveGoRetryFields,
  mergeGoRetryPolicy,
  type RetryMode,
  type OpencodeGoConfig,
  type OpencodeGoSettings,
  assertProxyURL,
  hasQueryOrFragment,
} from '../../shared/contracts.ts'

export const IMMEDIATE_TEXT_FIELDS = ['usageDisplay', 'usagePillStyle', 'usagePanelStyle', 'usagePillBorder', 'usagePillMonthlyBorder', 'appearanceTheme', 'showSidebarQuota', 'showComposerUsage', 'sidebarQuotaStyle', 'showModelMultiplier'] as const

export type ImmediateTextField = typeof IMMEDIATE_TEXT_FIELDS[number]

export const STAGED_TEXT_FIELDS = ['baseURL', 'transport', 'proxyURL', 'refreshMinutes',
  'streamIdleTimeoutMs', 'requestPreparationTimeoutMs', 'requestTimeoutMs',
  'retryMode', 'retryMaxRetries', 'retryMaxDelayMs', 'retryStreamClosed'] as const

const RETRY_UI_FIELDS = ['retryMode', 'retryMaxRetries', 'retryMaxDelayMs', 'retryStreamClosed'] as const

type RetryUiField = typeof RETRY_UI_FIELDS[number]

function isRetryUiField(field: TextField): field is RetryUiField {
  return (RETRY_UI_FIELDS as readonly string[]).includes(field)
}

export type StagedTextField = typeof STAGED_TEXT_FIELDS[number]

export const TEXT_FIELDS = [...IMMEDIATE_TEXT_FIELDS, ...STAGED_TEXT_FIELDS] as const

export type TextField = typeof TEXT_FIELDS[number]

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
  if (field === 'usagePanelStyle') return USAGE_PANEL_STYLES.find(style => style === value) ?? DEFAULT_USAGE_PANEL_STYLE
  if (field === 'usagePillBorder') return String(typeof value === 'boolean' ? value : DEFAULT_USAGE_PILL_BORDER)
  if (field === 'usagePillMonthlyBorder') return resolveUsagePillMonthlyBorder(value)
  if (field === 'showModelMultiplier') return String(typeof value === 'boolean' ? value : DEFAULT_SHOW_MODEL_MULTIPLIER)
  if (field === 'appearanceTheme') return typeof value === 'string' ? value : DEFAULT_OPENCODE_GO_THEME
  if (field === 'showComposerUsage') return String(typeof value === 'boolean' ? value : DEFAULT_SHOW_COMPOSER_USAGE)
  if (field === 'sidebarQuotaStyle') return SIDEBAR_QUOTA_STYLES.find(style => style === value) ?? DEFAULT_SIDEBAR_QUOTA_STYLE
  if (field === 'showSidebarQuota') return String(typeof value === 'boolean' ? value : DEFAULT_SHOW_SIDEBAR_QUOTA)
  if (field === 'transport') return value === 'http' || value === 'websocket' ? value : DEFAULT_TRANSPORT
  return typeof value === 'string' || typeof value === 'number' ? String(value) : ''
}

export function parseField(field: TextField, text: string, retryInitialDelayMs = DEFAULT_RETRY_INITIAL_DELAY_MS): FieldWrite | undefined {
  if (field === 'usageDisplay') return USAGE_DISPLAY_MODES.some(mode => mode === text) ? { kind: 'set', value: text as OpencodeGoConfig['usageDisplay'] } : undefined
  if (field === 'usagePillStyle') return USAGE_PILL_STYLES.some(style => style === text) ? { kind: 'set', value: text as UsagePillStyle } : undefined
  if (field === 'usagePanelStyle') {
    const value = USAGE_PANEL_STYLES.find(style => style === text)
    return value ? { kind: 'set', value } : undefined
  }
  if (field === 'usagePillBorder') return text === 'true' || text === 'false' ? { kind: 'set', value: text === 'true' } : undefined
  if (field === 'usagePillMonthlyBorder') return USAGE_PILL_MONTHLY_BORDER_MODES.some(mode => mode === text) ? { kind: 'set', value: text as UsagePillMonthlyBorderMode } : undefined
  if (field === 'appearanceTheme') return OPENCODE_GO_THEMES.some(theme => theme === text) ? { kind: 'set', value: text as OpencodeGoTheme } : undefined
  if (field === 'sidebarQuotaStyle') {
    const value = SIDEBAR_QUOTA_STYLES.find(style => style === text)
    return value ? { kind: 'set', value } : undefined
  }
  if (field === 'showSidebarQuota' || field === 'showComposerUsage' || field === 'showModelMultiplier') return text === 'true' || text === 'false' ? { kind: 'set', value: text === 'true' } : undefined
  if (field === 'transport') return text === 'http' || text === 'websocket' ? { kind: 'set', value: text } : undefined
  if (field === 'retryMode') return RETRY_MODES.some(mode => mode === text) ? { kind: 'set', value: text as RetryMode } : undefined
  if (field === 'retryStreamClosed') return text === 'true' || text === 'false' ? { kind: 'set', value: text === 'true' } : undefined
  const trimmed = text.trim()
  if (field === 'proxyURL') {
    try { assertProxyURL(trimmed); return { kind: 'set', value: trimmed } }
    catch { return undefined }
  }
  if (!trimmed) return { kind: 'clear' }
  if (field === 'baseURL') {
    try {
      const url = new URL(trimmed)
      return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !hasQueryOrFragment(url)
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
    for (const normalOnly of ['retryMaxRetries', 'retryStreamClosed'] as const) {
      const pending = next.get(normalOnly)
      if (pending?.kind === 'text' && !parseField(normalOnly, pending.text)) next.delete(normalOnly)
    }
  }
  return next
}

function setRetryCode(
  codes: readonly string[],
  code: string,
  enabled: boolean,
  baseOrder?: readonly string[],
): string[] {
  const has = codes.includes(code)
  if (enabled === has) return [...codes]
  if (!enabled) return codes.filter(entry => entry !== code)
  if (baseOrder) {
    const baseIndex = baseOrder.indexOf(code)
    if (baseIndex >= 0) {
      const after = new Set(baseOrder.slice(baseIndex + 1))
      const insertAt = codes.findIndex(entry => after.has(entry))
      if (insertAt >= 0) return [...codes.slice(0, insertAt), code, ...codes.slice(insertAt)]
    }
  }
  return [...codes, code]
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

  const resolve = <T extends number | RetryMode | boolean>(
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
  const preservedRetryableCodes = currentPolicy?.mode === 'normal'
    ? currentFields.retryableCodes
    : baseFields.retryableCodes
  const currentStreamClosed = preservedRetryableCodes.includes(STREAM_CLOSED_RETRY_CODE)
  const baseStreamClosed = baseFields.retryableCodes.includes(STREAM_CLOSED_RETRY_CODE)
  const { value: effectiveMode, state: retryMode } = resolve(
    'retryMode', currentFields.mode, baseFields.mode, currentFields.mode !== baseFields.mode,
  )
  const { value: effectiveMaxRetries, state: retryMaxRetries } = resolve(
    'retryMaxRetries', currentPolicy?.mode === 'always' ? baseFields.maxRetries : currentFields.maxRetries, baseFields.maxRetries,
    currentFields.mode === 'normal' && (baseFields.mode !== 'normal' || currentFields.maxRetries !== baseFields.maxRetries),
    effectiveMode === 'normal',
  )
  const { value: effectiveMaxDelayMs, state: retryMaxDelayMs } = resolve(
    'retryMaxDelayMs', currentFields.maxDelayMs, baseFields.maxDelayMs, currentFields.maxDelayMs !== baseFields.maxDelayMs,
  )
  const { value: effectiveStreamClosed, state: retryStreamClosed } = resolve(
    'retryStreamClosed', currentStreamClosed, baseStreamClosed,
    currentFields.mode === 'normal' && (baseFields.mode !== 'normal' || currentStreamClosed !== baseStreamClosed),
    effectiveMode === 'normal',
  )
  const effectiveRetryableCodes = setRetryCode(
    preservedRetryableCodes, STREAM_CLOSED_RETRY_CODE, effectiveStreamClosed, baseFields.retryableCodes,
  )
  if (effectiveMode === 'normal' && effectiveRetryableCodes.length === 0) {
    retryStreamClosed.invalid = true
  }
  const fields = { retryMode, retryMaxRetries, retryMaxDelayMs, retryStreamClosed }
  const draftEntries = RETRY_UI_FIELDS.flatMap(field => {
    const draft = drafts.get(field)
    return draft === undefined ? [] : [[field, draft] as const]
  })
  const invalid = RETRY_UI_FIELDS.some(field => fields[field].invalid)
  const result = { fields, invalid, draftEntries, initialDelayMs: currentFields.initialDelayMs }
  if (!draftEntries.length || invalid) return result

  const matchesBase = effectiveMode === baseFields.mode
    && effectiveMaxDelayMs === baseFields.maxDelayMs
    && (effectiveMode === 'always' || (
      effectiveMaxRetries === baseFields.maxRetries
      && shallowEqual(effectiveRetryableCodes, baseFields.retryableCodes)
    ))
    && currentFields.initialDelayMs === baseFields.initialDelayMs
    && currentFields.jitterRatio === baseFields.jitterRatio
  const matchesCurrent = currentPolicy !== undefined
    && effectiveMode === currentFields.mode
    && effectiveMaxDelayMs === currentFields.maxDelayMs
    && (effectiveMode === 'always' || (
      effectiveMaxRetries === currentFields.maxRetries
      && shallowEqual(effectiveRetryableCodes, currentFields.retryableCodes)
    ))

  let op: SettingsPathOpView | undefined
  if (matchesBase) {
    if (stored) op = { op: 'unset', path: ['retryPolicy'] }
  } else if (!matchesCurrent) {
    const nextPolicy = mergeGoRetryPolicy(currentPolicy, {
      mode: effectiveMode,
      maxRetries: effectiveMaxRetries,
      maxDelayMs: effectiveMaxDelayMs,
      retryableCodes: effectiveRetryableCodes,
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
    const baseText = formatField(field, (snapshot.base as OpencodeGoSettings | undefined)?.[field])
    const text = draft?.kind === 'text' ? draft.text : draft?.kind === 'clear'
      ? baseText : current
    const stored = overridden(snapshot, field)
    const rawWrite = draft?.kind === 'clear' ? draft : draft ? parseField(field, text) : undefined
    const clearProxyToEmptyBase = field === 'proxyURL' && draft?.kind === 'text'
      && rawWrite?.kind === 'set' && rawWrite.value === '' && baseText === ''
    const write = clearProxyToEmptyBase ? { kind: 'clear' as const } : rawWrite
    const changed = draft?.kind === 'text' && !clearProxyToEmptyBase
      && (field === 'proxyURL' && write?.kind === 'set' ? write.value !== current : current !== text)
    const bad = !!draft && !write
    fields[field] = {
      text, invalid: bad,
      overridden: draft?.kind === 'clear' || clearProxyToEmptyBase ? false : changed ? write?.kind === 'set' : stored,
    }
    if (bad) invalid = true
    if (write && (changed || (draft?.kind === 'clear' || clearProxyToEmptyBase) && stored)) writes.set(field, write)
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
  }
}
