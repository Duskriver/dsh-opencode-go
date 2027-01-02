import { describe, expect, it } from 'vitest'
import {
  clampPopoverLeft,
  clampPopoverTop,
  placeAnchoredPopover,
  placeFlippablePopover,
  type PopoverAnchorRect,
} from '../../src/client/popover/position.ts'

function anchor(left: number, top: number, width = 28, height = 28): PopoverAnchorRect {
  return { left, top, right: left + width, bottom: top + height, width }
}

describe('placeAnchoredPopover', () => {
  it('aligns to the trigger right edge on wide screens without covering it', () => {
    const pos = placeAnchoredPopover({
      anchor: anchor(500, 80), viewportWidth: 1200, viewportHeight: 800, popoverHeight: 360,
    })
    expect(pos).toEqual({ left: 318, top: 114, width: 210, maxHeight: 674 })
  })

  it('keeps the right edge inside narrow and 440px-class single-column viewports', () => {
    for (const viewportWidth of [560, 440, 360, 280]) {
      const rightEdge = viewportWidth - 20
      const pos = placeAnchoredPopover({
        anchor: anchor(rightEdge - 28, 60), viewportWidth, viewportHeight: 600, popoverHeight: 320,
      })
      expect(pos.left).toBeGreaterThanOrEqual(12)
      expect(pos.left + pos.width).toBeLessThanOrEqual(viewportWidth - 12)
    }
  })

  it('flips above the trigger when space below is short and space above fits', () => {
    const pos = placeAnchoredPopover({
      anchor: anchor(300, 700), viewportWidth: 1024, viewportHeight: 800, popoverHeight: 340,
    })
    expect(pos.top + 340).toBe(700 - 6)
    expect(pos.top).toBeGreaterThanOrEqual(12)
    expect(pos.maxHeight).toBeGreaterThanOrEqual(340)
  })

  it('caps maxHeight to the available side so short windows scroll internally without viewport overflow', () => {
    const pos = placeAnchoredPopover({
      anchor: anchor(120, 120), viewportWidth: 360, viewportHeight: 260, popoverHeight: 400,
    })
    expect(pos.maxHeight).toBe(102)
    expect(pos.top).toBe(12)
    expect(pos.top + pos.maxHeight).toBeLessThanOrEqual(260 - 12)
  })

  it('stays inside the viewport across a grid of sizes, anchors, and content heights', () => {
    for (const [viewportWidth, viewportHeight] of [[1024, 768], [560, 400], [440, 360], [320, 240], [240, 160], [180, 120]] as const) {
      for (const top of [-20, 0, viewportHeight * 0.25, viewportHeight * 0.5, viewportHeight * 0.85, viewportHeight + 40]) {
        for (const left of [-10, viewportWidth * 0.4, viewportWidth - 40, viewportWidth + 30]) {
          for (const popoverHeight of [0, 40, 300, 900]) {
            const pos = placeAnchoredPopover({
              anchor: anchor(left, top), viewportWidth, viewportHeight, popoverHeight,
            })
            const renderedHeight = Math.min(popoverHeight, pos.maxHeight)
            expect(pos.width).toBeGreaterThanOrEqual(0)
            expect(pos.maxHeight).toBeGreaterThanOrEqual(0)
            expect(pos.left).toBeGreaterThanOrEqual(0)
            expect(pos.left + pos.width).toBeLessThanOrEqual(viewportWidth + 1)
            expect(pos.top).toBeGreaterThanOrEqual(0)
            expect(pos.top + renderedHeight).toBeLessThanOrEqual(viewportHeight + 1)
          }
        }
      }
    }
  })
})

describe('clampPopoverLeft / clampPopoverTop', () => {
  it('clamps horizontal and vertical positions within margins without rounding', () => {
    expect(clampPopoverLeft(-40, 200, 1000, 12)).toBe(12)
    expect(clampPopoverLeft(900, 200, 1000, 12)).toBe(788)
    expect(clampPopoverLeft(123.5, 200, 1000, 12)).toBe(123.5)
    expect(clampPopoverTop(-10, 100, 600, 12)).toBe(12)
    expect(clampPopoverTop(540, 100, 600, 12)).toBe(488)
  })
})

describe('placeFlippablePopover', () => {
  it('places a right-aligned popover above its anchor and clamps width and left edge', () => {
    const pos = placeFlippablePopover({
      anchor: anchor(1000, 600, 40, 32), viewportWidth: 1200, viewportHeight: 800,
      preferredSide: 'above', align: 'right', fallbackWidth: 328, fallbackMinSpace: 240,
      maxHeightCap: 500, gap: 9, margin: 12,
    })
    expect(pos).toEqual({ left: 712, bottom: 209, maxHeight: 500, width: 328 })
  })

  it('flips above-preferred panels down when measured height exceeds space above and below has more room', () => {
    const pos = placeFlippablePopover({
      anchor: anchor(20, 120, 40, 32), viewportWidth: 800, viewportHeight: 700,
      preferredSide: 'above', align: 'right', fallbackWidth: 328, fallbackMinSpace: 240,
      maxHeightCap: 500, gap: 9, margin: 12, measuredWidth: 320, measuredHeight: 400,
    })
    expect(pos).toEqual({ left: 12, top: 161, maxHeight: 500, width: 320 })
  })

  it('keeps below-preferred panels below when space allows and flips them above otherwise', () => {
    const belowPos = placeFlippablePopover({
      anchor: anchor(500, 100, 40, 32), viewportWidth: 1000, viewportHeight: 800,
      preferredSide: 'below', align: 'right', fallbackWidth: 268, fallbackMinSpace: 160,
      maxHeightCap: 480, gap: 6, margin: 12, measuredWidth: 268, measuredHeight: 240,
    })
    expect(belowPos).toEqual({ left: 272, top: 138, maxHeight: 480, width: 268 })
    const abovePos = placeFlippablePopover({
      anchor: anchor(500, 700, 40, 32), viewportWidth: 1000, viewportHeight: 800,
      preferredSide: 'below', align: 'right', fallbackWidth: 268, fallbackMinSpace: 160,
      maxHeightCap: 480, gap: 6, margin: 12, measuredWidth: 268, measuredHeight: 240,
    })
    expect(abovePos).toEqual({ left: 272, bottom: 106, maxHeight: 480, width: 268 })
  })

  it('centers panels on the trigger, flips to below when above is tight, and rounds coordinates consistently', () => {
    const pos = placeFlippablePopover({
      anchor: anchor(100, 700, 120, 30), viewportWidth: 1200, viewportHeight: 800,
      preferredSide: 'above', align: 'center', fallbackWidth: 340, fallbackMinSpace: 240,
      maxHeightCap: 560, gap: 9, margin: 12,
    })
    expect(pos).toEqual({ left: 12, bottom: 109, maxHeight: 560, width: 340 })
    const centered = placeFlippablePopover({
      anchor: anchor(400, 700, 121, 30), viewportWidth: 1200, viewportHeight: 800,
      preferredSide: 'above', align: 'center', fallbackWidth: 340, fallbackMinSpace: 240,
      maxHeightCap: 560, gap: 9, margin: 12,
    })
    expect(centered.left).toBe(291)
    const below = placeFlippablePopover({
      anchor: anchor(100, 250, 120, 30), viewportWidth: 1200, viewportHeight: 620,
      preferredSide: 'above', align: 'center', fallbackWidth: 340, fallbackMinSpace: 240,
      maxHeightCap: 277.4, gap: 9, margin: 12,
    })
    expect(below).toEqual({ left: 12, top: 289, maxHeight: 277, width: 340 })
  })

  it('clamps margin safely for tiny viewports', () => {
    const pos = placeFlippablePopover({
      anchor: anchor(4, 4, 8, 8), viewportWidth: 16, viewportHeight: 10,
      preferredSide: 'below', align: 'center', fallbackWidth: 200, fallbackMinSpace: 100,
      maxHeightCap: 300, gap: 6, margin: 12,
    })
    expect(pos.width).toBe(6)
    expect(pos.left).toBe(5)
    expect(pos.maxHeight).toBeGreaterThanOrEqual(0)
    expect(pos.top ?? pos.bottom).toBeGreaterThanOrEqual(5)
  })

  it('uses fallback minimum space thresholds when measured height is unavailable', () => {
    const pos = placeFlippablePopover({
      anchor: anchor(300, 210, 40, 32), viewportWidth: 1000, viewportHeight: 800,
      preferredSide: 'above', align: 'right', fallbackWidth: 328, fallbackMinSpace: 240,
      maxHeightCap: 500, gap: 9, margin: 12,
    })
    expect(pos.top).toBe(251)
  })
})
