export declare const SIDEBAR_QUOTA_PLACEMENT_STORAGE_KEY = "dsh-opencode-go:sidebar-quota-placement:v1";
export declare const SIDEBAR_QUOTA_VIEWPORT_MARGIN = 12;
/** Default expanded floating width; height always stays natural to content. */
export declare const SIDEBAR_QUOTA_DEFAULT_WIDTH = 320;
/** Comfortable width bounds for silent horizontal resizing. */
export declare const SIDEBAR_QUOTA_MIN_WIDTH = 260;
export declare const SIDEBAR_QUOTA_MAX_WIDTH = 480;
export type SidebarQuotaPlacementMode = 'docked' | 'floating';
export type SidebarQuotaResizeDirection = 'e' | 'w';
export declare const SIDEBAR_RESIZE_DIRECTIONS: readonly SidebarQuotaResizeDirection[];
export interface SidebarQuotaPoint {
    x: number;
    y: number;
}
export interface SidebarQuotaStoredPlacement {
    mode: SidebarQuotaPlacementMode;
    x?: number;
    y?: number;
    /** Explicit expanded floating width; omission keeps the 320px default. */
    width?: number;
    /** Whether the floating board is collapsed into a compact single-row pill. */
    collapsed?: boolean;
}
export interface SidebarQuotaPlacementSnapshot extends SidebarQuotaStoredPlacement {
    /** Whether the host currently declares `shell.overlay`. */
    overlayReady: boolean;
    /** Monotonic token a freshly mounted target surface consumes to claim focus. */
    focusToken: number;
    /** The docked card's viewport point captured when the reader floats it. */
    anchor?: SidebarQuotaPoint;
}
export interface SidebarQuotaPlacement {
    getSnapshot(): SidebarQuotaPlacementSnapshot;
    subscribe(listener: () => void): () => void;
    /** Change position mode and persist it. An anchor seeds the first float. */
    setMode(mode: SidebarQuotaPlacementMode, anchor?: SidebarQuotaPoint): void;
    /** Commit a floating position (also while docked, to retain the last one). */
    setPosition(point: SidebarQuotaPoint): void;
    /** Commit a floating point and optional expanded width after horizontal resize. */
    setGeometry(point: SidebarQuotaPoint, size: {
        width?: number;
    }): void;
    /** Toggle compact floating pill vs expanded floating card and persist it. */
    setCollapsed(collapsed: boolean): void;
    /** Track the overlay slot declaration; withdrawal falls back to docked. */
    setOverlayReady(ready: boolean): void;
}
/**
 * Validate one stored placement. Bad JSON, an unknown mode, partial or infinite
 * coordinates all fall back cleanly; legacy `height` fields are ignored.
 */
export declare function parseSidebarQuotaPlacement(value: unknown): SidebarQuotaStoredPlacement;
/** Read the local placement, tolerating disabled or throwing storage. */
export declare function readSidebarQuotaPlacement(storage?: Pick<Storage, 'getItem'>): SidebarQuotaStoredPlacement;
/** Persist the placement, ignoring storage exceptions and quota exhaustion. */
export declare function writeSidebarQuotaPlacement(value: SidebarQuotaStoredPlacement, storage?: Pick<Storage, 'setItem'>): void;
/**
 * Resolve the top clearance the host desktop frame reserves. Mirrors the
 * primitives' overlay helper without importing its private module export.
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
/** Room for borders/padding and the floating controls before auto-docking. */
export declare const MIN_FLOATING_CHROME: SidebarQuotaCardSize;
/** Current browser viewport size, with a safe fallback for SSR/headless runs. */
export declare function sidebarQuotaViewport(): SidebarQuotaViewport;
/** Whether the visible viewport has room to host the floating surface's chrome. */
export declare function fitsFloatingChrome(viewport: SidebarQuotaViewport, topMargin?: number, margin?: number): boolean;
/**
 * Clamp a floating point into the visible viewport with the given margins.
 * Cards larger than the viewport pin to the top-left margin.
 */
export declare function clampSidebarQuotaPosition(point: SidebarQuotaPoint, card: SidebarQuotaCardSize, viewport: SidebarQuotaViewport, topMargin?: number, margin?: number): SidebarQuotaPoint;
/** Clamp an expanded floating width into the comfortable bounds and visible viewport. */
export declare function clampSidebarQuotaWidth(width: number, viewport: SidebarQuotaViewport, margin?: number): number;
/**
 * Resize the expanded floating card horizontally from its west or east edge.
 * Dragging west keeps the right edge anchored; dragging east keeps the left edge anchored.
 */
export declare function resizeSidebarQuotaWidth(start: {
    x: number;
    width: number;
}, deltaX: number, direction: SidebarQuotaResizeDirection, viewport: SidebarQuotaViewport, margin?: number): {
    x: number;
    width: number;
};
/**
 * Create the shared placement store. Both the footer and the overlay subscribe
 * to this one instance so exactly one of them owns the visible board.
 */
export declare function createSidebarQuotaPlacement(storage?: Pick<Storage, 'getItem' | 'setItem'>, initial?: SidebarQuotaStoredPlacement): SidebarQuotaPlacement;
/** Whether the stored mode should render in the overlay right now. */
export declare function isSidebarQuotaFloating(snapshot: SidebarQuotaPlacementSnapshot): boolean;
