import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { cachePath, writeCacheFile } from '../cache-file.ts'
import type { GoAccount } from '../../shared/contracts.ts'

const digest = (...values: string[]) => createHash('sha256').update(JSON.stringify(values)).digest('hex')
const MAX_BINDINGS = 4096

// Only opaque session/account identifiers are cached. Never persist keys or prompts.
export class SessionAffinity {
  private readonly entries = new Map<string, string>()
  private writing?: Promise<void>
  private dirty = false

  constructor(private readonly file = cachePath('go.sessions.json')) {
    try {
      const stat = statSync(file)
      if (!stat.isFile() || stat.size > 1024 * 1024) return
      const rows: unknown = JSON.parse(readFileSync(file, 'utf8'))
      if (!Array.isArray(rows)) return
      for (const row of rows.slice(-MAX_BINDINGS)) {
        if (Array.isArray(row) && row.length === 2 && row.every(s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s))) {
          this.entries.set(row[0], row[1])
        }
      }
    } catch { /* A missing or corrupt cache is a cold start. */ }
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
    this.writing = writeCacheFile(this.file, [...this.entries]).then(() => {
      this.writing = undefined
      if (this.dirty) this.schedule()
    })
  }

  async flush() {
    while (this.writing) await this.writing
  }
}
