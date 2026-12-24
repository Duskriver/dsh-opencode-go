import { afterEach, beforeEach, vi } from 'vitest'
import { cleanup, fireEvent, screen } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import type { HostObservable, SnapshotSelectorHook } from '@deepseek-ai/dsh-client-ui-slots'
import type { ConfigForm, ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { SettingsPathOpView } from '@deepseek-ai/dsh-api-remotes/client'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { OpencodeGoSectionController, type SectionServices } from '../../src/client/settings/controller.ts'
import { createSharedModelCatalog, endpointKeyOf } from '../../src/client/models/model-catalog-store.ts'
import { createSharedUsageStore } from '../../src/client/usage/usage-store.ts'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { AnalyticsQuery, AnalyticsReport, AnalyticsTotals, GoCompactionPolicySnapshot, GoModel, GoModelCatalog, GoUsage, OpencodeGoSettings } from '../../src/shared/contracts.ts'
import type { GoAccountView, GoAccountsState, OpencodeGoModels, OpencodeGoSectionState } from '../../src/client/settings/controller.ts'
import type { PageActions, PageReaders, PageShellProps, PageViewProps } from '../../src/client/pages/types.ts'
import { en, zh } from '../../src/client/i18n/index.ts'

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(target: Element) {
      const rect = target.getBoundingClientRect()
      const size = [{ inlineSize: rect.width, blockSize: rect.height }]
      this.callback([{ target, contentRect: rect, borderBoxSize: size, contentBoxSize: size, devicePixelContentBoxSize: size }], this as unknown as ResizeObserver)
    }
    unobserve() {}
    disconnect() {}
  })
})
afterEach(() => { cleanup(); localStorage.clear() })

export function testHostTheme(initial: 'dark' | 'light' = 'light') {
  let active = { id: 'custom-theme', colorScheme: initial }
  const listeners = new Set<() => void>()
  const theme = { getTheme: () => ({ preference: 'system', active }) }
  return {
    theme,
    on: vi.fn((event: string, listener: () => void) => {
      if (event !== 'theme/change') throw new Error('Unexpected Host event ' + event)
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    }),
    setScheme(colorScheme: 'dark' | 'light') {
      active = { ...active, colorScheme }
      for (const listener of listeners) listener()
    },
    themeListenerCount: () => listeners.size,
  }
}

export function bindSnapshotSelector<T>(source: HostObservable<T>): SnapshotSelectorHook<T> {
  return function useSnapshotSelector<R>(selector: (snapshot: T) => R): R {
    return selector(useSyncExternalStore(source.subscribe, source.getSnapshot, source.getSnapshot))
  }
}

export const defaultClientSettings: OpencodeGoSettings = { sidebarEntry: true }

export function unavailableCompactionPolicy(): GoCompactionPolicySnapshot {
  return { available: false, reason: 'compaction-unavailable', thresholdRatio: 0.8, headroomTokens: 65_536, retainRatio: 0.16, models: {} }
}

export function compactionPolicy(overrides: Partial<GoCompactionPolicySnapshot> = {}): GoCompactionPolicySnapshot {
  return { available: true, thresholdRatio: 0.8, headroomTokens: 65_536, retainRatio: 0.16, models: {}, ...overrides }
}

export function sectionController(form: ConfigForm<OpencodeGoSettings>, overrides: Partial<SectionServices> & {
  readModels?: () => Promise<RemoteResult<GoModelCatalog>>
  readUsage?: (ref: string) => Promise<GoUsage>
} = {}) {
  const endpointKey = () => endpointKeyOf(form.getSnapshot().value)
  const catalog = createSharedModelCatalog(async () => {
    if (!overrides.readModels) return { models: [], stale: false }
    const result = await overrides.readModels()
    if (!result.ok) throw result.error
    return result.value
  }, endpointKey)
  const usage = createSharedUsageStore({
    settings: () => form.getSnapshot().value,
    readActive: async () => { throw new Error('unexpected active usage read') },
    readAccount: overrides.readUsage ?? (async () => { throw new Error('unexpected account usage read') }),
  })
  return new OpencodeGoSectionController(form, {
    catalog, usage,
    describeCredentials: async () => ({ ok: true, value: {} }),
    readPool: async () => ({ ok: true, value: { accounts: [], eligibleRefs: [], configuredCount: 0, ready: false } }),
    execute: async () => 'unknown',
    readCompactionPolicy: async () => unavailableCompactionPolicy(),
    setCompactionRatio: async () => unavailableCompactionPolicy(),
    ...overrides,
  })
}

class TestForm<T> implements ConfigForm<T> {
  private snapshot: ConfigFormSnapshot<T> = {
    status: 'loading', value: undefined, base: undefined, user: undefined,
    revision: 0, writable: false,
  }
  private readonly listeners = new Set<() => void>()
  constructor(private readonly writes: Pick<ConfigForm<T>, 'set' | 'mutate' | 'unset'>) {}
  getSnapshot(): ConfigFormSnapshot<T> { return this.snapshot }
  subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  mutate(ops: readonly SettingsPathOpView[], revision?: number): Promise<boolean> { return this.writes.mutate(ops, revision) }
  set(field: string, value: unknown): Promise<boolean> { return this.writes.set(field, value) }
  unset(field: string): Promise<boolean> { return this.writes.unset(field) }
  publish(next: Partial<ConfigFormSnapshot<T>>) { this.snapshot = { ...this.snapshot, ...next }; for (const listener of this.listeners) listener() }
  subscribers() { return this.listeners.size }
}

export function createConfigForm<T = OpencodeGoSettings>(value?: T) {
  const set = vi.fn<ConfigForm<T>['set']>(), mutate = vi.fn<ConfigForm<T>['mutate']>(), unset = vi.fn<ConfigForm<T>['unset']>()
  const form = new TestForm<T>({ set, mutate, unset })
  if (value !== undefined) form.publish({ status: 'ready', writable: true, value, base: structuredClone(value), user: {} })
  const host = { form, set, mutate, unset, publish: (next: Partial<ConfigFormSnapshot<T>>) => form.publish(next), listenerCount: () => form.subscribers() }
  acceptFormWrites(host)
  return host
}

export function acceptFormWrites<T>(host: ReturnType<typeof createConfigForm<T>>): void {
  const apply = (ops: readonly SettingsPathOpView[], revision?: number): boolean => {
    const snapshot = host.form.getSnapshot()
    if (!snapshot.writable || revision !== undefined && revision !== snapshot.revision) return false
    const value = { ...snapshot.value } as Record<string, unknown>
    const user = { ...snapshot.user as object } as Record<string, unknown>
    for (const op of ops) {
      const field = op.path[0]!
      if (op.path.length === 2) {
        const key = op.path[1]!
        for (const doc of [value, user]) {
          const next = { ...doc[field] as object }
          if (op.op === 'set') next[key] = structuredClone(op.value)
          else delete next[key]
          doc[field] = next
        }
        continue
      }
      if (op.path.length !== 1) throw new Error('Unsupported fixture path')
      if (op.op === 'set') { value[field] = structuredClone(op.value); user[field] = structuredClone(op.value) }
      else { delete user[field]; value[field] = (snapshot.base as Record<string, unknown> | undefined)?.[field] }
    }
    host.publish({ value: value as T, user, revision: (snapshot.revision ?? 0) + 1 })
    return true
  }
  host.mutate.mockImplementation(async (ops, revision) => apply(ops, revision))
  host.set.mockImplementation(async (field, value) => apply([{ op: 'set', path: [field], value: value as never }]))
  host.unset.mockImplementation(async field => apply([{ op: 'unset', path: [field] }]))
}

export function translator(locale: 'en' | 'zh' = 'en') {
  return (key: keyof typeof en, params?: Record<string, unknown>): string => {
    const copy = (locale === 'zh' ? zh : en)[key]
    return copy.replace(/\{(\w+)\}/g, (match, name) => String(params?.[name] ?? match))
  }
}

export function field(text: string, overrides: Partial<OpencodeGoSectionState['baseURL']> = {}): OpencodeGoSectionState['baseURL'] {
  return { text, overridden: false, invalid: false, ...overrides }
}

export function sectionStateOf(overrides: Partial<OpencodeGoSectionState> = {}): OpencodeGoSectionState {
  return {
    status: 'ready',
    writable: true,
    dirty: false,
    invalid: false,
    saving: false,
    failed: false,
    enabled: true,
    sidebarEntry: true,
    sidebarEntryFailed: false,
    writeFailed: undefined,
    appliedAppearanceTheme: 'native',
    autoEnableNewModels: true,
    knownModelIds: [],
    deferredModelIds: [],
    modelVisibility: {},
    modelContextWindows: {},
    modelCompactionManaged: {},
    modelCompaction: { loading: false, failed: false, saving: false, snapshot: unavailableCompactionPolicy() },
    modelBudgetSaving: false,
    pickerSaving: false,
    pickerFailed: false,
    enabledFailed: false,
    usageDisplay: field('auto'),
    usagePillStyle: field('badge'),
    usagePanelStyle: field('precision'),
    usagePillBorder: field('true'),
    usagePillMonthlyBorder: field('alert'),
    appearanceTheme: field('native'),
    showSidebarQuota: field('false'),
    showComposerUsage: field('true'),
    sidebarQuotaStyle: field('segmented'),
    showModelMultiplier: field('true'),
    transport: field('websocket'),
    baseURL: field('https://opencode.ai/zen/go/v1'),
    proxyURL: field(''),
    refreshMinutes: field('60'),
    streamIdleTimeoutMs: field('300000'),
    requestPreparationTimeoutMs: field('60000'),
    requestTimeoutMs: field('1800000'),
    retryMode: field('normal'),
    retryMaxRetries: field('5'),
    retryMaxDelayMs: field('30000'),
    retryStreamClosed: field('true'),
    retryInitialDelayMs: 500,
    models: { status: 'idle' },
    accounts: accountsStateOf([]),
    ...overrides,
  }
}

export function pageStateOf(overrides: Partial<OpencodeGoSectionState> = {}) {
  return sectionStateOf({ sidebarEntry: false, accounts: accountsStateOf([]), ...overrides })
}

export function accountsStateOf(
  entries: readonly GoAccountView[],
  overrides: Partial<GoAccountsState> = {},
): GoAccountsState {
  return {
    entries,
    activeRef: entries[0]?.apiKeyEnv ?? 'OPENCODE_API_KEY',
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

export function sectionActions() {
  return {
    edit: vi.fn(),
    resetField: vi.fn(),
    save: vi.fn(),
    discard: vi.fn(),
    loadModels: vi.fn(),
    setEnabled: vi.fn(),
    setSidebarEntry: vi.fn(),
    setAutoEnableNewModels: vi.fn(),
    setModelEnabled: vi.fn(),
    setModelContextWindow: vi.fn(async () => true),
    setModelCompactionRatio: vi.fn(async () => true),
    refreshModelCompaction: vi.fn(),
    loadAccounts: vi.fn(),
    addAccount: vi.fn(async () => true),
    resetAddition: vi.fn(),
    setAccountEnabled: vi.fn(async () => true),
    refreshPool: vi.fn(),
    renameAccount: vi.fn(async () => true),
    removeAccount: vi.fn(async () => true),
    replaceAccountKey: vi.fn(async () => true),
  }
}

export function openBatchMenu(): void {
  openMenu(en.modelsBatchMenuLabel)
}

export function openFilterSortMenu(): void {
  const trigger = document.querySelector<HTMLButtonElement>('button[aria-controls="opencode-go-model-filter-menu"]')
  if (!trigger) throw new Error('Filter & sort trigger not found')
  if (trigger.getAttribute('aria-expanded') !== 'true') fireEvent.click(trigger)
}

export function openModelPreferences(name: string = en.modelPreferences): void {
  const trigger = screen.getByRole('button', { name })
  if (trigger.getAttribute('aria-expanded') !== 'true') fireEvent.click(trigger)
}

export function openModelBudgetTab(name: string = en.modelTabBudgetLabel): void {
  const tab = screen.getByRole('tab', { name })
  if (tab.getAttribute('aria-selected') !== 'true') fireEvent.click(tab)
}

function openMenu(name: string): void {
  const trigger = screen.getByRole('button', { name })
  if (trigger.getAttribute('aria-expanded') !== 'true') fireEvent.click(trigger)
}

export const analyticsCounts: AnalyticsTotals = {
  requests: '12', inputTokens: '1000', outputTokens: '2000', cacheReadTokens: '3000',
  cacheWrite5mTokens: '300', cacheWrite1hTokens: '200', cacheWriteTokens: '500',
  tokens: '6500', costMicroCents: '123400000',
}

export function createAnalyticsReport(query: Partial<AnalyticsQuery> = {}, overrides: Partial<AnalyticsReport> = {}): AnalyticsReport {
  return {
    accountRef: query.accountRef ?? 'OPENCODE_API_KEY', source: 'fixture-identity',
    generatedAt: Date.UTC(2026, 10, 6, 12), period: query.range ?? '30d',
    range: { from: Date.UTC(2026, 10, 5), to: Date.UTC(2026, 10, 6, 12) }, timeZone: 'UTC',
    totals: { ...analyticsCounts },
    byDay: [{ day: '2026-11-05', ...analyticsCounts }, { day: '2026-11-06', ...analyticsCounts }],
    byModel: [{ provider: 'opencode-go', model: 'deepseek-v4.1-flash', ...analyticsCounts }],
    ...overrides,
  }
}

// Disable the freshness window for tests driving consecutive physical responses.
export function testUsageStore(
  readActive: () => Promise<GoUsage>,
  readAccount: (ref: string) => Promise<GoUsage> = () => readActive(),
) {
  return createSharedUsageStore({ readActive, readAccount }, 0)
}

export function readersOf(overrides: Partial<PageReaders> = {}): PageReaders {
  const usage = async (): Promise<GoUsage> => ({
    rolling: { percent: 0, status: 'ok', resetsAt: '2026-11-13T08:00:00Z' },
    weekly: { percent: 18, status: 'ok', resetsAt: '2026-11-16T00:00:00Z' },
    monthly: { percent: 21, status: 'ok', resetsAt: '2026-12-01T00:00:00Z' },
  })
  return {
    usageStore: testUsageStore(usage),
    readAnalytics: vi.fn(async (query: AnalyticsQuery) => createAnalyticsReport(query)),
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
  const state = pageStateOf(overrides.state)
  const actions: PageActions = {
    ...sectionActions(), t: translator(), getLocale: () => 'en-US', readers,
    loadAccounts: vi.fn(() => {
      for (const { apiKeyEnv } of state.accounts.entries) void readers?.usageStore?.readAccount(apiKeyEnv, true).catch(() => {})
    }),
    ...overrides.actions,
  }
  return {
    state,
    actions,
    locale: 'en-US',
    go: overrides.go ?? (() => {}),
  }
}

type PageShellFixture = PageShellProps & {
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
  return {
    useOpencodeGo: bindSnapshotSelector(store),
    ...view.actions,
    store,
  }
}
