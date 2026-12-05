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
 * that one control inside the card we own, identified through the host's own
 * accessible label format, `"<Edit> <displayName> (<provider>)"`.
 * @param displayName - the provider name the host prints in that label.
 * @returns the stylesheet text; empty when the identity cannot be matched.
 */
export declare function settingsModelsEntryCss(displayName?: string): string;
/**
 * Install the card stylesheet once for the lifetime of the slot registration.
 * @returns a cleanup that removes the stylesheet.
 */
export declare function installSettingsModelsEntryStyles(): () => void;
/** Copy resolved at render time, so a locale switch needs no re-registration. */
export interface SettingsModelsEntryCopy {
    readonly open: string;
    readonly hint: string;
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
 * @param label - the section's current localized label.
 * @param root - container to search; defaults to the whole document.
 * @returns whether a row was found and pressed.
 */
export declare function openSettingsSection(label: string, root?: ParentNode): boolean;
/**
 * Mount the Models-page entry once the host declares the provider-card seat.
 * @param ctx - client root context; owns the registration effect.
 * @param resolveCopy - current localized copy, re-read on every render.
 * @param resolveSectionLabel - the settings nav row's current label.
 */
export declare function installSettingsModelsEntry(ctx: ClientContext, resolveCopy: () => SettingsModelsEntryCopy, resolveSectionLabel: () => string): void;
/**
 * The card content: one button that opens the plugin's settings page.
 * @param props - copy/label resolvers captured at registration time.
 * @returns the entry row.
 */
export declare function SettingsModelsEntry(props: {
    readonly resolveCopy: () => SettingsModelsEntryCopy;
    readonly resolveSectionLabel: () => string;
}): ReactNode;
