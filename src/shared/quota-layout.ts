import type { SidebarQuotaStyle } from './contracts.ts'

export const groups = {
  tools: ['logo', 'account', 'refresh', 'float', 'console', 'settings'],
  pages: ['quota', 'trend'],
  blocks: ['tabs', 'content', 'pool', 'forecast', 'dashboard'],
} as const
export type Group = keyof typeof groups
export type ModuleId = typeof groups[Group][number]
export const MODULES = [...groups.tools, ...groups.pages, ...groups.blocks]
export type Layout = { [K in Group]: Array<typeof groups[K][number]> }
export type QuotaPage = Layout['pages'][number]

export type ResolvedQuotaLayout = Layout & {
  custom: boolean
  activePage: QuotaPage | undefined
  quickTabs: boolean
  visibleBlocks: Layout['blocks'][number][]
}

// An empty setting follows the original style-specific navigation. The two
// anchors remain in custom layouts even while their pages are hidden.
export function layoutOf(value: unknown, gauge = false): Layout {
  const ids = Array.isArray(value) && value.includes('content') ? [...new Set(value)] : [
    'logo', 'account', 'refresh', 'float', 'quota', 'trend',
    ...(gauge ? ['content', 'pool', 'forecast', 'tabs'] : ['tabs', 'content', 'pool', 'forecast']), 'dashboard',
  ]
  if (!ids.includes('tabs')) ids.unshift('tabs')
  return {
    tools: ids.filter(id => groups.tools.includes(id)),
    pages: ids.filter(id => groups.pages.includes(id)),
    blocks: ids.filter(id => groups.blocks.includes(id)),
  }
}

export function resolveQuotaPage(
  layout: Layout,
  {
    custom,
    style,
    page,
    allowQuickTabs = true,
  }: {
    custom: boolean
    style: SidebarQuotaStyle
    page?: QuotaPage
    allowQuickTabs?: boolean
  },
): ResolvedQuotaLayout {
  const { tools, pages, blocks } = layout
  const activePage = page && pages.includes(page) ? page : pages[0]
  const quickTabs = !custom && style === 'compact' && allowQuickTabs
  const visibleBlocks = blocks.filter(id => {
    if (id === 'tabs') return pages.length === 2 && !quickTabs
    if (id === 'content') return !!activePage
    return activePage !== 'trend' || id === 'dashboard'
  })
  return { custom, tools, pages, blocks, activePage, quickTabs, visibleBlocks }
}

export function resolveQuotaLayout({
  modules,
  style,
  page,
  allowQuickTabs = true,
}: {
  modules: unknown
  style: SidebarQuotaStyle
  page?: QuotaPage
  allowQuickTabs?: boolean
}): ResolvedQuotaLayout {
  const custom = Array.isArray(modules) && modules.includes('content')
  return resolveQuotaPage(layoutOf(modules, style === 'gauge'), { custom, style, page, allowQuickTabs })
}

export function parseModules(text: string): ModuleId[] | undefined {
  try {
    const ids: unknown = JSON.parse(text)
    if (Array.isArray(ids) && ids.every(id => MODULES.includes(id)) && new Set(ids).size === ids.length
      && (!ids.length || ids.includes('content') && ids.includes('tabs'))) return ids
  } catch { /* Invalid drafts never reach the settings writer. */ }
  return undefined
}
