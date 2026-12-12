import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-settings'
import { remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import type { GoAccountManager, GoUsageService } from '../accounts/index.ts'
import type { GoModelsService } from '../llm/catalog.ts'
import type { OpencodeGoConfig } from '../config.ts'
import {
  ACCOUNT_REF_PREFIX,
  accountPlanOf,
  accountRefOf,
  accountsOf,
  GO_PLANS,
  isModelEnabled,
  modelSettingsKey,
  PROFILE_ENTRY_ID,
  type GoAccount,
  type GoModel,
  type GoModelCatalog,
  type GoPlan,
  type GoUsage,
} from '../../shared/contracts.ts'
import { estimateModelQuota, formatQuotaMultiplier } from '../../shared/quota-estimate.ts'
import {
  COPY,
  accountIdOf,
  cleanAccountName,
  eventBoolean,
  eventString,
  eventStrings,
  formValue,
  hasComponents,
  isScope,
  language,
  noticeStyle,
  panelActions,
  planLabel,
  quotaRows,
  quotaTone,
  scopeKey,
  stripStatus,
  stripText,
  updatedText,
  type AccountFormState,
  type AccountRow,
  type Caps,
  type ConsoleData,
  type Copy,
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
} from './shared.ts'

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

type NoticeDomain = 'quota' | 'accounts' | 'pool'
type NoticeTone = 'good' | 'warn' | 'bad' | 'info'

interface ConsoleState {
  notices: Record<NoticeDomain, { text: string; tone: NoticeTone }>
  modelQuery: string
  modelPage: number
  modelSource: ModelSourceFilter
  accountId?: string
  previewId?: string
  form: AccountFormState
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

const planOptions = (): SelectOption[] =>
  GO_PLANS.map(plan => ({ label: planLabel(plan), value: plan }))

const toneColor = (tone: NoticeTone): 'green' | 'amber' | 'red' | 'gray' =>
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

function sourceLabel(model: GoModel, t: Copy): string {
  if (model.source === 'free') return t.modelFree
  if (model.source === 'go') return t.modelSourceGo
  return ''
}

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

    const sessionFor = (scope: Scope) => {
      if (typeof scope.sessionId !== 'string' || scope.sessionId.length === 0) return undefined
      try { return options.accountManager.sessionAccount(scope.sessionId) } catch { return undefined }
    }
    const activeRef = (scope: Scope): string => sessionFor(scope)?.ref ?? accountRefOf(config())

    const accountForId = (id: string) => accountsOf(config()).find(account => accountIdOf(account) === id)
    const poolStatus = (): PoolStatus => {
      try { return options.accountManager.subagentPool() } catch {
        return { accounts: [], eligibleRefs: [], configuredCount: 0, ready: false }
      }
    }

    const stripPayload = (scope: Scope, locale: Locale): StripData => {
      const t = COPY[locale]
      const cfg = config()
      if (!cfg.showComposerQuota) return { text: null }
      const accounts = accountsOf(cfg)
      if (accounts.length === 0) return { text: t.stripNoKey, tone: 'warn' }
      const ref = sessionFor(scope)?.ref ?? accountRefOf(cfg)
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

    const notify = (only?: Scope): void => {
      const key = only ? scopeKey(only) : undefined
      for (const listener of listeners) {
        if (key !== undefined && scopeKey(listener.scope) !== key) continue
        try { listener.emit(build(listener.scope, listener.locale)) } catch {}
      }
      for (const listener of stripListeners) {
        if (key !== undefined && scopeKey(listener.scope) !== key) continue
        try { listener.emit(stripPayload(listener.scope, listener.locale)) } catch {}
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

    const accountRows = (
      accounts: readonly GoAccount[], cfg: OpencodeGoConfig, active: string, pool: PoolStatus, t: Copy,
    ): AccountRow[] => {
      const preferred = accountRefOf(cfg)
      return accounts.map((account, index) => {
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
        const rankLabel = t.accountRank(index + 1)
        const activeLabel = ref === active ? t.previewActive : ref === preferred ? t.scopeDefault : t.previewOther
        return {
          id: accountIdOf(account),
          label,
          plan: planLabel(accountPlanOf(account, cfg.goPlan)),
          rank: index + 1,
          active: ref === active,
          isDefault: ref === preferred,
          legacy,
          state: credentialState,
          stateLabel,
          rankLabel,
          roleLabel: `${rankLabel} · ${activeLabel}`,
          poolLabel,
          activeLabel,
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

    const poolView = (cfg: OpencodeGoConfig, pool: PoolStatus, rows: AccountRow[], t: Copy): PoolView => {
      const eligible = pool.eligibleRefs.length
      const cooling = eligible > 0 && pool.coolingRefs?.length === eligible
      let status: string
      let tone: NoticeTone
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

    const modelPage = (state: ConsoleState, offset = 0) => {
      const filtered = filteredModels(modelCache.catalog, state.modelQuery, state.modelSource)
      const pageCount = Math.max(1, Math.ceil(filtered.length / MODEL_PAGE_SIZE))
      const page = Math.min(Math.max(0, state.modelPage + offset), pageCount - 1)
      const pageModels = filtered.slice(page * MODEL_PAGE_SIZE, (page + 1) * MODEL_PAGE_SIZE)
      return { filtered, pageCount, page, pageModels }
    }

    const modelData = (state: ConsoleState, locale: Locale, cfg: OpencodeGoConfig, plan: GoPlan) => {
      const t = COPY[locale]
      const { filtered, page, pageCount, pageModels } = modelPage(state)
      state.modelPage = page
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
      const session = sessionFor(scope)
      const ref = session?.ref ?? accountRefOf(cfg)
      const accounts = accountsOf(cfg)
      const pool = poolStatus()
      const rows = accountRows(accounts, cfg, ref, pool, t)
      const activeRow = rows.find(row => row.active)
      const focused = rows.find(row => row.id === state.accountId) ?? activeRow ?? rows[0] ?? null
      state.accountId = focused?.id
      const previewAccount = rows.find(row => row.id === state.previewId) ?? activeRow ?? rows[0]
      const previewId = previewAccount?.id ?? ''
      state.previewId = previewId
      const preview = quotaCache.get(accounts.find(account => accountIdOf(account) === previewId)?.apiKeyEnv ?? ref)
      const failure = preview?.failure
      const error = failure === 'missing' ? t.missingCredential : failure === 'unavailable' ? t.unavailable : undefined
      const quota = quotaRows(preview?.usage, locale, now(), error)
      const sessionNotice = session?.notice
      const accountName = (ref: string) => cleanAccountName(accounts.find(account => account.apiKeyEnv === ref)?.name ?? '') || t.defaultAccount
      const fallbackNotice = sessionNotice
        ? t.fallbackNotice(accountName(sessionNotice.fromRef), accountName(sessionNotice.toRef))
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
      const currentPlan = accountPlanOf(accounts.find(account => account.apiKeyEnv === ref), cfg.goPlan)
      const renameValue = state.form.rename || (focused && !focused.legacy ? focused.label : '')
      const scopeLabel = session?.ref ? t.scopeSession : t.scopeDefault
      const scopeHint = session?.ref ? t.scopeHintSession : t.scopeHintDefault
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
        previewOptions: accountOptions,
        accountOptions,
        selectedAccount: activeRow?.id ?? '',
        focusedAccountId: focused?.id ?? '',
        accountsSummary: rows.length === 0 ? t.noAccounts : t.accountsSummary(rows.length, activeRow?.label ?? t.defaultAccount),
        accounts: accountRowsView,
        accountRows: rows,
        focusedAccount: focused,
        focusedPlan: focused ? accountPlanOf(accounts.find(account => accountIdOf(account) === focused.id), cfg.goPlan) : cfg.goPlan,
        currentPlan,
        autoSwitch: cfg.autoSwitch === true,
        pool: poolView(cfg, pool, rows, t),
        ...modelData(state, locale, cfg, currentPlan),
        form: {
          add: { ...state.form.add },
          rename: renameValue,
          key: state.form.key,
        },
      }
    }

    const setNotice = (
      scope: Scope,
      domain: NoticeDomain,
      text: string,
      tone: NoticeTone = 'info',
    ): void => {
      stateFor(scope).notices[domain] = { text, tone }
    }

    const patchNotice = (
      scope: Scope,
      domain: NoticeDomain,
      text: string,
      tone: NoticeTone = 'info',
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

    const publishNotice = (scope: Scope, domain: NoticeDomain, text: string, tone: NoticeTone) => {
      const result = patchNotice(scope, domain, text, tone)
      notify()
      return result
    }

    const tabBody = (children: object[]): object => ({ type: 'stack', style: { gap: 'S' }, children })
    const card = (children: object[], kind: 'tinted' | 'surface' = 'surface'): object => ({
      type: 'stack',
      style: { card: kind, padding: 'M', gap: 'S' },
      children,
    })
    const has = (caps: Caps | undefined, name: string): boolean => hasComponents(caps, [name])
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

    const quotaTab = (t: Copy, caps: Caps | undefined, session: boolean, count: number): object => {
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

    const accountGroups = (t: Copy): object[] => [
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
      t: Copy,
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
        { type: 'select', label: t.plan, bind: 'data.focusedPlan', options: planOptions(), onChange: 'set-plan' },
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

    const addAccountForm = (t: Copy, expanded: boolean): object => ({
      type: 'collapsible',
      label: t.addAccount,
      ...(expanded ? { expanded: true } : {}),
      children: [
        {
          type: 'form', label: t.addAccount, submit: 'add-account', submitLabel: t.accountFormSubmit, children: [
            { type: 'textField', label: t.accountFormName, bind: 'data.form.add.name', required: true, maxLength: 80 },
            { type: 'textField', label: t.accountFormKey, bind: 'data.form.add.key', required: true, maxLength: 400, placeholder: t.keyPlaceholder },
            { type: 'select', label: t.accountFormPlan, bind: 'data.form.add.plan', options: planOptions() },
            { type: 'toggle', label: t.accountAddParticipate, bind: 'data.form.add.participate' },
          ],
        },
        { type: 'text', text: t.keyWarning, tone: 'muted', style: { size: 'caption' } },
      ],
    })

    const accountsTab = (
      t: Copy,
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

    const poolTab = (t: Copy): object => ({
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

    const modelsTab = (t: Copy, caps: Caps | undefined): object => ({
      label: t.modelsTab,
      children: [tabBody([
        {
          type: has(caps, 'segmented') ? 'segmented' : 'chips',
          label: t.modelSource, bind: 'data.modelSource',
          options: { $: 'data.modelSourceOptions' }, onChange: 'model-source',
        },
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

    const writePool = async (ids: readonly string[]): Promise<'applied' | 'rejected' | 'unknown'> => {
      const cfg = config()
      const stored = cfg.accounts
      if (!stored || stored.length === 0) return 'rejected'
      const selected = new Set(ids)
      const pool = poolStatus()
      const duplicate = pool.accounts.some(row => {
        if (row.duplicateOf === undefined) return false
        const account = stored.find(entry => entry.apiKeyEnv === row.ref)
        return account !== undefined && selected.has(accountIdOf(account))
      })
      if (duplicate) return 'rejected'
      const next = stored.map(account => ({
        ...account,
        participateInSubagentPool: selected.has(accountIdOf(account)),
      }))
      return options.accountManager.updateProfile({ accounts: next })
    }

    const poolEligibleIds = (): string[] => {
      const cfg = config()
      const pool = poolStatus()
      const accounts = accountsOf(cfg)
      return pool.accounts
        .filter(row => row.state === 'configured' && row.duplicateOf === undefined
          && !(cfg.excludeDefaultFromSubagentPool === true && row.ref === accountRefOf(cfg)))
        .map(row => accounts.find(account => account.apiKeyEnv === row.ref))
        .filter((account): account is NonNullable<typeof account> => account !== undefined)
        .map(account => accountIdOf(account))
    }

    const removeFocused = (scope: Scope, event: Event, locale: Locale) => {
      const t = COPY[locale]
      const state = stateFor(scope)
      const confirmed = (event.value as { confirmed?: unknown } | undefined)?.confirmed === true
      if (!confirmed) return undefined
      const account = accountForId(state.accountId ?? '')
      if (!account || account.id.startsWith('legacy:')) return patchNotice(scope, 'accounts', t.removeFailed, 'bad')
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
            const ref = activeRef(scope)
            const nextFocused = remaining.find(entry => entry.apiKeyEnv === ref) ?? remaining[0]
            const nextRename = nextFocused && !nextFocused.id.startsWith('legacy:')
              ? (cleanAccountName(nextFocused.name) || COPY[locale].defaultAccount)
              : ''
            setNotice(scope, 'accounts', t.removed, 'good')
            notify()
            void readQuota(activeRef(scope), true)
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
          return publishNotice(scope, 'accounts', t.removeFailed, 'bad')
        },
      }
    }

    const switchQuotaAccount = async (scope: Scope, event: Event, source: 'selection' | 'preview') => {
      const state = stateFor(scope)
      const t = COPY[language(event.locale)]
      const preview = source === 'preview'
      const failed = () => preview ? { toast: t.switchFailed } : patchNotice(scope, 'quota', t.switchFailed, 'bad')
      const account = accountForId(preview ? state.previewId ?? '' : eventString(event, 'value'))
      if (!account) return failed()
      if (preview && account.apiKeyEnv === activeRef(scope)) return { toast: t.alreadyCurrent }
      try {
        if (typeof scope.sessionId === 'string' && scope.sessionId.length > 0) {
          options.accountManager.selectSession(scope.sessionId, account.apiKeyEnv)
        } else {
          const status = await options.accountManager.execute({ kind: 'select', ref: account.apiKeyEnv })
          if (status !== 'applied') return failed()
        }
        state.accountId = accountIdOf(account)
        state.previewId = state.accountId
        const result = publishNotice(scope, 'quota', t.switched, 'good')
        void readQuota(activeRef(scope), true)
        syncQuotaTimer()
        return preview ? { toast: t.switched } : result
      } catch { return failed() }
    }

    const turnModelPage = (scope: Scope, offset: -1 | 1) => {
      const state = stateFor(scope)
      state.modelPage = modelPage(state, offset).page
      notify(scope)
    }

    const setModelVisibility = async (scope: Scope, event: Event, selection: boolean | ReadonlySet<string>) => {
      const t = COPY[language(event.locale)]
      const { filtered, pageModels } = modelPage(stateFor(scope))
      const modelVisibility = { ...config().modelVisibility }
      const bulk = typeof selection === 'boolean'
      for (const model of bulk ? filtered : pageModels) {
        const key = modelSettingsKey(model)
        modelVisibility[key] = bulk ? selection : selection.has(key)
      }
      const status = await options.accountManager.updateProfile({ modelVisibility })
      notify()
      return { toast: status !== 'applied' ? t.toggleFailed : bulk ? t.allUpdated : t.toggled }
    }

    const moveAccount = async (scope: Scope, event: Event, direction: -1 | 1) => {
      const t = COPY[language(event.locale)]
      const id = stateFor(scope).accountId
      const accounts = accountsOf(config())
      const from = accounts.findIndex(account => accountIdOf(account) === id)
      if (from < 0) return { toast: t.accountMoveFailed }
      const toIndex = from + direction
      if (toIndex < 0) return { toast: t.moveTop }
      if (toIndex >= accounts.length) return { toast: t.moveBottom }
      const status = await options.accountManager.execute({ kind: 'move', ref: accounts[from].apiKeyEnv, toIndex })
      const toast = status === 'applied' ? t.accountMoved : t.accountMoveFailed
      setNotice(scope, 'accounts', toast, status === 'applied' ? 'good' : 'bad')
      notify()
      return { toast }
    }

    const selectPool = async (scope: Scope, event: Event, ids: string[]) => {
      const t = COPY[language(event.locale)]
      const status = await writePool(ids)
      const toast = status === 'applied' ? t.poolChanged : t.poolChangeFailed
      setNotice(scope, 'pool', toast, status === 'applied' ? 'good' : 'bad')
      notify()
      return { toast }
    }

    const actions = panelActions({
      'refresh-quota': (scope, event) => {
        void readQuota(activeRef(scope), true)
        void readQuota(previewRef(scope), true)
        return { refresh: true, toast: COPY[language(event.locale)].refreshStarted }
      },
      'refresh-view': () => ({ refresh: true }),
      'refresh-models': (_scope, event) => {
        void readModels(language(event.locale), true)
        return { toast: COPY[language(event.locale)].refreshStarted }
      },
      'preview-account': (scope, event) => {
        const state = stateFor(scope)
        const id = eventString(event, 'value')
        if (id && !accountForId(id)) return undefined
        state.previewId = id || undefined
        state.notices.quota = { text: '', tone: 'info' }
        const ref = previewRef(scope)
        void readQuota(ref, false)
        notify(scope)
        return undefined
      },
      'focus-account': (scope, event) => {
        const state = stateFor(scope)
        const id = eventString(event, 'id') || eventString(event, 'value')
        const account = id ? accountForId(id) : undefined
        if (!account) return undefined
        const locale = language(event.locale)
        const cfg = config()
        state.accountId = accountIdOf(account)
        state.form.rename = cleanAccountName(account.name) || COPY[locale].defaultAccount
        state.form.key = ''
        state.notices.accounts = { text: '', tone: 'info' }
        notify(scope)
        return {
          patch: {
            focusedAccountId: accountIdOf(account),
            focusedPlan: accountPlanOf(account, cfg.goPlan),
            accountsNotice: COPY[locale].accountsHint,
            accountsNoticeColor: 'gray',
            accountsNoticeStyle: noticeStyle('gray'),
            form: { rename: state.form.rename, key: '' },
          },
        }
      },
      'switch-account': (scope, event) => switchQuotaAccount(scope, event, 'selection'),
      'switch-preview': (scope, event) => switchQuotaAccount(scope, event, 'preview'),
      'set-default-account': async (scope, event) => {
        const state = stateFor(scope)
        const t = COPY[language(event.locale)]
        const account = accountForId(state.accountId ?? '')
        if (!account) return { toast: t.switchFailed }
        const status = await options.accountManager.execute({ kind: 'select', ref: account.apiKeyEnv })
        if (status === 'applied') {
          state.accountId = accountIdOf(account)
          state.previewId = state.accountId
          setNotice(scope, 'accounts', t.switched, 'good')
          notify()
          void readQuota(activeRef(scope), true)
          syncQuotaTimer()
          return { toast: t.switched }
        }
        return { toast: t.switchFailed }
      },
      'set-session-account': (scope, event) => {
        const state = stateFor(scope)
        const t = COPY[language(event.locale)]
        if (typeof scope.sessionId !== 'string' || scope.sessionId.length === 0) {
          return { toast: t.scopeHintDefault }
        }
        const account = accountForId(state.accountId ?? '')
        if (!account) return { toast: t.switchFailed }
        options.accountManager.selectSession(scope.sessionId, account.apiKeyEnv)
        state.accountId = accountIdOf(account)
        state.previewId = state.accountId
        setNotice(scope, 'accounts', t.switched, 'good')
        notify(scope)
        void readQuota(activeRef(scope), true)
        syncQuotaTimer()
        return { toast: t.switched }
      },
      'set-plan': async (scope, event) => {
        const state = stateFor(scope)
        const t = COPY[language(event.locale)]
        const plan = eventString(event, 'value') as GoPlan
        if (!GO_PLANS.includes(plan)) return patchNotice(scope, 'accounts', t.planFailed, 'bad')
        const focused = accountForId(state.accountId ?? '')
        const ref = focused?.apiKeyEnv ?? activeRef(scope)
        const status = await options.accountManager.execute({ kind: 'set-plan', ref, plan })
        return publishNotice(scope, 'accounts', status === 'applied' ? t.planChanged : t.planFailed, status === 'applied' ? 'good' : 'bad')
      },
      'set-account-plan': async (scope, event) => {
        const state = stateFor(scope)
        const t = COPY[language(event.locale)]
        const plan = eventString(event, 'value') as GoPlan
        const account = accountForId(state.accountId ?? '')
        if (!account || !GO_PLANS.includes(plan)) return { toast: t.planFailed }
        const status = await options.accountManager.execute({ kind: 'set-plan', ref: account.apiKeyEnv, plan })
        setNotice(scope, 'accounts', status === 'applied' ? t.planChanged : t.planFailed, status === 'applied' ? 'good' : 'bad')
        notify()
        return { toast: status === 'applied' ? t.planChanged : t.planFailed }
      },
      'auto-switch': async (scope, event) => {
        const t = COPY[language(event.locale)]
        const value = eventBoolean(event)
        if (value === undefined) return patchNotice(scope, 'accounts', t.autoFailed, 'bad')
        const status = await options.accountManager.execute({ kind: 'auto-switch', value })
        return publishNotice(scope, 'accounts', status === 'applied' ? t.autoChanged : t.autoFailed, status === 'applied' ? 'good' : 'bad')
      },
      'set-auto-assign': async (scope, event) => {
        const t = COPY[language(event.locale)]
        const value = eventBoolean(event)
        if (value === undefined) return patchNotice(scope, 'pool', t.poolChangeFailed, 'bad')
        if (value) {
          const pool = poolStatus()
          let message = ''
          if (pool.configuredCount < 2) message = t.poolStatusNeedsAccounts
          else if (pool.eligibleRefs.length === 0) {
            const ids = poolEligibleIds()
            if (ids.length === 0 || await writePool(ids) !== 'applied') message = t.poolStatusNeedsSelection
          }
          if (message) {
            setNotice(scope, 'pool', message, 'warn')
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
          setNotice(scope, 'pool', t.poolChangeFailed, 'bad')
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
        return publishNotice(scope, 'pool', t.poolChanged, 'good')
      },
      'set-exclude-default': async (scope, event) => {
        const t = COPY[language(event.locale)]
        const value = eventBoolean(event)
        if (value === undefined) return patchNotice(scope, 'pool', t.poolChangeFailed, 'bad')
        const status = await options.accountManager.execute({ kind: 'set-exclude-default-from-subagent-pool', value })
        return publishNotice(scope, 'pool', status === 'applied' ? t.poolChanged : t.poolChangeFailed, status === 'applied' ? 'good' : 'bad')
      },
      'set-pool-participation': async (scope, event) => {
        const t = COPY[language(event.locale)]
        const ids = eventStrings(event)
        const status = await writePool(ids)
        return publishNotice(scope, 'pool', status === 'applied' ? t.poolChanged : t.poolChangeFailed, status === 'applied' ? 'good' : 'bad')
      },
      'pool-select-all': (scope, event) => selectPool(scope, event, poolEligibleIds()),
      'pool-clear': (scope, event) => selectPool(scope, event, []),
      'model-search': (scope, event) => {
        const state = stateFor(scope)
        state.modelQuery = eventString(event, 'value')
        state.modelPage = 0
        notify(scope)
        return undefined
      },
      'model-source': (scope, event) => {
        const state = stateFor(scope)
        const value = eventString(event, 'value')
        if (value === 'all' || value === 'go' || value === 'free') {
          state.modelSource = value
          state.modelPage = 0
          notify(scope)
        }
        return undefined
      },
      'models-prev': scope => turnModelPage(scope, -1),
      'models-next': scope => turnModelPage(scope, 1),
      'models-toggle': (scope, event) => {
        const payload = event.value as { values?: unknown } | undefined
        const values = Array.isArray(payload?.values) ? payload.values : []
        return setModelVisibility(scope, event, new Set(values.filter(value => typeof value === 'string')))
      },
      'models-all-on': (scope, event) => setModelVisibility(scope, event, true),
      'models-all-off': (scope, event) => setModelVisibility(scope, event, false),
      'move-account-up': (scope, event) => moveAccount(scope, event, -1),
      'move-account-down': (scope, event) => moveAccount(scope, event, 1),
      'rename-account': async (scope, event) => {
        const state = stateFor(scope)
        const t = COPY[language(event.locale)]
        const payload = event.value as { values?: unknown } | undefined
        const name = formValue(payload?.values, 'rename')
        const account = accountForId(state.accountId ?? '')
        if (!account || account.id.startsWith('legacy:') || typeof name !== 'string' || name.trim().length === 0 || name.trim().length > 80) {
          return { toast: t.accountRenameFailed }
        }
        const status = await options.accountManager.execute({ kind: 'rename', ref: account.apiKeyEnv, name: name.trim() })
        if (status === 'applied') {
          state.form.rename = name.trim()
          setNotice(scope, 'accounts', t.accountRenamed, 'good')
        } else setNotice(scope, 'accounts', t.accountRenameFailed, 'bad')
        notify()
        return { toast: status === 'applied' ? t.accountRenamed : t.accountRenameFailed }
      },
      'replace-key': (scope, event) => {
        const state = stateFor(scope)
        const locale = language(event.locale)
        const t = COPY[locale]
        const payload = event.value as { values?: unknown } | undefined
        const key = formValue(payload?.values, 'key')
        const account = accountForId(state.accountId ?? '')
        return {
          pending: { label: locale === 'zh' ? '正在更新 Key…' : 'Updating key…', timeoutMs: 20_000 },
          result: async () => {
            if (!account || account.id.startsWith('legacy:') || typeof key !== 'string' || key.trim().length === 0 || key.length > 400) {
              return publishNotice(scope, 'accounts', t.accountKeyReplaceFailed, 'bad')
            }
            const status = await options.accountManager.execute({ kind: 'replace-key', ref: account.apiKeyEnv, key: key.trim() })
            if (status === 'applied') {
              state.form.key = ''
              setNotice(scope, 'accounts', t.accountKeyReplaced, 'good')
              notify()
              return { toast: t.accountKeyReplaced }
            }
            return publishNotice(scope, 'accounts', t.accountKeyReplaceFailed, 'bad')
          },
        }
      },
      'add-account': (scope, event) => {
        const state = stateFor(scope)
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
              setNotice(scope, 'accounts', t.addFailed, 'bad')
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
              setNotice(scope, 'accounts', message, 'good')
              notify()
              void readQuota(activeRef(scope), true)
              void readQuota(previewRef(scope), true)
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
            setNotice(scope, 'accounts', t.addFailed, 'bad')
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
      'remove-account': (scope, event) => removeFocused(scope, event, language(event.locale)),
      'remove-current': (scope, event) => {
        const state = stateFor(scope)
        const ref = activeRef(scope)
        const active = accountsOf(config()).find(account => account.apiKeyEnv === ref)
        state.accountId = active ? accountIdOf(active) : undefined
        return removeFocused(scope, event, language(event.locale))
      },
    })

    const data = (scope: unknown, emit: (data: ConsoleData) => void, caps?: Caps): (() => void) => {
      const normalized: Scope = isScope(scope) ? scope : {}
      const locale = language(caps?.locale)
      const key = scopeKey(normalized)
      const first = ![...listeners].some(listener => scopeKey(listener.scope) === key)
      const push = (): void => {
        try { emit(build(normalized, locale)) } catch {}
      }
      const listener: Listener = { scope: normalized, emit, locale }
      listeners.add(listener)
      if (first) {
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
        try { emit(stripPayload(normalized, locale)) } catch {}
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
