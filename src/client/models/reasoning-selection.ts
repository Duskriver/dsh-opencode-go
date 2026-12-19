import type { ModelDirectory, ModelDirectoryState } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import { PROVIDER_ID } from '../../shared/contracts.ts'
import { reasoningMemory as memory } from './reasoning-memory.ts'

type Directory = Pick<ModelDirectory, 'store' | 'select'>
type Choice = Parameters<Directory['select']>[0]
type Model = ModelDirectoryState['groups'][number]['models'][number]
const installed = new WeakMap<Directory, { users: number; dispose(): void }>()
const latest = new Map<string, symbol>()

function modelsOf(state: ModelDirectoryState) {
  if (state.failures.some(failure => failure.id === PROVIDER_ID)) return
  return state.groups.find(group => group.id === PROVIDER_ID)?.models
}

function supports(model: Model, effort: string | null) {
  return !!model.reasoning?.efforts.some(level => effort === null || level.id === effort)
}

function recalled(selection: Choice, model: Model): Choice {
  const effort = memory.get(model.id)
  if (effort === undefined || !supports(model, effort)) return selection
  return { provider: selection.provider, model: selection.model, ...effort === null ? {} : { reasoningEffort: effort } }
}

// Both the composer and /model call this per-session instance. DSH has no
// selection interceptor. Never touch the prototype or replace another owner's
// wrapper on teardown. Unsupported/frozen directories keep native behaviour.
export function attachReasoningMemory(directory: Directory): () => void {
  const existing = installed.get(directory)
  if (existing) {
    existing.users++
    return existing.dispose
  }
  const original = directory.select
  if (typeof original !== 'function') return () => {}
  const own = Object.getOwnPropertyDescriptor(directory, 'select')
  let live = true
  let opening = true
  let generation = 0
  const select: Directory['select'] = async selection => {
    if (!live) return original.call(directory, selection)
    opening = false
    const request = ++generation
    if (selection.provider !== PROVIDER_ID || !memory.enabled()) return original.call(directory, selection)
    const state = directory.store.getSnapshot()
    const model = modelsOf(state)?.find(item => item.id === selection.model)
    if (!model) return original.call(directory, selection)
    const current = state.current
    if (current?.provider !== selection.provider || current.model !== selection.model) {
      const next = selection.reasoningEffort === undefined ? recalled(selection, model) : selection
      return original.call(directory, next)
    }
    const effort = selection.reasoningEffort ?? null
    if (current.reasoningEffort === selection.reasoningEffort || !supports(model, effort)) {
      return original.call(directory, selection)
    }
    const token = Symbol()
    const revision = memory.revision()
    latest.set(model.id, token)
    try {
      const result = await original.call(directory, selection)
      const after = directory.store.getSnapshot()
      const fresh = modelsOf(after)?.find(item => item.id === model.id)
      if (result.ok && live && generation === request && latest.get(model.id) === token &&
        revision === memory.revision() && fresh && supports(fresh, effort)) memory.remember(model.id, effort)
      return result
    } finally {
      if (latest.get(model.id) === token) latest.delete(model.id)
    }
  }
  try { directory.select = select } catch { return () => {} }

  let lastModels: readonly Model[] | undefined
  function sync() {
    if (!live) return
    const state = directory.store.getSnapshot()
    if (state.status !== 'ready' || state.pending) return
    const models = modelsOf(state)
    if (models && models !== lastModels) {
      lastModels = models
      const byId = new Map(models.map(model => [model.id, model]))
      memory.prune((id, effort) => {
        const model = byId.get(id)
        return model !== undefined && !supports(model, effort)
      })
    }
    // Only reconcile on entry. Subsequent projection changes must never
    // create a select loop or write a historical value into preferences.
    if (!opening || !memory.enabled()) return
    opening = false
    const current = state.current
    if (!state.routable || current?.provider !== PROVIDER_ID) return
    const model = models?.find(item => item.id === current.model)
    if (!model) return
    const validCurrent = current.reasoningEffort === undefined || supports(model, current.reasoningEffort)
    const next = recalled(validCurrent ? current : { provider: current.provider, model: current.model }, model)
    if (next.reasoningEffort !== current.reasoningEffort) {
      void original.call(directory, next).catch(() => { /* DSH owns selection errors. */ })
    }
  }
  const stop = directory.store.subscribe(sync)
  const entry = {
    users: 1,
    dispose() {
      if (--entry.users > 0) return
      live = false
      stop()
      installed.delete(directory)
      if (directory.select !== select) return
      if (own) Object.defineProperty(directory, 'select', own)
      else Reflect.deleteProperty(directory, 'select')
    },
  }
  installed.set(directory, entry)
  queueMicrotask(sync)
  return entry.dispose
}
