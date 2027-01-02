import css from './SidebarQuota.module.css'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type {
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  ReactNode,
  RefObject,
} from 'react'
import { GoRowIcon } from '../GoMark.tsx'
import { themeStyle } from '../theme/tokens.ts'
import { useGoThemeTokens } from '../theme/host-scheme.ts'
import { ChevronDown, CollapseIcon, DockIcon, FloatIcon, type QuotaSurfaceSharedProps } from './usage-shared.tsx'
import {
  clampSidebarQuotaPosition,
  clampSidebarQuotaWidth,
  fitsFloatingChrome,
  resizeSidebarQuotaWidth,
  SIDEBAR_QUOTA_DEFAULT_WIDTH,
  SIDEBAR_QUOTA_MIN_WIDTH,
  SIDEBAR_QUOTA_VIEWPORT_MARGIN,
  SIDEBAR_RESIZE_DIRECTIONS,
  sidebarQuotaTopMargin,
  sidebarQuotaViewport,
  type SidebarQuotaPlacement,
  type SidebarQuotaPlacementSnapshot,
  type SidebarQuotaPoint,
  type SidebarQuotaResizeDirection,
} from './sidebar-quota-placement.ts'

interface DragSurfaceHandlers {
  onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void
  onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void
  onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void
  onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void
  onLostPointerCapture: (event: ReactPointerEvent<HTMLElement>) => void
  onDoubleClick: (event: ReactMouseEvent<HTMLElement>) => void
  onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void
}

export interface SidebarPlacementChrome {
  floating: boolean
  canFloat: boolean
  collapsed: boolean
  dragging: boolean
  toggle: () => void
  toggleCollapsed?: () => void
  toggleRef: RefObject<HTMLButtonElement | null>
  collapseRef?: RefObject<HTMLButtonElement | null>
  dragHandlers?: DragSurfaceHandlers
}

export function dragSurfaceProps(chrome: SidebarPlacementChrome | undefined, t: QuotaSurfaceSharedProps['t']) {
  if (chrome === undefined || !chrome.floating) return {}
  return {
    ...chrome.dragHandlers,
    'data-draggable': '',
    'data-dragging': chrome.dragging ? '' : undefined,
    tabIndex: 0,
    title: t('sidebarQuotaDragHandle'),
  }
}

const INTERACTIVE_CONTROL_SELECTOR = 'button, input, select, textarea, a, [role="option"], [data-no-drag]'

function isInteractiveTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(INTERACTIVE_CONTROL_SELECTOR) !== null
}

export function SidebarPlacementTitle({ iconTitle }: { iconTitle?: string }) {
  return <span className={css.sidebarBrand} title={iconTitle}>
    <GoRowIcon size={iconTitle ? 20 : 15} className={css.sidebarLogo} />
    {iconTitle ? null : <strong className={css.sidebarTitle}>OpenCode Go</strong>}
  </span>
}

export function SidebarCollapseToggle({ chrome, t }: {
  chrome?: SidebarPlacementChrome
  t: (key: string, params?: Record<string, unknown>) => string
}) {
  if (chrome === undefined || !chrome.floating || chrome.toggleCollapsed === undefined) return null
  const label = t(chrome.collapsed ? 'sidebarQuotaExpand' : 'sidebarQuotaCollapse')
  return <button ref={chrome.collapseRef} type="button" className={css.sidebarFloat}
    aria-label={label} title={label} aria-expanded={!chrome.collapsed}
    onClick={chrome.toggleCollapsed}>
    {chrome.collapsed ? <ChevronDown /> : <CollapseIcon />}
  </button>
}

export function SidebarPlacementToggle({ chrome, t }: {
  chrome?: SidebarPlacementChrome
  t: (key: string, params?: Record<string, unknown>) => string
}) {
  if (chrome === undefined || !chrome.canFloat) return null
  return <button ref={chrome.toggleRef} type="button" className={css.sidebarFloat}
    aria-label={t(chrome.floating ? 'sidebarQuotaDock' : 'sidebarQuotaFloat')}
    title={t(chrome.floating ? 'sidebarQuotaDock' : 'sidebarQuotaFloat')}
    onClick={chrome.toggle}>
    {chrome.floating ? <DockIcon /> : <FloatIcon />}
  </button>
}

interface ResizePointerHandlers {
  onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void
  onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void
  onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void
  onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void
  onLostPointerCapture: (event: ReactPointerEvent<HTMLElement>) => void
}

function SidebarWidthHandles({ t, handlers }: {
  t: (key: string, params?: Record<string, unknown>) => string
  handlers: ResizePointerHandlers
}) {
  const label = t('sidebarQuotaResizeHandle')
  return <>{SIDEBAR_RESIZE_DIRECTIONS.map(direction => <span key={direction}
    className={css.sidebarResizeHandle} data-resize={direction}
    role="separator" aria-orientation="vertical" aria-label={label}
    {...handlers} />)}</>
}

interface DragSession {
  pointerId: number
  pointerX: number
  pointerY: number
  start: SidebarQuotaPoint
  moved: boolean
}

interface WidthResizeSession {
  pointerId: number
  pointerX: number
  direction: SidebarQuotaResizeDirection
  startX: number
  startWidth: number
  deltaX: number
}

interface SidebarFloatingFrameProps {
  placement?: SidebarQuotaPlacement
  placementSnapshot?: SidebarQuotaPlacementSnapshot
  contentRef: RefObject<HTMLSpanElement | null>
  collapsed: boolean
  onToggleCollapsed: () => void
  t: (key: string, params?: Record<string, unknown>) => string
  children: (state: { dragging: boolean; dragHandlers: DragSurfaceHandlers }) => ReactNode
}

export function SidebarFloatingFrame({
  placement, placementSnapshot, contentRef, collapsed, onToggleCollapsed, t, children,
}: SidebarFloatingFrameProps) {
  const tokens = useGoThemeTokens()
  const layerRef = useRef<HTMLDivElement>(null)
  const cardRef = useRef<HTMLDivElement>(null)

  const [point, setPoint] = useState<SidebarQuotaPoint>()
  const [width, setWidth] = useState<number>(SIDEBAR_QUOTA_DEFAULT_WIDTH)
  const [layerOrigin, setLayerOrigin] = useState<SidebarQuotaPoint>({ x: 0, y: 0 })
  const [ready, setReady] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [resizingDirection, setResizingDirection] = useState<SidebarQuotaResizeDirection | null>(null)

  const pointRef = useRef<SidebarQuotaPoint | undefined>(undefined)
  const widthRef = useRef<number>(SIDEBAR_QUOTA_DEFAULT_WIDTH)
  const dragRef = useRef<DragSession | null>(null)
  const resizeRef = useRef<WidthResizeSession | null>(null)
  const pendingWidthCommit = useRef<number | undefined>(undefined)

  const storedX = placementSnapshot?.x
  const storedY = placementSnapshot?.y
  const storedWidth = placementSnapshot?.width
  const anchorX = placementSnapshot?.anchor?.x
  const anchorY = placementSnapshot?.anchor?.y

  const viewport = sidebarQuotaViewport()
  const frameTop = sidebarQuotaTopMargin()

  const commitPoint = useCallback((next: SidebarQuotaPoint): void => {
    pointRef.current = next
    setPoint(previous => previous !== undefined && previous.x === next.x && previous.y === next.y ? previous : next)
  }, [])

  const commitWidth = useCallback((next: number): void => {
    widthRef.current = next
    setWidth(previous => previous === next ? previous : next)
  }, [])

  const syncLayerOrigin = useCallback((): void => {
    const layer = layerRef.current?.getBoundingClientRect()
    if (layer === undefined) return
    setLayerOrigin(previous => previous.x === layer.left && previous.y === layer.top
      ? previous : { x: layer.left, y: layer.top })
  }, [])

  const dockForViewport = useCallback((): void => {
    dragRef.current = null
    resizeRef.current = null
    pendingWidthCommit.current = undefined
    pointRef.current = undefined
    setDragging(false)
    setResizingDirection(null)
    placement?.setMode('docked')
  }, [placement])

  const clampToViewport = useCallback((candidate: SidebarQuotaPoint, overrideWidth?: number): SidebarQuotaPoint => {
    syncLayerOrigin()
    const rect = (cardRef.current ?? contentRef.current)?.getBoundingClientRect()
    const card = {
      width: overrideWidth ?? (rect !== undefined && rect.width > 0 ? rect.width : widthRef.current),
      height: rect !== undefined && rect.height > 0 ? rect.height : collapsed ? 40 : 200,
    }
    const clamped = clampSidebarQuotaPosition(candidate, card, sidebarQuotaViewport(), sidebarQuotaTopMargin())
    commitPoint(clamped)
    return clamped
  }, [collapsed, commitPoint, contentRef, syncLayerOrigin])

  const applyWidthResize = useCallback((session: WidthResizeSession): number | undefined => {
    const currentViewport = sidebarQuotaViewport()
    const startWidth = clampSidebarQuotaWidth(session.startWidth, currentViewport)
    const next = resizeSidebarQuotaWidth(
      { x: session.startX, width: startWidth },
      session.deltaX,
      session.direction,
      currentViewport,
    )
    commitWidth(next.width)
    clampToViewport({ x: next.x, y: pointRef.current?.y ?? sidebarQuotaTopMargin() }, next.width)
    return session.deltaX !== 0 && next.width !== startWidth ? next.width : undefined
  }, [clampToViewport, commitWidth])

  const syncGeometry = useCallback((): void => {
    const currentViewport = sidebarQuotaViewport()
    const topMargin = sidebarQuotaTopMargin()
    if (!fitsFloatingChrome(currentViewport, topMargin)) {
      dockForViewport()
      return
    }
    syncLayerOrigin()
    if (resizeRef.current !== null) {
      applyWidthResize(resizeRef.current)
      return
    }
    const nextWidth = pendingWidthCommit.current
    if (nextWidth !== undefined) {
      pendingWidthCommit.current = undefined
      if (pointRef.current !== undefined) {
        const clamped = clampToViewport(pointRef.current, nextWidth)
        placement?.setGeometry(clamped, { width: nextWidth })
      }
      return
    }
    const clampedWidth = clampSidebarQuotaWidth(storedWidth ?? SIDEBAR_QUOTA_DEFAULT_WIDTH, currentViewport)
    commitWidth(clampedWidth)
    const seed = pointRef.current
      ?? (typeof storedX === 'number' && typeof storedY === 'number' ? { x: storedX, y: storedY } : undefined)
      ?? (typeof anchorX === 'number' && typeof anchorY === 'number' ? { x: anchorX, y: anchorY } : undefined)
      ?? { x: SIDEBAR_QUOTA_VIEWPORT_MARGIN, y: currentViewport.height - 220 }
    clampToViewport(seed, collapsed ? undefined : clampedWidth)
    setReady(true)
  }, [anchorX, anchorY, applyWidthResize, clampToViewport, collapsed, commitWidth, dockForViewport,
    placement, storedWidth, storedX, storedY, syncLayerOrigin])

  useLayoutEffect(() => {
    syncGeometry()
  }, [syncGeometry, viewport.width, viewport.height, frameTop, width, collapsed, resizingDirection])

  useLayoutEffect(() => {
    window.addEventListener('resize', syncGeometry)
    window.visualViewport?.addEventListener('resize', syncGeometry)
    document.addEventListener('fullscreenchange', syncGeometry)
    const cardObserver = typeof ResizeObserver === 'function' && cardRef.current !== null
      ? new ResizeObserver(syncGeometry) : undefined
    if (cardRef.current !== null) cardObserver?.observe(cardRef.current)
    return () => {
      window.removeEventListener('resize', syncGeometry)
      window.visualViewport?.removeEventListener('resize', syncGeometry)
      document.removeEventListener('fullscreenchange', syncGeometry)
      cardObserver?.disconnect()
    }
  }, [syncGeometry])

  useEffect(() => () => { dragRef.current = null; resizeRef.current = null }, [])

  const dragHandlers: DragSurfaceHandlers = {
    onPointerDown: event => {
      if (event.button !== 0 || pointRef.current === undefined || isInteractiveTarget(event.target)) return
      event.preventDefault()
      event.currentTarget.setPointerCapture?.(event.pointerId)
      dragRef.current = {
        pointerId: event.pointerId,
        pointerX: event.clientX,
        pointerY: event.clientY,
        start: clampToViewport(pointRef.current),
        moved: false,
      }
    },
    onPointerMove: event => {
      const session = dragRef.current
      if (session === null || session.pointerId !== event.pointerId) return
      const dx = event.clientX - session.pointerX
      const dy = event.clientY - session.pointerY
      if (!session.moved && dx === 0 && dy === 0) return
      session.moved = true
      setDragging(true)
      event.preventDefault()
      clampToViewport({ x: session.start.x + dx, y: session.start.y + dy })
    },
    onPointerUp: event => {
      const session = dragRef.current
      if (session === null || session.pointerId !== event.pointerId) return
      const dx = event.clientX - session.pointerX
      const dy = event.clientY - session.pointerY
      const moved = session.moved || dx !== 0 || dy !== 0
      dragRef.current = null
      setDragging(false)
      event.currentTarget.releasePointerCapture?.(event.pointerId)
      if (!moved) return
      const next = clampToViewport({ x: session.start.x + dx, y: session.start.y + dy })
      placement?.setPosition(next)
    },
    onPointerCancel: event => {
      const session = dragRef.current
      if (session === null || session.pointerId !== event.pointerId) return
      dragRef.current = null
      setDragging(false)
      clampToViewport(session.start)
    },
    onLostPointerCapture: event => {
      const session = dragRef.current
      if (session === null || session.pointerId !== event.pointerId) return
      dragRef.current = null
      setDragging(false)
      clampToViewport(session.start)
    },
    onDoubleClick: event => {
      if (isInteractiveTarget(event.target)) return
      onToggleCollapsed()
    },
    onKeyDown: event => {
      if (event.altKey || event.target !== event.currentTarget || pointRef.current === undefined) return
      const step = event.shiftKey ? 48 : 16
      let dx = 0
      let dy = 0
      if (event.key === 'ArrowLeft') dx = -step
      else if (event.key === 'ArrowRight') dx = step
      else if (event.key === 'ArrowUp') dy = -step
      else if (event.key === 'ArrowDown') dy = step
      else return
      event.preventDefault()
      const next = clampToViewport({ x: pointRef.current.x + dx, y: pointRef.current.y + dy })
      placement?.setPosition(next)
    },
  }

  const cancelResize = (session: WidthResizeSession): void => {
    resizeRef.current = null
    setResizingDirection(null)
    session.deltaX = 0
    applyWidthResize(session)
  }

  const resizeHandlers: ResizePointerHandlers = {
    onPointerDown: event => {
      if (collapsed || event.button !== 0 || resizeRef.current !== null) return
      const direction = event.currentTarget.dataset.resize as SidebarQuotaResizeDirection | undefined
      if (direction !== 'w' && direction !== 'e') return
      const rect = cardRef.current?.getBoundingClientRect()
      if (rect === undefined || rect.width <= 0) return
      event.preventDefault()
      event.stopPropagation()
      event.currentTarget.setPointerCapture?.(event.pointerId)
      resizeRef.current = {
        pointerId: event.pointerId,
        pointerX: event.clientX,
        direction,
        startX: rect.left,
        startWidth: rect.width,
        deltaX: 0,
      }
      setResizingDirection(direction)
    },
    onPointerMove: event => {
      const session = resizeRef.current
      if (session === null || session.pointerId !== event.pointerId) return
      event.preventDefault()
      session.deltaX = event.clientX - session.pointerX
      applyWidthResize(session)
    },
    onPointerUp: event => {
      const session = resizeRef.current
      if (session === null || session.pointerId !== event.pointerId) return
      session.deltaX = event.clientX - session.pointerX
      resizeRef.current = null
      setResizingDirection(null)
      event.currentTarget.releasePointerCapture?.(event.pointerId)
      const adjustedWidth = applyWidthResize(session)
      if (adjustedWidth !== undefined) pendingWidthCommit.current = adjustedWidth
    },
    onPointerCancel: event => {
      const session = resizeRef.current
      if (session === null || session.pointerId !== event.pointerId) return
      cancelResize(session)
    },
    onLostPointerCapture: event => {
      const session = resizeRef.current
      if (session === null || session.pointerId !== event.pointerId) return
      cancelResize(session)
    },
  }

  const verticalInsets = frameTop + SIDEBAR_QUOTA_VIEWPORT_MARGIN
  const top = Math.max(frameTop, point?.y ?? frameTop)
  const appliedMinWidth = Math.min(SIDEBAR_QUOTA_MIN_WIDTH, Math.max(1, viewport.width - SIDEBAR_QUOTA_VIEWPORT_MARGIN * 2))
  const cardStyle: CSSProperties & Record<`--${string}`, string> = {
    position: 'absolute',
    left: (point?.x ?? 0) - layerOrigin.x,
    top: top - layerOrigin.y,
    width: collapsed ? 'auto' : width,
    ...(collapsed ? {} : { minWidth: appliedMinWidth }),
    '--sidebar-quota-max-height': `max(0px, calc(100vh - ${verticalInsets}px))`,
    '--sidebar-quota-bottom-room': `calc(100vh - ${top + SIDEBAR_QUOTA_VIEWPORT_MARGIN}px)`,
    visibility: ready ? 'visible' : 'hidden',
    pointerEvents: 'auto',
  }

  return <div ref={layerRef} className={css.sidebarFloatLayer} style={{ pointerEvents: 'none' }}>
    <div ref={cardRef} className={css.sidebarFloatCard}
      data-collapsed={collapsed ? '' : undefined}
      data-dragging={dragging ? '' : undefined}
      data-resizing={resizingDirection ?? undefined}
      style={{ ...themeStyle(tokens), ...cardStyle }}>
      {!collapsed ? <SidebarWidthHandles t={t} handlers={resizeHandlers} /> : null}
      {children({ dragging, dragHandlers })}
    </div>
  </div>
}
