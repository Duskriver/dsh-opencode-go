/** Page-level tab state shared by the shell, the composer pill and the settings section. */
import { useSyncExternalStore } from 'react'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { PageTab } from './types.ts'
import { PAGE_TABS } from './types.ts'

/**
 * Module-level because the host unmounts the \`main\` panel when the user
 * returns to the conversation: a component-local tab would reset to Overview
 * on every re-entry, including the entry the composer pill just requested.
 */
export const pageTabStore = createSnapshotStore<PageTab>('overview')
const usageNavigation = createSnapshotStore<{ revision: number; accountRef?: string }>({ revision: 0 })

/** Select one tab for the next render (also used before the panel is opened). */
export function setPageTab(tab: PageTab, accountRef?: string): void {
  if (!PAGE_TABS.includes(tab)) return
  const current = usageNavigation.getSnapshot()
  if (tab === 'usage' && accountRef) usageNavigation.set({ revision: current.revision + 1, accountRef })
  else if (tab !== 'usage') consumeUsageAccount(current)
  pageTabStore.set(tab)
}

export function useUsageNavigation() {
  return useSyncExternalStore(usageNavigation.subscribe, usageNavigation.getSnapshot, usageNavigation.getSnapshot)
}

/** Clear a request after mounting without remounting the dashboard it opened. */
export function consumeUsageAccount(request: ReturnType<typeof usageNavigation.getSnapshot>): void {
  if (request.accountRef && usageNavigation.getSnapshot() === request) {
    usageNavigation.set({ revision: request.revision })
  }
}

/** Preserve the current tab (tests reset this between cases). */
export function resetPageTab(): void {
  setPageTab('overview')
}

/** Read the selected tab; re-renders on change. */
export function usePageTab(): PageTab {
  return useSyncExternalStore(pageTabStore.subscribe, pageTabStore.getSnapshot, pageTabStore.getSnapshot)
}
