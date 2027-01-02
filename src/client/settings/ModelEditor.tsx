import shared from './Section.module.css'
import css from './Models.module.css'
import {
  IconSearchOutlineRegular as SearchIcon,
  IconSlidersTwoOutlineRegular as SlidersIcon,
  Switch,
  Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { en, Translate } from '../i18n/index.ts'
import { useEffect, useId, useLayoutEffect, useRef, useState, type Dispatch, type KeyboardEvent as ReactKeyboardEvent, type SetStateAction } from 'react'
import { createPortal } from 'react-dom'
import { isNewModel, modelDefaultEffortOf, ownEntry, type GoModel } from '../../shared/contracts.ts'
import { resolveModelMultiplierBadge } from '../models/quota-badge.ts'
import { useGoThemeTokens } from '../theme/host-scheme.ts'
import { themeStyle } from '../theme/tokens.ts'
import { ModelDetails } from './ModelDetails.tsx'
import { ModelBudget, ModelBudgetSummary } from './ModelBudget.tsx'
import { placeAnchoredPopover, type AnchoredPopoverPosition } from '../popover/position.ts'
import { observePopoverPosition } from '../popover/lifecycle.ts'
import { useDisclosurePopover } from '../popover/useDisclosurePopover.ts'
import {
  MODEL_ATTRIBUTE_FILTERS,
  emptyModelFilters,
  hasModelBudgetOverride,
  isModelCustomized,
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

export function ModelEditor({ enabledModels, t, locale, disabled, visibilitySaving, onModelEnabled, view,
  modelDefaultEffort, contextWindows, budgetBusy, onModelDefaultEffort, onSetContextWindow }: {
  enabledModels: ReadonlySet<GoModel>
  t: Translate
  locale?: string
  disabled: boolean
  visibilitySaving: boolean
  onModelEnabled: (id: string | readonly string[], enabled: boolean) => Promise<boolean>
  modelDefaultEffort: Readonly<Record<string, string>>
  contextWindows: Readonly<Record<string, number>>
  budgetBusy: boolean
  onModelDefaultEffort: (id: string, effort: string | undefined) => Promise<boolean>
  onSetContextWindow: (id: string, value: number | null) => Promise<boolean>
  view: ModelViewState
}) {
  const idPrefix = useId()
  const filterInputId = `opencode-go-model-filter-${idPrefix}`
  const filterMenuId = `opencode-go-model-filter-menu-${idPrefix}`
  const overviewTabId = `opencode-go-model-overview-tab-${idPrefix}`
  const budgetTabId = `opencode-go-model-budget-tab-${idPrefix}`
  const overviewPanelId = `opencode-go-model-overview-panel-${idPrefix}`
  const budgetPanelId = `opencode-go-model-budget-panel-${idPrefix}`
  const budgetStatusId = `opencode-go-model-budget-status-${idPrefix}`
  const { all, entries, counts, now, query, setQuery, filters, setFilters, sortMode, setSortMode, batchUndo, setBatchUndo } = view
  const [filterMenuOpen, setFilterMenuOpen] = useState(false)
  const [selected, setSelected] = useState<string>()
  const [detailTab, setDetailTab] = useState<ModelDetailTab>('overview')
  const [budgetDirty, setBudgetDirty] = useState(false)
  const tokens = useGoThemeTokens()
  const [filterPosition, setFilterPosition] = useState<AnchoredPopoverPosition>()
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
  const filterTriggerRef = filterPopover.triggerRef
  const filterPopoverRef = filterPopover.popoverRef
  useLayoutEffect(() => {
    if (!filterMenuOpen) return
    const place = (): void => {
      const trigger = filterTriggerRef.current
      if (!trigger) return
      const rect = trigger.getBoundingClientRect()
      const popover = filterPopoverRef.current
      const popoverHeight = popover ? Math.max(popover.scrollHeight + 2, popover.getBoundingClientRect().height) : 0
      const next = placeAnchoredPopover({
        anchor: rect,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        popoverHeight,
      })
      setFilterPosition(current => current
        && current.left === next.left && current.top === next.top
        && current.maxHeight === next.maxHeight && current.width === next.width ? current : next)
    }
    return observePopoverPosition(place, {
      targets: [filterTriggerRef, filterPopoverRef],
      ignoreScrollInside: () => filterPopoverRef.current,
    })
  }, [filterMenuOpen, filterTriggerRef, filterPopoverRef])
  const visibilityDisabled = disabled || visibilitySaving
  const isCustomized = (entry: GoModel): boolean => isModelCustomized(entry, contextWindows, modelDefaultEffort)
  const activeAttributes = MODEL_ATTRIBUTE_FILTERS.filter(attribute => filters.attributes.has(attribute))
  const activeAttributeLabels = activeAttributes.map(attribute => t(ATTRIBUTE_LABEL_KEYS[attribute]))
  const activeSortShort = sortMode === 'default' ? undefined : t(`modelSortShort_${sortMode}`)
  const filterSortActive = activeAttributes.length > 0 || sortMode !== 'default'
  const fullFilterSortSummary = [...activeAttributeLabels, activeSortShort].filter(Boolean).join(' · ')
  const filterSortLabel = filterSortActive
    ? `${t('modelsFilterSortLabel')}: ${fullFilterSortSummary}`
    : t('modelsFilterSortLabel')
  const detailBudgetCustomized = Boolean(model && hasModelBudgetOverride(model.id, contextWindows))
  const budgetTabFlag = budgetDirty ? t('modelBudgetUnsaved') : detailBudgetCustomized ? t('overridden') : undefined
  const clearSearchFilters = (): void => {
    setQuery('')
    setFilters(emptyModelFilters())
    setSortMode('default')
  }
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
      <div className={css.modelLayout}>
        <div className={css.listPane}>
          <div className={css.listTools}>
            <label className={css.searchField}>
              <SearchIcon className={css.searchIcon} size={14} aria-hidden="true" />
              <input id={filterInputId} type="search" autoComplete="off"
                aria-label={t('limitsFilterLabel')} placeholder={t('limitsFilterPlaceholder')}
                value={query} onChange={event => { setQuery(event.target.value) }} />
            </label>
            <div ref={filterPopover.wrapRef} className={css.popoverWrap}>
              <button ref={filterPopover.triggerRef} type="button" className={css.modelFilterTrigger}
                data-active={filterSortActive ? 'true' : undefined}
                aria-expanded={filterMenuOpen} aria-controls={filterMenuId}
                aria-label={filterSortLabel} title={fullFilterSortSummary || t('modelsFilterSortBtn')}
                onClick={() => { setFilterMenuOpen(open => !open) }}>
                <SlidersIcon size={14} />
              </button>
            </div>
          </div>
          <div className={css.listStatus}>
            <div className={css.modelStatusTabs} role="group" aria-label={t('filterLabel')}>
              {VISIBILITY_FILTERS.map(key => <button key={key} type="button" className={css.modelStatusTab}
                aria-pressed={filters.visibility === key}
                onClick={() => { setFilters(current => current.visibility === key ? current : { ...current, visibility: key }) }}>
                {t(VISIBILITY_LABEL_KEYS[key])}{' '}<span className={css.modelStatusCount}>{counts.visibility[key]}</span>
              </button>)}
            </div>
          </div>
          {model ? (
            <div ref={listRef} className={css.modelList} role="group" aria-label={t('modelsLabel')}>
              {entries.map(entry => {
                const multiplierBadge = resolveModelMultiplierBadge({ model: entry, t, locale, nowMs: now })
                const configuredEffort = modelDefaultEffortOf(entry, { modelDefaultEffort })
                const hasRowMeta = Boolean(multiplierBadge || configuredEffort || entry.configurationMissing || isNewModel(entry, now) || entry.deprecated || isCustomized(entry))
                return <div key={entry.id}
                  className={entry.id === model.id ? `${css.modelRow} ${css.modelRowSelected}` : css.modelRow}>
                  <button type="button" className={css.modelChoice}
                    aria-pressed={entry.id === model.id} onClick={() => { setSelected(entry.id) }}>
                    <span className={css.modelName}>{entry.name ?? entry.id}</span>{' '}
                    {hasRowMeta ? <span className={css.modelRowMeta}>
                      {multiplierBadge ? <Tooltip label={multiplierBadge.lines.join('\n')} side="left" maxWidth={280}>
                        <span className={css.modelMultiplier} data-tone={multiplierBadge.tone}>{multiplierBadge.text}</span>
                      </Tooltip> : null}
                      {configuredEffort ? <span className={css.modelEffortBadge}
                        title={t('modelDefaultEffortBadgeTitle', { effort: configuredEffort })}>{configuredEffort}</span> : null}
                      {entry.configurationMissing ? <span className={css.modelRowFlag} data-warn="true" title={t('configurationMissingHint')}>{t('configurationMissing')}</span> : null}
                      {isCustomized(entry) ? <span className={css.modelRowFlag}>{t('overridden')}</span> : null}
                      {isNewModel(entry, now) ? <span className={css.modelRowFlag} title={t('newHint')}>{t('newBadge')}</span> : null}
                      {entry.deprecated ? <span className={css.modelRowFlag} data-warn="true" title={t('deprecatedHint')}>{t('deprecatedBadge')}</span> : null}
                    </span> : null}
                  </button>
                  <Switch label={t('modelVisibleLabel', { name: entry.name ?? entry.id })}
                    checked={enabledModels.has(entry)} disabled={visibilityDisabled || entry.configurationMissing}
                    onChange={enabled => { onModelEnabled(entry.id, enabled) }} />
                </div>
              })}
            </div>
          ) : all.length > 0 ? (
            <div className={css.listEmpty}>
              <p>{normalized ? t('limitsNoMatches', { query: query.trim() }) : t('limitsNoFilterMatches')}</p>
              <button type="button" className={css.linkButton} onClick={clearSearchFilters}>{t('modelsClearSearchFilters')}</button>
            </div>
          ) : null}
        </div>
        {model ? (
          <section className={css.modelDetails} aria-label={t('modelDetails')}>
            <div className={css.modelDetailHeader}>
              <div className={css.modelHeading}>
                <h3>{model.name ?? model.id}</h3>
                {model.configurationMissing ? <span className={css.modelHeadingBadge} data-warn="true" title={t('configurationMissingHint')}>{t('configurationMissing')}</span> : null}
                {isNewModel(model, now) ? <span className={css.modelHeadingBadge} title={t('newHint')}>{t('newBadge')}</span> : null}
                {model.deprecated ? <span className={css.modelHeadingBadge} data-warn="true" title={t('deprecatedHint')}>{t('deprecatedBadge')}</span> : null}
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
                  <button ref={overviewTabRef} type="button" role="tab" id={overviewTabId} className={css.modelDetailTab}
                    aria-selected={detailTab === 'overview'} aria-controls={overviewPanelId}
                    aria-label={t('modelTabOverviewLabel')} tabIndex={detailTab === 'overview' ? 0 : -1}
                    onKeyDown={onDetailTabKeyDown}
                    onClick={() => { setDetailTab('overview') }}>{t('modelTabOverview')}</button>
                  <button ref={budgetTabRef} type="button" role="tab" id={budgetTabId} className={css.modelDetailTab}
                    aria-selected={detailTab === 'budget'} aria-controls={budgetPanelId}
                    aria-label={t('modelTabBudgetLabel')} tabIndex={detailTab === 'budget' ? 0 : -1}
                    aria-describedby={budgetTabFlag ? budgetStatusId : undefined}
                    onKeyDown={onDetailTabKeyDown}
                    onClick={() => { setDetailTab('budget') }}>
                    {t('modelTabBudget')}
                    {budgetTabFlag ? <span id={budgetStatusId} className={css.modelTabFlag} data-state={budgetDirty ? 'dirty' : 'custom'}>{budgetTabFlag}</span> : null}
                  </button>
                </div>
                <div ref={detailScrollRef} className={css.modelDetailScroll} data-model-detail-scroll>
                  <div id={overviewPanelId} role="tabpanel" className={css.modelTabPanel}
                    aria-labelledby={overviewTabId} hidden={detailTab !== 'overview'}>
                    <ModelDetails
                      model={model}
                      t={t}
                      locale={locale}
                      now={now}
                      defaultEffort={modelDefaultEffortOf(model, { modelDefaultEffort })}
                      effortDisabled={visibilityDisabled || budgetBusy}
                      onDefaultEffort={effort => onModelDefaultEffort(model.id, effort)}
                    />
                    <ModelBudgetSummary model={model} contextWindow={ownEntry(contextWindows, model.id)}
                      overridden={detailBudgetCustomized} dirty={budgetDirty} onEdit={() => { setDetailTab('budget') }} t={t} locale={locale} />
                  </div>
                  <div id={budgetPanelId} role="tabpanel" className={css.modelTabPanel}
                    aria-labelledby={budgetTabId} hidden={detailTab !== 'budget'}>
                    <ModelBudget key={model.id} model={model} contextWindow={ownEntry(contextWindows, model.id)}
                      disabled={disabled} busy={budgetBusy}
                      onSetContextWindow={value => onSetContextWindow(model.id, value)}
                      onDirtyChange={setBudgetDirty} t={t} locale={locale} />
                  </div>
                </div>
              </>}
          </section>
        ) : (
          <section className={css.modelDetails} aria-label={t('modelDetails')}>
            <div className={css.detailEmpty}>{all.length > 0 ? t('modelsSelectPrompt') : null}</div>
          </section>
        )}
      </div>
      {filterMenuOpen && typeof document !== 'undefined' ? createPortal(
        <div ref={filterPopover.popoverRef} id={filterMenuId}
          className={`${css.modelPopover} ${css.filterPopover}`} role="group" aria-label={t('modelsFilterSortLabel')}
          style={{ ...themeStyle(tokens), ...filterPosition }}>
          <div className={css.popoverSectionTitle}>{t('modelsMoreFiltersHeading')}</div>
          {MODEL_ATTRIBUTE_FILTERS.map(attribute => <button key={attribute} type="button" className={css.popoverItem}
            aria-pressed={filters.attributes.has(attribute)}
            aria-label={`${t(ATTRIBUTE_LABEL_KEYS[attribute])} ${counts.attributes[attribute]}`}
            title={attribute === 'customized' ? t('filterCustomizedHint') : undefined}
            onClick={() => { toggleAttribute(attribute) }}>
            <span>{t(ATTRIBUTE_LABEL_KEYS[attribute])}</span>
            <span className={css.popoverCount}>{counts.attributes[attribute]}</span>
          </button>)}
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
        </div>,
        document.body,
      ) : null}
    </div>
  )
}
