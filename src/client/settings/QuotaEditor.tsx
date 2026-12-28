import {
  Fragment, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState,
  type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode,
} from 'react'
import { groups, layoutOf, parseModules, type ModuleId, type Group, type Layout } from '../../shared/quota-layout.ts'
import { SIDEBAR_QUOTA_STYLES, type AnalyticsRange, type SidebarQuotaStyle } from '../../shared/contracts.ts'
import { GoRowIcon } from '../GoMark.tsx'
import type { Translate, OpencodeGoKey } from '../i18n/index.ts'
import { ChartIcon, ChevronRight, FloatIcon, formatTranslated, RefreshIcon } from '../usage/usage-shared.tsx'
import { ForecastPanel, NavigationIcon, PoolVisual, QuotaVisual, SidebarPageTabs, SidebarQuickTabs, SidebarTrend, type TrendMetric } from '../usage/SidebarQuotaCard.tsx'
import selectCss from '../Select.module.css'
import card from '../usage/SidebarQuota.module.css'
import css from './QuotaEditor.module.css'

type Page = Layout['pages'][number]
type PresetKey = keyof typeof presets
type PreviewWidth = 'narrow' | 'default' | 'wide'

type Snapshot = {
  ids: ModuleId[]
  style: SidebarQuotaStyle
  selected: ModuleId
  tab?: Page
}

type DragMarker = {
  x: number
  y: number
  w: number
  h: number
  axis: 'x' | 'y'
}

type DragVisual = {
  id: ModuleId
  group: Group
  dx: number
  dy: number
  marker?: DragMarker
}

type DragSession = {
  id: ModuleId
  group: Group
  axis: 'x' | 'y'
  pointerId: number
  startX: number
  startY: number
  itemEl: HTMLElement
  containerEl: HTMLElement
  active: boolean
  insertBeforeId?: ModuleId | null
}

const presets = {
  standard: [],
  quotaOnly: ['quota', 'tabs', 'content'],
  pool: ['account', 'refresh', 'console', 'quota', 'tabs', 'content', 'pool'],
  trendOnly: ['account', 'refresh', 'trend', 'tabs', 'content'],
} satisfies Record<string, ModuleId[]>

const PREVIEW_WIDTHS: Record<PreviewWidth, number> = {
  narrow: 260,
  default: 320,
  wide: 380,
}

const DRAG_THRESHOLD_PX = 5

function example(percent: number, hours: number) {
  return { status: 'ok' as const, percent, resetsAt: new Date(Date.now() + hours * 3600000).toISOString() }
}

function sameIds(a: readonly ModuleId[], b: readonly ModuleId[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index])
}

function matchingPreset(ids: readonly ModuleId[]): PresetKey | undefined {
  for (const key of Object.keys(presets) as PresetKey[]) {
    if (sameIds(ids, presets[key])) return key
  }
  return undefined
}

function groupOf(id: ModuleId): Group {
  if (groups.tools.some(k => k === id)) return 'tools'
  if (groups.pages.some(k => k === id)) return 'pages'
  return 'blocks'
}

function reducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function isOutsideDialog(dialog: HTMLDialogElement, clientX: number, clientY: number): boolean {
  const rect = dialog.getBoundingClientRect()
  if (rect.width === 0 && rect.height === 0) return false
  return clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom
}

function supportsNativeClosedBy(): boolean {
  return typeof HTMLDialogElement !== 'undefined' && 'closedBy' in HTMLDialogElement.prototype
}

function ExampleTrend({ style, t }: { style: SidebarQuotaStyle; t: (key: string) => string }) {
  const [range, setRange] = useState<AnalyticsRange>('7d')
  const [metric, setMetric] = useState<TrendMetric>('tokens')
  const report = useMemo(() => {
    const length = range === '7d' ? 7 : 30
    const now = Date.now()
    return {
      byDay: Array.from({ length }, (_, i) => {
        const day = new Date(now - (length - 1 - i) * 86400000).toISOString().slice(0, 10)
        const requests = 20 + i * 37 % 63
        return { day, requests: String(requests), tokens: String(requests * (7000 + i * 37)), costMicroCents: String(requests * 2300000) }
      }),
    }
  }, [range])
  return <div className={card.sidebarStage} data-auto="trend">
    <SidebarTrend report={report} failure={null} loading={false} range={range} metric={metric}
      onRange={setRange} onMetric={setMetric} onRetry={() => {}} style={style} t={t} />
  </div>
}

function StyleWireframe({ style }: { style: SidebarQuotaStyle }) {
  if (style === 'segmented') {
    return <svg viewBox="0 0 56 36" aria-hidden="true">
      <rect x="4" y="5" width="48" height="4.5" rx="2" className={css.wireTrack} />
      <rect x="4" y="5" width="18" height="4.5" rx="2" className={css.wireFill} />
      <rect x="4" y="15.5" width="48" height="4.5" rx="2" className={css.wireTrack} />
      <rect x="4" y="15.5" width="33" height="4.5" rx="2" className={css.wireFill} />
      <rect x="4" y="26" width="48" height="4.5" rx="2" className={css.wireTrack} />
      <rect x="4" y="26" width="25" height="4.5" rx="2" className={css.wireFill} />
    </svg>
  }
  if (style === 'gauge') {
    return <svg viewBox="0 0 56 36" aria-hidden="true">
      <circle cx="16" cy="18" r="10.5" className={css.wireRingTrack} />
      <circle cx="16" cy="18" r="10.5" className={css.wireRingArc} strokeDasharray="40 26" strokeDashoffset="16" />
      <rect x="33" y="10" width="19" height="4" rx="2" className={css.wireTrack} />
      <rect x="33" y="10" width="12" height="4" rx="2" className={css.wireFill} />
      <rect x="33" y="21" width="19" height="4" rx="2" className={css.wireTrack} />
      <rect x="33" y="21" width="8" height="4" rx="2" className={css.wireFill} />
    </svg>
  }
  return <svg viewBox="0 0 56 36" aria-hidden="true">
    <rect x="4" y="6" width="9" height="3.5" rx="1.5" className={css.wireMuted} />
    <rect x="16" y="6" width="36" height="3.5" rx="1.5" className={css.wireTrack} />
    <rect x="16" y="6" width="22" height="3.5" rx="1.5" className={css.wireFill} />
    <rect x="4" y="16" width="9" height="3.5" rx="1.5" className={css.wireMuted} />
    <rect x="16" y="16" width="36" height="3.5" rx="1.5" className={css.wireTrack} />
    <rect x="16" y="16" width="15" height="3.5" rx="1.5" className={css.wireFill} />
    <rect x="4" y="26" width="9" height="3.5" rx="1.5" className={css.wireMuted} />
    <rect x="16" y="26" width="36" height="3.5" rx="1.5" className={css.wireTrack} />
    <rect x="16" y="26" width="28" height="3.5" rx="1.5" className={css.wireFill} />
  </svg>
}

function GripIcon() {
  return <svg className={css.gripIcon} viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
    <circle cx="4" cy="2.5" r="1" />
    <circle cx="8" cy="2.5" r="1" />
    <circle cx="4" cy="6" r="1" />
    <circle cx="8" cy="6" r="1" />
    <circle cx="4" cy="9.5" r="1" />
    <circle cx="8" cy="9.5" r="1" />
  </svg>
}

function CustomizeIcon() {
  return <svg className={css.launchIcon} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="2.25" y="2.25" width="4.75" height="4.75" rx="1" />
    <rect x="9" y="2.25" width="4.75" height="4.75" rx="1" />
    <rect x="2.25" y="9" width="11.5" height="4.75" rx="1" />
  </svg>
}

type EditorProps = {
  t: Translate
  style: SidebarQuotaStyle
  text: string
  disabled: boolean
  failed: boolean
  onEdit: (field: 'sidebarQuotaModules' | 'sidebarQuotaStyle', text: string) => void
}

export function QuotaEditor({ enabled, ...props }: EditorProps & { enabled: boolean }) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const [open, setOpen] = useState(false)
  const pressedOutsideRef = useRef(false)
  const draggingInsideRef = useRef(false)
  const { t, disabled, style, text } = props

  const ids = parseModules(text) ?? []
  const preset = matchingPreset(ids)
  const layoutSummary = preset ? t(`editor_${preset}`) : t('editor_custom')

  const openEditor = useCallback(() => {
    if (disabled) return
    setOpen(true)
    dialogRef.current?.showModal()
  }, [disabled])

  const closeEditor = useCallback(() => {
    dialogRef.current?.close()
  }, [])

  const closedByProps = { closedby: 'any' } as Record<string, string>

  return <div className={css.summary}>
    <div className={css.heading}>
      <div className={css.headingMeta}>
        <span>{t(enabled ? 'editor_current' : 'editor_title')}</span>
        <span className={css.summaryPill}>
          {t(`sidebarQuotaStyle_${style}`)} · {layoutSummary}
        </span>
      </div>
      <button type="button" className={css.launch} disabled={disabled} aria-haspopup="dialog"
        onClick={openEditor}>
        <CustomizeIcon />
        <span>{t('editor_customize')}</span>
      </button>
    </div>
    {enabled && <div className={css.current} data-disabled={disabled ? 'true' : undefined}
      onClick={disabled ? undefined : openEditor}>
      <div className={css.currentCard} inert aria-hidden="true">
        <EditorContent {...props} readOnly />
      </div>
      {!disabled && <span className={css.currentBadge} aria-hidden="true">{t('editor_clickToEdit')}</span>}
    </div>}
    <dialog ref={dialogRef} className={css.dialog} aria-label={t('editor_title')}
      {...closedByProps}
      onClose={() => {
        pressedOutsideRef.current = false
        draggingInsideRef.current = false
        setOpen(false)
      }}
      onCancel={event => {
        if (draggingInsideRef.current) {
          event.preventDefault()
        }
      }}
      onPointerDown={event => {
        if (supportsNativeClosedBy()) return
        const dialog = dialogRef.current
        pressedOutsideRef.current = dialog !== null && isOutsideDialog(dialog, event.clientX, event.clientY)
      }}
      onPointerUp={event => {
        if (supportsNativeClosedBy()) return
        const dialog = dialogRef.current
        if (pressedOutsideRef.current && dialog !== null && isOutsideDialog(dialog, event.clientX, event.clientY)) {
          dialog.close()
        }
        pressedOutsideRef.current = false
      }}>
      {open && <EditorContent {...props} close={closeEditor}
        onDragActiveChange={active => { draggingInsideRef.current = active }} />}
    </dialog>
  </div>
}

function EditorContent({ t, style, text, disabled, failed, onEdit, readOnly = false, close, onDragActiveChange }: EditorProps & {
  readOnly?: boolean
  close?: () => void
  onDragActiveChange?: (active: boolean) => void
}) {
  const [preview, setPreview] = useState(readOnly)
  const [previewWidth, setPreviewWidth] = useState<PreviewWidth>('default')
  const [selected, select] = useState<ModuleId>('content')
  const [tab, setTab] = useState<Page>()
  const [history, setHistory] = useState<Snapshot[]>([])
  const [future, setFuture] = useState<Snapshot[]>([])
  const [hoveredId, setHoveredId] = useState<ModuleId>()
  const [announcement, setAnnouncement] = useState('')
  const [dragVisual, setDragVisual] = useState<DragVisual | null>(null)

  const uid = useId()
  const shellRef = useRef<HTMLDivElement>(null)
  const canvasCardRef = useRef<HTMLDivElement>(null)
  const dragSessionRef = useRef<DragSession | null>(null)
  const suppressClickRef = useRef(false)
  const flipRectsRef = useRef<Map<string, DOMRect>>(new Map())
  const moveBackRef = useRef<HTMLButtonElement>(null)
  const moveForwardRef = useRef<HTMLButtonElement>(null)
  const announceTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const ids = parseModules(text) ?? []
  const { tools, pages, blocks } = layoutOf(ids, style === 'gauge')
  const page = tab && pages.includes(tab) ? tab : pages[0]
  const usage = useMemo(() => ({
    rolling: example(12, 4),
    weekly: example(28, 136),
    monthly: example(45, 96),
  }), [])

  const label = useCallback((id: ModuleId | Group) => t(`editor_${id}`), [t])
  const translate = useCallback((key: string, params?: Record<string, unknown>) => t(key as OpencodeGoKey, params), [t])
  const active = useCallback((id: ModuleId) => tools.includes(id as Layout['tools'][number])
    || pages.includes(id as Page)
    || blocks.includes(id as Layout['blocks'][number]), [tools, pages, blocks])

  const selectedGroup = groupOf(selected)
  const quickTabs = !ids.length && style === 'compact' && preview
  const visibleBlocks = blocks.filter(id => {
    if (id === 'tabs') return pages.length === 2 && !quickTabs
    if (id === 'content') return !!page
    return page !== 'trend' || id === 'dashboard'
  })
  const visible = useCallback((group: Group): ModuleId[] => (
    group === 'tools' ? tools : group === 'pages' ? pages : visibleBlocks
  ), [tools, pages, visibleBlocks])

  const order = visible(selectedGroup)
  const index = order.indexOf(selected)
  const activePreset = matchingPreset(ids)
  const isDefaultState = ids.length === 0 && style === 'segmented'
  const layoutKey = `${style}|${page ?? ''}|${tools.join(',')}|${pages.join(',')}|${visibleBlocks.join(',')}`

  const announce = useCallback((message: string) => {
    if (announceTimerRef.current !== undefined) clearTimeout(announceTimerRef.current)
    setAnnouncement('')
    announceTimerRef.current = setTimeout(() => {
      setAnnouncement(message)
    }, 30)
  }, [])

  useEffect(() => () => {
    if (announceTimerRef.current !== undefined) clearTimeout(announceTimerRef.current)
  }, [])

  const captureFlipRects = useCallback(() => {
    if (reducedMotion()) {
      flipRectsRef.current.clear()
      return
    }
    const cardEl = canvasCardRef.current
    if (!cardEl) return
    const map = new Map<string, DOMRect>()
    for (const node of cardEl.querySelectorAll<HTMLElement>('[data-drag-item]')) {
      const id = node.dataset.dragItem
      if (id) map.set(id, node.getBoundingClientRect())
    }
    flipRectsRef.current = map
  }, [])

  useLayoutEffect(() => {
    const previous = flipRectsRef.current
    if (!previous.size || reducedMotion()) {
      previous.clear()
      return
    }
    const cardEl = canvasCardRef.current
    if (!cardEl) {
      previous.clear()
      return
    }
    for (const node of cardEl.querySelectorAll<HTMLElement>('[data-drag-item]')) {
      const id = node.dataset.dragItem
      if (!id) continue
      const before = previous.get(id)
      if (!before) continue
      const after = node.getBoundingClientRect()
      const dx = before.left - after.left
      const dy = before.top - after.top
      if ((Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) && typeof node.animate === 'function') {
        node.animate(
          [{ translate: `${dx}px ${dy}px` }, { translate: '0 0' }],
          { duration: 190, easing: 'cubic-bezier(0.2, 0, 0, 1)' },
        )
      }
    }
    previous.clear()
  }, [layoutKey])

  const commit = useCallback((
    next: ModuleId[],
    nextStyle = style,
    mode: 'edit' | 'undo' | 'redo' = 'edit',
  ) => {
    const changed = JSON.stringify(next) !== JSON.stringify(ids)
    if (disabled || (!changed && nextStyle === style)) return
    const snapshot: Snapshot = { ids, style, selected, tab }
    if (mode === 'edit') {
      setHistory(old => [...old.slice(-39), snapshot])
      setFuture([])
    } else if (mode === 'undo') {
      setHistory(old => old.slice(0, -1))
      setFuture(old => [...old.slice(-39), snapshot])
    } else {
      setFuture(old => old.slice(0, -1))
      setHistory(old => [...old.slice(-39), snapshot])
    }
    if (changed) onEdit('sidebarQuotaModules', JSON.stringify(next))
    if (nextStyle !== style) onEdit('sidebarQuotaStyle', nextStyle)
  }, [disabled, ids, onEdit, selected, style, tab])

  const undo = useCallback(() => {
    const previous = history.at(-1)
    if (!previous || disabled) return
    captureFlipRects()
    commit(previous.ids, previous.style, 'undo')
    select(previous.selected)
    setTab(previous.tab)
    announce(t('editor_announcedUndo'))
  }, [announce, captureFlipRects, commit, disabled, history, t])

  const redo = useCallback(() => {
    const next = future.at(-1)
    if (!next || disabled) return
    captureFlipRects()
    commit(next.ids, next.style, 'redo')
    select(next.selected)
    setTab(next.tab)
    announce(t('editor_announcedRedo'))
  }, [announce, captureFlipRects, commit, disabled, future, t])

  const toggle = useCallback((id: ModuleId) => {
    if (disabled) return
    const group = groupOf(id)
    const next: ModuleId[] = [...tools, ...pages, ...blocks]
    captureFlipRects()
    if (active(id)) {
      const idx = next.indexOf(id)
      if (idx >= 0) next.splice(idx, 1)
      if (selected === id) {
        const remaining = visible(group).filter(item => item !== id)
        select(remaining[0] ?? 'content')
      }
      announce(formatTranslated(translate, 'editor_announcedRemoved', { name: label(id) }))
    } else {
      const position = group === 'tools' ? tools.length : group === 'pages' ? tools.length + pages.length
        : next.includes('dashboard') ? next.indexOf('dashboard') : next.length
      next.splice(position, 0, id)
      select(id)
      if (id === 'trend' || id === 'quota') setTab(id)
      if (id === 'pool' || id === 'forecast') setTab('quota')
      announce(formatTranslated(translate, 'editor_announcedAdded', { name: label(id) }))
    }
    commit(next)
  }, [active, announce, blocks, captureFlipRects, commit, disabled, label, pages, selected, tools, translate, visible])

  const moveToSlot = useCallback((from: ModuleId, group: Group, insertBeforeId: ModuleId | null) => {
    const groupOrder = visible(group)
    const fromIndex = groupOrder.indexOf(from)
    if (fromIndex < 0) return
    const next = [...tools, ...pages, ...blocks]
    const fullFromIndex = next.indexOf(from)
    if (fullFromIndex < 0) return
    captureFlipRects()
    next.splice(fullFromIndex, 1)
    if (insertBeforeId !== null) {
      const targetIndex = next.indexOf(insertBeforeId)
      if (targetIndex < 0) return
      next.splice(targetIndex, 0, from)
    } else {
      const remainingVisible = groupOrder.filter(item => item !== from)
      const lastVisible = remainingVisible.at(-1)
      const lastIndex = lastVisible ? next.indexOf(lastVisible) : -1
      if (lastIndex < 0) next.push(from)
      else next.splice(lastIndex + 1, 0, from)
    }
    select(from)
    if (from === 'quota' || from === 'trend') setTab(from)
    commit(next)
    const nextVisible = next.filter(item => groupOrder.includes(item))
    const newPosition = nextVisible.indexOf(from) + 1
    announce(formatTranslated(translate, 'editor_announcedMoved', { name: label(from), index: newPosition, total: nextVisible.length }))
  }, [announce, blocks, captureFlipRects, commit, label, pages, tools, translate, visible])

  const moveByDelta = useCallback((id: ModuleId, delta: -1 | 1, focusFollow?: 'back' | 'forward') => {
    const group = groupOf(id)
    const groupOrder = visible(group)
    const currentIndex = groupOrder.indexOf(id)
    const nextIndex = currentIndex + delta
    if (currentIndex < 0 || nextIndex < 0 || nextIndex >= groupOrder.length) return
    const insertBeforeId: ModuleId | null = delta < 0
      ? groupOrder[nextIndex]!
      : (groupOrder[nextIndex + 1] ?? null)
    moveToSlot(id, group, insertBeforeId)
    if (focusFollow === 'back' && nextIndex === 0) {
      requestAnimationFrame(() => moveForwardRef.current?.focus({ preventScroll: true }))
    } else if (focusFollow === 'forward' && nextIndex === groupOrder.length - 1) {
      requestAnimationFrame(() => moveBackRef.current?.focus({ preventScroll: true }))
    }
  }, [moveToSlot, visible])

  const endDrag = useCallback((commitDrop: boolean, cancelled = false) => {
    const session = dragSessionRef.current
    if (!session) return
    dragSessionRef.current = null
    if (session.active) {
      onDragActiveChange?.(false)
      if (typeof session.itemEl.hasPointerCapture === 'function' && session.itemEl.hasPointerCapture(session.pointerId)) {
        try { session.itemEl.releasePointerCapture(session.pointerId) } catch { /* ignore */ }
      }
      if (commitDrop && session.insertBeforeId !== undefined) {
        moveToSlot(session.id, session.group, session.insertBeforeId)
      } else if (cancelled) {
        announce(t('editor_announcedCancelled'))
      }
      suppressClickRef.current = true
      setTimeout(() => { suppressClickRef.current = false }, 0)
    }
    setDragVisual(null)
  }, [announce, moveToSlot, onDragActiveChange, t])

  const updateDragPosition = useCallback((clientX: number, clientY: number) => {
    const session = dragSessionRef.current
    if (!session) return
    const dx = clientX - session.startX
    const dy = clientY - session.startY
    if (!session.active) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return
      session.active = true
      onDragActiveChange?.(true)
      select(session.id)
      if (typeof session.itemEl.setPointerCapture === 'function') {
        try { session.itemEl.setPointerCapture(session.pointerId) } catch { /* ignore */ }
      }
    }

    const siblingNodes = Array.from(session.containerEl.querySelectorAll<HTMLElement>(`[data-drag-item][data-drag-group="${session.group}"]`))
    const items = siblingNodes
      .map(el => ({ el, id: el.dataset.dragItem as ModuleId | undefined, rect: el.getBoundingClientRect() }))
      .filter((entry): entry is { el: HTMLElement; id: ModuleId; rect: DOMRect } => Boolean(entry.id))
    const fromIndex = items.findIndex(item => item.id === session.id)
    if (fromIndex < 0 || items.length <= 1) {
      session.insertBeforeId = undefined
      setDragVisual({ id: session.id, group: session.group, dx, dy })
      return
    }

    const containerRect = session.containerEl.getBoundingClientRect()
    const rtl = session.axis === 'x' && getComputedStyle(session.containerEl).direction === 'rtl'
    const pos = session.axis === 'y'
      ? Math.max(containerRect.top, Math.min(containerRect.bottom, clientY))
      : Math.max(containerRect.left, Math.min(containerRect.right, clientX))

    let rawSlot = items.length
    for (let i = 0; i < items.length; i++) {
      const rect = items[i]!.rect
      const midpoint = session.axis === 'y' ? rect.top + rect.height / 2 : rect.left + rect.width / 2
      if (rtl ? pos > midpoint : pos < midpoint) {
        rawSlot = i
        break
      }
    }

    const isNoOp = rawSlot === fromIndex || rawSlot === fromIndex + 1
    if (isNoOp) {
      session.insertBeforeId = undefined
      setDragVisual({ id: session.id, group: session.group, dx, dy })
      return
    }

    session.insertBeforeId = rawSlot < items.length ? items[rawSlot]!.id : null
    const shellRect = shellRef.current?.getBoundingClientRect()
    const offsetX = shellRect?.left ?? 0
    const offsetY = shellRect?.top ?? 0
    let marker: DragMarker
    if (session.axis === 'y') {
      const y = rawSlot === 0
        ? items[0]!.rect.top - 4
        : rawSlot === items.length
          ? items[items.length - 1]!.rect.bottom + 4
          : (items[rawSlot - 1]!.rect.bottom + items[rawSlot]!.rect.top) / 2
      marker = { x: containerRect.left - offsetX, y: y - offsetY, w: containerRect.width, h: 2, axis: 'y' }
    } else {
      let x: number
      if (rawSlot === 0) {
        x = rtl ? items[0]!.rect.right + 3 : items[0]!.rect.left - 3
      } else if (rawSlot === items.length) {
        const last = items[items.length - 1]!.rect
        x = rtl ? last.left - 3 : last.right + 3
      } else {
        const prev = items[rawSlot - 1]!.rect
        const next = items[rawSlot]!.rect
        const gap = rtl ? prev.left - next.right : next.left - prev.right
        if (gap > 18) {
          x = rawSlot > fromIndex
            ? (rtl ? next.right + 4 : next.left - 4)
            : (rtl ? prev.left - 4 : prev.right + 4)
        } else {
          x = rtl ? (next.right + prev.left) / 2 : (prev.right + next.left) / 2
        }
      }
      const refRect = items[Math.min(rawSlot, items.length - 1)]!.rect
      marker = { x: x - offsetX, y: refRect.top - 2 - offsetY, w: 2, h: refRect.height + 4, axis: 'x' }
    }
    setDragVisual({ id: session.id, group: session.group, dx, dy, marker })
  }, [onDragActiveChange])

  useEffect(() => {
    const onPointerMove = (event: PointerEvent) => {
      const session = dragSessionRef.current
      if (!session || event.pointerId !== session.pointerId) return
      updateDragPosition(event.clientX, event.clientY)
    }
    const onPointerUp = (event: PointerEvent) => {
      const session = dragSessionRef.current
      if (!session || event.pointerId !== session.pointerId) return
      endDrag(true)
    }
    const onPointerCancel = (event: PointerEvent) => {
      const session = dragSessionRef.current
      if (!session || event.pointerId !== session.pointerId) return
      endDrag(false, true)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      const session = dragSessionRef.current
      if (session?.active && event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        endDrag(false, true)
      }
    }
    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerCancel)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerCancel)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [endDrag, updateDragPosition])

  const startPointerDrag = useCallback((event: ReactPointerEvent<HTMLElement>, id: ModuleId, group: Group) => {
    if (preview || disabled || event.button !== 0 || dragSessionRef.current) return
    if ((event.target as Element).closest('[data-no-drag]')) return
    const itemEl = event.currentTarget
    const containerEl = itemEl.closest<HTMLElement>(`[data-drag-container="${group}"]`) ?? itemEl.parentElement
    if (!containerEl) return
    if (visible(group).length <= 1) return
    dragSessionRef.current = {
      id,
      group,
      axis: group === 'blocks' ? 'y' : 'x',
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      itemEl,
      containerEl,
      active: false,
    }
  }, [disabled, preview, visible])

  const onEditorKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (preview || disabled) return
    const mod = event.metaKey || event.ctrlKey
    if (mod && !event.altKey && event.key.toLowerCase() === 'z') {
      event.preventDefault()
      if (event.shiftKey) redo()
      else undo()
      return
    }
    if (mod && !event.altKey && event.key.toLowerCase() === 'y') {
      event.preventDefault()
      redo()
      return
    }
    if (event.altKey && !mod) {
      const targetEl = event.target as HTMLElement | null
      if (targetEl?.tagName === 'SELECT' || targetEl?.tagName === 'INPUT') return
      if (selectedGroup === 'blocks' && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
        event.preventDefault()
        moveByDelta(selected, event.key === 'ArrowUp' ? -1 : 1)
      } else if (selectedGroup !== 'blocks' && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
        event.preventDefault()
        moveByDelta(selected, event.key === 'ArrowLeft' ? -1 : 1)
      }
    }
  }, [disabled, moveByDelta, preview, redo, selected, selectedGroup, undo])

  const dragItemStyle = (id: ModuleId): CSSProperties | undefined => {
    if (dragVisual?.id !== id) return undefined
    return {
      transform: `translate3d(${dragVisual.dx}px, ${dragVisual.dy}px, 0) scale(1.015)`,
    }
  }

  const pageDragProps = (id: Page) => ({
    'data-drag-item': id,
    'data-drag-group': 'pages',
    'data-dragging': dragVisual?.id === id ? 'true' : undefined,
    'data-picked': !preview && selected === id ? 'true' : undefined,
    'data-spotlight': !preview && hoveredId === id ? 'true' : undefined,
    style: dragItemStyle(id),
    onPointerDown: (e: ReactPointerEvent<HTMLButtonElement>) => {
      e.stopPropagation()
      startPointerDrag(e, id, 'pages')
    },
  })

  const icons = {
    logo: <GoRowIcon size={21} />,
    account: <span className={css.accountMock}>Demo ▾</span>,
    refresh: <RefreshIcon />,
    float: <FloatIcon />,
    console: <NavigationIcon settings={false} />,
    settings: <NavigationIcon settings />,
  }

  const content: Record<Layout['blocks'][number], ReactNode> = {
    tabs: <SidebarPageTabs dragPage={preview ? undefined : pageDragProps} pages={pages} page={page!} idPrefix={uid}
      t={translate} bottom={style === 'gauge'}
      onChange={id => {
        if (suppressClickRef.current) return
        setTab(id)
        if (!preview) select(id)
      }} />,
    content: page === 'quota' ? <QuotaVisual t={translate} usage={usage} quotaStyle={style} />
      : <ExampleTrend t={translate} style={style} />,
    pool: <PoolVisual values={[10, 16, 55]} ready={2} total={2} t={translate} compact={style === 'compact'} />,
    forecast: <ForecastPanel forecast={usage.monthly} t={translate} compact={style === 'compact'} />,
    dashboard: <span className={card.sidebarFoot}><span className={card.sidebarHistory}>
      <ChartIcon /><span>{t('analyticsOpen')}</span><ChevronRight />
    </span></span>,
  }

  const removeTarget = selected === 'content' ? page : selected
  const canRemoveSelected = selected !== 'tabs' && removeTarget !== undefined
  const isEditing = !preview && !readOnly

  const sample = tools.length || visibleBlocks.length ? (
    <div ref={canvasCardRef} className={`${card.sidebarCard} ${isEditing ? css.editCard : ''}`}
      data-quota-style={style} data-editing={isEditing ? 'true' : undefined}>
      {(tools.length > 0 || isEditing) && (
        <div className={css.tools} data-drag-container="tools" data-empty={!tools.length ? 'true' : undefined}>
          {tools.length === 0 ? (
            <span className={css.emptyToolsHint}>{t('editor_emptyToolbar')}</span>
          ) : tools.map(id => <Fragment key={id}>
            {id === 'account' && quickTabs && (
              <SidebarQuickTabs page={page ?? 'quota'} idPrefix={uid} t={translate} onChange={setTab} />
            )}
            <button type="button"
              data-drag-item={id}
              data-drag-group="tools"
              data-id={id}
              data-picked={isEditing && id === selected ? 'true' : undefined}
              data-dragging={dragVisual?.id === id ? 'true' : undefined}
              data-spotlight={isEditing && hoveredId === id ? 'true' : undefined}
              style={dragItemStyle(id)}
              aria-label={label(id)}
              title={label(id)}
              onPointerDown={e => startPointerDrag(e, id, 'tools')}
              onClick={() => {
                if (suppressClickRef.current || preview) return
                select(id)
              }}>
              {icons[id]}
            </button>
          </Fragment>)}
        </div>
      )}
      {!!visibleBlocks.length && (
        <div className={`${card.sidebarCardBody} ${isEditing ? css.editBody : ''}`} data-drag-container="blocks">
          {visibleBlocks.map((id, blockIndex) => {
            const removable = id === 'content' ? page : id
            const blockLabel = id === 'content' && page ? `${label('content')} · ${label(page)}` : label(id)
            const picked = isEditing && (selected === id || (id === 'tabs' && (selected === 'quota' || selected === 'trend')))
            const directPicked = isEditing && selected === id
            const spotlighted = isEditing && (hoveredId === id || (id === 'content' && hoveredId === page))
            return <div key={id}
              className={css.module}
              data-drag-item={id}
              data-drag-group="blocks"
              data-block={id}
              data-editable={isEditing ? 'true' : undefined}
              data-picked={directPicked ? 'true' : undefined}
              data-child-picked={picked && !directPicked ? 'true' : undefined}
              data-dragging={dragVisual?.id === id ? 'true' : undefined}
              data-spotlight={spotlighted ? 'true' : undefined}
              style={dragItemStyle(id)}
              onPointerDown={e => startPointerDrag(e, id, 'blocks')}
              onClick={event => {
                if (suppressClickRef.current || preview) return
                if ((event.target as Element).closest('[data-no-drag]')) return
                if (id === 'tabs' && (event.target as Element).closest('[role="tab"]')) return
                select(id)
              }}>
              {isEditing && <div className={css.moduleOverlay}>
                <button type="button" className={css.moduleTag}
                  aria-label={formatTranslated(translate, 'editor_dragHandle', { name: blockLabel })}
                  onClick={e => {
                    e.stopPropagation()
                    if (suppressClickRef.current) return
                    select(id)
                  }}>
                  <GripIcon />
                  <span>{blockLabel}</span>
                </button>
                <div className={css.moduleQuick} data-no-drag="">
                  <button type="button" className={css.quickBtn} disabled={disabled || blockIndex === 0}
                    aria-label={`${t('editor_moveUp')} ${blockLabel}`}
                    title={t('editor_moveUp')}
                    onClick={e => { e.stopPropagation(); moveByDelta(id, -1) }}>↑</button>
                  <button type="button" className={css.quickBtn} disabled={disabled || blockIndex === visibleBlocks.length - 1}
                    aria-label={`${t('editor_moveDown')} ${blockLabel}`}
                    title={t('editor_moveDown')}
                    onClick={e => { e.stopPropagation(); moveByDelta(id, 1) }}>↓</button>
                  {id !== 'tabs' && removable && (
                    <button type="button" className={`${css.quickBtn} ${css.quickDanger}`} disabled={disabled}
                      aria-label={`${t('editor_remove')} ${label(removable)}`}
                      title={t('editor_remove')}
                      onClick={e => { e.stopPropagation(); toggle(removable) }}>×</button>
                  )}
                </div>
              </div>}
              {isEditing && id !== 'tabs'
                ? <div className={css.moduleBody} inert>{content[id]}</div>
                : content[id]}
            </div>
          })}
        </div>
      )}
    </div>
  ) : (
    <div className={css.emptyCard}>
      <p>{t('editor_empty')}</p>
      {!readOnly && <button type="button" className={css.emptyReset} disabled={disabled}
        onClick={() => {
          captureFlipRects()
          commit([], 'segmented')
          select('content')
          setTab(undefined)
        }}>{t('editor_reset')}</button>}
    </div>
  )

  if (readOnly) return sample

  const selectedTitle = selected === 'content' && page ? `${label('content')} · ${label(page)}` : label(selected)
  const unusedTools = groups.tools.filter(id => !active(id))

  return <div ref={shellRef} className={css.shell} data-dragging-active={dragVisual ? 'true' : undefined} onKeyDown={onEditorKeyDown}>
    <header className={css.bar}>
      <div className={css.barTitle}>
        <strong>{t('editor_title')}</strong>
        {failed
          ? <span className={css.barError} role="alert">{t('immediateWriteFailed')}</span>
          : <span className={css.barStatus}>{t('editor_sample')}</span>}
      </div>
      <div className={css.barControls}>
        {!preview && <div className={css.historyGroup}>
          <button type="button" className={css.barBtn} disabled={disabled || !history.length}
            title={`${t('editor_undo')} (Ctrl+Z)`}
            onClick={undo}>↶ {t('editor_undo')}</button>
          <button type="button" className={css.barBtn} disabled={disabled || !future.length}
            title={`${t('editor_redo')} (Ctrl+Shift+Z)`}
            aria-label={t('editor_redo')}
            onClick={redo}>↷</button>
        </div>}
        {!preview && <button type="button" className={css.barBtn} disabled={disabled || isDefaultState}
          onClick={() => {
            captureFlipRects()
            commit([], 'segmented')
            select('content')
            setTab(undefined)
          }}>{t('editor_reset')}</button>}
        <div className={css.modeSeg} role="group" aria-label={t('editor_modeLabel')}>
          <button type="button" className={css.modeSegBtn} aria-pressed={!preview}
            onClick={() => { endDrag(false); setPreview(false) }}>{t('editor_edit')}</button>
          <button type="button" className={css.modeSegBtn} aria-pressed={preview}
            onClick={() => { endDrag(false); setPreview(true) }}>{t('editor_preview')}</button>
        </div>
        <button type="button" className={css.done} onClick={close}>{t('editor_close')}</button>
      </div>
    </header>

    <div className={css.workspace} data-preview={preview ? 'true' : undefined}>
      <div className={css.canvas}>
        {!preview ? (
          <div className={css.presets} role="group" aria-label={t('editor_presetsLabel')}>
            {(Object.keys(presets) as PresetKey[]).map(key => (
              <button type="button" key={key} className={css.presetBtn}
                disabled={disabled}
                aria-pressed={activePreset === key}
                onClick={() => {
                  captureFlipRects()
                  commit(presets[key])
                  select('content')
                  setTab(undefined)
                }}>{t(`editor_${key}`)}</button>
            ))}
          </div>
        ) : (
          <div className={css.presets} role="group" aria-label={t('editor_widthLabel')}>
            {(['narrow', 'default', 'wide'] as const).map(size => (
              <button type="button" key={size} className={css.presetBtn}
                aria-pressed={previewWidth === size}
                onClick={() => setPreviewWidth(size)}>
                {t(`editor_width${size[0]!.toUpperCase()}${size.slice(1)}` as OpencodeGoKey)} · {PREVIEW_WIDTHS[size]}px
              </button>
            ))}
          </div>
        )}

        <div className={css.stageWrap}
          style={{ maxWidth: preview ? `${PREVIEW_WIDTHS[previewWidth]}px` : undefined }}>
          {sample}
        </div>

        <small className={css.canvasHint}>{t(preview ? 'editor_previewHint' : 'editor_drag')}</small>
      </div>

      {!preview && (
        <fieldset className={css.panel} disabled={disabled}>
          <section className={css.panelSection}>
            <div className={css.sectionHead}>
              <strong>{t('editor_style')}</strong>
            </div>
            <div className={css.tiles}>
              {SIDEBAR_QUOTA_STYLES.map(value => (
                <button type="button" key={value} className={css.tileBtn}
                  aria-pressed={value === style}
                  onClick={() => {
                    captureFlipRects()
                    commit(ids, value)
                  }}>
                  <StyleWireframe style={value} />
                  <span>{t(`sidebarQuotaStyle_${value}`)}</span>
                </button>
              ))}
            </div>
            {style === 'compact' && !ids.length && (
              <small className={css.sectionNote}>{t('editor_compactTabsHint')}</small>
            )}
          </section>

          <section className={css.panelSection}>
            <div className={css.sectionHead}>
              <strong>{t('editor_selected')}</strong>
              {index >= 0 && (
                <span className={css.positionBadge}>{index + 1} / {order.length}</span>
              )}
            </div>
            {index >= 0 ? (
              <div className={css.inspectorCard}>
                <div className={css.inspectorIdentity}>
                  <span className={css.groupBadge}>{label(selectedGroup)}</span>
                  <span className={css.inspectorName}>{selectedTitle}</span>
                </div>
                {selected === 'content' && pages.length === 2 && (
                  <div className={css.inlinePages} role="group" aria-label={t('editor_activePage')}>
                    <span className={css.inlineLabel}>{t('editor_activePage')}</span>
                    <div className={css.miniSeg}>
                      {pages.map(p => (
                        <button key={p} type="button" aria-pressed={page === p}
                          onClick={() => setTab(p)}>{label(p)}</button>
                      ))}
                    </div>
                  </div>
                )}
                {selectedGroup === 'tools' && unusedTools.length > 0 && (
                  <select className={`${css.replaceSelect} ${selectCss.picker}`}
                    aria-label={t('editor_replace')} value=""
                    onChange={e => {
                      const nextId = groups.tools.find(k => k === e.target.value)
                      if (!nextId) return
                      captureFlipRects()
                      commit([...tools.map(k => k === selected ? nextId : k), ...pages, ...blocks])
                      select(nextId)
                    }}>
                    <option value="" disabled>{t('editor_replace')}</option>
                    {unusedTools.map(id => <option key={id} value={id}>{label(id)}</option>)}
                  </select>
                )}
                <div className={css.actions}>
                  <button ref={moveBackRef} type="button" className={css.actionBtn}
                    disabled={index <= 0}
                    onClick={() => moveByDelta(selected, -1, 'back')}>
                    {selectedGroup === 'blocks' ? '↑ ' : '← '}
                    {t(selectedGroup === 'blocks' ? 'editor_moveUp' : 'editor_moveLeft')}
                  </button>
                  <button ref={moveForwardRef} type="button" className={css.actionBtn}
                    disabled={index >= order.length - 1}
                    onClick={() => moveByDelta(selected, 1, 'forward')}>
                    {selectedGroup === 'blocks' ? '↓ ' : '→ '}
                    {t(selectedGroup === 'blocks' ? 'editor_moveDown' : 'editor_moveRight')}
                  </button>
                  {canRemoveSelected && (
                    <button type="button" className={`${css.actionBtn} ${css.dangerBtn}`}
                      onClick={() => toggle(removeTarget)}>
                      {selected === 'content'
                        ? formatTranslated(translate, 'editor_removePage', { page: label(removeTarget) })
                        : t('editor_remove')}
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <small className={css.sectionNote}>{t('editor_noSelection')}</small>
            )}
          </section>

          <section className={css.panelSection}>
            <div className={css.sectionHead}>
              <strong>{t('editor_library')}</strong>
            </div>
            {(['tools', 'pages', 'blocks'] as const).map(group => {
              const items = groups[group].filter(id => id !== 'tabs' && id !== 'content')
              const enabledCount = items.filter(id => active(id)).length
              return <div key={group} className={css.libGroup}>
                <div className={css.libGroupHead}>
                  <small>{label(group)}</small>
                  <span className={css.countBadge}>{enabledCount}/{items.length}</span>
                </div>
                <div className={css.chips}>
                  {items.map(id => {
                    const isOn = active(id)
                    const hiddenOnTrend = isOn && page === 'trend' && (id === 'pool' || id === 'forecast')
                    return <button type="button" key={id} className={css.chipBtn}
                      aria-pressed={isOn}
                      data-muted-on-tab={hiddenOnTrend ? 'true' : undefined}
                      title={hiddenOnTrend ? t('editor_trendHint') : undefined}
                      onMouseEnter={() => { if (isOn) setHoveredId(id) }}
                      onMouseLeave={() => setHoveredId(prev => prev === id ? undefined : prev)}
                      onFocus={() => { if (isOn) setHoveredId(id) }}
                      onBlur={() => setHoveredId(prev => prev === id ? undefined : prev)}
                      onClick={() => toggle(id)}>
                      <span className={css.chipIcon} aria-hidden="true">{isOn ? '✓' : '＋'}</span>
                      <span>{label(id)}</span>
                      {hiddenOnTrend && <em className={css.chipSubTag}>{t('editor_quotaOnlyTag')}</em>}
                    </button>
                  })}
                </div>
              </div>
            })}
            <small className={css.sectionNote}>
              {t('editor_hint')} {page === 'trend' ? t('editor_trendHint') : active('pool') ? t('editor_poolHint') : ''}
            </small>
          </section>
        </fieldset>
      )}
    </div>

    {dragVisual?.marker && (
      <div className={css.dropMarker} data-axis={dragVisual.marker.axis} aria-hidden="true"
        style={{
          left: `${dragVisual.marker.x}px`,
          top: `${dragVisual.marker.y}px`,
          width: `${dragVisual.marker.w}px`,
          height: `${dragVisual.marker.h}px`,
        }} />
    )}

    <span className={css.srOnly} role="status" aria-live="polite">{announcement}</span>
  </div>
}
