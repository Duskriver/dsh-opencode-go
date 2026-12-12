import css from './Page.module.css'
import { Component, useEffect, useRef, type ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { themeStyle, useGoThemeTokens } from '../presentation.ts'
import { GoRowIcon } from '../GoMark.tsx'
import { setPageTab, usePageTab } from './nav.ts'
import {
  PAGE_TABS,
  TAB_COPY,
  type PageActions,
  type PageShellProps,
  type PageTab,
  type PageTranslate,
  type PageViewProps,
} from './types.ts'
import { AboutPage } from './AboutPage.tsx'
import { AccountsPage } from './AccountsPage.tsx'
import { AdvancedPage } from './AdvancedPage.tsx'
import { AppearancePage } from './AppearancePage.tsx'
import { ModelsPage } from './ModelsPage.tsx'
import { OverviewPage } from './OverviewPage.tsx'
import { UsagePage } from './UsagePage.tsx'

type PageSeats = PageShellProps & Required<Pick<PageShellProps,
  | 'useOpencodeGo' | 't'
  | 'edit' | 'editModelLimits' | 'resetField' | 'save' | 'discard'
  | 'loadModels' | 'setEnabled' | 'setSidebarEntry' | 'setModelEnabled'
  | 'loadAccounts' | 'addAccount' | 'renameAccount' | 'removeAccount'
  | 'selectAccount' | 'setAutoSwitch' | 'replaceAccountKey' | 'moveAccount'>>

function hasEverySeat(props: PageShellProps): props is PageSeats {
  return props.useOpencodeGo !== undefined && props.t !== undefined
    && props.edit !== undefined && props.editModelLimits !== undefined && props.resetField !== undefined
    && props.save !== undefined && props.discard !== undefined
    && props.loadModels !== undefined && props.setEnabled !== undefined && props.setSidebarEntry !== undefined
    && props.setModelEnabled !== undefined
    && props.loadAccounts !== undefined && props.addAccount !== undefined && props.renameAccount !== undefined
    && props.removeAccount !== undefined && props.selectAccount !== undefined && props.setAutoSwitch !== undefined
    && props.replaceAccountKey !== undefined && props.moveAccount !== undefined
}

export function GoPage(props: PageShellProps): ReactNode {
  if (!hasEverySeat(props)) return null
  return <Loaded seats={props} />
}

function Loaded({ seats }: { seats: PageSeats }): ReactNode {
  const state = seats.useOpencodeGo(snapshot => snapshot)
  const tab = usePageTab()
  const tokens = useGoThemeTokens(state.appliedAppearanceTheme)
  const scroller = useRef<HTMLDivElement | null>(null)
  const tabsRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    scroller.current?.scrollTo?.({ top: 0 })
    tabsRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView?.({
      block: 'nearest',
      inline: 'nearest',
    })
  }, [tab])
  const locale = seats.getLocale?.()
  const actions: PageActions = {
    edit: seats.edit,
    editModelLimits: seats.editModelLimits,
    resetField: seats.resetField,
    save: seats.save,
    discard: seats.discard,
    loadModels: seats.loadModels,
    setEnabled: seats.setEnabled,
    setSidebarEntry: seats.setSidebarEntry,
    setModelEnabled: seats.setModelEnabled,
    loadAccounts: seats.loadAccounts,
    addAccount: seats.addAccount,
    resetAddition: seats.resetAddition,
    renameAccount: seats.renameAccount,
    removeAccount: seats.removeAccount,
    selectAccount: seats.selectAccount,
    setAutoSwitch: seats.setAutoSwitch,
    setAutoAssignSubagents: seats.setAutoAssignSubagents,
    setExcludeDefaultFromSubagentPool: seats.setExcludeDefaultFromSubagentPool,
    setSubagentPoolParticipation: seats.setSubagentPoolParticipation,
    replaceAccountKey: seats.replaceAccountKey,
    moveAccount: seats.moveAccount,
    setAccountPlan: seats.setAccountPlan,
    t: seats.t,
    getLocale: seats.getLocale,
    readers: seats.readers,
    probeConnection: seats.probeConnection,
    openPage: next => { setPageTab(next ?? 'overview') },
  }
  const view: PageViewProps = { state, actions, locale, go: setPageTab }
  const statusText = state.enabled ? seats.t('pageStatusOn') : seats.t('pageStatusOff')
  const ready = state.status === 'ready'
  return <div className={css.root} data-opencode-go-page="" style={themeStyle(tokens)}>
    <div className={css.scroller} ref={scroller}>
      <div className={css.page}>
        <header className={css.head}>
          <div className={css.headLead}>
            <span className={css.brandBadge} aria-hidden="true"><GoRowIcon size={22} /></span>
            <div className={css.headMain}>
              <h1 className={css.title}>{seats.t('pageTitle')}</h1>
              <p className={css.sub}>{seats.t('pageSubtitle')}</p>
            </div>
          </div>
          <div className={css.headActions}>
            <span className={css.statusChip} data-on={state.enabled ? 'true' : 'false'} title={statusText}>
              <span className={css.statusDot} aria-hidden="true" />
              <span className={css.statusText}>{statusText}</span>
            </span>
          </div>
        </header>
        {ready ? <div ref={tabsRef} className={css.tabs} role="tablist" aria-label={seats.t('pageTabsLabel')}>
          {PAGE_TABS.map((item, index) => <button key={item} type="button" role="tab"
            id={tabId(item)} aria-selected={tab === item} aria-controls={panelId(item)}
            tabIndex={tab === item ? 0 : -1} className={css.tab}
            onClick={() => { setPageTab(item) }}
            onKeyDown={event => {
              const next = event.key === 'ArrowLeft' ? PAGE_TABS[(index + PAGE_TABS.length - 1) % PAGE_TABS.length]
                : event.key === 'ArrowRight' ? PAGE_TABS[(index + 1) % PAGE_TABS.length]
                  : event.key === 'Home' ? PAGE_TABS[0]
                    : event.key === 'End' ? PAGE_TABS[PAGE_TABS.length - 1] : undefined
              if (next === undefined) return
              event.preventDefault()
              setPageTab(next)
              document.getElementById(tabId(next))?.focus()
            }}>
            {seats.t(TAB_COPY[item])}
            {item === 'advanced' && state.dirty
              ? <span className={css.tabDot} title={seats.t('tabUnsaved')} aria-hidden="true" />
              : null}
          </button>)}
        </div> : null}
        {state.status === 'loading' ? <p className={css.statusNote} role="status">{seats.t('pageLoading')}</p> : null}
        {state.status === 'unavailable' ? <p className={css.statusNote}>{seats.t('pageUnavailable')}</p> : null}
        {ready ? <div key={tab} className={css.body} role="tabpanel" id={panelId(tab)} aria-labelledby={tabId(tab)}>
          <PageBoundary t={seats.t} onRetry={() => { setPageTab('overview') }}>
            <PageBody tab={tab} view={view} />
          </PageBoundary>
        </div> : null}
        {state.dirty || state.failed ? <div className={css.saveBar}>
          <div className={css.saveNote}>
            {state.failed ? <p className={css.saveFailed} role="alert">{seats.t('savedFailed')}</p> : null}
            {!state.writable ? <p className={css.saveReadOnly}>{seats.t('readOnly')}</p> : null}
            {state.writable && state.dirty ? <p className={css.saveReadOnly}>{seats.t('tabUnsaved')}</p> : null}
          </div>
          <div className={css.saveActions}>
            <Button variant="primary" size="md"
              disabled={!state.writable || !state.dirty || state.invalid || state.saving || state.pickerSaving}
              onClick={seats.save}>{state.saving ? seats.t('saving') : seats.t('save')}</Button>
            <Button variant="outline" size="md"
              disabled={!state.writable || !state.dirty || state.saving}
              onClick={seats.discard}>{seats.t('discard')}</Button>
          </div>
        </div> : null}
      </div>
    </div>
  </div>
}

function PageBody({ tab, view }: { tab: PageTab; view: PageViewProps }): ReactNode {
  switch (tab) {
    case 'overview': return <OverviewPage {...view} />
    case 'usage': return <UsagePage {...view} />
    case 'accounts': return <AccountsPage {...view} />
    case 'models': return <ModelsPage {...view} />
    case 'appearance': return <AppearancePage {...view} />
    case 'advanced': return <AdvancedPage {...view} />
    case 'about': return <AboutPage {...view} />
  }
}

const tabId = (tab: PageTab): string => `opencode-go-page-tab-${tab}`
const panelId = (tab: PageTab): string => `opencode-go-page-panel-${tab}`

class PageBoundary extends Component<{ t: PageTranslate; onRetry: () => void; children?: ReactNode }, { failed: boolean }> {
  constructor(props: { t: PageTranslate; onRetry: () => void; children?: ReactNode }) {
    super(props)
    this.state = { failed: false }
  }

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true }
  }

  private retry = (): void => {
    this.setState({ failed: false })
    this.props.onRetry()
  }

  render(): ReactNode {
    if (!this.state.failed) return this.props.children
    return <div className={css.crash} role="alert">
      <h2 className={css.crashTitle}>{this.props.t('pageCrashTitle')}</h2>
      <p className={css.crashHint}>{this.props.t('pageCrashHint')}</p>
      <Button variant="outline" size="sm" onClick={this.retry}>{this.props.t('pageRetry')}</Button>
    </div>
  }
}
