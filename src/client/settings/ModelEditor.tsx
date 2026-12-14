import shared from './Section.module.css'
import css from './Models.module.css'
import {
  Tooltip,
  Switch,
  Tag,
  IconChevronDownOutlineRegular as ChevronDown,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { en, Translate } from '../i18n/index.ts'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { OpencodeGoModelLimits } from './controller.ts'
import { isModelEnabled, isNewModel, type GoModel, type GoPlan } from '../../shared/contracts.ts'
import { estimateModelQuota } from '../../shared/quota-estimate.ts'
import { resolveModelMultiplierBadge } from '../models/quota-badge.ts'
import { hasCapacityOverride, ModelDetails } from './ModelDetails.tsx'

export type ModelSortMode = 'default' | 'multiplier' | 'context' | 'release'
export type ModelFilterMode = 'all' | 'enabled' | 'disabled' | 'new' | 'custom' | 'deprecated'

export interface BatchUndoState {
  keys: readonly string[]
  restoreTo: boolean
  action: 'enable' | 'disable'
  count: number
}

export interface ModelViewState {
  all: readonly GoModel[]
  entries: readonly GoModel[]
  now: number
  query: string
  filter: ModelFilterMode
  sortMode: ModelSortMode
  batchUndo: BatchUndoState | null
  setQuery: (next: string) => void
  setFilter: (next: ModelFilterMode) => void
  setSortMode: (next: ModelSortMode) => void
  setBatchUndo: (next: BatchUndoState | null) => void
}

export function filterAndSortModels(input: {
  all: readonly GoModel[]
  query: string
  filter: ModelFilterMode
  sortMode: ModelSortMode
  now: number
  draft: OpencodeGoModelLimits
  modelVisibility: Readonly<Record<string, boolean>>
  plan: GoPlan
}): GoModel[] {
  const { all, query, filter, sortMode, now, draft, modelVisibility, plan } = input
  const normalized = query.trim().toLocaleLowerCase()
  const filtered = all.filter(model => `${model.name ?? ''} ${model.id}`.toLocaleLowerCase().includes(normalized)
    && (filter === 'all'
      || filter === 'enabled' && isModelEnabled(model, modelVisibility)
      || filter === 'disabled' && !isModelEnabled(model, modelVisibility)
      || filter === 'new' && isNewModel(model, now)
      || filter === 'custom' && hasCapacityOverride(draft[model.id])
      || filter === 'deprecated' && model.deprecated))
  if (sortMode === 'default') return filtered
  if (sortMode === 'context') {
    return filtered.sort((a, b) => {
      const ca = draft[a.id]?.contextWindow ?? a.contextWindow ?? 0
      const cb = draft[b.id]?.contextWindow ?? b.contextWindow ?? 0
      return cb - ca
    })
  }
  if (sortMode === 'release') {
    return filtered.sort((a, b) => (b.releaseDate ?? '').localeCompare(a.releaseDate ?? ''))
  }
  const rateOf = (entry: GoModel): number => {
    const est = estimateModelQuota({ model: entry, plan, nowMs: now })
    if (!est) return Number.POSITIVE_INFINITY
    return est.kind === 'free' ? 0 : est.quotaMultiplier
  }
  return filtered.sort((a, b) => rateOf(a) - rateOf(b))
}

export function useDisclosurePopover(open: boolean, onClose: () => void) {
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: MouseEvent): void => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) onClose()
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      onClose()
      triggerRef.current?.focus()
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open, onClose])
  return { wrapRef, triggerRef }
}

export function ModelEditor({ draft, modelVisibility, t, locale, disabled, visibilitySaving, onEdit, onModelEnabled, plan, view }: {
  draft: OpencodeGoModelLimits
  modelVisibility: Readonly<Record<string, boolean>>
  t: Translate
  locale?: string
  disabled: boolean
  visibilitySaving: boolean
  onEdit: (next: OpencodeGoModelLimits) => void
  onModelEnabled: (id: string | readonly string[], enabled: boolean) => Promise<boolean>
  plan: GoPlan
  view: ModelViewState
}) {
  const { all, entries, now, query, setQuery, filter, setFilter, sortMode, setSortMode, batchUndo, setBatchUndo } = view
  const [filterMenuOpen, setFilterMenuOpen] = useState(false)
  const [selected, setSelected] = useState<string>()
  const filterPopover = useDisclosurePopover(filterMenuOpen, () => { setFilterMenuOpen(false) })
  const normalized = query.trim().toLocaleLowerCase()
  const customized = useMemo(() => all.filter(entry => hasCapacityOverride(draft[entry.id])).length, [all, draft])
  const enabledCount = useMemo(() => all.filter(entry => isModelEnabled(entry, modelVisibility)).length, [all, modelVisibility])
  const quickFilters = useMemo(() => [
    ['all', 'filterAll', all.length],
    ['enabled', 'filterEnabled', enabledCount],
    ['disabled', 'filterDisabled', all.length - enabledCount],
  ] as const, [all.length, enabledCount])
  const extraFilters = useMemo(() => [
    ['new', 'filterNew', all.filter(entry => isNewModel(entry, now)).length],
    ['custom', 'filterCustom', customized],
    ['deprecated', 'filterDeprecated', all.filter(entry => entry.deprecated).length],
  ] as const, [all, now, customized])
  const model = entries.find(entry => entry.id === selected) ?? entries[0]
  const listRef = useRef<HTMLDivElement | null>(null)
  const detailsRef = useRef<HTMLElement | null>(null)
  const selectedModelId = model?.id
  useEffect(() => {
    if (listRef.current && listRef.current.scrollTop > 0) {
      listRef.current.scrollTop = 0
    }
  }, [filter, sortMode, normalized])
  useEffect(() => {
    if (detailsRef.current && detailsRef.current.scrollTop > 0) {
      detailsRef.current.scrollTop = 0
    }
  }, [selectedModelId])
  const visibilityDisabled = disabled || visibilitySaving
  const badges = (entry: GoModel) => <>
    {entry.configurationMissing ? <Tag tone="warning">{t('configurationMissing')}</Tag> : null}
    {isNewModel(entry, now) ? <span className={css.newBadge} title={t('newHint')}>{t('newBadge')}</span> : null}
    {entry.deprecated ? <Tag tone="warning">{t('deprecatedBadge')}</Tag> : null}
  </>
  const isExtraFilter = filter === 'new' || filter === 'custom' || filter === 'deprecated'
  const extraFilterLabel = filter === 'new' ? t('filterNew')
    : filter === 'custom' ? t('filterCustom')
      : filter === 'deprecated' ? t('filterDeprecated') : undefined
  const activeSortShort = sortMode === 'default' ? undefined : t(`modelSortShort_${sortMode}`)
  const filterSortActive = isExtraFilter || sortMode !== 'default'
  const filterSortText = filterSortActive
    ? [extraFilterLabel, activeSortShort].filter(Boolean).join(' · ')
    : t('modelsFilterSortBtn')
  const sortOptions: readonly [ModelSortMode, keyof typeof en][] = [['default', 'modelSortDefault'], ['multiplier', 'modelSortMultiplier'], ['context', 'modelSortContext'], ['release', 'modelSortRelease']]
  return (
    <div className={css.limitsEditor}>
      <div className={css.modelSearchRow}>
        <label className={shared.visuallyHidden} htmlFor="opencode-go-model-filter">{t('limitsFilterLabel')}</label>
        <input id="opencode-go-model-filter" className={shared.input} type="search" autoComplete="off"
          placeholder={t('limitsFilterPlaceholder')} value={query} onChange={event => { setQuery(event.target.value) }} />
        <div className={css.modelQuickFilters} role="group" aria-label={t('filterLabel')}>
          {quickFilters.map(([key, label, count]) => <button key={key} type="button" className={css.modelQuickFilter}
            aria-pressed={filter === key} onClick={() => { setFilter(key) }}>{t(label)} <span>{count}</span></button>)}
        </div>
        <div ref={filterPopover.wrapRef} className={css.popoverWrap}>
          <button ref={filterPopover.triggerRef} type="button" className={css.modelPopoverTrigger}
            data-active={filterSortActive ? 'true' : undefined}
            aria-expanded={filterMenuOpen} aria-controls="opencode-go-model-filter-menu"
            aria-label={t('modelsFilterSortLabel')}
            onClick={() => { setFilterMenuOpen(open => !open) }}>
            <span>{filterSortText}</span>
            <ChevronDown className={filterMenuOpen ? css.popoverChevronOpen : css.popoverChevron} />
          </button>
          {filterMenuOpen ? <div id="opencode-go-model-filter-menu" className={css.modelPopover} role="group" aria-label={t('modelsFilterSortLabel')}>
            <div className={css.popoverSectionTitle}>{t('modelsMoreFiltersHeading')}</div>
            {extraFilters.map(([key, label, count]) => <button key={key} type="button" className={css.popoverItem}
              aria-pressed={filter === key}
              onClick={() => { setFilter(filter === key ? 'all' : key); setFilterMenuOpen(false) }}>
              <span>{t(label)}</span>
              <span className={css.popoverCount}>{count}</span>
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
                onClick={() => { setFilter('all'); setSortMode('default'); setFilterMenuOpen(false) }}>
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
              const multiplierBadge = resolveModelMultiplierBadge({ model: entry, plan, t, locale, nowMs: now })
              const overridden = hasCapacityOverride(draft[entry.id])
              const hasBadges = Boolean(entry.configurationMissing || isNewModel(entry, now) || entry.deprecated)
              const hasRowMeta = Boolean(multiplierBadge || hasBadges || overridden)
              return <div key={entry.id}
                className={entry.id === model.id ? `${css.modelRow} ${css.modelRowSelected}` : css.modelRow}>
                <button type="button" className={css.modelChoice}
                  aria-pressed={entry.id === model.id} onClick={() => { setSelected(entry.id) }}>
                  <span className={css.modelName}>{entry.name ?? entry.id}</span>
                  {hasRowMeta ? <>{' '}<span className={css.modelRowMeta}>
                    {multiplierBadge ? <Tooltip label={multiplierBadge.title} side="left" maxWidth={280}>
                      <span className={css.modelMultiplier} data-tone={multiplierBadge.tone}>{multiplierBadge.text}</span>
                    </Tooltip> : null}
                    {hasBadges ? badges(entry) : null}
                    {overridden
                      ? <span className={css.overrideDot} title={t('overridden')} aria-hidden="true" />
                      : null}
                  </span></> : null}
                </button>
                <Switch label={t('modelVisibleLabel', { name: entry.name ?? entry.id })}
                  checked={isModelEnabled(entry, modelVisibility)} disabled={visibilityDisabled || entry.configurationMissing}
                  onChange={enabled => { onModelEnabled(entry.id, enabled) }} />
              </div>
            })}
          </div>
          <section ref={detailsRef} className={css.modelDetails} aria-label={t('modelDetails')}>
            <div className={css.modelHeading}>
              <h3>{model.name ?? model.id}</h3>
              {badges(model)}
            </div>
            <div className={css.modelMeta}>
              <code className={css.limitsModelId} translate="no">{model.id}</code>
              {model.releaseDate
                ? <span className={css.releaseDate} title={t('releaseSource', { date: model.releaseDate })}>{model.releaseDate}</span>
                : null}
            </div>
            {model.configurationMissing ? <p className={shared.hint}>{t('configurationMissingHint')}</p> : <>
              {model.deprecated ? <p className={shared.hint}>{t('deprecatedHint')}</p> : null}
              <ModelDetails model={model} plan={plan} draft={draft} onEdit={onEdit}
                disabled={disabled} t={t} locale={locale} now={now} />
            </>}
          </section>
        </div>
      ) : all.length > 0 ? <p className={shared.hint}>{t('limitsNoMatches', { query })}</p> : null}
      <div className={css.limitsFoot}>
        <span className={css.limitsSummary}>{t('limitsSummary', { count: customized })}</span>
        <span className={css.limitsFootNote}>{t('visibilityHint')}</span>
      </div>
    </div>
  )
}
