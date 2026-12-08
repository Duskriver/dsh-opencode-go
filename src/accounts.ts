/** Serialized account commands, primary selection and official quota reads. */
import {
  type SettingsWriteResult,
  PROFILE_ENTRY_ID,
  type GoAccountSwitch,
  ACCOUNT_REF_PREFIX,
  accountRefOf,
  accountsOf,
  DEFAULT_GO_PLAN,
  isLegalApiKey,
  MAX_ACCOUNTS,
  moveAccountFirst,
  type AccountSettings,
  type GoAccount,
  type GoSessionAccount,
  parseAccountCommand,
  type AccountCommand,
  type GoPlan,
  parseGoUsage,
  type GoUsage,
  assertProxyURL,
} from './contracts.ts'
import { credentialRef, type CredentialProvider } from '@deepseek-ai/dsh-credentials'
import type { GoAccountSettlement } from './adapter.ts'
import { accountGateway, GoAccountHealth, type GoCooldown } from './go-account-health.ts'
import { type OpencodeGoConfig, assertBaseURL } from './config.ts'
import type { Context } from '@deepseek-ai/cordis'
import { TypertRemoteService, RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { randomUUID } from 'node:crypto'
import { attributionHeaders } from '@deepseek-ai/dsh-llm'
import {
  diagnosticURL,
  fetchJsonResponse,
  transportFailure,
  ProxyTransport,
  readUsageError,
} from './transport.ts'

export interface AccountSettingsWriter {
  describe(): readonly { ns: string; revision: number; value: unknown }[]
  mutate(ns: string, ops: readonly { op: 'set'; path: string[]; value: unknown }[], expectedRevision?: number): Promise<unknown>
}

/** Locate the profile entry that owns this mount's account metadata. */
export function accountSettingsRow(settings: AccountSettingsWriter) {
  const rows = settings.describe()
  return rows.find(row => row.ns === PROFILE_ENTRY_ID)
}

export interface AttemptOutcome {
  failure?: { code: string }
  emitted: boolean
  totalTokens: number
  aborted: boolean
  hasNext: boolean
}

/** Switching accounts must never replay output, charged work or model permission failures. */
export function accountFallback(outcome: AttemptOutcome): GoAccountSwitch['reason'] | undefined {
  if (outcome.emitted || outcome.totalTokens > 0 || outcome.aborted || !outcome.hasNext) return undefined
  switch (outcome.failure?.code) {
    case 'RATE_LIMIT': return 'rate-limit'
    case 'QUOTA': return 'quota'
    case 'AUTH':
    case 'MISSING_CREDENTIAL':
    case 'INVALID_CREDENTIAL': return 'credential'
    default: return undefined
  }
}

/** Default key cooldown (5 minutes) for quota exhaustion and rejected credentials. */
export const REJECTED_KEY_TTL_MS = 5 * 60_000

/** Default key cooldown (15 seconds) for transient HTTP 429 rate limits without a Retry-After header. */
export const DEFAULT_RATE_LIMIT_KEY_TTL_MS = 15_000

/** Minimum key cooldown for transient HTTP 429 rate limits. */
export const MIN_RATE_LIMIT_KEY_TTL_MS = 1_000

/** Only credential, rate and quota failures cool down a key; PERMISSION_DENIED is model-scoped. */
export function isGatewayKeyRejection(failure: { code: string }): boolean {
  return ['INVALID_CREDENTIAL', 'AUTH', 'RATE_LIMIT', 'QUOTA'].includes(failure.code)
}

/**
 * Compute how long a gateway-rejected key should be cooled down before being
 * retried. Credential and quota rejections use the 5-minute window; transient
 * `RATE_LIMIT` failures honor `providerRetryAfterMs` (defaulting to 15s, bounded
 * to `[1s, 5m]`).
 */
export function gatewayKeyRejectionTtlMs(failure: { code: string; providerRetryAfterMs?: number }): number | undefined {
  if (!isGatewayKeyRejection(failure)) return undefined
  if (failure.code === 'RATE_LIMIT') {
    const raw = failure.providerRetryAfterMs
    const delay = typeof raw === 'number' && Number.isFinite(raw) && raw > 0
      ? Math.ceil(raw)
      : DEFAULT_RATE_LIMIT_KEY_TTL_MS
    return Math.min(Math.max(delay, MIN_RATE_LIMIT_KEY_TTL_MS), REJECTED_KEY_TTL_MS)
  }
  return REJECTED_KEY_TTL_MS
}

type AccountCredentials = Pick<CredentialProvider, 'describe' | 'resolve' | 'set' | 'unset'>

type Connection = { settings: AccountSettingsWriter; credentials: AccountCredentials }

type AccountSource = 'default' | 'manual' | 'subagent-pool'

export interface GoSessionRoute {
  ref?: string
  revision: number
  source?: AccountSource
  primaryRemoved?: boolean
  /** Pool cooldowns observed by the synchronous binding, for dispatch fallback. */
  cooldowns?: readonly { ref: string; cooldown: GoCooldown }[]
}

interface SessionSelection extends GoSessionRoute {
  notice?: GoAccountSwitch
  seq: number
  accountId?: string
}

function accountIdentity(config: OpencodeGoConfig): string {
  return JSON.stringify([config.enabled, accountRefOf(config), config.accounts, config.autoSwitch,
    config.autoAssignSubagents, config.excludeDefaultFromSubagentPool, config.baseURL, config.proxyURL, config.freeBaseURL])
}

function syncedPlanPatch(accounts: readonly GoAccount[], previousPlan: GoPlan | undefined): { goPlan: GoPlan } | Record<string, never> {
  const nextPlan = accounts[0]?.plan ?? (previousPlan && previousPlan !== DEFAULT_GO_PLAN ? DEFAULT_GO_PLAN : undefined)
  return nextPlan ? { goPlan: nextPlan } : {}
}

function ownsAccountCredential(account: GoAccount): boolean {
  return /^[a-f0-9]{32}$/.test(account.id) && account.apiKeyEnv === ACCOUNT_REF_PREFIX + account.id.toUpperCase()
}

/** Profile changes are serialized. Request selections belong to the individual session. */
export class GoAccountManager {
  private connection: Connection | undefined
  private queue: Promise<unknown> = Promise.resolve()
  private generation = 0
  private signature = ''
  private credentialGeneration = 0
  private settingsGeneration = 0
  private latestSeq = -1
  private notice: GoAccountSwitch | undefined
  private sessionRevision = 0
  private readonly sessions = new Map<string, SessionSelection>()
  private lastAssignedId: string | undefined

  constructor(
    private readonly config: () => OpencodeGoConfig,
    private readonly logger: { warn(message: string): void },
    private readonly health = new GoAccountHealth(),
  ) {}

  connect(settings: AccountSettingsWriter, credentials: AccountCredentials): () => void {
    const connection = this.connection = { settings, credentials }
    this.signature = ''
    this.capture()
    return () => {
      if (this.connection !== connection) return
      this.connection = undefined
      this.signature = ''
      this.capture()
    }
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const pending = this.queue.then(work)
    // Keep the lane occupied until actual writes settle, even if the RPC caller leaves.
    this.queue = pending.catch(() => {})
    return pending
  }

  private read(connection: Connection) {
    if (this.connection !== connection) throw new Error('Account connection changed')
    const row = accountSettingsRow(connection.settings)
    if (!row) throw new Error('Account settings are unavailable')
    return { ...row, value: row.value as AccountSettings }
  }

  private async write(connection: Connection, patch: Record<string, unknown>): Promise<SettingsWriteResult> {
    const row = this.read(connection)
    await connection.settings.mutate(row.ns, Object.entries(patch).map(([field, value]) => ({ op: 'set' as const, path: [field], value })), row.revision)
    this.settingsGeneration++
    return 'applied'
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

  /**
   * Write one or more profile fields on the same serialized lane as account
   * commands. Used by native surfaces that manage settings the Web UI owns in
   * its own form (model visibility, auto-switch, ...).
   */
  updateProfile(patch: Record<string, unknown>): Promise<SettingsWriteResult> {
    const connection = this.connection
    return this.enqueue(async () => {
      if (!connection || this.connection !== connection) return 'rejected'
      try { return await this.write(connection, patch) }
      catch {
        this.logger.warn('llm-opencode-go: profile update failed; reload settings and retry')
        return 'unknown'
      }
    })
  }

  private publishCredential(ref: string, key: string): void {
    const value = key.trim()
    this.health.publish(ref, this.health.version(ref), isLegalApiKey(value) ? { key: value } : 'unavailable')
  }

  private async executeCommand(connection: Connection, command: AccountCommand): Promise<SettingsWriteResult> {
    const { credentials } = connection
    let value = this.read(connection).value
    if (command.kind === 'auto-switch') return this.write(connection, { autoSwitch: command.value })
    if (command.kind === 'set-auto-assign-subagents') return this.write(connection, { autoAssignSubagents: command.value })
    if (command.kind === 'set-exclude-default-from-subagent-pool') return this.write(connection, { excludeDefaultFromSubagentPool: command.value })
    if (command.kind === 'add') {
      const ref = ACCOUNT_REF_PREFIX + command.id.toUpperCase()
      if (value.accounts?.some(account => account.id === command.id && account.apiKeyEnv === ref)) return 'applied'
      const previousRef = accountRefOf(value)
      let accounts = [...accountsOf(value)]
      const configured = await Promise.all(accounts.map(account => credentials.describe(credentialRef(account.apiKeyEnv))))
      // The implicit environment reference remains usable for existing profiles.
      // Do not create an empty row for it when adding the first real account.
      if (value.accounts == null) accounts = accounts.filter((account, index) => account.name || configured[index]?.configured)
      if (accounts.length >= MAX_ACCOUNTS || accounts.some(account => account.id === command.id || account.apiKeyEnv === ref)) return 'rejected'
      await credentials.set(credentialRef(ref), command.key.trim())
      try {
        value = this.read(connection).value
        const retained = accountsOf(value).filter(account => value.accounts != null || account.name || accounts.some(saved => saved.apiKeyEnv === account.apiKeyEnv))
        if (retained.length >= MAX_ACCOUNTS || retained.some(account => account.id === command.id || account.apiKeyEnv === ref)) {
          throw new Error('Account list changed while storing the credential')
        }
        const added: GoAccount = {
          id: command.id,
          name: command.name.trim(),
          apiKeyEnv: ref,
          ...(command.plan ? { plan: command.plan } : {}),
        }
        const selected = accountRefOf(value) === previousRef && configured.every(info => !info.configured) ? ref : accountRefOf(value)
        const next = [...moveAccountFirst([...retained, added], selected)]
        const result = await this.write(connection, {
          accounts: next,
          apiKeyEnv: next[0]!.apiKeyEnv,
          ...(command.plan ? syncedPlanPatch(next, value.goPlan) : {}),
        })
        this.publishCredential(ref, command.key)
        return result
      } catch (error) {
        // A refused metadata write must not leave the new secret behind.
        await credentials.unset(credentialRef(ref)).catch(() => {
          this.logger.warn('llm-opencode-go: could not clean up an unused account credential')
        })
        throw error
      }
    }
    const account = accountsOf(value).find(account => account.apiKeyEnv === command.ref)
    if (!account) return 'rejected'
    if (command.kind === 'set-subagent-pool-participation') {
      if (command.value && this.health.pool(value).accounts.some(entry => entry.ref === command.ref && entry.duplicateOf !== undefined)) return 'rejected'
      return this.write(connection, {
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
        value = this.read(connection).value
        const accounts = accountsOf(value).filter(entry => entry.apiKeyEnv !== command.ref)
        const result = await this.write(connection, {
          accounts: [...accounts],
          apiKeyEnv: accounts[0]?.apiKeyEnv ?? accountRefOf(value),
          ...(accounts.length > 0 ? syncedPlanPatch(accounts, value.goPlan) : {}),
        })
        this.health.forget(command.ref)
        return result
      } catch (error) {
        if (previous && this.connection === connection && accountsOf(this.read(connection).value).some(entry => entry.id === account.id && entry.apiKeyEnv === command.ref)) await credentials.set(credentialRef(command.ref), previous.value).catch(() => {
          this.logger.warn('llm-opencode-go: could not restore an account credential after a refused removal')
        })
        throw error
      }
    }
    const accounts = [...accountsOf(this.read(connection).value)]
    if (command.kind === 'rename') return this.write(connection, {
      accounts: accounts.map(account => account.apiKeyEnv === command.ref ? { ...account, name: command.name.trim() } : account),
    })
    if (command.kind === 'set-plan') {
      if (value.accounts?.some(entry => entry.apiKeyEnv === command.ref)) {
        return this.write(connection, {
          accounts: accounts.map(entry => entry.apiKeyEnv === command.ref ? { ...entry, plan: command.plan } : entry),
          ...(command.ref === accountRefOf(value) ? { goPlan: command.plan } : {}),
        })
      }
      if (value.accounts == null && command.ref === accountRefOf(value)) {
        return this.write(connection, { goPlan: command.plan })
      }
      return 'rejected'
    }
    if (command.kind === 'select') {
      const stored = value.accounts
      if (!stored || !stored.some(account => account.apiKeyEnv === command.ref)) {
        // The implicit environment reference is not an owned row: selecting it
        // must change the active ref, never persist a synthetic `legacy:` account.
        if (command.ref !== accountRefOf(value)) return 'rejected'
        return this.write(connection, { apiKeyEnv: command.ref })
      }
      const next = [...moveAccountFirst(stored, command.ref)]
      return this.write(connection, {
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
    return this.write(connection, {
      accounts,
      apiKeyEnv: accounts[0]!.apiKeyEnv,
      ...syncedPlanPatch(accounts, value.goPlan),
    })
  }

  /**
   * The Host announces every revision of this profile entry, including edits
   * made outside this manager (forms, native config, `A -> C -> A` round
   * trips). Counting them keeps `capture()` free of `settings.describe()`,
   * which deep-clones every namespace, on request and usage-poll hot paths.
   */
  settingsChanged(): void { this.settingsGeneration++ }

  /** A freshness fence prevents an old request from overriding a later user choice. */
  capture(): number {
    const config = this.config()
    const signature = JSON.stringify([accountIdentity(config), this.credentialGeneration, this.settingsGeneration])
    if (signature !== this.signature) {
      this.signature = signature
      this.generation++
      this.notice = undefined
      const refs = new Map(accountsOf(config).map(account => [account.apiKeyEnv, account.id]))
      for (const [id, selection] of this.sessions) {
        if (selection.ref !== undefined && (!refs.has(selection.ref)
          || selection.accountId !== undefined && refs.get(selection.ref) !== selection.accountId)) {
          if (selection.source !== 'subagent-pool') { this.sessions.delete(id); continue }
          if (!selection.primaryRemoved) {
            selection.primaryRemoved = true
            selection.revision = ++this.sessionRevision
          }
        }
        delete selection.notice
      }
    }
    return this.generation
  }

  credentialChanged(): void { this.credentialGeneration++; this.capture() }
  lastSwitch(): GoAccountSwitch | undefined { this.capture(); return this.notice }
  subagentPool() {
    const config = this.config()
    const pool = this.health.pool(config)
    const gateway = accountGateway(config)
    const coolingRefs = pool.eligibleRefs.filter(ref => this.health.cooldown(ref, gateway) !== undefined)
    return coolingRefs.length ? { ...pool, coolingRefs } : pool
  }

  /**
   * Bind a verified local subagent model step in one synchronous section. The
   * whole pool is re-scanned at dispatch, so a cooldown that starts or ends
   * between the proposed step and this call cannot leak the excluded default
   * account. With no healthy candidate nothing is written: the next legal
   * model step retries from the pool after the cooldown.
   */
  bindSubagentSession(sessionId: string, config = this.config()): GoSessionRoute {
    this.capture()
    const bound = this.sessions.get(sessionId)
    if (bound?.source) {
      return { ref: bound.ref, source: bound.source, revision: bound.revision,
        ...(bound.primaryRemoved ? { primaryRemoved: true } : {}) }
    }
    if (config.enabled && config.autoAssignSubagents) {
      const pool = this.health.pool(config)
      // A configured but not yet ready pool keeps the original default route
      // instead of making every subagent fail before the user finishes setup.
      if (!pool.ready) return this.captureSession(sessionId, config, true)
      const ordered = accountsOf(config).filter(account => pool.eligibleRefs.includes(account.apiKeyEnv)
        && this.health.credentialState(account.apiKeyEnv) === 'configured')
      const start = ordered.findIndex(account => account.id === this.lastAssignedId) + 1
      const gateway = accountGateway(config)
      // One clock for the whole scan; the same snapshot is returned so a
      // cooldown that expires before dispatch cannot become 'missing'.
      const now = Date.now()
      const cooldowns: { ref: string; cooldown: GoCooldown }[] = []
      let selected: (typeof ordered)[number] | undefined
      for (const account of [...ordered.slice(start), ...ordered.slice(0, start)]) {
        const cooldown = this.health.cooldown(account.apiKeyEnv, gateway, now)
        if (cooldown) cooldowns.push({ ref: account.apiKeyEnv, cooldown })
        else { selected = account; break }
      }
      if (selected) {
        this.lastAssignedId = selected.id
        const route = { ref: selected.apiKeyEnv, source: 'subagent-pool' as const, revision: ++this.sessionRevision }
        this.sessions.set(sessionId, { ...route, accountId: selected.id, seq: -1 })
        return route
      }
      // The pool is ready but no candidate is usable right now. Do not fall
      // through to the excluded default; report the pool's bounded state to
      // the adapter.
      return { revision: 0, source: 'subagent-pool', ...(cooldowns.length > 0 ? { cooldowns } : {}) }
    }
    return this.captureSession(sessionId, config, true)
  }

  /** Whether this session already has a committed route source. */
  isSessionBound(sessionId: string): boolean {
    this.capture()
    return this.sessions.get(sessionId)?.source !== undefined
  }

  isSessionCurrent(sessionId: string, revision: number): boolean {
    this.capture()
    return (this.sessions.get(sessionId)?.revision ?? 0) === revision
  }

  sessionAccount(sessionId: string, config = this.config()): GoSessionAccount & { revision: number } {
    this.capture()
    const selected = this.sessions.get(sessionId)
    const ref = selected?.ref !== undefined && (selected.source === 'subagent-pool' || accountsOf(config).some(account => account.apiKeyEnv === selected.ref))
      ? selected.ref : accountRefOf(config)
    return {
      ref,
      revision: selected?.revision ?? 0,
      ...(selected?.ref === ref && selected.notice ? { notice: selected.notice } : {}),
    }
  }

  /** Give a pending dispatch a revision without pinning the default
   * account before settlement or creating state from UI reads. */
  captureSession(sessionId: string, config = this.config(), lockDefault = false): GoSessionRoute & { ref: string } {
    const { ref, revision } = this.sessionAccount(sessionId, config)
    const selection = this.sessions.get(sessionId)
    if (selection?.source) return { ref, source: selection.source, revision, ...(selection.primaryRemoved ? { primaryRemoved: true } : {}) }
    if (lockDefault) {
      const next = ++this.sessionRevision
      const accountId = accountsOf(config).find(account => account.apiKeyEnv === ref)?.id
      this.sessions.set(sessionId, { ref, source: 'default', revision: next, seq: -1, ...(accountId === undefined ? {} : { accountId }) })
      return { ref, source: 'default', revision: next }
    }
    if (revision !== 0) return { ref, revision }
    const next = ++this.sessionRevision
    this.sessions.set(sessionId, { revision: next, seq: -1 })
    return { ref, revision: next }
  }

  selectSession(sessionId: string, ref: string): GoSessionAccount {
    const config = this.config()
    const account = accountsOf(config).find(account => account.apiKeyEnv === ref)
    if (!account) {
      throw new RemoteError('gateway/bad-request', 'Unknown OpenCode Go account', {})
    }
    this.capture()
    this.sessions.set(sessionId, { ref, accountId: account.id, source: 'manual', revision: ++this.sessionRevision, seq: -1 })
    return { ref }
  }

  removeSession(sessionId: string): void {
    // Remove only this session's revision. A reused ID gets a new revision.
    this.sessions.delete(sessionId)
  }

  settle(event: GoAccountSettlement): void {
    if (event.generation !== this.capture()) return
    const config = this.config()
    if (accountIdentity(config) !== accountIdentity(event.config)
      || !accountsOf(config).some(account => account.apiKeyEnv === event.ref)
      || event.credentialVersion !== undefined && !this.health.isCurrent(event.ref, event.credentialVersion)) return
    if (event.sessionId === undefined) {
      if (event.seq < this.latestSeq) return
      this.latestSeq = event.seq
      this.notice = event.notice
      return
    }
    const session = this.sessions.get(event.sessionId)
    if (!session || event.sessionRevision !== session.revision || event.seq < session.seq) return
    if (event.notice && session.source === 'subagent-pool' && !this.health.pool(config).eligibleRefs.includes(event.ref)) return
    const { revision } = session
    const promote = event.notice && event.notice.reason !== 'rate-limit' && event.config.autoSwitch
    const ref = promote ? event.ref : session.ref ?? accountRefOf(event.config)
    const accountId = promote || session.ref === undefined ? accountsOf(config).find(account => account.apiKeyEnv === ref)?.id : session.accountId
    this.sessions.set(event.sessionId, {
      ref,
      source: session.source ?? 'default',
      ...(accountId === undefined ? {} : { accountId }),
      ...(session.primaryRemoved && !promote ? { primaryRemoved: true } : {}),
      revision: promote && ref !== session.ref ? ++this.sessionRevision : revision,
      seq: event.seq,
      ...(event.notice ? { notice: event.notice } : {}),
    })
  }
}

/** The browser sends commands; the host owns credentials and metadata writes. */
export class GoAccountsService extends TypertRemoteService {
  constructor(ctx: Context, private readonly options: { manager: GoAccountManager }) {
    super(ctx, 'opencodeGoAccounts')
  }

  execute(command: AccountCommand) {
    return this.options.manager.execute(command)
  }

  readSubagentPool() {
    this.requireOwner()
    return this.options.manager.subagentPool()
  }

  readSession(sessionId: string): GoSessionAccount {
    this.requireOwner()
    const { ref, notice } = this.options.manager.sessionAccount(sessionId)
    return { ref, ...(notice ? { notice } : {}) }
  }

  selectSession(sessionId: string, ref: string): GoSessionAccount {
    this.requireOwner()
    return this.options.manager.selectSession(sessionId, ref)
  }

  private requireOwner(): void {
    if (this.ctx.invocation?.peer.principal.kind !== 'owner') {
      throw new RemoteError('gateway/bad-request', 'OpenCode Go session account requires the host owner', {})
    }
  }
}

const USAGE_MAX_BYTES = 1024 * 1024

interface UsageOptions {
  baseURL: () => string
  proxyURL?: () => string
  transport?: ProxyTransport
  resolveApiKey: (ref?: string) => Promise<string | undefined>
  activeRef?: () => string
  accountRefs?: () => readonly string[]
  lastSwitch?: () => GoAccountSwitch | undefined
}

/** Account statistics are fetched on the Host; credentials never enter the browser. */
export class GoUsageService extends TypertRemoteService {
  private readonly identities = new Map<string, { baseURL: string; proxyURL: string; key: string; source: string }>()
  private readonly pending = new Map<string, Promise<GoUsage>>()
  private readonly transport: ProxyTransport

  constructor(ctx: Context, private readonly options: UsageOptions) {
    super(ctx, 'opencodeGoUsage')
    this.transport = options.transport ?? new ProxyTransport()
    if (!options.transport) ctx.effect(() => () => this.transport.dispose())
  }

  async read(): Promise<GoUsage> {
    try {
      const usage = await this.readRef(this.options.activeRef?.())
      const lastSwitch = this.options.lastSwitch?.()
      return lastSwitch ? { ...usage, lastSwitch } : usage
    } catch (error) {
      const lastSwitch = this.options.lastSwitch?.()
      if (lastSwitch && error instanceof RemoteError && error.code === 'opencode-go/usage-unavailable') {
        throw new RemoteError('opencode-go/usage-unavailable', error.message,
          { ...(error as RemoteError<'opencode-go/usage-unavailable'>).details, lastSwitch }, { cause: error })
      }
      throw error
    }
  }

  async readAccount(ref: string): Promise<GoUsage> {
    if (!this.options.accountRefs?.().includes(ref)) {
      throw new RemoteError('gateway/bad-request', 'Unknown OpenCode Go account', {})
    }
    return this.readRef(ref)
  }

  private async readRef(ref?: string): Promise<GoUsage> {
    const identityKey = ref ?? ''
    // Retire removed accounts, including their secret-bearing identity records.
    const refs = this.options.accountRefs?.()
    if (refs) for (const saved of this.identities.keys()) {
      if (saved && !refs.includes(saved)) this.identities.delete(saved)
    }
    const baseURL = assertBaseURL(this.options.baseURL()).replace(/\/$/, '')
    const proxyURL = assertProxyURL(this.options.proxyURL?.())
    let key: string | undefined
    try {
      key = await this.options.resolveApiKey(ref)
    } catch (error: unknown) {
      this.identities.delete(identityKey)
      const missing = error instanceof Error && 'code' in error && error.code === 'MISSING_CREDENTIAL'
      throw new RemoteError('opencode-go/usage-unavailable', missing
        ? 'OpenCode Go API key is not configured' : 'Could not resolve the OpenCode Go API key', {
        retryable: !missing, retainPrevious: false, ...(missing ? { missingCredential: true } : {}),
      }, { cause: error })
    }
    if (!key) {
      this.identities.delete(identityKey)
      throw new RemoteError('opencode-go/usage-unavailable', 'OpenCode Go API key is not configured', {
        retryable: false, retainPrevious: false, missingCredential: true,
      })
    }
    let identity = this.identities.get(identityKey)
    if (identity?.baseURL !== baseURL || identity.proxyURL !== proxyURL || identity.key !== key) {
      identity = { baseURL, proxyURL, key, source: randomUUID() }
      this.identities.set(identityKey, identity)
    }
    const { source } = identity
    const shared = this.pending.get(source)
    if (shared) return shared
    const pending = this.fetchUsage(baseURL, key, source, proxyURL, this.transport.forProxy(proxyURL))
    this.pending.set(source, pending)
    try { return await pending } finally { this.pending.delete(source) }
  }

  private async fetchUsage(baseURL: string, key: string, source: string, proxyURL: string, fetcher?: typeof globalThis.fetch): Promise<GoUsage> {
    const endpoint = diagnosticURL(`${baseURL}/usage`)
    const signal = AbortSignal.timeout(10_000)
    let result: Awaited<ReturnType<typeof fetchJsonResponse>>
    try {
      result = await fetchJsonResponse(`${baseURL}/usage`, {
        headers: { ...attributionHeaders(), Authorization: `Bearer ${key}`, Accept: 'application/json' },
        signal,
        redirect: 'error',
      }, USAGE_MAX_BYTES, 'identity', fetcher,
      response => readUsageError(response, { apiKey: key, baseURL, proxyURL, signal }))
    } catch (error: unknown) {
      const invalid = error instanceof SyntaxError || error instanceof RangeError
      const detail = error instanceof SyntaxError ? 'invalid JSON response'
        : error instanceof RangeError ? `response exceeds the ${USAGE_MAX_BYTES} byte limit`
          : transportFailure(error)
      throw new RemoteError('opencode-go/usage-unavailable', `Could not read ${endpoint}: ${detail}`, {
        retryable: true, retainPrevious: !invalid, source,
      }, { cause: error })
    }
    const { response, body } = result
    if (!response.ok) {
      const temporary = response.status === 408 || response.status === 429 || response.status >= 500
      const hint = response.status === 403 ? '. Check your API key and Go subscription permissions.' : ''
      const reason = typeof body === 'string' && body ? ` Upstream: ${body}` : ''
      throw new RemoteError('opencode-go/usage-unavailable', `OpenCode Go usage unavailable (HTTP ${response.status})${hint}${reason}`, {
        retryable: temporary, retainPrevious: temporary, source,
      })
    }
    try {
      const usage = parseGoUsage(body && typeof body === 'object' ? (body as { usage?: unknown }).usage : undefined)
      return { ...usage, source }
    } catch (error: unknown) {
      throw new RemoteError('opencode-go/usage-unavailable', 'Invalid OpenCode Go usage response', {
        retryable: true, retainPrevious: false, source,
      }, { cause: error })
    }
  }
}
