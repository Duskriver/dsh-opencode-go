import type { RemoteResult, RemoteStreamHandle } from '@deepseek-ai/dsh-typert-protocol'

export const GO_PLANS = ['go', 'go-plus', 'go-teams'] as const

export type GoPlan = typeof GO_PLANS[number]

export const DEFAULT_GO_PLAN: GoPlan = 'go'

export function isGoPlan(value: unknown): value is GoPlan {
  return GO_PLANS.some(plan => plan === value)
}

export function resolveGoPlan(value: unknown, fallback: GoPlan = DEFAULT_GO_PLAN): GoPlan {
  return isGoPlan(value) ? value : fallback
}

export type GoMonthlyUsage = Record<GoPlan, number>

export type GoAccount = {
  id: string
  name: string
  apiKeyEnv: string
  plan?: GoPlan
  enabled?: boolean
  participateInSubagentPool?: boolean
}

export function accountPlanOf(account: Pick<GoAccount, 'plan'> | undefined, fallback: GoPlan = DEFAULT_GO_PLAN): GoPlan {
  return resolveGoPlan(account?.plan, fallback)
}

export const MAX_ACCOUNTS = 20

export const ACCOUNT_REF_PREFIX = 'DSH_OPENCODE_GO_ACCOUNT_'

export const DEFAULT_ACCOUNT_REF = 'OPENCODE_API_KEY'

export const ACCOUNT_REF_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/

export interface AccountSettings {
  apiKeyEnv?: string
  accounts?: readonly GoAccount[]
  autoSwitch?: boolean
  autoAssignSubagents?: boolean
  excludeDefaultFromSubagentPool?: boolean
  goPlan?: GoPlan
}

// Older multi-account profiles keep their original routing until the owner opts in.
export function usesAccountPool(settings: AccountSettings): boolean {
  const accounts = settings.accounts ?? []
  return accounts.length <= 1 || accounts.some(account => account.enabled !== undefined)
}

export function enabledAccounts(settings: AccountSettings): readonly GoAccount[] {
  return accountsOf(settings).filter(account => account.enabled !== false)
}

export function previewRefOf(settings: AccountSettings): string {
  const ref = accountRefOf(settings)
  const enabled = enabledAccounts(settings)
  return enabled.some(account => account.apiKeyEnv === ref) ? ref : enabled[0]?.apiKeyEnv ?? ref
}

export function accountRefOf(settings: AccountSettings): string {
  const ref = settings.apiKeyEnv || DEFAULT_ACCOUNT_REF
  const accounts = settings.accounts
  return accounts?.length && !accounts.some(account => account.apiKeyEnv === ref) ? accounts[0]!.apiKeyEnv : ref
}

export function moveAccountFirst(accounts: readonly GoAccount[], ref: string): readonly GoAccount[] {
  const index = accounts.findIndex(account => account.apiKeyEnv === ref)
  return index <= 0 ? accounts : [accounts[index]!, ...accounts.slice(0, index), ...accounts.slice(index + 1)]
}

export function accountsOf(settings: AccountSettings): readonly GoAccount[] {
  if (usesAccountPool(settings)) return settings.accounts ?? []
  return moveAccountFirst(settings.accounts ?? [], accountRefOf(settings))
}

export function assertAccounts(accounts: readonly GoAccount[]): void {
  if (!Array.isArray(accounts) || accounts.length > MAX_ACCOUNTS) {
    throw new Error(`OpenCode Go supports at most ${MAX_ACCOUNTS} accounts`)
  }
  const ids = new Set<string>()
  const refs = new Set<string>()
  for (const account of accounts) {
    if (!account || typeof account.id !== 'string' || !account.id || account.id.length > 128
      || typeof account.name !== 'string' || !account.name.trim() || account.name.length > 80
      || typeof account.apiKeyEnv !== 'string' || !ACCOUNT_REF_PATTERN.test(account.apiKeyEnv)
      || (account.plan !== undefined && !isGoPlan(account.plan))
      || (account.enabled !== undefined && typeof account.enabled !== 'boolean')
      || (account.participateInSubagentPool !== undefined && typeof account.participateInSubagentPool !== 'boolean')
      || ids.has(account.id) || refs.has(account.apiKeyEnv)) throw new Error('Invalid or duplicate OpenCode Go account')
    ids.add(account.id)
    refs.add(account.apiKeyEnv)
  }
}

export interface GoAccountSwitch {
  fromRef: string
  toRef: string
  reason: 'quota' | 'rate-limit' | 'credential'
  at: number
}

export function parseAccountSwitch(value: unknown): GoAccountSwitch {
  const notice = value as Partial<GoAccountSwitch> | null
  if (!notice || typeof notice.fromRef !== 'string' || typeof notice.toRef !== 'string'
    || !ACCOUNT_REF_PATTERN.test(notice.fromRef) || !ACCOUNT_REF_PATTERN.test(notice.toRef)
    || (notice.reason !== 'quota' && notice.reason !== 'rate-limit' && notice.reason !== 'credential')
    || typeof notice.at !== 'number' || !Number.isSafeInteger(notice.at) || notice.at < 0
    || notice.at > 8_640_000_000_000_000) throw new Error('Invalid account switch notice')
  return { fromRef: notice.fromRef, toRef: notice.toRef, reason: notice.reason, at: notice.at }
}

export const parseRef = (value: unknown): string => {
  if (typeof value !== 'string' || !ACCOUNT_REF_PATTERN.test(value)) throw new Error('Invalid account reference')
  return value
}

export type AccountCommand =
  | { kind: 'add'; id: string; name: string; key: string; plan?: GoPlan; participate?: boolean }
  | { kind: 'enable-pool' }
  | { kind: 'set-account-enabled'; ref: string; value: boolean }
  | { kind: 'remove'; ref: string }
  | { kind: 'select'; ref: string }
  | { kind: 'rename'; ref: string; name: string }
  | { kind: 'replace-key'; ref: string; key: string }
  | { kind: 'move'; ref: string; toIndex: number }
  | { kind: 'auto-switch'; value: boolean }
  | { kind: 'select-eligible-subagent-pool' }
  | { kind: 'clear-subagent-pool' }
  | { kind: 'set-subagent-pool'; ids: readonly string[] }
  | { kind: 'set-auto-assign-subagents'; value: boolean }
  | { kind: 'set-exclude-default-from-subagent-pool'; value: boolean }
  | { kind: 'set-subagent-pool-participation'; ref: string; value: boolean }
  | { kind: 'set-plan'; ref: string; plan: GoPlan }

export function parseAccountCommand(value: unknown): AccountCommand {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid account command')
  const row = value as Record<string, unknown>
  const fields: Record<string, string[]> = {
    'enable-pool': ['kind'], 'set-account-enabled': ['kind', 'ref', 'value'],
    add: ['kind', 'id', 'name', 'key'], remove: ['kind', 'ref'], select: ['kind', 'ref'],
    rename: ['kind', 'ref', 'name'], 'replace-key': ['kind', 'ref', 'key'],
    move: ['kind', 'ref', 'toIndex'], 'auto-switch': ['kind', 'value'],
    'select-eligible-subagent-pool': ['kind'],
    'clear-subagent-pool': ['kind'],
    'set-subagent-pool': ['kind', 'ids'],
    'set-auto-assign-subagents': ['kind', 'value'],
    'set-exclude-default-from-subagent-pool': ['kind', 'value'],
    'set-subagent-pool-participation': ['kind', 'ref', 'value'],
    'set-plan': ['kind', 'ref', 'plan'],
  }
  const optionalFields: Partial<Record<string, string[]>> = {
    add: ['plan', 'participate'],
  }
  if (typeof row.kind !== 'string' || !Object.hasOwn(fields, row.kind)
    || Object.keys(row).some(key => !fields[row.kind as string]!.includes(key) && !(optionalFields[row.kind as string]?.includes(key) ?? false))
    || fields[row.kind]!.some(key => !Object.hasOwn(row, key))) throw new Error('Invalid account command')
  if ('ref' in row && (typeof row.ref !== 'string' || !ACCOUNT_REF_PATTERN.test(row.ref))) throw new Error('Invalid account reference')
  if ('name' in row && (typeof row.name !== 'string' || !row.name.trim() || row.name.trim().length > 80)) throw new Error('Invalid account name')
  if ('key' in row && (typeof row.key !== 'string' || !row.key.trim())) throw new Error('Missing account credential')
  if (row.kind === 'add' && (typeof row.id !== 'string' || !/^[a-f0-9]{32}$/.test(row.id))) throw new Error('Invalid account operation ID')
  if (row.kind === 'add' && row.plan !== undefined && !isGoPlan(row.plan)) throw new Error('Invalid account plan')
  if ('participate' in row && typeof row.participate !== 'boolean') throw new Error('Invalid participation flag')
  if (row.kind === 'set-subagent-pool') {
    const ids = row.ids
    if (!Array.isArray(ids) || ids.length > MAX_ACCOUNTS || new Set(ids).size !== ids.length
      || !Array.from(ids).every(id => typeof id === 'string' && id.length > 0 && id.length <= 128)) {
      throw new Error('Invalid pool members')
    }
    return { kind: row.kind, ids: [...ids] }
  }
  if (row.kind === 'move' && (!Number.isInteger(row.toIndex) || (row.toIndex as number) < 0)) throw new Error('Invalid account position')
  if (fields[row.kind]!.includes('value') && typeof row.value !== 'boolean') throw new Error('Invalid account switch')
  if (row.kind === 'set-plan' && !isGoPlan(row.plan)) throw new Error('Invalid account plan')
  return { ...row } as AccountCommand
}

export function parseWriteResult(value: unknown): SettingsWriteResult {
  if (value !== 'applied' && value !== 'rejected' && value !== 'unknown') throw new Error('Invalid account command result')
  return value
}

export interface AccountLoad {
  inFlight: number
  sessions: number
  cooldown?: { until: number; reason: GoAccountSwitch['reason'] }
}

// Retain the original RPC name for compatibility with older clients.
export interface SubagentPoolStatus {
  loads?: AccountLoad[]
  accounts: { ref: string; state: 'configured' | 'unavailable' | 'unknown'; duplicateOf?: string }[]
  eligibleRefs: string[]
  configuredCount: number
  ready: boolean
  coolingRefs?: string[]
}

export function parseSubagentPoolStatus(value: unknown): SubagentPoolStatus {
  if (!value || typeof value !== 'object') throw new Error('Invalid subagent pool status')
  const { accounts, eligibleRefs, configuredCount, ready, coolingRefs, loads } = value as Record<string, unknown>
  if (!Array.isArray(accounts) || accounts.length > MAX_ACCOUNTS || !Array.isArray(eligibleRefs) || eligibleRefs.length > MAX_ACCOUNTS
    || typeof configuredCount !== 'number' || !Number.isInteger(configuredCount) || configuredCount < 0 || configuredCount > accounts.length
    || typeof ready !== 'boolean' || coolingRefs !== undefined && (!Array.isArray(coolingRefs) || coolingRefs.length > eligibleRefs.length)) {
    throw new Error('Invalid subagent pool status')
  }
  if (loads !== undefined && (!Array.isArray(loads) || loads.length !== accounts.length)) throw new Error('Invalid account loads')
  const eligible = eligibleRefs.map(parseRef)
  const cooling = coolingRefs?.map(parseRef)
  if (cooling?.some(ref => !eligible.includes(ref)) || cooling && new Set(cooling).size !== cooling.length) throw new Error('Invalid subagent pool cooldown')
  return {
    accounts: accounts.map((row: unknown) => {
      if (!row || typeof row !== 'object') throw new Error('Invalid subagent pool account')
      const { ref, state, duplicateOf } = row as Record<string, unknown>
      if (state !== 'configured' && state !== 'unavailable' && state !== 'unknown') throw new Error('Invalid credential state')
      return { ref: parseRef(ref), state, ...(duplicateOf === undefined ? {} : { duplicateOf: parseRef(duplicateOf) }) }
    }),
    eligibleRefs: eligible, configuredCount, ready,
    ...(loads === undefined ? {} : { loads: loads.map(row => {
      const { inFlight, sessions, cooldown } = row ?? {}
      if (![inFlight, sessions].every(n => Number.isSafeInteger(n) && n >= 0)
        || cooldown !== undefined && (!Number.isSafeInteger(cooldown?.until) || cooldown.until < 0
          || !['quota', 'credential', 'rate-limit'].includes(cooldown.reason))) throw new Error('Invalid account load')
      return { inFlight, sessions, ...(cooldown && { cooldown: { until: cooldown.until, reason: cooldown.reason } }) }
    }) }),
    ...(cooling === undefined ? {} : { coolingRefs: cooling }),
  }
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface TypertRemoteNamespaceMap {
    opencodeGoAccounts: {
      execute(command: AccountCommand): Promise<RemoteResult<SettingsWriteResult>>
      readSubagentPool(): Promise<RemoteResult<SubagentPoolStatus>>
      readSession(sessionId: string): Promise<RemoteResult<GoSessionAccount>>
      followSession(sessionId: string, signal?: AbortSignal): RemoteStreamHandle<GoSessionAccount, never>
      selectSession(sessionId: string, ref: string): Promise<RemoteResult<GoSessionAccount>>
    }
  }
}

export interface GoSessionAccount {
  ref: string
  notice?: GoAccountSwitch
}

export function parseSessionId(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 512) throw new Error('Invalid session ID')
  return value
}

export function parseSessionAccount(value: unknown): GoSessionAccount {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid session account')
  const { ref, notice } = value as Record<string, unknown>
  return { ref: parseRef(ref), ...(notice === undefined ? {} : { notice: parseAccountSwitch(notice) }) }
}

export type SettingsWriteResult = 'applied' | 'rejected' | 'unknown'
