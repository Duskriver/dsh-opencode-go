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

export interface FlippablePopoverInput {
  anchor: PopoverAnchorRect
  viewportWidth: number
  viewportHeight: number
  preferredSide: 'above' | 'below'
  align: 'right' | 'center'
  fallbackWidth: number
  fallbackMinSpace: number
  maxHeightCap: number
  gap: number
  margin: number
  measuredWidth?: number
  measuredHeight?: number
}

export type FlippablePopoverPosition = {
  left: number
  maxHeight: number
  width: number
} & ({ top: number; bottom?: never } | { bottom: number; top?: never })

const DEFAULT_WIDTH = 210
const DEFAULT_MARGIN = 12
const DEFAULT_GAP = 6

function clampViewportMargin(viewportWidthRaw: number, viewportHeightRaw: number, marginRaw: number) {
  const viewportWidth = Math.max(0, viewportWidthRaw)
  const viewportHeight = Math.max(0, viewportHeightRaw)
  const margin = Math.min(marginRaw, viewportWidth / 2, viewportHeight / 2)
  return { viewportWidth, viewportHeight, margin }
}

export function placeAnchoredPopover(input: {
  anchor: PopoverAnchorRect
  viewportWidth: number
  viewportHeight: number
  popoverHeight: number
  preferredWidth?: number
  margin?: number
  gap?: number
}): AnchoredPopoverPosition {
  const { viewportWidth, viewportHeight, margin } = clampViewportMargin(
    input.viewportWidth,
    input.viewportHeight,
    input.margin ?? DEFAULT_MARGIN,
  )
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

export function clampPopoverLeft(preferredLeft: number, width: number, viewportWidth: number, margin: number): number {
  return Math.max(margin, Math.min(viewportWidth - width - margin, preferredLeft))
}

export function clampPopoverTop(preferredTop: number, height: number, viewportHeight: number, margin: number): number {
  return Math.max(margin, Math.min(viewportHeight - margin - height, preferredTop))
}

/**
 * Right- or center-aligned fixed popover that prefers `preferredSide` and flips to the
 * opposite side when the preferred side is too tight. Top/bottom offsets use bottom-edge
 * anchoring when placed above and top-edge anchoring when placed below.
 */
export function placeFlippablePopover(input: FlippablePopoverInput): FlippablePopoverPosition {
  const { anchor, gap } = input
  const { viewportWidth, viewportHeight, margin } = clampViewportMargin(
    input.viewportWidth,
    input.viewportHeight,
    input.margin,
  )
  const width = input.measuredWidth !== undefined && input.measuredWidth > 0
    ? input.measuredWidth
    : Math.min(input.fallbackWidth, Math.max(0, viewportWidth - margin * 2))
  const rawLeft = input.align === 'right'
    ? anchor.right - width
    : anchor.left + anchor.width / 2 - width / 2
  const left = Math.round(clampPopoverLeft(rawLeft, width, viewportWidth, margin))
  const above = anchor.top - gap - margin
  const below = viewportHeight - anchor.bottom - gap - margin
  const preferredSpace = input.preferredSide === 'above' ? above : below
  const oppositeSpace = input.preferredSide === 'above' ? below : above
  const measuredHeight = input.measuredHeight ?? 0
  const useOpposite = measuredHeight > 0
    ? measuredHeight > preferredSpace && oppositeSpace > preferredSpace
    : preferredSpace < input.fallbackMinSpace && oppositeSpace > preferredSpace
  const sideSpace = useOpposite ? oppositeSpace : preferredSpace
  const maxHeight = Math.max(0, Math.round(Math.min(input.maxHeightCap, sideSpace)))
  const placeAbove = input.preferredSide === 'above' ? !useOpposite : useOpposite
  const sideAnchor = placeAbove
    ? { bottom: Math.round(Math.max(margin, viewportHeight - anchor.top + gap)) }
    : { top: Math.round(Math.max(margin, anchor.bottom + gap)) }
  return { left, ...sideAnchor, maxHeight, width }
}
