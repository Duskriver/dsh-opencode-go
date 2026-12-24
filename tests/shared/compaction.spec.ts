import { describe, expect, it } from 'vitest'
import {
  compactionTriggerTokens, effectiveContextWindow, effectiveHeadroomTokens, effectiveRetainTokens,
  effectiveRetention, effectiveThresholdRatio, isPluginManagedHeadroom, minCustomContextWindow,
  ownEntry, parseGoCompactionPolicySnapshot, parseSetModelCompactionRatioInput, planModelHeadroom,
  type GoCompactionPolicySnapshot,
} from '../../src/shared/contracts.ts'

describe('model compaction policy helpers', () => {
  const snapshot: GoCompactionPolicySnapshot = {
    available: true, thresholdRatio: 0.8, headroomTokens: 65_536, retainRatio: 0.16,
    models: {
      alpha: { thresholdRatio: 0.6, headroomTokens: 50_000, headroomOverridden: true },
      beta: { headroomTokens: 70_000, headroomOverridden: true, retainTokens: 20_000 },
    },
  }

  it('inherits the global ratio, headroom, and retention safely even for Object.prototype keys', () => {
    expect(effectiveThresholdRatio(snapshot, 'alpha')).toBe(0.6)
    expect(effectiveThresholdRatio(snapshot, 'beta')).toBe(0.8)
    expect(effectiveThresholdRatio(snapshot, 'missing')).toBe(0.8)
    expect(effectiveThresholdRatio(snapshot, 'toString')).toBe(0.8)
    expect(effectiveHeadroomTokens(snapshot, 'alpha')).toBe(50_000)
    expect(effectiveHeadroomTokens(snapshot, 'beta')).toBe(70_000)
    expect(effectiveHeadroomTokens(snapshot, 'missing')).toBe(65_536)
    expect(effectiveHeadroomTokens(snapshot, 'constructor')).toBe(65_536)
    expect(effectiveRetention(snapshot, 'alpha')).toEqual({ kind: 'ratio', ratio: 0.16 })
    expect(effectiveRetention(snapshot, 'beta')).toEqual({ kind: 'tokens', tokens: 20_000 })
    expect(effectiveRetention(snapshot, 'toString')).toEqual({ kind: 'ratio', ratio: 0.16 })
    expect(effectiveRetainTokens(snapshot, 'alpha', 200_000)).toBe(32_000)
    expect(effectiveRetainTokens(snapshot, 'beta', 200_000)).toBe(20_000)
    expect(ownEntry({ alpha: 1 }, 'toString')).toBeUndefined()
  })

  it('mirrors DSH compaction-basic threshold math, including its headroom cap', () => {
    expect(compactionTriggerTokens(200_000, 0.6, 65_536)).toBe(120_000)
    expect(compactionTriggerTokens(200_000, 0.8, 65_536)).toBe(134_464)
    expect(compactionTriggerTokens(200_000, 0.6, 65_536, 32_000)).toBe(102_464)
    expect(compactionTriggerTokens(50_000, 0.6, 65_536)).toBe(0)
  })

  it('plans per-model headroom adjustments while preserving hand-authored lower headroom values', () => {
    expect(planModelHeadroom(snapshot, 'missing', 200_000, 0.8, false)).toEqual({ action: 40_000, effectiveHeadroom: 40_000 })
    expect(planModelHeadroom(snapshot, 'missing', 200_000, 0.6, false)).toEqual({ action: undefined, effectiveHeadroom: 65_536 })
    expect(planModelHeadroom(snapshot, 'missing', 64_000, 0.8, false)).toEqual({ action: 12_800, effectiveHeadroom: 12_800 })
    expect(planModelHeadroom(snapshot, 'missing', 200_000, 1, false)).toEqual({ action: 0, effectiveHeadroom: 0 })

    // Hand-authored lower headroom (without matching managed record) is preserved untouched.
    const manualSnapshot: GoCompactionPolicySnapshot = {
      ...snapshot, models: { alpha: { headroomTokens: 20_000, headroomOverridden: true } },
    }
    expect(isPluginManagedHeadroom(manualSnapshot, 'alpha', undefined)).toBe(false)
    expect(planModelHeadroom(manualSnapshot, 'alpha', 200_000, 0.6, false, undefined)).toEqual({ action: undefined, effectiveHeadroom: 20_000 })
    expect(planModelHeadroom(manualSnapshot, 'alpha', 200_000, 0.8, false, undefined)).toEqual({ action: undefined, effectiveHeadroom: 20_000 })
    expect(planModelHeadroom(manualSnapshot, 'alpha', 1_000_000, 0.8, true, undefined)).toEqual({ action: undefined, effectiveHeadroom: 20_000 })

    // Plugin-managed lower headroom relaxes or restores cleanly when no longer needed.
    expect(isPluginManagedHeadroom(snapshot, 'alpha', { headroomTokens: 50_000 })).toBe(true)
    expect(planModelHeadroom(snapshot, 'alpha', 200_000, 0.6, false, { headroomTokens: 50_000 })).toEqual({
      action: null, effectiveHeadroom: 65_536,
    })
    expect(planModelHeadroom({
      ...snapshot, models: { alpha: { headroomTokens: 25_600, headroomOverridden: true } },
    }, 'alpha', 200_000, 0.8, false, { headroomTokens: 25_600 })).toEqual({ action: 40_000, effectiveHeadroom: 40_000 })
    expect(planModelHeadroom(snapshot, 'alpha', 1_000_000, 0.8, true, { headroomTokens: 50_000 })).toEqual({
      action: null, effectiveHeadroom: 65_536,
    })
    expect(planModelHeadroom(snapshot, 'missing', 1_000_000, 0.8, true)).toEqual({
      action: undefined, effectiveHeadroom: 65_536,
    })

    // Hand-authored higher headroom is snapshotted when tightened and restored losslessly on relax/clear.
    expect(planModelHeadroom(snapshot, 'alpha', 200_000, 0.8, false, undefined)).toEqual({
      action: 40_000, effectiveHeadroom: 40_000, overridesManualHeadroom: true, previousHeadroomTokens: 50_000,
    })
    const tightenedSnapshot: GoCompactionPolicySnapshot = {
      ...snapshot, models: { alpha: { headroomTokens: 40_000, headroomOverridden: true } },
    }
    const managedManual = { headroomTokens: 40_000, maxTokens: 65_536, previousHeadroomTokens: 50_000 }
    expect(planModelHeadroom(tightenedSnapshot, 'alpha', 300_000, 0.8, false, managedManual)).toEqual({
      action: 50_000, effectiveHeadroom: 50_000, restoresManualHeadroom: true, previousHeadroomTokens: 50_000,
    })
    expect(planModelHeadroom(tightenedSnapshot, 'alpha', 220_000, 0.8, false, managedManual)).toEqual({
      action: 44_000, effectiveHeadroom: 44_000, previousHeadroomTokens: 50_000,
    })
    expect(planModelHeadroom(tightenedSnapshot, 'alpha', 1_000_000, 0.8, true, managedManual)).toEqual({
      action: 50_000, effectiveHeadroom: 50_000, restoresManualHeadroom: true, previousHeadroomTokens: 50_000,
    })
  })

  it('tightens context and computes a safe minimum floor', () => {
    expect(effectiveContextWindow(1_000_000, 200_000)).toBe(200_000)
    expect(effectiveContextWindow(1_000_000, 2_000_000)).toBe(1_000_000)
    expect(effectiveContextWindow(undefined, 200_000)).toBe(200_000)
    expect(effectiveContextWindow(1_000_000, undefined)).toBe(1_000_000)
    expect(minCustomContextWindow(1_000_000)).toBe(8_192)
    expect(minCustomContextWindow(4_096)).toBe(4_096)
    expect(minCustomContextWindow(undefined)).toBe(8_192)
  })

  it('strictly decodes snapshots and policy inputs', () => {
    expect(parseGoCompactionPolicySnapshot(snapshot)).toEqual(snapshot)
    expect(() => parseGoCompactionPolicySnapshot({ ...snapshot, thresholdRatio: 0 })).toThrow()
    expect(() => parseGoCompactionPolicySnapshot({ ...snapshot, available: false })).toThrow()
    expect(() => parseGoCompactionPolicySnapshot({ ...snapshot, models: { alpha: { thresholdRatio: 0.5 } } })).toThrow()
    expect(parseSetModelCompactionRatioInput({ model: 'alpha', ratio: 0.6 })).toEqual({ model: 'alpha', ratio: 0.6 })
    expect(parseSetModelCompactionRatioInput({ model: 'alpha', ratio: null })).toEqual({ model: 'alpha', ratio: null })
    expect(parseSetModelCompactionRatioInput({ model: 'alpha', headroomTokens: 40_000 })).toEqual({ model: 'alpha', headroomTokens: 40_000 })
    expect(parseSetModelCompactionRatioInput({ model: 'alpha', ratio: null, headroomTokens: null, managedMaxTokens: 65_536 })).toEqual({
      model: 'alpha', ratio: null, headroomTokens: null, managedMaxTokens: 65_536,
    })
    expect(() => parseSetModelCompactionRatioInput({ model: 'alpha' })).toThrow()
    expect(() => parseSetModelCompactionRatioInput({ model: '', ratio: 0.6 })).toThrow()
    expect(() => parseSetModelCompactionRatioInput({ model: 'alpha', ratio: 0 })).toThrow()
    expect(() => parseSetModelCompactionRatioInput({ model: 'alpha', ratio: 1.1 })).toThrow()
    expect(() => parseSetModelCompactionRatioInput({ model: 'alpha', headroomTokens: -1 })).toThrow()
    expect(() => parseSetModelCompactionRatioInput({ model: 'alpha', headroomTokens: null, managedMaxTokens: 0 })).toThrow()
    expect(parseSetModelCompactionRatioInput({
      model: 'alpha', headroomTokens: 50_000, managedMaxTokens: 65_536, restoreHeadroom: true, expectedHeadroomTokens: 40_000,
    })).toEqual({
      model: 'alpha', headroomTokens: 50_000, managedMaxTokens: 65_536, restoreHeadroom: true, expectedHeadroomTokens: 40_000,
    })
    expect(parseSetModelCompactionRatioInput({
      model: 'alpha', headroomTokens: 40_000, expectedHeadroomTokens: null,
    })).toEqual({ model: 'alpha', headroomTokens: 40_000, expectedHeadroomTokens: null })
    expect(() => parseSetModelCompactionRatioInput({ model: 'alpha', headroomTokens: 40_000, expectedHeadroomTokens: -1 })).toThrow()
    expect(() => parseSetModelCompactionRatioInput({ model: 'alpha', headroomTokens: 40_000, restoreHeadroom: 'yes' })).toThrow()
  })
})
