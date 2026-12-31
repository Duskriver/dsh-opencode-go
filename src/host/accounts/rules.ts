import type { OpencodeGoConfig } from '../../shared/contracts.ts'
import type { RouteControl, RouteRule } from '../../shared/routes.ts'
import { digest, type SavedRule, type SessionAffinity } from './affinity.ts'
import { accountGateway } from './health.ts'

export interface EffectiveRule extends RouteControl {
  ref?: string
}

// Ancestor policies are resolved on demand, never copied into child bindings.
// This makes relocking atomic and restores independent preferences on unlock.
export class SessionRules {
  private readonly explicit = new Map<string, SavedRule>()
  private readonly parents = new Map<string, string>()

  constructor(private readonly affinity?: SessionAffinity) {}

  link(id: string, parent: string) {
    if (id && parent && id !== parent && parent.length <= 512) this.parents.set(id, parent)
  }

  parent(id: string) { return this.parents.get(id) }

  descendsFrom(id: string, ancestor: string) {
    const seen = new Set<string>()
    for (let key = this.parents.get(id); key && !seen.has(key); key = this.parents.get(key)) {
      if (key === ancestor) return true
      seen.add(key)
    }
    return false
  }

  restore(id: string) {
    const current = this.explicit.get(id)
    if (current) return current
    const saved = this.affinity?.rule(id)
    if (saved) this.explicit.set(id, saved)
    return saved
  }

  ids() { return this.explicit.keys() }

  set(id: string, rule: RouteRule, config: OpencodeGoConfig): boolean {
    if (rule.mode === 'follow' && !this.parents.has(id)) return false
    const account = config.accounts.find(account => account.apiKeyEnv === rule.ref)
    if (rule.mode === 'lock' && !account) return false
    const value: SavedRule | undefined = rule.mode === 'auto' && !rule.children ? undefined : {
      mode: rule.mode, children: rule.children,
      target: account && digest(accountGateway(config), account.id, account.apiKeyEnv),
    }
    if (this.affinity && !this.affinity.saveRule(id, value)) return false
    if (value) this.explicit.set(id, value)
    else this.explicit.delete(id)
    return true
  }

  remove(id: string) {
    this.parents.delete(id)
    this.explicit.delete(id)
    this.affinity?.saveRule(id)
    for (const [child, parent] of this.parents) if (parent === id) this.parents.delete(child)
  }

  resolve(id: string, config: OpencodeGoConfig, preferred: (session: string) => string | undefined): EffectiveRule | undefined {
    const chain: string[] = []
    const seen = new Set<string>()
    for (let key: string | undefined = id; key && !seen.has(key); key = this.parents.get(key)) {
      seen.add(key)
      chain.push(key)
    }
    let inherited: EffectiveRule | undefined
    let current: EffectiveRule | undefined
    for (const key of chain.reverse()) {
      const own = this.restore(key)
      const parent: EffectiveRule | undefined = current
      current = undefined
      if (inherited?.mode === 'lock') return inherited
      if (own?.mode === 'lock') {
        const gateway = accountGateway(config)
        const account = config.accounts.find(row => digest(gateway, row.id, row.apiKeyEnv) === own.target)
        current = { mode: 'lock', children: own.children, ref: account?.apiKeyEnv }
      } else if (inherited) {
        current = inherited
      } else if (own?.mode === 'follow') {
        const parentId = this.parents.get(key)
        current = { mode: 'follow', children: own.children, ref: parent?.ref ?? (parentId && preferred(parentId)) }
      } else if (own?.children) {
        current = { mode: 'auto', children: true, ref: preferred(key) }
      }
      if (own?.children && !current?.inheritedFrom) {
        inherited = { mode: current?.mode === 'lock' ? 'lock' : 'follow', children: true, inheritedFrom: key, ref: current?.ref }
      }
    }
    return current
  }
}
