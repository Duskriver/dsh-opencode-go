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

// Only island.js defines __dshGoIsland. dsh_web_open.js (full Web mode) also
// defines __dshGoBridge, so that global must NOT be used here.
const ISLAND_MARKERS = ['__dshGoIsland'] as const

/** Whether this document is a DSH Go island (native UI WebView), not full Web mode. */
export function isDshGoIslandContext(): boolean {
  try {
    if (typeof globalThis === 'undefined') return false
    const scope = globalThis as Record<string, unknown>
    return ISLAND_MARKERS.some((marker) => scope[marker] !== undefined)
  } catch {
    return false
  }
}

/**
 * Poll for the island marker after the initial registration. Returns a
 * disposer that stops polling; `onIsland` runs at most once.
 * @param onIsland - called when the document turns out to be a DSH Go island.
 * @param options - polling interval and total window.
 * @returns cleanup function.
 */
export function watchDshGoIsland(
  onIsland: () => void,
  options: { intervalMs?: number; timeoutMs?: number } = {},
): () => void {
  if (isDshGoIslandContext()) { onIsland(); return () => {} }
  const intervalMs = Math.max(20, options.intervalMs ?? 100)
  const timeoutMs = Math.max(intervalMs, options.timeoutMs ?? 5000)
  const started = Date.now()
  let stopped = false
  const stop = (): void => {
    if (stopped) return
    stopped = true
    clearInterval(timer)
  }
  const timer = setInterval(() => {
    if (stopped) return
    if (isDshGoIslandContext()) { stop(); onIsland(); return }
    if (Date.now() - started >= timeoutMs) stop()
  }, intervalMs)
  return stop
}
