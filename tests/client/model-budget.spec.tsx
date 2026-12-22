import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ModelBudget, ModelBudgetSummary } from '../../src/client/settings/ModelBudget.tsx'
import type { ModelCompactionState } from '../../src/client/settings/controller.ts'
import { en, type Translate } from '../../src/client/i18n/index.ts'
import { compactionPolicy, createConfigForm, defaultClientSettings, sectionController, translator, unavailableCompactionPolicy } from '../support/client.ts'
import type { GoCompactionPolicySnapshot, GoModel } from '../../src/shared/contracts.ts'

const model: GoModel = { id: 'model-a', name: 'Model A', contextWindow: 1_000_000, maxTokens: 384_000 }
const t: Translate = translator('en')
const locale = 'en-US'

afterEach(cleanup)

function props(overrides: {
  contextWindow?: number
  compaction?: ModelCompactionState
  onSetContextWindow?: (value: number | null) => Promise<boolean>
  onSetCompactionRatio?: (ratio: number | null) => Promise<boolean>
  onRefreshCompaction?: () => void
} = {}) {
  const compaction = overrides.compaction ?? { loading: false, failed: false, saving: false, snapshot: compactionPolicy() }
  return {
    model, t, locale,
    contextWindow: overrides.contextWindow,
    compaction,
    disabled: false,
    busy: false,
    onSetContextWindow: overrides.onSetContextWindow ?? vi.fn(async () => true),
    onSetCompactionRatio: overrides.onSetCompactionRatio ?? vi.fn(async () => true),
    onRefreshCompaction: overrides.onRefreshCompaction ?? vi.fn(),
  }
}

describe('ModelBudget', () => {
  it('shows catalog and global placeholders and saves context before the compaction ratio', async () => {
    const setContext = vi.fn(async () => true)
    const setRatio = vi.fn(async () => true)
    render(<ModelBudget {...props({ onSetContextWindow: setContext, onSetCompactionRatio: setRatio })} />)
    const context = screen.getByLabelText(en.modelBudgetContextLabel)
    const ratio = screen.getByLabelText(en.modelBudgetRatioLabel)
    expect(context).toHaveProperty('value', '')
    expect(context.getAttribute('placeholder')).toBe('Catalog: 1,000,000')
    expect(ratio).toHaveProperty('value', '')
    expect(ratio.getAttribute('placeholder')).toBe('Global: 80%')
    expect(screen.getByText(t('modelBudgetTrigger', { tokens: '800,000', percent: 80 }))).toBeTruthy()

    fireEvent.change(context, { target: { value: '200000' } })
    fireEvent.change(ratio, { target: { value: '60' } })
    expect(screen.getByText(t('modelBudgetTrigger', { tokens: '120,000', percent: 60 }))).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.modelBudgetSave })) })
    expect(setContext).toHaveBeenCalledWith(200_000)
    expect(setRatio).toHaveBeenCalledWith(0.6)
    expect(setContext.mock.invocationCallOrder[0]).toBeLessThan(setRatio.mock.invocationCallOrder[0]!)
  })

  it('warns when DSH headroom triggers before the requested ratio', () => {
    render(<ModelBudget {...props()} />)
    fireEvent.change(screen.getByLabelText(en.modelBudgetContextLabel), { target: { value: '200000' } })
    fireEvent.change(screen.getByLabelText(en.modelBudgetRatioLabel), { target: { value: '80' } })
    expect(screen.getByText(t('modelBudgetTriggerCapped', {
      tokens: '134,464', percent: 67, target: '160,000',
    }))).toBeTruthy()
  })

  it('summarizes the effective context, ratio and trigger point and opens the editor', () => {
    const onEdit = vi.fn()
    render(<ModelBudgetSummary model={model} compaction={props().compaction} overridden={false} dirty={false}
      onEdit={onEdit} t={t} locale={locale} />)
    expect(screen.getByRole('region', { name: en.modelCurrentBudget })).toBeTruthy()
    expect(screen.getByText('1,000,000')).toBeTruthy()
    expect(screen.getByText('80%')).toBeTruthy()
    expect(screen.getByText('800,000')).toBeTruthy()
    expect(screen.getByText(en.modelBudgetSummaryDefault)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.modelBudgetAdjust }))
    expect(onEdit).toHaveBeenCalledOnce()
  })

  it('explains when the summary cannot read the compaction policy', () => {
    render(<ModelBudgetSummary model={model} compaction={{ loading: false, failed: false, saving: false, snapshot: unavailableCompactionPolicy() }}
      overridden={false} dirty={false} onEdit={() => {}} t={t} locale={locale} />)
    expect(screen.getByText(en.modelBudgetSummaryUnavailable)).toBeTruthy()
    expect(screen.getAllByText('—')).toHaveLength(2)
    expect(screen.getByText('1,000,000')).toBeTruthy()
  })

  it('validates the context against the catalog and DSH headroom and validates the ratio', () => {
    render(<ModelBudget {...props()} />)
    const context = screen.getByLabelText(en.modelBudgetContextLabel)
    const ratio = screen.getByLabelText(en.modelBudgetRatioLabel)
    const save = () => screen.getByRole<HTMLButtonElement>('button', { name: en.modelBudgetSave })
    fireEvent.change(context, { target: { value: '2000000' } })
    expect(screen.getByText(t('modelBudgetContextAboveCatalog', { value: '1,000,000' }))).toBeTruthy()
    expect(save().disabled).toBe(true)
    fireEvent.change(context, { target: { value: '60000' } })
    expect(screen.getByText(t('modelBudgetContextTooSmall', { value: '65,536' }))).toBeTruthy()
    expect(save().disabled).toBe(true)
    fireEvent.change(context, { target: { value: '200000' } })
    fireEvent.change(ratio, { target: { value: '0' } })
    expect(screen.getByText(en.modelBudgetRatioInvalid)).toBeTruthy()
    expect(save().disabled).toBe(true)
    fireEvent.change(ratio, { target: { value: '60' } })
    expect(save().disabled).toBe(false)
  })

  it('resets both stored overrides and clears both drafts', async () => {
    const setContext = vi.fn(async () => true)
    const setRatio = vi.fn(async () => true)
    const snapshot: GoCompactionPolicySnapshot = compactionPolicy({
      models: { [model.id]: { thresholdRatio: 0.6, headroomTokens: 65_536 } },
    })
    render(<ModelBudget {...props({
      contextWindow: 200_000,
      compaction: { loading: false, failed: false, saving: false, snapshot },
      onSetContextWindow: setContext, onSetCompactionRatio: setRatio,
    })} />)
    expect(screen.getByLabelText(en.modelBudgetContextLabel)).toHaveProperty('value', '200000')
    expect(screen.getByLabelText(en.modelBudgetRatioLabel)).toHaveProperty('value', '60')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.modelBudgetResetAria })) })
    expect(setContext).toHaveBeenCalledWith(null)
    expect(setRatio).toHaveBeenCalledWith(null)
    expect(screen.getByLabelText(en.modelBudgetContextLabel)).toHaveProperty('value', '')
    expect(screen.getByLabelText(en.modelBudgetRatioLabel)).toHaveProperty('value', '')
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
    fireEvent.change(screen.getByLabelText(en.modelBudgetContextLabel), { target: { value: '200000' } })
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
})

describe('model budget controller actions', () => {
  it('writes a nested modelContextWindows override and updates the compaction snapshot', async () => {
    const form = createConfigForm({ ...defaultClientSettings, modelContextWindows: {} })
    const saved = compactionPolicy({ models: { 'model-a': { thresholdRatio: 0.6, headroomTokens: 65_536 } } })
    const setCompactionRatio = vi.fn(async () => saved)
    const controller = sectionController(form.form, { setCompactionRatio })
    try {
      await act(async () => { await Promise.resolve() })
      await act(async () => { expect(await controller.setModelContextWindow('model-a', 200_000)).toBe(true) })
      expect(form.mutate).toHaveBeenLastCalledWith([{ op: 'set', path: ['modelContextWindows', 'model-a'], value: 200_000 }], 0)
      expect(controller.inject().hooks.opencodeGo.getSnapshot().modelContextWindows).toEqual({ 'model-a': 200_000 })

      await act(async () => { expect(await controller.setModelCompactionRatio('model-a', 0.6)).toBe(true) })
      expect(setCompactionRatio).toHaveBeenCalledWith({ model: 'model-a', ratio: 0.6 })
      expect(controller.inject().hooks.opencodeGo.getSnapshot().modelCompaction.snapshot).toEqual(saved)
      await act(async () => { expect(await controller.setModelContextWindow('model-a', null)).toBe(true) })
      expect(form.mutate).toHaveBeenLastCalledWith([{ op: 'unset', path: ['modelContextWindows', 'model-a'] }], 1)
      expect(controller.inject().hooks.opencodeGo.getSnapshot().modelContextWindows).toEqual({})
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
