/**
 * DSH Go native usage history panel.
 *
 * Reads the same official Console export as the Web usage page through
 * `opencodeGoAnalytics`; the app only receives aggregates (no credential, no
 * account ref). The panel is read-only and never blocks the quota console.
 */
import type { Context } from '@deepseek-ai/cordis';
import type { GoAccountManager } from './accounts.ts';
import type { OpencodeGoConfig } from './config.ts';
export interface DshGoUsageOptions {
    current: () => OpencodeGoConfig;
    accountManager: GoAccountManager;
    now?: () => number;
}
export declare function installDshGoUsage(ctx: Context, options: DshGoUsageOptions): void;
