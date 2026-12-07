/** Typed settings drafts, account actions and remote data for the page. */
import type {} from '@deepseek-ai/dsh-api-settings-controller/remote'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { SettingsPathOpView } from '@deepseek-ai/dsh-api-remotes/client'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import {
  modelSettingsKey,
  type ModelSource,
  DEFAULT_USAGE_DISPLAY,
  USAGE_DISPLAY_MODES,
  DEFAULT_USAGE_PILL_STYLE,
  USAGE_PILL_STYLES,
  DEFAULT_USAGE_PILL_BORDER,
  DEFAULT_SHOW_MODEL_MULTIPLIER,
  DEFAULT_SHOW_SIDEBAR_QUOTA,
  LEGACY_USAGE_PILL_STYLE,
  type UsagePillStyle,
  DEFAULT_OPENCODE_GO_THEME,
  OPENCODE_GO_THEMES,
  type OpencodeGoTheme,
  DEFAULT_GO_PLAN,
  GO_PLANS,
  type GoPlan,
  SETTINGS_NAMESPACE,
  RETRY_MODES,
  DEFAULT_RETRY_INITIAL_DELAY_MS,
  resolveGoRetryFields,
  mergeGoRetryPolicy,
  type RetryMode,
  type OpencodeGoConfig,
  type OpencodeGoSettings,
  type OpencodeGoModelLimit,
  type OpencodeGoModelLimits,
  assertProxyURL,
  accountsOf,
  accountRefOf,
  type GoAccount,
  type GoModel,
  type GoModelCatalog,
  type GoUsage,
  type AccountCommand,
  type SettingsWriteResult,
  type SubagentPoolStatus,
} from '../contracts.ts'

export type { OpencodeGoSettings, OpencodeGoModelLimit, OpencodeGoModelLimits } from '../contracts.ts'

export const OPENCODE_GO_NS = SETTINGS_NAMESPACE

/**
 * Fields that apply the moment they change. Every non-advanced surface is
 * immediate, so the form has exactly one save gesture: the Advanced tab.
 */
export const IMMEDIATE_TEXT_FIELDS = ['usageDisplay', 'usagePillStyle', 'usagePillBorder', 'appearanceTheme', 'goPlan', 'showSidebarQuota', 'showModelMultiplier', 'freeEnabled'] as const

export type ImmediateTextField = typeof IMMEDIATE_TEXT_FIELDS[number]

/** Fields the Advanced tab keeps behind Save/Discard. */
export const STAGED_TEXT_FIELDS = ['baseURL', 'freeBaseURL', 'proxyURL', 'refreshMinutes',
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

/** An immediate field also covers the per-model capacity map. */
export type ImmediateField = ImmediateTextField | 'modelLimits'

export const editableKeys = [...TEXT_FIELDS, 'modelLimits'] as const

export type EditableField = typeof editableKeys[number]

export interface FieldState { text: string; overridden: boolean; invalid: boolean }

export interface FormActions {
  edit(field: TextField, text: string): void
  editModelLimits(value: OpencodeGoModelLimits): void
  resetField(field: EditableField): void
  save(): void
  discard(): void
}

/** Settings-document availability, as the Host ConfigForm reports it. */
export type SettingsStatus = 'loading' | 'ready' | 'unavailable'

interface FormShell {
  status: SettingsStatus
  writable: boolean
  dirty: boolean
  invalid: boolean
  saving: boolean
  failed: boolean
}

type Draft = { kind: 'text'; text: string } | { kind: 'limits'; value: OpencodeGoModelLimits } | { kind: 'clear' }

interface PlannedWrite { field: EditableField; draft: Draft; write: FieldWrite | undefined }

type FieldWrite = { kind: 'set'; value: unknown } | { kind: 'clear' }

/**
 * Numeric bounds mirrored from the Host settings schema (`src/config.ts`), so an
 * out-of-range draft is marked invalid here instead of being refused after Save
 * with no field-level explanation. `MAX_TIMER_DELAY_MS` is the Host's own constant.
 */
export interface NumericFieldLimit { integer: boolean; min: number; max?: number }

export const NUMERIC_FIELD_LIMITS: Partial<Record<TextField, NumericFieldLimit>> = {
  refreshMinutes: { integer: true, min: 1, max: 7 * 24 * 60 },
  streamIdleTimeoutMs: { integer: false, min: Number.MIN_VALUE, max: MAX_TIMER_DELAY_MS },
  requestPreparationTimeoutMs: { integer: true, min: 1, max: MAX_TIMER_DELAY_MS },
  requestTimeoutMs: { integer: true, min: 1, max: MAX_TIMER_DELAY_MS },
  retryMaxRetries: { integer: true, min: 0, max: Number.MAX_SAFE_INTEGER },
  retryMaxDelayMs: { integer: false, min: 1, max: MAX_TIMER_DELAY_MS },
  maxImages: { integer: true, min: 1, max: Number.MAX_SAFE_INTEGER },
  maxRequestImageBytes: { integer: true, min: 1 },
  requestImagePixelBudget: { integer: true, min: 1 },
  requestImageMaxBytes: { integer: true, min: 1 },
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
  if (field === 'goPlan') return typeof value === 'string' && (GO_PLANS as readonly string[]).includes(value) ? value : DEFAULT_GO_PLAN
  if (field === 'showSidebarQuota') return String(typeof value === 'boolean' ? value : DEFAULT_SHOW_SIDEBAR_QUOTA)
  if (field === 'freeEnabled') return String(value === true)
  return typeof value === 'string' || typeof value === 'number' ? String(value) : ''
}

function parseField(field: TextField, text: string, retryInitialDelayMs = DEFAULT_RETRY_INITIAL_DELAY_MS): FieldWrite | undefined {
  if (field === 'usageDisplay') return USAGE_DISPLAY_MODES.some(mode => mode === text) ? { kind: 'set', value: text as OpencodeGoConfig['usageDisplay'] } : undefined
  if (field === 'usagePillStyle') return USAGE_PILL_STYLES.some(style => style === text) ? { kind: 'set', value: text as UsagePillStyle } : undefined
  if (field === 'usagePillBorder') return text === 'true' || text === 'false' ? { kind: 'set', value: text === 'true' } : undefined
  if (field === 'appearanceTheme') return OPENCODE_GO_THEMES.some(theme => theme === text) ? { kind: 'set', value: text as OpencodeGoTheme } : undefined
  if (field === 'goPlan') return GO_PLANS.some(plan => plan === text) ? { kind: 'set', value: text as GoPlan } : undefined
  if (field === 'showSidebarQuota' || field === 'showModelMultiplier' || field === 'freeEnabled') return text === 'true' || text === 'false' ? { kind: 'set', value: text === 'true' } : undefined
  if (field === 'retryMode') return RETRY_MODES.some(mode => mode === text) ? { kind: 'set', value: text as RetryMode } : undefined
  const trimmed = text.trim()
  if (field === 'proxyURL') {
    try { assertProxyURL(trimmed); return { kind: 'set', value: trimmed } }
    catch { return undefined }
  }
  if (!trimmed) return { kind: 'clear' }
  if (field === 'baseURL' || field === 'freeBaseURL') {
    try {
      const url = new URL(trimmed)
      // The Host rejects embedded credentials without echoing them; refusing here
      // keeps the draft field-level invalid instead of failing the whole Save.
      return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash
        ? { kind: 'set', value: trimmed } : undefined
    } catch { return undefined }
  }
  const limit = NUMERIC_FIELD_LIMITS[field]
  if (limit === undefined) return undefined
  const value = Number(trimmed)
  if (!Number.isFinite(value) || limit.integer && !Number.isSafeInteger(value)
    || value < limit.min || limit.max !== undefined && value > limit.max) return undefined
  if (field === 'retryMaxDelayMs' && value < retryInitialDelayMs) return undefined
  return { kind: 'set', value }
}

/** Immediate fields write on change; staged fields wait for the Advanced save. */
function isImmediateTextField(field: TextField): field is ImmediateTextField {
  return (IMMEDIATE_TEXT_FIELDS as readonly string[]).includes(field)
}

/** Structural comparison keeps model capacities as objects throughout editing and saving. */
function sameValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object' || Array.isArray(left) !== Array.isArray(right)) return false
  const l = left as Record<string, unknown>, r = right as Record<string, unknown>
  const keys = Object.keys(l)
  return keys.length === Object.keys(r).length && keys.every(key => Object.hasOwn(r, key) && sameValue(l[key], r[key]))
}

/** The gateway's model listing as the page reports it. */
export type OpencodeGoModels =
  /** Not asked for yet; the page asks once it mounts. */
  | { readonly status: 'idle' }
  /** A listing request is outstanding. */
  | { readonly status: 'loading' }
  /**
   * The gateway answered: a count/preview for the compact summary plus every
   * discovered entry used by the capacity editor.
   */
  | {
    readonly status: 'ready'
    readonly count: number
    readonly preview: readonly string[]
    readonly entries: readonly GoModel[]
    readonly stale?: boolean
    readonly message?: string
    readonly refreshing?: boolean
    readonly sources?: GoModelCatalog['sources']
  }
  /** The listing could not be read; `message` is the Host's own diagnostic. */
  | { readonly status: 'failed'; readonly message?: string; readonly sources?: GoModelCatalog['sources'] }

/** A failure on one source must not hide the other source's usable models. */
export function modelsForSource(models: OpencodeGoModels, source: ModelSource): OpencodeGoModels {
  if (models.status !== 'ready') return models
  const entries = models.entries.filter(model => (model.source ?? 'go') === source)
  const status = models.sources?.[source]
  return { ...models, entries, count: entries.length, preview: entries.map(model => model.name ?? model.id),
    ...(status === undefined ? {} : { stale: status.error !== undefined, message: status.error }) }
}

export type ExecuteAccountCommand = (command: AccountCommand) => Promise<SettingsWriteResult>

export interface GoAccountView extends GoAccount {
  configured?: boolean
  writable?: boolean
  usage?: GoUsage
  updatedAt?: number
  stale?: boolean
  loading?: boolean
  failed?: boolean
  /** Why the last quota read failed, safe to show: it carries no credential value. */
  problem?: string
}

export interface GoAccountsState {
  entries: readonly GoAccountView[]
  activeRef: string
  autoSwitch: boolean
  autoAssignSubagents: boolean
  excludeDefaultFromSubagentPool: boolean
  subagentPool?: SubagentPoolStatus
  busy: boolean
  blocked: boolean
  refreshing: boolean
  failure?: 'write' | 'cleanup' | 'remove' | 'read'
}

export function subagentPoolBlocker(state: GoAccountsState, writable: boolean) {
  if (!writable) return 'subagentPoolReadOnly' as const
  const pool = state.subagentPool
  if (!pool || pool.accounts.some(account => account.state === 'unknown')) return 'subagentPoolPending' as const
  if (pool.configuredCount < 2) return 'subagentPoolNeedsAccounts' as const
  return undefined
}

export function subagentPoolProblem(state: GoAccountsState, writable: boolean) {
  const blocker = subagentPoolBlocker(state, writable)
  if (blocker !== undefined) return blocker
  if (state.subagentPool!.ready) return undefined
  return 'subagentPoolNeedsSelection' as const
}

export function subagentPoolCooling(state: GoAccountsState): boolean {
  const pool = state.subagentPool
  return state.autoAssignSubagents && pool?.ready === true && pool.coolingRefs?.length === pool.eligibleRefs.length
}

function operationId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')
}

export interface GoAccountsActions {
  loadAccounts: () => void
  addAccount: (name: string, key: string, plan?: GoPlan) => Promise<boolean>
  /** A newly opened addition form owns a fresh ID; retries keep its existing ID. */
  resetAddition?: () => void
  renameAccount: (ref: string, name: string) => Promise<boolean>
  removeAccount: (ref: string) => Promise<boolean>
  selectAccount: (ref: string) => Promise<boolean>
  setAutoSwitch: (next: boolean) => Promise<boolean>
  setAutoAssignSubagents?: (next: boolean) => Promise<boolean>
  setExcludeDefaultFromSubagentPool?: (next: boolean) => Promise<boolean>
  setSubagentPoolParticipation?: (ref: string, next: boolean) => Promise<boolean>
  replaceAccountKey: (ref: string, key: string) => Promise<boolean>
  /** Move one account to a new position; the first row becomes the preferred account. */
  moveAccount: (ref: string, toIndex: number) => Promise<boolean>
  /** Display-only subscription tier for translating this account's quota percentages into calls/tokens. */
  setAccountPlan?: (ref: string, plan: GoPlan) => Promise<boolean>
}

export interface OpencodeGoSectionState extends FormShell {
  accounts: GoAccountsState
  enabled: boolean
  /** Whether the opt-in sidebar row and its console page are registered. */
  sidebarEntry: boolean
  /** The sidebar-entry switch write failed; the switch itself is elsewhere. */
  sidebarEntryFailed: boolean
  /** The last immediate settings write that did not land, named for its surface. */
  writeFailed?: ImmediateField
  usageDisplay: FieldState
  showSidebarQuota: FieldState
  showModelMultiplier: FieldState
  freeEnabled: FieldState
  usagePillStyle: FieldState
  usagePillBorder: FieldState
  appearanceTheme: FieldState
  goPlan: FieldState
  /** Last saved theme; text drafts preview without switching the applied interface. */
  appliedAppearanceTheme: OpencodeGoTheme
  modelVisibility: Readonly<Record<string, boolean>>
  pickerSaving: boolean
  pickerFailed: boolean
  /** The provider `enabled` switch write failed; separate from model visibility. */
  enabledFailed: boolean
  baseURL: FieldState
  freeBaseURL: FieldState
  proxyURL: FieldState
  refreshMinutes: FieldState
  streamIdleTimeoutMs: FieldState
  requestPreparationTimeoutMs: FieldState
  requestTimeoutMs: FieldState
  retryMode: FieldState
  retryMaxRetries: FieldState
  retryMaxDelayMs: FieldState
  maxImages: FieldState
  maxRequestImageBytes: FieldState
  requestImagePixelBudget: FieldState
  requestImageMaxBytes: FieldState
  models: OpencodeGoModels
  modelLimits: Omit<FieldState, 'text'>
  modelLimitDraft: OpencodeGoModelLimits
}

export interface OpencodeGoSectionFace extends FormActions, GoAccountsActions {
  hooks: { opencodeGo: SnapshotStore<OpencodeGoSectionState> }
  loadModels(): void
  setEnabled(next: boolean): void
  /** Opt the sidebar row and the console page in or out; applied immediately. */
  setSidebarEntry(next: boolean): void
  setModelEnabled(id: string | readonly string[], next: boolean): void
}

/** One controller owns the page's typed drafts and immediate account operations. */
export class OpencodeGoSectionController {
  private readonly drafts = new Map<EditableField, Draft>()
  private readonly store: SnapshotStore<OpencodeGoSectionState>
  private readonly unsubscribe: () => void
  private saving = false
  private failed = false
  private pickerSaving = false
  private pickerFailed = false
  private enabledFailed = false
  private sidebarEntryFailed = false
  private writeFailed: ImmediateField | undefined
  private immediateSaving = 0
  private models: OpencodeGoModels = { status: 'idle' }
  private modelsRequest = 0
  private face: OpencodeGoSectionFace | undefined
  private accountRows = new Map<string, GoAccountView>()
  private accountBusy = false
  private accountRefreshing = false
  private accountFailure: GoAccountsState['failure']
  private accountEpoch = 0
  private accountsIdentity = ''
  private accountsLoaded = false
  private poolRequest = 0
  private poolIdentity = ''
  private poolStatus: SubagentPoolStatus | undefined
  private poolRetry: ReturnType<typeof setTimeout> | undefined
  private disposed = false
  private addition: { name: string; id: string } | undefined

  constructor(
    private readonly scope: ConfigForm<OpencodeGoSettings>,
    private readonly ctx: ClientContext,
    private readonly readModels: () => Promise<RemoteResult<GoModelCatalog>> = async () => {
      return ctx.remote.opencodeGoModels.read()
    },
    private readonly readUsage: (ref: string) => Promise<GoUsage> = async ref => {
      const result = await ctx.remote.opencodeGoUsage.readAccount(ref)
      if (!result.ok) throw result.error
      return result.value
    },
    private readonly executeAccountCommand: ExecuteAccountCommand = async command => {
      const result = await ctx.remote.opencodeGoAccounts.execute(command)
      return result.ok ? result.value : 'unknown'
    },
    private readonly readSubagentPool: () => Promise<RemoteResult<SubagentPoolStatus> | undefined> = async () =>
      ctx.remote.opencodeGoAccounts?.readSubagentPool?.(),
  ) {
    this.syncAccounts()
    this.store = createSnapshotStore(this.projection())
    const endpoint = () => [scope.getSnapshot().value?.baseURL, scope.getSnapshot().value?.freeBaseURL, scope.getSnapshot().value?.proxyURL]
    let network = endpoint()
    this.unsubscribe = scope.subscribe(() => {
      this.syncAccounts()
      const next = endpoint()
      if (!sameValue(network, next)) {
        network = next
        this.modelsRequest++
        this.models = { status: 'idle' }
      }
      this.publish()
    })
  }

  dispose(): void {
    this.disposed = true
    this.accountEpoch++
    this.modelsRequest++
    this.cancelPoolRetry()
    this.unsubscribe()
  }

  private publish(): void { if (!this.disposed) this.store.set(this.projection()) }
  private blocked(): boolean { return this.saving || this.pickerSaving }
  private stored(field: keyof OpencodeGoSettings): boolean {
    const user = this.scope.getSnapshot().user
    return !!user && Object.hasOwn(user, field)
  }

  private value(field: EditableField): unknown {
    const draft = this.drafts.get(field)
    if (draft?.kind === 'limits') return draft.value
    const snapshot = this.scope.getSnapshot()
    if (isRetryUiField(field)) {
      const policy = draft?.kind === 'clear'
        ? (snapshot.base as OpencodeGoSettings | undefined)?.retryPolicy
        : snapshot.value?.retryPolicy
      const fields = resolveGoRetryFields(policy)
      if (field === 'retryMode') return fields.mode
      if (field === 'retryMaxRetries') return String(fields.maxRetries)
      return String(fields.maxDelayMs)
    }
    return draft?.kind === 'clear' ? (snapshot.base as OpencodeGoSettings | undefined)?.[field] : snapshot.value?.[field]
  }

  private retrySnapshotPlan(): {
    fields: Record<RetryUiField, FieldState>
    dirty: boolean
    invalid: boolean
    op?: SettingsPathOpView
    draftEntries: Array<readonly [RetryUiField, Draft]>
  } {
    const snapshot = this.scope.getSnapshot()
    const currentPolicy = snapshot.value?.retryPolicy
    const basePolicy = (snapshot.base as OpencodeGoSettings | undefined)?.retryPolicy
    const currentFields = resolveGoRetryFields(currentPolicy)
    const baseFields = resolveGoRetryFields(basePolicy)
    const stored = this.stored('retryPolicy')

    const readText = (field: RetryUiField, source: 'current' | 'base'): string => {
      const fields = source === 'base' ? baseFields : currentFields
      if (field === 'retryMode') return fields.mode
      if (field === 'retryMaxRetries') return String(fields.maxRetries)
      return String(fields.maxDelayMs)
    }

    const modeDraft = this.drafts.get('retryMode')
    const modeText = modeDraft?.kind === 'text' ? modeDraft.text : readText('retryMode', modeDraft?.kind === 'clear' ? 'base' : 'current')
    const modeWrite = modeDraft?.kind === 'clear' ? { kind: 'clear' as const } : parseField('retryMode', modeText, currentFields.initialDelayMs)
    const modeInvalid = !!modeDraft && !modeWrite
    const effectiveMode: RetryMode = modeWrite?.kind === 'set'
      ? modeWrite.value as RetryMode
      : modeDraft?.kind === 'clear' ? baseFields.mode : currentFields.mode

    const maxRetriesDraft = this.drafts.get('retryMaxRetries')
    const maxRetriesText = maxRetriesDraft?.kind === 'text'
      ? maxRetriesDraft.text
      : readText('retryMaxRetries', maxRetriesDraft?.kind === 'clear' ? 'base' : 'current')
    const maxRetriesWrite = maxRetriesDraft?.kind === 'clear'
      ? { kind: 'clear' as const }
      : parseField('retryMaxRetries', maxRetriesText, currentFields.initialDelayMs)
    const maxRetriesInvalid = effectiveMode === 'normal' && !!maxRetriesDraft && !maxRetriesWrite
    const effectiveMaxRetries = maxRetriesWrite?.kind === 'set'
      ? maxRetriesWrite.value as number
      : maxRetriesWrite?.kind === 'clear' ? baseFields.maxRetries : currentFields.maxRetries

    const maxDelayDraft = this.drafts.get('retryMaxDelayMs')
    const maxDelayText = maxDelayDraft?.kind === 'text'
      ? maxDelayDraft.text
      : readText('retryMaxDelayMs', maxDelayDraft?.kind === 'clear' ? 'base' : 'current')
    const maxDelayWrite = maxDelayDraft?.kind === 'clear'
      ? { kind: 'clear' as const }
      : parseField('retryMaxDelayMs', maxDelayText, currentFields.initialDelayMs)
    const maxDelayInvalid = !!maxDelayDraft && !maxDelayWrite
    const effectiveMaxDelayMs = maxDelayWrite?.kind === 'set'
      ? maxDelayWrite.value as number
      : maxDelayWrite?.kind === 'clear' ? baseFields.maxDelayMs : currentFields.maxDelayMs

    const modeChanged = modeDraft?.kind === 'text' && modeText !== readText('retryMode', 'current')
    const maxRetriesChanged = maxRetriesDraft?.kind === 'text' && maxRetriesText !== readText('retryMaxRetries', 'current')
    const maxDelayChanged = maxDelayDraft?.kind === 'text' && maxDelayText !== readText('retryMaxDelayMs', 'current')

    const fields: Record<RetryUiField, FieldState> = {
      retryMode: {
        text: modeText,
        overridden: modeDraft?.kind === 'clear' ? false : modeChanged ? modeWrite?.kind === 'set' : stored && currentFields.mode !== baseFields.mode,
        invalid: modeInvalid,
      },
      retryMaxRetries: {
        text: maxRetriesText,
        overridden: maxRetriesDraft?.kind === 'clear'
          ? false
          : maxRetriesChanged
            ? effectiveMode === 'normal' && maxRetriesWrite?.kind === 'set'
            : stored && currentFields.mode === 'normal' && (baseFields.mode !== 'normal' || currentFields.maxRetries !== baseFields.maxRetries),
        invalid: maxRetriesInvalid,
      },
      retryMaxDelayMs: {
        text: maxDelayText,
        overridden: maxDelayDraft?.kind === 'clear'
          ? false
          : maxDelayChanged
            ? maxDelayWrite?.kind === 'set'
            : stored && currentFields.maxDelayMs !== baseFields.maxDelayMs,
        invalid: maxDelayInvalid,
      },
    }

    const draftEntries = RETRY_UI_FIELDS.flatMap(field => {
      const draft = this.drafts.get(field)
      return draft === undefined ? [] : [[field, draft] as const]
    })
    const invalid = modeInvalid || maxRetriesInvalid || maxDelayInvalid
    if (draftEntries.length === 0) return { fields, dirty: false, invalid: false, draftEntries }
    if (invalid) return { fields, dirty: true, invalid: true, draftEntries }

    const preservedRetryableCodes = currentPolicy?.mode === 'normal'
      ? currentFields.retryableCodes
      : baseFields.retryableCodes

    const matchesBase = effectiveMode === baseFields.mode
      && effectiveMaxDelayMs === baseFields.maxDelayMs
      && (effectiveMode === 'always' || effectiveMaxRetries === baseFields.maxRetries)
      && currentFields.initialDelayMs === baseFields.initialDelayMs
      && currentFields.jitterRatio === baseFields.jitterRatio
      && sameValue(preservedRetryableCodes, baseFields.retryableCodes)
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
    return { fields, dirty: op !== undefined, invalid: false, ...(op === undefined ? {} : { op }), draftEntries }
  }

  private field(field: TextField): FieldState {
    if (isRetryUiField(field)) return this.retrySnapshotPlan().fields[field]
    const draft = this.drafts.get(field)
    const snapshot = this.scope.getSnapshot()
    const legacyPlainBorder = field === 'usagePillBorder' && !draft && !this.stored('usagePillBorder')
      && (snapshot.value?.usagePillStyle as string | undefined) === LEGACY_USAGE_PILL_STYLE
    const text = draft?.kind === 'text' ? draft.text
      : legacyPlainBorder ? 'false' : formatField(field, this.value(field))
    const write = draft?.kind === 'clear' ? { kind: 'clear' as const } : parseField(field, text)
    const changed = draft?.kind === 'text' && text !== formatField(field, snapshot.value?.[field])
    return { text, overridden: draft?.kind === 'clear' ? false : changed ? write?.kind === 'set' : this.stored(field), invalid: !!draft && !write }
  }

  private plan() {
    const value = this.scope.getSnapshot().value
    return [...this.drafts].flatMap<PlannedWrite>(([field, draft]) => {
      if (isRetryUiField(field)) return []
      if (draft.kind === 'clear') return this.stored(field) ? [{ field, draft, write: { kind: 'clear' as const } as FieldWrite | undefined }] : []
      if (draft.kind === 'limits') return sameValue(draft.value, value?.modelLimits) ? []
        : [{ field, draft, write: { kind: 'set' as const, value: draft.value } as FieldWrite | undefined }]
      if (field === 'modelLimits' || draft.text === formatField(field, value?.[field])) return []
      return [{ field, draft, write: parseField(field, draft.text) }]
    })
  }

  private projection(): OpencodeGoSectionState {
    const snapshot = this.scope.getSnapshot()
    const plan = this.plan()
    const retry = this.retrySnapshotPlan()
    return {
      status: snapshot.status, writable: snapshot.writable,
      dirty: plan.length > 0 || retry.dirty, invalid: plan.some(item => !item.write) || retry.invalid,
      saving: this.saving || this.accountBusy || this.immediateSaving > 0, failed: this.failed,
      accounts: this.accountState(), enabled: snapshot.value?.enabled ?? true,
      sidebarEntry: snapshot.value?.sidebarEntry === true, sidebarEntryFailed: this.sidebarEntryFailed,
      ...this.writeFailed === undefined ? {} : { writeFailed: this.writeFailed },
      ...Object.fromEntries(TEXT_FIELDS.map(field => [field, isRetryUiField(field) ? retry.fields[field] : this.field(field)])) as Record<TextField, FieldState>,
      appliedAppearanceTheme: snapshot.value?.appearanceTheme ?? DEFAULT_OPENCODE_GO_THEME,
      modelVisibility: snapshot.value?.modelVisibility ?? {}, pickerSaving: this.pickerSaving, pickerFailed: this.pickerFailed,
      enabledFailed: this.enabledFailed,
      models: this.models,
      modelLimits: { overridden: this.drafts.get('modelLimits')?.kind === 'limits' || !this.drafts.has('modelLimits') && this.stored('modelLimits'), invalid: false },
      modelLimitDraft: modelLimitsOf(this.value('modelLimits')),
    }
  }

  /**
   * Edit one field. Immediate fields (everything outside the Advanced tab) are
   * written straight away; only staged fields keep a draft behind Save.
   * @param field - the field being edited.
   * @param text - the control's text form.
   */
  private edit(field: TextField, text: string): void {
    if (isImmediateTextField(field)) {
      const write = parseField(field, text)
      if (write === undefined) {
        this.writeFailed = field
        this.publish()
        return
      }
      void this.writeImmediate(field, write)
      return
    }
    this.editStaged(field, { kind: 'text', text })
  }

  /** Keep a draft the Advanced tab saves on its own gesture. */
  private editStaged(field: EditableField, draft: Draft): void {
    this.drafts.set(field, draft)
    if (field === 'retryMode' && draft.kind === 'text' && draft.text === 'always') {
      const maxRetriesDraft = this.drafts.get('retryMaxRetries')
      if (maxRetriesDraft?.kind === 'text' && !parseField('retryMaxRetries', maxRetriesDraft.text)) {
        this.drafts.delete('retryMaxRetries')
      }
    }
    this.failed = false
    this.publish()
  }

  /**
   * Write one immediate value straight through the Host form. A refused or
   * failed write names its field so the surface that owns it can say so; only a
   * later write of that same field clears the notice. A staged-save failure
   * belongs to the Advanced draft and is never cleared from here.
   * @param field - immediate field being written.
   * @param write - the value, or the clear that restores the base layer.
   */
  private async writeImmediate(field: ImmediateField, write: FieldWrite): Promise<void> {
    if (!this.scope.getSnapshot().writable) return
    this.immediateSaving++
    if (this.writeFailed === field) this.writeFailed = undefined
    this.publish()
    try {
      const accepted = write.kind === 'clear'
        ? await this.scope.unset(field)
        : await this.scope.set(field, write.value as OpencodeGoConfig[ImmediateField])
      if (!accepted) this.writeFailed = field
    } catch {
      this.writeFailed = field
    } finally {
      this.immediateSaving--
      this.publish()
    }
  }

  /**
   * Change one per-model capacity override, applied as soon as the editor
   * settles a value.
   * @param value - the complete override map.
   */
  editModelLimits(value: OpencodeGoModelLimits): void {
    void this.writeImmediate('modelLimits', { kind: 'set', value: structuredClone(value) })
  }

  /**
   * Restore one field to its inherited value. Outside the Advanced tab the
   * clear is written immediately; Advanced keeps it as a draft for Save.
   * @param field - the field to clear.
   */
  private resetField(field: EditableField): void {
    if (field === 'modelLimits' || isImmediateTextField(field)) {
      void this.writeImmediate(field, { kind: 'clear' })
      return
    }
    this.editStaged(field, { kind: 'clear' })
  }

  async save(): Promise<void> {
    const plan = this.plan()
    const retry = this.retrySnapshotPlan()
    if ((!plan.length && !retry.dirty) || this.blocked() || this.accountBusy || !this.scope.getSnapshot().writable || plan.some(item => !item.write) || retry.invalid) return
    const revision = this.scope.getSnapshot().revision
    this.saving = true
    this.failed = false
    this.publish()
    try {
      const ops: SettingsPathOpView[] = plan.map(({ field, write }) => write!.kind === 'clear'
        ? { op: 'unset', path: [field] }
        : { op: 'set', path: [field], value: write!.value as Extract<SettingsPathOpView, { op: 'set' }>['value'] })
      if (retry.op) ops.push(retry.op)
      const accepted = await this.scope.mutate(ops, revision)
      this.failed = !accepted
      if (accepted) {
        for (const { field, draft } of plan) if (this.drafts.get(field) === draft) this.drafts.delete(field)
        for (const [field, draft] of retry.draftEntries) if (this.drafts.get(field) === draft) this.drafts.delete(field)
      }
    } catch { this.failed = true }
    finally { this.saving = false; this.publish() }
  }

  async setEnabled(next: boolean): Promise<void> { await this.writePickerSetting('enabled', next) }
  async setSidebarEntry(next: boolean): Promise<void> { await this.writePickerSetting('sidebarEntry', next) }
  async setModelEnabled(id: string | readonly string[], next: boolean): Promise<void> {
    const ids = typeof id === 'string' ? [id] : id
    const missing = new Set(
      this.models.status === 'ready'
        ? this.models.entries.filter(model => model.configurationMissing).map(modelSettingsKey)
        : [],
    )
    const validIds = ids.filter(key => key.length > 0 && !missing.has(key))
    if (validIds.length === 0) return
    const updates: Record<string, boolean> = { ...this.scope.getSnapshot().value?.modelVisibility }
    for (const key of validIds) updates[key] = next
    await this.writePickerSetting('modelVisibility', updates)
  }

  private async writePickerSetting(field: 'enabled' | 'sidebarEntry' | 'modelVisibility', value: boolean | Record<string, boolean>): Promise<void> {
    if (this.blocked() || this.accountBusy || !this.scope.getSnapshot().writable) return
    this.pickerSaving = true
    // Each immediate switch fails into its own slot: one alert must never claim
    // another control is what did not update.
    if (field === 'enabled') this.enabledFailed = false
    else if (field === 'sidebarEntry') this.sidebarEntryFailed = false
    else this.pickerFailed = false
    this.publish()
    try {
      const accepted = await this.scope.set(field, value)
      if (field === 'enabled') this.enabledFailed = !accepted
      else if (field === 'sidebarEntry') this.sidebarEntryFailed = !accepted
      else this.pickerFailed = !accepted
    } catch {
      if (field === 'enabled') this.enabledFailed = true
      else if (field === 'sidebarEntry') this.sidebarEntryFailed = true
      else this.pickerFailed = true
    } finally { this.pickerSaving = false; this.publish() }
  }

  inject(): OpencodeGoSectionFace {
    this.face ??= {
      hooks: { opencodeGo: this.store },
      loadModels: () => this.loadModels(),
      setEnabled: next => { void this.setEnabled(next) },
      setSidebarEntry: next => { void this.setSidebarEntry(next) },
      setModelEnabled: (id, next) => { void this.setModelEnabled(id, next) },
      edit: (field, text) => this.edit(field, text),
      editModelLimits: value => this.editModelLimits(value),
      resetField: field => this.resetField(field), save: () => { void this.save() },
      discard: () => { this.drafts.clear(); this.failed = false; this.publish() },
      ...this.accountActions(),
    }
    return this.face
  }

  loadModels(): void {
    const request = ++this.modelsRequest
    const previous = this.models.status === 'ready' ? this.models : undefined
    this.models = previous ? { ...previous, refreshing: true } : { status: 'loading' }
    this.publish()
    const failed = (message: string): void => {
      this.models = previous
        ? { ...previous, refreshing: false, stale: true, message, sources: undefined }
        : { status: 'failed', message }
    }
    // A later read owns the page, including its cached entries and diagnostic.
    void this.readModels()
      .then((response) => {
        if (request !== this.modelsRequest) return
        if (!response.ok) failed(response.error.message)
        else if (response.value.stale && response.value.models.length === 0) {
          this.models = { status: 'failed', ...(response.value.error ? { message: response.value.error } : {}),
            ...(response.value.sources ? { sources: response.value.sources } : {}) }
        } else {
          this.models = {
            status: 'ready',
            count: response.value.models.length,
            preview: response.value.models.map(model => model.name ?? model.id),
            entries: response.value.models,
            stale: response.value.stale,
            ...(response.value.sources ? { sources: response.value.sources } : {}),
            ...(response.value.error ? { message: response.value.error } : {}),
          }
        }
        this.publish()
      })
      .catch((error: unknown) => {
        if (request !== this.modelsRequest) return
        failed(error instanceof Error ? error.message : String(error))
        this.publish()
      })
  }

  accountState(): GoAccountsState {
    const config = this.scope.getSnapshot().value ?? {}
    return {
      entries: accountsOf(config).map(account => ({ ...this.accountRows.get(account.apiKeyEnv), ...account })),
      activeRef: accountRefOf(config), autoSwitch: config.autoSwitch === true,
      autoAssignSubagents: config.autoAssignSubagents === true,
      excludeDefaultFromSubagentPool: config.excludeDefaultFromSubagentPool === true,
      ...(this.poolStatus ? { subagentPool: this.poolStatus } : {}),
      busy: this.accountBusy, blocked: this.blocked(), refreshing: this.accountRefreshing, failure: this.accountFailure,
    }
  }

  syncAccounts(): void {
    const config = this.scope.getSnapshot().value ?? {}
    const accounts = accountsOf(config)
    const poolIdentity = JSON.stringify([accounts.map(account => [account.id, account.apiKeyEnv, account.participateInSubagentPool === true]),
      config.excludeDefaultFromSubagentPool === true, config.autoAssignSubagents === true])
    const poolChanged = poolIdentity !== this.poolIdentity
    if (poolChanged) {
      this.poolIdentity = poolIdentity
      if (this.poolStatus) {
        const excluded = config.excludeDefaultFromSubagentPool ? accountRefOf(config) : undefined
        const byRef = new Map(this.poolStatus.accounts.map(row => [row.ref, row]))
        if (accounts.length === this.poolStatus.accounts.length && accounts.every(account => byRef.has(account.apiKeyEnv))) {
          const rows = accounts.map(account => byRef.get(account.apiKeyEnv)!)
          const eligibleRefs = rows.flatMap((row, index) => row.state === 'configured'
            && row.duplicateOf === undefined && row.ref !== excluded && accounts[index]?.participateInSubagentPool ? [row.ref] : [])
          const coolingRefs = this.poolStatus.coolingRefs?.filter(ref => eligibleRefs.includes(ref))
          const { coolingRefs: _droppedCooling, ...restPool } = this.poolStatus
          this.poolStatus = {
            ...restPool,
            accounts: rows,
            eligibleRefs,
            ready: this.poolStatus.configuredCount >= 2 && eligibleRefs.length > 0,
            ...(coolingRefs?.length ? { coolingRefs } : {}),
          }
        } else {
          this.poolStatus = undefined
        }
      }
    }
    // Order is presentation, not identity: a reorder keeps every row's quota and
    // status, so the comparison sorts the accounts and a reorder refetches
    // nothing. A name is presentation too: renaming renders from the settings
    // snapshot while the row keeps its quota, so it also refetches nothing.
    const identity = JSON.stringify([
      accounts.map(account => [account.id, account.apiKeyEnv])
        .sort((left, right) => left[1]! < right[1]! ? -1 : left[1]! > right[1]! ? 1 : 0),
      config.baseURL,
      config.proxyURL,
    ])
    if (identity === this.accountsIdentity) {
      if (poolChanged && this.accountsLoaded) this.refreshSubagentPool()
      return
    }
    this.accountsIdentity = identity
    this.accountEpoch++
    this.accountRows.clear()
    this.accountRefreshing = false
    if (this.accountsLoaded) void this.refreshAccounts()
  }

  refreshCredential(ref: string): void {
    if (!accountsOf(this.scope.getSnapshot().value ?? {}).some(account => account.apiKeyEnv === ref)) return
    this.accountEpoch++
    this.accountRows.delete(ref)
    this.poolStatus = undefined
    this.publish()
    if (this.accountsLoaded) void this.refreshAccounts()
  }

  /** Re-read the subagent pool once the remote account service mounts after initial load. */
  notifySubagentPoolAvailable(): void {
    if (!this.disposed && this.accountsLoaded && this.poolStatus === undefined) this.refreshSubagentPool()
  }

  async refreshAccounts(): Promise<void> {
    this.accountsLoaded = true
    this.refreshSubagentPool()
    const epoch = ++this.accountEpoch
    const accounts = [...accountsOf(this.scope.getSnapshot().value ?? {})]
    this.accountRefreshing = true
    this.publish()
    try {
      const described = await this.ctx.remote.credentials.describe(accounts.map(account => account.apiKeyEnv))
      if (this.disposed || epoch !== this.accountEpoch) return
      if (!described.ok) {
        // An unanswered describe leaves every key state unknown; say so on the
        // rows themselves instead of letting them read as eternally loading.
        this.accountFailure = 'read'
        this.markUnreadable(accounts, described.error instanceof Error ? described.error.message : String(described.error))
        return
      }
      this.accountFailure = undefined
      // Publish every row's key state (and the loading marker) once, before any
      // slow usage read, so unconfigured keys and spinners appear immediately.
      const previousRows = new Map(accounts.map(account => [account.apiKeyEnv, this.accountRows.get(account.apiKeyEnv)]))
      for (const account of accounts) {
        const ref = account.apiKeyEnv
        const info = described.value[ref]
        if (info?.configured) this.accountRows.set(ref, { ...previousRows.get(ref), ...account, configured: true,
          writable: info.writable, loading: true, failed: false })
        else this.accountRows.set(ref, { ...account, configured: false, writable: info?.writable ?? true })
      }
      this.publish()
      await Promise.all(accounts.map(async account => {
        const ref = account.apiKeyEnv
        const info = described.value[ref]
        const previous = previousRows.get(ref)
        if (!info?.configured) return
        try {
          const usage = await this.readUsage(ref)
          if (this.disposed || epoch !== this.accountEpoch) return
          this.accountRows.set(ref, { ...account, configured: true, writable: info.writable, usage, updatedAt: Date.now() })
          this.publish()
        } catch (error) {
          if (this.disposed || epoch !== this.accountEpoch) return
          const details = error && typeof error === 'object' && 'code' in error && error.code === 'opencode-go/usage-unavailable'
            && 'details' in error && error.details && typeof error.details === 'object' ? error.details as Record<string, unknown> : undefined
          const retain = details?.retryable === true && details.retainPrevious === true && previous?.usage?.source
            && previous.usage.source === details.source
          // Keep the Host's bounded, redacted upstream reason and recovery hint
          // together so the row does not truncate the useful part of an HTTP error.
          const message = error instanceof Error ? error.message : String(error)
          this.accountRows.set(ref, { ...account, configured: true, writable: info.writable, failed: true,
            problem: message.length > 512 ? message.slice(0, 512) + '…' : message,
            ...(retain ? { usage: previous.usage, updatedAt: previous.updatedAt, stale: true } : {}) })
          this.publish()
        }
      }))
    } catch (error) {
      if (epoch === this.accountEpoch) {
        this.accountFailure = 'read'
        this.markUnreadable(accounts, error instanceof Error ? error.message : String(error))
      }
    }
    finally { if (!this.disposed && epoch === this.accountEpoch) { this.accountRefreshing = false; this.publish() } }
  }

  private cancelPoolRetry(): void {
    if (this.poolRetry !== undefined) clearTimeout(this.poolRetry)
    this.poolRetry = undefined
  }

  private refreshSubagentPool(): void {
    const request = ++this.poolRequest
    this.cancelPoolRetry()
    const config = this.scope.getSnapshot().value ?? {}
    const accounts = accountsOf(config)
    const excluded = config.excludeDefaultFromSubagentPool ? accountRefOf(config) : undefined
    const delays = [150, 500, 1200]
    const read = async (attempt: number): Promise<void> => {
      try {
        const result = await this.readSubagentPool()
        if (this.disposed || request !== this.poolRequest) return
        const delay = delays[attempt]
        if (!result?.ok) {
          this.poolStatus = undefined
          this.publish()
          if (result === undefined && delay !== undefined) this.poolRetry = setTimeout(() => { void read(attempt + 1) }, delay)
          return
        }
        const pool = result.value
        const matchingRows = sameValue(pool.accounts.map(row => row.ref), accounts.map(account => account.apiKeyEnv))
        const expectedEligible = matchingRows ? pool.accounts.flatMap((row, index) => row.state === 'configured'
          && row.duplicateOf === undefined && row.ref !== excluded && accounts[index]?.participateInSubagentPool ? [row.ref] : []) : []
        const matching = matchingRows && sameValue(pool.eligibleRefs, expectedEligible)
        this.poolStatus = matching ? pool : undefined
        this.publish()
        // The host resolves credentials in the background after a key change.
        // Let the safe summary converge without rereading account quotas.
        if (delay !== undefined && (!matching || pool.accounts.some(row => row.state === 'unknown'))) {
          this.poolRetry = setTimeout(() => { void read(attempt + 1) }, delay)
        }
      } catch {
        if (!this.disposed && request === this.poolRequest) { this.poolStatus = undefined; this.publish() }
      }
    }
    void read(0)
  }

  /** Mark every account row as unreadable with the Host's own diagnostic. */
  private markUnreadable(accounts: readonly GoAccount[], message: string): void {
    const problem = message.length > 200 ? message.slice(0, 200) + '…' : message
    for (const account of accounts) this.accountRows.set(account.apiKeyEnv, { ...account, failed: true, problem })
    this.publish()
  }

  accountActions(): GoAccountsActions {
    const command = (request: AccountCommand) => this.executeAccountCommand(request).then(status => status === 'applied')
    return {
      loadAccounts: () => { void this.refreshAccounts() },
      resetAddition: () => { this.addition = undefined },
      addAccount: (name, key, plan) => this.runAccountAction(async () => {
        if (!name.trim() || name.trim().length > 80 || !key.trim()) return false
        if (this.addition?.name !== name.trim()) this.addition = { name: name.trim(), id: operationId() }
        const accepted = await command({ kind: 'add', id: this.addition.id, name, key, ...(plan ? { plan } : {}) })
        if (accepted) this.addition = undefined
        return accepted
      }),
      renameAccount: (ref, name) => this.runAccountAction(() => command({ kind: 'rename', ref, name })),
      removeAccount: ref => this.runAccountAction(async () => {
        const accepted = await command({ kind: 'remove', ref })
        if (!accepted) this.accountFailure = 'remove'
        return accepted
      }),
      selectAccount: ref => this.runAccountAction(() => command({ kind: 'select', ref })),
      setAutoSwitch: value => this.runAccountAction(() => command({ kind: 'auto-switch', value })),
      setAutoAssignSubagents: value => this.runAccountAction(async () => {
        if (value && this.poolStatus && this.poolStatus.configuredCount >= 2 && this.poolStatus.eligibleRefs.length === 0) {
          const config = this.scope.getSnapshot().value ?? {}
          const accounts = accountsOf(config)
          const excluded = config.excludeDefaultFromSubagentPool ? accountRefOf(config) : undefined
          const autoJoinRefs = this.poolStatus.accounts
            .filter(row => row.state === 'configured' && row.duplicateOf === undefined && row.ref !== excluded)
            .map(row => row.ref)
            .filter(ref => !accounts.find(account => account.apiKeyEnv === ref)?.participateInSubagentPool)
          for (const ref of autoJoinRefs) {
            if (!(await command({ kind: 'set-subagent-pool-participation', ref, value: true }))) return false
          }
        }
        return command({ kind: 'set-auto-assign-subagents', value })
      }),
      setExcludeDefaultFromSubagentPool: value => this.runAccountAction(() => command({ kind: 'set-exclude-default-from-subagent-pool', value })),
      setSubagentPoolParticipation: (ref, value) => this.runAccountAction(() => command({ kind: 'set-subagent-pool-participation', ref, value })),
      replaceAccountKey: (ref, key) => this.runAccountAction(async () => {
        if (!key.trim() || this.accountRows.get(ref)?.writable === false) return false
        const accepted = await command({ kind: 'replace-key', ref, key })
        if (accepted) this.refreshCredential(ref)
        return accepted
      }, false),
      moveAccount: (ref, toIndex) => this.runAccountAction(() => command({ kind: 'move', ref, toIndex })),
      setAccountPlan: (ref, plan) => this.runAccountAction(() => command({ kind: 'set-plan', ref, plan })),
    }
  }

  private async runAccountAction(action: () => Promise<boolean>, requiresSettings = true): Promise<boolean> {
    if (this.accountBusy || this.blocked() || requiresSettings && !this.scope.getSnapshot().writable) return false
    this.accountBusy = true
    this.accountFailure = undefined
    this.publish()
    try {
      const accepted = await action()
      if (!accepted && !this.accountFailure) this.accountFailure = 'write'
      return accepted
    } catch { this.accountFailure ??= 'write'; return false }
    finally { this.accountBusy = false; this.publish() }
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
