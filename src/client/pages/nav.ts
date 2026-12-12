import { useSyncExternalStore } from 'react'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { PageTab } from './types.ts'
import { PAGE_TABS } from './types.ts'

export const pageTabStore = createSnapshotStore<PageTab>('overview')
const usageNavigation = createSnapshotStore<{ revision: number; accountRef?: string }>({ revision: 0 })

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

export function consumeUsageAccount(request: ReturnType<typeof usageNavigation.getSnapshot>): void {
  if (request.accountRef && usageNavigation.getSnapshot() === request) {
    usageNavigation.set({ revision: request.revision })
  }
}

export function resetPageTab(): void {
  setPageTab('overview')
}

export function usePageTab(): PageTab {
  return useSyncExternalStore(pageTabStore.subscribe, pageTabStore.getSnapshot, pageTabStore.getSnapshot)
}
