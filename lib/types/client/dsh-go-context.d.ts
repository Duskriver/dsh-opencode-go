/**
 * DSH Go injects `island.js` into every WebView it uses for a plugin page or
 * the chat-page plugin sheet, after the DSH Web document finishes loading. The
 * full Web mode (the normal DSH Web page) never receives that script.
 *
 * We therefore use the marker only to keep Web-only plugin surfaces out of the
 * App's native UI islands, while the full Web page keeps the complete desktop
 * experience. The marker is checked lazily because the script is injected on
 * page load, which can happen after the client bundle registered its slots.
 */
/** Whether this document is a DSH Go island (native UI WebView), not full Web mode. */
export declare function isDshGoIslandContext(): boolean;
/**
 * Poll for the island marker after the initial registration. Returns a
 * disposer that stops polling; `onIsland` runs at most once.
 * @param onIsland - called when the document turns out to be a DSH Go island.
 * @param options - polling interval and total window.
 * @returns cleanup function.
 */
export declare function watchDshGoIsland(onIsland: () => void, options?: {
    intervalMs?: number;
    timeoutMs?: number;
}): () => void;
