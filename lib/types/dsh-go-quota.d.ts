import type { Context } from '@deepseek-ai/cordis';
import { type DshGoConsoleOptions } from './dsh-go-shared.ts';
/**
 * Register the DSH Go native console. The panels are only present when the
 * App's bridge service is available; every other host keeps the existing Web UI.
 */
export declare function installDshGoConsole(ctx: Context, options: DshGoConsoleOptions): void;
