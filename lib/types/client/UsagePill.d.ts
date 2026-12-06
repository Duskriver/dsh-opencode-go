import type { SnapshotStore } from '@deepseek-ai/dsh-client-store';
import type { ModelDirectoryState } from '@deepseek-ai/dsh-client-ui-model-selection/client';
import { type GoModelCatalog, type GoUsage, type UsageWindow, type UsagePillStyle, type GoSessionAccount, type AnalyticsQuery, type AnalyticsReport, type AnalyticsExport } from '../contracts.ts';
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client';
import type { OpencodeGoSettings } from './controller.ts';
import type { SharedModelCatalog } from './model-catalog-store.ts';
import { type SidebarQuotaCardSize, type SidebarQuotaPlacement } from './sidebar-quota-placement.ts';
/** Batch credential-state reader shared by both sidebar quota mount points. */
export type SidebarCredentialReader = (refs: readonly string[]) => Promise<Readonly<Record<string, {
    configured?: boolean;
} | undefined>>>;
export interface UsagePillProps {
    directory: SnapshotStore<ModelDirectoryState>;
    settings: ConfigForm<OpencodeGoSettings>;
    readUsage: (force?: boolean) => Promise<GoUsage>;
    readAccountUsage?: (ref: string, force?: boolean) => Promise<GoUsage>;
    readModels?: () => Promise<GoModelCatalog>;
    /** Shared client-side model catalog cache; falls back to `readModels` when omitted. */
    catalog?: SharedModelCatalog;
    /** Optional so an embedded/test render can omit the dashboard. */
    readAnalytics?: (query: AnalyticsQuery, signal?: AbortSignal) => Promise<AnalyticsReport>;
    exportAnalytics?: (query: AnalyticsQuery, signal?: AbortSignal) => Promise<AnalyticsExport>;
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
    openUsagePage?: () => boolean;
    /** Batch credential-state reader; omitted embedded faces keep their old usage-only behaviour. */
    describeCredentials?: SidebarCredentialReader;
    /** Bring the reader to Settings → OpenCode Go; false means navigation was unavailable. */
    openSettings?: () => boolean | Promise<boolean>;
    /** Shared local dock/floating state; omitted surfaces stay docked and never float. */
    placement?: SidebarQuotaPlacement;
}
/** A root sidebar entry receives its width mode from the host slot owner. */
export type SidebarQuotaProps = Omit<UsagePillProps, 'directory'> & {
    wide: boolean;
    activeConversation?: SnapshotStore<{
        id: string;
        account?: GoSessionAccount;
    } | undefined>;
    /** Which mount point renders this face: the footer or the root overlay. */
    surface?: 'docked' | 'overlay';
};
/** The standalone overlay mount omits the footer-only width mode. */
export type SidebarQuotaOverlayProps = Omit<SidebarQuotaProps, 'wide' | 'surface'>;
/** Render a live, non-interactive quota trigger sample for Settings and Console appearance cards. */
export declare function UsageTriggerPreview({ style, border, rollingShort, weekShort, monthShort, rolling, weekly, monthly, accountName, className, }: {
    style: UsagePillStyle;
    border: boolean;
    rollingShort: string;
    weekShort: string;
    monthShort?: string;
    rolling?: UsageWindow;
    weekly?: UsageWindow;
    monthly?: UsageWindow;
    accountName?: string;
    className?: string;
}): import("react").JSX.Element;
/** Only a visible, enabled input indicator mounts the usage poller. */
export declare function UsagePill({ directory, ...props }: UsagePillProps): import("react").JSX.Element;
export declare function SidebarQuota({ wide, activeConversation, ...props }: SidebarQuotaProps): import("react").JSX.Element;
/** The root overlay face: expanded and floating, sharing the footer's state. */
export declare function SidebarQuotaOverlay({ activeConversation, ...props }: SidebarQuotaOverlayProps): import("react").JSX.Element;
/**
 * Measure the smallest readable floating card from real content: the title row
 * (title, float/dock, account and refresh controls) sets the width; the setup
 * copy/action/status are then allowed to wrap at that width and contribute only
 * their wrapped height. Quota rows stay excluded so they can scroll.
 */
export declare function measureSidebarQuotaMinSize(root: HTMLElement | null): SidebarQuotaCardSize;
