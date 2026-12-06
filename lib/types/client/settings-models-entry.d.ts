/**
 * The OpenCode Go entry inside the official Models settings page.
 *
 * DSH 0.2.2 lists configurable providers under Settings → Models. Without a
 * directory entry this plugin's route is missing from that list, so users
 * cannot tell the plugin is installed and the host's generic provider form
 * cannot configure a multi-account plugin anyway (#124, #133). The host
 * renders our provider card seat inside the row; this entry is the one action
 * it carries: open the plugin's own settings page, where accounts, API keys,
 * quota and model switches live.
 *
 * The same seat is rendered in the first-use setup card (no other usable
 * provider, empty settings path, credential not configured). That card opens
 * the host's read-only editor immediately, with Cancel as the only action.
 * The rules below hide that editor as well as the row's generic Edit button.
 *
 * The provider list is a vertical flex and the add button sits outside it.
 * `order: 1` on our list item pins the entry after every other card (they
 * keep the default order 0) without depending on directory insertion order.
 *
 * Older hosts never declare the seat: `slots.inject` simply never calls the
 * factory, so nothing is registered and nothing changes there.
 */
import { type ReactNode } from 'react';
import type { Context as ClientContext } from '@deepseek-ai/cordis';
/** Marks the one host provider card this plugin owns on the Models page. */
export declare const SETTINGS_MODELS_CARD_MARKER = "data-opencode-go-models-card";
/**
 * The host paints its generic provider editor affordance (a secondary "Edit"
 * button) in every Models row and has no declaration flag to opt out. This
 * plugin's profile is its whole settings document, so that editor can only
 * render the host's read-only "edit the config file" fallback — a dead end the
 * user reached from a row that already carries the real entry. The rule hides
 * that one control inside the card we own.
 *
 * The accessible name is `"<Edit> <displayName> (<provider>)"`. Matching the
 * suffix keeps a translated verb from mattering and avoids a substring hit on
 * a shorter label. The host's remove control uses the same suffix with a
 * `dangerButton` class, so it stays visible.
 * @param displayName - the provider name the host prints in that label.
 * @param provider - the route id the host prints in parentheses.
 * @returns the stylesheet text; empty when the identity cannot be matched.
 */
export declare function settingsModelsEntryCss(displayName?: string, provider?: string): string;
/**
 * Install the card stylesheet. A later call reuses the tag identified by
 * `data-plugin-css` and bumps its user count; the tag leaves when the last
 * caller cleans up. Calling the cleanup twice is a no-op.
 * @returns a cleanup that releases this call's claim on the stylesheet.
 */
export declare function installSettingsModelsEntryStyles(): () => void;
/** Copy resolved at render time, so a locale switch needs no re-registration. */
export interface SettingsModelsEntryCopy {
    readonly open: string;
    readonly hint: string;
    /** Shown when the settings navigation row cannot be found. */
    readonly unavailable: string;
}
/** Owner props the host passes to one provider-card entry. */
export interface SettingsModelsEntryOwnerProps {
    readonly provider?: {
        readonly displayName?: string;
    } | undefined;
    readonly configured?: boolean | undefined;
    readonly keyConfigured?: boolean | undefined;
}
/**
 * The settings-dialog navigation row whose visible text is `label`.
 * @param label - the section's current localized label.
 * @param root - container to search; defaults to the whole document.
 * @returns the row, or undefined when this host renders no such row.
 */
export declare function findSettingsNavRow(label: string, root?: ParentNode): HTMLElement | undefined;
/**
 * Open this plugin's settings section by pressing its navigation row. The host
 * shell owns the open state, so this is the one path a section registrant has.
 * A false result means the row is not in the dialog; the caller tells the user.
 * @param label - the section's current localized label.
 * @param root - container to search; defaults to the whole document.
 * @returns whether a row was found and pressed.
 */
export declare function openSettingsSection(label: string, root?: ParentNode): boolean;
/**
 * Mount the Models-page entry once the host declares the provider-card seat.
 * The returned disposer withdraws the registration and its stylesheet. The
 * same function is also the effect cleanup, so a context teardown and an
 * early island withdrawal cannot run the withdrawal twice.
 * @param ctx - client root context; owns the registration effect.
 * @param resolveCopy - current localized copy, re-read on every render.
 * @param resolveSectionLabel - the settings nav row's current label.
 * @returns a disposer; calling it twice is a no-op.
 */
export declare function installSettingsModelsEntry(ctx: ClientContext, resolveCopy: () => SettingsModelsEntryCopy, resolveSectionLabel: () => string): () => void;
/**
 * The card content: one button that opens the plugin's settings page.
 * @param props - copy/label resolvers captured at registration time.
 * @returns the entry row.
 */
export declare function SettingsModelsEntry(props: {
    readonly resolveCopy: () => SettingsModelsEntryCopy;
    readonly resolveSectionLabel: () => string;
}): ReactNode;
