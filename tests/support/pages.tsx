import { vi } from 'vitest'
import type { SnapshotSelectorHook } from '@deepseek-ai/dsh-client-ui-slots'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type {
  GoAccountsState,
  OpencodeGoModels,
  OpencodeGoSectionState,
} from '../../src/client/settings/controller.ts'
import type { GoAccountView, GoModel } from '../../src/shared/contracts.ts'
import type { PageActions, PageReaders, PageShellProps, PageViewProps } from '../../src/client/pages/types.ts'
import { en } from '../../src/client/presentation.ts'
import type { AnalyticsQuery, AnalyticsReport } from '../../src/shared/contracts.ts'
import { createAnalyticsReport } from './analytics.ts'
import { bindSnapshotSelector } from './client.tsx'

export function field(text: string, overrides: Partial<OpencodeGoSectionState['baseURL']> = {}): OpencodeGoSectionState['baseURL'] {
  return { text, overridden: false, invalid: false, ...overrides }
}

export function pageStateOf(overrides: Partial<OpencodeGoSectionState> = {}): OpencodeGoSectionState {
  return {
    status: 'ready',
    writable: true,
    dirty: false,
    invalid: false,
    saving: false,
    failed: false,
    enabled: true,
    sidebarEntry: false,
    sidebarEntryFailed: false,
    writeFailed: undefined,
    appliedAppearanceTheme: 'native',
    modelVisibility: {},
    pickerSaving: false,
    pickerFailed: false,
    enabledFailed: false,
    usageDisplay: field('auto'),
    usagePillStyle: field('badge'),
    usagePillBorder: field('true'),
    appearanceTheme: field('native'),
    goPlan: field('go'),
    showSidebarQuota: field('true'),
    showModelMultiplier: field('true'),
    freeEnabled: field('false'),
    freeBaseURL: field('https://opencode.ai/inference/v1'),
    baseURL: field('https://opencode.ai/zen/go/v1'),
    proxyURL: field(''),
    refreshMinutes: field('60'),
    streamIdleTimeoutMs: field('300000'),
    requestPreparationTimeoutMs: field('60000'),
    requestTimeoutMs: field('1800000'),
    retryMode: field('normal'),
    retryMaxRetries: field('5'),
    retryMaxDelayMs: field('30000'),
    maxImages: field(''),
    maxRequestImageBytes: field('20971520'),
    requestImagePixelBudget: field('4194304'),
    requestImageMaxBytes: field('1048576'),
    modelLimits: { overridden: false, invalid: false },
    modelLimitDraft: {},
    models: { status: 'idle' },
    accounts: accountsStateOf([], { autoSwitch: true }),
    ...overrides,
  }
}

export function accountsStateOf(
  entries: readonly GoAccountView[],
  overrides: Partial<GoAccountsState> = {},
): GoAccountsState {
  return {
    entries,
    activeRef: entries[0]?.apiKeyEnv ?? 'OPENCODE_API_KEY',
    autoSwitch: false,
    autoAssignSubagents: false,
    excludeDefaultFromSubagentPool: false,
    busy: false,
    blocked: false,
    refreshing: false,
    ...overrides,
  }
}

export function modelsOf(entries: readonly GoModel[]): OpencodeGoModels {
  return {
    status: 'ready',
    count: entries.length,
    preview: entries.map(entry => entry.name ?? entry.id),
    entries,
  }
}

export function pageActionsOf(overrides: Partial<PageActions> = {}): PageActions {
  return {
    edit: vi.fn(),
    editModelLimits: vi.fn(),
    resetField: vi.fn(),
    save: vi.fn(),
    discard: vi.fn(),
    loadModels: vi.fn(),
    setEnabled: vi.fn(),
    setSidebarEntry: vi.fn(),
    setModelEnabled: vi.fn(),
    loadAccounts: vi.fn(),
    addAccount: vi.fn(async () => true),
    renameAccount: vi.fn(async () => true),
    removeAccount: vi.fn(async () => true),
    selectAccount: vi.fn(async () => true),
    setAutoSwitch: vi.fn(async () => true),
    replaceAccountKey: vi.fn(async () => true),
    moveAccount: vi.fn(async () => true),
    t: (key, params) => translate(en, key, params),
    getLocale: () => 'en-US',
    ...overrides,
  }
}

export function translate(
  dictionary: Record<string, string>,
  key: string,
  params: Record<string, unknown> = {},
): string {
  const template = dictionary[key] ?? key
  return Object.entries(params).reduce((text, [name, value]) => text.replaceAll('{' + name + '}', String(value)), template)
}

export function readersOf(overrides: Partial<PageReaders> = {}): PageReaders {
  return {
    readUsage: vi.fn(async () => ({
      rolling: { percent: 0, status: 'ok', resetsAt: '2026-11-13T08:00:00Z' },
      weekly: { percent: 18, status: 'ok', resetsAt: '2026-11-16T00:00:00Z' },
      monthly: { percent: 21, status: 'ok', resetsAt: '2026-12-01T00:00:00Z' },
    })),
    readAccountUsage: vi.fn(async () => ({
      rolling: { percent: 0, status: 'ok', resetsAt: '2026-11-13T08:00:00Z' },
      weekly: { percent: 18, status: 'ok', resetsAt: '2026-11-16T00:00:00Z' },
      monthly: { percent: 21, status: 'ok', resetsAt: '2026-12-01T00:00:00Z' },
    })),
    readAnalytics: vi.fn(async (query: AnalyticsQuery): Promise<AnalyticsReport> => createAnalyticsReport(query)),
    exportAnalytics: vi.fn(async () => ({ filename: 'usage.csv', csv: 'date,requests\n2026-11-05,12\n' })),
    ...overrides,
  }
}

export function pagePropsOf(overrides: {
  state?: Partial<OpencodeGoSectionState>
  actions?: Partial<PageActions>
  readers?: Partial<PageReaders> | null
  go?: (tab: string) => void
} = {}): PageViewProps {
  const readers = overrides.readers === null ? undefined : readersOf(overrides.readers)
  const actions = pageActionsOf({ ...readers ? { readers } : {}, ...overrides.actions })
  return {
    state: pageStateOf(overrides.state),
    actions,
    locale: 'en-US',
    go: overrides.go ?? (() => {}),
  }
}

export type PageShellFixture = PageShellProps & {
  useOpencodeGo: SnapshotSelectorHook<OpencodeGoSectionState>
  store: SnapshotStore<OpencodeGoSectionState>
}

export function pageShellOf(overrides: {
  state?: Partial<OpencodeGoSectionState>
  actions?: Partial<PageActions>
  readers?: Partial<PageReaders> | null
} = {}): PageShellFixture {
  const view = pagePropsOf(overrides)
  const store = createSnapshotStore(view.state)
  const { t, getLocale, readers, ...seats } = view.actions
  return {
    useOpencodeGo: bindSnapshotSelector(store),
    t,
    getLocale,
    readers,
    ...seats,
    store,
  }
}
