import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ModelBudget, ModelBudgetSummary, contextTokensToKInput, parseContextKInput,
} from '../../src/client/settings/ModelBudget.tsx'
import { en, type Translate } from '../../src/client/i18n/index.ts'
import { createConfigForm, defaultClientSettings, sectionController, translator } from '../support/client.ts'
import type { GoModel } from '../../src/shared/contracts.ts'

const model: GoModel = { id: 'model-a', name: 'Model A', contextWindow: 1_000_000, maxTokens: 384_000 }
const t: Translate = translator('en')
const locale = 'en-US'

afterEach(cleanup)

function props(overrides: {
  model?: GoModel
  contextWindow?: number
  disabled?: boolean
  busy?: boolean
  onSetContextWindow?: (value: number | null) => Promise<boolean>
  onDirtyChange?: (dirty: boolean) => void
  locale?: string
} = {}) {
  return {
    model: overrides.model ?? model,
    t,
    locale: overrides.locale ?? locale,
    contextWindow: overrides.contextWindow,
    disabled: overrides.disabled ?? false,
    busy: overrides.busy ?? false,
    onSetContextWindow: overrides.onSetContextWindow ?? vi.fn(async () => true),
    onDirtyChange: overrides.onDirtyChange,
  }
}

describe('K-unit context input helpers', () => {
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
  })
})

describe('ModelBudget', () => {
  it('uses locale-safe K placeholders, accepts 200K, normalizes after save, and stays synced with external updates', async () => {
    const setContext = vi.fn(async () => true)
    const { rerender } = render(<ModelBudget {...props({ onSetContextWindow: setContext })} />)
    const context = screen.getByLabelText(en.modelBudgetContextLabel)
    expect(context).toHaveProperty('value', '')
    expect(context.getAttribute('placeholder')).toBe('Default 1000')
    const help = screen.getByRole('button', { name: en.modelBudgetContextHint })
    act(() => { help.focus() })
    expect(screen.getByRole('tooltip').textContent).toBe(en.modelBudgetContextHint)
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en.modelBudgetSave }).disabled).toBe(true)

    fireEvent.change(context, { target: { value: '200K' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.modelBudgetSave })) })
    expect(setContext).toHaveBeenCalledExactlyOnceWith(200_000)
    expect(context).toHaveProperty('value', '200')
    expect(screen.getByText(en.modelBudgetSaved)).toBeTruthy()

    // Parent applies the saved value, then receives an external update: input must stay synced.
    rerender(<ModelBudget {...props({ contextWindow: 200_000, onSetContextWindow: setContext })} />)
    expect(context).toHaveProperty('value', '200')
    rerender(<ModelBudget {...props({ contextWindow: 128_000, onSetContextWindow: setContext })} />)
    expect(context).toHaveProperty('value', '128')
    expect(screen.queryByText(en.modelBudgetUnsaved)).toBeNull()
  })

  it('uses floored upper bounds and ungrouped placeholders so de-DE/1,048,576 copy-back always passes validation', () => {
    const binModel: GoModel = { id: 'kimi', name: 'Kimi', contextWindow: 1_048_576, maxTokens: 128_000 }
    render(<ModelBudget {...props({ model: binModel, locale: 'de-DE' })} />)
    const context = screen.getByLabelText(en.modelBudgetContextLabel)
    expect(context.getAttribute('placeholder')).toBe('Default 1048.5')
    fireEvent.change(context, { target: { value: '1048.5' } })
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en.modelBudgetSave }).disabled).toBe(false)
  })

  it('filters presets below the catalog limit and applies clicked presets', async () => {
    const setContext = vi.fn(async () => true)
    const smallModel: GoModel = { id: 'small', name: 'Small', contextWindow: 262_144, maxTokens: 65_536 }
    render(<ModelBudget {...props({ model: smallModel, onSetContextWindow: setContext })} />)
    const ctxGroup = screen.getByRole('group', { name: en.modelBudgetContextPresetsAria })
    expect(within(ctxGroup).getByRole('button', { name: '256K' })).toBeTruthy()
    expect(within(ctxGroup).queryByRole('button', { name: '512K' })).toBeNull()

    fireEvent.click(within(ctxGroup).getByRole('button', { name: '200K' }))
    expect(screen.getByLabelText(en.modelBudgetContextLabel)).toHaveProperty('value', '200')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.modelBudgetSave })) })
    expect(setContext).toHaveBeenCalledExactlyOnceWith(200_000)
  })

  it('prevents stale async save callbacks from polluting a newly selected model and preserves dirty drafts on background refresh', async () => {
    const deferred = Promise.withResolvers<boolean>()
    const setContext = vi.fn(() => deferred.promise)
    const otherModel: GoModel = { id: 'model-b', name: 'Model B', contextWindow: 500_000, maxTokens: 65_536 }
    const { rerender } = render(<ModelBudget key={model.id} {...props({ onSetContextWindow: setContext })} />)
    fireEvent.change(screen.getByLabelText(en.modelBudgetContextLabel), { target: { value: '200' } })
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

  it('validates raw-token unit mistakes and lower/upper context bounds', () => {
    render(<ModelBudget {...props()} />)
    const context = screen.getByLabelText(en.modelBudgetContextLabel)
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
    expect(save().disabled).toBe(false)
  })

  it('resets a saved override, clears unsaved drafts locally, and surfaces write failures', async () => {
    const setContext = vi.fn(async () => true)
    const { rerender } = render(<ModelBudget {...props({ contextWindow: 200_000, onSetContextWindow: setContext })} />)
    expect(screen.getByLabelText(en.modelBudgetContextLabel)).toHaveProperty('value', '200')

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.modelBudgetResetAria })) })
    expect(setContext).toHaveBeenCalledExactlyOnceWith(null)
    expect(screen.getByText(en.modelBudgetResetDone)).toBeTruthy()

    // Clearing the field (including whitespace) and saving resets to null and normalizes to empty.
    setContext.mockClear()
    rerender(<ModelBudget {...props({ contextWindow: 200_000, onSetContextWindow: setContext })} />)
    fireEvent.change(screen.getByLabelText(en.modelBudgetContextLabel), { target: { value: '   ' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.modelBudgetSave })) })
    expect(setContext).toHaveBeenCalledExactlyOnceWith(null)
    expect(screen.getByLabelText(en.modelBudgetContextLabel)).toHaveProperty('value', '')

    // Unsaved draft reset with no saved override clears locally without hitting settings.
    setContext.mockClear()
    rerender(<ModelBudget {...props({ contextWindow: undefined, onSetContextWindow: setContext })} />)
    fireEvent.change(screen.getByLabelText(en.modelBudgetContextLabel), { target: { value: '128' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.modelBudgetResetAria })) })
    expect(setContext).not.toHaveBeenCalled()
    expect(screen.getByLabelText(en.modelBudgetContextLabel)).toHaveProperty('value', '')

    // Rejected write surfaces an error alert.
    const failContext = vi.fn(async () => false)
    rerender(<ModelBudget {...props({ contextWindow: undefined, onSetContextWindow: failContext })} />)
    fireEvent.change(screen.getByLabelText(en.modelBudgetContextLabel), { target: { value: '128' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.modelBudgetSave })) })
    expect(screen.getByText(en.modelBudgetSaveFailed)).toBeTruthy()
  })

  it('summarizes the effective and catalog context windows and opens the editor', () => {
    const onEdit = vi.fn()
    const { rerender } = render(<ModelBudgetSummary model={model} overridden={false} dirty={false}
      onEdit={onEdit} t={t} locale={locale} />)
    expect(screen.getByRole('region', { name: en.modelCurrentBudget })).toBeTruthy()
    expect(screen.getAllByText('1,000K')).toHaveLength(2)
    expect(screen.queryByText(en.overridden)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en.modelBudgetAdjust }))
    expect(onEdit).toHaveBeenCalledOnce()

    rerender(<ModelBudgetSummary model={model} contextWindow={200_000} overridden={true} dirty={false}
      onEdit={onEdit} t={t} locale={locale} />)
    expect(screen.getByText('200K')).toBeTruthy()
    expect(screen.getByText('1,000K')).toBeTruthy()
    expect(screen.getByText(en.overridden)).toBeTruthy()
  })
})

describe('model budget controller actions', () => {
  it('writes and unsets nested modelContextWindows entries and rejects invalid input', async () => {
    const form = createConfigForm({ ...defaultClientSettings, modelContextWindows: {} })
    const controller = sectionController(form.form)
    try {
      await act(async () => { await Promise.resolve() })
      await act(async () => { expect(await controller.setModelContextWindow('model-a', 200_000)).toBe(true) })
      expect(form.mutate).toHaveBeenLastCalledWith([
        { op: 'set', path: ['modelContextWindows', 'model-a'], value: 200_000 },
      ], 0)
      expect(controller.inject().hooks.opencodeGo.getSnapshot().modelContextWindows).toEqual({ 'model-a': 200_000 })

      await act(async () => { expect(await controller.setModelContextWindow('model-a', null)).toBe(true) })
      expect(form.mutate).toHaveBeenLastCalledWith([
        { op: 'unset', path: ['modelContextWindows', 'model-a'] },
      ], 1)
      expect(controller.inject().hooks.opencodeGo.getSnapshot().modelContextWindows).toEqual({})

      expect(await controller.setModelContextWindow('', 200_000)).toBe(false)
      expect(await controller.setModelContextWindow('model-a', 0)).toBe(false)
      expect(await controller.setModelContextWindow('model-a', 12.5)).toBe(false)
      expect(form.mutate).toHaveBeenCalledTimes(2)
    } finally { controller.dispose() }
  })
})
