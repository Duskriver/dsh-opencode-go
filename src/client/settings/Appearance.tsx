import shared from './Section.module.css'
import css from './Appearance.module.css'
import usageCss from '../usage/UsagePill.module.css'
import { UsageTriggerPreview } from '../usage/UsageTrigger.tsx'
import { Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Translate } from '../i18n/index.ts'
import { GO_THEME_TOKENS, themeStyle } from '../theme/tokens.ts'
import { useHostScheme } from '../theme/host-scheme.ts'
import type { TextField, EditableField, OpencodeGoSectionState } from './controller.ts'
import {
  USAGE_DISPLAY_MODES,
  USAGE_PILL_STYLES,
  DEFAULT_USAGE_PILL_STYLE,
  DEFAULT_SHOW_MODEL_MULTIPLIER,
  type UsagePillStyle,
  OPENCODE_GO_THEMES,
} from '../../shared/contracts.ts'
import { HintMark, ValueField } from './Fields.tsx'

const APPEARANCE_TAB_FIELDS = ['appearanceTheme', 'showSidebarQuota', 'showModelMultiplier', 'usagePillStyle', 'usagePillBorder', 'usageDisplay'] as const

const SANDBOX_ALERT_WINDOWS = {
  rolling: { status: 'ok' as const, percent: 86, resetsAt: '2026-11-17T00:00:00Z' },
  weekly: { status: 'ok' as const, percent: 64, resetsAt: '2026-11-24T00:00:00Z' },
  monthly: { status: 'ok' as const, percent: 92, resetsAt: '2026-12-01T00:00:00Z' },
}

export function AppearanceSettings({ state, t, disabled, saving, onEdit, resetField, surface = 'settings' }: {
  state: OpencodeGoSectionState
  t: Translate
  disabled: boolean
  saving: boolean
  onEdit: (field: TextField, text: string) => void
  resetField: (field: EditableField) => void
  surface?: 'settings' | 'page'
}) {
  const scheme = useHostScheme()
  const draftTheme = state.appearanceTheme.text === 'classic' ? 'classic' : 'native'
  const tokens = GO_THEME_TOKENS[draftTheme][scheme]
  const locked = disabled || state.saving
  const themeId = 'opencode-go-appearance-theme'
  const themeDescribedBy = state.appearanceTheme.invalid ? `${themeId}-hint ${themeId}-error` : `${themeId}-hint`
  const styleId = 'opencode-go-usage-pill-style'
  const styleDescribedBy = state.usagePillStyle.invalid ? `${styleId}-hint ${styleId}-error` : `${styleId}-hint`
  const selectedStyle = (USAGE_PILL_STYLES as readonly string[]).includes(state.usagePillStyle?.text ?? '')
    ? (state.usagePillStyle.text as UsagePillStyle)
    : DEFAULT_USAGE_PILL_STYLE
  const borderEnabled = state.usagePillBorder?.text !== 'false'
  const composerOff = state.usageDisplay?.text === 'off'
  const canReset = APPEARANCE_TAB_FIELDS.some(field => state[field]?.overridden || state[field]?.invalid)
  const writeFailed = state.writeFailed !== undefined
    && (APPEARANCE_TAB_FIELDS as readonly string[]).includes(state.writeFailed)
  return <section className={surface === 'page' ? shared.cardPage : shared.card}>
    <div className={shared.cardBody}>
      <div className={shared.rows}>
        <div className={shared.groupHead}>{t('appearanceGroupTheme')}</div>
        <fieldset className={css.appearanceStyles} role="radiogroup" aria-labelledby={`${themeId}-label`}
          aria-describedby={themeDescribedBy} aria-invalid={state.appearanceTheme.invalid || undefined}>
          <legend className={css.appearanceLegend}>
            <span id={`${themeId}-label`} className={shared.rowTitle}>{t('appearanceThemeLabel')}</span>
          </legend>
          <p id={`${themeId}-hint`} className={css.appearanceHint}>{t('appearanceThemeHint')}</p>
          <div className={css.appearanceThemeGrid}>
            {OPENCODE_GO_THEMES.map(value => <label key={value} className={css.appearanceChoice}
              data-selected={state.appearanceTheme.text === value} data-disabled={locked}>
              <span className={css.appearanceChoiceHead}>
                <span>{t(`appearanceTheme_${value}`)}</span>
                <input type="radio" name={themeId} value={value} className={css.appearanceRadio}
                  checked={state.appearanceTheme.text === value} disabled={locked} aria-describedby={themeDescribedBy}
                  onChange={() => { onEdit('appearanceTheme', value) }} />
              </span>
              <span className={css.themeBento} style={themeStyle(GO_THEME_TOKENS[value][scheme])} aria-hidden="true">
                <span className={css.themeBentoTop}>
                  <span className={css.themeBentoTitle}>OpenCode Go</span>
                  <span className={css.themeBentoSwatches}>
                    <span className={css.themeSwatchAccent} />
                    <span className={css.themeSwatchSuccess} />
                    <span className={css.themeSwatchWarn} />
                  </span>
                </span>
                <span className={css.themeBentoSub}>{t(`appearanceThemeTag_${value}`)}</span>
                <span className={css.themeBentoCard}>
                  <span className={css.themeBentoMeta}>
                    <span>{t('usageRollingShort')}</span>
                    <strong>42%</strong>
                  </span>
                  <span className={css.themeBentoTrack}>
                    <span className={css.themeBentoFill} />
                  </span>
                </span>
                <span className={`${usageCss.trigger} ${css.appearanceSample}`}>
                  {t('usageRollingShort')} 24% · {t('usageWeekShort')} 48%
                </span>
              </span>
            </label>)}
          </div>
          {state.appearanceTheme.invalid
            ? <p id={`${themeId}-error`} className={shared.rowInvalid} role="alert">{t('invalidValue')}</p> : null}
        </fieldset>

        <div className={shared.groupHead}>{t('appearanceGroupComposer')}</div>
        <ValueField
          id="opencode-go-usage-display"
          label={t('usageDisplayLabel')}
          summary={t('usageDisplaySummary')}
          hint={t('usageDisplayHint')}
          field={state.usageDisplay}
          options={USAGE_DISPLAY_MODES.map(value => ({ value, label: t(`usageDisplay_${value}`) }))}
          invalidLabel={t('invalidValue')}
          disabled={disabled}
          onEdit={text => { onEdit('usageDisplay', text) }}
        />
        {composerOff ? <p className={css.causalNotice} role="status">{t('usageDisplayOffNote')}</p> : null}
        <div className={css.composerStyleZone} data-inactive={composerOff ? 'true' : undefined}>
          <fieldset className={css.appearanceStyles} role="radiogroup" aria-labelledby={`${styleId}-label`}
            aria-describedby={styleDescribedBy} aria-invalid={state.usagePillStyle.invalid || undefined}>
            <legend className={css.appearanceLegend}>
              <span id={`${styleId}-label`} className={shared.rowTitle}>{t('usagePillStyleLabel')}</span>
            </legend>
            <p id={`${styleId}-hint`} className={css.appearanceHint}>{t('usagePillStylePreviewHint')}</p>
            <div className={css.appearanceSandbox} style={themeStyle(tokens)} aria-hidden="true" data-appearance-sandbox="">
              <span className={css.sandboxHead}>
                <span className={css.sandboxTitle}>{t('appearanceSandboxTitle')}</span>
                <span className={css.sandboxTag}>{t(`usagePillStyle_${selectedStyle}`)}</span>
              </span>
              <div className={css.sandboxRows}>
                <div className={css.sandboxRow}>
                  <span className={css.sandboxLabel}>{t('appearanceSandboxNormal')}</span>
                  <UsageTriggerPreview style={selectedStyle} border={borderEnabled}
                    rollingShort={t('usageRollingShort')} weekShort={t('usageWeekShort')}
                    accountName={t('appearanceSandboxAccount')}
                    className={css.appearanceSample} />
                </div>
                <div className={css.sandboxRow}>
                  <span className={css.sandboxLabel}>{t('appearanceSandboxAlert')}</span>
                  <UsageTriggerPreview style={selectedStyle} border={borderEnabled}
                    rolling={SANDBOX_ALERT_WINDOWS.rolling}
                    weekly={SANDBOX_ALERT_WINDOWS.weekly}
                    monthly={SANDBOX_ALERT_WINDOWS.monthly}
                    rollingShort={t('usageRollingShort')} weekShort={t('usageWeekShort')}
                    monthShort={t('usageMonthShort')}
                    className={css.appearanceSample} />
                </div>
              </div>
            </div>
            <div className={css.appearancePillGrid}>
              {USAGE_PILL_STYLES.map(value => {
                const legend = value === 'concentric' ? t('usagePillLegendConcentric')
                  : value === 'rings' ? t('usagePillLegendRings') : undefined
                return <label key={value} className={css.appearanceChoice}
                  data-selected={selectedStyle === value} data-disabled={locked}>
                  <span className={css.appearanceChoiceHead}>
                    <span>{t(`usagePillStyle_${value}`)}</span>
                    <input type="radio" name={styleId} value={value} className={css.appearanceRadio}
                      checked={selectedStyle === value} disabled={locked} aria-describedby={styleDescribedBy}
                      onChange={() => { onEdit('usagePillStyle', value) }} />
                  </span>
                  <span className={css.appearancePreview} style={themeStyle(tokens)} aria-hidden="true">
                    <UsageTriggerPreview style={value} border={borderEnabled}
                      rollingShort={t('usageRollingShort')} weekShort={t('usageWeekShort')}
                      className={css.appearanceSample} />
                    {legend ? <span className={css.appearanceLegendHint}>{legend}</span> : null}
                  </span>
                </label>
              })}
            </div>
            {state.usagePillStyle.invalid
              ? <p id={`${styleId}-error`} className={shared.rowInvalid} role="alert">{t('invalidValue')}</p> : null}
          </fieldset>
          <div className={css.appearanceToggle}>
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
        </div>

        <div className={shared.groupHead}>{t('appearanceGroupWorkspace')}</div>
        <div className={css.appearanceToggle}>
          <div className={shared.settingCopy}>
            <div className={shared.rowLabel}>
              <span className={shared.rowTitle}>{t('showSidebarQuotaLabel')}</span>
              <HintMark hint={t('showSidebarQuotaHint')} />
            </div>
            <p className={shared.settingDesc}>{t('showSidebarQuotaSummary')}</p>
          </div>
          <Switch checked={state.showSidebarQuota.text === 'true'} label={t('showSidebarQuotaLabel')}
            disabled={locked}
            onChange={next => { onEdit('showSidebarQuota', String(next)) }} />
        </div>
        <div className={css.appearanceToggle}>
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
      {writeFailed ? <p className={shared.failedNote} role="alert">{t('immediateWriteFailed')}</p> : null}
      <div className={shared.cardActions}>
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
  </section>
}
