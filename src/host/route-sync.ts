import type { Context } from '@deepseek-ai/cordis'
import { credentialRef, normalizeApiKey, resolveCredentialRef, type CredentialProvider } from '@deepseek-ai/dsh-credentials'
import { launchEnvironmentOf } from '@deepseek-ai/dsh-launch-environment'
import {
  LlmError, type AdapterRegistrationHandle,
  type LlmModelDiscoveryRequest,
} from '@deepseek-ai/dsh-llm'
import { gatewayKind, accountModeOf, accountRefOf, accountsOf, enabledAccounts, PROFILE_ENTRY_ID, type OpencodeGoConfig } from '../shared/contracts.ts'
import type { GoAccountManager } from './accounts/index.ts'
import type { OpencodeGoAdapter } from './llm/adapter.ts'
import { PROVIDER_ID, discoverCatalogModels, type GoCatalogManager } from './llm/catalog.ts'

declare module '@deepseek-ai/cordis' {
  interface Events {
    'opencode-go/account-health-updated'(): void
  }
}

export const PLUGIN_NAME = 'llm-opencode-go'

interface RouteOptions {
  current: () => OpencodeGoConfig
  adapter: OpencodeGoAdapter
  accountManager: GoAccountManager
  catalogs: GoCatalogManager
}

export async function resolveGoApiKey(ctx: Context, config: OpencodeGoConfig): Promise<string> {
  const ref = accountRefOf(config)
  if (!accountsOf(config).some(account => account.apiKeyEnv === ref)) {
    throw new LlmError('OpenCode Go has no selected account', 'MISSING_CREDENTIAL')
  }
  return requireApiKey(ref, await resolveCredentialRef(ctx, credentialRef(ref)))
}

function requireApiKey(ref: string, hit: string | undefined): string {
  if (hit) {
    const key = normalizeApiKey(hit)
    if (key.ok) return key.value
    const problem = key.reason === 'empty' ? 'is blank' : 'contains invalid characters'
    throw new LlmError(
      `${PLUGIN_NAME}: the API key resolved from ${ref} ${problem}. Set ${ref} to the raw key alone.`,
      'INVALID_CREDENTIAL',
    )
  }
  throw new LlmError(
    `llm-opencode-go: no credential; the profile resolves ${ref}, which is not set — store ${ref} through the`
    + ' credentials service or export it',
    'MISSING_CREDENTIAL',
  )
}

type ProbeResult = { key: string } | 'unavailable'

function probeEnvironment(ctx: Context, ref: string): ProbeResult {
  const value = launchEnvironmentOf(ctx).get(ref)?.value
  try { return { key: requireApiKey(ref, value) } }
  catch { return 'unavailable' }
}

async function probeCredential(provider: CredentialProvider, ref: string): Promise<ProbeResult> {
  const id = credentialRef(ref)
  if (!(await provider.describe(id)).configured) return 'unavailable'
  try {
    const hit = await provider.resolve(id)
    return { key: requireApiKey(ref, hit?.value) }
  } catch (error) {
    if (error instanceof LlmError && ['MISSING_CREDENTIAL', 'INVALID_CREDENTIAL'].includes(error.code)) return 'unavailable'
    throw error
  }
}

function isOfficialEndpoint(raw: string | undefined): boolean {
  if (!raw) return false
  if (gatewayKind(raw) === 'console') return true
  try {
    const url = new URL(raw)
    return url.hostname === 'opencode.ai' && url.pathname.includes('/go/')
  } catch { return false }
}

function installModelDiscovery(ctx: Context, { current, catalogs }: RouteOptions): void {
  let undiscover: (() => void) | undefined
  try {
    undiscover = ctx.llm.registerModelDiscovery(PROFILE_ENTRY_ID, async (request: LlmModelDiscoveryRequest, signal?: AbortSignal) => {
      if (request.provider !== PROVIDER_ID && !isOfficialEndpoint(request.baseURL)) {
        throw new LlmError(
          'llm-opencode-go discovers only OpenCode endpoints; enter this provider\'s models by hand',
          'DISCOVERY_UNSUPPORTED',
        )
      }
      return discoverCatalogModels(catalogs.forConfig(current()), signal)
    })
  } catch (error: unknown) {
    ctx.logger.error(`llm-opencode-go: not registering model discovery for "${PROFILE_ENTRY_ID}" (${String(error)})`)
  }
  ctx.effect(() => () => { undiscover?.() })
}

function pickerSettingsKey(cfg: OpencodeGoConfig): string {
  return JSON.stringify([
    cfg.modelVisibility ?? {}, cfg.modelDefaultEffort ?? {}, cfg.modelContextWindows ?? {},
    cfg.autoEnableNewModels !== false, cfg.knownModelIds ?? [], cfg.deferredModelIds ?? [],
    cfg.baseURL, cfg.proxyURL, cfg.showModelMultiplier !== false,
  ])
}

export function installRouteSync(ctx: Context, options: RouteOptions): () => void {
  const { current, adapter, accountManager } = options
  const { health } = accountManager
  const entry = current()
  installModelDiscovery(ctx, options)
  let registration: AdapterRegistrationHandle | undefined
  const refreshPickers = (): void => {
    if (registration) ctx.emit('llm/models-updated', PROVIDER_ID)
  }
  let settingsKey = pickerSettingsKey(entry)
  const policyIdentity = (cfg: OpencodeGoConfig) => JSON.stringify([accountModeOf(cfg), cfg.retryPolicy])
  let policyKey = policyIdentity(entry)
  let routeCheck = 0
  let endpoint = entry.baseURL
  let credentialProvider = ctx.get('credentials')
  const checkedRefs = new Set<string>()

  const syncAdapter = (active: boolean): void => {
    if (active && !registration) {
      try {
        registration = ctx.llm.registerAdapter([PROVIDER_ID], adapter)
        ctx.logger.info('llm-opencode-go: route registered')
      } catch (error) { ctx.logger.error('llm-opencode-go: registration failed (' + String(error) + ')') }
    } else if (!active && registration) {
      registration()
      registration = undefined
      // syncConnections retires paused WebSockets after their last frame.
      const config = current()
      if (!config.enabled || config.accounts.length === enabledAccounts(config).length) adapter.clearConnections()
    }
  }

  const routability = (cfg: OpencodeGoConfig): string =>
    JSON.stringify(enabledAccounts(cfg).map(account => health.canRoute(cfg, account.apiKeyEnv)))

  const syncRoute = (): void => {
    const check = ++routeCheck
    const config = current()
    health.reconcile(config)
    accountManager.capture()
    if (endpoint !== config.baseURL) {
      endpoint = config.baseURL
      for (const row of config.accounts) health.load.invalidate(row.apiKeyEnv)
    }
    // DSH captures the retry policy at registration. Picker data is read live.
    const nextPolicy = policyIdentity(config)
    if (policyKey !== nextPolicy) {
      registration?.replace([PROVIDER_ID])
      policyKey = nextPolicy
    }
    const nextKey = pickerSettingsKey(config)
    if (settingsKey !== nextKey) {
      settingsKey = nextKey
      refreshPickers()
    }
    const credentials = ctx.get('credentials')
    adapter.syncConnections(config)
    const refs = enabledAccounts(config).map(account => account.apiKeyEnv)
    if (credentials !== credentialProvider) {
      credentialProvider = credentials
      adapter.clearConnections()
      for (const row of config.accounts) health.forget(row.apiKeyEnv)
      checkedRefs.clear()
      accountManager.credentialChanged()
    }
    if (!config.enabled) syncAdapter(false)
    for (const ref of checkedRefs) if (!refs.includes(ref)) checkedRefs.delete(ref)
    const pending = refs.filter(ref => !checkedRefs.has(ref) || health.credentialState(ref) === 'unknown')
    if (!credentials) {
      const before = routability(config)
      for (const ref of pending) {
        health.publish(ref, health.version(ref), probeEnvironment(ctx, ref))
        checkedRefs.add(ref)
      }
      if (pending.length && routability(config) !== before) accountManager.credentialChanged()
      syncAdapter(config.enabled && refs.some(ref => health.credentialState(ref) === 'configured'))
      if (pending.length) ctx.emit('opencode-go/account-health-updated')
      return
    }

    // One verified key is enough to recover. Wait for all probes to confirm
    // absence before removing a route, and retain it on transient errors.
    let remaining = pending.length
    let failed = false
    let usable = refs.some(ref => !pending.includes(ref) && health.credentialState(ref) === 'configured')
    if (usable || remaining === 0) syncAdapter(config.enabled && usable)
    for (const ref of pending) {
      const version = health.version(ref)
      void probeCredential(credentials, ref).then(result => {
        // Configuration refreshes can start two probes at the same credential version.
        // Only the latest round may publish health, including after plugin disposal.
        if (check !== routeCheck) return
        const sameVersion = health.isCurrent(ref, version)
        if (sameVersion) {
          const live = current()
          const before = routability(live)
          health.publish(ref, version, result)
          checkedRefs.add(ref)
          if (routability(live) !== before) accountManager.credentialChanged()
          ctx.emit('opencode-go/account-health-updated')
        }
        const state = health.credentialState(ref)
        if (state === 'configured') usable = true
        else if (!sameVersion && state === 'unknown') failed = true
        if (config.enabled && usable) syncAdapter(current().enabled)
      }).catch(() => {
        if (check !== routeCheck) return
        failed = true
        if (health.credentialState(ref) === 'configured') usable = true
        ctx.logger.error('llm-opencode-go: credential check failed; keeping the previous route state')
      }).finally(() => {
        remaining--
        if (remaining === 0 && check === routeCheck && !usable && !failed) syncAdapter(false)
      })
    }
  }

  syncRoute()
  ctx.effect(() => () => {
    routeCheck++
    registration?.()
    registration = undefined
    return adapter.dispose()
  })
  ctx.on('loader/volatile-update', syncRoute)
  ctx.on('internal/service', name => {
    if (name === 'credentials' && ctx.get('credentials') !== credentialProvider) syncRoute()
  })
  ctx.inject(['credentials'], (credentialsCtx) => {
    credentialsCtx.on('credentials/reference-updated', (ref) => {
      const config = current()
      if (accountsOf(config).some(account => account.apiKeyEnv === ref)) {
        adapter.closeAccount(ref)
        const enabled = enabledAccounts(config).some(account => account.apiKeyEnv === ref)
        if (enabled) health.invalidate(ref)
        else health.forget(ref)
        checkedRefs.delete(ref)
        accountManager.credentialChanged()
        syncRoute()
        if (!enabled) ctx.emit('opencode-go/account-health-updated')
      }
    })
  })
  return refreshPickers
}
