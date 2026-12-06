// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  clampSidebarQuotaPosition,
  createSidebarQuotaPlacement,
  isSidebarQuotaFloating,
  parseSidebarQuotaPlacement,
  readSidebarQuotaPlacement,
  SIDEBAR_QUOTA_PLACEMENT_STORAGE_KEY,
  sidebarQuotaTopMargin,
  writeSidebarQuotaPlacement,
} from '../src/client/sidebar-quota-placement.ts'

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial))
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value) },
    removeItem: (key: string) => { values.delete(key) },
    clear: () => { values.clear() },
    key: (index: number) => [...values.keys()][index] ?? null,
    get length() { return values.size },
  }
}

afterEach(() => {
  localStorage.clear()
  document.documentElement.removeAttribute('data-fullscreen')
  document.documentElement.style.removeProperty('--dsh-frame-top-clearance')
  vi.restoreAllMocks()
})

describe('sidebar quota placement', () => {
  it('restores and clamps the last local floating position', () => {
    const storage = memoryStorage({
      [SIDEBAR_QUOTA_PLACEMENT_STORAGE_KEY]: JSON.stringify({ mode: 'floating', x: 640, y: 320 }),
    })
    expect(readSidebarQuotaPlacement(storage)).toEqual({ mode: 'floating', x: 640, y: 320 })
    expect(clampSidebarQuotaPosition({ x: 640, y: 320 }, { width: 320, height: 220 }, { width: 1024, height: 768 }))
      .toEqual({ x: 640, y: 320 })
    expect(clampSidebarQuotaPosition({ x: -50, y: -50 }, { width: 320, height: 220 }, { width: 1024, height: 768 }))
      .toEqual({ x: 12, y: 12 })
    expect(clampSidebarQuotaPosition({ x: 900, y: 700 }, { width: 320, height: 220 }, { width: 1024, height: 768 }))
      .toEqual({ x: 692, y: 536 })
  })

  it('falls back to docked for bad storage and keeps memory state when storage throws', () => {
    expect(parseSidebarQuotaPlacement(null)).toEqual({ mode: 'docked' })
    expect(parseSidebarQuotaPlacement({ mode: 'sideways' })).toEqual({ mode: 'docked' })
    expect(parseSidebarQuotaPlacement({ mode: 'floating', x: Infinity, y: 2 })).toEqual({ mode: 'floating' })
    expect(readSidebarQuotaPlacement(memoryStorage({ [SIDEBAR_QUOTA_PLACEMENT_STORAGE_KEY]: '{bad json' })))
      .toEqual({ mode: 'docked' })
    const throwingRead = {
      getItem: () => { throw new Error('storage disabled') },
      setItem: () => { throw new Error('storage disabled') },
    }
    expect(readSidebarQuotaPlacement(throwingRead)).toEqual({ mode: 'docked' })
    const placement = createSidebarQuotaPlacement(throwingRead, { mode: 'docked' })
    expect(() => placement.setMode('floating', { x: 40, y: 50 })).not.toThrow()
    expect(placement.getSnapshot()).toMatchObject({ mode: 'floating', x: 40, y: 50 })
    expect(() => placement.setPosition({ x: 120, y: 130 })).not.toThrow()
    expect(placement.getSnapshot()).toMatchObject({ x: 120, y: 130 })
  })

  it('retains the last floating point while docked and reports a missing overlay', () => {
    const storage = memoryStorage()
    const placement = createSidebarQuotaPlacement(storage)
    expect(placement.getSnapshot()).toMatchObject({ mode: 'docked', overlayReady: false })
    expect(isSidebarQuotaFloating(placement.getSnapshot())).toBe(false)
    placement.setMode('floating', { x: 100, y: 120 })
    expect(isSidebarQuotaFloating(placement.getSnapshot())).toBe(false)
    placement.setOverlayReady(true)
    expect(isSidebarQuotaFloating(placement.getSnapshot())).toBe(true)
    placement.setPosition({ x: 140, y: 160 })
    placement.setMode('docked')
    expect(placement.getSnapshot()).toMatchObject({ mode: 'docked', x: 140, y: 160 })
    placement.setMode('floating', { x: 8, y: 9 })
    expect(placement.getSnapshot()).toMatchObject({ mode: 'floating', x: 140, y: 160 })
    expect(JSON.parse(storage.getItem(SIDEBAR_QUOTA_PLACEMENT_STORAGE_KEY)!))
      .toEqual({ mode: 'floating', x: 140, y: 160 })
  })

  it('adds the desktop frame clearance and ignores it in fullscreen', () => {
    document.documentElement.style.setProperty('--dsh-frame-top-clearance', '48px')
    expect(sidebarQuotaTopMargin(12)).toBe(68)
    document.documentElement.setAttribute('data-fullscreen', '')
    expect(sidebarQuotaTopMargin(12)).toBe(20)
    document.documentElement.style.removeProperty('--dsh-frame-top-clearance')
    expect(sidebarQuotaTopMargin(12)).toBe(12)
  })

  it('clamps into a small viewport and handles a card larger than the viewport', () => {
    expect(clampSidebarQuotaPosition({ x: 500, y: 400 }, { width: 320, height: 220 }, { width: 360, height: 280 }, 60))
      .toEqual({ x: 28, y: 60 })
    expect(clampSidebarQuotaPosition({ x: 50, y: 50 }, { width: 500, height: 400 }, { width: 320, height: 240 }, 40))
      .toEqual({ x: 12, y: 40 })
  })

  it('validates stored values on write and never persists non-finite coordinates', () => {
    const storage = memoryStorage()
    writeSidebarQuotaPlacement({ mode: 'floating', x: 30.4, y: 44.6 }, storage)
    expect(JSON.parse(storage.getItem(SIDEBAR_QUOTA_PLACEMENT_STORAGE_KEY)!))
      .toEqual({ mode: 'floating', x: 30, y: 45 })
    writeSidebarQuotaPlacement({ mode: 'docked', x: Number.NaN, y: 10 }, storage)
    expect(JSON.parse(storage.getItem(SIDEBAR_QUOTA_PLACEMENT_STORAGE_KEY)!)).toEqual({ mode: 'docked' })
  })
})
