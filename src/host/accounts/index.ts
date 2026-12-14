import type { Context } from '@deepseek-ai/cordis'
import { TypertRemoteService, RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import { usesAccountPool, type AccountCommand, type GoSessionAccount, type OpencodeGoConfig } from '../../shared/contracts.ts'
import type { GoAccountHealth } from './health.ts'
import type { routeSubagentSteps } from './subagent-routing.ts'
import { GoAccountManager, sessionStream, type GoAccountSettlement, type GoSessionRoute } from './sessions.ts'

export { GoAccountManager, type GoAccountSettlement, type GoSessionRoute } from './sessions.ts'
export type { AccountSettingsWriter } from './commands.ts'

export interface GoAccountRouter {
  readonly health: GoAccountHealth
  capture(): number
  session(sessionId: string, config: OpencodeGoConfig, options: GenerateOptions): GoSessionRoute
  isSessionCurrent(sessionId: string, revision: number): boolean
  canSettleSession(sessionId: string, options: GenerateOptions): boolean
  settle(event: GoAccountSettlement): void
}

export function createGoAccountRouter(
  manager: GoAccountManager, steps?: ReturnType<typeof routeSubagentSteps>,
): GoAccountRouter {
  return {
    health: manager.health,
    capture: () => manager.capture(),
    session: (id, config, options) => {
      if (usesAccountPool(config)) {
        if (!options.purpose) return manager.bindPoolSession(id, config)
        // Auxiliary requests may reuse an existing binding, but never create one.
        return manager.isSessionBound(id) ? manager.sessionAccount(id, config) : { revision: 0 }
      }
      return steps?.isSubagentModelStep(options) ? manager.bindSubagentSession(id, config) : manager.captureSession(id, config)
    },
    isSessionCurrent: (id, revision) => manager.isSessionCurrent(id, revision),
    canSettleSession: (id, options) => !steps?.isFresh(id) || steps.isSubagentModelStep(options)
      || steps.isModelStep(options) && manager.isSessionBound(id),
    settle: event => manager.settle(event),
  }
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
