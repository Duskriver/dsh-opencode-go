import css from './Section.module.css'
import {
  Tooltip,
  Button,
  Switch,
  Tag,
  IconChevronDownOutlineRegular as ChevronDown,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { type en, type Translate, formatDateTime, formatTokenCount, formatTokenPrice } from '../presentation.ts'
import { useEffect, useMemo, useRef, useState } from 'react'
import type {
  OpencodeGoModelLimit,
  OpencodeGoModelLimits,
  OpencodeGoModels,
  OpencodeGoSectionState,
} from './controller.ts'
import { modelsForSource } from './controller.ts'
import {
  MAX_THINKING_BUDGET_TOKENS,
  modelSettingsKey,
  FREE_PROVIDER_ID,
  type ModelSource,
  INPUT_MODALITIES,
  isModelEnabled,
  isNewModel,
  sortModels,
  type GoModel,
  type GoModelPrice,
  type InputModality,
  GO_PLANS,
  accountPlanOf,
  resolveGoPlan,
  type GoPlan,
} from '../../shared/contracts.ts'
import {
  estimateModelQuota,
  isFreePrice,
  QUOTA_WORKLOAD_PROFILES,
  type QuotaWorkloadProfile,
} from '../../shared/quota-estimate.ts'
import { resolveModelMultiplierBadge, useScheduledTransitionClock } from '../models/quota-badge.ts'
import { HintMark } from './Fields.tsx'

const MODALITY_COPY = {
  text: 'modalityText', image: 'modalityImage', audio: 'modalityAudio',
  video: 'modalityVideo', pdf: 'modalityPdf',
} as const satisfies Record<InputModality, keyof typeof en>

function hasCapacityOverride(limit: OpencodeGoModelLimit | null | undefined): boolean {
  return limit?.contextWindow != null || limit?.maxTokens != null || (limit?.thinkingBudgets?.length ?? 0) > 0
}

type ModelSortMode = 'default' | 'multiplier' | 'context' | 'release'
type ModelFilterMode = 'all' | 'enabled' | 'disabled' | 'new' | 'custom' | 'deprecated'

interface BatchUndoState {
  keys: readonly string[]
  restoreTo: boolean
  action: 'enable' | 'disable'
  count: number
}

interface ModelViewState {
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

function filterAndSortModels(input: {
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
      || filter === 'custom' && hasCapacityOverride(draft[modelSettingsKey(model)])
      || filter === 'deprecated' && model.deprecated))
  if (sortMode === 'default') return filtered
  if (sortMode === 'context') {
    return filtered.sort((a, b) => {
      const ca = draft[modelSettingsKey(a)]?.contextWindow ?? a.contextWindow ?? 0
      const cb = draft[modelSettingsKey(b)]?.contextWindow ?? b.contextWindow ?? 0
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

function useDisclosurePopover(open: boolean, onClose: () => void) {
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

function ModelEditor({ source, draft, modelVisibility, t, locale, disabled, visibilitySaving, onEdit, onModelEnabled, plan, view }: {
  source: ModelSource
  draft: OpencodeGoModelLimits
  modelVisibility: Readonly<Record<string, boolean>>
  t: Translate
  locale?: string
  disabled: boolean
  visibilitySaving: boolean
  onEdit: (next: OpencodeGoModelLimits) => void
  onModelEnabled: (id: string | readonly string[], enabled: boolean) => void
  plan: GoPlan
  view: ModelViewState
}) {
  const { all, entries, now, query, setQuery, filter, setFilter, sortMode, setSortMode, batchUndo, setBatchUndo } = view
  const [filterMenuOpen, setFilterMenuOpen] = useState(false)
  const [selected, setSelected] = useState<string>()
  const filterPopover = useDisclosurePopover(filterMenuOpen, () => { setFilterMenuOpen(false) })
  const normalized = query.trim().toLocaleLowerCase()
  const customized = useMemo(() => all.filter(entry => hasCapacityOverride(draft[modelSettingsKey(entry)])).length, [all, draft])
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
  const selectedBaseEstimate = useMemo(
    () => model ? estimateModelQuota({ model, plan, nowMs: now }) : undefined,
    [model, plan, now],
  )
  const visibilityDisabled = disabled || visibilitySaving
  const write = (id: string, field: keyof OpencodeGoModelLimit, value: number | number[] | undefined): void => {
    const current = draft[id] === null ? { contextWindow: null, maxTokens: null, thinkingBudgets: null } : draft[id] ?? {}
    onEdit({ ...draft, [id]: { ...current, [field]: value ?? null } })
  }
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
  const sortOptions: readonly [ModelSortMode, keyof typeof en][] = source === 'go'
    ? [['default', 'modelSortDefault'], ['multiplier', 'modelSortMultiplier'], ['context', 'modelSortContext'], ['release', 'modelSortRelease']]
    : [['default', 'modelSortDefault'], ['context', 'modelSortContext'], ['release', 'modelSortRelease']]
  return (
    <div className={css.limitsEditor}>
      <div className={css.modelSearchRow}>
        <label className={css.visuallyHidden} htmlFor="opencode-go-model-filter">{t('limitsFilterLabel')}</label>
        <input id="opencode-go-model-filter" className={css.input} type="search" autoComplete="off"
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
            onClick={() => { onModelEnabled(batchUndo.keys, batchUndo.restoreTo); setBatchUndo(null) }}>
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
              const multiplierBadge = source === 'go'
                ? resolveModelMultiplierBadge({ model: entry, plan, t, locale, nowMs: now })
                : undefined
              const overridden = hasCapacityOverride(draft[modelSettingsKey(entry)])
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
                  onChange={enabled => { onModelEnabled(modelSettingsKey(entry), enabled) }} />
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
            {model.configurationMissing ? <p className={css.hint}>{t('configurationMissingHint')}</p> : <>
              {model.deprecated ? <p className={css.hint}>{t('deprecatedHint')}</p> : null}
              <div className={css.stats}>
                <div className={css.capacityGrid}>
                  <Capacity model={model} field="contextWindow" limit={draft[modelSettingsKey(model)]} t={t} locale={locale} disabled={disabled} onChange={write} />
                  <Capacity model={model} field="maxTokens" limit={draft[modelSettingsKey(model)]} t={t} locale={locale} disabled={disabled} onChange={write} />
                </div>
                <div className={css.stat}>
                  <span className={css.statLabel}>{t('modalityLabel')}</span>
                  <Modalities model={model} t={t} />
                </div>
                {selectedBaseEstimate?.kind === 'go'
                  ? <QuotaEstimateDetails model={model} plan={plan} now={now} t={t} locale={locale} />
                  : null}
                <div className={css.stat}>
                  <span className={css.statLabel}>{t('priceLabel')}</span>
                  <PriceDetails price={model.price} t={t} locale={locale} />
                </div>
              </div>
              {model.reasoningBudget ? <BudgetPresets key={model.id} model={model} limit={draft[modelSettingsKey(model)]}
                t={t} locale={locale} disabled={disabled} onChange={values => { write(modelSettingsKey(model), 'thinkingBudgets', values) }} /> : null}
              {hasCapacityOverride(draft[modelSettingsKey(model)]) ? <button type="button" className={css.reset} disabled={disabled}
                onClick={() => { onEdit({ ...draft, [modelSettingsKey(model)]: null }) }}>{t('limitsResetModel')}</button> : null}
            </>}
          </section>
        </div>
      ) : all.length > 0 ? <p className={css.hint}>{t('limitsNoMatches', { query })}</p> : null}
      <div className={css.limitsFoot}>
        <span className={css.limitsSummary}>{t('limitsSummary', { count: customized })}</span>
        <span className={css.limitsFootNote}>{t('visibilityHint')}</span>
      </div>
    </div>
  )
}

function Modalities({ model, t }: { model: GoModel; t: Translate }) {
  const declared = model.inputModalities
  if (declared === undefined || declared.length === 0) return <span className={css.hint}>{t('modalityUnknown')}</span>
  return <span className={css.modalities}>
    {INPUT_MODALITIES.map(modality => {
      const supported = declared.includes(modality)
      const forwarded = modality === 'text' || modality === 'image'
      if (supported && !forwarded) {
        return <Tooltip key={modality} label={t('modalityUpstreamHint')} side="bottom" maxWidth={260}>
          <span className={css.modalityUpstream} data-state="upstream" tabIndex={0}>
            {t(MODALITY_COPY[modality])}
          </span>
        </Tooltip>
      }
      return <span key={modality}
        className={supported ? css.modality : css.modalityOff}
        data-state={supported ? 'forwarded' : 'unsupported'}>
        {t(MODALITY_COPY[modality])}
      </span>
    })}
  </span>
}

function priceRates(rates: GoModelPrice, t: Translate, locale?: string): string {
  const parts = [`${t('priceInput')} ${formatTokenPrice(rates.input, locale)}`,
    `${t('priceOutput')} ${formatTokenPrice(rates.output, locale)}`]
  if (rates.cacheRead > 0) parts.push(`${t('priceCacheRead')} ${formatTokenPrice(rates.cacheRead, locale)}`)
  if (rates.cacheWrite > 0) parts.push(`${t('priceCacheWrite')} ${formatTokenPrice(rates.cacheWrite, locale)}`)
  return parts.join(' · ')
}

function formatUsdCap(amount: number, locale?: string): string {
  return Number.isInteger(amount) ? `$${formatTokenCount(amount, locale)}` : formatTokenPrice(amount, locale)
}

function QuotaEstimateDetails({ model, plan, now, t, locale }: {
  model: GoModel
  plan: GoPlan
  now: number
  t: Translate
  locale?: string
}) {
  const [workload, setWorkload] = useState<QuotaWorkloadProfile>('coding')
  const [previewPlan, setPreviewPlan] = useState<GoPlan | null>(null)
  const effectivePlan = previewPlan ?? plan
  const estimate = useMemo(
    () => estimateModelQuota({ model, plan: effectivePlan, nowMs: now, profile: workload }),
    [model, effectivePlan, now, workload],
  )
  if (!estimate || estimate.kind !== 'go') return null
  const windows = [
    ['usage_rolling', estimate.fullRequests.rolling],
    ['usage_weekly', estimate.fullRequests.weekly],
    ['usage_monthly', estimate.fullRequests.monthly],
  ] as const
  const basisNote = workload === 'chat'
    ? t('quotaBasisNote_chat')
    : workload === 'agent'
      ? t('quotaBasisNote_agent')
      : t('quotaBasisNote')
  return <div className={css.stat}>
    <div className={css.statLabelRow}>
      <span className={css.statLabelGroup}>
        <span className={css.statLabel}>{t('quotaEstimateLabel')}</span>
        <HintMark hint={basisNote} />
      </span>
    </div>
    <div className={css.quotaCard}>
      <div className={css.quotaLead}>
        <span className={css.quotaSecondary}>
          {t('quotaPlanCap', {
            plan: t(`goPlan_${estimate.plan}`),
            monthly: formatUsdCap(estimate.monthlyUsd, locale),
          })}
        </span>
        <div className={css.quotaPlanBar} role="group" aria-label={t('quotaPlanPreviewLabel')}>
          {GO_PLANS.map(option => <button key={option} type="button" className={css.quotaChip}
            aria-pressed={effectivePlan === option}
            onClick={() => { setPreviewPlan(option === plan ? null : option) }}>
            {t(`goPlan_${option}`)}
          </button>)}
        </div>
      </div>
      <div className={css.quotaProfileRow} role="group" aria-label={t('quotaProfileLabel')}>
        {QUOTA_WORKLOAD_PROFILES.map(profile => <button key={profile} type="button" className={css.quotaProfileBtn}
          aria-pressed={workload === profile}
          onClick={() => { setWorkload(profile) }}>
          {t(`quotaProfile_${profile}`)}
        </button>)}
      </div>
      <div className={css.quotaGrid}>
        {windows.map(([labelKey, count]) => (
          <div key={labelKey} className={css.quotaCell}>
            <span className={css.quotaCellLabel}>{t(labelKey)}</span>
            <strong className={css.quotaCellValue}>
              {t('quotaRequestCount', { count: formatTokenCount(count, locale) })}
            </strong>
          </div>
        ))}
      </div>
      {estimate.peakFactor !== undefined ? (
        <span className={css.quotaPeakNote}>
          {estimate.peakFactor === 2
            ? t('quotaPeakDoubleNote')
            : t('quotaPeakFactorNote', { factor: estimate.peakFactor })}
        </span>
      ) : null}
    </div>
  </div>
}

function PriceDetails({ price, t, locale }: { price: GoModelPrice | undefined; t: Translate; locale?: string }) {
  if (price === undefined) return <span className={css.priceNote}>{t('priceUnpublished')}</span>
  if (isFreePrice(price)) return <span className={css.priceFree}>{t('priceFree')}</span>
  return <>
    <span className={css.priceLine}>{priceRates(price, t, locale)}</span>
    {(price.tiers ?? []).map(tier => <span key={tier.inputTokensAbove} className={css.priceTier}>
      {t('priceTier', { context: formatTokenCount(tier.inputTokensAbove, locale), rates: priceRates(tier, t, locale) })}
    </span>)}
    {price.multipliers ? <span className={css.priceNote}>{t('priceMultiplier')}</span> : null}
  </>
}

function Capacity({ model, field, limit, disabled, t, locale, onChange }: {
  model: GoModel
  field: 'contextWindow' | 'maxTokens'
  limit: OpencodeGoModelLimit | null | undefined
  disabled: boolean
  t: Translate
  locale?: string
  onChange: (id: string, field: 'contextWindow' | 'maxTokens', value: number | undefined) => void
}) {
  const id = `opencode-go-${field}-${encodeURIComponent(model.id)}`
  const catalogValue = model[field]
  const defaultValue = field === 'maxTokens' && catalogValue !== undefined ? Math.min(catalogValue, 65_536) : catalogValue
  const cappedOutput = field === 'maxTokens' && catalogValue !== undefined && catalogValue > 65_536
  const saved = limit?.[field]
  const savedText = saved == null ? '' : String(saved)
  const [text, setText] = useState(savedText)
  const [editing, setEditing] = useState(false)
  const [savedFlash, setSavedFlash] = useState(false)
  const flashTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const syncKey = `${model.id}:${field}:${savedText}`
  const synced = useRef(syncKey)
  useEffect(() => {
    if (editing || synced.current === syncKey) return
    synced.current = syncKey
    setText(savedText)
  }, [editing, syncKey, savedText])
  useEffect(() => {
    setSavedFlash(false)
    return () => {
      if (flashTimer.current !== undefined) clearTimeout(flashTimer.current)
    }
  }, [model.id, field])
  const flashSaved = (): void => {
    setSavedFlash(true)
    if (flashTimer.current !== undefined) clearTimeout(flashTimer.current)
    flashTimer.current = setTimeout(() => { setSavedFlash(false) }, 1_800)
  }
  const invalid = text.trim() !== '' && !(Number.isSafeInteger(Number(text)) && Number(text) > 0)
  const commit = (): void => {
    setEditing(false)
    const raw = text.trim()
    if (raw === '') {
      if (saved != null) {
        onChange(modelSettingsKey(model), field, undefined)
        flashSaved()
      }
      return
    }
    const value = Number(raw)
    if (!Number.isSafeInteger(value) || value <= 0) return
    if (value === saved) { setText(String(value)); return }
    onChange(modelSettingsKey(model), field, value)
    flashSaved()
  }
  return <div className={css.stat}>
    <div className={css.statLabelRow}>
      <label className={css.statLabel} htmlFor={id}>{t(field === 'contextWindow' ? 'limitsContext' : 'limitsOutput')}</label>
      {savedFlash ? <span className={css.savedBadge} role="status">✓ {t('capacitySaved')}</span> : null}
    </div>
    <input id={id} className={css.input} type="number" min={1} max={field === 'maxTokens' ? model.maxTokens : undefined} step={1} inputMode="numeric"
      aria-label={t(field === 'contextWindow' ? 'limitsContextLabel' : 'limitsOutputLabel', { name: model.name ?? model.id })}
      aria-describedby={`${id}-default`} value={text}
      placeholder={defaultValue === undefined ? t('capacityMissing') : String(defaultValue)} disabled={disabled}
      aria-invalid={invalid || undefined}
      onChange={event => { setEditing(true); setText(event.target.value) }}
      onBlur={commit}
      onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); commit() } }} />
    <span id={`${id}-default`} className={css.hint}>
      {cappedOutput
        ? t('capacityDefaultCapped', { value: defaultValue!.toLocaleString(locale), max: catalogValue.toLocaleString(locale) })
        : t('capacityDefault', { value: defaultValue === undefined ? t('capacityMissing') : defaultValue.toLocaleString(locale) })}
      {limit?.[field] != null ? ` · ${t('overridden')}` : ''}
    </span>
  </div>
}

const QUICK_BUDGET_PRESETS = [
  { tokens: 2048, label: '2K' },
  { tokens: 4096, label: '4K' },
  { tokens: 8192, label: '8K' },
  { tokens: 16384, label: '16K' },
  { tokens: 32768, label: '32K' },
] as const

function BudgetPresets({ model, limit, disabled, t, locale, onChange }: {
  model: GoModel
  limit: OpencodeGoModelLimit | null | undefined
  disabled: boolean
  t: Translate
  locale?: string
  onChange: (values: number[] | undefined) => void
}) {
  const [text, setText] = useState('')
  const range = model.reasoningBudget!
  const max = Math.min(range.max, MAX_THINKING_BUDGET_TOKENS, (limit?.maxTokens ?? model.maxTokens ?? range.max + 1024) - 1024)
  const values = limit?.thinkingBudgets ?? []
  const tokens = Number(text)
  const valid = text.trim() !== '' && Number.isSafeInteger(tokens) && tokens >= range.min && tokens <= max
  const quickChoices = QUICK_BUDGET_PRESETS.filter(item => item.tokens >= range.min && item.tokens <= max)
  const id = `opencode-go-thinking-budget-${encodeURIComponent(model.id)}`
  return <details className={css.budgetEditor}>
    <summary>{t('thinkingBudgets')}</summary>
    <p className={css.hint}>{t('thinkingBudgetsHint', { min: range.min.toLocaleString(locale), max: max.toLocaleString(locale) })}</p>
    {quickChoices.length > 0 ? <div className={css.budgetQuickRow} role="group" aria-label={t('thinkingBudgetQuickLabel')}>
      <span className={css.budgetQuickLabel}>{t('thinkingBudgetQuickLabel')}</span>
      {quickChoices.map(item => {
        const added = values.includes(item.tokens)
        return <button key={item.tokens} type="button" className={css.budgetQuickChip}
          aria-pressed={added}
          disabled={disabled || added || values.length >= 16}
          onClick={() => { onChange([...values, item.tokens].sort((a, b) => a - b)) }}>
          +{item.label}
        </button>
      })}
    </div> : null}
    <label className={css.visuallyHidden} htmlFor={id}>{t('thinkingBudgetAddLabel', { name: model.name ?? model.id })}</label>
    <div className={css.budgetInput}>
      <input id={id} className={css.input} type="number" step={1} min={range.min} max={max} inputMode="numeric"
        value={text} placeholder="4096" disabled={disabled} aria-invalid={text !== '' && !valid}
        onChange={event => { setText(event.target.value) }} />
      <Button variant="outline" size="sm" disabled={disabled || !valid || values.includes(tokens) || values.length >= 16}
        onClick={() => { onChange([...values, tokens].sort((a, b) => a - b)); setText('') }}>{t('thinkingBudgetAdd')}</Button>
    </div>
    {values.length > 0 ? <div className={css.budgetPresets}>
      {values.map(value => <button key={value} type="button" className={css.filter} disabled={disabled}
        aria-label={t('thinkingBudgetRemove', { value })}
        onClick={() => { const next = values.filter(tokens => tokens !== value); onChange(next.length > 0 ? next : undefined) }}>
        {value.toLocaleString(locale)} tokens ×
      </button>)}
    </div> : null}
  </details>
}

function ModelSourceStatus({ models, source, t, locale }: {
  models: OpencodeGoModels
  source: ModelSource
  t: Translate
  locale?: string
}) {
  const status = models.status === 'ready' || models.status === 'failed' ? models.sources?.[source] : undefined
  const busy = models.status === 'idle' || models.status === 'loading' || models.status === 'ready' && models.refreshing
  const failed = models.status === 'failed' || models.status === 'ready' && models.stale
  const label = busy ? t('modelsRefreshingShort') : failed ? t('modelsSourceFailed')
    : status?.updatedAt === undefined && status !== undefined ? t('modelsSourceNeverFetched') : t('modelsSourceCurrent')
  const updated = status?.updatedAt === undefined ? undefined : new Date(status.updatedAt)
  const fullTime = updated ? t('modelsSourceUpdated', { time: formatDateTime(updated, locale) }) : undefined
  const detail = `${t(source === 'go' ? 'modelsGoSource' : 'modelsFreeSource')}: ${label}${fullTime ? `. ${fullTime}` : ''}`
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

function ModelsBody({ models, t, source }: {
  models: OpencodeGoModels
  source: ModelSource
  t: Translate
}) {
  if (models.status === 'failed') {
    return (
      <>
        <p className={css.failedNote} role="alert">{t('modelsFailed')}</p>
        {models.message ? <p className={css.hint}>{models.message}</p> : null}
      </>
    )
  }
  if (models.status !== 'ready') return <p className={css.hint} role="status" aria-live="polite">{t('modelsLoading')}</p>
  const progress = models.refreshing ? <p className={css.hint} role="status">{t('modelsRefreshing')}</p> : null
  if (models.stale) return <>
    {progress}
    <p className={css.failedNote} role="alert">{t('modelsStale')}</p>
    {models.message ? <p className={css.hint}>{models.message}</p> : null}
  </>
  const warning = models.sources?.[source]?.warning
  return <>{progress}{warning ? <p className={css.failedNote} role="alert">{warning}</p> : null}
    {models.count === 0 ? <p className={css.hint}>{t('modelsEmpty')}</p> : null}</>
}

export function ModelsSettings({ state, t, locale, disabled, onEdit, setModelEnabled, loadModels, onEnableFree, surface = 'settings' }: {
  state: OpencodeGoSectionState
  t: Translate
  locale?: string
  disabled: boolean
  onEdit: (value: OpencodeGoModelLimits) => void
  setModelEnabled: (id: string | readonly string[], next: boolean) => void
  loadModels: () => void
  onEnableFree: () => void
  surface?: 'settings' | 'page'
}) {
  const [modelSource, setModelSource] = useState<ModelSource>('go')
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<ModelFilterMode>('all')
  const [sortMode, setSortMode] = useState<ModelSortMode>('default')
  const [batchUndo, setBatchUndo] = useState<BatchUndoState | null>(null)
  const [batchMenuOpen, setBatchMenuOpen] = useState(false)
  const batchPopover = useDisclosurePopover(batchMenuOpen, () => { setBatchMenuOpen(false) })
  const goModels = useMemo(() => modelsForSource(state.models, 'go'), [state.models])
  const freeModels = useMemo(() => modelsForSource(state.models, 'free'), [state.models])
  const models = modelSource === 'go' ? goModels : freeModels
  const freeEnabled = state.freeEnabled?.text === 'true'
  const prevFreeEnabled = useRef(freeEnabled)
  useEffect(() => {
    const turnedOn = !prevFreeEnabled.current && freeEnabled
    prevFreeEnabled.current = freeEnabled
    if (turnedOn && modelSource === 'free') loadModels()
  }, [freeEnabled, modelSource, loadModels])
  const switchSource = (next: ModelSource): void => {
    if (next === modelSource) return
    setModelSource(next)
    setQuery('')
    setFilter('all')
    setSortMode('default')
    setBatchUndo(null)
    setBatchMenuOpen(false)
  }
  const activeRef = state.accounts.activeRef
  const activeAccount = state.accounts.entries.find(entry => entry.apiKeyEnv === activeRef) ?? state.accounts.entries[0]
  const plan = accountPlanOf(activeAccount, resolveGoPlan(state.goPlan?.text))
  const showFreeDisabledGuide = modelSource === 'free'
    && !freeEnabled
    && models.status === 'ready'
    && models.count === 0
    && !models.stale
    && models.sources?.free?.updatedAt === undefined
    && !models.sources?.free?.error

  const modelEntries = models.status === 'ready' ? models.entries : undefined
  const schedules = useMemo(
    () => (modelEntries ?? []).map(entry => entry.pricingMultipliers),
    [modelEntries],
  )
  const now = useScheduledTransitionClock(schedules, true)
  const all = useMemo(() => sortModels(modelEntries ?? [], now), [modelEntries, now])
  const filteredEntries = useMemo(() => filterAndSortModels({
    all, query, filter, sortMode, now, draft: state.modelLimitDraft, modelVisibility: state.modelVisibility, plan,
  }), [all, query, filter, sortMode, now, state.modelLimitDraft, state.modelVisibility, plan])
  const toggleable = useMemo(() => filteredEntries.filter(entry => !entry.configurationMissing), [filteredEntries])
  const enableTargets = useMemo(() => toggleable.filter(entry => !isModelEnabled(entry, state.modelVisibility)), [toggleable, state.modelVisibility])
  const disableTargets = useMemo(() => toggleable.filter(entry => isModelEnabled(entry, state.modelVisibility)), [toggleable, state.modelVisibility])
  const ownKeys = Object.keys(state.modelLimitDraft).filter(key => key.startsWith(`${FREE_PROVIDER_ID}/`) === (modelSource === 'free'))
  const ownOverrideCount = ownKeys.filter(key => hasCapacityOverride(state.modelLimitDraft[key])).length
  const visibilityDisabled = disabled || state.pickerSaving
  const canEnableAll = !visibilityDisabled && enableTargets.length > 0
  const canDisableAll = !visibilityDisabled && disableTargets.length > 0
  const canResetAll = !disabled && ownOverrideCount > 0
  const viewState: ModelViewState = {
    all, entries: filteredEntries, now, query, filter, sortMode, batchUndo, setQuery, setFilter, setSortMode, setBatchUndo,
  }

  const modelNotices = showFreeDisabledGuide ? null : (
    <>
      <ModelsBody models={models} source={modelSource} t={t} />
      {state.pickerFailed ? <p className={css.failedNote} role="alert">{t('pickerFailed')}</p> : null}
    </>
  )
  return <section className={surface === 'page' ? css.cardModelsPage : css.cardModels}>
    <div id="opencode-go-models" className={css.cardBody}>
      <div className={css.modelToolbar}>
        <div className={css.modelTabs} role="tablist" aria-label={t('modelSourcesLabel')}>
          {(['go', 'free'] as const).map(source => {
            const catalog = source === 'go' ? goModels : freeModels
            const status = catalog.status === 'ready' || catalog.status === 'failed' ? catalog.sources?.[source] : undefined
            const label = t(source === 'go' ? 'modelsGoTab' : 'modelsFreeTab')
            return <button key={source} type="button" role="tab" aria-label={label}
              title={status?.error ?? status?.warning}
              id={`opencode-model-tab-${source}`} aria-selected={modelSource === source}
              tabIndex={modelSource === source ? 0 : -1}
              aria-controls="opencode-model-panel" className={css.modelTab}
              onKeyDown={event => {
                if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
                event.preventDefault()
                const next = event.key === 'Home' ? 'go' : event.key === 'End' ? 'free' : source === 'go' ? 'free' : 'go'
                switchSource(next)
                document.getElementById(`opencode-model-tab-${next}`)?.focus()
              }}
              onClick={() => { switchSource(source) }}>{label}
              {catalog.status === 'ready' ? <span className={css.modelTabCount} aria-hidden="true">{catalog.count}</span> : null}
              {status?.error || status?.warning ? <span className={css.modelTabWarning} aria-hidden="true" /> : null}
            </button>
          })}
        </div>
        <div className={css.modelTools}>
          <ModelSourceStatus models={models} source={modelSource} t={t} locale={locale} />
          <Button variant="outline" size="sm"
            disabled={state.models.status === 'loading' || state.models.status === 'ready' && state.models.refreshing}
            onClick={loadModels}>{t('modelsRefresh')}</Button>
          {!showFreeDisabledGuide ? <div ref={batchPopover.wrapRef} className={css.popoverWrap}>
            <button ref={batchPopover.triggerRef} type="button" className={css.modelBatchTrigger}
              aria-expanded={batchMenuOpen} aria-controls="opencode-go-model-batch-menu"
              aria-label={t('modelsBatchMenuLabel')}
              onClick={() => { setBatchMenuOpen(open => !open) }}>
              <span>{t('modelsBatchMenu')}</span>
              <ChevronDown className={batchMenuOpen ? css.popoverChevronOpen : css.popoverChevron} />
            </button>
            {batchMenuOpen ? <div id="opencode-go-model-batch-menu" className={css.modelPopover} role="group" aria-label={t('modelsBatchMenuLabel')}>
              <button type="button" className={css.popoverItem} aria-label={t('modelsEnableAll')} disabled={!canEnableAll}
                onClick={() => {
                  const changed = enableTargets.map(modelSettingsKey)
                  setModelEnabled(toggleable.map(modelSettingsKey), true)
                  if (changed.length > 0) setBatchUndo({ keys: changed, restoreTo: false, action: 'enable', count: changed.length })
                  setBatchMenuOpen(false)
                }}>
                <span>{t('modelsEnableAll')}</span>
                <span className={css.popoverCount} aria-hidden="true">{enableTargets.length}</span>
              </button>
              <button type="button" className={css.popoverItem} aria-label={t('modelsDisableAll')} disabled={!canDisableAll}
                onClick={() => {
                  const changed = disableTargets.map(modelSettingsKey)
                  setModelEnabled(toggleable.map(modelSettingsKey), false)
                  if (changed.length > 0) setBatchUndo({ keys: changed, restoreTo: true, action: 'disable', count: changed.length })
                  setBatchMenuOpen(false)
                }}>
                <span>{t('modelsDisableAll')}</span>
                <span className={css.popoverCount} aria-hidden="true">{disableTargets.length}</span>
              </button>
              <hr className={css.popoverDivider} />
              <button type="button" className={`${css.popoverItem} ${css.popoverItemDanger}`}
                aria-label={t('limitsResetAll')} disabled={!canResetAll}
                onClick={() => {
                  onEdit({ ...state.modelLimitDraft, ...Object.fromEntries(ownKeys.map(id => [id, null])) })
                  setBatchMenuOpen(false)
                }}>
                <span>{t('limitsResetAll')}</span>
                <span className={css.popoverCount} aria-hidden="true">{ownOverrideCount}</span>
              </button>
            </div> : null}
          </div> : null}
        </div>
      </div>
      <div role="tabpanel" id="opencode-model-panel" className={css.modelPanel} aria-labelledby={`opencode-model-tab-${modelSource}`}>
        {state.writeFailed === 'modelLimits'
          ? <p className={css.failedNote} role="alert">{t('immediateWriteFailed')}</p> : null}
        {modelNotices}
        {showFreeDisabledGuide ? <div className={css.freeGuideCard} data-free-disabled-guide="">
          <h3 className={css.freeGuideTitle}>{t('modelsFreeDisabledTitle')}</h3>
          <p className={css.freeGuideBody}>{t('modelsFreeDisabledBody')}</p>
          <div className={css.freeGuideActions}>
            <Button variant="primary" size="sm" disabled={disabled || state.saving}
              onClick={onEnableFree}>{t('modelsFreeEnableAction')}</Button>
          </div>
        </div> : (
          <ModelEditor key={modelSource} source={modelSource} draft={state.modelLimitDraft} t={t} locale={locale} disabled={disabled}
            modelVisibility={state.modelVisibility} visibilitySaving={state.pickerSaving}
            plan={plan} view={viewState}
            onModelEnabled={setModelEnabled}
            onEdit={onEdit} />
        )}
      </div>
    </div>
  </section>
}
