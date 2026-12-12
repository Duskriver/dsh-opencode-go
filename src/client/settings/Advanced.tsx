import css from './Section.module.css'
import { Button, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import { type Translate, formatTokenCount } from '../presentation.ts'
import { useRef, useState } from 'react'
import type { TextField, EditableField, OpencodeGoSectionState } from './controller.ts'
import { STAGED_TEXT_FIELDS, type StagedTextField, NUMERIC_FIELD_LIMITS } from './controller.ts'
import {
  DEFAULT_BASE_URL,
  DEFAULT_FREE_BASE_URL,
  DEFAULT_REFRESH_MINUTES,
  DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  DEFAULT_REQUEST_PREPARATION_TIMEOUT_MS,
  DEFAULT_REQUEST_TIMEOUT_MS,
  DEFAULT_RETRY_MODE,
  DEFAULT_RETRY_MAX_RETRIES,
  DEFAULT_RETRY_INITIAL_DELAY_MS,
  DEFAULT_RETRY_MAX_DELAY_MS,
  DEFAULT_MAX_REQUEST_IMAGE_BYTES,
  DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET,
  DEFAULT_REQUEST_IMAGE_MAX_BYTES,
  type ConnectionProbeInput,
  type ConnectionProbeResult,
  type ProbeEndpointResult,
  RETRY_MODES,
} from '../../shared/contracts.ts'
import { ValueField } from './Fields.tsx'

function numericBounds(field: TextField): { numeric: true; min?: number; max?: number; step: number | 'any' } {
  const limit = NUMERIC_FIELD_LIMITS[field]
  return {
    numeric: true,
    ...(limit !== undefined && limit.min !== undefined ? { min: limit.min } : {}),
    ...(limit?.max === undefined ? {} : { max: limit.max }),
    step: limit !== undefined && !limit.integer ? 'any' : 1,
  }
}

const ADVANCED_FIELD_DEFAULTS: Record<StagedTextField, string> = {
  baseURL: DEFAULT_BASE_URL,
  freeBaseURL: DEFAULT_FREE_BASE_URL,
  proxyURL: '',
  refreshMinutes: String(DEFAULT_REFRESH_MINUTES),
  streamIdleTimeoutMs: String(DEFAULT_STREAM_IDLE_TIMEOUT_MS),
  requestPreparationTimeoutMs: String(DEFAULT_REQUEST_PREPARATION_TIMEOUT_MS),
  requestTimeoutMs: String(DEFAULT_REQUEST_TIMEOUT_MS),
  retryMode: DEFAULT_RETRY_MODE,
  retryMaxRetries: String(DEFAULT_RETRY_MAX_RETRIES),
  retryMaxDelayMs: String(DEFAULT_RETRY_MAX_DELAY_MS),
  maxImages: '',
  maxRequestImageBytes: String(DEFAULT_MAX_REQUEST_IMAGE_BYTES),
  requestImagePixelBudget: String(DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET),
  requestImageMaxBytes: String(DEFAULT_REQUEST_IMAGE_MAX_BYTES),
}

function formatCompactNum(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1).replace(/\.0$/, '')
}

function formatAdvancedUnit(
  field: StagedTextField,
  raw: string,
  t: Translate,
  locale?: string,
): string | undefined {
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  const n = Number(trimmed)
  if (!Number.isFinite(n) || n <= 0) return undefined
  if (field === 'refreshMinutes') {
    if (n < 60) return t('advancedUnitMinutes', { value: formatCompactNum(n) })
    if (n < 1440) return t('advancedUnitHours', { value: formatCompactNum(n / 60) })
    return t('advancedUnitDays', { value: formatCompactNum(n / 1440) })
  }
  if (field === 'streamIdleTimeoutMs' || field === 'requestPreparationTimeoutMs'
    || field === 'requestTimeoutMs' || field === 'retryMaxDelayMs') {
    if (n < 1000) return undefined
    if (n < 60_000) return t('advancedUnitSeconds', { value: formatCompactNum(n / 1000) })
    if (n < 3_600_000) return t('advancedUnitMinutes', { value: formatCompactNum(n / 60_000) })
    return t('advancedUnitHours', { value: formatCompactNum(n / 3_600_000) })
  }
  if (field === 'maxRequestImageBytes' || field === 'requestImageMaxBytes') {
    if (n < 1024) return undefined
    if (n < 1_048_576) return `${(n / 1024).toFixed(1)} KB`
    return `${(n / 1_048_576).toFixed(1)} MB`
  }
  if (field === 'requestImagePixelBudget') {
    if (n < 1_000_000) return `${formatTokenCount(Math.round(n), locale)} px`
    const side = Math.round(Math.sqrt(n))
    const mp = `${(n / 1_000_000).toFixed(1)} MP`
    return side * side === n ? `${mp} (${side}×${side})` : mp
  }
  return undefined
}

function formatAdvancedDefault(
  field: StagedTextField,
  t: Translate,
  locale?: string,
): string {
  const raw = ADVANCED_FIELD_DEFAULTS[field]
  if (!raw) return t('advancedDefaultEmpty')
  if (field === 'retryMode') return t('advancedDefaultValue', { value: t(`retryMode_${DEFAULT_RETRY_MODE}`) })
  if (field === 'baseURL' || field === 'freeBaseURL') return t('advancedDefaultValue', { value: raw })
  const formatted = formatTokenCount(Number(raw), locale)
  const unit = formatAdvancedUnit(field, raw, t, locale)
  return t('advancedDefaultValue', { value: unit ? `${formatted} (${unit})` : formatted })
}

function invalidDetailFor(
  field: StagedTextField,
  t: Translate,
  locale?: string,
): string | undefined {
  if (field === 'proxyURL' || field === 'retryMode') return undefined
  if (field === 'baseURL' || field === 'freeBaseURL') return t('invalidUrlDetail')
  const limit = NUMERIC_FIELD_LIMITS[field]
  if (!limit) return undefined
  if (field === 'retryMaxDelayMs') {
    return t('invalidRetryMaxDelayDetail', {
      min: formatTokenCount(DEFAULT_RETRY_INITIAL_DELAY_MS, locale),
      max: formatTokenCount(limit.max!, locale),
    })
  }
  if (limit.integer) {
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
  resetField: (field: EditableField) => void
  probeConnection?: (input: ConnectionProbeInput) => Promise<ConnectionProbeResult>
  surface?: 'settings' | 'page'
}) {
  const [probing, setProbing] = useState(false)
  const [probeResult, setProbeResult] = useState<ConnectionProbeResult | null>(null)
  const [probeError, setProbeError] = useState<string | null>(null)
  const probeEpoch = useRef(0)
  const advancedOverridden = STAGED_TEXT_FIELDS.some(field => state[field].overridden)
  const canReset = STAGED_TEXT_FIELDS.some(field => state[field].overridden || state[field].invalid)
  const connectionInvalid = state.baseURL.invalid || state.freeBaseURL.invalid || state.proxyURL.invalid
  const runProbe = async (): Promise<void> => {
    if (!probeConnection || probing || connectionInvalid) return
    const epoch = ++probeEpoch.current
    setProbing(true)
    setProbeError(null)
    try {
      const result = await probeConnection({
        baseURL: state.baseURL.text,
        freeBaseURL: state.freeBaseURL.text,
        proxyURL: state.proxyURL.text,
        includeFree: state.freeEnabled?.text === 'true',
      })
      if (epoch !== probeEpoch.current) return
      setProbeResult(result)
    } catch (error) {
      if (epoch !== probeEpoch.current) return
      setProbeResult(null)
      setProbeError(error instanceof Error ? error.message : String(error))
    } finally {
      if (epoch === probeEpoch.current) setProbing(false)
    }
  }
  const metaFor = (field: StagedTextField, label: string) => {
    const fieldState = state[field]
    const matchesDefault = fieldState.text.trim() === ADVANCED_FIELD_DEFAULTS[field]
    const liveUnit = !fieldState.invalid && !matchesDefault
      ? formatAdvancedUnit(field, fieldState.text, t, locale)
      : undefined
    const detail = invalidDetailFor(field, t, locale)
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
  return <section className={surface === 'page' ? css.cardPage : css.card}>
    <div className={css.cardBody}>
      <p className={css.hint}>{t('advancedSaveHint')}</p>
      <div className={css.rows}>
        <div className={css.groupHead}>{t('groupConnection')}</div>
        <ValueField
          id="opencode-go-base-url"
          label={t('baseURLLabel')}
          hint={t('baseURLHint')}
          field={state.baseURL}
          invalidLabel={invalidLabel}
          {...metaFor('baseURL', t('baseURLLabel'))}
          disabled={disabled}
          onEdit={(text) => { edit('baseURL', text) }}
        />
        <ValueField
          id="opencode-go-free-base-url"
          label={t('freeBaseURLLabel')}
          hint={t('freeBaseURLHint')}
          field={state.freeBaseURL}
          invalidLabel={invalidLabel}
          {...metaFor('freeBaseURL', t('freeBaseURLLabel'))}
          disabled={disabled}
          onEdit={text => { edit('freeBaseURL', text) }}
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
            <span className={css.hint}>{t('probeHint')}</span>
            <Button variant="outline" size="sm" disabled={probing || connectionInvalid}
              onClick={() => { void runProbe() }}>
              {t(probing ? 'probeTesting' : 'probeConnection')}
            </Button>
          </div>
          {probeError ? <p className={css.failedNote} role="alert">{t('probeFailed', { error: probeError })}</p> : null}
          {probeResult ? <div className={css.probeResults} role="status">
            <ProbeRow label={t('probeGoLabel')} result={probeResult.go} t={t} />
            {probeResult.free ? <ProbeRow label={t('probeFreeLabel')} result={probeResult.free} t={t} /> : null}
          </div> : null}
        </div> : null}
        <div className={css.groupHead}>{t('groupCacheTimeouts')}</div>
        <ValueField
          id="opencode-go-refresh-minutes"
          label={t('refreshMinutesLabel')}
          hint={t('refreshMinutesHint')}
          field={state.refreshMinutes}
          {...numericBounds('refreshMinutes')}
          invalidLabel={invalidLabel}
          {...metaFor('refreshMinutes', t('refreshMinutesLabel'))}
          disabled={disabled}
          onEdit={(text) => { edit('refreshMinutes', text) }}
        />
        <ValueField
          id="opencode-go-stream-idle"
          label={t('streamIdleTimeoutMsLabel')}
          hint={t('streamIdleTimeoutMsHint')}
          field={state.streamIdleTimeoutMs}
          {...numericBounds('streamIdleTimeoutMs')}
          invalidLabel={invalidLabel}
          {...metaFor('streamIdleTimeoutMs', t('streamIdleTimeoutMsLabel'))}
          disabled={disabled}
          onEdit={(text) => { edit('streamIdleTimeoutMs', text) }}
        />
        <ValueField
          id="opencode-go-request-preparation-timeout"
          label={t('requestPreparationTimeoutMsLabel')}
          hint={t('requestPreparationTimeoutMsHint')}
          field={state.requestPreparationTimeoutMs}
          {...numericBounds('requestPreparationTimeoutMs')}
          invalidLabel={invalidLabel}
          {...metaFor('requestPreparationTimeoutMs', t('requestPreparationTimeoutMsLabel'))}
          disabled={disabled}
          onEdit={(text) => { edit('requestPreparationTimeoutMs', text) }}
        />
        <ValueField
          id="opencode-go-request-timeout"
          label={t('requestTimeoutMsLabel')}
          hint={t('requestTimeoutMsHint')}
          field={state.requestTimeoutMs}
          {...numericBounds('requestTimeoutMs')}
          invalidLabel={invalidLabel}
          {...metaFor('requestTimeoutMs', t('requestTimeoutMsLabel'))}
          disabled={disabled}
          onEdit={(text) => { edit('requestTimeoutMs', text) }}
        />
        <div className={css.groupHead}>{t('groupRetryPolicy')}</div>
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
        <ValueField
          id="opencode-go-retry-max-retries"
          label={t('retryMaxRetriesLabel')}
          hint={t('retryMaxRetriesHint')}
          field={state.retryMaxRetries}
          {...numericBounds('retryMaxRetries')}
          invalidLabel={invalidLabel}
          {...metaFor('retryMaxRetries', t('retryMaxRetriesLabel'))}
          disabled={disabled || state.retryMode.text === 'always'}
          onEdit={(text) => { edit('retryMaxRetries', text) }}
        />
        <ValueField
          id="opencode-go-retry-max-delay-ms"
          label={t('retryMaxDelayMsLabel')}
          hint={t('retryMaxDelayMsHint')}
          field={state.retryMaxDelayMs}
          {...numericBounds('retryMaxDelayMs')}
          invalidLabel={invalidLabel}
          {...metaFor('retryMaxDelayMs', t('retryMaxDelayMsLabel'))}
          disabled={disabled}
          onEdit={(text) => { edit('retryMaxDelayMs', text) }}
        />
        <div className={css.groupHead}>{t('groupImages')}</div>
        <ValueField
          id="opencode-go-max-images"
          label={t('maxImagesLabel')}
          hint={t('maxImagesHint')}
          field={state.maxImages}
          {...numericBounds('maxImages')}
          invalidLabel={invalidLabel}
          {...metaFor('maxImages', t('maxImagesLabel'))}
          disabled={disabled}
          onEdit={(text) => { edit('maxImages', text) }}
        />
        <ValueField
          id="opencode-go-max-request-image-bytes"
          label={t('maxRequestImageBytesLabel')}
          hint={t('maxRequestImageBytesHint')}
          field={state.maxRequestImageBytes}
          {...numericBounds('maxRequestImageBytes')}
          invalidLabel={invalidLabel}
          {...metaFor('maxRequestImageBytes', t('maxRequestImageBytesLabel'))}
          disabled={disabled}
          onEdit={(text) => { edit('maxRequestImageBytes', text) }}
        />
        <ValueField
          id="opencode-go-image-pixel-budget"
          label={t('requestImagePixelBudgetLabel')}
          hint={t('requestImagePixelBudgetHint')}
          field={state.requestImagePixelBudget}
          {...numericBounds('requestImagePixelBudget')}
          invalidLabel={invalidLabel}
          {...metaFor('requestImagePixelBudget', t('requestImagePixelBudgetLabel'))}
          disabled={disabled}
          onEdit={(text) => { edit('requestImagePixelBudget', text) }}
        />
        <ValueField
          id="opencode-go-image-max-bytes"
          label={t('requestImageMaxBytesLabel')}
          hint={t('requestImageMaxBytesHint')}
          field={state.requestImageMaxBytes}
          {...numericBounds('requestImageMaxBytes')}
          invalidLabel={invalidLabel}
          {...metaFor('requestImageMaxBytes', t('requestImageMaxBytesLabel'))}
          disabled={disabled}
          onEdit={(text) => { edit('requestImageMaxBytes', text) }}
        />
      </div>
      <div className={css.cardActions}>
        {advancedOverridden ? <Tag tone="neutral">{t('overridden')}</Tag> : null}
        <button type="button" className={css.reset}
          disabled={disabled || saving || !canReset}
          onClick={() => {
            for (const field of STAGED_TEXT_FIELDS) {
              if (state[field].overridden || state[field].invalid) resetField(field)
            }
          }}>
          {t('advancedResetAll')}
        </button>
      </div>
    </div>
  </section>
}
