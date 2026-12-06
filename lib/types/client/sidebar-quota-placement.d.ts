export declare const SIDEBAR_QUOTA_PLACEMENT_STORAGE_KEY = "dsh-opencode-go:sidebar-quota-placement:v1";
export declare const SIDEBAR_QUOTA_VIEWPORT_MARGIN = 12;
/** Default floating width; natural content height stays in charge until resized. */
export declare const SIDEBAR_QUOTA_DEFAULT_WIDTH = 320;
export type SidebarQuotaPlacementMode = 'docked' | 'floating';
export interface SidebarQuotaPoint {
    x: number;
    y: number;
}
export interface SidebarQuotaStoredPlacement {
    mode: SidebarQuotaPlacementMode;
    x?: number;
    y?: number;
    /** Explicit floating width; omission keeps the 320px default. */
    width?: number;
    /** Explicit floating height; omission keeps the content's natural height. */
    height?: number;
}
export interface SidebarQuotaPlacementSnapshot extends SidebarQuotaStoredPlacement {
    /** Whether the host currently declares `shell.overlay`. */
    overlayReady: boolean;
    /** Monotonic token a freshly mounted target card consumes to claim focus. */
    focusToken: number;
    /** The docked card's viewport rectangle captured when the reader floats it. */
    anchor?: SidebarQuotaPoint;
}
export interface SidebarQuotaPlacement {
    getSnapshot(): SidebarQuotaPlacementSnapshot;
    subscribe(listener: () => void): () => void;
    /** Change position mode and persist it. An anchor seeds the first float. */
    setMode(mode: SidebarQuotaPlacementMode, anchor?: SidebarQuotaPoint): void;
    /** Commit a floating position (also while docked, to retain the last one). */
    setPosition(point: SidebarQuotaPoint): void;
    /** Commit a floating rectangle after an edge/corner resize. Omitted axes keep their mode. */
    setGeometry(point: SidebarQuotaPoint, size: {
        width?: number;
        height?: number;
    }): void;
    /** Track the overlay slot declaration; withdrawal falls back to docked. */
    setOverlayReady(ready: boolean): void;
}
/**
 * Validate one stored placement. Bad JSON, an unknown mode, partial or infinite
 * coordinates all fall back to a clean docked state.
 */
export declare function parseSidebarQuotaPlacement(value: unknown): SidebarQuotaStoredPlacement;
/** Read the local placement, tolerating disabled or throwing storage. */
export declare function readSidebarQuotaPlacement(storage?: Pick<Storage, 'getItem'>): SidebarQuotaStoredPlacement;
/** Persist the placement, ignoring storage exceptions and quota exhaustion. */
export declare function writeSidebarQuotaPlacement(value: SidebarQuotaStoredPlacement, storage?: Pick<Storage, 'setItem'>): void;
/**
 * Resolve the top clearance the host desktop frame reserves. Mirrors the
 * primitives' overlay helper without importing its private module export.
 * @param margin - the caller's ordinary viewport margin.
 * @param doc - document whose root carries the custom property.
 */
export declare function sidebarQuotaTopMargin(margin?: number, doc?: Document): number;
export interface SidebarQuotaCardSize {
    width: number;
    height: number;
}
export interface SidebarQuotaViewport {
    width: number;
    height: number;
}
/**
 * Clamp a floating point into the visible viewport with the given margins.
 * Cards larger than the viewport pin to the top-left margin.
 */
export declare function clampSidebarQuotaPosition(point: SidebarQuotaPoint, card: SidebarQuotaCardSize, viewport: SidebarQuotaViewport, topMargin?: number, margin?: number): SidebarQuotaPoint;
/**
 * Clamp an explicit floating size to the content minimum and the visible area.
 * An omitted height stays natural.
 */
export declare function clampSidebarQuotaSize(size: {
    width: number;
    height?: number;
}, minimum: SidebarQuotaCardSize, viewport: SidebarQuotaViewport, topMargin?: number, margin?: number): {
    width: number;
    height?: number;
};
export type SidebarQuotaResizeDirection = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
export interface SidebarQuotaRect extends SidebarQuotaPoint, SidebarQuotaCardSize {
}
/**
 * Resize one floating rectangle from an edge or corner. West/north sides move
 * the opposite edge's anchor only for the axis being dragged; the result stays
 * inside the viewport and no smaller than the measured content minimum.
 */
export declare function resizeSidebarQuotaRect(start: SidebarQuotaRect, delta: SidebarQuotaPoint, direction: SidebarQuotaResizeDirection, minimum: SidebarQuotaCardSize, viewport: SidebarQuotaViewport, topMargin?: number, margin?: number): SidebarQuotaRect;
/**
 * Create the shared placement store. Both the footer and the overlay subscribe
 * to this one instance so exactly one of them owns the visible board.
 */
export declare function createSidebarQuotaPlacement(storage?: Pick<Storage, 'getItem' | 'setItem'>, initial?: SidebarQuotaStoredPlacement): SidebarQuotaPlacement;
/** Whether the stored mode should render in the overlay right now. */
export declare function isSidebarQuotaFloating(snapshot: SidebarQuotaPlacementSnapshot): boolean;
