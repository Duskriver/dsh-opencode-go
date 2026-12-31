import type { RemoteResult, RemoteStreamHandle } from '@deepseek-ai/dsh-typert-protocol'
import { gatewayKind } from './gateway.ts'

export type GoAccount = {
  id: string
  name: string
  apiKeyEnv: string
  enabled?: boolean
}

export const MAX_ACCOUNTS = 20

export const ACCOUNT_REF_PREFIX = 'DSH_OPENCODE_GO_ACCOUNT_'

export const DEFAULT_ACCOUNT_REF = 'OPENCODE_API_KEY'

export const ACCOUNT_REF_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/

// Matches @deepseek-ai/dsh-credentials normalizeApiKey without pulling host packages into client bundles.
const LEGAL_API_KEY = /^[\x21-\x7E]+$/

export function isValidAccountApiKey(raw: string): boolean {
  const value = raw.trim()
  return value.length > 0 && LEGAL_API_KEY.test(value)
}

export function ownsAccountCredential(account: GoAccount): boolean {
  return /^[a-f0-9]{32}$/.test(account.id) && account.apiKeyEnv === ACCOUNT_REF_PREFIX + account.id.toUpperCase()
}

export type AccountMode = 'single' | 'smart'

export interface AccountSettings {
  baseURL?: string
  accountMode?: AccountMode
  singleAccountId?: string
  apiKeyEnv?: string
  accounts?: readonly GoAccount[]
}

// Profiles created before routing modes keep their pool. Persist the chosen
// mode when the first account is added so later additions cannot change it.
export function configuredAccountMode(settings: AccountSettings): AccountMode {
  return settings.accountMode ?? (settings.accounts?.length ? 'smart' : 'single')
}

export function supportsSmartRouting(settings: AccountSettings): boolean {
  return gatewayKind(settings.baseURL) !== 'console'
}

// Console charges a single selected account. Keep the saved pool mode for other gateways.
export function accountModeOf(settings: AccountSettings): AccountMode {
  return supportsSmartRouting(settings) ? configuredAccountMode(settings) : 'single'
}

// Pool membership is remembered independently of the global selection.
export function visibleAccounts(settings: AccountSettings): readonly GoAccount[] {
  const accounts = accountsOf(settings)
  return accountModeOf(settings) === 'single'
    ? accounts.map(account => account.enabled === false ? { ...account, enabled: true } : account)
    : accounts
}

export function enabledAccounts(settings: AccountSettings): readonly GoAccount[] {
  if (accountModeOf(settings) === 'single') {
    return visibleAccounts(settings).filter(account => account.id === settings.singleAccountId)
  }
  return accountsOf(settings).filter(account => account.enabled !== false)
}

export function previewRefOf(settings: AccountSettings): string {
  if (accountModeOf(settings) === 'single' && settings.accounts?.length) return enabledAccounts(settings)[0]?.apiKeyEnv ?? ''
  const ref = accountRefOf(settings)
  const enabled = enabledAccounts(settings)
  return enabled.some(account => account.apiKeyEnv === ref) ? ref : enabled[0]?.apiKeyEnv ?? ref
}

export function accountRefOf(settings: AccountSettings): string {
  const ref = settings.apiKeyEnv || DEFAULT_ACCOUNT_REF
  const accounts = settings.accounts
  return accounts?.length && !accounts.some(account => account.apiKeyEnv === ref) ? accounts[0]!.apiKeyEnv : ref
}

export function accountsOf(settings: AccountSettings): readonly GoAccount[] {
  return settings.accounts ?? []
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
      || (account.enabled !== undefined && typeof account.enabled !== 'boolean')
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
  | { kind: 'set-account-mode'; mode: AccountMode }
  | { kind: 'select-single-account'; ref: string }
  | { kind: 'add'; id: string; name: string; key: string }
  | { kind: 'set-account-enabled'; ref: string; value: boolean }
  | { kind: 'remove'; ref: string }
  | { kind: 'rename'; ref: string; name: string }
  | { kind: 'replace-key'; ref: string; key: string }

export function parseAccountCommand(value: unknown): AccountCommand {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid account command')
  const row = value as Record<string, unknown>
  const fields: Record<string, string[]> = {
    'set-account-mode': ['kind', 'mode'], 'select-single-account': ['kind', 'ref'],
    add: ['kind', 'id', 'name', 'key'], remove: ['kind', 'ref'],
    'set-account-enabled': ['kind', 'ref', 'value'],
    rename: ['kind', 'ref', 'name'], 'replace-key': ['kind', 'ref', 'key'],
  }
  if (typeof row.kind !== 'string' || !Object.hasOwn(fields, row.kind)
    || Object.keys(row).some(key => !fields[row.kind as string]!.includes(key))
    || fields[row.kind]!.some(key => !Object.hasOwn(row, key))) throw new Error('Invalid account command')
  if ('mode' in row && row.mode !== 'single' && row.mode !== 'smart') throw new Error('Invalid account mode')
  if ('ref' in row && (typeof row.ref !== 'string' || !ACCOUNT_REF_PATTERN.test(row.ref))) throw new Error('Invalid account reference')
  if ('name' in row && (typeof row.name !== 'string' || !row.name.trim() || row.name.trim().length > 80)) throw new Error('Invalid account name')
  if ('key' in row) {
    if (typeof row.key !== 'string' || !row.key.trim()) throw new Error('Missing account credential')
    if (!LEGAL_API_KEY.test(row.key.trim())) throw new Error('Invalid account credential')
  }
  if (row.kind === 'add' && (typeof row.id !== 'string' || !/^[a-f0-9]{32}$/.test(row.id))) throw new Error('Invalid account operation ID')
  if (fields[row.kind]!.includes('value') && typeof row.value !== 'boolean') throw new Error('Invalid account enabled flag')
  return { ...row } as AccountCommand
}

export function parseWriteResult(value: unknown): SettingsWriteResult {
  if (value !== 'applied' && value !== 'rejected' && value !== 'unknown') throw new Error('Invalid account command result')
  return value
}

interface AccountLoad {
  inFlight: number
  sessions: number
  cooldown?: { until: number; reason: GoAccountSwitch['reason']; scope?: 'free' | 'paid' }
}

export interface AccountPoolStatus {
  loads?: AccountLoad[]
  accounts: { ref: string; state: 'configured' | 'unavailable' | 'unknown'; duplicateOf?: string }[]
  eligibleRefs: string[]
  configuredCount: number
  ready: boolean
  coolingRefs?: string[]
}

export function parseAccountPoolStatus(value: unknown): AccountPoolStatus {
  if (!value || typeof value !== 'object') throw new Error('Invalid account pool status')
  const { accounts, eligibleRefs, configuredCount, ready, coolingRefs, loads } = value as Record<string, unknown>
  if (!Array.isArray(accounts) || accounts.length > MAX_ACCOUNTS || !Array.isArray(eligibleRefs) || eligibleRefs.length > MAX_ACCOUNTS
    || typeof configuredCount !== 'number' || !Number.isInteger(configuredCount) || configuredCount < 0 || configuredCount > accounts.length
    || typeof ready !== 'boolean' || coolingRefs !== undefined && (!Array.isArray(coolingRefs) || coolingRefs.length > eligibleRefs.length)) {
    throw new Error('Invalid account pool status')
  }
  if (loads !== undefined && (!Array.isArray(loads) || loads.length !== accounts.length)) throw new Error('Invalid account loads')
  const eligible = eligibleRefs.map(parseRef)
  const cooling = coolingRefs?.map(parseRef)
  if (cooling?.some(ref => !eligible.includes(ref)) || cooling && new Set(cooling).size !== cooling.length) throw new Error('Invalid account pool cooldown')
  return {
    accounts: accounts.map((row: unknown) => {
      if (!row || typeof row !== 'object') throw new Error('Invalid account pool account')
      const { ref, state, duplicateOf } = row as Record<string, unknown>
      if (state !== 'configured' && state !== 'unavailable' && state !== 'unknown') throw new Error('Invalid credential state')
      return { ref: parseRef(ref), state, ...(duplicateOf === undefined ? {} : { duplicateOf: parseRef(duplicateOf) }) }
    }),
    eligibleRefs: eligible, configuredCount, ready,
    ...(loads === undefined ? {} : { loads: loads.map(row => {
      const { inFlight, sessions, cooldown } = row ?? {}
      if (![inFlight, sessions].every(n => Number.isSafeInteger(n) && n >= 0)
        || cooldown !== undefined && (!Number.isSafeInteger(cooldown?.until) || cooldown.until < 0
          || cooldown.scope !== undefined && (cooldown.reason !== 'quota' || !['free', 'paid'].includes(cooldown.scope))
          || !['quota', 'credential', 'rate-limit'].includes(cooldown.reason))) throw new Error('Invalid account load')
      return { inFlight, sessions, ...(cooldown && { cooldown: { until: cooldown.until, reason: cooldown.reason, ...(cooldown.scope && { scope: cooldown.scope }) } }) }
    }) }),
    ...(cooling === undefined ? {} : { coolingRefs: cooling }),
  }
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface TypertRemoteNamespaceMap {
    opencodeGoAccounts: {
      execute(command: AccountCommand): Promise<RemoteResult<SettingsWriteResult>>
      readRoutes(): Promise<RemoteResult<import('./routes.ts').RouteSnapshot>>
      setRouteRule(sessionId: string, rule: import('./routes.ts').RouteRule): Promise<RemoteResult<SettingsWriteResult>>
      resetSession(sessionId: string): Promise<RemoteResult<SettingsWriteResult>>
      readPool(): Promise<RemoteResult<AccountPoolStatus>>
      followSession(sessionId: string, signal?: AbortSignal): RemoteStreamHandle<GoSessionAccount, never>
      selectSession(sessionId: string, ref: string): Promise<RemoteResult<GoSessionAccount>>
    }
  }
}

export interface GoSessionAccount {
  ref: string
  paused?: true
  notice?: GoAccountSwitch
}

export function parseSessionId(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 512) throw new Error('Invalid session ID')
  return value
}

export function parseSessionAccount(value: unknown): GoSessionAccount {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid session account')
  const { ref, notice, paused } = value as Record<string, unknown>
  if (paused === true && ref === '' && notice === undefined) return { ref, paused }
  if (paused !== undefined) throw new Error('Invalid paused session')
  return { ref: parseRef(ref), ...(notice === undefined ? {} : { notice: parseAccountSwitch(notice) }) }
}

export type SettingsWriteResult = 'applied' | 'rejected' | 'unknown'
