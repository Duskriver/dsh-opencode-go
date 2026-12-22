import { SEGMENT_COUNT } from '../usage/segments.ts'
import { useState } from 'react'
import shared from './Section.module.css'
import css from './Appearance.module.css'
import { GoRowIcon } from '../GoMark.tsx'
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
  USAGE_PILL_MONTHLY_BORDER_MODES, DEFAULT_USAGE_PILL_MONTHLY_BORDER,
  type UsagePillMonthlyBorderMode,
  DEFAULT_SHOW_MODEL_MULTIPLIER,
  type SidebarQuotaStyle,
  type UsagePillStyle,
  OPENCODE_GO_THEMES,
} from '../../shared/contracts.ts'
import { HintMark, ValueField } from './Fields.tsx'

const APPEARANCE_TAB_FIELDS = ['appearanceTheme', 'showSidebarQuota', 'showComposerUsage', 'sidebarQuotaStyle',
  'showModelMultiplier', 'usagePillStyle', 'usagePanelStyle', 'usagePillBorder', 'usagePillMonthlyBorder', 'usageDisplay'] as const

const SANDBOX_NORMAL_WINDOWS = {
  rolling: { status: 'ok' as const, percent: 24, resetsAt: '2026-11-17T00:00:00Z' },
  weekly: { status: 'ok' as const, percent: 48, resetsAt: '2026-11-24T00:00:00Z' },
  monthly: { status: 'ok' as const, percent: 38, resetsAt: '2026-12-01T00:00:00Z' },
}

const SANDBOX_ALERT_WINDOWS = {
  rolling: { status: 'ok' as const, percent: 24, resetsAt: '2026-11-17T00:00:00Z' },
  weekly: { status: 'ok' as const, percent: 48, resetsAt: '2026-11-24T00:00:00Z' },
  monthly: { status: 'ok' as const, percent: 62, resetsAt: '2026-12-01T00:00:00Z' },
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
  const sandboxWindows = sandboxAlert ? SANDBOX_ALERT_WINDOWS : SANDBOX_NORMAL_WINDOWS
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
  const monthlyBorderMode: UsagePillMonthlyBorderMode = (USAGE_PILL_MONTHLY_BORDER_MODES as readonly string[]).includes(state.usagePillMonthlyBorder?.text ?? '')
    ? state.usagePillMonthlyBorder.text as UsagePillMonthlyBorderMode
    : DEFAULT_USAGE_PILL_MONTHLY_BORDER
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
            <div className={shared.settingCopy}>
              <legend className={css.panelLegend}>
                <span id={`${styleId}-label`} className={shared.rowTitle}>{t('usagePillStyleLabel')}</span>
              </legend>
              <p id={`${styleId}-hint`} className={shared.settingDesc}>{t(`appearancePillDesc_${selectedStyle}`)}</p>
            </div>
            <div className={css.pillTray}>
              <div className={css.pillStage} style={themeStyle(tokens)} data-appearance-sandbox="">
                <div className={css.stageBar}>
                  <span className={css.stageReadout} data-tone={sandboxAlert ? 'alert' : undefined}>
                    <i className={css.stageReadoutDot} aria-hidden="true" />
                    <span>{t('appearanceSandboxMonthlyReadout', { percent: sandboxWindows.monthly.percent })
                      .replaceAll('{percent}', String(sandboxWindows.monthly.percent))}</span>
                  </span>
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
                <div className={css.composerMock}>
                  <div className={css.composerPrompt} aria-hidden="true">{t('appearanceSandboxComposerHint')}</div>
                  <div className={css.composerFoot}>
                    <span className={css.composerLeft} aria-hidden="true">
                      <span className={css.composerModelChip}>OpenCode Go ▾</span>
                    </span>
                    <span className={css.composerRight}>
                      <UsageTriggerPreview style={selectedStyle} border={borderEnabled} monthlyBorder={monthlyBorderMode}
                        rolling={sandboxWindows.rolling}
                        weekly={sandboxWindows.weekly}
                        monthly={sandboxWindows.monthly}
                        rollingShort={t('usageRollingShort')} weekShort={t('usageWeekShort')}
                        accountName={t('appearanceSandboxAccount')}
                        className={css.appearanceSample} />
                      <span className={css.composerSend} aria-hidden="true">↑</span>
                    </span>
                  </div>
                </div>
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
                    <PillStyleGlyph style={value} />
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
          <div className={css.fieldRow}>
            <ValueField
              id="opencode-go-usage-pill-monthly-border"
              label={t('usagePillMonthlyBorderLabel')}
              summary={t('usagePillMonthlyBorderSummary')}
              hint={t('usagePillMonthlyBorderHint')}
              field={state.usagePillMonthlyBorder}
              options={USAGE_PILL_MONTHLY_BORDER_MODES.map(value => ({ value, label: t(`usagePillMonthlyBorder_${value}`) }))}
              invalidLabel={t('invalidValue')}
              disabled={locked}
              onEdit={text => { onEdit('usagePillMonthlyBorder', text) }}
            />
          </div>
          <fieldset className={css.blockField} role="radiogroup" aria-labelledby={`${panelStyleId}-label`}
            aria-describedby={panelStyleDescribedBy} aria-invalid={state.usagePanelStyle?.invalid || undefined}>
            <div className={shared.settingCopy}>
              <legend className={css.panelLegend}>
                <span id={`${panelStyleId}-label`} className={shared.rowTitle}>{t('usagePanelStyleLabel')}</span>
              </legend>
              <p id={`${panelStyleId}-hint`} className={shared.settingDesc}>{t('usagePanelStyleHint')}</p>
            </div>
            <div className={css.panelTray}>
              <div className={css.previewStage} style={themeStyle(tokens)}>
                <PanelStylePreview style={selectedPanelStyle} tokens={tokens} t={t} />
              </div>
              <div className={css.panelChipTrack}>
                {USAGE_PANEL_STYLES.map(style => {
                  const selected = selectedPanelStyle === style
                  return <label key={style} className={css.panelChip}
                    data-selected={selected} data-disabled={locked}>
                    <input type="radio" name={panelStyleId} value={style} className={css.srOnly}
                      aria-label={t(`usagePanelStyle_${style}`)}
                      checked={selected} disabled={locked} aria-describedby={panelStyleDescribedBy}
                      onChange={() => { onEdit('usagePanelStyle', style) }} />
                    <span className={css.panelChipName}>{t(`usagePanelStyle_${style}`)}</span>
                    <span className={css.panelChipTag}>{t(`usagePanelStyleTag_${style}`)}</span>
                  </label>
                })}
              </div>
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
                  <span className={css.choiceCheck} data-selected={selected ? 'true' : undefined} aria-hidden="true">
                    {selected ? <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M2.5 6.2 5 8.7 9.5 3.6" />
                    </svg> : null}
                  </span>
                </span>
                <span className={css.quotaChrome} aria-hidden="true">
                  <i /><i />
                </span>
                <SidebarQuotaStylePreview style={style} tokens={tokens} t={t} />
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

function PillStyleGlyph({ style }: { style: UsagePillStyle }) {
  if (style === 'badge') {
    return <span className={css.pillGlyph} aria-hidden="true"><i className={css.pillGlyphDot} /></span>
  }
  if (style === 'concentric') {
    return <span className={css.pillGlyph} aria-hidden="true">
      <svg viewBox="0 0 14 14" fill="none">
        <circle cx="7" cy="7" r="5.3" stroke="var(--go-accent)" strokeWidth="1.5" />
        <circle cx="7" cy="7" r="2.6" stroke="var(--go-success)" strokeWidth="1.5" />
      </svg>
    </span>
  }
  if (style === 'fill') {
    return <span className={css.pillGlyph} aria-hidden="true">
      <span className={css.pillGlyphFill}><i /></span>
    </span>
  }
  if (style === 'bars') {
    return <span className={css.pillGlyph} aria-hidden="true">
      <span className={css.pillGlyphBars}><i /><i /></span>
    </span>
  }
  return <span className={css.pillGlyph} aria-hidden="true">
    <svg viewBox="0 0 18 12" fill="none">
      <circle cx="5" cy="6" r="3.6" stroke="var(--go-accent)" strokeWidth="1.5" />
      <circle cx="13" cy="6" r="3.6" stroke="var(--go-success)" strokeWidth="1.5" />
    </svg>
  </span>
}

function PanelStylePreview({ style, tokens, t }: {
  style: UsagePanelStyle
  tokens: GoThemeTokens
  t: Translate
}) {
  const accountName = t('appearanceSandboxAccount')
  const backupName = t('appearanceSandboxBackupAccount')
  const rows = [
    { key: 'rolling' as const, label: t('usage_rolling'), reset: '3h', percent: 24 },
    { key: 'weekly' as const, label: t('usage_weekly'), reset: '5d', percent: 48 },
    { key: 'monthly' as const, label: t('usage_monthly'), reset: '12d', percent: 38 },
  ]
  const accounts = [
    { name: accountName, initial: Array.from(accountName.trim())[0]?.toUpperCase() || 'A', rolling: 24, weekly: 48, selected: true },
    { name: backupName, initial: Array.from(backupName.trim())[0]?.toUpperCase() || 'B', rolling: 62, weekly: 15, selected: false },
  ]
  const shortR = t('usageRollingShort')
  const shortW = t('usageWeekShort')
  return <span className={css.panelPreviewWrap} style={themeStyle(tokens)} data-style={style} aria-hidden="true">
    <span className={css.panelStylePreview} data-style={style}>
      <span className={css.panelStyleHead}>
        <span className={css.panelStyleTitle}>{t('usageTitle')}</span>
        <span className={css.panelStyleChip}><i /><span>{accountName}</span><em className={css.panelChipCaret}>▾</em></span>
      </span>
      <span className={css.panelStyleBody}>
        {rows.map(row => {
          const filled = row.percent === 0 ? 0 : Math.max(1, Math.round((row.percent / 100) * SEGMENT_COUNT))
          return <span key={row.key} className={css.panelStyleRow}>
            <span className={css.panelStyleMeta}>
              <span className={css.panelStyleLabel}>
                {style === 'tonal' ? <i data-tier={row.key} /> : null}
                <span>{row.label}</span>
                <small className={css.panelStyleReset}>{style === 'segmented' ? `· ${row.reset}` : row.reset}</small>
              </span>
              <b>{row.percent}%</b>
            </span>
            {style === 'segmented'
              ? <span className={css.panelStyleSegs}>
                {Array.from({ length: SEGMENT_COUNT }, (_, idx) => <i key={idx} data-active={idx < filled ? 'true' : undefined} />)}
              </span>
              : <span className={css.panelStyleTrack}>
                <i data-tier={row.key} style={{ width: `${row.percent}%` }} />
              </span>}
          </span>
        })}
      </span>
      <span className={css.panelStyleFoot}>
        <span className={css.panelFootBtn}>{t('analyticsOpen')}</span>
        <span className={css.panelFootRight}>
          <span className={css.panelFootTime}>14:10</span>
          <span className={css.panelFootRefresh}>{t('usageRefresh')}</span>
        </span>
      </span>
    </span>
    <span className={css.panelStyleMiniPop} data-style={style}>
      <span className={css.miniPopHead}>
        <span>{t(style === 'precision' ? 'accountSwitchPopoverTitle' : 'accountSwitchTitle')}</span>
        {style === 'precision' ? <small>2</small> : null}
      </span>
      <span className={css.miniPopList}>
        {accounts.map(acc => <span key={acc.name} className={css.miniPopRow} data-selected={acc.selected ? 'true' : undefined}>
          {style === 'tonal'
            ? <span className={css.miniPopAvatar}>{acc.initial}</span>
            : <span className={css.miniPopDot} data-selected={acc.selected ? 'true' : undefined} />}
          <span className={css.miniPopMain}>
            <span className={css.miniPopName}>{acc.name}</span>
            {style === 'tonal'
              ? <span className={css.miniPopBars}>
                <span className={css.miniPopBar}><i style={{ width: `${acc.rolling}%` }} /></span>
                <span className={css.miniPopBar} data-role="weekly"><i style={{ width: `${acc.weekly}%` }} /></span>
              </span>
              : <span className={css.miniPopMeta}>
                {style === 'segmented'
                  ? `${shortR} ${acc.rolling}% / ${shortW} ${acc.weekly}%`
                  : `${shortR} ${acc.rolling}% · ${shortW} ${acc.weekly}%`}
              </span>}
          </span>
          {acc.selected
            ? <span className={css.miniPopCheck}>{style === 'tonal' ? <em>✓</em> : '✓'}</span>
            : null}
        </span>)}
      </span>
    </span>
  </span>
}

function SidebarQuotaStylePreview({ style, tokens, t }: {
  style: SidebarQuotaStyle
  tokens: GoThemeTokens
  t: Translate
}) {
  const shortR = '5h'
  const shortW = t('usageWeekShort')
  const shortM = t('usageMonthShort')
  const rows = [
    { percent: 62, tier: 'rolling' as const, short: shortR },
    { percent: 41, tier: 'weekly' as const, short: shortW },
    { percent: 38, tier: 'monthly' as const, short: shortM },
  ]
  const forecastText = t('appearanceSidebarForecastPreview', { percent: 54 }).replaceAll('{percent}', '54')
  const forecastStrip = <span className={css.quotaStyleForecast}>
    <span className={css.quotaStyleForecastText}>{forecastText}</span>
    <svg viewBox="0 0 26 10" fill="none" aria-hidden="true">
      <path d="M1 8 L11 5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      <path d="M11 5 L25 2" stroke="currentColor" strokeWidth="1.2" strokeDasharray="2 2" strokeLinecap="round" opacity=".7" />
    </svg>
  </span>
  return <span className={css.quotaStylePreview} style={themeStyle(tokens)} data-style={style} aria-hidden="true">
    <span className={css.quotaStylePreviewHead}>
      <span className={css.quotaStyleBrand}>
        <GoRowIcon size={12} className={css.quotaStyleLogo} />
        <span>OpenCode Go</span>
      </span>
      {style === 'compact'
        ? <span className={css.quotaStyleQuickNav}>
          <span data-active="true">
            <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
              <path d="M2.5 9.5V6M6 9.5V2.5M9.5 9.5V4.5" />
            </svg>
          </span>
          <span>
            <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
              <path d="M2 9.2 4.8 6l2.2 1.8L10 3.2" />
            </svg>
          </span>
        </span>
        : <span className={css.quotaStyleAccount}>{t('appearanceSandboxAccount')}</span>}
    </span>
    {style === 'segmented' ? <>
      <span className={css.quotaStyleTabs}>
        <span data-active="true">{t('sidebarQuotaStylePreviewQuota')}</span>
        <span>{t('sidebarQuotaStylePreviewTrend')}</span>
      </span>
      <span className={css.quotaStyleCompactRows}>
        {rows.map(row => <span key={row.tier}>
          <small>{row.short}</small>
          <span><i data-tier={row.tier} style={{ width: `${row.percent}%` }} /></span><b>{row.percent}%</b>
        </span>)}
      </span>
      {forecastStrip}
    </> : style === 'gauge' ? <>
      <span className={css.quotaStyleGauge}>
        <span className={css.quotaStyleRing}>
          <svg viewBox="0 0 36 36" aria-hidden="true">
            <circle cx="18" cy="18" r="14" className={css.quotaStyleRingTrack} />
            <circle cx="18" cy="18" r="14" className={css.quotaStyleRingArc}
              strokeDasharray="87.96" strokeDashoffset={(87.96 * (1 - rows[2]!.percent / 100)).toFixed(2)} />
          </svg>
          <span>{rows[2]!.percent}%</span>
        </span>
        <span className={css.quotaStyleCompactRows}>
          {rows.slice(0, 2).map(row => <span key={row.tier}>
            <small>{row.short}</small>
            <span><i data-tier={row.tier} style={{ width: `${row.percent}%` }} /></span><b>{row.percent}%</b>
          </span>)}
          <span className={css.quotaStyleCycle}>12d · {shortM}</span>
        </span>
      </span>
      <span className={css.quotaStyleBottomNav}>
        <span data-active="true">{t('sidebarQuotaStylePreviewQuota')}</span>
        <span>{t('sidebarQuotaStylePreviewTrend')}</span>
      </span>
    </> : <>
      <span className={css.quotaStyleCompactRows} data-centered="true">
        {rows.map(row => <span key={row.tier}>
          <small>{row.short}</small>
          <span><i data-tier={row.tier} style={{ width: `${row.percent}%` }} /></span><b>{row.percent}%</b>
        </span>)}
      </span>
      {forecastStrip}
    </>}
  </span>
}
