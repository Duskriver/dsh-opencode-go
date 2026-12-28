import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'
import type { Group, ModuleId } from '../../../shared/quota-layout.ts'

type MarkerBox = { x: number; y: number; w: number; h: number; axis: 'x' | 'y' }

type ActivePlan = {
  rtl: boolean
  containerRect: DOMRect
  startOriginX: number
  startOriginY: number
  fromIndex: number
  stationary: Array<{ id: ModuleId; midpoint: number }>
  slotMarkers: Array<MarkerBox | null>
  activeSlot: number | null
  insertBeforeId?: ModuleId | null
}

type DragSession = {
  id: ModuleId
  group: Group
  axis: 'x' | 'y'
  pointerId: number
  startX: number
  startY: number
  lastX: number
  lastY: number
  itemEl: HTMLElement
  containerEl: HTMLElement
  plan?: ActivePlan
}

export type UseAxisDragOptions = {
  disabled: boolean
  layoutKey: string
  canvasRef: RefObject<HTMLDivElement | null>
  cardRef: RefObject<HTMLDivElement | null>
  markerRef: RefObject<HTMLDivElement | null>
  visibleCount: (group: Group) => number
  onSelect: (id: ModuleId) => void
  onDropSlot: (from: ModuleId, group: Group, insertBeforeId: ModuleId | null) => void
  onCancel: () => void
  onDragActiveChange?: (active: boolean) => void
}

const DRAG_THRESHOLD_PX = 5

const reducedMotion = () => (
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  && window.matchMedia('(prefers-reduced-motion: reduce)').matches
)

function getContentOrigin(el: HTMLElement | null): { x: number; y: number } {
  if (!el) return { x: 0, y: 0 }
  const rect = el.getBoundingClientRect()
  return {
    x: rect.left + el.clientLeft - el.scrollLeft,
    y: rect.top + el.clientTop - el.scrollTop,
  }
}

function horizontalMarkerX(
  prev: DOMRect | undefined,
  next: DOMRect | undefined,
  rtl: boolean,
  movingForward: boolean,
): number {
  if (!prev) return rtl ? next!.right + 3 : next!.left - 3
  if (!next) return rtl ? prev.left - 3 : prev.right + 3
  const prevEdge = rtl ? prev.left : prev.right
  const nextEdge = rtl ? next.right : next.left
  const gap = rtl ? prevEdge - nextEdge : nextEdge - prevEdge
  if (gap > 18) {
    return movingForward
      ? (rtl ? nextEdge + 4 : nextEdge - 4)
      : (rtl ? prevEdge - 4 : prevEdge + 4)
  }
  return (prevEdge + nextEdge) / 2
}

function buildSlotMarkers(
  items: ReadonlyArray<{ id: ModuleId; rect: DOMRect }>,
  fromIndex: number,
  containerRect: DOMRect,
  axis: 'x' | 'y',
  rtl: boolean,
  offsetX: number,
  offsetY: number,
): Array<MarkerBox | null> {
  return items.map((_, targetSlot) => {
    if (targetSlot === fromIndex) return null
    const rawGap = targetSlot > fromIndex ? targetSlot + 1 : targetSlot
    if (axis === 'y') {
      const y = rawGap === 0 ? items[0]!.rect.top - 5
        : rawGap === items.length ? items[items.length - 1]!.rect.bottom + 5
          : (items[rawGap - 1]!.rect.bottom + items[rawGap]!.rect.top) / 2
      return { x: containerRect.left - offsetX, y: y - offsetY, w: containerRect.width, h: 2, axis: 'y' }
    }
    const x = horizontalMarkerX(items[rawGap - 1]?.rect, items[rawGap]?.rect, rtl, rawGap > fromIndex)
    const refRect = items[Math.min(rawGap, items.length - 1)]!.rect
    return { x: x - offsetX, y: refRect.top - 2 - offsetY, w: 2, h: refRect.height + 4, axis: 'x' }
  })
}

export function useAxisDrag(options: UseAxisDragOptions) {
  const { disabled, layoutKey, canvasRef, cardRef, markerRef } = options
  const [draggingId, setDraggingId] = useState<ModuleId | null>(null)
  const sessionRef = useRef<DragSession | null>(null)
  const suppressClickRef = useRef(false)
  const flipRectsRef = useRef<Map<string, DOMRect>>(new Map())
  const callbacksRef = useRef(options)
  callbacksRef.current = options

  const captureFlipRects = useCallback(() => {
    const cardEl = !reducedMotion() ? cardRef.current : null
    const map = new Map<string, DOMRect>()
    if (cardEl) {
      for (const node of cardEl.querySelectorAll<HTMLElement>('[data-drag-item]')) {
        if (node.dataset.dragItem) map.set(node.dataset.dragItem, node.getBoundingClientRect())
      }
    }
    flipRectsRef.current = map
  }, [cardRef])

  useLayoutEffect(() => {
    const previous = flipRectsRef.current
    const cardEl = previous.size && !reducedMotion() ? cardRef.current : null
    if (cardEl) {
      for (const node of cardEl.querySelectorAll<HTMLElement>('[data-drag-item]')) {
        const before = node.dataset.dragItem ? previous.get(node.dataset.dragItem) : undefined
        if (!before) continue
        const after = node.getBoundingClientRect()
        const dx = before.left - after.left
        const dy = before.top - after.top
        if ((Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) && typeof node.animate === 'function') {
          node.animate([{ translate: `${dx}px ${dy}px` }, { translate: '0 0' }], { duration: 190, easing: 'cubic-bezier(0.2, 0, 0, 1)' })
        }
      }
    }
    previous.clear()
  }, [cardRef, layoutKey])

  const paintMarker = useCallback((box: MarkerBox | null) => {
    const el = markerRef.current
    if (!el) return
    if (!box) { el.style.display = 'none'; return }
    el.dataset.axis = box.axis
    el.style.display = 'block'
    el.style.left = `${box.x}px`
    el.style.top = `${box.y}px`
    el.style.width = `${box.w}px`
    el.style.height = `${box.h}px`
  }, [markerRef])

  const endDrag = useCallback((commitDrop: boolean, cancelled = false) => {
    const session = sessionRef.current
    if (!session) return
    sessionRef.current = null
    if (!session.plan) return
    paintMarker(null)
    if (typeof session.itemEl.hasPointerCapture === 'function' && session.itemEl.hasPointerCapture(session.pointerId)) {
      try { session.itemEl.releasePointerCapture(session.pointerId) } catch { /* ignore */ }
    }
    if (commitDrop && session.plan.insertBeforeId !== undefined) {
      captureFlipRects()
      session.itemEl.style.transform = ''
      callbacksRef.current.onDropSlot(session.id, session.group, session.plan.insertBeforeId)
    } else {
      session.itemEl.style.transform = ''
      if (cancelled) callbacksRef.current.onCancel()
    }
    callbacksRef.current.onDragActiveChange?.(false)
    suppressClickRef.current = true
    setTimeout(() => { suppressClickRef.current = false }, 0)
    setDraggingId(null)
  }, [captureFlipRects, paintMarker])

  useEffect(() => { if (disabled) endDrag(false) }, [disabled, endDrag])

  const updateDragPosition = useCallback((clientX: number, clientY: number) => {
    const session = sessionRef.current
    if (!session) return
    const rawDx = clientX - session.startX
    const rawDy = clientY - session.startY
    if (!session.plan) {
      if (Math.hypot(rawDx, rawDy) < DRAG_THRESHOLD_PX) return
      const nodes = Array.from(session.containerEl.querySelectorAll<HTMLElement>(`[data-drag-item][data-drag-group="${session.group}"]`))
      const items = nodes
        .map(el => ({ id: el.dataset.dragItem as ModuleId | undefined, rect: el.getBoundingClientRect() }))
        .filter((entry): entry is { id: ModuleId; rect: DOMRect } => Boolean(entry.id))
      const fromIndex = items.findIndex(item => item.id === session.id)
      const containerRect = session.containerEl.getBoundingClientRect()
      const rtl = session.axis === 'x' && getComputedStyle(session.containerEl).direction === 'rtl'
      const origin = getContentOrigin(canvasRef.current)
      session.plan = {
        rtl, containerRect, fromIndex,
        startOriginX: origin.x,
        startOriginY: origin.y,
        activeSlot: null,
        stationary: items.filter((_, i) => i !== fromIndex).map(({ id, rect }) => ({
          id, midpoint: session.axis === 'y' ? rect.top + rect.height / 2 : rect.left + rect.width / 2,
        })),
        slotMarkers: fromIndex >= 0 && items.length > 1
          ? buildSlotMarkers(items, fromIndex, containerRect, session.axis, rtl, origin.x, origin.y) : [],
      }
      callbacksRef.current.onDragActiveChange?.(true)
      callbacksRef.current.onSelect(session.id)
      setDraggingId(session.id)
      if (typeof session.itemEl.setPointerCapture === 'function') {
        try { session.itemEl.setPointerCapture(session.pointerId) } catch { /* ignore */ }
      }
    }

    const plan = session.plan
    const origin = getContentOrigin(canvasRef.current)
    const scrollDx = plan.startOriginX - origin.x
    const scrollDy = plan.startOriginY - origin.y
    session.itemEl.style.transform = `translate3d(${rawDx + scrollDx}px, ${rawDy + scrollDy}px, 0) scale(1.015)`
    if (plan.fromIndex < 0 || !plan.stationary.length) {
      plan.insertBeforeId = undefined
      if (plan.activeSlot !== null) { plan.activeSlot = null; paintMarker(null) }
      return
    }
    const pos = session.axis === 'y'
      ? Math.max(plan.containerRect.top, Math.min(plan.containerRect.bottom, clientY + scrollDy))
      : Math.max(plan.containerRect.left, Math.min(plan.containerRect.right, clientX + scrollDx))
    let targetSlot = plan.stationary.length
    for (let i = 0; i < plan.stationary.length; i++) {
      if (plan.rtl ? pos > plan.stationary[i]!.midpoint : pos < plan.stationary[i]!.midpoint) {
        targetSlot = i
        break
      }
    }
    if (targetSlot === plan.fromIndex) {
      plan.insertBeforeId = undefined
      if (plan.activeSlot !== null) { plan.activeSlot = null; paintMarker(null) }
      return
    }
    plan.insertBeforeId = targetSlot < plan.stationary.length ? plan.stationary[targetSlot]!.id : null
    if (plan.activeSlot !== targetSlot) {
      plan.activeSlot = targetSlot
      paintMarker(plan.slotMarkers[targetSlot] ?? null)
    }
  }, [canvasRef, paintMarker])

  useEffect(() => {
    const match = (event: PointerEvent) => sessionRef.current?.pointerId === event.pointerId
    const onMove = (e: PointerEvent) => {
      if (!match(e)) return
      const session = sessionRef.current!
      session.lastX = e.clientX
      session.lastY = e.clientY
      updateDragPosition(e.clientX, e.clientY)
    }
    const onScroll = (e: Event) => {
      const session = sessionRef.current
      if (!session?.plan) return
      const target = e.target
      if (target !== window && target !== document && (!(target instanceof Node) || !target.contains(session.itemEl))) return
      updateDragPosition(session.lastX, session.lastY)
    }
    const onUp = (e: PointerEvent) => { if (match(e)) endDrag(true) }
    const onCancel = (e: PointerEvent) => { if (match(e)) endDrag(false, true) }
    const onKey = (e: KeyboardEvent) => {
      if (sessionRef.current?.plan && e.key === 'Escape') {
        e.preventDefault(); e.stopPropagation(); endDrag(false, true)
      }
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [endDrag, updateDragPosition])

  const startPointerDrag = useCallback((event: ReactPointerEvent<HTMLElement>, id: ModuleId, group: Group) => {
    if (disabled || event.button !== 0 || sessionRef.current) return
    if ((event.target as Element).closest('[data-no-drag]')) return
    const itemEl = event.currentTarget
    const containerEl = itemEl.closest<HTMLElement>(`[data-drag-container="${group}"]`) ?? itemEl.parentElement
    if (!containerEl || callbacksRef.current.visibleCount(group) <= 1) return
    sessionRef.current = {
      id, group, axis: group === 'blocks' ? 'y' : 'x', pointerId: event.pointerId,
      startX: event.clientX, startY: event.clientY, lastX: event.clientX, lastY: event.clientY, itemEl, containerEl,
    }
  }, [disabled])

  return { draggingId, startPointerDrag, suppressClickRef, captureFlipRects }
}
