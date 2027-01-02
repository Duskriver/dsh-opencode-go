import { describe, expect, it } from 'vitest'
import { placeAnchoredPopover, type PopoverAnchorRect } from '../../src/client/settings/popover-position.ts'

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
