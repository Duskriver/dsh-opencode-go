import type { Context } from '@deepseek-ai/cordis'
import { TypertRemoteService, RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type { AccountCommand, GoAccountSwitch, GoSessionAccount } from '../../shared/contracts.ts'
import { GoAccountManager, sessionStream } from './sessions.ts'

export { GoAccountManager, type GoAccountSettlement, type GoSessionRoute } from './sessions.ts'
export type { AccountSettingsWriter } from './commands.ts'

export interface AttemptOutcome {
  failure?: { code: string }
  emitted: boolean
  totalTokens: number
  aborted: boolean
  hasNext: boolean
}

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

export const REJECTED_KEY_TTL_MS = 5 * 60_000

export const DEFAULT_RATE_LIMIT_KEY_TTL_MS = 15_000

export const MIN_RATE_LIMIT_KEY_TTL_MS = 1_000

export function isGatewayKeyRejection(failure: { code: string }): boolean {
  return ['INVALID_CREDENTIAL', 'AUTH', 'RATE_LIMIT', 'QUOTA'].includes(failure.code)
}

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

export class GoAccountsService extends TypertRemoteService {
  private readonly lifetime = new AbortController()
  constructor(ctx: Context, private readonly options: { manager: GoAccountManager }) {
    super(ctx, 'opencodeGoAccounts')
    ctx.effect(() => () => this.lifetime.abort())
  }

  execute(command: AccountCommand) {
    this.requireOwner()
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

  followSession(sessionId: string, signal: AbortSignal): AsyncIterable<GoSessionAccount> {
    this.requireOwner()
    return sessionStream(this.options.manager, sessionId, AbortSignal.any([signal, this.lifetime.signal]))
  }

  selectSession(sessionId: string, ref: string): GoSessionAccount {
    this.requireOwner()
    return this.options.manager.selectSession(sessionId, ref)
  }

  private requireOwner(): void {
    if (this.ctx.invocation?.peer.principal.kind !== 'owner') {
      throw new RemoteError('gateway/bad-request', 'OpenCode Go account access requires the host owner', {})
    }
  }
}
