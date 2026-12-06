/** How long a closed dialog may take to mount its navigation rows. */
export declare const SETTINGS_NAVIGATION_TIMEOUT_MS = 1500;
/** The settings-dialog navigation row whose visible text is `label`. */
export declare function findSettingsNavRow(label: string, root?: ParentNode): HTMLElement | undefined;
/**
 * Open one settings section by pressing its navigation row.
 * @returns whether a row was found and pressed.
 */
export declare function openSettingsSection(label: string, root?: ParentNode): boolean;
/** The host's Settings button around the trigger content slot, if present. */
export declare function findSettingsTrigger(root?: ParentNode): HTMLButtonElement | undefined;
export interface OpenOpencodeGoSettingsOptions {
    /** Current localized section label, exactly as the nav row renders it. */
    label: string;
    /** Container to search; defaults to the document. */
    root?: ParentNode;
    /** Host callback that opens settings, preferred over pressing the trigger. */
    open?: () => void | Promise<void>;
    /** Bound for mounting the dialog and finding the row. */
    timeoutMs?: number;
    signal?: AbortSignal;
}
/**
 * Open Settings → OpenCode Go on its overview tab.
 *
 * If the dialog is already open the nav row is pressed directly; otherwise the
 * host's Settings trigger is pressed and the row is awaited. A mounted section
 * on another tab is returned to the plugin's own overview control.
 * @returns whether the section row was found and pressed.
 */
export declare function openOpencodeGoSettings(options: OpenOpencodeGoSettingsOptions): Promise<boolean>;
