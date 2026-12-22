import { describe, expect, it } from 'vitest'
import {
  compactionTriggerTokens, effectiveContextWindow, effectiveHeadroomTokens, effectiveThresholdRatio,
  parseGoCompactionPolicySnapshot, parseSetModelCompactionRatioInput,
  type GoCompactionPolicySnapshot,
} from '../../src/shared/contracts.ts'

describe('model compaction policy helpers', () => {
  const snapshot: GoCompactionPolicySnapshot = {
    available: true, thresholdRatio: 0.8, headroomTokens: 65_536, retainRatio: 0.16,
    models: { alpha: { thresholdRatio: 0.6, headroomTokens: 50_000 }, beta: { headroomTokens: 70_000 } },
  }

  it('inherits the global ratio and headroom unless this model overrides them', () => {
    expect(effectiveThresholdRatio(snapshot, 'alpha')).toBe(0.6)
    expect(effectiveThresholdRatio(snapshot, 'beta')).toBe(0.8)
    expect(effectiveThresholdRatio(snapshot, 'missing')).toBe(0.8)
    expect(effectiveHeadroomTokens(snapshot, 'alpha')).toBe(50_000)
    expect(effectiveHeadroomTokens(snapshot, 'beta')).toBe(70_000)
    expect(effectiveHeadroomTokens(snapshot, 'missing')).toBe(65_536)
  })

  it('mirrors DSH compaction-basic threshold math, including its headroom cap', () => {
    expect(compactionTriggerTokens(200_000, 0.6, 65_536)).toBe(120_000)
    expect(compactionTriggerTokens(200_000, 0.8, 65_536)).toBe(134_464)
    expect(compactionTriggerTokens(200_000, 0.6, 65_536, 32_000)).toBe(102_464)
    expect(compactionTriggerTokens(50_000, 0.6, 65_536)).toBe(0)
  })

  it('tightens context but never lets an override exceed the catalog value', () => {
    expect(effectiveContextWindow(1_000_000, 200_000)).toBe(200_000)
    expect(effectiveContextWindow(1_000_000, 2_000_000)).toBe(1_000_000)
    expect(effectiveContextWindow(undefined, 200_000)).toBe(200_000)
    expect(effectiveContextWindow(1_000_000, undefined)).toBe(1_000_000)
  })

  it('strictly decodes snapshots and ratio inputs', () => {
    expect(parseGoCompactionPolicySnapshot(snapshot)).toEqual(snapshot)
    expect(() => parseGoCompactionPolicySnapshot({ ...snapshot, thresholdRatio: 0 })).toThrow()
    expect(() => parseGoCompactionPolicySnapshot({ ...snapshot, available: false })).toThrow()
    expect(() => parseGoCompactionPolicySnapshot({ ...snapshot, models: { alpha: { thresholdRatio: 0.5 } } })).toThrow()
    expect(parseSetModelCompactionRatioInput({ model: 'alpha', ratio: 0.6 })).toEqual({ model: 'alpha', ratio: 0.6 })
    expect(parseSetModelCompactionRatioInput({ model: 'alpha', ratio: null })).toEqual({ model: 'alpha', ratio: null })
    expect(() => parseSetModelCompactionRatioInput({ model: '', ratio: 0.6 })).toThrow()
    expect(() => parseSetModelCompactionRatioInput({ model: 'alpha', ratio: 0 })).toThrow()
    expect(() => parseSetModelCompactionRatioInput({ model: 'alpha', ratio: 1.1 })).toThrow()
  })
})
