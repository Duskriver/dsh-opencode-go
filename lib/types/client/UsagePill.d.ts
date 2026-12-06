import type { SnapshotStore } from '@deepseek-ai/dsh-client-store';
import type { ModelDirectoryState } from '@deepseek-ai/dsh-client-ui-model-selection/client';
import { type UsagePillStyle, type UsageWindow } from '../contracts.ts';
import { type QuotaSurfaceSharedProps } from './usage-shared.tsx';
export type { SidebarCredentialReader } from './usage-shared.tsx';
export { SidebarQuota, SidebarQuotaOverlay, type SidebarQuotaOverlayProps, type SidebarQuotaProps, } from './SidebarQuota.tsx';
export interface UsagePillProps extends QuotaSurfaceSharedProps {
    directory: SnapshotStore<ModelDirectoryState>;
}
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
export declare function UsagePill({ directory, settings, credentialChanges, readAccountUsage, openUsagePage, sessionId, sessionAccount, ...props }: UsagePillProps): import("react").JSX.Element | null;
