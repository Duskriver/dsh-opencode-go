import { credentialRef, normalizeApiKey, type CredentialProvider } from '@deepseek-ai/dsh-credentials'
import {
  ACCOUNT_REF_PREFIX, MAX_ACCOUNTS, PROFILE_ENTRY_ID,
  accountModeOf, accountRefOf, accountsOf, ownsAccountCredential, parseAccountCommand,
  type AccountCommand, type AccountSettings, type GoAccount, type SettingsWriteResult,
} from '../../shared/contracts.ts'
export { ownsAccountCredential }
import type { GoAccountHealth } from './health.ts'

export interface AccountSettingsWriter {
  describe(): readonly { ns: string; revision: number; value: unknown }[]
  mutate(ns: string, ops: readonly { op: 'set'; path: string[]; value: unknown }[], expectedRevision?: number): Promise<unknown>
}

function accountSettingsRow(settings: AccountSettingsWriter) {
  const rows = settings.describe()
  return rows.find(row => row.ns === PROFILE_ENTRY_ID)
}

export type AccountCredentials = Pick<CredentialProvider, 'describe' | 'resolve' | 'set' | 'unset'>

type Connection = { settings: AccountSettingsWriter; credentials: AccountCredentials }

export class GoAccountCommands {
  private connection: Connection | undefined
  private queue: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly logger: { warn(message: string): void },
    private readonly health: GoAccountHealth,
    private readonly settingsChanged: () => void,
  ) {}

  connect(settings: AccountSettingsWriter, credentials: AccountCredentials): () => void {
    const connection = this.connection = { settings, credentials }
    this.settingsChanged()
    return () => {
      if (this.connection !== connection) return
      this.connection = undefined
      this.settingsChanged()
    }
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const pending = this.queue.then(work)
    this.queue = pending.catch(() => {})
    return pending
  }

  private read(connection: Connection) {
    if (this.connection !== connection) throw new Error('Account connection changed')
    const row = accountSettingsRow(connection.settings)
    if (!row) throw new Error('Account settings are unavailable')
    return { ...row, value: row.value as AccountSettings }
  }

  execute(raw: AccountCommand): Promise<SettingsWriteResult> {
    const command = parseAccountCommand(raw)
    const connection = this.connection
    return this.enqueue(async () => {
      if (!connection || this.connection !== connection) return 'rejected'
      try { return await this.executeCommand(connection, command) }
      catch {
        this.logger.warn('llm-opencode-go: account command failed; reload settings and retry')
        return 'unknown'
      }
    })
  }

  private publishCredential(ref: string, key: string): void {
    const parsed = normalizeApiKey(key)
    this.health.publish(ref, this.health.version(ref), parsed.ok ? { key: parsed.value } : 'unavailable')
  }

  // The credential provider and settings store commit separately. Re-read both
  // before compensating so a failed command cannot undo a newer owner's update.
  private async discardUnusedKey({ settings, credentials }: Connection, ref: string, key: string): Promise<void> {
    const id = credentialRef(ref)
    if ((await credentials.resolve(id))?.value !== key) return
    const row = accountSettingsRow(settings)
    if (!row || accountsOf(row.value as AccountSettings).some(entry => entry.apiKeyEnv === ref)) return
    await credentials.unset(id)
  }

  private async restoreRemovedKey({ settings, credentials }: Connection, account: GoAccount, previous: string): Promise<void> {
    const id = credentialRef(account.apiKeyEnv)
    if (await credentials.resolve(id)) return
    const row = accountSettingsRow(settings)
    if (!row) return
    const accounts = accountsOf(row.value as AccountSettings)
    if (accounts.some(entry => entry.id === account.id && entry.apiKeyEnv === account.apiKeyEnv)) {
      await credentials.set(id, previous)
    }
  }

  private async executeCommand(connection: Connection, command: AccountCommand): Promise<SettingsWriteResult> {
    const { credentials } = connection
    let row = this.read(connection)
    let value = row.value
    const write = async (patch: Partial<AccountSettings>): Promise<SettingsWriteResult> => {
      if (this.connection !== connection) return 'rejected'
      const ops = Object.entries(patch).map(([field, value]) => ({ op: 'set' as const, path: [field], value }))
      // Always use the revision of the very row from which this patch was derived.
      await connection.settings.mutate(row.ns, ops, row.revision)
      this.settingsChanged()
      return 'applied'
    }
    if (command.kind === 'set-account-mode') {
      return write({ accountMode: command.mode })
    }
    if (command.kind === 'add') {
      const parsed = normalizeApiKey(command.key)
      if (!parsed.ok) return 'rejected'
      const ref = ACCOUNT_REF_PREFIX + command.id.toUpperCase()
      if (value.accounts?.some(account => account.id === command.id && account.apiKeyEnv === ref)) return 'applied'
      const accounts = accountsOf(value)
      const conflicts = (rows: readonly GoAccount[]) => rows.length >= MAX_ACCOUNTS
        || rows.some(account => account.id === command.id || account.apiKeyEnv === ref)
      if (conflicts(accounts)) return 'rejected'
      const target = await credentials.describe(credentialRef(ref))
      if (target.configured || !target.writable || conflicts(accountsOf(this.read(connection).value))) return 'rejected'
      await credentials.set(credentialRef(ref), parsed.value)
      try {
        row = this.read(connection)
        value = row.value
        const retained = accountsOf(value)
        if (conflicts(retained)) {
          throw new Error('Account list changed while storing the credential')
        }
        const added: GoAccount = {
          id: command.id,
          name: command.name.trim(),
          enabled: true,
          apiKeyEnv: ref,
          ...(command.allowBalance ? { allowBalance: true } : {}),
        }
        const next = [...retained, added]
        const result = await write({
          accounts: next,
          ...(!retained.length && accountModeOf(value) === 'single'
            ? { accountMode: 'single', singleAccountId: added.id } : {}),
          apiKeyEnv: retained.length ? accountRefOf(value) : ref,
        })
        this.publishCredential(ref, parsed.value)
        return result
      } catch (error) {
        await this.discardUnusedKey(connection, ref, parsed.value).catch(() => {
          this.logger.warn('llm-opencode-go: could not clean up an unused account credential')
        })
        throw error
      }
    }
    const account = accountsOf(value).find(account => account.apiKeyEnv === command.ref)
    if (!account) return 'rejected'
    if (command.kind === 'select-single-account') {
      if (accountModeOf(value) !== 'single') return 'rejected'
      return write({ singleAccountId: account.id })
    }
    if (command.kind === 'set-account-enabled') {
      if (accountModeOf(value) === 'single') return 'rejected'
      return write({
        accounts: accountsOf(value).map(entry => entry.id === account.id ? { ...entry, enabled: command.value } : entry),
      })
    }
    if (command.kind === 'set-account-allow-balance') {
      const result = await write({
        accounts: accountsOf(value).map(entry => {
          if (entry.id !== account.id) return entry
          if (command.value) return { ...entry, allowBalance: true }
          const { allowBalance: _off, ...rest } = entry
          return rest
        }),
      })
      if (result === 'applied' && command.value) this.health.clearQuotaCooldown(command.ref)
      return result
    }
    if (command.kind === 'replace-key') {
      const parsed = normalizeApiKey(command.key)
      if (!parsed.ok) return 'rejected'
      const info = await credentials.describe(credentialRef(command.ref))
      if (!info.writable) return 'rejected'
      if (!accountsOf(this.read(connection).value).some(entry => entry.id === account.id && entry.apiKeyEnv === command.ref)) return 'rejected'
      await credentials.set(credentialRef(command.ref), parsed.value)
      this.publishCredential(command.ref, parsed.value)
      return 'applied'
    }
    if (command.kind === 'remove') {
      let previous: Awaited<ReturnType<AccountCredentials['resolve']>>
      if (ownsAccountCredential(account)) {
        const info = await credentials.describe(credentialRef(command.ref))
        if (info.configured && !info.writable) return 'rejected'
        previous = await credentials.resolve(credentialRef(command.ref))
        if (!accountsOf(this.read(connection).value).some(entry => entry.id === account.id && entry.apiKeyEnv === command.ref)) return 'rejected'
        if (info.configured) await credentials.unset(credentialRef(command.ref))
      }
      try {
        row = this.read(connection)
        value = row.value
        const current = accountsOf(value)
        if (!current.some(entry => entry.id === account.id && entry.apiKeyEnv === command.ref)) {
          throw new Error('Account changed while removing the credential')
        }
        const accounts = current.filter(entry => entry.id !== account.id)
        const currentRef = accountRefOf(value)
        const result = await write({
          accounts: [...accounts],
          ...(value.singleAccountId === account.id ? { singleAccountId: '' } : {}),
          ...(!accounts.length ? { accountMode: accountModeOf(value) } : {}),
          apiKeyEnv: accounts.some(entry => entry.apiKeyEnv === currentRef)
            ? currentRef
            : accounts[0]?.apiKeyEnv ?? currentRef,
        })
        this.health.forget(command.ref)
        return result
      } catch (error) {
        if (previous) await this.restoreRemovedKey(connection, account, previous.value).catch(() => {
          this.logger.warn('llm-opencode-go: could not restore an account credential after a refused removal')
        })
        throw error
      }
    }
    const accounts = accountsOf(value)
    return write({
      accounts: accounts.map(account => account.apiKeyEnv === command.ref ? { ...account, name: command.name.trim() } : account),
    })
  }
}
