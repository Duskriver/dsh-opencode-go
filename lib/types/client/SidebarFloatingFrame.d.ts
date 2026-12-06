import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent, ReactNode, RefObject } from 'react';
import type { OpencodeGoTheme } from '../contracts.ts';
import { type SidebarQuotaPlacement, type SidebarQuotaPlacementSnapshot } from './sidebar-quota-placement.ts';
export interface DragSurfaceHandlers {
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void;
    onLostPointerCapture: (event: ReactPointerEvent<HTMLElement>) => void;
    onDoubleClick: (event: ReactMouseEvent<HTMLElement>) => void;
    onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void;
}
export interface SidebarPlacementChrome {
    floating: boolean;
    canFloat: boolean;
    collapsed: boolean;
    dragging: boolean;
    toggle: () => void;
    toggleCollapsed?: () => void;
    toggleRef: RefObject<HTMLButtonElement>;
    collapseRef?: RefObject<HTMLButtonElement>;
    dragHandlers?: DragSurfaceHandlers;
}
export declare function SidebarPlacementTitle(): import("react").JSX.Element;
export declare function SidebarCollapseToggle({ chrome, t }: {
    chrome?: SidebarPlacementChrome;
    t: (key: string, params?: Record<string, unknown>) => string;
}): import("react").JSX.Element | null;
export declare function SidebarPlacementToggle({ chrome, t }: {
    chrome?: SidebarPlacementChrome;
    t: (key: string, params?: Record<string, unknown>) => string;
}): import("react").JSX.Element | null;
export interface SidebarFloatingFrameProps {
    placement?: SidebarQuotaPlacement;
    placementSnapshot?: SidebarQuotaPlacementSnapshot;
    appearanceTheme: OpencodeGoTheme;
    contentRef: RefObject<HTMLSpanElement>;
    collapsed: boolean;
    onToggleCollapsed: () => void;
    t: (key: string, params?: Record<string, unknown>) => string;
    children: (state: {
        dragging: boolean;
        dragHandlers: DragSurfaceHandlers;
    }) => ReactNode;
}
/**
 * Self-contained overlay frame for the floating quota surface. Mounted only while
 * floating; supports direct header/pill dragging, keyboard nudging, silent horizontal
 * width resizing (when expanded) and compact pill collapsing.
 */
export declare function SidebarFloatingFrame({ placement, placementSnapshot, appearanceTheme, contentRef, collapsed, onToggleCollapsed, t, children, }: SidebarFloatingFrameProps): import("react").JSX.Element;
