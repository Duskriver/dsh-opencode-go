import type { Context } from '@deepseek-ai/cordis'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { launchEnvironmentOf } from '@deepseek-ai/dsh-launch-environment'
import {
  LlmError, assertUsableApiKey, type AdapterRegistrationHandle, type DirectoryRegistrationHandle,
  type LlmModelDiscoveryRequest,
} from '@deepseek-ai/dsh-llm'
import { accountRefOf, accountsOf, PROFILE_ENTRY_ID, type OpencodeGoConfig } from '../shared/contracts.ts'
import { resolveActiveGoPlan } from '../shared/model-badge.ts'
import type { GoAccountHealth } from './accounts/health.ts'
import type { GoAccountManager } from './accounts/index.ts'
import type { OpencodeGoAdapter } from './llm/adapter.ts'
import { DEFAULT_BASE_URL, DISPLAY_NAME, PROVIDER_ID, discoverCatalogModels, type GoCatalogManager } from './llm/catalog.ts'

export const PLUGIN_NAME = 'llm-opencode-go'

interface RouteOptions {
  current: () => OpencodeGoConfig
  adapter: OpencodeGoAdapter
  accountManager: GoAccountManager
  health: GoAccountHealth
  catalogs: GoCatalogManager
}

export async function resolveGoApiKey(ctx: Context, config: OpencodeGoConfig): Promise<string> {
  const ref = accountRefOf(config)
  if (!accountsOf(config).some(account => account.apiKeyEnv === ref)) {
    throw new LlmError('OpenCode Go has no selected account', 'MISSING_CREDENTIAL')
  }
  const credentials = ctx.get('credentials')
  const hit = credentials !== undefined
    ? (await credentials.resolve(credentialRef(ref)))?.value
    : launchEnvironmentOf(ctx).get(ref)?.value
  if (hit !== undefined && hit.length > 0) return assertUsableApiKey(hit, PLUGIN_NAME, ref)
  throw new LlmError(
    `llm-opencode-go: no credential; the profile resolves ${ref}, which is not set — store ${ref} through the`
    + ' credentials service or export it',
    'MISSING_CREDENTIAL',
  )
}

function isOfficialEndpoint(raw: string | undefined): boolean {
  try { return raw !== undefined && new URL(raw).hostname === 'opencode.ai' && new URL(raw).pathname.includes('/go/') } catch { return false }
}

function installModelDirectory(ctx: Context, { current, catalogs }: RouteOptions): void {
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
  let undiscover: (() => void) | undefined
  try {
    undiscover = ctx.llm.registerModelDiscovery(PROFILE_ENTRY_ID, async (request: LlmModelDiscoveryRequest, signal?: AbortSignal) => {
      if (request.provider !== PROVIDER_ID
        && !isOfficialEndpoint(request.baseURL)) {
        throw new LlmError(
          'llm-opencode-go discovers only OpenCode Go endpoints; enter this provider\'s models by hand',
          'DISCOVERY_UNSUPPORTED',
        )
      }
      return discoverCatalogModels(catalogs.forConfig(current()), signal)
    })
  } catch (error: unknown) {
    ctx.logger.error(`llm-opencode-go: not registering model discovery for "${PROFILE_ENTRY_ID}" (${String(error)})`)
  }
  ctx.effect(() => () => { undiscover?.(); providerDirectory?.() })
}

function pickerVisibilityOf(cfg: OpencodeGoConfig): string {
  return JSON.stringify([
    cfg.modelVisibility ?? {}, cfg.modelLimits ?? {}, cfg.baseURL, cfg.transport, cfg.proxyURL,
    cfg.showModelMultiplier !== false, resolveActiveGoPlan(cfg),
  ])
}

export function installRouteSync(ctx: Context, options: RouteOptions): () => void {
  const { current, adapter, accountManager, health } = options
  const entry = current()
  installModelDirectory(ctx, options)
  let registration: AdapterRegistrationHandle | undefined
  const refreshPickers = (): void => {
    registration?.replace([PROVIDER_ID])
  }
  let pickerVisibility = pickerVisibilityOf(entry)
  let retryPolicyKey = JSON.stringify(entry.retryPolicy ?? null)
  const syncAdapter = (active: boolean): void => {
    if (active && !registration) {
      try {
        registration = ctx.llm.registerAdapter([PROVIDER_ID], adapter)
        ctx.logger.info('llm-opencode-go: route registered')
      } catch (error) { ctx.logger.error('llm-opencode-go: registration failed (' + String(error) + ')') }
    } else if (!active && registration) {
      registration()
      registration = undefined
      adapter.clearConnections()
    }
  }
  const applyRoute = (configured: boolean): void => {
    const cfg = current()
    syncAdapter(cfg.enabled && configured)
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
    health.reconcile(config)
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
    adapter.syncConnections(config)
    const selected = accountRefOf(config)
    if (selected !== selectedRef) {
      selectedRef = selected
      adapter.forgetRejectedKey(selected, false)
    }
    const refs = accountsOf(config).map(account => account.apiKeyEnv)
    for (const ref of routeRefs) if (!refs.includes(ref)) routeRefs.delete(ref)
    for (const ref of invalidatedRefs) if (!refs.includes(ref)) invalidatedRefs.delete(ref)
    if (credentials !== credentialProvider) {
      credentialProvider = credentials
      adapter.clearConnections()
      for (const ref of refs) {
        health.forget(ref)
        invalidatedRefs.add(ref)
      }
      routeRefs.clear()
    }
    if (!config.enabled) syncAdapter(false)
    const needsCheck = (ref: string): boolean => invalidatedRefs.has(ref)
      || !routeRefs.has(ref) || health.credentialState(ref) === 'unknown'
    if (credentials === undefined) {
      let configured = false
      for (const ref of refs) {
        if (!needsCheck(ref)) { configured ||= health.credentialState(ref) === 'configured'; continue }
        const version = health.version(ref)
        const value = launchEnvironmentOf(ctx).get(ref)?.value
        try {
          if (!value) { health.publish(ref, version, 'unavailable'); routeRefs.add(ref); invalidatedRefs.delete(ref); continue }
          const key = assertUsableApiKey(value, PLUGIN_NAME, ref)
          health.publish(ref, version, { key })
          configured = true
        } catch { health.publish(ref, version, 'unavailable') }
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
        return { key: await resolveGoApiKey(ctx, { ...config, apiKeyEnv: ref }) }
      }
      catch (error) {
        if (error instanceof LlmError && ['MISSING_CREDENTIAL', 'INVALID_CREDENTIAL'].includes(error.code)) return 'unavailable'
        throw error
      }
    }
    let remaining = 0, usable = false, failed = false
    for (const ref of refs) {
      if (!needsCheck(ref)) { usable ||= health.credentialState(ref) === 'configured'; continue }
      remaining++
      const version = health.version(ref)
      void checkCredential(ref).then(result => {
        // Configuration refreshes can start two probes at the same credential version.
        // Only the latest round may publish health, including after plugin disposal.
        if (check !== routeCheck) return
        const sameVersion = health.isCurrent(ref, version)
        if (sameVersion) {
          health.publish(ref, version, result)
          routeRefs.add(ref)
          invalidatedRefs.delete(ref)
        }
        const state = health.credentialState(ref)
        if (state === 'configured') usable = true
        else if (!sameVersion && state === 'unknown') failed = true
        if (config.enabled && usable) applyRoute(true)
      }).catch(() => {
        if (check !== routeCheck) return
        failed = true
        if (health.credentialState(ref) === 'configured') usable = true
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
      if (accountsOf(current()).some(account => account.apiKeyEnv === ref)) {
        adapter.closeAccount(ref)
        health.invalidate(ref)
        invalidatedRefs.add(ref)
        accountManager.credentialChanged()
        syncRoute()
      }
    })
  })
  return refreshPickers
}
