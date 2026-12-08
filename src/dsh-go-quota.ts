/**
 * DSH Go native console: quota, accounts, the subagent pool and model switches.
 * Rendered by the DSH Go app from JSON; no WebView is needed.
 *
 * Boundaries: the plugin never sends an API key back to the app. The key enters
 * once through a v2 text field, is written to the host credential service by
 * the existing GoAccountManager, and is never included in a data snapshot.
 * Account ids are stable non-secret values (the environment account is `legacy`).
 */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-settings'
import { remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import type { GoAccountManager, GoUsageService } from './accounts.ts'
import type { GoModelsService } from './catalog.ts'
import type { OpencodeGoConfig } from './config.ts'
import {
  ACCOUNT_REF_PREFIX,
  accountPlanOf,
  accountRefOf,
  accountsOf,
  GO_PLANS,
  isModelEnabled,
  modelSettingsKey,
  PROFILE_ENTRY_ID,
  type GoModel,
  type GoModelCatalog,
  type GoPlan,
  type GoUsage,
} from './contracts.ts'
import { estimateModelQuota, formatQuotaMultiplier } from './quota-estimate.ts'
import {
  COPY,
  eventBoolean,
  eventString,
  eventStrings,
  formValue,
  hasComponents,
  isScope,
  language,
  noticeStyle,
  planLabel,
  quotaRows,
  quotaTone,
  cleanAccountName,
  scopeKey,
  stripStatus,
  stripText,
  updatedText,
  type AccountRow,
  type Caps,
  type ConsoleData,
  type DshGoBridge,
  type DshGoConsoleOptions,
  type Event,
  type ListRow,
  type Locale,
  type ModelSourceFilter,
  type PoolRow,
  type PoolView,
  type Scope,
  type SelectOption,
  type StripData,
} from './dsh-go-shared.ts'

const QUOTA_TTL_MS = 30_000
const QUOTA_REFRESH_MS = 60_000
const MODEL_TTL_MS = 5 * 60_000
const MODEL_ROWS = 50
const MODEL_PAGE_SIZE = 8
const FORM_PLAN_DEFAULT: GoPlan = 'go'
const V2_COMPONENTS = [
  'tabs', 'keyValue', 'progress', 'text', 'actions', 'select', 'toggle',
  'collapsible', 'form', 'textField', 'options', 'confirm', 'chips', 'callout',
] as const

type PoolStatus = ReturnType<GoAccountManager['subagentPool']>

interface ConsoleState {
  notices: {
    quota: { text: string; tone: 'good' | 'warn' | 'bad' | 'info' }
    accounts: { text: string; tone: 'good' | 'warn' | 'bad' | 'info' }
    pool: { text: string; tone: 'good' | 'warn' | 'bad' | 'info' }
  }
  modelQuery: string
  modelPage: number
  modelSource: ModelSourceFilter
  accountId?: string
  previewId?: string
  form: {
    add: { name: string; key: string; plan: GoPlan; participate: boolean }
    rename: string
    key: string
  }
}

const freshState = (): ConsoleState => ({
  notices: {
    quota: { text: '', tone: 'info' },
    accounts: { text: '', tone: 'info' },
    pool: { text: '', tone: 'info' },
  },
  modelQuery: '',
  modelPage: 0,
  modelSource: 'all',
  form: { add: { name: '', key: '', plan: FORM_PLAN_DEFAULT, participate: false }, rename: '', key: '' },
})

interface QuotaCache {
  usage?: GoUsage
  at: number
  failure?: 'missing' | 'unavailable'
}
interface ModelCache {
  catalog?: GoModelCatalog
  at: number
  error?: string
  loading?: boolean
}
interface Listener { scope: Scope; emit: (data: ConsoleData) => void; locale: Locale }
interface StripListener { scope: Scope; emit: (data: StripData) => void; locale: Locale }

const planOptions = (t: (typeof COPY)[Locale]): SelectOption[] =>
  GO_PLANS.map(plan => ({ label: planLabel(plan), value: plan }))

/** Safe account id: UUIDs are already non-secret; the environment account becomes `legacy`. */
const displayId = (account: { id: string }): string => account.id.startsWith('legacy:') ? 'legacy' : account.id

const toneColor = (tone: 'good' | 'warn' | 'bad' | 'info'): 'green' | 'amber' | 'red' | 'gray' =>
  tone === 'good' ? 'green' : tone === 'bad' ? 'red' : tone === 'warn' ? 'amber' : 'gray'

function modelName(model: GoModel): string {
  return model.name?.trim() || model.id
}

function filteredModels(
  catalog: GoModelCatalog | undefined,
  query: string,
  source: ModelSourceFilter,
): GoModel[] {
  const all = (catalog?.models ?? []).filter(model => !model.configurationMissing)
  const bySource = source === 'all' ? all : all.filter(model => (model.source ?? 'go') === source)
  const needle = query.trim().toLowerCase()
  return needle
    ? bySource.filter(model => model.id.toLowerCase().includes(needle) || modelName(model).toLowerCase().includes(needle))
    : bySource
}

function sourceLabel(model: GoModel, t: (typeof COPY)[Locale]): string {
  if (model.source === 'free') return t.modelFree
  if (model.source === 'go') return t.modelSourceGo
  return ''
}

/**
 * Register the DSH Go native console. The panels are only present when the
 * App's bridge service is available; every other host keeps the existing Web UI.
 */
export function installDshGoConsole(ctx: Context, options: DshGoConsoleOptions): void {
  ctx.inject(['dshGo', 'opencodeGoUsage', 'opencodeGoModels'], ready => {
    const bridge = ready.get('dshGo') as DshGoBridge
    const usage = ready.get('opencodeGoUsage') as GoUsageService
    const models = ready.get('opencodeGoModels') as GoModelsService
    const now = options.now ?? (() => Date.now())
    const listeners = new Set<Listener>()
    const stripListeners = new Set<StripListener>()
    const quotaCache = new Map<string, QuotaCache>()
    const quotaInflight = new Map<string, Promise<void>>()
    let modelCache: ModelCache = { at: 0 }
    let modelInflight: Promise<void> | undefined
    const states = new Map<string, ConsoleState>()
    const stateFor = (scope: Scope): ConsoleState => {
      const key = scopeKey(scope)
      let state = states.get(key)
      if (!state) { state = freshState(); states.set(key, state) }
      return state
    }

    const config = (): OpencodeGoConfig => options.current()

    const sessionRef = (scope: Scope): string | undefined => {
      if (typeof scope.sessionId !== 'string' || scope.sessionId.length === 0) return undefined
      try { return options.accountManager.sessionAccount(scope.sessionId).ref } catch { return undefined }
    }
    const activeRef = (scope: Scope): string => sessionRef(scope) ?? accountRefOf(config())
    const activeScopeLabel = (scope: Scope, locale: Locale): string =>
      sessionRef(scope) ? COPY[locale].scopeSession : COPY[locale].scopeDefault
    const activeScopeHint = (scope: Scope, locale: Locale): string =>
      sessionRef(scope) ? COPY[locale].scopeHintSession : COPY[locale].scopeHintDefault

    const accountForId = (id: string) => accountsOf(config()).find(account => displayId(account) === id)
    const accountForRef = (ref: string) => accountsOf(config()).find(account => account.apiKeyEnv === ref)
    const accountName = (ref: string, locale: Locale): string => {
      const account = accountsOf(config()).find(entry => entry.apiKeyEnv === ref)
      return cleanAccountName(account?.name ?? '') || COPY[locale].defaultAccount
    }

    /** The pool health snapshot; an unconnected manager should not break the whole panel. */
    const poolStatus = (): PoolStatus => {
      try { return options.accountManager.subagentPool() } catch {
        return { accounts: [], eligibleRefs: [], configuredCount: 0, ready: false }
      }
    }

    /** The one-line composer strip: account + 5h/weekly/monthly, cut to 24 chars. */
    const stripPayload = (scope: Scope, locale: Locale): StripData => {
      const t = COPY[locale]
      if (!config().showComposerQuota) return { text: null }
      const cfg = config()
      const accounts = accountsOf(cfg)
      if (accounts.length === 0) return { text: t.stripNoKey, tone: 'warn' }
      const ref = activeRef(scope)
      const account = accounts.find(entry => entry.apiKeyEnv === ref)?.name?.trim() || t.defaultAccount
      const cached = quotaCache.get(ref)
      if (cached?.usage) {
        const tone = cached.failure ? 'warn' : quotaTone(cached.usage)
        return { text: stripText(cached.usage, locale, account), ...(tone ? { tone } : {}) }
      }
      if (cached?.failure === 'missing') return { text: stripStatus(account, t.stripNoKey), tone: 'warn' }
      if (cached?.failure === 'unavailable') return { text: stripStatus(account, t.stripUnavailable), tone: 'warn' }
      return { text: stripStatus(account, t.stripLoading) }
    }

    const previewRef = (scope: Scope): string => {
      const id = stateFor(scope).previewId
      if (id !== undefined) {
        const account = accountForId(id)
        if (account) return account.apiKeyEnv
      }
      return activeRef(scope)
    }

    /** Omit `only` for profile-wide changes; pass a scope for transient UI feedback. */
    const notify = (only?: Scope): void => {
      const key = only ? scopeKey(only) : undefined
      for (const listener of listeners) {
        if (key !== undefined && scopeKey(listener.scope) !== key) continue
        try { listener.emit(build(listener.scope, listener.locale)) } catch { /* one subscriber must not break the rest */ }
      }
      for (const listener of stripListeners) {
        if (key !== undefined && scopeKey(listener.scope) !== key) continue
        try { listener.emit(stripPayload(listener.scope, listener.locale)) } catch { /* one subscriber must not break the rest */ }
      }
    }

    const readQuota = (ref: string, force: boolean): Promise<void> => {
      const cached = quotaCache.get(ref)
      const fresh = cached !== undefined && !force && now() - cached.at < QUOTA_TTL_MS && cached.usage !== undefined
      if (fresh) return Promise.resolve()
      const running = quotaInflight.get(ref)
      if (running) return running
      const task = (async () => {
        try {
          const value = await usage.readAccount(ref)
          quotaCache.set(ref, { usage: value, at: now() })
        } catch (error: unknown) {
          const failure = remoteErrorOf(error)
          const missing = failure?.code === 'opencode-go/usage-unavailable' && failure.details.missingCredential
          const previous = quotaCache.get(ref)
          quotaCache.set(ref, {
            ...(previous?.usage ? { usage: previous.usage } : {}),
            at: previous?.at ?? 0,
            failure: missing ? 'missing' : 'unavailable',
          })
        } finally {
          quotaInflight.delete(ref)
          notify()
        }
      })()
      quotaInflight.set(ref, task)
      return task
    }

    const readModels = (locale: Locale, force: boolean): Promise<void> => {
      if (!force && modelCache.catalog && now() - modelCache.at < MODEL_TTL_MS) return Promise.resolve()
      if (modelInflight) return modelInflight
      modelCache = { ...modelCache, loading: true }
      modelInflight = (async () => {
        try {
          const catalog = await models.read()
          modelCache = { catalog, at: now() }
        } catch {
          modelCache = { ...modelCache, at: now(), error: COPY[locale].unavailable }
        } finally {
          modelInflight = undefined
          notify()
        }
      })()
      return modelInflight
    }

    let quotaTimer: ReturnType<typeof setInterval> | undefined
    const interestedRefs = (): Set<string> => {
      const refs = new Set<string>()
      if (accountsOf(config()).length === 0) return refs
      for (const listener of listeners) {
        refs.add(activeRef(listener.scope))
        refs.add(previewRef(listener.scope))
      }
      if (config().showComposerQuota) for (const listener of stripListeners) refs.add(activeRef(listener.scope))
      return refs
    }
    const refreshInterested = (force = false): void => {
      for (const ref of interestedRefs()) void readQuota(ref, force)
    }
    const syncQuotaTimer = (): void => {
      const subscribed = listeners.size > 0 || stripListeners.size > 0
      if (!subscribed) {
        if (quotaTimer !== undefined) { clearInterval(quotaTimer); quotaTimer = undefined }
        return
      }
      if (quotaTimer !== undefined) return
      quotaTimer = setInterval(() => {
        refreshInterested()
        notify()
      }, QUOTA_REFRESH_MS)
      ;(quotaTimer as { unref?: () => void }).unref?.()
    }
    ready.effect(() => () => {
      if (quotaTimer !== undefined) { clearInterval(quotaTimer); quotaTimer = undefined }
    })

    const accountRows = (scope: Scope, locale: Locale): AccountRow[] => {
      const t = COPY[locale]
      const cfg = config()
      const pool = poolStatus()
      const active = activeRef(scope)
      const preferred = accountRefOf(cfg)
      return accountsOf(cfg).map((account, index) => {
        const ref = account.apiKeyEnv
        const health = pool.accounts.find(row => row.ref === ref)
        const credentialState = health?.state ?? 'unknown'
        const duplicate = health?.duplicateOf !== undefined
        const participate = account.participateInSubagentPool === true
        const excludedDefault = cfg.excludeDefaultFromSubagentPool === true && ref === preferred
        const label = cleanAccountName(account.name) || t.defaultAccount
        const stateLabel = credentialState === 'configured' ? t.accountConfigured
          : credentialState === 'unavailable' ? t.accountMissing : t.accountUnknown
        const poolLabel = duplicate ? t.accountPoolDuplicate
          : excludedDefault ? t.accountPoolDefaultExcluded
            : participate ? t.accountPoolIncluded : t.accountPoolExcluded
        const stateTone: AccountRow['stateTone'] = credentialState === 'configured' ? 'good'
          : credentialState === 'unavailable' ? 'bad' : 'muted'
        const poolTone: AccountRow['poolTone'] = duplicate ? 'warn'
          : excludedDefault ? 'muted'
            : participate ? 'good' : 'muted'
        const legacy = account.id.startsWith('legacy:')
        return {
          id: displayId(account),
          label,
          plan: planLabel(accountPlanOf(account, cfg.goPlan)),
          rank: index + 1,
          active: ref === active,
          isDefault: ref === preferred,
          legacy,
          state: credentialState,
          stateLabel,
          rankLabel: t.accountRank(index + 1),
          roleLabel: `${t.accountRank(index + 1)} · ${ref === active ? t.previewActive : ref === preferred ? t.scopeDefault : t.previewOther}`,
          poolLabel,
          activeLabel: ref === active ? t.previewActive : ref === preferred ? t.scopeDefault : t.previewOther,
          statusLabel: `${stateLabel} · ${poolLabel}`,
          stateTone,
          poolTone,
          note: legacy ? t.accountLegacyHint : t.accountHint,
          removeHint: t.accountRemoveHint(label),
          duplicate,
          participate,
          excludedDefault,
          cooling: pool.coolingRefs?.includes(ref) === true,
        }
      })
    }

    const poolView = (scope: Scope, locale: Locale): PoolView => {
      const t = COPY[locale]
      const cfg = config()
      const pool = poolStatus()
      const rows = accountRows(scope, locale)
      const active = activeRef(scope)
      const eligible = pool.eligibleRefs.length
      const cooling = eligible > 0 && pool.coolingRefs?.length === eligible
      let status: string
      let tone: 'good' | 'warn' | 'bad' | 'info'
      let paused = false
      if (cfg.autoAssignSubagents !== true) {
        status = t.poolStatusOff
        tone = 'info'
      } else if (!pool.ready) {
        status = pool.configuredCount < 2 ? t.poolStatusNeedsAccounts : t.poolStatusNeedsSelection
        tone = 'warn'
        paused = true
      } else if (eligible === 0) {
        status = t.poolStatusNeedsSelection
        tone = 'warn'
      } else if (cooling) {
        status = t.poolStatusCooling
        tone = 'warn'
      } else {
        status = t.poolStatusOn(eligible)
        tone = 'good'
      }
      const poolRows: PoolRow[] = rows.filter(row => !row.legacy).map(row => ({
        id: row.id,
        label: row.label,
        state: row.state,
        duplicate: row.duplicate,
        participate: row.participate,
        excludedDefault: row.excludedDefault,
        cooling: row.cooling,
      }))
      const options = poolRows.map(row => {
        const suffix = row.duplicate ? ` · ${t.poolDuplicate}`
          : row.state === 'unavailable' ? ` · ${t.poolMissing}`
            : row.state === 'unknown' ? ` · ${t.accountUnknown}`
              : row.excludedDefault ? ` · ${t.poolDefaultExcluded}` : ''
        return { label: row.label + suffix, value: row.id }
      })
      return {
        enabled: cfg.autoAssignSubagents === true,
        excludeDefault: cfg.excludeDefaultFromSubagentPool === true,
        ready: pool.ready,
        configuredCount: pool.configuredCount,
        eligibleCount: eligible,
        cooling,
        paused,
        status,
        tone,
        options,
        selected: poolRows.filter(row => row.participate).map(row => row.id),
        rows: poolRows,
      }
    }

    const focusedRow = (scope: Scope, locale: Locale, rows: AccountRow[]): AccountRow | null => {
      const state = stateFor(scope)
      const focused = rows.find(row => row.id === state.accountId)
        ?? rows.find(row => row.active)
        ?? rows[0]
      state.accountId = focused?.id
      return focused ?? null
    }

    const modelData = (scope: Scope, locale: Locale) => {
      const t = COPY[locale]
      const state = stateFor(scope)
      const cfg = config()
      const filtered = filteredModels(modelCache.catalog, state.modelQuery, state.modelSource)
      const pageCount = Math.max(1, Math.ceil(filtered.length / MODEL_PAGE_SIZE))
      const page = Math.min(Math.max(0, state.modelPage), pageCount - 1)
      state.modelPage = page
      const pageModels = filtered.slice(page * MODEL_PAGE_SIZE, (page + 1) * MODEL_PAGE_SIZE)
      const plan = accountPlanOf(accountsOf(cfg).find(account => account.apiKeyEnv === activeRef(scope)), cfg.goPlan)
      const modelOptions: SelectOption[] = pageModels.map(model => {
        const estimate = estimateModelQuota({ model, plan, nowMs: now() })
        const multiplier = estimate?.kind === 'free' ? t.modelFree
          : estimate?.kind === 'go' ? formatQuotaMultiplier(estimate.quotaMultiplier) : ''
        return {
          label: modelName(model),
          value: modelSettingsKey(model),
          description: [
            model.id,
            sourceLabel(model, t),
            model.deprecated ? t.modelDeprecated : '',
            multiplier,
          ].filter(Boolean).join(' · '),
        }
      })
      const modelSelected = pageModels
        .filter(model => isModelEnabled(model, cfg.modelVisibility))
        .map(model => modelSettingsKey(model))
      const legacyModels: ListRow[] = filtered.slice(0, MODEL_ROWS).map(model => ({
        title: modelName(model),
        subtitle: [model.name?.trim() ? model.id : '', sourceLabel(model, t)].filter(Boolean).join(' · ') || undefined,
        trailing: isModelEnabled(model, cfg.modelVisibility) ? (locale === 'zh' ? '开' : 'On') : (locale === 'zh' ? '关' : 'Off'),
      }))
      const modelsNote = !modelCache.catalog
        ? (modelCache.error ? t.unavailable : t.loading)
        : filtered.length === 0
          ? t.noModels
          : t.modelCount(filtered.length)
      const modelSourceOptions: SelectOption[] = [
        { label: t.modelSourceAll, value: 'all' },
        { label: t.modelSourceGo, value: 'go' },
        { label: t.modelSourceFree, value: 'free' },
      ]
      return {
        modelOptions,
        modelSelected,
        modelPageLabel: filtered.length === 0 ? '—' : t.pageLabel(page + 1, pageCount),
        modelQuery: state.modelQuery,
        modelSource: state.modelSource,
        modelSourceOptions,
        models: legacyModels,
        modelsNote,
      }
    }

    function build(scope: Scope, locale: Locale): ConsoleData {
      const t = COPY[locale]
      const state = stateFor(scope)
      const cfg = config()
      const ref = activeRef(scope)
      const accounts = accountsOf(cfg)
      const rows = accountRows(scope, locale)
      const activeRow = rows.find(row => row.active)
      const focused = focusedRow(scope, locale, rows)
      const previewId = state.previewId !== undefined && rows.some(row => row.id === state.previewId)
        ? state.previewId : (activeRow?.id ?? rows[0]?.id ?? '')
      state.previewId = previewId
      const previewAccount = rows.find(row => row.id === previewId)
      const preview = quotaCache.get(previewRef(scope))
      const failure = preview?.failure
      const error = failure === 'missing' ? t.missingCredential : failure === 'unavailable' ? t.unavailable : undefined
      const quota = quotaRows(preview?.usage, locale, now(), error)
      const sessionNotice = scope.sessionId ? (() => {
        try { return options.accountManager.sessionAccount(scope.sessionId).notice } catch { return undefined }
      })() : undefined
      const fallbackNotice = sessionNotice
        ? t.fallbackNotice(accountName(sessionNotice.fromRef, locale), accountName(sessionNotice.toRef, locale))
        : ''
      const quotaNotice = [fallbackNotice, failure ? (error ?? t.unavailable) : state.notices.quota.text || updatedText(preview?.at ?? 0, locale, now())]
        .filter(Boolean).join(' · ')
      const quotaNoticeColor = failure ? 'amber' : state.notices.quota.text ? toneColor(state.notices.quota.tone) : fallbackNotice ? 'amber' : 'gray'
      const accountsNotice = state.notices.accounts.text || (rows.length === 0 ? t.accountsEmptyHint : t.accountsHint)
      const accountsNoticeColor = state.notices.accounts.text ? toneColor(state.notices.accounts.tone) : 'gray'
      const poolNotice = state.notices.pool.text || t.poolEnabledHint
      const poolNoticeColor = state.notices.pool.text ? toneColor(state.notices.pool.tone) : 'gray'
      const accountOptions: SelectOption[] = rows.map(row => ({
        label: t.accountOption(row.label, row.plan),
        value: row.id,
      }))
      const accountRowsView: ListRow[] = rows.length === 0
        ? [{ title: t.noAccounts }]
        : rows.map(row => ({
            title: row.label,
            subtitle: [row.plan, row.rankLabel, row.stateLabel, row.poolLabel].filter(Boolean).join(' · '),
            trailing: row.active ? t.current : row.participate ? t.accountPoolIncluded : '',
          }))
      const modelsData = modelData(scope, locale)
      const renameValue = state.form.rename || (focused && !focused.legacy ? focused.label : '')
      const scopeLabel = activeScopeLabel(scope, locale)
      const scopeHint = activeScopeHint(scope, locale)
      return {
        scopeLabel,
        scopeHint,
        scopeLine: `${scopeLabel} · ${scopeHint}`,
        accountLabel: activeRow?.label ?? t.defaultAccount,
        accountSummary: t.accountOption(activeRow?.label ?? t.defaultAccount, activeRow?.plan ?? planLabel(cfg.goPlan)),
        planLabel: activeRow?.plan ?? planLabel(cfg.goPlan),
        updated: updatedText(preview?.at ?? 0, locale, now()),
        quotaNotice,
        quotaNoticeColor,
        quotaNoticeStyle: noticeStyle(quotaNoticeColor),
        accountsNotice,
        accountsNoticeColor,
        accountsNoticeStyle: noticeStyle(accountsNoticeColor),
        poolNotice,
        poolNoticeColor,
        poolNoticeStyle: noticeStyle(poolNoticeColor),
        accountCount: rows.length,
        quota,
        quotaRows: quota.map(row => ({ title: row.label, subtitle: row.caption, trailing: `${row.percent}%` })),
        previewAccountId: previewId,
        previewAccountLabel: previewAccount?.label ?? t.defaultAccount,
        previewPlanLabel: previewAccount?.plan ?? planLabel(cfg.goPlan),
        previewIsActive: previewId === (activeRow?.id ?? ''),
        previewOptions: rows.map(row => ({ label: t.accountOption(row.label, row.plan), value: row.id })),
        accountOptions,
        selectedAccount: activeRow?.id ?? '',
        focusedAccountId: focused?.id ?? '',
        accountsSummary: rows.length === 0 ? t.noAccounts : t.accountsSummary(rows.length, activeRow?.label ?? t.defaultAccount),
        accounts: accountRowsView,
        accountRows: rows,
        focusedAccount: focused,
        focusedPlan: focused ? accountPlanOf(accounts.find(account => displayId(account) === focused.id), cfg.goPlan) : cfg.goPlan,
        currentPlan: accountPlanOf(accounts.find(account => account.apiKeyEnv === ref), cfg.goPlan),
        autoSwitch: cfg.autoSwitch === true,
        pool: poolView(scope, locale),
        ...modelsData,
        form: {
          add: { ...state.form.add },
          rename: renameValue,
          key: state.form.key,
        },
      }
    }

    const setNotice = (
      scope: Scope,
      domain: 'quota' | 'accounts' | 'pool',
      text: string,
      tone: 'good' | 'warn' | 'bad' | 'info' = 'info',
    ): void => {
      stateFor(scope).notices[domain] = { text, tone }
    }

    /** onChange handlers cannot return a toast on DSH Go; patch the inline notice instead. */
    const patchNotice = (
      scope: Scope,
      domain: 'quota' | 'accounts' | 'pool',
      text: string,
      tone: 'good' | 'warn' | 'bad' | 'info' = 'info',
    ) => {
      setNotice(scope, domain, text, tone)
      const color = toneColor(tone)
      return {
        patch: {
          [`${domain}Notice`]: text,
          [`${domain}NoticeColor`]: color,
          [`${domain}NoticeStyle`]: noticeStyle(color),
        },
      }
    }

    // ---- views -----------------------------------------------------------

    const tabBody = (children: object[]): object => ({ type: 'stack', style: { gap: 'S' }, children })
    const card = (children: object[], kind: 'tinted' | 'surface' = 'surface'): object => ({
      type: 'stack',
      style: { card: kind, padding: 'M', gap: 'S' },
      children,
    })
    const has = (caps: Caps | undefined, name: string): boolean => hasComponents(caps, [name])
    const choice = (
      t: (typeof COPY)[Locale],
      caps: Caps | undefined,
      label: string,
      bind: string,
      options: object,
      action: string,
      multi = false,
    ): object => ({
      type: !multi && has(caps, 'segmented') ? 'segmented' : 'chips',
      label,
      bind,
      ...(multi ? { multi: true } : {}),
      options,
      onChange: action,
    })
    const noticeLine = (field: string, styleField: string): object =>
      ({ type: 'text', text: { $: field }, tone: 'muted', style: { $: styleField } })
    const scopeLine = (): object => ({
      type: 'text',
      text: { $: 'data.scopeLine' },
      spans: [
        { text: { $: 'data.scopeLabel' }, color: 'accent', weight: 'medium' },
        { text: ' · ' },
        { text: { $: 'data.scopeHint' } },
      ],
      tone: 'muted',
      style: { size: 'caption' },
    })

    const quotaTab = (t: (typeof COPY)[Locale], caps: Caps | undefined, session: boolean, count: number): object => {
      if (count === 0) {
        return {
          label: t.quotaTab,
          children: [tabBody([
            ...has(caps, 'emptyState')
              ? [{
                  type: 'emptyState',
                  icon: 'wallet',
                  title: t.quotaEmptyTitle,
                  message: t.quotaEmptyMessage,
                  action: { label: t.refreshView, action: 'refresh-view', icon: 'refresh' },
                }]
              : [
                  { type: 'callout', text: `${t.quotaEmptyTitle} · ${t.quotaEmptyMessage}`, tone: 'info' },
                  { type: 'actions', items: [{ label: t.refreshView, action: 'refresh-view', icon: 'refresh' }] },
                ],
          ])],
        }
      }
      return {
        label: t.quotaTab,
        children: [tabBody([
          card([
            {
              type: 'text',
              text: { $: 'data.accountSummary' },
              spans: [
                { text: { $: 'data.accountLabel' }, weight: 'semibold' },
                { text: '  ' },
                { text: { $: 'data.planLabel' }, color: 'accent', mono: true, background: 'accent' },
              ],
              style: { size: 'body' },
            },
            scopeLine(),
          ], 'tinted'),
          ...count > 1
            ? [{ type: 'select', label: t.previewLabel, bind: 'data.previewAccountId', options: { $: 'data.previewOptions' }, onChange: 'preview-account' }]
            : [],
          card([
            noticeLine('data.quotaNotice', 'data.quotaNoticeStyle'),
            { type: 'progress', label: t.fiveHour, value: { $: 'data.quota.0.percent' }, caption: { $: 'data.quota.0.caption' }, tone: { $: 'data.quota.0.tone' } },
            { type: 'progress', label: t.weekly, value: { $: 'data.quota.1.percent' }, caption: { $: 'data.quota.1.caption' }, tone: { $: 'data.quota.1.tone' } },
            { type: 'progress', label: t.monthly, value: { $: 'data.quota.2.percent' }, caption: { $: 'data.quota.2.caption' }, tone: { $: 'data.quota.2.tone' } },
          ]),
          {
            type: 'actions',
            items: [
              { label: t.refreshQuota, action: 'refresh-quota', icon: 'refresh' },
              ...count > 1
                ? [{ label: session ? t.accountSetSession : t.switchToDefault, action: 'switch-preview', icon: 'account' }]
                : [],
            ],
          },
        ])],
      }
    }

    const accountGroups = (t: (typeof COPY)[Locale]): object[] => [
      {
        label: t.accountRename,
        children: [{
          type: 'form', label: t.accountRename, submit: 'rename-account', submitLabel: t.accountRename, children: [
            { type: 'textField', label: t.accountFormName, bind: 'data.form.rename', required: true, maxLength: 80 },
          ],
        }],
      },
      {
        label: t.accountReplaceKey,
        children: [
          {
            type: 'form', label: t.accountReplaceKey, submit: 'replace-key', submitLabel: t.accountReplaceKey, children: [
              { type: 'textField', label: t.accountFormKey, bind: 'data.form.key', required: true, maxLength: 400, placeholder: t.keyPlaceholder },
            ],
          },
          { type: 'text', text: t.keyWarning, tone: 'muted', style: { size: 'caption' } },
        ],
      },
      {
        label: t.accountRemoveTitle,
        children: [
          { type: 'text', text: { $: 'data.focusedAccount.removeHint' }, tone: 'muted', style: { size: 'caption' } },
          { type: 'confirm', id: 'remove-account', confirmLabel: t.accountRemoveConfirm, cancelLabel: t.cancel },
        ],
      },
    ]

    const accountDetail = (
      t: (typeof COPY)[Locale],
      caps: Caps | undefined,
      session: boolean,
      count: number,
    ): object[] => {
      const identity = has(caps, 'tag')
        ? {
            type: 'row',
            style: { gap: 'S' },
            children: [
              { type: 'tag', text: { $: 'data.focusedAccount.rankLabel' }, tone: 'info' },
              { type: 'tag', text: { $: 'data.focusedAccount.stateLabel' }, tone: { $: 'data.focusedAccount.stateTone' } },
              { type: 'tag', text: { $: 'data.focusedAccount.poolLabel' }, tone: { $: 'data.focusedAccount.poolTone' } },
            ],
          }
        : {
            type: 'keyValue',
            items: [
              [t.role, { $: 'data.focusedAccount.roleLabel' }],
              [t.state, { $: 'data.focusedAccount.statusLabel' }],
            ],
          }
      return [
        { type: 'text', text: t.accountDetails, style: { size: 'subtitle', weight: 'semibold' } },
        identity,
        { type: 'select', label: t.plan, bind: 'data.focusedPlan', options: planOptions(t), onChange: 'set-plan' },
        { type: 'text', text: { $: 'data.focusedAccount.note' }, tone: 'muted', style: { size: 'caption' } },
        {
          type: 'actions',
          items: [
            { label: t.accountSetDefault, action: 'set-default-account', icon: 'star' },
            ...session ? [{ label: t.accountSetSession, action: 'set-session-account', icon: 'account' }] : [],
          ],
        },
        ...count > 1
          ? [{
              type: 'actions',
              items: [
                { label: t.accountMoveUp, action: 'move-account-up' },
                { label: t.accountMoveDown, action: 'move-account-down' },
              ],
            }]
          : [],
        ...has(caps, 'accordion')
          ? [{ type: 'accordion', items: accountGroups(t) }]
          : accountGroups(t).map(group => ({ type: 'collapsible', ...group })),
      ]
    }

    const addAccountForm = (t: (typeof COPY)[Locale], expanded: boolean): object => ({
      type: 'collapsible',
      label: t.addAccount,
      ...(expanded ? { expanded: true } : {}),
      children: [
        {
          type: 'form', label: t.addAccount, submit: 'add-account', submitLabel: t.accountFormSubmit, children: [
            { type: 'textField', label: t.accountFormName, bind: 'data.form.add.name', required: true, maxLength: 80 },
            { type: 'textField', label: t.accountFormKey, bind: 'data.form.add.key', required: true, maxLength: 400, placeholder: t.keyPlaceholder },
            { type: 'select', label: t.accountFormPlan, bind: 'data.form.add.plan', options: planOptions(t) },
            { type: 'toggle', label: t.accountAddParticipate, bind: 'data.form.add.participate' },
          ],
        },
        { type: 'text', text: t.keyWarning, tone: 'muted', style: { size: 'caption' } },
      ],
    })

    const accountsTab = (
      t: (typeof COPY)[Locale],
      caps: Caps | undefined,
      session: boolean,
      count: number,
    ): object => {
      const summary = { type: 'text', text: { $: 'data.accountsSummary' }, style: { size: 'body', weight: 'semibold' } }
      const scope = scopeLine()
      const notice = noticeLine('data.accountsNotice', 'data.accountsNoticeStyle')
      if (count === 0) {
        return {
          label: t.accountsTab,
          children: [tabBody([
            summary,
            scope,
            notice,
            addAccountForm(t, true),
            { type: 'actions', items: [{ label: t.refreshView, action: 'refresh-view', icon: 'refresh' }] },
          ])],
        }
      }
      return {
        label: t.accountsTab,
        children: [tabBody([
          card([
            summary,
            scope,
            notice,
            { type: 'toggle', label: t.autoSwitch, bind: 'data.autoSwitch', onChange: 'auto-switch' },
            addAccountForm(t, false),
          ]),
          ...has(caps, 'divider') ? [{ type: 'divider' }] : [],
          card([
            { type: 'select', label: t.editAccount, bind: 'data.focusedAccountId', options: { $: 'data.accountOptions' }, onChange: 'focus-account' },
            ...accountDetail(t, caps, session, count),
          ]),
        ])],
      }
    }

    const poolTab = (t: (typeof COPY)[Locale]): object => ({
      label: t.poolTab,
      children: [tabBody([
        card([
          { type: 'toggle', label: t.poolEnabled, bind: 'data.pool.enabled', onChange: 'set-auto-assign' },
          { type: 'toggle', label: t.poolExcludeDefault, bind: 'data.pool.excludeDefault', onChange: 'set-exclude-default' },
          { type: 'callout', text: { $: 'data.pool.status' }, tone: { $: 'data.pool.tone' } },
        ]),
        card([
          { type: 'chips', label: t.poolParticipate, bind: 'data.pool.selected', multi: true,
            options: { $: 'data.pool.options' }, onChange: 'set-pool-participation' },
          { type: 'actions', items: [
            { label: t.poolSelectAll, action: 'pool-select-all' },
            { label: t.poolClear, action: 'pool-clear' },
          ] },
          noticeLine('data.poolNotice', 'data.poolNoticeStyle'),
        ]),
      ])],
    })

    const modelsTab = (t: (typeof COPY)[Locale], caps: Caps | undefined): object => ({
      label: t.modelsTab,
      children: [tabBody([
        choice(t, caps, t.modelSource, 'data.modelSource', { $: 'data.modelSourceOptions' }, 'model-source'),
        card([
          { type: 'textField', label: t.searchModels, bind: 'data.modelQuery', onChange: 'model-search', placeholder: t.searchPlaceholder },
          { type: 'options', id: 'models-toggle', multi: true, options: { $: 'data.modelOptions' }, selected: { $: 'data.modelSelected' } },
          { type: 'text', text: { $: 'data.modelPageLabel' }, tone: 'muted', style: { size: 'caption' } },
          { type: 'actions', items: [
            { label: t.prevPage, action: 'models-prev' },
            { label: t.nextPage, action: 'models-next' },
          ] },
          { type: 'text', text: { $: 'data.modelsNote' }, tone: 'muted', style: { size: 'caption' } },
        ]),
        { type: 'actions', items: [
          { label: t.enableFiltered, action: 'models-all-on' },
          { label: t.disableFiltered, action: 'models-all-off' },
          { label: t.refreshModels, action: 'refresh-models', icon: 'refresh' },
        ] },
      ])],
    })

    const consoleV2 = (caps: Caps | undefined, session: boolean, count: number): object => {
      const t = COPY[language(caps?.locale)]
      return {
        v: 2, type: 'tabs', accent: 'app',
        items: [quotaTab(t, caps, session, count), accountsTab(t, caps, session, count), poolTab(t), modelsTab(t, caps)],
      }
    }

    const accountsV2 = (caps: Caps | undefined, session: boolean, count: number): object => {
      const t = COPY[language(caps?.locale)]
      return { v: 2, type: 'tabs', accent: 'app', items: [accountsTab(t, caps, session, count), poolTab(t)] }
    }

    const consoleV1 = (caps?: Caps): object => {
      const t = COPY[language(caps?.locale)]
      return {
        type: 'stack',
        children: [
          { type: 'keyValue', items: [
            [t.accounts, { $: 'data.accountLabel' }],
            [t.plan, { $: 'data.planLabel' }],
            [t.currentAccount, { $: 'data.scopeLabel' }],
            [t.updated, { $: 'data.updated' }],
          ] },
          { type: 'list', items: { $: 'data.quotaRows' } },
          { type: 'text', text: { $: 'data.quotaNotice' }, tone: 'muted' },
          { type: 'text', text: t.accounts, tone: 'muted' },
          { type: 'list', items: { $: 'data.accounts' } },
          { type: 'text', text: t.models, tone: 'muted' },
          { type: 'list', items: { $: 'data.models' } },
          { type: 'actions', items: [{ label: t.refreshQuota, action: 'refresh-quota', icon: 'refresh' }] },
        ],
      }
    }

    const accountsV1 = (caps?: Caps): object => {
      const t = COPY[language(caps?.locale)]
      return {
        type: 'stack',
        children: [
          { type: 'text', text: t.accounts, tone: 'muted' },
          { type: 'list', items: { $: 'data.accounts' } },
          { type: 'text', text: t.poolTitle, tone: 'muted' },
          { type: 'text', text: { $: 'data.pool.status' } },
          { type: 'text', text: { $: 'data.accountsNotice' }, tone: 'muted' },
        ],
      }
    }

    const canV2 = (caps?: Caps): boolean => hasComponents(caps, V2_COMPONENTS)
    const viewFor = (
      v2: (caps: Caps | undefined, session: boolean, count: number) => object,
      v1: (caps?: Caps) => object,
    ) => (scope: unknown, caps?: Caps) => {
      const session = isScope(scope) && typeof scope.sessionId === 'string' && scope.sessionId.length > 0
      return canV2(caps) ? v2(caps, session, accountsOf(config()).length) : v1(caps)
    }

    // ---- actions ---------------------------------------------------------

    const writePool = async (ids: readonly string[]): Promise<'applied' | 'rejected' | 'unknown'> => {
      const cfg = config()
      const stored = cfg.accounts
      if (!stored || stored.length === 0) return 'rejected'
      const selected = new Set(ids)
      const pool = poolStatus()
      const duplicate = pool.accounts.some(row => {
        if (row.duplicateOf === undefined) return false
        const account = accountForRef(row.ref)
        return account !== undefined && selected.has(displayId(account))
      })
      if (duplicate) return 'rejected'
      const next = stored.map(account => ({
        ...account,
        participateInSubagentPool: selected.has(displayId(account)),
      }))
      return options.accountManager.updateProfile({ accounts: next })
    }

    const poolEligibleIds = (): string[] => {
      const cfg = config()
      const pool = poolStatus()
      return pool.accounts
        .filter(row => row.state === 'configured' && row.duplicateOf === undefined
          && !(cfg.excludeDefaultFromSubagentPool === true && row.ref === accountRefOf(cfg)))
        .map(row => accountForRef(row.ref))
        .filter((account): account is NonNullable<typeof account> => account !== undefined)
        .map(account => displayId(account))
    }

    const removeFocused = (scope: Scope, event: Event, locale: Locale) => {
      const t = COPY[locale]
      const normalized: Scope = isScope(scope) ? scope : {}
      const state = stateFor(normalized)
      const confirmed = (event.value as { confirmed?: unknown } | undefined)?.confirmed === true
      if (!confirmed) return undefined
      const account = accountForId(state.accountId ?? '')
      if (!account || account.id.startsWith('legacy:')) return patchNotice(normalized, 'accounts', t.removeFailed, 'bad')
      return {
        pending: { label: locale === 'zh' ? '正在删除账号…' : 'Removing account…', timeoutMs: 20_000 },
        result: async () => {
          const status = await options.accountManager.execute({ kind: 'remove', ref: account.apiKeyEnv })
          if (status === 'applied') {
            state.accountId = undefined
            state.previewId = undefined
            state.form.rename = ''
            state.form.key = ''
            const remaining = accountsOf(config()).filter(entry => entry.apiKeyEnv !== account.apiKeyEnv)
            const nextFocused = remaining.find(entry => entry.apiKeyEnv === activeRef(normalized)) ?? remaining[0]
            const nextRename = nextFocused && !nextFocused.id.startsWith('legacy:')
              ? (cleanAccountName(nextFocused.name) || COPY[locale].defaultAccount)
              : ''
            setNotice(normalized, 'accounts', t.removed, 'good')
            notify()
            void readQuota(activeRef(normalized), true)
            syncQuotaTimer()
            return [
              {
                type: 'patch',
                data: {
                  form: { rename: nextRename, key: '' },
                  accountsNotice: t.removed,
                  accountsNoticeColor: 'green',
                  accountsNoticeStyle: noticeStyle('green'),
                },
              },
              { type: 'toast', text: t.removed },
            ]
          }
          setNotice(normalized, 'accounts', t.removeFailed, 'bad')
          notify()
          return patchNotice(normalized, 'accounts', t.removeFailed, 'bad')
        },
      }
    }

    const actions: Record<string, (scope: unknown, event: Event) => unknown> = {
      'refresh-quota': (scope, event) => {
        const normalized: Scope = isScope(scope) ? scope : {}
        void readQuota(activeRef(normalized), true)
        void readQuota(previewRef(normalized), true)
        // `refresh` re-reads the view as well as the data, so a 0/1/multi
        // account layout change lands on this very tap.
        return { refresh: true, toast: COPY[language(event.locale)].refreshStarted }
      },
      'refresh-view': () => ({ refresh: true }),
      'refresh-models': (_scope, event) => {
        void readModels(language(event.locale), true)
        return { toast: COPY[language(event.locale)].refreshStarted }
      },
      'preview-account': (scope, event) => {
        const normalized: Scope = isScope(scope) ? scope : {}
        const state = stateFor(normalized)
        const id = eventString(event, 'value')
        if (id && !accountForId(id)) return undefined
        state.previewId = id || undefined
        state.notices.quota = { text: '', tone: 'info' }
        const ref = previewRef(normalized)
        void readQuota(ref, false)
        notify(normalized)
        return undefined
      },
      'focus-account': (scope, event) => {
        const normalized: Scope = isScope(scope) ? scope : {}
        const state = stateFor(normalized)
        const id = eventString(event, 'id') || eventString(event, 'value')
        const account = id ? accountForId(id) : undefined
        if (!account) return undefined
        const locale = language(event.locale)
        const cfg = config()
        state.accountId = displayId(account)
        state.form.rename = cleanAccountName(account.name) || COPY[locale].defaultAccount
        state.form.key = ''
        state.notices.accounts = { text: '', tone: 'info' }
        notify(normalized)
        // The app keeps a local draft for `data.form.rename`; patch it too or
        // the previous account's name survives the switch.
        return {
          patch: {
            focusedAccountId: displayId(account),
            focusedPlan: accountPlanOf(account, cfg.goPlan),
            accountsNotice: COPY[locale].accountsHint,
            accountsNoticeColor: 'gray',
            accountsNoticeStyle: noticeStyle('gray'),
            form: { rename: state.form.rename, key: '' },
          },
        }
      },
      'switch-account': async (scope, event) => {
        const normalized: Scope = isScope(scope) ? scope : {}
        const state = stateFor(normalized)
        const locale = language(event.locale)
        const t = COPY[locale]
        const account = accountForId(eventString(event, 'value'))
        if (!account) return patchNotice(normalized, 'quota', t.switchFailed, 'bad')
        try {
          if (typeof normalized.sessionId === 'string' && normalized.sessionId.length > 0) {
            options.accountManager.selectSession(normalized.sessionId, account.apiKeyEnv)
          } else {
            const status = await options.accountManager.execute({ kind: 'select', ref: account.apiKeyEnv })
            if (status !== 'applied') return patchNotice(normalized, 'quota', t.switchFailed, 'bad')
          }
          state.accountId = displayId(account)
          state.previewId = displayId(account)
          setNotice(normalized, 'quota', t.switched, 'good')
          notify()
          void readQuota(activeRef(normalized), true)
          syncQuotaTimer()
          return patchNotice(normalized, 'quota', t.switched, 'good')
        } catch { return patchNotice(normalized, 'quota', t.switchFailed, 'bad') }
      },
      'switch-preview': async (scope, event) => {
        const normalized: Scope = isScope(scope) ? scope : {}
        const state = stateFor(normalized)
        const locale = language(event.locale)
        const t = COPY[locale]
        const account = accountForId(state.previewId ?? '')
        if (!account) return { toast: t.switchFailed }
        const active = accountsOf(config()).find(entry => entry.apiKeyEnv === activeRef(normalized))
        if (active && displayId(active) === displayId(account)) return { toast: t.alreadyCurrent }
        try {
          if (typeof normalized.sessionId === 'string' && normalized.sessionId.length > 0) {
            options.accountManager.selectSession(normalized.sessionId, account.apiKeyEnv)
          } else {
            const status = await options.accountManager.execute({ kind: 'select', ref: account.apiKeyEnv })
            if (status !== 'applied') return { toast: t.switchFailed }
          }
          state.accountId = displayId(account)
          state.previewId = displayId(account)
          setNotice(normalized, 'quota', t.switched, 'good')
          notify()
          void readQuota(activeRef(normalized), true)
          syncQuotaTimer()
          return { toast: t.switched }
        } catch { return { toast: t.switchFailed } }
      },
      'set-default-account': async (scope, event) => {
        const normalized: Scope = isScope(scope) ? scope : {}
        const state = stateFor(normalized)
        const locale = language(event.locale)
        const t = COPY[locale]
        const account = accountForId(state.accountId ?? '')
        if (!account) return { toast: t.switchFailed }
        const status = await options.accountManager.execute({ kind: 'select', ref: account.apiKeyEnv })
        if (status === 'applied') {
          state.accountId = displayId(account)
          state.previewId = displayId(account)
          setNotice(normalized, 'accounts', t.switched, 'good')
          notify()
          void readQuota(activeRef(normalized), true)
          syncQuotaTimer()
          return { toast: t.switched }
        }
        return { toast: t.switchFailed }
      },
      'set-session-account': (scope, event) => {
        const normalized: Scope = isScope(scope) ? scope : {}
        const state = stateFor(normalized)
        const locale = language(event.locale)
        const t = COPY[locale]
        if (typeof normalized.sessionId !== 'string' || normalized.sessionId.length === 0) {
          return { toast: t.scopeHintDefault }
        }
        const account = accountForId(state.accountId ?? '')
        if (!account) return { toast: t.switchFailed }
        options.accountManager.selectSession(normalized.sessionId, account.apiKeyEnv)
        state.accountId = displayId(account)
        state.previewId = displayId(account)
        setNotice(normalized, 'accounts', t.switched, 'good')
        notify(normalized)
        void readQuota(activeRef(normalized), true)
        syncQuotaTimer()
        return { toast: t.switched }
      },
      'set-plan': async (scope, event) => {
        const normalized: Scope = isScope(scope) ? scope : {}
        const state = stateFor(normalized)
        const locale = language(event.locale)
        const t = COPY[locale]
        const plan = eventString(event, 'value') as GoPlan
        if (!GO_PLANS.includes(plan)) return patchNotice(normalized, 'accounts', t.planFailed, 'bad')
        const focused = accountForId(state.accountId ?? '')
        const ref = focused?.apiKeyEnv ?? activeRef(normalized)
        const status = await options.accountManager.execute({ kind: 'set-plan', ref, plan })
        setNotice(normalized, 'accounts', status === 'applied' ? t.planChanged : t.planFailed, status === 'applied' ? 'good' : 'bad')
        notify()
        return patchNotice(normalized, 'accounts', status === 'applied' ? t.planChanged : t.planFailed, status === 'applied' ? 'good' : 'bad')
      },
      'set-account-plan': async (scope, event) => {
        const normalized: Scope = isScope(scope) ? scope : {}
        const state = stateFor(normalized)
        const locale = language(event.locale)
        const t = COPY[locale]
        const plan = eventString(event, 'value') as GoPlan
        const account = accountForId(state.accountId ?? '')
        if (!account || !GO_PLANS.includes(plan)) return { toast: t.planFailed }
        const status = await options.accountManager.execute({ kind: 'set-plan', ref: account.apiKeyEnv, plan })
        setNotice(normalized, 'accounts', status === 'applied' ? t.planChanged : t.planFailed, status === 'applied' ? 'good' : 'bad')
        notify()
        return { toast: status === 'applied' ? t.planChanged : t.planFailed }
      },
      'auto-switch': async (scope, event) => {
        const normalized: Scope = isScope(scope) ? scope : {}
        const locale = language(event.locale)
        const t = COPY[locale]
        const value = eventBoolean(event)
        if (value === undefined) return patchNotice(normalized, 'accounts', t.autoFailed, 'bad')
        const status = await options.accountManager.execute({ kind: 'auto-switch', value })
        setNotice(normalized, 'accounts', status === 'applied' ? t.autoChanged : t.autoFailed, status === 'applied' ? 'good' : 'bad')
        notify()
        return patchNotice(normalized, 'accounts', status === 'applied' ? t.autoChanged : t.autoFailed, status === 'applied' ? 'good' : 'bad')
      },
      'set-auto-assign': async (scope, event) => {
        const normalized: Scope = isScope(scope) ? scope : {}
        const locale = language(event.locale)
        const t = COPY[locale]
        const value = eventBoolean(event)
        if (value === undefined) return patchNotice(normalized, 'pool', t.poolChangeFailed, 'bad')
        if (value) {
          const pool = poolStatus()
          let message = ''
          if (pool.configuredCount < 2) message = t.poolStatusNeedsAccounts
          else if (pool.eligibleRefs.length === 0) {
            // Web parity: turning the switch on with nothing checked selects
            // every eligible account in the same step.
            const ids = poolEligibleIds()
            if (ids.length === 0 || await writePool(ids) !== 'applied') message = t.poolStatusNeedsSelection
          }
          if (message) {
            setNotice(normalized, 'pool', message, 'warn')
            notify()
            return {
              patch: {
                pool: { enabled: false },
                poolNotice: message,
                poolNoticeColor: 'amber',
                poolNoticeStyle: noticeStyle('amber'),
              },
            }
          }
        }
        const status = await options.accountManager.execute({ kind: 'set-auto-assign-subagents', value })
        if (status !== 'applied') {
          setNotice(normalized, 'pool', t.poolChangeFailed, 'bad')
          notify()
          return {
            patch: {
              pool: { enabled: !value },
              poolNotice: t.poolChangeFailed,
              poolNoticeColor: 'red',
              poolNoticeStyle: noticeStyle('red'),
            },
          }
        }
        setNotice(normalized, 'pool', t.poolChanged, 'good')
        notify()
        return patchNotice(normalized, 'pool', t.poolChanged, 'good')
      },
      'set-exclude-default': async (scope, event) => {
        const normalized: Scope = isScope(scope) ? scope : {}
        const locale = language(event.locale)
        const t = COPY[locale]
        const value = eventBoolean(event)
        if (value === undefined) return patchNotice(normalized, 'pool', t.poolChangeFailed, 'bad')
        const status = await options.accountManager.execute({ kind: 'set-exclude-default-from-subagent-pool', value })
        setNotice(normalized, 'pool', status === 'applied' ? t.poolChanged : t.poolChangeFailed, status === 'applied' ? 'good' : 'bad')
        notify()
        return patchNotice(normalized, 'pool', status === 'applied' ? t.poolChanged : t.poolChangeFailed, status === 'applied' ? 'good' : 'bad')
      },
      'set-pool-participation': async (scope, event) => {
        const normalized: Scope = isScope(scope) ? scope : {}
        const locale = language(event.locale)
        const t = COPY[locale]
        const ids = eventStrings(event)
        const status = await writePool(ids)
        setNotice(normalized, 'pool', status === 'applied' ? t.poolChanged : t.poolChangeFailed, status === 'applied' ? 'good' : 'bad')
        notify()
        return patchNotice(normalized, 'pool', status === 'applied' ? t.poolChanged : t.poolChangeFailed, status === 'applied' ? 'good' : 'bad')
      },
      'pool-select-all': async (scope, event) => {
        const normalized: Scope = isScope(scope) ? scope : {}
        const locale = language(event.locale)
        const t = COPY[locale]
        const status = await writePool(poolEligibleIds())
        setNotice(normalized, 'pool', status === 'applied' ? t.poolChanged : t.poolChangeFailed, status === 'applied' ? 'good' : 'bad')
        notify()
        return { toast: status === 'applied' ? t.poolChanged : t.poolChangeFailed }
      },
      'pool-clear': async (scope, event) => {
        const normalized: Scope = isScope(scope) ? scope : {}
        const locale = language(event.locale)
        const t = COPY[locale]
        const status = await writePool([])
        setNotice(normalized, 'pool', status === 'applied' ? t.poolChanged : t.poolChangeFailed, status === 'applied' ? 'good' : 'bad')
        notify()
        return { toast: status === 'applied' ? t.poolChanged : t.poolChangeFailed }
      },
      'model-search': (scope, event) => {
        const normalized: Scope = isScope(scope) ? scope : {}
        const state = stateFor(normalized)
        state.modelQuery = eventString(event, 'value')
        state.modelPage = 0
        notify(normalized)
        return undefined
      },
      'model-source': (scope, event) => {
        const normalized: Scope = isScope(scope) ? scope : {}
        const state = stateFor(normalized)
        const value = eventString(event, 'value')
        if (value === 'all' || value === 'go' || value === 'free') {
          state.modelSource = value
          state.modelPage = 0
          notify(normalized)
        }
        return undefined
      },
      'models-prev': (scope) => {
        const normalized: Scope = isScope(scope) ? scope : {}
        const state = stateFor(normalized)
        const pageCount = Math.max(1, Math.ceil(filteredModels(modelCache.catalog, state.modelQuery, state.modelSource).length / MODEL_PAGE_SIZE))
        state.modelPage = Math.max(0, Math.min(pageCount - 1, state.modelPage - 1))
        notify(normalized)
        return undefined
      },
      'models-next': (scope) => {
        const normalized: Scope = isScope(scope) ? scope : {}
        const state = stateFor(normalized)
        const pageCount = Math.max(1, Math.ceil(filteredModels(modelCache.catalog, state.modelQuery, state.modelSource).length / MODEL_PAGE_SIZE))
        state.modelPage = Math.max(0, Math.min(pageCount - 1, state.modelPage + 1))
        notify(normalized)
        return undefined
      },
      'models-toggle': async (scope, event) => {
        const normalized: Scope = isScope(scope) ? scope : {}
        const state = stateFor(normalized)
        const locale = language(event.locale)
        const t = COPY[locale]
        const payload = event.value as { values?: unknown } | undefined
        const selected = new Set(Array.isArray(payload?.values) ? payload.values.filter((value): value is string => typeof value === 'string') : [])
        const cfg = config()
        const filtered = filteredModels(modelCache.catalog, state.modelQuery, state.modelSource)
        const pageCount = Math.max(1, Math.ceil(filtered.length / MODEL_PAGE_SIZE))
        const page = Math.min(Math.max(0, state.modelPage), pageCount - 1)
        const pageModels = filtered.slice(page * MODEL_PAGE_SIZE, (page + 1) * MODEL_PAGE_SIZE)
        const next = { ...(cfg.modelVisibility ?? {}) }
        for (const model of pageModels) next[modelSettingsKey(model)] = selected.has(modelSettingsKey(model))
        const status = await options.accountManager.updateProfile({ modelVisibility: next })
        notify()
        return { toast: status === 'applied' ? t.toggled : t.toggleFailed }
      },
      'models-all-on': async (scope, event) => {
        const normalized: Scope = isScope(scope) ? scope : {}
        const state = stateFor(normalized)
        const locale = language(event.locale)
        const t = COPY[locale]
        const cfg = config()
        const next = { ...(cfg.modelVisibility ?? {}) }
        for (const model of filteredModels(modelCache.catalog, state.modelQuery, state.modelSource)) {
          next[modelSettingsKey(model)] = true
        }
        const status = await options.accountManager.updateProfile({ modelVisibility: next })
        notify()
        return { toast: status === 'applied' ? t.allUpdated : t.toggleFailed }
      },
      'models-all-off': async (scope, event) => {
        const normalized: Scope = isScope(scope) ? scope : {}
        const state = stateFor(normalized)
        const locale = language(event.locale)
        const t = COPY[locale]
        const cfg = config()
        const next = { ...(cfg.modelVisibility ?? {}) }
        for (const model of filteredModels(modelCache.catalog, state.modelQuery, state.modelSource)) {
          next[modelSettingsKey(model)] = false
        }
        const status = await options.accountManager.updateProfile({ modelVisibility: next })
        notify()
        return { toast: status === 'applied' ? t.allUpdated : t.toggleFailed }
      },
      'move-account-up': async (scope, event) => {
        const normalized: Scope = isScope(scope) ? scope : {}
        const state = stateFor(normalized)
        const locale = language(event.locale)
        const t = COPY[locale]
        const account = accountForId(state.accountId ?? '')
        if (!account) return { toast: t.accountMoveFailed }
        const accounts = accountsOf(config())
        const from = accounts.findIndex(entry => entry.apiKeyEnv === account.apiKeyEnv)
        if (from <= 0) return { toast: t.moveTop }
        const status = await options.accountManager.execute({ kind: 'move', ref: account.apiKeyEnv, toIndex: from - 1 })
        setNotice(normalized, 'accounts', status === 'applied' ? t.accountMoved : t.accountMoveFailed, status === 'applied' ? 'good' : 'bad')
        notify()
        return { toast: status === 'applied' ? t.accountMoved : t.accountMoveFailed }
      },
      'move-account-down': async (scope, event) => {
        const normalized: Scope = isScope(scope) ? scope : {}
        const state = stateFor(normalized)
        const locale = language(event.locale)
        const t = COPY[locale]
        const account = accountForId(state.accountId ?? '')
        if (!account) return { toast: t.accountMoveFailed }
        const accounts = accountsOf(config())
        const from = accounts.findIndex(entry => entry.apiKeyEnv === account.apiKeyEnv)
        if (from < 0) return { toast: t.accountMoveFailed }
        if (from >= accounts.length - 1) return { toast: t.moveBottom }
        const status = await options.accountManager.execute({ kind: 'move', ref: account.apiKeyEnv, toIndex: from + 1 })
        setNotice(normalized, 'accounts', status === 'applied' ? t.accountMoved : t.accountMoveFailed, status === 'applied' ? 'good' : 'bad')
        notify()
        return { toast: status === 'applied' ? t.accountMoved : t.accountMoveFailed }
      },
      'rename-account': async (scope, event) => {
        const normalized: Scope = isScope(scope) ? scope : {}
        const state = stateFor(normalized)
        const locale = language(event.locale)
        const t = COPY[locale]
        const payload = event.value as { values?: unknown } | undefined
        const name = formValue(payload?.values, 'rename')
        const account = accountForId(state.accountId ?? '')
        if (!account || account.id.startsWith('legacy:') || typeof name !== 'string' || name.trim().length === 0 || name.trim().length > 80) {
          return { toast: t.accountRenameFailed }
        }
        const status = await options.accountManager.execute({ kind: 'rename', ref: account.apiKeyEnv, name: name.trim() })
        if (status === 'applied') {
          state.form.rename = name.trim()
          setNotice(normalized, 'accounts', t.accountRenamed, 'good')
        } else setNotice(normalized, 'accounts', t.accountRenameFailed, 'bad')
        notify()
        return { toast: status === 'applied' ? t.accountRenamed : t.accountRenameFailed }
      },
      'replace-key': (scope, event) => {
        const normalized: Scope = isScope(scope) ? scope : {}
        const state = stateFor(normalized)
        const locale = language(event.locale)
        const t = COPY[locale]
        const payload = event.value as { values?: unknown } | undefined
        const key = formValue(payload?.values, 'key')
        const account = accountForId(state.accountId ?? '')
        return {
          pending: { label: locale === 'zh' ? '正在更新 Key…' : 'Updating key…', timeoutMs: 20_000 },
          result: async () => {
            if (!account || account.id.startsWith('legacy:') || typeof key !== 'string' || key.trim().length === 0 || key.length > 400) {
              setNotice(normalized, 'accounts', t.accountKeyReplaceFailed, 'bad')
              notify()
              return patchNotice(normalized, 'accounts', t.accountKeyReplaceFailed, 'bad')
            }
            const status = await options.accountManager.execute({ kind: 'replace-key', ref: account.apiKeyEnv, key: key.trim() })
            if (status === 'applied') {
              state.form.key = ''
              setNotice(normalized, 'accounts', t.accountKeyReplaced, 'good')
              notify()
              return { toast: t.accountKeyReplaced }
            }
            setNotice(normalized, 'accounts', t.accountKeyReplaceFailed, 'bad')
            notify()
            return patchNotice(normalized, 'accounts', t.accountKeyReplaceFailed, 'bad')
          },
        }
      },
      'add-account': (scope, event) => {
        const normalized: Scope = isScope(scope) ? scope : {}
        const state = stateFor(normalized)
        const payload = event.value as { values?: unknown } | undefined
        const values = payload?.values
        const locale = language(event.locale)
        const t = COPY[locale]
        const before = accountsOf(config()).length
        const name = formValue(values, 'add.name')
        const key = formValue(values, 'add.key')
        const plan = formValue(values, 'add.plan') ?? FORM_PLAN_DEFAULT
        const participate = formValue(values, 'add.participate') === true
        return {
          pending: { label: locale === 'zh' ? '正在添加账号…' : 'Adding account…', timeoutMs: 20_000 },
          result: async () => {
            if (typeof name !== 'string' || name.trim().length === 0 || name.trim().length > 80
              || typeof key !== 'string' || key.trim().length === 0 || key.length > 400
              || typeof plan !== 'string' || !GO_PLANS.includes(plan as GoPlan)) {
              setNotice(normalized, 'accounts', t.addFailed, 'bad')
              notify()
              return {
                patch: {
                  accountsNotice: t.addFailed,
                  accountsNoticeColor: 'red',
                  accountsNoticeStyle: noticeStyle('red'),
                  form: { add: { key: '' } },
                },
              }
            }
            const id = randomUUID().replaceAll('-', '')
            const status = await options.accountManager.execute({ kind: 'add', id, name: name.trim(), key: key.trim(), plan: plan as GoPlan })
            if (status === 'applied') {
              if (participate) {
                await options.accountManager.execute({
                  kind: 'set-subagent-pool-participation',
                  ref: ACCOUNT_REF_PREFIX + id.toUpperCase(),
                  value: true,
                }).catch(() => 'unknown')
              }
              state.form.add = { name: '', key: '', plan: FORM_PLAN_DEFAULT, participate: false }
              const message = before === 0 ? t.addedRefresh : before === 1 ? t.addedRefreshMulti : t.addedSelect
              setNotice(normalized, 'accounts', message, 'good')
              notify()
              void readQuota(activeRef(normalized), true)
              void readQuota(previewRef(normalized), true)
              syncQuotaTimer()
              return [
                {
                  type: 'patch',
                  data: {
                    form: { add: { name: '', key: '', plan: FORM_PLAN_DEFAULT, participate: false } },
                    accountsNotice: message,
                    accountsNoticeColor: 'green',
                    accountsNoticeStyle: noticeStyle('green'),
                  },
                },
                { type: 'toast', text: t.added },
              ]
            }
            setNotice(normalized, 'accounts', t.addFailed, 'bad')
            notify()
            return {
              patch: {
                accountsNotice: t.addFailed,
                accountsNoticeColor: 'red',
                accountsNoticeStyle: noticeStyle('red'),
                form: { add: { key: '' } },
              },
            }
          },
        }
      },
      'remove-account': (scope, event) => removeFocused(isScope(scope) ? scope : {}, event, language(event.locale)),
      'remove-current': (scope, event) => {
        const normalized: Scope = isScope(scope) ? scope : {}
        const state = stateFor(normalized)
        const active = accountsOf(config()).find(account => account.apiKeyEnv === activeRef(normalized))
        state.accountId = active ? displayId(active) : undefined
        return removeFocused(normalized, event, language(event.locale))
      },
    }

    const data = (scope: unknown, emit: (data: ConsoleData) => void, caps?: Caps): (() => void) => {
      const normalized: Scope = isScope(scope) ? scope : {}
      const locale = language(caps?.locale)
      const key = scopeKey(normalized)
      const first = ![...listeners].some(listener => scopeKey(listener.scope) === key)
      const push = (): void => {
        try { emit(build(normalized, locale)) } catch { /* one failed snapshot must not break the subscription */ }
      }
      const listener: Listener = { scope: normalized, emit, locale }
      listeners.add(listener)
      if (first) {
        // Each fresh panel starts on the scope's current account, not the last
        // account edited in a previous session, and drops stale feedback.
        states.set(key, freshState())
      }
      syncQuotaTimer()
      push()
      if (accountsOf(config()).length > 0) {
        void readQuota(activeRef(normalized), false)
        void readQuota(previewRef(normalized), false)
      }
      void readModels(locale, false)
      return () => {
        listeners.delete(listener)
        if (![...listeners].some(entry => scopeKey(entry.scope) === key)) states.delete(key)
        syncQuotaTimer()
      }
    }

    bridge.panel('go-console', {
      view: viewFor(consoleV2, consoleV1),
      data,
      actions,
    })
    bridge.panel('go-accounts', {
      view: viewFor(accountsV2, accountsV1),
      data,
      actions,
    })

    if (typeof bridge.strip === 'function') {
      bridge.strip('go-quota', (scope, emit, caps) => {
        const normalized: Scope = isScope(scope) ? scope : {}
        const locale = language(caps?.locale)
        if (!config().showComposerQuota) {
          emit({ text: null })
          return () => {}
        }
        const listener: StripListener = { scope: normalized, emit, locale }
        stripListeners.add(listener)
        try { emit(stripPayload(normalized, locale)) } catch { /* one failed snapshot must not break the subscription */ }
        syncQuotaTimer()
        if (accountsOf(config()).length > 0) void readQuota(activeRef(normalized), false)
        return () => { stripListeners.delete(listener); syncQuotaTimer() }
      })
    }

    ctx.inject(['settings'], settingsCtx => {
      settingsCtx.on('settings/document-updated', ns => {
        if (ns !== PROFILE_ENTRY_ID) return
        notify()
        syncQuotaTimer()
        refreshInterested()
      })
    })
  })
}
