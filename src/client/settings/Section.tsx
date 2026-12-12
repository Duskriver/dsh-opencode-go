import css from './Section.module.css'
import { Button, Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import { type Translate, useGoThemeTokens, themeStyle } from '../presentation.ts'
import { useEffect, useRef, useState } from 'react'
import type { OpencodeGoSectionFace, OpencodeGoSectionState } from './controller.ts'
import { STAGED_TEXT_FIELDS } from './controller.ts'
import { type ConnectionProbeInput, type ConnectionProbeResult, resolveGoPlan } from '../../shared/contracts.ts'
import type { InjectFace } from '@deepseek-ai/dsh-client-ui-slots'
import { AccountsCard } from './Accounts.tsx'
import { AdvancedSettings } from './Advanced.tsx'
import { AppearanceSettings } from './Appearance.tsx'
import { HintMark } from './Fields.tsx'
import { ModelsSettings } from './Models.tsx'

const SETTINGS_TABS = ['overview', 'models', 'appearance', 'advanced'] as const
type SettingsTab = typeof SETTINGS_TABS[number]

export type { OpencodeGoSectionState } from './controller.ts'

export interface OpencodeGoSectionInjected extends OpencodeGoSectionFace {
  t: Translate
  getLocale?: () => string
  openPage?: () => void
  probeConnection?: (input: ConnectionProbeInput) => Promise<ConnectionProbeResult>
}

export type SectionProps = InjectFace<OpencodeGoSectionInjected>
export type OpencodeGoSectionProps = Partial<SectionProps>

export function hasSectionProps(props: OpencodeGoSectionProps): props is SectionProps {
  return typeof props.useOpencodeGo === 'function' && typeof props.t === 'function'
    && typeof props.edit === 'function' && typeof props.editModelLimits === 'function' && typeof props.resetField === 'function'
    && typeof props.save === 'function' && typeof props.discard === 'function'
    && typeof props.loadModels === 'function' && typeof props.setEnabled === 'function' && typeof props.setSidebarEntry === 'function'
    && typeof props.setModelEnabled === 'function'
    && typeof props.loadAccounts === 'function' && typeof props.addAccount === 'function' && typeof props.renameAccount === 'function'
    && typeof props.removeAccount === 'function' && typeof props.selectAccount === 'function' && typeof props.setAutoSwitch === 'function'
    && typeof props.replaceAccountKey === 'function' && typeof props.moveAccount === 'function'
}

export function useLoadModels(state: OpencodeGoSectionState, loadModels?: () => void) {
  useEffect(() => {
    if (state.status === 'ready' && state.models.status === 'idle') loadModels?.()
  }, [state.status, state.models.status, loadModels])
}

export type SettingsPanel = 'accounts' | Exclude<SettingsTab, 'overview'>

export function SettingsContent({ tab, state, actions, locale, surface }: {
  tab: SettingsPanel
  state: OpencodeGoSectionState
  actions: Omit<OpencodeGoSectionInjected, 'hooks'>
  locale?: string
  surface: 'settings' | 'page'
}) {
  const { t, edit, resetField } = actions
  const disabled = !state.writable
  switch (tab) {
    case 'accounts':
      return <AccountsCard state={state.accounts} actions={actions} writable={state.writable} t={t} locale={locale}
        fallbackPlan={resolveGoPlan(state.goPlan?.text)} surface={surface} />
    case 'models':
      return <ModelsSettings state={state} t={t} locale={locale} disabled={disabled} surface={surface}
        onEdit={actions.editModelLimits} setModelEnabled={actions.setModelEnabled} loadModels={actions.loadModels}
        onEnableFree={() => { edit('freeEnabled', 'true') }} />
    case 'appearance':
      return <AppearanceSettings state={state} t={t} disabled={disabled} saving={state.saving}
        onEdit={edit} resetField={resetField} surface={surface} />
    case 'advanced':
      return <AdvancedSettings state={state} t={t} locale={locale} disabled={disabled} saving={state.saving}
        invalidLabel={t('invalidValue')} edit={edit} resetField={resetField} probeConnection={actions.probeConnection} surface={surface} />
  }
}

export function OpencodeGoSection(props: OpencodeGoSectionProps) {
  return hasSectionProps(props) ? <Loaded {...props} /> : null
}

function Loaded(props: SectionProps) {
  const { t, useOpencodeGo } = props
  const state = useOpencodeGo(snapshot => snapshot)
  const locale = props.getLocale?.()
  const tokens = useGoThemeTokens(state.appliedAppearanceTheme)
  const [tab, setTab] = useState<SettingsTab>('overview')
  const pageBodyRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (pageBodyRef.current && pageBodyRef.current.scrollTop > 0) {
      pageBodyRef.current.scrollTop = 0
    }
  }, [tab])
  useLoadModels(state, props.loadModels)
  if (state.status === 'loading') {
    return <div className={css.page} style={themeStyle(tokens)}><p className={css.intro} role="status">{t('settingsLoading')}</p></div>
  }
  if (state.status === 'unavailable') {
    return <div className={css.page} style={themeStyle(tokens)}><p className={css.intro}>{t('unavailable')}</p></div>
  }
  const disabled = !state.writable
  const enabledSummary = state.enabled ? t('enabledHint') : t('enabledOff')
  const advancedOverridden = STAGED_TEXT_FIELDS.some(field => state[field].overridden)
  const advancedMarked = state.dirty || advancedOverridden
  const modelsIssue = state.pickerFailed || state.models.status === 'failed' || state.models.status === 'ready' && state.models.stale
  const tabs: { id: SettingsTab; label: string; mark?: 'override' | 'issue' }[] = [
    { id: 'overview', label: t('settingsTabOverview') },
    { id: 'models', label: t('settingsTabModels'), mark: modelsIssue ? 'issue' : undefined },
    { id: 'appearance', label: t('settingsTabAppearance') },
    { id: 'advanced', label: t('settingsTabAdvanced'), mark: advancedMarked ? 'override' : undefined },
  ]
  return (
    <div className={css.page} style={themeStyle(tokens)}>
      <div ref={pageBodyRef} className={css.pageBody}>
      <div className={css.pageTop}>
        {props.openPage
          ? <div className={css.head}>
            <h2 className={css.title}>{t('titleLabel')}</h2>
            <Button variant="outline" size="sm" onClick={props.openPage}>{t('openFullPage')}</Button>
          </div>
          : <h2 className={css.title}>{t('titleLabel')}</h2>}
      </div>
      <div className={css.pageTabs} role="tablist" aria-label={t('settingsTabsLabel')}>
        {tabs.map((item, index) => <button key={item.id} type="button" role="tab" id={`opencode-go-tab-${item.id}`}
          aria-selected={tab === item.id} aria-controls={`opencode-go-panel-${item.id}`}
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
            document.getElementById(`opencode-go-tab-${next}`)?.focus()
          }}>
          {item.label}
          {item.mark ? <span className={css.tabMark} data-tone={item.mark}
            title={t(item.mark === 'issue' ? 'tabIssue' : state.dirty ? 'tabUnsaved' : 'overridden')} aria-hidden="true" /> : null}
        </button>)}
      </div>
      {tab === 'overview' ? <div className={css.tabPanel} role="tabpanel" id="opencode-go-panel-overview" aria-labelledby="opencode-go-tab-overview">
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
      <section className={css.card}>
        <div className={css.overviewToggle}>
          <div className={css.settingCopy}>
            <h3 className={css.cardTitle}>{t('freeEnabledLabel')}<HintMark hint={t('freeEnabledHint')} /></h3>
            <p className={css.settingDesc}>{t('freeEnabledSummary')}</p>
          </div>
          <Switch
            checked={state.freeEnabled.text === 'true'}
            label={t('freeEnabledLabel')}
            disabled={disabled || state.saving}
            onChange={next => { props.edit('freeEnabled', String(next)) }}
          />
        </div>
        {state.writeFailed === 'freeEnabled'
          ? <p className={css.failedNote} role="alert">{t('immediateWriteFailed')}</p> : null}
      </section>
      <section className={css.card}>
        <div className={css.overviewToggle}>
          <div className={css.settingCopy}>
            <h3 className={css.cardTitle}>{t('sidebarEntryLabel')}</h3>
            <p className={css.settingDesc}>{t('sidebarEntrySummary')}</p>
          </div>
          <Switch
            checked={state.sidebarEntry}
            label={t('sidebarEntryLabel')}
            disabled={disabled || state.saving || state.pickerSaving}
            onChange={props.setSidebarEntry}
          />
        </div>
        {state.sidebarEntryFailed
          ? <p className={css.failedNote} role="alert">{t('sidebarEntryFailed')}</p> : null}
      </section>
      <SettingsContent tab="accounts" state={state} actions={props} locale={locale} surface="settings" />
      </div>
      </div> : <div className={css.tabPanel} role="tabpanel" id={`opencode-go-panel-${tab}`} aria-labelledby={`opencode-go-tab-${tab}`}>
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
