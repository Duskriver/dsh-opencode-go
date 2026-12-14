import { createElement, type ReactElement } from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installSettingsNavIcon } from '../../src/client/settings/NavIcon.tsx'
import { SETTINGS_SECTION_ICON_SLOT } from '../../src/client/host-slots.ts'

const STYLE_SELECTOR = 'style[data-plugin-css="dsh-opencode-go/settings-nav-icon"]'

function harness(options: { seat: boolean; lateSeat?: boolean }) {
  const registrations: Array<{ options: Record<string, unknown>; component: unknown }> = []
  const cleanups: Array<() => void> = []
  let declaredSeat: (() => unknown) | undefined
  const inject = vi.fn((slot: string, install: () => unknown) => {
    if (slot !== SETTINGS_SECTION_ICON_SLOT) return () => {}
    if (options.seat) return install()
    if (options.lateSeat) { declaredSeat = install; return () => {} }
    return () => {}
  })
  const ctx = {
    effect(install: () => unknown) {
      const result = install()
      if (typeof result === 'function') cleanups.push(result)
      return () => {}
    },
    slots: {
      inject,
      register(entry: Record<string, unknown>, component?: unknown) {
        registrations.push({ options: entry, component })
        const dispose = vi.fn()
        cleanups.push(dispose)
        return dispose
      },
    },
  }
  return {
    ctx,
    inject,
    registrations,
    declareSeat: () => {
      const start = declaredSeat
      declaredSeat = undefined
      const result = start?.()
      if (typeof result === 'function') cleanups.push(result as () => void)
    },
    dispose: () => { for (const stop of cleanups.splice(0).reverse()) stop() },
  }
}

afterEach(() => {
  cleanup()
  document.body.innerHTML = ''
  document.head.querySelectorAll(STYLE_SELECTOR).forEach(tag => { tag.remove() })
})

describe('settings nav glyph: host icon seat', () => {
  it('registers the row mark under the settings section id', () => {
    const host = harness({ seat: true })
    installSettingsNavIcon(host.ctx as never)
    expect(host.registrations).toHaveLength(1)
    expect(host.registrations[0]!.options).toMatchObject({ name: SETTINGS_SECTION_ICON_SLOT, id: 'opencode-go' })
    expect(document.querySelector(STYLE_SELECTOR)).toBeNull()
  })

  it('renders the hand-drawn go mark at the host-provided size', () => {
    const host = harness({ seat: true })
    installSettingsNavIcon(host.ctx as never)
    const component = host.registrations[0]!.component as (owner?: { size?: number }) => ReactElement
    const view = render(createElement(component, { size: 18 }))
    const svg = view.container.querySelector('svg') as SVGElement
    expect(svg.getAttribute('viewBox')).toBe('0 0 24 24')
    expect(svg.getAttribute('width')).toBe('18')
    expect(svg.querySelector('path')!.getAttribute('stroke')).toBe('currentColor')
  })
})

it('waits for a late slot without observing or patching the navigation DOM', () => {
  const host = harness({ seat: false, lateSeat: true })
  const observer = vi.spyOn(MutationObserver.prototype, 'observe')
  try {
    installSettingsNavIcon(host.ctx as never)
    expect(host.registrations).toHaveLength(0)
    expect(observer).not.toHaveBeenCalled()
    host.declareSeat()
    expect(host.registrations).toHaveLength(1)
    expect(document.querySelector(STYLE_SELECTOR)).toBeNull()
  } finally {
    observer.mockRestore()
    host.dispose()
  }
})
