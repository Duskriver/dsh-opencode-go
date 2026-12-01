// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isDshGoIslandContext, watchDshGoIsland } from '../src/client/dsh-go-context.ts'

const markers = ['__dshGoIsland', '__dshGoBridge'] as const
afterEach(() => {
  for (const marker of markers) delete (globalThis as Record<string, unknown>)[marker]
  vi.useRealTimers()
})

describe('DSH Go island detection', () => {
  it('recognizes both island globals', () => {
    expect(isDshGoIslandContext()).toBe(false)
    ;(globalThis as Record<string, unknown>).__dshGoIsland = {}
    expect(isDshGoIslandContext()).toBe(true)
    delete (globalThis as Record<string, unknown>).__dshGoIsland
    ;(globalThis as Record<string, unknown>).__dshGoBridge = {}
    expect(isDshGoIslandContext()).toBe(true)
  })

  it('fires once when the island script arrives after boot', async () => {
    vi.useFakeTimers()
    const seen = vi.fn()
    const stop = watchDshGoIsland(seen, { intervalMs: 50, timeoutMs: 1000 })
    expect(seen).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(120)
    expect(seen).not.toHaveBeenCalled()
    ;(globalThis as Record<string, unknown>).__dshGoIsland = {}
    await vi.advanceTimersByTimeAsync(60)
    expect(seen).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(200)
    expect(seen).toHaveBeenCalledOnce()
    stop()
  })

  it('stops polling after the timeout and on cleanup', async () => {
    vi.useFakeTimers()
    const seen = vi.fn()
    const stop = watchDshGoIsland(seen, { intervalMs: 50, timeoutMs: 100 })
    await vi.advanceTimersByTimeAsync(200)
    expect(seen).not.toHaveBeenCalled()
    ;(globalThis as Record<string, unknown>).__dshGoIsland = {}
    await vi.advanceTimersByTimeAsync(200)
    expect(seen).not.toHaveBeenCalled()
    stop()
  })
})
