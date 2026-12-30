import shared from './Section.module.css'
import css from './Advanced.module.css'
import { Button, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Translate } from '../i18n/index.ts'
import { formatTokenCount } from '../format.ts'
import { useEffect, useRef, useState } from 'react'
import type { NumericSetting } from '../../shared/setting-limits.ts'
import type { TextField, OpencodeGoSectionState } from './controller.ts'
import { STAGED_TEXT_FIELDS, type StagedTextField, NUMERIC_FIELD_LIMITS } from './controller.ts'
import {
  CONSOLE_BASE_URL,
  DEFAULT_BASE_URL,
  DEFAULT_TRANSPORT,
  DEFAULT_RETRY_MODE,
  DEFAULT_RETRY_STREAM_CLOSED,
  isConsoleGatewayURL,
  isGoGatewayURL,
  type ConnectionProbeInput,
  type ProbeEndpointResult,
  RETRY_MODES,
} from '../../shared/contracts.ts'
import { ValueField } from './Fields.tsx'

type NumericField = NumericSetting | 'retryMaxRetries' | 'retryMaxDelayMs'

function defaultText(field: StagedTextField): string {
  if (field === 'baseURL') return DEFAULT_BASE_URL
  if (field === 'transport') return DEFAULT_TRANSPORT
  if (field === 'retryMode') return DEFAULT_RETRY_MODE
  if (field === 'retryStreamClosed') return String(DEFAULT_RETRY_STREAM_CLOSED)
  return String(NUMERIC_FIELD_LIMITS[field]?.defaultValue ?? '')
}

function formatCompactNum(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1).replace(/\.0$/, '')
}

function formatAdvancedUnit(
  field: StagedTextField,
  raw: string,
  t: Translate,
): string | undefined {
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  const n = Number(trimmed)
  if (!Number.isFinite(n) || n <= 0) return undefined
  const unit = NUMERIC_FIELD_LIMITS[field]?.unit
  if (unit === 'minutes') {
    if (n < 60) return t('advancedUnitMinutes', { value: formatCompactNum(n) })
    if (n < 1440) return t('advancedUnitHours', { value: formatCompactNum(n / 60) })
    return t('advancedUnitDays', { value: formatCompactNum(n / 1440) })
  }
  if (unit === 'ms') {
    if (n < 1000) return undefined
    if (n < 60_000) return t('advancedUnitSeconds', { value: formatCompactNum(n / 1000) })
    if (n < 3_600_000) return t('advancedUnitMinutes', { value: formatCompactNum(n / 60_000) })
    return t('advancedUnitHours', { value: formatCompactNum(n / 3_600_000) })
  }
  return undefined
}

function formatAdvancedDefault(
  field: StagedTextField,
  t: Translate,
  locale?: string,
): string {
  const raw = defaultText(field)
  if (!raw) return t('advancedDefaultEmpty')
  if (field === 'retryMode') return t('advancedDefaultValue', { value: t(`retryMode_${DEFAULT_RETRY_MODE}`) })
  if (field === 'retryStreamClosed') {
    return t('advancedDefaultValue', { value: t(DEFAULT_RETRY_STREAM_CLOSED ? 'retryStreamClosedOn' : 'retryStreamClosedOff') })
  }
  if (field === 'transport') return t('advancedDefaultValue', { value: raw === 'websocket' ? t('websocketLabel') : 'HTTP (SSE)' })
  if (field === 'baseURL') return t('advancedDefaultValue', { value: raw })
  const formatted = formatTokenCount(Number(raw), locale)
  const unit = formatAdvancedUnit(field, raw, t)
  return t('advancedDefaultValue', { value: unit ? `${formatted} (${unit})` : formatted })
}

function invalidDetailFor(
  field: StagedTextField,
  retryInitialDelayMs: number,
  t: Translate,
  locale?: string,
): string | undefined {
  if (field === 'proxyURL' || field === 'retryMode') return undefined
  if (field === 'retryStreamClosed') return t('invalidRetryStreamClosedDetail')
  if (field === 'baseURL') return t('invalidUrlDetail')
  const limit = NUMERIC_FIELD_LIMITS[field]
  if (!limit) return undefined
  if (field === 'retryMaxDelayMs') {
    return t('invalidRetryMaxDelayDetail', {
      min: formatTokenCount(retryInitialDelayMs, locale),
      max: formatTokenCount(limit.max!, locale),
    })
  }
  if (limit.step === 1) {
    if (limit.max !== undefined && limit.max < Number.MAX_SAFE_INTEGER) {
      return t('invalidIntRangeDetail', {
        min: formatTokenCount(limit.min, locale),
        max: formatTokenCount(limit.max, locale),
      })
    }
    return t('invalidIntMinDetail', { min: formatTokenCount(limit.min, locale) })
  }
  return t('invalidNumberRangeDetail', {
    min: '> 0',
    max: formatTokenCount(limit.max!, locale),
  })
}

function ProbeRow({ label, result, t }: { label: string; result: ProbeEndpointResult; t: Translate }) {
  return <div className={css.probeRow} data-ok={result.ok ? 'true' : 'false'}>
    <span className={css.probeDot} aria-hidden="true" />
    <span className={css.probeName}>{label}</span>
    <span className={css.probeDetail}>
      {result.ok
        ? t('probeOk', { latency: result.latencyMs, count: result.modelCount ?? 0 })
        : t('probeFailed', { error: result.error ?? `HTTP ${result.status ?? '?'}` })}
    </span>
  </div>
}

export function AdvancedSettings({ state, t, locale, disabled, saving, invalidLabel, edit, resetField, probeConnection, surface = 'settings' }: {
  state: OpencodeGoSectionState
  t: Translate
  locale?: string
  disabled: boolean
  saving: boolean
  invalidLabel: string
  edit: (field: TextField, text: string) => void
  resetField: (field: TextField) => void
  probeConnection?: (input: ConnectionProbeInput) => Promise<ProbeEndpointResult>
  surface?: 'settings' | 'page'
}) {
  const [probing, setProbing] = useState(false)
  const [probeResult, setProbeResult] = useState<ProbeEndpointResult | null>(null)
  const [probeError, setProbeError] = useState<string | null>(null)
  const [customPreset, setCustomPreset] = useState(false)
  const probeEpoch = useRef(0)
  useEffect(() => {
    setProbing(false)
    setProbeResult(null)
    setProbeError(null)
    return () => { probeEpoch.current++ }
  }, [state.baseURL.text, state.proxyURL.text])
  const advancedOverridden = STAGED_TEXT_FIELDS.some(field => state[field].overridden)
  const canReset = STAGED_TEXT_FIELDS.some(field => state[field].overridden || state[field].invalid)
  const connectionInvalid = state.baseURL.invalid || state.proxyURL.invalid
  const gatewayPreset = customPreset ? 'custom'
    : isGoGatewayURL(state.baseURL.text) ? 'go'
      : isConsoleGatewayURL(state.baseURL.text) ? 'console' : 'custom'
  const runProbe = async (): Promise<void> => {
    if (!probeConnection || probing || connectionInvalid) return
    const epoch = ++probeEpoch.current
    setProbing(true)
    setProbeResult(null)
    setProbeError(null)
    try {
      const result = await probeConnection({
        baseURL: state.baseURL.text.trim() || DEFAULT_BASE_URL,
        proxyURL: state.proxyURL.text.trim(),
      })
      if (epoch !== probeEpoch.current) return
      setProbeResult(result)
    } catch (error) {
      if (epoch !== probeEpoch.current) return
      setProbeError(error instanceof Error ? error.message : String(error))
    } finally {
      if (epoch === probeEpoch.current) setProbing(false)
    }
  }
  const metaFor = (field: StagedTextField, label: string) => {
    const fieldState = state[field]
    const matchesDefault = fieldState.text.trim() === defaultText(field)
    const liveUnit = !fieldState.invalid && !matchesDefault
      ? formatAdvancedUnit(field, fieldState.text, t)
      : undefined
    const detail = invalidDetailFor(field, state.retryInitialDelayMs, t, locale)
    return {
      ...(liveUnit ? { unitHint: t('advancedUnitApprox', { value: liveUnit }) } : {}),
      defaultHint: formatAdvancedDefault(field, t, locale),
      ...(detail ? { invalidDetail: detail } : {}),
      ...(fieldState.overridden || fieldState.invalid ? {
        resetLabel: t('reset'),
        resetAriaLabel: t('advancedResetField', { label }),
        onReset: () => { resetField(field) },
      } : {}),
    }
  }
  const numericRow = (field: NumericField, id: string) => {
    const { min, max, step } = NUMERIC_FIELD_LIMITS[field]!
    const label = t(`${field}Label`)
    return <ValueField id={'opencode-go-' + id} label={label} hint={t(`${field}Hint`)}
      field={state[field]} invalidLabel={invalidLabel} {...metaFor(field, label)}
      numeric min={field === 'retryMaxDelayMs' ? state.retryInitialDelayMs : min} max={max} step={step}
      disabled={disabled || field === 'retryMaxRetries' && state.retryMode.text === 'always'}
      onEdit={text => { edit(field, text) }} />
  }
  return <section className={surface === 'page' ? shared.cardPage : shared.card}>
    <div className={shared.cardBody}>
      <p className={shared.hint}>{t('advancedSaveHint')}</p>
      <div className={shared.rows}>
        <div className={shared.groupHead}>{t('groupConnection')}</div>
        <ValueField
          id="opencode-go-gateway-preset"
          label={t('gatewayPresetLabel')}
          hint={t('gatewayPresetHint')}
          field={{ text: gatewayPreset, overridden: false, invalid: false }}
          options={[
            { value: 'go', label: t('gatewayPresetGo') },
            { value: 'console', label: t('gatewayPresetConsole') },
            { value: 'custom', label: t('gatewayPresetCustom') },
          ]}
          invalidLabel={invalidLabel}
          disabled={disabled}
          onEdit={(value) => {
            if (value === 'go') {
              setCustomPreset(false)
              edit('baseURL', DEFAULT_BASE_URL)
            } else if (value === 'console') {
              setCustomPreset(false)
              edit('baseURL', CONSOLE_BASE_URL)
            } else {
              setCustomPreset(true)
              document.getElementById('opencode-go-base-url')?.focus()
            }
          }}
        />
        <ValueField
          id="opencode-go-base-url"
          label={t('baseURLLabel')}
          hint={t('baseURLHint')}
          field={state.baseURL}
          invalidLabel={invalidLabel}
          {...metaFor('baseURL', t('baseURLLabel'))}
          onReset={state.baseURL.overridden || state.baseURL.invalid ? () => { setCustomPreset(false); resetField('baseURL') } : undefined}
          disabled={disabled}
          onEdit={(text) => {
            if (isGoGatewayURL(text) || isConsoleGatewayURL(text)) setCustomPreset(false)
            edit('baseURL', text)
          }}
        />
        <ValueField
          id="opencode-go-transport"
          label={t('transportLabel')}
          hint={t('transportHint')}
          field={state.transport}
          options={[{ value: 'http', label: 'HTTP (SSE)' }, { value: 'websocket', label: t('websocketLabel') }]}
          invalidLabel={invalidLabel}
          {...metaFor('transport', t('transportLabel'))}
          disabled={disabled}
          onEdit={text => { edit('transport', text) }}
        />
        <ValueField
          id="opencode-go-proxy-url"
          label={t('proxyURLLabel')}
          hint={t('proxyURLHint')}
          placeholder="http://127.0.0.1:7890"
          field={state.proxyURL}
          invalidLabel={t('proxyURLInvalid')}
          {...metaFor('proxyURL', t('proxyURLLabel'))}
          disabled={disabled}
          onEdit={(text) => { edit('proxyURL', text) }}
        />
        {probeConnection ? <div className={css.probeBox}>
          <div className={css.probeHead}>
            <span className={shared.hint + ' ' + css.probeHint}>{t('probeHint')}</span>
            <Button variant="outline" size="sm" disabled={probing || connectionInvalid}
              onClick={() => { void runProbe() }}>
              {t(probing ? 'probeTesting' : 'probeConnection')}
            </Button>
          </div>
          {probeError ? <p className={shared.failedNote} role="alert">{t('probeFailed', { error: probeError })}</p> : null}
          {probeResult ? <div className={css.probeResults} role="status">
            <ProbeRow label={t(gatewayPreset === 'console' ? 'probeConsoleLabel' : gatewayPreset === 'go' ? 'probeGoLabel' : 'probeCustomLabel')} result={probeResult} t={t} />
          </div> : null}
        </div> : null}
        <div className={shared.groupHead}>{t('groupCacheTimeouts')}</div>
        {numericRow('refreshMinutes', 'refresh-minutes')}
        {numericRow('streamIdleTimeoutMs', 'stream-idle')}
        {numericRow('requestPreparationTimeoutMs', 'request-preparation-timeout')}
        {numericRow('requestTimeoutMs', 'request-timeout')}
        <div className={shared.groupHead}>{t('groupRetryPolicy')}</div>
        <ValueField
          id="opencode-go-retry-mode"
          label={t('retryModeLabel')}
          hint={t('retryModeHint')}
          field={state.retryMode}
          options={RETRY_MODES.map(value => ({ value, label: t(`retryMode_${value}`) }))}
          invalidLabel={invalidLabel}
          {...metaFor('retryMode', t('retryModeLabel'))}
          disabled={disabled}
          onEdit={(text) => { edit('retryMode', text) }}
        />
        {numericRow('retryMaxRetries', 'retry-max-retries')}
        {numericRow('retryMaxDelayMs', 'retry-max-delay-ms')}
        <ValueField
          id="opencode-go-retry-stream-closed"
          label={t('retryStreamClosedLabel')}
          hint={t('retryStreamClosedHint')}
          field={state.retryStreamClosed}
          toggle
          invalidLabel={invalidLabel}
          {...metaFor('retryStreamClosed', t('retryStreamClosedLabel'))}
          disabled={disabled || state.retryMode.text === 'always'}
          onEdit={(text) => { edit('retryStreamClosed', text) }}
        />
      </div>
      <div className={shared.cardActions}>
        {advancedOverridden ? <Tag tone="neutral">{t('overridden')}</Tag> : null}
        <button type="button" className={shared.reset}
          disabled={disabled || saving || !canReset}
          onClick={() => {
            setCustomPreset(false)
            const resetAlwaysRetry = state.retryMode.text === 'always' && (state.retryMode.overridden || state.retryMode.invalid)
            for (const field of STAGED_TEXT_FIELDS) {
              if (state[field].overridden || state[field].invalid
                || ((field === 'retryMaxRetries' || field === 'retryStreamClosed') && resetAlwaysRetry)) {
                resetField(field)
              }
            }
          }}>
          {t('advancedResetAll')}
        </button>
      </div>
    </div>
  </section>
}
