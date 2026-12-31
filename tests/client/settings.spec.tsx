import quotaCss from '../../src/client/usage/UsagePill.module.css'
import { usageRemote } from '../../src/shared/rpc.ts'
import { sessionTransport } from '../support/session-stream.ts'
import { createGoRemotes } from '../../src/client/remotes.ts'
import { apply, inject as clientInject } from '../../src/client/index.ts'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest'
import {
  createAnalyticsReport,
  testHostTheme, testUsageStore, sectionController, acceptFormWrites, bindSnapshotSelector, createConfigForm, defaultClientSettings, field, modelsOf as listing,
  openBatchMenu, openFilterSortMenu, sectionActions as actions, sectionStateOf as stateOf, translator,
  openModelBudgetTab,
} from '../support/client.ts'
import * as store from '@deepseek-ai/dsh-client-store'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { OpencodeGoSection, type OpencodeGoSectionProps, type OpencodeGoSectionState } from '../../src/client/settings/Section.tsx'
import {
  IMMEDIATE_TEXT_FIELDS,
  NUMERIC_FIELD_LIMITS,
  OpencodeGoSectionController,
  STAGED_TEXT_FIELDS,
  TEXT_FIELDS,
  type ImmediateTextField,
  type OpencodeGoSettings,
  type StagedTextField,
  type TextField,
} from '../../src/client/settings/controller.ts'
import { en, zh, type OpencodeGoKey } from '../../src/client/i18n/index.ts'
import { DEFAULT_BASE_URL, type AnalyticsQuery } from '../../src/shared/contracts.ts'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import * as React from 'react'
import * as jsx from 'react/jsx-runtime'
import { Context } from '@deepseek-ai/cordis'
import * as primitives from '@deepseek-ai/dsh-client-ui-primitives/client'
import { hostSchemeOf } from '../../src/client/theme/host-scheme.ts'
import type { ThemeRuntime as HostThemeRuntime, ThemeSettings } from '@deepseek-ai/dsh-client-ui-theme/client'
import type { LocaleRuntime as HostLocaleRuntime, LocaleSettings } from '@deepseek-ai/dsh-client-locale/client'
import type { ModelDirectoryState } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import { UsagePill, type UsagePillProps } from '../../src/client/usage/UsagePill.tsx'
import { SidebarQuota, SidebarQuotaOverlay, type SidebarQuotaProps } from '../../src/client/usage/SidebarQuota.tsx'

describe("settings page and catalog capacities", () => {

  const t = translator()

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
    if (options.foldedModels !== true) openModelLimits()
    return store
  }

  type SettingsTabId = 'overview' | 'models' | 'appearance' | 'advanced'

  function selectTab(tab: SettingsTabId): void {
    const button = document.getElementById(`opencode-go-tab-${tab}`)
    if (button !== null) fireEvent.click(button)
  }

  function openAdvanced(): void {
    selectTab('advanced')
  }

  function openModelLimits(): void {
    const trigger = document.getElementById('opencode-go-tab-models')
    if (trigger !== null) fireEvent.click(trigger)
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

    it('shows filter-empty message instead of empty-query quotes when a model filter has no matches', () => {
      renderSection(stateOf({
        models: listing([{ id: 'alpha', name: 'Alpha' }]),
        modelVisibility: field('{"alpha":true}'),
      }))
      const offButton = screen.getByRole('button', { name: /Off/ })
      fireEvent.click(offButton)
      expect(document.body.textContent).not.toContain('No models match “”')
      expect(document.body.textContent).toContain('No models match the current filter.')
    })

    it('cancels stale poolRetry timers on sync when accountsLoaded is false', async () => {
      const { SectionAccounts } = await import('../../src/client/settings/account-status.ts')
      vi.useFakeTimers()
      try {
        const host = createConfigForm<OpencodeGoSettings>()
        host.publish({ status: 'ready', value: { ...defaultClientSettings, accounts: [{ id: 'a', name: 'A', apiKeyEnv: 'KEY_A' }] } })
        const readPool = vi.fn(async () => ({
          ok: true as const,
          value: { accounts: [{ ref: 'KEY_A', state: 'unknown' as const }], eligibleRefs: [], configuredCount: 0, ready: false, coolingRefs: [], loads: [] },
        }))
        const accounts = new SectionAccounts(host.form, {
          usage: testUsageStore(vi.fn(), vi.fn()),
          describeCredentials: vi.fn(async () => ({ ok: true as const, value: {} })),
          execute: vi.fn(async () => 'applied' as const),
          readPool,
        }, () => false, vi.fn())
        // Schedule a retry via actions.refreshPool while accountsLoaded is still false
        accounts.actions.refreshPool()
        await Promise.resolve()
        await Promise.resolve()
        expect(readPool).toHaveBeenCalledTimes(1)
        // Change roster identity while accountsLoaded is false
        host.publish({ status: 'ready', value: { ...defaultClientSettings, accounts: [{ id: 'b', name: 'B', apiKeyEnv: 'KEY_B' }] } })
        accounts.sync()
        await vi.advanceTimersByTimeAsync(2000)
        expect(readPool).toHaveBeenCalledTimes(1)
        accounts.dispose()
      } finally {
        vi.useRealTimers()
      }
    })

    it('keeps appearance on its own tab and applies edits immediately', () => {
      const reading = actions()
      renderSection(stateOf(), reading, { foldedModels: true })
      expect(screen.queryByRole('switch', { name: en.showSidebarQuotaLabel })).toBeNull()
      expect(screen.queryByRole('switch', { name: en.usagePillBorderLabel })).toBeNull()
      expect(screen.queryByRole('radiogroup', { name: en.usagePillMonthlyBorderLabel })).toBeNull()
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
      expect(en.showModelMultiplierHint).toMatch(/turn off/i)
      expect(zh.showModelMultiplierHint).toContain('关闭后')
      expect(panel.textContent).toContain(en.usagePillBorderSummary)
      expect(panel.textContent).toContain(en.usagePillMonthlyBorderSummary)
      expect(panel.textContent).toContain(en.showSidebarQuotaSummary)
      expect(panel.textContent).toContain(en.showModelMultiplierSummary)
      expect(panel.querySelector('[name="opencode-go-appearance-theme"]')).toBeNull()
      const toggle = screen.getByRole('switch', { name: en.showSidebarQuotaLabel })
      expect(toggle.getAttribute('aria-checked')).toBe('false')
      fireEvent.click(toggle)
      expect(reading.edit).toHaveBeenCalledWith('showSidebarQuota', 'true')
      const group = screen.getByRole('radiogroup', { name: en.usagePillStyleLabel })
      const normalToggle = within(group).getByRole('button', { name: en.appearanceSandboxNormalToggle })
      const alertToggle = within(group).getByRole('button', { name: en.appearanceSandboxAlertToggle })
      const preview = () => group.querySelector('[data-pill-style="badge"]') as HTMLElement
      expect(normalToggle.getAttribute('aria-pressed')).toBe('true')
      expect(alertToggle.getAttribute('aria-pressed')).toBe('false')
      expect(preview().getAttribute('data-monthly-border')).toBeNull()
      expect(preview().parentElement!.querySelector('path[stroke-dasharray]')).toBeNull()
      fireEvent.click(alertToggle)
      expect(normalToggle.getAttribute('aria-pressed')).toBe('false')
      expect(alertToggle.getAttribute('aria-pressed')).toBe('true')
      expect(within(group).getAllByText(en.appearanceSandboxAccount).length).toBeGreaterThan(0)
      expect(preview().getAttribute('data-monthly-border')).toBe('')
      expect(preview().parentElement!.querySelector('path[stroke-dasharray="62 100"]')).not.toBeNull()
      expect(group.textContent).not.toContain(`${en.usageMonthShort} 62%`)
      fireEvent.click(normalToggle)
      expect(normalToggle.getAttribute('aria-pressed')).toBe('true')
      expect(preview().getAttribute('data-monthly-border')).toBeNull()
      expect(within(group).getAllByRole('radio')).toHaveLength(5)
      expect(within(group).getByRole<HTMLInputElement>('radio', { name: en.usagePillStyle_badge }).checked).toBe(true)
      for (const style of ['concentric', 'fill', 'bars', 'rings'] as const) {
        fireEvent.click(within(group).getByRole('radio', { name: en[`usagePillStyle_${style}`] }))
        expect(reading.edit).toHaveBeenLastCalledWith('usagePillStyle', style)
      }
      const panelGroup = screen.getByRole('radiogroup', { name: en.usagePanelStyleLabel })
      expect(within(panelGroup).getAllByRole('radio')).toHaveLength(3)
      expect(panelGroup.textContent).toContain(en.usagePanelStyleTag_precision)
      expect(panelGroup.textContent).toContain(en.usagePanelStyleTag_tonal)
      expect(panelGroup.textContent).toContain(en.usagePanelStyleTag_segmented)
      expect(within(panelGroup).getByRole<HTMLInputElement>('radio', { name: en.usagePanelStyle_precision }).checked).toBe(true)
      for (const style of ['tonal', 'segmented'] as const) {
        fireEvent.click(within(panelGroup).getByRole('radio', { name: en[`usagePanelStyle_${style}`] }))
        expect(reading.edit).toHaveBeenLastCalledWith('usagePanelStyle', style)
      }
      const borderToggle = screen.getByRole('switch', { name: en.usagePillBorderLabel })
      expect(borderToggle.getAttribute('aria-checked')).toBe('true')
      fireEvent.click(borderToggle)
      expect(reading.edit).toHaveBeenLastCalledWith('usagePillBorder', 'false')
      const monthlyGroup = screen.getByRole('radiogroup', { name: en.usagePillMonthlyBorderLabel })
      expect(within(monthlyGroup).getByRole('radio', { name: en.usagePillMonthlyBorder_alert }).getAttribute('aria-checked')).toBe('true')
      for (const mode of ['off', 'always', 'alert'] as const) {
        fireEvent.click(within(monthlyGroup).getByRole('radio', { name: en[`usagePillMonthlyBorder_${mode}`] }))
        expect(reading.edit).toHaveBeenLastCalledWith('usagePillMonthlyBorder', mode)
      }
      const multiplierToggle = screen.getByRole('switch', { name: en.showModelMultiplierLabel })
      expect(multiplierToggle.getAttribute('aria-checked')).toBe('true')
      fireEvent.click(multiplierToggle)
      expect(reading.edit).toHaveBeenLastCalledWith('showModelMultiplier', 'false')
      expect(reading.save).not.toHaveBeenCalled()
    })

    it('previews monthly border progress without text alerts and respects the border alert setting', () => {
      renderSection(stateOf({ usagePillStyle: field('concentric'), showSidebarQuota: field('true') }), actions(), { foldedModels: true })
      selectTab('appearance')
      const group = screen.getByRole('radiogroup', { name: en.usagePillStyleLabel })
      const alertToggle = within(group).getByRole('button', { name: en.appearanceSandboxAlertToggle })
      fireEvent.click(alertToggle)
      const preview = () => group.querySelector('[data-pill-style="concentric"]') as HTMLElement
      expect(preview().getAttribute('data-monthly-border')).toBe('')
      expect(preview().querySelector('[data-role="rolling"]')?.getAttribute('data-level')).toBe('normal')
      expect(preview().querySelector('[data-role="weekly"]')?.getAttribute('data-level')).toBe('normal')
      expect(preview().parentElement!.querySelectorAll('path[pathLength="100"]')).toHaveLength(2)
      expect(preview().parentElement!.querySelector('path[stroke-dasharray="62 100"]')).not.toBeNull()
      expect(preview().textContent).not.toContain(`${en.usageMonthShort} 62%`)
      expect(within(preview()).getByText(en.appearanceSandboxAccount)).toBeTruthy()
    })

    it('omits the preview border alert when the border alert setting is off', () => {
      renderSection(stateOf({ usagePillStyle: field('concentric'), usagePillMonthlyBorder: field('off') }), actions(), { foldedModels: true })
      selectTab('appearance')
      const group = screen.getByRole('radiogroup', { name: en.usagePillStyleLabel })
      fireEvent.click(within(group).getByRole('button', { name: en.appearanceSandboxAlertToggle }))
      const preview = group.querySelector('[data-pill-style="concentric"]') as HTMLElement
      expect(preview.getAttribute('data-monthly-border')).toBeNull()
      expect(preview.parentElement!.querySelector('path[stroke-dasharray]')).toBeNull()
    })

    it('previews monthly progress even in normal mode when monthly border is set to always', () => {
      renderSection(stateOf({ usagePillStyle: field('rings'), usagePillMonthlyBorder: field('always') }), actions(), { foldedModels: true })
      selectTab('appearance')
      const group = screen.getByRole('radiogroup', { name: en.usagePillStyleLabel })
      const preview = group.querySelector('[data-pill-style="rings"]') as HTMLElement
      expect(preview.getAttribute('data-monthly-border')).toBe('')
      expect(preview.parentElement!.querySelector('path[stroke-dasharray="38 100"]')).not.toBeNull()
    })

    function stubQuotaDialog(): HTMLDialogElement {
      const dialog = document.querySelector('dialog')!
      dialog.showModal = () => dialog.setAttribute('open', '')
      dialog.close = () => {
        dialog.removeAttribute('open')
        dialog.dispatchEvent(new Event('close'))
      }
      return dialog
    }

    function openStatefulQuotaEditor() {
      const store = renderSection(stateOf({ showSidebarQuota: field('true') }), {
        edit: (name, text) => {
          const prev = store.getSnapshot()
          store.set({ ...prev, [name]: field(text, { overridden: true }) })
        },
      }, { foldedModels: true })
      selectTab('appearance')
      return { store, dialog: stubQuotaDialog() }
    }

    function createQuotaControllerHost() {
      const host = createConfigForm<OpencodeGoSettings>()
      const applySet = (fieldName: string, value: unknown, accepted: boolean) => {
        if (accepted) {
          const snap = host.form.getSnapshot()
          host.publish({
            revision: (snap.revision ?? 0) + 1,
            value: { ...snap.value, [fieldName]: value },
            user: { ...snap.user, [fieldName]: value },
          })
        }
        return accepted
      }
      host.mutate.mockImplementation(async ops => {
        const snap = host.form.getSnapshot()
        const nextValue = { ...snap.value } as Record<string, unknown>
        const nextUser = { ...snap.user } as Record<string, unknown>
        for (const op of ops) {
          if (op.op === 'set' && op.path.length === 1) {
            nextValue[op.path[0]!] = op.value
            nextUser[op.path[0]!] = op.value
          }
        }
        host.publish({
          revision: (snap.revision ?? 0) + 1,
          value: nextValue as OpencodeGoSettings,
          user: nextUser as OpencodeGoSettings,
        })
        return true
      })
      host.publish({
        status: 'ready', writable: true, revision: 1,
        base: { showSidebarQuota: true, sidebarQuotaStyle: 'segmented', sidebarQuotaModules: [] },
        user: { showSidebarQuota: true },
        value: { showSidebarQuota: true, sidebarQuotaStyle: 'segmented', sidebarQuotaModules: [] },
      })
      const controller = sectionController(host.form)
      const injected = controller.inject()
      render(<OpencodeGoSection {...injected} useOpencodeGo={bindSnapshotSelector(injected.hooks.opencodeGo)} t={t} />)
      selectTab('appearance')
      return { host, controller, dialog: stubQuotaDialog(), applySet }
    }

    it('edits the actual card through the appearance module library and replacement menu', () => {
      const callbacks = actions()
      renderSection(stateOf({ showSidebarQuota: field('true') }), callbacks, { foldedModels: true })
      selectTab('appearance')
      const dialog = stubQuotaDialog()
      fireEvent.click(screen.getByRole('button', { name: en.editor_customize }))
      const editor = within(dialog)
      expect(editor.getByRole('button', { name: en.editor_standard }).getAttribute('aria-pressed')).toBe('true')
      fireEvent.click(editor.getByRole('button', { name: en.editor_quotaOnly }))
      expect(callbacks.edit).toHaveBeenLastCalledWith('sidebarQuotaModules', '["quota","tabs","content"]')
      fireEvent.click(editor.getAllByRole('button', { name: en.editor_float })[0]!)
      expect(editor.getByRole('button', { name: en.sidebarQuotaStyle_gauge })).toBeTruthy()
      fireEvent.change(editor.getByRole('combobox'), { target: { value: 'console' } })
      expect(callbacks.edit).toHaveBeenLastCalledWith('sidebarQuotaModules',
        '["logo","account","refresh","console","quota","trend","tabs","content","pool","forecast","dashboard"]')
      fireEvent.click(editor.getByRole('button', { name: en.editor_preview }))
      expect(editor.queryByText(en.editor_library)).toBeNull()
      expect(editor.getByRole('group', { name: en.editor_widthLabel })).toBeTruthy()
    })

    it('supports clicking the outer preview, undo/redo shortcuts, responsive preview widths, and light dismiss', () => {
      const { dialog } = openStatefulQuotaEditor()
      const previewCard = document.querySelector('[data-quota-style]')!
      fireEvent.click(previewCard.parentElement!.parentElement!)
      expect(dialog.hasAttribute('open')).toBe(true)

      const editor = within(dialog)
      fireEvent.click(editor.getByRole('button', { name: en.editor_quotaOnly }))
      expect(editor.getByRole('button', { name: en.editor_quotaOnly }).getAttribute('aria-pressed')).toBe('true')
      expect(editor.getByRole('button', { name: en.editor_standard }).getAttribute('aria-pressed')).toBe('false')

      // Undo & Redo via keyboard shortcuts
      fireEvent.keyDown(editor.getByRole('button', { name: en.editor_quotaOnly }), { key: 'z', ctrlKey: true })
      expect(editor.getByRole('button', { name: en.editor_standard }).getAttribute('aria-pressed')).toBe('true')
      fireEvent.keyDown(editor.getByRole('button', { name: en.editor_standard }), { key: 'z', ctrlKey: true, shiftKey: true })
      expect(editor.getByRole('button', { name: en.editor_quotaOnly }).getAttribute('aria-pressed')).toBe('true')

      // Reset to default and verify style selector stays visible on Trend page
      fireEvent.click(editor.getByRole('button', { name: en.editor_reset }))
      fireEvent.click(editor.getByRole('tab', { name: en.sidebarQuotaTabTrend }))
      expect(editor.getByRole('button', { name: en.sidebarQuotaStyle_compact })).toBeTruthy()
      expect(editor.getAllByText(en.editor_quotaOnlyTag)).toHaveLength(2)

      // Light-dismiss fallback closes dialog when pressing and releasing outside dialog bounds
      vi.spyOn(dialog, 'getBoundingClientRect').mockReturnValue({
        left: 100, right: 900, top: 100, bottom: 700, width: 800, height: 600, x: 100, y: 100, toJSON: () => ({}),
      })
      fireEvent.pointerDown(dialog, { clientX: 200, clientY: 200 })
      fireEvent.pointerUp(dialog, { clientX: 20, clientY: 20 })
      expect(dialog.hasAttribute('open')).toBe(true)
      fireEvent.pointerDown(dialog, { clientX: 20, clientY: 20 })
      fireEvent.pointerUp(dialog, { clientX: 20, clientY: 20 })
      expect(dialog.hasAttribute('open')).toBe(false)
    })

    it('leaves Alt+arrows to the host while plain arrows still navigate quota tabs', () => {
      const { dialog, store } = openStatefulQuotaEditor()
      fireEvent.click(screen.getByRole('button', { name: en.editor_customize }))
      const editor = within(dialog)
      const tool = dialog.querySelector('[data-drag-item="refresh"]')!
      const content = dialog.querySelector('[data-drag-item="content"]')!
      const quota = editor.getByRole('tab', { name: en.sidebarQuotaTabQuota })
      const before = store.getSnapshot().sidebarQuotaModules.text
      for (const target of [content, tool, quota]) {
        fireEvent.click(target)
        for (const key of ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']) {
          expect(fireEvent.keyDown(target, { key, altKey: true })).toBe(true)
          expect(store.getSnapshot().sidebarQuotaModules.text).toBe(before)
        }
      }
      expect(quota.getAttribute('aria-selected')).toBe('true')
      fireEvent.keyDown(quota, { key: 'ArrowRight' })
      expect(editor.getByRole('tab', { name: en.sidebarQuotaTabTrend }).getAttribute('aria-selected')).toBe('true')
    })

    it('reorders modules via pointer drag without re-registering window listeners and cancels on Escape', () => {
      const { dialog } = openStatefulQuotaEditor()
      fireEvent.click(screen.getByRole('button', { name: en.editor_customize }))

      const container = dialog.querySelector<HTMLElement>('[data-drag-container="blocks"]')!
      const blocks = () => Array.from(container.querySelectorAll<HTMLElement>('[data-drag-item][data-drag-group="blocks"]'))
      const mockRects = () => {
        vi.spyOn(container, 'getBoundingClientRect').mockReturnValue({
          left: 0, right: 320, top: 0, bottom: 500, width: 320, height: 500, x: 0, y: 0, toJSON: () => ({}),
        })
        blocks().forEach((el, i) => {
          vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
            left: 0, right: 320, top: i * 100, bottom: (i + 1) * 100 - 10, width: 320, height: 90, x: 0, y: i * 100, toJSON: () => ({}),
          })
        })
      }
      mockRects()

      const addSpy = vi.spyOn(window, 'addEventListener')
      const removeSpy = vi.spyOn(window, 'removeEventListener')
      // Drag first block (tabs) below the last block (dashboard) across 20 pointer moves.
      fireEvent.pointerDown(blocks()[0]!, { button: 0, pointerId: 1, clientX: 50, clientY: 40 })
      for (let step = 1; step <= 20; step++) {
        fireEvent.pointerMove(window, { pointerId: 1, clientX: 50, clientY: 40 + step * 22 })
      }
      expect(addSpy).not.toHaveBeenCalled()
      expect(removeSpy).not.toHaveBeenCalled()
      fireEvent.pointerUp(window, { pointerId: 1, clientX: 50, clientY: 480 })
      expect(blocks().map(el => el.dataset.dragItem)).toEqual(['content', 'pool', 'forecast', 'dashboard', 'tabs'])

      // Start dragging content and press Escape -> cancels reorder without closing dialog
      mockRects()
      fireEvent.pointerDown(blocks()[0]!, { button: 0, pointerId: 2, clientX: 50, clientY: 40 })
      fireEvent.pointerMove(window, { pointerId: 2, clientX: 50, clientY: 280 })
      fireEvent.keyDown(window, { key: 'Escape' })
      fireEvent.pointerUp(window, { pointerId: 2, clientX: 50, clientY: 280 })
      expect(dialog.hasAttribute('open')).toBe(true)
      expect(blocks().map(el => el.dataset.dragItem)).toEqual(['content', 'pool', 'forecast', 'dashboard', 'tabs'])
    })

    it.each([0.2, 0.8])('reorders a tall module to the bottom regardless of grab offset (%f height) with transformed rects', grabRatio => {
      const { dialog } = openStatefulQuotaEditor()
      fireEvent.click(screen.getByRole('button', { name: en.editor_customize }))

      const container = dialog.querySelector<HTMLElement>('[data-drag-container="blocks"]')!
      const blocks = () => Array.from(container.querySelectorAll<HTMLElement>('[data-drag-item][data-drag-group="blocks"]'))
      // Realistic block heights: tabs(32), content(180), pool(64), forecast(48), dashboard(30)
      const heights = [32, 180, 64, 48, 30]
      let cursor = 0
      const baseRects = heights.map(height => {
        const top = cursor
        cursor += height + 16
        return { left: 0, right: 320, top, bottom: top + height, width: 320, height }
      })
      vi.spyOn(container, 'getBoundingClientRect').mockReturnValue({
        left: 0, right: 320, top: 0, bottom: cursor, width: 320, height: cursor, x: 0, y: 0, toJSON: () => ({}),
      })
      blocks().forEach((el, index) => {
        const base = baseRects[index]!
        vi.spyOn(el, 'getBoundingClientRect').mockImplementation(() => {
          const match = el.style.transform.match(/translate3d\(([-\d.]+)px,\s*([-\d.]+)px/)
          const dx = match ? Number(match[1]) : 0
          const dy = match ? Number(match[2]) : 0
          return {
            left: base.left + dx, right: base.right + dx, top: base.top + dy, bottom: base.bottom + dy,
            width: base.width, height: base.height, x: base.left + dx, y: base.top + dy, toJSON: () => ({}),
          }
        })
      })

      const grabY = baseRects[1]!.top + baseRects[1]!.height * grabRatio
      const dropY = baseRects[4]!.bottom + 12
      fireEvent.pointerDown(blocks()[1]!, { button: 0, pointerId: 1, clientX: 80, clientY: grabY })
      fireEvent.pointerMove(window, { pointerId: 1, clientX: 80, clientY: grabY + 20 })
      fireEvent.pointerMove(window, { pointerId: 1, clientX: 80, clientY: dropY })
      fireEvent.pointerUp(window, { pointerId: 1, clientX: 80, clientY: dropY })
      expect(blocks().map(el => el.dataset.dragItem)).toEqual(['tabs', 'pool', 'forecast', 'dashboard', 'content'])
    })

    it('compensates for narrow-viewport ancestor scrolling during drag and recalculates slots on scroll', () => {
      const { dialog } = openStatefulQuotaEditor()
      fireEvent.click(screen.getByRole('button', { name: en.editor_customize }))

      const container = dialog.querySelector<HTMLElement>('[data-drag-container="blocks"]')!
      const blocks = () => Array.from(container.querySelectorAll<HTMLElement>('[data-drag-item][data-drag-group="blocks"]'))
      const card = dialog.querySelector<HTMLElement>('[data-quota-style]')!
      const canvas = card.parentElement!.parentElement!
      const workspace = canvas.parentElement!

      // Simulate narrow viewport where .workspace scrolls 170px while .canvas stays scrollTop=0.
      let workspaceScrollTop = 0
      vi.spyOn(canvas, 'getBoundingClientRect').mockImplementation(() => ({
        left: 0, right: 474, top: 100 - workspaceScrollTop, bottom: 700 - workspaceScrollTop,
        width: 474, height: 600, x: 0, y: 100 - workspaceScrollTop, toJSON: () => ({}),
      }))
      const heights = [32, 180, 64, 48, 30]
      let cursor = 140
      const baseRects = heights.map(height => {
        const top = cursor
        cursor += height + 16
        return { left: 20, right: 340, top, bottom: top + height, width: 320, height }
      })
      vi.spyOn(container, 'getBoundingClientRect').mockReturnValue({
        left: 20, right: 340, top: 140, bottom: cursor, width: 320, height: cursor - 140, x: 20, y: 140, toJSON: () => ({}),
      })
      blocks().forEach((el, index) => {
        const base = baseRects[index]!
        vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
          ...base, x: base.left, y: base.top, toJSON: () => ({}),
        })
      })

      const marker = canvas.lastElementChild as HTMLElement
      fireEvent.pointerDown(blocks()[1]!, { button: 0, pointerId: 7, clientX: 80, clientY: 200 })
      fireEvent.pointerMove(window, { pointerId: 7, clientX: 80, clientY: 334 })
      expect(blocks()[1]!.style.transform).toMatch(/^translate3d\(0px,\s*134px,\s*0(?:px)?\)\s*scale\(1\.015\)$/)
      expect(marker.style.display).toBe('none')

      // Scroll ancestor .workspace by 170px without moving the pointer -> transform, marker & target slot update immediately.
      workspaceScrollTop = 170
      fireEvent.scroll(workspace)
      expect(blocks()[1]!.style.transform).toMatch(/^translate3d\(0px,\s*304px,\s*0(?:px)?\)\s*scale\(1\.015\)$/)
      expect(marker.style.display).toBe('block')
      expect(marker.style.top).toBe('420px')

      fireEvent.pointerUp(window, { pointerId: 7, clientX: 80, clientY: 334 })
      expect(blocks().map(el => el.dataset.dragItem)).toEqual(['tabs', 'pool', 'forecast', 'content', 'dashboard'])
    })

    it('preserves effective pending layout across reopen during in-flight saves so selecting Default is not skipped', async () => {
      const { host, controller, dialog, applySet } = createQuotaControllerHost()
      const gate1 = Promise.withResolvers<boolean>()
      const gate2 = Promise.withResolvers<boolean>()
      host.set
        .mockImplementationOnce(async (fieldName, value) => applySet(fieldName, value, await gate1.promise))
        .mockImplementationOnce(async (fieldName, value) => applySet(fieldName, value, await gate2.promise))
      try {
        fireEvent.click(screen.getByRole('button', { name: en.editor_customize }))
        let editor = within(dialog)
        let presetsBar = within(editor.getByRole('group', { name: en.editor_presetsLabel }))
        fireEvent.click(presetsBar.getByRole('button', { name: en.editor_quotaOnly }))
        fireEvent.click(presetsBar.getByRole('button', { name: en.editor_trendOnly }))
        fireEvent.click(editor.getByRole('button', { name: en.editor_close }))
        expect(dialog.hasAttribute('open')).toBe(false)

        // Reopen while write #1 is still in flight -> editor reflects pending Trend only and allows switching back to Default.
        fireEvent.click(screen.getByRole('button', { name: en.editor_customize }))
        editor = within(dialog)
        presetsBar = within(editor.getByRole('group', { name: en.editor_presetsLabel }))
        expect(presetsBar.getByRole('button', { name: en.editor_trendOnly }).getAttribute('aria-pressed')).toBe('true')
        fireEvent.click(presetsBar.getByRole('button', { name: en.editor_standard }))
        expect(presetsBar.getByRole('button', { name: en.editor_standard }).getAttribute('aria-pressed')).toBe('true')

        await act(async () => { gate1.resolve(true); await Promise.resolve() })
        await act(async () => { gate2.resolve(true); await Promise.resolve() })
        expect(host.form.getSnapshot().value?.sidebarQuotaModules).toEqual([])
      } finally {
        controller.dispose()
      }
    })

    it('advances rollback checkpoints across partial async save success and scopes failure state to quota editor writes', async () => {
      const { host, controller, dialog, applySet } = createQuotaControllerHost()
      try {
        // 1. Default -> Quota only (succeeds) while Trend only (queued) fails -> settles on Quota only with Undo back to Default.
        const gate1 = Promise.withResolvers<boolean>()
        const gate2 = Promise.withResolvers<boolean>()
        host.set
          .mockImplementationOnce(async (fieldName, value) => applySet(fieldName, value, await gate1.promise))
          .mockImplementationOnce(async (fieldName, value) => applySet(fieldName, value, await gate2.promise))
        fireEvent.click(screen.getByRole('button', { name: en.editor_customize }))
        const editor = within(dialog)
        const presetsBar = within(editor.getByRole('group', { name: en.editor_presetsLabel }))
        const undoBtn = () => editor.getByRole<HTMLButtonElement>('button', { name: new RegExp(en.editor_undo) })
        const redoBtn = () => editor.getByRole<HTMLButtonElement>('button', { name: en.editor_redo })

        fireEvent.click(presetsBar.getByRole('button', { name: en.editor_quotaOnly }))
        fireEvent.click(presetsBar.getByRole('button', { name: en.editor_trendOnly }))
        await act(async () => { gate1.resolve(true); await Promise.resolve() })
        await act(async () => { gate2.resolve(false); await Promise.resolve() })
        expect(presetsBar.getByRole('button', { name: en.editor_quotaOnly }).getAttribute('aria-pressed')).toBe('true')
        expect(editor.getByRole('alert').textContent).toBe(en.immediateWriteFailed)
        expect(undoBtn().disabled).toBe(false)

        // 2. Style-only edit after a module failure clears quota-editor alert and preserves Undo.
        host.set.mockImplementationOnce(async (fieldName, value) => applySet(fieldName, value, true))
        await act(async () => {
          fireEvent.click(editor.getByRole('button', { name: en.sidebarQuotaStyle_gauge }))
          await Promise.resolve()
        })
        expect(editor.queryByRole('alert')).toBeNull()
        expect(editor.getByRole('button', { name: en.sidebarQuotaStyle_gauge }).getAttribute('aria-pressed')).toBe('true')
        expect(undoBtn().disabled).toBe(false)

        // 3. Undo succeeds while a queued edit fails -> preserves both Undo (to Default) and Redo (to gauge).
        const undoGate = Promise.withResolvers<boolean>()
        const failGate = Promise.withResolvers<boolean>()
        host.set
          .mockImplementationOnce(async (fieldName, value) => applySet(fieldName, value, await undoGate.promise))
          .mockImplementationOnce(async (fieldName, value) => applySet(fieldName, value, await failGate.promise))
        fireEvent.click(undoBtn())
        fireEvent.click(presetsBar.getByRole('button', { name: en.editor_pool }))
        await act(async () => { undoGate.resolve(true); await Promise.resolve() })
        await act(async () => { failGate.resolve(false); await Promise.resolve() })
        expect(presetsBar.getByRole('button', { name: en.editor_quotaOnly }).getAttribute('aria-pressed')).toBe('true')
        expect(editor.getByRole('button', { name: en.sidebarQuotaStyle_segmented }).getAttribute('aria-pressed')).toBe('true')
        expect(undoBtn().disabled).toBe(false)
        expect(redoBtn().disabled).toBe(false)

        host.set.mockImplementationOnce(async (fieldName, value) => applySet(fieldName, value, true))
        await act(async () => { fireEvent.click(undoBtn()); await Promise.resolve() })
        expect(presetsBar.getByRole('button', { name: en.editor_standard }).getAttribute('aria-pressed')).toBe('true')

        // 4. An unrelated Appearance failure (showSidebarQuota) must not leak into QuotaEditor or wipe Undo.
        fireEvent.click(editor.getByRole('button', { name: en.editor_close }))
        host.set.mockResolvedValueOnce(false)
        await act(async () => {
          fireEvent.click(screen.getByRole('switch', { name: en.showSidebarQuotaLabel }))
          await Promise.resolve()
        })
        expect(host.form.getSnapshot().value?.showSidebarQuota).toBe(true)

        fireEvent.click(screen.getByRole('button', { name: en.editor_customize }))
        const reopened = within(dialog)
        expect(reopened.queryByRole('alert')).toBeNull()
        host.set.mockImplementationOnce(async (fieldName, value) => applySet(fieldName, value, true))
        await act(async () => {
          fireEvent.click(within(reopened.getByRole('group', { name: en.editor_presetsLabel })).getByRole('button', { name: en.editor_pool }))
          await Promise.resolve()
        })
        expect(reopened.queryByRole('alert')).toBeNull()
        expect(reopened.getByRole<HTMLButtonElement>('button', { name: new RegExp(en.editor_undo) }).disabled).toBe(false)
      } finally {
        controller.dispose()
      }
    })

    it('reports a rejected layout even when the already queued style succeeds', async () => {
      const { host, controller, dialog, applySet } = createQuotaControllerHost()
      const layout = Promise.withResolvers<boolean>()
      host.set
        .mockImplementationOnce(async () => layout.promise)
        .mockImplementationOnce(async (field, value) => applySet(field, value, true))
      try {
        fireEvent.click(screen.getByRole('button', { name: en.editor_customize }))
        const editor = within(dialog)
        const presets = within(editor.getByRole('group', { name: en.editor_presetsLabel }))
        fireEvent.click(presets.getByRole('button', { name: en.editor_quotaOnly }))
        fireEvent.click(editor.getByRole('button', { name: en.sidebarQuotaStyle_gauge }))
        await act(async () => { layout.resolve(false) })
        expect(host.form.getSnapshot().value).toMatchObject({ sidebarQuotaModules: [], sidebarQuotaStyle: 'gauge' })
        expect(editor.getByRole('alert').textContent).toBe(en.immediateWriteFailed)
        host.set.mockImplementationOnce(async (field, value) => applySet(field, value, true))
        await act(async () => { fireEvent.click(editor.getByRole('button', { name: new RegExp(en.editor_undo) })) })
        expect(host.form.getSnapshot().value).toMatchObject({ sidebarQuotaModules: [], sidebarQuotaStyle: 'segmented' })
        expect(editor.queryByRole('alert')).toBeNull()
      } finally { controller.dispose() }
    })

    it.each(['repeat', 'undo'])('checkpoints the exact coalesced edit for duplicate layouts (%s)', async mode => {
      const { host, controller, dialog, applySet } = createQuotaControllerHost()
      const first = Promise.withResolvers<boolean>()
      const second = Promise.withResolvers<boolean>()
      host.set
        .mockImplementationOnce(async (field, value) => applySet(field, value, await first.promise))
        .mockImplementationOnce(async (field, value) => applySet(field, value, await second.promise))
        .mockResolvedValueOnce(false)
        .mockImplementationOnce(async (field, value) => applySet(field, value, true))
      try {
        fireEvent.click(screen.getByRole('button', { name: en.editor_customize }))
        const editor = within(dialog)
        const presets = within(editor.getByRole('group', { name: en.editor_presetsLabel }))
        const preset = (name: string) => fireEvent.click(presets.getByRole('button', { name }))
        const undo = () => editor.getByRole('button', { name: new RegExp(en.editor_undo) })
        preset(en.editor_quotaOnly)
        preset(en.editor_trendOnly)
        preset(en.editor_pool)
        // Both histories end at Trend. Only the Undo path should offer Redo to Pool.
        if (mode === 'undo') fireEvent.click(undo())
        else preset(en.editor_trendOnly)
        await act(async () => { first.resolve(true) })
        preset(en.editor_standard)
        await act(async () => { second.resolve(true) })
        expect(presets.getByRole('button', { name: en.editor_trendOnly }).getAttribute('aria-pressed')).toBe('true')
        expect(editor.getByRole('alert').textContent).toBe(en.immediateWriteFailed)
        await act(async () => {
          fireEvent.click(mode === 'undo' ? editor.getByRole('button', { name: en.editor_redo }) : undo())
        })
        expect(presets.getByRole('button', { name: en.editor_pool }).getAttribute('aria-pressed')).toBe('true')
      } finally { controller.dispose() }
    })

    it('flushes queued edits after the modal closes immediately, queues behind picker writes, and rolls back history on save failure', async () => {
      const { host, controller, dialog, applySet } = createQuotaControllerHost()
      const gate1 = Promise.withResolvers<boolean>()
      const gate2 = Promise.withResolvers<boolean>()
      host.set
        .mockImplementationOnce(async (fieldName, value) => applySet(fieldName, value, await gate1.promise))
        .mockImplementationOnce(async (fieldName, value) => applySet(fieldName, value, await gate2.promise))
      try {
        // P1 repro: click Quota only -> click Trend only -> immediately close modal while write 1 is in flight.
        fireEvent.click(screen.getByRole('button', { name: en.editor_customize }))
        let editor = within(dialog)
        let presetsBar = within(editor.getByRole('group', { name: en.editor_presetsLabel }))
        fireEvent.click(presetsBar.getByRole('button', { name: en.editor_quotaOnly }))
        fireEvent.click(presetsBar.getByRole('button', { name: en.editor_trendOnly }))
        fireEvent.click(editor.getByRole('button', { name: en.editor_close }))
        expect(dialog.hasAttribute('open')).toBe(false)

        await act(async () => { gate1.resolve(true); await Promise.resolve() })
        await act(async () => { gate2.resolve(true); await Promise.resolve() })
        expect(host.form.getSnapshot().value?.sidebarQuotaModules).toEqual(['account', 'refresh', 'trend', 'tabs', 'content'])

        // Codex PR #238 repro: layout edit issued while a picker write (setSidebarEntry) is in flight must queue and flush.
        const pickerGate = Promise.withResolvers<boolean>()
        host.set
          .mockImplementationOnce(async (fieldName, value) => applySet(fieldName, value, await pickerGate.promise))
          .mockImplementationOnce(async (fieldName, value) => applySet(fieldName, value, true))
        const pickerPromise = controller.setSidebarEntry(true)
        fireEvent.click(screen.getByRole('button', { name: en.editor_customize }))
        editor = within(dialog)
        presetsBar = within(editor.getByRole('group', { name: en.editor_presetsLabel }))
        fireEvent.click(presetsBar.getByRole('button', { name: en.editor_pool }))
        expect(presetsBar.getByRole('button', { name: en.editor_pool }).getAttribute('aria-pressed')).toBe('true')
        expect(host.set).toHaveBeenCalledTimes(3) // 2 prior + 1 picker; layout write waits in queue
        await act(async () => { pickerGate.resolve(true); await pickerPromise; await Promise.resolve() })
        expect(host.form.getSnapshot().value?.sidebarEntry).toBe(true)
        expect(host.form.getSnapshot().value?.sidebarQuotaModules).toEqual(['account', 'refresh', 'console', 'quota', 'tabs', 'content', 'pool'])

        // P2 repro: reopen fresh editor, failed first edit rolls back history and keeps Undo disabled;
        // successful edit followed by failed edit keeps Undo working cleanly.
        fireEvent.click(editor.getByRole('button', { name: en.editor_close }))
        fireEvent.click(screen.getByRole('button', { name: en.editor_customize }))
        editor = within(dialog)
        presetsBar = within(editor.getByRole('group', { name: en.editor_presetsLabel }))
        const undoBtn = () => editor.getByRole<HTMLButtonElement>('button', { name: new RegExp(en.editor_undo) })
        expect(undoBtn().disabled).toBe(true)

        host.set.mockResolvedValueOnce(false)
        await act(async () => {
          fireEvent.click(presetsBar.getByRole('button', { name: en.editor_quotaOnly }))
          await Promise.resolve()
        })
        expect(presetsBar.getByRole('button', { name: en.editor_pool }).getAttribute('aria-pressed')).toBe('true')
        expect(undoBtn().disabled).toBe(true)

        host.set.mockImplementationOnce(async (fieldName, value) => applySet(fieldName, value, true))
        await act(async () => {
          fireEvent.click(presetsBar.getByRole('button', { name: en.editor_quotaOnly }))
          await Promise.resolve()
        })
        expect(undoBtn().disabled).toBe(false)

        host.set.mockResolvedValueOnce(false)
        await act(async () => {
          fireEvent.click(presetsBar.getByRole('button', { name: en.editor_trendOnly }))
          await Promise.resolve()
        })
        expect(presetsBar.getByRole('button', { name: en.editor_quotaOnly }).getAttribute('aria-pressed')).toBe('true')
        expect(undoBtn().disabled).toBe(false)

        host.set.mockImplementationOnce(async (fieldName, value) => applySet(fieldName, value, true))
        await act(async () => {
          fireEvent.click(undoBtn())
          await Promise.resolve()
        })
        expect(presetsBar.getByRole('button', { name: en.editor_pool }).getAttribute('aria-pressed')).toBe('true')
        expect(undoBtn().disabled).toBe(true)
      } finally {
        controller.dispose()
      }
    })

    it('keeps the quota editor interactive during async saves, coalesces rapid edits, and batches multi-field resets atomically', async () => {
      const { host, controller, dialog, applySet } = createQuotaControllerHost()
      const gate1 = Promise.withResolvers<boolean>()
      const gate2 = Promise.withResolvers<boolean>()
      host.set
        .mockImplementationOnce(async (fieldName, value) => applySet(fieldName, value, await gate1.promise))
        .mockImplementationOnce(async (fieldName, value) => applySet(fieldName, value, await gate2.promise))
      try {
        fireEvent.click(screen.getByRole('button', { name: en.editor_customize }))
        const editor = within(dialog)
        const presetsBar = within(editor.getByRole('group', { name: en.editor_presetsLabel }))

        // Click 1 starts an async write -> editor stays enabled (no disabled flash) and immediately shows quotaOnly active
        fireEvent.click(presetsBar.getByRole('button', { name: en.editor_quotaOnly }))
        expect(presetsBar.getByRole<HTMLButtonElement>('button', { name: en.editor_quotaOnly }).disabled).toBe(false)
        expect(presetsBar.getByRole('button', { name: en.editor_quotaOnly }).getAttribute('aria-pressed')).toBe('true')
        expect(host.set).toHaveBeenCalledTimes(1)

        // Rapid clicks while first write is in flight coalesce instead of firing concurrent writes
        fireEvent.click(presetsBar.getByRole('button', { name: en.editor_trendOnly }))
        fireEvent.click(presetsBar.getByRole('button', { name: en.editor_pool }))
        expect(presetsBar.getByRole('button', { name: en.editor_pool }).getAttribute('aria-pressed')).toBe('true')
        expect(host.set).toHaveBeenCalledTimes(1)

        // Resolving write 1 flushes the coalesced latest state (pool) without snapping back to quotaOnly
        await act(async () => { gate1.resolve(true); await Promise.resolve() })
        expect(presetsBar.getByRole('button', { name: en.editor_pool }).getAttribute('aria-pressed')).toBe('true')
        expect(host.set).toHaveBeenCalledTimes(2)
        expect(host.set).toHaveBeenLastCalledWith('sidebarQuotaModules', ['account', 'refresh', 'console', 'quota', 'tabs', 'content', 'pool'])

        await act(async () => { gate2.resolve(true); await Promise.resolve() })
        expect(presetsBar.getByRole('button', { name: en.editor_pool }).getAttribute('aria-pressed')).toBe('true')

        // Change style so both modules and style differ from defaults, then Reset -> single atomic mutate
        host.set.mockImplementationOnce(async (fieldName, value) => applySet(fieldName, value, true))
        await act(async () => {
          fireEvent.click(editor.getByRole('button', { name: en.sidebarQuotaStyle_gauge }))
          await Promise.resolve()
        })
        expect(editor.getByRole('button', { name: en.sidebarQuotaStyle_gauge }).getAttribute('aria-pressed')).toBe('true')
        await act(async () => {
          fireEvent.click(editor.getByRole('button', { name: en.editor_reset }))
          await Promise.resolve()
        })
        expect(host.mutate).toHaveBeenCalledTimes(1)
        expect(host.mutate).toHaveBeenCalledWith([
          { op: 'set', path: ['sidebarQuotaModules'], value: [] },
          { op: 'set', path: ['sidebarQuotaStyle'], value: 'segmented' },
        ], 4)
      } finally {
        controller.dispose()
      }
    })

    it.each(['precision', 'tonal', 'segmented'] as const)('previews all quota windows in the %s layout', style => {
      renderSection(stateOf({ usagePanelStyle: field(style) }), actions(), { foldedModels: true })
      selectTab('appearance')
      const panel = screen.getByRole('radiogroup', { name: en.usagePanelStyleLabel })
      const rows = Array.from(panel.querySelectorAll<HTMLElement>('[data-window]'))
      expect(rows.map(row => row.dataset.window)).toEqual(['rolling', 'weekly', 'monthly'])
      if (style === 'segmented') {
        for (const row of rows) expect(row.querySelectorAll(`.${quotaCss.segCell}`)).toHaveLength(20)
      }
    })

    it.each(['segmented', 'gauge', 'compact'] as const)('shows only the saved %s card outside the editor', style => {
      renderSection(stateOf({ showSidebarQuota: field('true'), sidebarQuotaStyle: field(style),
        sidebarQuotaModules: field('["quota","tabs","content"]') }), actions(), { foldedModels: true })
      selectTab('appearance')
      const cards = document.querySelectorAll('[data-quota-style]')
      expect(cards).toHaveLength(1)
      expect(cards[0].getAttribute('data-quota-style')).toBe(style)
      expect(cards[0].closest('[inert][aria-hidden="true"]')).toBeTruthy()
      expect(cards[0].querySelectorAll('progress')).toHaveLength(3)
      expect(cards[0].querySelector('button')).toBeNull()
      expect(screen.queryByRole('radio', { name: en[`sidebarQuotaStyle_${style}`] })).toBeNull()
      expect(screen.getByRole('button', { name: en.editor_customize }).getAttribute('aria-haspopup')).toBe('dialog')
    })

    it('disables appearance changes for read-only settings and resets saved appearance overrides', () => {
      const reading = actions()
      const state = stateOf({
        showSidebarQuota: field('true', { overridden: true }),
        usagePillStyle: field('concentric', { overridden: true }),
        usagePillBorder: field('false', { overridden: true }),
        usagePillMonthlyBorder: field('always', { overridden: true }),
      })
      const store = renderSection(state, reading)
      selectTab('appearance')
      const styleGroup = screen.getByRole('radiogroup', { name: en.usagePillStyleLabel })
      expect(Array.from(styleGroup.querySelectorAll('[data-pill-border]')).every(node => node.getAttribute('data-pill-border') === 'false')).toBe(true)
      fireEvent.click(screen.getByRole('button', { name: en.usageAppearanceReset }))
      expect(reading.resetField.mock.calls).toEqual([['showSidebarQuota'], ['usagePillStyle'], ['usagePillBorder'], ['usagePillMonthlyBorder']])
      act(() => { store.set({ ...state, writable: false }) })
      expect(screen.getByRole<HTMLButtonElement>('switch', { name: en.showSidebarQuotaLabel }).disabled).toBe(true)
      expect(screen.getByRole<HTMLButtonElement>('switch', { name: en.usagePillBorderLabel }).disabled).toBe(true)
      for (const radio of within(screen.getByRole('radiogroup', { name: en.usagePillMonthlyBorderLabel })).getAllByRole<HTMLButtonElement>('radio')) {
        expect(radio.disabled).toBe(true)
      }
      for (const radio of within(styleGroup).getAllByRole<HTMLInputElement>('radio')) {
        expect(radio.disabled).toBe(true)
      }
    })

    it.each((['en', 'zh'] as const).flatMap(locale => [384_000, 65_536, 32_768, undefined].map(maxTokens => ({ locale, maxTokens }))))(
      'shows catalog capacities beside the editable model budget in $locale for $maxTokens tokens', ({ locale, maxTokens }) => {
        const translate = translator(locale)
        renderSection(stateOf({ models: listing([{ id: 'capacity', name: 'Capacity', contextWindow: 1_000_000, maxTokens }]) }), {}, { locale })
        const details = within(screen.getByRole('region', { name: translate('modelDetails') }))
        const capabilities = within(details.getByRole('region', { name: translate('modelCapabilitiesSection') }))
        expect(capabilities.getByText(translate('limitsOutput'))).toBeTruthy()
        expect(capabilities.getByText(maxTokens?.toLocaleString(locale) ?? translate('capacityMissing'))).toBeTruthy()
        expect(capabilities.getByText((1_000_000).toLocaleString(locale))).toBeTruthy()
        openModelBudgetTab(translate('modelTabBudgetLabel'))
        expect(details.getByRole('textbox', { name: translate('modelBudgetContextLabel') })).toHaveProperty('value', '')
      },
    )

    it('shows saved per-model context value and marks the model as overridden', () => {
      renderSection(stateOf({
        models: listing([{ id: 'capacity', name: 'Capacity', contextWindow: 1_000_000 }]),
        modelContextWindows: { capacity: 200_000 },
      }))
      const details = within(screen.getByRole('region', { name: en.modelDetails }))
      openModelBudgetTab()
      const budget = within(details.getByRole('region', { name: en.modelBudgetTitle }))
      expect(budget.getByLabelText(en.modelBudgetContextLabel)).toHaveProperty('value', '200')
      const row = within(screen.getByRole('group', { name: en.modelsLabel })).getByRole('button', { name: /Capacity/ })
      expect(row.textContent).toContain(en.overridden)
    })

    it('starts model details on overview, summarizes the effective budget, and keeps drafts across detail tabs', () => {
      renderSection(stateOf({
        models: listing([{ id: 'capacity', name: 'Capacity', contextWindow: 1_000_000 },
          { id: 'other', name: 'Other', contextWindow: 200_000 }]),
        modelContextWindows: { capacity: 200_000 },
      }))
      const details = within(screen.getByRole('region', { name: en.modelDetails }))
      const overviewTab = () => details.getByRole('tab', { name: en.modelTabOverviewLabel })
      const budgetTab = () => details.getByRole('tab', { name: en.modelTabBudgetLabel })
      expect(overviewTab().getAttribute('aria-selected')).toBe('true')
      expect(budgetTab().getAttribute('aria-selected')).toBe('false')
      expect(details.queryByRole('textbox', { name: en.modelBudgetContextLabel })).toBeNull()
      expect(details.queryByRole('button', { name: en.modelBudgetSave })).toBeNull()

      const summary = within(details.getByRole('region', { name: en.modelCurrentBudget }))
      expect(summary.getByText('200K')).toBeTruthy()
      expect(summary.getByText('1,000K')).toBeTruthy()
      expect(budgetTab().textContent).toContain(en.overridden)

      fireEvent.click(summary.getByRole('button', { name: en.modelBudgetAdjust }))
      expect(overviewTab().getAttribute('aria-selected')).toBe('false')
      expect(budgetTab().getAttribute('aria-selected')).toBe('true')
      const context = details.getByRole('textbox', { name: en.modelBudgetContextLabel })
      expect(context).toHaveProperty('value', '200')
      fireEvent.change(context, { target: { value: '150' } })
      expect(budgetTab().textContent).toContain(en.modelBudgetUnsaved)

      fireEvent.click(overviewTab())
      const dirtySummary = within(details.getByRole('region', { name: en.modelCurrentBudget }))
      expect(dirtySummary.getByText(en.modelBudgetSummaryDirty)).toBeTruthy()
      expect(dirtySummary.getByText(en.modelBudgetUnsaved)).toBeTruthy()
      expect(dirtySummary.getByText('200K')).toBeTruthy()
      fireEvent.click(dirtySummary.getByRole('button', { name: en.modelBudgetContinue }))
      expect(details.getByRole('textbox', { name: en.modelBudgetContextLabel })).toHaveProperty('value', '150')
      fireEvent.click(within(screen.getByRole('group', { name: en.modelsLabel })).getByRole('button', { name: /Other/ }))
      expect(budgetTab().textContent).not.toContain(en.modelBudgetUnsaved)
      expect(budgetTab().textContent).not.toContain(en.overridden)
      expect(details.getByRole('textbox', { name: en.modelBudgetContextLabel })).toHaveProperty('value', '')
    })

    it('moves between detail tabs with roving focus and exposes budget state as a description', () => {
      renderSection(stateOf({
        models: listing([{ id: 'capacity', name: 'Capacity', contextWindow: 1_000_000 }]),
        modelContextWindows: { capacity: 200_000 },
      }))
      const details = within(screen.getByRole('region', { name: en.modelDetails }))
      const overview = details.getByRole('tab', { name: en.modelTabOverviewLabel })
      const budget = details.getByRole('tab', { name: en.modelTabBudgetLabel })
      expect(overview.tabIndex).toBe(0)
      expect(budget.tabIndex).toBe(-1)
      const flag = within(budget).getByText(en.overridden)
      expect(budget.getAttribute('aria-describedby')).toBe(flag.id)

      overview.focus()
      fireEvent.keyDown(overview, { key: 'ArrowRight' })
      expect(budget.getAttribute('aria-selected')).toBe('true')
      expect(document.activeElement).toBe(budget)
      expect(budget.tabIndex).toBe(0)
      expect(overview.tabIndex).toBe(-1)

      fireEvent.keyDown(budget, { key: 'Home' })
      expect(overview.getAttribute('aria-selected')).toBe('true')
      expect(document.activeElement).toBe(overview)
      fireEvent.keyDown(overview, { key: 'End' })
      expect(budget.getAttribute('aria-selected')).toBe('true')
      expect(document.activeElement).toBe(budget)
    })

    it('shows the WebSocket default and stages an HTTP override in advanced settings', () => {
      const reading = actions()
      renderSection(stateOf(), reading)
      openAdvanced()
      expect(screen.getByText(t('advancedDefaultValue', { value: 'WebSocket' }))).toBeTruthy()
      expect(screen.getByRole('radio', { name: en.websocketLabel }).getAttribute('aria-checked')).toBe('true')
      fireEvent.click(screen.getByRole('radio', { name: 'HTTP (SSE)' }))
      expect(reading.edit).toHaveBeenCalledWith('transport', 'http')
      expect(reading.save).not.toHaveBeenCalled()
      expect(screen.queryByText('DeepSeek V4.1 Flash protocol')).toBeNull()
    })

    it('offers reset for a saved HTTP override', () => {
      const reading = actions()
      renderSection(stateOf({ transport: field('http', { overridden: true }) }), reading)
      openAdvanced()
      expect(screen.getByRole('radio', { name: 'HTTP (SSE)' }).getAttribute('aria-checked')).toBe('true')
      fireEvent.click(screen.getByRole('button', { name: en.advancedResetAll }))
      expect(reading.resetField).toHaveBeenCalledWith('transport')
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

    it('groups the sidebar entry with sidebar appearance and separates the model picker', () => {
      const reading = actions()
      renderSection(stateOf(), reading, { foldedModels: true })
      expect(screen.queryByRole('switch', { name: en.sidebarEntryLabel })).toBeNull()
      selectTab('appearance')
      const panel = screen.getByRole('tabpanel')
      const heading = within(panel).getByText(en.sidebarEntryLabel)
      const control = within(panel).getByRole<HTMLButtonElement>('switch', { name: en.sidebarEntryLabel })
      expect(heading.compareDocumentPosition(control) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      expect(control.getAttribute('aria-checked')).toBe('true')
      expect(control.title).toBe('')
      expect(panel.textContent).toContain(en.sidebarEntrySummary)
      expect(within(panel).getByText(en.appearanceGroupWorkspace).compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      expect(within(panel).getByText(en.appearanceGroupPicker)).toBeTruthy()

      fireEvent.click(control)
      expect(reading.setSidebarEntry).toHaveBeenCalledExactlyOnceWith(false)
      expect(reading.save).not.toHaveBeenCalled()

      for (const tab of ['models', 'overview', 'advanced'] as const) {
        selectTab(tab)
        expect(screen.queryByRole('switch', { name: en.sidebarEntryLabel })).toBeNull()
      }
    })

    it('reports a failed sidebar-entry write under appearance', () => {
      renderSection(stateOf({ sidebarEntry: false, sidebarEntryFailed: true }), {}, { foldedModels: true })
      selectTab('appearance')
      expect(screen.getByRole<HTMLButtonElement>('switch', { name: en.sidebarEntryLabel }).getAttribute('aria-checked')).toBe('false')
      expect(screen.getByRole('alert').textContent).toBe(en.sidebarEntryFailed)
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
        selectTab('appearance')
        expect(screen.getByRole<HTMLButtonElement>('switch', { name: en.sidebarEntryLabel }).disabled).toBe(disabled)
      }
    })

    it('marks only the tabs that still keep a draft', () => {
      renderSection(stateOf({
        showSidebarQuota: field('true', { overridden: true }),
        usagePillStyle: field('concentric', { overridden: true }),
        usagePillBorder: field('false', { overridden: true }),
        usageDisplay: field('always', { overridden: true }),
      }), {}, { foldedModels: true })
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
    })

    it('explains on the advanced card that only it waits for Save', () => {
      renderSection(stateOf(), {}, { foldedModels: true })
      openAdvanced()
      const advanced = document.getElementById('opencode-go-panel-advanced') as HTMLElement
      expect(within(advanced).getByText(en.advancedSaveHint)).toBeTruthy()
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
        [en.groupRetryPolicy, en.retryModeLabel],
      ]
      for (const [heading, firstRow] of order) {
        expect(advanced).toContain(heading)
        expect(advanced.indexOf(heading)).toBeLessThan(advanced.indexOf(firstRow))
      }
      expect(advanced).not.toContain(en.usageDisplayLabel)
    })

    it('switches between Go plan, Console balance, and Custom gateway presets in Advanced settings', () => {
      const reading = actions()
      renderSection(stateOf({ baseURL: field(DEFAULT_BASE_URL) }), reading, { foldedModels: true })
      openAdvanced()
      const presets = screen.getByRole('radiogroup', { name: en.gatewayPresetLabel })
      expect(within(presets).getByRole('radio', { name: en.gatewayPresetGo }).getAttribute('aria-checked')).toBe('true')
      fireEvent.click(within(presets).getByRole('radio', { name: en.gatewayPresetConsole }))
      expect(reading.edit).toHaveBeenCalledWith('baseURL', 'https://opencode.ai/inference/v1')
      fireEvent.click(within(presets).getByRole('radio', { name: en.gatewayPresetCustom }))
      expect(reading.edit).toHaveBeenLastCalledWith('baseURL', 'https://')
      expect(document.activeElement).toBe(screen.getByLabelText(en.baseURLLabel))
      fireEvent.click(within(presets).getByRole('radio', { name: en.gatewayPresetGo }))
      expect(reading.edit).toHaveBeenLastCalledWith('baseURL', DEFAULT_BASE_URL)
      expect(within(presets).getByRole('radio', { name: en.gatewayPresetGo }).getAttribute('aria-checked')).toBe('true')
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
      expect(reading.loadModels).not.toHaveBeenCalled()
    })

    it('shows the unavailable posture while the namespace is not served', () => {
      const reading = actions()
      renderSection(stateOf({ status: 'unavailable' }), reading)
      expect(screen.getByText(en.unavailable)).toBeTruthy()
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
      expect(control.getAttribute('title')).toBeNull()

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
      }), acts)
      expect(screen.queryByRole('button', { name: /absent/ })).toBeNull()
      expect(screen.getByText(en.limitsOutput)).toBeTruthy()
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
      expect(screen.getByText(en.limitsContext)).toBeTruthy()
      expect(screen.queryByRole('button', { name: 'Model capacities' })).toBeNull()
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

    it('keeps the compact row to the model name and its badges', () => {
      const today = new Date().toISOString().slice(0, 10)
      renderSection(stateOf({ models: listing([{ id: 'fresh-model', name: 'Fresh', releaseDate: today }]) }))
      const row = within(screen.getByRole('group', { name: en.modelsLabel })).getByRole('button')
      expect(row.textContent).toContain('Fresh')
      expect(row.textContent).toContain(en.newBadge)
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
      expect(date.parentElement).toBe(id?.parentElement)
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

    it('shows the selected gateway capacities when filtering the catalog', () => {
      renderSection(stateOf({ models: listing([{ id: 'a', name: 'First', contextWindow: 131072 },
        { id: 'b', name: 'Second', contextWindow: 262144 }]) }))
      fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Second' } })
      const details = within(screen.getByRole('region', { name: en.modelDetails }))
      const capabilities = within(details.getByRole('region', { name: en.modelCapabilitiesSection }))
      expect(capabilities.getByText('262,144')).toBeTruthy()
      expect(details.queryByText('131,072')).toBeNull()
      openModelBudgetTab()
      expect(details.getByRole('textbox', { name: en.modelBudgetContextLabel }).getAttribute('placeholder')).toBe('Default 262.1')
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

      cleanup()
      renderSection(stateOf({ models: listing([{ id: 'm', name: 'Model' }]) }), {}, { foldedModels: true })
      expect(screen.getByRole('tab', { name: en.settingsTabModels }).hasAttribute('data-marked')).toBe(false)
      expect(screen.queryByRole('alert')).toBeNull()
    })

    it('keeps refresh in the models toolbar', () => {
      renderSection(stateOf({ models: listing([{ id: 'm', name: 'Model' }]) }))
      expect(screen.queryByRole('heading', { level: 3, name: en.modelsLabel })).toBeNull()

      const refresh = screen.getByRole('button', { name: en.modelsRefresh })
      const filters = screen.getByRole('group', { name: en.filterLabel })
      const toolbar = document.getElementById('opencode-go-models')?.firstElementChild
      expect(toolbar?.contains(refresh)).toBe(true)
      expect(filters.contains(refresh)).toBe(false)
    })

    it('keeps only model visibility operations in the batch menu', () => {
      renderSection(stateOf({ models: listing([{ id: 'm', name: 'Model' }]) }))
      openBatchMenu()
      expect(within(screen.getByRole('group', { name: en.modelsBatchMenuLabel })).getAllByRole('button')).toHaveLength(2)
      expect(screen.getByText(en.visibilityHint)).toBeTruthy()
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
      openAdvanced()
      expect(screen.queryByRole('heading', { level: 3, name: 'Advanced settings' })).toBeNull()
      expect(screen.getByRole('button', { name: en.advancedResetAll })).toBeTruthy()

      selectTab('appearance')
      expect(screen.queryByRole('heading', { level: 3, name: 'Appearance' })).toBeNull()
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

      selectTab('overview')
      const enabledSwitch = screen.getByRole('switch', { name: en.enabledLabel })
      const accountsButton = screen.getByRole('button', { name: new RegExp(en.poolTitle) })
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
      for (const tab of ['overview', 'models', 'appearance'] as const) {
        selectTab(tab)
        expect(screen.queryByRole('button', { name: en.save })).toBeNull()
        expect(screen.queryByRole('button', { name: en.discard })).toBeNull()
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
      }), edits)

      openAdvanced()
      const fields: readonly (readonly [label: string, name: string, numeric: boolean])[] = [
        [en.baseURLLabel, 'baseURL', false],
        [en.refreshMinutesLabel, 'refreshMinutes', true],
        [en.streamIdleTimeoutMsLabel, 'streamIdleTimeoutMs', true],
      ]
      fields.forEach(([label, name, numeric]) => {
        const input = screen.getByLabelText(label) as HTMLInputElement
        expect(input.inputMode).toBe(numeric ? 'numeric' : '')
        expect(input.type).toBe(numeric ? 'number' : 'text')
        const nextValue = numeric ? '123' : `edited-${name}`
        fireEvent.change(input, { target: { value: nextValue } })
        expect(edits.edit).toHaveBeenCalledWith(name, nextValue)
      })
      fireEvent.click(screen.getByRole('button', { name: en.advancedResetAll }))
      expect(edits.resetField.mock.calls.map(call => call[0]).sort()).toEqual(fields.map(([, name]) => name).sort())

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
      ]
      expect(screen.getAllByRole('spinbutton')).toHaveLength(fields.length)
      for (const [label, name] of fields) {
        const limit = NUMERIC_FIELD_LIMITS[name]!
        expect(limit).toBeDefined()
        const input = screen.getByLabelText(label) as HTMLInputElement
        expect(input.type).toBe('number')
        expect(input.step).toBe(String(limit.step))
        expect(input.min).toBe(String(name === 'retryMaxDelayMs' ? 2_000 : limit.min))
        expect(input.max).toBe(limit.max === undefined ? '' : String(limit.max))
      }
    })

    it('shows the configured initial delay as the maximum delay floor, including its error hint', () => {
      renderSection(stateOf({ retryInitialDelayMs: 75, retryMaxDelayMs: field('74', { invalid: true }) }))
      openAdvanced()
      const input = screen.getByLabelText(en.retryMaxDelayMsLabel) as HTMLInputElement
      expect(input.min).toBe('75')
      expect(input.getAttribute('aria-invalid')).toBe('true')
      expect(screen.getByText(/initial retry delay \(75 ms\)/)).toBeTruthy()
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

    it('disables retryMaxRetries and retryStreamClosed in the Advanced UI when retryMode is always', () => {
      renderSection(stateOf({ retryMode: field('always') }))
      openAdvanced()
      const maxRetries = screen.getByLabelText(en.retryMaxRetriesLabel) as HTMLInputElement
      const maxDelay = screen.getByLabelText(en.retryMaxDelayMsLabel) as HTMLInputElement
      const streamClosed = screen.getByRole('switch', { name: en.retryStreamClosedLabel }) as HTMLButtonElement
      expect(maxRetries.disabled).toBe(true)
      expect(streamClosed.disabled).toBe(true)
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
    it('preserves the current account when resetting advanced settings', async () => {
      const host = createConfigForm<OpencodeGoSettings>()
      acceptFormWrites(host)
      const accounts = [
        { id: 'a', name: 'Primary', apiKeyEnv: 'ACCOUNT_A' },
        { id: 'b', name: 'Backup', apiKeyEnv: 'ACCOUNT_B' },
      ]
      const base = { accounts, apiKeyEnv: 'ACCOUNT_A', baseURL: 'https://opencode.ai/zen/go/v1' }
      const user = { accounts: [accounts[1]!, accounts[0]!], apiKeyEnv: 'ACCOUNT_B', baseURL: 'https://other.test/v1' }
      host.publish({ status: 'ready', writable: true, value: { ...base, ...user }, base, user })
      const controller = sectionController(host.form, { readModels: async () => ({ ok: true, value: { models: [], stale: false } }) })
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
      const controller = sectionController(host.form, { readModels: async () => ({ ok: true, value: { models: [], stale: false } }) })
      render(<OpencodeGoSection {...controller.inject()} t={t}
        useOpencodeGo={bindSnapshotSelector(controller.inject().hooks.opencodeGo)} />)
      try {
        await act(async () => { await Promise.resolve() })
        openAdvanced()
        const input = () => screen.getByLabelText<HTMLInputElement>(en.proxyURLLabel)
        expect(input().value).toBe(base.proxyURL)
        for (const value of ['127.0.0.1:7890', 'socks4://localhost:1080', 'http://localhost:7890/path',
          'http://127.0.0.1:7890?', 'http://127.0.0.1:7890#', 'http://127.0.0.1:7890?#']) {
          fireEvent.change(input(), { target: { value } })
          expect(input().getAttribute('aria-invalid')).toBe('true')
          expect(screen.getByText(en.proxyURLInvalid)).toBeTruthy()
          expect(screen.getByText<HTMLButtonElement>(en.save).disabled).toBe(true)
        }
        for (const encoded of ['http://user:p%3Fss@127.0.0.1:7890', 'http://user:p%23ss@127.0.0.1:7890']) {
          fireEvent.change(input(), { target: { value: encoded } })
          expect(input().getAttribute('aria-invalid')).not.toBe('true')
          expect(screen.getByText<HTMLButtonElement>(en.save).disabled).toBe(false)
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

    it('drives a staged edit end to end against the ConfigForm', async () => {
      const host = createConfigForm<OpencodeGoSettings>()
      acceptFormWrites(host)

      const controller = sectionController(host.form)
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
    const base = { proxyURL: '', refreshMinutes: 60 }
    host.publish({ status: 'ready', writable: true, value: { ...base, ...user }, base, user })
    const controller = sectionController(host.form, { readModels: async () => ({ ok: true, value: { models: [], stale: false } }) })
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
      const refresh = screen.getByLabelText<HTMLInputElement>(en.refreshMinutesLabel)
      fireEvent.change(refresh, { target: { value: '-1' } })
      expect(refresh.getAttribute('aria-invalid')).toBe('true')
      const reset = screen.getByRole<HTMLButtonElement>('button', { name: en.advancedResetAll })
      expect(reset.disabled).toBe(false)
      fireEvent.click(reset)
      expect(refresh.value).toBe('60')
      expect(refresh.hasAttribute('aria-invalid')).toBe(false)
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
      ok: true, status: 200, latencyMs: 128, modelCount: 9,
    })
    const host = createConfigForm<OpencodeGoSettings>()
    acceptFormWrites(host)
    const base: Partial<OpencodeGoSettings> = {
      baseURL: DEFAULT_BASE_URL,
      proxyURL: '',
      refreshMinutes: 60,
      streamIdleTimeoutMs: 300_000,
    }
    const user: Partial<OpencodeGoSettings> = { refreshMinutes: 120 }
    host.publish({ status: 'ready', writable: true, value: { ...base, ...user }, base, user })
    const controller = sectionController(host.form, { readModels: async () => ({ ok: true, value: { models: [], stale: false } }) })
    try {
      const injected = controller.inject()
      render(<OpencodeGoSection {...injected} useOpencodeGo={bindSnapshotSelector(injected.hooks.opencodeGo)} t={t} probeConnection={probe} />)
      await act(async () => { await Promise.resolve() })
      fireEvent.click(screen.getByRole('tab', { name: en.settingsTabAdvanced }))

      expect(screen.getByText('≈ 2 h')).toBeTruthy()
      expect(screen.queryByText('≈ 5 min')).toBeNull()
      expect(screen.getByText('Default: 300,000 (5 min)')).toBeTruthy()

      const resetRefresh = screen.getByRole('button', { name: t('advancedResetField', { label: en.refreshMinutesLabel }) })
      fireEvent.click(resetRefresh)
      expect(screen.getByLabelText<HTMLInputElement>(en.refreshMinutesLabel).value).toBe('60')

      fireEvent.change(screen.getByLabelText(en.refreshMinutesLabel), { target: { value: '0' } })
      expect(screen.getByText(en.invalidValue)).toBeTruthy()
      expect(screen.getByRole('alert').textContent).toContain('1')

      await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.probeConnection })) })
      expect(probe).toHaveBeenCalledWith({
        baseURL: DEFAULT_BASE_URL,
        proxyURL: '',
      })
      expect(screen.getByText(t('probeOk', { latency: 128, count: 9 }))).toBeTruthy()
      const pending = Promise.withResolvers<{ ok: true; latencyMs: number; modelCount: number }>()
      probe.mockReturnValueOnce(pending.promise)
      fireEvent.click(screen.getByRole('button', { name: en.probeConnection }))
      fireEvent.change(screen.getByLabelText(en.baseURLLabel), { target: { value: 'https://another.gateway/v1' } })
      expect(screen.queryByText(t('probeOk', { latency: 128, count: 9 }))).toBeNull()
      await act(async () => pending.resolve({ ok: true, latencyMs: 10, modelCount: 2 }))
      expect(screen.queryByText(t('probeOk', { latency: 10, count: 2 }))).toBeNull()
      expect(screen.getByRole<HTMLButtonElement>('button', { name: en.probeConnection }).disabled).toBe(false)
    } finally { controller.dispose() }
  })

  it('cannot save a previous Console address under a Custom label', async () => {
    const host = createConfigForm<OpencodeGoSettings>({ baseURL: 'https://opencode.ai/inference/v1' })
    const controller = sectionController(host.form)
    try {
      const injected = controller.inject()
      render(<OpencodeGoSection {...injected} useOpencodeGo={bindSnapshotSelector(injected.hooks.opencodeGo)} t={translator()} />)
      await act(async () => {})
      fireEvent.click(screen.getByRole('tab', { name: en.settingsTabAdvanced }))
      const preset = (name: string) => screen.getByRole('radio', { name })
      const url = screen.getByLabelText(en.baseURLLabel)
      expect(preset(en.gatewayPresetConsole).getAttribute('aria-checked')).toBe('true')
      fireEvent.click(preset(en.gatewayPresetCustom))
      expect(preset(en.gatewayPresetCustom).getAttribute('aria-checked')).toBe('true')
      expect(url.getAttribute('aria-invalid')).toBe('true')
      await controller.save()
      expect(host.mutate).not.toHaveBeenCalled()
      fireEvent.change(url, { target: { value: 'https://gateway.example/v1' } })
      fireEvent.click(preset(en.gatewayPresetCustom))
      expect(url).toHaveProperty('value', 'https://gateway.example/v1')
      fireEvent.change(url, { target: { value: '' } })
      expect(preset(en.gatewayPresetGo).getAttribute('aria-checked')).toBe('true')
    } finally { controller.dispose() }
  })

  it('probes DEFAULT_BASE_URL when clearing a saved custom baseURL before saving', async () => {
    const t = translator()
    const probe = vi.fn().mockResolvedValue({ ok: true, status: 200, latencyMs: 42, modelCount: 4 })
    const host = createConfigForm<OpencodeGoSettings>()
    acceptFormWrites(host)
    const base: Partial<OpencodeGoSettings> = { baseURL: DEFAULT_BASE_URL, proxyURL: '' }
    const user: Partial<OpencodeGoSettings> = { baseURL: 'https://custom.example/v1' }
    host.publish({ status: 'ready', writable: true, value: { ...base, ...user }, base, user })
    const controller = sectionController(host.form, { readModels: async () => ({ ok: true, value: { models: [], stale: false } }) })
    try {
      const injected = controller.inject()
      render(<OpencodeGoSection {...injected} useOpencodeGo={bindSnapshotSelector(injected.hooks.opencodeGo)} t={t} probeConnection={probe} />)
      await act(async () => { await Promise.resolve() })
      fireEvent.click(screen.getByRole('tab', { name: en.settingsTabAdvanced }))
      fireEvent.change(screen.getByLabelText(en.baseURLLabel), { target: { value: '' } })
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.probeConnection })) })
      expect(probe).toHaveBeenCalledWith({ baseURL: DEFAULT_BASE_URL, proxyURL: '' })
    } finally { controller.dispose() }
  })

  it('resets retryMaxRetries along with retryMode when resetting defaults under retryMode=always', async () => {
    const t = translator()
    const host = createConfigForm<OpencodeGoSettings>()
    acceptFormWrites(host)
    const base: Partial<OpencodeGoSettings> = {}
    host.publish({ status: 'ready', writable: true, value: {}, base, user: {} })
    const controller = sectionController(host.form, { readModels: async () => ({ ok: true, value: { models: [], stale: false } }) })
    try {
      const injected = controller.inject()
      render(<OpencodeGoSection {...injected} useOpencodeGo={bindSnapshotSelector(injected.hooks.opencodeGo)} t={t} />)
      await act(async () => { await Promise.resolve() })
      fireEvent.click(screen.getByRole('tab', { name: en.settingsTabAdvanced }))
      fireEvent.change(screen.getByLabelText(en.retryMaxRetriesLabel), { target: { value: '9' } })
      fireEvent.click(screen.getByRole('switch', { name: en.retryStreamClosedLabel }))
      expect(screen.getByRole('switch', { name: en.retryStreamClosedLabel }).getAttribute('aria-checked')).toBe('false')
      fireEvent.click(screen.getByRole('radio', { name: en.retryMode_always }))
      fireEvent.click(screen.getByRole('button', { name: en.advancedResetAll }))
      expect(screen.getByRole('radio', { name: en.retryMode_normal }).getAttribute('aria-checked')).toBe('true')
      expect(screen.getByLabelText<HTMLInputElement>(en.retryMaxRetriesLabel).value).toBe('10')
      expect(screen.getByRole('switch', { name: en.retryStreamClosedLabel }).getAttribute('aria-checked')).toBe('true')
      expect(screen.getByRole<HTMLButtonElement>('button', { name: en.advancedResetAll }).disabled).toBe(true)
    } finally { controller.dispose() }
  })

  it('blocks concurrent writes and locks usageDisplay and model toggles while immediate writes are in flight', async () => {
    const t = translator()
    const host = createConfigForm<OpencodeGoSettings>()
    const gate = Promise.withResolvers<boolean>()
    host.set.mockReturnValueOnce(gate.promise)
    host.publish({
      status: 'ready', writable: true, revision: 2,
      base: { usageDisplay: 'auto', usagePillBorder: true },
      user: { usagePillBorder: false },
      value: { usageDisplay: 'auto', usagePillBorder: false },
    })
    const controller = sectionController(host.form, {
      readModels: async () => ({ ok: true, value: { models: [{ id: 'model-a', name: 'Model A' }], stale: false } }),
    })
    try {
      const injected = controller.inject()
      render(<OpencodeGoSection {...injected} useOpencodeGo={bindSnapshotSelector(injected.hooks.opencodeGo)} t={t} />)
      await act(async () => { await Promise.resolve() })

      // Start an immediate write (usageDisplay) and keep it pending.
      fireEvent.click(screen.getByRole('tab', { name: en.settingsTabAppearance }))
      const alwaysRadio = screen.getByRole<HTMLButtonElement>('radio', { name: en.usageDisplay_always })
      fireEvent.click(alwaysRadio)
      expect(alwaysRadio.disabled).toBe(true)

      // Controller must block concurrent picker / staged saves while immediateSaving > 0.
      injected.edit('refreshMinutes', '120')
      await controller.save()
      await controller.setEnabled(false)
      await controller.setModelEnabled('model-a', false)
      await controller.setModelDefaultEffort('model-a', 'high')
      expect(host.mutate).not.toHaveBeenCalled()
      expect(host.set).toHaveBeenCalledTimes(1)

      // Model toggles on the Models tab must also be disabled while state.saving is true.
      fireEvent.click(screen.getByRole('tab', { name: en.settingsTabModels }))
      const modelSwitchLabel = t('modelVisibleLabel', { name: 'Model A' })
      await vi.waitFor(() => expect(screen.getByRole('switch', { name: modelSwitchLabel })).toBeTruthy())
      expect(screen.getByRole<HTMLButtonElement>('switch', { name: modelSwitchLabel }).disabled).toBe(true)

      // Finish the pending immediate write; model switch becomes enabled again.
      await act(async () => { gate.resolve(true); await Promise.resolve() })
      expect(screen.getByRole<HTMLButtonElement>('switch', { name: modelSwitchLabel }).disabled).toBe(false)
    } finally { controller.dispose() }
  })

  it('validates and writes nested modelDefaultEffort paths including clearing base overrides', async () => {
    const host = createConfigForm<OpencodeGoSettings>()
    host.publish({
      status: 'ready', writable: true, revision: 1,
      base: { modelDefaultEffort: { alpha: 'low' } },
      user: {},
      value: { modelDefaultEffort: { alpha: 'low' } },
    })
    const controller = sectionController(host.form, {
      readModels: async () => ({
        ok: true,
        value: {
          models: [
            { id: 'alpha', name: 'Alpha', efforts: ['off', 'low', 'high'] },
            { id: 'beta', name: 'Beta', efforts: ['low', 'high'] },
            { id: 'missing', name: 'Missing', configurationMissing: true },
          ],
          stale: false,
        },
      }),
    })
    try {
      controller.loadModels()
      await vi.waitFor(() => expect(controller.inject().hooks.opencodeGo.getSnapshot().models.status).toBe('ready'))

      // Rejects unsupported effort, unknown model, or configurationMissing model.
      expect(await controller.setModelDefaultEffort('alpha', 'extreme')).toBe(false)
      expect(await controller.setModelDefaultEffort('unknown', 'high')).toBe(false)
      expect(await controller.setModelDefaultEffort('missing', 'high')).toBe(false)
      expect(host.mutate).not.toHaveBeenCalled()

      // Sets supported effort on a model without a base entry, then unsets it cleanly.
      expect(await controller.setModelDefaultEffort('beta', 'high')).toBe(true)
      expect(host.mutate).toHaveBeenLastCalledWith([{ op: 'set', path: ['modelDefaultEffort', 'beta'], value: 'high' }], 1)
      expect(await controller.setModelDefaultEffort('beta', undefined)).toBe(true)
      expect(host.mutate).toHaveBeenLastCalledWith([{ op: 'unset', path: ['modelDefaultEffort', 'beta'] }], 2)

      // Clearing a model that has a non-empty base effort writes '' so the base value does not shine back through.
      expect(await controller.setModelDefaultEffort('alpha', undefined)).toBe(true)
      expect(host.mutate).toHaveBeenLastCalledWith([{ op: 'set', path: ['modelDefaultEffort', 'alpha'], value: '' }], 3)
      expect(controller.inject().hooks.opencodeGo.getSnapshot().modelDefaultEffort).toEqual({ alpha: '' })

      // Failed effort writes report effortFailed without misreporting a model visibility error.
      host.mutate.mockResolvedValueOnce(false)
      expect(await controller.setModelDefaultEffort('beta', 'low')).toBe(false)
      expect(controller.inject().hooks.opencodeGo.getSnapshot()).toMatchObject({ effortFailed: true, pickerFailed: false })
    } finally { controller.dispose() }
  })
})

describe("installed Host locale and theme services", () => {

  const require = createRequire(import.meta.url)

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

  function loadBundle<Exports>(path: string): Exports {
    const table = new Map<string, unknown>([
      ['react', React], ['react/jsx-runtime', jsx],
      ['@deepseek-ai/dsh-client-store', store],
      ['@deepseek-ai/dsh-client-ui-primitives/client', primitives],
    ])
    let registration: { factory: (require: (id: string) => unknown) => Exports } | undefined
    runInNewContext(readFileSync(require.resolve(path), 'utf8'), {
      document, navigator, console,
      window: { __ModuleLoader__: { load: (entry: typeof registration) => { registration = entry } } },
    })
    if (!registration) throw new Error('installed client bundle did not register')
    return registration.factory(id => {
      if (!table.has(id)) throw new Error(`Unprovided client dependency: ${id}`)
      return table.get(id)
    })
  }

  it('subscribes to real Cordis theme changes, including a custom theme id, then releases the listener', () => {
    const { ThemeRuntime } = loadBundle<{ ThemeRuntime: typeof HostThemeRuntime }>('@deepseek-ai/dsh-client-ui-theme/client')
    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    const settings = createConfigForm<ThemeSettings>({
      preference: 'light', fontSize: 14, codeFontSize: 13, terminalFontSize: 12,
      textFontFamily: '', codeFontFamily: '', terminalFontFamily: '',
    })
    acceptFormWrites(settings)
    const theme = new ThemeRuntime(ctx, settings.form)
    ctx.provide('theme', theme)
    const scheme = hostSchemeOf(ctx)
    const changed = vi.fn(() => scheme.getSnapshot())
    const unregister = theme.register({ id: 'evening', colorScheme: 'dark', tokens: {} })
    expect(scheme.getSnapshot()).toBe('light')
    const stop = scheme.subscribe(changed)
    theme.setTheme('evening')
    expect(changed).toHaveLastReturnedWith('dark')
    stop()
    theme.setTheme('light')
    expect(scheme.getSnapshot()).toBe('light')
    expect(changed).toHaveBeenCalledTimes(1)
    unregister()
  })

  function createLocale(languages: string[], preference?: string) {
    vi.stubGlobal('navigator', { languages, language: languages[0] ?? '' })
    const { LocaleRuntime } = loadBundle<{ LocaleRuntime: typeof HostLocaleRuntime }>('@deepseek-ai/dsh-client-locale/client')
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
    settings.publish({ status: 'ready', writable: true, value: { ...defaultClientSettings, accounts: [{ id: 'primary', name: 'Work', apiKeyEnv: 'OPENCODE_API_KEY' }] }, base: {}, user: {} })
    const readModels = vi.fn(async () => ({ ok: true as const, value: { stale: false, models: [
      { id: 'alpha', name: 'Alpha', releaseDate: '2026-09-23', contextWindow: 123456, maxTokens: 8192 },
      { id: 'missing', name: 'missing', configurationMissing: true },
    ] } }))
    const controller = sectionController(settings.form, { readModels })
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
    const sectionProps = { ...face, t, getLocale, useOpencodeGo }
    const usageProps = { directory, settings: settings.form, usageStore: testUsageStore(readUsage), t: usageTranslate, getLocale }
    function Surfaces() {
      React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
      return <>
        <OpencodeGoSection {...sectionProps} />
        <UsagePill {...usageProps} />
      </>
    }
    await act(async () => { render(<Surfaces />) })
    await act(async () => { fireEvent.click(document.getElementById('opencode-go-tab-models') as HTMLElement) })
    return { snapshot: face.hooks.opencodeGo.getSnapshot, readModels, readUsage }
  }

  function expectCopy(active: 'zh' | 'en'): void {
    const copy = active === 'zh' ? zh : en
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe(copy.titleLabel)
    expect(screen.getAllByText(copy.newBadge).length).toBeGreaterThan(0)
    expect(screen.getByText(copy.configurationMissing)).toBeTruthy()
    expect(screen.getByRole('button', { name: copy.modelsRefresh })).toBeTruthy()
    expect(screen.getByRole('button', { name: `${copy.usageTitle}: ${copy.usageRollingShort} 0% · ${copy.usageWeekShort} 10% · Work` }).textContent)
      .toBe(`${copy.usageRollingShort} 0% · ${copy.usageWeekShort} 10%`)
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
    fireEvent.click(screen.getByRole('button', { name: `${copy.usageTitle}: ${copy.usageRollingShort} 0% · ${copy.usageWeekShort} 10% · Work` }))
    expect(screen.getByRole('dialog', { name: copy.usageTitle })).toBeTruthy()
    expect(screen.getByRole('progressbar', { name: copy.usage_monthly })).toBeTruthy()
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
    fireEvent.click(screen.getByRole('button', { name: `${zh.usageTitle}: ${zh.usageRollingShort} 0% · ${zh.usageWeekShort} 10% · Work` }))
    expect(snapshot().dirty).toBe(true)

    await act(async () => { locale.setLocale('en') })

    expect(locale.bind(namespace)).toBe(t)
    expect(screen.getByLabelText(en.refreshMinutesLabel)).toBe(refreshInput)
    expect(refreshInput).toHaveProperty('value', '30')
    expect(snapshot().dirty).toBe(true)
    await act(async () => { fireEvent.click(document.getElementById('opencode-go-tab-models') as HTMLElement) })
    expectCopy('en')
    expect(screen.getByRole('dialog', { name: en.usageTitle })).toBeTruthy()
    expect(screen.getAllByTitle(new RegExp(`^${en.usageResets} `))).toHaveLength(3)
    expect(host.set).toHaveBeenCalledExactlyOnceWith('preference', 'en')
    expect(readModels).toHaveBeenCalledTimes(1)
    expect(readUsage).toHaveBeenCalledTimes(1)
  })
})

describe('typed ConfigForm immediate writes and advanced drafts', () => {
  const controllers: OpencodeGoSectionController[] = []
  afterEach(() => { for (const controller of controllers.splice(0)) controller.dispose() })

  function setup(value: OpencodeGoSettings = defaultClientSettings) {
    const host = createConfigForm(value)
    const controller = sectionController(host.form)
    controllers.push(controller)
    const actions = controller.inject()
    return { host, controller, actions, snapshot: actions.hooks.opencodeGo.getSnapshot }
  }

  const immediateFields: ReadonlyArray<readonly [ImmediateTextField, string, string | boolean | string[]]> = [
    ['usageDisplay', 'always', 'always'],
    ['usagePillStyle', 'concentric', 'concentric'],
    ['usagePanelStyle', 'tonal', 'tonal'],
    ['usagePillBorder', 'false', false],
    ['usagePillMonthlyBorder', 'always', 'always'],
    ['showSidebarQuota', 'true', true],
    ['showComposerUsage', 'false', false],
    ['sidebarQuotaStyle', 'gauge', 'gauge'],
    ['sidebarQuotaModules', '["quota","tabs","content"]', ['quota', 'tabs', 'content']],
    ['showModelMultiplier', 'false', false],
  ]

  const stagedFields: ReadonlyArray<readonly [StagedTextField, string]> = [
    ['baseURL', 'https://gateway.example/v1'],
    ['transport', 'http'],
    ['proxyURL', 'socks5://localhost:1080'],
    ['refreshMinutes', '30'],
    ['streamIdleTimeoutMs', '2000'],
    ['requestPreparationTimeoutMs', '3000'],
    ['requestTimeoutMs', '4000'],
    ['retryMode', 'normal'],
    ['retryMaxRetries', '8'],
    ['retryMaxDelayMs', '45000'],
    ['retryStreamClosed', 'false'],
  ]

  it('writes every immediate field through settings.set and keeps no draft', async () => {
    const { host, controller, actions, snapshot } = setup()
    expect(IMMEDIATE_TEXT_FIELDS).toEqual(immediateFields.map(([field]) => field))
    expect(STAGED_TEXT_FIELDS).toEqual(stagedFields.map(([field]) => field))
    expect(TEXT_FIELDS).toEqual(expect.arrayContaining([...IMMEDIATE_TEXT_FIELDS, ...STAGED_TEXT_FIELDS]))

    for (const [field, text, value] of immediateFields) {
      actions.edit(field, text)
      expect(host.set).toHaveBeenLastCalledWith(field, value)
      expect(snapshot()[field]).toMatchObject({ text, invalid: false })
      expect(snapshot()).toMatchObject({ dirty: false, invalid: false, failed: false })
      expect(snapshot().writeFailed).toBeUndefined()
    }
    expect(host.set).toHaveBeenCalledTimes(immediateFields.length)
    expect(host.mutate).not.toHaveBeenCalled()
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
      baseURL: 'https://gateway.example/v1', transport: 'http',
      proxyURL: 'socks5://localhost:1080', refreshMinutes: 30, streamIdleTimeoutMs: 2000,
      requestPreparationTimeoutMs: 3000, requestTimeoutMs: 4000,
    }
    const retryPolicy = {
      mode: 'normal',
      maxRetries: 8,
      retryableCodes: ['EMPTY_RESPONSE', 'INVALID_TOOL_ARGUMENTS', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT'],
      backoff: { initialDelayMs: 2_000, maxDelayMs: 45000, jitterRatio: 0.2 },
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
    ['usageDisplay', 'neon'],
    ['usagePillStyle', 'neon'],
    ['usagePillBorder', 'maybe'],
    ['usagePillMonthlyBorder', 'maybe'],
    ['showSidebarQuota', '1'],
  ] as const)('refuses the invalid immediate %s=%s without a draft or a write', async (field, text) => {
    const { host, controller, actions, snapshot } = setup()
    actions.edit(field, text)
    expect(host.set).not.toHaveBeenCalled()
    expect(snapshot().writeFailed).toBe(field)
    expect(snapshot()).toMatchObject({ dirty: false, invalid: false, failed: false })
    await controller.save()
    expect(host.mutate).not.toHaveBeenCalled()
    const valid = immediateFields.find(([name]) => name === field)!
    actions.edit(field, valid[1])
    expect(host.set).toHaveBeenLastCalledWith(field, valid[2])
    expect(snapshot().writeFailed).toBeUndefined()
  })

  it.each(['refused', 'rejected'] as const)('names a %s immediate write and clears the notice on retry', async outcome => {
    const { host, actions, snapshot } = setup()
    if (outcome === 'refused') host.set.mockResolvedValueOnce(false)
    else host.set.mockRejectedValueOnce(new Error('offline'))
    actions.edit('showModelMultiplier', 'false')
    await vi.waitFor(() => { expect(snapshot().writeFailed).toBe('showModelMultiplier') })
    expect(snapshot()).toMatchObject({ dirty: false, invalid: false, failed: false })
    expect(snapshot().showModelMultiplier).toMatchObject({ text: 'true', overridden: false })
    expect(host.form.getSnapshot().user).toEqual({})
    actions.edit('showModelMultiplier', 'false')
    await vi.waitFor(() => { expect(snapshot().writeFailed).toBeUndefined() })
    expect(host.form.getSnapshot().user).toEqual({ showModelMultiplier: false })
  })

  it('keeps a refused field named until that same field is retried', async () => {
    const { host, actions, snapshot } = setup()
    host.set.mockResolvedValueOnce(false)
    actions.edit('usageDisplay', 'off')
    await vi.waitFor(() => { expect(snapshot().writeFailed).toBe('usageDisplay') })
    actions.edit('usagePanelStyle', 'tonal')
    await vi.waitFor(() => { expect(snapshot().saving).toBe(false) })
    expect(snapshot().writeFailed).toBe('usageDisplay')
    expect(host.form.getSnapshot().user).toMatchObject({ usagePanelStyle: 'tonal' })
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
    actions.edit('usageDisplay', 'off')
    await vi.waitFor(() => { expect(snapshot().saving).toBe(false) })
    expect(snapshot()).toMatchObject({ failed: true, dirty: true, baseURL: { text: 'https://new.example/v1' } })
    actions.discard()
    expect(snapshot()).toMatchObject({ failed: false, dirty: false })
  })

  it('reports saving while an immediate write is in flight without blocking the advanced draft', async () => {
    const { host, actions, snapshot } = setup()
    const pending = Promise.withResolvers<boolean>()
    host.set.mockReturnValueOnce(pending.promise)
    actions.edit('usagePanelStyle', 'tonal')
    expect(snapshot().saving).toBe(true)
    expect(snapshot().usagePanelStyle.text).toBe('precision')
    actions.edit('refreshMinutes', '30')
    expect(snapshot()).toMatchObject({ dirty: true, saving: true })
    pending.resolve(true)
    await vi.waitFor(() => { expect(snapshot().saving).toBe(false) })
    actions.edit('usagePanelStyle', 'tonal')
    await vi.waitFor(() => { expect(snapshot().usagePanelStyle.text).toBe('tonal') })
    expect(host.mutate).not.toHaveBeenCalled()
  })

  it('keeps dirty, invalid and Save scoped to the advanced draft', async () => {
    const { host, controller, actions, snapshot } = setup()
    actions.edit('usageDisplay', 'off')
    actions.edit('showModelMultiplier', 'false')
    actions.edit('baseURL', 'not-a-url')
    expect(host.set).toHaveBeenCalledTimes(2)
    expect(host.mutate).not.toHaveBeenCalled()
    expect(snapshot()).toMatchObject({ dirty: true, invalid: true, baseURL: { invalid: true } })
    for (const trailing of ['https://opencode.ai/zen/go/v1?', 'https://opencode.ai/inference/go/v1#', 'https://gateway.example/v1?#']) {
      actions.edit('baseURL', trailing)
      expect(snapshot()).toMatchObject({ dirty: true, invalid: true, baseURL: { invalid: true } })
    }
    await controller.save()
    expect(host.mutate).not.toHaveBeenCalled()
    actions.discard()
    expect(snapshot()).toMatchObject({ dirty: false, invalid: false })
    expect(host.form.getSnapshot().value).toMatchObject({ usageDisplay: 'off', showModelMultiplier: false })
    expect(host.form.getSnapshot().user).toMatchObject({ usageDisplay: 'off', showModelMultiplier: false })
  })

  it('resets immediate fields immediately and stages advanced clears for Save', async () => {
    const value = { apiKeyEnv: 'ACCOUNT_A', showModelMultiplier: true, usageDisplay: 'always' as const,
      showSidebarQuota: true, usagePillStyle: 'concentric' as const, usagePillBorder: false }
    const { host, controller, actions, snapshot } = setup(value)
    const base = { showModelMultiplier: false, usageDisplay: 'auto' as const, showSidebarQuota: true,
      usagePillStyle: 'badge' as const, usagePillBorder: true }
    host.publish({ base, user: value })
    for (const field of ['showModelMultiplier', 'usageDisplay', 'showSidebarQuota', 'usagePillStyle', 'usagePillBorder'] as const) {
      actions.resetField(field)
      expect(host.unset).toHaveBeenLastCalledWith(field)
    }
    expect(host.mutate).not.toHaveBeenCalled()
    expect(snapshot()).toMatchObject({
      showModelMultiplier: { text: 'false', overridden: false }, usageDisplay: { text: 'auto' },
      showSidebarQuota: { text: 'true' }, usagePillStyle: { text: 'badge' },
      usagePillBorder: { text: 'true' },
    })
    expect(host.form.getSnapshot().value?.apiKeyEnv).toBe('ACCOUNT_A')
    expect(host.form.getSnapshot().user).toEqual({ apiKeyEnv: 'ACCOUNT_A' })
    host.publish({ base: { refreshMinutes: 60 }, user: { refreshMinutes: 15 } })
    actions.resetField('refreshMinutes')
    expect(host.mutate).not.toHaveBeenCalled()
    await Promise.resolve()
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
    await controller.setSidebarEntry(false)
    expect(snapshot()).toMatchObject({ pickerSaving: false, sidebarEntry: false })
  })

  it('projects the sidebar entry off when the setting is absent', () => {
    const host = createConfigForm<OpencodeGoSettings>()
    const controller = sectionController(host.form)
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

  const invalidNumericDrafts: ReadonlyArray<readonly [TextField, string]> = [
    ['refreshMinutes', '0'], ['refreshMinutes', '-1'], ['refreshMinutes', '1.5'], ['refreshMinutes', '10081'], ['refreshMinutes', 'abc'],
    ['streamIdleTimeoutMs', '0'], ['streamIdleTimeoutMs', '-1'], ['streamIdleTimeoutMs', '2147483648'], ['streamIdleTimeoutMs', 'Infinity'],
    ['requestPreparationTimeoutMs', '0'], ['requestPreparationTimeoutMs', '-1'], ['requestPreparationTimeoutMs', '1.5'],
    ['requestPreparationTimeoutMs', '2147483648'],
    ['requestTimeoutMs', '0'], ['requestTimeoutMs', '-1'], ['requestTimeoutMs', '1.5'], ['requestTimeoutMs', '2147483648'],
    ['retryMaxRetries', '-1'], ['retryMaxRetries', '1.5'], ['retryMaxRetries', '9007199254740992'], ['retryMaxRetries', 'abc'],
    ['retryMaxDelayMs', '0'], ['retryMaxDelayMs', '499'], ['retryMaxDelayMs', '-1'], ['retryMaxDelayMs', '2147483648'], ['retryMaxDelayMs', 'Infinity'],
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
    expect(snapshot().retryInitialDelayMs).toBe(250)
    actions.edit('retryMaxDelayMs', '250')
    expect(snapshot().retryMaxDelayMs).toMatchObject({ invalid: false, overridden: true })
    await controller.save()
    expect(host.form.getSnapshot().user?.retryPolicy).toEqual({
      mode: 'normal',
      maxRetries: 5,
      retryableCodes: ['RATE_LIMIT', 'TIMEOUT'],
      backoff: { initialDelayMs: 250, maxDelayMs: 250, jitterRatio: 0.25 },
    })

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

    actions.resetField('retryMode')
    actions.resetField('retryMaxDelayMs')
    await controller.save()
    expect(host.mutate).toHaveBeenLastCalledWith([{ op: 'unset', path: ['retryPolicy'] }], 2)
    expect(host.form.getSnapshot().user?.retryPolicy).toBeUndefined()
  })

  it('defaults retryStreamClosed to on, persists opt-out in retryableCodes, and unsets retryPolicy when turned back on', async () => {
    const { host, controller, actions, snapshot } = setup()
    expect(snapshot().retryStreamClosed).toEqual({ text: 'true', overridden: false, invalid: false })

    actions.edit('retryStreamClosed', 'false')
    expect(snapshot().retryStreamClosed).toEqual({ text: 'false', overridden: true, invalid: false })
    await controller.save()
    expect(host.form.getSnapshot().user?.retryPolicy).toEqual({
      mode: 'normal',
      maxRetries: 10,
      retryableCodes: ['EMPTY_RESPONSE', 'INVALID_TOOL_ARGUMENTS', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT'],
      backoff: { initialDelayMs: 2_000, maxDelayMs: 10_000, jitterRatio: 0.2 },
    })

    actions.edit('retryStreamClosed', 'true')
    await controller.save()
    expect(host.mutate).toHaveBeenLastCalledWith([{ op: 'unset', path: ['retryPolicy'] }], 1)
    expect(host.form.getSnapshot().user?.retryPolicy).toBeUndefined()
  })

  it('projects the Host namespace status through loading, ready and unavailable', () => {
    const host = createConfigForm<OpencodeGoSettings>()
    const controller = sectionController(host.form)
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
    const controller = sectionController(host.form)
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

  it('uses WebSocket for missing transport settings and after clearing an HTTP override', async () => {
    const { host, controller, actions, snapshot } = setup({})
    expect(snapshot().transport).toMatchObject({ text: 'websocket', overridden: false })
    actions.edit('transport', 'http')
    await controller.save()
    expect(host.form.getSnapshot().user).toEqual({ transport: 'http' })
    actions.resetField('transport')
    expect(snapshot().transport.text).toBe('websocket')
    await controller.save()
    expect(host.form.getSnapshot().user).toEqual({})
    expect(snapshot().transport).toMatchObject({ text: 'websocket', overridden: false })
  })

  it('applies usage mode immediately and resets transport and usage mode to inherited values while preserving account selection', async () => {
    const value = { apiKeyEnv: 'ACCOUNT_A', usageDisplay: 'always' as const, transport: 'websocket' }
    const { host, controller, actions, snapshot } = setup(value)
    host.publish({ base: { usageDisplay: 'auto', transport: 'http' }, user: value })
    actions.edit('usageDisplay', 'off')
    expect(host.set).toHaveBeenLastCalledWith('usageDisplay', 'off')
    await Promise.resolve()
    actions.edit('transport', 'http')
    expect(host.set).toHaveBeenCalledTimes(1)
    await controller.save()
    expect(host.form.getSnapshot().value).toMatchObject({ apiKeyEnv: 'ACCOUNT_A', usageDisplay: 'off', transport: 'http' })
    actions.resetField('usageDisplay')
    expect(host.unset).toHaveBeenLastCalledWith('usageDisplay')
    await Promise.resolve()
    actions.resetField('transport')
    await controller.save()
    expect(snapshot().usageDisplay.text).toBe('auto')
    expect(snapshot().transport.text).toBe('http')
    expect(host.form.getSnapshot().value?.apiKeyEnv).toBe('ACCOUNT_A')
  })
})

describe('client registration and remote lifecycle', () => {
  function clientHarness({ guardAccountNamespace = false, deferAnalytics = false } = {}) {
    const settings = createConfigForm<OpencodeGoSettings>({})
    const effects: unknown[] = []
    const listeners = new Set<(ref: string) => void>()
    const slotsRegister = vi.fn(() => () => {})
    const slotsInject = vi.fn((_slot: string, install: () => () => void) => {
      const stop = install()
      effects.push(stop)
      return stop
    })
    const localeRegister = vi.fn(() => () => {})
    const deferredAnalytics: Array<() => void> = []
    const analyticsRead = vi.fn(async (query: AnalyticsQuery, _signal?: AbortSignal) => ({ ok: true, value: createAnalyticsReport(query) }))
    const configForms = { get: vi.fn(() => settings.form) }
    const serviceRequests: string[][] = []
    const ctx = {
      ...testHostTheme(),
      configForms,
      inject: (services: string[], install: (ready: unknown) => void) => {
        serviceRequests.push([...services])
        if (!services.every(path => path.split('.').reduce<unknown>((value, key) =>
          value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined, ctx))) return
        if (deferAnalytics && services.includes('remote.opencodeGoAnalytics')) {
          deferredAnalytics.push(() => install(ctx))
          return
        }
        const guarded = new Set<string>()
        if (guardAccountNamespace && !services.includes('remote.opencodeGoAccounts')) guarded.add('opencodeGoAccounts')
        if (guarded.size === 0) {
          install(ctx)
          return
        }
        const remote = new Proxy(ctx.remote, {
          get(target, key, receiver) {
            if (typeof key === 'string' && guarded.has(key)) throw new Error(`cannot get property "remote.${key}" without inject`)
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
        opencodeGoUsage: { read: vi.fn(), readAccount: vi.fn() },
        opencodeGoAccounts: { execute: vi.fn(async () => ({ ok: true, value: 'applied' })) },
        opencodeGoAnalytics: { read: analyticsRead },
        credentials: { describe: vi.fn(async (refs: string[]) => ({ ok: true, value: Object.fromEntries(
      refs.map(ref => [ref, { configured: true, writable: true }]),
    ) })) },
        llm: { discoverModels: vi.fn(async () => ({ ok: true, value: [] })) },
      },
      slots: { inject: slotsInject, register: slotsRegister },
    }
    return { ctx, settings, slotsRegister, slotsInject, localeRegister, configForms, analyticsRead, listeners, serviceRequests, deferredAnalytics,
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
    const iconSeat = registrations.find(([entry]) => entry.name === 'settings.section.icon')
    expect(iconSeat?.[0].id).toBe('opencode-go')
    const [registration, component] = registrations.find(([entry]) => entry.name === 'settings.section')!
    expect(registration.id).toBe('opencode-go')
    expect(registration.label!()).toBe(en.nav)
    expect(registration.inject!().getLocale()).toBe('en')
    expect(component).toBe(OpencodeGoSection)
    expect(harness.listeners.size).toBe(1)
    expect(harness.settings.listenerCount()).toBe(2)
    await harness.dispose()
    expect(harness.listeners.size).toBe(0)
    expect(harness.settings.listenerCount()).toBe(0)
  })

  it('declares only the client services the browser half actually uses', async () => {
    const harness = conversationHarness()
    try {
      expect(clientInject).toEqual(['slots', 'locale', 'remote', 'remote.credentials', 'theme'])
      const nested = [...new Set(harness.serviceRequests.map(services => [...services].sort().join(',')))].sort()
      expect(nested).toEqual([
        'configForms,remote.opencodeGoAccounts,remote.opencodeGoModels,remote.opencodeGoUsage',
        'layout',
        'modelDirectories',
        'remote.opencodeGoAnalytics',
        'remote.opencodeGoSessionUsage',
      ].sort())
      const declared = new Set<string>([...clientInject, ...harness.serviceRequests.flat()])
      const sources = ['index.ts', 'remotes.ts', 'usage/ConversationUsage.tsx', 'settings/controller.ts', 'settings/Section.tsx', 'usage/UsagePill.tsx', 'usage/AnalyticsDialog.tsx', 'theme/host-scheme.ts']
        .map(name => readFileSync(resolve('src/client', name), 'utf8'))
        .map(text => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, ''))
        .join('\n')
      for (const service of declared) {
        expect(sources.split(service).length - 1, `${service} must be read, not only injected`).toBeGreaterThanOrEqual(2)
      }
    } finally { await harness.dispose() }
  })

  it('forwards account-scoped history queries with cancellation through the conversation pill', async () => {
    const harness = conversationHarness()
    const face = harness.props
    const query: AnalyticsQuery = { accountRef: 'ACCOUNT_A', range: '7d' }
    const controller = new AbortController()
    try {
      await expect(face.readAnalytics!(query, controller.signal)).resolves.toMatchObject({ accountRef: 'ACCOUNT_A', period: '7d' })
      expect(harness.analyticsRead).toHaveBeenCalledExactlyOnceWith(query, controller.signal)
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

  it('waits for the common mount and stops using the namespace on disconnect', async () => {
    const mount = Promise.withResolvers<void>()
    let disconnect!: () => void
    const execute = vi.fn(async () => ({ ok: true, value: 'applied' }))
    const readPool = vi.fn(async () => ({ ok: true, value: { accounts: [], eligibleRefs: [], configuredCount: 0, ready: false } }))
    const ctx = { remote: { opencodeGoAccounts: { execute, readPool } },
      effect: (install: () => () => void) => { disconnect = install() }, inject: vi.fn() }
    const remote = createGoRemotes(ctx as never, mount.promise, () => ({}))
    const writing = remote.execute({ kind: 'set-account-enabled', ref: 'ACCOUNT_A', value: true })
    const reading = remote.readPool()
    await Promise.resolve()
    expect(execute).not.toHaveBeenCalled()
    expect(readPool).not.toHaveBeenCalled()
    mount.resolve()
    await expect(writing).resolves.toBe('applied')
    await expect(reading).resolves.toMatchObject({ ok: true, value: { ready: false } })
    disconnect()
    await expect(remote.execute({ kind: 'set-account-enabled', ref: 'ACCOUNT_A', value: false })).resolves.toBe('unknown')
    await expect(remote.readPool()).rejects.toMatchObject({ name: 'AbortError' })
    expect(execute).toHaveBeenCalledExactlyOnceWith({ kind: 'set-account-enabled', ref: 'ACCOUNT_A', value: true })
    expect(readPool).toHaveBeenCalledOnce()
  })
  it('rejects invalid service responses before they enter the UI stores', async () => {
    const harness = conversationHarness()
    const { props } = harness
    try {
      const codec = usageRemote.descriptors.find(row => row.method === 'read')!.result
      if (codec.mode !== 'strict') throw new Error('Expected strict usage codec')
      expect(() => codec.decode!({ rolling: {} })).toThrow('Invalid OpenCode Go usage')
      harness.analyticsRead.mockResolvedValueOnce({ ok: true, value: createAnalyticsReport({ accountRef: 'ACCOUNT_B', range: '7d' }) })
      await expect(props.readAnalytics!({ accountRef: 'ACCOUNT_A', range: '7d' })).rejects.toThrow('identity mismatch')
    } finally { await harness.dispose() }
  })

  it('registers the conversation pill without falling back to profile writes and filters credential invalidations', async () => {
    const harness = clientHarness()
    harness.settings.publish({ value: { accounts: [{ id: 'a', name: 'Primary', apiKeyEnv: 'ACCOUNT_A' }], apiKeyEnv: 'ACCOUNT_A' } })
    const directory = createSnapshotStore<ModelDirectoryState>({
      current: { provider: 'dsh-opencode-go', model: 'alpha' }, routable: true,
      groups: [], failures: [], status: 'ready', error: null,
    })
    const sample = { status: 'ok', percent: 10, resetsAt: '2026-12-01T00:00:00Z' }
    const quota = { rolling: sample, weekly: sample, monthly: sample }
    const read = vi.fn(async () => ({ ok: true, value: quota }))
    Object.assign(harness.ctx, { modelDirectories: { directoryFor: vi.fn(() => ({ store: directory })) } })
    Object.assign(harness.ctx.remote, { session: {}, opencodeGoUsage: { read } })
    apply(harness.ctx as never)
    const registrations = harness.slotsRegister.mock.calls as unknown as Array<[{ id: string; inject: (sessionId: string) => UsagePillProps }]>
    const registration = registrations.find(([entry]) => entry.id === 'opencode-go-usage')![0]
    const face = registration.inject('session-a')
    expect(face.directory).toBe(directory)
    expect(face.settings).toBe(harness.settings.form)
    expect(face.placement).toBeUndefined()
    expect(face.describeCredentials).toBeUndefined()
    expect(face.openSettings).toBeUndefined()
    await expect(face.usageStore.readActive()).resolves.toEqual(quota)
    expect(face.usageStore.getRevision()).toBe(0)
    for (const listener of harness.listeners) listener('SOME_OTHER_KEY')
    expect(face.usageStore.getRevision()).toBe(0)
    for (const listener of harness.listeners) listener('ACCOUNT_A')
    expect(face.usageStore.getRevision()).toBe(1)
    // Only the mounted composer binds a session-local selector.
    expect(face.selectAccount).toBeUndefined()
    expect(harness.ctx.remote.opencodeGoAccounts.execute).not.toHaveBeenCalled()
    expect(harness.listeners.size).toBe(1)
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
    expect(screen.getByTitle(en.usageTitle).querySelector('svg')).toBeTruthy()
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
    await expect(props.readAnalytics!(query)).rejects.toThrow()
    expect(harness.analyticsRead).not.toHaveBeenCalled()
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
    const transport = sessionTransport()
    const { selectSession } = transport.accounts
    Object.assign(harness.ctx, { modelDirectories: { directoryFor: () => ({ store: directory }) } })
    Object.assign(harness.ctx.remote, { $stream: transport.$stream })
    Object.assign(harness.ctx.remote.opencodeGoAccounts, transport.accounts)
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
