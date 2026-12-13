import type {} from '@deepseek-ai/dsh-fs'
import type {} from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/dsh-typert-registry'
import type { Context } from '@deepseek-ai/cordis'
import { launchEnvironmentOf } from '@deepseek-ai/dsh-launch-environment'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import {
  LlmError,
  resolveImageAttachmentAccess,
  type AdapterRegistrationHandle,
  type DirectoryRegistrationHandle,
  type LlmModelDiscoveryRequest,
} from '@deepseek-ai/dsh-llm'
import { OpencodeGoAdapter } from './host/llm/adapter.ts'
import {
  DEFAULT_BASE_URL,
  DISPLAY_NAME,
  PROVIDER_ID,
  FREE_DISPLAY_NAME,
  FREE_PROVIDER_ID,
  discoverCatalogModels,
  catalogGoModel,
  GoModelsService,
  GoCatalogManager,
} from './host/llm/catalog.ts'
import {
  Config,
  readConfig,
  type LiveConfig,
  type OpencodeGoConfig,
  installHostSettings,
  validateGoConfig,
} from './host/config.ts'
import { GoUsageService, GoAccountManager, GoAccountsService } from './host/accounts/index.ts'
import { GoAccountHealth } from './host/accounts/health.ts'
import { routeSubagentSteps } from './host/accounts/subagent-routing.ts'
import { GoAnalyticsService } from './host/analytics.ts'
import { GoSessionUsageService, type SessionModelPrice } from './host/session-usage.ts'
import { installDshGoConsole } from './host/dsh-go/console.ts'
import { installDshGoUsage } from './host/dsh-go/usage.ts'
import { resolveActiveGoPlan } from './shared/model-badge.ts'
import { accountsOf, accountRefOf, isLegalApiKey, PROFILE_ENTRY_ID, SETTINGS_NAMESPACE, goRemote } from './shared/contracts.ts'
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

export type { OpencodeGoAdapterOptions, OpencodeGoImageAccess, GoAccountSettlement } from './host/llm/adapter.ts'

export {
  DEFAULT_BASE_URL,
  DEFAULT_FREE_BASE_URL,
  DISPLAY_NAME,
  PROVIDER_ID,
  FREE_DISPLAY_NAME,
  FREE_PROVIDER_ID,
  OpencodeGoCatalog,
  discoverCatalogModels,
  readLiveModelIds,
} from './host/llm/catalog.ts'

export { Config, PlainConfig, assertBaseURL } from './host/config.ts'

export { assertProxyURL } from './shared/contracts.ts'

export type { OpencodeGoConfig } from './host/config.ts'

export const name = 'llm-opencode-go'

export const inject = ['llm']

export const NS = SETTINGS_NAMESPACE

function assertUsableApiKey(raw: string, pkg: string, ref: string): string {
  const value = raw.trim()
  if (value.length === 0) {
    throw new LlmError(
      `${pkg}: the API key resolved from ${ref} is blank; set ${ref} to the raw key (the web Models page writes it) or export it in the launching environment`,
      'INVALID_CREDENTIAL',
    )
  }
  if (!isLegalApiKey(value)) {
    throw new LlmError(
      `${pkg}: the API key resolved from ${ref} contains characters no HTTP header can carry; set ${ref} to the raw key alone (the web Models page writes it)`,
      'INVALID_CREDENTIAL',
    )
  }
  return value
}

export function apply(ctx: Context, raw?: OpencodeGoConfig | LiveConfig): void {
  const config = raw && typeof raw.enabled === 'object' ? raw as LiveConfig : Config(raw)
  const entry = readConfig(config)
  validateGoConfig(entry)
  const current = (): OpencodeGoConfig => readConfig(config)

  const resolveApiKey = async (config: OpencodeGoConfig = current()): Promise<string | undefined> => {
    const ref = accountRefOf(config)
    if (!accountsOf(config).some(account => account.apiKeyEnv === ref)) {
      throw new LlmError('OpenCode Go has no selected account', 'MISSING_CREDENTIAL')
    }
    const credentials = ctx.get('credentials')
    const hit = credentials !== undefined
      ? (await credentials.resolve(credentialRef(ref)))?.value
      : launchEnvironmentOf(ctx).get(ref)?.value
    if (hit !== undefined && hit.length > 0) return assertUsableApiKey(hit, name, ref)
    throw new LlmError(
      `llm-opencode-go: no credential; the profile resolves ${ref}, which is not set — store ${ref} through the`
      + ' credentials service or export it',
      'MISSING_CREDENTIAL',
    )
  }
  registerGoRemotes(ctx)
  const goAccountHealth = new GoAccountHealth()
  const accountManager = new GoAccountManager(current, ctx.logger, goAccountHealth)
  const subagents = routeSubagentSteps(ctx)
  ctx.on('api-session/removed', sessionId => accountManager.removeSession(String(sessionId)))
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
  let providerDirectory: DirectoryRegistrationHandle | undefined
  try {
    providerDirectory = ctx.llm.registerConfigurableProviders([{
      provider: PROVIDER_ID,
      displayName: DISPLAY_NAME,
      settingsNs: PROFILE_ENTRY_ID,
      settingsPath: [],
      declared: false,
      defaultBaseURL: DEFAULT_BASE_URL,
    }])
  } catch (error) {
    ctx.logger.error(`llm-opencode-go: not declaring the Models provider entry (${String(error)})`)
  }
  ctx.effect(() => () => { providerDirectory?.(); providerDirectory = undefined })
  const logger = {
    fallback: ({ url, error }: { url: string; error: unknown; kept: number }): void => {
      ctx.logger.warn(`llm-opencode-go: could not refresh ${url}; using last-known model data (${String(error)})`)
    },
    omitted: (ids: readonly string[]): void => {
      ctx.logger.warn(`llm-opencode-go: gateway models with unusable declarations: ${ids.join(', ')}`)
    },
  }
  let registration: AdapterRegistrationHandle | undefined
  let freeRegistration: AdapterRegistrationHandle | undefined
  const warnedModelSettings = new Set<string>()
  const refreshPickers = (): void => {
    registration?.replace([PROVIDER_ID])
    freeRegistration?.replace([FREE_PROVIDER_ID])
  }
  let callSequence = 0
  const withheldFreeEndpoints = new Set<string>()
  const catalogs = new GoCatalogManager({
    transport, onFallback: logger.fallback, onOmitted: logger.omitted,
    onWarning: warning => { ctx.logger.warn(`llm-opencode-go: ${warning}`) },
    onRefresh: refreshPickers,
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
    onAccountSettled: (event: import('./host/llm/adapter.ts').GoAccountSettlement) => { accountManager.settle(event) },
    imageAccess: {
      resolveAttachments: () => ctx.get('attachments'),
      resolveImageAccess: (attachments: import('@deepseek-ai/dsh-attachment').AttachmentStore, ref: import('@deepseek-ai/dsh-attachment').ImageAttachmentRef) => resolveImageAttachmentAccess(
        attachments,
        hostPath => ctx.get('fs')?.processPathFromHostPath(hostPath),
        ref,
      ),
    },
    onFreeCredentialWithheld: (detail: { reason: 'unbound-free-endpoint'; freeBaseURL: string }) => {
      if (withheldFreeEndpoints.has(detail.freeBaseURL)) return
      if (withheldFreeEndpoints.size >= 8) withheldFreeEndpoints.clear()
      withheldFreeEndpoints.add(detail.freeBaseURL)
      ctx.logger.info(`llm-opencode-go: not reusing saved credentials for the Free endpoint ${detail.freeBaseURL}; using public access`)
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
  const freeAdapter = new OpencodeGoAdapter({ ...adapterOptions, onAccountSettled: undefined, source: 'free', catalog: config => catalogs.forConfig(config, 'free') })
  ctx.plugin(GoModelsService, {
    catalog: () => catalogs.forConfig(current()),
    freeCatalog: () => {
      const config = current()
      return config.freeEnabled ? catalogs.forConfig(config, 'free') : undefined
    },
    config: current,
    transport,
    onRefresh: refreshPickers,
  })
  ctx.plugin(GoAnalyticsService, accountServiceOptions)
  const priceOf = (modelId: string): SessionModelPrice | undefined => {
    const snapshot = catalogs.forConfig(current()).peek()
    const model = snapshot?.models.get(modelId)
    if (snapshot === undefined || model === undefined) return undefined
    const entry = catalogGoModel(snapshot, model)
    return entry.price === undefined ? undefined : {
      price: entry.price,
      ...(entry.pricingMultipliers === undefined ? {} : { multipliers: entry.pricingMultipliers }),
    }
  }
  ctx.plugin(GoSessionUsageService, {
    sessions: () => ctx.get('sessions'),
    priceOf,
  })
  const pickerVisibilityOf = (cfg: OpencodeGoConfig): string => JSON.stringify([
    cfg.modelVisibility ?? {}, cfg.modelLimits ?? {}, cfg.baseURL, cfg.freeBaseURL, cfg.proxyURL,
    cfg.showModelMultiplier !== false, resolveActiveGoPlan(cfg),
  ])
  let pickerVisibility = pickerVisibilityOf(entry)
  let retryPolicyKey = JSON.stringify(entry.retryPolicy ?? null)
  const syncAdapter = (source: 'go' | 'free', active: boolean): void => {
    const id = source === 'go' ? PROVIDER_ID : FREE_PROVIDER_ID
    const handle = source === 'go' ? registration : freeRegistration
    if (active && !handle) {
      try {
        const next = ctx.llm.registerAdapter([id], source === 'go' ? adapter : freeAdapter)
        if (source === 'go') registration = next
        else freeRegistration = next
        ctx.logger.info(`llm-opencode-go: route "${id}" registered as ${source === 'go' ? DISPLAY_NAME : FREE_DISPLAY_NAME}`)
      } catch (error) { ctx.logger.error(`llm-opencode-go: not registering the "${id}" route (${String(error)})`) }
    } else if (!active && handle) {
      handle()
      if (source === 'go') registration = undefined
      else {
        freeRegistration = undefined
        ctx.logger.info(`llm-opencode-go: route "${id}" withdrawn (Free channel disabled)`)
      }
    }
  }
  const applyRoute = (configured: boolean): void => {
    const cfg = current()
    syncAdapter('go', cfg.enabled && configured)
    syncAdapter('free', cfg.enabled && cfg.freeEnabled)
  }
  let routeCheck = 0
  let selectedRef = accountRefOf(entry)
  let credentialProvider = ctx.get('credentials')
  const routeRefs = new Set<string>()
  const invalidatedRefs = new Set<string>()
  const syncRoute = (): void => {
    const check = ++routeCheck
    const config = current()
    accountManager.capture()
    goAccountHealth.reconcile(config)
    const visibility = pickerVisibilityOf(config)
    const nextRetryPolicy = JSON.stringify(config.retryPolicy ?? null)
    const visibilityChanged = pickerVisibility !== visibility
    const retryPolicyChanged = retryPolicyKey !== nextRetryPolicy
    if (visibilityChanged) {
      pickerVisibility = visibility
      refreshPickers()
    } else if (retryPolicyChanged) {
      registration?.replace([PROVIDER_ID])
    }
    retryPolicyKey = nextRetryPolicy
    const credentials = ctx.get('credentials')
    const selected = accountRefOf(config)
    if (selected !== selectedRef) {
      selectedRef = selected
      adapter.forgetRejectedKey(selected, false)
      freeAdapter.forgetRejectedKey(selected)
    }
    const refs = accountsOf(config).map(account => account.apiKeyEnv)
    for (const ref of routeRefs) if (!refs.includes(ref)) routeRefs.delete(ref)
    for (const ref of invalidatedRefs) if (!refs.includes(ref)) invalidatedRefs.delete(ref)
    if (credentials !== credentialProvider) {
      credentialProvider = credentials
      for (const ref of refs) {
        goAccountHealth.forget(ref)
        invalidatedRefs.add(ref)
      }
      routeRefs.clear()
    }
    if (!config.enabled) syncAdapter('go', false)
    syncAdapter('free', config.enabled && config.freeEnabled)
    const needsCheck = (ref: string): boolean => invalidatedRefs.has(ref)
      || !routeRefs.has(ref) || goAccountHealth.credentialState(ref) === 'unknown'
    if (credentials === undefined) {
      let configured = false
      for (const ref of refs) {
        if (!needsCheck(ref)) { configured ||= goAccountHealth.credentialState(ref) === 'configured'; continue }
        const version = goAccountHealth.version(ref)
        const value = launchEnvironmentOf(ctx).get(ref)?.value
        try {
          if (!value) { goAccountHealth.publish(ref, version, 'unavailable'); routeRefs.add(ref); invalidatedRefs.delete(ref); continue }
          const key = assertUsableApiKey(value, name, ref)
          goAccountHealth.publish(ref, version, { key })
          configured = true
        } catch { goAccountHealth.publish(ref, version, 'unavailable') }
        routeRefs.add(ref)
        invalidatedRefs.delete(ref)
      }
      applyRoute(config.enabled && configured)
      return
    }
    const checkCredential = async (ref: string): Promise<{ key: string } | 'unavailable'> => {
      const info = await credentials.describe(credentialRef(ref))
      if (!info.configured) return 'unavailable'
      try {
        const key = await resolveApiKey({ ...config, apiKeyEnv: ref })
        return key === undefined ? 'unavailable' : { key }
      }
      catch (error) {
        if (error instanceof LlmError && ['MISSING_CREDENTIAL', 'INVALID_CREDENTIAL'].includes(error.code)) return 'unavailable'
        throw error
      }
    }
    let remaining = 0, usable = false, failed = false
    for (const ref of refs) {
      if (!needsCheck(ref)) { usable ||= goAccountHealth.credentialState(ref) === 'configured'; continue }
      remaining++
      const version = goAccountHealth.version(ref)
      void checkCredential(ref).then(result => {
        const current = goAccountHealth.isCurrent(ref, version)
        if (current) {
          goAccountHealth.publish(ref, version, result)
          routeRefs.add(ref)
          invalidatedRefs.delete(ref)
        }
        const state = goAccountHealth.credentialState(ref)
        if (state === 'configured') usable = true
        else if (!current && state === 'unknown') failed = true
        if (check !== routeCheck) return
        if (config.enabled && usable) applyRoute(true)
      }).catch(() => {
        failed = true
        if (goAccountHealth.credentialState(ref) === 'configured') usable = true
        ctx.logger.error('llm-opencode-go: credential check failed; keeping the previous route state')
      }).finally(() => {
        remaining--
        if (remaining === 0 && check === routeCheck && !usable && !failed) applyRoute(false)
      })
    }
    if (remaining === 0) {
      if (config.enabled && usable) applyRoute(true)
      else if (!usable) applyRoute(false)
    }
  }
  syncRoute()
  let undiscover: () => void = () => {}
  try {
    undiscover = ctx.llm.registerModelDiscovery(name, async (request: LlmModelDiscoveryRequest, signal?: AbortSignal) => {
      if (request.provider !== PROVIDER_ID && request.provider !== FREE_PROVIDER_ID
        && !isOfficialEndpoint(request.baseURL)) {
        throw new LlmError(
          'llm-opencode-go discovers only OpenCode Go and Free endpoints; enter this provider\'s models by hand',
          'DISCOVERY_UNSUPPORTED',
        )
      }
      const source = request.provider === FREE_PROVIDER_ID || request.provider !== PROVIDER_ID
        && request.baseURL !== undefined && !new URL(request.baseURL).pathname.includes('/go/') ? 'free' : 'go'
      const config = current()
      if (source === 'free' && !config.freeEnabled) {
        throw new LlmError(
          'llm-opencode-go: the Free channel is disabled; enable it in Settings → Advanced settings',
          'DISCOVERY_UNSUPPORTED',
        )
      }
      return discoverCatalogModels(catalogs.forConfig(config, source), signal)
    })
  } catch (error: unknown) {
    ctx.logger.error(`llm-opencode-go: not registering model discovery for "${name}" (${String(error)})`)
  }
  ctx.effect(() => () => {
    routeCheck++
    registration?.()
    registration = undefined
    freeRegistration?.()
    freeRegistration = undefined
    undiscover()
    return Promise.all([adapter.dispose(), freeAdapter.dispose()]).then(() => {})
  })
  installHostSettings(ctx)
  ctx.on('loader/volatile-update', syncRoute)
  ctx.inject(['credentials'], (credentialsCtx) => {
    credentialsCtx.on('credentials/reference-updated', (ref) => {
      freeAdapter.forgetRejectedKey(ref)
      if (accountsOf(current()).some(account => account.apiKeyEnv === ref)) {
        goAccountHealth.invalidate(ref)
        invalidatedRefs.add(ref)
        accountManager.credentialChanged()
        syncRoute()
      }
    })
    syncRoute()
  })
}

export function registerGoRemotes(ctx: Context): void {
  ctx.inject(['typert'], scope => {
    scope.effect(() => scope.typert.register({ package: goRemote.package, face: 'host', schemas: [],
      model: { services: [], events: [], objects: [] }, invocations: goRemote.descriptors }))
  })
}

function isOfficialEndpoint(raw: string | undefined): boolean {
  try { return raw !== undefined && new URL(raw).hostname === 'opencode.ai' } catch { return false }
}
