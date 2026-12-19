import type { OpencodeGoModels } from './model-catalog-store.ts'

// One preference per Go model across this client's conversations. A null
// entry means the user explicitly reset to Default, even in older chats.
const KEY = 'dsh-opencode-go.reasoning.v1'
type Effort = string | null
const listeners = new Set<() => void>()
let fallback: string | undefined
let raw: string | undefined
let enabled = true
let entries = new Map<string, Effort>()
let revision = 0

function read() {
  let value = fallback
  try { value ??= localStorage.getItem(KEY) ?? '' } catch { value = '' }
  if (value === raw) return
  raw = value
  revision++
  enabled = true
  entries = new Map()
  try {
    const data = JSON.parse(value || '{}')
    enabled = data?.enabled !== false
    if (!Array.isArray(data?.models)) return
    for (const row of data.models.slice(-256)) {
      if (!Array.isArray(row)) continue
      const [id, effort] = row
      if (typeof id === 'string' && id && (effort === null || typeof effort === 'string' && effort)) {
        entries.set(id, effort)
      }
    }
  } catch { /* A damaged preference must not prevent selecting a model. */ }
}

function save() {
  raw = JSON.stringify({ enabled, models: [...entries] })
  try {
    localStorage.setItem(KEY, raw)
    fallback = undefined
  } catch { fallback = raw }
  for (const listener of listeners) listener()
}

function storageChanged(event: StorageEvent) {
  if (event.key === KEY || event.key === null) {
    for (const listener of listeners) listener()
  }
}

export const reasoningMemory = {
  subscribe(listener: () => void) {
    if (!listeners.size && typeof window !== 'undefined') window.addEventListener('storage', storageChanged)
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
      if (!listeners.size && typeof window !== 'undefined') window.removeEventListener('storage', storageChanged)
    }
  },
  enabled() { read(); return enabled },
  count() { read(); return entries.size },
  revision() { read(); return revision },
  get(id: string) { read(); return enabled ? entries.get(id) : undefined },
  setEnabled(next: boolean) {
    read()
    enabled = next
    revision++
    save()
  },
  clear() {
    read()
    revision++
    entries.clear()
    save()
  },
  remember(id: string, effort: Effort) {
    read()
    if (!enabled) return
    entries.delete(id)
    entries.set(id, effort)
    if (entries.size > 256) entries.delete(entries.keys().next().value!)
    save()
  },
  prune(remove: (id: string, effort: Effort) => boolean) {
    read()
    const before = entries.size
    for (const [id, effort] of entries) if (remove(id, effort)) entries.delete(id)
    if (entries.size !== before) save()
  },
}

// The DSH picker omits hidden models. Only the complete Go catalog can
// establish delisting. A partial listing or failed refresh is inconclusive.
export function cleanDelistedModels(catalog: OpencodeGoModels) {
  if (catalog.status !== 'ready' || catalog.stale || catalog.refreshing || catalog.warning ||
    catalog.message || !catalog.entries.length) return
  const ids = new Set(catalog.entries.map(model => model.id))
  reasoningMemory.prune(id => !ids.has(id))
}
