import { useRef } from 'react'
import { groups, type Group, type Layout, type ModuleId } from '../../../shared/quota-layout.ts'
import { SIDEBAR_QUOTA_STYLES, type SidebarQuotaStyle } from '../../../shared/contracts.ts'
import type { OpencodeGoKey, Translate } from '../../i18n/index.ts'
import { formatTranslated } from '../../usage/usage-shared.tsx'
import selectCss from '../../Select.module.css'
import css from '../QuotaEditor.module.css'
import { groupOf, type Page } from './state.ts'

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

export function QuotaEditorPanel({
  t,
  disabled,
  ids,
  style,
  layout,
  page,
  selected,
  order,
  active,
  onSelectStyle,
  onSelectTab,
  onReplaceTool,
  onMoveByDelta,
  onToggle,
  onHover,
}: {
  t: Translate
  disabled: boolean
  ids: readonly ModuleId[]
  style: SidebarQuotaStyle
  layout: Layout
  page: Page | undefined
  selected: ModuleId
  order: readonly ModuleId[]
  active: (id: ModuleId) => boolean
  onSelectStyle: (style: SidebarQuotaStyle) => void
  onSelectTab: (page: Page) => void
  onReplaceTool: (current: ModuleId, replacement: ModuleId) => void
  onMoveByDelta: (id: ModuleId, delta: -1 | 1, onBoundaryFocus?: () => void) => void
  onToggle: (id: ModuleId) => void
  onHover: (id: ModuleId | undefined) => void
}) {
  const moveBackRef = useRef<HTMLButtonElement>(null)
  const moveForwardRef = useRef<HTMLButtonElement>(null)

  const label = (id: ModuleId | Group) => t(`editor_${id}`)
  const translate = (key: string, params?: Record<string, unknown>) => t(key as OpencodeGoKey, params)
  const selectedGroup = groupOf(selected)
  const index = order.indexOf(selected)
  const removeTarget = selected === 'content' ? page : selected
  const canRemoveSelected = selected !== 'tabs' && removeTarget !== undefined
  const selectedTitle = selected === 'content' && page ? `${label('content')} · ${label(page)}` : label(selected)
  const unusedTools = groups.tools.filter(id => !active(id))

  return <fieldset className={css.panel} disabled={disabled}>
    <section className={css.panelSection}>
      <div className={css.sectionHead}>
        <strong>{t('editor_style')}</strong>
      </div>
      <div className={css.tiles}>
        {SIDEBAR_QUOTA_STYLES.map(value => (
          <button type="button" key={value} className={css.tileBtn}
            aria-pressed={value === style}
            onClick={() => onSelectStyle(value)}>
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
        {index >= 0 && <span className={css.metaBadge}>{index + 1} / {order.length}</span>}
      </div>
      {index >= 0 ? (
        <div className={css.inspectorCard}>
          <div className={css.inspectorIdentity}>
            <span className={css.groupBadge}>{label(selectedGroup)}</span>
            <span className={css.inspectorName}>{selectedTitle}</span>
          </div>
          {selected === 'content' && layout.pages.length === 2 && (
            <div className={css.inlinePages} role="group" aria-label={t('editor_activePage')}>
              <span className={css.inlineLabel}>{t('editor_activePage')}</span>
              <div className={css.miniSeg}>
                {layout.pages.map(p => (
                  <button key={p} type="button" aria-pressed={page === p}
                    onClick={() => onSelectTab(p)}>{label(p)}</button>
                ))}
              </div>
            </div>
          )}
          {selectedGroup === 'tools' && unusedTools.length > 0 && (
            <select className={`${css.replaceSelect} ${selectCss.picker}`}
              aria-label={t('editor_replace')} value=""
              onChange={e => {
                const nextId = groups.tools.find(k => k === e.target.value)
                if (nextId) onReplaceTool(selected, nextId)
              }}>
              <option value="" disabled>{t('editor_replace')}</option>
              {unusedTools.map(id => <option key={id} value={id}>{label(id)}</option>)}
            </select>
          )}
          <div className={css.actions}>
            <button ref={moveBackRef} type="button" className={css.actionBtn}
              disabled={index <= 0}
              onClick={() => onMoveByDelta(selected, -1, () => {
                requestAnimationFrame(() => moveForwardRef.current?.focus({ preventScroll: true }))
              })}>
              {selectedGroup === 'blocks' ? '↑ ' : '← '}
              {t(selectedGroup === 'blocks' ? 'editor_moveUp' : 'editor_moveLeft')}
            </button>
            <button ref={moveForwardRef} type="button" className={css.actionBtn}
              disabled={index >= order.length - 1}
              onClick={() => onMoveByDelta(selected, 1, () => {
                requestAnimationFrame(() => moveBackRef.current?.focus({ preventScroll: true }))
              })}>
              {selectedGroup === 'blocks' ? '↓ ' : '→ '}
              {t(selectedGroup === 'blocks' ? 'editor_moveDown' : 'editor_moveRight')}
            </button>
            {canRemoveSelected && (
              <button type="button" className={`${css.actionBtn} ${css.dangerBtn}`}
                onClick={() => onToggle(removeTarget)}>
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
            <span className={css.metaBadge}>{enabledCount}/{items.length}</span>
          </div>
          <div className={css.chips}>
            {items.map(id => {
              const isOn = active(id)
              const hiddenOnTrend = isOn && page === 'trend' && (id === 'pool' || id === 'forecast')
              return <button type="button" key={id} className={css.chipBtn}
                aria-pressed={isOn}
                data-muted-on-tab={hiddenOnTrend ? 'true' : undefined}
                title={hiddenOnTrend ? t('editor_trendHint') : undefined}
                onMouseEnter={() => { if (isOn) onHover(id) }}
                onMouseLeave={() => onHover(undefined)}
                onFocus={() => { if (isOn) onHover(id) }}
                onBlur={() => onHover(undefined)}
                onClick={() => onToggle(id)}>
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
}
