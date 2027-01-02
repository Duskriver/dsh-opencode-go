import type { RefObject } from 'react'

export interface ObservePopoverPositionOptions {
  targets?: readonly RefObject<Element | null>[]
  /** Return a scroll container whose own scroll events should not trigger repositioning. */
  ignoreScrollInside?: () => Element | null | undefined
}

/** Run `place` immediately and keep it updated on observed resizes and window resize/scroll. */
export function observePopoverPosition(place: () => void, options: ObservePopoverPositionOptions = {}): () => void {
  place()
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(place) : undefined
  for (const target of options.targets ?? []) {
    if (target.current) observer?.observe(target.current)
  }
  window.addEventListener('resize', place)
  const onScroll = (event: Event) => {
    const container = options.ignoreScrollInside?.()
    if (container && event.target instanceof Node && container.contains(event.target)) return
    place()
  }
  window.addEventListener('scroll', onScroll, true)
  return () => {
    observer?.disconnect()
    window.removeEventListener('resize', place)
    window.removeEventListener('scroll', onScroll, true)
  }
}

export function isOutsideElements(event: Event, elements: readonly (Node | null | undefined)[]): boolean {
  const target = event.target
  const node = target instanceof Node ? target : null
  return !elements.some(element => element != null && element.contains(node))
}
