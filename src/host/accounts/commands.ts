import { credentialRef, normalizeApiKey, type CredentialProvider } from '@deepseek-ai/dsh-credentials'
import {
  ACCOUNT_REF_PREFIX, DEFAULT_GO_PLAN, MAX_ACCOUNTS, PROFILE_ENTRY_ID,
  accountRefOf, accountsOf, moveAccountFirst, usesAccountPool, parseAccountCommand,
  type AccountCommand, type AccountSettings, type GoAccount, type GoPlan, type SettingsWriteResult,
} from '../../shared/contracts.ts'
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

function syncedPlanPatch(accounts: readonly GoAccount[], previousPlan: GoPlan | undefined): { goPlan: GoPlan } | Record<string, never> {
  const nextPlan = accounts[0]?.plan ?? (previousPlan && previousPlan !== DEFAULT_GO_PLAN ? DEFAULT_GO_PLAN : undefined)
  return nextPlan ? { goPlan: nextPlan } : {}
}

export function ownsAccountCredential(account: GoAccount): boolean {
  return /^[a-f0-9]{32}$/.test(account.id) && account.apiKeyEnv === ACCOUNT_REF_PREFIX + account.id.toUpperCase()
}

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

  private async restoreRemovedKey(connection: Connection, account: GoAccount, previous: string): Promise<void> {
    const id = credentialRef(account.apiKeyEnv)
    if (this.connection !== connection || await connection.credentials.resolve(id)) return
    const accounts = accountsOf(this.read(connection).value)
    if (accounts.some(entry => entry.id === account.id && entry.apiKeyEnv === account.apiKeyEnv)) {
      await connection.credentials.set(id, previous)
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
    if (command.kind === 'enable-pool' || command.kind === 'set-account-enabled') {
      const entries = accountsOf(value)
      if (command.kind === 'enable-pool' ? usesAccountPool(value)
        : !usesAccountPool(value) || !entries.some(row => row.apiKeyEnv === command.ref)) return 'rejected'
      const accounts = entries.map(({ participateInSubagentPool: _legacy, ...entry }) => ({
        ...entry, enabled: command.kind === 'set-account-enabled' && command.ref === entry.apiKeyEnv
          ? command.value : entry.enabled !== false,
      }))
      return command.kind === 'enable-pool'
        ? write({ accounts, autoSwitch: false, autoAssignSubagents: false, excludeDefaultFromSubagentPool: false })
        : write({ accounts })
    }
    if (command.kind === 'auto-switch') return write({ autoSwitch: command.value })
    if (command.kind === 'set-auto-assign-subagents' || command.kind === 'select-eligible-subagent-pool'
      || command.kind === 'clear-subagent-pool' || command.kind === 'set-subagent-pool') {
      const accounts = accountsOf(value)
      const pool = this.health.pool(value)
      const enable = command.kind === 'set-auto-assign-subagents'
      if (enable) {
        if (!command.value) return write({ autoAssignSubagents: false })
        if (pool.configuredCount < 2) return 'rejected'
        if (pool.ready) return write({ autoAssignSubagents: true })
      }
      const selected = new Set<string>()
      if (command.kind === 'set-subagent-pool') {
        for (const id of command.ids) {
          const account = accounts.find(entry => entry.id === id)
          if (!account || pool.accounts.some(row => row.ref === account.apiKeyEnv && row.duplicateOf)) return 'rejected'
          selected.add(account.apiKeyEnv)
        }
      } else if (command.kind !== 'clear-subagent-pool') {
        const excluded = value.excludeDefaultFromSubagentPool ? accountRefOf(value) : undefined
        for (const row of pool.accounts) {
          if (row.state === 'configured' && !row.duplicateOf && row.ref !== excluded) selected.add(row.ref)
        }
        if (!selected.size) return 'rejected'
      }
      return write({
        accounts: accounts.map(entry => ({ ...entry, participateInSubagentPool: selected.has(entry.apiKeyEnv) })),
        ...(enable ? { autoAssignSubagents: true } : {}),
      })
    }
    if (command.kind === 'set-exclude-default-from-subagent-pool') return write({ excludeDefaultFromSubagentPool: command.value })
    if (command.kind === 'add') {
      const ref = ACCOUNT_REF_PREFIX + command.id.toUpperCase()
      if (value.accounts?.some(account => account.id === command.id && account.apiKeyEnv === ref)) return 'applied'
      const previousRef = accountRefOf(value)
      const accounts = accountsOf(value)
      const conflicts = (rows: readonly GoAccount[]) => rows.length >= MAX_ACCOUNTS
        || rows.some(account => account.id === command.id || account.apiKeyEnv === ref)
      if (conflicts(accounts)) return 'rejected'
      const [target, ...configured] = await Promise.all([ref, ...accounts.map(entry => entry.apiKeyEnv)]
        .map(ref => credentials.describe(credentialRef(ref))))
      if (target.configured || !target.writable || conflicts(accountsOf(this.read(connection).value))) return 'rejected'
      await credentials.set(credentialRef(ref), command.key.trim())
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
          ...(usesAccountPool(value) ? { enabled: true } : {}),
          apiKeyEnv: ref,
          ...(command.plan ? { plan: command.plan } : {}),
          ...(command.participate ? { participateInSubagentPool: true } : {}),
        }
        const selected = accountRefOf(value) === previousRef && configured.every(info => !info.configured) ? ref : accountRefOf(value)
        const next = [...moveAccountFirst([...retained, added], selected)]
        const result = await write({
          accounts: next,
          apiKeyEnv: next[0]!.apiKeyEnv,
          ...(command.plan ? syncedPlanPatch(next, value.goPlan) : {}),
        })
        this.publishCredential(ref, command.key)
        return result
      } catch (error) {
        await this.discardUnusedKey(connection, ref, command.key.trim()).catch(() => {
          this.logger.warn('llm-opencode-go: could not clean up an unused account credential')
        })
        throw error
      }
    }
    const account = accountsOf(value).find(account => account.apiKeyEnv === command.ref)
    if (!account) return 'rejected'
    if (command.kind === 'set-subagent-pool-participation') {
      if (command.value && this.health.pool(value).accounts.some(entry => entry.ref === command.ref && entry.duplicateOf !== undefined)) return 'rejected'
      return write({
        accounts: accountsOf(value).map(entry => entry.id === account.id ? { ...entry, participateInSubagentPool: command.value } : entry),
        apiKeyEnv: accountRefOf(value),
      })
    }
    if (command.kind === 'replace-key') {
      const info = await credentials.describe(credentialRef(command.ref))
      if (!info.writable) return 'rejected'
      if (!accountsOf(this.read(connection).value).some(entry => entry.id === account.id && entry.apiKeyEnv === command.ref)) return 'rejected'
      await credentials.set(credentialRef(command.ref), command.key.trim())
      this.publishCredential(command.ref, command.key)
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
        const result = await write({
          accounts: [...accounts],
          apiKeyEnv: accounts[0]?.apiKeyEnv ?? accountRefOf(value),
          ...(accounts.length > 0 ? syncedPlanPatch(accounts, value.goPlan) : {}),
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
    const accounts = [...accountsOf(value)]
    if (command.kind === 'rename') return write({
      accounts: accounts.map(account => account.apiKeyEnv === command.ref ? { ...account, name: command.name.trim() } : account),
    })
    if (command.kind === 'set-plan') {
      return write({
        accounts: accounts.map(entry => entry.apiKeyEnv === command.ref ? { ...entry, plan: command.plan } : entry),
        ...(command.ref === accountRefOf(value) ? { goPlan: command.plan } : {}),
      })
    }
    if (command.kind === 'select') {
      const next = [...moveAccountFirst(accounts, command.ref)]
      return write({
        accounts: next,
        apiKeyEnv: command.ref,
        ...syncedPlanPatch(next, value.goPlan),
      })
    }
    const from = accounts.findIndex(account => account.apiKeyEnv === command.ref)
    if (from < 0 || command.toIndex >= accounts.length) return 'rejected'
    if (from === command.toIndex) return 'applied'
    const [moved] = accounts.splice(from, 1)
    accounts.splice(command.toIndex, 0, moved!)
    return write({
      accounts,
      apiKeyEnv: accounts[0]!.apiKeyEnv,
      ...syncedPlanPatch(accounts, value.goPlan),
    })
  }
}
