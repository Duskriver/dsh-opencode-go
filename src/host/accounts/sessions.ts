import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import {
  accountModeOf, enabledAccounts, previewRefOf, supportsSmartRouting, type AccountCommand, type GoAccount, type GoAccountSwitch, type GoSessionAccount,
  type OpencodeGoConfig, type SettingsWriteResult,
} from '../../shared/contracts.ts'
import type { RouteRule, RouteSnapshot, RouteSource } from '../../shared/routes.ts'
import { SessionRules } from './rules.ts'
import { RouteActivity } from './activity.ts'
import type { SessionAffinity } from './affinity.ts'
import { GoAccountCommands, type AccountCredentials, type AccountSettingsWriter } from './commands.ts'
import { accountGateway, GoAccountHealth } from './health.ts'

export interface GoAccountSettlement {
  seq: number
  generation: number
  sessionId?: string
  sessionRevision?: number
  credentialVersion?: number
  config: OpencodeGoConfig
  ref: string
  notice?: GoAccountSwitch
}

export interface GoSessionRoute {
  control?: 'lock' | 'follow'
  ref?: string
  revision: number
}

interface SessionSelection extends GoSessionRoute {
  ref: string
  notice?: GoAccountSwitch
  seq: number
  accountId: string
  source: RouteSource
}

function accountIdentity(config: OpencodeGoConfig): string {
  return JSON.stringify([config.enabled, config.accountMode, config.singleAccountId, config.apiKeyEnv, config.accounts, config.baseURL, config.proxyURL, config.transport])
}

export class GoAccountManager {
  private readonly rules: SessionRules
  readonly activity: RouteActivity
  private readonly commands: GoAccountCommands
  private generation = 0
  private signature = ''
  private credentialGeneration = 0
  private settingsGeneration = 0
  private latestSeq = -1
  private notice: GoAccountSwitch | undefined
  private sessionRevision = 0
  private lastGateway: string | undefined
  private lastEnabled = new Map<string, Pick<GoAccount, 'id' | 'apiKeyEnv'>>()
  private readonly sessions = new Map<string, SessionSelection>()
  private readonly watchers = new Map<string, Set<(value: GoSessionAccount) => void>>()

  constructor(
    private readonly config: () => OpencodeGoConfig,
    private readonly logger: { warn(message: string): void },
    readonly health = new GoAccountHealth(),
    private readonly onSessionSwitch?: (sessionId: string) => void,
    private readonly affinity?: SessionAffinity,
  ) {
    this.rules = new SessionRules(affinity)
    this.activity = new RouteActivity((id, parent) => this.rules.link(id, parent))
    this.commands = new GoAccountCommands(logger, health, () => this.settingsChanged())
  }

  connect(settings: AccountSettingsWriter, credentials: AccountCredentials): () => void {
    return this.commands.connect(settings, credentials)
  }

  execute(command: AccountCommand): Promise<SettingsWriteResult> {
    return this.commands.execute(command)
  }

  settingsChanged(): void { this.settingsGeneration++; this.capture() }

  private evictSession(id: string): void {
    this.health.load.removeSession(id)
    this.affinity?.forget(id)
    this.sessions.delete(id)
  }

  private usableBinding(config: OpencodeGoConfig, selection: SessionSelection): boolean {
    const account = enabledAccounts(config).find(entry => entry.apiKeyEnv === selection.ref)
    return account?.id === selection.accountId && this.health.canRoute(config, selection.ref)
  }

  capture(): number {
    const config = this.config()
    const signature = JSON.stringify([accountIdentity(config), this.credentialGeneration, this.settingsGeneration])
    const changed = signature !== this.signature
    // Single mode bypasses the smart bindings without replacing them.
    const single = accountModeOf(config) === 'single'
    const enabled = changed || this.sessions.size > 0 ? config.accounts.filter(account => account.enabled !== false) : undefined
    const refs = enabled ? new Map(enabled.map(account => [account.apiKeyEnv, account.id])) : undefined
    if (changed) {
      this.signature = signature
      this.generation++
      this.notice = undefined
      const gateway = accountGateway(config)
      for (const account of config.accounts) {
        if (account.enabled === false) this.affinity?.forgetAccount(gateway, account)
      }
      const previousGateway = this.lastGateway ?? gateway
      for (const [ref, previous] of this.lastEnabled) {
        if (refs!.get(ref) !== previous.id) this.affinity?.forgetAccount(previousGateway, previous)
      }
      this.lastGateway = gateway
      this.lastEnabled = new Map(enabled!.map(account => [account.apiKeyEnv, { id: account.id, apiKeyEnv: account.apiKeyEnv }]))
    }
    // Many agents can share the same key. Check it once per roster, not once per agent.
    const allowed = new Map<string, boolean>()
    const evicted: string[] = []
    for (const [id, selection] of this.sessions) {
      const ref = selection.ref
      if (!allowed.has(ref)) allowed.set(ref, single || this.health.canRoute(config, ref))
      if (refs!.get(ref) !== selection.accountId || !allowed.get(ref)) {
        this.evictSession(id)
        evicted.push(id)
        continue
      }
      if (changed) delete selection.notice
    }
    if (changed) {
      for (const id of this.watchers.keys()) this.publishSession(id, config)
    } else {
      for (const id of evicted) this.publishSession(id, config)
    }
    return this.generation
  }

  credentialChanged(): void { this.credentialGeneration++; this.capture() }
  lastSwitch(): GoAccountSwitch | undefined { this.capture(); return this.notice }
  readPool() {
    const config = this.config()
    const pool = this.health.pool(config)
    const gateway = accountGateway(config)
    const refs = pool.accounts.map(row => row.ref)
    const now = Date.now()
    const splitQuota = supportsSmartRouting(config)
    const loads = this.health.load.snapshot(refs, now).map((load, index) => ({
      ...load, cooldown: splitQuota
        ? this.health.poolCooldown(refs[index]!, gateway, now)
        : this.health.cooldown(refs[index]!, gateway, now),
    }))
    const coolingRefs = refs.filter((ref, i) => {
      const cooldown = loads[i]!.cooldown
      return cooldown && !('scope' in cooldown) && pool.eligibleRefs.includes(ref)
    })
    return { ...pool, loads, coolingRefs }
  }

  registerSession(id: string, parent?: string) {
    this.rules.restore(id)
    if (parent) this.rules.link(id, parent)
  }

  readRoutes(): RouteSnapshot {
    this.capture()
    const pool = this.readPool()
    if (accountModeOf(this.config()) === 'single') return { pool, sessions: [], changes: [] }
    const config = this.config()
    const snapshot = this.activity.snapshot(this.rules.ids())
    for (const row of snapshot.sessions) {
      const rule = this.rule(row.id, config)
      row.parent = this.rules.parent(row.id)
      row.preferred = rule?.mode === 'lock' ? rule.ref : rule?.ref ?? this.sessions.get(row.id)?.ref
      if (rule) {
        const { ref, ...control } = rule
        if (rule.mode === 'lock' && (!ref || !this.health.canRoute(config, ref))) control.unavailable = true
        row.control = control
      }
    }
    return { pool, ...snapshot }
  }

  private rule(id: string, config = this.config()) {
    return this.rules.resolve(id, config, key => this.sessions.get(key)?.ref
      ?? this.affinity?.restore(key, accountGateway(config), config.accounts))
  }

  private controlled(id: string, config: OpencodeGoConfig): GoSessionRoute | undefined {
    const rule = this.rule(id, config)
    if (rule?.mode === 'lock') return { control: 'lock', ref: rule.ref, revision: 0 }
    if (rule?.mode === 'follow' && rule.ref) return { control: 'follow', ref: rule.ref, revision: 0 }
  }

  private publishFamily(id: string, config: OpencodeGoConfig) {
    this.publishSession(id, config)
    for (const child of this.watchers.keys()) {
      if (child !== id && this.rules.descendsFrom(child, id)) this.publishSession(child, config)
    }
  }

  setRouteRule(id: string, rule: RouteRule): SettingsWriteResult {
    this.capture()
    const config = this.config()
    if (accountModeOf(config) !== 'smart' || this.rule(id, config)?.inheritedFrom
      || rule.mode === 'lock' && (!rule.ref || !this.health.canRoute(config, rule.ref))) return 'rejected'
    const previous = this.sessionState(id, config).ref
    if (!this.rules.set(id, rule, config)) return 'rejected'
    this.onSessionSwitch?.(id)
    if (rule.mode === 'lock' && rule.ref) {
      const account = config.accounts.find(row => row.apiKeyEnv === rule.ref)!
      this.sessions.set(id, { ref: rule.ref, accountId: account.id, revision: ++this.sessionRevision, seq: -1, source: 'manual' })
      this.affinity?.save(id, accountGateway(config), account)
      if (previous) this.activity.record({ id, fromRef: previous, toRef: rule.ref, reason: 'manual', at: Date.now() })
    }
    this.publishFamily(id, config)
    return 'applied'
  }

  routeSource(id: string): RouteSource {
    return this.controlled(id, this.config())?.control ?? this.sessions.get(id)?.source ?? 'balanced'
  }

  resetSession(id: string): SettingsWriteResult {
    this.capture()
    const config = this.config()
    if (accountModeOf(config) === 'single' || this.controlled(id, config)) return 'rejected'
    this.onSessionSwitch?.(id)
    this.evictSession(id)
    this.publishFamily(id, config)
    return 'applied'
  }

  bindPoolSession(sessionId: string, config = this.config(), free = false): GoSessionRoute {
    this.capture()
    if (accountModeOf(config) === 'single') return { ref: enabledAccounts(config)[0]?.apiKeyEnv, revision: 0 }
    const controlled = this.controlled(sessionId, config)
    if (controlled) return controlled
    const bound = this.sessions.get(sessionId)
    let evicted = false
    if (bound) {
      if (this.usableBinding(config, bound)) return { ref: bound.ref, revision: bound.revision }
      this.evictSession(sessionId)
      evicted = true
    }
    const gateway = accountGateway(config)
    const candidates = this.health.candidates(config, gateway, free)
    const saved = this.affinity?.restore(sessionId, gateway, config.accounts)
    const ref = saved && candidates.includes(saved) ? saved : candidates[0]
    if (!ref) {
      if (evicted) this.publishSession(sessionId, config)
      return { revision: 0 }
    }
    const route = { ref, revision: ++this.sessionRevision }
    const accountId = config.accounts.find(a => a.apiKeyEnv === ref)!.id
    const source = saved === ref ? 'restored' : free ? 'free' : 'balanced'
    this.sessions.set(sessionId, { ...route, accountId, seq: -1, source })
    this.publishFamily(sessionId, config)
    return route
  }

  auxiliarySession(sessionId: string, config = this.config()): GoSessionRoute {
    this.capture()
    if (accountModeOf(config) === 'single') return { ref: enabledAccounts(config)[0]?.apiKeyEnv, revision: 0 }
    const controlled = this.controlled(sessionId, config)
    if (controlled) return controlled
    const bound = this.sessions.get(sessionId)
    if (bound && this.usableBinding(config, bound)) return { ref: bound.ref, revision: bound.revision }
    const saved = this.affinity?.restore(sessionId, accountGateway(config), config.accounts)
    return saved && this.health.canRoute(config, saved) ? { ref: saved, revision: 0 } : { revision: 0 }
  }

  isSessionBound(sessionId: string): boolean {
    this.capture()
    return accountModeOf(this.config()) !== 'single' && this.sessions.has(sessionId)
  }

  isSessionCurrent(sessionId: string, revision: number, route?: GoSessionRoute): boolean {
    this.capture()
    const controlled = this.controlled(sessionId, this.config())
    if (controlled || route?.control) return !!controlled && controlled.control === route?.control && controlled.ref === route?.ref
    if (route && revision === 0) return true
    return (this.sessions.get(sessionId)?.revision ?? 0) === revision
  }

  watchSession(sessionId: string, changed: (value: GoSessionAccount) => void): () => void {
    this.capture()
    const watchers = this.watchers.get(sessionId) ?? new Set()
    watchers.add(changed)
    this.watchers.set(sessionId, watchers)
    return () => {
      if (watchers.delete(changed) && !watchers.size) this.watchers.delete(sessionId)
    }
  }

  private publishSession(sessionId: string, config: OpencodeGoConfig): void {
    const watchers = this.watchers.get(sessionId)
    if (!watchers?.size) return
    const { ref, notice, paused } = this.sessionState(sessionId, config)
    for (const watcher of [...watchers]) {
      try { watcher({ ref, ...(paused && { paused }), ...(notice && { notice: { ...notice } }) }) }
      catch { this.logger.warn('llm-opencode-go: could not update a session subscriber') }
    }
  }

  sessionAccount(sessionId: string, config = this.config()): GoSessionAccount & { revision: number } {
    this.capture()
    return this.sessionState(sessionId, config)
  }

  private sessionState(sessionId: string, config: OpencodeGoConfig): GoSessionAccount & { revision: number } {
    if (accountModeOf(config) === 'single') {
      const ref = previewRefOf(config)
      return { ref, revision: 0, ...(!ref && { paused: true as const }) }
    }
    const controlled = this.controlled(sessionId, config)
    if (controlled) return controlled.ref ? { ref: controlled.ref, revision: 0 } : { ref: '', paused: true, revision: 0 }
    const entry = this.sessions.get(sessionId)
    const selected = entry && this.usableBinding(config, entry) ? entry : undefined
    const saved = !selected && this.affinity?.restore(sessionId, accountGateway(config), config.accounts)
    const preview = previewRefOf(config)
    const fallback = this.health.canRoute(config, preview)
      ? preview
      : enabledAccounts(config).find(account => this.health.canRoute(config, account.apiKeyEnv))?.apiKeyEnv ?? preview
    const ref = selected?.ref ?? (saved && this.health.canRoute(config, saved) ? saved : fallback)
    return {
      ref,
      revision: selected?.revision ?? 0,
      ...(selected?.ref === ref && selected.notice ? { notice: selected.notice } : {}),
    }
  }

  selectSession(sessionId: string, ref: string): GoSessionAccount {
    const config = this.config()
    const account = config.accounts.find(account => account.apiKeyEnv === ref)
    if (accountModeOf(config) === 'single' || this.controlled(sessionId, config) || !account || !this.health.canRoute(config, ref)) {
      throw new RemoteError('gateway/bad-request', 'Unknown OpenCode Go account', {})
    }
    this.capture()
    this.health.load.removeSession(sessionId)
    this.onSessionSwitch?.(sessionId)
    this.affinity?.save(sessionId, accountGateway(config), account)
    const fromRef = this.sessions.get(sessionId)?.ref
    if (fromRef) this.activity.record({ id: sessionId, fromRef, toRef: ref, reason: 'manual', at: Date.now() })
    this.sessions.set(sessionId, { ref, accountId: account.id, revision: ++this.sessionRevision, seq: -1, source: 'manual' })
    this.publishFamily(sessionId, config)
    return { ref }
  }

  removeSession(sessionId: string): void {
    const affected = [...this.watchers.keys()].filter(id => id === sessionId || this.rules.descendsFrom(id, sessionId))
    this.rules.remove(sessionId)
    this.activity.remove(sessionId)
    this.evictSession(sessionId)
    for (const id of affected) this.publishSession(id, this.config())
  }

  settle(event: GoAccountSettlement): void {
    if (event.generation !== this.capture()) return
    const config = this.config()
    if (accountModeOf(config) === 'single' || accountIdentity(config) !== accountIdentity(event.config)
      || !this.health.canRoute(config, event.ref)
      || event.credentialVersion !== undefined && !this.health.isCurrent(event.ref, event.credentialVersion)) return
    if (event.sessionId === undefined) {
      if (event.seq < this.latestSeq) return
      this.latestSeq = event.seq
      this.notice = event.notice
      return
    }
    if (this.controlled(event.sessionId, config)) {
      if (event.sessionRevision === 0 && event.notice) this.activity.record({ id: event.sessionId, ...event.notice })
      return
    }
    const session = this.sessions.get(event.sessionId)
    if (!session || event.sessionRevision !== session.revision || event.seq < session.seq) return
    // A short rate limit borrows capacity without moving the cache binding.
    const ref = event.notice && event.notice.reason !== 'rate-limit' ? event.ref : session.ref
    const account = config.accounts.find(entry => entry.apiKeyEnv === ref)
    if (!account) return
    if (event.notice) this.activity.record({ id: event.sessionId, ...event.notice })
    this.sessions.set(event.sessionId, {
      source: ref === session.ref && session.source === 'manual' ? 'manual' : 'restored',
      ref, accountId: account.id,
      revision: ref !== session.ref ? ++this.sessionRevision : session.revision,
      seq: event.seq,
      notice: event.notice,
    })
    this.affinity?.save(event.sessionId, accountGateway(config), account)
    if (session.ref !== ref) this.publishFamily(event.sessionId, config)
    else if (session.notice !== event.notice) this.publishSession(event.sessionId, config)
  }
}

// Every item is a full replacement. A slow reader only needs the most recent
// snapshot, even if a notice was raised and cleared while it was suspended.
export async function* sessionStream(manager: GoAccountManager, id: string, signal: AbortSignal): AsyncIterable<GoSessionAccount> {
  if (signal.aborted) return
  const { ref, notice, paused } = manager.sessionAccount(id)
  let pending: GoSessionAccount | undefined = { ref, ...(paused && { paused }), ...(notice && { notice }) }
  let wake: (() => void) | undefined
  const release = manager.watchSession(id, value => {
    pending = value
    wake?.()
  })
  const abort = () => { release(); wake?.() }
  signal.addEventListener('abort', abort, { once: true })
  try {
    while (!signal.aborted) {
      if (pending === undefined) {
        await new Promise<void>(resolve => { wake = resolve })
        wake = undefined
        continue
      }
      const value = pending
      pending = undefined
      yield value
    }
  } finally {
    signal.removeEventListener('abort', abort)
    if (!signal.aborted) release()
  }
}
