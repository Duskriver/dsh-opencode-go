import shared from './Section.module.css'
import css from './Models.module.css'
import {
  Tooltip,
  Switch,
  Tag,
  IconChevronDownOutlineRegular as ChevronDown,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { en, Translate } from '../i18n/index.ts'
import { useEffect, useRef, useState, type Dispatch, type KeyboardEvent as ReactKeyboardEvent, type SetStateAction } from 'react'
import { isNewModel, ownEntry, type GoManagedCompactionEntry, type GoModel } from '../../shared/contracts.ts'
import { resolveModelMultiplierBadge } from '../models/quota-badge.ts'
import { ModelDetails } from './ModelDetails.tsx'
import { ModelBudget, ModelBudgetSummary } from './ModelBudget.tsx'
import type { ModelCompactionState } from './controller.ts'
import {
  MODEL_ATTRIBUTE_FILTERS,
  emptyModelFilters,
  hasModelBudgetOverride,
  type ModelAttributeFilter,
  type ModelFilterCounts,
  type ModelFilterState,
  type ModelSortMode,
  type ModelVisibilityFilter,
} from './model-filter.ts'

const VISIBILITY_FILTERS: readonly ModelVisibilityFilter[] = ['all', 'enabled', 'disabled']
const VISIBILITY_LABEL_KEYS = {
  all: 'filterAll', enabled: 'filterEnabled', disabled: 'filterDisabled',
} as const satisfies Record<ModelVisibilityFilter, keyof typeof en>
const ATTRIBUTE_LABEL_KEYS = {
  new: 'filterNew', deprecated: 'filterDeprecated', customized: 'filterCustomized',
} as const satisfies Record<ModelAttributeFilter, keyof typeof en>

export interface BatchUndoState {
  keys: readonly string[]
  restoreTo: boolean
  action: 'enable' | 'disable'
  count: number
}

type ModelDetailTab = 'overview' | 'budget'

export interface ModelViewState {
  all: readonly GoModel[]
  entries: readonly GoModel[]
  counts: ModelFilterCounts
  now: number
  query: string
  filters: ModelFilterState
  sortMode: ModelSortMode
  batchUndo: BatchUndoState | null
  setQuery: (next: string) => void
  setFilters: Dispatch<SetStateAction<ModelFilterState>>
  setSortMode: (next: ModelSortMode) => void
  setBatchUndo: (next: BatchUndoState | null) => void
}

export function useDisclosurePopover(open: boolean, onClose: () => void, onEscape?: () => boolean | void) {
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const closeRef = useRef(onClose)
  const escapeRef = useRef(onEscape)
  closeRef.current = onClose
  escapeRef.current = onEscape
  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: MouseEvent): void => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) closeRef.current()
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.key !== 'Escape') return
      if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return
      event.preventDefault()
      event.stopPropagation()
      if (escapeRef.current) {
        if (escapeRef.current() === true) return
      } else closeRef.current()
      triggerRef.current?.focus()
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown, { capture: true })
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown, { capture: true })
    }
  }, [open])
  return { wrapRef, triggerRef }
}

export function ModelEditor({ enabledModels, t, locale, disabled, visibilitySaving, onModelEnabled, view,
  contextWindows, compactionManaged = {}, compaction, budgetBusy, onSetContextWindow, onSetCompactionRatio, onRefreshCompaction }: {
  enabledModels: ReadonlySet<GoModel>
  t: Translate
  locale?: string
  disabled: boolean
  visibilitySaving: boolean
  onModelEnabled: (id: string | readonly string[], enabled: boolean) => Promise<boolean>
  contextWindows: Readonly<Record<string, number>>
  compactionManaged?: Readonly<Record<string, GoManagedCompactionEntry>>
  compaction: ModelCompactionState
  budgetBusy: boolean
  onSetContextWindow: (id: string, value: number | null | undefined, managed?: GoManagedCompactionEntry | null) => Promise<boolean>
  onSetCompactionRatio: (
    id: string, ratio: number | null | undefined, headroomTokens?: number | null, managedMaxTokens?: number,
    options?: { restoreHeadroom?: boolean; expectedHeadroomTokens?: number | null },
  ) => Promise<boolean>
  onRefreshCompaction: () => void
  view: ModelViewState
}) {
  const { all, entries, counts, now, query, setQuery, filters, setFilters, sortMode, setSortMode, batchUndo, setBatchUndo } = view
  const [filterMenuOpen, setFilterMenuOpen] = useState(false)
  const [selected, setSelected] = useState<string>()
  const [detailTab, setDetailTab] = useState<ModelDetailTab>('overview')
  const [budgetDirty, setBudgetDirty] = useState(false)
  const filterPopover = useDisclosurePopover(filterMenuOpen, () => { setFilterMenuOpen(false) })
  const normalized = query.trim().toLocaleLowerCase()
  const model = entries.find(entry => entry.id === selected) ?? entries[0]
  const listRef = useRef<HTMLDivElement | null>(null)
  const detailScrollRef = useRef<HTMLDivElement | null>(null)
  const overviewTabRef = useRef<HTMLButtonElement | null>(null)
  const budgetTabRef = useRef<HTMLButtonElement | null>(null)
  const selectedModelId = model?.id
  useEffect(() => {
    if (listRef.current && listRef.current.scrollTop > 0) {
      listRef.current.scrollTop = 0
    }
  }, [filters, sortMode, normalized])
  useEffect(() => {
    if (detailScrollRef.current && detailScrollRef.current.scrollTop > 0) {
      detailScrollRef.current.scrollTop = 0
    }
  }, [selectedModelId, detailTab])
  useEffect(() => { setBudgetDirty(false) }, [selectedModelId])
  const visibilityDisabled = disabled || visibilitySaving
  const isCustomized = (entry: GoModel): boolean => hasModelBudgetOverride(entry.id, contextWindows, compaction.snapshot)
  const badges = (entry: GoModel) => <>
    {entry.configurationMissing ? <Tag tone="warning">{t('configurationMissing')}</Tag> : null}
    {isCustomized(entry) ? <Tag tone="neutral">{t('overridden')}</Tag> : null}
    {isNewModel(entry, now) ? <span className={css.newBadge} title={t('newHint')}>{t('newBadge')}</span> : null}
    {entry.deprecated ? <Tag tone="warning">{t('deprecatedBadge')}</Tag> : null}
  </>
  const activeAttributes = MODEL_ATTRIBUTE_FILTERS.filter(attribute => filters.attributes.has(attribute))
  const activeAttributeLabels = activeAttributes.map(attribute => t(ATTRIBUTE_LABEL_KEYS[attribute]))
  const activeSortShort = sortMode === 'default' ? undefined : t(`modelSortShort_${sortMode}`)
  const filterSortActive = activeAttributes.length > 0 || sortMode !== 'default'
  const filterSummary = activeAttributes.length === 0 ? undefined
    : activeAttributes.length === 1 ? activeAttributeLabels[0]
      : `${activeAttributeLabels[0]} +${activeAttributes.length - 1}`
  const fullFilterSortSummary = [...activeAttributeLabels, activeSortShort].filter(Boolean).join(' · ')
  const filterSortText = filterSortActive
    ? [filterSummary, activeSortShort].filter(Boolean).join(' · ')
    : t('modelsFilterSortBtn')
  const filterSortLabel = filterSortActive
    ? `${t('modelsFilterSortLabel')}: ${fullFilterSortSummary}`
    : t('modelsFilterSortLabel')
  const customizedPartial = !compaction.loading && compaction.snapshot?.available !== true
  const detailCustomized = Boolean(model && isCustomized(model))
  const budgetTabFlag = budgetDirty ? t('modelBudgetUnsaved') : detailCustomized ? t('overridden') : undefined
  const toggleAttribute = (attribute: ModelAttributeFilter): void => {
    setFilters(current => {
      const attributes = new Set(current.attributes)
      if (attributes.has(attribute)) attributes.delete(attribute)
      else attributes.add(attribute)
      return { ...current, attributes }
    })
  }
  const sortOptions: readonly [ModelSortMode, keyof typeof en][] = [['default', 'modelSortDefault'], ['multiplier', 'modelSortMultiplier'], ['context', 'modelSortContext'], ['release', 'modelSortRelease']]
  const onDetailTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>): void => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    let next: ModelDetailTab | undefined
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') next = detailTab === 'overview' ? 'budget' : 'overview'
    else if (event.key === 'Home') next = 'overview'
    else if (event.key === 'End') next = 'budget'
    if (next === undefined) return
    event.preventDefault()
    setDetailTab(next)
    const target = next === 'overview' ? overviewTabRef.current : budgetTabRef.current
    target?.focus()
  }
  return (
    <div className={css.limitsEditor}>
      <div className={css.modelSearchRow}>
        <label className={shared.visuallyHidden} htmlFor="opencode-go-model-filter">{t('limitsFilterLabel')}</label>
        <input id="opencode-go-model-filter" className={shared.input} type="search" autoComplete="off"
          placeholder={t('limitsFilterPlaceholder')} value={query} onChange={event => { setQuery(event.target.value) }} />
        <div className={css.modelQuickFilters} role="group" aria-label={t('filterLabel')}>
          {VISIBILITY_FILTERS.map(key => <button key={key} type="button" className={css.modelQuickFilter}
            aria-pressed={filters.visibility === key}
            onClick={() => { setFilters(current => current.visibility === key ? current : { ...current, visibility: key }) }}>
            {t(VISIBILITY_LABEL_KEYS[key])} <span>{counts.visibility[key]}</span>
          </button>)}
        </div>
        <div ref={filterPopover.wrapRef} className={css.popoverWrap}>
          <button ref={filterPopover.triggerRef} type="button" className={css.modelPopoverTrigger}
            data-active={filterSortActive ? 'true' : undefined}
            aria-expanded={filterMenuOpen} aria-controls="opencode-go-model-filter-menu"
            aria-label={filterSortLabel}
            title={fullFilterSortSummary || t('modelsFilterSortBtn')}
            onClick={() => { setFilterMenuOpen(open => !open) }}>
            <span>{filterSortText}</span>
            <ChevronDown className={filterMenuOpen ? css.popoverChevronOpen : css.popoverChevron} />
          </button>
          {filterMenuOpen ? <div id="opencode-go-model-filter-menu" className={css.modelPopover} role="group" aria-label={t('modelsFilterSortLabel')}>
            <div className={css.popoverSectionTitle}>{t('modelsMoreFiltersHeading')}</div>
            {MODEL_ATTRIBUTE_FILTERS.map(attribute => <button key={attribute} type="button" className={css.popoverItem}
              aria-pressed={filters.attributes.has(attribute)}
              aria-label={`${t(ATTRIBUTE_LABEL_KEYS[attribute])} ${counts.attributes[attribute]}`}
              aria-describedby={attribute === 'customized' && customizedPartial ? 'opencode-go-model-filter-customized-note' : undefined}
              title={attribute === 'customized' ? t('filterCustomizedHint') : undefined}
              onClick={() => { toggleAttribute(attribute) }}>
              <span>{t(ATTRIBUTE_LABEL_KEYS[attribute])}</span>
              <span className={css.popoverCount}>{counts.attributes[attribute]}</span>
            </button>)}
            {customizedPartial ? <p id="opencode-go-model-filter-customized-note" className={css.popoverHint} role="status">{t('filterCustomizedPartial')}</p> : null}
            <hr className={css.popoverDivider} />
            <div className={css.popoverSectionTitle}>{t('modelSortLabel')}</div>
            {sortOptions.map(([mode, labelKey]) => <button key={mode} type="button" className={css.popoverItem}
              aria-pressed={sortMode === mode}
              onClick={() => { setSortMode(mode); setFilterMenuOpen(false) }}>
              <span>{t(labelKey)}</span>
              {sortMode === mode ? <span className={css.popoverCheck} aria-hidden="true">✓</span> : null}
            </button>)}
            {filterSortActive ? <>
              <hr className={css.popoverDivider} />
              <button type="button" className={css.popoverResetBtn}
                onClick={() => { setFilters(emptyModelFilters()); setSortMode('default'); setFilterMenuOpen(false) }}>
                {t('modelsResetFilterSort')}
              </button>
            </> : null}
          </div> : null}
        </div>
      </div>
      {batchUndo ? <div className={css.batchUndo} role="status">
        <span>{t(batchUndo.action === 'enable' ? 'modelsBatchEnabled' : 'modelsBatchDisabled', { count: batchUndo.count })}</span>
        <div className={css.batchUndoActions}>
          <button type="button" className={css.batchUndoBtn} disabled={visibilityDisabled}
            onClick={async () => { if (await onModelEnabled(batchUndo.keys, batchUndo.restoreTo)) setBatchUndo(null) }}>
            {t('modelsBatchUndo')}
          </button>
          <button type="button" className={css.batchDismissBtn} aria-label={t('modelsBatchDismiss')}
            onClick={() => { setBatchUndo(null) }}>×</button>
        </div>
      </div> : null}
      {model ? (
        <div className={css.modelLayout}>
          <div ref={listRef} className={css.modelList} role="group" aria-label={t('modelsLabel')}>
            {entries.map(entry => {
              const multiplierBadge = resolveModelMultiplierBadge({ model: entry, t, locale, nowMs: now })
              const hasBadges = Boolean(entry.configurationMissing || isNewModel(entry, now) || entry.deprecated || isCustomized(entry))
              const hasRowMeta = Boolean(multiplierBadge || hasBadges)
              return <div key={entry.id}
                className={entry.id === model.id ? `${css.modelRow} ${css.modelRowSelected}` : css.modelRow}>
                <button type="button" className={css.modelChoice}
                  aria-pressed={entry.id === model.id} onClick={() => { setSelected(entry.id) }}>
                  <span className={css.modelName}>{entry.name ?? entry.id}</span>
                  {hasRowMeta ? <>{' '}<span className={css.modelRowMeta}>
                    {multiplierBadge ? <Tooltip label={multiplierBadge.lines.join('\n')} side="left" maxWidth={280}>
                      <span className={css.modelMultiplier} data-tone={multiplierBadge.tone}>{multiplierBadge.text}</span>
                    </Tooltip> : null}
                    {hasBadges ? badges(entry) : null}
                  </span></> : null}
                </button>
                <Switch label={t('modelVisibleLabel', { name: entry.name ?? entry.id })}
                  checked={enabledModels.has(entry)} disabled={visibilityDisabled || entry.configurationMissing}
                  onChange={enabled => { onModelEnabled(entry.id, enabled) }} />
              </div>
            })}
          </div>
          <section className={css.modelDetails} aria-label={t('modelDetails')}>
            <div className={css.modelDetailHeader}>
              <div className={css.modelHeading}>
                <h3>{model.name ?? model.id}</h3>
                {badges(model)}
              </div>
              <div className={css.modelMeta}>
                <code className={css.limitsModelId} translate="no">{model.id}</code>
                <span className={css.modelStatus} data-on={enabledModels.has(model) ? 'true' : 'false'}>
                  <span className={css.modelStatusDot} aria-hidden="true" />
                  {enabledModels.has(model) ? t('modelStatusEnabled') : t('modelStatusDisabled')}
                </span>
                {model.releaseDate
                  ? <span className={css.releaseDate} title={t('releaseSource', { date: model.releaseDate })}>{model.releaseDate}</span>
                  : null}
              </div>
            </div>
            {model.configurationMissing
              ? <div ref={detailScrollRef} className={css.modelDetailScroll} data-model-detail-scroll>
                <p className={shared.hint}>{t('configurationMissingHint')}</p>
              </div>
              : <>
                <div className={css.modelDetailTabs} role="tablist" aria-label={t('modelDetailsTabsLabel')}>
                  <button ref={overviewTabRef} type="button" role="tab" id="opencode-go-model-overview-tab" className={css.modelDetailTab}
                    aria-selected={detailTab === 'overview'} aria-controls="opencode-go-model-overview-panel"
                    aria-label={t('modelTabOverviewLabel')} tabIndex={detailTab === 'overview' ? 0 : -1}
                    onKeyDown={onDetailTabKeyDown}
                    onClick={() => { setDetailTab('overview') }}>{t('modelTabOverview')}</button>
                  <button ref={budgetTabRef} type="button" role="tab" id="opencode-go-model-budget-tab" className={css.modelDetailTab}
                    aria-selected={detailTab === 'budget'} aria-controls="opencode-go-model-budget-panel"
                    aria-label={t('modelTabBudgetLabel')} tabIndex={detailTab === 'budget' ? 0 : -1}
                    aria-describedby={budgetTabFlag ? 'opencode-go-model-budget-status' : undefined}
                    onKeyDown={onDetailTabKeyDown}
                    onClick={() => { setDetailTab('budget') }}>
                    {t('modelTabBudget')}
                    {budgetTabFlag ? <span id="opencode-go-model-budget-status" className={css.modelTabFlag} data-state={budgetDirty ? 'dirty' : 'custom'}>{budgetTabFlag}</span> : null}
                  </button>
                </div>
                <div ref={detailScrollRef} className={css.modelDetailScroll} data-model-detail-scroll>
                  <div id="opencode-go-model-overview-panel" role="tabpanel" className={css.modelTabPanel}
                    aria-labelledby="opencode-go-model-overview-tab" hidden={detailTab !== 'overview'}>
                    {model.deprecated ? <p className={shared.hint}>{t('deprecatedHint')}</p> : null}
                    <ModelDetails model={model} t={t} locale={locale} now={now} />
                    <ModelBudgetSummary model={model} contextWindow={ownEntry(contextWindows, model.id)} compaction={compaction}
                      overridden={detailCustomized} dirty={budgetDirty} onEdit={() => { setDetailTab('budget') }} t={t} locale={locale} />
                  </div>
                  <div id="opencode-go-model-budget-panel" role="tabpanel" className={css.modelTabPanel}
                    aria-labelledby="opencode-go-model-budget-tab" hidden={detailTab !== 'budget'}>
                    <ModelBudget key={model.id} model={model} contextWindow={ownEntry(contextWindows, model.id)}
                      managed={ownEntry(compactionManaged, model.id)} compaction={compaction}
                      disabled={disabled} busy={budgetBusy}
                      onSetContextWindow={(value, managed) => onSetContextWindow(model.id, value, managed)}
                      onSetCompactionRatio={(ratio, headroomTokens, managedMaxTokens, options) =>
                        onSetCompactionRatio(model.id, ratio, headroomTokens, managedMaxTokens, options)}
                      onRefreshCompaction={onRefreshCompaction} onDirtyChange={setBudgetDirty} t={t} locale={locale} />
                  </div>
                </div>
              </>}
          </section>
        </div>
      ) : all.length > 0 ? <p className={shared.hint}>{normalized ? t('limitsNoMatches', { query: query.trim() }) : t('limitsNoFilterMatches')}</p> : null}
      <div className={css.limitsFoot}>
        <span className={css.limitsFootNote}>{t('visibilityHint')}</span>
        <span className={css.limitsFootNote}>{t('modelsBudgetFootHint')}</span>
      </div>
    </div>
  )
}
