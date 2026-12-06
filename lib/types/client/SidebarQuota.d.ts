import type { SnapshotStore } from '@deepseek-ai/dsh-client-store';
import { type GoSessionAccount } from '../contracts.ts';
import { type QuotaSurfaceSharedProps } from './usage-shared.tsx';
/** A root sidebar entry receives its width mode from the host slot owner. */
export type SidebarQuotaProps = QuotaSurfaceSharedProps & {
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
export declare function SidebarQuota({ wide, activeConversation, ...props }: SidebarQuotaProps): import("react").JSX.Element;
/** The root overlay face: expanded or collapsed compact pill, sharing the footer's state. */
export declare function SidebarQuotaOverlay({ activeConversation, ...props }: SidebarQuotaOverlayProps): import("react").JSX.Element;
