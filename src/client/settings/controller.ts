import type { OpencodeGoModels, SharedModelCatalog } from '../models/model-catalog-store.ts'
import type {} from '@deepseek-ai/dsh-api-settings-controller/remote'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import {
  autoEnableModelOps, DEFAULT_OPENCODE_GO_THEME, SETTINGS_NAMESPACE, type OpencodeGoConfig,
  type GoCompactionPolicySnapshot, type GoManagedCompactionEntry, type OpencodeGoSettings, type OpencodeGoTheme,
  type SetModelCompactionRatioInput,
} from '../../shared/contracts.ts'
import {
  editDraft, isImmediateTextField, parseField, planDraft,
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

interface FormActions {
  edit(field: TextField, text: string): void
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

export interface ModelCompactionState {
  loading: boolean
  failed: boolean
  saving: boolean
  error?: string
  snapshot?: GoCompactionPolicySnapshot
}

export interface SectionServices extends AccountServices {
  catalog: SharedModelCatalog
  readCompactionPolicy: () => Promise<GoCompactionPolicySnapshot>
  setCompactionRatio: (input: SetModelCompactionRatioInput) => Promise<GoCompactionPolicySnapshot>
}

export interface OpencodeGoSectionState extends FormShell, Record<TextField, FieldState> {
  accounts: GoAccountsState
  enabled: boolean
  sidebarEntry: boolean
  sidebarEntryFailed: boolean
  writeFailed?: ImmediateTextField
  appliedAppearanceTheme: OpencodeGoTheme
  autoEnableNewModels: boolean
  knownModelIds: readonly string[]
  deferredModelIds: readonly string[]
  modelVisibility: Readonly<Record<string, boolean>>
  modelContextWindows: Readonly<Record<string, number>>
  modelCompactionManaged: Readonly<Record<string, GoManagedCompactionEntry>>
  modelCompaction: ModelCompactionState
  modelBudgetSaving: boolean
  pickerSaving: boolean
  pickerFailed: boolean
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
  setModelContextWindow(id: string, value: number | null | undefined, managed?: GoManagedCompactionEntry | null): Promise<boolean>
  setModelCompactionRatio(
    id: string, ratio: number | null | undefined, headroomTokens?: number | null, managedMaxTokens?: number,
    options?: { restoreHeadroom?: boolean; expectedHeadroomTokens?: number | null },
  ): Promise<boolean>
  refreshModelCompaction(): void
}

export class OpencodeGoSectionController {
  private drafts = new Map<StagedTextField, Draft>()
  private readonly store: SnapshotStore<OpencodeGoSectionState>
  private readonly unsubscribe: () => void
  private saving = false
  private failed = false
  private pickerSaving = false
  private pickerFailed = false
  private enabledFailed = false
  private sidebarEntryFailed = false
  private writeFailed: ImmediateTextField | undefined
  private immediateSaving = 0
  private modelBudgetSaving = false
  private modelCompaction: ModelCompactionState = { loading: true, failed: false, saving: false }
  private compactionEpoch = 0
  private face: OpencodeGoSectionFace | undefined
  private syncing = false
  private disposed = false
  readonly accounts: SectionAccounts

  constructor(
    private readonly scope: ConfigForm<OpencodeGoSettings>,
    private readonly services: SectionServices,
  ) {
    this.accounts = new SectionAccounts(scope, services, () => this.blocked(), () => this.publish())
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
    void this.refreshModelCompaction()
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
    return this.saving || this.pickerSaving || this.immediateSaving > 0 || this.modelBudgetSaving || this.modelCompaction.saving
  }
  private projection(): OpencodeGoSectionState {
    const snapshot = this.scope.getSnapshot()
    const plan = planDraft(snapshot, this.drafts)
    return {
      status: snapshot.status, writable: snapshot.writable,
      dirty: plan.dirty, invalid: plan.invalid,
      saving: this.saving || this.accounts.busy || this.immediateSaving > 0, failed: this.failed,
      accounts: this.accounts.state(), enabled: snapshot.value?.enabled ?? true,
      sidebarEntry: snapshot.value?.sidebarEntry === true, sidebarEntryFailed: this.sidebarEntryFailed,
      ...this.writeFailed === undefined ? {} : { writeFailed: this.writeFailed },
      ...plan.fields,
      retryInitialDelayMs: plan.retryInitialDelayMs,
      appliedAppearanceTheme: snapshot.value?.appearanceTheme ?? DEFAULT_OPENCODE_GO_THEME,
      autoEnableNewModels: snapshot.value?.autoEnableNewModels !== false,
      knownModelIds: snapshot.value?.knownModelIds ?? [],
      deferredModelIds: snapshot.value?.deferredModelIds ?? [],
      modelVisibility: snapshot.value?.modelVisibility ?? {}, pickerSaving: this.pickerSaving, pickerFailed: this.pickerFailed,
      modelContextWindows: snapshot.value?.modelContextWindows ?? {},
      modelCompactionManaged: snapshot.value?.modelCompactionManaged ?? {},
      modelCompaction: this.modelCompaction, modelBudgetSaving: this.modelBudgetSaving,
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

  private editStaged(field: StagedTextField, draft: Draft): void {
    this.drafts = editDraft(this.drafts, field, draft)
    this.failed = false
    this.publish()
  }

  private async writeImmediate(field: ImmediateTextField, write: FieldWrite): Promise<void> {
    if (this.saving || this.pickerSaving || this.accounts.busy || !this.scope.getSnapshot().writable) return
    this.immediateSaving++
    if (this.writeFailed === field) this.writeFailed = undefined
    this.publish()
    try {
      const accepted = write.kind === 'clear'
        ? await this.scope.unset(field)
        : await this.scope.set(field, write.value as OpencodeGoConfig[ImmediateTextField])
      if (!accepted) this.writeFailed = field
    } catch {
      this.writeFailed = field
    } finally {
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
    finally { this.saving = false; this.publish() }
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

  async setModelContextWindow(
    id: string, value: number | null | undefined, managed?: GoManagedCompactionEntry | null,
  ): Promise<boolean> {
    const { value: settings, revision, writable } = this.scope.getSnapshot()
    if (this.disposed || !writable || !settings || revision === undefined || this.blocked() || this.accounts.busy) return false
    if (id.length === 0 || (value === undefined && managed === undefined)) return false
    if (value !== undefined && value !== null && (!Number.isSafeInteger(value) || value <= 0)) return false
    const ops: Array<{ op: 'set'; path: string[]; value: number | Record<string, number> } | { op: 'unset'; path: string[] }> = []
    if (value !== undefined) {
      ops.push(value === null
        ? { op: 'unset', path: ['modelContextWindows', id] }
        : { op: 'set', path: ['modelContextWindows', id], value })
    }
    if (managed !== undefined) {
      const managedRecord: Record<string, number> = {
        ...(managed?.headroomTokens === undefined ? {} : { headroomTokens: managed.headroomTokens }),
        ...(managed?.maxTokens === undefined ? {} : { maxTokens: managed.maxTokens }),
        ...(managed?.previousHeadroomTokens === undefined ? {} : { previousHeadroomTokens: managed.previousHeadroomTokens }),
      }
      ops.push(managed === null || Object.keys(managedRecord).length === 0
        ? { op: 'unset', path: ['modelCompactionManaged', id] }
        : { op: 'set', path: ['modelCompactionManaged', id], value: managedRecord })
    }
    this.modelBudgetSaving = true
    this.publish()
    try {
      return await this.scope.mutate(ops, revision)
    } catch { return false }
    finally { this.modelBudgetSaving = false; this.publish() }
  }

  async refreshModelCompaction(): Promise<void> {
    if (this.disposed || this.modelCompaction.saving) return
    const epoch = ++this.compactionEpoch
    this.modelCompaction = { loading: true, failed: false, saving: false }
    this.publish()
    try {
      const snapshot = await this.services.readCompactionPolicy()
      if (this.disposed || epoch !== this.compactionEpoch) return
      this.modelCompaction = { loading: false, failed: false, saving: false, snapshot }
    } catch (error) {
      if (this.disposed || epoch !== this.compactionEpoch) return
      this.modelCompaction = { loading: false, failed: true, saving: false,
        error: error instanceof Error ? error.message : String(error) }
    }
    this.publish()
  }

  async setModelCompactionRatio(
    id: string, ratio: number | null | undefined, headroomTokens?: number | null, managedMaxTokens?: number,
    options?: { restoreHeadroom?: boolean; expectedHeadroomTokens?: number | null },
  ): Promise<boolean> {
    if (this.disposed || !this.scope.getSnapshot().writable || this.blocked() || this.accounts.busy) return false
    if (id.length === 0 || ratio === undefined && headroomTokens === undefined) return false
    const epoch = ++this.compactionEpoch
    this.modelCompaction = { ...this.modelCompaction, loading: false, failed: false, saving: true, error: undefined }
    this.publish()
    try {
      const input: SetModelCompactionRatioInput = {
        model: id,
        ...(ratio === undefined ? {} : { ratio }),
        ...(headroomTokens === undefined ? {} : { headroomTokens }),
        ...(managedMaxTokens === undefined ? {} : { managedMaxTokens }),
        ...(options?.restoreHeadroom ? { restoreHeadroom: true } : {}),
        ...(options?.expectedHeadroomTokens === undefined ? {} : { expectedHeadroomTokens: options.expectedHeadroomTokens }),
      }
      const snapshot = await this.services.setCompactionRatio(input)
      if (this.disposed || epoch !== this.compactionEpoch) return false
      this.modelCompaction = { loading: false, failed: false, saving: false, snapshot }
      this.publish()
      return true
    } catch (error) {
      if (!this.disposed && epoch === this.compactionEpoch) {
        this.modelCompaction = { ...this.modelCompaction, loading: false, saving: false,
          error: error instanceof Error ? error.message : String(error) }
        this.publish()
      }
      return false
    }
  }

  private async writePickerSetting(
    field: 'enabled' | 'sidebarEntry' | 'modelVisibility', write: () => Promise<boolean>,
  ): Promise<boolean> {
    const { writable } = this.scope.getSnapshot()
    if (this.blocked() || this.accounts.busy || !writable) return false
    this.pickerSaving = true
    if (field === 'enabled') this.enabledFailed = false
    else if (field === 'sidebarEntry') this.sidebarEntryFailed = false
    else this.pickerFailed = false
    this.publish()
    try {
      const accepted = await write()
      if (field === 'enabled') this.enabledFailed = !accepted
      else if (field === 'sidebarEntry') this.sidebarEntryFailed = !accepted
      else this.pickerFailed = !accepted
      return accepted
    } catch {
      if (field === 'enabled') this.enabledFailed = true
      else if (field === 'sidebarEntry') this.sidebarEntryFailed = true
      else this.pickerFailed = true
      return false
    } finally { this.pickerSaving = false; this.publish() }
  }

  inject(): OpencodeGoSectionFace {
    this.face ??= {
      hooks: { opencodeGo: this.store },
      loadModels: () => this.loadModels(),
      setEnabled: next => { void this.setEnabled(next) },
      setSidebarEntry: next => { void this.setSidebarEntry(next) },
      setAutoEnableNewModels: next => { void this.setAutoEnableNewModels(next) },
      setModelEnabled: (id, next) => this.setModelEnabled(id, next),
      setModelContextWindow: (id, value, managed) => this.setModelContextWindow(id, value, managed),
      setModelCompactionRatio: (id, ratio, headroomTokens, managedMaxTokens, options) =>
        this.setModelCompactionRatio(id, ratio, headroomTokens, managedMaxTokens, options),
      refreshModelCompaction: () => { void this.refreshModelCompaction() },
      edit: (field, text) => this.edit(field, text),
      resetField: field => this.resetField(field), save: () => { void this.save() },
      discard: () => { this.drafts.clear(); this.failed = false; this.publish() },
      ...this.accounts.actions,
    }
    return this.face
  }

  loadModels(): void { void this.services.catalog.refresh() }
}
