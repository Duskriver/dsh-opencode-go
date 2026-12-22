import shared from './Section.module.css'
import css from './Models.module.css'
import { Button, Switch, IconChevronDownOutlineRegular as ChevronDown } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { HintMark } from './Fields.tsx'
import type { Translate } from '../i18n/index.ts'
import { formatDateTime } from '../format.ts'
import { useMemo, useState, useSyncExternalStore } from 'react'
import { reasoningMemory } from '../models/reasoning-memory.ts'
import type { OpencodeGoModels, OpencodeGoSectionState } from './controller.ts'
import { isModelEnabled, sortModels } from '../../shared/contracts.ts'
import { useScheduledTransitionClock } from '../models/quota-badge.ts'
import {
  ModelEditor,
  useDisclosurePopover,
  type BatchUndoState,
  type ModelViewState,
} from './ModelEditor.tsx'
import {
  emptyModelFilters,
  filterAndSortModels,
  hasModelBudgetOverride,
  modelFilterCounts,
  type ModelFilterState,
  type ModelSortMode,
} from './model-filter.ts'

function ModelSyncStatus({ models, t, locale }: {
  models: OpencodeGoModels
  t: Translate
  locale?: string
}) {
  const status = models.status === 'ready' || models.status === 'failed' ? models : undefined
  const busy = models.status === 'idle' || models.status === 'loading' || models.status === 'ready' && models.refreshing
  const failed = models.status === 'failed' || models.status === 'ready' && models.stale
  const label = busy ? t('modelsRefreshingShort') : failed ? t('modelsSourceFailed')
    : status?.updatedAt === undefined && status !== undefined ? t('modelsSourceNeverFetched') : t('modelsSourceCurrent')
  const updated = status?.updatedAt === undefined ? undefined : new Date(status.updatedAt)
  const fullTime = updated ? t('modelsSourceUpdated', { time: formatDateTime(updated, locale) }) : undefined
  const detail = `${t('modelsGoSource')}: ${label}${fullTime ? `. ${fullTime}` : ''}`
  const sameDay = updated?.toDateString() === new Date().toDateString()
  const progressLabel = models.status === 'ready' ? t('modelsRefreshing') : t('modelsLoading')
  return <span className={css.modelSync} role="status" aria-label={busy ? progressLabel : detail}
    data-state={busy ? 'loading' : failed ? 'failed' : updated ? 'ready' : 'idle'} title={detail}>
    <span className={css.modelSyncDot} aria-hidden="true" />
    <span>{label}</span>
    {updated && !busy ? <time dateTime={updated.toISOString()}>{formatDateTime(updated, locale, {
      ...(sameDay ? {} : { month: 'short', day: 'numeric' }), hour: '2-digit', minute: '2-digit', hour12: false,
    })}</time> : null}
  </span>
}

function ModelsBody({ models, t }: {
  models: OpencodeGoModels
  t: Translate
}) {
  if (models.status === 'failed') {
    return (
      <>
        <p className={shared.failedNote} role="alert">{t('modelsFailed')}</p>
        {models.message ? <p className={shared.hint}>{models.message}</p> : null}
      </>
    )
  }
  if (models.status !== 'ready') return <p className={shared.hint} role="status" aria-live="polite">{t('modelsLoading')}</p>
  const progress = models.refreshing ? <p className={shared.hint} role="status">{t('modelsRefreshing')}</p> : null
  if (models.stale) return <>
    {progress}
    <p className={shared.failedNote} role="alert">{t('modelsStale')}</p>
    {models.message ? <p className={shared.hint}>{models.message}</p> : null}
  </>
  const warning = models.warning
  return <>{progress}{warning ? <p className={shared.failedNote} role="alert">{warning}</p> : null}
    {models.count === 0 ? <p className={shared.hint}>{t('modelsEmpty')}</p> : null}</>
}

export function ModelsSettings({ state, t, locale, disabled, setAutoEnableNewModels, setModelEnabled, loadModels, surface = 'settings',
  setModelContextWindow, setModelCompactionRatio, refreshModelCompaction }: {
  state: OpencodeGoSectionState
  t: Translate
  locale?: string
  disabled: boolean
  setAutoEnableNewModels: (next: boolean) => void
  setModelEnabled: (id: string | readonly string[], next: boolean) => Promise<boolean>
  setModelContextWindow: (id: string, value: number | null) => Promise<boolean>
  setModelCompactionRatio: (id: string, ratio: number | null) => Promise<boolean>
  refreshModelCompaction: () => void
  loadModels: () => void
  surface?: 'settings' | 'page'
}) {
  const [query, setQuery] = useState('')
  const [filters, setFilters] = useState<ModelFilterState>(emptyModelFilters)
  const [sortMode, setSortMode] = useState<ModelSortMode>('default')
  const [batchUndo, setBatchUndo] = useState<BatchUndoState | null>(null)
  const [batchMenuOpen, setBatchMenuOpen] = useState(false)
  const batchPopover = useDisclosurePopover(batchMenuOpen, () => { setBatchMenuOpen(false) })
  const models = state.models

  const modelEntries = models.status === 'ready' ? models.entries : undefined
  const schedules = useMemo(
    () => (modelEntries ?? []).map(entry => entry.pricingMultipliers),
    [modelEntries],
  )
  const now = useScheduledTransitionClock(schedules, true)
  const all = useMemo(() => sortModels(modelEntries ?? [], now), [modelEntries, now])
  const { autoEnableNewModels, knownModelIds, deferredModelIds, modelVisibility } = state
  const enabledModels = useMemo(() => {
    const settings = { autoEnableNewModels, knownModelIds, deferredModelIds, modelVisibility }
    return new Set(all.filter(model => isModelEnabled(model, settings)))
  }, [all, autoEnableNewModels, knownModelIds, deferredModelIds, modelVisibility])
  const customizedModelIds = useMemo(() => new Set(all.filter(model =>
    hasModelBudgetOverride(model.id, state.modelContextWindows, state.modelCompaction.snapshot)
  ).map(model => model.id)), [all, state.modelContextWindows, state.modelCompaction.snapshot])
  const filterInput = useMemo(() => ({ all, query, filters, now, enabledModels, customizedModelIds }),
    [all, query, filters, now, enabledModels, customizedModelIds])
  const filteredEntries = useMemo(() => filterAndSortModels({ ...filterInput, sortMode }), [filterInput, sortMode])
  const counts = useMemo(() => modelFilterCounts(filterInput), [filterInput])
  const toggleable = useMemo(() => filteredEntries.filter(entry => !entry.configurationMissing), [filteredEntries])
  const enableTargets = useMemo(() => toggleable.filter(entry => !enabledModels.has(entry)), [toggleable, enabledModels])
  const disableTargets = useMemo(() => toggleable.filter(entry => enabledModels.has(entry)), [toggleable, enabledModels])
  const visibilityDisabled = disabled || state.pickerSaving || state.saving
  const canEnableAll = !visibilityDisabled && enableTargets.length > 0
  const canDisableAll = !visibilityDisabled && disableTargets.length > 0
  const applyBatch = async (enable: boolean) => {
    const changed = (enable ? enableTargets : disableTargets).map(model => model.id)
    setBatchMenuOpen(false)
    if (changed.length && await setModelEnabled(changed, enable)) {
      setBatchUndo({ keys: changed, restoreTo: !enable, action: enable ? 'enable' : 'disable', count: changed.length })
    }
  }
  const viewState: ModelViewState = {
    all, entries: filteredEntries, counts, now, query, filters, sortMode, batchUndo, setQuery, setFilters, setSortMode, setBatchUndo,
  }

  return <section className={surface === 'page' ? css.cardModelsPage : shared.cardModels}>
    <div id="opencode-go-models" className={shared.cardBody + ' ' + css.modelsBody}>
      <div className={css.modelToolbar}>
        <strong>{t('modelsGoTab')}{models.status === 'ready' ? " · " + models.count : ""}</strong>
        <ModelSyncStatus models={models} t={t} locale={locale} />
        <div className={css.modelTools}>
          <Button variant="outline" size="sm"
            disabled={state.models.status === 'loading' || state.models.status === 'ready' && state.models.refreshing}
            onClick={loadModels}>{t('modelsRefresh')}</Button>
          <div ref={batchPopover.wrapRef} className={css.popoverWrap}>
            <button ref={batchPopover.triggerRef} type="button" className={css.modelBatchTrigger}
              aria-expanded={batchMenuOpen} aria-controls="opencode-go-model-batch-menu"
              aria-label={t('modelsBatchMenuLabel')}
              onClick={() => { setBatchMenuOpen(open => !open) }}>
              <span>{t('modelsBatchMenu')}</span>
              <ChevronDown className={batchMenuOpen ? css.popoverChevronOpen : css.popoverChevron} />
            </button>
            {batchMenuOpen ? <div id="opencode-go-model-batch-menu" className={css.modelPopover} role="group" aria-label={t('modelsBatchMenuLabel')}>
              <button type="button" className={css.popoverItem} aria-label={t('modelsEnableAll')} disabled={!canEnableAll}
                onClick={() => { void applyBatch(true) }}>
                <span>{t('modelsEnableAll')}</span>
                <span className={css.popoverCount} aria-hidden="true">{enableTargets.length}</span>
              </button>
              <button type="button" className={css.popoverItem} aria-label={t('modelsDisableAll')} disabled={!canDisableAll}
                onClick={() => { void applyBatch(false) }}>
                <span>{t('modelsDisableAll')}</span>
                <span className={css.popoverCount} aria-hidden="true">{disableTargets.length}</span>
              </button>
            </div> : null}
          </div>
        </div>
      </div>
      <div className={css.preferences} role="group" aria-label={t('modelPreferences')}>
        <div className={css.preference}>
          <span>{t('autoEnableNewModels')} <HintMark hint={t('autoEnableNewModelsHint')} /></span>
          <Switch label={t('autoEnableNewModels')} checked={autoEnableNewModels}
            disabled={visibilityDisabled || state.saving || models.status !== 'ready' || models.refreshing || models.stale}
            onChange={setAutoEnableNewModels} />
        </div>
        <EffortPreference t={t} />
      </div>
      <div className={css.modelPanel}>
        <ModelsBody models={models} t={t} />
        {state.pickerFailed ? <p className={shared.failedNote} role="alert">{t('pickerFailed')}</p> : null}
        <ModelEditor t={t} locale={locale} disabled={disabled}
          enabledModels={enabledModels} visibilitySaving={state.pickerSaving || state.saving}
          contextWindows={state.modelContextWindows} compaction={state.modelCompaction}
          budgetBusy={state.modelBudgetSaving || state.modelCompaction.saving}
          onSetContextWindow={setModelContextWindow} onSetCompactionRatio={setModelCompactionRatio}
          onRefreshCompaction={refreshModelCompaction}
          view={viewState}
          onModelEnabled={setModelEnabled} />
      </div>
    </div>
  </section>
}

function EffortPreference({ t }: { t: Translate }) {
  const remember = useSyncExternalStore(reasoningMemory.subscribe, reasoningMemory.enabled, reasoningMemory.enabled)
  const count = useSyncExternalStore(reasoningMemory.subscribe, reasoningMemory.count, reasoningMemory.count)
  return <>
    <div className={css.preference}>
      <span>{t('rememberEffort')} <HintMark hint={t('rememberEffortHint')} /></span>
      <Switch label={t('rememberEffort')} checked={remember} onChange={reasoningMemory.setEnabled} />
    </div>
    <MemoryActions key={count} t={t} count={count} />
  </>
}

function MemoryActions({ t, count }: { t: Translate; count: number }) {
  const [confirming, setConfirming] = useState(false)
  const { wrapRef, triggerRef } = useDisclosurePopover(confirming, () => setConfirming(false))
  return <div ref={wrapRef} className={css.memoryActions}>
    <span aria-live="polite">{confirming ? t('clearEffortPrompt', { count })
      : count ? t('effortMemoryCount', { count }) : t('effortMemoryEmpty')}</span>
    <div>
      <button type="button" className={shared.reset} ref={triggerRef} disabled={!count}
        onClick={() => setConfirming(!confirming)}>
        {confirming ? t('accountCancel') : t('clearEffortMemory')}
      </button>
      {confirming ? <button type="button" className={css.confirmClear}
        onClick={reasoningMemory.clear}>{t('clearEffortConfirm')}</button> : null}
    </div>
  </div>
}
