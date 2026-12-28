import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { groups, parseModules, resolveQuotaLayout, type Group, type Layout, type ModuleId, type QuotaPage } from '../../../shared/quota-layout.ts'
import type { SidebarQuotaStyle } from '../../../shared/contracts.ts'
import type { ImmediateTextField } from '../controller.ts'

export type Page = QuotaPage
export type PresetKey = keyof typeof PRESETS
export type PreviewWidth = 'narrow' | 'default' | 'wide'
export type EditorValue = { ids: ModuleId[]; style: SidebarQuotaStyle }
export type Snapshot = EditorValue & { selected: ModuleId; tab?: Page }
export type QuotaEditCallbacks = {
  onEdit: (field: 'sidebarQuotaModules' | 'sidebarQuotaStyle', text: string) => void
  onEditMany?: (entries: ReadonlyArray<readonly [ImmediateTextField, string]>) => void
}
type HistoryTrack = { entries: Snapshot[]; cursor: number }

export const PRESETS = {
  standard: [],
  quotaOnly: ['quota', 'tabs', 'content'],
  pool: ['account', 'refresh', 'console', 'quota', 'tabs', 'content', 'pool'],
  trendOnly: ['account', 'refresh', 'trend', 'tabs', 'content'],
} satisfies Record<string, ModuleId[]>

export const PREVIEW_WIDTHS: Record<PreviewWidth, number> = { narrow: 260, default: 320, wide: 380 }

export const sameIds = (a: readonly ModuleId[], b: readonly ModuleId[]) => (
  a.length === b.length && a.every((id, index) => id === b[index])
)

export function matchingPreset(ids: readonly ModuleId[]): PresetKey | undefined {
  return (Object.keys(PRESETS) as PresetKey[]).find(key => sameIds(ids, PRESETS[key]))
}

export function groupOf(id: ModuleId): Group {
  return groups.tools.some(k => k === id) ? 'tools' : groups.pages.some(k => k === id) ? 'pages' : 'blocks'
}

export function toggleModuleInLayout(layout: Layout, id: ModuleId): { next: ModuleId[]; added: boolean } {
  const group = groupOf(id)
  const next: ModuleId[] = [...layout.tools, ...layout.pages, ...layout.blocks]
  const existing = next.indexOf(id)
  if (existing >= 0) {
    next.splice(existing, 1)
    return { next, added: false }
  }
  const position = group === 'tools' ? layout.tools.length
    : group === 'pages' ? layout.tools.length + layout.pages.length
      : next.includes('dashboard') ? next.indexOf('dashboard') : next.length
  next.splice(position, 0, id)
  return { next, added: true }
}

export function moveModuleToSlotInLayout(
  layout: Layout,
  groupOrder: readonly ModuleId[],
  from: ModuleId,
  insertBeforeId: ModuleId | null,
): { next: ModuleId[]; newPosition: number; total: number } | undefined {
  if (!groupOrder.includes(from)) return undefined
  const next: ModuleId[] = [...layout.tools, ...layout.pages, ...layout.blocks]
  const fromIndex = next.indexOf(from)
  if (fromIndex < 0) return undefined
  next.splice(fromIndex, 1)
  if (insertBeforeId !== null) {
    const targetIndex = next.indexOf(insertBeforeId)
    if (targetIndex < 0) return undefined
    next.splice(targetIndex, 0, from)
  } else {
    const lastVisible = groupOrder.filter(item => item !== from).at(-1)
    const lastIndex = lastVisible ? next.indexOf(lastVisible) : -1
    next.splice(lastIndex < 0 ? next.length : lastIndex + 1, 0, from)
  }
  const nextVisible = next.filter(item => groupOrder.includes(item))
  return { next, newPosition: nextVisible.indexOf(from) + 1, total: nextVisible.length }
}

export function replaceToolInLayout(layout: Layout, current: ModuleId, replacement: ModuleId): ModuleId[] {
  return [...layout.tools.map(k => k === current ? replacement : k), ...layout.pages, ...layout.blocks]
}

function findStepIndex(
  entries: readonly Snapshot[], start: number, dir: -1 | 1, ids: readonly ModuleId[], style: SidebarQuotaStyle,
): number {
  for (let i = start; i >= 0 && i < entries.length; i += dir) {
    if (!sameIds(entries[i]!.ids, ids) || entries[i]!.style !== style) return i
  }
  return -1
}

export function useQuotaEditorState({
  text, style: propStyle, disabled, saving = false, failed = false, allowQuickTabs = false, onEdit, onEditMany,
}: QuotaEditCallbacks & {
  text: string; style: SidebarQuotaStyle; disabled: boolean; saving?: boolean; failed?: boolean; allowQuickTabs?: boolean
}) {
  const propIds = useMemo(() => parseModules(text) ?? [], [text])
  const [draft, setDraft] = useState<EditorValue | null>(null)
  const [selected, select] = useState<ModuleId>('content')
  const [tab, setTab] = useState<Page>()
  const [track, setTrack] = useState<HistoryTrack>({ entries: [], cursor: -1 })
  const rollbackRef = useRef<HistoryTrack | null>(null)
  const wasSavingRef = useRef(false)

  const ids = draft ? draft.ids : propIds
  const style = draft ? draft.style : propStyle
  const resolved = useMemo(
    () => resolveQuotaLayout({ modules: ids, style, page: tab, allowQuickTabs }),
    [ids, style, tab, allowQuickTabs],
  )

  const dispatch = useCallback((target: EditorValue, previous: EditorValue) => {
    const entries: Array<readonly [ImmediateTextField, string]> = []
    if (!sameIds(target.ids, previous.ids)) entries.push(['sidebarQuotaModules', JSON.stringify(target.ids)])
    if (target.style !== previous.style) entries.push(['sidebarQuotaStyle', target.style])
    if (!entries.length) return
    if (onEditMany) { onEditMany(entries); return }
    for (const [field, value] of entries) onEdit(field as 'sidebarQuotaModules' | 'sidebarQuotaStyle', value)
  }, [onEdit, onEditMany])

  useEffect(() => {
    if (saving) { wasSavingRef.current = true; return }
    const settledAsync = wasSavingRef.current
    wasSavingRef.current = false
    if (draft !== null) {
      const landed = sameIds(propIds, draft.ids) && propStyle === draft.style
      if ((failed || (settledAsync && !landed)) && rollbackRef.current !== null) setTrack(rollbackRef.current)
      rollbackRef.current = null
      setDraft(null)
    } else if (failed && rollbackRef.current !== null) {
      setTrack(rollbackRef.current)
      rollbackRef.current = null
    }
  }, [saving, failed, propIds, propStyle, draft])

  const commit = useCallback((nextIds: ModuleId[], nextStyle: SidebarQuotaStyle = style) => {
    if (disabled || (sameIds(nextIds, ids) && nextStyle === style)) return
    if (rollbackRef.current === null) rollbackRef.current = track
    const before: Snapshot = { ids, style, selected, tab }
    const after: Snapshot = { ids: nextIds, style: nextStyle, selected, tab }
    const prefix = track.cursor < 0 ? [before] : [...track.entries.slice(0, track.cursor), before]
    const entries = [...prefix, after].slice(-41)
    setTrack({ entries, cursor: entries.length - 1 })
    setDraft({ ids: nextIds, style: nextStyle })
    dispatch({ ids: nextIds, style: nextStyle }, { ids, style })
  }, [disabled, dispatch, ids, selected, style, tab, track])

  const undoIndex = findStepIndex(track.entries, track.cursor - 1, -1, ids, style)
  const redoIndex = findStepIndex(track.entries, track.cursor + 1, 1, ids, style)

  const stepTo = useCallback((targetIndex: number): boolean => {
    if (disabled || targetIndex < 0) return false
    const target = track.entries[targetIndex]!
    if (rollbackRef.current === null) rollbackRef.current = track
    setTrack({
      entries: track.entries.map((entry, i) => (i === track.cursor ? { ...entry, selected, tab } : entry)),
      cursor: targetIndex,
    })
    setDraft({ ids: target.ids, style: target.style })
    select(target.selected)
    setTab(target.tab)
    dispatch({ ids: target.ids, style: target.style }, { ids, style })
    return true
  }, [disabled, dispatch, ids, selected, style, tab, track])

  return {
    ids, style, resolved, selected, select, setTab,
    canUndo: undoIndex >= 0,
    canRedo: redoIndex >= 0,
    activePreset: matchingPreset(ids),
    isDefaultState: ids.length === 0 && style === 'segmented',
    commit,
    undo: useCallback(() => stepTo(undoIndex), [stepTo, undoIndex]),
    redo: useCallback(() => stepTo(redoIndex), [stepTo, redoIndex]),
  }
}
