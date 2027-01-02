export interface PopoverAnchorRect {
  top: number
  bottom: number
  left: number
  right: number
  width: number
}

export interface AnchoredPopoverPosition {
  left: number
  top: number
  maxHeight: number
  width: number
}

const DEFAULT_WIDTH = 210
const DEFAULT_MARGIN = 12
const DEFAULT_GAP = 6

export function placeAnchoredPopover(input: {
  anchor: PopoverAnchorRect
  viewportWidth: number
  viewportHeight: number
  popoverHeight: number
  preferredWidth?: number
  margin?: number
  gap?: number
}): AnchoredPopoverPosition {
  const viewportWidth = Math.max(0, input.viewportWidth)
  const viewportHeight = Math.max(0, input.viewportHeight)
  const margin = Math.min(input.margin ?? DEFAULT_MARGIN, viewportWidth / 2, viewportHeight / 2)
  const gap = input.gap ?? DEFAULT_GAP
  const width = Math.floor(Math.min(input.preferredWidth ?? DEFAULT_WIDTH, Math.max(0, viewportWidth - margin * 2)))
  const maxLeft = Math.max(margin, viewportWidth - margin - width)
  const left = Math.round(Math.min(maxLeft, Math.max(margin, input.anchor.right - width)))

  const maxViewportHeight = Math.max(0, viewportHeight - margin * 2)
  const belowSpace = Math.max(0, viewportHeight - margin - (input.anchor.bottom + gap))
  const aboveSpace = Math.max(0, input.anchor.top - gap - margin)
  const naturalHeight = Math.max(0, input.popoverHeight)
  const placeAbove = naturalHeight > belowSpace && aboveSpace > belowSpace
  const maxHeight = Math.floor(Math.min(maxViewportHeight, placeAbove ? aboveSpace : belowSpace))
  const renderedHeight = Math.min(naturalHeight, maxHeight)
  const rawTop = placeAbove ? input.anchor.top - gap - renderedHeight : input.anchor.bottom + gap
  const maxTop = Math.max(margin, viewportHeight - margin - renderedHeight)
  const top = Math.round(Math.min(maxTop, Math.max(margin, rawTop)))

  return { left, top, maxHeight, width }
}
