import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'
import type { Group, ModuleId } from '../../../shared/quota-layout.ts'

export type DragMarker = {
  x: number
  y: number
  w: number
  h: number
  axis: 'x' | 'y'
}

export type DragVisual = {
  id: ModuleId
  group: Group
  dx: number
  dy: number
  marker?: DragMarker
}

type RectBox = {
  left: number
  right: number
  top: number
  bottom: number
  width: number
  height: number
}

type SnapshotItem = {
  id: ModuleId
  rect: RectBox
}

type DragSession = {
  id: ModuleId
  group: Group
  axis: 'x' | 'y'
  pointerId: number
  startX: number
  startY: number
  itemEl: HTMLElement
  containerEl: HTMLElement
  scrollEl: HTMLElement | null
  startScrollLeft: number
  startScrollTop: number
  active: boolean
  rtl: boolean
  containerRect: RectBox | null
  initialItems: SnapshotItem[]
  fromIndex: number
  insertBeforeId?: ModuleId | null
}

const DRAG_THRESHOLD_PX = 5

function reducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function copyRect(rect: DOMRect): RectBox {
  return {
    left: rect.left,
    right: rect.right,
    top: rect.top,
    bottom: rect.bottom,
    width: rect.width,
    height: rect.height,
  }
}

function shiftRect(rect: RectBox, scrollDx: number, scrollDy: number): RectBox {
  return {
    left: rect.left - scrollDx,
    right: rect.right - scrollDx,
    top: rect.top - scrollDy,
    bottom: rect.bottom - scrollDy,
    width: rect.width,
    height: rect.height,
  }
}

export function useAxisDrag({
  disabled,
  layoutKey,
  shellRef,
  cardRef,
  visibleCount,
  onSelect,
  onDropSlot,
  onCancel,
  onDragActiveChange,
}: {
  disabled: boolean
  layoutKey: string
  shellRef: RefObject<HTMLDivElement | null>
  cardRef: RefObject<HTMLDivElement | null>
  visibleCount: (group: Group) => number
  onSelect: (id: ModuleId) => void
  onDropSlot: (from: ModuleId, group: Group, insertBeforeId: ModuleId | null) => void
  onCancel: () => void
  onDragActiveChange?: (active: boolean) => void
}) {
  const [dragVisual, setDragVisual] = useState<DragVisual | null>(null)
  const sessionRef = useRef<DragSession | null>(null)
  const suppressClickRef = useRef(false)
  const flipRectsRef = useRef<Map<string, DOMRect>>(new Map())

  const captureFlipRects = useCallback(() => {
    if (reducedMotion()) {
      flipRectsRef.current.clear()
      return
    }
    const cardEl = cardRef.current
    if (!cardEl) return
    const map = new Map<string, DOMRect>()
    for (const node of cardEl.querySelectorAll<HTMLElement>('[data-drag-item]')) {
      const id = node.dataset.dragItem
      if (id) map.set(id, node.getBoundingClientRect())
    }
    flipRectsRef.current = map
  }, [cardRef])

  useLayoutEffect(() => {
    const previous = flipRectsRef.current
    if (!previous.size || reducedMotion()) {
      previous.clear()
      return
    }
    const cardEl = cardRef.current
    if (!cardEl) {
      previous.clear()
      return
    }
    for (const node of cardEl.querySelectorAll<HTMLElement>('[data-drag-item]')) {
      const id = node.dataset.dragItem
      if (!id) continue
      const before = previous.get(id)
      if (!before) continue
      const after = node.getBoundingClientRect()
      const dx = before.left - after.left
      const dy = before.top - after.top
      if ((Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) && typeof node.animate === 'function') {
        node.animate(
          [{ translate: `${dx}px ${dy}px` }, { translate: '0 0' }],
          { duration: 190, easing: 'cubic-bezier(0.2, 0, 0, 1)' },
        )
      }
    }
    previous.clear()
  }, [cardRef, layoutKey])

  const endDrag = useCallback((commitDrop: boolean, cancelled = false) => {
    const session = sessionRef.current
    if (!session) return
    sessionRef.current = null
    if (session.active) {
      onDragActiveChange?.(false)
      if (typeof session.itemEl.hasPointerCapture === 'function' && session.itemEl.hasPointerCapture(session.pointerId)) {
        try { session.itemEl.releasePointerCapture(session.pointerId) } catch { /* ignore */ }
      }
      if (commitDrop && session.insertBeforeId !== undefined) {
        onDropSlot(session.id, session.group, session.insertBeforeId)
      } else if (cancelled) {
        onCancel()
      }
      suppressClickRef.current = true
      setTimeout(() => { suppressClickRef.current = false }, 0)
    }
    setDragVisual(null)
  }, [onCancel, onDragActiveChange, onDropSlot])

  const updateDragPosition = useCallback((clientX: number, clientY: number) => {
    const session = sessionRef.current
    if (!session) return
    const rawDx = clientX - session.startX
    const rawDy = clientY - session.startY
    if (!session.active) {
      if (Math.hypot(rawDx, rawDy) < DRAG_THRESHOLD_PX) return
      // Snapshot the untransformed layout once before the lifted transform is applied.
      const siblingNodes = Array.from(
        session.containerEl.querySelectorAll<HTMLElement>(`[data-drag-item][data-drag-group="${session.group}"]`),
      )
      session.initialItems = siblingNodes
        .map(el => ({ id: el.dataset.dragItem as ModuleId | undefined, rect: copyRect(el.getBoundingClientRect()) }))
        .filter((entry): entry is SnapshotItem => Boolean(entry.id))
      session.fromIndex = session.initialItems.findIndex(item => item.id === session.id)
      session.containerRect = copyRect(session.containerEl.getBoundingClientRect())
      session.rtl = session.axis === 'x' && getComputedStyle(session.containerEl).direction === 'rtl'
      session.scrollEl = session.containerEl.closest<HTMLElement>('[data-drag-scroll]')
      session.startScrollLeft = session.scrollEl?.scrollLeft ?? 0
      session.startScrollTop = session.scrollEl?.scrollTop ?? 0
      session.active = true
      onDragActiveChange?.(true)
      onSelect(session.id)
      if (typeof session.itemEl.setPointerCapture === 'function') {
        try { session.itemEl.setPointerCapture(session.pointerId) } catch { /* ignore */ }
      }
    }

    const scrollDx = (session.scrollEl?.scrollLeft ?? 0) - session.startScrollLeft
    const scrollDy = (session.scrollEl?.scrollTop ?? 0) - session.startScrollTop
    const dx = rawDx + scrollDx
    const dy = rawDy + scrollDy
    const { fromIndex, containerRect: baseContainer, rtl } = session
    if (fromIndex < 0 || session.initialItems.length <= 1 || baseContainer === null) {
      session.insertBeforeId = undefined
      setDragVisual({ id: session.id, group: session.group, dx, dy })
      return
    }

    const items = session.initialItems.map(item => ({ id: item.id, rect: shiftRect(item.rect, scrollDx, scrollDy) }))
    const stationary = items.filter((_, index) => index !== fromIndex)
    const containerRect = shiftRect(baseContainer, scrollDx, scrollDy)
    const pos = session.axis === 'y'
      ? Math.max(containerRect.top, Math.min(containerRect.bottom, clientY))
      : Math.max(containerRect.left, Math.min(containerRect.right, clientX))

    let targetSlot = stationary.length
    for (let i = 0; i < stationary.length; i++) {
      const rect = stationary[i]!.rect
      const midpoint = session.axis === 'y' ? rect.top + rect.height / 2 : rect.left + rect.width / 2
      if (rtl ? pos > midpoint : pos < midpoint) {
        targetSlot = i
        break
      }
    }

    if (targetSlot === fromIndex) {
      session.insertBeforeId = undefined
      setDragVisual({ id: session.id, group: session.group, dx, dy })
      return
    }

    session.insertBeforeId = targetSlot < stationary.length ? stationary[targetSlot]!.id : null
    const rawGap = targetSlot > fromIndex ? targetSlot + 1 : targetSlot
    const shellRect = shellRef.current?.getBoundingClientRect()
    const offsetX = shellRect?.left ?? 0
    const offsetY = shellRect?.top ?? 0
    let marker: DragMarker
    if (session.axis === 'y') {
      const y = rawGap === 0
        ? items[0]!.rect.top - 5
        : rawGap === items.length
          ? items[items.length - 1]!.rect.bottom + 5
          : (items[rawGap - 1]!.rect.bottom + items[rawGap]!.rect.top) / 2
      marker = { x: containerRect.left - offsetX, y: y - offsetY, w: containerRect.width, h: 2, axis: 'y' }
    } else {
      let x: number
      if (rawGap === 0) {
        x = rtl ? items[0]!.rect.right + 3 : items[0]!.rect.left - 3
      } else if (rawGap === items.length) {
        const last = items[items.length - 1]!.rect
        x = rtl ? last.left - 3 : last.right + 3
      } else {
        const prev = items[rawGap - 1]!.rect
        const next = items[rawGap]!.rect
        const gap = rtl ? prev.left - next.right : next.left - prev.right
        if (gap > 18) {
          x = rawGap > fromIndex
            ? (rtl ? next.right + 4 : next.left - 4)
            : (rtl ? prev.left - 4 : prev.right + 4)
        } else {
          x = rtl ? (next.right + prev.left) / 2 : (prev.right + next.left) / 2
        }
      }
      const refRect = items[Math.min(rawGap, items.length - 1)]!.rect
      marker = { x: x - offsetX, y: refRect.top - 2 - offsetY, w: 2, h: refRect.height + 4, axis: 'x' }
    }
    setDragVisual({ id: session.id, group: session.group, dx, dy, marker })
  }, [onDragActiveChange, onSelect, shellRef])

  useEffect(() => {
    const onPointerMove = (event: PointerEvent) => {
      const session = sessionRef.current
      if (!session || event.pointerId !== session.pointerId) return
      updateDragPosition(event.clientX, event.clientY)
    }
    const onPointerUp = (event: PointerEvent) => {
      const session = sessionRef.current
      if (!session || event.pointerId !== session.pointerId) return
      endDrag(true)
    }
    const onPointerCancel = (event: PointerEvent) => {
      const session = sessionRef.current
      if (!session || event.pointerId !== session.pointerId) return
      endDrag(false, true)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      const session = sessionRef.current
      if (session?.active && event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        endDrag(false, true)
      }
    }
    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerCancel)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerCancel)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [endDrag, updateDragPosition])

  const startPointerDrag = useCallback((event: ReactPointerEvent<HTMLElement>, id: ModuleId, group: Group) => {
    if (disabled || event.button !== 0 || sessionRef.current) return
    if ((event.target as Element).closest('[data-no-drag]')) return
    const itemEl = event.currentTarget
    const containerEl = itemEl.closest<HTMLElement>(`[data-drag-container="${group}"]`) ?? itemEl.parentElement
    if (!containerEl || visibleCount(group) <= 1) return
    sessionRef.current = {
      id,
      group,
      axis: group === 'blocks' ? 'y' : 'x',
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      itemEl,
      containerEl,
      scrollEl: null,
      startScrollLeft: 0,
      startScrollTop: 0,
      active: false,
      rtl: false,
      containerRect: null,
      initialItems: [],
      fromIndex: -1,
    }
  }, [disabled, visibleCount])

  const dragItemStyle = useCallback((id: ModuleId): CSSProperties | undefined => (
    dragVisual?.id === id
      ? { transform: `translate3d(${dragVisual.dx}px, ${dragVisual.dy}px, 0) scale(1.015)` }
      : undefined
  ), [dragVisual])

  return {
    dragVisual,
    startPointerDrag,
    endDrag,
    dragItemStyle,
    suppressClickRef,
    captureFlipRects,
  }
}
