import { isModelEnabled, modelSettingsKey, type GoModel, type GoModelCatalog, type GoPlan, type OpencodeGoConfig } from '../../shared/contracts.ts'
import { estimateModelQuota, formatQuotaMultiplier } from '../../shared/quota-estimate.ts'
import { COPY, type ListRow, type Locale, type SelectOption } from './shared.ts'

export interface ModelState { modelPage: number; modelQuery: string }
export interface ModelCache {
  catalog?: GoModelCatalog
  at: number
  error?: boolean
  loading?: boolean
}

const MODEL_ROWS = 50
const MODEL_PAGE_SIZE = 8
function modelName(model: GoModel): string {
  return model.name?.trim() || model.id
}

function filteredModels(
  catalog: GoModelCatalog | undefined,
  query: string,
): GoModel[] {
  const all = (catalog?.models ?? []).filter(model => !model.configurationMissing)
  const needle = query.trim().toLowerCase()
  return needle
    ? all.filter(model => model.id.toLowerCase().includes(needle) || modelName(model).toLowerCase().includes(needle))
    : all
}

export const modelPage = (state: ModelState, modelCache: ModelCache, offset = 0) => {
  const filtered = filteredModels(modelCache.catalog, state.modelQuery)
  const pageCount = Math.max(1, Math.ceil(filtered.length / MODEL_PAGE_SIZE))
  const page = Math.min(Math.max(0, state.modelPage + offset), pageCount - 1)
  const pageModels = filtered.slice(page * MODEL_PAGE_SIZE, (page + 1) * MODEL_PAGE_SIZE)
  return { filtered, pageCount, page, pageModels }
}

export const modelData = (
  state: ModelState, locale: Locale, cfg: OpencodeGoConfig, plan: GoPlan, modelCache: ModelCache, nowMs: number,
) => {
  const t = COPY[locale]
  const { filtered, page, pageCount, pageModels } = modelPage(state, modelCache)
  state.modelPage = page
  const modelOptions: SelectOption[] = pageModels.map(model => {
    const enabled = isModelEnabled(model, cfg.modelVisibility)
    const estimate = estimateModelQuota({ model, plan, nowMs })
    const multiplier = estimate?.kind === 'free' ? t.modelFree
      : estimate?.kind === 'go' ? formatQuotaMultiplier(estimate.quotaMultiplier) : ''
    return {
      label: (enabled ? '✓ ' : '○ ') + modelName(model),
      value: (enabled ? 'off:' : 'on:') + modelSettingsKey(model),
      description: [
        model.id,
        'Go',
        model.deprecated ? t.modelDeprecated : '',
        multiplier,
      ].filter(Boolean).join(' · '),
    }
  })
  const legacyModels: ListRow[] = filtered.slice(0, MODEL_ROWS).map(model => ({
    title: modelName(model),
    subtitle: [model.name?.trim() ? model.id : '', 'Go'].filter(Boolean).join(' · ') || undefined,
    trailing: isModelEnabled(model, cfg.modelVisibility) ? (locale === 'zh' ? '开' : 'On') : (locale === 'zh' ? '关' : 'Off'),
  }))
  const modelsNote = !modelCache.catalog
    ? (modelCache.error ? t.unavailable : t.loading)
    : filtered.length === 0
      ? t.noModels
      : t.modelCount(filtered.length)
  return {
    modelOptions,
    modelPageLabel: filtered.length === 0 ? '—' : t.pageLabel(page + 1, pageCount),
    modelQuery: state.modelQuery,
    models: legacyModels,
    modelsNote,
  }
}
