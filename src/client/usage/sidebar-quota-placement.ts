import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'

export const SIDEBAR_QUOTA_PLACEMENT_STORAGE_KEY = 'dsh-opencode-go:sidebar-quota-placement:v1'

export const SIDEBAR_QUOTA_VIEWPORT_MARGIN = 12

export const SIDEBAR_QUOTA_DEFAULT_WIDTH = 320

export const SIDEBAR_QUOTA_MIN_WIDTH = 260
export const SIDEBAR_QUOTA_MAX_WIDTH = 480

export type SidebarQuotaPlacementMode = 'docked' | 'floating'

export type SidebarQuotaResizeDirection = 'e' | 'w'

export const SIDEBAR_RESIZE_DIRECTIONS: readonly SidebarQuotaResizeDirection[] = ['w', 'e']

export interface SidebarQuotaPoint {
  x: number
  y: number
}

export interface SidebarQuotaStoredPlacement {
  mode: SidebarQuotaPlacementMode
  x?: number
  y?: number
  width?: number
  collapsed?: boolean
}

export interface SidebarQuotaPlacementSnapshot extends SidebarQuotaStoredPlacement {
  overlayReady: boolean
  focusToken: number
  anchor?: SidebarQuotaPoint
}

export interface SidebarQuotaPlacement {
  getSnapshot(): SidebarQuotaPlacementSnapshot
  subscribe(listener: () => void): () => void
  setMode(mode: SidebarQuotaPlacementMode, anchor?: SidebarQuotaPoint): void
  setPosition(point: SidebarQuotaPoint): void
  setGeometry(point: SidebarQuotaPoint, size: { width?: number }): void
  setCollapsed(collapsed: boolean): void
  setOverlayReady(ready: boolean): void
}

function finiteCoordinate(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

export function parseSidebarQuotaPlacement(value: unknown): SidebarQuotaStoredPlacement {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return { mode: 'docked' }
  const row = value as Record<string, unknown>
  const mode: SidebarQuotaPlacementMode = row.mode === 'floating' ? 'floating' : 'docked'
  const placement: SidebarQuotaStoredPlacement = { mode }
  if (finiteCoordinate(row.x) && finiteCoordinate(row.y)) {
    placement.x = Math.round(row.x)
    placement.y = Math.round(row.y)
  }
  if (finiteCoordinate(row.width) && row.width > 0) placement.width = Math.round(row.width)
  if (row.collapsed === true) placement.collapsed = true
  return placement
}

export function readSidebarQuotaPlacement(storage?: Pick<Storage, 'getItem'>): SidebarQuotaStoredPlacement {
  const target = storage ?? (typeof localStorage === 'undefined' ? undefined : localStorage)
  if (target === undefined) return { mode: 'docked' }
  try {
    const raw = target.getItem(SIDEBAR_QUOTA_PLACEMENT_STORAGE_KEY)
    return raw === null ? { mode: 'docked' } : parseSidebarQuotaPlacement(JSON.parse(raw))
  } catch {
    return { mode: 'docked' }
  }
}

export function writeSidebarQuotaPlacement(
  value: SidebarQuotaStoredPlacement,
  storage?: Pick<Storage, 'setItem'>,
): void {
  const target = storage ?? (typeof localStorage === 'undefined' ? undefined : localStorage)
  if (target === undefined) return
  const next: SidebarQuotaStoredPlacement = {
    mode: value.mode,
    ...(finiteCoordinate(value.x) && finiteCoordinate(value.y)
      ? { x: Math.round(value.x), y: Math.round(value.y) } : {}),
    ...(finiteCoordinate(value.width) && value.width > 0 ? { width: Math.round(value.width) } : {}),
    ...(value.collapsed === true ? { collapsed: true } : {}),
  }
  try { target.setItem(SIDEBAR_QUOTA_PLACEMENT_STORAGE_KEY, JSON.stringify(next)) } catch {}
}

export function sidebarQuotaTopMargin(
  margin: number = SIDEBAR_QUOTA_VIEWPORT_MARGIN,
  doc?: Document,
): number {
  const root: Element | undefined = doc !== undefined
    ? doc.documentElement
    : typeof document === 'undefined' ? undefined : document.documentElement
  if (root === undefined || root === null) return margin
  const styles = typeof getComputedStyle === 'function' ? getComputedStyle(root) : undefined
  const clearance = Number.parseFloat(styles?.getPropertyValue('--dsh-frame-top-clearance') ?? '')
  if (!Number.isFinite(clearance)) return margin
  return Math.ceil(Math.max(margin, (root.hasAttribute('data-fullscreen') ? 0 : clearance) + 20))
}

export interface SidebarQuotaCardSize {
  width: number
  height: number
}

export interface SidebarQuotaViewport {
  width: number
  height: number
}

export const MIN_FLOATING_CHROME: SidebarQuotaCardSize = { width: 110, height: 78 }

export function sidebarQuotaViewport(): SidebarQuotaViewport {
  return {
    width: typeof window === 'undefined' ? 1024 : window.innerWidth || 1024,
    height: typeof window === 'undefined' ? 768 : window.innerHeight || 768,
  }
}

export function fitsFloatingChrome(
  viewport: SidebarQuotaViewport,
  topMargin: number = SIDEBAR_QUOTA_VIEWPORT_MARGIN,
  margin: number = SIDEBAR_QUOTA_VIEWPORT_MARGIN,
): boolean {
  return viewport.width - margin * 2 >= MIN_FLOATING_CHROME.width
    && viewport.height - topMargin - margin >= MIN_FLOATING_CHROME.height
}

export function clampSidebarQuotaPosition(
  point: SidebarQuotaPoint,
  card: SidebarQuotaCardSize,
  viewport: SidebarQuotaViewport,
  topMargin: number = SIDEBAR_QUOTA_VIEWPORT_MARGIN,
  margin: number = SIDEBAR_QUOTA_VIEWPORT_MARGIN,
): SidebarQuotaPoint {
  const width = Math.max(0, finiteCoordinate(card.width) ? card.width : 0)
  const height = Math.max(0, finiteCoordinate(card.height) ? card.height : 0)
  const minX = Math.ceil(margin)
  const minY = Math.ceil(topMargin)
  const maxX = Math.max(minX, Math.floor(viewport.width - width - margin))
  const maxY = Math.max(minY, Math.floor(viewport.height - height - margin))
  return {
    x: Math.min(maxX, Math.max(minX, Math.round(point.x))),
    y: Math.min(maxY, Math.max(minY, Math.round(point.y))),
  }
}

export function clampSidebarQuotaWidth(
  width: number,
  viewport: SidebarQuotaViewport,
  margin: number = SIDEBAR_QUOTA_VIEWPORT_MARGIN,
): number {
  const availableWidth = Math.max(1, viewport.width - margin * 2)
  const minWidth = Math.min(SIDEBAR_QUOTA_MIN_WIDTH, availableWidth)
  const maxWidth = Math.min(SIDEBAR_QUOTA_MAX_WIDTH, availableWidth)
  const candidate = finiteCoordinate(width) && width > 0 ? width : SIDEBAR_QUOTA_DEFAULT_WIDTH
  return Math.round(Math.min(maxWidth, Math.max(minWidth, candidate)))
}

export function resizeSidebarQuotaWidth(
  start: { x: number; width: number },
  deltaX: number,
  direction: SidebarQuotaResizeDirection,
  viewport: SidebarQuotaViewport,
  margin: number = SIDEBAR_QUOTA_VIEWPORT_MARGIN,
): { x: number; width: number } {
  const availableWidth = Math.max(1, viewport.width - margin * 2)
  const minWidth = Math.min(SIDEBAR_QUOTA_MIN_WIDTH, availableWidth)
  const maxWidth = Math.min(SIDEBAR_QUOTA_MAX_WIDTH, availableWidth)
  let left = start.x
  let right = start.x + start.width
  if (direction === 'w') {
    const minLeft = Math.max(margin, right - maxWidth)
    const maxLeft = Math.max(minLeft, right - minWidth)
    left = Math.min(maxLeft, Math.max(minLeft, start.x + deltaX))
  } else {
    const maxRight = Math.min(viewport.width - margin, left + maxWidth)
    const minRight = Math.min(maxRight, left + minWidth)
    right = Math.max(minRight, Math.min(maxRight, start.x + start.width + deltaX))
  }
  return {
    x: Math.round(left),
    width: Math.round(right - left),
  }
}

export function createSidebarQuotaPlacement(
  storage?: Pick<Storage, 'getItem' | 'setItem'>,
  initial: SidebarQuotaStoredPlacement = readSidebarQuotaPlacement(storage),
): SidebarQuotaPlacement {
  const store = createSnapshotStore<SidebarQuotaPlacementSnapshot>({
    ...initial,
    overlayReady: false,
    focusToken: 0,
  })
  const save = (value: SidebarQuotaPlacementSnapshot): void => {
    writeSidebarQuotaPlacement(value, storage)
  }
  return {
    getSnapshot: store.getSnapshot,
    subscribe: store.subscribe,
    setMode(mode, anchor) {
      const current = store.getSnapshot()
      if (current.mode === mode) return
      store.set({
        ...current,
        mode,
        focusToken: current.focusToken + 1,
        ...(mode === 'floating' && anchor !== undefined
          ? {
            anchor,
            ...(typeof current.x === 'number' && typeof current.y === 'number'
              ? {} : { x: Math.round(anchor.x), y: Math.round(anchor.y) }),
          } : {}),
      })
      save(store.getSnapshot())
    },
    setPosition(point) {
      if (!finiteCoordinate(point.x) || !finiteCoordinate(point.y)) return
      const current = store.getSnapshot()
      const next = { ...current, x: Math.round(point.x), y: Math.round(point.y) }
      if (next.x === current.x && next.y === current.y) return
      store.set(next)
      save(next)
    },
    setGeometry(point, size) {
      if (!finiteCoordinate(point.x) || !finiteCoordinate(point.y)) return
      if (size.width !== undefined && (!finiteCoordinate(size.width) || size.width <= 0)) return
      const current = store.getSnapshot()
      const next = {
        ...current,
        x: Math.round(point.x),
        y: Math.round(point.y),
        ...(size.width !== undefined ? { width: Math.round(size.width) } : {}),
      }
      if (next.x === current.x && next.y === current.y && next.width === current.width) return
      store.set(next)
      save(next)
    },
    setCollapsed(collapsed) {
      const current = store.getSnapshot()
      const currentCollapsed = current.collapsed === true
      if (currentCollapsed === collapsed) return
      const next: SidebarQuotaPlacementSnapshot = { ...current }
      if (collapsed) next.collapsed = true
      else delete next.collapsed
      store.set(next)
      save(next)
    },
    setOverlayReady(ready) {
      if (store.getSnapshot().overlayReady === ready) return
      store.set({ ...store.getSnapshot(), overlayReady: ready })
    },
  }
}

export function isSidebarQuotaFloating(snapshot: SidebarQuotaPlacementSnapshot): boolean {
  return snapshot.mode === 'floating' && snapshot.overlayReady
}
