const ISLAND_MARKERS = ['__dshGoIsland'] as const

export function isDshGoIslandContext(): boolean {
  try {
    if (typeof globalThis === 'undefined') return false
    const scope = globalThis as Record<string, unknown>
    return ISLAND_MARKERS.some((marker) => scope[marker] !== undefined)
  } catch {
    return false
  }
}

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
