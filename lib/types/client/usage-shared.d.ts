import type { SnapshotStore } from '@deepseek-ai/dsh-client-store';
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client';
import { type AnalyticsExport, type AnalyticsQuery, type AnalyticsReport, type GoAccountSwitch, type GoModelCatalog, type GoSessionAccount, type GoUsage, type UsageWindow } from '../contracts.ts';
import type { OpencodeGoSettings } from './controller.ts';
import type { SharedModelCatalog } from './model-catalog-store.ts';
import type { SidebarQuotaPlacement } from './sidebar-quota-placement.ts';
/** Batch credential-state reader shared by both sidebar quota mount points. */
export type SidebarCredentialReader = (refs: readonly string[]) => Promise<Readonly<Record<string, {
    configured?: boolean;
} | undefined>>>;
/** Common props shared by the composer pill and sidebar quota surfaces. */
export interface QuotaSurfaceSharedProps {
    settings: ConfigForm<OpencodeGoSettings>;
    readUsage: (force?: boolean) => Promise<GoUsage>;
    readAccountUsage?: (ref: string, force?: boolean) => Promise<GoUsage>;
    readModels?: () => Promise<GoModelCatalog>;
    /** Shared client-side model catalog cache; falls back to `readModels` when omitted. */
    catalog?: SharedModelCatalog;
    /** Optional so an embedded/test render can omit the dashboard. */
    readAnalytics?: (query: AnalyticsQuery, signal?: AbortSignal) => Promise<AnalyticsReport>;
    exportAnalytics?: (query: AnalyticsQuery, signal?: AbortSignal) => Promise<AnalyticsExport>;
    analyticsReady?: SnapshotStore<boolean>;
    t: (key: string, params?: Record<string, unknown>) => string;
    getLocale?: () => string;
    credentialChanges?: SnapshotStore<number>;
    selectAccount?: (ref: string) => Promise<boolean>;
    sessionId?: string;
    sessionAccount?: GoSessionAccount;
    /**
     * Open the console page instead of the in-place dialog. Set by the client
     * registration once the host declares a sidebar panel; omitted hosts (and
     * tests) keep the self-contained dialog. Returns whether navigation happened,
     * so a page withdrawn since the face was built still opens the dialog.
     */
    openUsagePage?: (accountRef?: string) => boolean;
    /** Batch credential-state reader; omitted embedded faces keep their old usage-only behaviour. */
    describeCredentials?: SidebarCredentialReader;
    /** Bring the reader to Settings → OpenCode Go; false means navigation was unavailable. */
    openSettings?: () => boolean | Promise<boolean>;
    /** Shared local dock/floating state; omitted surfaces stay docked and never float. */
    placement?: SidebarQuotaPlacement;
}
/** Subscribe to a class-shaped Host ConfigForm while preserving its receiver. */
export declare function useSettingsSnapshot(settings: ConfigForm<OpencodeGoSettings>): import("@deepseek-ai/dsh-client-ui-settings/client").ConfigFormSnapshot<Partial<import("../contracts.ts").OpencodeGoConfig>>;
/** Subscribe to an optional credential-revision counter store. */
export declare function useCredentialRevision(credentialChanges?: SnapshotStore<number>): number;
export interface UsageFailure {
    message?: string;
    retainPrevious: boolean;
    source?: string;
    lastSwitch?: GoAccountSwitch;
}
/** Only the Host's domain failure message is approved for display. */
export declare function usageFailure(error: unknown): UsageFailure;
export interface QuotaPollState {
    current: {
        reader: (force?: boolean) => Promise<GoUsage>;
        usage: GoUsage;
        updatedAt: number;
    } | null;
    usage: GoUsage | undefined;
    failure: UsageFailure | null;
    stale: boolean;
    refreshing: boolean;
    refresh: () => void;
}
/** Poll one quota reader every minute and on document visibility, with hung-read protection. */
export declare function useQuotaPolling(readUsage: (force?: boolean) => Promise<GoUsage>, retainPreviousOnError: boolean): QuotaPollState;
/** Panel timestamps keep the date and minutes: seconds only add noise at this size. */
export declare function panelDateTime(value: string | number, locale?: string): string;
/**
 * The footer timestamp in a 320px popover only has room for the clock. The full
 * date stays available through the title tooltip, so the minutes never truncate.
 */
export declare function panelClock(value: string | number, locale?: string): string;
/** Compact countdown for a quota reset, matching the overview's own wording. */
export declare function resetCountdown(resetsAt: string, t: (key: string, params?: Record<string, unknown>) => string): string;
/** Clamp quota percentage into [0, 100] for SVG arcs and progress elements. */
export declare function clampPercent(value: number): number;
/** Semantic severity tone for rings, fills and bars. */
export declare function windowTone(window: UsageWindow): 'normal' | 'high' | 'limited';
/** The most severe tone across every visible window, for one status dot. */
export declare function worstTone(...windows: (UsageWindow | undefined)[]): 'normal' | 'high' | 'limited';
/** Bars turn amber near the limit and red once the window is exhausted. */
export declare function usageLevel(window: UsageWindow): string | undefined;
export declare function formatTranslated(t: (key: string, params?: Record<string, unknown>) => string, key: string, params: Record<string, unknown>): string;
/** Compact self-contained glyphs shared across composer and sidebar quota surfaces. */
export declare function ChevronLeft(): import("react").JSX.Element;
export declare function ReturnIcon(): import("react").JSX.Element;
export declare function ChevronRight(): import("react").JSX.Element;
export declare function ChevronDown(): import("react").JSX.Element;
export declare function ChartIcon(): import("react").JSX.Element;
export declare function Tick(): import("react").JSX.Element;
export declare function RefreshIcon(): import("react").JSX.Element;
export declare function FloatIcon(): import("react").JSX.Element;
export declare function DockIcon(): import("react").JSX.Element;
export declare function CollapseIcon(): import("react").JSX.Element;
export declare function ExpandIcon(): import("react").JSX.Element;
