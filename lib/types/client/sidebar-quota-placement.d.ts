export declare const SIDEBAR_QUOTA_PLACEMENT_STORAGE_KEY = "dsh-opencode-go:sidebar-quota-placement:v1";
export declare const SIDEBAR_QUOTA_VIEWPORT_MARGIN = 12;
export type SidebarQuotaPlacementMode = 'docked' | 'floating';
export interface SidebarQuotaPoint {
    x: number;
    y: number;
}
export interface SidebarQuotaStoredPlacement {
    mode: SidebarQuotaPlacementMode;
    x?: number;
    y?: number;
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
 * Create the shared placement store. Both the footer and the overlay subscribe
 * to this one instance so exactly one of them owns the visible board.
 */
export declare function createSidebarQuotaPlacement(storage?: Pick<Storage, 'getItem' | 'setItem'>, initial?: SidebarQuotaStoredPlacement): SidebarQuotaPlacement;
/** Whether the stored mode should render in the overlay right now. */
export declare function isSidebarQuotaFloating(snapshot: SidebarQuotaPlacementSnapshot): boolean;
