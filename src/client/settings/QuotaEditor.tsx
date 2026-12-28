import { Fragment, useMemo, useId, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { groups, layoutOf, parseModules, type ModuleId, type Group, type Layout } from '../../shared/quota-layout.ts'
import { SIDEBAR_QUOTA_STYLES, type AnalyticsRange, type SidebarQuotaStyle } from '../../shared/contracts.ts'
import { GoRowIcon } from '../GoMark.tsx'
import type { Translate, OpencodeGoKey } from '../i18n/index.ts'
import { ChartIcon, ChevronRight, FloatIcon, RefreshIcon } from '../usage/usage-shared.tsx'
import { ForecastPanel, NavigationIcon, PoolVisual, QuotaVisual, SidebarPageTabs, SidebarQuickTabs, SidebarTrend, type TrendMetric } from '../usage/SidebarQuotaCard.tsx'
import card from '../usage/SidebarQuota.module.css'
import css from './QuotaEditor.module.css'

type Snapshot = { ids: ModuleId[]; style: SidebarQuotaStyle }
type Page = Layout['pages'][number]
const presets = {
  standard: [],
  quotaOnly: ['quota', 'tabs', 'content'],
  pool: ['account', 'refresh', 'console', 'quota', 'tabs', 'content', 'pool'],
  trendOnly: ['account', 'refresh', 'trend', 'tabs', 'content'],
} satisfies Record<string, ModuleId[]>

function example(percent: number, hours: number) {
  return { status: 'ok' as const, percent, resetsAt: new Date(Date.now() + hours * 3600000).toISOString() }
}

function ExampleTrend({ style, t }: { style: SidebarQuotaStyle; t: (key: string) => string }) {
  const [range, setRange] = useState<AnalyticsRange>('7d')
  const [metric, setMetric] = useState<TrendMetric>('tokens')
  const report = useMemo(() => {
    const length = range === '7d' ? 7 : 30
    const now = Date.now()
    return { byDay: Array.from({ length }, (_, i) => {
      const day = new Date(now - (length - 1 - i) * 86400000).toISOString().slice(0, 10)
      const requests = 20 + i * 37 % 63
      return { day, requests: String(requests), tokens: String(requests * (7000 + i * 37)), costMicroCents: String(requests * 2300000) }
    }) }
  }, [range])
  return <div className={card.sidebarStage} data-auto="trend">
    <SidebarTrend report={report} failure={null} loading={false} range={range} metric={metric}
      onRange={setRange} onMetric={setMetric} onRetry={() => {}} style={style} t={t} />
  </div>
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
  const dialog = useRef<HTMLDialogElement>(null)
  const [open, setOpen] = useState(false)
  const { t, disabled } = props
  return <div className={css.summary}>
    <div className={css.heading}>
      <span>{t(enabled ? 'editor_current' : 'editor_title')}</span>
      <button type="button" className={css.launch} disabled={disabled} aria-haspopup="dialog"
        onClick={() => {
          setOpen(true)
          dialog.current?.showModal()
        }}>{t('editor_customize')}</button>
    </div>
    {enabled && <div className={css.current} inert aria-hidden="true">
      <EditorContent {...props} readOnly />
    </div>}
    <dialog ref={dialog} className={css.dialog} aria-label={t('editor_title')} onClose={() => setOpen(false)}>
      {open && <EditorContent {...props} close={() => dialog.current?.close()} />}
    </dialog>
  </div>
}

function EditorContent({ t, style, text, disabled, failed, onEdit, readOnly = false, close }: EditorProps & {
  readOnly?: boolean
  close?: () => void
}) {
  const [preview, setPreview] = useState(readOnly)
  const [selected, select] = useState<ModuleId>('content')
  const [tab, setTab] = useState<Page>()
  const [history, setHistory] = useState<Snapshot[]>([])
  const [target, setTarget] = useState<ModuleId>()
  const dragging = useRef<ModuleId | undefined>(undefined)
  const uid = useId()
  const ids = parseModules(text) ?? []
  const { tools, pages, blocks } = layoutOf(ids, style === 'gauge')
  const page = tab && pages.includes(tab) ? tab : pages[0]
  const usage = { rolling: example(12, 4), weekly: example(28, 136), monthly: example(45, 96) }
  const label = (id: ModuleId | Group) => t(`editor_${id}`)
  const translate = (key: string, params?: Record<string, unknown>) => t(key as OpencodeGoKey, params)
  const groupOf = (id: ModuleId): Group => groups.tools.some(k => k === id) ? 'tools'
    : groups.pages.some(k => k === id) ? 'pages' : 'blocks'
  const active = (id: ModuleId) => [...tools, ...pages, ...blocks].includes(id)
  const selectedGroup = groupOf(selected)
  const quickTabs = !ids.length && style === 'compact' && preview
  const visibleBlocks = blocks.filter(id => {
    if (id === 'tabs') return pages.length === 2 && !quickTabs
    if (id === 'content') return !!page
    return page !== 'trend' || id === 'dashboard'
  })
  const visible = (group: Group): ModuleId[] => group === 'tools' ? tools : group === 'pages' ? pages : visibleBlocks
  const order = visible(selectedGroup)
  const index = order.indexOf(selected)
  function save(next: ModuleId[], nextStyle = style, undo = false) {
    const changed = JSON.stringify(next) !== JSON.stringify(ids)
    if (disabled || (!changed && nextStyle === style)) return
    setHistory(old => undo ? old.slice(0, -1) : [...old.slice(-39), { ids, style }])
    if (changed) onEdit('sidebarQuotaModules', JSON.stringify(next))
    if (nextStyle !== style) onEdit('sidebarQuotaStyle', nextStyle)
  }
  function toggle(id: ModuleId) {
    if (disabled) return
    const group = groupOf(id)
    const next: ModuleId[] = [...tools, ...pages, ...blocks]
    if (active(id)) {
      next.splice(next.indexOf(id), 1)
      select('content')
    } else {
      const position = group === 'tools' ? tools.length : group === 'pages' ? tools.length + pages.length
        : next.includes('dashboard') ? next.indexOf('dashboard') : next.length
      next.splice(position, 0, id)
      select(id)
      if (id === 'trend' || id === 'quota') setTab(id)
      if (id === 'pool' || id === 'forecast') setTab('quota')
    }
    save(next)
  }
  function move(from: ModuleId, to?: ModuleId) {
    if (!to || from === to || groupOf(from) !== groupOf(to)) return
    const next = [...tools, ...pages, ...blocks]
    const i = next.indexOf(from)
    const j = next.indexOf(to)
    if (i < 0 || j < 0) return
    next.splice(i, 1)
    next.splice(j, 0, from)
    select(from)
    if (from === 'quota' || from === 'trend') setTab(from)
    save(next)
  }
  function dragProps(id: ModuleId) {
    return {
      draggable: !preview && !disabled,
      'data-target': target === id || undefined,
      onDragStart(e: DragEvent) {
        e.stopPropagation()
        dragging.current = id
        e.dataTransfer.effectAllowed = 'move'
        e.dataTransfer.setData('text/plain', id)
      },
      onDragOver(e: DragEvent) {
        const from = dragging.current
        if (!from || groupOf(from) !== groupOf(id)) return
        e.stopPropagation()
        e.preventDefault()
        setTarget(id)
      },
      onDrop(e: DragEvent) {
        if (!dragging.current || groupOf(dragging.current) !== groupOf(id)) return
        e.preventDefault()
        e.stopPropagation()
        move(dragging.current, id)
        dragging.current = undefined
        setTarget(undefined)
      },
      onDragEnd() { dragging.current = undefined; setTarget(undefined) },
    }
  }
  const icons = {
    logo: <GoRowIcon size={21} />, account: 'Demo ﹀', refresh: <RefreshIcon />, float: <FloatIcon />,
    console: <NavigationIcon settings={false} />, settings: <NavigationIcon settings />,
  }
  const content: Record<Layout['blocks'][number], ReactNode> = {
    tabs: <SidebarPageTabs dragPage={dragProps} pages={pages} page={page} idPrefix={uid} t={translate} bottom={style === 'gauge'}
      onChange={id => { setTab(id); select(id) }} />,
    content: page === 'quota' ? <QuotaVisual t={translate} usage={usage} quotaStyle={style} />
      : <ExampleTrend t={translate} style={style} />,
    pool: <PoolVisual values={[10, 16, 55]} ready={2} total={2} t={translate} compact={style === 'compact'} />,
    forecast: <ForecastPanel forecast={usage.monthly} t={translate} compact={style === 'compact'} />,
    dashboard: <span className={card.sidebarFoot}><span className={card.sidebarHistory}>
      <ChartIcon /><span>{t('analyticsOpen')}</span><ChevronRight />
    </span></span>,
  }
  const remove = selected === 'content' ? page : selected
  const showStyles = page === 'quota' && (selected === 'content' || selected === 'quota')
  const sample = tools.length || visibleBlocks.length ? <div className={card.sidebarCard} data-quota-style={style}>
    {!!tools.length && <div className={css.tools}>
      {tools.map(id => <Fragment key={id}>
        {id === 'account' && quickTabs && <SidebarQuickTabs page={page} idPrefix={uid} t={translate} onChange={setTab} />}
        <button type="button" {...dragProps(id)}
          aria-label={label(id)} title={label(id)} data-id={id} data-picked={!preview && id === selected || undefined}
          onClick={() => select(id)}>{icons[id]}</button>
      </Fragment>)}
    </div>}
    {!!visibleBlocks.length && <div className={card.sidebarCardBody}>
      {visibleBlocks.map(id => {
        const removable = id === 'content' ? page : id
        return <div key={id} className={css.module} {...dragProps(id)}
          data-picked={!preview && selected === id || undefined}
          onClick={event => { if (!(event.target as Element).closest('button')) select(id) }}>
          {!preview && <button type="button" className={css.handle} aria-label={label(id)}
            onClick={() => select(id)}>⠿</button>}
          {content[id]}
          {!preview && id !== 'tabs' && <button type="button" className={css.remove}
            aria-label={t('editor_remove') + ' ' + label(removable)} onClick={() => toggle(removable)}>×</button>}
        </div>
      })}
    </div>}
  </div> : <small>{t('editor_empty')}</small>
  if (readOnly) return sample
  return <>
    <div className={css.bar}>
      <strong>{t('editor_title')}</strong>
      <button type="button" disabled={disabled || !history.length} onClick={() => {
        const previous = history.at(-1)
        if (previous) save(previous.ids, previous.style, true)
        select('content')
        setTab(undefined)
      }}>↶ {t('editor_undo')}</button>
      <button type="button" disabled={disabled} onClick={() => {
        save([], 'segmented')
        select('content')
        setTab(undefined)
      }}>{t('editor_reset')}</button>
      <button type="button" onClick={() => setPreview(!preview)}>{t(preview ? 'editor_edit' : 'editor_preview')}</button>
      <button type="button" className={css.done} onClick={close}>{t('editor_close')}</button>
    </div>
    <div className={css.workspace}>
      <div className={css.canvas}>
        {!preview && <div className={css.presets}>
          {(Object.keys(presets) as Array<keyof typeof presets>).map(key =>
            <button type="button" key={key} disabled={disabled} onClick={() => {
              save(presets[key])
              select('content')
              setTab(undefined)
            }}>{t(`editor_${key}`)}</button>)}
        </div>}
        {sample}
        <small>{t(preview ? 'editor_sample' : 'editor_drag')}</small>
      </div>
      {!preview && <fieldset className={css.panel} disabled={disabled}>
        {index >= 0 && <>
          <strong>{showStyles ? t('editor_style') : label(selected)}</strong>
          {showStyles && <div className={css.tiles}>
            {SIDEBAR_QUOTA_STYLES.map((value, i) => <button type="button" key={value}
              aria-pressed={value === style} onClick={() => save(ids, value)}>
              <svg viewBox="0 0 54 38" aria-hidden="true"><path d={[
                'M3 6h12 M3 18h36 M3 30h24', 'M14 6a12 12 0 1 0 1 0 M34 12h17M34 24h10',
                'M3 7h7 M17 7h34 M3 18h7 M17 18h22 M3 29h7 M17 29h26',
              ][i]} /></svg>{t(`sidebarQuotaStyle_${value}`)}
            </button>)}
          </div>}
          {selectedGroup === 'tools' && tools.length < groups.tools.length &&
            <select aria-label={t('editor_replace')} value="" onChange={e => {
              const id = groups.tools.find(k => k === e.target.value)
              if (!id) return
              save([...tools.map(k => k === selected ? id : k), ...pages, ...blocks])
              select(id)
            }}>
              <option value="" disabled>{t('editor_replace')}</option>
              {groups.tools.filter(id => !active(id)).map(id => <option key={id} value={id}>{label(id)}</option>)}
            </select>}
          <div className={css.actions}>
            {([-1, 1] as const).map(delta => <button key={delta} type="button" disabled={!order[index + delta]}
              onClick={() => move(selected, order[index + delta])}>
              {(selectedGroup === 'blocks' ? delta < 0 ? '↑ ' : '↓ ' : delta < 0 ? '← ' : '→ ')}
              {t(delta < 0 ? 'editor_before' : 'editor_after')}</button>)}
            {selected !== 'tabs' && <button type="button" onClick={() => toggle(remove)}>{t('editor_remove')}</button>}
          </div>
        </>}
        <strong>{t('editor_library')}</strong>
        {(['tools', 'pages', 'blocks'] as const).map(group => <div key={group}>
          <small>{label(group)}</small>
          <div className={css.chips}>
            {groups[group].map(id => id === 'tabs' || id === 'content' ? null :
              <button type="button" key={id} aria-pressed={active(id)} onClick={() => toggle(id)}>
                <span aria-hidden="true">{active(id) ? '✓ ' : '＋ '}</span>{label(id)}
              </button>)}
          </div>
        </div>)}
        <small>{t('editor_hint')} {page === 'trend' ? t('editor_trendHint') : active('pool') ? t('editor_poolHint') : ''}</small>
      </fieldset>}
    </div>
    {failed ? <p role="alert">{t('immediateWriteFailed')}</p> : !preview && <small>{t('editor_sample')}</small>}
  </>
}
