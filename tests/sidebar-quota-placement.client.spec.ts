// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  clampSidebarQuotaPosition,
  clampSidebarQuotaWidth,
  createSidebarQuotaPlacement,
  isSidebarQuotaFloating,
  parseSidebarQuotaPlacement,
  readSidebarQuotaPlacement,
  resizeSidebarQuotaWidth,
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
    document.documentElement.style.setProperty('--dsh-frame-top-clearance', '48.25px')
    expect(sidebarQuotaTopMargin(12)).toBe(69)
    document.documentElement.setAttribute('data-fullscreen', '')
    expect(sidebarQuotaTopMargin(12)).toBe(20)
    document.documentElement.style.removeProperty('--dsh-frame-top-clearance')
    expect(sidebarQuotaTopMargin(12)).toBe(12)
  })

  it('clamps into a small viewport and handles a card larger than the viewport', () => {
    expect(clampSidebarQuotaPosition({ x: 500, y: 400 }, { width: 320, height: 220 }, { width: 360, height: 280 }, 60))
      .toEqual({ x: 28, y: 60 })
    expect(clampSidebarQuotaPosition({ x: 500, y: 400 }, { width: 320.25, height: 180.25 }, { width: 360, height: 280 }, 60))
      .toEqual({ x: 27, y: 87 })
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

  it('persists collapsed state, ignores legacy height and skips no-op writes', () => {
    expect(parseSidebarQuotaPlacement({ mode: 'floating', x: 10, y: 20, width: 420, height: 300 }))
      .toEqual({ mode: 'floating', x: 10, y: 20, width: 420 })
    expect(parseSidebarQuotaPlacement({ mode: 'floating', collapsed: true }))
      .toEqual({ mode: 'floating', collapsed: true })
    expect(parseSidebarQuotaPlacement({ mode: 'floating', width: Number.NaN, collapsed: 'yes' }))
      .toEqual({ mode: 'floating' })

    const storage = memoryStorage()
    const placement = createSidebarQuotaPlacement(storage)
    placement.setGeometry({ x: 24, y: 34 }, { width: 420 })
    expect(placement.getSnapshot()).toMatchObject({ x: 24, y: 34, width: 420 })
    expect(JSON.parse(storage.getItem(SIDEBAR_QUOTA_PLACEMENT_STORAGE_KEY)!))
      .toEqual({ mode: 'docked', x: 24, y: 34, width: 420 })

    const setItem = vi.spyOn(storage, 'setItem')
    placement.setGeometry({ x: 24, y: 34 }, {})
    expect(setItem).not.toHaveBeenCalled()

    placement.setCollapsed(true)
    expect(placement.getSnapshot().collapsed).toBe(true)
    expect(JSON.parse(storage.getItem(SIDEBAR_QUOTA_PLACEMENT_STORAGE_KEY)!))
      .toEqual({ mode: 'docked', x: 24, y: 34, width: 420, collapsed: true })
    placement.setCollapsed(false)
    expect(placement.getSnapshot().collapsed).toBeUndefined()
    expect(JSON.parse(storage.getItem(SIDEBAR_QUOTA_PLACEMENT_STORAGE_KEY)!))
      .toEqual({ mode: 'docked', x: 24, y: 34, width: 420 })
  })

  it('clamps expanded width to comfortable bounds and the viewport', () => {
    expect(clampSidebarQuotaWidth(120, { width: 1024, height: 768 })).toBe(260)
    expect(clampSidebarQuotaWidth(900, { width: 1024, height: 768 })).toBe(480)
    expect(clampSidebarQuotaWidth(360, { width: 1024, height: 768 })).toBe(360)
    expect(clampSidebarQuotaWidth(400, { width: 220, height: 768 })).toBe(196)
  })

  it('resizes horizontally from west or east while anchoring the opposite edge', () => {
    const start = { x: 200, width: 320 }
    expect(resizeSidebarQuotaWidth(start, -40, 'w', { width: 1024, height: 768 }))
      .toEqual({ x: 160, width: 360 })
    expect(resizeSidebarQuotaWidth(start, 60, 'e', { width: 1024, height: 768 }))
      .toEqual({ x: 200, width: 380 })
    // Clamps to max width 480 and min width 260 while preserving the anchored edge.
    expect(resizeSidebarQuotaWidth(start, 500, 'e', { width: 1024, height: 768 }))
      .toEqual({ x: 200, width: 480 })
    expect(resizeSidebarQuotaWidth(start, -500, 'e', { width: 1024, height: 768 }))
      .toEqual({ x: 200, width: 260 })
    expect(resizeSidebarQuotaWidth(start, -500, 'w', { width: 1024, height: 768 }))
      .toEqual({ x: 40, width: 480 })
    expect(resizeSidebarQuotaWidth(start, 500, 'w', { width: 1024, height: 768 }))
      .toEqual({ x: 260, width: 260 })
  })
})
