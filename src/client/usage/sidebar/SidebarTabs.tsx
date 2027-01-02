import { type KeyboardEvent } from 'react'
import { type QuotaSurfaceSharedProps } from '../usage-shared.tsx'
import { type SidebarPage } from './types.ts'

import segCss from '../../Segmented.module.css'
import css from '../SidebarQuota.module.css'

function QuotaIcon() {
  return <svg className={css.icon} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"
    strokeLinecap="round" aria-hidden="true"><path d="M3 13V8m5 5V3m5 10V6" /></svg>
}

function TrendIcon() {
  return <svg className={css.icon} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2.5 12.5 6 8l3 2.5L13.5 4" /><path d="M10.5 4h3v3" /></svg>
}

function moveSidebarTab(event: KeyboardEvent<HTMLSpanElement>): void {
  if (event.altKey || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
  const tabs = event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')
  const index = event.key === 'Home' ? 0 : event.key === 'End' ? 1 : tabs[0]?.getAttribute('aria-selected') === 'true' ? 1 : 0
  event.preventDefault()
  event.stopPropagation()
  tabs[index]?.focus()
  tabs[index]?.click()
}

export function SidebarPageTabs({ pages = ['quota', 'trend'], dragPage, page, onChange, t, idPrefix, bottom = false }: {
  page: SidebarPage
  onChange: (page: SidebarPage) => void
  t: QuotaSurfaceSharedProps['t']
  idPrefix: string
  dragPage?: (id: SidebarPage) => React.HTMLAttributes<HTMLButtonElement>
  pages?: SidebarPage[]
  bottom?: boolean
}) {
  return <span className={bottom ? css.sidebarBottomNav : `${segCss.track} ${css.sidebarTabs}`} role="tablist" onKeyDown={moveSidebarTab}
    aria-label={t('sidebarQuotaQuickNav')}>
    {pages.map(id => <button key={id} {...dragPage?.(id)} id={`${idPrefix}-tab-${id}`} type="button" role="tab"
      aria-selected={page === id} tabIndex={page === id ? 0 : -1} onClick={() => onChange(id)}>
      {id === 'quota' ? <QuotaIcon /> : <TrendIcon />}
      <span>{t(id === 'quota' ? 'sidebarQuotaTabQuota' : 'sidebarQuotaTabTrend')}</span>
    </button>)}
  </span>
}

export function SidebarQuickTabs({ page, onChange, t, idPrefix }: {
  page: SidebarPage
  onChange: (page: SidebarPage) => void
  t: QuotaSurfaceSharedProps['t']
  idPrefix: string
}) {
  return <span className={`${segCss.mini} ${css.sidebarQuickTabs}`} role="tablist" onKeyDown={moveSidebarTab} aria-label={t('sidebarQuotaQuickNav')}>
    <button id={`${idPrefix}-tab-quota`} type="button" role="tab" aria-selected={page === 'quota'} tabIndex={page === 'quota' ? 0 : -1}
      aria-label={t('sidebarQuotaTabQuota')} title={t('sidebarQuotaTabQuota')} onClick={() => { onChange('quota') }}>
      <QuotaIcon />
    </button>
    <button id={`${idPrefix}-tab-trend`} type="button" role="tab" aria-selected={page === 'trend'} tabIndex={page === 'trend' ? 0 : -1}
      aria-label={t('sidebarQuotaTabTrend')} title={t('sidebarQuotaTabTrend')} onClick={() => { onChange('trend') }}>
      <TrendIcon />
    </button>
  </span>
}

export function NavigationIcon({ settings }: { settings: boolean }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
    {settings ? <path d="M4 6h16M4 12h16M4 18h16M9 3v6m6 0v6m-7 0v6" /> : <>
      <path d="M10 2h4l.6 2.4 2 .9 2.2-1.2 2.9 3-1.3 2.2.7 1.7 2 .6v3l-2.4.7-.9 1.8 1 2-2.8 2.6-2-1.1-2 .7-.5 1.7h-3l-.7-2.2-2-.8-2 1.1-2.7-2.9 1.2-2-.8-2-2.3-.6v-3l2.4-.7.8-2-1.1-2 2.8-2.6 2.1 1.2 1.6-.6z" />
      <circle cx="12" cy="12" r="3.5" />
    </>}
  </svg>
}
