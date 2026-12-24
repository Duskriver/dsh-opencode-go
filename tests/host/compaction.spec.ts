import { describe, expect, it, vi } from 'vitest'
import type { ConfigEditor } from '@deepseek-ai/dsh-config-editor'
import {
  COMPACTION_BASIC_PLUGIN_NAME, GoCompactionService, compactionPolicyFromConfig,
  readCompactionPolicy, updateCompactionPolicy, updateThresholdRatio,
} from '../../src/host/compaction.ts'
import { effectiveRetainTokens, parseGoCompactionPolicySnapshot } from '../../src/shared/compaction.ts'
import { PROVIDER_ID } from '../../src/shared/contracts.ts'
import { context, invokeRemote, mountRemotes } from '../support/host.ts'

function fakeEditor(config: Record<string, unknown> = {}, name = COMPACTION_BASIC_PLUGIN_NAME) {
  const entry = { options: { name, config: structuredClone(config) } }
  const rows = () => [{ entry, inherited: {}, override: entry.options.config, inserted: false }]
  const edit = vi.fn(async (_entry: unknown, change: (current: Record<string, unknown>, inherited: Record<string, unknown>) => Record<string, unknown>) => {
    entry.options.config = change(structuredClone(entry.options.config), {})
  })
  return {
    editor: { configuration: rows, edit } as unknown as ConfigEditor,
    entry, edit,
  }
}

describe('DSH compaction policy bridge', () => {
  it.each([false, true])('honors retainTail=%s and opposite model overrides across the RPC boundary', retainTail => {
    const raw = { retainTail, retainRatio: 0.2, modelPolicies: [
      { provider: PROVIDER_ID, model: 'override', retainTail: !retainTail },
    ] }
    const snapshot = parseGoCompactionPolicySnapshot(compactionPolicyFromConfig(raw))
    for (const model of ['inherited', 'override']) {
      const enabled = model === 'override' ? !retainTail : retainTail
      expect(effectiveRetainTokens(snapshot, model, 100_000, 10_000)).toBe(enabled ? 18_000 : 0)
      const save = () => updateThresholdRatio(raw, model, 0.1)
      if (enabled) expect(save).toThrow(/retainRatio/)
      else expect(save()).toMatchObject({ retainTail, modelPolicies: expect.arrayContaining([
        expect.objectContaining({ model, thresholdRatio: 0.1 }),
      ]) })
    }
  })

  it('reports missing editor, missing plugin, duplicate plugin, and unreadable configuration separately', () => {
    expect(readCompactionPolicy(undefined)).toMatchObject({ available: false, reason: 'editor-unavailable' })
    expect(readCompactionPolicy(fakeEditor({}, 'another-plugin').editor)).toMatchObject({ available: false, reason: 'compaction-unavailable' })
    const duplicateRows = [1, 2].map(() => ({ entry: { options: { name: COMPACTION_BASIC_PLUGIN_NAME, config: {} } } }))
    const duplicate = { configuration: () => duplicateRows } as unknown as ConfigEditor
    expect(readCompactionPolicy(duplicate)).toMatchObject({ available: false, reason: 'compaction-ambiguous' })
    const unreadable = { configuration: () => { throw new Error('boom') } } as unknown as ConfigEditor
    expect(readCompactionPolicy(unreadable)).toMatchObject({ available: false, reason: 'unreadable' })
  })

  it('projects global defaults, model overrides, and ignores other providers', () => {
    expect(compactionPolicyFromConfig({})).toMatchObject({
      available: true, thresholdRatio: 0.8, headroomTokens: 65_536, retainRatio: 0.16, models: {},
    })
    const snapshot = compactionPolicyFromConfig({
      thresholdRatio: 0.7, headroomTokens: 100_000, retainRatio: 0.2,
      modelPolicies: [
        { provider: 'other', model: 'ignored', thresholdRatio: 0.3 },
        { provider: PROVIDER_ID, model: 'alpha', thresholdRatio: 0.5, headroomTokens: 10_000 },
        { provider: PROVIDER_ID, model: 'beta' },
      ],
    })
    expect(snapshot).toMatchObject({
      thresholdRatio: 0.7, headroomTokens: 100_000, retainRatio: 0.2,
      models: {
        alpha: { thresholdRatio: 0.5, headroomTokens: 10_000, headroomOverridden: true },
        beta: { headroomTokens: 100_000 },
      },
    })
    expect(snapshot.models).not.toHaveProperty('ignored')
  })

  it('changes only this provider/model thresholdRatio and preserves unrelated settings', () => {
    const other = { provider: 'another-provider', model: 'alpha', thresholdRatio: 0.4, maxTokens: 8_000 }
    const alpha = { provider: PROVIDER_ID, model: 'alpha', headroomTokens: 12_000, maxTokens: 9_000 }
    const raw = { thresholdRatio: 0.8, modelPolicies: [other, alpha] }
    const updated = updateThresholdRatio(raw, 'alpha', 0.62)
    expect(updated).not.toBe(raw)
    expect(raw).toMatchObject({ modelPolicies: [other, alpha] })
    expect(updated).toMatchObject({ thresholdRatio: 0.8, modelPolicies: [other, {
      ...alpha, thresholdRatio: 0.62,
    }] })
    expect(updateThresholdRatio(updated, 'alpha', 0.62)).toBe(updated)
    expect(updateThresholdRatio(updated, 'beta', 0.55)).toMatchObject({ modelPolicies: [other, {
      ...alpha, thresholdRatio: 0.62,
    }, { provider: PROVIDER_ID, model: 'beta', thresholdRatio: 0.55 }] })

    const cleared = updateThresholdRatio(updated, 'alpha', null)
    expect(cleared).toMatchObject({ modelPolicies: [other, alpha] })
    expect(updateThresholdRatio(cleared, 'alpha', null)).toBe(cleared)
  })

  it('removes a model policy when only the plugin-added ratio remains', () => {
    const raw = { modelPolicies: [{ provider: PROVIDER_ID, model: 'alpha', thresholdRatio: 0.6 }] }
    const cleared = updateThresholdRatio(raw, 'alpha', null)
    expect(cleared).toEqual({})
    expect(cleared).not.toHaveProperty('modelPolicies')
    expect(updateThresholdRatio({ modelPolicies: [] }, 'missing', null)).toEqual({ modelPolicies: [] })
  })

  it('reads and updates through the config editor and returns the fresh snapshot', async () => {
    const fake = fakeEditor({ thresholdRatio: 0.8, modelPolicies: [] })
    const service = new GoCompactionService(context(), { editor: () => fake.editor })
    expect(await service.read()).toMatchObject({ available: true, thresholdRatio: 0.8, models: {} })
    const saved = await service.setRatio({ model: 'alpha', ratio: 0.6 })
    expect(saved.models.alpha).toEqual({ thresholdRatio: 0.6, headroomTokens: 65_536 })
    expect(fake.entry.options.config.modelPolicies).toEqual([
      { provider: PROVIDER_ID, model: 'alpha', thresholdRatio: 0.6 },
    ])
    expect(fake.edit).toHaveBeenCalledOnce()
    await service.setRatio({ model: 'alpha', ratio: 0.6 })
    expect(fake.edit).toHaveBeenCalledOnce()
    const cleared = await service.setRatio({ model: 'alpha', ratio: null })
    expect(cleared.models).toEqual({})
    expect(fake.entry.options.config).not.toHaveProperty('modelPolicies')
  })

  it('registers the typed remote namespace and serves read/setRatio over the gateway', async () => {
    const ctx = context()
    await mountRemotes(ctx)
    const fake = fakeEditor({ thresholdRatio: 0.8, modelPolicies: [] })
    await ctx.plugin(GoCompactionService, { editor: () => fake.editor })
    const read = await invokeRemote(ctx, { namespace: 'opencodeGoCompaction', method: 'read', args: {} }) as { available: boolean }
    expect(read).toMatchObject({ available: true, thresholdRatio: 0.8 })
    const saved = await invokeRemote(ctx, { namespace: 'opencodeGoCompaction', method: 'setRatio',
      args: { input: { model: 'alpha', ratio: 0.6 } } }) as { available: boolean; models: Record<string, unknown> }
    expect(saved).toMatchObject({ available: true, models: { alpha: { thresholdRatio: 0.6 } } })
    expect(fake.edit).toHaveBeenCalledOnce()
  })

  it('rejects invalid ratios and editor failures before writing or triggering reload', async () => {
    const fake = fakeEditor()
    const service = new GoCompactionService(context(), { editor: () => fake.editor })
    await expect(service.setRatio({ model: 'alpha', ratio: 1.2 })).rejects.toMatchObject({ code: 'gateway/bad-request' })
    expect(fake.edit).not.toHaveBeenCalled()
    // Pre-validates retainRatio < thresholdRatio on host without calling editor.edit.
    await expect(service.setRatio({ model: 'alpha', ratio: 0.1 })).rejects.toMatchObject({
      code: 'gateway/bad-request', message: expect.stringContaining('retainRatio'),
    })
    expect(fake.edit).not.toHaveBeenCalled()
    fake.edit.mockRejectedValueOnce(new Error('ConfigEditor: write failed'))
    await expect(service.setRatio({ model: 'alpha', ratio: 0.6 })).rejects.toMatchObject({
      code: 'gateway/bad-request', message: expect.stringContaining('write failed'),
    })
    const noEditor = new GoCompactionService(context(), { editor: () => undefined })
    await expect(noEditor.setRatio({ model: 'alpha', ratio: 0.6 })).rejects.toMatchObject({ code: 'gateway/bad-request' })
  })

  it('pins summary maxTokens with explicit ownership so manual maxTokens is preserved and zombie maxTokens is cleaned after global changes', () => {
    const raw = { thresholdRatio: 0.8 }
    const lowered = updateCompactionPolicy(raw, { model: 'alpha', ratio: 0.8, headroomTokens: 40_000 })
    expect(lowered).toEqual({
      thresholdRatio: 0.8,
      modelPolicies: [{ provider: PROVIDER_ID, model: 'alpha', thresholdRatio: 0.8, headroomTokens: 40_000, maxTokens: 65_536 }],
    })
    expect(updateCompactionPolicy(lowered, { model: 'alpha', ratio: 0.8, headroomTokens: 40_000 })).toBe(lowered)

    // Zero headroom (100% ratio) keeps positive maxTokens so DSH validation passes.
    const zeroHeadroom = updateCompactionPolicy(raw, { model: 'alpha', ratio: 1, headroomTokens: 0 })
    expect(zeroHeadroom).toEqual({
      thresholdRatio: 0.8,
      modelPolicies: [{ provider: PROVIDER_ID, model: 'alpha', thresholdRatio: 1, headroomTokens: 0, maxTokens: 65_536 }],
    })

    // Global headroomTokens = 0 without explicit global maxTokens is rejected instead of falling back to 65,536.
    expect(() => updateCompactionPolicy({ headroomTokens: 0 }, { model: 'alpha', headroomTokens: 0 }))
      .toThrow(/global headroomTokens is 0/)

    // Clearing with explicit managedMaxTokens cleans the auto-pinned maxTokens even if global config changed later!
    const afterGlobalChanged = { ...lowered, headroomTokens: 32_768, maxTokens: 32_000 }
    const clearedAfterChange = updateCompactionPolicy(afterGlobalChanged, {
      model: 'alpha', ratio: null, headroomTokens: null, managedMaxTokens: 65_536,
    })
    expect(clearedAfterChange).toEqual({ thresholdRatio: 0.8, headroomTokens: 32_768, maxTokens: 32_000 })
    expect(clearedAfterChange).not.toHaveProperty('modelPolicies')

    // Without managedMaxTokens (user manually wrote maxTokens: 65_536), clearing headroom preserves the manual maxTokens!
    const manual65k = { modelPolicies: [{ provider: PROVIDER_ID, model: 'alpha', headroomTokens: 40_000, maxTokens: 65_536 }] }
    expect(updateCompactionPolicy(manual65k, { model: 'alpha', headroomTokens: null })).toEqual({
      modelPolicies: [{ provider: PROVIDER_ID, model: 'alpha', maxTokens: 65_536 }],
    })

    // Preserves a custom model maxTokens and respects explicit global maxTokens.
    const customMax = { modelPolicies: [{ provider: PROVIDER_ID, model: 'alpha', maxTokens: 9_000 }] }
    const withHeadroom = updateCompactionPolicy(customMax, { model: 'alpha', headroomTokens: 20_000 })
    expect(withHeadroom).toEqual({
      modelPolicies: [{ provider: PROVIDER_ID, model: 'alpha', maxTokens: 9_000, headroomTokens: 20_000 }],
    })
    expect(updateCompactionPolicy(withHeadroom, { model: 'alpha', headroomTokens: null, managedMaxTokens: 65_536 })).toEqual(customMax)
    expect(updateCompactionPolicy({ maxTokens: 32_000 }, { model: 'alpha', headroomTokens: 12_800 })).toEqual({
      maxTokens: 32_000,
      modelPolicies: [{ provider: PROVIDER_ID, model: 'alpha', headroomTokens: 12_800 }],
    })
  })

  it('flags duplicate modelPolicies entries as ambiguous on read and rejects them on write (matching DSH)', () => {
    const raw = {
      modelPolicies: [
        { provider: PROVIDER_ID, model: 'alpha', thresholdRatio: 0.5 },
        { provider: 'other', model: 'beta', thresholdRatio: 0.4 },
        { provider: PROVIDER_ID, model: 'alpha', thresholdRatio: 0.7 },
      ],
    }
    expect(compactionPolicyFromConfig(raw)).toMatchObject({ available: false, reason: 'compaction-ambiguous' })
    expect(() => updateCompactionPolicy(raw, { model: 'alpha', ratio: 0.6 })).toThrow(/duplicate model policy/)
  })

  it('restores hand-authored headroom losslessly and rejects concurrent external headroom edits', () => {
    const manual = { modelPolicies: [{ provider: PROVIDER_ID, model: 'alpha', headroomTokens: 50_000 }] }
    const overridden = updateCompactionPolicy(manual, {
      model: 'alpha', ratio: 0.8, headroomTokens: 40_000, expectedHeadroomTokens: 50_000,
    })
    expect(overridden).toEqual({
      modelPolicies: [{ provider: PROVIDER_ID, model: 'alpha', headroomTokens: 40_000, thresholdRatio: 0.8, maxTokens: 65_536 }],
    })
    const restored = updateCompactionPolicy(overridden, {
      model: 'alpha', ratio: null, headroomTokens: 50_000, managedMaxTokens: 65_536,
      restoreHeadroom: true, expectedHeadroomTokens: 40_000,
    })
    expect(restored).toEqual(manual)

    // External edit conflict must reject without modifying config.
    expect(() => updateCompactionPolicy(manual, {
      model: 'alpha', headroomTokens: 40_000, expectedHeadroomTokens: null,
    })).toThrow(/changed externally/)
    expect(() => updateCompactionPolicy(overridden, {
      model: 'alpha', headroomTokens: null, expectedHeadroomTokens: 50_000,
    })).toThrow(/changed externally/)
  })
})
