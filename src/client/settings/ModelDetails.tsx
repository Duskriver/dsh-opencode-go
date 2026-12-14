import shared from './Section.module.css'
import css from './Models.module.css'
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

export function ModelDetails({ model, t, locale, now }: {
  model: GoModel
  t: Translate
  locale?: string
  now: number
}) {
  const badge = resolveModelMultiplierBadge({ model, nowMs: now, t, locale })
  return <>
    <div className={css.stats}>
      <div className={css.capacityGrid}>
        {(['contextWindow', 'maxTokens'] as const).map(field => <div key={field} className={css.stat}>
          <span className={css.statLabel}>{t(field === 'contextWindow' ? 'limitsContext' : 'limitsOutput')}</span>
          <span className={css.capacityValue}>{model[field] === undefined ? t('capacityMissing') : formatTokenCount(model[field], locale)}</span>
        </div>)}
      </div>
      <div className={css.stat}>
        <span className={css.statLabel}>{t('modalityLabel')}</span>
        <Modalities model={model} t={t} />
      </div>
      {badge?.kind === 'go' ? <div className={css.stat}>
        {badge.lines.map((line, index) =>
          <span key={index} className={index === 0 ? css.priceLine : css.priceNote}>{line}</span>)}
      </div> : null}
      <div className={css.stat}>
        <span className={css.statLabel}>{t('priceLabel')}</span>
        <PriceDetails price={model.price} t={t} locale={locale} />
      </div>
    </div>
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
