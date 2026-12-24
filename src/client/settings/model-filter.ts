import { isNewModel, modelDefaultEffortOf, ownEntry, type GoModel } from '../../shared/contracts.ts'
import { modelPriceMultiplier } from '../../shared/pricing.ts'

export const MODEL_ATTRIBUTE_FILTERS = ['new', 'deprecated', 'customized'] as const
export type ModelAttributeFilter = typeof MODEL_ATTRIBUTE_FILTERS[number]
export type ModelVisibilityFilter = 'all' | 'enabled' | 'disabled'
export type ModelSortMode = 'default' | 'multiplier' | 'context' | 'release'

export interface ModelFilterState {
  visibility: ModelVisibilityFilter
  attributes: ReadonlySet<ModelAttributeFilter>
}

export function emptyModelFilters(): ModelFilterState {
  return { visibility: 'all', attributes: new Set() }
}

export function hasModelBudgetOverride(modelId: string, contextWindows: Readonly<Record<string, number>>): boolean {
  return ownEntry(contextWindows, modelId) !== undefined
}

export function isModelCustomized(
  model: Pick<GoModel, 'id' | 'efforts'>,
  contextWindows: Readonly<Record<string, number>>,
  modelDefaultEffort?: Readonly<Record<string, string>>,
): boolean {
  return hasModelBudgetOverride(model.id, contextWindows)
    || modelDefaultEffortOf(model, { modelDefaultEffort }) !== undefined
}

export interface ModelFilterInput {
  all: readonly GoModel[]
  query: string
  filters: ModelFilterState
  now: number
  enabledModels: ReadonlySet<GoModel>
  customizedModelIds: ReadonlySet<string>
}

export interface ModelFilterCounts {
  visibility: Readonly<Record<ModelVisibilityFilter, number>>
  attributes: Readonly<Record<ModelAttributeFilter, number>>
}

function matchesQuery(model: GoModel, normalizedQuery: string): boolean {
  return `${model.name ?? ''} ${model.id}`.toLocaleLowerCase().includes(normalizedQuery)
}

function matchesVisibility(model: GoModel, visibility: ModelVisibilityFilter, enabledModels: ReadonlySet<GoModel>): boolean {
  return visibility === 'all'
    || visibility === 'enabled' && enabledModels.has(model)
    || visibility === 'disabled' && !enabledModels.has(model)
}

function matchesAttribute(model: GoModel, attribute: ModelAttributeFilter, now: number,
  customizedModelIds: ReadonlySet<string>): boolean {
  return attribute === 'new' ? isNewModel(model, now)
    : attribute === 'deprecated' ? model.deprecated === true
      : customizedModelIds.has(model.id)
}

export function filterModels(input: ModelFilterInput): GoModel[] {
  const normalizedQuery = input.query.trim().toLocaleLowerCase()
  return input.all.filter(model => matchesQuery(model, normalizedQuery)
    && matchesVisibility(model, input.filters.visibility, input.enabledModels)
    && MODEL_ATTRIBUTE_FILTERS.every(attribute => !input.filters.attributes.has(attribute)
      || matchesAttribute(model, attribute, input.now, input.customizedModelIds)))
}

export function filterAndSortModels(input: ModelFilterInput & { sortMode: ModelSortMode }): GoModel[] {
  const filtered = filterModels(input)
  if (input.sortMode === 'default') return filtered
  if (input.sortMode === 'context') {
    return filtered.sort((a, b) => (b.contextWindow ?? 0) - (a.contextWindow ?? 0))
  }
  if (input.sortMode === 'release') {
    return filtered.sort((a, b) => (b.releaseDate ?? '').localeCompare(a.releaseDate ?? ''))
  }
  const rateOf = (entry: GoModel): number => {
    const price = modelPriceMultiplier(entry, input.now)
    if (!price) return Number.POSITIVE_INFINITY
    return price.kind === 'free' ? 0 : price.multiplier
  }
  return filtered.sort((a, b) => rateOf(a) - rateOf(b))
}

export function modelFilterCounts(input: ModelFilterInput): ModelFilterCounts {
  const normalizedQuery = input.query.trim().toLocaleLowerCase()
  const count = (visibility: ModelVisibilityFilter, attributes: ReadonlySet<ModelAttributeFilter>): number =>
    input.all.filter(model => matchesQuery(model, normalizedQuery)
      && matchesVisibility(model, visibility, input.enabledModels)
      && MODEL_ATTRIBUTE_FILTERS.every(attribute => !attributes.has(attribute)
        || matchesAttribute(model, attribute, input.now, input.customizedModelIds))).length
  const withAttribute = (attribute: ModelAttributeFilter): ReadonlySet<ModelAttributeFilter> => {
    const attributes = new Set(input.filters.attributes)
    attributes.add(attribute)
    return attributes
  }
  return {
    visibility: {
      all: count('all', input.filters.attributes),
      enabled: count('enabled', input.filters.attributes),
      disabled: count('disabled', input.filters.attributes),
    },
    attributes: {
      new: count(input.filters.visibility, withAttribute('new')),
      deprecated: count(input.filters.visibility, withAttribute('deprecated')),
      customized: count(input.filters.visibility, withAttribute('customized')),
    },
  }
}
