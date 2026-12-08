// @vitest-environment jsdom
import { apply, accountCommands, inject as clientInject } from '../src/client/index.ts'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest'
import { bindSnapshotSelector, createConfigForm, acceptFormWrites, defaultClientSettings, translator } from './support/client.tsx'
import * as store from '@deepseek-ai/dsh-client-store'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { OpencodeGoSection, type OpencodeGoSectionProps, type OpencodeGoSectionState } from '../src/client/Section.tsx'
import {
  IMMEDIATE_TEXT_FIELDS,
  NUMERIC_FIELD_LIMITS,
  OpencodeGoSectionController,
  STAGED_TEXT_FIELDS,
  editableKeys,
  type ImmediateTextField,
  type OpencodeGoSettings,
  type StagedTextField,
  type TextField,
} from '../src/client/controller.ts'
import { en, zh, type OpencodeGoKey } from '../src/client/presentation.ts'
import { DEFAULT_BASE_URL, DEFAULT_FREE_BASE_URL, MAX_THINKING_BUDGET_TOKENS, type AnalyticsQuery } from '../src/contracts.ts'
import { createAnalyticsReport } from './support/analytics.ts'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import * as React from 'react'
import * as jsx from 'react/jsx-runtime'
import { Context } from '@deepseek-ai/cordis'
import * as primitives from '@deepseek-ai/dsh-client-ui-primitives'
import type { LocaleRuntime as HostLocaleRuntime, LocaleSettings } from '@deepseek-ai/dsh-client-locale/client'
import type { ModelDirectoryState } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import { UsagePill, SidebarQuota, SidebarQuotaOverlay, type UsagePillProps, type SidebarQuotaProps } from '../src/client/UsagePill.tsx'

describe("settings page and typed capacity editing", () => {

  const t = (key: keyof typeof en, params?: Record<string, unknown>): string =>
    Object.entries(params ?? {}).reduce(
      (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
      en[key],
    )

  function field(text: string, rest: Partial<OpencodeGoSectionState['baseURL']> = {}): OpencodeGoSectionState['baseURL'] {
    return { text, overridden: false, invalid: false, ...rest }
  }

  type SectionField = 'baseURL' | 'freeBaseURL' | 'proxyURL' | 'refreshMinutes' | 'streamIdleTimeoutMs'
    | 'requestPreparationTimeoutMs' | 'requestTimeoutMs'
    | 'retryMode' | 'retryMaxRetries' | 'retryMaxDelayMs'
    | 'usageDisplay' | 'usagePillStyle' | 'usagePillBorder' | 'appearanceTheme' | 'goPlan' | 'showSidebarQuota' | 'showModelMultiplier' | 'freeEnabled'
    | 'maxImages'
    | 'maxRequestImageBytes' | 'requestImagePixelBudget' | 'requestImageMaxBytes' | 'models'
    | 'modelLimits' | 'modelLimitDraft'

  const settled: Omit<OpencodeGoSectionState, SectionField> = {
    status: 'ready',
    writable: true,
    dirty: false,
    invalid: false,
    saving: false,
    failed: false,
    enabled: true,
    sidebarEntry: true,
    sidebarEntryFailed: false,
    appliedAppearanceTheme: 'native',
    modelVisibility: {},
    pickerSaving: false,
    pickerFailed: false,
    enabledFailed: false,
    accounts: { entries: [], activeRef: 'OPENCODE_API_KEY', autoSwitch: false, busy: false, blocked: false, refreshing: false },
  }

  type ModelEntry = import('../src/contracts.ts').GoModel

  function listing(entries: readonly ModelEntry[]) {
    return {
      status: 'ready' as const,
      count: entries.length,
      preview: entries.map(entry => entry.name ?? entry.id),
      entries,
    }
  }

  function stateOf(overrides: Partial<OpencodeGoSectionState> = {}): OpencodeGoSectionState {
    return {
      ...settled,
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
      ...overrides,
    }
  }

  function actions() {
    return {
      edit: vi.fn(),
      editModelLimits: vi.fn(),
      loadAccounts: vi.fn(),
      addAccount: vi.fn(async () => true),
      renameAccount: vi.fn(async () => true),
      removeAccount: vi.fn(async () => true),
      selectAccount: vi.fn(async () => true),
      setAutoSwitch: vi.fn(async () => true),
      replaceAccountKey: vi.fn(async () => true),
      moveAccount: vi.fn(async () => true),
      resetField: vi.fn(),
      save: vi.fn(),
      discard: vi.fn(),
      loadModels: vi.fn(),
      setEnabled: vi.fn(),
      setSidebarEntry: vi.fn(),
      setModelEnabled: vi.fn(),
    }
  }

  function renderSection(
    state: OpencodeGoSectionState,
    overrides: Partial<ReturnType<typeof actions>> = {},
    options: { foldedModels?: boolean; locale?: 'en' | 'zh' } = {},
  ) {
    const store = createSnapshotStore(state)
    const props = {
      ...actions(),
      ...overrides,
      t: options.locale ? translator(options.locale) : t,
      getLocale: () => options.locale === 'zh' ? 'zh-CN' : 'en-US',
      useOpencodeGo: bindSnapshotSelector(store),
    } as unknown as OpencodeGoSectionProps
    render(<OpencodeGoSection {...props} />)
    // The page ships with the model card folded; most of these tests are about what
    // is inside it, so they open it the way a reader would.
    if (options.foldedModels !== true) openModelLimits()
    return store
  }

  type SettingsTabId = 'overview' | 'models' | 'appearance' | 'advanced'

  /** Select a settings tab by id so the helper works in either locale. */
  function selectTab(tab: SettingsTabId): void {
    const button = document.getElementById(`opencode-go-tab-${tab}`)
    if (button !== null) fireEvent.click(button)
  }

  /** Tuning fields live in the advanced tab. */
  function openAdvanced(): void {
    selectTab('advanced')
  }

  /** Model list and capacities live in the models tab. */
  function openModelLimits(): void {
    // Nothing is served in the unavailable posture, and then there is no tab strip.
    const trigger = document.getElementById('opencode-go-tab-models')
    if (trigger !== null) fireEvent.click(trigger)
  }

  /** Open the Models toolbar batch-actions disclosure popover. */
  function openBatchMenu(): void {
    const trigger = screen.getByRole('button', { name: en.modelsBatchMenuLabel })
    if (trigger.getAttribute('aria-expanded') !== 'true') fireEvent.click(trigger)
  }

  /** Open the Models more-filters and sorting disclosure popover. */
  function openFilterSortMenu(): void {
    const trigger = screen.getByRole('button', { name: en.modelsFilterSortLabel })
    if (trigger.getAttribute('aria-expanded') !== 'true') fireEvent.click(trigger)
  }

  describe('OpencodeGoSection', () => {
    it('resets the section scroll body to the top when switching settings tabs', () => {
      renderSection(stateOf(), actions(), { foldedModels: true })
      const pageBody = document.getElementById('opencode-go-tab-overview')?.closest('[class*="pageBody"]') as HTMLElement
      expect(pageBody).toBeTruthy()
      pageBody.scrollTop = 220
      expect(pageBody.scrollTop).toBe(220)
      selectTab('appearance')
      expect(pageBody.scrollTop).toBe(0)
    })

    it('keeps appearance on its own tab and applies all four edits immediately', () => {
      const reading = actions()
      renderSection(stateOf(), reading, { foldedModels: true })
      expect(screen.queryByRole('switch', { name: en.showSidebarQuotaLabel })).toBeNull()
      expect(screen.queryByRole('switch', { name: en.usagePillBorderLabel })).toBeNull()
      expect(screen.queryByRole('radiogroup', { name: en.appearanceThemeLabel })).toBeNull()
      expect(screen.queryByRole('radiogroup', { name: en.usagePillStyleLabel })).toBeNull()
      selectTab('appearance')
      const panel = document.getElementById('opencode-go-panel-appearance') as HTMLElement
      expect(panel.textContent).toContain(en.usageDisplayLabel)
      expect(panel.textContent).toContain(en.usageDisplaySummary)
      expect(within(panel).getByRole('button', { name: en.usageDisplayHint })).toBeTruthy()
      expect(within(panel).getByRole('button', { name: en.showSidebarQuotaHint })).toBeTruthy()
      expect(en.showSidebarQuotaHint).toContain('dragged by its header')
      expect(en.showSidebarQuotaHint).toContain('resized from either edge')
      expect(zh.showSidebarQuotaHint).toContain('标题栏')
      expect(zh.showSidebarQuotaHint).toContain('调宽')
      expect(within(panel).getByRole('button', { name: en.showModelMultiplierHint })).toBeTruthy()
      expect(panel.textContent).toContain(en.usagePillBorderSummary)
      expect(panel.textContent).toContain(en.showSidebarQuotaSummary)
      expect(panel.textContent).toContain(en.showModelMultiplierSummary)
      const theme = screen.getByRole('radiogroup', { name: en.appearanceThemeLabel })
      expect(panel.contains(theme)).toBe(true)
      expect(within(theme).getByRole<HTMLInputElement>('radio', { name: en.appearanceTheme_native }).checked).toBe(true)
      fireEvent.click(within(theme).getByRole('radio', { name: en.appearanceTheme_classic }))
      expect(reading.edit).toHaveBeenCalledWith('appearanceTheme', 'classic')
      const toggle = screen.getByRole('switch', { name: en.showSidebarQuotaLabel })
      expect(toggle.getAttribute('aria-checked')).toBe('true')
      fireEvent.click(toggle)
      expect(reading.edit).toHaveBeenCalledWith('showSidebarQuota', 'false')
      const group = screen.getByRole('radiogroup', { name: en.usagePillStyleLabel })
      expect(within(group).getAllByRole('radio')).toHaveLength(5)
      expect(within(group).getByRole<HTMLInputElement>('radio', { name: en.usagePillStyle_badge }).checked).toBe(true)
      for (const style of ['concentric', 'fill', 'bars', 'rings'] as const) {
        fireEvent.click(within(group).getByRole('radio', { name: en[`usagePillStyle_${style}`] }))
        expect(reading.edit).toHaveBeenLastCalledWith('usagePillStyle', style)
      }
      const borderToggle = screen.getByRole('switch', { name: en.usagePillBorderLabel })
      expect(borderToggle.getAttribute('aria-checked')).toBe('true')
      fireEvent.click(borderToggle)
      expect(reading.edit).toHaveBeenLastCalledWith('usagePillBorder', 'false')
      const multiplierToggle = screen.getByRole('switch', { name: en.showModelMultiplierLabel })
      expect(multiplierToggle.getAttribute('aria-checked')).toBe('true')
      fireEvent.click(multiplierToggle)
      expect(reading.edit).toHaveBeenLastCalledWith('showModelMultiplier', 'false')
      expect(reading.save).not.toHaveBeenCalled()
    })

    it('keeps the applied page theme Native while a Classic draft is only previewed', () => {
      renderSection(stateOf({ appearanceTheme: field('classic'), appliedAppearanceTheme: 'native' }), {}, { foldedModels: true })
      const page = document.querySelector('[style*="--go-bg"]') as HTMLElement
      expect(page.style.getPropertyValue('--go-display-font')).toContain('--dsw-font-family')
      selectTab('appearance')
      const theme = screen.getByRole('radiogroup', { name: en.appearanceThemeLabel })
      expect(within(theme).getByRole<HTMLInputElement>('radio', { name: en.appearanceTheme_classic }).checked).toBe(true)
      const previews = within(theme).getAllByText(`${en.usageRollingShort} 24% · ${en.usageWeekShort} 48%`)
      expect(previews.some(sample => sample.parentElement?.style.getPropertyValue('--go-display-font').includes('Anthropic Serif'))).toBe(true)
      expect(page.style.getPropertyValue('--go-display-font')).toContain('--dsw-font-family')
    })

    it('disables appearance changes for read-only settings and resets saved appearance overrides', () => {
      const reading = actions()
      const state = stateOf({
        appearanceTheme: field('classic', { overridden: true }),
        showSidebarQuota: field('true', { overridden: true }),
        usagePillStyle: field('concentric', { overridden: true }),
        usagePillBorder: field('false', { overridden: true }),
      })
      const store = renderSection(state, reading)
      selectTab('appearance')
      const styleGroup = screen.getByRole('radiogroup', { name: en.usagePillStyleLabel })
      expect(Array.from(styleGroup.querySelectorAll('[data-pill-border]')).every(node => node.getAttribute('data-pill-border') === 'false')).toBe(true)
      fireEvent.click(screen.getByRole('button', { name: en.usageAppearanceReset }))
      expect(reading.resetField.mock.calls).toEqual([['appearanceTheme'], ['showSidebarQuota'], ['usagePillStyle'], ['usagePillBorder']])
      act(() => { store.set({ ...state, writable: false }) })
      expect(screen.getByRole<HTMLButtonElement>('switch', { name: en.showSidebarQuotaLabel }).disabled).toBe(true)
      expect(screen.getByRole<HTMLButtonElement>('switch', { name: en.usagePillBorderLabel }).disabled).toBe(true)
      for (const radio of within(screen.getByRole('radiogroup', { name: en.appearanceThemeLabel })).getAllByRole<HTMLInputElement>('radio')) {
        expect(radio.disabled).toBe(true)
      }
      for (const radio of within(styleGroup).getAllByRole<HTMLInputElement>('radio')) {
        expect(radio.disabled).toBe(true)
      }
    })

    it.each((['en', 'zh'] as const).flatMap(locale => [384_000, 65_536, 32_768, undefined].map(maxTokens => ({ locale, maxTokens }))))(
      'shows the effective output default and catalog maximum in $locale for $maxTokens tokens', ({ locale, maxTokens }) => {
        const translate = translator(locale)
        renderSection(stateOf({ models: listing([{ id: 'capacity', name: 'Capacity', contextWindow: 1_000_000, maxTokens }]) }), {}, { locale })
        const output = screen.getByRole<HTMLInputElement>('spinbutton', { name: translate('limitsOutputLabel', { name: 'Capacity' }) })
        expect(output.value).toBe('')
        expect(output.placeholder).toBe(maxTokens === undefined ? translate('capacityMissing') : String(Math.min(maxTokens, 65_536)))
        expect(output.getAttribute('max')).toBe(maxTokens === undefined ? null : String(maxTokens))
        const hint = document.getElementById(output.getAttribute('aria-describedby')!)!.textContent
        const expected = maxTokens !== undefined && maxTokens > 65_536
          ? locale === 'zh' ? '默认：65,536 tokens（模型上限：384,000 tokens）' : 'Default: 65,536 tokens (catalog max: 384,000 tokens)'
          : translate('capacityDefault', { value: maxTokens?.toLocaleString(locale) ?? translate('capacityMissing') })
        expect(hint).toBe(expected)
        const context = screen.getByRole<HTMLInputElement>('spinbutton', { name: translate('limitsContextLabel', { name: 'Capacity' }) })
        expect(context.placeholder).toBe('1000000')
        expect(document.getElementById(context.getAttribute('aria-describedby')!)?.textContent)
          .toBe(translate('capacityDefault', { value: (1_000_000).toLocaleString(locale) }))
      },
    )

    it('keeps an explicit max output override and a two-column model row with its override indicator', () => {
      renderSection(stateOf({ models: listing([{ id: 'wide', name: 'A very long model name', maxTokens: 384_000 }]),
        modelLimitDraft: { wide: { maxTokens: 98_304 } } }))
      const output = screen.getByRole<HTMLInputElement>('spinbutton', { name: t('limitsOutputLabel', { name: 'A very long model name' }) })
      expect(output.value).toBe('98304')
      expect(output.placeholder).toBe('65536')
      const choose = screen.getByRole('button', { name: 'A very long model name' })
      expect(choose.querySelector('[title="' + en.overridden + '"]')).toBeTruthy()
      expect(Array.from(choose.parentElement!.children).map(child => child.getAttribute('role'))).toEqual([null, 'switch'])
      expect(screen.getByRole('tabpanel', { name: en.settingsTabModels }).contains(choose)).toBe(true)
    })

    it('stages the independent Free gateway URL in advanced settings and offers reset', () => {
      const reading = actions()
      renderSection(stateOf({ freeBaseURL: field('https://free.example/v1', { overridden: true }) }), reading)
      openAdvanced()
      const input = screen.getByRole('textbox', { name: en.freeBaseURLLabel })
      expect((input as HTMLInputElement).value).toBe('https://free.example/v1')
      fireEvent.change(input, { target: { value: 'https://new-free.example/v1' } })
      expect(reading.edit).toHaveBeenCalledWith('freeBaseURL', 'https://new-free.example/v1')
      expect(reading.save).not.toHaveBeenCalled()
      fireEvent.click(screen.getByRole('button', { name: en.advancedResetAll }))
      expect(reading.resetField).toHaveBeenCalledWith('freeBaseURL')
      expect(screen.queryByText('DeepSeek V4.1 Flash protocol')).toBeNull()
    })

    it('keeps the three usage display modes on the appearance tab and applies them immediately', () => {
      const reading = actions()
      renderSection(stateOf({ usageDisplay: field('always', { overridden: true }) }), reading)
      expect(screen.queryByRole('radiogroup', { name: en.usageDisplayLabel })).toBeNull()
      selectTab('appearance')
      const group = screen.getByRole('radiogroup', { name: en.usageDisplayLabel })
      const choices = within(group).getAllByRole('radio')
      expect(choices.map(choice => choice.textContent))
        .toEqual([en.usageDisplay_auto, en.usageDisplay_always, en.usageDisplay_off])
      expect(choices[1].getAttribute('aria-checked')).toBe('true')
      fireEvent.click(choices[2])
      expect(reading.edit).toHaveBeenCalledWith('usageDisplay', 'off')
      expect(reading.save).not.toHaveBeenCalled()
      fireEvent.click(screen.getByRole('button', { name: en.usageAppearanceReset }))
      expect(reading.resetField).toHaveBeenCalledWith('usageDisplay')
    })

    it('disables usage display editing in a read-only deployment', () => {
      renderSection(stateOf({ writable: false }))
      selectTab('appearance')
      const choices = within(screen.getByRole('radiogroup', { name: en.usageDisplayLabel })).getAllByRole('radio')
      expect(choices.every(choice => (choice as HTMLButtonElement).disabled)).toBe(true)
    })

    it('applies the Free channel opt-in from the overview, next to the provider switch', () => {
      const reading = actions()
      renderSection(stateOf({ freeEnabled: field('true', { overridden: true }) }), reading, { foldedModels: true })
      const free = screen.getByRole<HTMLButtonElement>('switch', { name: en.freeEnabledLabel })
      expect(free.getAttribute('aria-checked')).toBe('true')
      expect(free.title).toBe('')
      expect(screen.getByText(en.freeEnabledSummary)).toBeTruthy()
      expect(screen.getByRole('button', { name: en.freeEnabledHint })).toBeTruthy()
      fireEvent.click(free)
      expect(reading.edit).toHaveBeenCalledExactlyOnceWith('freeEnabled', 'false')
      expect(reading.save).not.toHaveBeenCalled()

      // The tuning reset no longer owns the Free channel.
      selectTab('advanced')
      fireEvent.click(screen.getByRole('button', { name: en.advancedResetAll }))
      expect(reading.resetField).not.toHaveBeenCalledWith('freeEnabled')
      expect(screen.queryByText(en.groupFree)).toBeNull()
    })

    it('disables the Free channel switch in a read-only deployment', () => {
      renderSection(stateOf({ writable: false }), {}, { foldedModels: true })
      expect(screen.getByRole<HTMLButtonElement>('switch', { name: en.freeEnabledLabel }).disabled).toBe(true)
    })

    it('opts the sidebar entry in from the overview and nowhere else', () => {
      const reading = actions()
      renderSection(stateOf(), reading, { foldedModels: true })
      const overview = document.getElementById('opencode-go-panel-overview') as HTMLElement
      const heading = within(overview).getByText(en.sidebarEntryLabel, { selector: 'h3' })
      const control = within(overview).getByRole<HTMLButtonElement>('switch', { name: en.sidebarEntryLabel })
      expect(heading.compareDocumentPosition(control) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      expect(control.getAttribute('aria-checked')).toBe('true')
      // Sidebar entry uses an L2 inline subtitle with no redundant `?` mark or
      // duplicate title on the switch.
      expect(control.title).toBe('')
      expect(overview.textContent).toContain(en.sidebarEntrySummary)
      expect(within(control.closest('section') as HTMLElement).queryByRole('button')).toBeNull()

      fireEvent.click(control)
      expect(reading.setSidebarEntry).toHaveBeenCalledExactlyOnceWith(false)
      expect(reading.save).not.toHaveBeenCalled()

      // The console page is unreachable while its entry is off, so the switch has no twin.
      for (const tab of ['models', 'appearance', 'advanced'] as const) {
        selectTab(tab)
        expect(screen.queryByRole('switch', { name: en.sidebarEntryLabel })).toBeNull()
      }
    })

    it('reports a failed sidebar-entry write from the overview card', () => {
      renderSection(stateOf({ sidebarEntry: false, sidebarEntryFailed: true }), {}, { foldedModels: true })
      const overview = document.getElementById('opencode-go-panel-overview') as HTMLElement
      // The switch keeps the saved posture; the alert says the attempted change did not land.
      expect(within(overview).getByRole<HTMLButtonElement>('switch', { name: en.sidebarEntryLabel }).getAttribute('aria-checked')).toBe('false')
      expect(within(overview).getByRole('alert').textContent).toBe(en.sidebarEntryFailed)
    })

    it('locks the sidebar-entry switch for a read-only document and in-flight writes', () => {
      const cases = [
        [stateOf({ writable: false }), true],
        [stateOf({ saving: true }), true],
        [stateOf({ pickerSaving: true }), true],
        [stateOf(), false],
      ] as const
      for (const [state, disabled] of cases) {
        cleanup()
        renderSection(state, {}, { foldedModels: true })
        expect(screen.getByRole<HTMLButtonElement>('switch', { name: en.sidebarEntryLabel }).disabled).toBe(disabled)
      }
    })

    it('reports a refused Free-channel write from its own overview card', () => {
      renderSection(stateOf({ writeFailed: 'freeEnabled' }), {}, { foldedModels: true })
      const overview = document.getElementById('opencode-go-panel-overview') as HTMLElement
      const freeCard = within(overview).getByRole('switch', { name: en.freeEnabledLabel }).closest('section') as HTMLElement
      expect(within(freeCard).getByRole('alert').textContent).toBe(en.immediateWriteFailed)
      // It names exactly the refused field: the sidebar alert stays quiet.
      expect(screen.queryByText(en.sidebarEntryFailed)).toBeNull()
    })

    it('marks only the tabs that still keep a draft', () => {
      renderSection(stateOf({
        appearanceTheme: field('classic', { overridden: true }),
        showSidebarQuota: field('true', { overridden: true }),
        usagePillStyle: field('concentric', { overridden: true }),
        usagePillBorder: field('false', { overridden: true }),
        usageDisplay: field('always', { overridden: true }),
      }), {}, { foldedModels: true })
      // Appearance writes immediately now, so it never claims a pending draft.
      expect(screen.getByRole('tab', { name: en.settingsTabAppearance }).hasAttribute('data-marked')).toBe(false)
      expect(screen.getByRole('tab', { name: en.settingsTabAdvanced }).hasAttribute('data-marked')).toBe(false)

      cleanup()
      renderSection(stateOf({ refreshMinutes: field('30', { overridden: true }) }), {}, { foldedModels: true })
      expect(screen.getByRole('tab', { name: en.settingsTabAdvanced }).hasAttribute('data-marked')).toBe(true)
      expect(screen.getByRole('tab', { name: en.settingsTabAppearance }).hasAttribute('data-marked')).toBe(false)
    })

    it('reports a refused appearance write from the appearance card only', () => {
      renderSection(stateOf({ writeFailed: 'usageDisplay' }), {}, { foldedModels: true })
      selectTab('appearance')
      const appearance = document.getElementById('opencode-go-panel-appearance') as HTMLElement
      expect(within(appearance).getByRole('alert').textContent).toBe(en.immediateWriteFailed)

      cleanup()
      renderSection(stateOf({ writeFailed: 'freeEnabled' }), {}, { foldedModels: true })
      selectTab('appearance')
      // A refusal on another surface never claims this card failed.
      expect(screen.queryByText(en.immediateWriteFailed)).toBeNull()
    })

    it('explains on the advanced card that only it waits for Save', () => {
      renderSection(stateOf(), {}, { foldedModels: true })
      openAdvanced()
      const advanced = document.getElementById('opencode-go-panel-advanced') as HTMLElement
      expect(within(advanced).getByText(en.advancedSaveHint)).toBeTruthy()
      // The hint is the card's first line, above the connection group.
      const card = advanced.querySelector('p')!
      expect(card.textContent).toBe(en.advancedSaveHint)
      expect(advanced.textContent!.indexOf(en.advancedSaveHint)).toBeLessThan(advanced.textContent!.indexOf(en.groupConnection))
    })

    it('moves the segmented selection with the arrow keys', () => {
      const reading = actions()
      renderSection(stateOf({ usageDisplay: field('auto') }), reading)
      selectTab('appearance')
      const group = screen.getByRole('radiogroup', { name: en.usageDisplayLabel })
      within(group).getAllByRole('radio')[0].focus()
      fireEvent.keyDown(group, { key: 'ArrowRight' })
      expect(reading.edit).toHaveBeenLastCalledWith('usageDisplay', 'always')
      fireEvent.keyDown(group, { key: 'ArrowLeft' })
      expect(reading.edit).toHaveBeenLastCalledWith('usageDisplay', 'off')
    })

    it('hangs each hint off its field description, not a visible line', () => {
      renderSection(stateOf())
      openAdvanced()
      const input = screen.getByLabelText<HTMLInputElement>(en.baseURLLabel)
      const hint = document.getElementById(input.getAttribute('aria-describedby') ?? '')
      expect(hint?.textContent).toBe(en.baseURLHint)
      // The sentence lives in the description only; the row shows the hint mark.
      expect(screen.getAllByText(en.baseURLHint)).toHaveLength(1)
    })

    it('opens hints with keyboard focus and closes them when focus moves to the field', () => {
      renderSection(stateOf())
      openAdvanced()
      const input = screen.getByLabelText<HTMLInputElement>(en.baseURLLabel)
      const trigger = screen.getByRole<HTMLButtonElement>('button', { name: en.baseURLHint })
      expect(trigger.type).toBe('button')
      expect(trigger.tabIndex).toBe(0)
      expect(trigger.getAttribute('aria-hidden')).not.toBe('true')
      expect(screen.queryByRole('tooltip')).toBeNull()
      act(() => { trigger.focus() })
      expect(document.activeElement).toBe(trigger)
      expect(screen.getByRole('tooltip').textContent).toBe(en.baseURLHint)
      act(() => { input.focus() })
      expect(screen.queryByRole('tooltip')).toBeNull()
      expect(document.getElementById(input.getAttribute('aria-describedby') ?? '')?.textContent).toBe(en.baseURLHint)
    })

    it('keeps quota display above the appearance controls and out of the advanced tab', () => {
      renderSection(stateOf())
      selectTab('appearance')
      const appearance = document.getElementById('opencode-go-panel-appearance')?.textContent ?? ''
      expect(appearance).toContain(en.usageDisplayLabel)
      expect(appearance).toContain(en.showSidebarQuotaLabel)
      expect(appearance.indexOf(en.usageDisplayLabel)).toBeLessThan(appearance.indexOf(en.showSidebarQuotaLabel))

      selectTab('advanced')
      const advanced = document.getElementById('opencode-go-panel-advanced')?.textContent ?? ''
      const order: [string, string][] = [
        [en.groupConnection, en.baseURLLabel],
        [en.groupCacheTimeouts, en.refreshMinutesLabel],
        [en.groupImages, en.maxImagesLabel],
      ]
      for (const [heading, firstRow] of order) {
        expect(advanced).toContain(heading)
        expect(advanced.indexOf(heading)).toBeLessThan(advanced.indexOf(firstRow))
      }
      expect(advanced).not.toContain(en.usageDisplayLabel)
    })

    it('renders nothing until every injected seat is present', () => {
      const { container } = render(<OpencodeGoSection t={t} />)
      expect(container.innerHTML).toBe('')
    })

    it('shows the loading posture instead of the unavailable one while the Host is answering', () => {
      const reading = actions()
      renderSection(stateOf({ status: 'loading' }), reading)
      expect(screen.getByRole('status').textContent).toBe(en.settingsLoading)
      expect(screen.queryByText(en.unavailable)).toBeNull()
      // Nothing is known yet, so there is no listing to ask the gateway for.
      expect(reading.loadModels).not.toHaveBeenCalled()
    })

    it('shows the unavailable posture while the namespace is not served', () => {
      const reading = actions()
      renderSection(stateOf({ status: 'unavailable' }), reading)
      expect(screen.getByText(en.unavailable)).toBeTruthy()
      // Nothing is served, so there is no listing to ask the gateway for.
      expect(reading.loadModels).not.toHaveBeenCalled()
    })

    it('reads the model listing once on mount, and not again when one is already held', () => {
      const reading = actions()
      renderSection(stateOf(), reading)
      expect(reading.loadModels).toHaveBeenCalledTimes(1)

      cleanup()
      const held = actions()
      renderSection(stateOf({ models: listing([{ id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash' }]) }), held)
      expect(held.loadModels).not.toHaveBeenCalled()
    })

    it('reflects the switch state and writes the flip straight through', () => {
      const reading = actions()
      renderSection(stateOf({ enabled: true }), reading, { foldedModels: true })

      const control = screen.getByRole('switch', { name: en.enabledLabel })
      expect(control.getAttribute('aria-checked')).toBe('true')
      // The sentence stays a visible subtitle; the switch carries no duplicate title.
      expect(control.getAttribute('title')).toBeNull()

      // The toggle writes on the click: no save gesture stands between the user
      // and the route leaving the pickers.
      fireEvent.click(control)
      expect(reading.setEnabled).toHaveBeenCalledWith(false)
      expect(reading.save).not.toHaveBeenCalled()
    })

    it('explains the withdrawn state while the switch is off', () => {
      renderSection(stateOf({ enabled: false }), {}, { foldedModels: true })

      const control = screen.getByRole('switch', { name: en.enabledLabel })
      expect(control.getAttribute('aria-checked')).toBe('false')
      expect(control.getAttribute('title')).toBeNull()
    })

    it('locks the switch with the same read-only document that locks the form', () => {
      renderSection(stateOf({ writable: false }), {}, { foldedModels: true })

      expect(screen.getByRole('switch', { name: en.enabledLabel }).hasAttribute('disabled')).toBe(true)
    })

    it('keeps deprecated gateway models configurable and changes picker visibility immediately', () => {
      const acts = actions()
      renderSection(stateOf({ models: listing([{ id: 'old', name: 'Old model', deprecated: true }]),
        modelLimitDraft: { absent: { maxTokens: 10 } },
      }), acts)
      expect(screen.queryByRole('button', { name: /absent/ })).toBeNull()
      expect(screen.getByLabelText(t('limitsOutputLabel', { name: 'Old model' })).hasAttribute('disabled')).toBe(false)
      const toggle = screen.getByRole('switch', { name: t('modelVisibleLabel', { name: 'Old model' }) })
      expect(toggle.getAttribute('aria-checked')).toBe('false')
      fireEvent.click(toggle)
      expect(acts.setModelEnabled).toHaveBeenCalledWith('old', true)
      expect(acts.save).not.toHaveBeenCalled()
    })

    it('shows new models first, deprecated models last, and retains search within status filters', () => {
      renderSection(stateOf({ models: listing([
        { id: 'old', name: 'Old', deprecated: true }, { id: 'normal', name: 'Normal' },
        { id: 'new', name: 'New', releaseDate: new Date().toISOString().slice(0, 10) },
      ]) }))
      const list = () => screen.getByRole('group', { name: en.modelsLabel })
      expect(within(list()).getAllByRole('button').map(button => button.textContent?.split(' ')[0])).toEqual(['New', 'Normal', 'Old'])
      openFilterSortMenu()
      fireEvent.click(screen.getByRole('button', { name: new RegExp(en.filterDeprecated + '\\s*1') }))
      expect(within(list()).getAllByRole('button')).toHaveLength(1)
      fireEvent.change(screen.getByLabelText(en.limitsFilterLabel), { target: { value: 'new' } })
      expect(screen.queryByRole('group', { name: en.modelsLabel })).toBeNull()
    })

    it('shows one selected model editor immediately alongside the searchable list', () => {
      renderSection(stateOf({ models: listing([{ id: 'm', name: 'Model' }]) }))
      expect(screen.getByRole('group', { name: en.modelsLabel })).toBeTruthy()
      expect(screen.getByLabelText(t('limitsContextLabel', { name: 'Model' }))).toBeTruthy()
      expect(screen.queryByRole('button', { name: en.limitsLabel })).toBeNull()
    })

    it('names every input modality in catalog order, including the ones the model does not accept', () => {
      renderSection(stateOf({ models: listing([
        { id: 'omni', name: 'Omni', contextWindow: 1_000_000, maxTokens: 131_072, inputModalities: ['text', 'image', 'video'] },
      ]) }))
      const text = screen.getByRole('region', { name: en.modelDetails }).textContent ?? ''
      const labels = [en.modalityText, en.modalityImage, en.modalityAudio, en.modalityVideo, en.modalityPdf]
      labels.forEach(label => { expect(text).toContain(label) })
      const positions = labels.map(label => text.indexOf(label))
      expect(positions).toEqual([...positions].sort((a, b) => a - b))
    })

    it('falls back to an undeclared posture when the catalog carries no modalities', () => {
      renderSection(stateOf({ models: listing([{ id: 'm', name: 'Model' }]) }))
      const pane = screen.getByRole('region', { name: en.modelDetails })
      expect(within(pane).getByText(en.modalityUnknown)).toBeTruthy()
      expect(within(pane).queryByText(en.modalityVideo)).toBeNull()
    })

    it('marks a model carrying a capacity override in the compact list', () => {
      renderSection(stateOf({
        models: listing([{ id: 'm', name: 'Model' }]),
        modelLimitDraft: { m: { contextWindow: 1024 } },
      }))
      const nav = screen.getByRole('group', { name: en.modelsLabel })
      expect(nav.querySelector('[title="' + en.overridden + '"]')).toBeTruthy()
      expect(screen.getByText(t('limitsSummary', { count: 1 }))).toBeTruthy()
    })

    it('keeps the compact row to the model name and its badges', () => {
      const today = new Date().toISOString().slice(0, 10)
      renderSection(stateOf({ models: listing([{ id: 'fresh-model', name: 'Fresh', releaseDate: today }]) }))
      const row = within(screen.getByRole('group', { name: en.modelsLabel })).getByRole('button')
      expect(row.textContent).toContain('Fresh')
      expect(row.textContent).toContain(en.newBadge)
      // The model id and the release date are the parameter card's job.
      expect(row.textContent).not.toContain('fresh-model')
      expect(row.textContent).not.toContain(today)
      expect(screen.getByRole('region', { name: en.modelDetails }).textContent).toContain('fresh-model')
    })

    it('shares one line between the model id and its release date', () => {
      const today = new Date().toISOString().slice(0, 10)
      renderSection(stateOf({ models: listing([{ id: 'fresh-model', name: 'Fresh', releaseDate: today }]) }))
      const pane = screen.getByRole('region', { name: en.modelDetails })
      const id = pane.querySelector('code')
      const date = within(pane).getByText(today)
      // The date rides the id's line instead of taking a provenance row of its own.
      expect(date.parentElement).toBe(id?.parentElement)
      // The full provenance stays one hover away, without spending a line on it.
      expect(date.getAttribute('title')).toBe(t('releaseSource', { date: today }))
    })

    it('surfaces the forwarding caveat on upstream-only modality chips without a duplicate pane footer', () => {
      renderSection(stateOf({ models: listing([{ id: 'omni', name: 'Omni', inputModalities: ['text', 'video'] }]) }))
      const pane = screen.getByRole('region', { name: en.modelDetails })
      const upstream = pane.querySelector<HTMLElement>('[data-state="upstream"]')
      expect(upstream?.textContent).toBe(en.modalityVideo)
      act(() => { upstream?.focus() })
      expect(screen.getByRole('tooltip').textContent).toBe(en.modalityUpstreamHint)

      cleanup()
      renderSection(stateOf({ models: listing([{ id: 'vision', name: 'Vision', inputModalities: ['text', 'image'] }]) }))
      expect(screen.getByRole('region', { name: en.modelDetails }).querySelector('[data-state="upstream"]')).toBeNull()
    })

    it('makes model capacities searchable and commits a settled numeric edit', () => {
      const edits = actions()
      renderSection(stateOf({
        models: listing([
          { id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', contextWindow: 262_144, maxTokens: 32_768 },
          { id: 'kimi-k2', name: 'Kimi K2', contextWindow: 131_072, maxTokens: 16_384 },
        ]),
        modelLimitDraft: { 'deepseek-v4.1-flash': { contextWindow: 131_072 } },
      }), edits)

      expect(screen.getByRole('region', { name: en.modelDetails })).toBeTruthy()
      const context = screen.getByLabelText(t('limitsContextLabel', { name: 'DeepSeek V4.1 Flash' })) as HTMLInputElement
      expect(context.type).toBe('number')
      expect(context.value).toBe('131072')

      // Typing alone writes nothing: the field owns the text until it settles.
      fireEvent.change(context, { target: { value: '262144' } })
      expect(edits.editModelLimits).not.toHaveBeenCalled()
      fireEvent.blur(context)
      expect(edits.editModelLimits).toHaveBeenCalledWith({"deepseek-v4.1-flash":{"contextWindow":262144}})

      const filter = screen.getByLabelText(en.limitsFilterLabel)
      fireEvent.change(filter, { target: { value: 'kimi' } })
      expect(screen.queryByRole('button', { name: /DeepSeek V4\.1 Flash/ })).toBeNull()
      expect(screen.getByRole('button', { name: /Kimi K2/ })).toBeTruthy()

      fireEvent.change(filter, { target: { value: 'not-there' } })
      expect(screen.getByText(t('limitsNoMatches', { query: 'not-there' }))).toBeTruthy()
    })

    it('offers a clear action that returns a model to its catalog capacities', () => {
      const edits = actions()
      renderSection(stateOf({
        models: listing([{ id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', contextWindow: 262_144 }]),
        modelLimitDraft: { 'deepseek-v4.1-flash': { contextWindow: 131_072 } },
      }), edits)

      fireEvent.click(screen.getByRole('button', { name: en.limitsResetModel }))
      expect(edits.editModelLimits).toHaveBeenCalledWith({"deepseek-v4.1-flash":null})
    })

    it('clears one capacity field without dropping the other or restoring an inherited value', () => {
      const edits = actions()
      renderSection(stateOf({
        models: listing([{ id: 'm', name: 'Model' }]),
        modelLimitDraft: { m: { contextWindow: 123456, maxTokens: 1024 }, previous: null },
      }), edits)
      fireEvent.change(screen.getByLabelText(t('limitsContextLabel', { name: 'Model' })), { target: { value: '' } })
      fireEvent.blur(screen.getByLabelText(t('limitsContextLabel', { name: 'Model' })))
      expect(edits.editModelLimits).toHaveBeenCalledWith({"m":{"contextWindow":null,"maxTokens":1024},"previous":null})
      openBatchMenu()
      fireEvent.click(screen.getByRole('button', { name: en.limitsResetAll }))
      expect(edits.editModelLimits).toHaveBeenCalledWith({"m":null,"previous":null})
    })

    it('commits a capacity on Enter as well as on blur, without waiting for Save', () => {
      const edits = actions()
      renderSection(stateOf({
        models: listing([{ id: 'm', name: 'Model', contextWindow: 262_144 }]),
        modelLimitDraft: { m: { contextWindow: 131_072 } },
      }), edits)
      const input = () => screen.getByLabelText<HTMLInputElement>(t('limitsContextLabel', { name: 'Model' }))
      fireEvent.change(input(), { target: { value: '200000' } })
      fireEvent.keyDown(input(), { key: 'Enter' })
      expect(edits.editModelLimits).toHaveBeenLastCalledWith({ m: { contextWindow: 200000 } })
      fireEvent.change(input(), { target: { value: '150000' } })
      expect(edits.editModelLimits).toHaveBeenCalledTimes(1)
      fireEvent.blur(input())
      expect(edits.editModelLimits).toHaveBeenLastCalledWith({ m: { contextWindow: 150000 } })
      // The models surface has no Save gesture to wait for.
      expect(screen.queryByRole('button', { name: en.save })).toBeNull()
    })

    it('waits for blur or Enter instead of committing a paused keystroke', () => {
      vi.useFakeTimers()
      try {
        const edits = actions()
        renderSection(stateOf({
          models: listing([{ id: 'm', name: 'Model', contextWindow: 262_144 }]),
          modelLimitDraft: { m: { contextWindow: 131_072 } },
        }), edits)
        const input = screen.getByLabelText<HTMLInputElement>(t('limitsContextLabel', { name: 'Model' }))
        fireEvent.change(input, { target: { value: '250000' } })
        act(() => { vi.advanceTimersByTime(5000) })
        expect(edits.editModelLimits).not.toHaveBeenCalled()
        fireEvent.keyDown(input, { key: 'Enter' })
        expect(edits.editModelLimits).toHaveBeenCalledExactlyOnceWith({ m: { contextWindow: 250000 } })
      } finally { vi.useRealTimers() }
    })

    it('keeps refused capacity text in the field and never commits it', () => {
      const edits = actions()
      renderSection(stateOf({
        models: listing([{ id: 'm', name: 'Model', contextWindow: 262_144 }]),
        modelLimitDraft: { m: { contextWindow: 131_072 } },
      }), edits)
      const input = () => screen.getByLabelText<HTMLInputElement>(t('limitsContextLabel', { name: 'Model' }))
      fireEvent.change(input(), { target: { value: '1.5' } })
      expect(input().getAttribute('aria-invalid')).toBe('true')
      fireEvent.blur(input())
      expect(edits.editModelLimits).not.toHaveBeenCalled()
      // The refused text stays put, so the reader can correct it.
      expect(input().value).toBe('1.5')
      fireEvent.change(input(), { target: { value: '2' } })
      expect(input().hasAttribute('aria-invalid')).toBe(false)
      fireEvent.blur(input())
      expect(edits.editModelLimits).toHaveBeenCalledExactlyOnceWith({ m: { contextWindow: 2 } })
    })

    it('commits an empty capacity as a clear only when a value is saved', () => {
      const edits = actions()
      renderSection(stateOf({
        models: listing([{ id: 'm', name: 'Model', contextWindow: 262_144 }]),
        modelLimitDraft: { m: { contextWindow: 131_072 } },
      }), edits)
      const input = () => screen.getByLabelText<HTMLInputElement>(t('limitsContextLabel', { name: 'Model' }))
      fireEvent.change(input(), { target: { value: '' } })
      fireEvent.blur(input())
      expect(edits.editModelLimits).toHaveBeenCalledExactlyOnceWith({ m: { contextWindow: null } })

      cleanup()
      const idle = actions()
      renderSection(stateOf({ models: listing([{ id: 'm', name: 'Model', contextWindow: 262_144 }]) }), idle)
      const empty = screen.getByLabelText<HTMLInputElement>(t('limitsContextLabel', { name: 'Model' }))
      fireEvent.change(empty, { target: { value: '' } })
      fireEvent.blur(empty)
      // Clearing an already inherited field changes nothing.
      expect(idle.editModelLimits).not.toHaveBeenCalled()
    })

    it('syncs an idle capacity field from the saved value and the selected model', () => {
      const state = stateOf({
        models: listing([{ id: 'a', name: 'A', contextWindow: 262_144 }]),
        modelLimitDraft: { a: { contextWindow: 131_072 } },
      })
      const store = renderSection(state)
      const input = () => screen.getByLabelText<HTMLInputElement>(t('limitsContextLabel', { name: 'A' }))
      expect(input().value).toBe('131072')
      // An external write updates a field the reader is not editing.
      act(() => { store.set({ ...state, modelLimitDraft: { a: { contextWindow: 100_000 } } }) })
      expect(input().value).toBe('100000')
      // Selecting another model shows its own saved capacities, not the old buffer.
      act(() => { store.set({ ...state, models: listing([{ id: 'b', name: 'B', contextWindow: 200_000 }]),
        modelLimitDraft: { b: { contextWindow: 50_000 } } }) })
      expect(screen.getByLabelText<HTMLInputElement>(t('limitsContextLabel', { name: 'B' })).value).toBe('50000')
    })

    it('keeps capacity inputs live while their own write is in flight', () => {
      renderSection(stateOf({ saving: true, models: listing([{ id: 'm', name: 'Model' }]) }))
      // An in-flight capacity write must not disable the field it came from.
      expect(screen.getByLabelText(t('limitsContextLabel', { name: 'Model' })).hasAttribute('disabled')).toBe(false)
    })

    it('reports a refused capacity write inside the models tab only', () => {
      renderSection(stateOf({ writeFailed: 'modelLimits', models: listing([{ id: 'm', name: 'Model' }]) }))
      const panel = document.getElementById('opencode-model-panel') as HTMLElement
      expect(within(panel).getByRole('alert').textContent).toBe(en.immediateWriteFailed)
      selectTab('overview')
      expect(screen.queryByText(en.immediateWriteFailed)).toBeNull()

      cleanup()
      renderSection(stateOf({ writeFailed: 'freeEnabled', models: listing([{ id: 'm', name: 'Model' }]) }))
      expect(screen.queryByRole('alert')).toBeNull()
    })

    it('does not count explicit catalog resets as customized models', () => {
      renderSection(stateOf({ models: listing([{ id: 'm', name: 'Model' }]), modelLimitDraft: { m: null } }))
      expect(screen.getByText(t('limitsSummary', { count: 0 }))).toBeTruthy()
      expect(screen.queryByRole('button', { name: en.limitsResetModel })).toBeNull()
      openBatchMenu()
      expect(screen.getByRole<HTMLButtonElement>('button', { name: en.limitsResetAll }).disabled).toBe(true)
    })

    it('keeps the model editor on its own tab', () => {
      renderSection(stateOf({ models: listing([{ id: 'm', name: 'Model' }]) }), {}, { foldedModels: true })
      expect(document.getElementById('opencode-go-models')).toBeNull()
      expect(screen.queryByRole('group', { name: en.modelsLabel })).toBeNull()
      const modelsTab = () => screen.getByRole('tab', { name: en.settingsTabModels })
      expect(modelsTab().getAttribute('aria-selected')).toBe('false')

      selectTab('models')
      expect(modelsTab().getAttribute('aria-selected')).toBe('true')
      expect(document.getElementById('opencode-go-models')).not.toBeNull()
      expect(screen.getByRole('group', { name: en.modelsLabel })).toBeTruthy()

      selectTab('overview')
      expect(document.getElementById('opencode-go-models')).toBeNull()
    })

    it('marks the models tab when the list has something to report', () => {
      // A notice behind another tab is a notice nobody reads: the tab carries a mark,
      // and the notice itself lives on the models tab.
      renderSection(stateOf({ pickerFailed: true, models: listing([{ id: 'm', name: 'Model' }]) }), {}, { foldedModels: true })
      const modelsTab = () => screen.getByRole('tab', { name: en.settingsTabModels })
      expect(modelsTab().hasAttribute('data-marked')).toBe(true)
      expect(screen.queryByText(en.pickerFailed)).toBeNull()
      selectTab('models')
      expect(screen.getByText(en.pickerFailed)).toBeTruthy()

      cleanup()
      renderSection(stateOf({ models: { status: 'failed', message: 'offline' } }), {}, { foldedModels: true })
      expect(screen.getByRole('tab', { name: en.settingsTabModels }).hasAttribute('data-marked')).toBe(true)
      selectTab('models')
      expect(screen.getByText(en.modelsFailed)).toBeTruthy()
      expect(screen.getByText('offline')).toBeTruthy()

      // A healthy listing still leaves the tab unmarked.
      cleanup()
      renderSection(stateOf({ models: listing([{ id: 'm', name: 'Model' }]) }), {}, { foldedModels: true })
      expect(screen.getByRole('tab', { name: en.settingsTabModels }).hasAttribute('data-marked')).toBe(false)
      expect(screen.queryByRole('alert')).toBeNull()
    })

    it('groups refresh with the source controls under the tab strip that names the page', () => {
      renderSection(stateOf({ models: listing([{ id: 'm', name: 'Model' }]) }))
      // The models tab already says "Models": the card must not repeat it as a heading.
      expect(screen.queryByRole('heading', { level: 3, name: en.modelsLabel })).toBeNull()

      const refresh = screen.getByRole('button', { name: en.modelsRefresh })
      const sources = screen.getByRole('tablist', { name: en.modelSourcesLabel })
      const filters = screen.getByRole('group', { name: en.filterLabel })
      const toolbar = document.getElementById('opencode-go-models')?.firstElementChild
      expect(toolbar?.contains(sources)).toBe(true)
      expect(toolbar?.contains(refresh)).toBe(true)
      expect(filters.contains(refresh)).toBe(false)
    })

    it('keeps the quiet status footer below the split pane and houses reset-all inside the batch menu', () => {
      renderSection(stateOf({
        models: listing([{ id: 'm', name: 'Model' }]),
        modelLimitDraft: { m: { contextWindow: 1024 } },
      }))
      const tally = screen.getByText(t('limitsSummary', { count: 1 }))
      const note = screen.getByText(en.visibilityHint)
      expect(tally.parentElement).toBe(note.parentElement)
      // Reset-all lives in the toolbar batch disclosure menu and closes on Escape.
      const batchTrigger = screen.getByRole('button', { name: en.modelsBatchMenuLabel })
      fireEvent.click(batchTrigger)
      const action = screen.getByRole<HTMLButtonElement>('button', { name: en.limitsResetAll })
      expect(action.disabled).toBe(false)
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(screen.queryByRole('button', { name: en.limitsResetAll })).toBeNull()
      expect(document.activeElement).toBe(batchTrigger)

      cleanup()
      renderSection(stateOf({
        writable: false,
        models: listing([{ id: 'm', name: 'Model' }]),
        modelLimitDraft: { m: { contextWindow: 1024 } },
      }))
      openBatchMenu()
      expect(screen.getByRole<HTMLButtonElement>('button', { name: en.limitsResetAll }).disabled).toBe(true)
    })

    it('never invents gateway membership from offline saved overrides, but permits clearing them', () => {
      const edits = actions()
      renderSection(stateOf({ models: { status: 'failed', message: 'offline' },
        modelLimitDraft: { retired: { maxTokens: 1024 }, reset: null },
      }), edits)
      expect(screen.queryByRole('button', { name: /retired/ })).toBeNull()
      expect(screen.getByText(t('limitsSummary', { count: 0 }))).toBeTruthy()
      openBatchMenu()
      fireEvent.click(screen.getByRole('button', { name: en.limitsResetAll }))
      expect(edits.editModelLimits).toHaveBeenCalledWith({"retired":null,"reset":null})
    })

    it('reports a reading listing, an empty listing, and a failed one', () => {
      renderSection(stateOf())
      expect(screen.getByRole('status', { name: en.modelsLoading })).toBeTruthy()

      cleanup()
      renderSection(stateOf({ models: listing([]) }))
      expect(screen.getByText(en.modelsEmpty)).toBeTruthy()

      cleanup()
      renderSection(stateOf({ models: { status: 'failed', message: 'the live model listing is unreachable' } }))
      expect(screen.getByText(en.modelsFailed)).toBeTruthy()
      expect(screen.getByText('the live model listing is unreachable')).toBeTruthy()
    })

    it('re-reads the listing on demand, and refuses a second read while one is outstanding', () => {
      const reading = actions()
      renderSection(stateOf({ models: listing([{ id: 'a' }]) }), reading)
      fireEvent.click(screen.getByText(en.modelsRefresh))
      expect(reading.loadModels).toHaveBeenCalledTimes(1)

      cleanup()
      const pending = actions()
      renderSection(stateOf({ models: { status: 'loading' } }), pending)
      expect(screen.getByText<HTMLButtonElement>(en.modelsRefresh).disabled).toBe(true)
    })

    it('keeps the tuning fields on the advanced tab, which is marked when customized', () => {
      renderSection(stateOf({ refreshMinutes: field('30', { overridden: true }) }))

      expect(screen.queryByLabelText(en.baseURLLabel)).toBeNull()
      expect(screen.getByRole('tab', { name: en.settingsTabAdvanced }).hasAttribute('data-marked')).toBe(true)

      openAdvanced()
      expect(screen.getByLabelText(en.baseURLLabel)).toHaveProperty('value', 'https://opencode.ai/zen/go/v1')
      expect(screen.getByLabelText(en.refreshMinutesLabel)).toHaveProperty('value', '30')
    })

    it('names each tab only in the tab strip, not again inside the panel', () => {
      renderSection(stateOf())
      // Appearance and advanced keep their reset actions, but the headings that
      // repeated the tab label above them are gone.
      openAdvanced()
      expect(screen.queryByRole('heading', { level: 3, name: en.advancedLabel })).toBeNull()
      expect(screen.getByRole('button', { name: en.advancedResetAll })).toBeTruthy()

      selectTab('appearance')
      expect(screen.queryByRole('heading', { level: 3, name: en.usageAppearanceLabel })).toBeNull()
      expect(screen.getByRole('button', { name: en.usageAppearanceReset })).toBeTruthy()
    })

    it('wires each tab to the panel it controls', () => {
      renderSection(stateOf())
      const advancedTab = screen.getByRole('tab', { name: en.settingsTabAdvanced })
      expect(advancedTab.getAttribute('aria-selected')).toBe('false')
      expect(advancedTab.getAttribute('aria-controls')).toBe('opencode-go-panel-advanced')
      expect(document.getElementById('opencode-go-panel-advanced')).toBeNull()

      fireEvent.click(advancedTab)
      expect(screen.getByRole('tab', { name: en.settingsTabAdvanced }).getAttribute('aria-selected')).toBe('true')
      expect(document.getElementById('opencode-go-panel-advanced')).not.toBeNull()
    })

    it('orders the tabs as overview, models, appearance and advanced', () => {
      renderSection(stateOf({ models: listing([{ id: 'm', name: 'Model' }]) }))
      expect(screen.getByRole('heading', { level: 2 }).textContent).toBe(en.titleLabel)
      const labels = within(screen.getByRole('tablist', { name: en.settingsTabsLabel }))
        .getAllByRole('tab').map(tab => tab.textContent)
      expect(labels).toEqual([en.settingsTabOverview, en.settingsTabModels, en.settingsTabAppearance, en.settingsTabAdvanced])

      // The overview keeps the provider switch and account management together.
      selectTab('overview')
      const enabledSwitch = screen.getByRole('switch', { name: en.enabledLabel })
      const accountsButton = screen.getByRole('button', { name: new RegExp(en.accountsTitle) })
      expect(enabledSwitch.compareDocumentPosition(accountsButton) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    })

    it('stages advanced edits through the injected actions and resets on demand', () => {
      const edits = actions()
      renderSection(stateOf({ refreshMinutes: field('60', { overridden: true }) }), edits)
      openAdvanced()

      fireEvent.change(screen.getByLabelText(en.baseURLLabel), { target: { value: 'https://other.test/v1' } })
      expect(edits.edit).toHaveBeenCalledWith('baseURL', 'https://other.test/v1')

      fireEvent.click(screen.getByText(en.advancedResetAll))
      expect(edits.resetField).toHaveBeenCalledWith('refreshMinutes')
    })

    it('keeps Save and Discard on the advanced tab only, where the staged draft lives', () => {
      const acts = actions()
      renderSection(stateOf({ dirty: true }), acts)
      // Everything outside Advanced applies as it changes, so it has no form actions.
      for (const tab of ['overview', 'models', 'appearance'] as const) {
        selectTab(tab)
        expect(screen.queryByRole('button', { name: en.save })).toBeNull()
        expect(screen.queryByRole('button', { name: en.discard })).toBeNull()
        // The star link is not a form action: it is reachable from every tab.
        expect(screen.getByRole('link', { name: en.starProject })).toBeTruthy()
      }
      selectTab('advanced')
      const save = screen.getByRole<HTMLButtonElement>('button', { name: en.save })
      const discard = screen.getByRole<HTMLButtonElement>('button', { name: en.discard })
      expect(save.disabled).toBe(false)
      expect(discard.disabled).toBe(false)
      fireEvent.click(save)
      expect(acts.save).toHaveBeenCalled()
    })

    it('enables the advanced Save only for a dirty, valid draft and shows the failure note', () => {
      const acts = actions()
      renderSection(stateOf({ dirty: true, invalid: true }), acts)
      openAdvanced()
      expect(screen.getByRole<HTMLButtonElement>('button', { name: en.save }).disabled).toBe(true)

      cleanup()
      renderSection(stateOf({ dirty: true }), acts)
      openAdvanced()
      expect(screen.getByRole<HTMLButtonElement>('button', { name: en.save }).disabled).toBe(false)
      expect(screen.getByRole<HTMLButtonElement>('button', { name: en.discard }).disabled).toBe(false)

      cleanup()
      renderSection(stateOf({ dirty: true, failed: true }), acts)
      openAdvanced()
      expect(screen.getByText(en.savedFailed)).toBeTruthy()
    })

    it('exercises every field control: edits, resets, invalid and numeric states', () => {
      const edits = actions()
      renderSection(stateOf({
        baseURL: field('https://opencode.ai/zen/go/v1', { overridden: true }),
        refreshMinutes: field('not-a-number', { overridden: true, invalid: true }),
        streamIdleTimeoutMs: field('300000', { overridden: true }),
        maxImages: field('30', { overridden: true }),
        maxRequestImageBytes: field('20971520', { overridden: true }),
        requestImagePixelBudget: field('4194304', { overridden: true }),
        requestImageMaxBytes: field('1048576', { overridden: true }),
      }), edits)

      openAdvanced()
      const fields: readonly (readonly [label: string, name: string, numeric: boolean])[] = [
        [en.baseURLLabel, 'baseURL', false],
        [en.refreshMinutesLabel, 'refreshMinutes', true],
        [en.streamIdleTimeoutMsLabel, 'streamIdleTimeoutMs', true],
        [en.maxImagesLabel, 'maxImages', true],
        [en.maxRequestImageBytesLabel, 'maxRequestImageBytes', true],
        [en.requestImagePixelBudgetLabel, 'requestImagePixelBudget', true],
        [en.requestImageMaxBytesLabel, 'requestImageMaxBytes', true],
      ]
      fields.forEach(([label, name, numeric]) => {
        const input = screen.getByLabelText(label) as HTMLInputElement
        expect(input.inputMode).toBe(numeric ? 'numeric' : '')
        expect(input.type).toBe(numeric ? 'number' : 'text')
        const nextValue = numeric ? '123' : `edited-${name}`
        fireEvent.change(input, { target: { value: nextValue } })
        expect(edits.edit).toHaveBeenCalledWith(name, nextValue)
      })
      // The card owns one reset, and it returns every customized row at once.
      fireEvent.click(screen.getByRole('button', { name: en.advancedResetAll }))
      expect(edits.resetField.mock.calls.map(call => call[0]).sort()).toEqual(fields.map(([, name]) => name).sort())

      // The invalid refresh draft renders the invalid style and copy.
      expect(screen.getByText(en.invalidValue)).toBeTruthy()
    })

    it('mirrors the Host schema bounds on every numeric input', () => {
      renderSection(stateOf())
      openAdvanced()
      const fields: readonly (readonly [label: string, name: TextField])[] = [
        [en.refreshMinutesLabel, 'refreshMinutes'],
        [en.streamIdleTimeoutMsLabel, 'streamIdleTimeoutMs'],
        [en.requestPreparationTimeoutMsLabel, 'requestPreparationTimeoutMs'],
        [en.requestTimeoutMsLabel, 'requestTimeoutMs'],
        [en.retryMaxRetriesLabel, 'retryMaxRetries'],
        [en.retryMaxDelayMsLabel, 'retryMaxDelayMs'],
        [en.maxImagesLabel, 'maxImages'],
        [en.maxRequestImageBytesLabel, 'maxRequestImageBytes'],
        [en.requestImagePixelBudgetLabel, 'requestImagePixelBudget'],
        [en.requestImageMaxBytesLabel, 'requestImageMaxBytes'],
      ]
      for (const [label, name] of fields) {
        const limit = NUMERIC_FIELD_LIMITS[name]!
        expect(limit).toBeDefined()
        const input = screen.getByLabelText(label) as HTMLInputElement
        expect(input.type).toBe('number')
        expect(input.step).toBe(limit.integer ? '1' : 'any')
        expect(input.min).toBe(String(limit.min))
        expect(input.max).toBe(limit.max === undefined ? '' : String(limit.max))
      }
    })

    it('returns only the customized rows from each reset', () => {
      const edits = actions()
      renderSection(stateOf({
        usageDisplay: field('always', { overridden: true }),
        baseURL: field('https://other.test/v1', { overridden: true }),
        showSidebarQuota: field('true', { overridden: true }),
        usagePillStyle: field('concentric', { overridden: true }),
        usagePillBorder: field('false', { overridden: true }),
      }), edits)
      openAdvanced()
      fireEvent.click(screen.getByRole('button', { name: en.advancedResetAll }))
      expect(edits.resetField.mock.calls.map(call => call[0]).sort()).toEqual(['baseURL'])

      selectTab('appearance')
      fireEvent.click(screen.getByRole('button', { name: en.usageAppearanceReset }))
      expect(edits.resetField.mock.calls.map(call => call[0]).sort())
        .toEqual(['baseURL', 'showSidebarQuota', 'usageDisplay', 'usagePillBorder', 'usagePillStyle'])
    })

    it('disables retryMaxRetries in the Advanced UI when retryMode is always', () => {
      renderSection(stateOf({ retryMode: field('always') }))
      openAdvanced()
      const maxRetries = screen.getByLabelText(en.retryMaxRetriesLabel) as HTMLInputElement
      const maxDelay = screen.getByLabelText(en.retryMaxDelayMsLabel) as HTMLInputElement
      expect(maxRetries.disabled).toBe(true)
      expect(maxDelay.disabled).toBe(false)
    })

    it('keeps the card reset out of reach while every row inherits its value', () => {
      renderSection(stateOf())
      openAdvanced()
      expect(screen.getByRole('button', { name: en.advancedResetAll }).hasAttribute('disabled')).toBe(true)
    })

    it('shows the provider switch subtitle inline without a redundant question mark', () => {
      renderSection(stateOf(), {}, { foldedModels: true })
      const toggle = screen.getByRole('switch', { name: en.enabledLabel })
      expect(toggle.getAttribute('title')).toBeNull()
      expect(screen.getByText(en.enabledHint)).toBeTruthy()
      expect(within(toggle.closest('section') as HTMLElement).queryByRole('button')).toBeNull()
    })

    it('describes an invalid draft with its error, and a valid one with its hint', () => {
      renderSection(stateOf({ proxyURL: field('not-a-url', { overridden: true, invalid: true }) }))
      openAdvanced()
      const invalid = screen.getByLabelText<HTMLInputElement>(en.proxyURLLabel)
      const described = (invalid.getAttribute('aria-describedby') ?? '').split(' ')
      // The alert announces the failure once; the description keeps it available
      // every time the control is focused again.
      expect(described).toHaveLength(2)
      const error = document.getElementById(described[0]!)
      expect(error?.textContent).toBe(en.proxyURLInvalid)
      expect(error?.getAttribute('role')).toBe('alert')
      expect(document.getElementById(described[1]!)?.textContent).toBe(en.proxyURLHint)

      cleanup()
      renderSection(stateOf())
      openAdvanced()
      expect(screen.getByLabelText(en.baseURLLabel).getAttribute('aria-describedby'))
        .toBe('opencode-go-base-url-hint')
    })

    it('shows the saving state while an advanced save crosses the wire', () => {
      renderSection(stateOf({ dirty: true, saving: true }))
      openAdvanced()
      expect(screen.getByRole<HTMLButtonElement>('button', { name: en.saving }).disabled).toBe(true)
      expect(screen.getByRole<HTMLButtonElement>('button', { name: en.discard }).disabled).toBe(true)
    })

  })

  describe('OpencodeGoSectionController through the component', () => {
    it('writes and removes a custom budget immediately without changing capacities', async () => {
      const host = createConfigForm<OpencodeGoSettings>()
      acceptFormWrites(host)

      const controller = new OpencodeGoSectionController(host.form, { remote: {
        credentials: { describe: async () => ({ ok: true, value: {} }) },
      } } as never, async () => ({ ok: true, value: { stale: false, models: [
        { id: 'budget', name: 'Budget Model', maxTokens: 32768, reasoningBudget: { min: 1024, max: 20000 } },
        { id: 'effort', name: 'Effort Model' },
      ] } }))
      host.publish({ status: 'ready', writable: true, value: { modelLimits: { budget: { contextWindow: 100000 } } }, user: {} })
      render(<OpencodeGoSection {...controller.inject()} t={t}
        useOpencodeGo={bindSnapshotSelector(controller.inject().hooks.opencodeGo)} />)
      try {
        await act(async () => { await Promise.resolve() })
        openModelLimits()
        fireEvent.click(screen.getByText(en.thinkingBudgets))
        const input = () => screen.getByLabelText<HTMLInputElement>(t('thinkingBudgetAddLabel', { name: 'Budget Model' }))
        const add = () => screen.getByRole<HTMLButtonElement>('button', { name: en.thinkingBudgetAdd })
        for (const value of ['512', '1.5', '20001']) {
          fireEvent.change(input(), { target: { value } })
          expect(input().getAttribute('aria-invalid')).toBe('true')
          expect(add().disabled).toBe(true)
        }
        fireEvent.change(input(), { target: { value: '4096' } })
        await act(async () => { fireEvent.click(add()) })
        // The budget lands without a Save gesture and keeps the capacity override.
        expect(host.set).toHaveBeenLastCalledWith('modelLimits', { budget: { contextWindow: 100000, thinkingBudgets: [4096] } })
        expect(host.form.getSnapshot().value?.modelLimits).toEqual({ budget: { contextWindow: 100000, thinkingBudgets: [4096] } })
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: t('thinkingBudgetRemove', { value: 4096 }) })) })
        expect(host.set).toHaveBeenLastCalledWith('modelLimits', { budget: { contextWindow: 100000, thinkingBudgets: null } })
        expect(host.form.getSnapshot().value?.modelLimits).toEqual({ budget: { contextWindow: 100000, thinkingBudgets: null } })
        fireEvent.click(screen.getByRole('button', { name: 'Effort Model' }))
        expect(screen.queryByText(en.thinkingBudgets)).toBeNull()
      } finally { controller.dispose() }
    })

    it('caps a thinking budget by the Host schema ceiling', async () => {
      const host = createConfigForm<OpencodeGoSettings>()
      acceptFormWrites(host)
      const controller = new OpencodeGoSectionController(host.form, { remote: {
        credentials: { describe: async () => ({ ok: true, value: {} }) },
      } } as never, async () => ({ ok: true, value: { stale: false, models: [
        { id: 'big', name: 'Big Budget', maxTokens: 4_000_000, reasoningBudget: { min: 1024, max: 2_000_000 } },
      ] } }))
      host.publish({ status: 'ready', writable: true, value: {}, user: {} })
      render(<OpencodeGoSection {...controller.inject()} t={t}
        useOpencodeGo={bindSnapshotSelector(controller.inject().hooks.opencodeGo)} />)
      try {
        await act(async () => { await Promise.resolve() })
        openModelLimits()
        fireEvent.click(screen.getByText(en.thinkingBudgets))
        const input = screen.getByLabelText<HTMLInputElement>(t('thinkingBudgetAddLabel', { name: 'Big Budget' }))
        const add = () => screen.getByRole<HTMLButtonElement>('button', { name: en.thinkingBudgetAdd })
        expect(input.max).toBe(String(MAX_THINKING_BUDGET_TOKENS))
        fireEvent.change(input, { target: { value: String(MAX_THINKING_BUDGET_TOKENS + 1) } })
        expect(input.getAttribute('aria-invalid')).toBe('true')
        expect(add().disabled).toBe(true)
        fireEvent.change(input, { target: { value: String(MAX_THINKING_BUDGET_TOKENS) } })
        expect(input.getAttribute('aria-invalid')).toBe('false')
        expect(add().disabled).toBe(false)
      } finally { controller.dispose() }
    })

    it('preserves the current account when resetting advanced settings', async () => {
      const host = createConfigForm<OpencodeGoSettings>()
      acceptFormWrites(host)
      const accounts = [
        { id: 'a', name: 'Primary', apiKeyEnv: 'ACCOUNT_A' },
        { id: 'b', name: 'Backup', apiKeyEnv: 'ACCOUNT_B' },
      ]
      const base = { accounts, apiKeyEnv: 'ACCOUNT_A', autoSwitch: true, baseURL: 'https://opencode.ai/zen/go/v1' }
      const user = { accounts: [accounts[1]!, accounts[0]!], apiKeyEnv: 'ACCOUNT_B', baseURL: 'https://other.test/v1' }
      host.publish({ status: 'ready', writable: true, value: { ...base, ...user }, base, user })
      const controller = new OpencodeGoSectionController(host.form, { remote: {
        credentials: { describe: async () => ({ ok: true, value: {} }) },
        opencodeGoModels: { read: async () => ({ ok: true, value: { models: [], stale: false } }) },
      } } as never)
      render(<OpencodeGoSection {...controller.inject()} t={t}
        useOpencodeGo={bindSnapshotSelector(controller.inject().hooks.opencodeGo)} />)
      try {
        await act(async () => { await Promise.resolve() })
        openAdvanced()
        expect(screen.queryByDisplayValue('ACCOUNT_B')).toBeNull()
        fireEvent.click(screen.getByRole('button', { name: en.advancedResetAll }))
        await act(async () => { screen.getByText(en.save).click() })
        expect(host.mutate).toHaveBeenCalledWith([{ op: 'unset', path: ['baseURL'] }], expect.any(Number))
        expect(host.form.getSnapshot().value).toEqual({ ...base, accounts: user.accounts, apiKeyEnv: 'ACCOUNT_B' })
        expect(host.form.getSnapshot().user).toEqual({ accounts: user.accounts, apiKeyEnv: 'ACCOUNT_B' })
        expect(screen.getByRole<HTMLButtonElement>('button', { name: en.advancedResetAll }).disabled).toBe(true)
      } finally { controller.dispose() }
    })

    it('validates, saves, clears and resets the proxy address in advanced settings', async () => {
      const host = createConfigForm<OpencodeGoSettings>()
      acceptFormWrites(host)
      const base = { proxyURL: 'http://localhost:7890' }

      host.publish({ status: 'ready', writable: true, value: base, base, user: {} })
      const controller = new OpencodeGoSectionController(host.form, { remote: {
        credentials: { describe: async () => ({ ok: true, value: {} }) },
        opencodeGoModels: { read: async () => ({ ok: true, value: { models: [], stale: false } }) },
      } } as never)
      render(<OpencodeGoSection {...controller.inject()} t={t}
        useOpencodeGo={bindSnapshotSelector(controller.inject().hooks.opencodeGo)} />)
      try {
        await act(async () => { await Promise.resolve() })
        openAdvanced()
        const input = () => screen.getByLabelText<HTMLInputElement>(en.proxyURLLabel)
        expect(input().value).toBe(base.proxyURL)
        for (const value of ['127.0.0.1:7890', 'socks4://localhost:1080', 'http://localhost:7890/path']) {
          fireEvent.change(input(), { target: { value } })
          expect(input().getAttribute('aria-invalid')).toBe('true')
          expect(screen.getByText(en.proxyURLInvalid)).toBeTruthy()
          expect(screen.getByText<HTMLButtonElement>(en.save).disabled).toBe(true)
        }
        fireEvent.change(input(), { target: { value: 'socks5://localhost:1080' } })
        expect(host.set).not.toHaveBeenCalled()
        await act(async () => { screen.getByText(en.save).click() })
        expect(host.mutate).toHaveBeenCalledWith([{ op: 'set', path: ['proxyURL'], value: 'socks5://localhost:1080' }], expect.any(Number))
        fireEvent.change(input(), { target: { value: '' } })
        await act(async () => { screen.getByText(en.save).click() })
        expect(host.mutate).toHaveBeenCalledWith([{ op: 'set', path: ['proxyURL'], value: '' }], expect.any(Number))
        expect(input().value).toBe('')
        fireEvent.click(screen.getByRole('button', { name: en.advancedResetAll }))
        await act(async () => { screen.getByText(en.save).click() })
        expect(host.mutate).toHaveBeenCalledWith([{ op: 'unset', path: ['proxyURL'] }], expect.any(Number))
        expect(input().value).toBe(base.proxyURL)
      } finally { controller.dispose() }
    })

    it('saves an optional image count, rejects invalid counts, and clears or resets the override', async () => {
      const host = createConfigForm<OpencodeGoSettings>()
      acceptFormWrites(host)

      const controller = new OpencodeGoSectionController(host.form, { remote: {
        credentials: { describe: async () => ({ ok: true, value: {} }) },
        opencodeGoModels: { read: async () => ({ ok: true, value: { models: [], stale: false } }) },
      } } as never)
      host.publish({ status: 'ready', writable: true, value: {}, base: {}, user: {} })
      render(<OpencodeGoSection {...controller.inject()} t={t}
        useOpencodeGo={bindSnapshotSelector(controller.inject().hooks.opencodeGo)} />)
      try {
        await act(async () => { await Promise.resolve() })
        openAdvanced()
        const input = () => screen.getByLabelText<HTMLInputElement>(en.maxImagesLabel)
        expect(input().value).toBe('')
        expect(document.getElementById(input().getAttribute('aria-describedby') ?? '')?.textContent)
          .toBe(en.maxImagesHint)
        for (const value of ['0', '-1', '1.5', '9007199254740992']) {
          fireEvent.change(input(), { target: { value } })
          expect(input().getAttribute('aria-invalid')).toBe('true')
          expect(screen.getByText<HTMLButtonElement>(en.save).disabled).toBe(true)
        }
        fireEvent.change(input(), { target: { value: '30' } })
        fireEvent.click(screen.getByText(en.discard))
        expect(input().value).toBe('')
        expect(host.set).not.toHaveBeenCalled()
        fireEvent.change(input(), { target: { value: '30' } })
        await act(async () => { screen.getByText(en.save).click() })
        expect(host.mutate).toHaveBeenCalledWith([{ op: 'set', path: ['maxImages'], value: 30 }], expect.any(Number))
        expect(input().value).toBe('30')
        fireEvent.change(input(), { target: { value: '' } })
        await act(async () => { screen.getByText(en.save).click() })
        expect(host.mutate).toHaveBeenCalledWith([{ op: 'unset', path: ['maxImages'] }], expect.any(Number))
        expect(host.form.getSnapshot().value?.maxImages).toBeUndefined()
        expect(input().value).toBe('')

        // Reset follows the shared settings convention, including inherited caps.
        act(() => { host.publish({ value: { maxImages: 30 }, base: { maxImages: 60 }, user: { maxImages: 30 } }) })
        fireEvent.click(screen.getByRole('button', { name: en.advancedResetAll }))
        expect(input().value).toBe('60')
        await act(async () => { screen.getByText(en.save).click() })
        expect(host.form.getSnapshot().value?.maxImages).toBe(60)
        expect(host.form.getSnapshot().user).toEqual({})
      } finally {
        controller.dispose()
      }
    })

    it('writes, clears and resets capacities immediately while preserving explicit catalog choices', async () => {
      const host = createConfigForm<OpencodeGoSettings>()
      acceptFormWrites(host)

      const controller = new OpencodeGoSectionController(host.form, { remote: {
        credentials: { describe: async () => ({ ok: true, value: {} }) },
        opencodeGoModels: { read: async () => ({ ok: true, value: { models: [{ id: 'm', name: 'Model', contextWindow: 262144, maxTokens: 32768 }], stale: false } }) },
      } } as never)
      host.publish({ status: 'ready', writable: true,
        value: { modelLimits: { m: { contextWindow: 100000, maxTokens: 1024 } } }, user: {} })
      render(<OpencodeGoSection {...controller.inject()} t={t}
        useOpencodeGo={bindSnapshotSelector(controller.inject().hooks.opencodeGo)} />)
      try {
        await act(async () => { await Promise.resolve() })
        openModelLimits()
        const input = () => screen.getByLabelText<HTMLInputElement>(t('limitsContextLabel', { name: 'Model' }))
        expect(input().value).toBe('100000')
        fireEvent.change(input(), { target: { value: '200000' } })
        // No Save gesture on the models tab: the settled value is the write.
        expect(screen.queryByRole('button', { name: en.save })).toBeNull()
        expect(host.set).not.toHaveBeenCalled()
        fireEvent.blur(input())
        await act(async () => { await Promise.resolve() })
        expect(host.set).toHaveBeenLastCalledWith('modelLimits', { m: { contextWindow: 200000, maxTokens: 1024 } })
        expect(host.form.getSnapshot().value?.modelLimits?.m?.contextWindow).toBe(200000)
        expect(screen.getByText(t('capacityDefault', { value: '262,144' }) + ' · ' + en.overridden)).toBeTruthy()

        // Clearing one model restores the catalog values and writes immediately.
        fireEvent.click(screen.getByRole('button', { name: en.limitsResetModel }))
        await act(async () => { await Promise.resolve() })
        expect(host.set).toHaveBeenLastCalledWith('modelLimits', { m: null })
        expect(input().value).toBe('')
        expect(screen.getByText(t('limitsSummary', { count: 0 }))).toBeTruthy()

        fireEvent.change(input(), { target: { value: '150000' } })
        fireEvent.blur(input())
        await act(async () => { await Promise.resolve() })
        expect(host.set).toHaveBeenLastCalledWith('modelLimits', { m: { contextWindow: 150000, maxTokens: null, thinkingBudgets: null } })
        // Reset-all clears the remaining override without a Save gesture.
        openBatchMenu()
        fireEvent.click(screen.getByRole('button', { name: en.limitsResetAll }))
        await act(async () => { await Promise.resolve() })
        expect(host.set).toHaveBeenLastCalledWith('modelLimits', { m: null })
        expect(host.form.getSnapshot().value?.modelLimits).toEqual({ m: null })
      } finally {
        controller.dispose()
      }
    })

    it('drives a staged edit end to end against the ConfigForm', async () => {
      const host = createConfigForm<OpencodeGoSettings>()
      acceptFormWrites(host)

      const ctx = {
        remote: {
          credentials: { describe: vi.fn(() => Promise.resolve({ ok: true, value: {} })), set: vi.fn() },
          llm: { discoverModels: vi.fn(() => Promise.resolve({ ok: true, value: [] })) },
        },
      } as never
      const controller = new OpencodeGoSectionController(host.form, ctx)
      host.publish({ status: 'ready', writable: true, value: { baseURL: 'https://opencode.ai/zen/go/v1' }, user: {} })

      render((
        <OpencodeGoSection
          {...{
            ...controller.inject(),
            t,
            useOpencodeGo: bindSnapshotSelector(controller.inject().hooks.opencodeGo),
          }}
        />
      ))

      openAdvanced()
      fireEvent.change(screen.getByLabelText(en.baseURLLabel), { target: { value: 'https://edited.test/v1' } })
      await act(async () => { screen.getByText(en.save).click() })

      await vi.waitFor(() => { expect(host.mutate).toHaveBeenCalledWith([{ op: 'set', path: ['baseURL'], value: 'https://edited.test/v1' }], expect.any(Number)) })
    })
  })

  it('keeps the usage history dashboard out of the settings page', () => {
    renderSection(stateOf())
    expect(screen.queryByRole('heading', { name: en.analyticsTitle })).toBeNull()
    expect(screen.queryByRole('button', { name: /Open dashboard|打开看板/ })).toBeNull()
  })
})

describe("advanced settings reset", () => {

  async function mount(user: Partial<OpencodeGoSettings> = {}) {
    const host = createConfigForm<OpencodeGoSettings>()
    acceptFormWrites(host)
    const base = { proxyURL: '', refreshMinutes: 60, maxImages: 10 }
    host.publish({ status: 'ready', writable: true, value: { ...base, ...user }, base, user })
    const controller = new OpencodeGoSectionController(host.form, { remote: {
      credentials: { describe: async () => ({ ok: true, value: {} }) },
      opencodeGoModels: { read: async () => ({ ok: true, value: { models: [], stale: false } }) },
    } } as never)
    render(<OpencodeGoSection {...controller.inject()} t={key => en[key]}
      useOpencodeGo={bindSnapshotSelector(controller.inject().hooks.opencodeGo)} />)
    await act(async () => { await Promise.resolve() })
    fireEvent.click(document.getElementById('opencode-go-tab-advanced') as HTMLElement)
    return { host, controller }
  }

  it.each([{}, { proxyURL: 'http://localhost:7890' }])(
    'resets an invalid proxy draft to its inherited value with user settings %j', async user => {
      const { host, controller } = await mount(user)
      try {
        const proxy = screen.getByLabelText<HTMLInputElement>(en.proxyURLLabel)
        fireEvent.change(proxy, { target: { value: 'not-a-proxy-url' } })
        expect(proxy.getAttribute('aria-invalid')).toBe('true')
        const reset = screen.getByRole<HTMLButtonElement>('button', { name: en.advancedResetAll })
        expect(reset.disabled).toBe(false)
        fireEvent.click(reset)
        expect(proxy.value).toBe('')
        expect(proxy.hasAttribute('aria-invalid')).toBe(false)
        await act(async () => { screen.getByText(en.save).click() })
        expect(host.form.getSnapshot().user).toEqual({})
        expect(reset.disabled).toBe(true)
      } finally { controller.dispose() }
    },
  )

  it('resets an invalid numeric draft even when no advanced value is overridden', async () => {
    const { host, controller } = await mount()
    try {
      const count = screen.getByLabelText<HTMLInputElement>(en.maxImagesLabel)
      fireEvent.change(count, { target: { value: '-1' } })
      expect(count.getAttribute('aria-invalid')).toBe('true')
      const reset = screen.getByRole<HTMLButtonElement>('button', { name: en.advancedResetAll })
      expect(reset.disabled).toBe(false)
      fireEvent.click(reset)
      expect(count.value).toBe('10')
      expect(count.hasAttribute('aria-invalid')).toBe(false)
      expect(reset.disabled).toBe(true)
      expect(host.mutate).not.toHaveBeenCalled()
    } finally { controller.dispose() }
  })

  it('resets invalid drafts together with saved overrides and permits saving the reset', async () => {
    const { host, controller } = await mount({ refreshMinutes: 15 })
    try {
      const proxy = screen.getByLabelText<HTMLInputElement>(en.proxyURLLabel)
      fireEvent.change(proxy, { target: { value: 'not-a-proxy-url' } })
      fireEvent.click(screen.getByRole('button', { name: en.advancedResetAll }))
      expect(screen.getByLabelText<HTMLInputElement>(en.refreshMinutesLabel).value).toBe('60')
      expect(proxy.value).toBe('')
      expect(proxy.hasAttribute('aria-invalid')).toBe(false)
      expect(screen.getByText<HTMLButtonElement>(en.save).disabled).toBe(false)
      await act(async () => { screen.getByText(en.save).click() })
      expect(host.mutate).toHaveBeenCalledWith([{ op: 'unset', path: ['refreshMinutes'] }], expect.any(Number))
      expect(host.form.getSnapshot().user).toEqual({})
    } finally { controller.dispose() }
  })

  it('shows human-readable unit conversions, per-field reset, specific invalid details and runs the connection probe', async () => {
    const t = translator()
    const probe = vi.fn().mockResolvedValue({
      go: { ok: true, status: 200, latencyMs: 128, modelCount: 9 },
      free: { ok: false, status: 503, latencyMs: 40, error: 'HTTP 503' },
    })
    const host = createConfigForm<OpencodeGoSettings>()
    acceptFormWrites(host)
    const base: Partial<OpencodeGoSettings> = {
      baseURL: DEFAULT_BASE_URL,
      freeBaseURL: DEFAULT_FREE_BASE_URL,
      proxyURL: '',
      refreshMinutes: 60,
      streamIdleTimeoutMs: 300_000,
      maxRequestImageBytes: 20 * 1024 * 1024,
      requestImagePixelBudget: 2048 * 2048,
      freeEnabled: false,
    }
    const user: Partial<OpencodeGoSettings> = { refreshMinutes: 120, freeEnabled: true }
    host.publish({ status: 'ready', writable: true, value: { ...base, ...user }, base, user })
    const controller = new OpencodeGoSectionController(host.form, { remote: {
      credentials: { describe: async () => ({ ok: true, value: {} }) },
      opencodeGoModels: { read: async () => ({ ok: true, value: { models: [], stale: false } }) },
    } } as never)
    try {
      const injected = controller.inject()
      render(<OpencodeGoSection {...injected} useOpencodeGo={bindSnapshotSelector(injected.hooks.opencodeGo)} t={t} probeConnection={probe} />)
      await act(async () => { await Promise.resolve() })
      fireEvent.click(screen.getByRole('tab', { name: en.settingsTabAdvanced }))

      // Human-readable unit conversions: customized fields show live ≈ conversion;
      // unmodified defaults show their unit once in Default without duplication.
      expect(screen.getByText('≈ 2 h')).toBeTruthy()
      expect(screen.queryByText('≈ 5 min')).toBeNull()
      expect(screen.getByText('Default: 300,000 (5 min)')).toBeTruthy()
      expect(screen.getByText('Default: 20,971,520 (20.0 MB)')).toBeTruthy()
      expect(screen.getByText('Default: 4,194,304 (4.2 MP (2048×2048))')).toBeTruthy()

      // Per-field reset only resets that single field
      const resetRefresh = screen.getByRole('button', { name: t('advancedResetField', { label: en.refreshMinutesLabel }) })
      fireEvent.click(resetRefresh)
      expect(screen.getByLabelText<HTMLInputElement>(en.refreshMinutesLabel).value).toBe('60')

      // Specific validation detail for invalid numeric field
      fireEvent.change(screen.getByLabelText(en.refreshMinutesLabel), { target: { value: '0' } })
      expect(screen.getByText(en.invalidValue)).toBeTruthy()
      expect(screen.getByRole('alert').textContent).toContain('1')

      // Connection probe sends live draft connection fields and renders Go + Free statuses
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.probeConnection })) })
      expect(probe).toHaveBeenCalledWith({
        baseURL: DEFAULT_BASE_URL,
        freeBaseURL: DEFAULT_FREE_BASE_URL,
        proxyURL: '',
        includeFree: true,
      })
      expect(screen.getByText(t('probeOk', { latency: 128, count: 9 }))).toBeTruthy()
      expect(screen.getByText(t('probeFailed', { error: 'HTTP 503' }))).toBeTruthy()
    } finally { controller.dispose() }
  })
})

describe("installed Host localization", () => {

  const require = createRequire(import.meta.url)

  const localeBundle = readFileSync(require.resolve('@deepseek-ai/dsh-client-locale/client'), 'utf8')

  const namespace = 'settings.opencode-go'

  const cleanups: Array<() => void | Promise<void>> = []

  let originalStyles: Set<HTMLStyleElement>

  beforeEach(() => {
    originalStyles = new Set(document.head.querySelectorAll('style'))
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-09-23T12:00:00Z'))
  })

  afterEach(async () => {
    cleanup()
    for (const dispose of cleanups.splice(0).reverse()) await dispose()
    for (const style of document.head.querySelectorAll('style')) if (!originalStyles.has(style)) style.remove()
    vi.useRealTimers()
  })

  function createLocale(languages: string[], preference?: string) {
    vi.stubGlobal('navigator', { languages, language: languages[0] ?? '' })
    const table = new Map<string, unknown>([
      ['react', React], ['react/jsx-runtime', jsx],
      ['@deepseek-ai/dsh-client-store', store],
      ['@deepseek-ai/dsh-client-ui-primitives', primitives],
    ])
    type Exports = { LocaleRuntime: typeof HostLocaleRuntime }
    let registration: { factory: (require: (id: string) => unknown) => Exports } | undefined
    // Published browser packages use the Host module table, not Node's ESM loader.
    runInNewContext(localeBundle, {
      document, navigator, console,
      window: { __ModuleLoader__: { load: (entry: typeof registration) => { registration = entry } } },
    })
    if (!registration) throw new Error('installed locale bundle did not register')
    const { LocaleRuntime } = registration.factory(id => {
      if (!table.has(id)) throw new Error(`Unprovided locale dependency: ${id}`)
      return table.get(id)
    })
    const host = createConfigForm<LocaleSettings>()
    host.publish({ status: 'ready', writable: true, value: preference ? { preference } : {}, base: {}, user: {} })
    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    const locale = new LocaleRuntime(ctx, host.form)
    locale.register(namespace, 'zh', zh)
    locale.register(namespace, 'en', en)
    return { locale, host }
  }

  const windowUsage = { status: 'ok' as const, percent: 10, resetsAt: '2026-09-24T13:05:00Z' }

  const usage = { rolling: { ...windowUsage, percent: 0 }, weekly: windowUsage, monthly: windowUsage }

  async function mountSurfaces(locale: HostLocaleRuntime) {
    const settings = createConfigForm<OpencodeGoSettings>()
    settings.publish({ status: 'ready', writable: true, value: defaultClientSettings, base: {}, user: {} })
    const readModels = vi.fn(async () => ({ ok: true as const, value: { stale: false, models: [
      { id: 'alpha', name: 'Alpha', releaseDate: '2026-09-23', contextWindow: 123456, maxTokens: 8192 },
      { id: 'missing', name: 'missing', configurationMissing: true },
    ] } }))
    const controller = new OpencodeGoSectionController(settings.form, { remote: {
      credentials: { describe: async () => ({ ok: true, value: {} }) },
    } } as never, readModels)
    cleanups.push(() => controller.dispose())
    const face = controller.inject()
    const useOpencodeGo = bindSnapshotSelector(face.hooks.opencodeGo)
    const t = locale.bind(namespace)
    const directory = store.createSnapshotStore<ModelDirectoryState>({
      current: { provider: 'dsh-opencode-go', model: 'alpha' }, routable: true,
      groups: [], failures: [], status: 'ready', error: null,
    })
    const readUsage = vi.fn(async () => usage)
    const subscribe = (listener: () => void) => locale.subscribe(listener)
    const getSnapshot = () => locale.getSnapshot()
    const getLocale = () => locale.getSnapshot().active
    const usageTranslate = (key: string) => t(key as OpencodeGoKey)
    // Host slot injection caches these faces; getters must remain live without rebuilding them.
    const sectionProps = { ...face, t, getLocale, useOpencodeGo }
    const usageProps = { directory, settings: settings.form, readUsage, t: usageTranslate, getLocale }
    function Surfaces() {
      // The real Host SlotOutlet subscribes to this same locale revision source.
      React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
      return <>
        <OpencodeGoSection {...sectionProps} />
        <UsagePill {...usageProps} />
      </>
    }
    await act(async () => { render(<Surfaces />) })
    // The copy checks read the model tab; select it the way a reader would.
    await act(async () => { fireEvent.click(document.getElementById('opencode-go-tab-models') as HTMLElement) })
    return { snapshot: face.hooks.opencodeGo.getSnapshot, readModels, readUsage }
  }

  function expectCopy(active: 'zh' | 'en'): void {
    const copy = active === 'zh' ? zh : en
    // The title is the only prose above the tab strip: the intro line was dropped
    // so the tabs sit closer to the top of the page.
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe(copy.titleLabel)
    expect(screen.getAllByText(copy.newBadge).length).toBeGreaterThan(0)
    expect(screen.getByText(copy.configurationMissing)).toBeTruthy()
    expect(screen.getByRole('button', { name: copy.modelsRefresh })).toBeTruthy()
    // UsagePill renders this label as segmented spans (reading/unit/stale/account) so the narrow-composer
    // container queries can hide them independently; the label text is therefore no longer a single text node
    // and getByText's own-text match no longer applies. Match the trigger's textContent instead, which still
    // concatenates to exactly this string.
    expect(screen.getByRole('button', { name: `${copy.usageTitle}: ${copy.usageRollingShort} 0% · ${copy.usageWeekShort} 10% · ${copy.accountDefault}` }).textContent)
      .toBe(`${copy.usageRollingShort} 0% · ${copy.usageWeekShort} 10% · ${copy.accountDefault}`)
  }

  it.each([
    { language: 'zh-CN', active: 'zh' },
    { language: 'zh-TW', active: 'zh' },
    { language: 'en-US', active: 'en' },
    { language: 'fr-FR', active: 'en' },
  ] as const)('uses the Host browser-language resolution for $language, displaying $active without saving a preference', async ({ language, active }) => {
    const { locale, host } = createLocale([language])
    expect(locale.getLocale().active).toBe(active)
    await mountSurfaces(locale)
    expectCopy(active)
    expect(host.set).not.toHaveBeenCalled()
    const copy = active === 'zh' ? zh : en
    fireEvent.click(screen.getByRole('button', { name: `${copy.usageTitle}: ${copy.usageRollingShort} 0% · ${copy.usageWeekShort} 10% · ${copy.accountDefault}` }))
    expect(screen.getByRole('dialog', { name: copy.usageTitle })).toBeTruthy()
    expect(screen.getByRole('progressbar', { name: copy.usage_monthly })).toBeTruthy()
    // The window row shows a relative countdown; the exact time stays in the title.
    expect(screen.getAllByTitle(new RegExp(`^${copy.usageResets} `))).toHaveLength(3)
  })

  it('honors an explicit Host English preference over a Chinese browser', async () => {
    const { locale, host } = createLocale(['zh-CN'], 'en')
    expect(locale.getLocale().active).toBe('en')
    await mountSurfaces(locale)
    expectCopy('en')
    expect(host.set).not.toHaveBeenCalled()
  })

  it('updates mounted plugin surfaces when the Host locale changes while preserving the form draft and open usage panel', async () => {
    const { locale, host } = createLocale(['zh-CN'])
    const { snapshot, readModels, readUsage } = await mountSurfaces(locale)
    const t = locale.bind(namespace)
    fireEvent.click(document.getElementById('opencode-go-tab-advanced') as HTMLElement)
    const refreshInput = screen.getByLabelText(zh.refreshMinutesLabel)
    fireEvent.change(refreshInput, { target: { value: '30' } })
    fireEvent.click(screen.getByRole('button', { name: `${zh.usageTitle}: ${zh.usageRollingShort} 0% · ${zh.usageWeekShort} 10% · ${zh.accountDefault}` }))
    expect(snapshot().dirty).toBe(true)

    await act(async () => { locale.setLocale('en') })

    expect(locale.bind(namespace)).toBe(t)
    // The advanced tab keeps its staged draft across the locale change.
    expect(screen.getByLabelText(en.refreshMinutesLabel)).toBe(refreshInput)
    expect(refreshInput).toHaveProperty('value', '30')
    expect(snapshot().dirty).toBe(true)
    // Translated model copy lives on the models tab; select it to read it.
    await act(async () => { fireEvent.click(document.getElementById('opencode-go-tab-models') as HTMLElement) })
    expectCopy('en')
    expect(screen.getByRole('dialog', { name: en.usageTitle })).toBeTruthy()
    expect(screen.getAllByTitle(new RegExp(`^${en.usageResets} `))).toHaveLength(3)
    expect(host.set).toHaveBeenCalledExactlyOnceWith('preference', 'en')
    expect(readModels).toHaveBeenCalledTimes(1)
    expect(readUsage).toHaveBeenCalledTimes(1)
  })
})

/**
 * The immediate-write contract: every non-advanced surface writes through the Host form
 * the moment it changes, and only the Advanced tab keeps a draft behind the
 * single Save/Discard gesture.
 */
describe('typed ConfigForm immediate writes and advanced drafts', () => {
  const controllers: OpencodeGoSectionController[] = []
  afterEach(() => { for (const controller of controllers.splice(0)) controller.dispose() })

  function setup(value: OpencodeGoSettings = defaultClientSettings) {
    const host = createConfigForm(value)
    const controller = new OpencodeGoSectionController(host.form, {} as never)
    controllers.push(controller)
    const actions = controller.inject()
    return { host, controller, actions, snapshot: actions.hooks.opencodeGo.getSnapshot }
  }

  /** Every immediate text control, with the text its surface sends and the value it stores. */
  const immediateFields: ReadonlyArray<readonly [ImmediateTextField, string, string | boolean]> = [
    ['usageDisplay', 'always', 'always'],
    ['usagePillStyle', 'concentric', 'concentric'],
    ['usagePillBorder', 'false', false],
    ['appearanceTheme', 'classic', 'classic'],
    ['goPlan', 'go-plus', 'go-plus'],
    ['showSidebarQuota', 'true', true],
    ['showModelMultiplier', 'false', false],
    ['freeEnabled', 'true', true],
  ]

  /** Every advanced control, with a value the Host schema accepts. */
  const stagedFields: ReadonlyArray<readonly [StagedTextField, string]> = [
    ['baseURL', 'https://gateway.example/v1'],
    ['freeBaseURL', 'https://free.example/v1'],
    ['proxyURL', 'socks5://localhost:1080'],
    ['refreshMinutes', '30'],
    ['streamIdleTimeoutMs', '2000'],
    ['requestPreparationTimeoutMs', '3000'],
    ['requestTimeoutMs', '4000'],
    ['retryMode', 'normal'],
    ['retryMaxRetries', '8'],
    ['retryMaxDelayMs', '45000'],
    ['maxImages', '5'],
    ['maxRequestImageBytes', '1024'],
    ['requestImagePixelBudget', '4096'],
    ['requestImageMaxBytes', '512'],
  ]

  it('writes every immediate field through settings.set and keeps no draft', async () => {
    const { host, controller, actions, snapshot } = setup()
    // The exported field sets are the contract the surfaces are built on.
    expect(IMMEDIATE_TEXT_FIELDS).toEqual(immediateFields.map(([field]) => field))
    expect(STAGED_TEXT_FIELDS).toEqual(stagedFields.map(([field]) => field))
    expect(editableKeys).toEqual(expect.arrayContaining([...IMMEDIATE_TEXT_FIELDS, ...STAGED_TEXT_FIELDS, 'modelLimits']))

    for (const [field, text, value] of immediateFields) {
      actions.edit(field, text)
      expect(host.set).toHaveBeenLastCalledWith(field, value)
      expect(snapshot()[field]).toMatchObject({ text, invalid: false })
      expect(snapshot()).toMatchObject({ dirty: false, invalid: false, failed: false })
      expect(snapshot().writeFailed).toBeUndefined()
    }
    expect(host.set).toHaveBeenCalledTimes(immediateFields.length)
    expect(host.mutate).not.toHaveBeenCalled()
    // The applied theme is the saved value, so an immediate theme write lands at once.
    expect(snapshot().appliedAppearanceTheme).toBe('classic')
    // The one save gesture has nothing to write when only immediate fields changed.
    await controller.save()
    expect(host.mutate).not.toHaveBeenCalled()
  })

  it('holds every advanced field in one draft until Save and writes them in one batch', async () => {
    const { host, controller, actions, snapshot } = setup()
    for (const [field, text] of stagedFields) actions.edit(field, text)
    expect(host.set).not.toHaveBeenCalled()
    expect(host.mutate).not.toHaveBeenCalled()
    expect(snapshot()).toMatchObject({ dirty: true, invalid: false })
    await controller.save()
    const directValues = {
      baseURL: 'https://gateway.example/v1', freeBaseURL: 'https://free.example/v1',
      proxyURL: 'socks5://localhost:1080', refreshMinutes: 30, streamIdleTimeoutMs: 2000,
      requestPreparationTimeoutMs: 3000, requestTimeoutMs: 4000, maxImages: 5,
      maxRequestImageBytes: 1024, requestImagePixelBudget: 4096, requestImageMaxBytes: 512,
    }
    const retryPolicy = {
      mode: 'normal',
      maxRetries: 8,
      retryableCodes: ['EMPTY_RESPONSE', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT'],
      backoff: { initialDelayMs: 500, maxDelayMs: 45000, jitterRatio: 0.1 },
    }
    expect(host.mutate).toHaveBeenCalledExactlyOnceWith(
      [
        ...Object.entries(directValues).map(([field, value]) => ({ op: 'set' as const, path: [field], value })),
        { op: 'set' as const, path: ['retryPolicy'], value: retryPolicy },
      ],
      0,
    )
    expect(snapshot()).toMatchObject({ dirty: false, invalid: false })
    expect(host.form.getSnapshot().user).toEqual({ ...directValues, retryPolicy })
  })

  it.each([
    ['freeEnabled', 'maybe'],
    ['usageDisplay', 'neon'],
    ['usagePillStyle', 'neon'],
    ['usagePillBorder', 'maybe'],
    ['appearanceTheme', 'system'],
    ['goPlan', 'enterprise'],
    ['showSidebarQuota', '1'],
  ] as const)('refuses the invalid immediate %s=%s without a draft or a write', async (field, text) => {
    const { host, controller, actions, snapshot } = setup()
    actions.edit(field, text)
    expect(host.set).not.toHaveBeenCalled()
    expect(snapshot().writeFailed).toBe(field)
    expect(snapshot()).toMatchObject({ dirty: false, invalid: false, failed: false })
    await controller.save()
    expect(host.mutate).not.toHaveBeenCalled()
    // A valid retry on the same control clears the notice and lands immediately.
    const valid = immediateFields.find(([name]) => name === field)!
    actions.edit(field, valid[1])
    expect(host.set).toHaveBeenLastCalledWith(field, valid[2])
    expect(snapshot().writeFailed).toBeUndefined()
  })

  it.each(['refused', 'rejected'] as const)('names a %s immediate write and clears the notice on retry', async outcome => {
    const { host, actions, snapshot } = setup()
    if (outcome === 'refused') host.set.mockResolvedValueOnce(false)
    else host.set.mockRejectedValueOnce(new Error('offline'))
    actions.edit('freeEnabled', 'true')
    await vi.waitFor(() => { expect(snapshot().writeFailed).toBe('freeEnabled') })
    // A refused write leaves the saved value alone: controls read that value, so the switch stays off.
    expect(snapshot()).toMatchObject({ dirty: false, invalid: false, failed: false })
    expect(snapshot().freeEnabled).toMatchObject({ text: 'false', overridden: false })
    expect(host.form.getSnapshot().user).toEqual({})
    actions.edit('freeEnabled', 'true')
    await vi.waitFor(() => { expect(snapshot().writeFailed).toBeUndefined() })
    expect(host.form.getSnapshot().user).toEqual({ freeEnabled: true })
  })

  it('keeps a refused field named until that same field is retried', async () => {
    const { host, actions, snapshot } = setup()
    host.set.mockResolvedValueOnce(false)
    actions.edit('usageDisplay', 'off')
    await vi.waitFor(() => { expect(snapshot().writeFailed).toBe('usageDisplay') })
    // A different surface applying successfully must not absorb the earlier notice.
    actions.edit('appearanceTheme', 'classic')
    await vi.waitFor(() => { expect(snapshot().saving).toBe(false) })
    expect(snapshot().writeFailed).toBe('usageDisplay')
    expect(host.form.getSnapshot().user).toMatchObject({ appearanceTheme: 'classic' })
    // Retrying the refused field clears its own notice and lands.
    actions.edit('usageDisplay', 'always')
    await vi.waitFor(() => { expect(snapshot().writeFailed).toBeUndefined() })
    expect(host.form.getSnapshot().user).toMatchObject({ usageDisplay: 'always' })
  })

  it('keeps an advanced-save failure until the advanced draft is saved or discarded', async () => {
    const { host, controller, actions, snapshot } = setup()
    host.mutate.mockRejectedValueOnce(new Error('SETTINGS_CONFLICT'))
    actions.edit('baseURL', 'https://new.example/v1')
    await controller.save()
    expect(snapshot()).toMatchObject({ failed: true, dirty: true })
    // An immediate surface applying successfully must not hide the advanced failure.
    actions.edit('usageDisplay', 'off')
    await vi.waitFor(() => { expect(snapshot().saving).toBe(false) })
    expect(snapshot()).toMatchObject({ failed: true, dirty: true, baseURL: { text: 'https://new.example/v1' } })
    // Discarding the advanced draft is the gesture that clears it.
    actions.discard()
    expect(snapshot()).toMatchObject({ failed: false, dirty: false })
  })

  it('names a refused capacity write as modelLimits and keeps it out of the advanced draft', async () => {
    const { host, actions, snapshot } = setup()
    host.set.mockResolvedValueOnce(false)
    actions.editModelLimits({ m: { maxTokens: 4096 } })
    await vi.waitFor(() => { expect(snapshot().writeFailed).toBe('modelLimits') })
    expect(host.mutate).not.toHaveBeenCalled()
    expect(snapshot()).toMatchObject({ dirty: false, invalid: false, failed: false })
  })

  it('reports saving while an immediate write is in flight without blocking the advanced draft', async () => {
    const { host, actions, snapshot } = setup()
    const pending = Promise.withResolvers<boolean>()
    host.set.mockReturnValueOnce(pending.promise)
    actions.edit('appearanceTheme', 'classic')
    expect(snapshot().saving).toBe(true)
    // The applied theme reads the saved profile, so it cannot change before the write lands.
    expect(snapshot().appliedAppearanceTheme).toBe('native')
    actions.edit('refreshMinutes', '30')
    expect(snapshot()).toMatchObject({ dirty: true, saving: true })
    pending.resolve(true)
    await vi.waitFor(() => { expect(snapshot().saving).toBe(false) })
    // The stub acknowledged without applying; a real write still lands immediately.
    actions.edit('appearanceTheme', 'classic')
    await vi.waitFor(() => { expect(snapshot().appliedAppearanceTheme).toBe('classic') })
    expect(host.mutate).not.toHaveBeenCalled()
  })

  it('writes the complete capacity map immediately and leaves no capacity draft', async () => {
    const { host, actions, snapshot } = setup({ modelLimits: { m: { maxTokens: 8192 } } })
    const limits = { m: { contextWindow: 131072, maxTokens: 8192, thinkingBudgets: [4096] } }
    actions.editModelLimits(limits)
    // The controller clones the map at call time: later edits to the caller's object cannot leak in.
    limits.m.maxTokens = 1
    expect(host.set).toHaveBeenCalledExactlyOnceWith('modelLimits',
      { m: { contextWindow: 131072, maxTokens: 8192, thinkingBudgets: [4096] } })
    expect(snapshot()).toMatchObject({ dirty: false, invalid: false,
      modelLimitDraft: { m: { contextWindow: 131072, maxTokens: 8192, thinkingBudgets: [4096] } } })
    expect(host.mutate).not.toHaveBeenCalled()
    // Resetting a capacity map is an immediate unset, not a staged clear.
    actions.resetField('modelLimits')
    expect(host.unset).toHaveBeenLastCalledWith('modelLimits')
    expect(snapshot().dirty).toBe(false)
  })

  it('keeps dirty, invalid and Save scoped to the advanced draft', async () => {
    const { host, controller, actions, snapshot } = setup()
    actions.edit('usageDisplay', 'off')
    actions.edit('freeEnabled', 'true')
    actions.edit('baseURL', 'not-a-url')
    expect(host.set).toHaveBeenCalledTimes(2)
    expect(host.mutate).not.toHaveBeenCalled()
    expect(snapshot()).toMatchObject({ dirty: true, invalid: true, baseURL: { invalid: true } })
    await controller.save()
    expect(host.mutate).not.toHaveBeenCalled()
    actions.discard()
    expect(snapshot()).toMatchObject({ dirty: false, invalid: false })
    // Discarding the draft cannot unapply an immediate value.
    expect(host.form.getSnapshot().value).toMatchObject({ usageDisplay: 'off', freeEnabled: true })
    expect(host.form.getSnapshot().user).toMatchObject({ usageDisplay: 'off', freeEnabled: true })
  })

  it('resets immediate fields immediately and stages advanced clears for Save', async () => {
    const value = { apiKeyEnv: 'ACCOUNT_A', freeEnabled: true, usageDisplay: 'always' as const,
      showSidebarQuota: true, usagePillStyle: 'concentric' as const, usagePillBorder: false, appearanceTheme: 'classic' as const, goPlan: 'go-plus' as const }
    const { host, controller, actions, snapshot } = setup(value)
    const base = { freeEnabled: false, usageDisplay: 'auto' as const, showSidebarQuota: true,
      usagePillStyle: 'badge' as const, usagePillBorder: true, appearanceTheme: 'native' as const, goPlan: 'go' as const }
    host.publish({ base, user: value })
    for (const field of ['freeEnabled', 'usageDisplay', 'showSidebarQuota', 'usagePillStyle', 'usagePillBorder', 'appearanceTheme', 'goPlan'] as const) {
      actions.resetField(field)
      expect(host.unset).toHaveBeenLastCalledWith(field)
    }
    expect(host.mutate).not.toHaveBeenCalled()
    expect(snapshot()).toMatchObject({
      freeEnabled: { text: 'false', overridden: false }, usageDisplay: { text: 'auto' },
      showSidebarQuota: { text: 'true' }, usagePillStyle: { text: 'badge' },
      usagePillBorder: { text: 'true' },
      appearanceTheme: { text: 'native' }, appliedAppearanceTheme: 'native',
    })
    expect(host.form.getSnapshot().value?.apiKeyEnv).toBe('ACCOUNT_A')
    expect(host.form.getSnapshot().user).toEqual({ apiKeyEnv: 'ACCOUNT_A' })
    // Advanced clears still wait for Save and write nothing before it.
    host.publish({ base: { refreshMinutes: 60 }, user: { refreshMinutes: 15 } })
    actions.resetField('refreshMinutes')
    expect(host.mutate).not.toHaveBeenCalled()
    await controller.save()
    expect(host.mutate).toHaveBeenLastCalledWith([{ op: 'unset', path: ['refreshMinutes'] }], expect.any(Number))
  })

  it('writes the sidebar entry through settings.set and projects its own failure', async () => {
    const { host, controller, actions, snapshot } = setup()
    expect(snapshot()).toMatchObject({ sidebarEntry: true, sidebarEntryFailed: false })
    await controller.setSidebarEntry(false)
    expect(host.set).toHaveBeenLastCalledWith('sidebarEntry', false)
    expect(snapshot()).toMatchObject({ sidebarEntry: false, sidebarEntryFailed: false })

    host.set.mockResolvedValueOnce(false)
    await controller.setSidebarEntry(true)
    expect(host.set).toHaveBeenLastCalledWith('sidebarEntry', true)
    expect(snapshot()).toMatchObject({ sidebarEntry: false, sidebarEntryFailed: true, pickerSaving: false })
    // A later successful switch clears only its own failure slot.
    await controller.setSidebarEntry(true)
    expect(snapshot()).toMatchObject({ sidebarEntry: true, sidebarEntryFailed: false,
      enabledFailed: false, pickerFailed: false })
  })

  it.each(['refused', 'rejected'] as const)('keeps a %s sidebar-entry write in its own failure slot', async outcome => {
    const { host, controller, snapshot } = setup()
    if (outcome === 'refused') host.set.mockResolvedValueOnce(false)
    else host.set.mockRejectedValueOnce(new Error('offline'))
    await controller.setSidebarEntry(false)
    expect(snapshot()).toMatchObject({ sidebarEntryFailed: true, enabledFailed: false, pickerFailed: false,
      pickerSaving: false, sidebarEntry: true })
    expect(host.form.getSnapshot().user).toEqual({})
  })

  it('reports the sidebar switch as pickerSaving while the write is in flight', async () => {
    const { host, controller, snapshot } = setup()
    const pending = Promise.withResolvers<boolean>()
    host.set.mockReturnValueOnce(pending.promise)
    const writing = controller.setSidebarEntry(false)
    expect(snapshot()).toMatchObject({ pickerSaving: true, sidebarEntryFailed: false })
    pending.resolve(true)
    await writing
    expect(snapshot()).toMatchObject({ pickerSaving: false, sidebarEntryFailed: false, sidebarEntry: true })
    // A real write follows the acknowledged stub.
    await controller.setSidebarEntry(false)
    expect(snapshot()).toMatchObject({ pickerSaving: false, sidebarEntry: false })
  })

  it('projects the sidebar entry off when the setting is absent', () => {
    const host = createConfigForm<OpencodeGoSettings>()
    const controller = new OpencodeGoSectionController(host.form, {} as never)
    controllers.push(controller)
    const snapshot = controller.inject().hooks.opencodeGo.getSnapshot
    host.publish({ status: 'ready', writable: true, value: {} })
    expect(snapshot()).toMatchObject({ sidebarEntry: false, sidebarEntryFailed: false })
  })

  it('preserves a newer advanced draft while the accepted older save completes', async () => {
    const { host, controller, actions, snapshot } = setup({ refreshMinutes: 60 })
    const pending = Promise.withResolvers<boolean>()
    host.mutate.mockReturnValueOnce(pending.promise)
    actions.edit('refreshMinutes', '30')
    const saving = controller.save()
    actions.edit('refreshMinutes', '15')
    await controller.save()
    expect(host.mutate).toHaveBeenCalledTimes(1)
    pending.resolve(true)
    await saving
    expect(snapshot()).toMatchObject({ dirty: true, saving: false, refreshMinutes: { text: '15' } })
    await controller.save()
    expect(host.form.getSnapshot().value?.refreshMinutes).toBe(15)
  })

  it('blocks an invalid image count without writing', async () => {
    const { host, controller, actions, snapshot } = setup()
    actions.edit('maxImages', '-1')
    expect(snapshot()).toMatchObject({ dirty: true, invalid: true, maxImages: { invalid: true } })
    await controller.save()
    expect(host.mutate).not.toHaveBeenCalled()
    actions.discard()
    expect(snapshot()).toMatchObject({ dirty: false, invalid: false })
  })

  const invalidNumericDrafts: ReadonlyArray<readonly [TextField, string]> = [
    ['refreshMinutes', '0'], ['refreshMinutes', '-1'], ['refreshMinutes', '1.5'], ['refreshMinutes', '10081'], ['refreshMinutes', 'abc'],
    ['streamIdleTimeoutMs', '0'], ['streamIdleTimeoutMs', '-1'], ['streamIdleTimeoutMs', '2147483648'], ['streamIdleTimeoutMs', 'Infinity'],
    ['requestPreparationTimeoutMs', '0'], ['requestPreparationTimeoutMs', '-1'], ['requestPreparationTimeoutMs', '1.5'],
    ['requestPreparationTimeoutMs', '2147483648'],
    ['requestTimeoutMs', '0'], ['requestTimeoutMs', '-1'], ['requestTimeoutMs', '1.5'], ['requestTimeoutMs', '2147483648'],
    ['retryMaxRetries', '-1'], ['retryMaxRetries', '1.5'], ['retryMaxRetries', '9007199254740992'], ['retryMaxRetries', 'abc'],
    ['retryMaxDelayMs', '0'], ['retryMaxDelayMs', '499'], ['retryMaxDelayMs', '-1'], ['retryMaxDelayMs', '2147483648'], ['retryMaxDelayMs', 'Infinity'],
    ['maxImages', '0'], ['maxImages', '-1'], ['maxImages', '1.5'], ['maxImages', '9007199254740992'],
    ['maxRequestImageBytes', '0'], ['maxRequestImageBytes', '1.5'],
    ['requestImagePixelBudget', '0'], ['requestImagePixelBudget', '1.5'],
    ['requestImageMaxBytes', '0'], ['requestImageMaxBytes', '1.5'],
  ]

  it.each(invalidNumericDrafts)('marks %s=%s invalid and blocks Save', async (field, text) => {
    const { host, controller, actions, snapshot } = setup()
    actions.edit(field, text)
    expect(snapshot()[field]).toMatchObject({ invalid: true })
    expect(snapshot()).toMatchObject({ dirty: true, invalid: true })
    await controller.save()
    expect(host.mutate).not.toHaveBeenCalled()
    actions.discard()
    expect(snapshot()[field].invalid).toBe(false)
  })

  const validNumericDrafts: ReadonlyArray<readonly [TextField, string, number]> = [
    ['refreshMinutes', '1', 1], ['refreshMinutes', '10080', 10080],
    ['streamIdleTimeoutMs', '0.5', 0.5], ['streamIdleTimeoutMs', '2147483647', 2147483647],
    ['requestPreparationTimeoutMs', '1', 1], ['requestTimeoutMs', '2147483647', 2147483647],
    ['maxImages', '1', 1], ['maxImages', '9007199254740991', Number.MAX_SAFE_INTEGER],
    ['maxRequestImageBytes', '1', 1], ['requestImagePixelBudget', '1', 1], ['requestImageMaxBytes', '1', 1],
  ]

  it.each(validNumericDrafts)('accepts the in-range advanced draft %s=%s', async (field, text, expected) => {
    const { host, controller, actions, snapshot } = setup()
    actions.edit(field, text)
    expect(snapshot()[field].invalid).toBe(false)
    await controller.save()
    expect(host.form.getSnapshot().value?.[field]).toBe(expected)
  })

  it('edits, preserves custom backoff metadata, supports always mode, and unsets retryPolicy on reset', async () => {
    const { host, controller, actions, snapshot } = setup({
      ...defaultClientSettings,
      retryPolicy: {
        mode: 'normal',
        maxRetries: 5,
        retryableCodes: ['RATE_LIMIT', 'TIMEOUT'],
        backoff: { initialDelayMs: 250, maxDelayMs: 30_000, jitterRatio: 0.25 },
      },
    })
    // Lower initialDelayMs allows setting retryMaxDelayMs down to 250ms while preserving custom fields.
    actions.edit('retryMaxDelayMs', '250')
    expect(snapshot().retryMaxDelayMs).toMatchObject({ invalid: false, overridden: true })
    await controller.save()
    expect(host.form.getSnapshot().user?.retryPolicy).toEqual({
      mode: 'normal',
      maxRetries: 5,
      retryableCodes: ['RATE_LIMIT', 'TIMEOUT'],
      backoff: { initialDelayMs: 250, maxDelayMs: 250, jitterRatio: 0.25 },
    })

    // Switching to always mode discards any invalid retryMaxRetries draft and writes an AlwaysRetryPolicyConfig.
    actions.edit('retryMaxRetries', 'abc')
    expect(snapshot().retryMaxRetries.invalid).toBe(true)
    actions.edit('retryMode', 'always')
    expect(snapshot().retryMaxRetries).toMatchObject({ text: '5', invalid: false })
    actions.edit('retryMode', 'normal')
    expect(snapshot().retryMaxRetries).toMatchObject({ text: '5', invalid: false })
    actions.edit('retryMode', 'always')
    actions.edit('retryMaxDelayMs', '60000')
    await controller.save()
    expect(host.form.getSnapshot().user?.retryPolicy).toEqual({
      mode: 'always',
      backoff: { initialDelayMs: 250, maxDelayMs: 60_000, jitterRatio: 0.25 },
    })

    // Resetting the modified retry fields unsets user.retryPolicy when returning to base.
    actions.resetField('retryMode')
    actions.resetField('retryMaxDelayMs')
    await controller.save()
    expect(host.mutate).toHaveBeenLastCalledWith([{ op: 'unset', path: ['retryPolicy'] }], 2)
    expect(host.form.getSnapshot().user?.retryPolicy).toBeUndefined()
  })

  it('projects the Host namespace status through loading, ready and unavailable', () => {
    const host = createConfigForm<OpencodeGoSettings>()
    const controller = new OpencodeGoSectionController(host.form, {} as never)
    controllers.push(controller)
    const snapshot = controller.inject().hooks.opencodeGo.getSnapshot
    expect(snapshot()).toMatchObject({ status: 'loading' })
    host.publish({ status: 'ready', writable: true, value: {} })
    expect(snapshot()).toMatchObject({ status: 'ready' })
    host.publish({ status: 'unavailable' })
    expect(snapshot()).toMatchObject({ status: 'unavailable' })
  })

  it('reports a refused provider switch separately from a refused model visibility', async () => {
    const host = createConfigForm(defaultClientSettings)
    const controller = new OpencodeGoSectionController(host.form, {} as never,
      async () => ({ ok: true, value: { stale: false, models: [] } }))
    controllers.push(controller)
    const face = controller.inject()
    host.set.mockResolvedValueOnce(false)
    render(<OpencodeGoSection {...face} t={translator('en')} useOpencodeGo={bindSnapshotSelector(face.hooks.opencodeGo)} />)
    const provider = screen.getByRole<HTMLButtonElement>('switch', { name: en.enabledLabel })
    await act(async () => { fireEvent.click(provider) })
    expect(host.set).toHaveBeenCalledExactlyOnceWith('enabled', false)
    expect(face.hooks.opencodeGo.getSnapshot()).toMatchObject({ enabledFailed: true, pickerFailed: false, sidebarEntryFailed: false })
    expect(screen.getByRole('alert').textContent).toBe(en.enabledFailed)
    expect(screen.queryByText(en.pickerFailed)).toBeNull()
  })

  it('keeps advanced drafts while read-only and binds ConfigForm prototype methods correctly', async () => {
    const { host, controller, actions, snapshot } = setup()
    expect(host.listenerCount()).toBe(1)
    host.publish({ writable: false })
    actions.edit('proxyURL', 'socks5://127.0.0.1:1080')
    await controller.save()
    await controller.setEnabled(false)
    expect(host.mutate).not.toHaveBeenCalled()
    expect(host.set).not.toHaveBeenCalled()
    expect(snapshot().dirty).toBe(true)
    host.publish({ writable: true })
    await controller.save()
    expect(host.form.getSnapshot().value?.proxyURL).toBe('socks5://127.0.0.1:1080')
    controller.dispose()
    expect(host.listenerCount()).toBe(0)
  })

  it('applies usage mode immediately and resets Free gateway and usage mode to inherited values while preserving account selection', async () => {
    const value = { apiKeyEnv: 'ACCOUNT_A', usageDisplay: 'always' as const, freeBaseURL: 'https://free.example/v1' }
    const { host, controller, actions, snapshot } = setup(value)
    host.publish({ base: { usageDisplay: 'auto', freeBaseURL: 'https://opencode.ai/inference/v1' }, user: value })
    actions.edit('usageDisplay', 'off')
    expect(host.set).toHaveBeenLastCalledWith('usageDisplay', 'off')
    actions.edit('freeBaseURL', 'https://new-free.example/v1')
    expect(host.set).toHaveBeenCalledTimes(1)
    await controller.save()
    expect(host.form.getSnapshot().value).toMatchObject({ apiKeyEnv: 'ACCOUNT_A', usageDisplay: 'off', freeBaseURL: 'https://new-free.example/v1' })
    actions.resetField('usageDisplay')
    expect(host.unset).toHaveBeenLastCalledWith('usageDisplay')
    actions.resetField('freeBaseURL')
    await controller.save()
    expect(snapshot().usageDisplay.text).toBe('auto')
    expect(snapshot().freeBaseURL.text).toBe('https://opencode.ai/inference/v1')
    expect(host.form.getSnapshot().value?.apiKeyEnv).toBe('ACCOUNT_A')
  })
})

describe('client registration and remote lifecycle', () => {
  function clientHarness({ guardAccountNamespace = false, deferAnalytics = false } = {}) {
    const settings = createConfigForm<OpencodeGoSettings>({})
    const effects: unknown[] = []
    const listeners = new Set<(ref: string) => void>()
    const slotsRegister = vi.fn(() => () => {})
    const slotsInject = vi.fn((_slot: string, install: () => void) => install())
    const localeRegister = vi.fn(() => () => {})
    const deferredAnalytics: Array<() => void> = []
    const analyticsRead = vi.fn(async (query: AnalyticsQuery, _signal?: AbortSignal) => ({ ok: true, value: createAnalyticsReport(query) }))
    const analyticsExport = vi.fn(async (_query: AnalyticsQuery, _signal?: AbortSignal) => ({ ok: true, value: { filename: 'usage.csv', csv: 'date,requests\n2026-11-05,12\n' } }))
    const configForms = { get: vi.fn(() => settings.form) }
    const serviceRequests: string[][] = []
    const ctx = {
      configForms,
      inject: (services: string[], install: (ready: unknown) => void) => {
        serviceRequests.push([...services])
        if (!services.every(path => path.split('.').reduce<unknown>((value, key) =>
          value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined, ctx))) return
        // The real host may bind the analytics remote after the sidebar footer
        // has already mounted; keep the install pending so tests can model that.
        if (deferAnalytics && services.includes('remote.opencodeGoAnalytics')) {
          deferredAnalytics.push(() => install(ctx))
          return
        }
        if (!guardAccountNamespace || services.includes('remote.opencodeGoAccounts')) {
          install(ctx)
          return
        }
        const remote = new Proxy(ctx.remote, {
          get(target, key, receiver) {
            if (key === 'opencodeGoAccounts') throw new Error('cannot get property "remote.opencodeGoAccounts" without inject')
            return Reflect.get(target, key, receiver)
          },
        })
        install({ ...ctx, remote })
      },
      effect: (install: () => unknown) => { effects.push(install()); return () => {} },
      locale: { register: localeRegister, getLocale: () => ({ active: 'en' }), bind: () => (key: keyof typeof en) => en[key] },
      remote: {
        $mount: vi.fn(async () => () => {}),
        $on: vi.fn((_event: string, listener: (ref: string) => void) => { listeners.add(listener); return () => listeners.delete(listener) }),
        opencodeGoModels: { read: vi.fn(async () => ({ ok: true, value: { models: [], stale: false } })) },
        opencodeGoAccounts: { execute: vi.fn(async () => ({ ok: true, value: 'applied' })) },
        opencodeGoAnalytics: { read: analyticsRead, exportCsv: analyticsExport },
        credentials: { describe: vi.fn(async (refs: string[]) => ({ ok: true, value: Object.fromEntries(
      refs.map(ref => [ref, { configured: true, writable: true }]),
    ) })) },
        llm: { discoverModels: vi.fn(async () => ({ ok: true, value: [] })) },
      },
      slots: { inject: slotsInject, register: slotsRegister },
    }
    return { ctx, settings, slotsRegister, slotsInject, localeRegister, configForms, analyticsRead, analyticsExport, listeners, serviceRequests, deferredAnalytics,
      dispose: async () => { for (const effect of effects.splice(0).reverse()) { const dispose = await effect; if (typeof dispose === 'function') dispose() } },
    }
  }

  function conversationHarness() {
    const harness = clientHarness()
    harness.settings.publish({ status: 'ready', writable: true, value: { usageDisplay: 'always', apiKeyEnv: 'ACCOUNT_A', accounts: [
      { id: 'primary', name: 'Primary', apiKeyEnv: 'ACCOUNT_A' },
    ] } })
    const directory = createSnapshotStore<ModelDirectoryState>({ current: { provider: 'dsh-opencode-go', model: 'alpha' }, routable: true,
      groups: [], failures: [], status: 'ready', error: null })
    const window = { status: 'ok', percent: 10, resetsAt: '2026-12-01T00:00:00Z' }
    const read = vi.fn(async () => ({ ok: true, value: { rolling: window, weekly: window, monthly: window } }))
    // Only the model directory is read from this scope: the slot itself supplies the
    // session id, so the session and session-remote services are not dependencies.
    Object.assign(harness.ctx, { modelDirectories: { directoryFor: () => ({ store: directory }) } })
    Object.assign(harness.ctx.remote, { opencodeGoUsage: { read, readAccount: read } })
    apply(harness.ctx as never)
    const entries = harness.slotsRegister.mock.calls as unknown as Array<[{ id: string; inject: (session: string) => UsagePillProps }]>
    const props = entries.find(([entry]) => entry.id === 'opencode-go-usage')![0].inject('session-a')
    return { ...harness, props }
  }

  it('mounts the current ConfigForm and dictionaries, registers the page and releases its subscriptions', async () => {
    const harness = clientHarness()
    apply(harness.ctx as never)
    expect(harness.configForms.get).toHaveBeenCalledExactlyOnceWith('opencode-go')
    expect(harness.localeRegister).toHaveBeenCalledWith('settings.opencode-go', { en, zh })
    expect(harness.slotsInject).toHaveBeenCalledWith('settings.section', expect.any(Function))
    const registrations = harness.slotsRegister.mock.calls as unknown as Array<[
      { name: string; id: string; label?: () => string; inject?: () => { getLocale: () => string } }, unknown,
    ]>
    // The settings nav glyph claims the host icon seat before the section itself
    // registers, so find each contribution by slot name rather than by index.
    const iconSeat = registrations.find(([entry]) => entry.name === 'settings.section.icon')
    expect(iconSeat?.[0].id).toBe('opencode-go')
    const [registration, component] = registrations.find(([entry]) => entry.name === 'settings.section')!
    expect(registration.id).toBe('opencode-go')
    expect(registration.label!()).toBe(en.nav)
    expect(registration.inject!().getLocale()).toBe('en')
    expect(component).toBe(OpencodeGoSection)
    expect(harness.listeners.size).toBe(1)
    // The typed form has three readers: the section controller, the opt-in
    // sidebar gate, and the composer model-label slot registration.
    expect(harness.settings.listenerCount()).toBe(3)
    await harness.dispose()
    expect(harness.listeners.size).toBe(0)
    expect(harness.settings.listenerCount()).toBe(0)
  })

  it('declares only the client services the browser half actually uses', async () => {
    const harness = conversationHarness()
    try {
      // Top-level fiber inject: every name here stops apply() until the host provides
      // it, so it must stay at the services apply() itself reads.
      expect(clientInject).toEqual(['slots', 'locale', 'remote', 'remote.credentials'])
      const nested = [...new Set(harness.serviceRequests.map(services => [...services].sort().join(',')))].sort()
      expect(nested).toEqual([
        'configForms,remote.opencodeGoModels',
        'layout',
        'modelDirectories',
        'remote.opencodeGoAccounts',
        'remote.opencodeGoAnalytics',
        'remote.opencodeGoUsage',
      ].sort())
      // Anti-drift guard: a declared service that is never read anywhere else only
      // gates the whole surface on a dependency nobody needs.
      const declared = new Set<string>([...clientInject, ...harness.serviceRequests.flat()])
      const sources = ['index.ts', 'controller.ts', 'Section.tsx', 'UsagePill.tsx', 'AnalyticsDialog.tsx', 'presentation.ts']
        .map(name => readFileSync(resolve('src/client', name), 'utf8'))
        .map(text => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, ''))
        .join('\n')
      for (const service of declared) {
        expect(sources.split(service).length - 1, `${service} must be read, not only injected`).toBeGreaterThanOrEqual(2)
      }
    } finally { await harness.dispose() }
  })

  it('forwards account-scoped history and CSV queries with cancellation through the conversation pill', async () => {
    const harness = conversationHarness()
    const face = harness.props
    const query: AnalyticsQuery = { accountRef: 'ACCOUNT_A', range: '7d' }
    const controller = new AbortController()
    try {
      await expect(face.readAnalytics!(query, controller.signal)).resolves.toMatchObject({ accountRef: 'ACCOUNT_A', period: '7d' })
      await expect(face.exportAnalytics!(query, controller.signal)).resolves.toMatchObject({ filename: 'usage.csv' })
      expect(harness.analyticsRead).toHaveBeenCalledExactlyOnceWith(query, controller.signal)
      expect(harness.analyticsExport).toHaveBeenCalledExactlyOnceWith(query, controller.signal)
    } finally { await harness.dispose() }
  })

  it('opens history from the conversation pill and cancels superseded or closed queries', async () => {
    const harness = conversationHarness()
    const signals: (AbortSignal | undefined)[] = []
    harness.analyticsRead.mockImplementation((_query: AnalyticsQuery, signal?: AbortSignal) => {
      signals.push(signal)
      return new Promise(resolve => signal?.addEventListener('abort', () => resolve({ ok: false,
        error: Object.assign(new Error('cancelled'), { code: 'gateway/cancelled' }) }), { once: true }))
    })
    // The dialog fallback is what a host without a page entry still gets; the
    // production registration passes openUsagePage and navigates instead.
    const view = render(<UsagePill {...harness.props} openUsagePage={undefined} />)
    try {
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: new RegExp(en.usageTitle) })) })
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.analyticsOpen })) })
      expect(signals).toHaveLength(1)
      expect(signals[0]?.aborted).toBe(false)
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.analyticsRange7d })) })
      expect(signals).toHaveLength(2)
      expect(signals[0]?.aborted).toBe(true)
      expect(signals[1]?.aborted).toBe(false)
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.analyticsClose })) })
      expect(signals[1]?.aborted).toBe(true)
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(screen.queryByText(en.analyticsFailed)).toBeNull()
    } finally { view.unmount(); await harness.dispose() }
  })

  it('uses the account service only for its live connection', async () => {
    let connect!: (ready: unknown) => void
    let disconnect!: () => void
    const execute = vi.fn(async () => ({ ok: true, value: 'applied' }))
    const read = vi.fn(async () => ({ ok: true, value: { accounts: [], eligibleRefs: [], configuredCount: 0, ready: false } }))
    const poolConnection = vi.fn()
    const command = accountCommands({ inject: (_services: unknown, install: typeof connect) => { connect = install } } as never, poolConnection)
    await expect(command({ kind: 'auto-switch', value: true })).resolves.toBe('unknown')
    connect({ remote: { opencodeGoAccounts: { execute, readSubagentPool: read } }, effect: (install: () => () => void) => { disconnect = install() } })
    await expect(command({ kind: 'auto-switch', value: true })).resolves.toBe('applied')
    await expect(poolConnection.mock.lastCall?.[0]()).resolves.toMatchObject({ ok: true, value: { ready: false } })
    disconnect()
    await expect(command({ kind: 'auto-switch', value: false })).resolves.toBe('unknown')
    expect(execute).toHaveBeenCalledExactlyOnceWith({ kind: 'auto-switch', value: true })
    expect(poolConnection).toHaveBeenLastCalledWith(undefined)
  })
  it('registers the conversation pill without falling back to profile writes and filters credential invalidations', async () => {
    const harness = clientHarness()
    harness.settings.publish({ value: { accounts: [{ id: 'a', name: 'Primary', apiKeyEnv: 'ACCOUNT_A' }], apiKeyEnv: 'ACCOUNT_A' } })
    const directory = createSnapshotStore<ModelDirectoryState>({
      current: { provider: 'dsh-opencode-go', model: 'alpha' }, routable: true,
      groups: [], failures: [], status: 'ready', error: null,
    })
    const quota = { rolling: { status: 'ok', percent: 10, resetsAt: '2026-12-01T00:00:00Z' } }
    const read = vi.fn(async () => ({ ok: true, value: quota }))
    Object.assign(harness.ctx, { sessions: {}, modelDirectories: { directoryFor: vi.fn(() => ({ store: directory })) } })
    Object.assign(harness.ctx.remote, { session: {}, opencodeGoUsage: { read } })
    apply(harness.ctx as never)
    const registrations = harness.slotsRegister.mock.calls as unknown as Array<[{ id: string; inject: (sessionId: string) => UsagePillProps }]>
    const registration = registrations.find(([entry]) => entry.id === 'opencode-go-usage')![0]
    const face = registration.inject('session-a')
    expect(face.directory).toBe(directory)
    expect(face.settings).toBe(harness.settings.form)
    // Sidebar-only placement and credential state must not reach the composer face.
    expect(face.placement).toBeUndefined()
    expect(face.describeCredentials).toBeUndefined()
    expect(face.openSettings).toBeUndefined()
    await expect(face.readUsage()).resolves.toEqual(quota)
    expect(face.credentialChanges!.getSnapshot()).toBe(0)
    for (const listener of harness.listeners) listener('SOME_OTHER_KEY')
    expect(face.credentialChanges!.getSnapshot()).toBe(0)
    for (const listener of harness.listeners) listener('ACCOUNT_A')
    expect(face.credentialChanges!.getSnapshot()).toBe(1)
    await expect(face.selectAccount!('MISSING')).resolves.toBe(false)
    await expect(face.selectAccount!('ACCOUNT_A')).resolves.toBe(false)
    expect(harness.ctx.remote.opencodeGoAccounts.execute).not.toHaveBeenCalled()
    harness.settings.publish({ writable: false })
    await expect(face.selectAccount!('ACCOUNT_A')).resolves.toBe(false)
    await harness.dispose()
    expect(harness.listeners.size).toBe(0)
  })

  it('registers sidebar quota at the root without requiring a conversation or model directory', async () => {
    const harness = clientHarness()
    harness.settings.publish({ value: { showSidebarQuota: true, usageDisplay: 'off', apiKeyEnv: 'ACCOUNT_A', accounts: [
      { id: 'a', name: 'Primary', apiKeyEnv: 'ACCOUNT_A' }, { id: 'b', name: 'Backup', apiKeyEnv: 'ACCOUNT_B' },
    ] } })
    const original = harness.settings.form.getSnapshot()
    const window = { status: 'ok', percent: 12, resetsAt: '2026-12-01T00:00:00Z' }
    const read = vi.fn(async () => ({ ok: true, value: { rolling: window, weekly: window, monthly: window } }))
    const readAccount = vi.fn(async (_ref: string) => ({ ok: true, value: { rolling: window, weekly: window, monthly: window } }))
    Object.assign(harness.ctx.remote, { opencodeGoUsage: { read, readAccount } })
    apply(harness.ctx as never)
    expect(harness.slotsInject).toHaveBeenCalledWith('sidebar.footer.action', expect.any(Function))
    expect(harness.slotsInject).toHaveBeenCalledWith('shell.overlay', expect.any(Function))
    expect(harness.slotsInject).not.toHaveBeenCalledWith('conversation.input.right', expect.any(Function))
    const registrations = harness.slotsRegister.mock.calls as unknown as Array<[
      { id: string; name: string; inject: () => Omit<SidebarQuotaProps, 'wide'> }, unknown,
    ]>
    const [registration, component] = registrations.find(([entry]) => entry.id === 'opencode-go-sidebar-quota')!
    expect(registration.name).toBe('sidebar.footer.action')
    expect(component).toBe(SidebarQuota)
    const overlay = registrations.find(([entry]) => entry.id === 'opencode-go-sidebar-quota-overlay')!
    expect(overlay[0].name).toBe('shell.overlay')
    expect(overlay[1]).toBe(SidebarQuotaOverlay)
    const props = registration.inject()
    expect(props.describeCredentials).toBeTypeOf('function')
    expect(props.openSettings).toBeTypeOf('function')
    expect(props.placement).toBeDefined()
    harness.ctx.remote.credentials.describe.mockResolvedValueOnce({ ok: false, error: new Error('credentials unavailable') })
    await expect(props.describeCredentials!(['ACCOUNT_A'])).rejects.toThrow('credentials unavailable')
    let view!: ReturnType<typeof render>
    await act(async () => { view = render(<SidebarQuota {...props} wide />) })
    expect(screen.getByText('OpenCode Go')).toBeTruthy()
    expect(readAccount).toHaveBeenCalledExactlyOnceWith('ACCOUNT_A')
    fireEvent.click(screen.getByRole('button', { name: `${en.sidebarChooseAccount}: Primary` }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Backup' })) })
    expect(readAccount).toHaveBeenLastCalledWith('ACCOUNT_B')
    expect(screen.getByRole('button', { name: `${en.sidebarChooseAccount}: Backup` })).toBeTruthy()
    expect(read).not.toHaveBeenCalled()
    expect(harness.ctx.remote.opencodeGoAccounts.execute).not.toHaveBeenCalled()
    expect(harness.settings.form.getSnapshot()).toBe(original)
    expect(harness.settings.set).not.toHaveBeenCalled()
    expect(harness.settings.mutate).not.toHaveBeenCalled()
    view.unmount()
    await harness.dispose()
    expect(harness.listeners.size).toBe(0)
  })

  it('reads analytics through a remote bound after the sidebar surface mounted', async () => {
    const harness = clientHarness({ deferAnalytics: true })
    harness.settings.publish({ value: { showSidebarQuota: true, apiKeyEnv: 'ACCOUNT_A', accounts: [
      { id: 'a', name: 'Primary', apiKeyEnv: 'ACCOUNT_A' },
    ] } })
    const window = { status: 'ok', percent: 12, resetsAt: '2026-12-01T00:00:00Z' }
    Object.assign(harness.ctx.remote, { opencodeGoUsage: {
      read: vi.fn(async () => ({ ok: true, value: { rolling: window, weekly: window, monthly: window } })),
      readAccount: vi.fn(async () => ({ ok: true, value: { rolling: window, weekly: window, monthly: window } })),
    } })
    apply(harness.ctx as never)
    const registrations = harness.slotsRegister.mock.calls as unknown as Array<[
      { id: string; inject: () => Omit<SidebarQuotaProps, 'wide'> }, unknown,
    ]>
    const props = registrations.find(([entry]) => entry.id === 'opencode-go-sidebar-quota')![0].inject()
    const query = { accountRef: 'ACCOUNT_A', range: '30d' as const }
    // Before the remote binds, the surface reports it is unavailable...
    await expect(props.readAnalytics!(query)).rejects.toThrow()
    expect(harness.analyticsRead).not.toHaveBeenCalled()
    // ...but the same captured props must pick up the real reader once it arrives.
    for (const install of harness.deferredAnalytics.splice(0)) install()
    await expect(props.readAnalytics!(query)).resolves.toMatchObject({ accountRef: 'ACCOUNT_A', period: '30d' })
    expect(harness.analyticsRead).toHaveBeenCalledOnce()
    await harness.dispose()
  })

  it('withdraws the sidebar quota overlay when the native island marker arrives', async () => {
    const harness = clientHarness()
    harness.settings.publish({ value: { showSidebarQuota: true, apiKeyEnv: 'ACCOUNT_A', accounts: [
      { id: 'a', name: 'Primary', apiKeyEnv: 'ACCOUNT_A' },
    ] } })
    Object.assign(harness.ctx.remote, { opencodeGoUsage: {
      read: vi.fn(async () => ({ ok: true, value: { rolling: { status: 'ok', percent: 1, resetsAt: '2026-12-01T00:00:00Z' },
        weekly: { status: 'ok', percent: 2, resetsAt: '2026-12-01T00:00:00Z' },
        monthly: { status: 'ok', percent: 3, resetsAt: '2026-12-01T00:00:00Z' } } })),
      readAccount: vi.fn(async () => ({ ok: true, value: { rolling: { status: 'ok', percent: 1, resetsAt: '2026-12-01T00:00:00Z' },
        weekly: { status: 'ok', percent: 2, resetsAt: '2026-12-01T00:00:00Z' },
        monthly: { status: 'ok', percent: 3, resetsAt: '2026-12-01T00:00:00Z' } } })),
    } })
    apply(harness.ctx as never)
    const registrations = harness.slotsRegister.mock.calls as unknown as Array<[
      { id: string; inject: () => Omit<SidebarQuotaProps, 'wide'> }, unknown,
    ]>
    const props = registrations.find(([entry]) => entry.id === 'opencode-go-sidebar-quota')![0].inject()
    expect(props.placement!.getSnapshot().overlayReady).toBe(true)
    ;(globalThis as Record<string, unknown>).__dshGoIsland = {}
    try {
      await vi.waitFor(() => { expect(props.placement!.getSnapshot().overlayReady).toBe(false) }, { timeout: 1000 })
    } finally {
      delete (globalThis as Record<string, unknown>).__dshGoIsland
    }
    await harness.dispose()
  })


  it('uses the account RPC from its injected scope and shares selection with the root quota', async () => {
    const harness = clientHarness({ guardAccountNamespace: true })
    const accounts = [
      { id: 'a', name: 'Primary', apiKeyEnv: 'ACCOUNT_A' },
      { id: 'b', name: 'Backup', apiKeyEnv: 'ACCOUNT_B' },
      { id: 'c', name: 'Travel', apiKeyEnv: 'ACCOUNT_C' },
    ]
    harness.settings.publish({ writable: true, value: { accounts, apiKeyEnv: 'ACCOUNT_A', usageDisplay: 'always', showSidebarQuota: true } })
    const directory = createSnapshotStore<ModelDirectoryState>({
      current: { provider: 'dsh-opencode-go', model: 'alpha' }, routable: true,
      groups: [], failures: [], status: 'ready', error: null,
    })
    const quota = { status: 'ok', percent: 10, resetsAt: '2026-12-01T00:00:00Z' }
    const read = vi.fn(async () => ({ ok: true, value: { rolling: quota, weekly: quota, monthly: quota } }))
    const overrides = new Map<string, string>()
    const readSession = vi.fn(async (id: string) => ({ ok: true, value: { ref: overrides.get(id) ?? 'ACCOUNT_A' } }))
    const selectSession = vi.fn(async (id: string, ref: string) => {
      overrides.set(id, ref)
      return readSession(id)
    })
    Object.assign(harness.ctx, { modelDirectories: { directoryFor: () => ({ store: directory }) } })
    Object.assign(harness.ctx.remote.opencodeGoAccounts, { readSession, selectSession })
    Object.assign(harness.ctx.remote, { opencodeGoUsage: { read, readAccount: read } })
    apply(harness.ctx as never)
    type BoundUsageProps = UsagePillProps & { sessionId: string }
    const registrations = harness.slotsRegister.mock.calls as unknown as Array<[{
      id: string
      inject: (id?: string) => unknown
    }, React.ComponentType<BoundUsageProps>]>
    const [quotaRegistration] = registrations.find(([entry]) => entry.id === 'opencode-go-sidebar-quota')!
    const [composer, Composer] = registrations.find(([entry]) => entry.id === 'opencode-go-usage')!
    const app = (id: string) => <>
      <SidebarQuota {...quotaRegistration.inject() as SidebarQuotaProps} wide />
      <Composer {...composer.inject(id) as BoundUsageProps} />
    </>
    const view = render(app('first'))
    const chooser = (name: string) => screen.getByRole('button', { name: `${en.sidebarChooseAccount}: ${name}` })
    await act(async () => {})
    chooser('Primary')
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en.usageTitle) }))
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en.accountSwitchAction) }))
    await act(async () => { fireEvent.click(screen.getByRole('option', { name: /Backup/ })) })
    expect(selectSession).toHaveBeenCalledExactlyOnceWith('first', 'ACCOUNT_B')
    chooser('Backup')
    fireEvent.click(chooser('Backup'))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Travel' })) })
    chooser('Travel')
    expect(screen.getByRole('button', { name: new RegExp(en.usageTitle) }).textContent).toContain('Backup')
    await act(async () => { view.rerender(app('new-chat')) })
    chooser('Primary')
    await act(async () => { view.rerender(app('first')) })
    chooser('Backup')
    expect(harness.ctx.remote.opencodeGoAccounts.execute).not.toHaveBeenCalled()
    expect(harness.settings.form.getSnapshot().value?.accounts).toEqual(accounts)
    view.unmount()
    await harness.dispose()
  })

})
