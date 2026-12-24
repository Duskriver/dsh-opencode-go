import { describe, expect, it } from 'vitest'
import type { GoModel } from '../../src/shared/contracts.ts'
import {
  emptyModelFilters,
  filterAndSortModels,
  hasModelBudgetOverride,
  isModelCustomized,
  modelFilterCounts,
  type ModelAttributeFilter,
  type ModelFilterInput,
  type ModelFilterState,
} from '../../src/client/settings/model-filter.ts'

const now = Date.UTC(2026, 11, 22)

const models: readonly GoModel[] = [
  { id: 'new-custom', name: 'New Custom', releaseDate: '2026-12-20', contextWindow: 200_000 },
  { id: 'ratio-only', name: 'Ratio Only', contextWindow: 128_000 },
  { id: 'deprecated', name: 'Deprecated Model', deprecated: true },
  { id: 'plain', name: 'Plain Model', contextWindow: 64_000 },
  { id: 'alpha', name: 'Alpha' },
]

function filters(visibility: ModelFilterState['visibility'], attributes: readonly ModelAttributeFilter[] = []): ModelFilterState {
  return { visibility, attributes: new Set(attributes) }
}

function input(overrides: Partial<ModelFilterInput> = {}): ModelFilterInput {
  const enabledModels = new Set(models.filter(model => ['new-custom', 'deprecated', 'alpha'].includes(model.id)))
  return {
    all: models, query: '', filters: emptyModelFilters(), now, enabledModels,
    customizedModelIds: new Set(['new-custom', 'ratio-only']),
    ...overrides,
  }
}

const ids = (entries: readonly GoModel[]): string[] => entries.map(model => model.id)

describe('model customization detection', () => {
  it('detects context window and valid default effort overrides while ignoring invalid values and prototype keys', () => {
    expect(hasModelBudgetOverride('context-only', { 'context-only': 200_000 })).toBe(true)
    expect(hasModelBudgetOverride('plain', { 'context-only': 200_000 })).toBe(false)
    expect(hasModelBudgetOverride('toString', {})).toBe(false)

    const effortModel: GoModel = { id: 'effort-only', name: 'Effort Only', efforts: ['low', 'high'] }
    expect(isModelCustomized(effortModel, {}, { 'effort-only': 'high' })).toBe(true)
    expect(isModelCustomized(effortModel, {}, { 'effort-only': 'unsupported' })).toBe(false)
    expect(isModelCustomized({ id: 'no-efforts', name: 'No Efforts' }, {}, { 'no-efforts': 'high' })).toBe(false)
    expect(isModelCustomized({ id: 'context-only', name: 'Context Only' }, { 'context-only': 200_000 }, {})).toBe(true)
    expect(isModelCustomized({ id: 'toString', name: 'Proto', efforts: ['high'] }, {}, {})).toBe(false)
  })
})

describe('combinable model filters', () => {
  it('intersects visibility, attribute checks and search', () => {
    const sortMode = 'default'
    expect(ids(filterAndSortModels({ ...input({ filters: filters('enabled', ['customized']) }), sortMode })))
      .toEqual(['new-custom'])
    expect(ids(filterAndSortModels({ ...input({ filters: filters('all', ['new', 'customized']) }), sortMode })))
      .toEqual(['new-custom'])
    expect(ids(filterAndSortModels({ ...input({ query: 'alpha', filters: filters('enabled', ['customized']) }), sortMode })))
      .toEqual([])
    expect(ids(filterAndSortModels({ ...input({ filters: filters('disabled', ['customized']) }), sortMode })))
      .toEqual(['ratio-only'])
  })

  it('computes each count under the other active conditions and the option itself', () => {
    expect(modelFilterCounts(input())).toEqual({
      visibility: { all: 5, enabled: 3, disabled: 2 },
      attributes: { new: 1, deprecated: 1, customized: 2 },
    })
    expect(modelFilterCounts(input({ filters: filters('enabled') }))).toEqual({
      visibility: { all: 5, enabled: 3, disabled: 2 },
      attributes: { new: 1, deprecated: 1, customized: 1 },
    })
    expect(modelFilterCounts(input({ filters: filters('all', ['customized']) }))).toEqual({
      visibility: { all: 2, enabled: 1, disabled: 1 },
      attributes: { new: 1, deprecated: 0, customized: 2 },
    })
    expect(modelFilterCounts(input({ filters: filters('enabled', ['new', 'customized']) }))).toEqual({
      visibility: { all: 1, enabled: 1, disabled: 0 },
      attributes: { new: 1, deprecated: 0, customized: 1 },
    })
    expect(modelFilterCounts(input({ query: 'ratio' }))).toEqual({
      visibility: { all: 1, enabled: 0, disabled: 1 },
      attributes: { new: 0, deprecated: 0, customized: 1 },
    })
  })

  it('keeps sorting independent from combined filters', () => {
    const entries = filterAndSortModels({
      ...input({ filters: filters('all', ['customized']) }), sortMode: 'context',
    })
    expect(ids(entries)).toEqual(['new-custom', 'ratio-only'])
  })
})
