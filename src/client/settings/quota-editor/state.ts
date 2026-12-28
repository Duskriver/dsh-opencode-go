import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { groups, layoutOf, parseModules, type Group, type Layout, type ModuleId } from '../../../shared/quota-layout.ts'
import type { SidebarQuotaStyle } from '../../../shared/contracts.ts'
import type { ImmediateTextField } from '../controller.ts'

export type Page = Layout['pages'][number]
export type PresetKey = keyof typeof PRESETS
export type PreviewWidth = 'narrow' | 'default' | 'wide'

export type EditorValue = {
  ids: ModuleId[]
  style: SidebarQuotaStyle
}

export type Snapshot = EditorValue & {
  selected: ModuleId
  tab?: Page
}

export type QuotaEditCallbacks = {
  onEdit: (field: 'sidebarQuotaModules' | 'sidebarQuotaStyle', text: string) => void
  onEditMany?: (entries: ReadonlyArray<readonly [ImmediateTextField, string]>) => void
}

type HistoryBackup = {
  history: Snapshot[]
  future: Snapshot[]
}

export const PRESETS = {
  standard: [],
  quotaOnly: ['quota', 'tabs', 'content'],
  pool: ['account', 'refresh', 'console', 'quota', 'tabs', 'content', 'pool'],
  trendOnly: ['account', 'refresh', 'trend', 'tabs', 'content'],
} satisfies Record<string, ModuleId[]>

export const PREVIEW_WIDTHS: Record<PreviewWidth, number> = {
  narrow: 260,
  default: 320,
  wide: 380,
}

export function sameIds(a: readonly ModuleId[], b: readonly ModuleId[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index])
}

export function matchingPreset(ids: readonly ModuleId[]): PresetKey | undefined {
  for (const key of Object.keys(PRESETS) as PresetKey[]) {
    if (sameIds(ids, PRESETS[key])) return key
  }
  return undefined
}

export function groupOf(id: ModuleId): Group {
  if (groups.tools.some(k => k === id)) return 'tools'
  if (groups.pages.some(k => k === id)) return 'pages'
  return 'blocks'
}

export function visibleBlocksOf(
  blocks: readonly Layout['blocks'][number][],
  pages: readonly Page[],
  page: Page | undefined,
  quickTabs: boolean,
): Layout['blocks'][number][] {
  return blocks.filter(id => {
    if (id === 'tabs') return pages.length === 2 && !quickTabs
    if (id === 'content') return !!page
    return page !== 'trend' || id === 'dashboard'
  })
}

export function toggleModuleInLayout(
  layout: Layout,
  id: ModuleId,
): { next: ModuleId[]; added: boolean } {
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
    const remainingVisible = groupOrder.filter(item => item !== from)
    const lastVisible = remainingVisible.at(-1)
    const lastIndex = lastVisible ? next.indexOf(lastVisible) : -1
    if (lastIndex < 0) next.push(from)
    else next.splice(lastIndex + 1, 0, from)
  }
  const nextVisible = next.filter(item => groupOrder.includes(item))
  return { next, newPosition: nextVisible.indexOf(from) + 1, total: nextVisible.length }
}

export function replaceToolInLayout(layout: Layout, current: ModuleId, replacement: ModuleId): ModuleId[] {
  return [...layout.tools.map(k => k === current ? replacement : k), ...layout.pages, ...layout.blocks]
}

function findActionableIndex(stack: readonly Snapshot[], ids: readonly ModuleId[], style: SidebarQuotaStyle): number {
  for (let i = stack.length - 1; i >= 0; i--) {
    const entry = stack[i]!
    if (!sameIds(entry.ids, ids) || entry.style !== style) return i
  }
  return -1
}

export function useQuotaEditorState({
  text,
  style: propStyle,
  disabled,
  saving = false,
  failed = false,
  onEdit,
  onEditMany,
}: QuotaEditCallbacks & {
  text: string
  style: SidebarQuotaStyle
  disabled: boolean
  saving?: boolean
  failed?: boolean
}) {
  const propIds = useMemo(() => parseModules(text) ?? [], [text])
  const [draft, setDraft] = useState<EditorValue | null>(null)
  const [selected, select] = useState<ModuleId>('content')
  const [tab, setTab] = useState<Page>()
  const [history, setHistory] = useState<Snapshot[]>([])
  const [future, setFuture] = useState<Snapshot[]>([])
  const rollbackRef = useRef<HistoryBackup | null>(null)
  const wasSavingRef = useRef(false)

  const ids = draft ? draft.ids : propIds
  const style = draft ? draft.style : propStyle
  const layout = useMemo(() => layoutOf(ids, style === 'gauge'), [ids, style])
  const page = tab && layout.pages.includes(tab) ? tab : layout.pages[0]

  const dispatch = useCallback((target: EditorValue, previous: EditorValue) => {
    const entries: Array<readonly [ImmediateTextField, string]> = []
    if (!sameIds(target.ids, previous.ids)) {
      entries.push(['sidebarQuotaModules', JSON.stringify(target.ids)])
    }
    if (target.style !== previous.style) {
      entries.push(['sidebarQuotaStyle', target.style])
    }
    if (entries.length === 0) return
    if (onEditMany) {
      onEditMany(entries)
      return
    }
    for (const [field, value] of entries) {
      onEdit(field as 'sidebarQuotaModules' | 'sidebarQuotaStyle', value)
    }
  }, [onEdit, onEditMany])

  useEffect(() => {
    if (saving) {
      wasSavingRef.current = true
      return
    }
    const settledAsync = wasSavingRef.current
    wasSavingRef.current = false
    if (draft !== null) {
      const landed = sameIds(propIds, draft.ids) && propStyle === draft.style
      if ((failed || (settledAsync && !landed)) && rollbackRef.current !== null) {
        setHistory(rollbackRef.current.history)
        setFuture(rollbackRef.current.future)
      }
      rollbackRef.current = null
      setDraft(null)
    } else if (failed && rollbackRef.current !== null) {
      setHistory(rollbackRef.current.history)
      setFuture(rollbackRef.current.future)
      rollbackRef.current = null
    }
  }, [saving, failed, propIds, propStyle, draft])

  const commit = useCallback((
    nextIds: ModuleId[],
    nextStyle: SidebarQuotaStyle = style,
    mode: 'edit' | 'undo' | 'redo' = 'edit',
    sliceIndex?: number,
  ) => {
    if (disabled) return
    if (sameIds(nextIds, ids) && nextStyle === style) return
    if (rollbackRef.current === null) {
      rollbackRef.current = { history, future }
    }
    const snapshot: Snapshot = { ids, style, selected, tab }
    if (mode === 'edit') {
      setHistory(old => [...old.slice(-39), snapshot])
      setFuture([])
    } else if (mode === 'undo') {
      setHistory(old => old.slice(0, sliceIndex ?? Math.max(0, old.length - 1)))
      setFuture(old => [...old.slice(-39), snapshot])
    } else {
      setFuture(old => old.slice(0, sliceIndex ?? Math.max(0, old.length - 1)))
      setHistory(old => [...old.slice(-39), snapshot])
    }
    const previous: EditorValue = { ids, style }
    const target: EditorValue = { ids: nextIds, style: nextStyle }
    setDraft(target)
    dispatch(target, previous)
  }, [disabled, dispatch, future, history, ids, selected, style, tab])

  const undoIndex = findActionableIndex(history, ids, style)
  const redoIndex = findActionableIndex(future, ids, style)

  const undo = useCallback((): boolean => {
    if (disabled || undoIndex < 0) return false
    const previous = history[undoIndex]!
    commit(previous.ids, previous.style, 'undo', undoIndex)
    select(previous.selected)
    setTab(previous.tab)
    return true
  }, [commit, disabled, history, undoIndex])

  const redo = useCallback((): boolean => {
    if (disabled || redoIndex < 0) return false
    const next = future[redoIndex]!
    commit(next.ids, next.style, 'redo', redoIndex)
    select(next.selected)
    setTab(next.tab)
    return true
  }, [commit, disabled, future, redoIndex])

  return {
    ids,
    style,
    layout,
    page,
    selected,
    select,
    tab,
    setTab,
    canUndo: undoIndex >= 0,
    canRedo: redoIndex >= 0,
    activePreset: matchingPreset(ids),
    isDefaultState: ids.length === 0 && style === 'segmented',
    commit,
    undo,
    redo,
  }
}
