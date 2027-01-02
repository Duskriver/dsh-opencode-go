import { cleanup, fireEvent, render } from '@testing-library/react'
import { createPortal } from 'react-dom'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useDisclosurePopover } from '../../src/client/popover/useDisclosurePopover.ts'
import { isOutsideElements, observePopoverPosition } from '../../src/client/popover/lifecycle.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function DisclosureFixture({ onClose, onEscape }: { onClose: () => void; onEscape?: () => boolean | void }) {
  const [open, setOpen] = useState(true)
  const close = () => { onClose(); setOpen(false) }
  const refs = useDisclosurePopover(open, close, onEscape)
  return <div>
    <div ref={refs.wrapRef}><button ref={refs.triggerRef} type="button">trigger</button></div>
    <button type="button" data-testid="outside">outside</button>
    {open ? createPortal(<div ref={refs.popoverRef}><button type="button">inside portal</button></div>, document.body) : null}
  </div>
}

describe('useDisclosurePopover (shared)', () => {
  it('closes on outside mousedown/pointerdown but not inside wrapper or portal popover', () => {
    const onClose = vi.fn()
    const view = render(<DisclosureFixture onClose={onClose} />)
    fireEvent.mouseDown(view.getByText('trigger'))
    fireEvent.pointerDown(view.getByText('inside portal'))
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.pointerDown(view.getByTestId('outside'))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('deduplicates back-to-back pointerdown and mousedown outside events into a single onClose call', () => {
    const onClose = vi.fn()
    function ControlledFixture() {
      const refs = useDisclosurePopover(true, onClose)
      return <div>
        <div ref={refs.wrapRef}><button ref={refs.triggerRef} type="button">trigger</button></div>
        <button type="button" data-testid="outside">outside</button>
      </div>
    }
    const view = render(<ControlledFixture />)
    const outside = view.getByTestId('outside')
    outside.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    outside.dispatchEvent(new Event('mousedown', { bubbles: true }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('handles Escape on capture, restores trigger focus, and respects modifiers, defaultPrevented, and onEscape', () => {
    const onClose = vi.fn()
    const view = render(<DisclosureFixture onClose={onClose} />)
    fireEvent.keyDown(document.body, { key: 'Escape', ctrlKey: true })
    expect(onClose).not.toHaveBeenCalled()

    const prevented = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    prevented.preventDefault()
    document.dispatchEvent(prevented)
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(view.getByText('trigger'))
  })

  it('delegates Escape to onEscape without auto-closing unless hook default applies', () => {
    const onClose = vi.fn()
    const onEscape = vi.fn(() => true)
    const view = render(<DisclosureFixture onClose={onClose} onEscape={onEscape} />)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(onEscape).toHaveBeenCalledTimes(1)
    expect(onClose).not.toHaveBeenCalled()
    expect(document.activeElement).not.toBe(view.getByText('trigger'))
  })
})

describe('observePopoverPosition and isOutsideElements', () => {
  it('positions immediately, tracks resize and scroll, ignores inner scroll when configured, and cleans up', () => {
    const observed: Element[] = []
    const disconnect = vi.fn()
    class MockResizeObserver {
      cb: ResizeObserverCallback
      constructor(cb: ResizeObserverCallback) { this.cb = cb }
      observe(el: Element) { observed.push(el) }
      unobserve() {}
      disconnect() { disconnect() }
    }
    vi.stubGlobal('ResizeObserver', MockResizeObserver)
    const trigger = document.createElement('div')
    const inner = document.createElement('div')
    const scrollBox = document.createElement('div')
    scrollBox.appendChild(inner)
    document.body.append(trigger, scrollBox)
    const place = vi.fn()
    const targetRef = { current: trigger }
    const cleanupFn = observePopoverPosition(place, {
      targets: [targetRef],
      ignoreScrollInside: () => scrollBox,
    })
    expect(place).toHaveBeenCalledTimes(1)
    expect(observed).toEqual([trigger])

    fireEvent(window, new Event('resize'))
    expect(place).toHaveBeenCalledTimes(2)
    fireEvent.scroll(inner)
    expect(place).toHaveBeenCalledTimes(2)
    fireEvent.scroll(document.body)
    expect(place).toHaveBeenCalledTimes(3)

    cleanupFn()
    expect(disconnect).toHaveBeenCalledTimes(1)
    fireEvent(window, new Event('resize'))
    fireEvent.scroll(document.body)
    expect(place).toHaveBeenCalledTimes(3)
    trigger.remove()
    scrollBox.remove()
  })

  it('identifies outside events against multiple nodes including portals and null slots', () => {
    const a = document.createElement('div')
    const b = document.createElement('div')
    const child = document.createElement('span')
    b.appendChild(child)
    document.body.append(a, b)
    const insideEvent = { target: child } as unknown as Event
    expect(isOutsideElements(insideEvent, [a, b, null])).toBe(false)
    expect(isOutsideElements(insideEvent, [a, null])).toBe(true)
    expect(isOutsideElements({ target: null } as unknown as Event, [a, b])).toBe(false)
    expect(isOutsideElements({ target: {} } as unknown as Event, [a, b])).toBe(false)
    a.remove()
    b.remove()
  })
})
