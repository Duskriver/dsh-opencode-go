import shared from './Section.module.css'
import css from './Models.module.css'
import { Tooltip, Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { en, Translate } from '../i18n/index.ts'
import { formatTokenCount, formatTokenPrice } from '../format.ts'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { OpencodeGoModelLimit, OpencodeGoModelLimits } from './controller.ts'
import {
  MAX_THINKING_BUDGET_TOKENS,
  INPUT_MODALITIES,
  type GoModel,
  type GoModelPrice,
  type InputModality,
  GO_PLANS,
  type GoPlan,
} from '../../shared/contracts.ts'
import {
  estimateModelQuota,
  isFreePrice,
  QUOTA_WORKLOAD_PROFILES,
  type QuotaWorkloadProfile,
} from '../../shared/quota-estimate.ts'
import { HintMark } from './Fields.tsx'

const MODALITY_COPY = {
  text: 'modalityText', image: 'modalityImage', audio: 'modalityAudio',
  video: 'modalityVideo', pdf: 'modalityPdf',
} as const satisfies Record<InputModality, keyof typeof en>

export function hasCapacityOverride(limit: OpencodeGoModelLimit | null | undefined): boolean {
  return limit?.contextWindow != null || limit?.maxTokens != null || (limit?.thinkingBudgets?.length ?? 0) > 0
}

export function ModelDetails({ model, plan, draft, onEdit, disabled, t, locale, now }: {
  model: GoModel
  plan: GoPlan
  draft: OpencodeGoModelLimits
  onEdit: (next: OpencodeGoModelLimits) => void
  disabled: boolean
  t: Translate
  locale?: string
  now: number
}) {
  const selectedBaseEstimate = useMemo(
    () => estimateModelQuota({ model, plan, nowMs: now }),
    [model, plan, now],
  )
  const write = (id: string, field: keyof OpencodeGoModelLimit, value: number | number[] | undefined): void => {
    const current = draft[id] === null ? { contextWindow: null, maxTokens: null, thinkingBudgets: null } : draft[id] ?? {}
    onEdit({ ...draft, [id]: { ...current, [field]: value ?? null } })
  }
  return <>
    <div className={css.stats}>
      <div className={css.capacityGrid}>
        <Capacity model={model} field="contextWindow" limit={draft[model.id]} t={t} locale={locale} disabled={disabled} onChange={write} />
        <Capacity model={model} field="maxTokens" limit={draft[model.id]} t={t} locale={locale} disabled={disabled} onChange={write} />
      </div>
      <div className={css.stat}>
        <span className={css.statLabel}>{t('modalityLabel')}</span>
        <Modalities model={model} t={t} />
      </div>
      {selectedBaseEstimate?.kind === 'go'
        ? <QuotaEstimateDetails model={model} plan={plan} now={now} t={t} locale={locale} />
        : null}
      <div className={css.stat}>
        <span className={css.statLabel}>{t('priceLabel')}</span>
        <PriceDetails price={model.price} t={t} locale={locale} />
      </div>
    </div>
    {model.reasoningBudget ? <BudgetPresets key={model.id} model={model} limit={draft[model.id]}
      t={t} locale={locale} disabled={disabled} onChange={values => { write(model.id, 'thinkingBudgets', values) }} /> : null}
    {hasCapacityOverride(draft[model.id]) ? <button type="button" className={shared.reset + ' ' + css.modelReset} disabled={disabled}
      onClick={() => { onEdit({ ...draft, [model.id]: null }) }}>{t('limitsResetModel')}</button> : null}
  </>
}

function Modalities({ model, t }: { model: GoModel; t: Translate }) {
  const declared = model.inputModalities
  if (declared === undefined || declared.length === 0) return <span className={shared.hint}>{t('modalityUnknown')}</span>
  return <span className={css.modalities}>
    {INPUT_MODALITIES.map(modality => {
      const supported = declared.includes(modality)
      const forwarded = modality === 'text' || modality === 'image'
      if (supported && !forwarded) {
        return <Tooltip key={modality} label={t('modalityUpstreamHint')} side="bottom" maxWidth={260}>
          <span className={css.modalityUpstream} data-state="upstream" tabIndex={0}>
            {t(MODALITY_COPY[modality])}
          </span>
        </Tooltip>
      }
      return <span key={modality}
        className={supported ? css.modality : css.modalityOff}
        data-state={supported ? 'forwarded' : 'unsupported'}>
        {t(MODALITY_COPY[modality])}
      </span>
    })}
  </span>
}

function priceRates(rates: GoModelPrice, t: Translate, locale?: string): string {
  const parts = [`${t('priceInput')} ${formatTokenPrice(rates.input, locale)}`,
    `${t('priceOutput')} ${formatTokenPrice(rates.output, locale)}`]
  if (rates.cacheRead > 0) parts.push(`${t('priceCacheRead')} ${formatTokenPrice(rates.cacheRead, locale)}`)
  if (rates.cacheWrite > 0) parts.push(`${t('priceCacheWrite')} ${formatTokenPrice(rates.cacheWrite, locale)}`)
  return parts.join(' · ')
}

function formatUsdCap(amount: number, locale?: string): string {
  return Number.isInteger(amount) ? `$${formatTokenCount(amount, locale)}` : formatTokenPrice(amount, locale)
}

function QuotaEstimateDetails({ model, plan, now, t, locale }: {
  model: GoModel
  plan: GoPlan
  now: number
  t: Translate
  locale?: string
}) {
  const [workload, setWorkload] = useState<QuotaWorkloadProfile>('coding')
  const [previewPlan, setPreviewPlan] = useState<GoPlan | null>(null)
  const effectivePlan = previewPlan ?? plan
  const estimate = useMemo(
    () => estimateModelQuota({ model, plan: effectivePlan, nowMs: now, profile: workload }),
    [model, effectivePlan, now, workload],
  )
  if (!estimate || estimate.kind !== 'go') return null
  const windows = [
    ['usage_rolling', estimate.fullRequests.rolling],
    ['usage_weekly', estimate.fullRequests.weekly],
    ['usage_monthly', estimate.fullRequests.monthly],
  ] as const
  const basisNote = workload === 'chat'
    ? t('quotaBasisNote_chat')
    : workload === 'agent'
      ? t('quotaBasisNote_agent')
      : t('quotaBasisNote')
  return <div className={css.stat}>
    <div className={css.statLabelRow}>
      <span className={css.statLabelGroup}>
        <span className={css.statLabel}>{t('quotaEstimateLabel')}</span>
        <HintMark hint={basisNote} />
      </span>
    </div>
    <div className={css.quotaCard}>
      <div className={css.quotaLead}>
        <span className={css.quotaSecondary}>
          {t('quotaPlanCap', {
            plan: t(`goPlan_${estimate.plan}`),
            monthly: formatUsdCap(estimate.monthlyUsd, locale),
          })}
        </span>
        <div className={css.quotaPlanBar} role="group" aria-label={t('quotaPlanPreviewLabel')}>
          {GO_PLANS.map(option => <button key={option} type="button" className={css.quotaChip}
            aria-pressed={effectivePlan === option}
            onClick={() => { setPreviewPlan(option === plan ? null : option) }}>
            {t(`goPlan_${option}`)}
          </button>)}
        </div>
      </div>
      <div className={css.quotaProfileRow} role="group" aria-label={t('quotaProfileLabel')}>
        {QUOTA_WORKLOAD_PROFILES.map(profile => <button key={profile} type="button" className={css.quotaProfileBtn}
          aria-pressed={workload === profile}
          onClick={() => { setWorkload(profile) }}>
          {t(`quotaProfile_${profile}`)}
        </button>)}
      </div>
      <div className={css.quotaGrid}>
        {windows.map(([labelKey, count]) => (
          <div key={labelKey} className={css.quotaCell}>
            <span className={css.quotaCellLabel}>{t(labelKey)}</span>
            <strong className={css.quotaCellValue}>
              {t('quotaRequestCount', { count: formatTokenCount(count, locale) })}
            </strong>
          </div>
        ))}
      </div>
      {estimate.peakFactor !== undefined ? (
        <span className={css.quotaPeakNote}>
          {estimate.peakFactor === 2
            ? t('quotaPeakDoubleNote')
            : t('quotaPeakFactorNote', { factor: estimate.peakFactor })}
        </span>
      ) : null}
    </div>
  </div>
}

function PriceDetails({ price, t, locale }: { price: GoModelPrice | undefined; t: Translate; locale?: string }) {
  if (price === undefined) return <span className={css.priceNote}>{t('priceUnpublished')}</span>
  if (isFreePrice(price)) return <span className={css.priceFree}>{t('priceFree')}</span>
  return <>
    <span className={css.priceLine}>{priceRates(price, t, locale)}</span>
    {(price.tiers ?? []).map(tier => <span key={tier.inputTokensAbove} className={css.priceTier}>
      {t('priceTier', { context: formatTokenCount(tier.inputTokensAbove, locale), rates: priceRates(tier, t, locale) })}
    </span>)}
    {price.multipliers ? <span className={css.priceNote}>{t('priceMultiplier')}</span> : null}
  </>
}

function Capacity({ model, field, limit, disabled, t, locale, onChange }: {
  model: GoModel
  field: 'contextWindow' | 'maxTokens'
  limit: OpencodeGoModelLimit | null | undefined
  disabled: boolean
  t: Translate
  locale?: string
  onChange: (id: string, field: 'contextWindow' | 'maxTokens', value: number | undefined) => void
}) {
  const id = `opencode-go-${field}-${encodeURIComponent(model.id)}`
  const catalogValue = model[field]
  const defaultValue = field === 'maxTokens' && catalogValue !== undefined ? Math.min(catalogValue, 65_536) : catalogValue
  const cappedOutput = field === 'maxTokens' && catalogValue !== undefined && catalogValue > 65_536
  const saved = limit?.[field]
  const savedText = saved == null ? '' : String(saved)
  const [text, setText] = useState(savedText)
  const [editing, setEditing] = useState(false)
  const [savedFlash, setSavedFlash] = useState(false)
  const flashTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const syncKey = `${model.id}:${field}:${savedText}`
  const synced = useRef(syncKey)
  useEffect(() => {
    if (editing || synced.current === syncKey) return
    synced.current = syncKey
    setText(savedText)
  }, [editing, syncKey, savedText])
  useEffect(() => {
    setSavedFlash(false)
    return () => {
      if (flashTimer.current !== undefined) clearTimeout(flashTimer.current)
    }
  }, [model.id, field])
  const flashSaved = (): void => {
    setSavedFlash(true)
    if (flashTimer.current !== undefined) clearTimeout(flashTimer.current)
    flashTimer.current = setTimeout(() => { setSavedFlash(false) }, 1_800)
  }
  const invalid = text.trim() !== '' && !(Number.isSafeInteger(Number(text)) && Number(text) > 0)
  const commit = (): void => {
    setEditing(false)
    const raw = text.trim()
    if (raw === '') {
      if (saved != null) {
        onChange(model.id, field, undefined)
        flashSaved()
      }
      return
    }
    const value = Number(raw)
    if (!Number.isSafeInteger(value) || value <= 0) return
    if (value === saved) { setText(String(value)); return }
    onChange(model.id, field, value)
    flashSaved()
  }
  return <div className={css.stat}>
    <div className={css.statLabelRow}>
      <label className={css.statLabel} htmlFor={id}>{t(field === 'contextWindow' ? 'limitsContext' : 'limitsOutput')}</label>
      {savedFlash ? <span className={css.savedBadge} role="status">✓ {t('capacitySaved')}</span> : null}
    </div>
    <input id={id} className={shared.input} type="number" min={1} max={field === 'maxTokens' ? model.maxTokens : undefined} step={1} inputMode="numeric"
      aria-label={t(field === 'contextWindow' ? 'limitsContextLabel' : 'limitsOutputLabel', { name: model.name ?? model.id })}
      aria-describedby={`${id}-default`} value={text}
      placeholder={defaultValue === undefined ? t('capacityMissing') : String(defaultValue)} disabled={disabled}
      aria-invalid={invalid || undefined}
      onChange={event => { setEditing(true); setText(event.target.value) }}
      onBlur={commit}
      onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); commit() } }} />
    <span id={`${id}-default`} className={shared.hint}>
      {cappedOutput
        ? t('capacityDefaultCapped', { value: defaultValue!.toLocaleString(locale), max: catalogValue.toLocaleString(locale) })
        : t('capacityDefault', { value: defaultValue === undefined ? t('capacityMissing') : defaultValue.toLocaleString(locale) })}
      {limit?.[field] != null ? ` · ${t('overridden')}` : ''}
    </span>
  </div>
}

const QUICK_BUDGET_PRESETS = [
  { tokens: 2048, label: '2K' },
  { tokens: 4096, label: '4K' },
  { tokens: 8192, label: '8K' },
  { tokens: 16384, label: '16K' },
  { tokens: 32768, label: '32K' },
] as const

function BudgetPresets({ model, limit, disabled, t, locale, onChange }: {
  model: GoModel
  limit: OpencodeGoModelLimit | null | undefined
  disabled: boolean
  t: Translate
  locale?: string
  onChange: (values: number[] | undefined) => void
}) {
  const [text, setText] = useState('')
  const range = model.reasoningBudget!
  const max = Math.min(range.max, MAX_THINKING_BUDGET_TOKENS, (limit?.maxTokens ?? model.maxTokens ?? range.max + 1024) - 1024)
  const values = limit?.thinkingBudgets ?? []
  const tokens = Number(text)
  const valid = text.trim() !== '' && Number.isSafeInteger(tokens) && tokens >= range.min && tokens <= max
  const quickChoices = QUICK_BUDGET_PRESETS.filter(item => item.tokens >= range.min && item.tokens <= max)
  const id = `opencode-go-thinking-budget-${encodeURIComponent(model.id)}`
  return <details className={css.budgetEditor}>
    <summary>{t('thinkingBudgets')}</summary>
    <p className={shared.hint}>{t('thinkingBudgetsHint', { min: range.min.toLocaleString(locale), max: max.toLocaleString(locale) })}</p>
    {quickChoices.length > 0 ? <div className={css.budgetQuickRow} role="group" aria-label={t('thinkingBudgetQuickLabel')}>
      <span className={css.budgetQuickLabel}>{t('thinkingBudgetQuickLabel')}</span>
      {quickChoices.map(item => {
        const added = values.includes(item.tokens)
        return <button key={item.tokens} type="button" className={css.budgetQuickChip}
          aria-pressed={added}
          disabled={disabled || added || values.length >= 16}
          onClick={() => { onChange([...values, item.tokens].sort((a, b) => a - b)) }}>
          +{item.label}
        </button>
      })}
    </div> : null}
    <label className={shared.visuallyHidden} htmlFor={id}>{t('thinkingBudgetAddLabel', { name: model.name ?? model.id })}</label>
    <div className={css.budgetInput}>
      <input id={id} className={shared.input} type="number" step={1} min={range.min} max={max} inputMode="numeric"
        value={text} placeholder="4096" disabled={disabled} aria-invalid={text !== '' && !valid}
        onChange={event => { setText(event.target.value) }} />
      <Button variant="outline" size="sm" disabled={disabled || !valid || values.includes(tokens) || values.length >= 16}
        onClick={() => { onChange([...values, tokens].sort((a, b) => a - b)); setText('') }}>{t('thinkingBudgetAdd')}</Button>
    </div>
    {values.length > 0 ? <div className={css.budgetPresets}>
      {values.map(value => <button key={value} type="button" className={css.filter} disabled={disabled}
        aria-label={t('thinkingBudgetRemove', { value })}
        onClick={() => { const next = values.filter(tokens => tokens !== value); onChange(next.length > 0 ? next : undefined) }}>
        {value.toLocaleString(locale)} tokens ×
      </button>)}
    </div> : null}
  </details>
}
