import type { Context } from '@deepseek-ai/cordis'
import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { requireHostOwner } from '../rpc-auth.ts'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import type { AccountCommand, GoSessionAccount, OpencodeGoConfig } from '../../shared/contracts.ts'
import type { RouteAttempt, RouteRule } from '../../shared/routes.ts'
import type { GoAccountHealth } from './health.ts'
import { GoAccountManager, sessionStream, type GoAccountSettlement, type GoSessionRoute } from './sessions.ts'

export { GoAccountManager, type GoAccountSettlement, type GoSessionRoute } from './sessions.ts'
export type { AccountSettingsWriter } from './commands.ts'

export interface GoAccountRouter {
  readonly health: GoAccountHealth
  capture(): number
  session(sessionId: string, config: OpencodeGoConfig, options: GenerateOptions, free: boolean): GoSessionRoute
  track?(id: string, ref: string, model: string, reason?: RouteAttempt['reason']): () => void
  isSessionCurrent(sessionId: string, revision: number, route?: GoSessionRoute): boolean
  settle(event: GoAccountSettlement): void
}

export function createGoAccountRouter(manager: GoAccountManager): GoAccountRouter {
  return {
    health: manager.health,
    capture: () => manager.capture(),
    session: (id, config, options, free) => {
      if (!options.purpose) return manager.bindPoolSession(id, config, free)
      // Auxiliary requests reuse an existing or persisted binding without creating a new one.
      return manager.auxiliarySession(id, config)
    },
    track: (id, ref, model, reason) => manager.activity.begin(id, { ref, model: model.slice(0, 512), reason: reason ?? manager.routeSource(id) }),
    isSessionCurrent: (id, revision, route) => manager.isSessionCurrent(id, revision, route),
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

  readPool() {
    this.requireOwner()
    return this.options.manager.readPool()
  }

  readRoutes() {
    this.requireOwner()
    return this.options.manager.readRoutes()
  }

  setRouteRule(sessionId: string, rule: RouteRule) {
    this.requireOwner()
    return this.options.manager.setRouteRule(sessionId, rule)
  }

  resetSession(sessionId: string) {
    this.requireOwner()
    return this.options.manager.resetSession(sessionId)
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
    requireHostOwner(this.ctx, 'OpenCode Go account access requires the host owner')
  }
}
