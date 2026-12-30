import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { ACCOUNT_REF_PREFIX, accountsOf, type GoModel, type GoModelCatalog, type GoUsage, type AccountPoolStatus } from '../../src/shared/contracts.ts'
import { OpencodeGoSection } from '../../src/client/settings/Section.tsx'
import { AccountsCard } from '../../src/client/settings/Accounts.tsx'
import { en } from '../../src/client/i18n/index.ts'
import { OpencodeGoSectionController, type OpencodeGoSettings } from '../../src/client/settings/controller.ts'
import { sectionController, bindSnapshotSelector, createConfigForm, defaultClientSettings, openBatchMenu, openFilterSortMenu, openModelBudgetTab, openModelPreferences, translator } from '../support/client.ts'
import { accountHarness } from '../support/host.ts'

describe("model availability and picker visibility", () => {

  const controllers: OpencodeGoSectionController[] = []

  afterEach(() => {
    cleanup()
    for (const controller of controllers.splice(0)) controller.dispose()
  })

  const t = translator()

  const models: readonly GoModel[] = [
    { id: 'alpha', name: 'Alpha' },
    { id: 'beta', name: 'Beta' },
    { id: 'old', name: 'Old', deprecated: true },
  ]

  async function mount(options: { value?: OpencodeGoSettings; writable?: boolean; catalog?: GoModelCatalog } = {}) {
    const host = createConfigForm<OpencodeGoSettings>()
    host.publish({ status: 'ready', writable: options.writable ?? true, value: { ...defaultClientSettings, ...(options.value ?? {}) }, base: {}, user: {} })

    const read = vi.fn(async () => ({ ok: true as const, value: options.catalog ?? { models, stale: false } }))
    const controller = sectionController(host.form, { readModels: read })
    controllers.push(controller)
    const face = controller.inject()
    render(<OpencodeGoSection {...face} t={t} useOpencodeGo={bindSnapshotSelector(face.hooks.opencodeGo)} />)
    await act(async () => { await Promise.resolve() })
    return { host, read, snapshot: face.hooks.opencodeGo.getSnapshot }
  }

  async function openModels(): Promise<void> {
    await act(async () => { fireEvent.click(document.getElementById('opencode-go-tab-models') as HTMLElement) })
  }

  async function openAdvanced(): Promise<void> {
    await act(async () => { fireEvent.click(document.getElementById('opencode-go-tab-advanced') as HTMLElement) })
  }

  async function mountOpen(options: Parameters<typeof mount>[0] = {}) {
    const mounted = await mount(options)
    await openModels()
    return mounted
  }

  it('persists per-model default reasoning effort via settings and hides the selector when unsupported', async () => {
    const { host } = await mountOpen({
      catalog: {
        models: [
          { id: 'alpha', name: 'Alpha', efforts: ['off', 'low', 'high'] },
          { id: 'beta', name: 'Beta' },
        ],
        stale: false,
      },
    })
    openModelPreferences()
    const prefs = within(screen.getByRole('group', { name: en.modelPreferences }))
    expect(prefs.getAllByRole('switch')).toHaveLength(1)
    fireEvent.keyDown(document, { key: 'Escape' })

    const details = screen.getByRole('region', { name: en.modelDetails })
    const select = within(details).getByLabelText<HTMLSelectElement>(en.modelDefaultEffortLabel)
    expect(select.value).toBe('')

    await act(async () => { fireEvent.change(select, { target: { value: 'high' } }) })
    expect(host.mutate).toHaveBeenLastCalledWith([{ op: 'set', path: ['modelDefaultEffort', 'alpha'], value: 'high' }], 0)
    expect(select.value).toBe('high')
    const alphaRow = within(screen.getByRole('group', { name: en.modelsLabel })).getByRole('button', { name: /Alpha/ })
    expect(alphaRow.textContent).toContain('high')

    await act(async () => { fireEvent.change(select, { target: { value: '' } }) })
    expect(host.mutate).toHaveBeenLastCalledWith([{ op: 'unset', path: ['modelDefaultEffort', 'alpha'] }], 1)
    expect(select.value).toBe('')

    fireEvent.click(within(screen.getByRole('group', { name: en.modelsLabel })).getByRole('button', { name: /Beta/ }))
    expect(within(details).queryByLabelText(en.modelDefaultEffortLabel)).toBeNull()
  })

  it('keeps model preferences in a header popover and restores focus when dismissed', async () => {
    const { host } = await mountOpen()
    const trigger = screen.getByRole('button', { name: en.modelPreferences })
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('group', { name: en.modelPreferences })).toBeNull()
    expect(screen.queryByRole('switch', { name: en.autoEnableNewModels })).toBeNull()
    fireEvent.click(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('group', { name: en.modelPreferences })).toBeTruthy()
    expect(screen.getByRole('switch', { name: en.autoEnableNewModels }).hasAttribute('disabled')).toBe(false)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('group', { name: en.modelPreferences })).toBeNull()
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(trigger)
    expect(host.set).not.toHaveBeenCalled()
  })

  it('shows a mixed-listing warning while keeping valid models usable', async () => {
    const warning = 'Model listing ignored 1 of 3 rows with invalid model ids; the listing may be incomplete'
    const { snapshot } = await mountOpen({ catalog: { models, stale: false,
      warning } })
    expect(screen.getByRole('alert').textContent).toContain(warning)
    expect(toggle('Alpha').disabled).toBe(false)
    expect(snapshot().models).toMatchObject({ stale: false, count: 3 })
  })

  const toggle = (name: string): HTMLButtonElement => screen.getByRole('switch', { name: t('modelVisibleLabel', { name }) })

  const checked = (name: string) => toggle(name).getAttribute('aria-checked') === 'true'

  async function flip(name: string) { await act(async () => { fireEvent.click(toggle(name)) }) }

  async function refresh() { await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.modelsRefresh })) }) }

  describe('per-model switches through the settings controller and component', () => {
    it('keeps invalid declarations disabled while a source refresh fails, then enables repaired models', async () => {
      const id = 'future-model', missing = { id, configurationMissing: true }
      const { read, host } = await mountOpen({ catalog: {
        models: [missing, ...models], stale: true, error: 'Go answered HTTP 503',
      } })
      openModelPreferences()
      expect(screen.getByRole('alert').textContent).toBe(en.modelsStale)
      expect(screen.getAllByText(en.configurationMissing).length).toBeGreaterThan(0)
      expect(toggle(id).disabled).toBe(true)
      expect(screen.getByRole<HTMLButtonElement>('switch', { name: en.autoEnableNewModels }).disabled).toBe(true)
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
        models: [missing, ...models], stale: false, updatedAt: Date.now(),
      } }) })
      expect(screen.queryByRole('alert')).toBeNull()
      expect(toggle(id).disabled).toBe(true)
      read.mockResolvedValueOnce({ ok: true, value: {
        models: [{ id, name: 'Future Model' }, ...models], stale: false,
        updatedAt: Date.now(),
      } })
      await refresh()
      expect(screen.queryByText(en.configurationMissing)).toBeNull()
      expect(toggle('Future Model').disabled).toBe(false)
      expect(checked('Future Model')).toBe(true)
    })

    it('shows catalog capacities and ignores retired overrides in the new model budget', async () => {
      const { host } = await mountOpen({ value: { modelLimits: { same: { contextWindow: 10000, maxTokens: 1000 } } },
        catalog: { stale: false, models: [{ id: 'same', name: 'Same Go', contextWindow: 100000, maxTokens: 17500 }] } })
      expect(screen.getAllByText('100,000').length).toBeGreaterThan(0)
      expect(screen.getByText('17,500')).toBeTruthy()
      openModelBudgetTab()
      expect(screen.getByRole('textbox', { name: en.modelBudgetContextLabel })).toHaveProperty('value', '')
      expect(screen.getByRole('textbox', { name: en.modelBudgetContextLabel }).getAttribute('placeholder')).toBe('Default 100')
      expect(host.set).not.toHaveBeenCalled()
    })

    it('defaults normal models on and deprecated models off, applying each switch immediately', async () => {
      const { host, snapshot } = await mountOpen()
      expect(screen.queryByLabelText(en.keyLabel)).toBeNull()
      expect(checked('Alpha')).toBe(true)
      expect(checked('Beta')).toBe(true)
      expect(checked('Old')).toBe(false)
      expect(screen.queryByRole('checkbox')).toBeNull()
      expect(within(screen.getByRole('group', { name: en.modelsLabel })).getAllByRole('switch')).toHaveLength(3)

      await flip('Beta')
      expect(host.mutate).toHaveBeenLastCalledWith([{ op: 'set', path: ['modelVisibility', 'beta'], value: false }], 0)
      expect(checked('Beta')).toBe(false)
      expect(within(screen.getByRole('region', { name: en.modelDetails })).getByRole('heading', { level: 3 }).textContent).toBe('Alpha')
      await flip('Old')
      expect(host.mutate).toHaveBeenLastCalledWith([{ op: 'set', path: ['modelVisibility', 'old'], value: true }], 1)
      expect(checked('Old')).toBe(true)
      expect(snapshot().dirty).toBe(false)
      expect(screen.queryByRole('button', { name: en.save })).toBeNull()
      expect(screen.queryByRole('button', { name: en.discard })).toBeNull()
    })

    it('changes auto-enable only for future additions, even when the list is filtered', async () => {
      const initial = [...models, { id: 'missing', configurationMissing: true }]
      const { host, read } = await mountOpen({
        value: { modelVisibility: { beta: false, old: true, absent: true } },
        catalog: { models: initial, stale: false },
      })
      openModelPreferences()
      const auto = () => screen.getByRole('switch', { name: en.autoEnableNewModels })
      expect(auto().getAttribute('aria-checked')).toBe('true')
      const search = screen.getByLabelText(en.limitsFilterLabel)
      fireEvent.change(search, { target: { value: 'Beta' } })
      await act(async () => { fireEvent.click(auto()) })
      expect(host.mutate).toHaveBeenCalledTimes(1)
      expect(host.mutate).toHaveBeenCalledWith([
        { op: 'set', path: ['autoEnableNewModels'], value: false },
        { op: 'set', path: ['knownModelIds'], value: ['alpha', 'old'] },
      ], 0)
      expect(auto().getAttribute('aria-checked')).toBe('false')
      fireEvent.change(search, { target: { value: '' } })
      expect(['Alpha', 'Beta', 'Old', 'missing'].map(checked)).toEqual([true, false, true, false])
      const expanded = [...initial, { id: 'later' }]
      read.mockResolvedValue({ ok: true, value: { models: expanded, stale: false } })
      await refresh()
      expect(checked('later')).toBe(false)
      await act(async () => { fireEvent.click(auto()) })
      expect(auto().getAttribute('aria-checked')).toBe('true')
      expect(host.form.getSnapshot().value).toMatchObject({
        autoEnableNewModels: true, knownModelIds: [], deferredModelIds: ['later'],
      })
      expect(host.form.getSnapshot().value?.modelVisibility).toEqual({ beta: false, old: true, absent: true })
      expect(host.form.getSnapshot().user).not.toHaveProperty('modelVisibility')
      read.mockResolvedValue({ ok: true, value: { models: [...expanded, { id: 'newest' }], stale: false } })
      await refresh()
      expect(['Alpha', 'Beta', 'Old', 'later', 'newest'].map(checked)).toEqual([true, false, true, false, true])
      await act(async () => { fireEvent.click(auto()) })
      expect(['Alpha', 'Beta', 'Old', 'later', 'newest'].map(checked)).toEqual([true, false, true, false, true])
      await flip('later')
      expect(checked('later')).toBe(true)
      expect(host.form.getSnapshot().user?.modelVisibility).toEqual({ later: true })
    })

    it('does not auto-enable unconfigured or deprecated models when they become usable while auto-enable is off', async () => {
      const { read } = await mountOpen({
        catalog: {
          models: [
            { id: 'alpha', name: 'Alpha' },
            { id: 'missing', name: 'Missing', configurationMissing: true },
            { id: 'old', name: 'Old', deprecated: true },
          ],
          stale: false,
        },
      })
      openModelPreferences()
      const auto = () => screen.getByRole('switch', { name: en.autoEnableNewModels })
      await act(async () => { fireEvent.click(auto()) })
      expect(['Alpha', 'Missing', 'Old'].map(checked)).toEqual([true, false, false])

      read.mockResolvedValueOnce({
        ok: true,
        value: {
          models: [
            { id: 'alpha', name: 'Alpha' },
            { id: 'missing', name: 'Missing' },
            { id: 'old', name: 'Old' },
          ],
          stale: false,
        },
      })
      await refresh()
      expect(['Alpha', 'Missing', 'Old'].map(checked)).toEqual([true, false, false])
    })

    it('refreshes before both transitions when the picker has discovered more models than the page', async () => {
      const { host, read } = await mountOpen({ catalog: { models: [{ id: 'a' }], stale: false } })
      openModelPreferences()
      const auto = () => screen.getByRole('switch', { name: en.autoEnableNewModels })
      read.mockResolvedValueOnce({ ok: true, value: { models: [{ id: 'a' }, { id: 'b' }], stale: false } })
      await act(async () => { fireEvent.click(auto()) })
      expect(host.form.getSnapshot().value?.knownModelIds).toEqual(['a', 'b'])
      expect(checked('b')).toBe(true)
      read.mockResolvedValueOnce({ ok: true, value: { models: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], stale: false } })
      await act(async () => { fireEvent.click(auto()) })
      expect(host.form.getSnapshot().value?.deferredModelIds).toEqual(['c'])
      expect(checked('c')).toBe(false)
    })

    it('does not save a cached catalog if the pre-toggle refresh fails', async () => {
      const { host, read } = await mountOpen()
      openModelPreferences()
      read.mockRejectedValueOnce(new Error('offline'))
      const auto = screen.getByRole<HTMLButtonElement>('switch', { name: en.autoEnableNewModels })
      await act(async () => { fireEvent.click(auto) })
      expect(host.mutate).not.toHaveBeenCalled()
      expect(auto.getAttribute('aria-checked')).toBe('true')
      expect(screen.getByText(en.modelsStale)).toBeTruthy()
      expect(checked('Alpha')).toBe(true)
    })

    it('does not apply a pending toggle to a newer settings revision', async () => {
      const { host, read } = await mountOpen()
      openModelPreferences()
      const pending = Promise.withResolvers<{ ok: true; value: GoModelCatalog }>()
      read.mockReturnValueOnce(pending.promise)
      const auto = screen.getByRole<HTMLButtonElement>('switch', { name: en.autoEnableNewModels })
      await act(async () => { fireEvent.click(auto) })
      expect(auto.disabled).toBe(true)
      await act(async () => {
        host.publish({ revision: 1 })
        pending.resolve({ ok: true, value: { models, stale: false } })
      })
      expect(host.mutate).not.toHaveBeenCalled()
      expect(auto.disabled).toBe(false)
      expect(screen.getByText(en.pickerFailed)).toBeTruthy()
    })

    it('keeps the default and current models on when the atomic save fails', async () => {
      const { host } = await mountOpen()
      openModelPreferences()
      host.mutate.mockResolvedValueOnce(false)
      const auto = screen.getByRole('switch', { name: en.autoEnableNewModels })
      await act(async () => { fireEvent.click(auto) })
      expect(screen.getByRole('alert').textContent).toBe(en.pickerFailed)
      expect(auto.getAttribute('aria-checked')).toBe('true')
      expect(checked('Alpha')).toBe(true)
      expect(host.form.getSnapshot().user).toEqual({})
    })

    it('keeps new models off after a catalog refresh and lets the disabled filter enable them', async () => {
      const { host, read } = await mountOpen({
        value: { autoEnableNewModels: false, modelVisibility: { alpha: true } },
        catalog: { models: [models[0]!], stale: false },
      })
      read.mockResolvedValueOnce({ ok: true, value: { models: models.slice(0, 2), stale: false } })
      await refresh()
      expect(checked('Alpha')).toBe(true)
      expect(checked('Beta')).toBe(false)
      fireEvent.click(screen.getByRole('button', { name: new RegExp(en.filterDisabled + ' 1') }))
      openBatchMenu()
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.modelsEnableAll })) })
      expect(host.mutate).toHaveBeenCalledWith([{ op: 'set', path: ['modelVisibility', 'beta'], value: true }], 0)
      expect(host.form.getSnapshot().value).toMatchObject({ autoEnableNewModels: false, modelVisibility: { alpha: true, beta: true } })
    })

    it('keeps the model list clean and shows each model\'s gateway tariff in the parameter card', async () => {
      const money = (rate: number): string => new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD',
        currencyDisplay: 'narrowSymbol', minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(rate)
      const tier = { inputTokensAbove: 200000, input: 2, output: 8, cacheRead: 0.2, cacheWrite: 0 }
      const priced: GoModel = { id: 'priced', name: 'Priced', price: {
        input: 1, output: 4, cacheRead: 0.1, cacheWrite: 0, multipliers: true, tiers: [tier] } }
      const free: GoModel = { id: 'free-model', name: 'Free Model',
        price: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }
      await mountOpen({ catalog: { models: [priced, free, { id: 'bare', name: 'Bare' }], stale: false } })

      const list = screen.getByRole('group', { name: en.modelsLabel })
      expect(within(list).getByRole('button', { name: /^Priced$/ }).textContent).not.toContain('$')
      expect(within(list).getByRole('button', { name: /^Bare$/ }).textContent).not.toContain('$')
      const card = within(screen.getByRole('region', { name: en.modelDetails }))
      expect(card.getByText(en.priceInput)).toBeTruthy()
      expect(card.getByText(money(1))).toBeTruthy()
      expect(card.getByText(money(4))).toBeTruthy()
      expect(card.getByText(money(0.1))).toBeTruthy()
      expect(card.getByText(t('priceTier', { context: new Intl.NumberFormat(undefined).format(tier.inputTokensAbove),
        rates: `${t('priceInput')} ${money(2)} · ${t('priceOutput')} ${money(8)} · ${t('priceCacheRead')} ${money(0.2)}` }))).toBeTruthy()
      expect(card.getByText(en.priceMultiplier)).toBeTruthy()

      await act(async () => { fireEvent.click(within(list).getByRole('button', { name: /^Bare$/ })) })
      expect(card.getByText(en.priceUnpublished)).toBeTruthy()

      await act(async () => { fireEvent.click(within(list).getByRole('button', { name: /^Free Model/ })) })
      const freeCard = within(screen.getByRole('region', { name: en.modelDetails }))
      expect(freeCard.getByText(en.priceFree)).toBeTruthy()
    })

    it('renders the live relative price and peak schedule in model details', async () => {
      const deepseek: GoModel = {
        id: 'deepseek-v4-pro',
        name: 'DeepSeek V4 Pro',
        price: { input: 0.66, output: 1.98, cacheRead: 0.022, cacheWrite: 0, multipliers: true },
        goMonthlyUsage: 15,
        pricingMultipliers: [{
          when: { utc_days: { in: ['mon'] }, utc_hours: { gte: '01:00', lt: '04:00' } },
          factor: 2,
        }],
      }
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(Date.parse('2026-11-16T00:59:30Z'))
      try {
        await mountOpen({
          catalog: { models: [deepseek], stale: false },
        })
        const list = screen.getByRole('group', { name: en.modelsLabel })
        const rowButton = within(list).getByRole('button', { name: /^DeepSeek V4 Pro\b/ })
        expect(rowButton.textContent).toContain('8.40×')
        expect(rowButton.querySelector('[class*="modelMultiplier"]')?.getAttribute('title')).toBeNull()

        const card = within(screen.getByRole('region', { name: en.modelDetails }))
        expect(card.getByText(t('modelMultiplierTooltip', { rate: '8.40×' }))).toBeTruthy()
        expect(card.getByText(t('modelMultiplierBasisNote', { allowance: '$15' }))).toBeTruthy()
        expect(card.getByText(t('modelMultiplierPeakScheduleNote', { factor: 2, offPeak: '8.40×', peak: '16.8×' }))).toBeTruthy()
        expect(card.getByText(en.priceLabel)).toBeTruthy()
      } finally {
        vi.useRealTimers()
      }
    })

    it('shows Free badge in Go catalog, hides missing monthly_usage, and refreshes peak transitions in the list', async () => {
      vi.useFakeTimers()
      try {
        vi.setSystemTime(Date.parse('2026-11-16T00:59:30Z'))
        const paidPeak: GoModel = {
          id: 'deepseek-v4-pro',
          name: 'DeepSeek V4 Pro',
          price: { input: 0.66, output: 1.98, cacheRead: 0.022, cacheWrite: 0, multipliers: true },
          goMonthlyUsage: 15,
          pricingMultipliers: [{
            when: { utc_days: { in: ['mon'] }, utc_hours: { gte: '01:00', lt: '04:00' } },
            factor: 2,
          }],
        }
        const goFree: GoModel = {
          id: 'beam-free',
          name: 'Beam Free',
          price: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        }
        const noUsage: GoModel = {
          id: 'unmetered',
          name: 'Unmetered',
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

        expect(within(list).getByRole('button', { name: /^Unmetered$/ })).toBeTruthy()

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
      host.mutate.mockRejectedValueOnce(new Error('write refused'))
      await flip('Old')
      expect(checked('Old')).toBe(true)
      expect(screen.getByRole('alert').textContent).toBe(en.pickerFailed)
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
      host.mutate.mockImplementationOnce(() => new Promise<boolean>(resolve => { finish = resolve }))
      await act(async () => { fireEvent.click(toggle('Alpha')) })
      expect(toggle('Alpha').disabled).toBe(true)
      expect(toggle('Old').disabled).toBe(true)
      await act(async () => { fireEvent.click(document.getElementById('opencode-go-tab-overview') as HTMLElement) })
      expect(screen.getByRole<HTMLButtonElement>('switch', { name: en.enabledLabel }).disabled).toBe(true)
      await act(async () => { fireEvent.click(document.getElementById('opencode-go-tab-appearance') as HTMLElement) })
      expect(screen.getByRole<HTMLButtonElement>('switch', { name: en.sidebarEntryLabel }).disabled).toBe(true)
      await act(async () => { finish(false) })
      await openModels()
      expect(checked('Alpha')).toBe(true)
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
      expect(within(details).getByRole('heading', { level: 3 }).textContent).toBe('missing-model')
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
      await act(async () => { fireEvent.click(screen.getByRole('switch', { name: en.enabledLabel })) })
      expect(screen.getByRole('alert').textContent).toBe(en.enabledFailed)
      expect(screen.queryByText(en.pickerFailed)).toBeNull()
      expect(document.getElementById('opencode-go-models')).toBeNull()
    })

    it('marks the models tab when the listing is stale, and reports it inside', async () => {
      await mount({ catalog: { models, stale: true, error: 'request timed out' } })
      expect(screen.getByRole('tab', { name: en.settingsTabModels }).hasAttribute('data-marked')).toBe(true)
      expect(document.getElementById('opencode-go-models')).toBeNull()
      await openModels()
      expect(screen.getByRole('alert').textContent).toBe(en.modelsStale)
      expect(screen.getByText('request timed out')).toBeTruthy()
    })

    it('does not offer undo for a rejected batch or lose an undo after a rejected restore', async () => {
      const { host } = await mountOpen()
      host.mutate.mockResolvedValueOnce(false)
      openBatchMenu()
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.modelsDisableAll })) })
      expect(screen.queryByRole('button', { name: en.modelsBatchUndo })).toBeNull()
      expect(checked('Alpha')).toBe(true)
      openBatchMenu()
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.modelsDisableAll })) })
      host.mutate.mockResolvedValueOnce(false)
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.modelsBatchUndo })) })
      expect(screen.getByRole('button', { name: en.modelsBatchUndo })).toBeTruthy()
      expect(checked('Alpha')).toBe(false)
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

      expect(batchButtons().enableAll.disabled).toBe(false)
      expect(batchButtons().disableAll.disabled).toBe(false)

      const firstEnable = batchButtons().enableAll
      await act(async () => { fireEvent.click(firstEnable) })
      expect(host.mutate).toHaveBeenCalledTimes(1)
      expect(host.mutate).toHaveBeenLastCalledWith([{ op: 'set', path: ['modelVisibility', 'old'], value: true }], 0)
      expect(checked('Alpha')).toBe(true)
      expect(checked('Beta')).toBe(true)
      expect(checked('Old')).toBe(true)
      expect(checked('Missing')).toBe(false)
      expect(batchButtons().enableAll.disabled).toBe(true)
      expect(batchButtons().disableAll.disabled).toBe(false)

      const firstDisable = batchButtons().disableAll
      await act(async () => { fireEvent.click(firstDisable) })
      expect(host.mutate).toHaveBeenCalledTimes(2)
      expect(host.mutate).toHaveBeenLastCalledWith([{ op: 'set', path: ['modelVisibility', 'alpha'], value: false }, { op: 'set', path: ['modelVisibility', 'beta'], value: false }, { op: 'set', path: ['modelVisibility', 'old'], value: false }], 1)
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
          models,
        },
      })
      const batchButtons = () => {
        openBatchMenu()
        return {
          enableAll: screen.getByRole<HTMLButtonElement>('button', { name: en.modelsEnableAll }),
          disableAll: screen.getByRole<HTMLButtonElement>('button', { name: en.modelsDisableAll }),
        }
      }

      fireEvent.change(screen.getByLabelText(en.limitsFilterLabel), { target: { value: 'beta' } })
      expect(batchButtons().enableAll.disabled).toBe(false)
      expect(batchButtons().disableAll.disabled).toBe(true)
      const betaEnable = batchButtons().enableAll
      await act(async () => { fireEvent.click(betaEnable) })
      expect(host.mutate).toHaveBeenLastCalledWith([{ op: 'set', path: ['modelVisibility', 'beta'], value: true }], 0)

      fireEvent.change(screen.getByLabelText(en.limitsFilterLabel), { target: { value: '' } })
      openFilterSortMenu()
      fireEvent.click(screen.getByRole('button', { name: new RegExp(en.filterDeprecated + '\\s*1') }))
      expect(batchButtons().enableAll.disabled).toBe(false)
      expect(batchButtons().disableAll.disabled).toBe(true)
      const oldEnable = batchButtons().enableAll
      await act(async () => { fireEvent.click(oldEnable) })
      expect(host.mutate).toHaveBeenLastCalledWith([{ op: 'set', path: ['modelVisibility', 'old'], value: true }], 1)

      fireEvent.change(screen.getByLabelText(en.limitsFilterLabel), { target: { value: 'does-not-exist' } })
      expect(batchButtons().enableAll.disabled).toBe(true)
      expect(batchButtons().disableAll.disabled).toBe(true)

    })

    it('disables batch buttons while a write is pending, when read-only, or when only configurationMissing models exist', async () => {
      await mountOpen({ catalog: { models: [{ id: 'm', name: 'Missing', configurationMissing: true }], stale: false } })
      openBatchMenu()
      expect(screen.getByRole<HTMLButtonElement>('button', { name: en.modelsEnableAll }).disabled).toBe(true)
      expect(screen.getByRole<HTMLButtonElement>('button', { name: en.modelsDisableAll }).disabled).toBe(true)

      cleanup()
      const next = await mountOpen()
      const applySet = next.host.mutate.getMockImplementation()!
      let finish!: (accepted: boolean) => void
      next.host.mutate.mockImplementationOnce((field, value) => new Promise<boolean>(resolve => {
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

    it('supports enabled/disabled filters, sorting, undo for batch toggles and upstream modality states', async () => {
      const richModels: GoModel[] = [
        {
          id: 'small-fast', name: 'Small Fast', contextWindow: 64_000, maxTokens: 16_384, releaseDate: '2026-09-01',
          inputModalities: ['text', 'image', 'pdf'],
          price: { input: 0.5, output: 1.5, cacheRead: 0.05, cacheWrite: 0 },
          goMonthlyUsage: 15,
          reasoningBudget: { min: 1024, max: 16384 },
        },
        {
          id: 'big-pro', name: 'Big Pro', contextWindow: 256_000, maxTokens: 32_768, releaseDate: '2026-10-01',
          price: { input: 2, output: 6, cacheRead: 0.2, cacheWrite: 0 },
          goMonthlyUsage: 15,
        },
        { id: 'old', name: 'Old', deprecated: true, contextWindow: 32_000, releaseDate: '2025-01-01' },
      ]
      const { host } = await mountOpen({ catalog: { models: richModels, stale: false } })

      fireEvent.click(screen.getByRole('button', { name: new RegExp(en.filterDisabled + ' 1') }))
      expect(within(screen.getByRole('group', { name: en.modelsLabel })).getAllByRole('button').map(b => b.textContent)).toEqual([expect.stringContaining('Old')])
      fireEvent.click(screen.getByRole('button', { name: new RegExp(en.filterAll + ' 3') }))

      expect(screen.getByRole('button', { name: en.modelsFilterSortLabel }).textContent).toContain(en.modelsFilterSortBtn)
      openFilterSortMenu()
      fireEvent.click(screen.getByRole('button', { name: en.modelSortContext }))
      const sortedNames = within(screen.getByRole('group', { name: en.modelsLabel })).getAllByRole('button').map(b => b.textContent)
      expect(sortedNames[0]).toContain('Big Pro')
      const sortTrigger = screen.getByRole('button', { name: `${en.modelsFilterSortLabel}: ${en.modelSortShort_context}` })
      expect(sortTrigger.textContent).toContain(en.modelSortShort_context)
      expect(sortTrigger.getAttribute('title')).toBe(en.modelSortShort_context)

      openBatchMenu()
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.modelsEnableAll })) })
      expect(screen.getByText(t('modelsBatchEnabled', { count: 1 }))).toBeTruthy()
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.modelsBatchUndo })) })
      expect(host.mutate).toHaveBeenLastCalledWith([{ op: 'set', path: ['modelVisibility', 'old'], value: false }], 1)

      fireEvent.click(within(screen.getByRole('group', { name: en.modelsLabel })).getByRole('button', { name: /Small Fast/ }))
      const details = screen.getByRole('region', { name: en.modelDetails })
      expect(details.querySelector('[data-state="upstream"]')?.textContent).toBe(en.modalityPdf)
      expect(details.querySelectorAll('[data-state="forwarded"]').length).toBe(2)

      openModelBudgetTab()
      expect(within(details).getByRole('textbox', { name: en.modelBudgetContextLabel }).getAttribute('placeholder')).toBe('Default 64')
      expect(within(details).queryByRole('button', { name: '+4K' })).toBeNull()
    })

    it('combines customized, visibility and release filters and keeps counts and summary in sync', async () => {
      const today = new Date().toISOString().slice(0, 10)
      const filteredModels: GoModel[] = [
        { id: 'fresh-custom', name: 'Fresh Custom', releaseDate: today },
        { id: 'effort-custom', name: 'Effort Custom', efforts: ['low', 'high'] },
        { id: 'deprecated-custom', name: 'Deprecated Custom', deprecated: true },
        { id: 'plain', name: 'Plain' },
      ]
      const { host } = await mountOpen({
        catalog: { models: filteredModels, stale: false },
        value: {
          autoEnableNewModels: false,
          modelVisibility: { 'fresh-custom': true, 'effort-custom': false, 'deprecated-custom': true, plain: false },
          modelContextWindows: { 'fresh-custom': 200_000, 'deprecated-custom': 100_000 },
          modelDefaultEffort: { 'effort-custom': 'high' },
        },
      })
      const quick = (label: string, count: number) => screen.getByRole('button', { name: `${label} ${count}` })
      const menu = () => screen.getByRole('group', { name: en.modelsFilterSortLabel })
      const attribute = (label: string, count: number) => within(menu()).getByRole('button', { name: `${label} ${count}` })
      const list = () => within(screen.getByRole('group', { name: en.modelsLabel })).getAllByRole('button')
        .map(button => button.textContent ?? '')

      expect(quick(en.filterAll, 4).getAttribute('aria-pressed')).toBe('true')
      expect(quick(en.filterEnabled, 2)).toBeTruthy()
      expect(quick(en.filterDisabled, 2)).toBeTruthy()
      const listElement = screen.getByRole('group', { name: en.modelsLabel })
      listElement.scrollTop = 64
      fireEvent.click(quick(en.filterAll, 4))
      expect(listElement.scrollTop).toBe(64)
      openFilterSortMenu()
      expect(attribute(en.filterCustomized, 3).getAttribute('title')).toBe(en.filterCustomizedHint)
      fireEvent.click(attribute(en.filterCustomized, 3))
      expect(listElement.scrollTop).toBe(0)
      expect(screen.getByRole('group', { name: en.modelsFilterSortLabel })).toBeTruthy()
      expect(attribute(en.filterCustomized, 3).getAttribute('aria-pressed')).toBe('true')
      expect(list()).toHaveLength(3)
      expect(list().join(' ')).toContain('Effort Custom')
      expect(quick(en.filterAll, 3)).toBeTruthy()
      expect(quick(en.filterEnabled, 2)).toBeTruthy()
      expect(quick(en.filterDisabled, 1)).toBeTruthy()
      const customTrigger = screen.getByRole('button', { name: `${en.modelsFilterSortLabel}: ${en.filterCustomized}` })
      expect(customTrigger.textContent).toContain(en.filterCustomized)
      expect(customTrigger.getAttribute('title')).toBe(en.filterCustomized)

      fireEvent.click(quick(en.filterEnabled, 2))
      expect(list()).toHaveLength(2)
      expect(list().join(' ')).toContain('Fresh Custom')
      expect(list().join(' ')).toContain('Deprecated Custom')
      openFilterSortMenu()
      fireEvent.click(attribute(en.filterNew, 1))
      expect(list()).toHaveLength(1)
      expect(list()[0]).toContain('Fresh Custom')
      expect(quick(en.filterAll, 1)).toBeTruthy()
      expect(quick(en.filterEnabled, 1)).toBeTruthy()
      expect(quick(en.filterDisabled, 0)).toBeTruthy()
      expect(attribute(en.filterCustomized, 1).getAttribute('aria-pressed')).toBe('true')
      expect(attribute(en.filterNew, 1).getAttribute('aria-pressed')).toBe('true')
      const combinedName = `${en.modelsFilterSortLabel}: ${en.filterNew} · ${en.filterCustomized}`
      expect(screen.getByRole('button', { name: combinedName }).textContent).toContain(`${en.filterNew} +1`)
      fireEvent.click(within(menu()).getByRole('button', { name: en.modelSortContext }))
      expect(screen.queryByRole('group', { name: en.modelsFilterSortLabel })).toBeNull()
      const sortedTrigger = screen.getByRole('button', { name: `${combinedName} · ${en.modelSortShort_context}` })
      expect(sortedTrigger.textContent).toContain(`${en.filterNew} +1 · ${en.modelSortShort_context}`)
      expect(sortedTrigger.getAttribute('title')).toBe(`${en.filterNew} · ${en.filterCustomized} · ${en.modelSortShort_context}`)

      openFilterSortMenu()
      fireEvent.click(within(menu()).getByRole('button', { name: en.modelsResetFilterSort }))
      expect(list()).toHaveLength(4)
      const resetTrigger = screen.getByRole('button', { name: en.modelsFilterSortLabel })
      expect(resetTrigger.textContent).toContain(en.modelsFilterSortBtn)
      expect(resetTrigger.getAttribute('title')).toBe(en.modelsFilterSortBtn)
      expect(quick(en.filterAll, 4).getAttribute('aria-pressed')).toBe('true')
      expect(quick(en.filterEnabled, 2).getAttribute('aria-pressed')).toBe('false')

      openFilterSortMenu()
      fireEvent.click(attribute(en.filterCustomized, 3))
      fireEvent.click(quick(en.filterDisabled, 1))
      expect(list()).toHaveLength(1)
      expect(list()[0]).toContain('Effort Custom')
      openBatchMenu()
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.modelsEnableAll })) })
      expect(host.mutate).toHaveBeenLastCalledWith([{ op: 'set', path: ['modelVisibility', 'effort-custom'], value: true }], 0)
      expect(screen.queryByRole('group', { name: en.modelsLabel })).toBeNull()
      expect(screen.getByText(en.limitsNoFilterMatches)).toBeTruthy()
    })

  })
})

describe("account pool cards and quota rows", () => {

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
    const readPool = vi.fn(async (): Promise<{ ok: true; value: AccountPoolStatus }> => {
      const config = server.value()
      server.health.reconcile(config)
      for (const { apiKeyEnv: ref } of accountsOf(config)) {
        const key = server.secrets.get(ref)
        server.health.publish(ref, server.health.version(ref), key ? { key } : 'unavailable')
      }
      return { ok: true, value: server.manager.readPool() }
    })
    const controller = sectionController(host.form, {
      describeCredentials: credentials.describe, readUsage: read, execute, readPool,
    })
    controllers.push(controller)
    return { host, server, credentials, secrets: server.secrets, read, readPool, execute, controller, actions: controller.accounts.actions }
  }

  function mountAccounts(fixture: ReturnType<typeof setup>) {
    const useSnapshot = bindSnapshotSelector(fixture.controller.inject().hooks.opencodeGo)
    function LiveAccounts() {
      const snapshot = useSnapshot(state => state)
      return <AccountsCard defaultOpen state={snapshot.accounts} actions={fixture.actions} writable={snapshot.writable} t={t} />
    }
    return render(<LiveAccounts />)
  }

  it('keeps the global radio selection separate from the smart routing checkboxes', async () => {
    const fixture = setup({ accounts: [accounts[0]!, { ...accounts[1]!, enabled: false }] })
    mountAccounts(fixture)
    const click = async (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
    await click(en.modeSingle)
    expect(screen.getByText(en.singleMissing)).toBeTruthy()
    const backup = () => screen.getByRole<HTMLInputElement>('radio', { name: t('singleSelect', { name: 'Backup' }) })
    await act(async () => { fireEvent.click(backup()) })
    expect(backup().checked).toBe(true)
    expect(fixture.server.value()).toMatchObject({ accountMode: 'single', singleAccountId: 'b' })
    await click(en.modeSmart)
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: t('poolEnable', { name: 'Backup' }) }).checked).toBe(false)
    await click(en.modeSingle)
    expect(backup().checked).toBe(true)
    await click(t('accountsDetails', { name: 'Backup' }))
    await click(en.accountRemove)
    expect(screen.getByText(en.singleRemove)).toBeTruthy()
    await click(en.accountRemoveConfirm)
    expect(screen.getByText(en.singleMissing)).toBeTruthy()
    expect(screen.getByRole<HTMLInputElement>('radio').checked).toBe(false)
  })

  it('uses the pool without a migration write and pauses when every account is disabled', async () => {
    const fixture = setup()
    mountAccounts(fixture)
    await screen.findByText(t('poolAvailability', { ready: 2, total: 2 }))
    expect(fixture.execute).not.toHaveBeenCalled()
    expect(document.querySelector('[data-account-handle]')).toBeNull()
    expect(document.querySelector('[data-account-policy]')).toBeNull()
    expect(screen.getAllByRole('progressbar')).toHaveLength(6)
    expect(screen.getByText(t('poolAvailability', { ready: 2, total: 2 }))).toBeTruthy()
    for (const { name, apiKeyEnv } of accounts) {
      const toggle = screen.getByRole<HTMLInputElement>('checkbox', { name: t('poolEnable', { name }) })
      await act(async () => { fireEvent.click(toggle) })
      expect(fixture.execute).toHaveBeenLastCalledWith({ kind: 'set-account-enabled', ref: apiKeyEnv, value: false })
      expect(toggle.checked).toBe(false)
    }
    expect(screen.getByText(en.poolPaused)).toBeTruthy()
    expect(fixture.secrets.size).toBe(2)
    expect(screen.queryByRole('progressbar')).toBeNull()
  })

  it('shows duplicate credentials on collapsed rows and recovers eligibility when the key changes', async () => {
    const fixture = setup()
    mountAccounts(fixture)
    await screen.findByText(t('poolAvailability', { ready: 2, total: 2 }))
    await act(async () => { await fixture.actions.replaceAccountKey('ACCOUNT_B', 'secret-a') })
    const warning = t('poolDuplicate', { name: 'Primary' })
    const warningNode = await screen.findByText(warning)
    expect(warningNode.closest('[data-account-row]')?.getAttribute('data-account-row')).toBe('ACCOUNT_B')
    expect(screen.getByText(t('poolAvailability', { ready: 1, total: 2 }))).toBeTruthy()
    expect(document.body.textContent).not.toContain('secret-a')
    await act(async () => { await fixture.actions.replaceAccountKey('ACCOUNT_B', 'different-key') })
    expect(screen.queryByText(warning)).toBeNull()
    expect(screen.getByText(t('poolAvailability', { ready: 2, total: 2 }))).toBeTruthy()
  })

  it('keeps the enable checkbox and details toggle accessible on each pool row', async () => {
    const fixture = setup()
    mountAccounts(fixture)
    const row = document.querySelector('[data-account-row="ACCOUNT_A"]') as HTMLElement
    const main = row.querySelector('[data-account-main]') as HTMLElement
    const name = within(row).getByText('Primary')
    expect(main.contains(name)).toBe(true)
    expect(row.querySelector('[data-account-participation]')).toBeNull()
    expect(within(main).getByRole<HTMLInputElement>('checkbox').checked).toBe(true)
    const focusables = main.querySelectorAll<HTMLElement>(
      'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
    )
    expect(focusables[focusables.length - 1]).toBe(main.querySelector('[data-account-toggle]'))
  })

  it('clears stale cooldowns when an account is disabled and accepts the matching late refresh', async () => {
    const fixture = setup()
    const pool = (await fixture.readPool()).value
    fixture.readPool.mockResolvedValueOnce({ ok: true, value: { ...pool, coolingRefs: ['ACCOUNT_B'] } })
    mountAccounts(fixture)
    await screen.findByText(t('poolAvailability', { ready: 1, total: 2 }))
    const pending = Promise.withResolvers<{ ok: true; value: AccountPoolStatus }>()
    fixture.readPool.mockReturnValueOnce(pending.promise)
    await act(async () => fireEvent.click(screen.getByRole<HTMLInputElement>('checkbox', { name: t('poolEnable', { name: 'Backup' }) })))
    expect(fixture.controller.accounts.state().pool).toBeUndefined()
    const next = await fixture.readPool()
    await act(async () => pending.resolve(next))
    expect(fixture.controller.accounts.state().pool).toMatchObject({ eligibleRefs: ['ACCOUNT_A'], coolingRefs: [] })
    expect(screen.getByText(en.poolOff)).toBeTruthy()
  })

  it('leaves the account enabled after a rejected write and blocks read-only edits', async () => {
    const fixture = setup()
    mountAccounts(fixture)
    const toggle = screen.getByRole<HTMLInputElement>('checkbox', { name: t('poolEnable', { name: 'Primary' }) })
    fixture.server.settings.mutate.mockRejectedValueOnce(new Error('write refused'))
    await act(async () => fireEvent.click(toggle))
    expect(screen.getByRole('alert').textContent).toBe(en.accountsWriteFailed)
    expect(toggle.checked).toBe(true)
    expect(toggle.disabled).toBe(false)
    await act(async () => fixture.host.publish({ writable: false }))
    expect(toggle.disabled).toBe(true)
  })

  it('ignores a stale pool response after a credential update invalidates it', async () => {
    const fixture = setup()
    const stale = Promise.withResolvers<{ ok: true; value: AccountPoolStatus }>()
    const original = await fixture.readPool()
    fixture.readPool.mockReturnValueOnce(stale.promise)
    mountAccounts(fixture)
    expect(fixture.controller.accounts.state().pool).toBeUndefined()
    fixture.secrets.delete('ACCOUNT_B')
    await act(async () => fixture.controller.accounts.refreshCredential('ACCOUNT_B'))
    await screen.findByText(en.keyMissing)
    await act(async () => stale.resolve(original))
    expect(fixture.controller.accounts.state().pool?.eligibleRefs).toEqual(['ACCOUNT_A'])
  })

  it('retries a pending credential check without blocking other accounts', async () => {
    const third = { id: 'pending', name: 'Pending', apiKeyEnv: 'ACCOUNT_PENDING' }
    const fixture = setup({ apiKeyEnv: 'ACCOUNT_A', accounts: [...accounts, third] })
    fixture.readPool.mockResolvedValueOnce({ ok: true, value: { eligibleRefs: ['ACCOUNT_A', 'ACCOUNT_B'], configuredCount: 2, ready: true,
      accounts: [...accounts.map(account => ({ ref: account.apiKeyEnv, state: 'configured' as const })), { ref: third.apiKeyEnv, state: 'unknown' }] } })
    mountAccounts(fixture)
    await screen.findByText(t('poolAvailability', { ready: 2, total: 3 }))
    await waitFor(() => expect(fixture.controller.accounts.state().pool?.accounts[2]?.state).toBe('unavailable'))
    expect(fixture.readPool).toHaveBeenCalledTimes(2)
  })

  it('keeps rejected account form input and clears it only after a successful submission', async () => {
    const fixture = setup()
    fixture.actions.addAccount = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    const props = { state: fixture.controller.accounts.state(), actions: fixture.actions, writable: true, t }
    render(<AccountsCard {...props} />)
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en.poolTitle) }))
    fireEvent.click(screen.getByRole('button', { name: en.accountAdd }))
    fireEvent.change(screen.getByLabelText(en.accountName), { target: { value: 'Work' } })
    fireEvent.change(screen.getByLabelText(en.keyLabel), { target: { value: 'private-new-key' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.accountConfirm })) })
    expect((screen.getByLabelText(en.keyLabel) as HTMLInputElement).value).toBe('private-new-key')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.accountConfirm })) })
    expect(screen.queryByLabelText(en.accountName)).toBeNull()
    fixture.controller.dispose()
  })

  it('scopes sensitive input to one editor and returns keyboard focus after Escape', async () => {
    const fixture = setup()
    mountAccounts(fixture)
    for (const name of ['Primary', 'Backup']) {
      fireEvent.click(await screen.findByRole('button', { name: t('accountsDetails', { name }) }))
    }
    const [primary, backup] = screen.getAllByRole('button', { name: en.accountReplaceKey })
    fireEvent.click(primary)
    fireEvent.change(screen.getByLabelText(en.keyLabel), { target: { value: 'unsaved' } })
    fireEvent.click(screen.getByRole('button', { name: en.accountKeyShow }))
    fireEvent.click(backup)
    const input = screen.getByLabelText<HTMLInputElement>(en.keyLabel)
    expect(document.activeElement).toBe(input)
    expect(input.type).toBe('password')
    expect(input.value).toBe('')
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByLabelText(en.keyLabel)).toBeNull()
    expect(document.activeElement).toBe(backup)
    fireEvent.click(screen.getByRole('button', { name: en.accountAdd }))
    fireEvent.keyDown(screen.getByLabelText(en.accountName), { key: 'Escape' })
    expect(document.activeElement).toBe(screen.getByRole('button', { name: en.accountAdd }))
    expect(fixture.execute).not.toHaveBeenCalled()
  })

  it('ships folded, and keeps every account row detail closed until its disclosure opens', async () => {
    const fixture = setup()
    await fixture.controller.accounts.refresh()
    render(<AccountsCard state={fixture.controller.accounts.state()} actions={fixture.actions} writable t={t} />)
    const trigger = screen.getByRole('button', { name: new RegExp(en.poolTitle) })
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('button', { name: en.accountAdd })).toBeNull()
    expect(screen.getByText(t('poolLoad', { requests: 0, sessions: 0 }))).toBeTruthy()
    expect(screen.queryByRole('switch')).toBeNull()
    fireEvent.click(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('button', { name: en.accountAdd })).toBeTruthy()
    expect(screen.queryByText(en.keyConfigured)).toBeNull()
    expect(screen.getAllByRole('checkbox')).toHaveLength(2)
    expect(screen.getAllByRole('progressbar')).toHaveLength(6)
    fireEvent.click(screen.getByRole('button', { name: t('accountsDetails', { name: 'Primary' }) }))
    expect(screen.getByText(en.keyConfigured)).toBeTruthy()
    expect(screen.getAllByText(new RegExp(en.usage_weekly))).toHaveLength(2)
    expect(screen.getByRole('button', { name: t('accountsDetailsHide', { name: 'Primary' }) })).toBeTruthy()
    fixture.controller.dispose()
  })

  it('reports the reason a row could not read its quota, without any credential value', async () => {
    const fixture = setup()
    const message = 'OpenCode Go usage unavailable (HTTP 403). Check your API key and Go subscription permissions. '
      + 'Upstream: This workspace does not have permission to read Go usage; check that the Go subscription is active for the workspace that owns this API key.'
    fixture.read.mockRejectedValue(Object.assign(new Error(message), { code: 'opencode-go/usage-unavailable' }))
    await fixture.controller.accounts.refresh()
    expect(fixture.controller.accounts.state().entries[0]).toMatchObject({
      failed: true, problem: message,
    })
    render(<AccountsCard state={fixture.controller.accounts.state()} actions={fixture.actions} writable t={t} />)
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en.poolTitle) }))
    expect(screen.getAllByText(message)).toHaveLength(2)
    expect(JSON.stringify(fixture.controller.accounts.state())).not.toContain('secret-a')
    fixture.controller.dispose()
  })

  it('carries one refresh stamp in the header and none under a row', async () => {
    const fixture = setup()
    await fixture.controller.accounts.refresh()
    render(<AccountsCard state={fixture.controller.accounts.state()} actions={fixture.actions} writable t={t} />)
    expect(screen.getAllByText(new RegExp(`^${en.usageLastUpdated}`))).toHaveLength(1)
    const trigger = screen.getByRole('button', { name: new RegExp(en.poolTitle) })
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
    await fixture.controller.accounts.refresh()
    render(<AccountsCard state={fixture.controller.accounts.state()} actions={fixture.actions} writable t={t} />)
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en.poolTitle) }))
    const row = screen.getByRole('button', { name: t('accountsDetails', { name: 'Primary' }) }).closest('[data-account-row]') as HTMLElement
    fireEvent.click(within(row).getByRole('button', { name: t('accountsDetails', { name: 'Primary' }) }))
    for (const name of [en.accountRename, en.accountReplaceKey, en.accountRemove]) {
      expect(within(row).getByRole('button', { name })).toBeTruthy()
    }
    expect(within(row).queryByRole('button', { name: /^move/i })).toBeNull()
    fixture.controller.dispose()
  })

  it('draws the row quota as one continuous bar with a trailing reading', async () => {
    const fixture = setup()
    await fixture.controller.accounts.refresh()
    render(<AccountsCard state={fixture.controller.accounts.state()} actions={fixture.actions} writable t={t} />)
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en.poolTitle) }))
    const bar = screen.getByRole('progressbar', { name: `Primary ${en.usage_rolling}` })
    expect(bar.getAttribute('aria-valuenow')).toBe('10')
    expect(bar.getAttribute('data-level')).toBe('ok')
    expect(bar.querySelectorAll('span')).toHaveLength(1)
    expect((bar.firstElementChild as HTMLElement).style.width).toBe('10%')
    fixture.controller.dispose()
  })

  it('separates identity header from the bottom edge bar when folded and splits management above Bento quotas when open', async () => {
    const fixture = setup()
    await fixture.controller.accounts.refresh()
    const state = fixture.controller.accounts.state()
    const row = () => document.querySelector('[data-account-row="ACCOUNT_A"]') as HTMLElement
    const main = () => row().querySelector('[data-account-main]') as HTMLElement
    const { unmount } = render(<AccountsCard state={state} actions={fixture.actions} writable t={t} />)
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en.poolTitle) }))
    expect(within(main()).getByText('Primary').getAttribute('title')).toBe('Primary')
    expect(within(row()).getByRole('progressbar', { name: `Primary ${en.usage_rolling}` })).toBeTruthy()
    fireEvent.click(within(main()).getByRole('button', { name: t('accountsDetails', { name: 'Primary' }) }))
    const detail = row().querySelector('[data-account-detail]') as HTMLElement
    const manage = detail.querySelector('[data-account-manage]') as HTMLElement
    const quotas = detail.querySelector('[data-account-quotas]') as HTMLElement
    expect(Boolean(manage.compareDocumentPosition(quotas) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true)
    expect(within(quotas).getAllByRole('progressbar')).toHaveLength(3)
    expect(within(row()).getAllByRole('progressbar')).toHaveLength(3)
    unmount()
    render(<AccountsCard state={{ ...state, entries: state.entries.map(entry => ({ ...entry, usage: undefined, loading: true })) }}
      actions={fixture.actions} writable t={t} />)
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en.poolTitle) }))
    expect(within(main()).getByText('Primary')).toBeTruthy()
    expect(screen.getAllByText(en.usageLoading)).toHaveLength(2)
    fixture.controller.dispose()
  })

  it('turns the row bar amber at 80% and red once the window is spent', async () => {
    const fixture = setup()
    await fixture.controller.accounts.refresh()
    const state = fixture.controller.accounts.state()
    const level = (rolling: GoUsage['rolling']): string | null => {
      render(<AccountsCard state={{ ...state, entries: [{ ...state.entries[0]!, usage: { ...usage('ACCOUNT_A'), rolling } }] }}
        actions={fixture.actions} writable t={t} />)
      fireEvent.click(screen.getByRole('button', { name: new RegExp(en.poolTitle) }))
      const bar = screen.getByRole('progressbar', { name: `Primary ${en.usage_rolling}` })
      const found = bar.getAttribute('data-level')
      expect(bar.parentElement?.querySelector('strong')?.getAttribute('data-level')).toBe(found)
      fireEvent.click(screen.getByRole('button', { name: t('accountsDetails', { name: 'Primary' }) }))
      const expanded = screen.getByRole('progressbar', { name: `Primary ${en.usage_rolling}` })
      expect(expanded.parentElement?.querySelector('strong')?.getAttribute('data-level')).toBe(found)
      cleanup()
      return found
    }
    expect(level({ status: 'ok', percent: 79, resetsAt: window.resetsAt })).toBe('ok')
    expect(level({ status: 'ok', percent: 80, resetsAt: window.resetsAt })).toBe('high')
    expect(level({ status: 'rate-limited', percent: 100, resetsAt: window.resetsAt })).toBe('limited')
    fixture.controller.dispose()
  })

  it('renders busy accounts with busy tone and inline activity bars', async () => {
    const fixture = setup()
    await fixture.controller.accounts.refresh()
    const state = fixture.controller.accounts.state()
    render(<AccountsCard state={{
      ...state,
      pool: {
        ...state.pool!,
        loads: [{ inFlight: 2, sessions: 1 }, { inFlight: 0, sessions: 0 }],
      },
    }} actions={fixture.actions} writable t={t} />)
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en.poolTitle) }))
    const busy = screen.getByText(en.poolBusy)
    expect(busy.getAttribute('data-tone')).toBe('busy')
    expect(busy.querySelector('svg')).not.toBeNull()
    expect(within(busy.parentElement!).getByText(t('poolLoad', { requests: 2, sessions: 1 }))).toBeTruthy()
    fixture.controller.dispose()
  })

  it('edits a row in place and reports why a quota read failed', async () => {
    const fixture = setup()
    await fixture.controller.accounts.refresh()
    const state = fixture.controller.accounts.state()
    render(<AccountsCard state={{ ...state, entries: state.entries.map((entry, index) => index === 0
      ? { ...entry, failed: true, usage: undefined, problem: 'OpenCode Go usage unavailable (HTTP 401)' }
      : entry) }} actions={fixture.actions} writable t={t} />)
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en.poolTitle) }))
    expect(screen.getByText('OpenCode Go usage unavailable (HTTP 401)')).toBeTruthy()
    expect(screen.getByRole('button', { name: en.usageRetry })).toBeTruthy()
    expect(screen.getByText(t('poolAvailability', { ready: 2, total: 2 }))).toBeTruthy()
    const row = screen.getByRole('button', { name: t('accountsDetails', { name: 'Primary' }) }).closest('[data-account-row]') as HTMLElement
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
    const refreshing = fixture.controller.accounts.refresh()
    await vi.waitFor(() => { expect(fixture.read).toHaveBeenCalledWith('ACCOUNT_A') })
    const [a, b] = store.getSnapshot().accounts.entries
    expect(a).toMatchObject({ apiKeyEnv: 'ACCOUNT_A', configured: true, loading: true })
    expect(a!.usage).toBeUndefined()
    expect(b).toMatchObject({ apiKeyEnv: 'ACCOUNT_B', configured: false })
    render(<AccountsCard state={store.getSnapshot().accounts} actions={fixture.actions} writable t={t} />)
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en.poolTitle) }))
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
    await fixture.controller.accounts.refresh()
    const state = fixture.controller.accounts.state()
    expect(state.failure).toBe('read')
    expect(state.entries.every(entry => entry.failed === true && entry.configured === undefined)).toBe(true)
    render(<AccountsCard state={state} actions={fixture.actions} writable t={t} />)
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en.poolTitle) }))
    expect(screen.queryByText(en.usageLoading)).toBeNull()
    expect(screen.getAllByText(en.accountsStatusUnknown)).toHaveLength(2)
    expect(screen.getByText(en.accountsReadFailed)).toBeTruthy()
    fixture.controller.dispose()
  })

  it('recovers the add entry when a concurrent settings update removes its editing row', async () => {
    const fixture = setup()
    await fixture.controller.accounts.refresh()
    const removeAccount = vi.fn(async () => false)
    const base = { actions: { ...fixture.actions, removeAccount }, writable: true, t }
    const view = render(<AccountsCard {...base} state={fixture.controller.accounts.state()} />)
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en.poolTitle) }))
    const row = screen.getByRole('button', { name: t('accountsDetails', { name: 'Primary' }) }).closest('[data-account-row]') as HTMLElement
    fireEvent.click(within(row).getByRole('button', { name: t('accountsDetails', { name: 'Primary' }) }))
    fireEvent.click(within(row).getByRole('button', { name: en.accountRemove }))
    expect(screen.queryByRole('button', { name: en.accountAdd })).toBeNull()
    fixture.host.publish({ value: { accounts: [accounts[1]!], apiKeyEnv: 'ACCOUNT_B' } })
    await act(async () => { view.rerender(<AccountsCard {...base} state={fixture.controller.accounts.state()} />) })
    expect(screen.getByRole('button', { name: en.accountAdd })).toBeTruthy()
    fixture.controller.dispose()
  })

  it('keeps the loaded rows when only a name changes', async () => {
    const fixture = setup()
    await fixture.controller.accounts.refresh()
    const reads = fixture.read.mock.calls.length
    expect(await fixture.actions.renameAccount('ACCOUNT_A', 'Renamed')).toBe(true)
    expect(fixture.read.mock.calls.length).toBe(reads)
    expect(fixture.controller.accounts.state().entries[0]).toMatchObject({ name: 'Renamed', usage: { source: 'ACCOUNT_A' } })
    fixture.controller.dispose()
  })
  it('keeps previous quota only for a retryable error naming the same credential source', async () => {
    const fixture = setup()
    await fixture.controller.accounts.refresh()
    const error = (source: string) => Object.assign(new Error('temporarily unavailable'), {
      code: 'opencode-go/usage-unavailable', details: { source, retryable: true, retainPrevious: true },
    })
    fixture.read.mockImplementation(async ref => { throw error(ref) })
    await fixture.controller.accounts.refresh()
    expect(fixture.controller.accounts.state().entries.every(entry => entry.stale && entry.usage?.rolling.percent === 10)).toBe(true)
    fixture.read.mockImplementation(async () => { throw error('DIFFERENT_KEY') })
    await fixture.controller.accounts.refresh()
    expect(fixture.controller.accounts.state().entries.every(entry => entry.failed && !entry.usage)).toBe(true)
  })

  it('drops an older quota response after a newer refresh has completed', async () => {
    const fixture = setup()
    const pending = Promise.withResolvers<GoUsage>()
    fixture.read.mockImplementationOnce(() => pending.promise)
    const older = fixture.controller.accounts.refresh()
    await vi.waitFor(() => expect(fixture.read).toHaveBeenCalledWith('ACCOUNT_A'))
    await fixture.controller.accounts.refresh()
    pending.resolve(usage('ACCOUNT_A', 99))
    await older
    expect(fixture.controller.accounts.state().entries[0]?.usage?.rolling.percent).toBe(10)
  })

  it('reuses an operation id after uncertain delivery but retires it after a reset or success', async () => {
    const { actions, execute } = setup()
    execute.mockResolvedValueOnce('unknown').mockResolvedValueOnce('unknown')
      .mockResolvedValueOnce('applied').mockResolvedValueOnce('applied')
    expect(await actions.addAccount('Alice', 'first')).toBe(false)
    expect(await actions.addAccount(' Alice ', 'retry')).toBe(false)
    actions.resetAddition()
    expect(await actions.addAccount('Alice', 'replacement')).toBe(true)
    expect(await actions.addAccount('Alice', 'another')).toBe(true)
    const [first, retry, reset, next] = execute.mock.calls.map(([command]) => command)
    expect(retry).toMatchObject({ id: first.id, key: 'retry' })
    expect(new Set([first.id, reset.id, next.id]).size).toBe(3)
  })

  it('refreshes a replaced key just once when the credential notification precedes the reply', async () => {
    const { actions, execute, controller, credentials, read } = setup()
    await controller.accounts.refresh()
    credentials.describe.mockClear()
    read.mockClear()
    execute.mockImplementationOnce(async () => {
      controller.accounts.refreshCredential('ACCOUNT_B')
      return 'applied'
    })
    expect(await actions.replaceAccountKey('ACCOUNT_B', 'replacement')).toBe(true)
    await vi.waitFor(() => expect(controller.accounts.state().refreshing).toBe(false))
    expect(credentials.describe).toHaveBeenCalledTimes(1)
    expect(read.mock.calls).toEqual([['ACCOUNT_B']])
  })

  it('waits for the updated duplicate markers when disabling the previous key owner', async () => {
    const fixture = setup()
    fixture.secrets.set('ACCOUNT_B', 'secret-a')
    await fixture.controller.accounts.refresh()
    expect(fixture.controller.accounts.state().pool?.accounts[1]?.duplicateOf).toBe('ACCOUNT_A')
    const pending = Promise.withResolvers<{ ok: true; value: AccountPoolStatus }>()
    fixture.readPool.mockReturnValueOnce(pending.promise)
    expect(await fixture.actions.setAccountEnabled('ACCOUNT_A', false)).toBe(true)
    expect(fixture.controller.accounts.state().pool).toBeUndefined()
    pending.resolve(await fixture.readPool())
    await pending.promise
    expect(fixture.controller.accounts.state().pool?.eligibleRefs).toEqual(['ACCOUNT_B'])
  })

  it('refuses replacing a read-only credential before sending an account command', async () => {
    const fixture = setup()
    fixture.server.writable.set('ACCOUNT_A', false)
    await fixture.controller.accounts.refresh()
    expect(await fixture.actions.replaceAccountKey('ACCOUNT_A', 'new-key')).toBe(false)
    expect(fixture.execute).not.toHaveBeenCalled()
    expect(fixture.secrets.get('ACCOUNT_A')).toBe('secret-a')
  })

  it('expands accounts on whole-row click, supports comparing multiple expanded rows', async () => {
    const fixture = setup()
    await fixture.controller.accounts.refresh()
    render(<AccountsCard state={fixture.controller.accounts.state()} actions={fixture.actions} writable defaultOpen t={t} />)
    const primaryRow = document.querySelector('[data-account-row="ACCOUNT_A"]') as HTMLElement
    const backupRow = document.querySelector('[data-account-row="ACCOUNT_B"]') as HTMLElement

    fireEvent.click(primaryRow.querySelector('[data-account-main]') as HTMLElement)
    fireEvent.click(backupRow.querySelector('[data-account-main]') as HTMLElement)
    expect(primaryRow.getAttribute('data-open')).toBe('true')
    expect(backupRow.getAttribute('data-open')).toBe('true')

    fixture.controller.dispose()
  })

  it('lets the user toggle API key visibility when adding an account', async () => {
    const fixture = setup()
    const addAccount = vi.fn(async () => true)
    render(<AccountsCard state={fixture.controller.accounts.state()} actions={{ ...fixture.actions, addAccount }} writable defaultOpen t={t} />)
    fireEvent.click(screen.getByRole('button', { name: en.accountAdd }))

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
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.accountConfirm })) })
    expect(addAccount).toHaveBeenCalledWith('Team Plus', 'sk-team-plus')
    fixture.controller.dispose()
  })

  it('rejects illegal API keys in client account actions before RPC and surfaces the write failure', async () => {
    const fixture = setup()
    mountAccounts(fixture)
    await screen.findByText(t('poolAvailability', { ready: 2, total: 2 }))

    expect(await act(async () => fixture.actions.addAccount('Work', 'Bearer sk-go-12345'))).toBe(false)
    expect(fixture.execute).not.toHaveBeenCalled()
    expect(fixture.controller.accounts.state().failure).toBe('write')
    expect(screen.getByRole('alert').textContent).toBe(en.accountsWriteFailed)

    expect(await act(async () => fixture.actions.replaceAccountKey('ACCOUNT_A', 'bad\nkey'))).toBe(false)
    expect(fixture.execute).not.toHaveBeenCalled()
    expect(fixture.secrets.get('ACCOUNT_A')).toBe('secret-a')
    expect(fixture.controller.accounts.state().failure).toBe('write')

    expect(await act(async () => fixture.actions.replaceAccountKey('ACCOUNT_A', '  sk-rotated-valid  '))).toBe(true)
    expect(fixture.execute).toHaveBeenCalledWith({ kind: 'replace-key', ref: 'ACCOUNT_A', key: '  sk-rotated-valid  ' })
    expect(fixture.secrets.get('ACCOUNT_A')).toBe('sk-rotated-valid')
    fixture.controller.dispose()
  })

  it('reports write failure when removing an external account fails, and remove-key failure only for owned accounts', async () => {
    const ownedId = '0123456789abcdef0123456789abcdef'
    const ownedRef = ACCOUNT_REF_PREFIX + ownedId.toUpperCase()
    const fixture = setup({
      apiKeyEnv: 'ACCOUNT_A',
      accounts: [
        { id: 'a', name: 'External', apiKeyEnv: 'ACCOUNT_A' },
        { id: ownedId, name: 'Owned', apiKeyEnv: ownedRef },
      ],
    })
    fixture.secrets.set(ownedRef, 'secret-owned')
    mountAccounts(fixture)
    await screen.findByText(t('poolAvailability', { ready: 2, total: 2 }))

    // External (unowned) account removal failure must NOT claim the stored key could not be deleted.
    fixture.execute.mockResolvedValueOnce('rejected')
    expect(await act(async () => fixture.actions.removeAccount('ACCOUNT_A'))).toBe(false)
    expect(fixture.controller.accounts.state().failure).toBe('write')
    expect(screen.getByRole('alert').textContent).toBe(en.accountsWriteFailed)

    fixture.execute.mockResolvedValueOnce('unknown')
    expect(await act(async () => fixture.actions.removeAccount('ACCOUNT_A'))).toBe(false)
    expect(fixture.controller.accounts.state().failure).toBe('write')
    expect(screen.getByRole('alert').textContent).toBe(en.accountsWriteFailed)

    fixture.execute.mockRejectedValueOnce(new Error('network error'))
    expect(await act(async () => fixture.actions.removeAccount('ACCOUNT_A'))).toBe(false)
    expect(fixture.controller.accounts.state().failure).toBe('write')
    expect(screen.getByRole('alert').textContent).toBe(en.accountsWriteFailed)

    // Owned account removal failure keeps the remove-key error message.
    fixture.execute.mockResolvedValueOnce('unknown')
    expect(await act(async () => fixture.actions.removeAccount(ownedRef))).toBe(false)
    expect(fixture.controller.accounts.state().failure).toBe('remove')
    expect(screen.getByRole('alert').textContent).toBe(en.accountsRemoveKeyFailed)

    fixture.controller.dispose()
  })

  it('surfaces a validation alert instead of silently ignoring whitespace-only add or replace-key input', async () => {
    const fixture = setup()
    mountAccounts(fixture)
    await screen.findByText(t('poolAvailability', { ready: 2, total: 2 }))

    // Add account with whitespace-only name via form UI
    fireEvent.click(screen.getByRole('button', { name: en.accountAdd }))
    fireEvent.change(screen.getByLabelText(en.accountName), { target: { value: '   ' } })
    fireEvent.change(screen.getByLabelText(en.keyLabel), { target: { value: 'sk-valid-key' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.accountConfirm })) })
    expect(fixture.execute).not.toHaveBeenCalled()
    expect(fixture.controller.accounts.state().failure).toBe('write')
    expect(screen.getByRole('alert').textContent).toBe(en.accountsWriteFailed)

    // Add account with whitespace-only key via action
    expect(await act(async () => fixture.actions.addAccount('Work', '   '))).toBe(false)
    expect(fixture.execute).not.toHaveBeenCalled()
    expect(fixture.controller.accounts.state().failure).toBe('write')
    expect(screen.getByRole('alert').textContent).toBe(en.accountsWriteFailed)

    // Replace key with whitespace-only value via action
    expect(await act(async () => fixture.actions.replaceAccountKey('ACCOUNT_A', '   '))).toBe(false)
    expect(fixture.execute).not.toHaveBeenCalled()
    expect(fixture.secrets.get('ACCOUNT_A')).toBe('secret-a')
    expect(fixture.controller.accounts.state().failure).toBe('write')
    expect(screen.getByRole('alert').textContent).toBe(en.accountsWriteFailed)

    fixture.controller.dispose()
  })

  it('closes Filter & Sort and Batch popovers on Escape without closing an enclosing Modal', async () => {
    const host = createConfigForm<OpencodeGoSettings>()
    host.publish({ status: 'ready', writable: true, value: { ...defaultClientSettings }, base: {}, user: {} })
    const read = vi.fn(async () => ({ ok: true as const, value: { models, stale: false } }))
    const controller = sectionController(host.form, { readModels: read })
    controllers.push(controller)
    const face = controller.inject()
    const onCloseModal = vi.fn()

    function SettingsModalWrapper() {
      const [open, setOpen] = useState(true)
      return (
        <Modal open={open} closeLabel="Close" title="Settings" onClose={() => { onCloseModal(); setOpen(false) }}>
          <OpencodeGoSection {...face} t={t} useOpencodeGo={bindSnapshotSelector(face.hooks.opencodeGo)} />
        </Modal>
      )
    }

    render(<SettingsModalWrapper />)
    await act(async () => { await Promise.resolve() })
    await act(async () => { fireEvent.click(document.getElementById('opencode-go-tab-models') as HTMLElement) })

    // 1. Filter & Sort popover Escape closes only the popover and restores focus to its trigger.
    openFilterSortMenu()
    const filterTrigger = screen.getByRole('button', { name: en.modelsFilterSortLabel })
    expect(screen.getByRole('group', { name: en.modelsFilterSortLabel })).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('group', { name: en.modelsFilterSortLabel })).toBeNull()
    expect(document.activeElement).toBe(filterTrigger)
    expect(onCloseModal).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBeTruthy()

    // 2. Batch popover Escape closes only the popover and restores focus to its trigger.
    openBatchMenu()
    const batchTrigger = screen.getByRole('button', { name: en.modelsBatchMenuLabel })
    expect(screen.getByRole('group', { name: en.modelsBatchMenuLabel })).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('group', { name: en.modelsBatchMenuLabel })).toBeNull()
    expect(document.activeElement).toBe(batchTrigger)
    expect(onCloseModal).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBeTruthy()

    // 3. Pressing Escape with no popover open closes the enclosing Modal.
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onCloseModal).toHaveBeenCalledTimes(1)
  })

  it('defaults allowBalance to off with Switch controls, supports toggling per account, and offers one-click Console balance switch on no-go-subscription', async () => {
    const accounts = [{ id: 'a', name: 'Primary', apiKeyEnv: 'ACCOUNT_A', enabled: true }]
    const host = createConfigForm<OpencodeGoSettings>()
    host.publish({ status: 'ready', writable: true, value: { ...defaultClientSettings, accounts }, base: {}, user: {} })
    const execute = vi.fn(async () => 'applied' as const)
    const readUsage = vi.fn(async () => {
      throw Object.assign(new Error('OpenCode Go usage unavailable (HTTP 403). Upstream: Your OpenCode Go subscription has ended.'), {
        code: 'opencode-go/usage-unavailable',
        details: { retryable: false, retainPrevious: false, reason: 'no-go-subscription', source: 'src-a' },
      })
    })
    const controller = sectionController(host.form, {
      describeCredentials: async () => ({ ok: true, value: { ACCOUNT_A: { configured: true, writable: true } } }),
      readPool: async () => ({ ok: true, value: { accounts: [{ ref: 'ACCOUNT_A', state: 'configured' }], eligibleRefs: ['ACCOUNT_A'], configuredCount: 1, ready: true } }),
      execute,
      readUsage,
    })
    controllers.push(controller)
    const face = controller.inject()
    render(<OpencodeGoSection {...face} t={t} useOpencodeGo={bindSnapshotSelector(face.hooks.opencodeGo)} />)
    await act(async () => { await Promise.resolve() })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: new RegExp(en.poolTitle) })) })
    await waitFor(() => expect(screen.getByText(en.usageNoGoSubscriptionHint)).toBeTruthy())
    expect(screen.getByRole('button', { name: en.switchToConsoleBalance })).toBeTruthy()

    // Expand Primary account and toggle allowBalance switch.
    fireEvent.click(screen.getByRole('button', { name: t('accountsDetails', { name: 'Primary' }) }))
    const allowSwitch = screen.getByRole<HTMLButtonElement>('switch', { name: t('accountAllowBalanceToggle', { name: 'Primary' }) })
    expect(allowSwitch.getAttribute('aria-checked')).toBe('false')
    await act(async () => { fireEvent.click(allowSwitch) })
    expect(execute).toHaveBeenCalledWith({ kind: 'set-account-allow-balance', ref: 'ACCOUNT_A', value: true })

    // Add account form defaults allowBalance Switch to off and forwards allowBalance: true when toggled on.
    fireEvent.click(screen.getByRole('button', { name: en.accountAdd }))
    const addSwitch = screen.getByRole<HTMLButtonElement>('switch', { name: en.accountAllowBalanceLabel })
    expect(addSwitch.getAttribute('aria-checked')).toBe('false')
    fireEvent.change(screen.getByLabelText(en.accountName), { target: { value: 'Balance Acct' } })
    fireEvent.change(screen.getByLabelText(en.keyLabel), { target: { value: 'oc_sk_balance' } })
    fireEvent.click(addSwitch)
    expect(addSwitch.getAttribute('aria-checked')).toBe('true')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.accountConfirm })) })
    expect(execute).toHaveBeenLastCalledWith(expect.objectContaining({
      kind: 'add', name: 'Balance Acct', key: 'oc_sk_balance', allowBalance: true,
    }))

    // Clicking the one-click Console balance switch writes CONSOLE_BASE_URL and clears the error alert.
    readUsage.mockRejectedValue(Object.assign(new Error('Balance only'), {
      code: 'opencode-go/usage-unavailable',
      details: { retryable: false, retainPrevious: false, reason: 'balance-only', source: 'src-console' },
    }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.switchToConsoleBalance })) })
    expect(host.set).toHaveBeenCalledWith('baseURL', 'https://opencode.ai/inference/v1')
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(screen.getByText(en.usageBalanceOnlyHint)).toBeTruthy()
  })

})
