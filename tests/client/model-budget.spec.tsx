import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ModelBudget, ModelBudgetSummary, contextTokensToKInput, parseContextKInput, parseRatioInput,
} from '../../src/client/settings/ModelBudget.tsx'
import type { ModelCompactionState } from '../../src/client/settings/controller.ts'
import { en, type Translate } from '../../src/client/i18n/index.ts'
import { compactionPolicy, createConfigForm, defaultClientSettings, sectionController, translator, unavailableCompactionPolicy } from '../support/client.ts'
import type { GoCompactionPolicySnapshot, GoManagedCompactionEntry, GoModel } from '../../src/shared/contracts.ts'

const model: GoModel = { id: 'model-a', name: 'Model A', contextWindow: 1_000_000, maxTokens: 384_000 }
const t: Translate = translator('en')
const locale = 'en-US'

afterEach(cleanup)

function props(overrides: {
  model?: GoModel
  contextWindow?: number
  managed?: GoManagedCompactionEntry
  compaction?: ModelCompactionState
  onSetContextWindow?: (value: number | null | undefined, managed?: GoManagedCompactionEntry | null) => Promise<boolean>
  onSetCompactionRatio?: (
    ratio: number | null | undefined, headroomTokens?: number | null, managedMaxTokens?: number,
    options?: { restoreHeadroom?: boolean; expectedHeadroomTokens?: number | null },
  ) => Promise<boolean>
  onRefreshCompaction?: () => void
  locale?: string
} = {}) {
  const compaction = overrides.compaction ?? { loading: false, failed: false, saving: false, snapshot: compactionPolicy() }
  return {
    model: overrides.model ?? model,
    t,
    locale: overrides.locale ?? locale,
    contextWindow: overrides.contextWindow,
    managed: overrides.managed,
    compaction,
    disabled: false,
    busy: false,
    onSetContextWindow: overrides.onSetContextWindow ?? vi.fn(async () => true),
    onSetCompactionRatio: overrides.onSetCompactionRatio ?? vi.fn(async () => true),
    onRefreshCompaction: overrides.onRefreshCompaction ?? vi.fn(),
  }
}

describe('K-unit and ratio input helpers', () => {
  it('parses K/M shorthand, catches accidental raw token entries, and rejects ambiguous comma decimals', () => {
    expect(parseContextKInput('')).toEqual({ kind: 'empty' })
    expect(parseContextKInput('200')).toEqual({ kind: 'valid', tokens: 200_000 })
    expect(parseContextKInput('200K')).toEqual({ kind: 'valid', tokens: 200_000 })
    expect(parseContextKInput('500k')).toEqual({ kind: 'valid', tokens: 500_000 })
    expect(parseContextKInput('0.5M')).toEqual({ kind: 'valid', tokens: 500_000 })
    expect(parseContextKInput('1,000')).toEqual({ kind: 'valid', tokens: 1_000_000 })
    expect(parseContextKInput('131.072')).toEqual({ kind: 'valid', tokens: 131_072 })
    // Explicit K/M allows large values; unitless >= 8,192 triggers helpful raw-token hint instead of 1000x blowup.
    expect(parseContextKInput('200000')).toEqual({ kind: 'unit-hint', rawTokens: 200_000, suggestedK: '200' })
    expect(parseContextKInput('10000K')).toEqual({ kind: 'valid', tokens: 10_000_000 })
    expect(parseContextKInput('262,1')).toEqual({ kind: 'invalid' })
    expect(parseContextKInput('0')).toEqual({ kind: 'invalid' })
    expect(parseContextKInput('-10')).toEqual({ kind: 'invalid' })
    expect(parseContextKInput('abc')).toEqual({ kind: 'invalid' })
    expect(contextTokensToKInput(undefined)).toBe('')
    expect(contextTokensToKInput(200_000)).toBe('200')
    expect(contextTokensToKInput(131_072)).toBe('131.072')

    expect(parseRatioInput('')).toEqual({ kind: 'empty' })
    expect(parseRatioInput('60')).toEqual({ kind: 'valid', ratio: 0.6, percent: 60 })
    expect(parseRatioInput('60%')).toEqual({ kind: 'valid', ratio: 0.6, percent: 60 })
    expect(parseRatioInput('0')).toEqual({ kind: 'invalid' })
    expect(parseRatioInput('101')).toEqual({ kind: 'invalid' })
    expect(parseRatioInput('1e2')).toEqual({ kind: 'invalid' })
  })
})

describe('ModelBudget', () => {
  it('uses locale-safe K placeholders, accepts 200K, and saves context before ratio when headroom is unchanged', async () => {
    const setContext = vi.fn(async () => true)
    const setRatio = vi.fn(async () => true)
    render(<ModelBudget {...props({ onSetContextWindow: setContext, onSetCompactionRatio: setRatio })} />)
    const context = screen.getByLabelText(en.modelBudgetContextLabel)
    const ratio = screen.getByLabelText(en.modelBudgetRatioLabel)
    expect(context).toHaveProperty('value', '')
    expect(context.getAttribute('placeholder')).toBe('Default 1000')
    expect(ratio).toHaveProperty('value', '')
    expect(ratio.getAttribute('placeholder')).toBe('Default 80')
    expect(screen.getByText('800K')).toBeTruthy()
    expect(screen.getByText('(800,000 tokens · 80%)')).toBeTruthy()

    fireEvent.change(context, { target: { value: '200K' } })
    fireEvent.change(ratio, { target: { value: '60' } })
    expect(screen.getByText('120K')).toBeTruthy()
    expect(screen.getByText('(120,000 tokens · 60%)')).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.modelBudgetSave })) })
    expect(setContext).toHaveBeenCalledWith(200_000)
    expect(setRatio).toHaveBeenCalledWith(0.6)
    expect(setContext.mock.invocationCallOrder[0]).toBeLessThan(setRatio.mock.invocationCallOrder[0]!)
  })

  it('uses floored upper bounds and ungrouped placeholders so de-DE/1,048,576 copy-back always passes validation', () => {
    const binModel: GoModel = { id: 'kimi', name: 'Kimi', contextWindow: 1_048_576, maxTokens: 128_000 }
    render(<ModelBudget {...props({ model: binModel, locale: 'de-DE' })} />)
    const context = screen.getByLabelText(en.modelBudgetContextLabel)
    expect(context.getAttribute('placeholder')).toBe('Default 1048.5')
    fireEvent.change(context, { target: { value: '1048.5' } })
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en.modelBudgetSave }).disabled).toBe(false)
  })

  it('writes compaction headroom BEFORE tightening context, records ownership, and rolls back if context write fails', async () => {
    const setContext = vi.fn(async () => true)
    const setRatio = vi.fn(async () => true)
    const smallModel: GoModel = { id: 'small', name: 'Small', contextWindow: 262_144, maxTokens: 65_536 }
    render(<ModelBudget {...props({ model: smallModel, onSetContextWindow: setContext, onSetCompactionRatio: setRatio })} />)
    const ctxGroup = screen.getByRole('group', { name: en.modelBudgetContextPresetsAria })
    expect(within(ctxGroup).getByRole('button', { name: '256K' })).toBeTruthy()
    expect(within(ctxGroup).queryByRole('button', { name: '512K' })).toBeNull()

    fireEvent.click(within(ctxGroup).getByRole('button', { name: '200K' }))
    fireEvent.click(within(screen.getByRole('group', { name: en.modelBudgetRatioPresetsAria })).getByRole('button', { name: '80%' }))
    expect(screen.getByText(/Save syncs headroom → 40K/)).toBeTruthy()

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.modelBudgetSave })) })
    expect(setRatio).toHaveBeenCalledWith(0.8, 40_000, undefined, { expectedHeadroomTokens: null })
    expect(setContext).toHaveBeenCalledWith(200_000, { headroomTokens: 40_000, maxTokens: 65_536 })
    // Compaction headroom lowered BEFORE context tightened so intermediate state never bricks DSH.
    expect(setRatio.mock.invocationCallOrder[0]).toBeLessThan(setContext.mock.invocationCallOrder[0]!)

    // If tightening headroom fails, context is NEVER written (preventing W <= headroom corruption).
    cleanup()
    const setContext2 = vi.fn(async () => true)
    const failRatio = vi.fn(async () => false)
    render(<ModelBudget {...props({ onSetContextWindow: setContext2, onSetCompactionRatio: failRatio })} />)
    fireEvent.change(screen.getByLabelText(en.modelBudgetContextLabel), { target: { value: '64' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.modelBudgetSave })) })
    expect(failRatio).toHaveBeenCalledWith(undefined, 12_800, undefined, { expectedHeadroomTokens: null })
    expect(setContext2).not.toHaveBeenCalled()
    expect(screen.getByText(en.modelBudgetSaveFailed)).toBeTruthy()

    // If context fails after compaction succeeded, compaction is rolled back cleanly.
    cleanup()
    const failContext = vi.fn(async () => false)
    const rollbackRatio = vi.fn(async () => true)
    render(<ModelBudget {...props({ onSetContextWindow: failContext, onSetCompactionRatio: rollbackRatio })} />)
    fireEvent.change(screen.getByLabelText(en.modelBudgetContextLabel), { target: { value: '64' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.modelBudgetSave })) })
    expect(rollbackRatio).toHaveBeenNthCalledWith(1, undefined, 12_800, undefined, { expectedHeadroomTokens: null })
    expect(rollbackRatio).toHaveBeenNthCalledWith(2, undefined, null, 65_536, { expectedHeadroomTokens: 12_800 })
  })

  it('prevents stale async save callbacks from polluting a newly selected model and preserves dirty drafts on background refresh', async () => {
    const deferred = Promise.withResolvers<boolean>()
    const setContext = vi.fn(() => deferred.promise)
    const otherModel: GoModel = { id: 'model-b', name: 'Model B', contextWindow: 500_000, maxTokens: 65_536 }
    const { rerender } = render(<ModelBudget key={model.id} {...props({ onSetContextWindow: setContext })} />)
    fireEvent.change(screen.getByLabelText(en.modelBudgetContextLabel), { target: { value: '200' } })
    fireEvent.change(screen.getByLabelText(en.modelBudgetRatioLabel), { target: { value: '60' } })
    fireEvent.click(screen.getByRole('button', { name: en.modelBudgetSave }))

    // Switch to Model B while Model A's save is still pending.
    rerender(<ModelBudget key={otherModel.id} {...props({ model: otherModel, onSetContextWindow: setContext })} />)
    await act(async () => { deferred.resolve(true); await Promise.resolve() })
    expect(screen.getByLabelText(en.modelBudgetContextLabel)).toHaveProperty('value', '')
    expect(screen.queryByText(en.modelBudgetSaved)).toBeNull()

    // Background prop refresh must not wipe an active dirty draft on the same model.
    fireEvent.change(screen.getByLabelText(en.modelBudgetContextLabel), { target: { value: '128' } })
    rerender(<ModelBudget key={otherModel.id} {...props({ model: otherModel, contextWindow: 256_000, onSetContextWindow: setContext })} />)
    expect(screen.getByLabelText(en.modelBudgetContextLabel)).toHaveProperty('value', '128')
  })

  it('reports capped/blocked saved states honestly, enforces retainTokens on sync, and shows blocked warning on overview summary', async () => {
    const setRatio = vi.fn(async () => true)
    const setContext = vi.fn(async () => true)
    const { rerender } = render(<ModelBudget {...props({
      contextWindow: 200_000, onSetContextWindow: setContext, onSetCompactionRatio: setRatio,
    })} />)
    expect(screen.getByText(t('modelBudgetTriggerCapped', {
      value: '134.5K', percent: 67, target: '160K',
    }))).toBeTruthy()
    const save = screen.getByRole<HTMLButtonElement>('button', { name: en.modelBudgetSave })
    expect(save.disabled).toBe(false)
    await act(async () => { fireEvent.click(save) })
    expect(setRatio).toHaveBeenCalledWith(undefined, 40_000, undefined, { expectedHeadroomTokens: null })
    expect(setContext).toHaveBeenCalledWith(undefined, { headroomTokens: 40_000, maxTokens: 65_536 })

    // Saved blocked state hides the segmented bar and shows blocked warning.
    rerender(<ModelBudget {...props({ contextWindow: 64_000, onSetCompactionRatio: setRatio })} />)
    expect(screen.getByText(t('modelBudgetTriggerBlocked', {
      headroom: '65.5K', target: '51.2K',
    }))).toBeTruthy()

    // savedHeadroomNeedsSync MUST NOT bypass retainTokens validation!
    rerender(<ModelBudget {...props({
      contextWindow: 128_000,
      compaction: { loading: false, failed: false, saving: false, snapshot: compactionPolicy({ retainTokens: 120_000 }) },
      onSetCompactionRatio: setRatio,
    })} />)
    expect(screen.getByText(t('modelBudgetTriggerBelowRetain', { trigger: '102.4K', retain: '120K' }))).toBeTruthy()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en.modelBudgetSave }).disabled).toBe(true)

    cleanup()
    render(<ModelBudgetSummary model={model} contextWindow={64_000} compaction={props().compaction}
      overridden={true} dirty={false} onEdit={() => {}} t={t} locale={locale} />)
    expect(screen.getByText(en.modelBudgetSummaryBlocked)).toBeTruthy()
  })

  it('summarizes the effective context, ratio and trigger point in K units and opens the editor', () => {
    const onEdit = vi.fn()
    render(<ModelBudgetSummary model={model} compaction={props().compaction} overridden={false} dirty={false}
      onEdit={onEdit} t={t} locale={locale} />)
    expect(screen.getByRole('region', { name: en.modelCurrentBudget })).toBeTruthy()
    expect(screen.getByText('1,000K')).toBeTruthy()
    expect(screen.getByText('80%')).toBeTruthy()
    expect(screen.getByText('800K')).toBeTruthy()
    expect(screen.getByText(en.modelBudgetSummaryDefault)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.modelBudgetAdjust }))
    expect(onEdit).toHaveBeenCalledOnce()
  })

  it('explains when the summary cannot read the compaction policy', () => {
    render(<ModelBudgetSummary model={model} compaction={{ loading: false, failed: false, saving: false, snapshot: unavailableCompactionPolicy() }}
      overridden={false} dirty={false} onEdit={() => {}} t={t} locale={locale} />)
    expect(screen.getByText(en.modelBudgetSummaryUnavailable)).toBeTruthy()
    expect(screen.getAllByText('—')).toHaveLength(2)
    expect(screen.getByText('1,000K')).toBeTruthy()
  })

  it('validates raw-token unit mistake, context bounds, ratio bounds, retainRatio, and retainTokens', () => {
    const { rerender } = render(<ModelBudget {...props()} />)
    const context = screen.getByLabelText(en.modelBudgetContextLabel)
    const ratio = screen.getByLabelText(en.modelBudgetRatioLabel)
    const save = () => screen.getByRole<HTMLButtonElement>('button', { name: en.modelBudgetSave })
    fireEvent.change(context, { target: { value: '200000' } })
    expect(screen.getByText(t('modelBudgetContextUnitHint', { suggested: '200', tokens: '200,000' }))).toBeTruthy()
    expect(save().disabled).toBe(true)
    fireEvent.change(context, { target: { value: '2000' } })
    expect(screen.getByText(t('modelBudgetContextAboveCatalog', { value: '1,000K' }))).toBeTruthy()
    expect(save().disabled).toBe(true)
    fireEvent.change(context, { target: { value: '4' } })
    expect(screen.getByText(t('modelBudgetContextBelowMin', { value: '8.2K', tokens: '8,192' }))).toBeTruthy()
    expect(save().disabled).toBe(true)
    fireEvent.change(context, { target: { value: '200' } })
    fireEvent.change(ratio, { target: { value: '0' } })
    expect(screen.getByText(en.modelBudgetRatioInvalid)).toBeTruthy()
    expect(save().disabled).toBe(true)
    fireEvent.change(ratio, { target: { value: '16' } })
    expect(screen.getByText(t('modelBudgetRatioBelowRetain', { value: '16' }))).toBeTruthy()
    expect(save().disabled).toBe(true)
    fireEvent.change(ratio, { target: { value: '60' } })
    expect(save().disabled).toBe(false)

    // Absolute retainTokens must remain below the trigger point.
    rerender(<ModelBudget {...props({
      compaction: {
        loading: false, failed: false, saving: false,
        snapshot: compactionPolicy({ retainTokens: 150_000 }),
      },
    })} />)
    expect(screen.getByText(t('modelBudgetTriggerBelowRetain', {
      trigger: '120K', retain: '150K',
    }))).toBeTruthy()
    expect(save().disabled).toBe(true)
  })

  it('resets plugin-managed overrides with managedMaxTokens and reports accurate reset messages', async () => {
    const setContext = vi.fn(async () => true)
    const setRatio = vi.fn(async () => true)
    const snapshot: GoCompactionPolicySnapshot = compactionPolicy({
      models: { [model.id]: { thresholdRatio: 0.8, headroomTokens: 40_000, headroomOverridden: true, maxTokens: 65_536 } },
    })
    const managed: GoManagedCompactionEntry = { headroomTokens: 40_000, maxTokens: 65_536 }
    const { rerender } = render(<ModelBudget {...props({
      contextWindow: 200_000, managed,
      compaction: { loading: false, failed: false, saving: false, snapshot },
      onSetContextWindow: setContext, onSetCompactionRatio: setRatio,
    })} />)
    expect(screen.getByLabelText(en.modelBudgetContextLabel)).toHaveProperty('value', '200')
    expect(screen.getByLabelText(en.modelBudgetRatioLabel)).toHaveProperty('value', '80')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.modelBudgetResetAria })) })
    expect(setContext).toHaveBeenNthCalledWith(1, null)
    expect(setRatio).toHaveBeenCalledWith(null, null, 65_536, { expectedHeadroomTokens: 40_000 })
    expect(setContext).toHaveBeenNthCalledWith(2, undefined, null)
    expect(screen.getByText(en.modelBudgetResetDone)).toBeTruthy()

    const failRatio = vi.fn(async () => false)
    rerender(<ModelBudget {...props({
      contextWindow: 200_000, managed,
      compaction: { loading: false, failed: false, saving: false, snapshot },
      onSetContextWindow: setContext, onSetCompactionRatio: failRatio,
    })} />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.modelBudgetResetAria })) })
    expect(screen.getByText(en.modelBudgetResetPartialError)).toBeTruthy()
  })

  it('keeps context editable when the compaction policy is unavailable and explains why', async () => {
    const setContext = vi.fn(async () => true)
    const setRatio = vi.fn(async () => true)
    const refresh = vi.fn()
    render(<ModelBudget {...props({
      compaction: { loading: false, failed: false, saving: false, snapshot: unavailableCompactionPolicy() },
      onSetContextWindow: setContext, onSetCompactionRatio: setRatio, onRefreshCompaction: refresh,
    })} />)
    expect(screen.getByText(en.modelBudgetUnavailable_compactionUnavailable)).toBeTruthy()
    expect(screen.queryByLabelText(en.modelBudgetRatioLabel)).toBeNull()
    fireEvent.change(screen.getByLabelText(en.modelBudgetContextLabel), { target: { value: '200' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.modelBudgetSave })) })
    expect(setContext).toHaveBeenCalledWith(200_000)
    expect(setRatio).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: en.modelBudgetRetry }))
    expect(refresh).toHaveBeenCalledOnce()
  })

  it('shows loading and failed compaction states without hiding the context field', () => {
    const refresh = vi.fn()
    const { rerender } = render(<ModelBudget {...props({ compaction: { loading: true, failed: false, saving: false } })} />)
    expect(screen.getByText(en.modelBudgetLoading)).toBeTruthy()
    expect(screen.queryByLabelText(en.modelBudgetRatioLabel)).toBeNull()
    expect(screen.getByLabelText(en.modelBudgetContextLabel)).toBeTruthy()
    rerender(<ModelBudget {...props({ compaction: { loading: false, failed: true, saving: false }, onRefreshCompaction: refresh })} />)
    expect(screen.getByText(en.modelBudgetReadFailed)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.modelBudgetRetry }))
    expect(refresh).toHaveBeenCalledOnce()
  })

  it('snapshots and restores hand-authored headroom on reset, guards unreadable small windows, checks managed writes, and syncs natively small models', async () => {
    // P1-1: hand-authored 50K headroom overridden on 200K/80% save and restored on reset
    const setContext = vi.fn(async () => true)
    const setRatio = vi.fn(async () => true)
    const manualSnapshot = compactionPolicy({
      models: { [model.id]: { headroomTokens: 50_000, headroomOverridden: true } },
    })
    const { rerender } = render(<ModelBudget {...props({
      compaction: { loading: false, failed: false, saving: false, snapshot: manualSnapshot },
      onSetContextWindow: setContext, onSetCompactionRatio: setRatio,
    })} />)
    fireEvent.change(screen.getByLabelText(en.modelBudgetContextLabel), { target: { value: '200' } })
    fireEvent.change(screen.getByLabelText(en.modelBudgetRatioLabel), { target: { value: '80' } })
    expect(screen.getByText(/temporarily adjusts custom headroom \(50K → 40K\)/)).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.modelBudgetSave })) })
    expect(setRatio).toHaveBeenCalledWith(0.8, 40_000, undefined, { expectedHeadroomTokens: 50_000 })
    expect(setContext).toHaveBeenCalledWith(200_000, {
      headroomTokens: 40_000, maxTokens: 65_536, previousHeadroomTokens: 50_000,
    })

    // Reset restores exact 50K headroom with restoreHeadroom: true and removes plugin-pinned maxTokens
    const afterOverride = compactionPolicy({
      models: { [model.id]: { thresholdRatio: 0.8, headroomTokens: 40_000, headroomOverridden: true, maxTokens: 65_536 } },
    })
    setContext.mockClear(); setRatio.mockClear()
    rerender(<ModelBudget {...props({
      contextWindow: 200_000,
      managed: { headroomTokens: 40_000, maxTokens: 65_536, previousHeadroomTokens: 50_000 },
      compaction: { loading: false, failed: false, saving: false, snapshot: afterOverride },
      onSetContextWindow: setContext, onSetCompactionRatio: setRatio,
    })} />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.modelBudgetResetAria })) })
    expect(setRatio).toHaveBeenCalledWith(null, 50_000, 65_536, { restoreHeadroom: true, expectedHeadroomTokens: 40_000 })
    expect(setContext).toHaveBeenNthCalledWith(2, undefined, null)

    // P1-2: unreadable compaction blocks <= 65,536 context window (e.g. 64K preset), while confirmed compaction-unavailable allows it
    cleanup()
    render(<ModelBudget {...props({
      compaction: {
        loading: false, failed: false, saving: false,
        snapshot: { ...unavailableCompactionPolicy(), reason: 'editor-unavailable' },
      },
    })} />)
    fireEvent.change(screen.getByLabelText(en.modelBudgetContextLabel), { target: { value: '64' } })
    expect(screen.getByText(/Compaction policy is unreadable/)).toBeTruthy()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en.modelBudgetSave }).disabled).toBe(true)

    cleanup()
    render(<ModelBudget {...props({
      compaction: {
        loading: false, failed: false, saving: false,
        snapshot: { ...unavailableCompactionPolicy(), reason: 'compaction-unavailable' },
      },
    })} />)
    fireEvent.change(screen.getByLabelText(en.modelBudgetContextLabel), { target: { value: '64' } })
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en.modelBudgetSave }).disabled).toBe(false)

    // P1-3: reset while compaction unavailable must NOT clear managed ownership; managed write failure must report error
    cleanup()
    const resetContext = vi.fn(async () => true)
    render(<ModelBudget {...props({
      contextWindow: 200_000,
      managed: { headroomTokens: 40_000, maxTokens: 65_536 },
      compaction: { loading: false, failed: true, saving: false },
      onSetContextWindow: resetContext,
    })} />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.modelBudgetResetAria })) })
    expect(resetContext).toHaveBeenCalledExactlyOnceWith(null)
    expect(screen.getByText(en.modelBudgetResetContextOnly)).toBeTruthy()

    // P1-3: relaxing headroom where trailing managed record write fails must NOT report Saved
    cleanup()
    const failManaged = vi.fn(async () => false)
    const okCompaction = vi.fn(async () => true)
    const tightManagedSnap = compactionPolicy({
      models: { [model.id]: { thresholdRatio: 0.8, headroomTokens: 40_000, headroomOverridden: true, maxTokens: 65_536 } },
    })
    render(<ModelBudget {...props({
      contextWindow: 200_000,
      managed: { headroomTokens: 40_000, maxTokens: 65_536 },
      compaction: { loading: false, failed: false, saving: false, snapshot: tightManagedSnap },
      onSetContextWindow: failManaged, onSetCompactionRatio: okCompaction,
    })} />)
    fireEvent.change(screen.getByLabelText(en.modelBudgetRatioLabel), { target: { value: '60' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.modelBudgetSave })) })
    expect(okCompaction).toHaveBeenCalledWith(0.6, null, 65_536, { expectedHeadroomTokens: 40_000 })
    expect(failManaged).toHaveBeenCalledWith(undefined, null)
    expect(screen.getByText(en.modelBudgetPartialManagedError)).toBeTruthy()

    // P2-2: natively small 64K model with empty defaults still enables Save to sync headroom
    cleanup()
    const nativeSmall: GoModel = { id: 'small-64k', name: 'Small 64K', contextWindow: 64_000, maxTokens: 8_192 }
    const syncRatio = vi.fn(async () => true)
    const syncCtx = vi.fn(async () => true)
    render(<ModelBudget {...props({
      model: nativeSmall,
      onSetContextWindow: syncCtx, onSetCompactionRatio: syncRatio,
    })} />)
    const syncBtn = screen.getByRole<HTMLButtonElement>('button', { name: en.modelBudgetSave })
    expect(syncBtn.disabled).toBe(false)
    await act(async () => { fireEvent.click(syncBtn) })
    expect(syncRatio).toHaveBeenCalledWith(undefined, 12_800, undefined, { expectedHeadroomTokens: null })
  })

  it('ignores stale managed compaction ownership after external YAML edits and cleans up newly pinned maxTokens on rollback', async () => {
    const staleManaged = { headroomTokens: 40_000, maxTokens: 65_536, previousHeadroomTokens: 50_000 }

    // 1. Deleted policy + changed global headroom (32,768): must not resurrect stale previousHeadroomTokens (50,000)
    //    and must record the newly pinned maxTokens (32,768) instead of keeping stale 65,536.
    const setContext1 = vi.fn(async () => true)
    const setRatio1 = vi.fn(async () => true)
    render(<ModelBudget {...props({
      managed: staleManaged,
      compaction: {
        loading: false, failed: false, saving: false,
        snapshot: compactionPolicy({ headroomTokens: 32_768 }),
      },
      onSetContextWindow: setContext1, onSetCompactionRatio: setRatio1,
    })} />)
    fireEvent.change(screen.getByLabelText(en.modelBudgetContextLabel), { target: { value: '128' } })
    fireEvent.change(screen.getByLabelText(en.modelBudgetRatioLabel), { target: { value: '80' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.modelBudgetSave })) })
    expect(setRatio1).toHaveBeenCalledWith(0.8, 25_600, undefined, { expectedHeadroomTokens: null })
    expect(setContext1).toHaveBeenCalledWith(128_000, { headroomTokens: 25_600, maxTokens: 32_768 })

    // 2. Hand-authored maxTokens in YAML (no headroomTokens): stale managed.maxTokens must not hijack ownership.
    cleanup()
    const setContext2 = vi.fn(async () => true)
    const setRatio2 = vi.fn(async () => true)
    render(<ModelBudget {...props({
      managed: staleManaged,
      compaction: {
        loading: false, failed: false, saving: false,
        snapshot: compactionPolicy({
          models: { [model.id]: { headroomTokens: 65_536, maxTokens: 65_536 } },
        }),
      },
      onSetContextWindow: setContext2, onSetCompactionRatio: setRatio2,
    })} />)
    fireEvent.change(screen.getByLabelText(en.modelBudgetContextLabel), { target: { value: '128' } })
    fireEvent.change(screen.getByLabelText(en.modelBudgetRatioLabel), { target: { value: '80' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.modelBudgetSave })) })
    expect(setContext2).toHaveBeenCalledWith(128_000, { headroomTokens: 25_600 })

    // 3. Rollback after tightening when context save fails while managed was stale: must clear newly pinned 32,768 maxTokens.
    cleanup()
    const setContextFail = vi.fn(async () => false)
    const setRatio3 = vi.fn(async () => true)
    render(<ModelBudget {...props({
      managed: staleManaged,
      compaction: {
        loading: false, failed: false, saving: false,
        snapshot: compactionPolicy({ headroomTokens: 32_768 }),
      },
      onSetContextWindow: setContextFail, onSetCompactionRatio: setRatio3,
    })} />)
    fireEvent.change(screen.getByLabelText(en.modelBudgetContextLabel), { target: { value: '128' } })
    fireEvent.change(screen.getByLabelText(en.modelBudgetRatioLabel), { target: { value: '80' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.modelBudgetSave })) })
    expect(setRatio3).toHaveBeenNthCalledWith(1, 0.8, 25_600, undefined, { expectedHeadroomTokens: null })
    expect(setRatio3).toHaveBeenNthCalledWith(2, null, null, 32_768, { expectedHeadroomTokens: 25_600 })
  })
})

describe('model budget controller actions', () => {
  it('writes nested modelContextWindows + modelCompactionManaged atomically and guards refresh against in-flight saves', async () => {
    const form = createConfigForm({ ...defaultClientSettings, modelContextWindows: {}, modelCompactionManaged: {} })
    const saved = compactionPolicy({ models: { 'model-a': { thresholdRatio: 0.6, headroomTokens: 40_000, headroomOverridden: true } } })
    const pendingSave = Promise.withResolvers<GoCompactionPolicySnapshot>()
    const readCompactionPolicy = vi.fn(async () => compactionPolicy())
    const setCompactionRatio = vi.fn(() => pendingSave.promise)
    const controller = sectionController(form.form, { readCompactionPolicy, setCompactionRatio })
    try {
      await act(async () => { await Promise.resolve() })
      await act(async () => {
        expect(await controller.setModelContextWindow('model-a', 200_000, { headroomTokens: 40_000, maxTokens: 65_536 })).toBe(true)
      })
      expect(form.mutate).toHaveBeenLastCalledWith([
        { op: 'set', path: ['modelContextWindows', 'model-a'], value: 200_000 },
        { op: 'set', path: ['modelCompactionManaged', 'model-a'], value: { headroomTokens: 40_000, maxTokens: 65_536 } },
      ], 0)

      // Start save, invoke refresh mid-flight: refresh must be ignored so the save completes cleanly!
      const savePromise = controller.setModelCompactionRatio('model-a', 0.6, 40_000)
      await controller.refreshModelCompaction()
      expect(readCompactionPolicy).toHaveBeenCalledTimes(1)
      expect(controller.inject().hooks.opencodeGo.getSnapshot().modelCompaction.saving).toBe(true)

      await act(async () => {
        pendingSave.resolve(saved)
        expect(await savePromise).toBe(true)
      })
      expect(setCompactionRatio).toHaveBeenCalledWith({ model: 'model-a', ratio: 0.6, headroomTokens: 40_000 })
      expect(controller.inject().hooks.opencodeGo.getSnapshot().modelCompaction.snapshot).toEqual(saved)

      await act(async () => { expect(await controller.setModelContextWindow('model-a', null, null)).toBe(true) })
      expect(form.mutate).toHaveBeenLastCalledWith([
        { op: 'unset', path: ['modelContextWindows', 'model-a'] },
        { op: 'unset', path: ['modelCompactionManaged', 'model-a'] },
      ], 1)
    } finally { controller.dispose() }
  })

  it('surfaces a rejected ratio write without overwriting the previous compaction snapshot', async () => {
    const form = createConfigForm({ ...defaultClientSettings, modelContextWindows: {} })
    const previous = compactionPolicy()
    const controller = sectionController(form.form, {
      readCompactionPolicy: async () => previous,
      setCompactionRatio: async () => { throw new Error('retainRatio must be less than thresholdRatio') },
    })
    try {
      await act(async () => { await Promise.resolve() })
      let accepted = true
      await act(async () => { accepted = await controller.setModelCompactionRatio('model-a', 0.1) })
      expect(accepted).toBe(false)
      const state = controller.inject().hooks.opencodeGo.getSnapshot().modelCompaction
      expect(state.snapshot).toEqual(previous)
      expect(state.error).toContain('retainRatio')
      expect(state.saving).toBe(false)
    } finally { controller.dispose() }
  })
})
