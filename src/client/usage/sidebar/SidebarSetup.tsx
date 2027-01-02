import { type RefObject } from 'react'
import { themeStyle } from '../../theme/tokens.ts'
import { useGoThemeTokens } from '../../theme/host-scheme.ts'
import { SidebarCollapseToggle, SidebarPlacementTitle, SidebarPlacementToggle, dragSurfaceProps, type SidebarPlacementChrome } from '../SidebarFloatingFrame.tsx'
import { ChartIcon, RefreshIcon, type QuotaSurfaceSharedProps } from '../usage-shared.tsx'
import { type SidebarVariant } from './types.ts'

import shared from '../UsagePill.module.css'
import css from '../SidebarQuota.module.css'

export function SidebarSetup({
  state, variant, t, openSettings, retry, navigationFailed, openPending, chrome, iconRef, rootRef,
}: {
  state: 'loading' | 'unconfigured' | 'failed' | 'paused' | 'unselected'
  variant: SidebarVariant
  t: QuotaSurfaceSharedProps['t']
  openSettings?: () => void
  retry: () => void
  navigationFailed: boolean
  openPending: boolean
  chrome?: SidebarPlacementChrome
  iconRef: RefObject<HTMLButtonElement | null>
  rootRef: RefObject<HTMLSpanElement | null>
}) {
  const tokens = useGoThemeTokens()
  if (variant === 'sidebar-icon') {
    if (state === 'loading') {
      return <span ref={rootRef} className={shared.root} style={themeStyle(tokens)}>
        <span className={[css.sidebarIcon, css.sidebarIconIdle].join(' ')} role="img"
          aria-label={t('sidebarCredentialChecking')} aria-busy="true"><ChartIcon /></span>
      </span>
    }
    const label = state === 'failed' ? t('sidebarCredentialRetry')
      : navigationFailed ? t('settingsNavigationUnavailable') : t('sidebarQuotaConfigure')
    return <span ref={rootRef} className={shared.root} style={themeStyle(tokens)}>
      <button ref={iconRef} type="button" className={css.sidebarIcon} aria-label={label} title={label}
        disabled={openPending} onClick={state === 'failed' ? retry : openSettings}>
        {state === 'failed' ? <RefreshIcon /> : <ChartIcon />}
      </button>
    </span>
  }
  if (chrome?.floating && chrome.collapsed) {
    return <span ref={rootRef} className={[shared.root, css.sidebarRoot].join(' ')} data-wide="true" style={themeStyle(tokens)}>
      <div className={css.sidebarCompactPill} role="group" aria-label={t('usageTitle')} aria-busy={state === 'loading'}
        {...dragSurfaceProps(chrome, t)}>
        <span className={shared.pillStatus} data-warning="" aria-hidden="true" />
        <strong className={css.sidebarCompactTitle}>OpenCode Go</strong>
        {state === 'loading' ? <span className={css.sidebarCompactMuted} role="status">{t('sidebarCredentialChecking')}</span> : null}
        {state === 'unconfigured' || state === 'paused' || state === 'unselected' ? <button type="button" className={css.sidebarCompactAction} disabled={openPending}
          onClick={openSettings}>{t(openPending ? 'sidebarQuotaOpeningSettings' : 'sidebarQuotaConfigure')}</button> : null}
        {state === 'failed' ? <button type="button" className={css.sidebarCompactAction}
          onClick={retry}>{t('sidebarCredentialRetry')}</button> : null}
        <span className={css.sidebarCompactActions}>
          <SidebarCollapseToggle chrome={chrome} t={t} />
          <SidebarPlacementToggle chrome={chrome} t={t} />
        </span>
      </div>
    </span>
  }
  return <span ref={rootRef} className={[shared.root, css.sidebarRoot].filter(Boolean).join(' ')} data-wide="true" style={themeStyle(tokens)}>
    <div className={css.sidebarCard} data-floating={chrome?.floating ? '' : undefined}
      role="group" aria-label={t('usageTitle')} aria-busy={state === 'loading'}>
      <span className={css.sidebarHead} {...dragSurfaceProps(chrome, t)}>
        <SidebarPlacementTitle />
        <span className={css.sidebarHeadRight}>
          <SidebarCollapseToggle chrome={chrome} t={t} />
          <SidebarPlacementToggle chrome={chrome} t={t} />
        </span>
      </span>
      <div className={css.sidebarCardBody}>
        {state === 'loading' ? <p className={css.sidebarSetupText} role="status">{t('sidebarCredentialChecking')}</p> : null}
        {state === 'unconfigured' || state === 'paused' || state === 'unselected' ? <>
          <p className={css.sidebarSetupText}>{t(state === 'unselected' ? 'singleMissing' : state === 'paused' ? 'poolPaused' : 'sidebarQuotaSetupHint')}</p>
          <button type="button" className={css.sidebarSetupAction} disabled={openPending}
            onClick={openSettings}>{t(openPending ? 'sidebarQuotaOpeningSettings' : 'sidebarQuotaConfigure')}</button>
        </> : null}
        {state === 'failed' ? <>
          <p className={css.sidebarSetupText} role="alert">{t('sidebarCredentialFailed')}</p>
          <button type="button" className={css.sidebarSetupAction} onClick={retry}>{t('sidebarCredentialRetry')}</button>
        </> : null}
        {navigationFailed ? <p className={css.sidebarSetupStatus} role="status">{t('settingsNavigationUnavailable')}</p> : null}
      </div>
    </div>
  </span>
}
