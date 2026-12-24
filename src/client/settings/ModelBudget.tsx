import shared from './Section.module.css'
import css from './Models.module.css'
import {
  Button,
  IconChevronRightOutlineRegular as ChevronRight,
  Tag,
  Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { useEffect, useId, useRef, useState } from 'react'
import type { Translate, OpencodeGoKey } from '../i18n/index.ts'
import {
  formatContextK, formatContextKCeil, formatContextKFloor, formatContextKPlaceholder, formatTokenCount,
} from '../format.ts'
import {
  COMPACTION_DEFAULT_HEADROOM_TOKENS, MIN_CUSTOM_CONTEXT_WINDOW,
  compactionTriggerTokens, effectiveContextWindow, effectiveHeadroomTokens, effectiveRetainTokens,
  effectiveRetention, effectiveThresholdRatio, isPluginManagedHeadroom, minCustomContextWindow,
  ownEntry, planModelHeadroom,
  type CompactionUnavailableReason, type GoCompactionPolicySnapshot, type GoManagedCompactionEntry, type GoModel,
} from '../../shared/contracts.ts'
import type { ModelCompactionState } from './controller.ts'
import { hasModelBudgetOverride } from './model-filter.ts'

const UNAVAILABLE_KEYS = {
  'editor-unavailable': 'modelBudgetUnavailable_editorUnavailable',
  'compaction-unavailable': 'modelBudgetUnavailable_compactionUnavailable',
  'compaction-ambiguous': 'modelBudgetUnavailable_compactionAmbiguous',
  'unreadable': 'modelBudgetUnavailable_unreadable',
} as const satisfies Record<CompactionUnavailableReason, OpencodeGoKey>

const CONTEXT_PRESET_K = [64, 128, 200, 256, 512] as const
const RATIO_PRESETS = [50, 60, 70, 80, 90] as const

export type ParsedContextInput =
  | { kind: 'empty' }
  | { kind: 'invalid' }
  | { kind: 'unit-hint'; rawTokens: number; suggestedK: string }
  | { kind: 'valid'; tokens: number }

export type ParsedRatioInput =
  | { kind: 'empty' }
  | { kind: 'invalid' }
  | { kind: 'valid'; ratio: number; percent: number }

function percentText(ratio: number): string {
  return String(Math.round(ratio * 10000) / 100)
}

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

export function parseRatioInput(raw: string): ParsedRatioInput {
  const cleaned = raw.trim().replace(/%$/, '').trim()
  if (cleaned === '') return { kind: 'empty' }
  if (!/^\d+(?:\.\d+)?$/.test(cleaned)) return { kind: 'invalid' }
  const num = Number(cleaned)
  if (!Number.isFinite(num) || num <= 0 || num > 100) return { kind: 'invalid' }
  return { kind: 'valid', ratio: num / 100, percent: num }
}

function headroomOf(snapshot: GoCompactionPolicySnapshot | undefined, model: string): number {
  if (snapshot?.available) return ownEntry(snapshot.models, model)?.headroomTokens ?? snapshot.headroomTokens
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
  const blocked = !dirty && trigger === 0 && effectiveContext !== undefined && ratio !== undefined
  let summary = t('modelBudgetSummaryDefault')
  if (dirty) summary = t('modelBudgetSummaryDirty')
  else if (compaction.loading) summary = t('modelBudgetLoading')
  else if (!availableSnapshot) summary = t('modelBudgetSummaryUnavailable')
  else if (blocked) summary = t('modelBudgetSummaryBlocked')
  else if (overridden) summary = t('modelBudgetSummarySaved')
  return <section className={css.budgetSummary} data-tone={blocked ? 'warn' : undefined} aria-label={t('modelCurrentBudget')}>
    <div className={css.budgetSummaryHead}>
      <span className={css.budgetSummaryTitle}>{t('modelCurrentBudget')}</span>
      {dirty ? <Tag tone="warning" className={css.budgetSummaryTag}>{t('modelBudgetUnsaved')}</Tag>
        : blocked ? <Tag tone="warning" className={css.budgetSummaryTag}>{t('tabIssue')}</Tag>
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
        <span className={css.budgetSummaryLabel}>{t('modelBudgetRatioLabel')}</span>
        <span className={css.budgetSummaryValue}>
          <strong>{ratio === undefined ? '—' : percentText(ratio) + '%'}</strong>
        </span>
      </div>
      <div className={css.budgetSummaryItem}>
        <span className={css.budgetSummaryLabel}>{t('modelBudgetTriggerLabel')}</span>
        <span className={css.budgetSummaryValue}
          title={trigger === undefined ? undefined : `${formatTokenCount(trigger, locale)} tokens`}>
          <strong>{trigger === undefined ? '—' : formatContextK(trigger, locale)}</strong>
        </span>
      </div>
    </div>
    <div className={css.budgetSummaryFoot}>
      <span className={blocked ? css.budgetSummaryWarn : undefined}>{summary}</span>
      <button type="button" className={css.budgetSummaryAction} onClick={onEdit}>
        {dirty ? t('modelBudgetContinue') : t('modelBudgetAdjust')}
        <ChevronRight size={14} />
      </button>
    </div>
  </section>
}

export function ModelBudget({ model, contextWindow, managed, compaction, disabled, busy, onSetContextWindow,
  onSetCompactionRatio, onRefreshCompaction, onDirtyChange, t, locale }: {
  model: GoModel
  contextWindow?: number
  managed?: GoManagedCompactionEntry
  compaction: ModelCompactionState
  disabled: boolean
  busy: boolean
  onSetContextWindow: (value: number | null | undefined, managed?: GoManagedCompactionEntry | null) => Promise<boolean>
  onSetCompactionRatio: (
    ratio: number | null | undefined,
    headroomTokens?: number | null,
    managedMaxTokens?: number,
    options?: { restoreHeadroom?: boolean; expectedHeadroomTokens?: number | null },
  ) => Promise<boolean>
  onRefreshCompaction: () => void
  onDirtyChange?: (dirty: boolean) => void
  t: Translate
  locale?: string
}) {
  const snapshot = compaction.snapshot
  const available = snapshot?.available === true
  const modelPolicy = available ? ownEntry(snapshot.models, model.id) : undefined
  const savedContextText = contextTokensToKInput(contextWindow)
  const savedRatio = modelPolicy?.thresholdRatio
  const savedRatioText = savedRatio === undefined ? '' : percentText(savedRatio)
  const managedHeadroom = isPluginManagedHeadroom(snapshot, model.id, managed)
  const ownedPinnedMax = managedHeadroom && managed?.maxTokens !== undefined
    && modelPolicy?.maxTokens === managed.maxTokens
    ? managed.maxTokens
    : undefined
  const [contextText, setContextText] = useState(savedContextText)
  const [ratioText, setRatioText] = useState(savedRatioText)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<string | undefined>()
  const [error, setError] = useState<string | undefined>()

  const mountedRef = useRef(true)
  const prevModelRef = useRef(model.id)
  const prevSavedContextRef = useRef(savedContextText)
  const prevSavedRatioRef = useRef(savedRatioText)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  useEffect(() => {
    const modelChanged = prevModelRef.current !== model.id
    if (modelChanged) {
      prevModelRef.current = model.id
      prevSavedContextRef.current = savedContextText
      prevSavedRatioRef.current = savedRatioText
      setContextText(savedContextText)
      setRatioText(savedRatioText)
      setSaving(false); setNotice(undefined); setError(undefined)
      return
    }
    if (savedContextText !== prevSavedContextRef.current) {
      const wasClean = contextText === prevSavedContextRef.current
      prevSavedContextRef.current = savedContextText
      if (wasClean) setContextText(savedContextText)
    }
    if (savedRatioText !== prevSavedRatioRef.current) {
      const wasClean = ratioText === prevSavedRatioRef.current
      prevSavedRatioRef.current = savedRatioText
      if (wasClean) setRatioText(savedRatioText)
    }
  }, [model.id, savedContextText, savedRatioText, contextText, ratioText])

  const parsedContext = parseContextKInput(contextText)
  const parsedRatio = parseRatioInput(ratioText)
  const minContext = minCustomContextWindow(model.contextWindow)
  const contextNumber = parsedContext.kind === 'valid' ? parsedContext.tokens : undefined
  const ratioValue = parsedRatio.kind === 'valid' ? parsedRatio.ratio : undefined
  const contextDirty = parsedContext.kind === 'invalid' || parsedContext.kind === 'unit-hint'
    || (parsedContext.kind === 'empty' ? contextWindow !== undefined : parsedContext.tokens !== contextWindow)
  const ratioDirty = parsedRatio.kind === 'invalid'
    || (parsedRatio.kind === 'empty' ? savedRatio !== undefined : Math.abs(parsedRatio.ratio - (savedRatio ?? -1)) > 1e-9)
  const draftDirty = contextDirty || ratioDirty
  const clearAll = draftDirty && parsedContext.kind === 'empty' && parsedRatio.kind === 'empty'
  const workBusy = busy || saving
  const compactionConfirmedAbsent = !compaction.loading && !compaction.failed
    && snapshot?.available === false && snapshot.reason === 'compaction-unavailable'
  const compactionUncertain = !available && !compactionConfirmedAbsent
  const effectiveContext = parsedContext.kind === 'invalid' || parsedContext.kind === 'unit-hint' ? undefined
    : effectiveContextWindow(model.contextWindow, contextNumber)
  const currentHeadroom = headroomOf(snapshot, model.id)
  const effectiveRatio = parsedRatio.kind === 'invalid' ? undefined
    : ratioDirty ? (parsedRatio.kind === 'empty' ? snapshot?.thresholdRatio : ratioValue)
      : available ? effectiveThresholdRatio(snapshot, model.id) : undefined
  const retention = available ? effectiveRetention(snapshot, model.id) : undefined
  const retainTokens = available && effectiveContext !== undefined
    ? effectiveRetainTokens(snapshot, model.id, effectiveContext) : undefined
  const targetTokens = effectiveContext !== undefined && effectiveRatio !== undefined
    ? Math.floor(effectiveContext * effectiveRatio) : undefined
  const headroomPlan = available && effectiveContext !== undefined && effectiveRatio !== undefined
    ? planModelHeadroom(snapshot, model.id, effectiveContext, effectiveRatio, clearAll, managed)
    : undefined
  const actualTriggerTokens = available && effectiveContext !== undefined && effectiveRatio !== undefined
    ? compactionTriggerTokens(effectiveContext, effectiveRatio, currentHeadroom) : undefined
  const plannedTriggerTokens = available && effectiveContext !== undefined && effectiveRatio !== undefined && headroomPlan !== undefined
    ? compactionTriggerTokens(effectiveContext, effectiveRatio, headroomPlan.effectiveHeadroom) : undefined
  const displayTriggerTokens = draftDirty ? plannedTriggerTokens : actualTriggerTokens
  const displayHeadroomTokens = draftDirty && headroomPlan !== undefined ? headroomPlan.effectiveHeadroom : currentHeadroom
  const savedHeadroomNeedsSync = !draftDirty && available && headroomPlan?.action !== undefined
    && actualTriggerTokens !== undefined && targetTokens !== undefined && actualTriggerTokens < targetTokens
  const savedBlocked = !draftDirty && available && actualTriggerTokens === 0 && targetTokens !== undefined && targetTokens > 0
  const savedCapped = !draftDirty && available && actualTriggerTokens !== undefined && targetTokens !== undefined
    && actualTriggerTokens > 0 && actualTriggerTokens < targetTokens
  const triggerPercent = displayTriggerTokens !== undefined && effectiveContext
    ? Math.round(displayTriggerTokens / effectiveContext * 100) : undefined
  const shouldValidateRetention = draftDirty || savedHeadroomNeedsSync

  let contextError: string | undefined
  if (parsedContext.kind === 'invalid') {
    contextError = t('modelBudgetContextInvalid')
  } else if (parsedContext.kind === 'unit-hint') {
    contextError = t('modelBudgetContextUnitHint', {
      suggested: parsedContext.suggestedK,
      tokens: formatTokenCount(parsedContext.rawTokens, locale),
    })
  } else if (contextDirty && contextNumber !== undefined && model.contextWindow !== undefined && contextNumber > model.contextWindow) {
    contextError = t('modelBudgetContextAboveCatalog', { value: formatContextKFloor(model.contextWindow, locale) })
  } else if (contextDirty && contextNumber !== undefined && contextNumber < minContext) {
    contextError = t('modelBudgetContextBelowMin', {
      value: formatContextKCeil(minContext, locale),
      tokens: formatTokenCount(minContext, locale),
    })
  } else if (compactionUncertain && contextDirty && contextNumber !== undefined
    && contextNumber <= COMPACTION_DEFAULT_HEADROOM_TOKENS) {
    contextError = t('modelBudgetContextBlockedCompactionUnknown', {
      min: formatContextKCeil(COMPACTION_DEFAULT_HEADROOM_TOKENS + 1, locale),
    })
  }

  let ratioError: string | undefined
  if (parsedRatio.kind === 'invalid') {
    ratioError = t('modelBudgetRatioInvalid')
  } else if (available && retention?.kind === 'ratio' && effectiveRatio !== undefined
    && effectiveRatio <= retention.ratio && shouldValidateRetention) {
    ratioError = t('modelBudgetRatioBelowRetain', { value: percentText(retention.ratio) })
  }

  if (contextError === undefined && ratioError === undefined && available
    && targetTokens !== undefined && retainTokens !== undefined
    && targetTokens <= retainTokens && shouldValidateRetention) {
    const message = t('modelBudgetTriggerBelowRetain', {
      trigger: formatContextK(targetTokens, locale),
      retain: formatContextK(retainTokens, locale),
    })
    if (ratioDirty || parsedRatio.kind !== 'empty') ratioError = message
    else contextError = message
  }

  const canSave = !disabled && !workBusy && (draftDirty || savedHeadroomNeedsSync) && contextError === undefined
    && ratioError === undefined && (compaction.loading === false || snapshot !== undefined)
  const hasOverrides = hasModelBudgetOverride(
    model.id,
    contextWindow === undefined ? {} : { [model.id]: contextWindow },
    snapshot,
  )
  const hasClearableOverrides = savedContextText !== '' || savedRatioText !== '' || managedHeadroom
  const canReset = !disabled && !workBusy && (hasClearableOverrides || draftDirty)
  const baseId = useId()
  const contextId = `${baseId}-context`
  const ratioId = `${baseId}-ratio`
  const titleId = `${baseId}-title`

  useEffect(() => { onDirtyChange?.(draftDirty) }, [onDirtyChange, draftDirty])

  const changeContext = (value: string) => { setContextText(value); setNotice(undefined); setError(undefined) }
  const changeRatio = (value: string) => { setRatioText(value); setNotice(undefined); setError(undefined) }

  const computeNextManaged = (
    plan: typeof headroomPlan,
  ): GoManagedCompactionEntry | null | undefined => {
    if (plan === undefined || plan.action === undefined) return undefined
    if (plan.action === null || plan.restoresManualHeadroom) return null
    const willPinMax = ownedPinnedMax === undefined && !snapshot?.explicitGlobalMaxTokens
      && modelPolicy?.maxTokens === undefined && snapshot !== undefined && snapshot.headroomTokens > 0
      ? snapshot.headroomTokens : ownedPinnedMax
    const previousHeadroomTokens = plan.previousHeadroomTokens
    return {
      headroomTokens: plan.action,
      ...(willPinMax === undefined ? {} : { maxTokens: willPinMax }),
      ...(previousHeadroomTokens === undefined ? {} : { previousHeadroomTokens }),
    }
  }

  const callCompaction = (
    ratioArg: number | null | undefined,
    headroomArg: number | null | undefined,
    managedMaxTokens: number | undefined,
    options?: { restoreHeadroom?: boolean; expectedHeadroomTokens?: number | null },
  ): Promise<boolean> => {
    if (options !== undefined) return onSetCompactionRatio(ratioArg, headroomArg, managedMaxTokens, options)
    if (managedMaxTokens !== undefined) return onSetCompactionRatio(ratioArg, headroomArg, managedMaxTokens)
    if (headroomArg !== undefined) return onSetCompactionRatio(ratioArg, headroomArg)
    return onSetCompactionRatio(ratioArg)
  }

  const save = async (): Promise<void> => {
    if (!canSave) return
    setSaving(true); setNotice(undefined); setError(undefined)
    const plan = available ? headroomPlan : undefined
    const headroomAction = plan?.action
    const needsCompactionWrite = available && (ratioDirty || headroomAction !== undefined)
    const ratioArg = ratioDirty ? (parsedRatio.kind === 'empty' ? null : ratioValue ?? null) : undefined
    const nextContext = parsedContext.kind === 'empty' ? null : contextNumber ?? null
    const nextManaged = available ? computeNextManaged(plan) : undefined
    const clearingOrRestoring = headroomAction === null || plan?.restoresManualHeadroom === true
    const clearPinnedMax = clearingOrRestoring ? ownedPinnedMax : undefined
    const expectedHeadroom = modelPolicy?.headroomOverridden ? currentHeadroom : null
    const writeOptions = headroomAction !== undefined
      ? {
        ...(plan?.restoresManualHeadroom ? { restoreHeadroom: true } : {}),
        expectedHeadroomTokens: expectedHeadroom,
      }
      : undefined
    const tighteningHeadroom = typeof headroomAction === 'number' && headroomAction < currentHeadroom

    let ok = true
    let failureKey: OpencodeGoKey = 'modelBudgetSaveFailed'

    if (tighteningHeadroom && needsCompactionWrite) {
      // Lower headroom in DSH first so intermediate states always keep W > headroom.
      ok = await callCompaction(ratioArg, headroomAction, clearPinnedMax, writeOptions)
      if (ok && (contextDirty || nextManaged !== undefined)) {
        const ctxVal = contextDirty ? nextContext : undefined
        const ctxOk = nextManaged === undefined
          ? await onSetContextWindow(ctxVal)
          : await onSetContextWindow(ctxVal, nextManaged)
        if (!ctxOk) {
          ok = false
          const rollbackRatio = ratioDirty ? (savedRatio ?? null) : undefined
          const rollbackHeadroom = modelPolicy?.headroomOverridden ? currentHeadroom : null
          const newlyPinnedMax = nextManaged?.maxTokens !== undefined && ownedPinnedMax === undefined
            ? nextManaged.maxTokens : undefined
          const rollbackOptions = {
            ...(rollbackHeadroom !== null && newlyPinnedMax !== undefined ? { restoreHeadroom: true } : {}),
            expectedHeadroomTokens: headroomAction,
          }
          const rolledBack = await callCompaction(rollbackRatio, rollbackHeadroom, newlyPinnedMax, rollbackOptions)
          failureKey = rolledBack ? 'modelBudgetSaveFailed' : 'modelBudgetPartialCompactionError'
        }
      }
    } else {
      let contextSaved = false
      if (contextDirty) {
        const inlineManaged = !needsCompactionWrite ? nextManaged : undefined
        ok = inlineManaged === undefined
          ? await onSetContextWindow(nextContext)
          : await onSetContextWindow(nextContext, inlineManaged)
        contextSaved = ok
      }
      if (ok && needsCompactionWrite) {
        ok = await callCompaction(ratioArg, headroomAction, clearPinnedMax, writeOptions)
        if (!ok && contextSaved) {
          const rolledBack = await onSetContextWindow(contextWindow ?? null)
          failureKey = rolledBack
            ? 'modelBudgetSaveFailed'
            : ratioDirty ? 'modelBudgetPartialError' : 'modelBudgetPartialHeadroomError'
        } else if (ok && nextManaged !== undefined) {
          const managedOk = await onSetContextWindow(undefined, nextManaged)
          if (!managedOk) {
            ok = false
            failureKey = 'modelBudgetPartialManagedError'
          }
        }
      }
    }

    if (!mountedRef.current) return
    if (ok) {
      if (parsedContext.kind === 'valid') setContextText(contextTokensToKInput(parsedContext.tokens))
      if (parsedRatio.kind === 'valid') setRatioText(percentText(parsedRatio.ratio))
      setNotice(t('modelBudgetSaved'))
    } else {
      setError(t(failureKey))
    }
    setSaving(false)
  }

  const reset = async (): Promise<void> => {
    if (!canReset) return
    setSaving(true); setNotice(undefined); setError(undefined)
    const clearRatio = available && savedRatioText !== ''
    const clearHeadroom = available && managedHeadroom
    const needsCompactionClear = clearRatio || clearHeadroom
    const restorePrev = clearHeadroom ? managed?.previousHeadroomTokens : undefined
    const headroomResetArg = clearHeadroom ? (restorePrev ?? null) : undefined
    let contextCleared = false
    let ok = true
    let failureKey: OpencodeGoKey = 'modelBudgetSaveFailed'
    if (savedContextText !== '') {
      // Never clear managed ownership while compaction is unavailable; keep it so reset can finish once readable.
      ok = available && !needsCompactionClear && managed !== undefined
        ? await onSetContextWindow(null, null)
        : await onSetContextWindow(null)
      contextCleared = ok
    }
    if (ok && needsCompactionClear) {
      ok = await callCompaction(
        clearRatio ? null : undefined,
        headroomResetArg,
        clearHeadroom ? ownedPinnedMax : undefined,
        clearHeadroom ? {
          ...(restorePrev !== undefined ? { restoreHeadroom: true } : {}),
          expectedHeadroomTokens: currentHeadroom,
        } : undefined,
      )
      if (!ok) {
        failureKey = contextCleared ? 'modelBudgetResetPartialError' : 'modelBudgetSaveFailed'
      } else if (managed !== undefined) {
        const managedCleared = await onSetContextWindow(undefined, null)
        if (!managedCleared) {
          ok = false
          failureKey = 'modelBudgetResetPartialError'
        }
      }
    }
    if (!mountedRef.current) return
    if (ok) {
      setContextText(''); setRatioText('')
      setNotice(t(!available && managed !== undefined ? 'modelBudgetResetContextOnly' : 'modelBudgetResetDone'))
    } else {
      setError(t(failureKey))
    }
    setSaving(false)
  }

  const contextPresets = CONTEXT_PRESET_K.filter(k => {
    const tokens = k * 1_000
    return tokens >= minContext && (model.contextWindow === undefined || tokens < model.contextWindow)
  })
  const ratioPresets = RATIO_PRESETS.filter(pct => {
    if (!available) return true
    if (retention?.kind === 'ratio' && pct / 100 <= retention.ratio) return false
    if (effectiveContext !== undefined && retainTokens !== undefined && Math.floor(effectiveContext * pct / 100) <= retainTokens) return false
    return true
  })

  const showTrigger = available && displayTriggerTokens !== undefined && effectiveContext !== undefined
    && contextError === undefined && ratioError === undefined
  const retainBarPct = showTrigger && retainTokens !== undefined
    ? Math.min(100, Math.max(0, (retainTokens / effectiveContext) * 100)) : 0
  const activeBarPct = showTrigger && retainTokens !== undefined
    ? Math.min(100 - retainBarPct, Math.max(0, ((displayTriggerTokens - retainTokens) / effectiveContext) * 100)) : 0
  const showHeadroomBar = showTrigger && displayHeadroomTokens > 0 && retainBarPct + activeBarPct < 99.95
  const warnTrigger = savedBlocked || savedCapped
  const warnText = savedBlocked && targetTokens !== undefined
    ? t('modelBudgetTriggerBlocked', {
      headroom: formatContextK(currentHeadroom, locale),
      target: formatContextK(targetTokens, locale),
    })
    : savedCapped && targetTokens !== undefined && triggerPercent !== undefined
      ? t('modelBudgetTriggerCapped', {
        value: formatContextK(displayTriggerTokens!, locale),
        percent: triggerPercent,
        target: formatContextK(targetTokens, locale),
      })
      : undefined
  const syncNote = draftDirty && headroomPlan?.action !== undefined
    ? headroomPlan.restoresManualHeadroom && headroomPlan.previousHeadroomTokens !== undefined
      ? t('modelBudgetSyncRestoreManual', { headroom: formatContextK(headroomPlan.previousHeadroomTokens, locale) })
      : headroomPlan.action === null
        ? t('modelBudgetSyncReset')
        : headroomPlan.overridesManualHeadroom && headroomPlan.previousHeadroomTokens !== undefined
          ? t('modelBudgetSyncOverrideManual', {
            from: formatContextK(headroomPlan.previousHeadroomTokens, locale),
            to: formatContextK(headroomPlan.action, locale),
          })
          : t('modelBudgetSyncAdjust', { headroom: formatContextK(headroomPlan.action, locale) })
    : undefined

  return <section className={css.budgetCard} aria-labelledby={titleId}>
    <form className={css.budgetForm} noValidate onSubmit={event => { event.preventDefault(); void save() }}>
      <div className={css.budgetHead}>
        <h4 id={titleId} className={css.budgetTitle}>{t('modelBudgetTitle')}</h4>
        {draftDirty || hasOverrides ? <div className={css.budgetTags}>
          {draftDirty ? <Tag tone="warning">{t('modelBudgetUnsaved')}</Tag> : null}
          {hasOverrides ? <Tag tone="neutral">{t('overridden')}</Tag> : null}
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

        <div className={css.budgetField}>
          <div className={css.budgetFieldTop}>
            <span className={css.budgetFieldLabelWrap}>
              <label htmlFor={ratioId}>{t('modelBudgetRatioLabel')}</label>
              {available ? <Tooltip label={retention?.kind === 'ratio'
                ? t('modelBudgetRatioHint', { retain: percentText(retention.ratio) })
                : t('modelBudgetRatioHintNoRatio')} side="top" maxWidth={260}>
                <button type="button" className={css.budgetHelpBtn} aria-label={t('modelBudgetRatioHelpAria')}>?</button>
              </Tooltip> : null}
            </span>
            {available ? <span className={css.budgetFieldMeta}>
              {t('modelBudgetRatioGlobal', { value: percentText(snapshot.thresholdRatio) })}
            </span> : null}
          </div>
          {compaction.loading ? <span className={shared.hint} role="status">{t('modelBudgetLoading')}</span>
            : compaction.failed ? <>
              <p className={shared.failedNote} role="alert">{t('modelBudgetReadFailed')}</p>
              <button type="button" className={css.budgetRetry} onClick={onRefreshCompaction}>{t('modelBudgetRetry')}</button>
            </> : snapshot === undefined || !available ? <>
              <p className={shared.hint}>{t(UNAVAILABLE_KEYS[snapshot?.reason ?? 'unreadable'])}</p>
              <button type="button" className={css.budgetRetry} onClick={onRefreshCompaction}>{t('modelBudgetRetry')}</button>
            </> : <>
              <div className={css.budgetInputBox} data-invalid={ratioError ? 'true' : undefined}>
                <input id={ratioId} className={css.budgetInputEl}
                  type="text" inputMode="decimal" autoComplete="off" autoCorrect="off" autoCapitalize="none" spellCheck={false}
                  value={ratioText}
                  placeholder={t('modelBudgetRatioPlaceholder', { value: percentText(snapshot.thresholdRatio) })}
                  disabled={disabled || workBusy} aria-invalid={ratioError ? true : undefined}
                  onChange={event => { changeRatio(event.target.value) }} />
                <span className={css.budgetUnit} aria-hidden="true">%</span>
              </div>
              <div className={css.budgetPresets} role="group" aria-label={t('modelBudgetRatioPresetsAria')}>
                <button type="button" className={css.budgetPresetChip}
                  aria-pressed={parsedRatio.kind === 'empty'}
                  disabled={disabled || workBusy}
                  onClick={() => { changeRatio('') }}>
                  {t('modelBudgetPresetDefault')}
                </button>
                {ratioPresets.map(pct => <button key={pct} type="button" className={css.budgetPresetChip}
                  aria-pressed={parsedRatio.kind === 'valid' && parsedRatio.percent === pct}
                  disabled={disabled || workBusy}
                  onClick={() => { changeRatio(String(pct)) }}>
                  {pct}%
                </button>)}
              </div>
              {ratioError ? <p className={css.fieldError} role="alert">{ratioError}</p> : null}
            </>}
        </div>
      </div>

      {showTrigger ? <div className={css.budgetTriggerBox} data-tone={warnTrigger ? 'warn' : undefined} role="status" aria-live="polite">
        <div className={css.budgetTriggerHead}>
          <span className={css.budgetTriggerLabel}>{t('modelBudgetTriggerTitle')}</span>
          <span className={css.budgetTriggerValue}>
            <strong>{formatContextK(displayTriggerTokens, locale)}</strong>
            <span className={css.budgetTriggerDetail}>
              {t('modelBudgetTriggerDetail', {
                tokens: formatTokenCount(displayTriggerTokens, locale),
                percent: triggerPercent ?? 0,
              })}
            </span>
          </span>
        </div>
        {!savedBlocked ? <div className={css.budgetBarTrack} aria-hidden="true">
          {retainBarPct > 0 ? <div className={css.budgetBarRetain} style={{ width: `${retainBarPct.toFixed(1)}%` }} /> : null}
          {activeBarPct > 0 ? <div className={css.budgetBarActive} style={{ width: `${activeBarPct.toFixed(1)}%` }} /> : null}
          {showHeadroomBar ? <div className={css.budgetBarHeadroom} /> : null}
        </div> : null}
        {warnText
          ? <p className={css.budgetTriggerWarn}>{warnText}</p>
          : <div className={css.budgetTriggerFoot}>
            {retainTokens !== undefined ? <span className={css.budgetLegendItem}>
              <span className={css.budgetLegendDot} data-part="retain" aria-hidden="true" />
              {t('modelBudgetLegendRetain', { value: formatContextK(retainTokens, locale) })}
            </span> : null}
            <span className={css.budgetLegendItem}>
              <span className={css.budgetLegendDot} data-part="active" aria-hidden="true" />
              {t('modelBudgetLegendTrigger', { value: formatContextK(displayTriggerTokens, locale) })}
            </span>
            <span className={css.budgetLegendItem}>
              <span className={css.budgetLegendDot} data-part="headroom" aria-hidden="true" />
              {t('modelBudgetLegendHeadroom', { value: formatContextK(displayHeadroomTokens, locale) })}
            </span>
            {syncNote ? <span className={css.budgetSyncPill}>· {syncNote}</span> : null}
          </div>}
        <p className={css.budgetTriggerNote}>{t('modelBudgetTriggerOutputNote')}</p>
      </div> : null}

      {compaction.error ? <p className={shared.failedNote} role="alert">{t('modelBudgetHostError', { error: compaction.error })}</p> : null}
      {error ? <p className={shared.failedNote} role="alert">{error}</p> : null}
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
