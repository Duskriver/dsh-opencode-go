import { useState } from 'react'
import shared from './Section.module.css'
import css from './Appearance.module.css'
import { UsageTriggerPreview } from '../usage/UsageTrigger.tsx'
import { Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Translate } from '../i18n/index.ts'
import { type GoThemeTokens, GO_THEME_TOKENS, themeStyle } from '../theme/tokens.ts'
import { useHostScheme } from '../theme/host-scheme.ts'
import type { TextField, OpencodeGoSectionState } from './controller.ts'
import {
  SIDEBAR_QUOTA_STYLES, resolveSidebarQuotaStyle,
  USAGE_DISPLAY_MODES,
  USAGE_PILL_STYLES,
  DEFAULT_USAGE_PILL_STYLE,
  USAGE_PANEL_STYLES, resolveUsagePanelStyle, type UsagePanelStyle,
  DEFAULT_SHOW_MODEL_MULTIPLIER,
  type UsagePillStyle,
  OPENCODE_GO_THEMES,
} from '../../shared/contracts.ts'
import { HintMark, ValueField } from './Fields.tsx'

const APPEARANCE_TAB_FIELDS = ['appearanceTheme', 'showSidebarQuota', 'showComposerUsage', 'sidebarQuotaStyle',
  'showModelMultiplier', 'usagePillStyle', 'usagePanelStyle', 'usagePillBorder', 'usageDisplay'] as const

const SANDBOX_ALERT_WINDOWS = {
  rolling: { status: 'ok' as const, percent: 86, resetsAt: '2026-11-17T00:00:00Z' },
  weekly: { status: 'ok' as const, percent: 64, resetsAt: '2026-11-24T00:00:00Z' },
  monthly: { status: 'ok' as const, percent: 92, resetsAt: '2026-12-01T00:00:00Z' },
}

export function AppearanceSettings({ state, t, disabled, saving, onEdit, resetField, setSidebarEntry, surface = 'settings' }: {
  state: OpencodeGoSectionState
  t: Translate
  disabled: boolean
  saving: boolean
  onEdit: (field: TextField, text: string) => void
  resetField: (field: TextField) => void
  setSidebarEntry?: (next: boolean) => void
  surface?: 'settings' | 'page'
}) {
  const scheme = useHostScheme()
  const draftTheme = state.appearanceTheme.text === 'classic' ? 'classic' : 'native'
  const tokens = GO_THEME_TOKENS[draftTheme][scheme]
  const locked = disabled || state.saving
  const [sandboxAlert, setSandboxAlert] = useState(false)
  const [sidebarExpanded, setSidebarExpanded] = useState(false)

  const selectedQuotaStyle = resolveSidebarQuotaStyle(state.sidebarQuotaStyle.text)
  const quotaStyleId = 'opencode-go-sidebar-quota-style'
  const composerUsageEnabled = state.showComposerUsage.text !== 'false'
  const sidebarOff = state.showSidebarQuota.text !== 'true'
  const showSidebarLayouts = !sidebarOff || sidebarExpanded
  const themeId = 'opencode-go-appearance-theme'
  const themeDescribedBy = state.appearanceTheme.invalid ? `${themeId}-hint ${themeId}-error` : `${themeId}-hint`
  const styleId = 'opencode-go-usage-pill-style'
  const styleDescribedBy = state.usagePillStyle.invalid ? `${styleId}-hint ${styleId}-error` : `${styleId}-hint`
  const selectedStyle = (USAGE_PILL_STYLES as readonly string[]).includes(state.usagePillStyle?.text ?? '')
    ? (state.usagePillStyle.text as UsagePillStyle)
    : DEFAULT_USAGE_PILL_STYLE
  const panelStyleId = 'opencode-go-usage-panel-style'
  const selectedPanelStyle = resolveUsagePanelStyle(state.usagePanelStyle?.text)
  const panelStyleDescribedBy = state.usagePanelStyle?.invalid ? `${panelStyleId}-hint ${panelStyleId}-error` : `${panelStyleId}-hint`
  const borderEnabled = state.usagePillBorder?.text !== 'false'
  const composerOff = state.usageDisplay?.text === 'off'
  const canReset = APPEARANCE_TAB_FIELDS.some(field => state[field]?.overridden || state[field]?.invalid)
  const writeFailed = state.writeFailed !== undefined
    && (APPEARANCE_TAB_FIELDS as readonly string[]).includes(state.writeFailed)

  return <div className={css.root} data-surface={surface}>
    <section className={css.group}>
      <div className={css.groupHeader}>
        <span className={css.groupTitle}>{t('appearanceGroupTheme')}</span>
        <span className={css.groupNote}>{t('appearanceImmediateNote')}</span>
      </div>
      <div className={css.groupCard}>
        <fieldset className={css.fieldset} role="radiogroup" aria-labelledby={`${themeId}-label`}
          aria-describedby={themeDescribedBy} aria-invalid={state.appearanceTheme.invalid || undefined}>
          <legend id={`${themeId}-label`} className={css.srOnly}>{t('appearanceThemeLabel')}</legend>
          <p id={`${themeId}-hint`} className={css.srOnly}>{t('appearanceThemeHint')}</p>
          <div className={css.themeGrid}>
            {OPENCODE_GO_THEMES.map(value => {
              const selected = state.appearanceTheme.text === value
              return <label key={value} className={css.pickCard}
                data-selected={selected} data-disabled={locked}>
                <input type="radio" name={themeId} value={value} className={css.srOnly}
                  aria-label={t(`appearanceTheme_${value}`)}
                  checked={selected} disabled={locked} aria-describedby={themeDescribedBy}
                  onChange={() => { onEdit('appearanceTheme', value) }} />
                <span className={css.themeTop} style={themeStyle(GO_THEME_TOKENS[value][scheme])}>
                  <span className={css.themeTitle} data-theme-id={value}>{t(`appearanceTheme_${value}`)}</span>
                  <span className={css.themeSwatches} aria-hidden="true">
                    <i className={css.swatchAccent} />
                    <i className={css.swatchSuccess} />
                    <i className={css.swatchWarn} />
                  </span>
                </span>
                <span className={css.themeSub}>{t(`appearanceThemeTag_${value}`)}</span>
                <span className={css.themeSampleRow} style={themeStyle(GO_THEME_TOKENS[value][scheme])} aria-hidden="true">
                  <span className={css.themeSampleText}>{t('usageRollingShort')} 24% · {t('usageWeekShort')} 48%</span>
                  <span className={css.themeSampleTrack}><i /></span>
                </span>
              </label>
            })}
          </div>
          {state.appearanceTheme.invalid
            ? <p id={`${themeId}-error`} className={shared.rowInvalid} role="alert">{t('invalidValue')}</p> : null}
        </fieldset>
      </div>
    </section>

    <section className={css.group}>
      <div className={css.groupHeader}>
        <span className={css.groupTitle}>{t('appearanceGroupComposer')}</span>
        {composerOff ? <span className={css.groupNote}>{t('usageDisplayOffNote')}</span> : null}
      </div>
      <div className={css.groupCard}>
        <div className={css.fieldRow}>
          <ValueField
            id="opencode-go-usage-display"
            label={t('usageDisplayLabel')}
            summary={t('usageDisplaySummary')}
            hint={t('usageDisplayHint')}
            field={state.usageDisplay}
            options={USAGE_DISPLAY_MODES.map(value => ({ value, label: t(`usageDisplay_${value}`) }))}
            invalidLabel={t('invalidValue')}
            disabled={locked}
            onEdit={text => { onEdit('usageDisplay', text) }}
          />
        </div>
        <div className={css.switchRow}>
          <div className={shared.settingCopy}>
            <div className={shared.rowLabel}>
              <span className={shared.rowTitle}>{t('showComposerUsageLabel')}</span>
              <HintMark hint={t('showComposerUsageHint')} />
            </div>
            <p className={shared.settingDesc}>{t('showComposerUsageSummary')}</p>
          </div>
          <Switch checked={composerUsageEnabled} label={t('showComposerUsageLabel')}
            disabled={locked}
            onChange={next => { onEdit('showComposerUsage', String(next)) }} />
        </div>
        <div className={css.zone} data-inactive={composerOff ? 'true' : undefined}>
          <fieldset className={css.blockField} role="radiogroup" aria-labelledby={`${styleId}-label`}
            aria-describedby={styleDescribedBy} aria-invalid={state.usagePillStyle.invalid || undefined}>
            <div className={css.panelStyleTop}>
              <div className={shared.settingCopy}>
                <legend className={css.panelLegend}>
                  <span id={`${styleId}-label`} className={shared.rowTitle}>{t('usagePillStyleLabel')}</span>
                </legend>
                <p id={`${styleId}-hint`} className={shared.settingDesc}>{t(`appearancePillDesc_${selectedStyle}`)}</p>
              </div>
              <div className={css.modeSeg} role="group" aria-label={t('appearanceSandboxTitle')}>
                <button type="button" className={css.modeSegBtn}
                  data-active={!sandboxAlert ? 'true' : undefined}
                  aria-pressed={!sandboxAlert}
                  onClick={() => { setSandboxAlert(false) }}>
                  {t('appearanceSandboxNormalToggle')}
                </button>
                <button type="button" className={css.modeSegBtn}
                  data-active={sandboxAlert ? 'true' : undefined}
                  data-tone="alert"
                  aria-pressed={sandboxAlert}
                  onClick={() => { setSandboxAlert(true) }}>
                  {t('appearanceSandboxAlertToggle')}
                </button>
              </div>
            </div>
            <div className={css.pillTray}>
              <div className={css.pillStage} style={themeStyle(tokens)} data-appearance-sandbox="">
                <UsageTriggerPreview style={selectedStyle} border={borderEnabled}
                  rolling={sandboxAlert ? SANDBOX_ALERT_WINDOWS.rolling : undefined}
                  weekly={sandboxAlert ? SANDBOX_ALERT_WINDOWS.weekly : undefined}
                  monthly={sandboxAlert ? SANDBOX_ALERT_WINDOWS.monthly : undefined}
                  rollingShort={t('usageRollingShort')} weekShort={t('usageWeekShort')}
                  monthShort={t('usageMonthShort')}
                  accountName={sandboxAlert ? undefined : t('appearanceSandboxAccount')}
                  className={css.appearanceSample} />
              </div>
              <div className={css.pillChipTrack}>
                {USAGE_PILL_STYLES.map(value => {
                  const selected = selectedStyle === value
                  return <label key={value} className={css.pillChip}
                    data-selected={selected} data-disabled={locked}>
                    <input type="radio" name={styleId} value={value} className={css.srOnly}
                      aria-label={t(`usagePillStyle_${value}`)}
                      checked={selected} disabled={locked} aria-describedby={styleDescribedBy}
                      onChange={() => { onEdit('usagePillStyle', value) }} />
                    <span>{t(`usagePillStyle_${value}`)}</span>
                  </label>
                })}
              </div>
            </div>
            {state.usagePillStyle.invalid
              ? <p id={`${styleId}-error`} className={shared.rowInvalid} role="alert">{t('invalidValue')}</p> : null}
          </fieldset>
          <div className={css.switchRow}>
            <div className={shared.settingCopy}>
              <div className={shared.rowLabel}>
                <span className={shared.rowTitle}>{t('usagePillBorderLabel')}</span>
              </div>
              <p className={shared.settingDesc}>{t('usagePillBorderSummary')}</p>
            </div>
            <Switch checked={borderEnabled} label={t('usagePillBorderLabel')}
              disabled={locked}
              onChange={next => { onEdit('usagePillBorder', String(next)) }} />
          </div>
          <fieldset className={css.blockField} role="radiogroup" aria-labelledby={`${panelStyleId}-label`}
            aria-describedby={panelStyleDescribedBy} aria-invalid={state.usagePanelStyle?.invalid || undefined}>
            <div className={css.panelStyleTop}>
              <div className={shared.settingCopy}>
                <legend className={css.panelLegend}>
                  <span id={`${panelStyleId}-label`} className={shared.rowTitle}>{t('usagePanelStyleLabel')}</span>
                </legend>
                <p id={`${panelStyleId}-hint`} className={shared.settingDesc}>{t('usagePanelStyleHint')}</p>
              </div>
              <div className={css.segGroup}>
                {USAGE_PANEL_STYLES.map(style => {
                  const selected = selectedPanelStyle === style
                  return <label key={style} className={css.segItem}
                    data-selected={selected} data-disabled={locked}>
                    <input type="radio" name={panelStyleId} value={style} className={css.srOnly}
                      aria-label={t(`usagePanelStyle_${style}`)}
                      checked={selected} disabled={locked} aria-describedby={panelStyleDescribedBy}
                      onChange={() => { onEdit('usagePanelStyle', style) }} />
                    <span>{t(`usagePanelStyle_${style}`)}</span>
                  </label>
                })}
              </div>
            </div>
            <div className={css.previewStage} style={themeStyle(tokens)}>
              <PanelStylePreview style={selectedPanelStyle} tokens={tokens} />
            </div>
            {state.usagePanelStyle?.invalid
              ? <p id={`${panelStyleId}-error`} className={shared.rowInvalid} role="alert">{t('invalidValue')}</p> : null}
          </fieldset>
        </div>
      </div>
    </section>

    <section className={css.group}>
      <div className={css.groupHeader}>
        <span className={css.groupTitle}>{t('appearanceGroupWorkspace')}</span>
      </div>
      <div className={css.groupCard}>
        {setSidebarEntry ? <>
          <div className={css.switchRow}>
            <div className={shared.settingCopy}>
              <span className={shared.rowTitle}>{t('sidebarEntryLabel')}</span>
              <p className={shared.settingDesc}>{t('sidebarEntrySummary')}</p>
            </div>
            <Switch checked={state.sidebarEntry} label={t('sidebarEntryLabel')}
              disabled={locked || state.pickerSaving} onChange={setSidebarEntry} />
          </div>
          {state.sidebarEntryFailed ? <p className={`${shared.failedNote} ${css.rowAlert}`} role="alert">{t('sidebarEntryFailed')}</p> : null}
        </> : null}
        <div className={css.switchRow}>
          <div className={shared.settingCopy}>
            <div className={shared.rowLabel}>
              <span className={shared.rowTitle}>{t('showSidebarQuotaLabel')}</span>
              <HintMark hint={t('showSidebarQuotaHint')} />
            </div>
            <p className={shared.settingDesc}>{t('showSidebarQuotaSummary')}</p>
          </div>
          <Switch checked={!sidebarOff} label={t('showSidebarQuotaLabel')}
            disabled={locked}
            onChange={next => { onEdit('showSidebarQuota', String(next)) }} />
        </div>
        {showSidebarLayouts ? <fieldset className={css.blockField} role="radiogroup" aria-labelledby={`${quotaStyleId}-label`}
          aria-describedby={`${quotaStyleId}-hint`} aria-invalid={state.sidebarQuotaStyle?.invalid || undefined}>
          <legend className={css.blockLegendRow}>
            <span id={`${quotaStyleId}-label`} className={shared.rowTitle}>{t('sidebarQuotaStyleLabel')}</span>
            {sidebarOff ? <button type="button" className={css.textLink}
              onClick={() => { setSidebarExpanded(false) }}>
              {t('sidebarQuotaStyleCollapse')}
            </button> : null}
          </legend>
          <p id={`${quotaStyleId}-hint`} className={css.srOnly}>{t('sidebarQuotaStyleHint')}</p>
          <div className={css.quotaStyleGrid}>
            {SIDEBAR_QUOTA_STYLES.map(style => {
              const selected = selectedQuotaStyle === style
              return <label key={style} className={css.pickCard}
                data-selected={selected} data-disabled={locked}>
                <input type="radio" name={quotaStyleId} value={style} className={css.srOnly}
                  aria-label={t(`sidebarQuotaStyle_${style}`)}
                  checked={selected} disabled={locked}
                  onChange={() => { onEdit('sidebarQuotaStyle', style) }} />
                <span className={css.choiceTop}>
                  <span className={css.choiceName}>{t(`sidebarQuotaStyle_${style}`)}</span>
                  {selected ? <span className={css.activeDot} aria-hidden="true" /> : null}
                </span>
                <span className={css.choiceSub}>{t(`sidebarQuotaStyleTag_${style}`)}</span>
              </label>
            })}
          </div>
          {state.sidebarQuotaStyle?.invalid
            ? <p id={`${quotaStyleId}-error`} className={shared.rowInvalid} role="alert">{t('invalidValue')}</p> : null}
        </fieldset> : <div className={css.collapsedBar}>
          <span className={css.collapsedText}>
            {(() => {
              const styleName = t(`sidebarQuotaStyle_${selectedQuotaStyle}`)
              return t('sidebarQuotaStyleCollapsedHint', { style: styleName }).replaceAll('{style}', styleName)
            })()}
          </span>
          <button type="button" className={css.textLinkAccent}
            onClick={() => { setSidebarExpanded(true) }}>
            {t('sidebarQuotaStyleExpand')} ▾
          </button>
        </div>}
      </div>
    </section>

    <section className={css.group}>
      <div className={css.groupHeader}>
        <span className={css.groupTitle}>{t('appearanceGroupPicker')}</span>
      </div>
      <div className={css.groupCard}>
        <div className={css.switchRow}>
          <div className={shared.settingCopy}>
            <div className={shared.rowLabel}>
              <span className={shared.rowTitle}>{t('showModelMultiplierLabel')}</span>
              <HintMark hint={t('showModelMultiplierHint')} />
            </div>
            <p className={shared.settingDesc}>{t('showModelMultiplierSummary')}</p>
          </div>
          <Switch checked={(state.showModelMultiplier?.text ?? String(DEFAULT_SHOW_MODEL_MULTIPLIER)) !== 'false'}
            label={t('showModelMultiplierLabel')}
            disabled={locked}
            onChange={next => { onEdit('showModelMultiplier', String(next)) }} />
        </div>
      </div>
    </section>

    {writeFailed ? <p className={shared.failedNote} role="alert">{t('immediateWriteFailed')}</p> : null}
    <div className={css.footer}>
      <button type="button" className={shared.reset}
        disabled={disabled || saving || !canReset}
        onClick={() => {
          for (const field of APPEARANCE_TAB_FIELDS) {
            if (state[field]?.overridden || state[field]?.invalid) resetField(field)
          }
        }}>
        {t('usageAppearanceReset')}
      </button>
    </div>
  </div>
}

function PanelStylePreview({ style, tokens }: {
  style: UsagePanelStyle
  tokens: GoThemeTokens
}) {
  const rows = [
    { key: 'rolling' as const, label: '5h', percent: 0 },
    { key: 'weekly' as const, label: 'W', percent: 33 },
    { key: 'monthly' as const, label: 'M', percent: 24 },
  ]
  const segCount = 16
  return <span className={css.panelPreviewWrap} style={themeStyle(tokens)} data-style={style} aria-hidden="true">
    <span className={css.panelStylePreview} data-style={style}>
      <span className={css.panelStyleHead}>
        <span className={css.panelStyleTitle}>OpenCode Go</span>
        <span className={css.panelStyleChip}><i /><span>HXHndj</span></span>
      </span>
      <span className={css.panelStyleBody}>
        {rows.map(row => {
          const filled = row.percent === 0 ? 0 : Math.max(1, Math.round((row.percent / 100) * segCount))
          return <span key={row.key} className={css.panelStyleRow}>
            <span className={css.panelStyleMeta}>
              <span className={css.panelStyleLabel}>
                {style === 'tonal' ? <i data-tier={row.key} /> : null}
                <span>{row.label}</span>
              </span>
              <b>{row.percent}%</b>
            </span>
            {style === 'segmented'
              ? <span className={css.panelStyleSegs}>
                {Array.from({ length: segCount }, (_, idx) => <i key={idx} data-active={idx < filled ? 'true' : undefined} />)}
              </span>
              : <span className={css.panelStyleTrack}>
                <i data-tier={row.key} data-zero={row.percent === 0 && style === 'precision' ? 'true' : undefined}
                  style={{ width: row.percent === 0 ? (style === 'precision' ? '4px' : '0%') : `${row.percent}%` }} />
              </span>}
          </span>
        })}
      </span>
    </span>
    <span className={css.panelStyleMiniPop} data-style={style}>
      <i data-selected="true" />
      <i />
    </span>
  </span>
}
