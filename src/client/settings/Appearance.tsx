import { QuotaEditor } from './QuotaEditor.tsx'
import { QuotaSegments } from '../usage/UsageDetails.tsx'
import { useState } from 'react'
import shared from './Section.module.css'
import layout from './SettingsLayout.module.css'
import segCss from '../Segmented.module.css'
import css from './Appearance.module.css'
import { UsageTriggerPreview } from '../usage/UsageTrigger.tsx'
import type { Translate } from '../i18n/index.ts'
import type { EditMany, TextField, OpencodeGoSectionState } from './controller.ts'
import {
  resolveSidebarQuotaStyle,
  USAGE_DISPLAY_MODES,
  USAGE_PILL_STYLES,
  DEFAULT_USAGE_PILL_STYLE,
  USAGE_PANEL_STYLES, resolveUsagePanelStyle, type UsagePanelStyle,
  USAGE_PILL_MONTHLY_BORDER_MODES, resolveUsagePillMonthlyBorder,
  type UsagePillMonthlyBorderMode,
  DEFAULT_SHOW_MODEL_MULTIPLIER,
  type UsagePillStyle,
} from '../../shared/contracts.ts'
import { ValueField } from './Fields.tsx'
import { SettingsGroup, SettingsSwitchRow } from './SettingsLayout.tsx'

const APPEARANCE_TAB_FIELDS = ['showSidebarQuota', 'showComposerUsage', 'sidebarQuotaStyle', 'sidebarQuotaModules',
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

export function AppearanceSettings({ state, t, disabled, saving, onEdit, onEditMany, resetField, setSidebarEntry, surface = 'settings' }: {
  state: OpencodeGoSectionState
  t: Translate
  disabled: boolean
  saving: boolean
  onEdit: (field: TextField, text: string) => void
  onEditMany?: EditMany
  resetField: (field: TextField) => void
  setSidebarEntry?: (next: boolean) => void
  surface?: 'settings' | 'page'
}) {
  const locked = disabled || state.saving
  const [sandboxAlert, setSandboxAlert] = useState(false)
  const sandboxWindows = sandboxAlert ? SANDBOX_ALERT_WINDOWS : SANDBOX_NORMAL_WINDOWS

  const selectedQuotaStyle = resolveSidebarQuotaStyle(state.sidebarQuotaStyle.text)
  const composerUsageEnabled = state.showComposerUsage.text !== 'false'
  const sidebarOff = state.showSidebarQuota.text !== 'true'
  const styleId = 'opencode-go-usage-pill-style'
  const styleDescribedBy = state.usagePillStyle.invalid ? `${styleId}-error` : undefined
  const selectedStyle = (USAGE_PILL_STYLES as readonly string[]).includes(state.usagePillStyle?.text ?? '')
    ? (state.usagePillStyle.text as UsagePillStyle)
    : DEFAULT_USAGE_PILL_STYLE
  const panelStyleId = 'opencode-go-usage-panel-style'
  const selectedPanelStyle = resolveUsagePanelStyle(state.usagePanelStyle?.text)
  const panelStyleDescribedBy = state.usagePanelStyle?.invalid ? `${panelStyleId}-error` : undefined
  const borderEnabled = state.usagePillBorder?.text !== 'false'
  const monthlyBorderMode: UsagePillMonthlyBorderMode = resolveUsagePillMonthlyBorder(state.usagePillMonthlyBorder?.text)
  const composerOff = state.usageDisplay?.text === 'off'
  const canReset = APPEARANCE_TAB_FIELDS.some(field => state[field]?.overridden || state[field]?.invalid)
  const writeFailed = state.writeFailed !== undefined
    && (APPEARANCE_TAB_FIELDS as readonly string[]).includes(state.writeFailed)
  const quotaEditorFailed = state.writeFailed === 'sidebarQuotaModules' || state.writeFailed === 'sidebarQuotaStyle'
  const pendingQuotaStyle = state.pendingImmediate?.sidebarQuotaStyle !== undefined
    ? resolveSidebarQuotaStyle(state.pendingImmediate.sidebarQuotaStyle)
    : undefined

  return <div className={`${layout.groups} ${css.root}`} data-surface={surface}>
    <SettingsGroup title={t('appearanceGroupComposer')} note={t(composerOff ? 'usageDisplayOffNote' : 'appearanceImmediateNote')}>
      <ValueField
        id="opencode-go-usage-display"
        label={t('usageDisplayLabel')}
        field={state.usageDisplay}
        options={USAGE_DISPLAY_MODES.map(value => ({ value, label: t(`usageDisplay_${value}`) }))}
        invalidLabel={t('invalidValue')}
        disabled={locked}
        onEdit={text => { onEdit('usageDisplay', text) }}
      />
      <SettingsSwitchRow
        title={t('showComposerUsageLabel')}
        description={t('showComposerUsageSummary')}
        checked={composerUsageEnabled}
        label={t('showComposerUsageLabel')}
        disabled={locked}
        onChange={next => { onEdit('showComposerUsage', String(next)) }}
      />
      <div className={layout.zone} data-inactive={composerOff ? 'true' : undefined}>
        <div className={layout.blockField} role="radiogroup" aria-labelledby={`${styleId}-label`}
            aria-describedby={styleDescribedBy} aria-invalid={state.usagePillStyle.invalid || undefined}>
            <div className={css.panelLegend}>
              <span id={`${styleId}-label`} className={shared.rowTitle}>{t('usagePillStyleLabel')}</span>
            </div>
            <div className={css.pillTray}>
              <div className={css.pillStage} data-appearance-sandbox="">
                <div className={css.stageBar}>
                  <span className={css.stageReadout} data-tone={sandboxAlert ? 'alert' : undefined}>
                    <i className={css.stageReadoutDot} aria-hidden="true" />
                    <span>{t('appearanceSandboxMonthlyReadout', { percent: sandboxWindows.monthly.percent })
                      .replaceAll('{percent}', String(sandboxWindows.monthly.percent))}</span>
                  </span>
                  <div className={`${segCss.track} ${css.modeSeg}`} role="group" aria-label={t('appearanceSandboxTitle')}>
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
          </div>
          <SettingsSwitchRow
            title={t('usagePillBorderLabel')}
            checked={borderEnabled}
            label={t('usagePillBorderLabel')}
            disabled={locked}
            onChange={next => { onEdit('usagePillBorder', String(next)) }}
          />
          <ValueField
            id="opencode-go-usage-pill-monthly-border"
            label={t('usagePillMonthlyBorderLabel')}
            field={state.usagePillMonthlyBorder}
            options={USAGE_PILL_MONTHLY_BORDER_MODES.map(value => ({ value, label: t(`usagePillMonthlyBorder_${value}`) }))}
            invalidLabel={t('invalidValue')}
            disabled={locked}
            onEdit={text => { onEdit('usagePillMonthlyBorder', text) }}
          />
          <div className={layout.blockField} role="radiogroup" aria-labelledby={`${panelStyleId}-label`}
            aria-describedby={panelStyleDescribedBy} aria-invalid={state.usagePanelStyle?.invalid || undefined}>
            <div className={css.panelLegend}>
              <span id={`${panelStyleId}-label`} className={shared.rowTitle}>{t('usagePanelStyleLabel')}</span>
            </div>
            <div className={css.panelTray}>
              <div className={css.previewStage}>
                <PanelStylePreview style={selectedPanelStyle} t={t} />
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
          </div>
        </div>
    </SettingsGroup>

    <SettingsGroup title={t('appearanceGroupWorkspace')}>
      {setSidebarEntry ? <>
        <SettingsSwitchRow
          title={t('sidebarEntryLabel')}
          description={t('sidebarEntrySummary')}
          checked={state.sidebarEntry}
          label={t('sidebarEntryLabel')}
          disabled={locked || state.pickerSaving}
          onChange={next => { if (setSidebarEntry) setSidebarEntry(next) }}
        />
        {state.sidebarEntryFailed ? <p className={`${shared.failedNote} ${css.rowAlert}`} role="alert">{t('sidebarEntryFailed')}</p> : null}
      </> : null}
      <SettingsSwitchRow
        title={t('showSidebarQuotaLabel')}
        checked={!sidebarOff}
        label={t('showSidebarQuotaLabel')}
        disabled={locked}
        onChange={next => { onEdit('showSidebarQuota', String(next)) }}
      />
      <QuotaEditor t={t} style={selectedQuotaStyle} enabled={!sidebarOff}
        text={state.sidebarQuotaModules?.text ?? '[]'}
        pendingStyle={pendingQuotaStyle}
        pendingText={state.pendingImmediate?.sidebarQuotaModules}
        disabled={disabled} saving={state.saving}
        failed={quotaEditorFailed} onEdit={onEdit} onEditMany={onEditMany} />
      {state.sidebarQuotaStyle?.invalid && <p className={shared.rowInvalid} role="alert">{t('invalidValue')}</p>}
    </SettingsGroup>

    <SettingsGroup title={t('appearanceGroupPicker')}>
      <SettingsSwitchRow
        title={t('showModelMultiplierLabel')}
        hint={t('showModelMultiplierHint')}
        checked={(state.showModelMultiplier?.text ?? String(DEFAULT_SHOW_MODEL_MULTIPLIER)) !== 'false'}
        label={t('showModelMultiplierLabel')}
        disabled={locked}
        onChange={next => { onEdit('showModelMultiplier', String(next)) }}
      />
    </SettingsGroup>

    {writeFailed ? <p className={shared.failedNote} role="alert">{t('immediateWriteFailed')}</p> : null}
    <div className={layout.resetRow}>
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
        <circle cx="7" cy="7" r="5.3" stroke="var(--go-activity)" strokeWidth="1.5" />
        <circle cx="7" cy="7" r="2.6" stroke="var(--go-activity)" strokeWidth="1.5" />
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
      <circle cx="5" cy="6" r="3.6" stroke="var(--go-activity)" strokeWidth="1.5" />
      <circle cx="13" cy="6" r="3.6" stroke="var(--go-activity)" strokeWidth="1.5" />
    </svg>
  </span>
}

function PanelStylePreview({ style, t }: {
  style: UsagePanelStyle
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
  return <span className={css.panelPreviewWrap} data-style={style} aria-hidden="true">
    <span className={css.panelStylePreview} data-style={style}>
      <span className={css.panelStyleHead}>
        <span className={css.panelStyleTitle}>{t('usageTitle')}</span>
        <span className={css.panelStyleChip}><i /><span>{accountName}</span><em className={css.panelChipCaret}>▾</em></span>
      </span>
      <span className={css.panelStyleBody}>
        {rows.map(row => <span key={row.key} className={css.panelStyleRow} data-window={row.key}>
          <span className={css.panelStyleMeta}>
            <span className={css.panelStyleLabel}>
              {style === 'tonal' ? <i /> : null}
              <span>{row.label}</span>
              <small className={css.panelStyleReset}>{style === 'segmented' ? `· ${row.reset}` : row.reset}</small>
            </span>
            <b>{row.percent}%</b>
          </span>
          {style === 'segmented'
            ? <QuotaSegments className={css.panelStyleSegs} percent={row.percent} />
            : <span className={css.panelStyleTrack}>
              <i style={{ width: `${row.percent}%` }} />
            </span>}
        </span>)}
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
                <span className={css.miniPopBar}><i style={{ width: `${acc.weekly}%` }} /></span>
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
