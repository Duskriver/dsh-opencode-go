/** Browser registration for settings, the sidebar page, conversation usage and quota. */
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { Context as ClientContext, Context } from '@deepseek-ai/cordis'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import { createElement, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  DEFAULT_SHOW_MODEL_MULTIPLIER,
  PROFILE_ENTRY_ID,
  type ConnectionProbeInput,
  type ConnectionProbeResult,
  type GoModelCatalog,
  type GoUsage,
  type GoSessionAccount,
  type AnalyticsQuery,
  type AnalyticsReport,
  type AnalyticsExport,
  goRemote,
  accountsOf,
} from '../contracts.ts'
import type { SessionId } from '@deepseek-ai/dsh-api-remotes/client'
import { OpencodeGoSection, type OpencodeGoSectionInjected } from './Section.tsx'
import { GoRowIcon } from './GoMark.tsx'
import { GoPage } from './pages/Page.tsx'
import { setPageTab } from './pages/nav.ts'
import type { PageInjected, PageReaders, PageTab } from './pages/types.ts'
import { PAGE_PANEL_ID, PAGE_SIDEBAR_ORDER, SETTINGS_SECTION_ID, SHELL_OVERLAY_SLOT, type GoLayoutService } from './host-slots.ts'
import { isDshGoIslandContext, watchDshGoIsland } from './dsh-go-context.ts'
import { installSettingsNavIcon } from './settings-nav-icon.tsx'
import { openOpencodeGoSettings } from './settings-navigation.ts'
import { installSettingsModelsEntry } from './settings-models-entry.tsx'
import { ModelLabel } from './ModelLabel.tsx'
import { createSharedModelCatalog, type SharedModelCatalog } from './model-catalog-store.ts'
import { createSharedUsageStore, type SharedUsageStore } from './usage-store.ts'
import { createSidebarQuotaPlacement } from './sidebar-quota-placement.ts'
import {
  OpencodeGoSectionController,
  type OpencodeGoSettings,
  type ExecuteAccountCommand,
} from './controller.ts'
import { en, zh, type OpencodeGoKey } from './presentation.ts'
import { UsagePill, type UsagePillProps } from './UsagePill.tsx'
import { SidebarQuota, SidebarQuotaOverlay, type SidebarQuotaProps } from './SidebarQuota.tsx'
import type { SidebarCredentialReader } from './usage-shared.tsx'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface SlotMap {
    'sidebar.footer.action': { kind: 'list'; scope: 'root'; owner: { wide: boolean } }
  }

  interface LocaleNamespaceMap {
    /** The OpenCode Go settings page and console page copy. */
    'settings.opencode-go': keyof typeof en
  }
}

/** Dictionary namespace owned by this plugin. */
const NS = 'settings.opencode-go'

export type { OpencodeGoSectionProps } from './Section.tsx'

export type { OpencodeGoSectionState, OpencodeGoSettings } from './controller.ts'

export { OPENCODE_GO_NS } from './controller.ts'

export type { OpencodeGoKey } from './presentation.ts'

export { PAGE_PANEL_ID, PAGE_SIDEBAR_ORDER } from './host-slots.ts'

export type { PageTab } from './pages/types.ts'

/** Re-exported so the host page id and the navigation helper stay discoverable. */
export { setPageTab } from './pages/nav.ts'

/**
 * Required top-level services (cordis fiber inject): the slot ledger, the locale
 * registry, the remote transport and the credential describe namespace. The
 * settings/model/analytics namespaces, \`layout\` and \`configForms\` are mounted
 * later with their own \`ctx.inject\` waits, and every target slot is reached
 * through \`slots.inject()\`, whose declaration order relative to this one is not
 * constrained.
 */
export const inject = ['slots', 'locale', 'remote', 'remote.credentials']

/**
 * Register the settings section and the console page once their slots are on
 * the ledger, and keep the credential badge fresh on Host-reported key changes
 * written from any surface.
 * @param ctx - client root context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'llm-opencode-go: copy dictionaries')
  const modelsReady = ctx.remote.$mount(goRemote)
  ctx.effect(async () => await modelsReady)
  ctx.inject(['configForms', 'remote.opencodeGoModels'], child => {
    mountSettings(child, child.configForms.get<OpencodeGoSettings>(PROFILE_ENTRY_ID), modelsReady)
  })
}

function mountSettings(ctx: ClientContext, scope: ConfigForm<OpencodeGoSettings>, modelsReady: Promise<unknown>): void {
  let readSubagentPool: ClientContext['remote']['opencodeGoAccounts']['readSubagentPool'] | undefined
  let onPoolReaderReady: (() => void) | undefined
  const executeAccountCommand = accountCommands(ctx, read => {
    readSubagentPool = read
    if (read) onPoolReaderReady?.()
  })
  const endpointKey = (): string => {
    const value = scope.getSnapshot().value
    return JSON.stringify([value?.baseURL ?? '', value?.freeBaseURL ?? '', value?.proxyURL ?? ''])
  }
  // One reader set feeds every surface: the composer pill, the sidebar quota
  // card and the console page must agree on definitions and error shapes.
  const { readers, usageStore } = createPageReaders(ctx, endpointKey)
  // The layout service arrives with the shell plugin; the page's navigation is
  // a no-op until it does (and on hosts that never compose a sidebar).
  let layout: GoLayoutService | undefined
  ctx.inject(['layout'], child => { layout = (child as unknown as { layout: GoLayoutService }).layout })
  ctx.effect(() => () => { layout = undefined }, 'llm-opencode-go: layout release')
  const openPage = (tab: PageTab = 'overview', accountRef?: string): boolean => {
    if (layout === undefined) return false
    try {
      layout.selectPanel(PAGE_PANEL_ID)
    } catch {
      // The host rejects ids that are not registered yet (for example while the
      // page's slot is still declaring). Let the entry point open its dialog.
      return false
    }
    setPageTab(tab, accountRef)
    return true
  }
  let readAccount: ((ref: string) => Promise<GoUsage>) | undefined
  ctx.inject(['remote.opencodeGoUsage'], ready => {
    readAccount = async ref => {
      const shared = usageStore()
      if (shared) return shared.readAccount(ref, true)
      const result = await (ready as ClientContext).remote.opencodeGoUsage.readAccount(ref)
      if (!result.ok) throw result.error
      return result.value
    }
  })
  const readModelsCatalog = async (): Promise<GoModelCatalog> => {
    await modelsReady
    const result = await ctx.remote.opencodeGoModels.read()
    if (!result.ok) throw result.error
    sharedCatalog.publish(result.value, endpointKey())
    return result.value
  }
  const probeConnection = async (input: ConnectionProbeInput): Promise<ConnectionProbeResult> => {
    await modelsReady
    const probe = (ctx.remote.opencodeGoModels as {
      probe?: (arg: ConnectionProbeInput) => Promise<import('@deepseek-ai/dsh-typert-protocol').RemoteResult<ConnectionProbeResult>>
    }).probe
    if (typeof probe !== 'function') throw new Error('Connection probe is unavailable in this session')
    const result = await probe(input)
    if (!result.ok) throw result.error
    return result.value
  }
  const sharedCatalog = createSharedModelCatalog(readModelsCatalog)
  const controller = new OpencodeGoSectionController(scope, ctx, async () => {
    await modelsReady
    const result = await ctx.remote.opencodeGoModels.read()
    if (result.ok) sharedCatalog.publish(result.value, endpointKey())
    return result
  }, async ref => {
    await modelsReady
    // A session without the usage namespace cannot read a quota; say so instead
    // of reaching for a context that never injected it.
    if (readAccount === undefined) throw new Error('OpenCode Go account usage is unavailable in this session')
    return readAccount(ref)
  }, executeAccountCommand, async () => {
    await modelsReady
    return readSubagentPool?.()
  })
  onPoolReaderReady = () => { controller.notifySubagentPoolAvailable() }
  if (readSubagentPool) controller.notifySubagentPoolAvailable()
  ctx.effect(() => () => controller.dispose())
  const t = ctx.locale.bind(NS) as OpencodeGoSectionInjected['t']
  const localeOf = (): string => ctx.locale.getLocale().active
  // The settings dialog's nav row: the host icon seat when this host has one
  // (DSH 0.2.2+), the DOM stand-in for older shells. Both read the same label.
  installSettingsNavIcon(ctx, () => t('nav'))
  registerModelLabel(ctx, scope, sharedCatalog, localeOf, t)
  // The page's own slot face always offers navigation: it only mounts while the
  // host already shows the page.
  const pageInjected = (): PageInjected => ({ ...controller.inject(), t, getLocale: localeOf, readers, openPage, probeConnection })
  // The settings dialog keeps its full section; the extra openPage seat lets it
  // hand the user to the console page without coupling Section to the layout.
  // It is only offered while the opt-in sidebar entry is registered, so the
  // button and every other shortcut disappear together with the entry.
  let pageRegistered: () => boolean = () => false
  const injected = (): OpencodeGoSectionInjected => ({
    ...controller.inject(), t, getLocale: localeOf, probeConnection,
    ...(pageRegistered() ? { openPage } : {}),
  })
  pageRegistered = registerSidebarPage(ctx, pageInjected, () => layout, scope)
  const placement = createSidebarQuotaPlacement()
  const describeCredentials: SidebarCredentialReader = async refs => {
    const result = await ctx.remote.credentials.describe([...refs])
    if (!result.ok) throw result.error
    return result.value
  }
  const openAccountSettings = (): Promise<boolean> => openOpencodeGoSettings({ label: t('nav') })
  registerUsagePill(ctx, scope, undefined, readers, openPage, pageRegistered, readModelsCatalog, sharedCatalog,
    describeCredentials, openAccountSettings, placement)

  ctx.effect(() => {
    const refresh = (ref: string): void => {
      usageStore()?.invalidate(ref)
      controller.refreshCredential(ref)
    }
    const dispose = ctx.remote.$on('credentials/reference-updated', refresh)
    /* v8 ignore next -- fiber teardown never runs in unit tests */
    return () => { dispose() }
  }, 'llm-opencode-go: pushed credential invalidations')

  // The DSH Go native app has its own console (accounts, keys, models). Hide
  // the Web settings section inside its islands so the native settings page is
  // the only settings surface; full Web mode (no island marker) keeps it.
  if (!isDshGoIslandContext()) {
    // Settings → Models lists configurable providers (DSH 0.2.2+) and renders
    // our card inside the plugin's row; the card opens this plugin's own
    // settings page, where accounts, keys and model switches actually live.
    // Both disposers are withdrawn together. The island can arrive after the
    // section is registered; leaving the Models card up would hide the host
    // Edit button and point at a navigation row that no longer exists.
    let disposeModelsEntry: (() => void) | undefined
    disposeModelsEntry = installSettingsModelsEntry(
      ctx,
      () => ({
        open: t('modelsEntryOpen'),
        hint: t('modelsEntryHint'),
        unavailable: t('modelsEntryUnavailable'),
      }),
      () => t('nav'),
    )
    let disposeSection: (() => void) | undefined
    disposeSection = ctx.slots.inject('settings.section', () => ctx.slots.register({
      name: 'settings.section',
      id: SETTINGS_SECTION_ID,
      order: 20,
      label: () => t('nav'),
      inject: injected,
    }, OpencodeGoSection))
    const stopIslandWatch = watchDshGoIsland(() => {
      const dispose = disposeSection
      disposeSection = undefined
      dispose?.()
      const disposeEntry = disposeModelsEntry
      disposeModelsEntry = undefined
      disposeEntry?.()
    })
    ctx.effect(() => () => stopIslandWatch())
  }
}

/**
 * Bind the usage/analytics readers once for every surface. A missing namespace
 * leaves the matching reader undefined, so the page and the pill degrade to
 * their own unavailable notices instead of failing registration.
 * @param ctx - client root context.
 * @returns the mutable reader set (filled when the namespaces mount).
 */
function createPageReaders(
  ctx: ClientContext,
  endpointKey?: () => string,
): { readers: PageReaders; usageStore: () => SharedUsageStore | undefined } {
  const analyticsReady = createSnapshotStore(false)
  const readers: PageReaders = { analyticsReady }
  let sharedUsage: SharedUsageStore | undefined
  ctx.inject(['remote.opencodeGoUsage'], usageScope => {
    const remote = (usageScope as ClientContext).remote
    const store = createSharedUsageStore({
      readActive: async () => {
        const result = await remote.opencodeGoUsage.read()
        if (!result.ok) throw result.error
        return result.value
      },
      readAccount: async (ref: string) => {
        const result = await remote.opencodeGoUsage.readAccount(ref)
        if (!result.ok) throw result.error
        return result.value
      },
      ...(endpointKey ? { endpointKey } : {}),
    })
    sharedUsage = store
    readers.readUsage = (force?: boolean) => store.readActive(force)
    readers.readAccountUsage = (ref: string, force?: boolean) => store.readAccount(ref, force)
    usageScope.inject(['remote.opencodeGoAnalytics'], analyticsScope => {
      readers.readAnalytics = async (query: AnalyticsQuery, signal?: AbortSignal) => {
        const result = await (analyticsScope as ClientContext).remote.opencodeGoAnalytics.read(query, signal)
        if (!result.ok) throw result.error
        return result.value
      }
      readers.exportAnalytics = async (query: AnalyticsQuery, signal?: AbortSignal) => {
        const result = await (analyticsScope as ClientContext).remote.opencodeGoAnalytics.exportCsv(query, signal)
        if (!result.ok) throw result.error
        return result.value
      }
      analyticsReady.set(true)
      analyticsScope.effect(() => () => {
        readers.readAnalytics = undefined
        readers.exportAnalytics = undefined
        analyticsReady.set(false)
      })
    })
  })
  return { readers, usageStore: () => sharedUsage }
}

/**
 * Keep the sidebar row and its main panel registered as one pair, and only
 * while the opt-in `sidebarEntry` setting asks for them and the host declares
 * the list slot. The host owns the click, the label, the active state and the
 * column geometry; this function publishes the two halves under one id and
 * removes them together.
 * @param ctx - client root context.
 * @param pageInjected - injected face for the page slot (rebuilt per entry render).
 * @param readLayout - current layout service, or undefined before it mounts.
 * @param readSettings - the profile form that owns the opt-in setting.
 * @returns whether the pair is registered right now (read at click time).
 */
function registerSidebarPage(
  ctx: ClientContext,
  pageInjected: () => PageInjected,
  readLayout: () => GoLayoutService | undefined,
  readSettings: ConfigForm<OpencodeGoSettings>,
): () => boolean {
  const t = ctx.locale.bind(NS) as OpencodeGoSectionInjected['t']
  let slotReady = false
  let disposePair: (() => void) | undefined
  const teardown = (): void => {
    const dispose = disposePair
    disposePair = undefined
    if (dispose !== undefined) dispose()
  }
  // `slotReady` and the setting are two independent gates: the host may declare
  // the list slot at any time, and the reader may flip the switch at any time.
  // Either one going away withdraws the pair.
  const stopIslandWatch = watchDshGoIsland(() => { teardown() })
  ctx.effect(() => () => stopIslandWatch())
  const sync = (): void => {
    if (isDshGoIslandContext()) { teardown(); return }
    if (readSettings.getSnapshot().value?.sidebarEntry !== true) { teardown(); return }
    if (!slotReady || disposePair !== undefined) return
    const disposeMain = ctx.slots.register({
      name: 'main',
      key: PAGE_PANEL_ID,
      locale: NS,
      inject: pageInjected,
    }, GoPage)
    const disposeRow = ctx.slots.register({
      name: 'sidebar.panellist',
      id: PAGE_PANEL_ID,
      order: PAGE_SIDEBAR_ORDER,
      label: () => t('navLabel'),
      locale: NS,
    }, GoRowIcon)
    disposePair = () => {
      // Leave the page before its panel goes: a selection pointing at a key
      // that no longer exists would strand the central column on nothing.
      try {
        const current = readLayout()
        if (current?.panelInfo.getSnapshot().activePanelId === PAGE_PANEL_ID) current.selectPanel(null)
      } catch {
        // The panel may already be gone with the host column.
      }
      if (typeof disposeRow === 'function') disposeRow()
      if (typeof disposeMain === 'function') disposeMain()
    }
  }
  ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => {
    slotReady = true
    sync()
    return () => { slotReady = false; teardown() }
  }), 'llm-opencode-go: sidebar page slot')
  ctx.effect(() => {
    const unsubscribe = readSettings.subscribe(sync)
    sync()
    return () => { unsubscribe(); teardown() }
  }, 'llm-opencode-go: sidebar page opt-in')
  return () => disposePair !== undefined
}

const MODEL_LABEL_SLOT_PRIORITY = 137
const MODEL_LABEL_SLOT_MAX_ATTEMPTS = 8

function isSlotPriorityCollision(error: unknown): boolean {
  return error instanceof Error && /already has a registration/i.test(error.message)
}

function warnModelLabel(ctx: ClientContext, message: string, error?: unknown): void {
  const logger = (ctx as { logger?: { warn?: (...args: unknown[]) => void } }).logger
  const prefix = `[dsh-opencode-go] ${message}`
  if (typeof logger?.warn === 'function') {
    if (error !== undefined) logger.warn(prefix, error)
    else logger.warn(prefix)
    return
  }
  if (error !== undefined) console.warn(prefix, error)
  else console.warn(prefix)
}

/**
 * Register the composer model-label slot at a yielding priority while the
 * feature is enabled, vacating the single-occupant slot immediately when turned off.
 */
function registerModelLabel(
  ctx: ClientContext,
  settings: ConfigForm<OpencodeGoSettings>,
  catalog: SharedModelCatalog,
  getLocale: () => string,
  t: OpencodeGoSectionInjected['t'],
): void {
  let slotReady = false
  let disposeLabel: (() => void) | undefined
  const teardown = (): void => {
    const dispose = disposeLabel
    disposeLabel = undefined
    if (dispose !== undefined) dispose()
  }
  const sync = (): void => {
    const value = settings.getSnapshot().value
    const active = value?.enabled !== false && (value?.showModelMultiplier ?? DEFAULT_SHOW_MODEL_MULTIPLIER)
    if (!active) { teardown(); return }
    if (!slotReady || disposeLabel !== undefined) return
    let lastError: unknown
    for (let attempt = 0; attempt < MODEL_LABEL_SLOT_MAX_ATTEMPTS; attempt += 1) {
      const priority = MODEL_LABEL_SLOT_PRIORITY + attempt
      try {
        const dispose = ctx.slots.register({
          name: 'conversation.input.model.label',
          priority,
          inject: () => ({ settings, catalog, getLocale, t }),
        }, ModelLabel)
        disposeLabel = typeof dispose === 'function' ? dispose : () => {}
        if (attempt > 0) {
          warnModelLabel(
            ctx,
            `conversation.input.model.label priority ${MODEL_LABEL_SLOT_PRIORITY} already taken; registered at yielding priority ${priority}`,
          )
        }
        return
      } catch (error) {
        lastError = error
        if (isSlotPriorityCollision(error) && attempt + 1 < MODEL_LABEL_SLOT_MAX_ATTEMPTS) continue
        break
      }
    }
    disposeLabel = undefined
    warnModelLabel(
      ctx,
      'failed to register conversation.input.model.label; model multiplier badge disabled:',
      lastError,
    )
  }
  ctx.effect(() => ctx.slots.inject('conversation.input.model.label', () => {
    slotReady = true
    sync()
    return () => { slotReady = false; teardown() }
  }), 'llm-opencode-go: model label slot')
  ctx.effect(() => {
    const unsubscribe = settings.subscribe(sync)
    sync()
    return () => { unsubscribe(); teardown() }
  }, 'llm-opencode-go: model label opt-in')
}

export function accountCommands(ctx: Context,
  poolReader?: (read: ClientContext['remote']['opencodeGoAccounts']['readSubagentPool'] | undefined) => void,
): ExecuteAccountCommand {
  const unavailable: ExecuteAccountCommand = async () => 'unknown'
  let execute = unavailable
  ctx.inject(['remote.opencodeGoAccounts'], ready => {
    ready.effect(() => {
      const connected: ExecuteAccountCommand = async command => {
        const result = await ready.remote.opencodeGoAccounts.execute(command)
        return result.ok ? result.value : 'unknown'
      }
      execute = connected
      const remote = ready.remote.opencodeGoAccounts
      poolReader?.(typeof remote.readSubagentPool === 'function' ? () => remote.readSubagentPool() : undefined)
      return () => {
        if (execute !== connected) return
        execute = unavailable
        poolReader?.(undefined)
      }
    })
  })
  return command => execute(command)
}

/**
 * @param ctx - client root context.
 * @param settings - the profile ConfigForm backing every account surface.
 * @param selectAccount - optional selection handler for hosts embedding the indicator.
 * @param readers - shared usage/analytics readers (page and pill share one set).
 * @param openPage - open the console page and report whether the host accepted it.
 * @param canOpenPage - whether the opt-in console page is registered right now;
 * read at click time so withdrawing the entry restores the in-place dialog.
 * @param readModels - model catalog reader for the pill's active-model estimate.
 * @param catalog - shared model catalog cache.
 * @param describeCredentials - batch credential-state reader for the sidebar board.
 * @param openSettings - open Settings → OpenCode Go for the setup guidance.
 * @param placement - shared dock/floating state for the footer and overlay.
 */
export function registerUsagePill(
  ctx: Context,
  settings: ConfigForm<OpencodeGoSettings>,
  selectAccount?: (ref: string) => Promise<boolean>,
  readers?: PageReaders,
  openPage?: (tab?: PageTab, accountRef?: string) => void | boolean,
  canOpenPage: () => boolean = () => false,
  readModels?: () => Promise<GoModelCatalog>,
  catalog?: SharedModelCatalog,
  describeCredentials?: SidebarCredentialReader,
  openSettings?: () => Promise<boolean>,
  placement?: ReturnType<typeof createSidebarQuotaPlacement>,
): void {
  // DSH Go renders the Web half only inside islands for its native UI. The
  // native console owns quota/accounts/models there; keep the desktop pill and
  // sidebar card out of those islands, while full Web mode (no island marker)
  // keeps them.
  if (isDshGoIslandContext()) return
  ctx.inject(['remote.opencodeGoUsage'], ready => {
    let nativeSurface = false
    let disposeFooter: (() => void) | undefined
    let disposeOverlay: (() => void) | undefined
    let disposePill: (() => void) | undefined
    const dropNativeSlots = (): void => {
      const footer = disposeFooter
      const overlay = disposeOverlay
      const pill = disposePill
      disposeFooter = undefined
      disposeOverlay = undefined
      disposePill = undefined
      footer?.()
      overlay?.()
      pill?.()
    }
    const stopNativeWatch = watchDshGoIsland(() => { nativeSurface = true; dropNativeSlots() })
    ready.effect(() => () => stopNativeWatch())
    const activeConversation = createSnapshotStore<{ id: string; account?: GoSessionAccount } | undefined>(undefined, { flush: 'sync' })
    const mountedComposers = new Map<object, { id: string; account?: GoSessionAccount }>()
    const publishConversation = () => activeConversation.set([...mountedComposers.values()].at(-1))
    // Cordis resolves each Remote namespace as a separate service. Keep quota
    // rendering available even while the account namespace is still mounting.
    let sessionRemote: ClientContext['remote']['opencodeGoAccounts'] | undefined
    ready.inject(['remote.opencodeGoAccounts'], connected => {
      connected.effect(() => {
        const remote = connected.remote.opencodeGoAccounts
        sessionRemote = remote
        return () => { if (sessionRemote === remote) sessionRemote = undefined }
      })
    })

    function ConversationUsage({ sessionId, ...props }: UsagePillProps & { sessionId: string }) {
      const seat = useRef({})
      const version = useRef(0)
      const [snapshot, setSnapshot] = useState<{ id: string; account?: GoSessionAccount }>()
      const account = snapshot?.id === sessionId ? snapshot?.account : undefined
      useLayoutEffect(() => {
        const token = seat.current
        mountedComposers.set(token, { id: sessionId })
        publishConversation()
        return () => {
          mountedComposers.delete(token)
          publishConversation()
        }
      }, [sessionId])
      useLayoutEffect(() => {
        mountedComposers.set(seat.current, { id: sessionId, account })
        if ([...mountedComposers.keys()].at(-1) === seat.current) publishConversation()
      }, [sessionId, account])
      useEffect(() => {
        let disposed = false
        let pending = false
        const refresh = async () => {
          const remote = sessionRemote
          if (pending || document.visibilityState === 'hidden' || !remote?.readSession) return
          pending = true
          const requestVersion = version.current
          try {
            const result = await remote.readSession(sessionId)
            if (result.ok && !disposed && version.current === requestVersion) {
              setSnapshot(previous => previous?.id === sessionId && previous.account?.ref === result.value.ref
                && JSON.stringify(previous.account?.notice) === JSON.stringify(result.value.notice)
                ? previous : { id: sessionId, account: result.value })
            }
          } catch { /* A later poll can rebind a reconnected host. */ }
          finally { pending = false }
        }
        void refresh()
        const timer = setInterval(() => { void refresh() }, 2500)
        const visible = () => { void refresh() }
        document.addEventListener('visibilitychange', visible)
        const unsubscribe = settings.subscribe(visible)
        return () => {
          disposed = true
          version.current++
          clearInterval(timer)
          unsubscribe()
          document.removeEventListener('visibilitychange', visible)
        }
      }, [sessionId])
      const select = async (ref: string): Promise<boolean> => {
        const config = settings.getSnapshot()
        if (!config.writable || !accountsOf(config.value ?? {}).some(account => account.apiKeyEnv === ref)) return false
        const remote = sessionRemote
        if (!remote?.selectSession) return props.selectAccount?.(ref) ?? false
        const requestVersion = ++version.current
        try {
          const result = await remote.selectSession(sessionId, ref)
          if (!result.ok || requestVersion !== version.current) return false
          version.current++
          setSnapshot({ id: sessionId, account: result.value })
          return true
        } catch { return false }
      }
      return createElement(UsagePill, { ...props, sessionId, sessionAccount: account, selectAccount: select })
    }
    const credentialChanges = createSnapshotStore(0)
    ready.effect(() => ready.remote.$on('credentials/reference-updated', ref => {
      if (accountsOf(settings.getSnapshot().value ?? {}).some(account => account.apiKeyEnv === ref)) {
        credentialChanges.set(credentialChanges.getSnapshot() + 1)
      }
    }))
    // Fallbacks keep the pill and the quota card working even if the shared
    // reader set has not bound yet (the two inject callbacks race on hosts that
    // declare the namespace late).
    const fallbackUsage = async (): Promise<GoUsage> => {
      const result = await (ready as ClientContext).remote.opencodeGoUsage.read()
      if (!result.ok) throw result.error
      return result.value
    }
    const fallbackAccountUsage = async (ref: string): Promise<GoUsage> => {
      const result = await (ready as ClientContext).remote.opencodeGoUsage.readAccount(ref)
      if (!result.ok) throw result.error
      return result.value
    }
    // Resolve the reader at call time: the sidebar footer mounts before the
    // analytics remote finishes injecting, so a captured fallback would keep its
    // dialog permanently broken even after the real reader is available.
    const readAccountUsage = (ref: string, force?: boolean): Promise<GoUsage> =>
      (readers?.readAccountUsage ?? fallbackAccountUsage)(ref, force)
    const unavailableAnalytics = async (): Promise<AnalyticsReport> => {
      throw Object.assign(new Error('OpenCode Go analytics is unavailable in this session'), {
        code: 'opencode-go/analytics-unavailable', details: { reason: 'unavailable', retryable: false },
      })
    }
    const unavailableExport = async (): Promise<AnalyticsExport> => {
      throw new Error('OpenCode Console export is unavailable in this session')
    }
    const translate = ready.locale.bind('settings.opencode-go')
    const usageProps = (): Omit<UsagePillProps, 'directory'> => ({
      settings,
      credentialChanges,
      selectAccount: async ref => {
        const snapshot = settings.getSnapshot()
        if (!snapshot.writable || !accountsOf(snapshot.value ?? {}).some(account => account.apiKeyEnv === ref)) return false
        return selectAccount ? selectAccount(ref).catch(() => false) : false
      },
      readUsage: (force?: boolean) => (readers?.readUsage ?? fallbackUsage)(force),
      readAccountUsage,
      ...(readModels ? { readModels } : {}),
      ...(catalog ? { catalog } : {}),
      readAnalytics: (query, signal) => (readers?.readAnalytics ?? unavailableAnalytics)(query, signal),
      exportAnalytics: (query, signal) => (readers?.exportAnalytics ?? unavailableExport)(query, signal),
      analyticsReady: readers?.analyticsReady,
      // The page may have been withdrawn since this face was built: report the
      // miss so the pill falls back to its own dialog instead of doing nothing.
      ...(openPage ? {
        openUsagePage: (accountRef?: string): boolean => {
          if (!canOpenPage()) return false
          return openPage('usage', accountRef) === true
        },
      } : {}),
      getLocale: () => ready.locale.getLocale().active,
      t: (key: string, params?: Record<string, unknown>) => translate(key as OpencodeGoKey, params),
    })
    // Sidebar-only state stays out of the composer face: floating the board must
    // never unmount or gate the input quota pill.
    const sidebarProps = (): Omit<SidebarQuotaProps, 'wide' | 'surface'> => ({
      ...usageProps(),
      readAccountUsage,
      activeConversation,
      ...(describeCredentials ? { describeCredentials } : {}),
      ...(openSettings ? { openSettings } : {}),
      ...(placement ? { placement } : {}),
    })
    ready.slots.inject('sidebar.footer.action', () => {
      if (nativeSurface) return () => {}
      const dispose = ready.slots.register({
        name: 'sidebar.footer.action', id: 'opencode-go-sidebar-quota', order: 1000,
        inject: () => ({ ...sidebarProps(), surface: 'docked' as const }),
      }, SidebarQuota)
      if (nativeSurface) { dispose(); return () => {} }
      disposeFooter = dispose
      return () => { if (disposeFooter === dispose) disposeFooter = undefined; dispose() }
    })
    // The app frame's root overlay is additive and exists only when the host
    // declares it. Its absence keeps the docked card and hides the float action.
    ready.slots.inject(SHELL_OVERLAY_SLOT, () => {
      if (nativeSurface) return () => {}
      placement?.setOverlayReady(true)
      const dispose = ready.slots.register({
        name: SHELL_OVERLAY_SLOT, id: 'opencode-go-sidebar-quota-overlay', order: 1000,
        inject: () => sidebarProps(),
      }, SidebarQuotaOverlay)
      let disposed = false
      const teardown = (): void => {
        if (disposed) return
        disposed = true
        if (disposeOverlay === teardown) disposeOverlay = undefined
        placement?.setOverlayReady(false)
        dispose()
      }
      disposeOverlay = teardown
      return teardown
    })
    // The session id and the composer slot contract are already available at
    // registration; only the model-directory service is read from this scope.
    ready.inject(['modelDirectories'], scope => {
      scope.slots.inject('conversation.input.right', () => {
        if (nativeSurface) return () => {}
        const dispose = scope.slots.register({
          name: 'conversation.input.right', id: 'opencode-go-usage', order: 1000,
          inject: sessionId => ({ ...usageProps(), sessionId: String(sessionId), directory: scope.modelDirectories.directoryFor(sessionId as SessionId).store }),
        }, ConversationUsage)
        if (nativeSurface) { dispose(); return () => {} }
        disposePill = dispose
        return () => { if (disposePill === dispose) disposePill = undefined; dispose() }
      })
    })
  })
}
