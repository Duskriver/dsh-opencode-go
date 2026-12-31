import segCss from '../Segmented.module.css'
import css from './Section.module.css'
import { Button, Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Translate } from '../i18n/index.ts'
import { type HostScheme, HostSchemeProvider, useGoThemeTokens } from '../theme/host-scheme.ts'
import { themeStyle } from '../theme/tokens.ts'
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { OpencodeGoSectionFace, OpencodeGoSectionState } from './controller.ts'
import { STAGED_TEXT_FIELDS } from './controller.ts'
import { type ConnectionProbeInput, type ProbeEndpointResult } from '../../shared/contracts.ts'
import type { InjectFace } from '@deepseek-ai/dsh-client-ui-slots'
import { AccountsCard } from './Accounts.tsx'
import { AdvancedSettings } from './Advanced.tsx'
import { AppearanceSettings } from './Appearance.tsx'
import { ModelsSettings } from './Models.tsx'
import type { SettingsReceiver, SettingsRequest } from './navigation.ts'
import { SETTINGS_TABS, type SettingsPanel, type SettingsTab } from './tabs.ts'

export type { OpencodeGoSectionState } from './controller.ts'

export interface PageOpenHandle {
  subscribe: (listener: () => void) => () => void
  isAvailable: () => boolean
  open: () => void
}

export interface OpencodeGoSectionInjected extends OpencodeGoSectionFace {
  t: Translate
  hostScheme?: HostScheme
  getLocale?: () => string
  openPage?: () => void
  pageOpen?: PageOpenHandle
  attachNavigation?: (receive: SettingsReceiver) => () => void
  probeConnection?: (input: ConnectionProbeInput) => Promise<ProbeEndpointResult>
}

export type SectionProps = InjectFace<OpencodeGoSectionInjected>
export type OpencodeGoSectionProps = Partial<SectionProps>

export function hasSectionProps(props: OpencodeGoSectionProps): props is SectionProps {
  return typeof props.useOpencodeGo === 'function' && typeof props.t === 'function'
    && typeof props.edit === 'function' && typeof props.resetField === 'function'
    && typeof props.save === 'function' && typeof props.discard === 'function'
    && typeof props.loadModels === 'function' && typeof props.setEnabled === 'function' && typeof props.setSidebarEntry === 'function'
    && typeof props.setAutoEnableNewModels === 'function' && typeof props.setModelEnabled === 'function'
    && typeof props.setModelDefaultEffort === 'function'
    && typeof props.setModelContextWindow === 'function'
    && typeof props.loadAccounts === 'function' && typeof props.addAccount === 'function' && typeof props.renameAccount === 'function'
    && typeof props.removeAccount === 'function' && typeof props.setAccountEnabled === 'function'
    && typeof props.replaceAccountKey === 'function' && typeof props.refreshPool === 'function'
}

export function useLoadModels(state: OpencodeGoSectionState, loadModels?: () => void) {
  useEffect(() => {
    if (state.status === 'ready' && state.models.status === 'idle') loadModels?.()
  }, [state.status, state.models.status, loadModels])
}

export type { SettingsPanel } from './tabs.ts'

export function SettingsContent({ tab, state, actions, locale, surface, onAccountsRevealed }: {
  tab: SettingsPanel
  state: OpencodeGoSectionState
  actions: Omit<OpencodeGoSectionInjected, 'hooks'>
  locale?: string
  surface: 'settings' | 'page'
  onAccountsRevealed?: () => void
}) {
  const { t, edit, resetField } = actions
  const disabled = !state.writable
  switch (tab) {
    case 'accounts':
      return <AccountsCard state={state.accounts} actions={actions} writable={state.writable} t={t} locale={locale}
        surface={surface} onRevealed={onAccountsRevealed} />
    case 'models':
      return <ModelsSettings state={state} t={t} locale={locale} disabled={disabled} surface={surface}
        setAutoEnableNewModels={actions.setAutoEnableNewModels}
        setModelEnabled={actions.setModelEnabled} loadModels={actions.loadModels}
        setModelDefaultEffort={actions.setModelDefaultEffort}
        setModelContextWindow={actions.setModelContextWindow}
        />
    case 'appearance':
      return <AppearanceSettings state={state} t={t} disabled={disabled} saving={state.saving}
        onEdit={edit} onEditMany={actions.editMany} resetField={resetField} surface={surface}
        setSidebarEntry={surface === 'settings' ? actions.setSidebarEntry : undefined} />
    case 'advanced':
      return <AdvancedSettings state={state} t={t} locale={locale} disabled={disabled} saving={state.saving}
        invalidLabel={t('invalidValue')} edit={edit} resetField={resetField} probeConnection={actions.probeConnection} surface={surface} />
  }
}

export function OpencodeGoSection(props: OpencodeGoSectionProps) {
  if (!hasSectionProps(props)) return null
  return <HostSchemeProvider source={props.hostScheme}><Loaded {...props} /></HostSchemeProvider>
}

const noopSubscribe = () => () => {}

function useDialogNavigation(status: OpencodeGoSectionState['status'], attachNavigation: SectionProps['attachNavigation']) {
  const [tab, setTab] = useState<SettingsTab>('overview')
  const pageRef = useRef<HTMLDivElement>(null)
  const selectedTab = useRef<HTMLButtonElement>(null)
  const [request, setRequest] = useState<SettingsRequest | null>(null)
  useLayoutEffect(() => {
    // DSH may also render this section inline on the plugin detail page.
    if (!pageRef.current?.closest('[role="dialog"]')) return
    return attachNavigation?.(next => {
      if (next === 'overview') return setTab('overview')
      setRequest(next)
    })
  }, [attachNavigation])
  useLayoutEffect(() => {
    if (!request || status === 'loading') return
    if (status === 'unavailable') return request.finish(false)
    const target = request.target === 'accounts' ? 'overview' : request.target
    if (target !== tab) return setTab(target)
    // AccountsCard acknowledges the request after expanding.
    if (request.target === 'accounts') return
    selectedTab.current?.focus({ preventScroll: true })
    request.finish(!!selectedTab.current)
  }, [request, status, tab])
  return { pageRef, selectedTab, tab, setTab, request }
}

function Loaded(props: SectionProps) {
  const { t, useOpencodeGo } = props
  const state = useOpencodeGo(snapshot => snapshot)
  const locale = props.getLocale?.()
  const tokens = useGoThemeTokens()
  const { pageRef, selectedTab, tab, setTab, request } = useDialogNavigation(state.status, props.attachNavigation)
  const pageBodyRef = useRef<HTMLDivElement>(null)
  const instance = useId()
  const tabId = (id: SettingsTab) => `opencode-go-tab-${id}-${instance}`
  const panelId = (id: SettingsTab) => `opencode-go-panel-${id}-${instance}`
  const staticOpenPage = useCallback(() => Boolean(props.openPage), [props.openPage])
  const pageAvailable = useSyncExternalStore(
    props.pageOpen?.subscribe ?? noopSubscribe,
    props.pageOpen?.isAvailable ?? staticOpenPage,
    props.pageOpen?.isAvailable ?? staticOpenPage,
  )
  const handleOpenPage = props.pageOpen
    ? (pageAvailable ? props.pageOpen.open : undefined)
    : props.openPage
  useEffect(() => {
    if (pageBodyRef.current && pageBodyRef.current.scrollTop > 0) {
      pageBodyRef.current.scrollTop = 0
    }
  }, [tab])
  useLoadModels(state, props.loadModels)
  if (state.status === 'loading') {
    return <div ref={pageRef} className={css.page} style={themeStyle(tokens)}><p className={css.intro} role="status">{t('settingsLoading')}</p></div>
  }
  if (state.status === 'unavailable') {
    return <div ref={pageRef} className={css.page} style={themeStyle(tokens)}><p className={css.intro}>{t('unavailable')}</p></div>
  }
  const disabled = !state.writable
  const enabledSummary = state.enabled ? t('enabledHint') : t('enabledOff')
  const advancedOverridden = STAGED_TEXT_FIELDS.some(field => state[field].overridden)
  const advancedMarked = state.dirty || advancedOverridden
  const modelsIssue = state.pickerFailed || state.effortFailed || state.models.status === 'failed' || state.models.status === 'ready' && state.models.stale
  const tabs: { id: SettingsTab; label: string; mark?: 'override' | 'issue' }[] = [
    { id: 'overview', label: t('settingsTabOverview') },
    { id: 'models', label: t('settingsTabModels'), mark: modelsIssue ? 'issue' : undefined },
    { id: 'appearance', label: t('settingsTabAppearance') },
    { id: 'advanced', label: t('settingsTabAdvanced'), mark: advancedMarked ? 'override' : undefined },
  ]
  return (
    <div ref={pageRef} className={css.page} style={themeStyle(tokens)}>
      <div ref={pageBodyRef} className={css.pageBody}>
      <div className={css.pageTop}>
        {handleOpenPage
          ? <div className={css.head}>
            <h2 className={css.title}>{t('titleLabel')}</h2>
            <Button variant="outline" size="sm" onClick={() => { handleOpenPage() }}>{t('openFullPage')}</Button>
          </div>
          : <h2 className={css.title}>{t('titleLabel')}</h2>}
      </div>
      <div className={`${segCss.track} ${css.pageTabs}`} role="tablist" aria-label={t('settingsTabsLabel')}>
        {tabs.map((item, index) => <button key={item.id} type="button" role="tab" id={tabId(item.id)}
          ref={tab === item.id ? selectedTab : undefined} aria-selected={tab === item.id} aria-controls={panelId(item.id)}
          data-marked={item.mark ? '' : undefined}
          data-mark-tone={item.mark}
          tabIndex={tab === item.id ? 0 : -1} className={css.pageTab}
          onClick={() => { setTab(item.id) }}
          onKeyDown={event => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
            event.preventDefault()
            const next = event.key === 'Home' ? SETTINGS_TABS[0]
              : event.key === 'End' ? SETTINGS_TABS[SETTINGS_TABS.length - 1]
              : SETTINGS_TABS[(index + (event.key === 'ArrowRight' ? 1 : SETTINGS_TABS.length - 1)) % SETTINGS_TABS.length]
            setTab(next)
            event.currentTarget.ownerDocument.getElementById(tabId(next))?.focus()
          }}>
          {item.label}
          {item.mark ? <span className={css.tabMark} data-tone={item.mark}
            title={t(item.mark === 'issue' ? 'tabIssue' : state.dirty ? 'tabUnsaved' : 'overridden')} aria-hidden="true" /> : null}
        </button>)}
      </div>
      {tab === 'overview' ? <div className={css.tabPanel} role="tabpanel" id={panelId(tab)} aria-labelledby={tabId(tab)}>
      <div className={css.overviewRows}>
      <section className={css.card}>
        <div className={css.overviewToggle}>
          <div className={css.settingCopy}>
            <h3 className={css.cardTitle}>{t('enabledLabel')}</h3>
            <p className={css.settingDesc}>{enabledSummary}</p>
          </div>
          <Switch
            checked={state.enabled}
            label={t('enabledLabel')}
            disabled={disabled || state.saving || state.pickerSaving}
            onChange={props.setEnabled}
          />
        </div>
        {state.enabledFailed ? <p className={css.failedNote} role="alert">{t('enabledFailed')}</p> : null}
      </section>
      <SettingsContent tab="accounts" state={state} actions={props} locale={locale} surface="settings"
        onAccountsRevealed={request?.target === 'accounts' ? () => request.finish(true) : undefined} />
      </div>
      </div> : <div className={css.tabPanel} role="tabpanel" id={panelId(tab)} aria-labelledby={tabId(tab)}>
        <SettingsContent tab={tab} state={state} actions={props} locale={locale} surface="settings" />
      </div>}
      {disabled ? <p className={css.hint}>{t('readOnly')}</p> : null}
      </div>
      <div className={css.actions}>
        {tab === 'advanced' ? <>
          <Button variant="primary" size="md" disabled={disabled || !state.dirty || state.invalid || state.saving || state.pickerSaving} onClick={props.save}>
            {state.saving ? t('saving') : t('save')}
          </Button>
          <Button variant="outline" size="md" disabled={disabled || !state.dirty || state.saving} onClick={props.discard}>
            {t('discard')}
          </Button>
        </> : null}
        <a className={css.starLink} href="https://github.com/Duskriver/dsh-opencode-go"
          target="_blank" rel="noopener noreferrer" title={t('starProjectTitle')}>
          <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true" focusable="false">
            <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
          </svg>
          <span>{t('starProject')}</span>
        </a>
        {tab === 'advanced' && state.failed ? <p className={css.failedNote}>{t('savedFailed')}</p> : null}
      </div>
    </div>
  )
}
