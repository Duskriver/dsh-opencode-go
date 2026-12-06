/**
 * Local placement state for the sidebar quota board.
 *
 * The board is docked in the sidebar footer by default. It can float inside the
 * app's `shell.overlay`, and that choice plus the last floating position is
 * remembered per browser origin. This is deliberately local UI state: it never
 * enters the plugin settings document, profile or exported archive.
 */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'

export const SIDEBAR_QUOTA_PLACEMENT_STORAGE_KEY = 'dsh-opencode-go:sidebar-quota-placement:v1'

export const SIDEBAR_QUOTA_VIEWPORT_MARGIN = 12

export type SidebarQuotaPlacementMode = 'docked' | 'floating'

export interface SidebarQuotaPoint {
  x: number
  y: number
}

export interface SidebarQuotaStoredPlacement {
  mode: SidebarQuotaPlacementMode
  x?: number
  y?: number
}

export interface SidebarQuotaPlacementSnapshot extends SidebarQuotaStoredPlacement {
  /** Whether the host currently declares `shell.overlay`. */
  overlayReady: boolean
  /** Monotonic token a freshly mounted target card consumes to claim focus. */
  focusToken: number
  /** The docked card's viewport rectangle captured when the reader floats it. */
  anchor?: SidebarQuotaPoint
}

export interface SidebarQuotaPlacement {
  getSnapshot(): SidebarQuotaPlacementSnapshot
  subscribe(listener: () => void): () => void
  /** Change position mode and persist it. An anchor seeds the first float. */
  setMode(mode: SidebarQuotaPlacementMode, anchor?: SidebarQuotaPoint): void
  /** Commit a floating position (also while docked, to retain the last one). */
  setPosition(point: SidebarQuotaPoint): void
  /** Track the overlay slot declaration; withdrawal falls back to docked. */
  setOverlayReady(ready: boolean): void
}

/** Whether a value is a usable finite CSS-pixel coordinate. */
function finiteCoordinate(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/**
 * Validate one stored placement. Bad JSON, an unknown mode, partial or infinite
 * coordinates all fall back to a clean docked state.
 */
export function parseSidebarQuotaPlacement(value: unknown): SidebarQuotaStoredPlacement {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return { mode: 'docked' }
  const row = value as Record<string, unknown>
  const mode: SidebarQuotaPlacementMode = row.mode === 'floating' ? 'floating' : 'docked'
  if (!finiteCoordinate(row.x) || !finiteCoordinate(row.y)) return { mode }
  return { mode, x: Math.round(row.x), y: Math.round(row.y) }
}

/** Read the local placement, tolerating disabled or throwing storage. */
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

/** Persist the placement, ignoring storage exceptions and quota exhaustion. */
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
  }
  try { target.setItem(SIDEBAR_QUOTA_PLACEMENT_STORAGE_KEY, JSON.stringify(next)) } catch { /* Memory state remains usable. */ }
}

/**
 * Resolve the top clearance the host desktop frame reserves. Mirrors the
 * primitives' overlay helper without importing its private module export.
 * @param margin - the caller's ordinary viewport margin.
 * @param doc - document whose root carries the custom property.
 */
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
  return Math.max(margin, (root.hasAttribute('data-fullscreen') ? 0 : clearance) + 20)
}

export interface SidebarQuotaCardSize {
  width: number
  height: number
}

export interface SidebarQuotaViewport {
  width: number
  height: number
}

/**
 * Clamp a floating point into the visible viewport with the given margins.
 * Cards larger than the viewport pin to the top-left margin.
 */
export function clampSidebarQuotaPosition(
  point: SidebarQuotaPoint,
  card: SidebarQuotaCardSize,
  viewport: SidebarQuotaViewport,
  topMargin: number = SIDEBAR_QUOTA_VIEWPORT_MARGIN,
  margin: number = SIDEBAR_QUOTA_VIEWPORT_MARGIN,
): SidebarQuotaPoint {
  const width = Math.max(0, finiteCoordinate(card.width) ? card.width : 0)
  const height = Math.max(0, finiteCoordinate(card.height) ? card.height : 0)
  const maxX = Math.max(margin, viewport.width - width - margin)
  const maxY = Math.max(topMargin, viewport.height - height - margin)
  return {
    x: Math.round(Math.min(maxX, Math.max(margin, point.x))),
    y: Math.round(Math.min(maxY, Math.max(topMargin, point.y))),
  }
}

/**
 * Create the shared placement store. Both the footer and the overlay subscribe
 * to this one instance so exactly one of them owns the visible board.
 */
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
      store.set({ ...current, x: Math.round(point.x), y: Math.round(point.y) })
      save(store.getSnapshot())
    },
    setOverlayReady(ready) {
      if (store.getSnapshot().overlayReady === ready) return
      store.set({ ...store.getSnapshot(), overlayReady: ready })
    },
  }
}

/** Whether the stored mode should render in the overlay right now. */
export function isSidebarQuotaFloating(snapshot: SidebarQuotaPlacementSnapshot): boolean {
  return snapshot.mode === 'floating' && snapshot.overlayReady
}
