/** Settings cards, account editors, model capacities and accessible field help. */
import css from './Section.module.css'
import usageCss from './UsagePill.module.css'
import { UsageTriggerPreview } from './UsagePill.tsx'
import {
  Tooltip,
  IconQuestionOutlineRegular,
  Button,
  Switch,
  Tag,
  IconChevronDownOutlineRegular as ChevronDown,
} from '@deepseek-ai/dsh-client-ui-primitives'
import {
  type en,
  formatDateTime,
  formatTokenCount,
  formatTokenPrice,
  GO_THEME_TOKENS,
  useGoThemeTokens,
  useHostScheme,
  themeStyle,
} from './presentation.ts'
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import type {
  GoAccountsActions,
  GoAccountsState,
  GoAccountView,
  OpencodeGoModelLimit,
  OpencodeGoModelLimits,
  OpencodeGoModels,
  TextField,
  EditableField,
  OpencodeGoSectionFace,
  OpencodeGoSectionState,
} from './controller.ts'
import { modelsForSource, NUMERIC_FIELD_LIMITS, subagentPoolBlocker, subagentPoolCooling, subagentPoolProblem } from './controller.ts'
import {
  DEFAULT_BASE_URL,
  DEFAULT_FREE_BASE_URL,
  DEFAULT_RETRY_MODE,
  DEFAULT_RETRY_MAX_RETRIES,
  DEFAULT_RETRY_INITIAL_DELAY_MS,
  DEFAULT_RETRY_MAX_DELAY_MS,
  DEFAULT_MAX_REQUEST_IMAGE_BYTES,
  DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET,
  DEFAULT_REQUEST_IMAGE_MAX_BYTES,
  MAX_ACCOUNTS,
  MAX_THINKING_BUDGET_TOKENS,
  modelSettingsKey,
  FREE_PROVIDER_ID,
  type ConnectionProbeInput,
  type ConnectionProbeResult,
  type ProbeEndpointResult,
  type ModelSource,
  INPUT_MODALITIES,
  isModelEnabled,
  isNewModel,
  sortModels,
  type GoModel,
  type GoModelPrice,
  type InputModality,
  DEFAULT_GO_PLAN,
  GO_PLANS,
  accountPlanOf,
  type GoPlan,
  USAGE_DISPLAY_MODES,
  USAGE_PILL_STYLES,
  DEFAULT_USAGE_PILL_STYLE,
  DEFAULT_SHOW_MODEL_MULTIPLIER,
  type UsagePillStyle,
  OPENCODE_GO_THEMES,
  RETRY_MODES,
} from '../contracts.ts'
import {
  estimateModelQuota,
  isFreePrice,
  QUOTA_WORKLOAD_PROFILES,
  type QuotaWorkloadProfile,
} from '../quota-estimate.ts'
import { resolveModelMultiplierBadge, useScheduledTransitionClock } from './quota-badge.ts'
import type { InjectFace } from '@deepseek-ai/dsh-client-ui-slots'

export function HintMark(props: { hint: string }) {
  return <Tooltip label={props.hint} side="bottom" maxWidth={280}>
    <button type="button" className={css.info} aria-label={props.hint}>
      <span aria-hidden="true"><IconQuestionOutlineRegular /></span>
    </button>
  </Tooltip>
}

export function HintText(props: { id: string; hint: string }) {
  return <p id={props.id} className={css.visuallyHidden}>{props.hint}</p>
}

type AccountTranslate = (key: keyof typeof en, params?: Record<string, unknown>) => string

type Editor = { kind: 'add' | 'rename' | 'key' | 'remove'; ref?: string }

/** The three quota windows, in the order the panel reads them. */
const WINDOWS = ['rolling', 'weekly', 'monthly'] as const

/**
 * The rolling window's reset as a countdown: the row keeps the one number a reader
 * acts on, and the opened detail carries the absolute stamps.
 * @param resetsAt - ISO timestamp the gateway reported.
 * @param t - page translator.
 * @returns the countdown text.
 */
function resetText(resetsAt: string, t: AccountTranslate): string {
  const remaining = Date.parse(resetsAt) - Date.now()
  if (!Number.isFinite(remaining)) return t('usageResetUnknown')
  if (remaining <= 0) return t('usageResetDue')
  const minutes = Math.max(1, Math.round(remaining / 60_000))
  if (minutes < 60) return t('usageResetMinutes', { minutes })
  const hours = Math.round(minutes / 60)
  if (hours < 24) return t('usageResetHours', { hours })
  return t('usageResetDays', { days: Math.round(hours / 24) })
}

function shortResetText(resetsAt: string, t: AccountTranslate): string {
  const remaining = Date.parse(resetsAt) - Date.now()
  if (!Number.isFinite(remaining)) return t('usageResetCompactUnknown')
  if (remaining <= 0) return t('usageResetCompactDue')
  const minutes = Math.max(1, Math.round(remaining / 60_000))
  if (minutes < 60) return t('usageResetCompactMinutes', { minutes })
  const hours = Math.round(minutes / 60)
  if (hours < 24) return t('usageResetCompactHours', { hours })
  return t('usageResetCompactDays', { days: Math.round(hours / 24) })
}

function compactDateTime(value: string, locale: string | undefined, t: AccountTranslate): string {
  if (!Number.isFinite(Date.parse(value))) return t('usageResetUnknown')
  return formatDateTime(value, locale, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

/** The bar's reading, on the scale the composer pill already uses: amber from
 * 80%, red once the window is spent. */
function barLevel(window: { percent: number; status: string }): 'ok' | 'high' | 'limited' {
  if (window.status === 'rate-limited' || window.percent >= 100) return 'limited'
  return window.percent >= 80 ? 'high' : 'ok'
}

/** The card's one refresh stamp: the clock time while it is today, the date it
 * happened otherwise. */
function stampText(at: number, locale?: string): string {
  const date = new Date(at)
  const time = formatDateTime(date, locale, { hour: '2-digit', minute: '2-digit' })
  return date.toDateString() === new Date().toDateString() ? time : `${formatDateTime(date, locale, { year: 'numeric', month: 'numeric', day: 'numeric' })} ${time}`
}

/** The drag handle: six dots, the page's reorder affordance and the drag source. */
function GripIcon() {
  return <svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor" aria-hidden="true">
    <circle cx="2.5" cy="2.5" r="1.3" /><circle cx="7.5" cy="2.5" r="1.3" />
    <circle cx="2.5" cy="7" r="1.3" /><circle cx="7.5" cy="7" r="1.3" />
    <circle cx="2.5" cy="11.5" r="1.3" /><circle cx="7.5" cy="11.5" r="1.3" />
  </svg>
}

/**
 * The insertion slot the pointer names, read from the rows' own boxes: the slot
 * before the first row whose midline sits below the pointer, or the end of the
 * list. The boxes are stable for the whole gesture — the insertion mark is drawn
 * inside a row instead of as a grid item of its own, so showing it never reflows
 * the list the pointer is measured against.
 * @param container - the list element carrying the drop handlers.
 * @param clientY - pointer position, in viewport coordinates.
 * @returns the slot index between 0 and the row count.
 */
function slotAt(container: HTMLElement, clientY: number): number {
  const rows = container.querySelectorAll<HTMLElement>('[data-account-row]')
  for (let index = 0; index < rows.length; index++) {
    const box = rows[index]!.getBoundingClientRect()
    if (clientY < box.top + box.height / 2) return index
  }
  return rows.length
}

/**
 * The account card: a folded header that summarizes the set, and one row per
 * account inside. Rows keep the identity, key state, rolling quota and its reset
 * countdown; everything else opens under the row. The handle is the drag source —
 * dragging it, or the arrow keys on it, reorders the list, and the first row is
 * the preferred account. Every row is read in the same pass, so the one refresh
 * stamp belongs to the card and sits in its header.
 */
function PlanSelector({ label, hint, value, disabled, t, onSelect }: {
  label: string
  hint: string
  value: GoPlan
  disabled: boolean
  t: AccountTranslate
  onSelect: (plan: GoPlan) => void
}) {
  return <div className={css.planRow}>
    <span className={css.planMeta}>
      <span>{label}</span>
      <HintMark hint={hint} />
    </span>
    <div className={css.planSeg} role="group" aria-label={label}>
      {GO_PLANS.map(option => <button key={option} type="button" className={css.planOption}
        aria-pressed={value === option} disabled={disabled}
        onClick={() => { onSelect(option) }}>{t(`goPlan_${option}`)}</button>)}
    </div>
  </div>
}

export function AccountsCard({ state, actions, writable, t, locale, fallbackPlan = DEFAULT_GO_PLAN, addRequest = 0, defaultOpen = false, surface = 'settings' }: {
  state: GoAccountsState
  actions: GoAccountsActions
  writable: boolean
  t: AccountTranslate
  locale?: string
  fallbackPlan?: GoPlan
  /**
   * Rising counter from a page-level "Add account" action. The page owns the
   * button, the card owns the editor: asking through a counter keeps one add
   * form (and its draft state) instead of a second copy on the page.
   */
  addRequest?: number
  /** The console page shows the rows by default; the settings section keeps its fold. */
  defaultOpen?: boolean
  /** Settings keeps the hairline card; the console page draws a real card. */
  surface?: 'settings' | 'page'
}) {
  const collapsible = surface !== 'page'
  const [open, setOpen] = useState(defaultOpen || !collapsible)
  const [expandedRefs, setExpandedRefs] = useState<ReadonlySet<string>>(() => new Set())
  const [dragging, setDragging] = useState<string | null>(null)
  const [dropAt, setDropAt] = useState<number | null>(null)
  const [editor, setEditor] = useState<Editor | null>(null)
  const [name, setName] = useState('')
  const [key, setKey] = useState('')
  const [showKey, setShowKey] = useState(false)
  const [addPlan, setAddPlan] = useState<GoPlan>(DEFAULT_GO_PLAN)
  const disabled = state.busy || state.blocked || !writable
  const { setAutoAssignSubagents, setExcludeDefaultFromSubagentPool, setSubagentPoolParticipation } = actions
  const poolBlocker = subagentPoolBlocker(state, writable)
  const poolProblem = subagentPoolProblem(state, writable)
  const poolPaused = state.autoAssignSubagents && state.subagentPool?.ready === false
  const poolCooling = subagentPoolCooling(state)
  const selectablePoolRefs = useMemo(() => {
    const pool = state.subagentPool
    if (!pool) return [] as string[]
    return pool.accounts
      .filter(row => row.state === 'configured' && row.duplicateOf === undefined
        && (!state.excludeDefaultFromSubagentPool || row.ref !== state.activeRef))
      .map(row => row.ref)
  }, [state.subagentPool, state.excludeDefaultFromSubagentPool, state.activeRef])
  const selectAllEligible = async (): Promise<void> => {
    if (!setSubagentPoolParticipation) return
    const currentByRef = new Map(state.entries.map(entry => [entry.apiKeyEnv, entry]))
    for (const ref of selectablePoolRefs) {
      if (currentByRef.get(ref)?.participateInSubagentPool === true) continue
      const accepted = await setSubagentPoolParticipation(ref, true)
      if (!accepted) break
    }
  }
  const total = state.entries.length
  const ready = state.entries.filter(entry => entry.configured === true).length
  const unreadable = state.entries.filter(entry => entry.failed === true).length
  const preferred = state.entries.find(entry => entry.apiKeyEnv === state.activeRef)
  const reorderable = !disabled && total > 1
  const toggleDetails = (ref: string): void => {
    setExpandedRefs(previous => {
      const next = new Set(previous)
      if (next.has(ref)) next.delete(ref)
      else next.add(ref)
      return next
    })
  }
  /** Row the drag started on, or -1 while nothing is being dragged. */
  const draggingFrom = dragging === null ? -1 : state.entries.findIndex(entry => entry.apiKeyEnv === dragging)
  /** A slot at the dragged row's own position changes nothing: no mark, and no write. */
  const noopSlot = draggingFrom >= 0 && (dropAt === draggingFrom || dropAt === draggingFrom + 1)
  /**
   * The edge of a row that carries the insertion mark for the current slot. The
   * mark lives inside the row it belongs to, so showing it never reflows the
   * list — a mark that pushed the rows down would move the pointer's own target
   * out from under it and the browser would cancel the drop entirely.
   * @param index - row being rendered.
   * @returns the edge to mark, or undefined for an unmarked row.
   */
  const markAt = (index: number): 'before' | 'after' | undefined => {
    if (!reorderable || dropAt === null || noopSlot) return undefined
    if (dropAt === index) return 'before'
    return dropAt === total && index === total - 1 ? 'after' : undefined
  }
  // One pass reads every row, so the card carries a single refresh stamp.
  const updatedAt = state.entries.reduce((latest, entry) => Math.max(latest, entry.updatedAt ?? 0), 0)
  useEffect(() => {
    actions.loadAccounts()
    const timer = setInterval(() => { if (document.visibilityState !== 'hidden') actions.loadAccounts() }, 60_000)
    return () => { clearInterval(timer) }
  }, [actions.loadAccounts])
  const start = (next: Editor, label = '') => {
    if (next.kind === 'add') actions.resetAddition?.()
    setEditor(next); setName(label); setKey(''); setShowKey(false); setAddPlan(DEFAULT_GO_PLAN)
  }
  const cancel = () => {
    if (editor?.kind === 'add') actions.resetAddition?.()
    setEditor(null); setName(''); setKey(''); setShowKey(false); setAddPlan(DEFAULT_GO_PLAN)
  }
  // A page-level toolbar can carry the add action while the editor below stays
  // the one in the card. Comparing against the previous request keeps a re-render
  // of the page from reopening a form the reader just cancelled.
  const requestedAdd = useRef(addRequest)
  useEffect(() => {
    if (addRequest === requestedAdd.current) return
    requestedAdd.current = addRequest
    setOpen(true)
    start({ kind: 'add' })
  }, [addRequest])
  // A row editor renders inside its row; when the row leaves the list — a
  // remove whose entry went but whose key cleanup did not — the editor would
  // strand itself with no visible Cancel and no Add button. Drop it instead.
  useEffect(() => {
    if (editor?.ref != null && !state.entries.some(entry => entry.apiKeyEnv === editor.ref)) cancel()
  }, [state.entries, editor])
  // The row a drag started on can leave the list under it — a remove from the
  // usage pill, a settings write from elsewhere. Its handle goes with it, so the
  // dragend that would clear the drag never reaches this card: clear it here.
  useEffect(() => {
    if (dragging !== null && !state.entries.some(entry => entry.apiKeyEnv === dragging)) {
      setDragging(null)
      setDropAt(null)
    }
  }, [state.entries, dragging])
  const submit = async () => {
    if (!editor) return
    const accepted = editor.kind === 'add'
      ? (addPlan !== DEFAULT_GO_PLAN ? await actions.addAccount(name, key, addPlan) : await actions.addAccount(name, key))
      : editor.kind === 'rename' ? await actions.renameAccount(editor.ref!, name)
        : editor.kind === 'key' ? await actions.replaceAccountKey(editor.ref!, key)
          : await actions.removeAccount(editor.ref!)
    if (accepted) cancel()
  }
  const move = (ref: string, toIndex: number): void => { void actions.moveAccount(ref, toIndex) }
  const summary = total
    ? t('accountsSummary', { count: total, name: preferred ? (preferred.name || t('accountDefault')) : '' })
    : t('accountsSummaryEmpty')
  const editorTitle = (kind: Editor['kind']): string => t(kind === 'add' ? 'accountAdd' : kind === 'rename' ? 'accountRename'
    : kind === 'key' ? 'accountReplaceKey' : 'accountRemove')
  /** The editor renders inside the row it edits; adding one renders under the list. */
  const editorForm = (label = '') => editor ? <form className={css.accountEditor}
    onSubmit={event => { event.preventDefault(); void submit() }}
    onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); cancel() } }}>
    <div className={css.accountEditorHead}>
      <span className={css.accountEditorTitle}>{editorTitle(editor.kind)}</span>
      {label ? <span className={css.accountEditorFor}>{label}</span> : null}
    </div>
    {editor.kind === 'remove' ? <p className={css.hint}>{t('accountRemoveHint', { name })}</p> : null}
    {editor.kind === 'add' || editor.kind === 'rename' ? <label className={css.accountField}>{t('accountName')}
      <input className={css.input} value={name} maxLength={80} required disabled={state.busy} autoFocus
        onChange={event => { setName(event.target.value) }} />
    </label> : null}
    {editor.kind === 'add' || editor.kind === 'key' ? <><label className={css.accountField}>{t('keyLabel')}
      <span className={css.keyInputWrap}>
        <input className={css.input} type={showKey ? 'text' : 'password'} autoComplete="off" value={key} required disabled={state.busy}
          autoFocus={editor.kind === 'key'}
          onChange={event => { setKey(event.target.value) }} />
        <button type="button" className={css.keyToggle} disabled={state.busy}
          aria-pressed={showKey}
          aria-label={t(showKey ? 'accountKeyHide' : 'accountKeyShow')}
          title={t(showKey ? 'accountKeyHide' : 'accountKeyShow')}
          onClick={() => { setShowKey(previous => !previous) }}>
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            {showKey
              ? <><path d="M2 2l12 12" /><path d="M6.4 6.5a2.3 2.3 0 0 0 3.1 3.1" /><path d="M4.2 4.6C2.8 5.5 1.8 6.8 1.5 8c.9 2.4 3.5 4 6.5 4 1.1 0 2.2-.2 3.1-.7" /><path d="M7 4.1c.3 0 .7-.1 1-.1 3 0 5.6 1.6 6.5 4-.3.8-.9 1.6-1.6 2.2" /></>
              : <><path d="M1.5 8c.9-2.4 3.5-4 6.5-4s5.6 1.6 6.5 4c-.9 2.4-3.5 4-6.5 4s-5.6-1.6-6.5-4Z" /><circle cx="8" cy="8" r="2.1" /></>}
          </svg>
        </button>
      </span>
    </label><p className={css.hint}>{t('accountKeyHint')}</p></> : null}
    {editor.kind === 'add' ? <PlanSelector
      label={t('goPlanLabel')}
      hint={t('goPlanHint')}
      value={addPlan}
      disabled={state.busy}
      t={t}
      onSelect={setAddPlan}
    /> : null}
    <div className={css.accountEditorActions}>
      {editor.kind === 'remove'
        ? <Button className={css.accountRemoveBtn} variant="outline" size="sm" type="submit"
            disabled={disabled}>{t(state.busy ? 'saving' : 'accountRemoveConfirm')}</Button>
        : <Button variant="primary" size="sm" type="submit"
            disabled={editor.kind === 'key' ? state.busy || state.blocked : disabled}>{t(state.busy ? 'saving' : 'accountConfirm')}</Button>}
      <Button variant="outline" size="sm" type="button" disabled={state.busy} onClick={cancel}>{t('accountCancel')}</Button>
    </div>
  </form> : null
  const detail = (account: GoAccountView, label: string, index: number, isActive: boolean, panelId: string, rowPlan: GoPlan) =>
    <div id={panelId} className={css.accountDetail} data-account-detail="">
      <div className={css.accountManageStrip} data-account-manage="">
        <span className={css.accountManageMeta}>
          <span>{t(isActive ? 'accountManagePrimary' : 'accountManageBackup', { rank: index + 1 })}</span>
          <span className={css.accountManageSep} aria-hidden="true">·</span>
          <span className={css.accountManageState}>
            <span className={css.accountDot} data-off={account.configured === false ? 'true' : undefined} aria-hidden="true" />
            <span>
              {account.configured === undefined ? t(account.failed ? 'accountsStatusUnknown' : 'usageLoading') : account.configured ? t('keyConfigured') : t('keyMissing')}
            </span>
          </span>
        </span>
        <div className={css.accountActions}>
          {!isActive ? <Button variant="primary" size="sm" disabled={disabled}
            onClick={() => { void actions.selectAccount(account.apiKeyEnv) }}>{t('accountSetPrimary')}</Button> : null}
          <Button variant="outline" size="sm" disabled={disabled}
            onClick={() => { start({ kind: 'rename', ref: account.apiKeyEnv }, label) }}>{t('accountRename')}</Button>
          <Button variant="outline" size="sm" disabled={state.busy || state.blocked || account.writable === false}
            onClick={() => { start({ kind: 'key', ref: account.apiKeyEnv }, label) }}>{t('accountReplaceKey')}</Button>
          <Button className={css.accountRemoveBtn} variant="outline" size="sm" disabled={disabled}
            onClick={() => { start({ kind: 'remove', ref: account.apiKeyEnv }, label) }}>{t('accountRemove')}</Button>
        </div>
      </div>
      {actions.setAccountPlan ? <PlanSelector
        label={t('goPlanLabel')}
        hint={t('goPlanHint')}
        value={rowPlan}
        disabled={disabled}
        t={t}
        onSelect={plan => { void actions.setAccountPlan!(account.apiKeyEnv, plan) }}
      /> : null}
      {account.usage ? <div className={css.accountUsage} data-account-quotas="">
        {WINDOWS.map(window => <div key={window} className={css.accountBentoTile}>
          <div className={css.accountBentoTop}>
            <span className={css.accountBentoLabel}>{t(`usage_${window}`)}</span>
            <strong className={css.accountBentoPct}>{account.usage![window].percent}%</strong>
          </div>
          <progress data-level={barLevel(account.usage![window])} max={100}
            value={Math.min(100, account.usage![window].percent)}
            aria-label={`${label} ${t(`usage_${window}`)}`} />
          <span className={css.accountBentoReset} title={`${t('usageResets')} ${formatDateTime(account.usage![window].resetsAt, locale)}`}>
            {t('usageResets')} {compactDateTime(account.usage![window].resetsAt, locale, t)}
          </span>
        </div>)}
      </div> : <p className={css.hint}>{t(account.loading ? 'usageLoading' : 'usageUnavailable')}</p>}
    </div>
  const cardClass = surface === 'page' ? css.cardPage + ' ' + css.accountsCard : open ? css.card : css.card + ' ' + css.cardFolded
  const foldTone = total === 0 ? 'neutral' : unreadable > 0 || ready < total ? 'warning' : 'success'
  const headerContent = <>
    <span className={css.cardTriggerRow}>
      <span className={css.cardTitle}>{t('accountsTitle')}</span>
      <span className={css.foldBadge} data-tone={foldTone}>
        {total > 0 ? <span className={css.foldDot} aria-hidden="true" /> : null}
        {total > 0 ? <span className={css.foldText}>
          {t(unreadable > 0 ? 'accountsAvailabilityFailed' : 'accountsAvailability', { ready, total, failed: unreadable })}
        </span> : null}
        {collapsible ? <ChevronDown className={open ? css.chevronOpen : css.chevron} /> : null}
      </span>
    </span>
    <span className={css.cardSub}>{summary}</span>
  </>
  return <section className={cardClass}>
    <div className={css.cardHead + ' ' + css.accountsHead}>
      {collapsible ? <button type="button" className={css.cardTrigger} aria-expanded={open} aria-controls="opencode-go-accounts"
        onClick={() => { setOpen(!open) }}>
        {headerContent}
      </button> : <div className={css.cardTriggerStatic}>
        {headerContent}
      </div>}
      <span className={css.trailing}>
        {updatedAt > 0 ? <span className={css.cardStamp} title={formatDateTime(updatedAt, locale)}>
          {t('usageLastUpdated')} {stampText(updatedAt, locale)}
        </span> : null}
        <Button variant="outline" size="sm" disabled={state.refreshing}
          onClick={actions.loadAccounts}>{t(state.refreshing ? 'usageRefreshing' : 'accountsRefresh')}</Button>
      </span>
    </div>
    {open ? <div id="opencode-go-accounts" className={css.cardBody}>
      {state.blocked ? <p className={css.hint}>{t('accountsBlocked')}</p> : null}
      {state.failure ? <p className={css.failedNote} role="alert">{t(state.failure === 'cleanup' ? 'accountsCleanupFailed'
        : state.failure === 'remove' ? 'accountsRemoveKeyFailed'
        : state.failure === 'read' ? 'accountsReadFailed' : 'accountsWriteFailed')}</p> : null}
      {!total ? <p className={css.hint}>{t('accountsEmpty')}</p> : null}
      {/* The list is the drop surface, not an individual row: the slots between
          rows, the insertion mark and the pointer's own row all belong to it, so
          a release never lands on an element with no handler — which the browser
          answers by dispatching no drop at all. */}
      <div className={css.accountsScope}>
        <div className={css.accounts}
          onDragEnter={event => {
            // Accept the entry, not only the hover: a drag whose last event is an
            // uncancelled dragenter — the pointer stopped moving while a child
            // mounted under it — is one the browser answers with no drop at all.
            if (reorderable && dragging !== null) event.preventDefault()
          }}
          onDragOver={event => {
            if (!reorderable || dragging === null) return
            event.preventDefault()
            if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
            setDropAt(slotAt(event.currentTarget, event.clientY))
          }}
          onDrop={event => {
            const source = dragging
            setDragging(null)
            setDropAt(null)
            if (source === null) return
            event.preventDefault()
            const from = state.entries.findIndex(entry => entry.apiKeyEnv === source)
            if (from < 0) return
            // Where the release landed decides, not the last hover: a drop can
            // arrive at a point the drag never reported, and the browser does not
            // promise a hover for every pixel the pointer crossed.
            const slot = Number.isFinite(event.clientY) ? slotAt(event.currentTarget, event.clientY) : dropAt
            if (slot === null) return
            const to = slot > from ? slot - 1 : slot
            // A drop that lands where the row already sits changes nothing; it is
            // not a refused write, so it neither writes nor reports a failure.
            if (to !== from) move(source, to)
          }}
          onDragEnd={() => { setDragging(null); setDropAt(null) }}>
          {state.entries.map((account, index) => {
          const label = account.name || t('accountDefault')
          const rolling = account.usage?.rolling
          const expanded = expandedRefs.has(account.apiKeyEnv)
          const panelId = `opencode-go-account-${index}`
          const isActive = state.activeRef ? account.apiKeyEnv === state.activeRef : index === 0
          const rowPlan = accountPlanOf(account, isActive || total === 1 ? fallbackPlan : DEFAULT_GO_PLAN)
          const duplicateOf = state.subagentPool?.accounts.find(row => row.ref === account.apiKeyEnv)?.duplicateOf
          const original = state.entries.find(row => row.apiKeyEnv === duplicateOf)
          const duplicateMessage = duplicateOf === undefined ? undefined
            : t('subagentPoolDuplicate', { name: original?.name || t('accountDefault') })
          return <Fragment key={account.id}>
            <div className={css.accountRow} data-account-row={account.apiKeyEnv}
              data-active={isActive ? 'true' : undefined}
              data-open={expanded ? 'true' : undefined}
              data-dragging={dragging === account.apiKeyEnv ? 'true' : undefined}
              data-drop={markAt(index)}
              onDragStart={event => {
                // Only the handle is a drag source; a stray text drag stays a text drag.
                if (!reorderable || (event.target as HTMLElement | null)?.closest?.('[data-account-handle]') == null) {
                  event.preventDefault()
                  return
                }
                if (event.dataTransfer) {
                  event.dataTransfer.effectAllowed = 'move'
                  event.dataTransfer.setData('text/plain', account.apiKeyEnv)
                  // The row, not the small handle, is what the reader sees following the pointer.
                  if (typeof event.dataTransfer.setDragImage === 'function') {
                    event.dataTransfer.setDragImage(event.currentTarget, 16, 16)
                  }
                }
                setDragging(account.apiKeyEnv)
              }}>
              <div className={css.accountRowInner}>
                <div className={css.accountMain} data-account-main=""
                  onClick={event => {
                    const target = event.target as HTMLElement | null
                    if (target?.closest('button, input, a, select, textarea, [data-account-handle]')) return
                    toggleDetails(account.apiKeyEnv)
                  }}>
                  <button type="button" className={css.accountHandle} data-account-handle="" draggable={reorderable}
                    disabled={!reorderable} title={t('accountDragHandle', { name: label })}
                    aria-label={t('accountDragHandle', { name: label })}
                    onKeyDown={event => {
                      if (event.key === 'ArrowUp' && index > 0) { event.preventDefault(); move(account.apiKeyEnv, index - 1) }
                      if (event.key === 'ArrowDown' && index < total - 1) { event.preventDefault(); move(account.apiKeyEnv, index + 1) }
                    }}>
                    <GripIcon />
                  </button>
                  <span className={css.accountRank} data-primary={isActive ? 'true' : undefined}>
                    {t('accountRankBackup', { rank: index + 1 })}
                  </span>
                  <span className={css.accountNameCell}>
                    <strong className={css.accountName} title={label}>{label}</strong>
                    {isActive ? <span className={css.accountDefaultTag}>{t('accountDefaultTag')}</span> : null}
                  </span>
                  <span className={css.accountPlanBadge}>{t(`goPlan_${rowPlan}`)}</span>
                  <span className={css.accountUsageCell}>
                    {!expanded ? (rolling ? <span className={css.accountCompactStat} title={resetText(rolling.resetsAt, t)}>
                      {t('usageRollingCompact')} <strong>{rolling.percent}%</strong> · {shortResetText(rolling.resetsAt, t)}
                    </span> : account.configured === false ? <span className={css.accountMissing}>
                      <span className={css.accountDot} data-off="true" aria-hidden="true" />
                      <span>{t('keyMissing')}</span>
                    </span> : account.configured === undefined && account.failed ? <span className={css.accountIdle}>
                      {t('accountsStatusUnknown')}
                    </span> : <span className={css.accountIdle}>
                      {t(account.loading ? 'usageLoading' : 'usageUnavailable')}
                    </span>) : null}
                  </span>
                  <button type="button" className={css.accountToggle} data-account-toggle="" aria-expanded={expanded} aria-controls={panelId}
                    aria-label={t(expanded ? 'accountsDetailsHide' : 'accountsDetails', { name: label })}
                    onClick={() => { toggleDetails(account.apiKeyEnv) }}>
                    <ChevronDown className={expanded ? css.chevronOpen : css.chevron} />
                  </button>
                </div>
                {account.failed ? <div className={css.accountProblems} role="alert">
                  <p className={css.failedNote}>{account.problem ?? t(account.stale ? 'usageStaleHint' : 'usageRefreshFailed')}</p>
                  <button type="button" className={css.accountRetry} disabled={state.refreshing}
                    onClick={actions.loadAccounts}>{t('usageRetry')}</button>
                </div> : null}
                {duplicateMessage === undefined ? null : <p id={`${panelId}-duplicate`} role="status"
                  className={css.accountPoolNotice} data-account-pool-notice="">
                  {duplicateMessage}
                </p>}
                {expanded ? detail(account, label, index, isActive, panelId, rowPlan) : null}
                {editor?.ref === account.apiKeyEnv ? editorForm(label) : null}
                {!expanded && rolling ? <span className={css.accountBar} role="progressbar" data-level={barLevel(rolling)}
                  aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, rolling.percent)}
                  aria-label={`${label} ${t('usage_rolling')}`}>
                  <span className={css.accountBarFill} style={{ width: `${Math.min(100, rolling.percent)}%` }} />
                </span> : null}
              </div>
            </div>
          </Fragment>
        })}
      </div>
      {editor ? (editor.kind === 'add' ? editorForm() : null) : (
        <div className={css.accountListFoot} data-account-foot-actions="">
          <Button className={css.addAccount} variant="outline" size="sm" disabled={disabled || total >= MAX_ACCOUNTS}
            onClick={() => { start({ kind: 'add' }) }}>{t('accountAdd')}</Button>
          {reorderable ? <span className={css.accountReorderHint}>{t('accountReorderHint')}</span> : null}
        </div>
      )}
      <div className={css.accountsFoot} data-accounts-foot="">
        <div className={css.accountPolicies}>
          <section className={css.accountPolicyCard} data-account-policy="failover"
            aria-label={t('accountPoliciesFailover')}>
            <div className={css.accountPolicyHead}>
              <div className={css.accountPolicyHeading}>
                <h3 className={css.accountPolicyTitle}>{t('accountPoliciesFailover')}</h3>
                <HintMark hint={t('accountAutoSwitchHint')} />
              </div>
              <Switch checked={state.autoSwitch} disabled={disabled} label={t('accountAutoSwitch')} title={t('accountAutoSwitchHint')}
                onChange={next => { void actions.setAutoSwitch(next) }} />
            </div>
            <p className={css.accountPolicyDesc}>{t('accountPoliciesFailoverDesc')}</p>
            <p className={css.policyStatus} data-tone={state.autoSwitch ? 'active' : 'idle'}>
              <span className={css.policyStatusDot} aria-hidden="true" />
              <span>{t(state.autoSwitch ? 'failoverActiveHint' : 'failoverInactiveHint')}</span>
            </p>
          </section>

          {setAutoAssignSubagents ? (() => {
            const subagentStatus = (() => {
              if (poolBlocker !== undefined) {
                return {
                  tone: poolBlocker === 'subagentPoolNeedsAccounts' || poolPaused ? 'warning' as const : 'idle' as const,
                  paused: poolPaused,
                  text: t(poolBlocker),
                  role: 'status' as const,
                }
              }
              if (!state.autoAssignSubagents) {
                return {
                  tone: 'idle' as const,
                  paused: false,
                  text: t('subagentInactiveHint', { count: state.subagentPool?.configuredCount ?? 0 }),
                  role: undefined,
                }
              }
              if (poolProblem !== undefined) {
                return {
                  tone: 'warning' as const,
                  paused: poolPaused,
                  text: t(poolProblem),
                  role: 'status' as const,
                }
              }
              if (poolCooling) {
                return {
                  tone: 'warning' as const,
                  paused: false,
                  text: t('subagentPoolCooling'),
                  role: 'status' as const,
                }
              }
              return {
                tone: 'active' as const,
                paused: false,
                text: t('subagentActiveHint', { count: state.subagentPool?.eligibleRefs.length ?? 0 }),
                role: undefined,
              }
            })()
            return <section className={css.accountPolicyCard} data-account-policy="subagent"
              data-active={state.autoAssignSubagents ? 'true' : undefined}
              aria-label={t('accountPoliciesSubagent')}>
              <div className={css.accountPolicyHead}>
                <div className={css.accountPolicyHeading}>
                  <h3 className={css.accountPolicyTitle}>{t('accountPoliciesSubagent')}</h3>
                  <HintMark hint={t('subagentAutoAssignHint')} />
                </div>
                <Switch checked={state.autoAssignSubagents} label={t('subagentAutoAssign')}
                  disabled={disabled || (!state.autoAssignSubagents && poolBlocker !== undefined)}
                  title={t((!state.autoAssignSubagents ? poolBlocker : undefined) ?? 'subagentAutoAssignHint')}
                  onChange={next => { void setAutoAssignSubagents(next) }} />
              </div>
              <p className={css.accountPolicyDesc}>{t('accountPoliciesSubagentDesc')}</p>
              <p className={css.policyStatus} data-tone={subagentStatus.tone} role={subagentStatus.role}>
                <span className={css.policyStatusDot} aria-hidden="true" />
                <span>
                  {subagentStatus.paused ? <strong>{t('subagentPoolPaused')} · </strong> : null}
                  {subagentStatus.text}
                </span>
              </p>

              {state.autoAssignSubagents ? <div className={css.accountPoolEmbedded}
                role="region" aria-label={t('subagentPoolPanelTitle')} data-account-pool-panel="">
                <div className={css.accountPoolHeader}>
                  <span className={css.accountPoolLabel}>{t('subagentPoolQuickLabel')}</span>
                  {state.subagentPool && state.subagentPool.eligibleRefs.length === 0 && selectablePoolRefs.length > 0 && setSubagentPoolParticipation
                    ? <button type="button" className={css.accountPoolSelectAll} disabled={disabled}
                        onClick={() => { void selectAllEligible() }}>
                        {t('subagentPoolSelectAll')}
                      </button>
                    : state.subagentPool ? <span className={css.accountPoolCount} data-account-pool-count="">
                        {t('subagentPoolCount', { count: state.subagentPool.eligibleRefs.length })}
                      </span> : null}
                </div>
                {setSubagentPoolParticipation ? <div className={css.accountPoolChips} role="group" aria-label={t('subagentPoolQuickLabel')}>
                  {state.entries.map((account, index) => {
                    const label = account.name || t('accountDefault')
                    const isActive = state.activeRef ? account.apiKeyEnv === state.activeRef : index === 0
                    const poolRow = state.subagentPool?.accounts.find(row => row.ref === account.apiKeyEnv)
                    const duplicateOf = poolRow?.duplicateOf
                    const original = state.entries.find(row => row.apiKeyEnv === duplicateOf)
                    const isUnconfigured = poolRow ? poolRow.state !== 'configured' : account.configured === false
                    const isDefaultExcluded = isActive && state.excludeDefaultFromSubagentPool
                    const chipDisabled = disabled || isUnconfigured || (duplicateOf !== undefined && !account.participateInSubagentPool)
                    const active = account.participateInSubagentPool === true && !isDefaultExcluded && !isUnconfigured && duplicateOf === undefined
                    const suffix = duplicateOf !== undefined ? t('subagentPoolChipDuplicate')
                      : isUnconfigured ? t('subagentPoolChipMissing')
                        : isDefaultExcluded ? t('subagentPoolChipDefaultExcluded')
                          : undefined
                    const chipTitle = duplicateOf !== undefined
                      ? t('subagentPoolDuplicate', { name: original?.name || t('accountDefault') })
                      : isDefaultExcluded ? t('subagentPoolDefaultExcluded')
                        : t('subagentPoolInclude')
                    return <button key={account.id} type="button" className={css.accountPoolChip}
                      data-account-pool-chip={account.apiKeyEnv}
                      data-active={active ? 'true' : undefined}
                      data-excluded={isDefaultExcluded ? 'true' : undefined}
                      aria-pressed={account.participateInSubagentPool === true}
                      aria-describedby={duplicateOf !== undefined ? `opencode-go-account-${index}-duplicate` : undefined}
                      disabled={chipDisabled}
                      title={chipTitle}
                      onClick={() => { void setSubagentPoolParticipation(account.apiKeyEnv, account.participateInSubagentPool !== true) }}>
                      <span className={css.accountPoolChipMark} aria-hidden="true">{active ? '✓' : '+'}</span>
                      <span className={css.accountPoolChipRank}>#{index + 1}</span>
                      <span className={css.accountPoolChipName}>{label}</span>
                      {suffix ? <span className={css.accountPoolChipNote}>· {suffix}</span> : null}
                    </button>
                  })}
                </div> : null}
                {setExcludeDefaultFromSubagentPool ? <div className={css.accountPoolFooter}>
                  <label className={css.accountCheckbox}>
                    <input type="checkbox" checked={state.excludeDefaultFromSubagentPool} disabled={disabled}
                      onChange={event => { void setExcludeDefaultFromSubagentPool(event.currentTarget.checked) }} />
                    {t('subagentPoolExcludeDefault')}
                  </label>
                </div> : null}
              </div> : null}
            </section>
          })() : null}
        </div>
      </div>
      </div>
    </div> : null}
  </section>
}

type ModelTranslate = (key: keyof typeof en, params?: Record<string, unknown>) => string

/** Chip copy for each token the gateway can declare. */
const MODALITY_COPY = {
  text: 'modalityText', image: 'modalityImage', audio: 'modalityAudio',
  video: 'modalityVideo', pdf: 'modalityPdf',
} as const satisfies Record<InputModality, keyof typeof en>

export function hasCapacityOverride(limit: OpencodeGoModelLimit | null | undefined): boolean {
  return limit?.contextWindow != null || limit?.maxTokens != null || (limit?.thinkingBudgets?.length ?? 0) > 0
}

type ModelSortMode = 'default' | 'multiplier' | 'context' | 'release'
type ModelFilterMode = 'all' | 'enabled' | 'disabled' | 'new' | 'custom' | 'deprecated'

interface BatchUndoState {
  keys: readonly string[]
  restoreTo: boolean
  action: 'enable' | 'disable'
  count: number
}

interface ModelViewState {
  query: string
  filter: ModelFilterMode
  sortMode: ModelSortMode
  batchUndo: BatchUndoState | null
  setQuery: (next: string) => void
  setFilter: (next: ModelFilterMode) => void
  setSortMode: (next: ModelSortMode) => void
  setBatchUndo: (next: BatchUndoState | null) => void
}

function filterAndSortModels(input: {
  all: readonly GoModel[]
  query: string
  filter: ModelFilterMode
  sortMode: ModelSortMode
  now: number
  draft: OpencodeGoModelLimits
  modelVisibility: Readonly<Record<string, boolean>>
  plan: GoPlan
}): GoModel[] {
  const { all, query, filter, sortMode, now, draft, modelVisibility, plan } = input
  const normalized = query.trim().toLocaleLowerCase()
  const filtered = all.filter(model => `${model.name ?? ''} ${model.id}`.toLocaleLowerCase().includes(normalized)
    && (filter === 'all'
      || filter === 'enabled' && isModelEnabled(model, modelVisibility)
      || filter === 'disabled' && !isModelEnabled(model, modelVisibility)
      || filter === 'new' && isNewModel(model, now)
      || filter === 'custom' && hasCapacityOverride(draft[modelSettingsKey(model)])
      || filter === 'deprecated' && model.deprecated))
  if (sortMode === 'default') return filtered
  if (sortMode === 'context') {
    return [...filtered].sort((a, b) => {
      const ca = draft[modelSettingsKey(a)]?.contextWindow ?? a.contextWindow ?? 0
      const cb = draft[modelSettingsKey(b)]?.contextWindow ?? b.contextWindow ?? 0
      return cb - ca
    })
  }
  if (sortMode === 'release') {
    return [...filtered].sort((a, b) => (b.releaseDate ?? '').localeCompare(a.releaseDate ?? ''))
  }
  const rateOf = (entry: GoModel): number => {
    const est = estimateModelQuota({ model: entry, plan, nowMs: now })
    if (!est) return Number.POSITIVE_INFINITY
    return est.kind === 'free' ? 0 : est.quotaMultiplier
  }
  return [...filtered].sort((a, b) => rateOf(a) - rateOf(b))
}

/**
 * Lightweight accessible button-group disclosure popover for compact toolbar menus.
 * Models a button-revealing-a-button-group (not a full ARIA menu widget), with
 * Escape dismiss + focus restoration and outside-click dismissal.
 */
function useDisclosurePopover(open: boolean, onClose: () => void) {
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: MouseEvent): void => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) onClose()
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      onClose()
      triggerRef.current?.focus()
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open, onClose])
  return { wrapRef, triggerRef }
}

/** Every control here applies immediately; the editor only stages what the
 *  reader is still typing (Capacity commits a settled value). */
export function ModelEditor({ source = 'go', models, draft, modelVisibility, t, locale, disabled, visibilitySaving, onEdit, onModelEnabled, plan = DEFAULT_GO_PLAN, view }: {
  source?: ModelSource
  models: OpencodeGoModels
  draft: OpencodeGoModelLimits
  modelVisibility: Readonly<Record<string, boolean>>
  t: ModelTranslate
  locale?: string
  disabled: boolean
  visibilitySaving: boolean
  onEdit: (next: OpencodeGoModelLimits) => void
  onModelEnabled: (id: string | readonly string[], enabled: boolean) => void
  plan?: GoPlan
  view?: ModelViewState
}) {
  const [localQuery, setLocalQuery] = useState('')
  const [localFilter, setLocalFilter] = useState<ModelFilterMode>('all')
  const [localSortMode, setLocalSortMode] = useState<ModelSortMode>('default')
  const [localBatchUndo, setLocalBatchUndo] = useState<BatchUndoState | null>(null)
  const [filterMenuOpen, setFilterMenuOpen] = useState(false)
  const [selected, setSelected] = useState<string>()
  const query = view ? view.query : localQuery
  const setQuery = view ? view.setQuery : setLocalQuery
  const filter = view ? view.filter : localFilter
  const setFilter = view ? view.setFilter : setLocalFilter
  const sortMode = view ? view.sortMode : localSortMode
  const setSortMode = view ? view.setSortMode : setLocalSortMode
  const batchUndo = view ? view.batchUndo : localBatchUndo
  const setBatchUndo = view ? view.setBatchUndo : setLocalBatchUndo
  const filterPopover = useDisclosurePopover(filterMenuOpen, () => { setFilterMenuOpen(false) })
  // Saved overrides never establish membership: only a successful gateway listing does.
  const modelEntries = models.status === 'ready' ? models.entries : undefined
  const schedules = useMemo(
    () => (modelEntries ?? []).map(entry => entry.pricingMultipliers),
    [modelEntries],
  )
  const now = useScheduledTransitionClock(schedules, true)
  const all = useMemo(() => sortModels(modelEntries ?? [], now), [modelEntries, now])
  const normalized = query.trim().toLocaleLowerCase()
  const customized = useMemo(() => all.filter(entry => hasCapacityOverride(draft[modelSettingsKey(entry)])).length, [all, draft])
  const enabledCount = useMemo(() => all.filter(entry => isModelEnabled(entry, modelVisibility)).length, [all, modelVisibility])
  const quickFilters = useMemo(() => [
    ['all', 'filterAll', all.length],
    ['enabled', 'filterEnabled', enabledCount],
    ['disabled', 'filterDisabled', all.length - enabledCount],
  ] as const, [all.length, enabledCount])
  const extraFilters = useMemo(() => [
    ['new', 'filterNew', all.filter(entry => isNewModel(entry, now)).length],
    ['custom', 'filterCustom', customized],
    ['deprecated', 'filterDeprecated', all.filter(entry => entry.deprecated).length],
  ] as const, [all, now, customized])
  const entries = useMemo(() => filterAndSortModels({
    all, query, filter, sortMode, now, draft, modelVisibility, plan,
  }), [all, query, filter, sortMode, now, draft, modelVisibility, plan])
  const model = entries.find(entry => entry.id === selected) ?? entries[0]
  const listRef = useRef<HTMLDivElement | null>(null)
  const detailsRef = useRef<HTMLElement | null>(null)
  const selectedModelId = model?.id
  useEffect(() => {
    if (listRef.current && listRef.current.scrollTop > 0) {
      listRef.current.scrollTop = 0
    }
  }, [filter, sortMode, normalized])
  useEffect(() => {
    if (detailsRef.current && detailsRef.current.scrollTop > 0) {
      detailsRef.current.scrollTop = 0
    }
  }, [selectedModelId])
  const selectedBaseEstimate = useMemo(
    () => model ? estimateModelQuota({ model, plan, nowMs: now }) : undefined,
    [model, plan, now],
  )
  const visibilityDisabled = disabled || visibilitySaving
  const write = (id: string, field: keyof OpencodeGoModelLimit, value: number | number[] | undefined): void => {
    const current = draft[id] === null ? { contextWindow: null, maxTokens: null, thinkingBudgets: null } : draft[id] ?? {}
    onEdit({ ...draft, [id]: { ...current, [field]: value ?? null } })
  }
  const badges = (entry: GoModel) => <>
    {entry.configurationMissing ? <Tag tone="warning">{t('configurationMissing')}</Tag> : null}
    {isNewModel(entry, now) ? <span className={css.newBadge} title={t('newHint')}>{t('newBadge')}</span> : null}
    {entry.deprecated ? <Tag tone="warning">{t('deprecatedBadge')}</Tag> : null}
  </>
  const isExtraFilter = filter === 'new' || filter === 'custom' || filter === 'deprecated'
  const extraFilterLabel = filter === 'new' ? t('filterNew')
    : filter === 'custom' ? t('filterCustom')
      : filter === 'deprecated' ? t('filterDeprecated') : undefined
  const activeSortShort = sortMode === 'default' ? undefined : t(`modelSortShort_${sortMode}`)
  const filterSortActive = isExtraFilter || sortMode !== 'default'
  const filterSortText = filterSortActive
    ? [extraFilterLabel, activeSortShort].filter(Boolean).join(' · ')
    : t('modelsFilterSortBtn')
  const sortOptions: readonly [ModelSortMode, keyof typeof en][] = source === 'go'
    ? [['default', 'modelSortDefault'], ['multiplier', 'modelSortMultiplier'], ['context', 'modelSortContext'], ['release', 'modelSortRelease']]
    : [['default', 'modelSortDefault'], ['context', 'modelSortContext'], ['release', 'modelSortRelease']]
  return (
    <div className={css.limitsEditor}>
      <div className={css.modelSearchRow}>
        <label className={css.visuallyHidden} htmlFor="opencode-go-model-filter">{t('limitsFilterLabel')}</label>
        <input id="opencode-go-model-filter" className={css.input} type="search" autoComplete="off"
          placeholder={t('limitsFilterPlaceholder')} value={query} onChange={event => { setQuery(event.target.value) }} />
        <div className={css.modelQuickFilters} role="group" aria-label={t('filterLabel')}>
          {quickFilters.map(([key, label, count]) => <button key={key} type="button" className={css.modelQuickFilter}
            aria-pressed={filter === key} onClick={() => { setFilter(key) }}>{t(label)} <span>{count}</span></button>)}
        </div>
        <div ref={filterPopover.wrapRef} className={css.popoverWrap}>
          <button ref={filterPopover.triggerRef} type="button" className={css.modelPopoverTrigger}
            data-active={filterSortActive ? 'true' : undefined}
            aria-expanded={filterMenuOpen} aria-controls="opencode-go-model-filter-menu"
            aria-label={t('modelsFilterSortLabel')}
            onClick={() => { setFilterMenuOpen(open => !open) }}>
            <span>{filterSortText}</span>
            <ChevronDown className={filterMenuOpen ? css.popoverChevronOpen : css.popoverChevron} />
          </button>
          {filterMenuOpen ? <div id="opencode-go-model-filter-menu" className={css.modelPopover} role="group" aria-label={t('modelsFilterSortLabel')}>
            <div className={css.popoverSectionTitle}>{t('modelsMoreFiltersHeading')}</div>
            {extraFilters.map(([key, label, count]) => <button key={key} type="button" className={css.popoverItem}
              aria-pressed={filter === key}
              onClick={() => { setFilter(filter === key ? 'all' : key); setFilterMenuOpen(false) }}>
              <span>{t(label)}</span>
              <span className={css.popoverCount}>{count}</span>
            </button>)}
            <hr className={css.popoverDivider} />
            <div className={css.popoverSectionTitle}>{t('modelSortLabel')}</div>
            {sortOptions.map(([mode, labelKey]) => <button key={mode} type="button" className={css.popoverItem}
              aria-pressed={sortMode === mode}
              onClick={() => { setSortMode(mode); setFilterMenuOpen(false) }}>
              <span>{t(labelKey)}</span>
              {sortMode === mode ? <span className={css.popoverCheck} aria-hidden="true">✓</span> : null}
            </button>)}
            {filterSortActive ? <>
              <hr className={css.popoverDivider} />
              <button type="button" className={css.popoverResetBtn}
                onClick={() => { setFilter('all'); setSortMode('default'); setFilterMenuOpen(false) }}>
                {t('modelsResetFilterSort')}
              </button>
            </> : null}
          </div> : null}
        </div>
      </div>
      {batchUndo ? <div className={css.batchUndo} role="status">
        <span>{t(batchUndo.action === 'enable' ? 'modelsBatchEnabled' : 'modelsBatchDisabled', { count: batchUndo.count })}</span>
        <div className={css.batchUndoActions}>
          <button type="button" className={css.batchUndoBtn} disabled={visibilityDisabled}
            onClick={() => { onModelEnabled(batchUndo.keys, batchUndo.restoreTo); setBatchUndo(null) }}>
            {t('modelsBatchUndo')}
          </button>
          <button type="button" className={css.batchDismissBtn} aria-label={t('modelsBatchDismiss')}
            onClick={() => { setBatchUndo(null) }}>×</button>
        </div>
      </div> : null}
      {model ? (
        <div className={css.modelLayout}>
          {/* A group, not a <nav>: the model picker is not navigation, and any
              `nav button` styled by the host or a theme plugin would restyle
              every row control (issue #76). */}
          <div ref={listRef} className={css.modelList} role="group" aria-label={t('modelsLabel')}>
            {entries.map(entry => {
              const multiplierBadge = source === 'go'
                ? resolveModelMultiplierBadge({ model: entry, plan, t, locale, nowMs: now })
                : undefined
              const overridden = hasCapacityOverride(draft[modelSettingsKey(entry)])
              const hasBadges = Boolean(entry.configurationMissing || isNewModel(entry, now) || entry.deprecated)
              const hasRowMeta = Boolean(multiplierBadge || hasBadges || overridden)
              return <div key={entry.id}
                className={entry.id === model.id ? `${css.modelRow} ${css.modelRowSelected}` : css.modelRow}>
                <button type="button" className={css.modelChoice}
                  aria-pressed={entry.id === model.id} onClick={() => { setSelected(entry.id) }}>
                  {/* Two clean lines inside the button keep the name single-line
                      without competing against multiplier or badge chips. */}
                  <span className={css.modelName}>{entry.name ?? entry.id}</span>
                  {hasRowMeta ? <>{' '}<span className={css.modelRowMeta}>
                    {multiplierBadge ? <Tooltip label={multiplierBadge.title} side="left" maxWidth={280}>
                      <span className={css.modelMultiplier} data-tone={multiplierBadge.tone}>{multiplierBadge.text}</span>
                    </Tooltip> : null}
                    {hasBadges ? badges(entry) : null}
                    {overridden
                      ? <span className={css.overrideDot} title={t('overridden')} aria-hidden="true" />
                      : null}
                  </span></> : null}
                </button>
                <Switch label={t('modelVisibleLabel', { name: entry.name ?? entry.id })}
                  checked={isModelEnabled(entry, modelVisibility)} disabled={visibilityDisabled || entry.configurationMissing}
                  onChange={enabled => { onModelEnabled(modelSettingsKey(entry), enabled) }} />
              </div>
            })}
          </div>
          <section ref={detailsRef} className={css.modelDetails} aria-label={t('modelDetails')}>
            <div className={css.modelHeading}>
              <h3>{model.name ?? model.id}</h3>
              {badges(model)}
            </div>
            {/* The id and its release date share one line; the full provenance of
                the date stays in its title. */}
            <div className={css.modelMeta}>
              <code className={css.limitsModelId} translate="no">{model.id}</code>
              {model.releaseDate
                ? <span className={css.releaseDate} title={t('releaseSource', { date: model.releaseDate })}>{model.releaseDate}</span>
                : null}
            </div>
            {model.configurationMissing ? <p className={css.hint}>{t('configurationMissingHint')}</p> : <>
              {model.deprecated ? <p className={css.hint}>{t('deprecatedHint')}</p> : null}
              <div className={css.stats}>
                <div className={css.capacityGrid}>
                  <Capacity model={model} field="contextWindow" limit={draft[modelSettingsKey(model)]} t={t} locale={locale} disabled={disabled} onChange={write} />
                  <Capacity model={model} field="maxTokens" limit={draft[modelSettingsKey(model)]} t={t} locale={locale} disabled={disabled} onChange={write} />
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
              {model.reasoningBudget ? <BudgetPresets key={model.id} model={model} limit={draft[modelSettingsKey(model)]}
                t={t} locale={locale} disabled={disabled} onChange={values => { write(modelSettingsKey(model), 'thinkingBudgets', values) }} /> : null}
              {hasCapacityOverride(draft[modelSettingsKey(model)]) ? <button type="button" className={css.reset} disabled={disabled}
                onClick={() => { onEdit({ ...draft, [modelSettingsKey(model)]: null }) }}>{t('limitsResetModel')}</button> : null}
            </>}
          </section>
        </div>
      ) : models.status === 'ready' && all.length > 0 ? <p className={css.hint}>{t('limitsNoMatches', { query })}</p> : null}
      {/* Quiet single-line status summary below the split pane; batch actions live in the toolbar menu. */}
      <div className={css.limitsFoot}>
        <span className={css.limitsSummary}>{t('limitsSummary', { count: customized })}</span>
        <span className={css.limitsFootNote}>{t('visibilityHint')}</span>
      </div>
    </div>
  )
}

/**
 * Declared input modalities as chips, in catalog order:
 * - Forwarded by this plugin (`text`, `image`): solid surface
 * - Declared upstream but not forwarded (`audio`, `video`, `pdf`): muted warning style + tooltip
 * - Undeclared: dashed neutral chip
 */
function Modalities({ model, t }: { model: GoModel; t: ModelTranslate }) {
  const declared = model.inputModalities
  if (declared === undefined || declared.length === 0) return <span className={css.hint}>{t('modalityUnknown')}</span>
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

/**
 * One labeled rate list; zero cache rates stay out of the sentence.
 * @param rates - the tariff or one of its context tiers.
 * @param t - page translator.
 * @param locale - active client locale for number formatting.
 * @returns the rates as one line.
 */
function priceRates(rates: GoModelPrice, t: ModelTranslate, locale?: string): string {
  const parts = [`${t('priceInput')} ${formatTokenPrice(rates.input, locale)}`,
    `${t('priceOutput')} ${formatTokenPrice(rates.output, locale)}`]
  if (rates.cacheRead > 0) parts.push(`${t('priceCacheRead')} ${formatTokenPrice(rates.cacheRead, locale)}`)
  if (rates.cacheWrite > 0) parts.push(`${t('priceCacheWrite')} ${formatTokenPrice(rates.cacheWrite, locale)}`)
  return parts.join(' · ')
}

function formatUsdCap(amount: number, locale?: string): string {
  return Number.isInteger(amount) ? `$${formatTokenCount(amount, locale)}` : formatTokenPrice(amount, locale)
}

/** Full-capacity 5h / weekly / monthly estimated request specs with workload & plan comparison. */
function QuotaEstimateDetails({ model, plan, now, t, locale }: {
  model: GoModel
  plan: GoPlan
  now: number
  t: ModelTranslate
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

/** The parameter card's tariff block: base rates, context tiers and the multiplier note. */
function PriceDetails({ price, t, locale }: { price: GoModelPrice | undefined; t: ModelTranslate; locale?: string }) {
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

/** How long typing must pause before a capacity field commits itself. */
const CAPACITY_COMMIT_DELAY_MS = 700

/**
 * One numeric capacity, written as soon as the value settles: on blur, on Enter,
 * or after a short pause in typing. The input keeps its own text so a write
 * round-trip never rewrites the digits under the reader, and text the schema
 * refuses stays in the field, marked invalid, without being committed.
 */
function Capacity({ model, field, limit, disabled, t, locale, onChange }: {
  model: GoModel
  field: 'contextWindow' | 'maxTokens'
  limit: OpencodeGoModelLimit | null | undefined
  disabled: boolean
  t: ModelTranslate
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
  // Adopt the saved value (or the newly shown model's value) unless the reader
  // is mid-edit: a stale buffer on a focused field would eat their next keystroke.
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
  /** Write what the field holds, if it is writable; never throws the text away. */
  const commit = (): void => {
    setEditing(false)
    const raw = text.trim()
    if (raw === '') {
      // Empty means "inherit the catalog value": it only writes when an override
      // is saved, so clearing an already empty field changes nothing.
      if (saved != null) {
        onChange(modelSettingsKey(model), field, undefined)
        flashSaved()
      }
      return
    }
    const value = Number(raw)
    if (!Number.isSafeInteger(value) || value <= 0) return
    if (value === saved) { setText(String(value)); return }
    onChange(modelSettingsKey(model), field, value)
    flashSaved()
  }
  // A pause in typing is a commit too: nothing else on this card blurs the field
  // for the reader, and the value must land without a Save gesture.
  useEffect(() => {
    if (!editing) return
    const timer = setTimeout(commit, CAPACITY_COMMIT_DELAY_MS)
    return () => { clearTimeout(timer) }
  }, [editing, text])
  return <div className={css.stat}>
    <div className={css.statLabelRow}>
      <label className={css.statLabel} htmlFor={id}>{t(field === 'contextWindow' ? 'limitsContext' : 'limitsOutput')}</label>
      {savedFlash ? <span className={css.savedBadge} role="status">✓ {t('capacitySaved')}</span> : null}
    </div>
    <input id={id} className={css.input} type="number" min={1} max={field === 'maxTokens' ? model.maxTokens : undefined} step={1} inputMode="numeric"
      aria-label={t(field === 'contextWindow' ? 'limitsContextLabel' : 'limitsOutputLabel', { name: model.name ?? model.id })}
      aria-describedby={`${id}-default`} value={text}
      placeholder={defaultValue === undefined ? t('capacityMissing') : String(defaultValue)} disabled={disabled}
      aria-invalid={invalid || undefined}
      onChange={event => { setEditing(true); setText(event.target.value) }}
      onBlur={commit}
      onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); commit() } }} />
    <span id={`${id}-default`} className={css.hint}>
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
  t: ModelTranslate
  locale?: string
  onChange: (values: number[] | undefined) => void
}) {
  const [text, setText] = useState('')
  const range = model.reasoningBudget!
  // Output room and the Host schema both cap a budget; the input and the Add
  // button use the effective floor of the three so neither can stage a value the
  // Host will refuse.
  const max = Math.min(range.max, MAX_THINKING_BUDGET_TOKENS, (limit?.maxTokens ?? model.maxTokens ?? range.max + 1024) - 1024)
  const values = limit?.thinkingBudgets ?? []
  const tokens = Number(text)
  const valid = text.trim() !== '' && Number.isSafeInteger(tokens) && tokens >= range.min && tokens <= max
  const quickChoices = QUICK_BUDGET_PRESETS.filter(item => item.tokens >= range.min && item.tokens <= max)
  const id = `opencode-go-thinking-budget-${encodeURIComponent(model.id)}`
  return <details className={css.budgetEditor}>
    <summary>{t('thinkingBudgets')}</summary>
    <p className={css.hint}>{t('thinkingBudgetsHint', { min: range.min.toLocaleString(locale), max: max.toLocaleString(locale) })}</p>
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
    <label className={css.visuallyHidden} htmlFor={id}>{t('thinkingBudgetAddLabel', { name: model.name ?? model.id })}</label>
    <div className={css.budgetInput}>
      <input id={id} className={css.input} type="number" step={1} min={range.min} max={max} inputMode="numeric"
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

/** The tuning fields covered by the advanced parameter reset, in display order. */
const ADVANCED_FIELDS = [
  'baseURL', 'freeBaseURL', 'proxyURL',
  'refreshMinutes', 'streamIdleTimeoutMs', 'requestPreparationTimeoutMs', 'requestTimeoutMs',
  'retryMode', 'retryMaxRetries', 'retryMaxDelayMs',
  'maxImages', 'maxRequestImageBytes', 'requestImagePixelBudget', 'requestImageMaxBytes',
] as const

/**
 * Mirror the Host schema bounds onto one numeric input. The parse side enforces the
 * same table, so what the browser offers and what Save accepts cannot disagree.
 * @param field - the numeric settings field.
 * @returns the ValueField props for its number input.
 */
function numericBounds(field: TextField): { numeric: true; min?: number; max?: number; step: number | 'any' } {
  const limit = NUMERIC_FIELD_LIMITS[field]
  return {
    numeric: true,
    ...(limit !== undefined && limit.min !== undefined ? { min: limit.min } : {}),
    ...(limit?.max === undefined ? {} : { max: limit.max }),
    step: limit !== undefined && !limit.integer ? 'any' : 1,
  }
}

const APPEARANCE_FIELDS = ['appearanceTheme', 'showSidebarQuota', 'showModelMultiplier', 'usagePillStyle', 'usagePillBorder'] as const
/** The appearance tab also owns the quota display mode, so one reset covers that card. */
const APPEARANCE_TAB_FIELDS = [...APPEARANCE_FIELDS, 'usageDisplay'] as const

/** The page's top-level tabs, in reading order. */
const SETTINGS_TABS = ['overview', 'models', 'appearance', 'advanced'] as const
type SettingsTab = typeof SETTINGS_TABS[number]

export type { OpencodeGoSectionState } from './controller.ts'

/** Section copy lookup, including the optional `{name}` template params. */
type SectionTranslate = (key: keyof typeof en, params?: Record<string, unknown>) => string

/** Default advanced values mirrored from `src/config.ts` for browser-side default hints. */
const ADVANCED_FIELD_DEFAULTS: Record<typeof ADVANCED_FIELDS[number], string> = {
  baseURL: DEFAULT_BASE_URL,
  freeBaseURL: DEFAULT_FREE_BASE_URL,
  proxyURL: '',
  refreshMinutes: '60',
  streamIdleTimeoutMs: '300000',
  requestPreparationTimeoutMs: '60000',
  requestTimeoutMs: '1800000',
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
  field: typeof ADVANCED_FIELDS[number],
  raw: string,
  t: SectionTranslate,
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
  field: typeof ADVANCED_FIELDS[number],
  t: SectionTranslate,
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
  field: typeof ADVANCED_FIELDS[number],
  t: SectionTranslate,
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

/** Injected dependencies of {@link OpencodeGoSection} (slot `inject`). */
export interface OpencodeGoSectionInjected extends OpencodeGoSectionFace {
  /** Section copy. */
  t: SectionTranslate
  /** Read at render time because the Host caches injected values across locale changes. */
  getLocale?: () => string
  /**
   * Opens the full sidebar page from the settings section. Optional: hosts that
   * never register the page simply leave the secondary button out.
   */
  openPage?: () => void
  /** Safely probes gateway reachability from the Host without exposing credentials. */
  probeConnection?: (input: ConnectionProbeInput) => Promise<ConnectionProbeResult>
}

/** Props delivered by the slot outlet: the inject face spread flat. */
export type OpencodeGoSectionProps = Partial<InjectFace<OpencodeGoSectionInjected>>

interface ValueFieldProps {
  id: string
  label: string
  summary?: string
  hint: string
  field: OpencodeGoSectionState['baseURL']
  invalidLabel: string
  invalidDetail?: string
  unitHint?: string
  defaultHint?: string
  resetLabel?: string
  resetAriaLabel?: string
  onReset?: () => void
  disabled: boolean
  numeric?: boolean
  /** Browser-side bounds mirrored from the Host schema; only used for number inputs. */
  min?: number
  max?: number
  step?: number | 'any'
  placeholder?: string
  options?: readonly { value: string; label: string }[]
  onEdit: (text: string) => void
}

/**
 * One staged value field: its label with the hint mark, the override badge with
 * reset, and one control. A small enum renders as a segmented control — every
 * option is visible at once — and everything else as a text or number input.
 */
function ValueField(props: ValueFieldProps) {
  const summaryId = props.summary ? props.id + '-summary' : undefined
  const hintId = props.id + '-hint'
  const errorId = props.id + '-error'
  const labelId = props.id + '-label'
  const options = props.options
  const selected = options ? options.findIndex(option => option.value === props.field.text) : -1
  // The control describes itself with its hint, and with its error while the draft
  // is invalid: the alert announces the failure once, and this keeps the specific
  // sentence available on every later focus.
  const describedBy = [props.field.invalid ? errorId : undefined, summaryId, hintId].filter(Boolean).join(' ')
  const hasMeta = Boolean(props.unitHint || props.defaultHint || props.onReset)
  const labelContent = <>
    {options
      ? <span id={labelId} className={css.rowTitle}>{props.label}</span>
      : <label htmlFor={props.id} className={css.rowTitle}>{props.label}</label>}
    {props.field.overridden && props.defaultHint
      ? <span className={css.rowOverrideDot} aria-hidden="true" /> : null}
    <HintMark hint={props.hint} />
  </>
  return (
    <div className={props.summary ? `${css.row} ${css.rowWithSummary}` : css.row}>
      {props.summary ? <div className={css.rowHeading}>
        <div className={css.rowLabel}>{labelContent}</div>
        <p id={summaryId} className={css.settingDesc}>{props.summary}</p>
      </div> : <div className={css.rowLabel}>{labelContent}</div>}
      <div className={css.rowControlCol}>
        <div className={css.rowControl}>
          {options ? (
            <div
              className={css.seg}
              role="radiogroup"
              aria-labelledby={labelId}
              aria-describedby={describedBy}
              data-count={options.length}
              data-index={selected < 0 ? 0 : selected}
              {...props.field.invalid ? { 'aria-invalid': true } : {}}
              onKeyDown={event => {
                const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1
                  : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0
                if (step === 0) return
                event.preventDefault()
                const next = (Math.max(0, selected) + step + options.length) % options.length
                props.onEdit(options[next].value)
                event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]?.focus()
              }}
            >
              <span className={css.segThumb} aria-hidden="true" />
              {options.map(option => (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={option.value === props.field.text}
                  tabIndex={option.value === props.field.text ? 0 : -1}
                  className={css.segOption}
                  disabled={props.disabled}
                  onClick={() => { props.onEdit(option.value) }}
                >
                  {option.label}
                </button>
              ))}
            </div>
          ) : <input
            id={props.id}
            name={props.id}
            autoComplete="off"
            placeholder={props.placeholder}
            aria-describedby={describedBy}
            className={props.field.invalid ? css.inputInvalid : css.input}
            type={props.numeric === true ? 'number' : 'text'}
            {...props.numeric === true ? { inputMode: 'numeric' as const } : {}}
            {...props.numeric === true && props.min !== undefined ? { min: props.min } : {}}
            {...props.numeric === true && props.max !== undefined ? { max: props.max } : {}}
            {...props.numeric === true && props.step !== undefined ? { step: props.step } : {}}
            {...props.field.invalid ? { 'aria-invalid': true } : {}}
            value={props.field.text}
            disabled={props.disabled}
            onChange={(event) => { props.onEdit(event.target.value) }}
          />}
        </div>
        {hasMeta ? <div className={css.rowMeta}>
          {props.unitHint ? <span className={css.rowUnit}>{props.unitHint}</span> : null}
          {props.defaultHint ? <span className={css.rowDefault}>{props.defaultHint}</span> : null}
          {props.onReset ? <button type="button" className={css.rowReset} disabled={props.disabled}
            aria-label={props.resetAriaLabel} onClick={props.onReset}>
            {props.resetLabel}
          </button> : null}
        </div> : null}
      </div>
      <HintText id={hintId} hint={props.hint} />
      {props.field.invalid ? <p id={errorId} className={css.rowInvalid} role="alert">
        {props.invalidDetail
          ? <><span>{props.invalidLabel}</span><span className={css.rowInvalidDetail}> — {props.invalidDetail}</span></>
          : props.invalidLabel}
      </p> : null}
    </div>
  )
}

const SANDBOX_ALERT_WINDOWS = {
  rolling: { status: 'ok' as const, percent: 86, resetsAt: '2026-11-17T00:00:00Z' },
  weekly: { status: 'ok' as const, percent: 64, resetsAt: '2026-11-24T00:00:00Z' },
  monthly: { status: 'ok' as const, percent: 92, resetsAt: '2026-12-01T00:00:00Z' },
}

/**
 * The Appearance tab's card, organized into three clear domains:
 * 1) Global interface theme (with miniature Bento previews),
 * 2) Conversation input bar (display mode + causal muted 3×2 style/sandbox grid + border),
 * 3) Sidebar & model picker toggles.
 */
export function AppearanceSettings({ state, t, disabled, saving, onEdit, resetField, surface = 'settings' }: {
  state: OpencodeGoSectionState
  t: SectionTranslate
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
  // Invalid drafts cannot be saved, but must still be recoverable with Reset.
  const canReset = APPEARANCE_TAB_FIELDS.some(field => state[field]?.overridden || state[field]?.invalid)
  // Appearance writes as each control changes; a refused write names this card.
  const writeFailed = state.writeFailed !== undefined
    && (APPEARANCE_TAB_FIELDS as readonly string[]).includes(state.writeFailed)
  return <section className={surface === 'page' ? css.cardPage : css.card}>
    <div className={css.cardBody}>
      <div className={css.rows}>
        <div className={css.groupHead}>{t('appearanceGroupTheme')}</div>
        <fieldset className={css.appearanceStyles} role="radiogroup" aria-labelledby={`${themeId}-label`}
          aria-describedby={themeDescribedBy} aria-invalid={state.appearanceTheme.invalid || undefined}>
          <legend className={css.appearanceLegend}>
            <span id={`${themeId}-label`} className={css.rowTitle}>{t('appearanceThemeLabel')}</span>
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
            ? <p id={`${themeId}-error`} className={css.rowInvalid} role="alert">{t('invalidValue')}</p> : null}
        </fieldset>

        <div className={css.groupHead}>{t('appearanceGroupComposer')}</div>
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
              <span id={`${styleId}-label`} className={css.rowTitle}>{t('usagePillStyleLabel')}</span>
            </legend>
            <p id={`${styleId}-hint`} className={css.appearanceHint}>{t('usagePillStylePreviewHint')}</p>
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
            </div>
            {state.usagePillStyle.invalid
              ? <p id={`${styleId}-error`} className={css.rowInvalid} role="alert">{t('invalidValue')}</p> : null}
          </fieldset>
          <div className={css.appearanceToggle}>
            <div className={css.settingCopy}>
              <div className={css.rowLabel}>
                <span className={css.rowTitle}>{t('usagePillBorderLabel')}</span>
              </div>
              <p className={css.settingDesc}>{t('usagePillBorderSummary')}</p>
            </div>
            <Switch checked={borderEnabled} label={t('usagePillBorderLabel')}
              title={t('usagePillBorderSummary')} disabled={locked}
              onChange={next => { onEdit('usagePillBorder', String(next)) }} />
          </div>
        </div>

        <div className={css.groupHead}>{t('appearanceGroupWorkspace')}</div>
        <div className={css.appearanceToggle}>
          <div className={css.settingCopy}>
            <div className={css.rowLabel}>
              <span className={css.rowTitle}>{t('showSidebarQuotaLabel')}</span>
              <HintMark hint={t('showSidebarQuotaHint')} />
            </div>
            <p className={css.settingDesc}>{t('showSidebarQuotaSummary')}</p>
          </div>
          <Switch checked={state.showSidebarQuota.text === 'true'} label={t('showSidebarQuotaLabel')}
            title={t('showSidebarQuotaSummary')} disabled={locked}
            onChange={next => { onEdit('showSidebarQuota', String(next)) }} />
        </div>
        <div className={css.appearanceToggle}>
          <div className={css.settingCopy}>
            <div className={css.rowLabel}>
              <span className={css.rowTitle}>{t('showModelMultiplierLabel')}</span>
              <HintMark hint={t('showModelMultiplierHint')} />
            </div>
            <p className={css.settingDesc}>{t('showModelMultiplierSummary')}</p>
          </div>
          <Switch checked={(state.showModelMultiplier?.text ?? String(DEFAULT_SHOW_MODEL_MULTIPLIER)) !== 'false'}
            label={t('showModelMultiplierLabel')}
            title={t('showModelMultiplierSummary')} disabled={locked}
            onChange={next => { onEdit('showModelMultiplier', String(next)) }} />
        </div>
      </div>
      {writeFailed ? <p className={css.failedNote} role="alert">{t('immediateWriteFailed')}</p> : null}
      {/* The reset action closes the card: a title row above the fields only
          repeated the tab label and pushed the first setting down. */}
      <div className={css.cardActions}>
        <button type="button" className={css.reset}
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

/** Compact freshness for the selected source; full timestamps stay available on hover. */
function ModelSourceStatus({ models, source, t, locale }: {
  models: OpencodeGoModels
  source: ModelSource
  t: SectionTranslate
  locale?: string
}) {
  const status = models.status === 'ready' || models.status === 'failed' ? models.sources?.[source] : undefined
  const busy = models.status === 'idle' || models.status === 'loading' || models.status === 'ready' && models.refreshing
  const failed = models.status === 'failed' || models.status === 'ready' && models.stale
  const label = busy ? t('modelsRefreshingShort') : failed ? t('modelsSourceFailed')
    : status?.updatedAt === undefined && status !== undefined ? t('modelsSourceNeverFetched') : t('modelsSourceCurrent')
  const updated = status?.updatedAt === undefined ? undefined : new Date(status.updatedAt)
  const fullTime = updated ? t('modelsSourceUpdated', { time: formatDateTime(updated, locale) }) : undefined
  const detail = `${t(source === 'go' ? 'modelsGoSource' : 'modelsFreeSource')}: ${label}${fullTime ? `. ${fullTime}` : ''}`
  const sameDay = updated?.toDateString() === new Date().toDateString()
  const progressLabel = models.status === 'ready' ? t('modelsRefreshing') : t('modelsLoading')
  return <span className={css.modelSync} role="status" aria-label={busy ? progressLabel : detail}
    data-state={busy ? 'loading' : failed ? 'failed' : updated ? 'ready' : 'idle'} title={detail}>
    <span className={css.modelSyncDot} aria-hidden="true" />
    <span>{label}</span>
    {updated && !busy ? <time dateTime={updated.toISOString()}>{formatDateTime(updated, locale, {
      ...(sameDay ? {} : { month: 'short', day: 'numeric' }), hour: '2-digit', minute: '2-digit', hour12: false,
    })}</time> : null}
  </span>
}

/** Keep only actionable failures and warnings below the catalog toolbar. */
function ModelsBody({ models, t, source, showProgress = true }: {
  models: OpencodeGoModels
  source?: ModelSource
  t: SectionTranslate
  showProgress?: boolean
}) {
  const sources = models.status === 'ready' || models.status === 'failed' ? models.sources : undefined
  if (models.status === 'failed') {
    return (
      <>
        <p className={css.failedNote} role="alert">{t('modelsFailed')}</p>
        {models.message ? <p className={css.hint}>{models.message}</p> : null}
      </>
    )
  }
  if (models.status !== 'ready') return showProgress ? <p className={css.hint} role="status" aria-live="polite">{t('modelsLoading')}</p> : null
  const progress = showProgress && models.refreshing ? <p className={css.hint} role="status">{t('modelsRefreshing')}</p> : null
  if (models.stale) return <>
    {progress}
    <p className={css.failedNote} role="alert">{t('modelsStale')}</p>
    {models.message ? <p className={css.hint}>{models.message}</p> : null}
  </>
  const warnings = (source ? [source] : ['go', 'free'] as const).map(key => sources?.[key]?.warning)
    .filter((warning): warning is string => Boolean(warning))
  return <>{progress}{warnings.map((warning, index) => <p className={css.failedNote} role="alert" key={index}>{warning}</p>)}
    {models.count === 0 ? <p className={css.hint}>{t('modelsEmpty')}</p> : null}</>
}

function ProbeRow({ label, result, t }: { label: string; result: ProbeEndpointResult; t: SectionTranslate }) {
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

/**
 * The Advanced tab's card: connection overrides, cache/timeout tuning and the
 * image budget, closed by the reset-all row. Extracted from `Loaded` unchanged
 * so the full page can carry the same fields.
 */
export function AdvancedSettings({ state, t, locale, disabled, saving, invalidLabel, edit, resetField, probeConnection, surface = 'settings' }: {
  state: OpencodeGoSectionState
  t: SectionTranslate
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
  const advancedOverridden = ADVANCED_FIELDS.some(field => state[field].overridden)
  // Invalid drafts cannot be saved, but must still be recoverable with Reset.
  const canReset = ADVANCED_FIELDS.some(field => state[field].overridden || state[field].invalid)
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
  const metaFor = (field: typeof ADVANCED_FIELDS[number], label: string) => {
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
      {/* The one card with a Save gesture says so up front: every other surface
          applies on change, so a reader must not look for Save on them. */}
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
      {/* The reset action closes the card, so the tab strip is followed by the
          first setting instead of a title row that repeated the tab label. */}
      <div className={css.cardActions}>
        {advancedOverridden ? <Tag tone="neutral">{t('overridden')}</Tag> : null}
        <button type="button" className={css.reset}
          disabled={disabled || saving || !canReset}
          onClick={() => {
            for (const field of ADVANCED_FIELDS) {
              if (state[field].overridden || state[field].invalid) resetField(field)
            }
          }}>
          {t('advancedResetAll')}
        </button>
      </div>
    </div>
  </section>
}

/**
 * The Models tab's card: the Go/Free source tabs, the listing status and the
 * capacity editor. The selected source is local (as it was in `Loaded`), so the
 * page and the section behave the same on remount.
 */
export function ModelsSettings({ state, t, locale, disabled, onEdit, setModelEnabled, loadModels, onEnableFree, surface = 'settings' }: {
  state: OpencodeGoSectionState
  t: SectionTranslate
  locale?: string
  disabled: boolean
  onEdit: (value: OpencodeGoModelLimits) => void
  setModelEnabled: (id: string | readonly string[], next: boolean) => void
  loadModels: () => void
  onEnableFree?: () => void
  surface?: 'settings' | 'page'
}) {
  const [modelSource, setModelSource] = useState<ModelSource>('go')
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<ModelFilterMode>('all')
  const [sortMode, setSortMode] = useState<ModelSortMode>('default')
  const [batchUndo, setBatchUndo] = useState<BatchUndoState | null>(null)
  const [batchMenuOpen, setBatchMenuOpen] = useState(false)
  const batchPopover = useDisclosurePopover(batchMenuOpen, () => { setBatchMenuOpen(false) })
  const goModels = useMemo(() => modelsForSource(state.models, 'go'), [state.models])
  const freeModels = useMemo(() => modelsForSource(state.models, 'free'), [state.models])
  const models = modelSource === 'go' ? goModels : freeModels
  const freeEnabled = state.freeEnabled?.text === 'true'
  const prevFreeEnabled = useRef(freeEnabled)
  useEffect(() => {
    const turnedOn = !prevFreeEnabled.current && freeEnabled
    prevFreeEnabled.current = freeEnabled
    if (turnedOn && modelSource === 'free') loadModels()
  }, [freeEnabled, modelSource, loadModels])
  const switchSource = (next: ModelSource): void => {
    if (next === modelSource) return
    setModelSource(next)
    setQuery('')
    setFilter('all')
    setSortMode('default')
    setBatchUndo(null)
    setBatchMenuOpen(false)
  }
  const activeRef = state.accounts.activeRef
  const activeAccount = state.accounts.entries.find(entry => entry.apiKeyEnv === activeRef) ?? state.accounts.entries[0]
  const fallbackPlan: GoPlan = (GO_PLANS as readonly string[]).includes(state.goPlan?.text ?? '')
    ? (state.goPlan.text as GoPlan) : DEFAULT_GO_PLAN
  const plan = accountPlanOf(activeAccount, fallbackPlan)
  const showFreeDisabledGuide = modelSource === 'free'
    && !freeEnabled
    && models.status === 'ready'
    && models.count === 0
    && !models.stale
    && models.sources?.free?.updatedAt === undefined
    && !models.sources?.free?.error

  const modelEntries = models.status === 'ready' ? models.entries : undefined
  const schedules = useMemo(
    () => (modelEntries ?? []).map(entry => entry.pricingMultipliers),
    [modelEntries],
  )
  const now = useScheduledTransitionClock(schedules, true)
  const all = useMemo(() => sortModels(modelEntries ?? [], now), [modelEntries, now])
  const filteredEntries = useMemo(() => filterAndSortModels({
    all, query, filter, sortMode, now, draft: state.modelLimitDraft, modelVisibility: state.modelVisibility, plan,
  }), [all, query, filter, sortMode, now, state.modelLimitDraft, state.modelVisibility, plan])
  const toggleable = useMemo(() => filteredEntries.filter(entry => !entry.configurationMissing), [filteredEntries])
  const enableTargets = useMemo(() => toggleable.filter(entry => !isModelEnabled(entry, state.modelVisibility)), [toggleable, state.modelVisibility])
  const disableTargets = useMemo(() => toggleable.filter(entry => isModelEnabled(entry, state.modelVisibility)), [toggleable, state.modelVisibility])
  const ownKeys = Object.keys(state.modelLimitDraft).filter(key => key.startsWith(`${FREE_PROVIDER_ID}/`) === (modelSource === 'free'))
  const ownOverrideCount = ownKeys.filter(key => hasCapacityOverride(state.modelLimitDraft[key])).length
  const visibilityDisabled = disabled || state.pickerSaving
  const canEnableAll = !visibilityDisabled && enableTargets.length > 0
  const canDisableAll = !visibilityDisabled && disableTargets.length > 0
  const canResetAll = !disabled && ownOverrideCount > 0
  const viewState = useMemo<ModelViewState>(() => ({
    query, filter, sortMode, batchUndo, setQuery, setFilter, setSortMode, setBatchUndo,
  }), [query, filter, sortMode, batchUndo])

  // The model tab carries the listing's own diagnostics and a refused switch write.
  const modelNotices = showFreeDisabledGuide ? null : (
    <>
      <ModelsBody models={models} source={modelSource} t={t} />
      {state.pickerFailed ? <p className={css.failedNote} role="alert">{t('pickerFailed')}</p> : null}
    </>
  )
  return <section className={surface === 'page' ? css.cardModelsPage : css.cardModels}>
    <div id="opencode-go-models" className={css.cardBody}>
      <div className={css.modelToolbar}>
        <div className={css.modelTabs} role="tablist" aria-label={t('modelSourcesLabel')}>
          {(['go', 'free'] as const).map(source => {
            const catalog = source === 'go' ? goModels : freeModels
            const status = catalog.status === 'ready' || catalog.status === 'failed' ? catalog.sources?.[source] : undefined
            const label = t(source === 'go' ? 'modelsGoTab' : 'modelsFreeTab')
            return <button key={source} type="button" role="tab" aria-label={label}
              title={status?.error ?? status?.warning}
              id={`opencode-model-tab-${source}`} aria-selected={modelSource === source}
              tabIndex={modelSource === source ? 0 : -1}
              aria-controls="opencode-model-panel" className={css.modelTab}
              onKeyDown={event => {
                if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
                event.preventDefault()
                const next = event.key === 'Home' ? 'go' : event.key === 'End' ? 'free' : source === 'go' ? 'free' : 'go'
                switchSource(next)
                document.getElementById(`opencode-model-tab-${next}`)?.focus()
              }}
              onClick={() => { switchSource(source) }}>{label}
              {catalog.status === 'ready' ? <span className={css.modelTabCount} aria-hidden="true">{catalog.count}</span> : null}
              {status?.error || status?.warning ? <span className={css.modelTabWarning} aria-hidden="true" /> : null}
            </button>
          })}
        </div>
        <div className={css.modelTools}>
          <ModelSourceStatus models={models} source={modelSource} t={t} locale={locale} />
          <Button variant="outline" size="sm"
            disabled={state.models.status === 'loading' || state.models.status === 'ready' && state.models.refreshing}
            onClick={loadModels}>{t('modelsRefresh')}</Button>
          {!showFreeDisabledGuide ? <div ref={batchPopover.wrapRef} className={css.popoverWrap}>
            <button ref={batchPopover.triggerRef} type="button" className={css.modelBatchTrigger}
              aria-expanded={batchMenuOpen} aria-controls="opencode-go-model-batch-menu"
              aria-label={t('modelsBatchMenuLabel')}
              onClick={() => { setBatchMenuOpen(open => !open) }}>
              <span>{t('modelsBatchMenu')}</span>
              <ChevronDown className={batchMenuOpen ? css.popoverChevronOpen : css.popoverChevron} />
            </button>
            {batchMenuOpen ? <div id="opencode-go-model-batch-menu" className={css.modelPopover} role="group" aria-label={t('modelsBatchMenuLabel')}>
              <button type="button" className={css.popoverItem} aria-label={t('modelsEnableAll')} disabled={!canEnableAll}
                onClick={() => {
                  const changed = enableTargets.map(modelSettingsKey)
                  setModelEnabled(toggleable.map(modelSettingsKey), true)
                  if (changed.length > 0) setBatchUndo({ keys: changed, restoreTo: false, action: 'enable', count: changed.length })
                  setBatchMenuOpen(false)
                }}>
                <span>{t('modelsEnableAll')}</span>
                <span className={css.popoverCount} aria-hidden="true">{enableTargets.length}</span>
              </button>
              <button type="button" className={css.popoverItem} aria-label={t('modelsDisableAll')} disabled={!canDisableAll}
                onClick={() => {
                  const changed = disableTargets.map(modelSettingsKey)
                  setModelEnabled(toggleable.map(modelSettingsKey), false)
                  if (changed.length > 0) setBatchUndo({ keys: changed, restoreTo: true, action: 'disable', count: changed.length })
                  setBatchMenuOpen(false)
                }}>
                <span>{t('modelsDisableAll')}</span>
                <span className={css.popoverCount} aria-hidden="true">{disableTargets.length}</span>
              </button>
              <hr className={css.popoverDivider} />
              <button type="button" className={`${css.popoverItem} ${css.popoverItemDanger}`}
                aria-label={t('limitsResetAll')} disabled={!canResetAll}
                onClick={() => {
                  onEdit({ ...state.modelLimitDraft, ...Object.fromEntries(ownKeys.map(id => [id, null])) })
                  setBatchMenuOpen(false)
                }}>
                <span>{t('limitsResetAll')}</span>
                <span className={css.popoverCount} aria-hidden="true">{ownOverrideCount}</span>
              </button>
            </div> : null}
          </div> : null}
        </div>
      </div>
      <div role="tabpanel" id="opencode-model-panel" className={css.modelPanel} aria-labelledby={`opencode-model-tab-${modelSource}`}>
        {state.writeFailed === 'modelLimits'
          ? <p className={css.failedNote} role="alert">{t('immediateWriteFailed')}</p> : null}
        {modelNotices}
        {showFreeDisabledGuide ? <div className={css.freeGuideCard} data-free-disabled-guide="">
          <h3 className={css.freeGuideTitle}>{t('modelsFreeDisabledTitle')}</h3>
          <p className={css.freeGuideBody}>{t('modelsFreeDisabledBody')}</p>
          {onEnableFree ? <div className={css.freeGuideActions}>
            <Button variant="primary" size="sm" disabled={disabled || state.saving}
              onClick={onEnableFree}>{t('modelsFreeEnableAction')}</Button>
          </div> : null}
        </div> : (
          /* Capacity edits write immediately, so an in-flight write must not
             disable the field being typed in: only the document's writability
             locks the editor. Visibility switches keep the pending-write lock. */
          <ModelEditor key={modelSource} source={modelSource} models={models} draft={state.modelLimitDraft} t={t} locale={locale} disabled={disabled}
            modelVisibility={state.modelVisibility} visibilitySaving={state.pickerSaving}
            plan={plan} view={viewState}
            onModelEnabled={setModelEnabled}
            onEdit={onEdit} />
        )}
      </div>
    </div>
  </section>
}

/**
 * Render the OpenCode Go settings page.
 * @param props - locale copy, the page snapshot, and its form actions.
 * @returns the section.
 */
export function OpencodeGoSection(props: OpencodeGoSectionProps) {
  const { useOpencodeGo, edit, resetField, save, discard, loadModels, setEnabled, setSidebarEntry, setModelEnabled, t } = props
  if (useOpencodeGo === undefined || edit === undefined || resetField === undefined
    || save === undefined || discard === undefined || loadModels === undefined
    || setEnabled === undefined || setSidebarEntry === undefined || setModelEnabled === undefined
    || props.editModelLimits === undefined || t === undefined
    || !props.loadAccounts || !props.addAccount || !props.renameAccount || !props.removeAccount
    || !props.selectAccount || !props.setAutoSwitch || !props.replaceAccountKey || !props.moveAccount) return null
  return (
    <Loaded
      state={useOpencodeGo(snapshot => snapshot)}
      t={t}
      locale={props.getLocale?.()}
      edit={edit}
      editModelLimits={props.editModelLimits}
      resetField={resetField}
      save={save}
      discard={discard}
      loadModels={loadModels}
      setEnabled={setEnabled}
      setSidebarEntry={setSidebarEntry}
      setModelEnabled={setModelEnabled}
      openPage={props.openPage}
      probeConnection={props.probeConnection}
      accountActions={{
        loadAccounts: props.loadAccounts, addAccount: props.addAccount, renameAccount: props.renameAccount,
        resetAddition: props.resetAddition, removeAccount: props.removeAccount, selectAccount: props.selectAccount,
        setAutoSwitch: props.setAutoSwitch, replaceAccountKey: props.replaceAccountKey, moveAccount: props.moveAccount,
        setAutoAssignSubagents: props.setAutoAssignSubagents,
        setExcludeDefaultFromSubagentPool: props.setExcludeDefaultFromSubagentPool,
        setSubagentPoolParticipation: props.setSubagentPoolParticipation,
        ...(props.setAccountPlan ? { setAccountPlan: props.setAccountPlan } : {}),
      }}
    />
  )
}

/** The page once every injected seat is present. */
function Loaded(props: {
  state: OpencodeGoSectionState
  t: SectionTranslate
  locale?: string
  edit: (field: TextField, text: string) => void
  editModelLimits: (value: OpencodeGoModelLimits) => void
  resetField: (field: EditableField) => void
  save: () => void
  discard: () => void
  loadModels: () => void
  setEnabled: (next: boolean) => void
  /** Opt the sidebar row and its console page in or out; applied immediately. */
  setSidebarEntry: (next: boolean) => void
  setModelEnabled: (id: string | readonly string[], next: boolean) => void
  /** Opens the full sidebar page; absent on hosts that have not registered it. */
  openPage?: () => void
  probeConnection?: (input: ConnectionProbeInput) => Promise<ConnectionProbeResult>
  accountActions: GoAccountsActions
}) {
  const { t, state, loadModels } = props
  const tokens = useGoThemeTokens(state.appliedAppearanceTheme)
  // Tabs keep one class of settings on screen at a time: the overview is the
  // landing state, and the other tabs carry the former cards' contents.
  const [tab, setTab] = useState<SettingsTab>('overview')
  const pageBodyRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (pageBodyRef.current && pageBodyRef.current.scrollTop > 0) {
      pageBodyRef.current.scrollTop = 0
    }
  }, [tab])
  // The shell mounts only the open section, so a mount is the page being
  // opened: read the listing once, and let the button re-read it afterwards.
  useEffect(() => {
    if (state.status === 'ready' && state.models.status === 'idle') loadModels()
  }, [state.status, state.models.status, loadModels])
  // Loading and unavailable are different states: before the Host has answered,
  // the page must not claim the deployment does not serve these settings.
  if (state.status === 'loading') {
    return <div className={css.page} style={themeStyle(tokens)}><p className={css.intro} role="status">{t('settingsLoading')}</p></div>
  }
  if (state.status === 'unavailable') {
    return <div className={css.page} style={themeStyle(tokens)}><p className={css.intro}>{t('unavailable')}</p></div>
  }
  const disabled = !state.writable
  // All three overview switches share the same L2 inline subtitle pattern; only
  // Free adds a `?` tooltip for its non-overlapping access and risk details.
  const enabledSummary = state.enabled ? t('enabledHint') : t('enabledOff')
  const fallbackPlan: GoPlan = (GO_PLANS as readonly string[]).includes(state.goPlan?.text ?? '')
    ? (state.goPlan.text as GoPlan) : DEFAULT_GO_PLAN
  const accountCard = <AccountsCard
    state={state.accounts} actions={props.accountActions} writable={state.writable}
    fallbackPlan={fallbackPlan} t={t} locale={props.locale} />
  // Only Advanced keeps a draft: appearance writes as soon as it changes, so
  // its tab must not claim pending edits (the models mark reports its listing).
  const advancedOverridden = ADVANCED_FIELDS.some(field => state[field].overridden)
  const modelsIssue = state.pickerFailed || state.models.status === 'failed' || state.models.status === 'ready' && state.models.stale
  const tabs: { id: SettingsTab; label: string; mark?: 'override' | 'issue' }[] = [
    { id: 'overview', label: t('settingsTabOverview') },
    { id: 'models', label: t('settingsTabModels'), mark: modelsIssue ? 'issue' : undefined },
    { id: 'appearance', label: t('settingsTabAppearance') },
    { id: 'advanced', label: t('settingsTabAdvanced'), mark: advancedOverridden ? 'override' : undefined },
  ]
  return (
    <div className={css.page} style={themeStyle(tokens)}>
      <div ref={pageBodyRef} className={css.pageBody}>
      <div className={css.pageTop}>
        {/* The sidebar row is the primary way into the page; the settings section
            keeps a secondary way there once the host wires `openPage`. The
            plain title stays when it is absent, so hosts without the page (and
            the existing tests) render exactly the old DOM. */}
        {props.openPage
          ? <div className={css.head}>
            <h2 className={css.title}>{t('titleLabel')}</h2>
            <Button variant="outline" size="sm" onClick={props.openPage}>{t('openFullPage')}</Button>
          </div>
          : <h2 className={css.title}>{t('titleLabel')}</h2>}
      </div>
      <div className={css.pageTabs} role="tablist" aria-label={t('settingsTabsLabel')}>
        {tabs.map((item, index) => <button key={item.id} type="button" role="tab" id={`opencode-go-tab-${item.id}`}
          aria-selected={tab === item.id} aria-controls={`opencode-go-panel-${item.id}`}
          data-marked={item.mark ? '' : undefined}
          data-mark-tone={item.mark}
          tabIndex={tab === item.id ? 0 : -1} className={css.pageTab}
          onClick={() => { setTab(item.id) }}
          onKeyDown={event => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
            event.preventDefault()
            const next = event.key === 'Home' ? SETTINGS_TABS[0]
              : event.key === 'End' ? SETTINGS_TABS[SETTINGS_TABS.length - 1]
              : SETTINGS_TABS[(index + (event.key === 'ArrowRight' ? 1 : SETTINGS_TABS.length - 1)) % SETTINGS_TABS.length]
            setTab(next)
            document.getElementById(`opencode-go-tab-${next}`)?.focus()
          }}>
          {item.label}
          {item.mark ? <span className={css.tabMark} data-tone={item.mark}
            title={t(item.mark === 'issue' ? 'tabIssue' : 'overridden')} aria-hidden="true" /> : null}
        </button>)}
      </div>
      {tab === 'overview' ? <div className={css.tabPanel} role="tabpanel" id="opencode-go-panel-overview" aria-labelledby="opencode-go-tab-overview">
      <div className={css.overviewRows}>
      <section className={css.card}>
        <div className={css.overviewToggle}>
          <div className={css.settingCopy}>
            <h3 className={css.cardTitle}>{t('enabledLabel')}</h3>
            <p className={css.settingDesc}>{enabledSummary}</p>
          </div>
          <Switch
            checked={state.enabled}
            label={t('enabledLabel')}
            title={enabledSummary}
            // The settings document being read-only is what locks the switch;
            // the credential's own writability is unrelated to this field.
            disabled={disabled || state.saving || state.pickerSaving}
            onChange={props.setEnabled}
          />
        </div>
        {state.enabledFailed ? <p className={css.failedNote} role="alert">{t('enabledFailed')}</p> : null}
      </section>
      <section className={css.card}>
        <div className={css.overviewToggle}>
          <div className={css.settingCopy}>
            <h3 className={css.cardTitle}>{t('freeEnabledLabel')}<HintMark hint={t('freeEnabledHint')} /></h3>
            <p className={css.settingDesc}>{t('freeEnabledSummary')}</p>
          </div>
          <Switch
            checked={state.freeEnabled.text === 'true'}
            label={t('freeEnabledLabel')}
            title={t('freeEnabledSummary')}
            disabled={disabled || state.saving}
            onChange={next => { props.edit('freeEnabled', String(next)) }}
          />
        </div>
        {state.writeFailed === 'freeEnabled'
          ? <p className={css.failedNote} role="alert">{t('immediateWriteFailed')}</p> : null}
      </section>
      {/* The opt-in row lives here because the console page it opens does not
          exist while the switch is off: this card is the only way back in. */}
      <section className={css.card}>
        <div className={css.overviewToggle}>
          <div className={css.settingCopy}>
            <h3 className={css.cardTitle}>{t('sidebarEntryLabel')}</h3>
            <p className={css.settingDesc}>{t('sidebarEntrySummary')}</p>
          </div>
          <Switch
            checked={state.sidebarEntry}
            label={t('sidebarEntryLabel')}
            title={t('sidebarEntrySummary')}
            disabled={disabled || state.saving || state.pickerSaving}
            onChange={props.setSidebarEntry}
          />
        </div>
        {state.sidebarEntryFailed
          ? <p className={css.failedNote} role="alert">{t('sidebarEntryFailed')}</p> : null}
      </section>
      {accountCard}
      </div>
      </div> : null}
      {tab === 'models' ? <div className={css.tabPanel} role="tabpanel" id="opencode-go-panel-models" aria-labelledby="opencode-go-tab-models">
      <ModelsSettings state={state} t={t} locale={props.locale} disabled={disabled}
        onEdit={props.editModelLimits} setModelEnabled={props.setModelEnabled} loadModels={loadModels}
        onEnableFree={() => { props.edit('freeEnabled', 'true') }} />
      </div> : null}
      {tab === 'appearance' ? <div className={css.tabPanel} role="tabpanel" id="opencode-go-panel-appearance" aria-labelledby="opencode-go-tab-appearance">
      <AppearanceSettings state={state} t={t} disabled={disabled} saving={state.saving}
        onEdit={props.edit} resetField={props.resetField} />
      </div> : null}
      {tab === 'advanced' ? <div className={css.tabPanel} role="tabpanel" id="opencode-go-panel-advanced" aria-labelledby="opencode-go-tab-advanced">
      <AdvancedSettings state={state} t={t} locale={props.locale} disabled={disabled} saving={state.saving} invalidLabel={t('invalidValue')}
        edit={props.edit} resetField={props.resetField} probeConnection={props.probeConnection} />
      </div> : null}
      {disabled ? <p className={css.hint}>{t('readOnly')}</p> : null}
      </div>
      <div className={css.actions}>
        {/* Only the Advanced card keeps a draft, so Save and Discard appear
            there and nowhere else: every other tab writes as it changes. The
            star link is not a form action and stays visible everywhere. */}
        {tab === 'advanced' ? <>
          <Button variant="primary" size="md" disabled={disabled || !state.dirty || state.invalid || state.saving || state.pickerSaving} onClick={props.save}>
            {state.saving ? t('saving') : t('save')}
          </Button>
          <Button variant="outline" size="md" disabled={disabled || !state.dirty || state.saving} onClick={props.discard}>
            {t('discard')}
          </Button>
        </> : null}
        <a className={css.starLink} href="https://github.com/Duskriver/dsh-opencode-go"
          target="_blank" rel="noopener noreferrer" title={t('starProjectTitle')}>
          {/* GitHub mark from Simple Icons (CC0). Inline so all supported Hosts share the same icon. */}
          <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true" focusable="false">
            <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
          </svg>
          <span>{t('starProject')}</span>
        </a>
        {tab === 'advanced' && state.failed ? <p className={css.failedNote}>{t('savedFailed')}</p> : null}
      </div>
    </div>
  )
}
