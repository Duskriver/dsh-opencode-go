import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { ModelsSettings } from '../../src/client/settings/Models.tsx'
import { en } from '../../src/client/i18n/index.ts'
import type { GoModel } from '../../src/shared/contracts.ts'
import { modelsOf, openFilterSortMenu, sectionActions, sectionStateOf, translator } from '../support/client.ts'

const sampleModels: GoModel[] = [
  { id: 'alpha', name: 'Alpha', contextWindow: 128_000 },
  { id: 'beta', name: 'Beta', contextWindow: 256_000 },
]

function domRect(left: number, top: number, width: number, height: number): DOMRect {
  return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) } as DOMRect
}

function mockPopoverLayout(initial: { vw: number; vh: number; left: number; top: number; popoverHeight: number }) {
  vi.stubGlobal('innerWidth', initial.vw)
  vi.stubGlobal('innerHeight', initial.vh)
  const layout = { trigger: domRect(initial.left, initial.top, 28, 28), popoverHeight: initial.popoverHeight }
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.getAttribute('aria-controls')?.startsWith('opencode-go-model-filter-menu-')) return layout.trigger
    if (this.id.startsWith('opencode-go-model-filter-menu-')) return domRect(0, 0, 210, layout.popoverHeight)
    return domRect(0, 0, 0, 0)
  })
  return layout
}

function renderModels({ entries = sampleModels, surface = 'settings' }: {
  entries?: readonly GoModel[]
  surface?: 'settings' | 'page'
} = {}) {
  const actions = sectionActions()
  const state = sectionStateOf({ models: modelsOf(entries) })
  return render(
    <ModelsSettings state={state} t={translator('en')} disabled={false} surface={surface}
      setAutoEnableNewModels={actions.setAutoEnableNewModels}
      setModelEnabled={actions.setModelEnabled}
      setModelDefaultEffort={actions.setModelDefaultEffort}
      setModelContextWindow={actions.setModelContextWindow}
      loadModels={actions.loadModels} />,
  )
}

const filterMenu = () => screen.queryByRole('group', { name: en.modelsFilterSortLabel })

describe('model filter portal popover', () => {
  it('escapes overflow containers via document.body, clamps to narrow viewports, and handles inside/outside/Escape', () => {
    const layout = mockPopoverLayout({ vw: 360, vh: 220, left: 310, top: 40, popoverHeight: 340 })
    renderModels()
    const trigger = screen.getByRole('button', { name: en.modelsFilterSortLabel })
    const filterMenuId = trigger.getAttribute('aria-controls')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(filterMenuId).toMatch(/^opencode-go-model-filter-menu-/)
    expect(trigger.hasAttribute('aria-haspopup')).toBe(false)

    openFilterSortMenu()
    const popover = filterMenu() as HTMLElement
    expect(popover).toBeTruthy()
    expect(popover.parentElement).toBe(document.body)
    expect(document.getElementById(trigger.getAttribute('aria-controls')!)).toBe(popover)
    expect(document.querySelector('[class*="modelLayout"]')?.contains(popover)).toBe(false)
    expect(document.querySelector('[class*="groupCard"]')?.contains(popover)).toBe(false)
    expect(popover.style.getPropertyValue('--go-surface')).toBeTruthy()
    expect(popover.style.getPropertyValue('--go-font-size')).toBeTruthy()
    expect(popover.style.left).toBe('128px')
    expect(popover.style.top).toBe('74px')
    expect(popover.style.width).toBe('210px')
    expect(popover.style.maxHeight).toBe('134px')
    expect(parseFloat(popover.style.top) + parseFloat(popover.style.maxHeight)).toBeLessThanOrEqual(window.innerHeight - 12)

    fireEvent.mouseDown(popover)
    fireEvent.pointerDown(popover)
    expect(filterMenu()).toBe(popover)

    // Filtering down to an empty list must keep the portaled popover open and attached to the body.
    fireEvent.click(within(popover).getByRole('button', { name: `${en.filterNew} 0` }))
    expect(screen.getByText(en.limitsNoFilterMatches)).toBeTruthy()
    expect(filterMenu()).toBe(popover)
    expect(popover.parentElement).toBe(document.body)

    fireEvent.mouseDown(document.body)
    expect(filterMenu()).toBeNull()
    expect(trigger.getAttribute('aria-expanded')).toBe('false')

    openFilterSortMenu()
    fireEvent.pointerDown(document.body)
    expect(filterMenu()).toBeNull()

    openFilterSortMenu()
    fireEvent.keyDown(within(filterMenu() as HTMLElement).getAllByRole('button')[0]!, { key: 'Escape' })
    expect(filterMenu()).toBeNull()
    expect(document.activeElement).toBe(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(trigger.getAttribute('aria-controls')).toBe(filterMenuId)

    // Repositions on window resize/scroll while open.
    layout.trigger = domRect(200, 300, 28, 28)
    layout.popoverHeight = 240
    vi.stubGlobal('innerHeight', 600)
    openFilterSortMenu()
    fireEvent.resize(window)
    const reopened = filterMenu() as HTMLElement
    expect(reopened.style.left).toBe('18px')
    expect(reopened.style.top).toBe('334px')
  })

  it('flips above the trigger inside a short page-surface window with an empty catalog', () => {
    mockPopoverLayout({ vw: 420, vh: 240, left: 380, top: 190, popoverHeight: 360 })
    renderModels({ entries: [], surface: 'page' })
    expect(document.querySelector('[data-surface="page"]')).toBeTruthy()
    openFilterSortMenu()
    const popover = filterMenu() as HTMLElement
    expect(popover.parentElement).toBe(document.body)
    expect(popover.className).toContain('filterPopover')
    expect(popover.style.left).toBe('198px')
    expect(popover.style.top).toBe('12px')
    expect(popover.style.maxHeight).toBe('172px')
    expect(parseFloat(popover.style.left) + parseFloat(popover.style.width)).toBeLessThanOrEqual(420 - 12)
    expect(parseFloat(popover.style.top) + parseFloat(popover.style.maxHeight)).toBeLessThanOrEqual(240 - 12)
    // Even with no result list, the popover is never a descendant of the clipping card/layout.
    expect(document.querySelector('[class*="groupCard"]')?.contains(popover)).toBe(false)
  })

  it('reuses SettingsGroup header slots and exposes group semantics on ManageControl', () => {
    renderModels()
    const section = document.getElementById('opencode-go-models')!
    const head = section.firstElementChild as HTMLElement
    expect(within(head).getByRole('heading', { level: 3, name: en.modelsGoTab })).toBeTruthy()
    expect(within(head).getByRole('button', { name: en.modelsRefresh })).toBeTruthy()

    const manage = screen.getByRole('button', { name: en.modelManageMenuLabel })
    expect(manage.hasAttribute('aria-haspopup')).toBe(false)
    expect(manage.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(manage)
    const menu = document.getElementById(manage.getAttribute('aria-controls')!)!
    expect(menu.getAttribute('role')).toBe('group')
    expect(within(menu).getByRole('switch', { name: en.autoEnableNewModels })).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(manage.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(manage)
  })

  it('scopes DOM IDs across concurrently mounted ModelsSettings instances without duplicates', () => {
    const actions = sectionActions()
    const state = sectionStateOf({ models: modelsOf(sampleModels) })
    const view = render(
      <>
        <ModelsSettings state={state} t={translator('en')} disabled={false}
          setAutoEnableNewModels={actions.setAutoEnableNewModels}
          setModelEnabled={actions.setModelEnabled}
          setModelDefaultEffort={actions.setModelDefaultEffort}
          setModelContextWindow={actions.setModelContextWindow}
          loadModels={actions.loadModels} />
        <ModelsSettings state={state} t={translator('en')} disabled={false}
          setAutoEnableNewModels={actions.setAutoEnableNewModels}
          setModelEnabled={actions.setModelEnabled}
          setModelDefaultEffort={actions.setModelDefaultEffort}
          setModelContextWindow={actions.setModelContextWindow}
          loadModels={actions.loadModels} />
      </>,
    )
    const manageButtons = view.getAllByRole('button', { name: en.modelManageMenuLabel })
    const filterButtons = view.getAllByRole('button', { name: en.modelsFilterSortLabel })
    for (const button of [...manageButtons, ...filterButtons]) fireEvent.click(button)
    expect(manageButtons).toHaveLength(2)
    expect(filterButtons).toHaveLength(2)
    expect(manageButtons[0]!.getAttribute('aria-controls')).not.toBe(manageButtons[1]!.getAttribute('aria-controls'))
    expect(filterButtons[0]!.getAttribute('aria-controls')).not.toBe(filterButtons[1]!.getAttribute('aria-controls'))

    const seen = new Set<string>()
    for (const el of document.querySelectorAll('[id]')) {
      if (el.id === 'opencode-go-models') continue
      expect(seen.has(el.id), `duplicate id: ${el.id}`).toBe(false)
      seen.add(el.id)
    }
  })
})
