import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { Context } from '@deepseek-ai/cordis'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import { createConversationUsage } from './usage/ConversationUsage.tsx'
import { createGoRemotes } from './remotes.ts'
import { PROFILE_ENTRY_ID, goRemote, accountsOf } from '../shared/contracts.ts'
import type { SessionId } from '@deepseek-ai/dsh-api-remotes/client'
import { OpencodeGoSection, type OpencodeGoSectionInjected } from './settings/Section.tsx'
import { GoRowIcon } from './GoMark.tsx'
import { GoPage } from './pages/Page.tsx'
import { setPageTab } from './pages/nav.ts'
import type { PageInjected, PageTab } from './pages/types.ts'
import { PAGE_PANEL_ID, PAGE_SIDEBAR_ORDER, SETTINGS_SECTION_ID, SHELL_OVERLAY_SLOT } from './host-slots.ts'
import { isDshGoIslandContext, watchDshGoIsland } from './dsh-go-context.ts'
import { installSettingsNavIcon } from './settings/NavIcon.tsx'
import { openOpencodeGoSettings } from './settings/navigation.ts'
import { installSettingsModelsEntry } from './settings/ModelsEntry.tsx'
import { createSharedModelCatalog, endpointKeyOf } from './models/model-catalog-store.ts'
import { createSidebarQuotaPlacement } from './usage/sidebar-quota-placement.ts'
import {
  OpencodeGoSectionController,
  type OpencodeGoSettings,
} from './settings/controller.ts'
import { en, zh, type OpencodeGoKey } from './presentation.ts'
import type { UsagePillProps } from './usage/UsagePill.tsx'
import { SidebarQuota, SidebarQuotaOverlay, type SidebarQuotaProps } from './usage/SidebarQuota.tsx'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    'settings.opencode-go': keyof typeof en
  }
}

const NS = 'settings.opencode-go'

export type { OpencodeGoSectionProps } from './settings/Section.tsx'

export type { OpencodeGoSectionState, OpencodeGoSettings } from './settings/controller.ts'

export { OPENCODE_GO_NS } from './settings/controller.ts'

export type { OpencodeGoKey } from './presentation.ts'

export { PAGE_PANEL_ID, PAGE_SIDEBAR_ORDER } from './host-slots.ts'

export type { PageTab } from './pages/types.ts'

export { setPageTab } from './pages/nav.ts'

export const inject = ['slots', 'locale', 'remote', 'remote.credentials']

export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'llm-opencode-go: copy dictionaries')
  const mounted = ctx.remote.$mount(goRemote)
  ctx.effect(async () => await mounted)
  ctx.inject(['configForms', 'remote.opencodeGoModels', 'remote.opencodeGoAccounts', 'remote.opencodeGoUsage'], child => {
    if (!isDshGoIslandContext()) mountWeb(child, child.configForms.get<OpencodeGoSettings>(PROFILE_ENTRY_ID), mounted)
  })
}

function mountWeb(ctx: Context, settings: ConfigForm<OpencodeGoSettings>, mounted: Promise<unknown>): void {
  const endpoint = () => endpointKeyOf(settings.getSnapshot().value)
  const remote = createGoRemotes(ctx, mounted, endpoint)
  const { readers, probeConnection } = remote
  const catalog = createSharedModelCatalog(remote.readModels)
  ctx.effect(() => settings.subscribe(() => catalog.syncEndpoint(endpoint())))
  const controller = new OpencodeGoSectionController(settings, ctx, async () => ({
    ok: true, value: await catalog.refresh(endpoint()),
  }), ref => remote.usage.readAccount(ref, true), remote.execute, remote.readSubagentPool)
  ctx.effect(() => () => controller.dispose())

  const credentialChanges = createSnapshotStore(0)
  ctx.effect(() => ctx.remote.$on('credentials/reference-updated', ref => {
    if (!accountsOf(settings.getSnapshot().value ?? {}).some(account => account.apiKeyEnv === ref)) return
    remote.usage.invalidate(ref)
    controller.refreshCredential(ref)
    credentialChanges.set(credentialChanges.getSnapshot() + 1)
  }))

  let layout: Context['layout'] | undefined
  ctx.inject(['layout'], child => {
    layout = child.layout
    child.effect(() => () => { layout = undefined })
  })
  const openPage = (tab: PageTab = 'overview', accountRef?: string): boolean => {
    if (!layout || !page.registered()) return false
    try { layout.selectPanel(PAGE_PANEL_ID) } catch { return false }
    setPageTab(tab, accountRef)
    return true
  }
  const t = ctx.locale.bind(NS) as OpencodeGoSectionInjected['t']
  const getLocale = () => ctx.locale.getLocale().active
  const face = () => ({ ...controller.inject(), t, getLocale, probeConnection })
  const page = registerSidebarPage(ctx, () => ({ ...face(), readers, openPage }), () => layout, settings)
  const placement = createSidebarQuotaPlacement()
  const { activeConversation, ConversationUsage } = createConversationUsage(remote.sessions, settings)
  const usageProps: Omit<UsagePillProps, 'directory'> = {
    ...readers, catalog, settings, credentialChanges, getLocale,
    openUsagePage: accountRef => openPage('usage', accountRef),
    t: (key, params) => t(key as OpencodeGoKey, params),
  }
  const sidebarProps: Omit<SidebarQuotaProps, 'wide' | 'surface'> = {
    ...usageProps, activeConversation, placement,
    describeCredentials: async refs => {
      const result = await ctx.remote.credentials.describe([...refs])
      if (!result.ok) throw result.error
      return result.value
    },
    openSettings: () => openOpencodeGoSettings({ label: t('nav') }),
  }

  // slots.inject owns normal teardown, including a declaration that disappears and returns.
  // A late native island withdraws every Web contribution together.
  const slots = new Set([
    page.dispose,
    installSettingsNavIcon(ctx),
    installSettingsModelsEntry(ctx, () => ({
      open: t('modelsEntryOpen'), hint: t('modelsEntryHint'), unavailable: t('modelsEntryUnavailable'),
    }), () => t('nav')),
    ctx.slots.inject('settings.section', () => ctx.slots.register({
      name: 'settings.section', id: SETTINGS_SECTION_ID, order: 20, label: () => t('nav'),
      inject: () => ({ ...face(), ...(page.registered() ? { openPage } : {}) }),
    }, OpencodeGoSection)),
    ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
      name: 'sidebar.footer.action', id: 'opencode-go-sidebar-quota', order: 1000,
      inject: () => ({ ...sidebarProps, surface: 'docked' as const }),
    }, SidebarQuota)),
    ctx.slots.inject(SHELL_OVERLAY_SLOT, () => {
      const dispose = ctx.slots.register({
        name: SHELL_OVERLAY_SLOT, id: 'opencode-go-sidebar-quota-overlay', order: 1000,
        inject: () => sidebarProps,
      }, SidebarQuotaOverlay)
      placement.setOverlayReady(true)
      return () => { placement.setOverlayReady(false); dispose() }
    }),
  ])
  ctx.inject(['modelDirectories'], child => {
    if (isDshGoIslandContext()) return
    const dispose = child.slots.inject('conversation.input.right', () => child.slots.register({
      name: 'conversation.input.right', id: 'opencode-go-usage', order: 1000,
      inject: sessionId => ({
        ...usageProps, sessionId: String(sessionId), directory: child.modelDirectories.directoryFor(sessionId as SessionId).store,
      }),
    }, ConversationUsage))
    slots.add(dispose)
    child.effect(() => () => { slots.delete(dispose) })
  })
  ctx.effect(() => watchDshGoIsland(() => {
    for (const dispose of slots) dispose()
    slots.clear()
  }))
}

function registerSidebarPage(
  ctx: Context,
  inject: () => PageInjected,
  getLayout: () => Context['layout'] | undefined,
  settings: ConfigForm<OpencodeGoSettings>,
) {
  const t = ctx.locale.bind(NS)
  let leave: (() => void) | undefined
  const dispose = ctx.slots.inject('sidebar.panellist', () => {
    const sync = () => {
      if (settings.getSnapshot().value?.sidebarEntry !== true) {
        leave?.()
        return
      }
      if (leave) return
      const main = ctx.slots.register({ name: 'main', key: PAGE_PANEL_ID, locale: NS, inject }, GoPage)
      const row = ctx.slots.register({
        name: 'sidebar.panellist', id: PAGE_PANEL_ID, order: PAGE_SIDEBAR_ORDER,
        label: () => t('navLabel'), locale: NS,
      }, GoRowIcon)
      leave = () => {
        leave = undefined
        try {
          const layout = getLayout()
          if (layout?.panelInfo.getSnapshot().activePanelId === PAGE_PANEL_ID) layout.selectPanel(null)
        } catch {}
        row()
        main()
      }
    }
    sync()
    const stop = settings.subscribe(sync)
    return () => { stop(); leave?.() }
  })
  return { registered: () => leave !== undefined, dispose }
}
