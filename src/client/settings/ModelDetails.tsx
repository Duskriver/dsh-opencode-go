import shared from './Section.module.css'
import css from './Models.module.css'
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

const MODALITY_COPY = {
  text: 'modalityText', image: 'modalityImage', audio: 'modalityAudio',
  video: 'modalityVideo', pdf: 'modalityPdf',
} as const satisfies Record<InputModality, keyof typeof en>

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
  return <>
    <section className={css.detailSection} aria-label={t('modelCapabilitiesSection')}>
      <div className={css.sectionHead}>
        <span className={css.sectionTitle}>{t('modelCapabilitiesSection')}</span>
        <span className={css.sectionRule} aria-hidden="true" />
        <span className={css.sectionAside}>{t('modelCatalogSpecs')}</span>
      </div>
      <div className={css.capacityGrid}>
        {(['contextWindow', 'maxTokens'] as const).map(field => <div key={field} className={css.capacityCard}>
          <span className={css.statLabel}>{t(field === 'contextWindow' ? 'limitsContext' : 'limitsOutput')}</span>
          <span className={css.capacityValue}>{model[field] === undefined ? t('capacityMissing') : <>
            <span>{formatTokenCount(model[field], locale)}</span>
            <span className={css.capacityUnit}>tokens</span>
          </>}</span>
        </div>)}
      </div>
      <div className={css.stat}>
        <span className={css.statLabel}>{t('modalityLabel')}</span>
        <Modalities model={model} t={t} />
      </div>
      {model.efforts && model.efforts.length > 0 && onDefaultEffort ? <div className={css.stat}>
        <label htmlFor={effortId} className={css.statLabel}>{t('modelDefaultEffortLabel')}</label>
        <select
          id={effortId}
          name="modelDefaultEffort"
          className={`${selectCss.picker} ${css.effortSelect}`}
          value={defaultEffort ?? ''}
          disabled={effortDisabled}
          aria-describedby={effortHintId}
          onChange={event => { void onDefaultEffort(event.target.value || undefined) }}
        >
          <option value="">{t('modelDefaultEffortProvider')}</option>
          {model.efforts.map(level => <option key={level} value={level}>{level}</option>)}
        </select>
        <span id={effortHintId} className={css.priceNote}>{t('modelDefaultEffortHint')}</span>
      </div> : null}
    </section>
    <section className={css.detailSection} aria-label={t('modelPricingSection')}>
      <div className={css.sectionHead}>
        <span className={css.sectionTitle}>{t('modelPricingSection')}</span>
        <span className={css.sectionRule} aria-hidden="true" />
      </div>
      <div className={css.priceCard}>
        {badge?.kind === 'go' ? <div className={css.priceMultiplier}>
          {badge.lines.map((line, index) =>
            <span key={index} className={index === 0 ? css.priceLine : css.priceNote}>{line}</span>)}
        </div> : null}
        <div className={css.priceRates}>
          <span className={css.priceLabel}>{t('priceLabel')}</span>
          <PriceDetails price={model.price} t={t} locale={locale} />
        </div>
      </div>
    </section>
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

function PriceItem({ label, value }: { label: string; value: string }) {
  return <div className={css.priceItem}>
    <span className={css.priceItemLabel}>{label}</span>
    <strong className={css.priceItemValue}>{value}</strong>
  </div>
}

function PriceDetails({ price, t, locale }: { price: GoModelPrice | undefined; t: Translate; locale?: string }) {
  if (price === undefined) return <span className={css.priceNote}>{t('priceUnpublished')}</span>
  if (isFreePrice(price)) return <span className={css.priceFree}>{t('priceFree')}</span>
  return <>
    <div className={css.priceGrid}>
      <PriceItem label={t('priceInput')} value={formatTokenPrice(price.input, locale)} />
      <PriceItem label={t('priceOutput')} value={formatTokenPrice(price.output, locale)} />
      {price.cacheRead > 0 ? <PriceItem label={t('priceCacheRead')} value={formatTokenPrice(price.cacheRead, locale)} /> : null}
      {price.cacheWrite > 0 ? <PriceItem label={t('priceCacheWrite')} value={formatTokenPrice(price.cacheWrite, locale)} /> : null}
    </div>
    {(price.tiers ?? []).map(tier => <span key={tier.inputTokensAbove} className={css.priceTier}>
      {t('priceTier', { context: formatTokenCount(tier.inputTokensAbove, locale), rates: priceRates(tier, t, locale) })}
    </span>)}
    {price.multipliers ? <span className={css.priceNote}>{t('priceMultiplier')}</span> : null}
  </>
}
