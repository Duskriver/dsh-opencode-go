import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { parseModules, resolveQuotaLayout, type Group, type Layout, type ModuleId } from '../../shared/quota-layout.ts'
import type { SidebarQuotaStyle } from '../../shared/contracts.ts'
import type { OpencodeGoKey, Translate } from '../i18n/index.ts'
import { formatTranslated } from '../usage/usage-shared.tsx'
import css from './QuotaEditor.module.css'
import { QuotaCardPreview, QuotaEditorCanvas } from './quota-editor/Canvas.tsx'
import { QuotaEditorPanel } from './quota-editor/Panel.tsx'
import {
  PRESETS, groupOf, matchingPreset, moveModuleToSlotInLayout, replaceToolInLayout,
  toggleModuleInLayout, useQuotaEditorState,
  type PreviewWidth, type QuotaEditCallbacks,
} from './quota-editor/state.ts'

export type EditorProps = QuotaEditCallbacks & {
  t: Translate; style: SidebarQuotaStyle; text: string
  pendingStyle?: SidebarQuotaStyle; pendingText?: string
  disabled: boolean; saving?: boolean; failed: boolean
}

const supportsClosedBy = () => typeof HTMLDialogElement !== 'undefined' && 'closedBy' in HTMLDialogElement.prototype

function isOutsideDialog(dialog: HTMLDialogElement | null, x: number, y: number): boolean {
  if (!dialog) return false
  const r = dialog.getBoundingClientRect()
  return (r.width > 0 || r.height > 0) && (x < r.left || x > r.right || y < r.top || y > r.bottom)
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
  const { t, disabled, style, text, pendingStyle, pendingText } = props
  const displayStyle = pendingStyle ?? style
  const displayText = pendingText ?? text

  const ids = useMemo(() => parseModules(displayText) ?? [], [displayText])
  const resolved = useMemo(() => resolveQuotaLayout({ modules: ids, style: displayStyle }), [ids, displayStyle])
  const preset = matchingPreset(ids)
  const openEditor = useCallback(() => { if (!disabled) { setOpen(true); dialogRef.current?.showModal() } }, [disabled])
  const closeEditor = useCallback(() => { dialogRef.current?.close() }, [])
  const setDraggingInside = useCallback((active: boolean) => { draggingInsideRef.current = active }, [])
  const closedByProps = { closedby: 'any' } as Record<string, string>

  return <div className={css.summary}>
    <div className={css.heading}>
      <div className={css.headingMeta}>
        <span>{t(enabled ? 'editor_current' : 'editor_title')}</span>
        <span className={css.summaryPill}>{t(`sidebarQuotaStyle_${displayStyle}`)} · {t(preset ? `editor_${preset}` : 'editor_custom')}</span>
      </div>
      <button type="button" className={css.launch} disabled={disabled} aria-haspopup="dialog" onClick={openEditor}>
        <CustomizeIcon /><span>{t('editor_customize')}</span>
      </button>
    </div>
    {enabled && <div className={css.current} data-disabled={disabled ? 'true' : undefined} onClick={disabled ? undefined : openEditor}>
      <div className={css.currentCard} inert aria-hidden="true">
        <QuotaCardPreview t={t} style={displayStyle} resolved={resolved} readOnly />
      </div>
      {!disabled && <span className={css.currentBadge} aria-hidden="true">{t('editor_clickToEdit')}</span>}
    </div>}
    <dialog ref={dialogRef} className={css.dialog} aria-label={t('editor_title')} {...closedByProps}
      onClose={() => { pressedOutsideRef.current = false; draggingInsideRef.current = false; setOpen(false) }}
      onCancel={event => { if (draggingInsideRef.current) event.preventDefault() }}
      onPointerDown={e => { if (!supportsClosedBy()) pressedOutsideRef.current = isOutsideDialog(dialogRef.current, e.clientX, e.clientY) }}
      onPointerUp={e => {
        if (!supportsClosedBy() && pressedOutsideRef.current && isOutsideDialog(dialogRef.current, e.clientX, e.clientY)) {
          dialogRef.current?.close()
        }
        pressedOutsideRef.current = false
      }}>
      {open && <EditorModalBody {...props} close={closeEditor} onDragActiveChange={setDraggingInside} />}
    </dialog>
  </div>
}

function EditorModalBody({
  t, style: propStyle, text, pendingStyle, pendingText, disabled, saving, failed, onEdit, onEditMany, close, onDragActiveChange,
}: EditorProps & { close: () => void; onDragActiveChange: (active: boolean) => void }) {
  const [preview, setPreview] = useState(false)
  const [previewWidth, setPreviewWidth] = useState<PreviewWidth>('default')
  const [hoveredId, setHoveredId] = useState<ModuleId>()
  const [announcement, setAnnouncement] = useState('')
  const shellRef = useRef<HTMLDivElement>(null)
  const flipCaptureRef = useRef<(() => void) | null>(null)
  const announceTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const state = useQuotaEditorState({
    text, style: propStyle, pendingText, pendingStyle, disabled, saving, failed, allowQuickTabs: preview, onEdit, onEditMany,
  })
  const { ids, style, resolved, selected, select, setTab, canUndo, canRedo, activePreset, isDefaultState, commit } = state

  const visible = useCallback((group: Group): ModuleId[] => (
    group === 'tools' ? resolved.tools : group === 'pages' ? resolved.pages : resolved.visibleBlocks
  ), [resolved])
  const active = useCallback((id: ModuleId) => (
    resolved.tools.includes(id as Layout['tools'][number])
    || resolved.pages.includes(id as Layout['pages'][number])
    || resolved.blocks.includes(id as Layout['blocks'][number])
  ), [resolved])

  const label = useCallback((id: ModuleId | Group) => t(`editor_${id}`), [t])
  const translate = useCallback((key: string, params?: Record<string, unknown>) => t(key as OpencodeGoKey, params), [t])
  const announce = useCallback((message: string) => {
    if (announceTimerRef.current !== undefined) clearTimeout(announceTimerRef.current)
    setAnnouncement('')
    announceTimerRef.current = setTimeout(() => { setAnnouncement(message) }, 30)
  }, [])
  useEffect(() => () => { if (announceTimerRef.current !== undefined) clearTimeout(announceTimerRef.current) }, [])

  const applySlotMove = useCallback((from: ModuleId, group: Group, insertBeforeId: ModuleId | null, captureFlip: boolean) => {
    const moved = moveModuleToSlotInLayout(resolved, visible(group), from, insertBeforeId)
    if (!moved) return
    if (captureFlip) flipCaptureRef.current?.()
    select(from)
    if (from === 'quota' || from === 'trend') setTab(from)
    commit(moved.next)
    announce(formatTranslated(translate, 'editor_announcedMoved', { name: label(from), index: moved.newPosition, total: moved.total }))
  }, [announce, commit, label, resolved, select, setTab, translate, visible])

  const moveByDelta = useCallback((id: ModuleId, delta: -1 | 1, onBoundaryFocus?: () => void) => {
    const group = groupOf(id)
    const groupOrder = visible(group)
    const nextIndex = groupOrder.indexOf(id) + delta
    if (nextIndex < 0 || nextIndex >= groupOrder.length) return
    applySlotMove(id, group, delta < 0 ? groupOrder[nextIndex]! : (groupOrder[nextIndex + 1] ?? null), true)
    if ((delta < 0 && nextIndex === 0) || (delta > 0 && nextIndex === groupOrder.length - 1)) onBoundaryFocus?.()
  }, [applySlotMove, visible])

  const toggle = useCallback((id: ModuleId) => {
    if (disabled) return
    flipCaptureRef.current?.()
    const { next, added } = toggleModuleInLayout(resolved, id)
    if (!added) {
      if (selected === id) select(visible(groupOf(id)).find(item => item !== id) ?? 'content')
      announce(formatTranslated(translate, 'editor_announcedRemoved', { name: label(id) }))
    } else {
      select(id)
      if (id === 'trend' || id === 'quota') setTab(id)
      if (id === 'pool' || id === 'forecast') setTab('quota')
      announce(formatTranslated(translate, 'editor_announcedAdded', { name: label(id) }))
    }
    commit(next)
  }, [announce, commit, disabled, label, resolved, select, selected, setTab, translate, visible])

  const handleUndo = useCallback(() => { flipCaptureRef.current?.(); if (state.undo()) announce(t('editor_announcedUndo')) }, [announce, state, t])
  const handleRedo = useCallback(() => { flipCaptureRef.current?.(); if (state.redo()) announce(t('editor_announcedRedo')) }, [announce, state, t])
  const handleReset = useCallback(() => { flipCaptureRef.current?.(); commit([], 'segmented'); select('content'); setTab(undefined) }, [commit, select, setTab])
  const handleCancelDrag = useCallback(() => { announce(t('editor_announcedCancelled')) }, [announce, t])
  const handleDragActiveChange = useCallback((activeDrag: boolean) => {
    shellRef.current?.toggleAttribute('data-dragging-active', activeDrag)
    onDragActiveChange(activeDrag)
  }, [onDragActiveChange])
  const onDropSlot = useCallback(
    (from: ModuleId, group: Group, insertBeforeId: ModuleId | null) => applySlotMove(from, group, insertBeforeId, false),
    [applySlotMove],
  )

  const onEditorKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (preview || disabled) return
    const mod = event.metaKey || event.ctrlKey
    if (mod && !event.altKey && (event.key.toLowerCase() === 'z' || event.key.toLowerCase() === 'y')) {
      event.preventDefault()
      if (event.key.toLowerCase() === 'y' || event.shiftKey) handleRedo()
      else handleUndo()
      return
    }
    if (event.altKey && !mod) {
      const tag = (event.target as HTMLElement | null)?.tagName
      if (tag === 'SELECT' || tag === 'INPUT') return
      const isBlocks = groupOf(selected) === 'blocks'
      if (isBlocks && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
        event.preventDefault(); moveByDelta(selected, event.key === 'ArrowUp' ? -1 : 1)
      } else if (!isBlocks && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
        event.preventDefault(); moveByDelta(selected, event.key === 'ArrowLeft' ? -1 : 1)
      }
    }
  }, [disabled, handleRedo, handleUndo, moveByDelta, preview, selected])

  return <div ref={shellRef} className={css.shell} onKeyDown={onEditorKeyDown}>
    <header className={css.bar}>
      <div className={css.barTitle}>
        <strong>{t('editor_title')}</strong>
        {failed ? <span className={css.barError} role="alert">{t('immediateWriteFailed')}</span>
          : <span className={css.barStatus}>{t('editor_sample')}</span>}
      </div>
      <div className={css.barCenter}>
        <div className={css.segTrack} role="group" aria-label={t('editor_modeLabel')}>
          <button type="button" className={css.segBtn} aria-pressed={!preview} onClick={() => setPreview(false)}>{t('editor_edit')}</button>
          <button type="button" className={css.segBtn} aria-pressed={preview} onClick={() => setPreview(true)}>{t('editor_preview')}</button>
        </div>
      </div>
      <div className={css.barActions}>
        {!preview && <>
          <div className={css.historyGroup}>
            <button type="button" className={css.barBtn} disabled={disabled || !canUndo}
              title={`${t('editor_undo')} (Ctrl+Z)`} onClick={handleUndo}>↶ {t('editor_undo')}</button>
            <button type="button" className={css.barBtn} disabled={disabled || !canRedo}
              title={`${t('editor_redo')} (Ctrl+Shift+Z)`} aria-label={t('editor_redo')} onClick={handleRedo}>↷</button>
          </div>
          <button type="button" className={css.barBtn} disabled={disabled || isDefaultState} onClick={handleReset}>{t('editor_reset')}</button>
        </>}
        <button type="button" className={css.done} onClick={close}>{t('editor_close')}</button>
      </div>
    </header>
    <div className={css.workspace} data-preview={preview ? 'true' : undefined}>
      <QuotaEditorCanvas t={t} style={style} resolved={resolved} preview={preview} previewWidth={previewWidth}
        activePreset={activePreset} disabled={disabled} selected={selected} hoveredId={hoveredId} flipCaptureRef={flipCaptureRef}
        onSelectPreset={key => { flipCaptureRef.current?.(); commit(PRESETS[key]); select('content'); setTab(undefined) }}
        onPreviewWidth={setPreviewWidth} onSelect={select} onChangeTab={setTab} onDropSlot={onDropSlot}
        onMoveByDelta={moveByDelta} onToggle={toggle} onReset={handleReset}
        onCancelDrag={handleCancelDrag} onDragActiveChange={handleDragActiveChange} />
      {!preview && (
        <QuotaEditorPanel t={t} disabled={disabled} ids={ids} style={style} layout={resolved}
          page={resolved.activePage} selected={selected} order={visible(groupOf(selected))} active={active}
          onSelectStyle={nextStyle => { flipCaptureRef.current?.(); commit(ids, nextStyle) }}
          onSelectTab={setTab}
          onReplaceTool={(current, replacement) => {
            flipCaptureRef.current?.()
            commit(replaceToolInLayout(resolved, current, replacement))
            select(replacement)
          }}
          onMoveByDelta={moveByDelta} onToggle={toggle} onHover={setHoveredId} />
      )}
    </div>
    <span className={css.srOnly} role="status" aria-live="polite">{announcement}</span>
  </div>
}
