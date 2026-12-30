import { shallowEqual } from '@deepseek-ai/dsh-client-store'
import type { Context } from '@deepseek-ai/cordis'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import {
  accountModeOf, enabledAccounts, isConsoleGatewayURL, visibleAccounts,
  type AccountMode, isValidAccountApiKey, ownsAccountCredential, previewRefOf,
  type AccountCommand, type GoAccount, type GoUsage, type OpencodeGoSettings,
  type AccountPoolStatus, type UsageUnavailableReason,
} from '../../shared/contracts.ts'
import type { SharedUsageStore } from '../usage/usage-store.ts'
import { createAccountActions, type ExecuteAccountCommand } from './account-actions.ts'

export interface AccountServices {
  usage: SharedUsageStore
  describeCredentials: Context['remote']['credentials']['describe']
  execute: ExecuteAccountCommand
  readPool: () => Promise<RemoteResult<AccountPoolStatus>>
}

export interface GoAccountView extends GoAccount {
  configured?: boolean
  writable?: boolean
  usage?: GoUsage
  updatedAt?: number
  stale?: boolean
  loading?: boolean
  failed?: boolean
  problem?: string
  usageReason?: UsageUnavailableReason
}

export interface GoAccountsState {
  entries: readonly GoAccountView[]
  mode: AccountMode
  activeRef: string
  balanceGateway?: boolean
  pool?: AccountPoolStatus
  busy: boolean
  blocked: boolean
  refreshing: boolean
  failure?: 'write' | 'remove' | 'read'
}

// Loads and duplicate markers are indexed by the current roster.
function poolSelection(pool: AccountPoolStatus, accounts: readonly GoAccount[]) {
  if (!shallowEqual(pool.accounts.map(row => row.ref), accounts.map(account => account.apiKeyEnv))) return undefined
  return pool.accounts.flatMap((row, index) => row.state === 'configured' && row.duplicateOf === undefined
    && accounts[index]?.enabled !== false ? [row.ref] : [])
}

export class SectionAccounts {
  private accountRows = new Map<string, Pick<GoAccountView, 'configured' | 'writable' | 'failed' | 'problem'>>()
  private accountBusy = false
  private accountRefreshing = false
  private accountFailure: GoAccountsState['failure']
  private accountEpoch = 0
  private accountsIdentity = ''
  private accountsLoaded = false
  private poolRequest = 0
  private poolStatus: AccountPoolStatus | undefined
  private poolRetry: ReturnType<typeof setTimeout> | undefined
  private disposed = false
  private replacing: string | undefined

  constructor(
    private readonly scope: ConfigForm<OpencodeGoSettings>,
    private readonly services: AccountServices,
    private readonly blocked: () => boolean,
    private readonly publish: () => void,
  ) {
    this.sync()
  }

  readonly actions = createAccountActions(command => this.run(command), () => { void this.refresh(this.accountsLoaded) },
    () => { if (!this.disposed) this.refreshPool() }, () => { this.failWrite() })

  get busy() { return this.accountBusy }

  dispose(): void {
    this.disposed = true
    this.accountEpoch++
    this.cancelPoolRetry()
  }

  state(): GoAccountsState {
    const config = this.scope.getSnapshot().value ?? {}
    const balanceGateway = isConsoleGatewayURL(config.baseURL)
    return {
      entries: visibleAccounts(config).map(account => {
        const meta = this.accountRows.get(account.apiKeyEnv)
        if (!meta?.configured || account.enabled === false) return { ...account, ...meta }
        const { reading, failure, stale, refreshing } = this.services.usage.getSnapshot(account.apiKeyEnv)
        const usageReason = failure?.reason ?? (balanceGateway ? 'balance-only' : undefined)
        const balanceOnly = usageReason === 'balance-only'
        const failed = !balanceOnly && Boolean(failure || stale)
        return {
          ...account, ...meta, ...reading, loading: !balanceOnly && refreshing, failed,
          ...(usageReason ? { usageReason } : {}),
          ...(failed && reading ? { stale: true } : {}),
          ...(failed && failure?.message ? { problem: failure.message } : {}),
        }
      }),
      mode: accountModeOf(config),
      activeRef: previewRefOf(config),
      ...(balanceGateway ? { balanceGateway: true } : {}),
      ...(this.poolStatus ? { pool: this.poolStatus } : {}),
      busy: this.accountBusy, blocked: this.blocked(), refreshing: this.accountRefreshing, failure: this.accountFailure,
    }
  }

  sync(): void {
    const config = this.scope.getSnapshot().value ?? {}
    const accounts = visibleAccounts(config)
    const identity = JSON.stringify([
      accounts.map(account => [account.id, account.apiKeyEnv, account.enabled !== false]),
      accountModeOf(config), config.singleAccountId, config.baseURL,
      config.proxyURL,
    ])
    if (identity === this.accountsIdentity) return
    this.poolRequest++
    this.cancelPoolRetry()
    this.poolStatus = undefined
    this.accountsIdentity = identity
    this.accountEpoch++
    this.accountRows.clear()
    this.accountRefreshing = false
    if (this.accountsLoaded) void this.refresh(false)
  }

  refreshCredential(ref: string): void {
    if (this.disposed) return
    if (this.replacing === ref) this.replacing = undefined
    if (!visibleAccounts(this.scope.getSnapshot().value ?? {}).some(account => account.apiKeyEnv === ref)) return
    this.accountEpoch++
    this.poolRequest++
    this.cancelPoolRetry()
    this.accountRows.delete(ref)
    this.services.usage.invalidate(ref)
    this.poolStatus = undefined
    this.publish()
    if (this.accountsLoaded) void this.refresh(false)
  }

  async refresh(force = true): Promise<void> {
    if (this.disposed) return
    this.accountsLoaded = true
    this.refreshPool()
    const epoch = ++this.accountEpoch
    const accounts = [...visibleAccounts(this.scope.getSnapshot().value ?? {})]
    this.accountRefreshing = true
    this.publish()
    try {
      const described = await this.services.describeCredentials(accounts.map(account => account.apiKeyEnv))
      if (this.disposed || epoch !== this.accountEpoch) return
      if (!described.ok) {
        this.accountFailure = 'read'
        this.markUnreadable(accounts, described.error instanceof Error ? described.error.message : String(described.error))
        return
      }
      this.accountFailure = undefined
      const reads: Promise<GoUsage>[] = []
      for (const { apiKeyEnv: ref, enabled } of accounts) {
        const info = described.value[ref]
        this.accountRows.set(ref, { configured: !!info?.configured, writable: info?.writable ?? true })
        if (enabled === false) continue
        if (info?.configured) reads.push(this.services.usage.readAccount(ref, force))
        else if (this.services.usage.getSnapshot(ref).reading) this.services.usage.invalidate(ref)
      }
      this.publish()
      await Promise.allSettled(reads)
    } catch (error) {
      if (epoch === this.accountEpoch) {
        this.accountFailure = 'read'
        this.markUnreadable(accounts, error instanceof Error ? error.message : String(error))
      }
    }
    finally { if (!this.disposed && epoch === this.accountEpoch) { this.accountRefreshing = false; this.publish() } }
  }

  private cancelPoolRetry(): void {
    if (this.poolRetry !== undefined) clearTimeout(this.poolRetry)
    this.poolRetry = undefined
  }

  private refreshPool(): void {
    const request = ++this.poolRequest
    this.cancelPoolRetry()
    const config = this.scope.getSnapshot().value ?? {}
    const enabled = new Set(enabledAccounts(config).map(account => account.id))
    const accounts = visibleAccounts(config).map(account => ({ ...account, enabled: enabled.has(account.id) }))
    const delays = [150, 500, 1200]
    const read = async (attempt: number): Promise<void> => {
      try {
        const result = await this.services.readPool()
        if (this.disposed || request !== this.poolRequest) return
        const delay = delays[attempt]
        if (!result.ok) {
          this.poolStatus = undefined
          this.publish()
          return
        }
        const pool = result.value
        const expected = poolSelection(pool, accounts)
        const matching = expected && shallowEqual(pool.eligibleRefs, expected)
        this.poolStatus = matching ? pool : undefined
        this.publish()
        if (delay !== undefined && this.accountsLoaded && (!matching || pool.accounts.some((row, i) => row.state === 'unknown' && accounts[i]?.enabled !== false))) {
          this.poolRetry = setTimeout(() => {
            this.poolRetry = undefined
            if (this.disposed || request !== this.poolRequest || !this.accountsLoaded) return
            void read(attempt + 1)
          }, delay)
        }
      } catch {
        if (!this.disposed && request === this.poolRequest) { this.poolStatus = undefined; this.publish() }
      }
    }
    void read(0)
  }

  private markUnreadable(accounts: readonly GoAccount[], message: string): void {
    const problem = message.length > 200 ? message.slice(0, 200) + '…' : message
    for (const account of accounts) this.accountRows.set(account.apiKeyEnv, { failed: true, problem })
    this.publish()
  }

  private failWrite(): void {
    if (this.disposed || this.accountBusy || this.blocked()) return
    this.accountFailure = 'write'
    this.publish()
  }

  private async run(command: AccountCommand): Promise<boolean> {
    if (this.disposed || this.accountBusy || this.blocked()) return false
    if (command.kind === 'replace-key') {
      if (this.accountRows.get(command.ref)?.writable === false) return false
      if (!isValidAccountApiKey(command.key)) {
        this.failWrite()
        return false
      }
      this.replacing = command.ref
    } else {
      if (!this.scope.getSnapshot().writable) return false
      if (command.kind === 'add' && (!command.name.trim() || command.name.trim().length > 80 || !isValidAccountApiKey(command.key))) {
        this.failWrite()
        return false
      }
      if (command.kind === 'rename' && (!command.name.trim() || command.name.trim().length > 80)) {
        this.failWrite()
        return false
      }
    }
    const ownsRemovedKey = command.kind === 'remove'
      && visibleAccounts(this.scope.getSnapshot().value ?? {}).some(account => account.apiKeyEnv === command.ref && ownsAccountCredential(account))
    this.accountBusy = true
    this.accountFailure = undefined
    this.publish()
    try {
      const accepted = await this.services.execute(command) === 'applied'
      if (!accepted) this.accountFailure = ownsRemovedKey ? 'remove' : 'write'
      // A pushed credential event may already have refreshed the row.
      if (accepted && this.replacing) this.refreshCredential(this.replacing)
      if (accepted && command.kind === 'set-account-allow-balance') this.refreshPool()
      return accepted
    } catch {
      this.accountFailure = ownsRemovedKey ? 'remove' : 'write'
      return false
    } finally {
      this.replacing = undefined
      this.accountBusy = false
      this.publish()
    }
  }
}
