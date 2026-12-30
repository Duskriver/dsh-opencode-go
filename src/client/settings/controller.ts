import type { OpencodeGoModels, SharedModelCatalog } from '../models/model-catalog-store.ts'
import type {} from '@deepseek-ai/dsh-api-settings-controller/remote'
import type { SettingsPathOpView } from '@deepseek-ai/dsh-api-remotes/client'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ConfigForm, ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import {
  autoEnableModelOps, CONSOLE_BASE_URL, SETTINGS_NAMESPACE, type OpencodeGoConfig,
  type OpencodeGoSettings,
} from '../../shared/contracts.ts'
import {
  editDraft, formatField, isImmediateTextField, parseField, planDraft,
  type Draft, type FieldState, type FieldWrite, type ImmediateTextField, type StagedTextField, type TextField,
} from './advanced-draft.ts'
import { SectionAccounts, type AccountServices, type GoAccountsState } from './account-status.ts'
import type { GoAccountsActions } from './account-actions.ts'

export type { GoAccountsActions } from './account-actions.ts'
export type { GoAccountsState, GoAccountView } from './account-status.ts'
export {
  IMMEDIATE_TEXT_FIELDS, NUMERIC_FIELD_LIMITS, STAGED_TEXT_FIELDS, TEXT_FIELDS,
  type ImmediateTextField, type StagedTextField, type TextField,
} from './advanced-draft.ts'
export type { OpencodeGoSettings } from '../../shared/contracts.ts'

export const OPENCODE_GO_NS = SETTINGS_NAMESPACE

export type EditMany = (
  entries: ReadonlyArray<readonly [ImmediateTextField, string]>,
  onSaved?: (value: OpencodeGoSettings) => void,
) => void

const isQuotaField = (field: ImmediateTextField) => field === 'sidebarQuotaModules' || field === 'sidebarQuotaStyle'

interface FormActions {
  edit(field: TextField, text: string): void
  editMany?: EditMany
  resetField(field: TextField): void
  save(): void
  discard(): void
}

type SettingsStatus = 'loading' | 'ready' | 'unavailable'

interface FormShell {
  status: SettingsStatus
  writable: boolean
  dirty: boolean
  invalid: boolean
  saving: boolean
  failed: boolean
}

export type { OpencodeGoModels } from '../models/model-catalog-store.ts'

export interface SectionServices extends AccountServices {
  catalog: SharedModelCatalog
}

export interface OpencodeGoSectionState extends FormShell, Record<TextField, FieldState> {
  accounts: GoAccountsState
  enabled: boolean
  sidebarEntry: boolean
  sidebarEntryFailed: boolean
  writeFailed?: ImmediateTextField
  pendingImmediate?: Partial<Record<ImmediateTextField, string>>
  autoEnableNewModels: boolean
  knownModelIds: readonly string[]
  deferredModelIds: readonly string[]
  modelVisibility: Readonly<Record<string, boolean>>
  modelDefaultEffort: Readonly<Record<string, string>>
  modelContextWindows: Readonly<Record<string, number>>
  modelBudgetSaving: boolean
  pickerSaving: boolean
  pickerFailed: boolean
  effortFailed: boolean
  enabledFailed: boolean
  models: OpencodeGoModels
  retryInitialDelayMs: number
}

export interface OpencodeGoSectionFace extends FormActions, GoAccountsActions {
  hooks: { opencodeGo: SnapshotStore<OpencodeGoSectionState> }
  loadModels(): void
  setEnabled(next: boolean): void
  setSidebarEntry(next: boolean): void
  setAutoEnableNewModels(next: boolean): void
  setModelEnabled(id: string | readonly string[], next: boolean): Promise<boolean>
  setModelDefaultEffort(id: string, effort: string | undefined): Promise<boolean>
  setModelContextWindow(id: string, value: number | null): Promise<boolean>
  switchToConsoleBalance?: () => Promise<boolean>
}

export class OpencodeGoSectionController {
  private drafts = new Map<StagedTextField, Draft>()
  private readonly store: SnapshotStore<OpencodeGoSectionState>
  private readonly unsubscribe: () => void
  private saving = false
  private failed = false
  private pickerSaving = false
  private pickerFailed = false
  private effortFailed = false
  private enabledFailed = false
  private sidebarEntryFailed = false
  private writeFailed: ImmediateTextField | undefined
  private immediateSaving = 0
  private immediateActive = new Map<ImmediateTextField, FieldWrite>()
  private immediateQueue = new Map<ImmediateTextField, FieldWrite>()
  private queuedCheckpoint?: (value: OpencodeGoSettings) => void
  private drainingImmediate = false
  private modelBudgetSaving = false
  private face: OpencodeGoSectionFace | undefined
  private syncing = false
  private disposed = false
  readonly accounts: SectionAccounts

  constructor(
    private readonly scope: ConfigForm<OpencodeGoSettings>,
    private readonly services: SectionServices,
  ) {
    this.accounts = new SectionAccounts(scope, services, () => this.blocked(), () => {
      this.maybeDrainImmediateQueue()
      this.publish()
    })
    this.store = createSnapshotStore(this.projection())
    const stopCatalog = services.catalog.subscribe(() => this.publish())
    const stopUsage = services.usage.subscribe(() => this.publish())
    const stopSettings = scope.subscribe(() => {
      this.syncing = true
      try {
        services.catalog.syncEndpoint()
        services.usage.syncSettings()
        this.accounts.sync()
      } finally { this.syncing = false }
      this.publish()
    })
    this.unsubscribe = () => { stopSettings(); stopCatalog(); stopUsage() }
  }

  dispose(): void {
    this.disposed = true
    this.accounts.dispose()
    this.services.catalog.dispose()
    this.services.usage.dispose()
    this.unsubscribe()
  }

  private publish(): void { if (!this.disposed && !this.syncing) this.store.set(this.projection()) }
  private blocked(): boolean {
    return this.saving || this.pickerSaving || this.immediateSaving > 0 || this.immediateQueue.size > 0 || this.modelBudgetSaving
  }
  private otherWriteBusy(): boolean {
    return this.saving || this.pickerSaving || this.accounts.busy || this.modelBudgetSaving
  }
  private pendingImmediateSnapshot(
    snapshot: ConfigFormSnapshot<OpencodeGoSettings>,
  ): Partial<Record<ImmediateTextField, string>> | undefined {
    if (this.immediateActive.size === 0 && this.immediateQueue.size === 0) return undefined
    const pending: Partial<Record<ImmediateTextField, string>> = {}
    const base = snapshot.base as OpencodeGoSettings | undefined
    const record = (field: ImmediateTextField, write: FieldWrite) => {
      pending[field] = formatField(field, write.kind === 'clear' ? base?.[field] : write.value)
    }
    for (const [field, write] of this.immediateActive) record(field, write)
    for (const [field, write] of this.immediateQueue) record(field, write)
    return pending
  }
  private projection(): OpencodeGoSectionState {
    const snapshot = this.scope.getSnapshot()
    const plan = planDraft(snapshot, this.drafts)
    const pendingImmediate = this.pendingImmediateSnapshot(snapshot)
    return {
      status: snapshot.status, writable: snapshot.writable,
      dirty: plan.dirty, invalid: plan.invalid,
      saving: this.saving || this.accounts.busy || this.immediateSaving > 0 || this.immediateQueue.size > 0, failed: this.failed,
      accounts: this.accounts.state(), enabled: snapshot.value?.enabled ?? true,
      sidebarEntry: snapshot.value?.sidebarEntry === true, sidebarEntryFailed: this.sidebarEntryFailed,
      ...this.writeFailed === undefined ? {} : { writeFailed: this.writeFailed },
      ...pendingImmediate === undefined ? {} : { pendingImmediate },
      ...plan.fields,
      retryInitialDelayMs: plan.retryInitialDelayMs,
      autoEnableNewModels: snapshot.value?.autoEnableNewModels !== false,
      knownModelIds: snapshot.value?.knownModelIds ?? [],
      deferredModelIds: snapshot.value?.deferredModelIds ?? [],
      modelVisibility: snapshot.value?.modelVisibility ?? {}, pickerSaving: this.pickerSaving, pickerFailed: this.pickerFailed,
      modelDefaultEffort: snapshot.value?.modelDefaultEffort ?? {}, effortFailed: this.effortFailed,
      modelContextWindows: snapshot.value?.modelContextWindows ?? {},
      modelBudgetSaving: this.modelBudgetSaving,
      enabledFailed: this.enabledFailed,
      models: this.services.catalog.getSnapshot(),
    }
  }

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

  private editMany(entries: ReadonlyArray<readonly [ImmediateTextField, string]>, onSaved?: (value: OpencodeGoSettings) => void): void {
    if (entries.length === 0) return
    const parsed: Array<readonly [ImmediateTextField, FieldWrite]> = []
    for (const [field, text] of entries) {
      const write = parseField(field, text)
      if (write === undefined) {
        this.writeFailed = field
        this.publish()
        return
      }
      parsed.push([field, write])
    }
    if (!this.scope.getSnapshot().writable) return
    // A new edit can dismiss an already reported failure. A queued edit cannot
    // acknowledge a failure that has not happened yet.
    if (this.writeFailed && isQuotaField(this.writeFailed) && parsed.some(([field]) => isQuotaField(field))) {
      this.writeFailed = undefined
    }
    // Coalesce history together with the target, even when undo revisits the same values.
    this.queuedCheckpoint = onSaved
    for (const [field, write] of parsed) {
      this.immediateQueue.set(field, write)
    }
    if (!this.maybeDrainImmediateQueue()) {
      this.publish()
    }
  }

  private editStaged(field: StagedTextField, draft: Draft): void {
    this.drafts = editDraft(this.drafts, field, draft)
    this.failed = false
    this.publish()
  }

  private applyImmediateBatch(
    batch: ReadonlyArray<readonly [ImmediateTextField, FieldWrite]>,
    revision?: number,
  ): Promise<boolean> {
    if (batch.length === 1) {
      const [field, write] = batch[0]!
      return write.kind === 'clear'
        ? this.scope.unset(field)
        : this.scope.set(field, write.value as OpencodeGoConfig[ImmediateTextField])
    }
    if (revision === undefined) return Promise.resolve(false)
    const ops: SettingsPathOpView[] = batch.map(([field, write]) => (
      write.kind === 'clear'
        ? { op: 'unset', path: [field] }
        : { op: 'set', path: [field], value: write.value as Extract<SettingsPathOpView, { op: 'set' }>['value'] }
    ))
    return this.scope.mutate(ops, revision)
  }

  private async writeImmediate(field: ImmediateTextField, write: FieldWrite): Promise<void> {
    if (this.otherWriteBusy() || !this.scope.getSnapshot().writable) return
    this.immediateSaving++
    if (this.writeFailed === field) this.writeFailed = undefined
    this.publish()
    try {
      const accepted = await this.applyImmediateBatch([[field, write]])
      if (!accepted) this.writeFailed = field
    } catch {
      this.writeFailed = field
    } finally {
      this.immediateSaving--
      this.publish()
    }
  }

  private maybeDrainImmediateQueue(): boolean {
    if (this.disposed || this.drainingImmediate || this.immediateQueue.size === 0 || this.otherWriteBusy()) {
      return false
    }
    void this.drainImmediateQueue()
    return true
  }

  private async drainImmediateQueue(): Promise<void> {
    this.drainingImmediate = true
    this.immediateSaving++
    try {
      while (!this.disposed && this.immediateQueue.size > 0 && !this.otherWriteBusy()) {
        const snapshot = this.scope.getSnapshot()
        if (!snapshot.writable) {
          this.immediateQueue.clear()
          this.queuedCheckpoint = undefined
          break
        }
        const batch = [...this.immediateQueue.entries()]
        this.immediateQueue.clear()
        this.immediateActive = new Map(batch)
        const checkpoint = this.queuedCheckpoint
        this.queuedCheckpoint = undefined
        if (this.writeFailed && batch.some(([field]) => field === this.writeFailed)) this.writeFailed = undefined
        this.publish()
        try {
          const accepted = await this.applyImmediateBatch(batch, snapshot.revision)
          if (!accepted) this.writeFailed = batch[0]![0]
          else checkpoint?.(this.scope.getSnapshot().value ?? {})
        } catch {
          this.writeFailed = batch[0]![0]
        } finally {
          this.immediateActive.clear()
        }
      }
    } finally {
      this.drainingImmediate = false
      this.immediateSaving--
      this.publish()
    }
  }

  private resetField(field: TextField): void {
    if (isImmediateTextField(field)) {
      void this.writeImmediate(field, { kind: 'clear' })
      return
    }
    this.editStaged(field, { kind: 'clear' })
  }

  async save(): Promise<void> {
    const snapshot = this.scope.getSnapshot()
    if (this.blocked() || this.accounts.busy || !snapshot.writable) return
    const plan = planDraft(snapshot, this.drafts)
    if (!plan.dirty || plan.invalid) return
    this.saving = true
    this.failed = false
    this.publish()
    try {
      const accepted = await this.scope.mutate(plan.ops, snapshot.revision)
      this.failed = !accepted
      if (accepted) {
        for (const [field, draft] of plan.applied) if (this.drafts.get(field) === draft) this.drafts.delete(field)
      }
    } catch { this.failed = true }
    finally { this.saving = false; this.maybeDrainImmediateQueue(); this.publish() }
  }

  async setEnabled(next: boolean): Promise<void> {
    await this.writePickerSetting('enabled', () => this.scope.set('enabled', next))
  }
  async setSidebarEntry(next: boolean): Promise<void> {
    await this.writePickerSetting('sidebarEntry', () => this.scope.set('sidebarEntry', next))
  }
  async setAutoEnableNewModels(next: boolean): Promise<void> {
    const { value, revision } = this.scope.getSnapshot()
    if (!value || revision === undefined || this.disposed) return
    await this.writePickerSetting('modelVisibility', async () => {
      // The picker can have a newer catalog than this settings page.
      await this.services.catalog.refresh()
      const models = this.services.catalog.getSnapshot()
      if (this.disposed || models.status !== 'ready' || models.refreshing || models.stale) return false
      const current = this.scope.getSnapshot()
      if (!current.writable || current.revision !== revision) return false
      return this.scope.mutate(autoEnableModelOps(models.entries, value, next), revision)
    })
  }

  async setModelEnabled(id: string | readonly string[], next: boolean): Promise<boolean> {
    const ids = typeof id === 'string' ? [id] : id
    const models = this.services.catalog.getSnapshot()
    const missing = new Set(
      models.status === 'ready'
        ? models.entries.filter(model => model.configurationMissing).map(model => model.id)
        : [],
    )
    const validIds = [...new Set(ids.filter(key => key.length > 0 && !missing.has(key)))]
    const { revision } = this.scope.getSnapshot()
    if (validIds.length === 0 || revision === undefined) return false
    const ops = validIds.map(id => ({ op: 'set' as const, path: ['modelVisibility', id], value: next }))
    return this.writePickerSetting('modelVisibility', () => this.scope.mutate(ops, revision))
  }

  async setModelDefaultEffort(id: string, effort: string | undefined): Promise<boolean> {
    if (!id) return false
    const trimmed = effort?.trim() || undefined
    const models = this.services.catalog.getSnapshot()
    if (models.status === 'ready') {
      const entry = models.entries.find(model => model.id === id)
      if (!entry || entry.configurationMissing) return false
      if (trimmed !== undefined && !entry.efforts?.includes(trimmed)) return false
    }
    const { revision, base } = this.scope.getSnapshot()
    if (revision === undefined) return false
    const baseMap = (base as OpencodeGoSettings | undefined)?.modelDefaultEffort
    const hasBaseEffort = Boolean(baseMap && Object.hasOwn(baseMap, id) && baseMap[id]?.trim())
    const op = trimmed !== undefined
      ? { op: 'set' as const, path: ['modelDefaultEffort', id], value: trimmed }
      : hasBaseEffort
        ? { op: 'set' as const, path: ['modelDefaultEffort', id], value: '' }
        : { op: 'unset' as const, path: ['modelDefaultEffort', id] }
    return this.writePickerSetting('modelDefaultEffort', () => this.scope.mutate([op], revision))
  }

  async setModelContextWindow(id: string, value: number | null): Promise<boolean> {
    const { value: settings, revision, writable } = this.scope.getSnapshot()
    if (this.disposed || !writable || !settings || revision === undefined || this.blocked() || this.accounts.busy) return false
    if (id.length === 0) return false
    if (value !== null && (!Number.isSafeInteger(value) || value <= 0)) return false
    const op = value === null
      ? { op: 'unset' as const, path: ['modelContextWindows', id] }
      : { op: 'set' as const, path: ['modelContextWindows', id], value }
    this.modelBudgetSaving = true
    this.publish()
    try {
      return await this.scope.mutate([op], revision)
    } catch { return false }
    finally { this.modelBudgetSaving = false; this.maybeDrainImmediateQueue(); this.publish() }
  }

  async switchToConsoleBalance(): Promise<boolean> {
    return this.writePickerSetting('gateway', async () => {
      const accepted = await this.scope.set('baseURL', CONSOLE_BASE_URL)
      if (accepted) this.drafts.delete('baseURL')
      return accepted
    })
  }

  private async writePickerSetting(
    field: 'enabled' | 'sidebarEntry' | 'modelVisibility' | 'modelDefaultEffort' | 'gateway', write: () => Promise<boolean>,
  ): Promise<boolean> {
    const { writable } = this.scope.getSnapshot()
    if (this.disposed || this.blocked() || this.accounts.busy || !writable) return false
    this.pickerSaving = true
    if (field === 'enabled') this.enabledFailed = false
    else if (field === 'sidebarEntry') this.sidebarEntryFailed = false
    else if (field === 'modelDefaultEffort') this.effortFailed = false
    else if (field === 'modelVisibility') this.pickerFailed = false
    this.publish()
    try {
      const accepted = await write()
      if (field === 'enabled') this.enabledFailed = !accepted
      else if (field === 'sidebarEntry') this.sidebarEntryFailed = !accepted
      else if (field === 'modelDefaultEffort') this.effortFailed = !accepted
      else if (field === 'modelVisibility') this.pickerFailed = !accepted
      return accepted
    } catch {
      if (field === 'enabled') this.enabledFailed = true
      else if (field === 'sidebarEntry') this.sidebarEntryFailed = true
      else if (field === 'modelDefaultEffort') this.effortFailed = true
      else if (field === 'modelVisibility') this.pickerFailed = true
      return false
    } finally { this.pickerSaving = false; this.maybeDrainImmediateQueue(); this.publish() }
  }

  inject(): OpencodeGoSectionFace {
    this.face ??= {
      hooks: { opencodeGo: this.store },
      loadModels: () => this.loadModels(),
      setEnabled: next => { void this.setEnabled(next) },
      setSidebarEntry: next => { void this.setSidebarEntry(next) },
      setAutoEnableNewModels: next => { void this.setAutoEnableNewModels(next) },
      setModelEnabled: (id, next) => this.setModelEnabled(id, next),
      setModelDefaultEffort: (id, effort) => this.setModelDefaultEffort(id, effort),
      setModelContextWindow: (id, value) => this.setModelContextWindow(id, value),
      switchToConsoleBalance: () => this.switchToConsoleBalance(),
      edit: (field, text) => this.edit(field, text),
      editMany: (entries, onSaved) => this.editMany(entries, onSaved),
      resetField: field => this.resetField(field), save: () => { void this.save() },
      discard: () => { this.drafts.clear(); this.failed = false; this.publish() },
      ...this.accounts.actions,
    }
    return this.face
  }

  loadModels(): void { void this.services.catalog.refresh() }
}
