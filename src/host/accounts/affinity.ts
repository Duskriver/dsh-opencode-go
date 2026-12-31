import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { cachePath, writeCacheFile } from '../cache-file.ts'
import type { GoAccount } from '../../shared/contracts.ts'

export const digest = (...values: string[]) => createHash('sha256').update(JSON.stringify(values)).digest('hex')
const MAX_BINDINGS = 4096
const HASH = /^[a-f0-9]{64}$/
export type SavedRule = { mode: 'auto' | 'lock' | 'follow'; children: boolean; target?: string }

// Only opaque session/account identifiers are cached. Never persist keys or prompts.
export class SessionAffinity {
  private readonly entries = new Map<string, string>()
  private readonly rules = new Map<string, SavedRule>()
  private writing?: Promise<void>
  private dirty = false

  constructor(private readonly file = cachePath('go.sessions.json')) {
    try {
      const stat = statSync(file)
      if (!stat.isFile() || stat.size > 2 * 1024 * 1024) return
      const rows: unknown = JSON.parse(readFileSync(file, 'utf8'))
      if (!Array.isArray(rows)) return
      for (const row of rows.slice(-2 * MAX_BINDINGS)) {
        if (Array.isArray(row) && row.length === 2 && row.every(s => typeof s === 'string' && HASH.test(s))) {
          this.entries.set(row[0], row[1])
        } else if (Array.isArray(row) && row.length === 4 && typeof row[0] === 'string' && HASH.test(row[0])
          && ['lock', 'auto', 'follow'].includes(row[1]) && typeof row[2] === 'boolean'
          && (row[1] === 'lock' ? typeof row[3] === 'string' && HASH.test(row[3]) : row[3] === null)) {
          this.rules.set(row[0], { mode: row[1], children: row[2], target: row[3] ?? undefined })
        }
      }
    } catch { /* A missing or corrupt cache is a cold start. */ }
  }

  rule(id: string) {
    return this.rules.size ? this.rules.get(digest(id)) : undefined
  }

  // Explicit rules are separate from evictable affinity. Removing a key must
  // never quietly turn a hard lock into automatic routing.
  saveRule(id: string, rule?: SavedRule): boolean {
    const key = digest(id)
    if (rule) {
      if (!this.rules.has(key) && this.rules.size >= MAX_BINDINGS) return false
      this.rules.set(key, rule)
    } else if (!this.rules.delete(key)) return true
    this.schedule()
    return true
  }

  restore(session: string, gateway: string, accounts: readonly GoAccount[]) {
    const hash = this.entries.get(digest(session))
    return hash && accounts.find(a => a.enabled !== false && digest(gateway, a.id, a.apiKeyEnv) === hash)?.apiKeyEnv
  }

  save(session: string, gateway: string, account: GoAccount) {
    const key = digest(session)
    const value = digest(gateway, account.id, account.apiKeyEnv)
    if (this.entries.get(key) === value) return
    this.entries.delete(key)
    this.entries.set(key, value)
    if (this.entries.size > MAX_BINDINGS) this.entries.delete(this.entries.keys().next().value!)
    this.schedule()
  }

  forget(session: string) {
    if (this.entries.delete(digest(session))) this.schedule()
  }

  forgetAccount(gateway: string, account: Pick<GoAccount, 'id' | 'apiKeyEnv'>) {
    const target = digest(gateway, account.id, account.apiKeyEnv)
    let removed = false
    for (const [key, value] of this.entries) {
      if (value === target) {
        this.entries.delete(key)
        removed = true
      }
    }
    if (removed) this.schedule()
  }

  private schedule() {
    if (this.writing) { this.dirty = true; return }
    this.dirty = false
    const rules = [...this.rules].map(([id, rule]) => [id, rule.mode, rule.children, rule.target ?? null])
    this.writing = writeCacheFile(this.file, [...this.entries, ...rules]).then(() => {
      this.writing = undefined
      if (this.dirty) this.schedule()
    })
  }

  async flush() {
    while (this.writing) await this.writing
  }
}
