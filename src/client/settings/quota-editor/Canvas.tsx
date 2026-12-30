import {
  Fragment, useId, useMemo, useRef, useState,
  type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject,
} from 'react'
import type { Group, Layout, ModuleId, ResolvedQuotaLayout } from '../../../shared/quota-layout.ts'
import type { AnalyticsRange, SidebarQuotaStyle } from '../../../shared/contracts.ts'
import { GoRowIcon } from '../../GoMark.tsx'
import type { OpencodeGoKey, Translate } from '../../i18n/index.ts'
import { ChartIcon, ChevronRight, FloatIcon, formatTranslated, RefreshIcon } from '../../usage/usage-shared.tsx'
import {
  ForecastPanel, NavigationIcon, PoolVisual, QuotaVisual,
  SidebarPageTabs, SidebarQuickTabs, SidebarTrend, type TrendMetric,
} from '../../usage/SidebarQuotaCard.tsx'
import segCss from '../../Segmented.module.css'
import card from '../../usage/SidebarQuota.module.css'
import css from '../QuotaEditor.module.css'
import { PRESETS, PREVIEW_WIDTHS, type Page, type PresetKey, type PreviewWidth } from './state.ts'
import { useAxisDrag } from './use-axis-drag.ts'

export type CardActionHandlers = {
  onSelect?: (id: ModuleId) => void
  onChangeTab?: (page: Page) => void
  onMoveByDelta?: (id: ModuleId, delta: -1 | 1) => void
  onToggle?: (id: ModuleId) => void
  onReset?: () => void
}

const exampleWindow = (percent: number, hours: number) => (
  { status: 'ok' as const, percent, resetsAt: new Date(Date.now() + hours * 3600000).toISOString() }
)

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

function GripIcon() {
  return <svg className={css.gripIcon} viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
    <circle cx="4" cy="2.5" r="1" /><circle cx="8" cy="2.5" r="1" />
    <circle cx="4" cy="6" r="1" /><circle cx="8" cy="6" r="1" />
    <circle cx="4" cy="9.5" r="1" /><circle cx="8" cy="9.5" r="1" />
  </svg>
}

export function QuotaCardPreview({
  t, style, resolved, readOnly = false, preview = false, disabled = false,
  selected, hoveredId, draggingId, cardRef, suppressClickRef, onStartDrag,
  onSelect, onChangeTab, onMoveByDelta, onToggle, onReset,
}: CardActionHandlers & {
  t: Translate; style: SidebarQuotaStyle; resolved: ResolvedQuotaLayout
  readOnly?: boolean; preview?: boolean; disabled?: boolean
  selected?: ModuleId; hoveredId?: ModuleId; draggingId?: ModuleId | null
  cardRef?: RefObject<HTMLDivElement | null>; suppressClickRef?: RefObject<boolean>
  onStartDrag?: (event: ReactPointerEvent<HTMLElement>, id: ModuleId, group: Group) => void
}) {
  const uid = useId()
  const usage = useMemo(() => ({ rolling: exampleWindow(12, 4), weekly: exampleWindow(28, 136), monthly: exampleWindow(45, 96) }), [])
  const label = (id: ModuleId | Group) => t(`editor_${id}`)
  const translate = (key: string, params?: Record<string, unknown>) => t(key as OpencodeGoKey, params)
  const isEditing = !preview && !readOnly
  const { tools, pages, activePage: page, quickTabs, visibleBlocks } = resolved

  const pageDragProps = (id: Page) => ({
    'data-drag-item': id, 'data-drag-group': 'pages',
    'data-dragging': draggingId === id ? 'true' : undefined,
    'data-picked': isEditing && selected === id ? 'true' : undefined,
    'data-spotlight': isEditing && hoveredId === id ? 'true' : undefined,
    onPointerDown: (e: ReactPointerEvent<HTMLButtonElement>) => { e.stopPropagation(); onStartDrag?.(e, id, 'pages') },
  })

  const icons: Record<Layout['tools'][number], ReactNode> = {
    logo: <GoRowIcon size={21} />, account: <span className={css.accountMock}>Demo ▾</span>,
    refresh: <RefreshIcon />, float: <FloatIcon />,
    console: <NavigationIcon settings={false} />, settings: <NavigationIcon settings />,
  }

  const content: Record<Layout['blocks'][number], ReactNode> = {
    tabs: <SidebarPageTabs dragPage={isEditing ? pageDragProps : undefined} pages={pages} page={page!} idPrefix={uid}
      t={translate} bottom={style === 'gauge'}
      onChange={id => { if (suppressClickRef?.current) return; onChangeTab?.(id); if (isEditing) onSelect?.(id) }} />,
    content: page === 'quota' ? <QuotaVisual t={translate} usage={usage} quotaStyle={style} />
      : <ExampleTrend t={translate} style={style} />,
    pool: <PoolVisual values={[10, 16, 55]} ready={2} total={2} t={translate} compact={style === 'compact'} />,
    forecast: <ForecastPanel forecast={usage.monthly} t={translate} compact={style === 'compact'} />,
    dashboard: <span className={card.sidebarFoot}><span className={card.sidebarHistory}>
      <ChartIcon /><span>{t('analyticsOpen')}</span><ChevronRight />
    </span></span>,
  }

  if (!tools.length && !visibleBlocks.length) {
    return <div className={css.emptyCard}>
      <p>{t('editor_empty')}</p>
      {!readOnly && onReset && <button type="button" className={css.emptyReset} disabled={disabled}
        onClick={onReset}>{t('editor_reset')}</button>}
    </div>
  }

  return <div ref={cardRef} className={`${card.sidebarCard} ${isEditing ? css.editCard : ''}`}
    data-quota-style={style} data-editing={isEditing ? 'true' : undefined}>
    {(tools.length > 0 || isEditing) && (
      <div className={css.tools} data-drag-container="tools" data-empty={!tools.length ? 'true' : undefined}>
        {tools.length === 0 ? <span className={css.emptyToolsHint}>{t('editor_emptyToolbar')}</span>
          : tools.map(id => <Fragment key={id}>
            {id === 'account' && quickTabs && (
              <SidebarQuickTabs page={page ?? 'quota'} idPrefix={uid} t={translate} onChange={next => onChangeTab?.(next)} />
            )}
            <button type="button" data-drag-item={id} data-drag-group="tools" data-id={id}
              data-picked={isEditing && id === selected ? 'true' : undefined}
              data-dragging={draggingId === id ? 'true' : undefined}
              data-spotlight={isEditing && hoveredId === id ? 'true' : undefined}
              aria-label={label(id)} title={label(id)}
              onPointerDown={e => onStartDrag?.(e, id, 'tools')}
              onClick={() => { if (!suppressClickRef?.current && isEditing) onSelect?.(id) }}>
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
          return <div key={id} className={css.module} data-drag-item={id} data-drag-group="blocks" data-block={id}
            data-editable={isEditing ? 'true' : undefined}
            data-picked={directPicked ? 'true' : undefined}
            data-child-picked={picked && !directPicked ? 'true' : undefined}
            data-dragging={draggingId === id ? 'true' : undefined}
            data-spotlight={spotlighted ? 'true' : undefined}
            onPointerDown={e => onStartDrag?.(e, id, 'blocks')}
            onClick={event => {
              if (suppressClickRef?.current || !isEditing) return
              if ((event.target as Element).closest('[data-no-drag]')) return
              if (id === 'tabs' && (event.target as Element).closest('[role="tab"]')) return
              onSelect?.(id)
            }}>
            {isEditing && <div className={css.moduleOverlay}>
              <button type="button" className={css.moduleTag}
                aria-label={formatTranslated(translate, 'editor_dragHandle', { name: blockLabel })}
                onClick={e => { e.stopPropagation(); if (!suppressClickRef?.current) onSelect?.(id) }}>
                <GripIcon /><span>{blockLabel}</span>
              </button>
              <div className={css.moduleQuick} data-no-drag="">
                <button type="button" className={css.quickBtn} disabled={disabled || blockIndex === 0}
                  aria-label={`${t('editor_moveUp')} ${blockLabel}`} title={t('editor_moveUp')}
                  onClick={e => { e.stopPropagation(); onMoveByDelta?.(id, -1) }}>↑</button>
                <button type="button" className={css.quickBtn} disabled={disabled || blockIndex === visibleBlocks.length - 1}
                  aria-label={`${t('editor_moveDown')} ${blockLabel}`} title={t('editor_moveDown')}
                  onClick={e => { e.stopPropagation(); onMoveByDelta?.(id, 1) }}>↓</button>
                {id !== 'tabs' && removable && (
                  <button type="button" className={`${css.quickBtn} ${css.quickDanger}`} disabled={disabled}
                    aria-label={`${t('editor_remove')} ${label(removable)}`} title={t('editor_remove')}
                    onClick={e => { e.stopPropagation(); onToggle?.(removable) }}>×</button>
                )}
              </div>
            </div>}
            {isEditing && id !== 'tabs' ? <div className={css.moduleBody} inert>{content[id]}</div> : content[id]}
          </div>
        })}
      </div>
    )}
  </div>
}

export function QuotaEditorCanvas({
  t, style, resolved, preview, previewWidth, activePreset, disabled, selected, hoveredId, flipCaptureRef,
  onSelectPreset, onPreviewWidth, onDropSlot, onCancelDrag, onDragActiveChange, ...cardHandlers
}: Required<CardActionHandlers> & {
  t: Translate; style: SidebarQuotaStyle; resolved: ResolvedQuotaLayout
  preview: boolean; previewWidth: PreviewWidth; activePreset: PresetKey | undefined
  disabled: boolean; selected: ModuleId; hoveredId: ModuleId | undefined
  flipCaptureRef: RefObject<(() => void) | null>
  onSelectPreset: (preset: PresetKey) => void
  onPreviewWidth: (size: PreviewWidth) => void
  onDropSlot: (from: ModuleId, group: Group, insertBeforeId: ModuleId | null) => void
  onCancelDrag: () => void
  onDragActiveChange: (active: boolean) => void
}) {
  const canvasRef = useRef<HTMLDivElement>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  const markerRef = useRef<HTMLDivElement>(null)
  const layoutKey = `${style}|${resolved.activePage ?? ''}|${resolved.tools.join(',')}|${resolved.pages.join(',')}|${resolved.visibleBlocks.join(',')}`

  const drag = useAxisDrag({
    disabled: preview || disabled, layoutKey, canvasRef, cardRef, markerRef,
    visibleCount: group => (
      group === 'tools' ? resolved.tools.length : group === 'pages' ? resolved.pages.length : resolved.visibleBlocks.length
    ),
    onSelect: cardHandlers.onSelect, onDropSlot, onCancel: onCancelDrag, onDragActiveChange,
  })
  flipCaptureRef.current = drag.captureFlipRects

  return <div ref={canvasRef} className={css.canvas}>
    {!preview ? (
      <div className={`${segCss.track} ${css.segTrack}`} role="group" aria-label={t('editor_presetsLabel')}>
        {(Object.keys(PRESETS) as PresetKey[]).map(key => (
          <button type="button" key={key} className={css.segBtn} disabled={disabled}
            aria-pressed={activePreset === key} onClick={() => onSelectPreset(key)}>{t(`editor_${key}`)}</button>
        ))}
      </div>
    ) : (
      <div className={`${segCss.track} ${css.segTrack}`} role="group" aria-label={t('editor_widthLabel')}>
        {(['narrow', 'default', 'wide'] as const).map(size => (
          <button type="button" key={size} className={css.segBtn} aria-pressed={previewWidth === size}
            onClick={() => onPreviewWidth(size)}>
            {t(`editor_width${size[0]!.toUpperCase()}${size.slice(1)}` as OpencodeGoKey)} · {PREVIEW_WIDTHS[size]}px
          </button>
        ))}
      </div>
    )}
    <div className={css.stageWrap} style={{ maxWidth: preview ? `${PREVIEW_WIDTHS[previewWidth]}px` : undefined }}>
      <QuotaCardPreview t={t} style={style} resolved={resolved} preview={preview} disabled={disabled}
        selected={selected} hoveredId={hoveredId} draggingId={drag.draggingId} cardRef={cardRef}
        suppressClickRef={drag.suppressClickRef} onStartDrag={drag.startPointerDrag} {...cardHandlers} />
    </div>
    <small className={css.canvasHint}>{t(preview ? 'editor_previewHint' : 'editor_drag')}</small>
    <div ref={markerRef} className={css.dropMarker} aria-hidden="true" style={{ display: 'none' }} />
  </div>
}
