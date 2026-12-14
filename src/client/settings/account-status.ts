import { shallowEqual } from '@deepseek-ai/dsh-client-store'
import type { Context } from '@deepseek-ai/cordis'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import {
  accountRefOf, accountsOf, usesAccountPool, previewRefOf, type AccountCommand, type GoAccount, type GoUsage, type OpencodeGoSettings, type SubagentPoolStatus,
} from '../../shared/contracts.ts'
import type { SharedUsageStore } from '../usage/usage-store.ts'
import { createAccountActions, type ExecuteAccountCommand } from './account-actions.ts'

export interface AccountServices {
  usage: SharedUsageStore
  describeCredentials: Context['remote']['credentials']['describe']
  execute: ExecuteAccountCommand
  readSubagentPool: () => Promise<RemoteResult<SubagentPoolStatus>>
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
}

export interface GoAccountsState {
  unified: boolean
  entries: readonly GoAccountView[]
  activeRef: string
  autoSwitch: boolean
  autoAssignSubagents: boolean
  excludeDefaultFromSubagentPool: boolean
  subagentPool?: SubagentPoolStatus
  busy: boolean
  blocked: boolean
  refreshing: boolean
  failure?: 'write' | 'remove' | 'read'
}

export function subagentPoolBlocker(state: GoAccountsState, writable: boolean) {
  if (!writable) return 'subagentPoolReadOnly' as const
  const pool = state.subagentPool
  if (!pool || pool.accounts.some(account => account.state === 'unknown')) return 'subagentPoolPending' as const
  if (pool.configuredCount < 2) return 'subagentPoolNeedsAccounts' as const
  return undefined
}

export function subagentPoolProblem(state: GoAccountsState, writable: boolean) {
  const blocker = subagentPoolBlocker(state, writable)
  if (blocker !== undefined) return blocker
  if (state.subagentPool!.ready) return undefined
  return 'subagentPoolNeedsSelection' as const
}

export function subagentPoolCooling(state: GoAccountsState): boolean {
  const pool = state.subagentPool
  return state.autoAssignSubagents && pool?.ready === true && pool.coolingRefs?.length === pool.eligibleRefs.length
}

// Only project rows when they still describe this exact account order. The
// first account for a duplicate key may change after reordering or selection.
function poolSelection(pool: SubagentPoolStatus, accounts: readonly GoAccount[], excluded?: string) {
  if (!shallowEqual(pool.accounts.map(row => row.ref), accounts.map(account => account.apiKeyEnv))) return undefined
  const unified = usesAccountPool({ accounts })
  return pool.accounts.flatMap((row, index) => row.state === 'configured' && row.duplicateOf === undefined
    && (unified ? accounts[index]?.enabled !== false : row.ref !== excluded && accounts[index]?.participateInSubagentPool) ? [row.ref] : [])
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
  private poolIdentity = ''
  private poolStatus: SubagentPoolStatus | undefined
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
    () => { if (!this.disposed) this.refreshSubagentPool() })

  get busy() { return this.accountBusy }

  dispose(): void {
    this.disposed = true
    this.accountEpoch++
    this.cancelPoolRetry()
  }

  state(): GoAccountsState {
    const config = this.scope.getSnapshot().value ?? {}
    return {
      entries: accountsOf(config).map(account => {
        const meta = this.accountRows.get(account.apiKeyEnv)
        if (!meta?.configured || account.enabled === false) return { ...account, ...meta }
        const { reading, failure, stale, refreshing } = this.services.usage.getSnapshot(account.apiKeyEnv)
        const failed = Boolean(failure || stale)
        return {
          ...account, ...meta, ...reading, loading: refreshing, failed,
          ...(failed && reading ? { stale: true } : {}),
          ...(failure?.message ? { problem: failure.message } : {}),
        }
      }),
      unified: usesAccountPool(config), activeRef: previewRefOf(config), autoSwitch: config.autoSwitch === true,
      autoAssignSubagents: config.autoAssignSubagents === true,
      excludeDefaultFromSubagentPool: config.excludeDefaultFromSubagentPool === true,
      ...(this.poolStatus ? { subagentPool: this.poolStatus } : {}),
      busy: this.accountBusy, blocked: this.blocked(), refreshing: this.accountRefreshing, failure: this.accountFailure,
    }
  }

  sync(): void {
    const config = this.scope.getSnapshot().value ?? {}
    const accounts = accountsOf(config)
    const poolIdentity = JSON.stringify([accounts.map(account => [account.id, account.apiKeyEnv, account.enabled, account.participateInSubagentPool === true]),
      config.excludeDefaultFromSubagentPool === true, config.autoAssignSubagents === true])
    const poolChanged = poolIdentity !== this.poolIdentity
    if (poolChanged) {
      this.poolIdentity = poolIdentity
      if (usesAccountPool(config)) this.poolStatus = undefined
      if (this.poolStatus) {
        const excluded = config.excludeDefaultFromSubagentPool ? accountRefOf(config) : undefined
        const eligibleRefs = poolSelection(this.poolStatus, accounts, excluded)
        if (eligibleRefs) {
          const coolingRefs = this.poolStatus.coolingRefs?.filter(ref => eligibleRefs.includes(ref))
          const { coolingRefs: _droppedCooling, ...restPool } = this.poolStatus
          this.poolStatus = {
            ...restPool,
            eligibleRefs,
            ready: this.poolStatus.configuredCount >= 2 && eligibleRefs.length > 0,
            ...(coolingRefs?.length ? { coolingRefs } : {}),
          }
        } else {
          this.poolStatus = undefined
        }
      }
    }
    const identity = JSON.stringify([
      accounts.map(account => [account.id, account.apiKeyEnv, account.enabled !== false] as const)
        .sort((left, right) => left[1] < right[1] ? -1 : left[1] > right[1] ? 1 : 0),
      config.baseURL,
      config.proxyURL,
    ])
    if (identity === this.accountsIdentity) {
      if (poolChanged && this.accountsLoaded) this.refreshSubagentPool()
      return
    }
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
    if (!accountsOf(this.scope.getSnapshot().value ?? {}).some(account => account.apiKeyEnv === ref)) return
    this.accountEpoch++
    this.accountRows.delete(ref)
    this.services.usage.invalidate(ref)
    this.poolStatus = undefined
    this.publish()
    if (this.accountsLoaded) void this.refresh(false)
  }

  async refresh(force = true): Promise<void> {
    if (this.disposed) return
    this.accountsLoaded = true
    this.refreshSubagentPool()
    const epoch = ++this.accountEpoch
    const accounts = [...accountsOf(this.scope.getSnapshot().value ?? {})]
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

  private refreshSubagentPool(): void {
    const request = ++this.poolRequest
    this.cancelPoolRetry()
    const config = this.scope.getSnapshot().value ?? {}
    const accounts = accountsOf(config)
    const excluded = config.excludeDefaultFromSubagentPool ? accountRefOf(config) : undefined
    const delays = [150, 500, 1200]
    const read = async (attempt: number): Promise<void> => {
      try {
        const result = await this.services.readSubagentPool()
        if (this.disposed || request !== this.poolRequest) return
        const delay = delays[attempt]
        if (!result.ok) {
          this.poolStatus = undefined
          this.publish()
          return
        }
        const pool = result.value
        const expected = poolSelection(pool, accounts, excluded)
        const matching = expected && shallowEqual(pool.eligibleRefs, expected)
        this.poolStatus = matching ? pool : undefined
        this.publish()
        if (delay !== undefined && (!matching || pool.accounts.some((row, i) => row.state === 'unknown' && accounts[i]?.enabled !== false))) {
          this.poolRetry = setTimeout(() => { void read(attempt + 1) }, delay)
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

  private async run(command: AccountCommand): Promise<boolean> {
    if (this.disposed || this.accountBusy || this.blocked()) return false
    if (command.kind === 'replace-key') {
      if (!command.key.trim() || this.accountRows.get(command.ref)?.writable === false) return false
      this.replacing = command.ref
    } else if (!this.scope.getSnapshot().writable) return false
    this.accountBusy = true
    this.accountFailure = undefined
    this.publish()
    try {
      const accepted = await this.services.execute(command) === 'applied'
      if (!accepted) this.accountFailure = command.kind === 'remove' ? 'remove' : 'write'
      // A pushed credential event may already have refreshed the row.
      if (accepted && this.replacing) this.refreshCredential(this.replacing)
      return accepted
    } catch {
      this.accountFailure = command.kind === 'remove' ? 'remove' : 'write'
      return false
    } finally {
      this.replacing = undefined
      this.accountBusy = false
      this.publish()
    }
  }
}
