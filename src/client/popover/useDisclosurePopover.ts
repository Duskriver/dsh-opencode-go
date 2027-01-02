import { useEffect, useRef } from 'react'
import { isOutsideElements } from './lifecycle.ts'

export function useDisclosurePopover(open: boolean, onClose: () => void, onEscape?: () => boolean | void) {
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const closeRef = useRef(onClose)
  const escapeRef = useRef(onEscape)
  closeRef.current = onClose
  escapeRef.current = onEscape
  useEffect(() => {
    if (!open) return
    let sawPointerDown = false
    let resetTimer: ReturnType<typeof setTimeout> | undefined
    const onOutside = (event: Event): void => {
      if (event.type === 'mousedown' && sawPointerDown) {
        sawPointerDown = false
        clearTimeout(resetTimer)
        return
      }
      if (!isOutsideElements(event, [wrapRef.current, popoverRef.current])) return
      if (event.type === 'pointerdown') {
        sawPointerDown = true
        clearTimeout(resetTimer)
        resetTimer = setTimeout(() => { sawPointerDown = false }, 0)
      }
      closeRef.current()
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.key !== 'Escape') return
      if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return
      event.preventDefault()
      event.stopPropagation()
      if (escapeRef.current) {
        if (escapeRef.current() === true) return
      } else closeRef.current()
      triggerRef.current?.focus()
    }
    document.addEventListener('mousedown', onOutside)
    document.addEventListener('pointerdown', onOutside)
    document.addEventListener('keydown', onKeyDown, { capture: true })
    return () => {
      clearTimeout(resetTimer)
      document.removeEventListener('mousedown', onOutside)
      document.removeEventListener('pointerdown', onOutside)
      document.removeEventListener('keydown', onKeyDown, { capture: true })
    }
  }, [open])
  return { wrapRef, triggerRef, popoverRef }
}
