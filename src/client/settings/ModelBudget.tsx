import css from './Models.module.css'
import {
  Button,
  IconChevronRightOutlineRegular as ChevronRight,
  Tag,
  Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { useEffect, useId, useRef, useState } from 'react'
import type { Translate } from '../i18n/index.ts'
import {
  formatContextK, formatContextKCeil, formatContextKFloor, formatContextKPlaceholder, formatTokenCount,
} from '../format.ts'
import {
  MIN_CUSTOM_CONTEXT_WINDOW,
  effectiveContextWindow,
  minCustomContextWindow,
  type GoModel,
} from '../../shared/contracts.ts'

const CONTEXT_PRESET_K = [64, 128, 200, 256, 512] as const

export type ParsedContextInput =
  | { kind: 'empty' }
  | { kind: 'invalid' }
  | { kind: 'unit-hint'; rawTokens: number; suggestedK: string }
  | { kind: 'valid'; tokens: number }

export function contextTokensToKInput(tokens: number | undefined): string {
  if (tokens === undefined) return ''
  return String(Number((tokens / 1_000).toFixed(3)))
}

export function parseContextKInput(raw: string): ParsedContextInput {
  const trimmed = raw.trim()
  if (trimmed === '') return { kind: 'empty' }
  const unitMatch = /^(.*?)\s*([kKmM])?$/.exec(trimmed)
  if (!unitMatch) return { kind: 'invalid' }
  const numberPart = unitMatch[1]!.trim()
  const unitSuffix = unitMatch[2]?.toLowerCase()
  const grouped = /^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(numberPart)
  const plain = /^\d+(?:\.\d+)?$/.test(numberPart)
  if (!grouped && !plain) return { kind: 'invalid' }
  const normalized = grouped ? numberPart.replaceAll(',', '') : numberPart
  const value = Number(normalized)
  if (!Number.isFinite(value) || value <= 0) return { kind: 'invalid' }
  // Without an explicit K/M suffix, values >= 8,192 are almost certainly raw token counts (e.g. 200000).
  if (unitSuffix === undefined && value >= MIN_CUSTOM_CONTEXT_WINDOW) {
    const rawTokens = Math.round(value)
    return { kind: 'unit-hint', rawTokens, suggestedK: contextTokensToKInput(rawTokens) }
  }
  const tokens = Math.round(value * (unitSuffix === 'm' ? 1_000_000 : 1_000))
  if (!Number.isSafeInteger(tokens) || tokens <= 0) return { kind: 'invalid' }
  return { kind: 'valid', tokens }
}

export function ModelBudgetSummary({ model, contextWindow, overridden, dirty, onEdit, t, locale }: {
  model: GoModel
  contextWindow?: number
  overridden: boolean
  dirty: boolean
  onEdit: () => void
  t: Translate
  locale?: string
}) {
  const effectiveContext = effectiveContextWindow(model.contextWindow, contextWindow)
  const summary = dirty ? t('modelBudgetSummaryDirty')
    : overridden ? t('modelBudgetSummarySaved')
      : t('modelBudgetSummaryDefault')
  return <section className={css.budgetSummary} aria-label={t('modelCurrentBudget')}>
    <div className={css.budgetSummaryHead}>
      <span className={css.budgetSummaryTitle}>{t('modelCurrentBudget')}</span>
      {dirty ? <Tag tone="warning" className={css.budgetSummaryTag}>{t('modelBudgetUnsaved')}</Tag>
        : overridden ? <Tag tone="neutral" className={css.budgetSummaryTag}>{t('overridden')}</Tag> : null}
    </div>
    <div className={css.budgetSummaryGrid}>
      <div className={css.budgetSummaryItem}>
        <span className={css.budgetSummaryLabel}>{t('modelBudgetContextLabel')}</span>
        <span className={css.budgetSummaryValue}
          title={effectiveContext === undefined ? undefined : `${formatTokenCount(effectiveContext, locale)} tokens`}>
          <strong>{effectiveContext === undefined ? t('capacityMissing') : formatContextK(effectiveContext, locale)}</strong>
        </span>
      </div>
      <div className={css.budgetSummaryItem}>
        <span className={css.budgetSummaryLabel}>{t('modelBudgetCatalogLimit')}</span>
        <span className={css.budgetSummaryValue}
          title={model.contextWindow === undefined ? undefined : `${formatTokenCount(model.contextWindow, locale)} tokens`}>
          <strong>{model.contextWindow === undefined ? t('capacityMissing') : formatContextK(model.contextWindow, locale)}</strong>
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

export function ModelBudget({ model, contextWindow, disabled, busy, onSetContextWindow, onDirtyChange, t, locale }: {
  model: GoModel
  contextWindow?: number
  disabled: boolean
  busy: boolean
  onSetContextWindow: (value: number | null) => Promise<boolean>
  onDirtyChange?: (dirty: boolean) => void
  t: Translate
  locale?: string
}) {
  const savedContextText = contextTokensToKInput(contextWindow)
  const [contextText, setContextText] = useState(savedContextText)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<string | undefined>()
  const [error, setError] = useState<string | undefined>()

  const mountedRef = useRef(true)
  const prevModelRef = useRef(model.id)
  const prevSavedContextRef = useRef(savedContextText)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  useEffect(() => {
    const modelChanged = prevModelRef.current !== model.id
    if (modelChanged) {
      prevModelRef.current = model.id
      prevSavedContextRef.current = savedContextText
      setContextText(savedContextText)
      setSaving(false)
      setNotice(undefined)
      setError(undefined)
      return
    }
    if (savedContextText !== prevSavedContextRef.current) {
      const wasClean = contextText === prevSavedContextRef.current
      prevSavedContextRef.current = savedContextText
      if (wasClean) setContextText(savedContextText)
    }
  }, [model.id, savedContextText, contextText])

  const parsedContext = parseContextKInput(contextText)
  const minContext = minCustomContextWindow(model.contextWindow)
  const contextNumber = parsedContext.kind === 'valid' ? parsedContext.tokens : undefined
  const draftDirty = parsedContext.kind === 'invalid' || parsedContext.kind === 'unit-hint'
    || (parsedContext.kind === 'empty' ? contextWindow !== undefined : parsedContext.tokens !== contextWindow)
  const workBusy = busy || saving

  useEffect(() => { onDirtyChange?.(draftDirty) }, [draftDirty, onDirtyChange])

  let contextError: string | undefined
  if (parsedContext.kind === 'invalid') {
    contextError = t('modelBudgetContextInvalid')
  } else if (parsedContext.kind === 'unit-hint') {
    contextError = t('modelBudgetContextUnitHint', {
      suggested: parsedContext.suggestedK,
      tokens: formatTokenCount(parsedContext.rawTokens, locale),
    })
  } else if (contextNumber !== undefined) {
    if (contextNumber < minContext) {
      contextError = t('modelBudgetContextBelowMin', {
        value: formatContextKCeil(minContext, locale),
        tokens: formatTokenCount(minContext, locale),
      })
    } else if (model.contextWindow !== undefined && contextNumber > model.contextWindow) {
      contextError = t('modelBudgetContextAboveCatalog', { value: formatContextKFloor(model.contextWindow, locale) })
    }
  }

  const hasOverride = contextWindow !== undefined
  const canSave = !disabled && !workBusy && draftDirty && contextError === undefined
  const canReset = !disabled && !workBusy && (hasOverride || draftDirty)

  const changeContext = (next: string): void => {
    setContextText(next)
    setNotice(undefined)
    setError(undefined)
  }

  const save = async (): Promise<void> => {
    if (!canSave) return
    const nextValue = parsedContext.kind === 'empty' ? null
      : parsedContext.kind === 'valid' ? parsedContext.tokens : undefined
    if (nextValue === undefined) return
    setSaving(true)
    setNotice(undefined)
    setError(undefined)
    try {
      const accepted = await onSetContextWindow(nextValue)
      if (!mountedRef.current) return
      if (accepted) {
        setContextText(nextValue === null ? '' : contextTokensToKInput(nextValue))
        setNotice(nextValue === null ? t('modelBudgetResetDone') : t('modelBudgetSaved'))
      } else {
        setError(t('modelBudgetSaveFailed'))
      }
    } catch {
      if (mountedRef.current) setError(t('modelBudgetSaveFailed'))
    } finally {
      if (mountedRef.current) setSaving(false)
    }
  }

  const reset = async (): Promise<void> => {
    if (!canReset) return
    if (!hasOverride) {
      setContextText('')
      setNotice(undefined)
      setError(undefined)
      return
    }
    setSaving(true)
    setNotice(undefined)
    setError(undefined)
    try {
      const accepted = await onSetContextWindow(null)
      if (!mountedRef.current) return
      if (accepted) {
        setContextText('')
        setNotice(t('modelBudgetResetDone'))
      } else {
        setError(t('modelBudgetSaveFailed'))
      }
    } catch {
      if (mountedRef.current) setError(t('modelBudgetSaveFailed'))
    } finally {
      if (mountedRef.current) setSaving(false)
    }
  }

  const titleId = useId()
  const contextId = useId()
  const contextPresets = CONTEXT_PRESET_K.filter(k => {
    const tokens = k * 1_000
    if (tokens < minContext) return false
    if (model.contextWindow !== undefined && tokens >= model.contextWindow) return false
    return true
  })

  return <section className={css.budgetCard} aria-labelledby={titleId}>
    <form className={css.budgetForm} noValidate onSubmit={event => { event.preventDefault(); void save() }}>
      <div className={css.budgetHead}>
        <h4 id={titleId} className={css.budgetTitle}>{t('modelBudgetTitle')}</h4>
        {draftDirty || hasOverride ? <div className={css.budgetTags}>
          {draftDirty ? <Tag tone="warning">{t('modelBudgetUnsaved')}</Tag> : null}
          {hasOverride ? <Tag tone="neutral">{t('overridden')}</Tag> : null}
        </div> : null}
      </div>
      <div className={css.budgetGrid}>
        <div className={css.budgetField}>
          <div className={css.budgetFieldTop}>
            <span className={css.budgetFieldLabelWrap}>
              <label htmlFor={contextId}>{t('modelBudgetContextLabel')}</label>
              <Tooltip label={t('modelBudgetContextHint')} side="top" maxWidth={260}>
                <button type="button" className={css.budgetHelpBtn} aria-label={t('modelBudgetContextHelpAria')}>?</button>
              </Tooltip>
            </span>
            {model.contextWindow !== undefined
              ? <span className={css.budgetFieldMeta} title={`${formatTokenCount(model.contextWindow, locale)} tokens`}>
                {t('modelBudgetContextCap', { value: formatContextKFloor(model.contextWindow, locale) })}
              </span>
              : null}
          </div>
          <div className={css.budgetInputBox} data-invalid={contextError ? 'true' : undefined}>
            <input id={contextId} className={css.budgetInputEl}
              type="text" inputMode="decimal" autoComplete="off" autoCorrect="off" autoCapitalize="none" spellCheck={false}
              value={contextText}
              placeholder={model.contextWindow === undefined ? t('capacityMissing')
                : t('modelBudgetContextPlaceholder', { value: formatContextKPlaceholder(model.contextWindow) })}
              disabled={disabled || workBusy} aria-invalid={contextError ? true : undefined}
              onChange={event => { changeContext(event.target.value) }} />
            <span className={css.budgetUnit} aria-hidden="true">K</span>
          </div>
          <div className={css.budgetPresets} role="group" aria-label={t('modelBudgetContextPresetsAria')}>
            <button type="button" className={css.budgetPresetChip}
              aria-pressed={parsedContext.kind === 'empty'}
              disabled={disabled || workBusy}
              onClick={() => { changeContext('') }}>
              {t('modelBudgetPresetDefault')}
            </button>
            {contextPresets.map(k => {
              const tokens = k * 1_000
              return <button key={k} type="button" className={css.budgetPresetChip}
                aria-pressed={parsedContext.kind === 'valid' && parsedContext.tokens === tokens}
                disabled={disabled || workBusy}
                onClick={() => { changeContext(String(k)) }}>
                {k}K
              </button>
            })}
          </div>
          {contextError ? <p className={css.fieldError} role="alert">{contextError}</p> : null}
        </div>
      </div>

      <p className={css.budgetTriggerNote}>{t('modelBudgetCompactionNote')}</p>

      {error ? <p className={css.fieldError} role="alert">{error}</p> : null}
      <div className={css.budgetActions}>
        <button type="button" className={css.budgetReset} aria-label={t('modelBudgetResetAria')}
          disabled={!canReset} onClick={() => { void reset() }}>{t('modelBudgetReset')}</button>
        {notice ? <span className={css.budgetSaved} role="status">{notice}</span> : null}
        <Button variant="outline" size="sm" type="submit" disabled={!canSave}>
          {saving ? t('saving') : t('modelBudgetSave')}
        </Button>
      </div>
    </form>
  </section>
}
