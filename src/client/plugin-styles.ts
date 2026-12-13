const PLUGIN_NAME = 'dsh-opencode-go'
const INSTANCE_ID = Math.random().toString(36).slice(2, 10)

const registeredStyles = new Map<string, string>()
const mountedOwners = new Set<string>()
let ownerSequence = 0

function escapeAttr(value: string): string {
  return value.replace(/["\\]/g, '\\$&')
}

function upsertStyle(id: string, cssText: string, owner?: string): HTMLStyleElement | null {
  if (typeof document === 'undefined' || document.head === null) return null
  const selector = `style[data-plugin-css="${escapeAttr(id)}"]`
  let style = document.querySelector<HTMLStyleElement>(selector)
  if (style === null) {
    style = document.createElement('style')
    style.dataset.plugin = PLUGIN_NAME
    style.dataset.pluginCss = id
    style.textContent = cssText
    document.head.appendChild(style)
  } else {
    if (style.dataset.plugin !== PLUGIN_NAME) style.dataset.plugin = PLUGIN_NAME
    if (style.textContent !== cssText) style.textContent = cssText
    if (!document.head.contains(style)) document.head.appendChild(style)
  }
  if (owner !== undefined) style.dataset.pluginOwner = owner
  return style
}

export function registerPluginStyle(id: string, cssText: string): void {
  registeredStyles.set(id, cssText)
  const activeOwner = mountedOwners.size > 0 ? [...mountedOwners].at(-1) : undefined
  upsertStyle(id, cssText, activeOwner)
}

export function mountPluginStyles(): () => void {
  const owner = `${INSTANCE_ID}-${++ownerSequence}`
  mountedOwners.add(owner)
  for (const [id, cssText] of registeredStyles) {
    upsertStyle(id, cssText, owner)
  }
  if (typeof document !== 'undefined' && document.head !== null) {
    for (const node of Array.from(document.querySelectorAll<HTMLStyleElement>(`style[data-plugin="${PLUGIN_NAME}"]`))) {
      const cssId = node.dataset.pluginCss
      if (cssId?.endsWith('.module.css') && !registeredStyles.has(cssId)) {
        node.remove()
      }
    }
  }
  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    mountedOwners.delete(owner)
    if (mountedOwners.size > 0) {
      const activeOwner = [...mountedOwners].at(-1)!
      for (const [id, cssText] of registeredStyles) {
        upsertStyle(id, cssText, activeOwner)
      }
      return
    }
    if (typeof document === 'undefined') return
    for (const id of registeredStyles.keys()) {
      const style = document.querySelector<HTMLStyleElement>(`style[data-plugin-css="${escapeAttr(id)}"]`)
      if (style !== null && style.dataset.pluginOwner === owner) {
        style.remove()
      }
    }
  }
}

export function resetPluginStyleRegistryForTests(): void {
  registeredStyles.clear()
  mountedOwners.clear()
}
