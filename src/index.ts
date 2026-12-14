import type {} from '@deepseek-ai/dsh-fs'
import type {} from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/dsh-typert-registry'
import type { Context } from '@deepseek-ai/cordis'
import { resolveImageAttachmentAccess } from '@deepseek-ai/dsh-llm'
import { OpencodeGoAdapter } from './host/llm/adapter.ts'
import { PROVIDER_ID, GoModelsService, GoCatalogManager } from './host/llm/catalog.ts'
import {
  Config,
  readConfig,
  type LiveConfig,
  type OpencodeGoConfig,
  installHostSettings,
  validateGoConfig,
} from './host/config.ts'
import { GoUsageService } from './host/usage.ts'
import { GoAccountManager, GoAccountsService } from './host/accounts/index.ts'
import { GoAccountHealth } from './host/accounts/health.ts'
import { routeSubagentSteps } from './host/accounts/subagent-routing.ts'
import { GoAnalyticsService } from './host/analytics.ts'
import { installDshGoConsole } from './host/dsh-go/console.ts'
import { installDshGoUsage } from './host/dsh-go/usage.ts'
import { installRouteSync, PLUGIN_NAME, resolveGoApiKey } from './host/route-sync.ts'
import { accountsOf, accountRefOf, PROFILE_ENTRY_ID, SETTINGS_NAMESPACE, goRemote } from './shared/contracts.ts'
import { ProxyTransport } from './host/transport.ts'
import type { SessionId } from '@deepseek-ai/dsh-api-remotes/client'

declare module '@deepseek-ai/cordis' {
  interface Events {
    'api-session/removed'(sessionId: SessionId): void
    'loader/volatile-update'(paths: readonly (readonly string[])[]): void
    'llm/models-updated'(provider: string): void
  }
}

export { OpencodeGoAdapter } from './host/llm/adapter.ts'

export type { OpencodeGoAdapterOptions, OpencodeGoImageAccess } from './host/llm/adapter.ts'
export type { GoAccountSettlement } from './host/accounts/index.ts'

export {
  DEFAULT_BASE_URL,
  DISPLAY_NAME,
  PROVIDER_ID,
  OpencodeGoCatalog,
  discoverCatalogModels,
  readLiveModelIds,
} from './host/llm/catalog.ts'

export { Config, PlainConfig, assertBaseURL } from './host/config.ts'

export { assertProxyURL } from './shared/contracts.ts'

export type { OpencodeGoConfig } from './host/config.ts'

export const name = PLUGIN_NAME

export const inject = ['llm']

export const NS = SETTINGS_NAMESPACE

export function apply(ctx: Context, raw?: OpencodeGoConfig | LiveConfig): void {
  const config = raw && typeof raw.enabled === 'object' ? raw as LiveConfig : Config(raw)
  const current = (): OpencodeGoConfig => readConfig(config)
  validateGoConfig(current())

  const resolveApiKey = (cfg: OpencodeGoConfig) => resolveGoApiKey(ctx, cfg)
  registerGoRemotes(ctx)
  const goAccountHealth = new GoAccountHealth()
  const accountManager = new GoAccountManager(current, ctx.logger, goAccountHealth, id => adapter.closeSession(id))
  const subagents = routeSubagentSteps(ctx)
  ctx.on('api-session/removed', sessionId => { accountManager.removeSession(String(sessionId)); adapter.closeSession(String(sessionId)) })
  ctx.plugin(GoAccountsService, { manager: accountManager })
  ctx.inject(['settings', 'credentials'], ready => {
    ready.effect(() => accountManager.connect(ready.settings, ready.credentials))
    ready.on('settings/document-updated', ns => { if (ns === PROFILE_ENTRY_ID) accountManager.settingsChanged() })
  })
  const transport = new ProxyTransport()
  ctx.effect(() => () => transport.dispose())
  const accountServiceOptions = {
    baseURL: () => current().baseURL,
    proxyURL: () => current().proxyURL,
    transport,
    resolveApiKey: (ref?: string) => {
      const cfg = current()
      return resolveApiKey(ref === undefined ? cfg : { ...cfg, apiKeyEnv: ref })
    },
    accountRefs: () => accountsOf(current()).map(account => account.apiKeyEnv),
  }
  ctx.plugin(GoUsageService, {
    ...accountServiceOptions,
    activeRef: () => accountRefOf(current()),
    lastSwitch: () => accountManager.lastSwitch(),
  })
  installDshGoConsole(ctx, { current, accountManager })
  installDshGoUsage(ctx, { current, accountManager })
  const logger = {
    fallback: ({ url, error }: { url: string; error: unknown; kept: number }): void => {
      ctx.logger.warn(`llm-opencode-go: could not refresh ${url}; using last-known model data (${String(error)})`)
    },
    omitted: (ids: readonly string[]): void => {
      ctx.logger.warn(`llm-opencode-go: gateway models with unusable declarations: ${ids.join(', ')}`)
    },
  }
  const warnedModelSettings = new Set<string>()
  let callSequence = 0
  const catalogs = new GoCatalogManager({
    transport, onFallback: logger.fallback, onOmitted: logger.omitted,
    onWarning: warning => { ctx.logger.warn(`llm-opencode-go: ${warning}`) },
    onRefresh: () => refreshPickers(),
  })
  const adapterOptions = {
    transport,
    config: current,
    resolveApiKey,
    accountGeneration: () => accountManager.capture(),
    sessionAccount: (sessionId: string, config: OpencodeGoConfig, options: import('@deepseek-ai/dsh-llm').GenerateOptions) => {
      return subagents.isSubagentModelStep(options)
        ? accountManager.bindSubagentSession(sessionId, config)
        : accountManager.captureSession(sessionId, config)
    },
    canSettleSession: (sessionId: string, options: import('@deepseek-ai/dsh-llm').GenerateOptions) =>
      !subagents.isFresh(sessionId)
      || subagents.isSubagentModelStep(options)
      || subagents.isModelStep(options) && accountManager.isSessionBound(sessionId),
    isSessionCurrent: (sessionId: string, revision: number) => accountManager.isSessionCurrent(sessionId, revision),
    nextCallSequence: () => ++callSequence,
    onAccountSettled: (event: import('./host/accounts/index.ts').GoAccountSettlement) => { accountManager.settle(event) },
    imageAccess: {
      resolveAttachments: () => ctx.get('attachments'),
      resolveImageAccess: (attachments: import('@deepseek-ai/dsh-attachment').AttachmentStore, ref: import('@deepseek-ai/dsh-attachment').ImageAttachmentRef) => resolveImageAttachmentAccess(
        attachments,
        hostPath => ctx.get('fs')?.processPathFromHostPath(hostPath),
        ref,
      ),
    },
    onReplayDegrade: (reason: string) => {
      ctx.logger.warn(`llm-opencode-go: unusable replay state on assistant history; sending provider-neutral content (${reason})`)
    },
    onBadgeStale: () => { ctx.emit('llm/models-updated', PROVIDER_ID) },
    onModelWarning: (detail: { model: string; reason: string }) => {
      const key = detail.model + '\u0000' + detail.reason
      if (warnedModelSettings.has(key)) return
      if (warnedModelSettings.size >= 64) warnedModelSettings.clear()
      warnedModelSettings.add(key)
      ctx.logger.warn(`llm-opencode-go: model "${detail.model}": ${detail.reason}`)
    },
  }
  const adapter = new OpencodeGoAdapter({ ...adapterOptions, goAccountHealth, catalog: config => catalogs.forConfig(config) })
  const refreshPickers = installRouteSync(ctx, { current, adapter, accountManager, health: goAccountHealth, catalogs })
  ctx.plugin(GoModelsService, {
    catalog: () => catalogs.forConfig(current()),
    config: current,
    transport,
    onRefresh: refreshPickers,
  })
  ctx.plugin(GoAnalyticsService, accountServiceOptions)
  installHostSettings(ctx)
}

export function registerGoRemotes(ctx: Context): void {
  ctx.inject(['typert'], scope => {
    scope.effect(() => scope.typert.register({ package: goRemote.package, face: 'host', schemas: [],
      model: { services: [], events: [], objects: [] }, invocations: goRemote.descriptors }))
  })
}
