import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { layoutOf, parseModules, type Group, type Layout, type ModuleId } from '../../shared/quota-layout.ts'
import type { SidebarQuotaStyle } from '../../shared/contracts.ts'
import type { OpencodeGoKey, Translate } from '../i18n/index.ts'
import { formatTranslated } from '../usage/usage-shared.tsx'
import css from './QuotaEditor.module.css'
import { QuotaCardPreview, QuotaEditorCanvas } from './quota-editor/Canvas.tsx'
import { QuotaEditorPanel } from './quota-editor/Panel.tsx'
import {
  PRESETS, groupOf, matchingPreset, moveModuleToSlotInLayout, replaceToolInLayout,
  toggleModuleInLayout, useQuotaEditorState, visibleBlocksOf,
  type PreviewWidth, type QuotaEditCallbacks,
} from './quota-editor/state.ts'
import { useAxisDrag } from './quota-editor/use-axis-drag.ts'

export type EditorProps = QuotaEditCallbacks & {
  t: Translate
  style: SidebarQuotaStyle
  text: string
  disabled: boolean
  saving?: boolean
  failed: boolean
}

function isOutsideDialog(dialog: HTMLDialogElement, clientX: number, clientY: number): boolean {
  const rect = dialog.getBoundingClientRect()
  if (rect.width === 0 && rect.height === 0) return false
  return clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom
}

function supportsNativeClosedBy(): boolean {
  return typeof HTMLDialogElement !== 'undefined' && 'closedBy' in HTMLDialogElement.prototype
}

function CustomizeIcon() {
  return <svg className={css.launchIcon} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="2.25" y="2.25" width="4.75" height="4.75" rx="1" />
    <rect x="9" y="2.25" width="4.75" height="4.75" rx="1" />
    <rect x="2.25" y="9" width="11.5" height="4.75" rx="1" />
  </svg>
}

export function QuotaEditor({ enabled, ...props }: EditorProps & { enabled: boolean }) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const [open, setOpen] = useState(false)
  const pressedOutsideRef = useRef(false)
  const draggingInsideRef = useRef(false)
  const { t, disabled, style, text } = props

  const ids = useMemo(() => parseModules(text) ?? [], [text])
  const layout = useMemo(() => layoutOf(ids, style === 'gauge'), [ids, style])
  const page = layout.pages[0]
  const quickTabs = !ids.length && style === 'compact'
  const visibleBlocks = useMemo(() => visibleBlocksOf(layout.blocks, layout.pages, page, quickTabs), [layout, page, quickTabs])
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
        <QuotaCardPreview t={t} style={style} layout={layout} page={page}
          visibleBlocks={visibleBlocks} quickTabs={quickTabs} readOnly />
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
        if (draggingInsideRef.current) event.preventDefault()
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
      {open && <EditorModalBody {...props} close={closeEditor}
        onDragActiveChange={active => { draggingInsideRef.current = active }} />}
    </dialog>
  </div>
}

function EditorModalBody({
  t, style: propStyle, text, disabled, saving, failed, onEdit, onEditMany, close, onDragActiveChange,
}: EditorProps & {
  close: () => void
  onDragActiveChange: (active: boolean) => void
}) {
  const [preview, setPreview] = useState(false)
  const [previewWidth, setPreviewWidth] = useState<PreviewWidth>('default')
  const [hoveredId, setHoveredId] = useState<ModuleId>()
  const [announcement, setAnnouncement] = useState('')
  const shellRef = useRef<HTMLDivElement>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  const announceTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const state = useQuotaEditorState({ text, style: propStyle, disabled, saving, failed, onEdit, onEditMany })
  const { ids, style, layout, page, selected, select, setTab, canUndo, canRedo, activePreset, isDefaultState, commit } = state

  const quickTabs = !ids.length && style === 'compact' && preview
  const visibleBlocks = useMemo(
    () => visibleBlocksOf(layout.blocks, layout.pages, page, quickTabs),
    [layout, page, quickTabs],
  )
  const visible = useCallback((group: Group): ModuleId[] => (
    group === 'tools' ? layout.tools : group === 'pages' ? layout.pages : visibleBlocks
  ), [layout, visibleBlocks])
  const active = useCallback((id: ModuleId) => (
    layout.tools.includes(id as Layout['tools'][number])
    || layout.pages.includes(id as Layout['pages'][number])
    || layout.blocks.includes(id as Layout['blocks'][number])
  ), [layout])

  const label = useCallback((id: ModuleId | Group) => t(`editor_${id}`), [t])
  const translate = useCallback((key: string, params?: Record<string, unknown>) => t(key as OpencodeGoKey, params), [t])

  const announce = useCallback((message: string) => {
    if (announceTimerRef.current !== undefined) clearTimeout(announceTimerRef.current)
    setAnnouncement('')
    announceTimerRef.current = setTimeout(() => { setAnnouncement(message) }, 30)
  }, [])

  useEffect(() => () => {
    if (announceTimerRef.current !== undefined) clearTimeout(announceTimerRef.current)
  }, [])

  const layoutKey = `${style}|${page ?? ''}|${layout.tools.join(',')}|${layout.pages.join(',')}|${visibleBlocks.join(',')}`
  const captureRef = useRef<() => void>(() => {})

  const moveToSlot = useCallback((from: ModuleId, group: Group, insertBeforeId: ModuleId | null) => {
    const moved = moveModuleToSlotInLayout(layout, visible(group), from, insertBeforeId)
    if (!moved) return
    captureRef.current()
    select(from)
    if (from === 'quota' || from === 'trend') setTab(from)
    commit(moved.next)
    announce(formatTranslated(translate, 'editor_announcedMoved', {
      name: label(from), index: moved.newPosition, total: moved.total,
    }))
  }, [announce, commit, label, layout, select, setTab, translate, visible])

  const drag = useAxisDrag({
    disabled: preview || disabled,
    layoutKey,
    shellRef,
    cardRef,
    visibleCount: group => visible(group).length,
    onSelect: select,
    onDropSlot: moveToSlot,
    onCancel: () => announce(t('editor_announcedCancelled')),
    onDragActiveChange,
  })
  captureRef.current = drag.captureFlipRects

  const moveByDelta = useCallback((id: ModuleId, delta: -1 | 1, onBoundaryFocus?: () => void) => {
    const group = groupOf(id)
    const groupOrder = visible(group)
    const currentIndex = groupOrder.indexOf(id)
    const nextIndex = currentIndex + delta
    if (currentIndex < 0 || nextIndex < 0 || nextIndex >= groupOrder.length) return
    const insertBeforeId: ModuleId | null = delta < 0 ? groupOrder[nextIndex]! : (groupOrder[nextIndex + 1] ?? null)
    moveToSlot(id, group, insertBeforeId)
    if ((delta < 0 && nextIndex === 0) || (delta > 0 && nextIndex === groupOrder.length - 1)) {
      onBoundaryFocus?.()
    }
  }, [moveToSlot, visible])

  const toggle = useCallback((id: ModuleId) => {
    if (disabled) return
    drag.captureFlipRects()
    const { next, added } = toggleModuleInLayout(layout, id)
    if (!added) {
      if (selected === id) {
        const remaining = visible(groupOf(id)).filter(item => item !== id)
        select(remaining[0] ?? 'content')
      }
      announce(formatTranslated(translate, 'editor_announcedRemoved', { name: label(id) }))
    } else {
      select(id)
      if (id === 'trend' || id === 'quota') setTab(id)
      if (id === 'pool' || id === 'forecast') setTab('quota')
      announce(formatTranslated(translate, 'editor_announcedAdded', { name: label(id) }))
    }
    commit(next)
  }, [announce, commit, disabled, drag, label, layout, select, selected, setTab, translate, visible])

  const handleUndo = useCallback(() => {
    drag.captureFlipRects()
    if (state.undo()) announce(t('editor_announcedUndo'))
  }, [announce, drag, state, t])

  const handleRedo = useCallback(() => {
    drag.captureFlipRects()
    if (state.redo()) announce(t('editor_announcedRedo'))
  }, [announce, drag, state, t])

  const handleReset = useCallback(() => {
    drag.captureFlipRects()
    commit([], 'segmented')
    select('content')
    setTab(undefined)
  }, [commit, drag, select, setTab])

  const onEditorKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (preview || disabled) return
    const mod = event.metaKey || event.ctrlKey
    if (mod && !event.altKey && event.key.toLowerCase() === 'z') {
      event.preventDefault()
      if (event.shiftKey) handleRedo()
      else handleUndo()
      return
    }
    if (mod && !event.altKey && event.key.toLowerCase() === 'y') {
      event.preventDefault()
      handleRedo()
      return
    }
    if (event.altKey && !mod) {
      const tag = (event.target as HTMLElement | null)?.tagName
      if (tag === 'SELECT' || tag === 'INPUT') return
      const selectedGroup = groupOf(selected)
      if (selectedGroup === 'blocks' && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
        event.preventDefault()
        moveByDelta(selected, event.key === 'ArrowUp' ? -1 : 1)
      } else if (selectedGroup !== 'blocks' && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
        event.preventDefault()
        moveByDelta(selected, event.key === 'ArrowLeft' ? -1 : 1)
      }
    }
  }, [disabled, handleRedo, handleUndo, moveByDelta, preview, selected])

  const selectedGroup = groupOf(selected)

  return <div ref={shellRef} className={css.shell} data-dragging-active={drag.dragVisual ? 'true' : undefined} onKeyDown={onEditorKeyDown}>
    <header className={css.bar}>
      <div className={css.barTitle}>
        <strong>{t('editor_title')}</strong>
        {failed
          ? <span className={css.barError} role="alert">{t('immediateWriteFailed')}</span>
          : <span className={css.barStatus}>{t('editor_sample')}</span>}
      </div>

      <div className={css.barCenter}>
        <div className={css.segTrack} role="group" aria-label={t('editor_modeLabel')}>
          <button type="button" className={css.segBtn} aria-pressed={!preview}
            onClick={() => { drag.endDrag(false); setPreview(false) }}>{t('editor_edit')}</button>
          <button type="button" className={css.segBtn} aria-pressed={preview}
            onClick={() => { drag.endDrag(false); setPreview(true) }}>{t('editor_preview')}</button>
        </div>
      </div>

      <div className={css.barActions}>
        {!preview && <>
          <div className={css.historyGroup}>
            <button type="button" className={css.barBtn} disabled={disabled || !canUndo}
              title={`${t('editor_undo')} (Ctrl+Z)`}
              onClick={handleUndo}>↶ {t('editor_undo')}</button>
            <button type="button" className={css.barBtn} disabled={disabled || !canRedo}
              title={`${t('editor_redo')} (Ctrl+Shift+Z)`}
              aria-label={t('editor_redo')}
              onClick={handleRedo}>↷</button>
          </div>
          <button type="button" className={css.barBtn} disabled={disabled || isDefaultState}
            onClick={handleReset}>{t('editor_reset')}</button>
        </>}
        <button type="button" className={css.done} onClick={close}>{t('editor_close')}</button>
      </div>
    </header>

    <div className={css.workspace} data-preview={preview ? 'true' : undefined}>
      <QuotaEditorCanvas t={t} preview={preview} previewWidth={previewWidth}
        activePreset={activePreset} disabled={disabled}
        onSelectPreset={key => {
          drag.captureFlipRects()
          commit(PRESETS[key])
          select('content')
          setTab(undefined)
        }}
        onPreviewWidth={setPreviewWidth}>
        <QuotaCardPreview t={t} style={style} layout={layout} page={page}
          visibleBlocks={visibleBlocks} quickTabs={quickTabs}
          preview={preview} disabled={disabled} selected={selected} hoveredId={hoveredId}
          dragVisual={drag.dragVisual} cardRef={cardRef} suppressClickRef={drag.suppressClickRef}
          dragItemStyle={drag.dragItemStyle} onStartDrag={drag.startPointerDrag}
          onSelect={select} onChangeTab={setTab} onMoveByDelta={moveByDelta}
          onToggle={toggle} onReset={handleReset} />
      </QuotaEditorCanvas>

      {!preview && (
        <QuotaEditorPanel t={t} disabled={disabled} ids={ids} style={style} layout={layout}
          page={page} selected={selected} order={visible(selectedGroup)} active={active}
          onSelectStyle={nextStyle => { drag.captureFlipRects(); commit(ids, nextStyle) }}
          onSelectTab={setTab}
          onReplaceTool={(current, replacement) => {
            drag.captureFlipRects()
            commit(replaceToolInLayout(layout, current, replacement))
            select(replacement)
          }}
          onMoveByDelta={moveByDelta}
          onToggle={toggle}
          onHover={setHoveredId} />
      )}
    </div>

    {drag.dragVisual?.marker && (
      <div className={css.dropMarker} data-axis={drag.dragVisual.marker.axis} aria-hidden="true"
        style={{
          left: `${drag.dragVisual.marker.x}px`,
          top: `${drag.dragVisual.marker.y}px`,
          width: `${drag.dragVisual.marker.w}px`,
          height: `${drag.dragVisual.marker.h}px`,
        }} />
    )}

    <span className={css.srOnly} role="status" aria-live="polite">{announcement}</span>
  </div>
}
