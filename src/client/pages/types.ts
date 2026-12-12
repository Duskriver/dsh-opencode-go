import type { InjectFace } from '@deepseek-ai/dsh-client-ui-slots'
import type {
  AnalyticsExport,
  AnalyticsQuery,
  AnalyticsReport,
  GoUsage,
} from '../../shared/contracts.ts'
import type { OpencodeGoSectionState } from '../settings/controller.ts'
import type { en } from '../presentation.ts'
import type { OpencodeGoSectionInjected } from '../settings/Section.tsx'

export const PAGE_TABS = ['overview', 'usage', 'accounts', 'models', 'appearance', 'advanced', 'about'] as const

export type PageTab = typeof PAGE_TABS[number]

export const TAB_COPY: Readonly<Record<PageTab, keyof typeof en>> = {
  overview: 'tabOverview',
  usage: 'tabUsage',
  accounts: 'tabAccounts',
  models: 'tabModels',
  appearance: 'tabAppearance',
  advanced: 'tabAdvanced',
  about: 'tabAbout',
}

export interface PageReaders {
  analyticsReady?: import('@deepseek-ai/dsh-client-store').SnapshotStore<boolean>
  readUsage?: (force?: boolean) => Promise<GoUsage>
  readAccountUsage?: (ref: string, force?: boolean) => Promise<GoUsage>
  readAnalytics?: (query: AnalyticsQuery, signal?: AbortSignal) => Promise<AnalyticsReport>
  exportAnalytics?: (query: AnalyticsQuery, signal?: AbortSignal) => Promise<AnalyticsExport>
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
