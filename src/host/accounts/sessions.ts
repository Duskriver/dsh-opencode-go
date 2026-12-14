import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import {
  accountsOf, enabledAccounts, previewRefOf, usesAccountPool, accountRefOf, type AccountCommand, type GoAccountSwitch, type GoSessionAccount,
  type OpencodeGoConfig, type SettingsWriteResult,
} from '../../shared/contracts.ts'
import type { SessionAffinity } from './affinity.ts'
import { GoAccountCommands, type AccountCredentials, type AccountSettingsWriter } from './commands.ts'
import { accountGateway, GoAccountHealth, type GoCooldown } from './health.ts'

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

type AccountSource = 'pool' | 'default' | 'manual' | 'subagent-pool'

export interface GoSessionRoute {
  ref?: string
  revision: number
  source?: AccountSource
  primaryRemoved?: boolean
  cooldowns?: readonly { ref: string; cooldown: GoCooldown }[]
}

interface SessionSelection extends GoSessionRoute {
  notice?: GoAccountSwitch
  seq: number
  accountId?: string
}

function accountIdentity(config: OpencodeGoConfig): string {
  return JSON.stringify([config.enabled, accountRefOf(config), config.accounts, config.autoSwitch,
    config.autoAssignSubagents, config.excludeDefaultFromSubagentPool, config.baseURL, config.proxyURL, config.transport])
}

export class GoAccountManager {
  private readonly commands: GoAccountCommands
  private generation = 0
  private signature = ''
  private credentialGeneration = 0
  private settingsGeneration = 0
  private latestSeq = -1
  private notice: GoAccountSwitch | undefined
  private sessionRevision = 0
  private readonly sessions = new Map<string, SessionSelection>()
  private lastAssignedId: string | undefined
  private readonly watchers = new Map<string, Set<(value: GoSessionAccount) => void>>()

  constructor(
    private readonly config: () => OpencodeGoConfig,
    private readonly logger: { warn(message: string): void },
    readonly health = new GoAccountHealth(),
    private readonly onSessionSwitch?: (sessionId: string) => void,
    private readonly affinity?: SessionAffinity,
  ) {
    this.commands = new GoAccountCommands(logger, health, () => this.settingsChanged())
  }

  connect(settings: AccountSettingsWriter, credentials: AccountCredentials): () => void {
    return this.commands.connect(settings, credentials)
  }

  execute(command: AccountCommand): Promise<SettingsWriteResult> {
    return this.commands.execute(command)
  }

  settingsChanged(): void { this.settingsGeneration++; this.capture() }

  capture(): number {
    const config = this.config()
    const signature = JSON.stringify([accountIdentity(config), this.credentialGeneration, this.settingsGeneration])
    if (signature !== this.signature) {
      this.signature = signature
      this.generation++
      this.notice = undefined
      const refs = new Map(enabledAccounts(config).map(account => [account.apiKeyEnv, account.id]))
      for (const [id, selection] of this.sessions) {
        if (selection.ref !== undefined && (!refs.has(selection.ref)
          || selection.accountId !== undefined && refs.get(selection.ref) !== selection.accountId)) {
          if (usesAccountPool(config)) {
            this.health.load.removeSession(id)
            this.affinity?.forget(id)
            this.sessions.delete(id)
            continue
          }
          if (selection.source !== 'subagent-pool') { this.sessions.delete(id); continue }
          if (!selection.primaryRemoved) {
            selection.primaryRemoved = true
            selection.revision = ++this.sessionRevision
          }
        }
        delete selection.notice
      }
      for (const id of this.watchers.keys()) this.publishSession(id, config)
    }
    return this.generation
  }

  credentialChanged(): void { this.credentialGeneration++; this.capture() }
  lastSwitch(): GoAccountSwitch | undefined { this.capture(); return this.notice }
  subagentPool() {
    const config = this.config()
    const pool = this.health.pool(config)
    const gateway = accountGateway(config)
    if (usesAccountPool(config)) {
      const refs = pool.accounts.map(row => row.ref)
      const loads = this.health.load.snapshot(refs).map((load, index) => {
        const cooldown = this.health.poolCooldown(refs[index]!, gateway)
        return { ...load, cooldown }
      })
      const coolingRefs = refs.filter((ref, i) => loads[i]!.cooldown && pool.eligibleRefs.includes(ref))
      return { ...pool, loads, coolingRefs }
    }
    const coolingRefs = pool.eligibleRefs.filter(ref => this.health.cooldown(ref, gateway) !== undefined)
    return coolingRefs.length ? { ...pool, coolingRefs } : pool
  }

  bindPoolSession(sessionId: string, config = this.config()): GoSessionRoute {
    this.capture()
    const bound = this.sessions.get(sessionId)
    if (bound?.ref && !bound.primaryRemoved) return { ref: bound.ref, revision: bound.revision, source: bound.source }
    const gateway = accountGateway(config)
    const candidates = this.health.candidates(config, gateway)
    const saved = this.affinity?.restore(sessionId, gateway, config.accounts)
    const ref = saved && candidates.includes(saved) ? saved : candidates[0]
    if (!ref) return { revision: 0, source: 'pool' }
    const route = { ref, revision: ++this.sessionRevision, source: 'pool' as const }
    const accountId = config.accounts.find(a => a.apiKeyEnv === ref)!.id
    this.sessions.set(sessionId, { ...route, accountId, seq: -1 })
    this.publishSession(sessionId, config)
    return route
  }

  bindSubagentSession(sessionId: string, config = this.config()): GoSessionRoute {
    this.capture()
    const bound = this.sessions.get(sessionId)
    if (bound?.source) {
      return { ref: bound.ref, source: bound.source, revision: bound.revision,
        ...(bound.primaryRemoved ? { primaryRemoved: true } : {}) }
    }
    if (config.enabled && config.autoAssignSubagents) {
      const pool = this.health.pool(config)
      if (!pool.ready) return this.captureSession(sessionId, config, true)
      const ordered = accountsOf(config).filter(account => pool.eligibleRefs.includes(account.apiKeyEnv)
        && this.health.credentialState(account.apiKeyEnv) === 'configured')
      const start = ordered.findIndex(account => account.id === this.lastAssignedId) + 1
      const gateway = accountGateway(config)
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
        this.publishSession(sessionId, config)
        return route
      }
      return { revision: 0, source: 'subagent-pool', ...(cooldowns.length > 0 ? { cooldowns } : {}) }
    }
    return this.captureSession(sessionId, config, true)
  }

  isSessionBound(sessionId: string): boolean {
    this.capture()
    return this.sessions.get(sessionId)?.source !== undefined
  }

  isSessionCurrent(sessionId: string, revision: number): boolean {
    this.capture()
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
    const { ref, notice } = this.sessionState(sessionId, config)
    for (const watcher of [...watchers]) {
      try { watcher({ ref, ...(notice && { notice: { ...notice } }) }) }
      catch { this.logger.warn('llm-opencode-go: could not update a session subscriber') }
    }
  }

  sessionAccount(sessionId: string, config = this.config()): GoSessionAccount & { revision: number } {
    this.capture()
    return this.sessionState(sessionId, config)
  }

  private sessionState(sessionId: string, config: OpencodeGoConfig): GoSessionAccount & { revision: number } {
    const selected = this.sessions.get(sessionId)
    const saved = !selected && usesAccountPool(config) && this.affinity?.restore(sessionId, accountGateway(config), config.accounts)
    const ref = selected?.ref !== undefined && (selected.source === 'subagent-pool' || accountsOf(config).some(account => account.apiKeyEnv === selected.ref))
      ? selected.ref : saved && this.health.canRoute(config, saved) ? saved : previewRefOf(config)
    return {
      ref,
      revision: selected?.revision ?? 0,
      ...(selected?.ref === ref && selected.notice ? { notice: selected.notice } : {}),
    }
  }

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
    if (!account || usesAccountPool(config) && !this.health.canRoute(config, ref)) {
      throw new RemoteError('gateway/bad-request', 'Unknown OpenCode Go account', {})
    }
    this.capture()
    this.onSessionSwitch?.(sessionId)
    if (usesAccountPool(config)) this.affinity?.save(sessionId, accountGateway(config), account)
    this.sessions.set(sessionId, { ref, accountId: account.id, source: 'manual', revision: ++this.sessionRevision, seq: -1 })
    this.publishSession(sessionId, config)
    return { ref }
  }

  removeSession(sessionId: string): void {
    this.health.load.removeSession(sessionId)
    this.affinity?.forget(sessionId)
    if (this.sessions.delete(sessionId)) this.publishSession(sessionId, this.config())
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
    if (!usesAccountPool(config) && event.notice && session.source === 'subagent-pool' && !this.health.pool(config).eligibleRefs.includes(event.ref)) return
    const { revision } = session
    const promote = event.notice && event.notice.reason !== 'rate-limit' && (usesAccountPool(config) || event.config.autoSwitch)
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
    if (usesAccountPool(config)) {
      const account = config.accounts.find(a => a.apiKeyEnv === ref)
      if (account) this.affinity?.save(event.sessionId, accountGateway(config), account)
    }
    if (session.ref !== ref || session.notice !== event.notice) this.publishSession(event.sessionId, config)
  }
}

// Every item is a full replacement. A slow reader only needs the most recent
// snapshot, even if a notice was raised and cleared while it was suspended.
export async function* sessionStream(manager: GoAccountManager, id: string, signal: AbortSignal): AsyncIterable<GoSessionAccount> {
  if (signal.aborted) return
  const { ref, notice } = manager.sessionAccount(id)
  let pending: GoSessionAccount | undefined = { ref, ...(notice && { notice }) }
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
