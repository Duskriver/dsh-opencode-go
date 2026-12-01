import type { Context } from '@deepseek-ai/cordis';
import type { GoAccountManager } from './accounts.ts';
import type { OpencodeGoConfig } from './config.ts';
export interface DshGoConsoleOptions {
    current: () => OpencodeGoConfig;
    accountManager: GoAccountManager;
    /** Narrows the clock only in unit tests. */
    now?: () => number;
}
/**
 * Register the DSH Go console panel. The panel is only present when the App's
 * bridge service is available; every other host keeps the existing Web UI.
 */
export declare function installDshGoConsole(ctx: Context, options: DshGoConsoleOptions): void;
