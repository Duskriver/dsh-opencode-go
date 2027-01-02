import shared from './Section.module.css'
import css from './ModelDetails.module.css'
import selectCss from '../Select.module.css'
import { useId } from 'react'
import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { en, Translate } from '../i18n/index.ts'
import { formatTokenCount, formatTokenPrice } from '../format.ts'
import {
  INPUT_MODALITIES,
  type GoModel,
  type GoModelPrice,
  type InputModality,
} from '../../shared/contracts.ts'
import { isFreePrice } from '../../shared/pricing.ts'
import { resolveModelMultiplierBadge } from '../models/quota-badge.ts'
import { HintMark } from './HintMark.tsx'

const MODALITY_COPY = {
  text: 'modalityText', image: 'modalityImage', audio: 'modalityAudio',
  video: 'modalityVideo', pdf: 'modalityPdf',
} as const satisfies Record<InputModality, keyof typeof en>

function modalityLabel(modality: InputModality, t: Translate): string {
  return t(MODALITY_COPY[modality])
}

export function ModelDetails({ model, t, locale, now, defaultEffort, effortDisabled = false, onDefaultEffort }: {
  model: GoModel
  t: Translate
  locale?: string
  now: number
  defaultEffort?: string
  effortDisabled?: boolean
  onDefaultEffort?: (effort: string | undefined) => Promise<boolean>
}) {
  const badge = resolveModelMultiplierBadge({ model, nowMs: now, t, locale })
  const effortId = useId()
  const effortHintId = `${effortId}-hint`
  const hasEfforts = Boolean(model.efforts && model.efforts.length > 0 && onDefaultEffort)
  const rateHint = badge
    ? [
        ...badge.lines,
        ...(badge.kind === 'go' && model.price?.multipliers ? [t('priceMultiplier')] : []),
      ].join('\n')
    : ''
  return <div className={css.detailsSections}>
    <section className={css.capabilities} aria-label={t('modelCapabilitiesSection')}>
      <div className={css.specs}>
        {(['contextWindow', 'maxTokens'] as const).map(field => <div key={field} className={css.spec}>
          <span className={css.specValue}>{model[field] === undefined ? t('capacityMissing') : formatTokenCount(model[field], locale)}</span>
          <span className={css.specLabel}>
            <span>{t(field === 'contextWindow' ? 'limitsContext' : 'limitsOutput')}</span>
            <span className={css.specUnit}>tokens</span>
          </span>
        </div>)}
      </div>
      <div className={css.facts}>
        <div className={css.fact}>
          <span className={css.factLabel}>{t('modalityLabel')}</span>
          <div className={css.factValue}><Modalities model={model} t={t} /></div>
        </div>
        {hasEfforts ? <div className={css.fact}>
          <span className={css.factLabel}>
            <label htmlFor={effortId}>{t('modelDefaultEffortLabel')}</label>
            <HintMark hint={t('modelDefaultEffortHint')} side="top" maxWidth={300} />
          </span>
          <div className={css.factValue}>
            <select
              id={effortId}
              name="modelDefaultEffort"
              className={`${selectCss.picker} ${css.effortSelect}`}
              value={defaultEffort ?? ''}
              disabled={effortDisabled}
              aria-describedby={effortHintId}
              onChange={event => { void onDefaultEffort?.(event.target.value || undefined) }}
            >
              <option value="">{t('modelDefaultEffortProvider')}</option>
              {model.efforts?.map(level => <option key={level} value={level}>{level}</option>)}
            </select>
            <span id={effortHintId} className={shared.visuallyHidden}>{t('modelDefaultEffortHint')}</span>
          </div>
        </div> : null}
      </div>
    </section>
    <section className={css.pricing} aria-label={t('modelPricingSection')}>
      <div className={css.facts}>
        {badge?.kind === 'go' ? <div className={css.fact}>
          <span className={css.factLabel}>
            <span>{t('modelQuotaRateLabel')}</span>
            <HintMark hint={rateHint} side="top" maxWidth={300} />
          </span>
          <div className={css.factValue}>
            <span className={css.rateValue}>{badge.text}</span>
            {badge.peak ? <span className={css.ratePeak} data-active={badge.peak.active ? 'true' : undefined}>
              {badge.peak.active ? t('modelPeakActive') : t('modelPeakRate', { rate: badge.peak.peak })}
            </span> : null}
          </div>
        </div> : null}
        <div className={css.fact}>
          <span className={css.factLabel}>
            <span>{t('priceLabel')}</span>
            <span className={css.priceUnit}>{t('priceUnit')}</span>
          </span>
          <div className={css.factValue}>
            <PriceDetails price={model.price} t={t} locale={locale} />
          </div>
        </div>
      </div>
    </section>
  </div>
}

function Modalities({ model, t }: { model: GoModel; t: Translate }) {
  const declared = model.inputModalities
  if (declared === undefined || declared.length === 0) return <span className={css.modalityUnknown}>{t('modalityUnknown')}</span>
  const supported = INPUT_MODALITIES.filter(modality => declared.includes(modality))
  if (supported.length === 0) return <span className={css.modalityUnknown}>{t('modalityUnknown')}</span>
  const forwarded = supported.filter(modality => modality === 'text' || modality === 'image')
  const upstream = supported.filter(modality => modality !== 'text' && modality !== 'image')
  const join = (items: readonly InputModality[]) => items.map(modality => modalityLabel(modality, t)).join(t('listSeparator'))
  return <span className={css.modalities}>
    {forwarded.length > 0 ? <span className={css.modalitySupported}>{join(forwarded)}</span> : null}
    {upstream.length > 0 ? <Tooltip label={t('modalityUpstreamSummary', { modalities: join(upstream) })} side="bottom" maxWidth={280}>
      <button type="button" className={css.upstreamSummary} data-state="upstream">
        {t('modalityUpstreamCount', { count: upstream.length })}
      </button>
    </Tooltip> : null}
  </span>
}

function priceRates(rates: GoModelPrice, t: Translate, locale?: string): string {
  const parts = [`${t('priceInput')} ${formatTokenPrice(rates.input, locale)}`,
    `${t('priceOutput')} ${formatTokenPrice(rates.output, locale)}`]
  if (rates.cacheRead > 0) parts.push(`${t('priceCacheRead')} ${formatTokenPrice(rates.cacheRead, locale)}`)
  if (rates.cacheWrite > 0) parts.push(`${t('priceCacheWrite')} ${formatTokenPrice(rates.cacheWrite, locale)}`)
  return parts.join(' · ')
}

function PriceDetails({ price, t, locale }: { price: GoModelPrice | undefined; t: Translate; locale?: string }) {
  if (price === undefined) return <span className={css.priceNote}>{t('priceUnpublished')}</span>
  if (isFreePrice(price)) return <span className={css.priceFree}>{t('priceFree')}</span>
  const items = [
    [t('priceInput'), formatTokenPrice(price.input, locale)] as const,
    [t('priceOutput'), formatTokenPrice(price.output, locale)] as const,
  ]
  if (price.cacheRead > 0) items.push([t('priceCacheRead'), formatTokenPrice(price.cacheRead, locale)])
  if (price.cacheWrite > 0) items.push([t('priceCacheWrite'), formatTokenPrice(price.cacheWrite, locale)])
  return <div className={css.priceDetails}>
    <div className={css.priceGrid}>
      {items.map(([label, value]) => <span key={label} className={css.priceItem}>
        <span className={css.priceItemLabel}>{label}</span>
        <strong className={css.priceItemValue}>{value}</strong>
      </span>)}
    </div>
    {(price.tiers ?? []).map(tier => <span key={tier.inputTokensAbove} className={css.priceTier}>{t('priceTier', { context: formatTokenCount(tier.inputTokensAbove, locale), rates: priceRates(tier, t, locale) })}</span>)}
  </div>
}
