// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { accountsOf, type GoModel, type GoModelCatalog, type GoUsage, type SubagentPoolStatus } from '../src/contracts.ts'
import { OpencodeGoSection, AccountsCard } from '../src/client/Section.tsx'
import { en } from '../src/client/presentation.ts'
import { OpencodeGoSectionController, type OpencodeGoSettings } from '../src/client/controller.ts'
import { bindSnapshotSelector, createConfigForm, defaultClientSettings, translator } from './support/client.tsx'
import { accountHarness } from './support/host.ts'

describe("model availability and picker visibility", () => {

  const controllers: OpencodeGoSectionController[] = []

  afterEach(() => {
    cleanup()
    for (const controller of controllers.splice(0)) controller.dispose()
  })

  const t = (key: keyof typeof en, params?: Record<string, unknown>): string =>
    Object.entries(params ?? {}).reduce((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), en[key])

  const models: readonly GoModel[] = [
    { id: 'alpha', name: 'Alpha' },
    { id: 'beta', name: 'Beta' },
    { id: 'old', name: 'Old', deprecated: true },
  ]

  async function mount(options: { value?: OpencodeGoSettings; writable?: boolean; catalog?: GoModelCatalog } = {}) {
    const host = createConfigForm<OpencodeGoSettings>()
    host.publish({ status: 'ready', writable: options.writable ?? true, value: { ...defaultClientSettings, ...(options.value ?? {}) }, base: {}, user: {} })

    const read = vi.fn(async () => ({ ok: true as const, value: options.catalog ?? { models, stale: false } }))
    const controller = new OpencodeGoSectionController(host.form, { remote: {
      credentials: { describe: async () => ({ ok: true, value: {} }) },
    } } as never, read)
    controllers.push(controller)
    const face = controller.inject()
    render(<OpencodeGoSection {...face} t={t} useOpencodeGo={bindSnapshotSelector(face.hooks.opencodeGo)} />)
    await act(async () => { await Promise.resolve() })
    return { host, read, snapshot: face.hooks.opencodeGo.getSnapshot }
  }

  /** Select the models tab the way a reader does, for the tests that read inside it. */
  async function openModels(): Promise<void> {
    await act(async () => { fireEvent.click(document.getElementById('opencode-go-tab-models') as HTMLElement) })
  }

  /** Tuning fields live on the advanced tab. */
  async function openAdvanced(): Promise<void> {
    await act(async () => { fireEvent.click(document.getElementById('opencode-go-tab-advanced') as HTMLElement) })
  }

  /** The shipped posture is folded; most of these tests read the list and its switches. */
  async function mountOpen(options: Parameters<typeof mount>[0] = {}) {
    const mounted = await mount(options)
    await openModels()
    return mounted
  }

  it('shows a mixed-listing warning while keeping valid models usable', async () => {
    const warning = 'Model listing ignored 1 of 3 rows with invalid model ids; the listing may be incomplete'
    const { snapshot } = await mountOpen({ catalog: { models, stale: false,
      sources: { go: { warning }, free: {} } } })
    expect(screen.getByRole('alert').textContent).toContain(warning)
    expect(toggle('Alpha').disabled).toBe(false)
    expect(snapshot().models).toMatchObject({ stale: false, count: 3 })
  })

  const toggle = (name: string): HTMLButtonElement => screen.getByRole('switch', { name: t('modelVisibleLabel', { name }) })

  const checked = (name: string) => toggle(name).getAttribute('aria-checked') === 'true'

  async function flip(name: string) { await act(async () => { fireEvent.click(toggle(name)) }) }

  async function refresh() { await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.modelsRefresh })) }) }

  function openBatchMenu(): void {
    const trigger = screen.getByRole('button', { name: en.modelsBatchMenuLabel })
    if (trigger.getAttribute('aria-expanded') !== 'true') fireEvent.click(trigger)
  }

  function openFilterSortMenu(): void {
    const trigger = screen.getByRole('button', { name: en.modelsFilterSortLabel })
    if (trigger.getAttribute('aria-expanded') !== 'true') fireEvent.click(trigger)
  }

  describe('per-model switches through the settings controller and component', () => {
    it('keeps invalid declarations disabled while a source refresh fails, then enables repaired models', async () => {
      const id = 'future-model', missing = { id, configurationMissing: true }
      const { read, host } = await mountOpen({ catalog: {
        models: [missing, ...models], stale: true, error: 'Go answered HTTP 503',
        sources: { go: { error: 'Go answered HTTP 503' }, free: { updatedAt: Date.now() } },
      } })
      expect(screen.getByRole('alert').textContent).toBe(en.modelsStale)
      expect(screen.getAllByText(en.configurationMissing).length).toBeGreaterThan(0)
      expect(toggle(id).disabled).toBe(true)
      expect(toggle('Alpha').disabled).toBe(false)
      await flip(id)
      expect(host.set).not.toHaveBeenCalled()
      const pending = Promise.withResolvers<{ ok: true; value: GoModelCatalog }>()
      read.mockImplementationOnce(() => pending.promise)
      await refresh()
      expect(screen.getByRole('status', { name: en.modelsRefreshing })).toBeTruthy()
      expect(screen.getByRole('alert').textContent).toBe(en.modelsStale)
      expect(screen.getByText('Go answered HTTP 503')).toBeTruthy()
      await act(async () => { pending.resolve({ ok: true, value: {
        models: [missing, ...models], stale: false, sources: { go: { updatedAt: Date.now() }, free: { updatedAt: Date.now() } },
      } }) })
      expect(screen.queryByRole('alert')).toBeNull()
      expect(toggle(id).disabled).toBe(true)
      read.mockResolvedValueOnce({ ok: true, value: {
        models: [{ id, name: 'Future Model' }, ...models], stale: false,
        sources: { go: { updatedAt: Date.now() }, free: { updatedAt: Date.now() } },
      } })
      await refresh()
      expect(screen.queryByText(en.configurationMissing)).toBeNull()
      expect(toggle('Future Model').disabled).toBe(false)
      expect(checked('Future Model')).toBe(true)
    })

    it('keeps the healthy Go view usable during a Free source outage and isolates empty-source diagnostics', async () => {
      const { read } = await mountOpen({ catalog: {
        models, stale: true, error: 'Free answered HTTP 503',
        sources: { go: { updatedAt: Date.now() }, free: { error: 'Free answered HTTP 503' } },
      } })
      expect(screen.queryByRole('alert')).toBeNull()
      expect(toggle('Alpha').disabled).toBe(false)
      fireEvent.click(screen.getByRole('tab', { name: en.modelsFreeTab }))
      expect(screen.getByRole('alert').textContent).toBe(en.modelsStale)
      expect(screen.getByText('Free answered HTTP 503')).toBeTruthy()
      expect(screen.queryByRole('switch', { name: t('modelVisibleLabel', { name: 'Alpha' }) })).toBeNull()
      read.mockResolvedValueOnce({ ok: true, value: { models, stale: false, sources: { go: {}, free: { updatedAt: Date.now() } } } })
      await refresh()
      expect(screen.queryByRole('alert')).toBeNull()
      expect(screen.getByText(en.modelsEmpty)).toBeTruthy()
    })

    it('carries independent source timestamps through the controller and clears stale diagnostics after recovery', async () => {
      const goTime = Date.UTC(2026, 8, 25, 10), freeTime = goTime - 60000
      const { read } = await mountOpen({ catalog: {
        models, stale: true, error: 'Free answered HTTP 503',
        sources: { go: { updatedAt: goTime }, free: { updatedAt: freeTime, error: 'HTTP 503' } },
      } })
      expect(screen.getByRole('status', { name: /Go model source: Up to date/ }).title).toContain(new Date(goTime).toLocaleString())
      expect(screen.queryByRole('status', { name: /Free model source:/ })).toBeNull()
      fireEvent.click(screen.getByRole('tab', { name: en.modelsFreeTab }))
      expect(screen.getByRole('status', { name: /Free model source: Refresh failed/ }).title).toContain(new Date(freeTime).toLocaleString())
      fireEvent.click(screen.getByRole('tab', { name: en.modelsGoTab }))
      read.mockRejectedValueOnce(new Error('Host unreachable'))
      await refresh()
      expect(screen.getByText('Host unreachable')).toBeTruthy()
      expect(screen.queryByRole('status', { name: /Go model source: Up to date/ })).toBeNull()
      read.mockResolvedValueOnce({ ok: true, value: { models, stale: false } })
      await refresh()
      expect(screen.queryByRole('alert')).toBeNull()
      expect(screen.queryByRole('status', { name: /Free model source: Refresh failed/ })).toBeNull()
      expect(toggle('Alpha').disabled).toBe(false)
    })

    it('keeps duplicate ids in separate tabs and persists Free switches without changing Go', async () => {
      const { host } = await mountOpen({ value: { modelVisibility: { same: false } }, catalog: { stale: false, models: [
        { id: 'same', name: 'Same Go', source: 'go' }, { id: 'same', name: 'Same Free', source: 'free' },
      ] } })
      expect(checked('Same Go')).toBe(false)
      expect(screen.queryByRole('switch', { name: t('modelVisibleLabel', { name: 'Same Free' }) })).toBeNull()
      const free = screen.getByRole('tab', { name: en.modelsFreeTab })
      fireEvent.keyDown(screen.getByRole('tab', { name: en.modelsGoTab }), { key: 'ArrowRight' })
      expect(document.activeElement).toBe(free)
      expect(free.getAttribute('aria-selected')).toBe('true')
      expect(checked('Same Free')).toBe(true)
      await flip('Same Free')
      expect(host.set).toHaveBeenLastCalledWith('modelVisibility', { same: false, 'dsh-opencode-free/same': false })
      fireEvent.click(screen.getByRole('tab', { name: en.modelsGoTab }))
      expect(checked('Same Go')).toBe(false)
    })

    it('writes capacities immediately and resets only the active source while preserving the other route', async () => {
      const { host, snapshot } = await mountOpen({ value: { modelLimits: {
        same: { contextWindow: 10000, maxTokens: 1000 }, 'dsh-opencode-free/same': { contextWindow: 20000, maxTokens: 2000 },
      } }, catalog: { stale: false, models: [
        { id: 'same', name: 'Same Go', source: 'go', contextWindow: 100000, maxTokens: 10000 },
        { id: 'same', name: 'Same Free', source: 'free', contextWindow: 200000, maxTokens: 20000 },
      ] } })
      expect(screen.getByRole<HTMLInputElement>('spinbutton', { name: t('limitsContextLabel', { name: 'Same Go' }) }).value).toBe('10000')
      fireEvent.click(screen.getByRole('tab', { name: en.modelsFreeTab }))
      const input = screen.getByRole('spinbutton', { name: t('limitsContextLabel', { name: 'Same Free' }) })
      fireEvent.change(input, { target: { value: '30000' } })
      // Typing alone writes nothing: the settled field is the write, with no Save gesture.
      expect(host.set).not.toHaveBeenCalled()
      expect(screen.queryByRole('button', { name: en.save })).toBeNull()
      fireEvent.blur(input)
      await act(async () => { await Promise.resolve() })
      expect(host.set).toHaveBeenLastCalledWith('modelLimits', { same: { contextWindow: 10000, maxTokens: 1000 },
        'dsh-opencode-free/same': { contextWindow: 30000, maxTokens: 2000 } })
      expect(snapshot().modelLimitDraft).toEqual({ same: { contextWindow: 10000, maxTokens: 1000 },
        'dsh-opencode-free/same': { contextWindow: 30000, maxTokens: 2000 } })
      expect(host.form.getSnapshot().value?.modelLimits?.['dsh-opencode-free/same']?.contextWindow).toBe(30000)

      openBatchMenu()
      fireEvent.click(screen.getByRole('button', { name: en.limitsResetAll }))
      await act(async () => { await Promise.resolve() })
      expect(snapshot().modelLimitDraft).toEqual({ same: { contextWindow: 10000, maxTokens: 1000 }, 'dsh-opencode-free/same': null })
      fireEvent.click(screen.getByRole('tab', { name: en.modelsGoTab }))
      expect(screen.getByRole<HTMLInputElement>('spinbutton', { name: t('limitsContextLabel', { name: 'Same Go' }) }).value).toBe('10000')
    })

    it('defaults normal models on and deprecated models off, applying each switch immediately', async () => {
      const { host, snapshot } = await mountOpen()
      expect(screen.queryByLabelText(en.keyLabel)).toBeNull()
      expect(checked('Alpha')).toBe(true)
      expect(checked('Beta')).toBe(true)
      expect(checked('Old')).toBe(false)
      expect(screen.queryByRole('checkbox')).toBeNull()
      // Model switches belong to the list; provider and sidebar settings have their own switches.
      expect(within(screen.getByRole('group', { name: en.modelsLabel })).getAllByRole('switch')).toHaveLength(3)

      await flip('Beta')
      expect(host.set).toHaveBeenLastCalledWith('modelVisibility', { beta: false })
      expect(checked('Beta')).toBe(false)
      expect(within(screen.getByRole('region', { name: en.modelDetails })).getByRole('heading').textContent).toBe('Alpha')
      await flip('Old')
      expect(host.set).toHaveBeenLastCalledWith('modelVisibility', { beta: false, old: true })
      expect(checked('Old')).toBe(true)
      expect(snapshot().dirty).toBe(false)
      // The models tab writes immediately, so it carries no Save/Discard gesture.
      expect(screen.queryByRole('button', { name: en.save })).toBeNull()
      expect(screen.queryByRole('button', { name: en.discard })).toBeNull()
    })

    it('keeps the model list clean and shows each model\'s gateway tariff in the parameter card', async () => {
      const money = (rate: number): string => new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD',
        currencyDisplay: 'narrowSymbol', minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(rate)
      const tier = { inputTokensAbove: 200000, input: 2, output: 8, cacheRead: 0.2, cacheWrite: 0 }
      const priced: GoModel = { id: 'priced', name: 'Priced', price: {
        input: 1, output: 4, cacheRead: 0.1, cacheWrite: 0, multipliers: true, tiers: [tier] } }
      const free: GoModel = { id: 'free-model', name: 'Free Model', source: 'free',
        price: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }
      await mountOpen({ catalog: { models: [priced, free, { id: 'bare', name: 'Bare' }], stale: false } })

      const list = screen.getByRole('group', { name: en.modelsLabel })
      expect(within(list).getByRole('button', { name: /^Priced$/ }).textContent).not.toContain('$')
      expect(within(list).getByRole('button', { name: /^Bare$/ }).textContent).not.toContain('$')
      const card = within(screen.getByRole('region', { name: en.modelDetails }))
      expect(card.getByText(`${t('priceInput')} ${money(1)} · ${t('priceOutput')} ${money(4)} · ${t('priceCacheRead')} ${money(0.1)}`)).toBeTruthy()
      expect(card.getByText(t('priceTier', { context: new Intl.NumberFormat(undefined).format(tier.inputTokensAbove),
        rates: `${t('priceInput')} ${money(2)} · ${t('priceOutput')} ${money(8)} · ${t('priceCacheRead')} ${money(0.2)}` }))).toBeTruthy()
      expect(card.getByText(en.priceMultiplier)).toBeTruthy()

      // A model the gateway does not price says so instead of claiming a rate.
      await act(async () => { fireEvent.click(within(list).getByRole('button', { name: /^Bare$/ })) })
      expect(card.getByText(en.priceUnpublished)).toBeTruthy()

      await act(async () => { fireEvent.click(screen.getByRole('tab', { name: en.modelsFreeTab })) })
      const freeList = screen.getByRole('group', { name: en.modelsLabel })
      expect(within(freeList).queryByText(en.priceFree)).toBeNull()
      const freeCard = within(screen.getByRole('region', { name: en.modelDetails }))
      expect(freeCard.getByText(en.priceFree)).toBeTruthy()
    })

    it('renders 5h/weekly/monthly full-capacity request estimates, peak-hour note and active account plan in model details', async () => {
      const deepseek: GoModel = {
        id: 'deepseek-v4-pro',
        name: 'DeepSeek V4 Pro',
        source: 'go',
        price: { input: 0.66, output: 1.98, cacheRead: 0.022, cacheWrite: 0, multipliers: true },
        goMonthlyUsage: { go: 15, 'go-plus': 60, 'go-teams': 20 },
        pricingMultipliers: [{
          when: { utc_days: { in: ['mon'] }, utc_hours: { gte: '01:00', lt: '04:00' } },
          factor: 2,
        }],
      }
      // Pin an off-peak instant: the tariff below doubles from 01:00 to 04:00 UTC on Mondays,
      // so an unpinned clock flips the expected 8.40x badge to 16.8x inside that window.
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(Date.parse('2026-11-16T00:59:30Z')) // Monday 00:59:30 UTC (off-peak).
      try {
        const { host } = await mountOpen({
          value: {
            apiKeyEnv: 'ACCOUNT_A',
            accounts: [{ id: 'a', name: 'Primary', apiKeyEnv: 'ACCOUNT_A', plan: 'go' }],
          },
          catalog: { models: [deepseek], stale: false },
        })
        const list = screen.getByRole('group', { name: en.modelsLabel })
        const rowButton = within(list).getByRole('button', { name: /^DeepSeek V4 Pro\b/ })
        expect(rowButton.textContent).toContain('8.40×')
        // Multiplier badge relies solely on the Host Tooltip without a duplicate native title.
        expect(rowButton.querySelector('[class*="modelMultiplier"]')?.getAttribute('title')).toBeNull()

        const card = within(screen.getByRole('region', { name: en.modelDetails }))
        expect(card.getByText(en.quotaEstimateLabel)).toBeTruthy()
        expect(card.getByText(t('quotaPlanCap', { plan: en['goPlan_go'], monthly: '$15' }))).toBeTruthy()
        expect(card.getByText(en.usage_rolling)).toBeTruthy()
        expect(card.getByText(en.usage_weekly)).toBeTruthy()
        expect(card.getByText(en.usage_monthly)).toBeTruthy()
        expect(card.getByText('~1,190')).toBeTruthy()
        expect(card.getByText('~2,977')).toBeTruthy()
        expect(card.getByText('~5,954')).toBeTruthy()
        expect(card.getByText(en.quotaPeakDoubleNote)).toBeTruthy()
        expect(card.getByRole('button', { name: en.quotaBasisNote })).toBeTruthy()
        expect(card.queryByText(en.quotaBasisNote)).toBeNull()
        // Subscription tier selection belongs in AccountsCard, not the Models tab.
        expect(screen.queryByRole('group', { name: en.goPlanLabel })).toBeNull()

        // Updating the active account's plan reflects immediately in the Models tab and list multiplier.
        await act(async () => {
          host.publish({
            value: {
              apiKeyEnv: 'ACCOUNT_A',
              accounts: [{ id: 'a', name: 'Primary', apiKeyEnv: 'ACCOUNT_A', plan: 'go-plus' }],
            },
          })
        })
        expect(rowButton.textContent).toContain('2.10×')
        expect(card.getByText(t('quotaPlanCap', { plan: en['goPlan_go-plus'], monthly: '$60' }))).toBeTruthy()
        expect(card.getByText('~4,763')).toBeTruthy()
        expect(card.getByText('~11,909')).toBeTruthy()
        expect(card.getByText('~23,818')).toBeTruthy()
      } finally {
        vi.useRealTimers()
      }
    })

    it('shows Free badge in Go catalog, hides missing monthly_usage, and refreshes peak transitions in the list', async () => {
      vi.useFakeTimers()
      try {
        vi.setSystemTime(Date.parse('2026-11-16T00:59:30Z')) // 30s before Monday 01:00 UTC peak
        const paidPeak: GoModel = {
          id: 'deepseek-v4-pro',
          name: 'DeepSeek V4 Pro',
          source: 'go',
          price: { input: 0.66, output: 1.98, cacheRead: 0.022, cacheWrite: 0, multipliers: true },
          goMonthlyUsage: { go: 15, 'go-plus': 60, 'go-teams': 20 },
          pricingMultipliers: [{
            when: { utc_days: { in: ['mon'] }, utc_hours: { gte: '01:00', lt: '04:00' } },
            factor: 2,
          }],
        }
        const goFree: GoModel = {
          id: 'beam-free',
          name: 'Beam Free',
          source: 'go',
          price: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        }
        const noUsage: GoModel = {
          id: 'unmetered',
          name: 'Unmetered',
          source: 'go',
          price: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0 },
        }
        await mountOpen({ catalog: { models: [paidPeak, goFree, noUsage], stale: false } })
        const list = screen.getByRole('group', { name: en.modelsLabel })
        const proBtn = within(list).getByRole('button', { name: /^DeepSeek V4 Pro\b/ })
        expect(proBtn.textContent).toContain('8.40×')
        expect(proBtn.querySelector('[data-tone="normal"]')).toBeTruthy()

        const freeBtn = within(list).getByRole('button', { name: /^Beam Free\b/ })
        expect(freeBtn.textContent).toContain(en.modelMultiplierFreeBadge)
        expect(freeBtn.querySelector('[data-tone="free"]')).toBeTruthy()

        // Missing goMonthlyUsage renders no multiplier at all.
        expect(within(list).getByRole('button', { name: /^Unmetered$/ })).toBeTruthy()

        // Crossing 01:00 UTC updates the row immediately to peak (16.8×, amber tone).
        await act(async () => { await vi.advanceTimersByTimeAsync(31_000) })
        expect(proBtn.textContent).toContain('16.8×')
        expect(proBtn.querySelector('[data-tone="peak"]')).toBeTruthy()
      } finally {
        vi.useRealTimers()
      }
    })

    it('preserves unrelated advanced drafts and committed switch values when a write fails', async () => {
      const { host, snapshot } = await mountOpen()
      await openAdvanced()
      fireEvent.change(screen.getByLabelText(en.refreshMinutesLabel), { target: { value: '30' } })
      await openModels()
      await flip('Old')
      expect(snapshot().dirty).toBe(true)
      host.set.mockRejectedValueOnce(new Error('write refused'))
      await flip('Old')
      expect(checked('Old')).toBe(true)
      expect(screen.getByRole('alert').textContent).toBe(en.pickerFailed)
      // The staged tuning draft survives the trip between tabs and the failed write.
      await openAdvanced()
      expect(screen.getByLabelText(en.refreshMinutesLabel)).toHaveProperty('value', '30')
      fireEvent.click(screen.getByRole('button', { name: en.discard }))
      expect(snapshot().dirty).toBe(false)
      await openModels()
      expect(checked('Old')).toBe(true)
    })

    it('preserves absent overrides and applies defaults to newly discovered models', async () => {
      const { host, read } = await mountOpen({ value: { modelVisibility: { missing: false, old: true } } })
      await flip('Beta')
      read.mockResolvedValueOnce({ ok: true, value: { models: [...models, { id: 'new', name: 'New' }, { id: 'older', name: 'Older', deprecated: true }], stale: false } })
      await refresh()
      expect(checked('New')).toBe(true)
      expect(checked('Older')).toBe(false)
      expect(checked('Old')).toBe(true)
      expect(checked('Beta')).toBe(false)
      expect(host.form.getSnapshot().value?.modelVisibility).toEqual({ missing: false, old: true, beta: false })
    })

    it('disables switches while a write is pending and for a read-only profile', async () => {
      const { host } = await mountOpen()
      let finish!: (accepted: boolean) => void
      host.set.mockImplementationOnce(() => new Promise<boolean>(resolve => { finish = resolve }))
      await act(async () => { fireEvent.click(toggle('Alpha')) })
      expect(toggle('Alpha').disabled).toBe(true)
      expect(toggle('Old').disabled).toBe(true)
      // The provider switch lives on the overview tab and shares the pending latch;
      // the sidebar-entry opt-in is another switch in the same window.
      await act(async () => { fireEvent.click(document.getElementById('opencode-go-tab-overview') as HTMLElement) })
      expect(screen.getByRole<HTMLButtonElement>('switch', { name: en.enabledLabel }).disabled).toBe(true)
      expect(screen.getByRole<HTMLButtonElement>('switch', { name: en.sidebarEntryLabel }).disabled).toBe(true)
      await act(async () => { finish(false) })
      await openModels()
      expect(checked('Alpha')).toBe(true) // unacknowledged write did not change the switch
      expect(screen.getByRole('alert').textContent).toBe(en.pickerFailed)
      await act(async () => { host.publish({ writable: false }) })
      expect(toggle('Beta').disabled).toBe(true)
    })

    it('keeps the catalog and switches visible during refresh and after a transport failure', async () => {
      const { read, snapshot } = await mountOpen()
      let reject!: (error: Error) => void
      read.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail }))
      fireEvent.click(screen.getByRole('button', { name: en.modelsRefresh }))
      expect(snapshot().models).toMatchObject({ status: 'ready', refreshing: true })
      expect(screen.getByRole('status', { name: en.modelsRefreshing })).toBeTruthy()
      expect(toggle('Beta').disabled).toBe(false)
      await act(async () => { reject(new Error('request timed out')) })
      expect(snapshot().models).toMatchObject({ status: 'ready', stale: true, count: 3, message: 'request timed out' })
      expect(screen.getByRole('alert').textContent).toBe(en.modelsStale)
      expect(checked('Beta')).toBe(true)
      await flip('Old')
      expect(checked('Old')).toBe(true)
      await refresh()
      expect(screen.queryByText(en.modelsStale)).toBeNull()
    })

    it('shows the Host cached list on first opening after a timeout and clears it on a confirmed empty catalog', async () => {
      const { read } = await mountOpen({ catalog: { models, stale: true, error: 'request timed out' } })
      expect(screen.getByRole('alert').textContent).toBe(en.modelsStale)
      expect(checked('Alpha')).toBe(true)
      expect(screen.getByText('request timed out')).toBeTruthy()
      read.mockResolvedValueOnce({ ok: true, value: { models: [], stale: false } })
      await refresh()
      expect(screen.getByText(en.modelsEmpty)).toBeTruthy()
      expect(screen.queryByRole('switch', { name: t('modelVisibleLabel', { name: 'Alpha' }) })).toBeNull()
    })
    it('drops the previous gateway cache when the endpoint changes, including late responses', async () => {
      const { host, read, snapshot } = await mountOpen()
      let finishOld!: (value: { ok: true; value: GoModelCatalog }) => void
      read.mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve }))
      fireEvent.click(screen.getByRole('button', { name: en.modelsRefresh }))
      read.mockResolvedValueOnce({ ok: true, value: { models: [], stale: true, error: 'new gateway unavailable' } })
      await act(async () => { host.publish({ value: { baseURL: 'https://new-gateway.invalid/v1' } }) })
      expect(snapshot().models).toEqual({ status: 'failed', message: 'new gateway unavailable' })
      await act(async () => { finishOld({ ok: true, value: { models, stale: false } }) })
      expect(snapshot().models.status).toBe('failed')
      expect(screen.queryByRole('switch', { name: t('modelVisibleLabel', { name: 'Alpha' }) })).toBeNull()
    })

    it('marks missing configuration and prevents enabling it even with a saved true override', async () => {
      const missing = { id: 'missing-model', name: 'missing-model', configurationMissing: true }
      const { host, read } = await mountOpen({
        value: { modelVisibility: { 'missing-model': true } },
        catalog: { models: [missing], stale: false },
      })
      expect(toggle('missing-model').disabled).toBe(true)
      expect(checked('missing-model')).toBe(false)
      expect(screen.getAllByText('Configuration missing').length).toBeGreaterThan(0)
      const details = screen.getByRole('region', { name: en.modelDetails })
      expect(within(details).getByRole('heading').textContent).toBe('missing-model')
      expect(within(details).queryByRole('spinbutton')).toBeNull()
      await flip('missing-model')
      expect(host.set).not.toHaveBeenCalled()

      read.mockResolvedValueOnce({ ok: true, value: { models: [{ id: 'missing-model', name: 'Ready model', contextWindow: 100000, maxTokens: 4096 }], stale: false } })
      await refresh()
      expect(toggle('Ready model').disabled).toBe(false)
      expect(checked('Ready model')).toBe(true)
      expect(screen.queryByText('Configuration missing')).toBeNull()
    })

    it('carries a refused provider-switch write while the model card is still folded', async () => {
      const { host } = await mount()
      host.set.mockRejectedValueOnce(new Error('write refused'))
      // The switch that can fail on its own lives in the connection card, above
      // the fold: its refusal has to reach the reader without opening the list,
      // and it must not be reported as a model-visibility failure.
      await act(async () => { fireEvent.click(screen.getByRole('switch', { name: en.enabledLabel })) })
      expect(screen.getByRole('alert').textContent).toBe(en.enabledFailed)
      expect(screen.queryByText(en.pickerFailed)).toBeNull()
      expect(document.getElementById('opencode-go-models')).toBeNull()
    })

    it('marks the models tab when the listing is stale, and reports it inside', async () => {
      await mount({ catalog: { models, stale: true, error: 'request timed out' } })
      // The overview stays quiet; the tab carries the mark and the detail lives inside.
      expect(screen.getByRole('tab', { name: en.settingsTabModels }).hasAttribute('data-marked')).toBe(true)
      expect(document.getElementById('opencode-go-models')).toBeNull()
      await openModels()
      expect(screen.getByRole('alert').textContent).toBe(en.modelsStale)
      expect(screen.getByText('request timed out')).toBeTruthy()
    })

    it('enables and disables all configurable models in the current view (including deprecated) in one write', async () => {
      const missing = { id: 'missing-model', name: 'Missing', configurationMissing: true }
      const { host } = await mountOpen({ catalog: { models: [missing, ...models], stale: false } })
      const batchButtons = () => {
        openBatchMenu()
        return {
          enableAll: screen.getByRole<HTMLButtonElement>('button', { name: en.modelsEnableAll }),
          disableAll: screen.getByRole<HTMLButtonElement>('button', { name: en.modelsDisableAll }),
        }
      }

      // Initially Alpha & Beta are on, Old (deprecated) is off, Missing is unconfigurable.
      expect(batchButtons().enableAll.disabled).toBe(false)
      expect(batchButtons().disableAll.disabled).toBe(false)

      const firstEnable = batchButtons().enableAll
      await act(async () => { fireEvent.click(firstEnable) })
      expect(host.set).toHaveBeenCalledTimes(1)
      expect(host.set).toHaveBeenLastCalledWith('modelVisibility', { alpha: true, beta: true, old: true })
      expect(checked('Alpha')).toBe(true)
      expect(checked('Beta')).toBe(true)
      expect(checked('Old')).toBe(true)
      expect(checked('Missing')).toBe(false)
      expect(batchButtons().enableAll.disabled).toBe(true)
      expect(batchButtons().disableAll.disabled).toBe(false)

      const firstDisable = batchButtons().disableAll
      await act(async () => { fireEvent.click(firstDisable) })
      expect(host.set).toHaveBeenCalledTimes(2)
      expect(host.set).toHaveBeenLastCalledWith('modelVisibility', { alpha: false, beta: false, old: false })
      expect(checked('Alpha')).toBe(false)
      expect(checked('Beta')).toBe(false)
      expect(checked('Old')).toBe(false)
      expect(checked('Missing')).toBe(false)
      expect(batchButtons().enableAll.disabled).toBe(false)
      expect(batchButtons().disableAll.disabled).toBe(true)
    })

    it('scopes batch enable/disable to the active search query, filter tab, and source tab', async () => {
      const { host } = await mountOpen({
        value: { modelVisibility: { alpha: true, beta: false, old: false } },
        catalog: {
          stale: false,
          models: [...models, { id: 'free-one', name: 'Free One', source: 'free' }],
        },
      })
      const batchButtons = () => {
        openBatchMenu()
        return {
          enableAll: screen.getByRole<HTMLButtonElement>('button', { name: en.modelsEnableAll }),
          disableAll: screen.getByRole<HTMLButtonElement>('button', { name: en.modelsDisableAll }),
        }
      }

      // Narrow by search query: only Beta matches; Alpha, Old and Free One stay untouched.
      fireEvent.change(screen.getByLabelText(en.limitsFilterLabel), { target: { value: 'beta' } })
      expect(batchButtons().enableAll.disabled).toBe(false)
      expect(batchButtons().disableAll.disabled).toBe(true)
      const betaEnable = batchButtons().enableAll
      await act(async () => { fireEvent.click(betaEnable) })
      expect(host.set).toHaveBeenLastCalledWith('modelVisibility', { alpha: true, beta: true, old: false })

      // Narrow to Deprecated filter: only Old matches.
      fireEvent.change(screen.getByLabelText(en.limitsFilterLabel), { target: { value: '' } })
      openFilterSortMenu()
      fireEvent.click(screen.getByRole('button', { name: new RegExp(en.filterDeprecated + '\\s*1') }))
      expect(batchButtons().enableAll.disabled).toBe(false)
      expect(batchButtons().disableAll.disabled).toBe(true)
      const oldEnable = batchButtons().enableAll
      await act(async () => { fireEvent.click(oldEnable) })
      expect(host.set).toHaveBeenLastCalledWith('modelVisibility', { alpha: true, beta: true, old: true })

      // Empty search view disables both batch buttons.
      fireEvent.change(screen.getByLabelText(en.limitsFilterLabel), { target: { value: 'does-not-exist' } })
      expect(batchButtons().enableAll.disabled).toBe(true)
      expect(batchButtons().disableAll.disabled).toBe(true)

      // Free tab scopes strictly to Free models without touching Go visibility.
      fireEvent.click(screen.getByRole('tab', { name: en.modelsFreeTab }))
      const freeDisable = batchButtons().disableAll
      await act(async () => { fireEvent.click(freeDisable) })
      expect(host.set).toHaveBeenLastCalledWith('modelVisibility', {
        alpha: true, beta: true, old: true, 'dsh-opencode-free/free-one': false,
      })
    })

    it('disables batch buttons while a write is pending, when read-only, or when only configurationMissing models exist', async () => {
      await mountOpen({ catalog: { models: [{ id: 'm', name: 'Missing', configurationMissing: true }], stale: false } })
      openBatchMenu()
      expect(screen.getByRole<HTMLButtonElement>('button', { name: en.modelsEnableAll }).disabled).toBe(true)
      expect(screen.getByRole<HTMLButtonElement>('button', { name: en.modelsDisableAll }).disabled).toBe(true)

      cleanup()
      const next = await mountOpen()
      const applySet = next.host.set.getMockImplementation()!
      let finish!: (accepted: boolean) => void
      next.host.set.mockImplementationOnce((field, value) => new Promise<boolean>(resolve => {
        finish = accepted => {
          if (accepted) void applySet(field, value).then(resolve)
          else resolve(false)
        }
      }))
      openBatchMenu()
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.modelsDisableAll })) })
      openBatchMenu()
      expect(screen.getByRole<HTMLButtonElement>('button', { name: en.modelsEnableAll }).disabled).toBe(true)
      expect(screen.getByRole<HTMLButtonElement>('button', { name: en.modelsDisableAll }).disabled).toBe(true)
      await act(async () => { finish(true) })
      expect(screen.getByRole<HTMLButtonElement>('button', { name: en.modelsEnableAll }).disabled).toBe(false)
      expect(screen.getByRole<HTMLButtonElement>('button', { name: en.modelsDisableAll }).disabled).toBe(true)

      await act(async () => { next.host.publish({ writable: false }) })
      expect(screen.getByRole<HTMLButtonElement>('button', { name: en.modelsEnableAll }).disabled).toBe(true)
      expect(screen.getByRole<HTMLButtonElement>('button', { name: en.modelsDisableAll }).disabled).toBe(true)
    })

    it('renders the Free disabled guidance card and enables + refreshes in one click', async () => {
      const { host, read } = await mountOpen({
        value: { freeEnabled: false },
        catalog: { models, stale: false, sources: { go: { updatedAt: Date.now() }, free: {} } },
      })
      fireEvent.click(screen.getByRole('tab', { name: en.modelsFreeTab }))
      expect(screen.getByText(en.modelsFreeDisabledTitle)).toBeTruthy()
      expect(screen.queryByText(en.modelsEmpty)).toBeNull()
      read.mockResolvedValueOnce({
        ok: true,
        value: {
          models: [...models, { id: 'free-chat', name: 'Free Chat', source: 'free' }],
          stale: false,
          sources: { go: { updatedAt: Date.now() }, free: { updatedAt: Date.now() } },
        },
      })
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.modelsFreeEnableAction })) })
      expect(host.set).toHaveBeenCalledWith('freeEnabled', true)
      expect(screen.getByRole('switch', { name: t('modelVisibleLabel', { name: 'Free Chat' }) })).toBeTruthy()
    })

    it('supports enabled/disabled filters, sorting, undo for batch toggles, upstream modality states, workload/plan estimate switchers and quick budget chips', async () => {
      const richModels: GoModel[] = [
        {
          id: 'small-fast', name: 'Small Fast', contextWindow: 64_000, maxTokens: 16_384, releaseDate: '2026-09-01',
          inputModalities: ['text', 'image', 'pdf'],
          price: { input: 0.5, output: 1.5, cacheRead: 0.05, cacheWrite: 0 },
          goMonthlyUsage: { go: 15, 'go-plus': 60, 'go-teams': 20 },
          reasoningBudget: { min: 1024, max: 16384 },
        },
        {
          id: 'big-pro', name: 'Big Pro', contextWindow: 256_000, maxTokens: 32_768, releaseDate: '2026-10-01',
          price: { input: 2, output: 6, cacheRead: 0.2, cacheWrite: 0 },
          goMonthlyUsage: { go: 15, 'go-plus': 60, 'go-teams': 20 },
        },
        { id: 'old', name: 'Old', deprecated: true, contextWindow: 32_000, releaseDate: '2025-01-01' },
      ]
      const { host } = await mountOpen({ catalog: { models: richModels, stale: false } })

      // Enabled/Disabled filter buttons
      fireEvent.click(screen.getByRole('button', { name: new RegExp(en.filterDisabled + ' 1') }))
      expect(within(screen.getByRole('group', { name: en.modelsLabel })).getAllByRole('button').map(b => b.textContent)).toEqual([expect.stringContaining('Old')])
      fireEvent.click(screen.getByRole('button', { name: new RegExp(en.filterAll + ' 3') }))

      // Sort by context window descending puts Big Pro first
      openFilterSortMenu()
      fireEvent.click(screen.getByRole('button', { name: en.modelSortContext }))
      const sortedNames = within(screen.getByRole('group', { name: en.modelsLabel })).getAllByRole('button').map(b => b.textContent)
      expect(sortedNames[0]).toContain('Big Pro')

      // Batch Enable all enables only Old (1 changed), and Undo restores Old back to disabled
      openBatchMenu()
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.modelsEnableAll })) })
      expect(screen.getByText(t('modelsBatchEnabled', { count: 1 }))).toBeTruthy()
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.modelsBatchUndo })) })
      expect(host.set).toHaveBeenLastCalledWith('modelVisibility', { 'small-fast': true, 'big-pro': true, old: false })

      // Select Small Fast to check 3-state modalities, workload/plan estimate switchers and quick budget chips
      fireEvent.click(within(screen.getByRole('group', { name: en.modelsLabel })).getByRole('button', { name: /Small Fast/ }))
      const details = screen.getByRole('region', { name: en.modelDetails })
      expect(details.querySelector('[data-state="upstream"]')?.textContent).toBe(en.modalityPdf)
      expect(details.querySelectorAll('[data-state="forwarded"]').length).toBe(2)

      // Switch workload profile to Light Q&A and preview plan to Go Plus
      fireEvent.click(within(details).getByRole('button', { name: en.quotaProfile_chat }))
      expect(within(details).getByRole('button', { name: en.quotaBasisNote_chat })).toBeTruthy()
      fireEvent.click(within(details).getByRole('button', { name: en['goPlan_go-plus'] }))
      expect(details.textContent).toContain('$60/mo cap')

      // Quick budget preset chip adds 4096 in one click
      fireEvent.click(within(details).getByRole('button', { name: '+4K' }))
      await act(async () => { await Promise.resolve() })
      expect(host.set).toHaveBeenLastCalledWith('modelLimits', { 'small-fast': { thinkingBudgets: [4096] } })

      // Capacity commit flashes ✓ Saved
      const ctxInput = within(details).getByRole('spinbutton', { name: t('limitsContextLabel', { name: 'Small Fast' }) })
      fireEvent.change(ctxInput, { target: { value: '128000' } })
      fireEvent.blur(ctxInput)
      expect(within(details).getByText(`✓ ${en.capacitySaved}`)).toBeTruthy()
    })

  })
})

describe("account cards, quota rows and ordering", () => {

  const controllers: OpencodeGoSectionController[] = []

  afterEach(() => { for (const controller of controllers.splice(0)) controller.dispose() })

  const accounts = [{ id: 'a', name: 'Primary', apiKeyEnv: 'ACCOUNT_A' }, { id: 'b', name: 'Backup', apiKeyEnv: 'ACCOUNT_B' }]

  const window = { status: 'ok' as const, percent: 10, resetsAt: '2026-10-03T00:00:00Z' }

  const usage = (source: string, percent = 10): GoUsage => ({ source, rolling: { ...window, percent }, weekly: window, monthly: window })

  const t = translator()

  function setup(value: OpencodeGoSettings = { accounts, apiKeyEnv: 'ACCOUNT_A' }) {
    const server = accountHarness(value)
    const host = createConfigForm<OpencodeGoSettings>(server.value())
    server.secrets.set('ACCOUNT_A', 'secret-a'); server.secrets.set('ACCOUNT_B', 'secret-b')
    const commit = server.settings.mutate.getMockImplementation()!
    server.settings.mutate.mockImplementation(async (...args) => {
      await commit(...args)
      host.publish({ value: server.value(), user: server.value(), revision: server.revision() })
    })
    const credentials = {
      describe: vi.fn(async (refs: string[]) => ({ ok: true as const, value: Object.fromEntries(refs.map(ref => [ref, { configured: server.secrets.has(ref), writable: server.writable.get(ref) !== false }])) })),
    }
    const read = vi.fn(async (ref: string) => usage(ref))
    const execute = vi.fn(command => server.manager.execute(command))
    const readPool = vi.fn(async (): Promise<{ ok: true; value: SubagentPoolStatus }> => {
      const config = server.value()
      server.health.reconcile(config)
      for (const { apiKeyEnv: ref } of accountsOf(config)) {
        const key = server.secrets.get(ref)
        server.health.publish(ref, server.health.version(ref), key ? { key } : 'unavailable')
      }
      return { ok: true, value: server.manager.subagentPool() }
    })
    const controller = new OpencodeGoSectionController(host.form, { remote: { credentials } } as never,
      async () => ({ ok: true, value: { models: [], stale: false } }), read, execute, readPool)
    controllers.push(controller)
    return { host, server, credentials, secrets: server.secrets, read, readPool, execute, controller, actions: controller.accountActions() }
  }

  function mountAccounts(fixture: ReturnType<typeof setup>) {
    const useSnapshot = bindSnapshotSelector(fixture.controller.inject().hooks.opencodeGo)
    function LiveAccounts() {
      const snapshot = useSnapshot(state => state)
      return <AccountsCard defaultOpen state={snapshot.accounts} actions={fixture.actions} writable={snapshot.writable} t={t} />
    }
    return render(<LiveAccounts />)
  }

  it('enables subagent assignment in one step by auto-selecting eligible accounts, manages participation in the embedded pool only, and preserves default choice when excluded', async () => {
    const fixture = setup()
    mountAccounts(fixture)
    const assignment = screen.getByRole<HTMLButtonElement>('switch', { name: en.subagentAutoAssign })
    const fallback = screen.getByRole('switch', { name: en.accountAutoSwitch })
    await waitFor(() => expect(assignment.disabled).toBe(false))
    expect(assignment.getAttribute('aria-checked')).toBe('false')
    await act(async () => fireEvent.click(fallback))
    expect(fixture.server.value()).toMatchObject({ autoSwitch: true, autoAssignSubagents: false })

    // Per-account expanded details never render a duplicate participation checkbox.
    for (const name of ['Primary', 'Backup']) fireEvent.click(screen.getByRole('button', { name: t('accountsDetails', { name }) }))
    expect(screen.queryByRole('checkbox', { name: en.subagentPoolInclude })).toBeNull()
    expect(document.querySelector('[data-account-participation]')).toBeNull()

    // Turning on subagent assignment with 0 selected auto-opts in all eligible accounts (1A).
    await act(async () => fireEvent.click(assignment))
    expect(assignment.getAttribute('aria-checked')).toBe('true')
    const subagentCard = document.querySelector('[data-account-policy="subagent"]') as HTMLElement
    const panel = within(subagentCard).getByRole('region', { name: en.subagentPoolPanelTitle })
    const primaryChip = panel.querySelector<HTMLButtonElement>('[data-account-pool-chip="ACCOUNT_A"]')!
    const backupChip = panel.querySelector<HTMLButtonElement>('[data-account-pool-chip="ACCOUNT_B"]')!
    expect(primaryChip.getAttribute('aria-pressed')).toBe('true')
    expect(backupChip.getAttribute('aria-pressed')).toBe('true')
    expect(within(panel).getByText(t('subagentPoolCount', { count: 2 }))).toBeTruthy()
    expect(fixture.server.value().apiKeyEnv).toBe('ACCOUNT_A')

    // Excluding default keeps its saved participation choice while reducing eligible count to 1.
    await act(async () => fireEvent.click(within(panel).getByRole('checkbox', { name: en.subagentPoolExcludeDefault })))
    expect(primaryChip.getAttribute('aria-pressed')).toBe('true')
    expect(primaryChip.getAttribute('data-excluded')).toBe('true')
    expect(within(panel).getByText(t('subagentPoolCount', { count: 1 }))).toBeTruthy()
    expect(fixture.server.value()).toMatchObject({ autoSwitch: true, autoAssignSubagents: true, excludeDefaultFromSubagentPool: true })
  })

  it('places Add account in its own list footer row and nests the pool panel inside the subagent card once enabled', async () => {
    const fixture = setup({ apiKeyEnv: 'ACCOUNT_A', autoSwitch: true,
      accounts: [{ ...accounts[0]!, participateInSubagentPool: true }, accounts[1]!] })
    mountAccounts(fixture)
    const assignment = screen.getByRole<HTMLButtonElement>('switch', { name: en.subagentAutoAssign })
    await waitFor(() => expect(assignment.disabled).toBe(false))
    const addActions = document.querySelector('[data-account-foot-actions]') as HTMLElement
    const footer = document.querySelector('[data-accounts-foot]') as HTMLElement
    const cards = Array.from(footer.querySelectorAll<HTMLElement>('[data-account-policy]'))
    expect(footer.contains(addActions)).toBe(false)
    expect(within(addActions).getByRole('button', { name: en.accountAdd })).toBeTruthy()
    expect(cards.map(card => card.getAttribute('data-account-policy'))).toEqual(['failover', 'subagent'])
    expect(within(cards[0]!).getByRole('heading', { name: en.accountPoliciesFailover })).toBeTruthy()
    expect(within(cards[1]!).getByRole('heading', { name: en.accountPoliciesSubagent })).toBeTruthy()
    expect(within(cards[0]!).getByRole('switch', { name: en.accountAutoSwitch })).toBeTruthy()
    expect(within(cards[1]!).getByRole('switch', { name: en.subagentAutoAssign })).toBeTruthy()
    expect(within(cards[0]!).getByText(en.failoverActiveHint)).toBeTruthy()
    expect(document.querySelector('[data-account-pool-panel]')).toBeNull()
    expect(within(cards[1]!).queryByRole('checkbox')).toBeNull()
    expect(cards[1]!.querySelector('[data-account-pool-count]')).toBeNull()

    await act(async () => fireEvent.click(assignment))
    const panel = within(cards[1]!).getByRole('region', { name: en.subagentPoolPanelTitle })
    expect(panel.hasAttribute('data-account-pool-panel')).toBe(true)
    const exclude = within(panel).getByRole<HTMLInputElement>('checkbox', { name: en.subagentPoolExcludeDefault })
    expect(exclude).toBeTruthy()
    expect(panel.querySelector('[data-account-pool-count]')?.textContent).toBe(t('subagentPoolCount', { count: 1 }))
    await act(async () => fireEvent.click(exclude))
    expect(within(cards[1]!).getByRole('status').textContent).toBe(`${en.subagentPoolPaused} · ${en.subagentPoolNeedsSelection}`)
    // One-click select all restores eligible backup participation without expanding rows.
    await act(async () => fireEvent.click(within(panel).getByRole('button', { name: en.subagentPoolSelectAll })))
    expect(panel.querySelector('[data-account-pool-count]')?.textContent).toBe(t('subagentPoolCount', { count: 1 }))

    await act(async () => fireEvent.click(assignment))
    expect(document.querySelector('[data-account-pool-panel]')).toBeNull()
  })

  it('shows duplicate credentials on collapsed rows, disables duplicate pool chips, and recovers eligibility when the key changes', async () => {
    const fixture = setup({ apiKeyEnv: 'ACCOUNT_A', autoAssignSubagents: true,
      accounts: [{ ...accounts[0]!, participateInSubagentPool: true }, accounts[1]!] })
    mountAccounts(fixture)
    const assignment = screen.getByRole<HTMLButtonElement>('switch', { name: en.subagentAutoAssign })
    await waitFor(() => expect(assignment.disabled).toBe(false))
    await act(async () => { await fixture.actions.replaceAccountKey('ACCOUNT_B', 'secret-a') })
    const warning = t('subagentPoolDuplicate', { name: 'Primary' })
    const warningNode = await screen.findByText(warning)
    const backupRow = document.querySelector('[data-account-row="ACCOUNT_B"]') as HTMLElement
    expect(backupRow.contains(warningNode)).toBe(true)
    expect(warningNode.getAttribute('role')).toBe('status')
    expect(warningNode.hasAttribute('data-account-pool-notice')).toBe(true)
    const backupChip = document.querySelector<HTMLButtonElement>('[data-account-pool-chip="ACCOUNT_B"]')!
    expect(backupChip.disabled).toBe(true)
    expect(backupChip.getAttribute('aria-describedby')).toBe(warningNode.id)
    expect(document.body.textContent).not.toContain('secret-a')
    // Turning off while duplicate leaves the switch disabled with visible reason inside the card.
    await act(async () => fireEvent.click(assignment))
    expect(assignment.disabled).toBe(true)
    expect(screen.getByText(en.subagentPoolNeedsAccounts)).toBeTruthy()
    await act(async () => { await fixture.actions.replaceAccountKey('ACCOUNT_B', 'different-key') })
    expect(screen.queryByText(warning)).toBeNull()
    expect(assignment.disabled).toBe(false)
  })

  it('keeps each account row to the minimalist 6-slot capsule with the details toggle last', async () => {
    const fixture = setup({ apiKeyEnv: 'ACCOUNT_A', accounts: [
      { ...accounts[0]!, participateInSubagentPool: true },
      accounts[1]!,
    ] })
    mountAccounts(fixture)
    const row = document.querySelector('[data-account-row="ACCOUNT_A"]') as HTMLElement
    const main = row.querySelector('[data-account-main]') as HTMLElement
    const name = within(row).getByText('Primary')
    expect(main.contains(name)).toBe(true)
    expect(row.querySelector('[data-account-participation]')).toBeNull()
    expect(main.children).toHaveLength(6)
    const focusables = main.querySelectorAll<HTMLElement>(
      'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
    )
    expect(focusables[focusables.length - 1]).toBe(main.querySelector('[data-account-toggle]'))
  })

  it('shows a paused preference when the last participant is deselected and allows re-enabling smoothly', async () => {
    const fixture = setup({ apiKeyEnv: 'ACCOUNT_A', autoAssignSubagents: true,
      accounts: [accounts[0]!, { ...accounts[1]!, participateInSubagentPool: true }] })
    mountAccounts(fixture)
    await screen.findByText(t('subagentPoolCount', { count: 1 }))
    expect(screen.queryByText(en.subagentPoolPaused)).toBeNull()
    const backupChip = document.querySelector<HTMLButtonElement>('[data-account-pool-chip="ACCOUNT_B"]')!
    await act(async () => fireEvent.click(backupChip))
    expect(screen.getByText(en.subagentPoolPaused, { exact: false })).toBeTruthy()
    const assignment = screen.getByRole<HTMLButtonElement>('switch', { name: en.subagentAutoAssign })
    expect(assignment.disabled).toBe(false)
    expect(assignment.getAttribute('aria-checked')).toBe('true')
    await act(async () => fireEvent.click(backupChip))
    expect(screen.queryByText(en.subagentPoolPaused, { exact: false })).toBeNull()
    await act(async () => fireEvent.click(backupChip))
    await act(async () => fireEvent.click(assignment))
    expect(fixture.server.value().autoAssignSubagents).toBe(false)
    // Two distinct configured accounts are still present, so 1A keeps the switch ready to re-enable.
    expect(assignment.disabled).toBe(false)
  })

  it('drops stale coolingRefs optimistically when the cooling account is deselected and recovers when pool RPC mounts late', async () => {
    const fixture = setup({ apiKeyEnv: 'ACCOUNT_A', autoAssignSubagents: true,
      accounts: [
        { ...accounts[0]!, participateInSubagentPool: true },
        { ...accounts[1]!, participateInSubagentPool: true },
      ] })
    // Simulate ACCOUNT_B cooling down while ACCOUNT_A is healthy.
    fixture.readPool.mockResolvedValueOnce({
      ok: true,
      value: {
        accounts: accounts.map(account => ({ ref: account.apiKeyEnv, state: 'configured' })),
        configuredCount: 2,
        eligibleRefs: ['ACCOUNT_A', 'ACCOUNT_B'],
        coolingRefs: ['ACCOUNT_B'],
        ready: true,
      },
    })
    mountAccounts(fixture)
    await screen.findByText(t('subagentPoolCount', { count: 2 }))
    // Unchecking the cooling ACCOUNT_B must NOT falsely report all eligible accounts as cooling.
    const pendingRefresh = Promise.withResolvers<{ ok: true; value: SubagentPoolStatus }>()
    fixture.readPool.mockReturnValueOnce(pendingRefresh.promise)
    await act(async () => fireEvent.click(document.querySelector<HTMLButtonElement>('[data-account-pool-chip="ACCOUNT_B"]')!))
    expect(screen.queryByText(en.subagentPoolCooling)).toBeNull()
    expect(screen.getByText(t('subagentPoolCount', { count: 1 }))).toBeTruthy()
    await act(async () => pendingRefresh.resolve({
      ok: true,
      value: {
        accounts: accounts.map(account => ({ ref: account.apiKeyEnv, state: 'configured' })),
        configuredCount: 2,
        eligibleRefs: ['ACCOUNT_A'],
        ready: true,
      },
    }))
    cleanup()

    // Late-mounting remote RPC: initial reads return undefined; notifySubagentPoolAvailable() recovers once mounted.
    const lateFixture = setup()
    lateFixture.readPool.mockResolvedValue(undefined as never)
    mountAccounts(lateFixture)
    const lateSwitch = screen.getByRole<HTMLButtonElement>('switch', { name: en.subagentAutoAssign })
    expect(lateSwitch.disabled).toBe(true)
    lateFixture.readPool.mockResolvedValue({
      ok: true,
      value: {
        accounts: accounts.map(account => ({ ref: account.apiKeyEnv, state: 'configured' })),
        configuredCount: 2,
        eligibleRefs: [],
        ready: false,
      },
    })
    await act(async () => { lateFixture.controller.notifySubagentPoolAvailable() })
    await waitFor(() => expect(lateSwitch.disabled).toBe(false))
  })

  it('keeps a rejected policy write off and gives read-only users the reason', async () => {
    const fixture = setup({ apiKeyEnv: 'ACCOUNT_A', accounts: [{ ...accounts[0]!, participateInSubagentPool: true }, accounts[1]!] })
    mountAccounts(fixture)
    const assignment = screen.getByRole<HTMLButtonElement>('switch', { name: en.subagentAutoAssign })
    await waitFor(() => expect(assignment.disabled).toBe(false))
    fixture.server.settings.mutate.mockRejectedValueOnce(new Error('write refused'))
    await act(async () => fireEvent.click(assignment))
    expect(screen.getByRole('alert').textContent).toBe(en.accountsWriteFailed)
    expect(assignment.getAttribute('aria-checked')).toBe('false')
    expect(assignment.disabled).toBe(false)
    await act(async () => fixture.host.publish({ writable: false }))
    expect(assignment.disabled).toBe(true)
    await waitFor(() => expect(assignment.getAttribute('title')).toBe(en.subagentPoolReadOnly))
  })

  it('ignores a stale pool response after a credential update invalidates it', async () => {
    const fixture = setup({ apiKeyEnv: 'ACCOUNT_A', accounts: [{ ...accounts[0]!, participateInSubagentPool: true }, accounts[1]!] })
    const stale = Promise.withResolvers<{ ok: true; value: SubagentPoolStatus }>()
    fixture.readPool.mockReturnValueOnce(stale.promise)
    mountAccounts(fixture)
    const assignment = screen.getByRole<HTMLButtonElement>('switch', { name: en.subagentAutoAssign })
    expect(assignment.disabled).toBe(true)
    expect(assignment.getAttribute('title')).toBe(en.subagentPoolPending)
    fixture.secrets.delete('ACCOUNT_B')
    await act(async () => fixture.controller.refreshCredential('ACCOUNT_B'))
    await waitFor(() => expect(assignment.getAttribute('title')).toBe(en.subagentPoolNeedsAccounts))
    await act(async () => stale.resolve({ ok: true, value: { accounts: accounts.map(account => ({ ref: account.apiKeyEnv, state: 'configured' })),
      eligibleRefs: ['ACCOUNT_A'], ready: true, configuredCount: 2 } }))
    expect(assignment.disabled).toBe(true)
    expect(assignment.getAttribute('title')).toBe(en.subagentPoolNeedsAccounts)
  })

  it('waits for pending credential checks before enabling assignment', async () => {
    const third = { id: 'pending', name: 'Pending', apiKeyEnv: 'ACCOUNT_PENDING' }
    const fixture = setup({ apiKeyEnv: 'ACCOUNT_A', accounts: [{ ...accounts[0]!, participateInSubagentPool: true }, accounts[1]!, third] })
    fixture.readPool.mockResolvedValueOnce({ ok: true, value: { eligibleRefs: ['ACCOUNT_A'], configuredCount: 2, ready: true,
      accounts: [...accounts.map(account => ({ ref: account.apiKeyEnv, state: 'configured' as const })), { ref: third.apiKeyEnv, state: 'unknown' }] } })
    mountAccounts(fixture)
    const assignment = screen.getByRole<HTMLButtonElement>('switch', { name: en.subagentAutoAssign })
    await waitFor(() => expect(assignment.getAttribute('title')).toBe(en.subagentPoolPending))
    expect(assignment.disabled).toBe(true)
    await act(async () => { await fixture.controller.refreshAccounts() })
    await waitFor(() => expect(assignment.disabled).toBe(false))
    expect(assignment.getAttribute('title')).toBe(en.subagentAutoAssignHint)
  })

  it('keeps rejected account form input and clears it only after a successful submission', async () => {
    const fixture = setup()
    fixture.actions.addAccount = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    const props = { state: fixture.controller.accountState(), actions: fixture.actions, writable: true, t }
    render(<AccountsCard {...props} />)
    // The card ships folded; its controls are one disclosure away.
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en.accountsTitle) }))
    fireEvent.click(screen.getByRole('button', { name: en.accountAdd }))
    fireEvent.change(screen.getByLabelText(en.accountName), { target: { value: 'Work' } })
    fireEvent.change(screen.getByLabelText(en.keyLabel), { target: { value: 'private-new-key' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.accountConfirm })) })
    expect((screen.getByLabelText(en.keyLabel) as HTMLInputElement).value).toBe('private-new-key')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.accountConfirm })) })
    expect(screen.queryByLabelText(en.accountName)).toBeNull()
    fixture.controller.dispose()
  })

  it('carries the automatic-fallback hint behind its mark without a duplicate title', () => {
    const fixture = setup()
    const props = { state: fixture.controller.accountState(), actions: fixture.actions, writable: true, t }
    render(<AccountsCard {...props} />)
    // The card ships folded; the fallback switch is one disclosure away.
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en.accountsTitle) }))
    expect(screen.getByRole('switch', { name: en.accountAutoSwitch }).getAttribute('title')).toBeNull()
    expect(screen.queryByText(en.accountAutoSwitchHint)).toBeNull()
    expect(screen.getByRole('button', { name: en.accountAutoSwitchHint })).toBeTruthy()
    fixture.controller.dispose()
  })

  it('ships folded, and keeps every account row detail closed until its disclosure opens', async () => {
    const fixture = setup()
    await fixture.controller.refreshAccounts()
    render(<AccountsCard state={fixture.controller.accountState()} actions={fixture.actions} writable t={t} />)
    const trigger = screen.getByRole('button', { name: new RegExp(en.accountsTitle) })
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('button', { name: en.accountAdd })).toBeNull()
    expect(screen.getByText(/^2 accounts/)).toBeTruthy()
    expect(screen.queryByRole('switch')).toBeNull()
    fireEvent.click(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('button', { name: en.accountAdd })).toBeTruthy()
    expect(screen.getByRole('switch', { name: en.accountAutoSwitch })).toBeTruthy()
    expect(screen.getByRole('switch', { name: en.subagentAutoAssign })).toBeTruthy()
    // Rows keep only essential info (rank, name, plan, rolling reading); details hold key status and full quotas.
    expect(screen.queryByText(en.keyConfigured)).toBeNull()
    expect(screen.queryByText(new RegExp(en.usage_weekly))).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: t('accountsDetails', { name: 'Primary' }) }))
    expect(screen.getByText(en.keyConfigured)).toBeTruthy()
    expect(screen.getByText(new RegExp(en.usage_weekly))).toBeTruthy()
    expect(screen.getByRole('button', { name: t('accountsDetailsHide', { name: 'Primary' }) })).toBeTruthy()
    fixture.controller.dispose()
  })

  it('moves a manually selected account first in one write without refreshing existing quotas', async () => {
    const third = { id: 'c', name: 'Third', apiKeyEnv: 'ACCOUNT_C' }
    const fixture = setup({ accounts: [...accounts, third], apiKeyEnv: 'ACCOUNT_A' })
    fixture.secrets.set('ACCOUNT_C', 'secret-c')
    await fixture.controller.refreshAccounts()
    const reads = fixture.read.mock.calls.length
    expect(await fixture.actions.selectAccount('ACCOUNT_C')).toBe(true)
    expect(fixture.server.settings.mutate.mock.calls.at(-1)![1]).toEqual([
      { op: 'set', path: ['accounts'], value: [third, ...accounts] },
      { op: 'set', path: ['apiKeyEnv'], value: 'ACCOUNT_C' },
    ])
    expect(fixture.host.form.getSnapshot().value?.accounts).toEqual([third, ...accounts])
    expect(fixture.controller.accountState().entries.map(entry => entry.apiKeyEnv)).toEqual(['ACCOUNT_C', 'ACCOUNT_A', 'ACCOUNT_B'])
    expect(fixture.controller.accountState().activeRef).toBe('ACCOUNT_C')
    expect(fixture.read).toHaveBeenCalledTimes(reads)
    fixture.controller.dispose()
  })

  it('writes the dragged order and the new preferred account in one mutation', async () => {
    const fixture = setup()
    await fixture.controller.refreshAccounts()
    expect(await fixture.actions.moveAccount('ACCOUNT_B', 0)).toBe(true)
    expect(fixture.server.settings.mutate.mock.calls.at(-1)![1]).toEqual([
      { op: 'set', path: ['accounts'], value: [accounts[1], accounts[0]] },
      { op: 'set', path: ['apiKeyEnv'], value: 'ACCOUNT_B' },
    ])
    expect(fixture.controller.accountState().entries.map(entry => entry.apiKeyEnv)).toEqual(['ACCOUNT_B', 'ACCOUNT_A'])
    fixture.controller.dispose()
  })

  it('keeps the loaded rows when only the order changes', async () => {
    const fixture = setup()
    await fixture.controller.refreshAccounts()
    const reads = fixture.read.mock.calls.length
    expect(await fixture.actions.moveAccount('ACCOUNT_B', 0)).toBe(true)
    expect(fixture.read.mock.calls.length).toBe(reads)
    expect(fixture.controller.accountState().entries[0]).toMatchObject({ apiKeyEnv: 'ACCOUNT_B', usage: { source: 'ACCOUNT_B' } })
    fixture.controller.dispose()
  })

  it('reorders when a row handle is dragged onto another row', async () => {
    const fixture = setup()
    await fixture.controller.refreshAccounts()
    const moveAccount = vi.fn(async () => true)
    render(<AccountsCard state={fixture.controller.accountState()} actions={{ ...fixture.actions, moveAccount }} writable t={t} />)
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en.accountsTitle) }))
    const source = screen.getByRole('button', { name: t('accountDragHandle', { name: 'Primary' }) })
    const target = screen.getByRole('button', { name: t('accountDragHandle', { name: 'Backup' }) })
    const dataTransfer = { effectAllowed: 'none', dropEffect: 'none', setData: vi.fn() }
    fireEvent.dragStart(source, { dataTransfer })
    fireEvent.dragOver(target, { dataTransfer })
    fireEvent.drop(target, { dataTransfer })
    expect(moveAccount).toHaveBeenCalledWith('ACCOUNT_A', 1)
    fixture.controller.dispose()
  })

  /**
   * jsdom reports no layout, so the boxes the insertion-slot math reads are
   * supplied here: two 40px rows with the 10px grid gap between them.
   * @returns the list element that carries the drop handlers.
   */
  function stackRows(): HTMLElement {
    const boxes: Record<string, { top: number; height: number }> = {
      ACCOUNT_A: { top: 100, height: 40 }, ACCOUNT_B: { top: 150, height: 40 },
    }
    for (const [ref, box] of Object.entries(boxes)) {
      const row = document.querySelector<HTMLElement>(`[data-account-row="${ref}"]`)!
      row.getBoundingClientRect = () => ({
        top: box.top, bottom: box.top + box.height, height: box.height,
        left: 0, right: 320, width: 320, x: 0, y: box.top, toJSON: () => ({}),
      }) as DOMRect
    }
    return document.querySelector<HTMLElement>('[data-account-row="ACCOUNT_A"]')!.parentElement!
  }

  /**
   * jsdom has no DragEvent and its events carry no pointer position, so the
   * transfer and the pointer's Y are attached to a plain bubbling event — the two
   * facts the drop handlers read.
   */
  function fireDrag(type: 'dragstart' | 'dragover' | 'drop' | 'dragend', element: HTMLElement,
    dataTransfer: unknown, clientY?: number): void {
    const event = new Event(type, { bubbles: true, cancelable: true })
    Object.assign(event, { dataTransfer, clientY })
    fireEvent(element, event)
  }

  /** Mount the unfolded card with a spy standing in for the settings write. */
  async function dragFixture() {
    const fixture = setup()
    await fixture.controller.refreshAccounts()
    const moveAccount = vi.fn(async () => true)
    render(<AccountsCard state={fixture.controller.accountState()} actions={{ ...fixture.actions, moveAccount }} writable t={t} />)
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en.accountsTitle) }))
    const list = stackRows()
    const dataTransfer = { effectAllowed: 'none', dropEffect: 'none', setData: vi.fn() }
    const handle = (name: string) => screen.getByRole('button', { name: t('accountDragHandle', { name }) })
    return { fixture, moveAccount, list, dataTransfer, handle }
  }

  it('reorders when the row is released on the list itself, above the target row', async () => {
    const { fixture, moveAccount, list, dataTransfer, handle } = await dragFixture()
    fireDrag('dragstart', handle('Backup'), dataTransfer)
    // The list is the drop surface: a release over a row, over the gap between two
    // rows or over the insertion mark all reach the same handler.
    fireDrag('dragover', list, dataTransfer, 110)
    expect(screen.getByText('Primary').closest('[data-account-row]')!.getAttribute('data-drop')).toBe('before')
    fireDrag('drop', list, dataTransfer, 110)
    expect(moveAccount).toHaveBeenCalledWith('ACCOUNT_B', 0)
    fixture.controller.dispose()
  })

  it('reorders downward and marks the end of the list', async () => {
    const { fixture, moveAccount, list, dataTransfer, handle } = await dragFixture()
    fireDrag('dragstart', handle('Primary'), dataTransfer)
    fireDrag('dragover', list, dataTransfer, 175)
    expect(screen.getByText('Backup').closest('[data-account-row]')!.getAttribute('data-drop')).toBe('after')
    fireDrag('drop', list, dataTransfer, 175)
    expect(moveAccount).toHaveBeenCalledWith('ACCOUNT_A', 1)
    fixture.controller.dispose()
  })

  it('keeps a drop on the dragged row\'s own slot silent: no mark and no write', async () => {
    const { fixture, moveAccount, list, dataTransfer, handle } = await dragFixture()
    fireDrag('dragstart', handle('Backup'), dataTransfer)
    // The lower half of the row above names the position the row already holds.
    fireDrag('dragover', list, dataTransfer, 135)
    expect(document.querySelectorAll('[data-drop]')).toHaveLength(0)
    fireDrag('drop', list, dataTransfer, 135)
    expect(moveAccount).not.toHaveBeenCalled()
    fixture.controller.dispose()
  })

  it('takes the release position over the last hovered slot', async () => {
    const { fixture, moveAccount, list, dataTransfer, handle } = await dragFixture()
    fireDrag('dragstart', handle('Backup'), dataTransfer)
    // The drag last reported the end of the list — the row's own slot, a no-op —
    // and then the pointer crossed to the top without a hover in between.
    fireDrag('dragover', list, dataTransfer, 175)
    fireDrag('drop', list, dataTransfer, 110)
    expect(moveAccount).toHaveBeenCalledWith('ACCOUNT_B', 0)
    fixture.controller.dispose()
  })

  it('reorders with the arrow keys on a row handle', async () => {
    const fixture = setup()
    await fixture.controller.refreshAccounts()
    const moveAccount = vi.fn(async () => true)
    render(<AccountsCard state={fixture.controller.accountState()} actions={{ ...fixture.actions, moveAccount }} writable t={t} />)
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en.accountsTitle) }))
    fireEvent.keyDown(screen.getByRole('button', { name: t('accountDragHandle', { name: 'Backup' }) }), { key: 'ArrowUp' })
    expect(moveAccount).toHaveBeenCalledWith('ACCOUNT_B', 0)
    fixture.controller.dispose()
  })

  it('reports the reason a row could not read its quota, without any credential value', async () => {
    const fixture = setup()
    const message = 'OpenCode Go usage unavailable (HTTP 403). Check your API key and Go subscription permissions. '
      + 'Upstream: This workspace does not have permission to read Go usage; check that the Go subscription is active for the workspace that owns this API key.'
    fixture.read.mockRejectedValue(Object.assign(new Error(message), { code: 'opencode-go/usage-unavailable' }))
    await fixture.controller.refreshAccounts()
    expect(fixture.controller.accountState().entries[0]).toMatchObject({
      failed: true, problem: message,
    })
    render(<AccountsCard state={fixture.controller.accountState()} actions={fixture.actions} writable t={t} />)
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en.accountsTitle) }))
    expect(screen.getAllByText(message)).toHaveLength(2)
    expect(JSON.stringify(fixture.controller.accountState())).not.toContain('secret-a')
    fixture.controller.dispose()
  })

  it('marks the handle as the drag source, so a real browser can start the reorder', async () => {
    const fixture = setup()
    await fixture.controller.refreshAccounts()
    render(<AccountsCard state={fixture.controller.accountState()} actions={fixture.actions} writable t={t} />)
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en.accountsTitle) }))
    const handle = screen.getByRole('button', { name: t('accountDragHandle', { name: 'Primary' }) })
    // Dragging is inert without this attribute: the browser never dispatches dragstart.
    expect(handle.getAttribute('draggable')).toBe('true')
    expect(handle.closest('[data-account-row]')?.getAttribute('data-account-row')).toBe('ACCOUNT_A')
    // The hint paragraph is gone, so the handle's own tooltip carries the affordance.
    expect(handle.getAttribute('title')).toBe(t('accountDragHandle', { name: 'Primary' }))
    fixture.controller.dispose()
  })

  it('carries one refresh stamp in the header and none under a row', async () => {
    const fixture = setup()
    await fixture.controller.refreshAccounts()
    render(<AccountsCard state={fixture.controller.accountState()} actions={fixture.actions} writable t={t} />)
    // Every row is read in the same pass, so the stamp belongs to the card and is
    // visible while it is folded; opening every row must not add a second one.
    expect(screen.getAllByText(new RegExp(`^${en.usageLastUpdated}`))).toHaveLength(1)
    const trigger = screen.getByRole('button', { name: new RegExp(en.accountsTitle) })
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(trigger)
    for (const name of ['Primary', 'Backup']) {
      fireEvent.click(screen.getByRole('button', { name: t('accountsDetails', { name }) }))
    }
    expect(screen.getAllByText(new RegExp(`^${en.usageLastUpdated}`))).toHaveLength(1)
    fixture.controller.dispose()
  })

  it('keeps the row actions to rename, replace key and remove', async () => {
    const fixture = setup()
    await fixture.controller.refreshAccounts()
    render(<AccountsCard state={fixture.controller.accountState()} actions={fixture.actions} writable t={t} />)
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en.accountsTitle) }))
    const row = screen.getByRole('button', { name: t('accountDragHandle', { name: 'Primary' }) }).closest('[data-account-row]') as HTMLElement
    fireEvent.click(within(row).getByRole('button', { name: t('accountsDetails', { name: 'Primary' }) }))
    for (const name of [en.accountRename, en.accountReplaceKey, en.accountRemove]) {
      expect(within(row).getByRole('button', { name })).toBeTruthy()
    }
    // Reordering is drag and arrow keys only: no per-row move buttons survive.
    expect(within(row).queryByRole('button', { name: /^move/i })).toBeNull()
    fixture.controller.dispose()
  })

  it('draws the row quota as one continuous bar with a trailing reading', async () => {
    const fixture = setup()
    await fixture.controller.refreshAccounts()
    render(<AccountsCard state={fixture.controller.accountState()} actions={fixture.actions} writable t={t} />)
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en.accountsTitle) }))
    const bar = screen.getByRole('progressbar', { name: `Primary ${en.usage_rolling}` })
    expect(bar.getAttribute('aria-valuenow')).toBe('10')
    expect(bar.getAttribute('data-level')).toBe('ok')
    // The fill is the reading itself and the track behind it is one piece: quarter
    // marks would cut the now-visible track into segments that read as separate bars.
    expect(bar.querySelectorAll('span')).toHaveLength(1)
    expect((bar.firstElementChild as HTMLElement).style.width).toBe('10%')
    fixture.controller.dispose()
  })

  it('separates identity header from the bottom edge bar when folded and splits management above Bento quotas when open', async () => {
    const fixture = setup()
    await fixture.controller.refreshAccounts()
    const state = fixture.controller.accountState()
    const row = () => screen.getByRole('button', { name: t('accountDragHandle', { name: 'Primary' }) })
      .closest('[data-account-row]') as HTMLElement
    const main = () => row().querySelector('[data-account-main]') as HTMLElement
    const { unmount } = render(<AccountsCard state={state} actions={fixture.actions} writable t={t} />)
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en.accountsTitle) }))
    // Folded card keeps the primary rank marker, reachable full name, single rolling edge bar, and summary stat.
    expect(row().getAttribute('data-active')).toBe('true')
    expect(within(main()).getByText('#1')).toBeTruthy()
    expect(within(main()).getByText(en.accountDefaultTag)).toBeTruthy()
    expect(within(main()).getByText('Primary').getAttribute('title')).toBe('Primary')
    expect(within(row()).getByRole('progressbar', { name: `Primary ${en.usage_rolling}` })).toBeTruthy()
    // Expanding hides the folded rolling summary/edge bar and splits management actions above the 3 Bento quota tiles.
    fireEvent.click(within(main()).getByRole('button', { name: t('accountsDetails', { name: 'Primary' }) }))
    const detail = row().querySelector('[data-account-detail]') as HTMLElement
    const manage = detail.querySelector('[data-account-manage]') as HTMLElement
    const quotas = detail.querySelector('[data-account-quotas]') as HTMLElement
    expect(Boolean(manage.compareDocumentPosition(quotas) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true)
    expect(within(quotas).getAllByRole('progressbar')).toHaveLength(3)
    expect(within(row()).getAllByRole('progressbar')).toHaveLength(3)
    unmount()
    // Rows without loaded usage still preserve identity markers and render the loading state cleanly.
    render(<AccountsCard state={{ ...state, entries: state.entries.map(entry => ({ ...entry, usage: undefined, loading: true })) }}
      actions={fixture.actions} writable t={t} />)
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en.accountsTitle) }))
    expect(within(main()).getByText('#1')).toBeTruthy()
    expect(within(main()).getByText(en.accountDefaultTag)).toBeTruthy()
    expect(within(main()).getByText('Primary')).toBeTruthy()
    expect(screen.getAllByText(en.usageLoading)).toHaveLength(2)
    fixture.controller.dispose()
  })

  it('turns the row bar amber at 80% and red once the window is spent', async () => {
    const fixture = setup()
    await fixture.controller.refreshAccounts()
    const state = fixture.controller.accountState()
    const level = (rolling: GoUsage['rolling']): string | null => {
      render(<AccountsCard state={{ ...state, entries: [{ ...state.entries[0]!, usage: { ...usage('ACCOUNT_A'), rolling } }] }}
        actions={fixture.actions} writable t={t} />)
      fireEvent.click(screen.getByRole('button', { name: new RegExp(en.accountsTitle) }))
      const found = screen.getByRole('progressbar', { name: `Primary ${en.usage_rolling}` }).getAttribute('data-level')
      cleanup()
      return found
    }
    expect(level({ status: 'ok', percent: 79, resetsAt: window.resetsAt })).toBe('ok')
    expect(level({ status: 'ok', percent: 80, resetsAt: window.resetsAt })).toBe('high')
    expect(level({ status: 'rate-limited', percent: 100, resetsAt: window.resetsAt })).toBe('limited')
    fixture.controller.dispose()
  })

  it('edits a row in place and reports why a quota read failed', async () => {
    const fixture = setup()
    await fixture.controller.refreshAccounts()
    const state = fixture.controller.accountState()
    render(<AccountsCard state={{ ...state, entries: state.entries.map((entry, index) => index === 0
      ? { ...entry, failed: true, usage: undefined, problem: 'OpenCode Go usage unavailable (HTTP 401)' }
      : entry) }} actions={fixture.actions} writable t={t} />)
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en.accountsTitle) }))
    // The reason is visible without opening the row's detail, and retrying is one click away.
    expect(screen.getByText('OpenCode Go usage unavailable (HTTP 401)')).toBeTruthy()
    expect(screen.getByRole('button', { name: en.usageRetry })).toBeTruthy()
    expect(screen.getByText(t('accountsAvailabilityFailed', { ready: 2, total: 2, failed: 1 }))).toBeTruthy()
    // Editing opens inside the row it edits, not at the foot of the list.
    const row = screen.getByRole('button', { name: t('accountDragHandle', { name: 'Primary' }) }).closest('[data-account-row]') as HTMLElement
    fireEvent.click(within(row).getByRole('button', { name: t('accountsDetails', { name: 'Primary' }) }))
    fireEvent.click(within(row).getByRole('button', { name: en.accountRename }))
    expect(within(row).getByLabelText(en.accountName)).toBeTruthy()
    expect(screen.queryByRole('button', { name: en.accountAdd })).toBeNull()
    fixture.controller.dispose()
  })

  it('publishes loading and unconfigured rows before any slow usage read settles, then updates each row as it settles', async () => {
    const fixture = setup()
    fixture.secrets.delete('ACCOUNT_B')
    const pending = Promise.withResolvers<GoUsage>()
    fixture.read.mockImplementation(() => pending.promise)
    const store = fixture.controller.inject().hooks.opencodeGo
    const refreshing = fixture.controller.refreshAccounts()
    await vi.waitFor(() => { expect(fixture.read).toHaveBeenCalledWith('ACCOUNT_A') })
    const [a, b] = store.getSnapshot().accounts.entries
    expect(a).toMatchObject({ apiKeyEnv: 'ACCOUNT_A', configured: true, loading: true })
    expect(a!.usage).toBeUndefined()
    expect(b).toMatchObject({ apiKeyEnv: 'ACCOUNT_B', configured: false })
    render(<AccountsCard state={store.getSnapshot().accounts} actions={fixture.actions} writable t={t} />)
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en.accountsTitle) }))
    expect(screen.getAllByText(en.usageLoading).length).toBeGreaterThan(0)
    expect(screen.queryByText(en.usageUnavailable)).toBeNull()
    expect(screen.getByText(en.keyMissing)).toBeTruthy()
    pending.resolve(usage('ACCOUNT_A', 42))
    await refreshing
    const settled = store.getSnapshot().accounts.entries[0]!
    expect(settled).toMatchObject({ configured: true, usage: { rolling: { percent: 42 } } })
    expect(settled.loading).toBeFalsy()
    fixture.controller.dispose()
  })

  it('marks every row unreadable instead of eternally loading when the describe fails', async () => {
    const fixture = setup()
    fixture.credentials.describe.mockResolvedValue({ ok: false as const, error: new Error('no credential provider mounted') })
    await fixture.controller.refreshAccounts()
    const state = fixture.controller.accountState()
    expect(state.failure).toBe('read')
    expect(state.entries.every(entry => entry.failed === true && entry.configured === undefined)).toBe(true)
    render(<AccountsCard state={state} actions={fixture.actions} writable t={t} />)
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en.accountsTitle) }))
    expect(screen.queryByText(en.usageLoading)).toBeNull()
    expect(screen.getAllByText(en.accountsStatusUnknown)).toHaveLength(2)
    expect(screen.getByText(en.accountsReadFailed)).toBeTruthy()
    fixture.controller.dispose()
  })

  it('recovers the add entry when a concurrent settings update removes its editing row', async () => {
    const fixture = setup()
    await fixture.controller.refreshAccounts()
    const removeAccount = vi.fn(async () => false)
    const base = { actions: { ...fixture.actions, removeAccount }, writable: true, t }
    const view = render(<AccountsCard {...base} state={fixture.controller.accountState()} />)
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en.accountsTitle) }))
    const row = screen.getByRole('button', { name: t('accountDragHandle', { name: 'Primary' }) }).closest('[data-account-row]') as HTMLElement
    fireEvent.click(within(row).getByRole('button', { name: t('accountsDetails', { name: 'Primary' }) }))
    fireEvent.click(within(row).getByRole('button', { name: en.accountRemove }))
    expect(screen.queryByRole('button', { name: en.accountAdd })).toBeNull()
    // A concurrent settings update removes the row while its editor is open.
    fixture.host.publish({ value: { accounts: [accounts[1]!], apiKeyEnv: 'ACCOUNT_B' } })
    await act(async () => { view.rerender(<AccountsCard {...base} state={fixture.controller.accountState()} />) })
    expect(screen.getByRole('button', { name: en.accountAdd })).toBeTruthy()
    fixture.controller.dispose()
  })

  it('keeps the loaded rows when only a name changes', async () => {
    const fixture = setup()
    await fixture.controller.refreshAccounts()
    const reads = fixture.read.mock.calls.length
    expect(await fixture.actions.renameAccount('ACCOUNT_A', 'Renamed')).toBe(true)
    expect(fixture.read.mock.calls.length).toBe(reads)
    expect(fixture.controller.accountState().entries[0]).toMatchObject({ name: 'Renamed', usage: { source: 'ACCOUNT_A' } })
    fixture.controller.dispose()
  })
  it('keeps previous quota only for a retryable error naming the same credential source', async () => {
    const fixture = setup()
    await fixture.controller.refreshAccounts()
    const error = (source: string) => Object.assign(new Error('temporarily unavailable'), {
      code: 'opencode-go/usage-unavailable', details: { source, retryable: true, retainPrevious: true },
    })
    fixture.read.mockImplementation(async ref => { throw error(ref) })
    await fixture.controller.refreshAccounts()
    expect(fixture.controller.accountState().entries.every(entry => entry.stale && entry.usage?.rolling.percent === 10)).toBe(true)
    fixture.read.mockImplementation(async () => { throw error('DIFFERENT_KEY') })
    await fixture.controller.refreshAccounts()
    expect(fixture.controller.accountState().entries.every(entry => entry.failed && !entry.usage)).toBe(true)
  })

  it('drops an older quota response after a newer refresh has completed', async () => {
    const fixture = setup()
    const pending = Promise.withResolvers<GoUsage>()
    fixture.read.mockImplementationOnce(() => pending.promise)
    const older = fixture.controller.refreshAccounts()
    await vi.waitFor(() => expect(fixture.read).toHaveBeenCalledWith('ACCOUNT_A'))
    await fixture.controller.refreshAccounts()
    pending.resolve(usage('ACCOUNT_A', 99))
    await older
    expect(fixture.controller.accountState().entries[0]?.usage?.rolling.percent).toBe(10)
  })

  it('refuses replacing a read-only credential before sending an account command', async () => {
    const fixture = setup()
    fixture.server.writable.set('ACCOUNT_A', false)
    await fixture.controller.refreshAccounts()
    expect(await fixture.actions.replaceAccountKey('ACCOUNT_A', 'new-key')).toBe(false)
    expect(fixture.execute).not.toHaveBeenCalled()
    expect(fixture.secrets.get('ACCOUNT_A')).toBe('secret-a')
  })

  it('lets the user configure each account subscription tier inside its own account detail panel', async () => {
    const fixture = setup()
    await fixture.controller.refreshAccounts()
    render(<AccountsCard state={fixture.controller.accountState()} actions={fixture.actions} writable t={t} />)
    await act(async () => { await Promise.resolve() })
    const readsAfterMount = fixture.read.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en.accountsTitle) }))

    // Plan selector lives inside each account row, never as a stray row outside the account list.
    expect(screen.queryByRole('group', { name: en.goPlanLabel })).toBeNull()

    const primaryRow = screen.getByRole('button', { name: t('accountDragHandle', { name: 'Primary' }) }).closest('[data-account-row]') as HTMLElement
    expect(within(primaryRow).getByText(en['goPlan_go'])).toBeTruthy()
    fireEvent.click(within(primaryRow).getByRole('button', { name: t('accountsDetails', { name: 'Primary' }) }))
    const activeGroup = within(primaryRow).getByRole('group', { name: en.goPlanLabel })
    await act(async () => {
      fireEvent.click(within(activeGroup).getByRole('button', { name: en['goPlan_go-plus'] }))
    })
    expect(fixture.execute).toHaveBeenLastCalledWith({ kind: 'set-plan', ref: 'ACCOUNT_A', plan: 'go-plus' })
    expect(fixture.read.mock.calls.length).toBe(readsAfterMount)

    // Backup accounts also expose per-account tier selection inside their expanded detail strip.
    const backupRow = screen.getByRole('button', { name: t('accountDragHandle', { name: 'Backup' }) }).closest('[data-account-row]') as HTMLElement
    expect(within(backupRow).getByText(en['goPlan_go'])).toBeTruthy()
    fireEvent.click(within(backupRow).getByRole('button', { name: t('accountsDetails', { name: 'Backup' }) }))
    const backupGroup = within(backupRow).getByRole('group', { name: en.goPlanLabel })
    await act(async () => {
      fireEvent.click(within(backupGroup).getByRole('button', { name: en['goPlan_go-teams'] }))
    })
    expect(fixture.execute).toHaveBeenLastCalledWith({ kind: 'set-plan', ref: 'ACCOUNT_B', plan: 'go-teams' })
    expect(fixture.read.mock.calls.length).toBe(readsAfterMount)
    fixture.controller.dispose()
  })

  it('exposes the subscription tier inside the single account row as well', async () => {
    const fixture = setup({
      apiKeyEnv: 'ACCOUNT_A',
      accounts: [{ id: 'a', name: 'Solo', apiKeyEnv: 'ACCOUNT_A' }],
    })
    await fixture.controller.refreshAccounts()
    render(<AccountsCard state={fixture.controller.accountState()} actions={fixture.actions} writable defaultOpen t={t} />)
    await act(async () => { await Promise.resolve() })
    expect(screen.queryByRole('group', { name: en.goPlanLabel })).toBeNull()
    const soloRow = document.querySelector('[data-account-row="ACCOUNT_A"]') as HTMLElement
    expect(within(soloRow).getByText(en['goPlan_go'])).toBeTruthy()
    fireEvent.click(within(soloRow).getByRole('button', { name: t('accountsDetails', { name: 'Solo' }) }))
    const soloGroup = within(soloRow).getByRole('group', { name: en.goPlanLabel })
    await act(async () => {
      fireEvent.click(within(soloGroup).getByRole('button', { name: en['goPlan_go-plus'] }))
    })
    expect(fixture.execute).toHaveBeenLastCalledWith({ kind: 'set-plan', ref: 'ACCOUNT_A', plan: 'go-plus' })
    fixture.controller.dispose()
  })

  it('expands accounts on whole-row click, supports comparing multiple expanded rows and offers one-click Set as current on backups', async () => {
    const fixture = setup()
    await fixture.controller.refreshAccounts()
    const selectAccount = vi.fn(async () => true)
    render(<AccountsCard state={fixture.controller.accountState()} actions={{ ...fixture.actions, selectAccount }} writable defaultOpen t={t} />)
    const primaryRow = document.querySelector('[data-account-row="ACCOUNT_A"]') as HTMLElement
    const backupRow = document.querySelector('[data-account-row="ACCOUNT_B"]') as HTMLElement

    // Clicking the row header itself expands both rows simultaneously for side-by-side comparison.
    fireEvent.click(primaryRow.querySelector('[data-account-main]') as HTMLElement)
    fireEvent.click(backupRow.querySelector('[data-account-main]') as HTMLElement)
    expect(primaryRow.getAttribute('data-open')).toBe('true')
    expect(backupRow.getAttribute('data-open')).toBe('true')

    // Primary has no Set as current button; Backup exposes it and calls selectAccount.
    expect(within(primaryRow).queryByRole('button', { name: en.accountSetPrimary })).toBeNull()
    const setPrimaryBtn = within(backupRow).getByRole('button', { name: en.accountSetPrimary })
    await act(async () => { fireEvent.click(setPrimaryBtn) })
    expect(selectAccount).toHaveBeenCalledWith('ACCOUNT_B')
    fixture.controller.dispose()
  })

  it('lets the user choose a subscription plan and toggle API key visibility when adding an account', async () => {
    const fixture = setup()
    const addAccount = vi.fn(async () => true)
    render(<AccountsCard state={fixture.controller.accountState()} actions={{ ...fixture.actions, addAccount }} writable defaultOpen t={t} />)
    fireEvent.click(screen.getByRole('button', { name: en.accountAdd }))

    // Only the name field receives autoFocus (never both name and key).
    const nameInput = screen.getByLabelText(en.accountName) as HTMLInputElement
    const keyInput = screen.getByLabelText(en.keyLabel) as HTMLInputElement
    expect(document.activeElement).toBe(nameInput)
    expect(keyInput.type).toBe('password')

    fireEvent.click(screen.getByRole('button', { name: en.accountKeyShow }))
    expect(keyInput.type).toBe('text')
    fireEvent.click(screen.getByRole('button', { name: en.accountKeyHide }))
    expect(keyInput.type).toBe('password')

    fireEvent.change(nameInput, { target: { value: 'Team Plus' } })
    fireEvent.change(keyInput, { target: { value: 'sk-team-plus' } })
    const planGroup = screen.getByRole('group', { name: en.goPlanLabel })
    fireEvent.click(within(planGroup).getByRole('button', { name: en['goPlan_go-plus'] }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.accountConfirm })) })
    expect(addAccount).toHaveBeenCalledWith('Team Plus', 'sk-team-plus', 'go-plus')
    fixture.controller.dispose()
  })

})
