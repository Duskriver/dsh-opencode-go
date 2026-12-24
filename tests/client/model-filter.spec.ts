import { describe, expect, it } from 'vitest'
import type { GoCompactionPolicySnapshot, GoModel } from '../../src/shared/contracts.ts'
import {
  emptyModelFilters,
  filterAndSortModels,
  hasModelBudgetOverride,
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

describe('model budget override detection', () => {
  const snapshot: GoCompactionPolicySnapshot = {
    available: true, thresholdRatio: 0.8, headroomTokens: 65_536, retainRatio: 0.16,
    models: {
      'ratio-only': { thresholdRatio: 0.6, headroomTokens: 65_536 },
      'headroom-only': { headroomTokens: 32_000, headroomOverridden: true },
      'inherited-entry': { headroomTokens: 65_536 },
    },
  }

  it('counts an explicit context window, threshold ratio, or headroom override as customized', () => {
    expect(hasModelBudgetOverride('context-only', { 'context-only': 200_000 }, snapshot)).toBe(true)
    expect(hasModelBudgetOverride('ratio-only', {}, snapshot)).toBe(true)
    expect(hasModelBudgetOverride('headroom-only', {}, snapshot)).toBe(true)
    expect(hasModelBudgetOverride('ratio-only', {}, undefined)).toBe(false)
    expect(hasModelBudgetOverride('context-only', { 'context-only': 200_000 }, undefined)).toBe(true)
  })

  it('ignores global ratios, non-overridden policy rows, and prototype keys', () => {
    expect(hasModelBudgetOverride('inherited-entry', {}, snapshot)).toBe(false)
    expect(hasModelBudgetOverride('global-only', {}, { ...snapshot, thresholdRatio: 0.55 })).toBe(false)
    expect(hasModelBudgetOverride('toString', {}, snapshot)).toBe(false)
    expect(hasModelBudgetOverride('ratio-only', {}, {
      ...snapshot, available: false, reason: 'compaction-unavailable',
    })).toBe(false)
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

  it('sorts by Go plan multiplier with free first and missing allowance last', () => {
    const price = { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 }
    const all = [
      { id: 'unknown', price },
      { id: 'pro', price, goMonthlyUsage: 15 },
      { id: 'free', price: { ...price, input: 0, output: 0 } },
      { id: 'flash', price: { ...price, input: 50 }, goMonthlyUsage: 100 },
    ]
    expect(ids(filterAndSortModels({ ...input({ all }), sortMode: 'multiplier' })))
      .toEqual(['free', 'flash', 'pro', 'unknown'])
  })

  it('keeps sorting independent from combined filters', () => {
    const entries = filterAndSortModels({
      ...input({ filters: filters('all', ['customized']) }), sortMode: 'context',
    })
    expect(ids(entries)).toEqual(['new-custom', 'ratio-only'])
  })
})
