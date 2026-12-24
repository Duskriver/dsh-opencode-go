import shared from './Section.module.css'
import css from './Models.module.css'
import {
  Button,
  IconChevronDownOutlineRegular as ChevronDown,
  IconRefreshOutlineRegular as RefreshIcon,
  IconSlidersTwoOutlineRegular as SlidersIcon,
  Switch,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Translate } from '../i18n/index.ts'
import { formatDateTime } from '../format.ts'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from 'react'
import { reasoningMemory } from '../models/reasoning-memory.ts'
import type { OpencodeGoModels, OpencodeGoSectionState } from './controller.ts'
import { isModelEnabled, sortModels, type GoManagedCompactionEntry } from '../../shared/contracts.ts'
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
  setModelContextWindow: (id: string, value: number | null | undefined, managed?: GoManagedCompactionEntry | null) => Promise<boolean>
  setModelCompactionRatio: (
    id: string, ratio: number | null | undefined, headroomTokens?: number | null, managedMaxTokens?: number,
    options?: { restoreHeadroom?: boolean; expectedHeadroomTokens?: number | null },
  ) => Promise<boolean>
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
        <div className={css.modelToolbarTop}>
          <div className={css.modelTitleRow}>
            <h3 className={css.modelTitle}>{t('modelsGoTab')}</h3>
            {models.status === 'ready' ? <span className={css.modelCountPill}>{models.count}</span> : null}
          </div>
          <div className={css.modelTools}>
            <ModelSyncStatus models={models} t={t} locale={locale} />
            <Button variant="outline" size="sm"
              icon={<RefreshIcon size={14} />}
              disabled={state.models.status === 'loading' || state.models.status === 'ready' && state.models.refreshing}
              onClick={loadModels}>{t('modelsRefresh')}</Button>
            <PreferencesControl t={t} autoEnableNewModels={autoEnableNewModels}
              autoEnableDisabled={Boolean(visibilityDisabled || state.saving || models.status !== 'ready' || models.refreshing || models.stale)}
              setAutoEnableNewModels={setAutoEnableNewModels} />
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
        <p className={css.modelSubtitle}>{t('modelsCatalogSubtitle')}</p>
      </div>
      <div className={css.modelPanel}>
        <ModelsBody models={models} t={t} />
        {state.pickerFailed ? <p className={shared.failedNote} role="alert">{t('pickerFailed')}</p> : null}
        <ModelEditor t={t} locale={locale} disabled={disabled}
          enabledModels={enabledModels} visibilitySaving={state.pickerSaving || state.saving}
          contextWindows={state.modelContextWindows} compactionManaged={state.modelCompactionManaged}
          compaction={state.modelCompaction}
          budgetBusy={state.modelBudgetSaving || state.modelCompaction.saving}
          onSetContextWindow={setModelContextWindow} onSetCompactionRatio={setModelCompactionRatio}
          onRefreshCompaction={refreshModelCompaction}
          view={viewState}
          onModelEnabled={setModelEnabled} />
      </div>
    </div>
  </section>
}

function PreferencesControl({ t, autoEnableNewModels, autoEnableDisabled, setAutoEnableNewModels }: {
  t: Translate
  autoEnableNewModels: boolean
  autoEnableDisabled: boolean
  setAutoEnableNewModels: (next: boolean) => void
}) {
  const remember = useSyncExternalStore(reasoningMemory.subscribe, reasoningMemory.enabled, reasoningMemory.enabled)
  const count = useSyncExternalStore(reasoningMemory.subscribe, reasoningMemory.count, reasoningMemory.count)
  const [open, setOpen] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const confirmingRef = useRef(false)
  const memoryTriggerRef = useRef<HTMLButtonElement | null>(null)
  confirmingRef.current = confirming
  useEffect(() => { setConfirming(false) }, [count])
  const closePopover = () => { setOpen(false); setConfirming(false) }
  const popover = useDisclosurePopover(open, closePopover, () => {
    if (confirmingRef.current) {
      setConfirming(false)
      memoryTriggerRef.current?.focus()
      return true
    }
    closePopover()
    return false
  })
  return <div ref={popover.wrapRef} className={css.popoverWrap + ' ' + css.preferencesWrap}>
    <Button ref={popover.triggerRef} variant="outline" size="sm" icon={<SlidersIcon size={14} />}
      aria-label={t('modelPreferences')} aria-expanded={open} aria-controls="opencode-go-model-preferences-menu"
      onClick={() => { if (open) closePopover(); else setOpen(true) }}>
      {t('modelPreferencesShort')}
    </Button>
    {open ? <div id="opencode-go-model-preferences-menu"
      className={css.modelPopover + ' ' + css.preferencesPopover} role="group" aria-label={t('modelPreferences')}>
      <div className={css.preferencePopoverRow}>
        <div className={css.preferencePopoverCopy}>
          <strong>{t('autoEnableNewModels')}</strong>
          <span>{t('autoEnableNewModelsHint')}</span>
        </div>
        <Switch label={t('autoEnableNewModels')} checked={autoEnableNewModels} disabled={autoEnableDisabled}
          onChange={setAutoEnableNewModels} />
      </div>
      <div className={css.preferencePopoverRow}>
        <div className={css.preferencePopoverCopy}>
          <strong>{t('rememberEffort')}</strong>
          <span>{t('rememberEffortHint')}</span>
        </div>
        <Switch label={t('rememberEffort')} checked={remember} onChange={reasoningMemory.setEnabled} />
      </div>
      <MemoryActions key={count} t={t} count={count} confirming={confirming} setConfirming={setConfirming} triggerRef={memoryTriggerRef} />
    </div> : null}
  </div>
}

function MemoryActions({ t, count, confirming, setConfirming, triggerRef }: {
  t: Translate
  count: number
  confirming: boolean
  setConfirming: (next: boolean) => void
  triggerRef: RefObject<HTMLButtonElement | null>
}) {
  return <div className={css.memoryActions}>
    <span aria-live="polite">{confirming ? t('clearEffortPrompt', { count })
      : count ? t('effortMemoryCount', { count }) : t('effortMemoryEmpty')}</span>
    <div>
      <button ref={triggerRef} type="button" className={shared.reset} disabled={!count}
        onClick={() => setConfirming(!confirming)}>
        {confirming ? t('accountCancel') : t('clearEffortMemory')}
      </button>
      {confirming ? <button type="button" className={css.confirmClear}
        onClick={() => { setConfirming(false); reasoningMemory.clear() }}>{t('clearEffortConfirm')}</button> : null}
    </div>
  </div>
}
