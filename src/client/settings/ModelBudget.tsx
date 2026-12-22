import shared from './Section.module.css'
import css from './Models.module.css'
import {
  Button,
  IconChevronRightOutlineRegular as ChevronRight,
  IconInfoOutlineRegular as InfoIcon,
  Tag,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { useEffect, useState } from 'react'
import type { Translate, OpencodeGoKey } from '../i18n/index.ts'
import { formatTokenCount } from '../format.ts'
import {
  COMPACTION_DEFAULT_HEADROOM_TOKENS,
  compactionTriggerTokens, effectiveContextWindow, effectiveHeadroomTokens, effectiveThresholdRatio,
  type CompactionUnavailableReason, type GoCompactionPolicySnapshot, type GoModel,
} from '../../shared/contracts.ts'
import type { ModelCompactionState } from './controller.ts'

const UNAVAILABLE_KEYS = {
  'editor-unavailable': 'modelBudgetUnavailable_editorUnavailable',
  'compaction-unavailable': 'modelBudgetUnavailable_compactionUnavailable',
  'compaction-ambiguous': 'modelBudgetUnavailable_compactionAmbiguous',
  'unreadable': 'modelBudgetUnavailable_unreadable',
} as const satisfies Record<CompactionUnavailableReason, OpencodeGoKey>

function percentText(ratio: number): string {
  return String(Math.round(ratio * 10000) / 100)
}

function headroomOf(snapshot: GoCompactionPolicySnapshot | undefined, model: string): number {
  if (snapshot?.available) return snapshot.models[model]?.headroomTokens ?? snapshot.headroomTokens
  return COMPACTION_DEFAULT_HEADROOM_TOKENS
}

export function ModelBudgetSummary({ model, contextWindow, compaction, overridden, dirty, onEdit, t, locale }: {
  model: GoModel
  contextWindow?: number
  compaction: ModelCompactionState
  overridden: boolean
  dirty: boolean
  onEdit: () => void
  t: Translate
  locale?: string
}) {
  const snapshot = compaction.snapshot
  const availableSnapshot = snapshot?.available === true ? snapshot : undefined
  const effectiveContext = effectiveContextWindow(model.contextWindow, contextWindow)
  const ratio = availableSnapshot ? effectiveThresholdRatio(availableSnapshot, model.id) : undefined
  const trigger = availableSnapshot && effectiveContext !== undefined && ratio !== undefined
    ? compactionTriggerTokens(effectiveContext, ratio, effectiveHeadroomTokens(availableSnapshot, model.id))
    : undefined
  let summary = t('modelBudgetSummaryDefault')
  if (dirty) summary = t('modelBudgetSummaryDirty')
  else if (compaction.loading) summary = t('modelBudgetLoading')
  else if (!availableSnapshot) summary = t('modelBudgetSummaryUnavailable')
  else if (overridden) summary = t('modelBudgetSummarySaved')
  return <section className={css.budgetSummary} aria-label={t('modelCurrentBudget')}>
    <div className={css.budgetSummaryHead}>
      <span className={css.budgetSummaryTitle}>{t('modelCurrentBudget')}</span>
      {dirty ? <Tag tone="warning" className={css.budgetSummaryTag}>{t('modelBudgetUnsaved')}</Tag>
        : overridden ? <Tag tone="neutral" className={css.budgetSummaryTag}>{t('overridden')}</Tag> : null}
    </div>
    <div className={css.budgetSummaryGrid}>
      <div className={css.budgetSummaryItem}>
        <span className={css.budgetSummaryLabel}>{t('modelBudgetContextLabel')}</span>
        <span className={css.budgetSummaryValue}>
          <strong>{effectiveContext === undefined ? t('capacityMissing') : formatTokenCount(effectiveContext, locale)}</strong>
          {effectiveContext === undefined ? null : <span className={css.budgetSummaryUnit}>tokens</span>}
        </span>
      </div>
      <div className={css.budgetSummaryItem}>
        <span className={css.budgetSummaryLabel}>{t('modelBudgetRatioLabel')}</span>
        <span className={css.budgetSummaryValue}>
          <strong>{ratio === undefined ? '—' : percentText(ratio) + '%'}</strong>
        </span>
      </div>
      <div className={css.budgetSummaryItem}>
        <span className={css.budgetSummaryLabel}>{t('modelBudgetTriggerLabel')}</span>
        <span className={css.budgetSummaryValue}>
          <strong>{trigger === undefined ? '—' : formatTokenCount(trigger, locale)}</strong>
          {trigger === undefined ? null : <span className={css.budgetSummaryUnit}>tokens</span>}
        </span>
      </div>
    </div>
    <div className={css.budgetSummaryFoot}>
      <span>{summary}</span>
      <button type="button" className={css.budgetSummaryAction} onClick={onEdit}>
        {dirty ? t('modelBudgetContinue') : t('modelBudgetAdjust')}
        <ChevronRight size={14} />
      </button>
    </div>
  </section>
}

export function ModelBudget({ model, contextWindow, compaction, disabled, busy, onSetContextWindow,
  onSetCompactionRatio, onRefreshCompaction, onDirtyChange, t, locale }: {
  model: GoModel
  contextWindow?: number
  compaction: ModelCompactionState
  disabled: boolean
  busy: boolean
  onSetContextWindow: (value: number | null) => Promise<boolean>
  onSetCompactionRatio: (ratio: number | null) => Promise<boolean>
  onRefreshCompaction: () => void
  onDirtyChange?: (dirty: boolean) => void
  t: Translate
  locale?: string
}) {
  const snapshot = compaction.snapshot
  const available = snapshot?.available === true
  const savedContextText = contextWindow === undefined ? '' : String(contextWindow)
  const savedRatio = snapshot?.models[model.id]?.thresholdRatio
  const savedRatioText = savedRatio === undefined ? '' : percentText(savedRatio)
  const [contextText, setContextText] = useState(savedContextText)
  const [ratioText, setRatioText] = useState(savedRatioText)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<string | undefined>()
  const [error, setError] = useState<string | undefined>()

  useEffect(() => { setContextText(savedContextText) }, [model.id, savedContextText])
  useEffect(() => { setRatioText(savedRatioText) }, [model.id, savedRatioText])
  useEffect(() => { setSaving(false); setNotice(undefined); setError(undefined) }, [model.id])

  const contextTrimmed = contextText.trim()
  const contextNumber = contextTrimmed !== '' && Number.isSafeInteger(Number(contextTrimmed))
    ? Number(contextTrimmed) : undefined
  const contextInputInvalid = contextTrimmed !== '' && (contextNumber === undefined || contextNumber <= 0)
  const ratioTrimmed = ratioText.trim()
  const ratioNumber = ratioTrimmed !== '' && Number.isFinite(Number(ratioTrimmed)) ? Number(ratioTrimmed) : undefined
  const ratioValue = ratioNumber !== undefined && ratioNumber > 0 && ratioNumber <= 100 ? ratioNumber / 100 : undefined
  const ratioInputInvalid = ratioTrimmed !== '' && ratioValue === undefined
  const contextDirty = contextTrimmed !== savedContextText
  const ratioDirty = ratioTrimmed !== savedRatioText
  const draftDirty = contextDirty || ratioDirty
  const workBusy = busy || saving
  const effectiveContext = contextInputInvalid ? undefined
    : effectiveContextWindow(model.contextWindow, contextTrimmed === '' ? undefined : contextNumber)
  const headroom = headroomOf(snapshot, model.id)
  const effectiveRatio = ratioDirty ? (ratioTrimmed === '' ? snapshot?.thresholdRatio : ratioValue)
    : available ? effectiveThresholdRatio(snapshot, model.id) : undefined
  const targetTokens = effectiveContext !== undefined && effectiveRatio !== undefined
    ? Math.floor(effectiveContext * effectiveRatio) : undefined
  const triggerTokens = effectiveContext !== undefined && effectiveRatio !== undefined && available
    ? compactionTriggerTokens(effectiveContext, effectiveRatio, headroom) : undefined
  const cappedTrigger = targetTokens !== undefined && triggerTokens !== undefined && triggerTokens > 0 && triggerTokens < targetTokens
  const triggerPercent = triggerTokens !== undefined && effectiveContext ? Math.round(triggerTokens / effectiveContext * 100) : undefined

  let contextError: string | undefined
  if (contextInputInvalid) contextError = t('modelBudgetContextInvalid')
  else if (contextDirty && contextNumber !== undefined && model.contextWindow !== undefined && contextNumber > model.contextWindow) {
    contextError = t('modelBudgetContextAboveCatalog', { value: formatTokenCount(model.contextWindow, locale) })
  } else if (contextDirty && available && effectiveContext !== undefined && effectiveContext <= headroom) {
    contextError = t('modelBudgetContextTooSmall', { value: formatTokenCount(headroom, locale) })
  }
  const ratioError = ratioInputInvalid ? t('modelBudgetRatioInvalid') : undefined
  const canSave = !disabled && !workBusy && (contextDirty || ratioDirty) && contextError === undefined
    && ratioError === undefined && (compaction.loading === false || snapshot !== undefined)
  const canReset = !disabled && !workBusy && (savedContextText !== '' || savedRatioText !== '' || contextDirty || ratioDirty)
  const hasOverrides = savedContextText !== '' || savedRatioText !== ''
  const inputId = 'opencode-go-model-budget-' + encodeURIComponent(model.id)
  const contextId = inputId + '-context'
  const ratioId = inputId + '-ratio'
  const titleId = inputId + '-title'

  useEffect(() => { onDirtyChange?.(draftDirty) }, [onDirtyChange, draftDirty])

  const changeContext = (value: string) => { setContextText(value); setNotice(undefined); setError(undefined) }
  const changeRatio = (value: string) => { setRatioText(value); setNotice(undefined); setError(undefined) }

  const save = async (): Promise<void> => {
    if (!canSave) return
    setSaving(true); setNotice(undefined); setError(undefined)
    let contextSaved = false
    let ok = true
    if (contextDirty) {
      ok = await onSetContextWindow(contextTrimmed === '' ? null : contextNumber ?? null)
      contextSaved = ok
    }
    if (ok && ratioDirty) ok = await onSetCompactionRatio(ratioTrimmed === '' ? null : ratioValue ?? null)
    if (ok) setNotice(t('modelBudgetSaved'))
    else setError(contextSaved ? t('modelBudgetPartialError') : t('modelBudgetSaveFailed'))
    setSaving(false)
  }

  const reset = async (): Promise<void> => {
    if (!canReset) return
    setSaving(true); setNotice(undefined); setError(undefined)
    let ok = true
    if (savedContextText !== '') ok = await onSetContextWindow(null)
    if (ok && savedRatioText !== '' && available) ok = await onSetCompactionRatio(null)
    if (ok) {
      setContextText(''); setRatioText(''); setNotice(t('modelBudgetSaved'))
    } else setError(t('modelBudgetSaveFailed'))
    setSaving(false)
  }

  return <section className={css.budgetCard} aria-labelledby={titleId}>
    <div className={css.budgetHead}>
      <div>
        <h4 id={titleId} className={css.budgetTitle}>{t('modelBudgetTitle')}</h4>
        <p className={css.budgetHint}>{t('modelBudgetHint')}</p>
      </div>
      {draftDirty || hasOverrides ? <div className={css.budgetTags}>
        {draftDirty ? <Tag tone="warning">{t('modelBudgetUnsaved')}</Tag> : null}
        {hasOverrides ? <Tag tone="neutral">{t('overridden')}</Tag> : null}
      </div> : null}
    </div>
    <div className={css.budgetGrid}>
      <div className={css.budgetField}>
        <label htmlFor={contextId}>{t('modelBudgetContextLabel')}</label>
        <div className={css.budgetInputRow}>
          <input id={contextId} className={shared.input + ' ' + css.budgetInput + (contextError ? ' ' + shared.inputInvalid : '')}
            type="number" min={1} step={1} inputMode="numeric" value={contextText}
            placeholder={model.contextWindow === undefined ? t('capacityMissing')
              : t('modelBudgetContextPlaceholder', { value: formatTokenCount(model.contextWindow, locale) })}
            disabled={disabled || workBusy} aria-invalid={contextError ? true : undefined}
            aria-describedby={inputId + '-context-hint'} onChange={event => { changeContext(event.target.value) }} />
          <span className={css.budgetUnit}>tokens</span>
        </div>
        <span id={inputId + '-context-hint'} className={css.fieldHelp}>{t('modelBudgetContextHint')}</span>
        {contextError ? <p className={css.fieldError} role="alert">{contextError}</p> : null}
      </div>
      <div className={css.budgetField}>
        <label htmlFor={ratioId}>{t('modelBudgetRatioLabel')}</label>
        {compaction.loading ? <span className={shared.hint} role="status">{t('modelBudgetLoading')}</span>
          : compaction.failed ? <>
            <p className={shared.failedNote} role="alert">{t('modelBudgetReadFailed')}</p>
            <button type="button" className={css.budgetRetry} onClick={onRefreshCompaction}>{t('modelBudgetRetry')}</button>
          </> : snapshot === undefined || !available ? <>
            <p className={shared.hint}>{t(UNAVAILABLE_KEYS[snapshot?.reason ?? 'unreadable'])}</p>
            <button type="button" className={css.budgetRetry} onClick={onRefreshCompaction}>{t('modelBudgetRetry')}</button>
          </> : <>
            <div className={css.budgetInputRow}>
              <input id={ratioId} className={shared.input + ' ' + css.budgetInput + (ratioError ? ' ' + shared.inputInvalid : '')}
                type="number" min={1} max={100} step={1} inputMode="decimal" value={ratioText}
                placeholder={t('modelBudgetRatioPlaceholder', { value: percentText(snapshot.thresholdRatio) })}
                disabled={disabled || workBusy} aria-invalid={ratioError ? true : undefined}
                aria-describedby={inputId + '-ratio-hint'} onChange={event => { changeRatio(event.target.value) }} />
              <span className={css.budgetUnit}>%</span>
            </div>
            <span id={inputId + '-ratio-hint'} className={css.fieldHelp}>
              {t('modelBudgetRatioHint', { value: percentText(snapshot.thresholdRatio) })}
            </span>
            {ratioError ? <p className={css.fieldError} role="alert">{ratioError}</p> : null}
          </>}
      </div>
    </div>
    {available && triggerTokens !== undefined && contextError === undefined && ratioError === undefined
      ? <p className={css.budgetTrigger} role="status" aria-live="polite">
        <InfoIcon size={14} className={css.budgetTriggerIcon} />
        <span>{cappedTrigger && targetTokens !== undefined && triggerPercent !== undefined
          ? t('modelBudgetTriggerCapped', { tokens: formatTokenCount(triggerTokens, locale),
              percent: triggerPercent, target: formatTokenCount(targetTokens, locale) })
          : t('modelBudgetTrigger', { tokens: formatTokenCount(triggerTokens, locale), percent: triggerPercent })}</span>
      </p> : null}
    {compaction.error ? <p className={shared.failedNote} role="alert">{t('modelBudgetHostError', { error: compaction.error })}</p> : null}
    {error ? <p className={shared.failedNote} role="alert">{error}</p> : null}
    <div className={css.budgetActions}>
      <button type="button" className={css.budgetReset} aria-label={t('modelBudgetResetAria')}
        disabled={!canReset} onClick={() => { void reset() }}>{t('modelBudgetReset')}</button>
      <Button variant="outline" size="sm" disabled={!canSave} onClick={() => { void save() }}>
        {saving ? t('saving') : t('modelBudgetSave')}
      </Button>
      {notice ? <span className={css.budgetSaved} role="status">{notice}</span> : null}
    </div>
  </section>
}
