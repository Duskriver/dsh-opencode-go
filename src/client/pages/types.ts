import type { InjectFace } from '@deepseek-ai/dsh-client-ui-slots'
import type {
  AnalyticsQuery,
  AnalyticsReport,
} from '../../shared/contracts.ts'
import type { RouteRule, RouteSnapshot } from '../../shared/routes.ts'
import type { SharedUsageStore } from '../usage/usage-store.ts'
import type { OpencodeGoSectionState } from '../settings/controller.ts'
import type { en } from '../i18n/index.ts'
import type { OpencodeGoSectionInjected } from '../settings/Section.tsx'

export const PAGE_TABS = ['overview', 'usage', 'accounts', 'routes', 'models', 'appearance', 'advanced', 'about'] as const

export type PageTab = typeof PAGE_TABS[number]

export const TAB_COPY: Readonly<Record<PageTab, keyof typeof en>> = {
  overview: 'tabOverview',
  usage: 'tabUsage',
  accounts: 'tabAccounts',
  routes: 'tabRoutes',
  models: 'tabModels',
  appearance: 'tabAppearance',
  advanced: 'tabAdvanced',
  about: 'tabAbout',
}

export interface PageReaders {
  routing?: {
    read: () => Promise<RouteSnapshot>
    setRule: (id: string, rule: RouteRule) => Promise<boolean>
    select: (id: string, ref?: string) => Promise<boolean>
  }
  analyticsReady?: import('@deepseek-ai/dsh-client-store').SnapshotStore<boolean>
  usageStore?: SharedUsageStore
  readAnalytics?: (query: AnalyticsQuery, signal?: AbortSignal) => Promise<AnalyticsReport>
}

export interface PageInjected extends OpencodeGoSectionInjected {
  readers: PageReaders
}

export type PageShellProps = Partial<InjectFace<PageInjected>>

export interface PageActions extends Omit<OpencodeGoSectionInjected, 'hooks' | 'openPage'> {
  readers?: PageReaders
}

export interface PageViewProps {
  state: OpencodeGoSectionState
  actions: PageActions
  locale?: string
  go: (tab: PageTab) => void
}
