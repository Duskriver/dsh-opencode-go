import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { ModelDirectory } from '@deepseek-ai/dsh-client-ui-model-selection/src/client/directory.ts'
import { PROVIDER_ID as provider } from '../../src/shared/contracts.ts'
import { cleanDelistedModels, reasoningMemory as memory } from '../../src/client/models/reasoning-memory.ts'
import { attachReasoningMemory } from '../../src/client/models/reasoning-selection.ts'

const route = (model: string, effort?: string) => ({ provider, model, ...effort ? { reasoningEffort: effort } : {} })
function catalog(levels = ['off', 'low', 'high', 'max']) {
  const reasoning = { efforts: levels.map(id => ({ id, name: id })) }
  const models = ['a', 'b'].map(id => ({ id, name: id, reasoning }))
  return { status: 'ready', error: null, value: {
    default: route('b'), groups: [{ id: provider, name: 'Go', models }], failures: [],
  } }
}

const stops: Array<() => void> = []
function session(initial = route('a')) {
  const projected = createSnapshotStore({ next: initial }, { flush: 'sync' })
  const store = createSnapshotStore(catalog(), { flush: 'sync' })
  const send = vi.fn(async (selected: ReturnType<typeof route>) => {
    projected.set({ next: selected })
    return { ok: true as const, value: { selected } }
  })
  const directory = new ModelDirectory(send, 'session' as never, () => undefined, {
    store, reasoningFor: () => store.getSnapshot().value.groups[0].models[0].reasoning,
  } as never, projected, () => false)
  const original = directory.select
  const stop = attachReasoningMemory(directory)
  stops.push(() => { stop(); directory.dispose() })
  return { directory, send, store, original, projected }
}
afterEach(() => {
  for (const stop of stops.splice(0)) stop()
  localStorage.clear()
  vi.restoreAllMocks()
})

describe('Go effort preferences with DSH ModelDirectory', () => {
  it('submits a single explicit selection across chats and keeps Off separate from Default', async () => {
    const first = session()
    await first.directory.select(route('a', 'high'))
    await first.directory.select(route('b'))
    await first.directory.select(route('b', 'off'))
    await first.directory.select(route('a'))
    expect(first.send.mock.calls.map(call => call[0])).toEqual([
      route('a', 'high'), route('b'), route('b', 'off'), route('a', 'high'),
    ])
    const second = session(route('b', 'off'))
    await second.directory.select(route('a'))
    expect(second.send).toHaveBeenCalledExactlyOnceWith(route('a', 'high'))
    await second.directory.select(route('a'))
    await second.directory.select(route('b'))
    await second.directory.select(route('a'))
    expect(second.send.mock.calls.slice(1).map(call => call[0])).toEqual([route('a'), route('b', 'off'), route('a')])
    expect(memory.get('a')).toBeNull()
  })

  it('restores on opening only, never learns from projection replay or overrides explicit choices', async () => {
    memory.remember('a', 'max')
    const { send, projected, directory } = session(route('a', 'low'))
    await Promise.resolve()
    expect(send).toHaveBeenCalledExactlyOnceWith(route('a', 'max'))
    projected.set({ next: route('a', 'low') })
    expect(memory.get('a')).toBe('max')
    expect(send).toHaveBeenCalledTimes(1)
    await directory.select({ provider: 'other', model: 'a' })
    expect(send).toHaveBeenLastCalledWith({ provider: 'other', model: 'a' })
    await directory.select(route('a', 'high'))
    expect(send).toHaveBeenLastCalledWith(route('a', 'high'))
    expect(memory.get('a')).toBe('max')
  })

  it('resets an old effort on opening after choosing Default, respects disabled and cleared memory', async () => {
    memory.remember('a', null)
    const previous = session(route('a', 'high'))
    await Promise.resolve()
    expect(previous.send).toHaveBeenCalledExactlyOnceWith(route('a'))
    memory.remember('b', 'max')
    memory.setEnabled(false)
    await previous.directory.select(route('b'))
    expect(previous.send).toHaveBeenLastCalledWith(route('b'))
    await previous.directory.select(route('b', 'low'))
    memory.setEnabled(true)
    expect(memory.get('b')).toBe('max')
    memory.clear()
    expect(memory.count()).toBe(0)
  })

  it('never learns failed, superseded or cleared in-flight choices', async () => {
    const { send, directory } = session()
    send.mockResolvedValueOnce({ ok: false, error: { code: 'failed', message: 'no' } } as never)
    expect((await directory.select(route('a', 'high'))).ok).toBe(false)
    expect(memory.get('a')).toBeUndefined()
    const old = Promise.withResolvers<Awaited<ReturnType<typeof send>>>()
    send.mockReturnValueOnce(old.promise)
    const pending = directory.select(route('a', 'low'))
    await directory.select(route('a', 'max'))
    old.resolve({ ok: true, value: { selected: route('a', 'low') } })
    await pending
    expect(memory.get('a')).toBe('max')
    const later = directory.select(route('a', 'high'))
    memory.clear()
    await later
    expect(memory.count()).toBe(0)
  })

  it('distinguishes hidden models from delisted models and rejects removed efforts', async () => {
    memory.remember('a', 'max')
    memory.remember('hidden', 'low')
    memory.remember('gone', 'high')
    const { store, directory, send } = session(route('b'))
    store.set(catalog(['low']))
    await directory.select(route('a'))
    expect(send).toHaveBeenLastCalledWith(route('a'))
    expect(memory.get('a')).toBeUndefined()
    expect(memory.get('hidden')).toBe('low')
    const full = { status: 'ready' as const, count: 2, preview: [], entries: [{ id: 'hidden' }, { id: 'a' }] }
    cleanDelistedModels({ ...full, warning: 'incomplete' })
    cleanDelistedModels({ ...full, stale: true })
    cleanDelistedModels({ ...full, entries: [] })
    expect(memory.get('gone')).toBe('high')
    cleanDelistedModels(full)
    expect(memory.get('gone')).toBeUndefined()
    expect(memory.get('hidden')).toBe('low')
  })

  it('shares a wrapper across mounts and detaches without changing the prototype', () => {
    const { directory, original } = session()
    const wrapped = directory.select
    const stop = attachReasoningMemory(directory)
    expect(directory.select).toBe(wrapped)
    expect(ModelDirectory.prototype.select).toBe(original)
    stop()
    expect(directory.select).toBe(wrapped)
    stops.pop()!()
    expect(directory.select).toBe(original)
    expect(Object.hasOwn(directory, 'select')).toBe(false)
  })

  it('discards an unavailable level on a historical selection after the catalog is ready', async () => {
    memory.remember('a', 'max')
    const { send, store } = session(route('a', 'max'))
    store.set({ ...catalog(), status: 'loading' })
    await Promise.resolve()
    expect(send).not.toHaveBeenCalled()
    expect(memory.get('a')).toBe('max')
    store.set(catalog(['low']))
    await Promise.resolve()
    expect(send).toHaveBeenCalledExactlyOnceWith(route('a'))
    expect(memory.get('a')).toBeUndefined()
  })

  it('survives a fresh client module and falls back to memory when storage is blocked', async () => {
    memory.remember('a', 'off')
    vi.resetModules()
    const { reasoningMemory: loaded } = await import('../../src/client/models/reasoning-memory.ts')
    expect(loaded.get('a')).toBe('off')
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
    loaded.remember('a', 'max')
    expect(loaded.get('a')).toBe('max')
  })
})
