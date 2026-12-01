/**
 * DSH Go native console: one read/write page for quota, accounts/API key and
 * model switches. Rendered by the DSH Go app from JSON; no WebView is needed.
 *
 * Boundaries: the plugin never sends an API key back to the app. The key enters
 * once through a v2 text field, is written to the host credential service by
 * the existing GoAccountManager, and is never included in the data snapshot.
 */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-settings'
import { remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import type { GoAccountManager, GoUsageService } from './accounts.ts'
import type { GoModelsService } from './catalog.ts'
import type { OpencodeGoConfig } from './config.ts'
import {
  accountPlanOf,
  accountRefOf,
  accountsOf,
  GO_PLANS,
  isModelEnabled,
  PROFILE_ENTRY_ID,
  type GoModel,
  type GoModelCatalog,
  type GoPlan,
  type GoUsage,
} from './contracts.ts'

const QUOTA_TTL_MS = 30_000
const QUOTA_REFRESH_MS = 60_000
const STRIP_TEXT_MAX = 24
const MODEL_TTL_MS = 5 * 60_000
const MODEL_ROWS = 50
const MODEL_PAGE_SIZE = 8
const FORM_PLAN_DEFAULT: GoPlan = 'go'

const PLAN_LABEL: Record<GoPlan, string> = {
  go: 'Go ($10)',
  'go-plus': 'Go Plus ($40)',
  'go-teams': 'Go Teams ($20)',
}

const COPY = {
  zh: {
    fiveHour: '5 小时', weekly: '本周', monthly: '本月',
    used: '已用', current: '当前', currentPlan: '当前账号套餐',
    autoSwitch: '主账号不可用时自动切换备用账号',
    accounts: '账号', addAccount: '添加账号', add: '添加', name: '账号名称',
    key: 'API Key', keyPlaceholder: '粘贴 API Key（提交后不在页面回显）',
    plan: '订阅套餐', removeCurrent: '删除当前账号', cancel: '取消',
    models: '模型开关', searchModels: '搜索模型', searchPlaceholder: '输入模型名称或 ID',
    enableAll: '全部开启', disableAll: '全部关闭', refreshModels: '刷新目录',
    refreshQuota: '刷新额度', quota: '额度', updated: '更新',
    fiveHourShort: '5h', weekShort: '周', monthShort: '月',
    stripLoading: '读取额度…', stripNoKey: '未配置 Key', stripUnavailable: '额度不可用',
    justNow: '刚刚更新', minutesAgo: (n: number) => `${n} 分钟前更新`,
    resetMinutes: (n: number) => `${n} 分钟后重置`,
    resetHours: (n: number) => `${n} 小时后重置`,
    resetDays: (n: number) => `${n} 天后重置`,
    resetDue: '即将重置', resetUnknown: '重置时间未知',
    limited: '已限流', exhausted: '已用完', unavailable: '暂时无法读取额度',
    missingCredential: '还没有可用的 API Key，请在下方添加账号',
    loading: '正在读取额度…', never: '尚未读取',
    defaultAccount: '默认账号', noAccounts: '还没有账号，先添加一个',
    noModels: '目录里还没有可用模型', today: '仅查询默认/会话账号的共享额度',
    keyWarning: 'API Key 只写入主机凭据服务，不会在页面回显；输入框本身是明文，请确保周围无人。',
    added: '账号已添加', addedSelect: '账号已添加，点一下列表可切换',
    addFailed: '添加账号失败，请检查名称与 Key 后重试',
    switched: '已切换账号', switchFailed: '切换失败，请重试',
    planChanged: '套餐已更新', planFailed: '套餐更新失败',
    autoChanged: '自动切换已更新', autoFailed: '自动切换更新失败',
    removed: '当前账号已删除', removeFailed: '删除失败（可能是最后一个/环境变量账号）',
    toggled: '模型开关已更新', toggleFailed: '模型更新失败',
    allUpdated: '已更新当前筛选的模型', refreshStarted: '正在刷新…',
    accountPlan: (plan: string) => plan,
    showing: (shown: number, total: number) => `显示 ${shown}/${total} 个模型；搜索可缩小范围`,
    quotaTab: '额度', accountsTab: '账号', modelsTab: '模型',
    currentAccount: '当前账号', dangerZone: '删除当前账号',
    removeHint: '删除当前账号会同时删除它在主机凭据服务中的 Key，且不可撤销。',
    prevPage: '上一页', nextPage: '下一页',
    pageLabel: (page: number, total: number) => `第 ${page}/${total} 页`,
    modelCount: (total: number) => `共 ${total} 个模型，每页 ${MODEL_PAGE_SIZE} 个`,
    accountOption: (name: string, plan: string) => `${name} · ${plan}`,
    sessionAccount: '本会话账号', defaultScope: '默认账号',
  },
  en: {
    fiveHour: '5 hours', weekly: 'Weekly', monthly: 'Monthly',
    used: 'used', current: 'Current', currentPlan: 'Current plan',
    autoSwitch: 'Fail over to another account when the main one is unavailable',
    accounts: 'Accounts', addAccount: 'Add account', add: 'Add', name: 'Account name',
    key: 'API Key', keyPlaceholder: 'Paste an API key (never echoed back)',
    plan: 'Plan', removeCurrent: 'Remove current account', cancel: 'Cancel',
    models: 'Models', searchModels: 'Search models', searchPlaceholder: 'Name or model ID',
    enableAll: 'Enable all', disableAll: 'Disable all', refreshModels: 'Refresh catalog',
    refreshQuota: 'Refresh quota', quota: 'Quota', updated: 'Updated',
    fiveHourShort: '5h', weekShort: 'W', monthShort: 'M',
    stripLoading: 'Reading quota…', stripNoKey: 'No API key', stripUnavailable: 'Quota unavailable',
    justNow: 'updated just now', minutesAgo: (n: number) => `updated ${n} min ago`,
    resetMinutes: (n: number) => `resets in ${n} min`,
    resetHours: (n: number) => `resets in ${n} h`,
    resetDays: (n: number) => `resets in ${n} d`,
    resetDue: 'resets soon', resetUnknown: 'reset time unknown',
    limited: 'rate limited', exhausted: 'exhausted', unavailable: 'Quota is unavailable right now',
    missingCredential: 'No API key yet; add an account below',
    loading: 'Reading quota…', never: 'Not read yet',
    defaultAccount: 'Default account', noAccounts: 'No account yet; add one below',
    noModels: 'No usable models in the catalog', today: 'Only the shared quota of the default/session account is read',
    keyWarning: 'The API key is written to the host credential service and is never echoed; the input itself is plain text.',
    added: 'Account added', addedSelect: 'Account added; tap a row to switch',
    addFailed: 'Could not add the account; check the name and key',
    switched: 'Account switched', switchFailed: 'Switch failed; try again',
    planChanged: 'Plan updated', planFailed: 'Could not update the plan',
    autoChanged: 'Auto-switch updated', autoFailed: 'Could not update auto-switch',
    removed: 'Current account removed', removeFailed: 'Could not remove (last account or environment account)',
    toggled: 'Model updated', toggleFailed: 'Could not update the model',
    allUpdated: 'Updated the currently filtered models', refreshStarted: 'Refreshing…',
    accountPlan: (plan: string) => plan,
    showing: (shown: number, total: number) => `Showing ${shown}/${total} models; search to narrow`,
    quotaTab: 'Quota', accountsTab: 'Accounts', modelsTab: 'Models',
    currentAccount: 'Current account', dangerZone: 'Remove current account',
    removeHint: 'Removing the current account also removes its key from the host credential service; this cannot be undone.',
    prevPage: 'Previous', nextPage: 'Next',
    pageLabel: (page: number, total: number) => `Page ${page}/${total}`,
    modelCount: (total: number) => `${total} models, ${MODEL_PAGE_SIZE} per page`,
    accountOption: (name: string, plan: string) => `${name} · ${plan}`,
    sessionAccount: 'Session account', defaultScope: 'Default account',
  },
} as const

type Locale = keyof typeof COPY
type Scope = { sessionId?: string }
type Event = { value?: unknown; locale?: string }
type Caps = { locale?: string; components?: readonly string[] }
type StripTone = 'warn' | 'bad'
interface StripData { text: string | null; tone?: StripTone }
interface StripListener { scope: Scope; emit: (data: StripData) => void; locale: Locale }

const language = (locale?: string): Locale => /^zh(?:[-_]|$)/i.test(locale ?? '') ? 'zh' : 'en'
const isScope = (value: unknown): value is Scope => !!value && typeof value === 'object'

interface ProgressRow {
  label: string
  title: string
  percent: number
  caption: string
  tone?: 'warn' | 'bad'
}
interface LegacyRow { title: string; subtitle?: string; trailing?: string }
interface ActionRef { id: string; args: Record<string, unknown> }
interface ListRow { title: string; subtitle?: string; trailing?: string; action?: ActionRef }

interface SelectOption {
  label: string
  value: string
  description?: string
}

interface ConsoleData {
  accountLabel: string
  planLabel: string
  scopeLabel: string
  updated: string
  notice: string
  quota: ProgressRow[]
  quotaRows: LegacyRow[]
  accountOptions: SelectOption[]
  selectedAccount: string
  /** Read-only rows for the v1 fallback; v2 uses accountOptions. */
  accounts: ListRow[]
  currentPlan: GoPlan
  autoSwitch: boolean
  modelOptions: SelectOption[]
  modelSelected: string[]
  modelPageLabel: string
  /** Read-only rows for the v1 fallback; v2 uses modelOptions. */
  models: ListRow[]
  modelQuery: string
  modelsNote: string
}

interface DshGoBridge {
  panel(id: string, definition: {
    view(scope: unknown, caps?: Caps): object
    data(scope: unknown, emit: (data: ConsoleData) => void, caps?: Caps): () => void
    actions: Record<string, (scope: unknown, event: Event) => unknown>
  }): void
  /** One line above the composer; absent on hosts whose bridge predates it. */
  strip?(id: string, data: (scope: unknown, emit: (data: StripData) => void, caps?: Caps) => () => void): void
}

export interface DshGoConsoleOptions {
  current: () => OpencodeGoConfig
  accountManager: GoAccountManager
  /** Narrows the clock only in unit tests. */
  now?: () => number
}

/** One shared console state; contents are safe metadata only (no refs, no keys). */
interface ConsoleState {
  notice: string
  modelQuery: string
  modelPage: number
}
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

const planOptions = (t: (typeof COPY)[Locale]) => GO_PLANS.map(plan => ({ label: PLAN_LABEL[plan], value: plan }))

function resetText(resetsAt: string, locale: Locale, now: number): string {
  const t = COPY[locale]
  const remaining = Date.parse(resetsAt) - now
  if (!Number.isFinite(remaining)) return t.resetUnknown
  if (remaining <= 0) return t.resetDue
  const minutes = Math.max(1, Math.round(remaining / 60_000))
  if (minutes < 60) return t.resetMinutes(minutes)
  const hours = Math.round(minutes / 60)
  if (hours < 24) return t.resetHours(hours)
  return t.resetDays(Math.round(hours / 24))
}

function updatedText(at: number, locale: Locale, now: number): string {
  const t = COPY[locale]
  if (!at) return t.never
  const minutes = Math.floor(Math.max(0, now - at) / 60_000)
  return minutes < 1 ? t.justNow : t.minutesAgo(minutes)
}

function planLabel(plan: GoPlan): string {
  return PLAN_LABEL[plan] ?? plan
}

function modelName(model: GoModel): string {
  return model.name?.trim() || model.id
}

function quotaRows(usage: GoUsage | undefined, locale: Locale, now: number, error: string | undefined): ProgressRow[] {
  const t = COPY[locale]
  const keys = [
    ['rolling', t.fiveHour],
    ['weekly', t.weekly],
    ['monthly', t.monthly],
  ] as const
  return keys.map(([key, label]) => {
    const window = usage?.[key]
    const percent = window ? Math.max(0, Math.min(100, Math.round(window.percent))) : 0
    const limited = window?.status === 'rate-limited'
    const exhausted = window ? window.percent >= 100 : false
    const status = limited ? t.limited : exhausted ? t.exhausted : ''
    const reset = window ? resetText(window.resetsAt, locale, now) : ''
    const caption = !window
      ? (error ?? t.loading)
      : `${percent}% ${t.used}${status ? ` · ${status}` : ''}${reset ? ` · ${reset}` : ''}`
    const tone = limited || exhausted ? 'bad' : percent >= 80 ? 'warn' : undefined
    return { label, title: label, percent, caption, ...(tone ? { tone } : {}) }
  })
}

/** Tone follows all three windows shown in the strip. */
function quotaTone(usage: GoUsage): StripTone | undefined {
  const windows = [usage.rolling, usage.weekly, usage.monthly]
  if (windows.some(window => window.status === 'rate-limited' || window.percent >= 100)) return 'bad'
  return windows.some(window => window.percent >= 80) ? 'warn' : undefined
}

/** Account names are user text: collapse whitespace/control characters before display. */
function cleanAccountName(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
}

function truncateText(value: string, max: number): string {
  const points = [...value]
  if (points.length <= max) return value
  if (max <= 1) return '…'
  return points.slice(0, max - 1).join('') + '…'
}

/** Account + the three windows; spaces around "·" are kept while the 24-char budget allows. */
function stripText(usage: GoUsage, locale: Locale, accountName: string): string {
  const t = COPY[locale]
  const percent = (value: number): number => Math.max(0, Math.min(100, Math.round(value)))
  const account = cleanAccountName(accountName) || t.defaultAccount
  const rolling = percent(usage.rolling.percent)
  const weekly = percent(usage.weekly.percent)
  const monthly = percent(usage.monthly.percent)
  const suffixes = [
    t.fiveHourShort + ' ' + rolling + '% · ' + t.weekShort + ' ' + weekly + '% · ' + t.monthShort + ' ' + monthly + '%',
    t.fiveHourShort + ' ' + rolling + '%·' + t.weekShort + ' ' + weekly + '%·' + t.monthShort + ' ' + monthly + '%',
    t.fiveHourShort + rolling + '%·' + t.weekShort + weekly + '%·' + t.monthShort + monthly + '%',
  ]
  for (const suffix of suffixes) {
    if ([...account].length + 1 + [...suffix].length <= STRIP_TEXT_MAX) return account + ' ' + suffix
  }
  const suffix = suffixes[suffixes.length - 1]
  const budget = Math.max(1, STRIP_TEXT_MAX - [...suffix].length - 1)
  return truncateText(account, budget) + ' ' + suffix
}

/** Loading/error states still show which account they refer to when there is room. */
function stripStatus(accountName: string, text: string): string {
  const account = cleanAccountName(accountName)
  const budget = STRIP_TEXT_MAX - [...text].length - 1
  return account && budget >= 1 ? truncateText(account, budget) + ' ' + text : text
}

function filteredModels(catalog: GoModelCatalog | undefined, query: string): GoModel[] {
  const all = (catalog?.models ?? []).filter(model => !model.configurationMissing)
  const needle = query.trim().toLowerCase()
  return needle
    ? all.filter(model => model.id.toLowerCase().includes(needle) || modelName(model).toLowerCase().includes(needle))
    : all
}

function eventString(event: Event, key: string): string {
  const value = event.value
  if (!value || typeof value !== 'object') return ''
  const record = value as Record<string, unknown>
  if (key === 'value') return typeof record.value === 'string' ? record.value : ''
  if (key === 'bind') return typeof record.bind === 'string' ? record.bind : ''
  if (key === 'index') return Number.isInteger(record.index) ? String(record.index) : ''
  if (key === 'id') return typeof record.id === 'string' ? record.id : ''
  return ''
}

function eventBoolean(event: Event): boolean | undefined {
  const value = event.value
  if (!value || typeof value !== 'object') return undefined
  const record = value as Record<string, unknown>
  return typeof record.value === 'boolean' ? record.value : undefined
}

function formValue(values: unknown, field: string): unknown {
  if (!values || typeof values !== 'object') return undefined
  return (values as Record<string, unknown>)[`data.form.${field}`]
}

/**
 * Register the DSH Go console panel. The panel is only present when the App's
 * bridge service is available; every other host keeps the existing Web UI.
 */
export function installDshGoConsole(ctx: Context, options: DshGoConsoleOptions): void {
  ctx.inject(['dshGo', 'opencodeGoUsage', 'opencodeGoModels'], ready => {
    const bridge = ready.get('dshGo') as DshGoBridge
    const usage = ready.get('opencodeGoUsage') as GoUsageService
    const models = ready.get('opencodeGoModels') as GoModelsService
    const now = options.now ?? (() => Date.now())
    const state: ConsoleState = { notice: '', modelQuery: '', modelPage: 0 }
    const listeners = new Set<{ scope: Scope; emit: (data: ConsoleData) => void; locale: Locale }>()
    const stripListeners = new Set<StripListener>()
    const quotaCache = new Map<string, QuotaCache>()
    const quotaInflight = new Map<string, Promise<void>>()
    let modelCache: ModelCache = { at: 0 }
    let modelInflight: Promise<void> | undefined

    const config = (): OpencodeGoConfig => options.current()

    const sessionRef = (scope: Scope): string | undefined => {
      if (typeof scope.sessionId !== 'string' || scope.sessionId.length === 0) return undefined
      try { return options.accountManager.sessionAccount(scope.sessionId).ref } catch { return undefined }
    }
    const activeRef = (scope: Scope): string => sessionRef(scope) ?? accountRefOf(config())
    const activeScopeLabel = (scope: Scope, locale: Locale): string => sessionRef(scope) ? COPY[locale].sessionAccount : COPY[locale].defaultScope

    /** The one-line composer strip: account + 5h/weekly/monthly, cut to 24 chars. */
    const stripPayload = (scope: Scope, locale: Locale): StripData => {
      const t = COPY[locale]
      if (!config().showComposerQuota) return { text: null }
      const cfg = config()
      const accounts = accountsOf(cfg)
      const ref = activeRef(scope)
      const account = accounts.find(entry => entry.apiKeyEnv === ref)?.name?.trim()
        || (accounts.length > 0 ? t.defaultAccount : '')
      const cached = quotaCache.get(ref)
      if (cached?.usage) {
        const tone = cached.failure ? 'warn' : quotaTone(cached.usage)
        return { text: stripText(cached.usage, locale, account), ...(tone ? { tone } : {}) }
      }
      if (cached?.failure === 'missing') return { text: stripStatus(account, t.stripNoKey), tone: 'warn' }
      if (cached?.failure === 'unavailable') return { text: stripStatus(account, t.stripUnavailable), tone: 'warn' }
      return { text: stripStatus(account, t.stripLoading) }
    }

    const notify = (): void => {
      for (const listener of listeners) {
        try { listener.emit(build(listener.scope, listener.locale)) } catch { /* one subscriber must not break the rest */ }
      }
      for (const listener of stripListeners) {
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

    const readModels = (force: boolean): Promise<void> => {
      if (!force && modelCache.catalog && now() - modelCache.at < MODEL_TTL_MS) return Promise.resolve()
      if (modelInflight) return modelInflight
      modelCache = { ...modelCache, loading: true }
      modelInflight = (async () => {
        try {
          const catalog = await models.read()
          modelCache = { catalog, at: now() }
        } catch {
          modelCache = { ...modelCache, at: now(), error: COPY.en.unavailable }
        } finally {
          modelInflight = undefined
          notify()
        }
      })()
      return modelInflight
    }

    /**
     * One shared quota poller for the panel and the composer strip. The timer
     * runs only while a surface is subscribed, follows the active account on
     * every tick, and stops when the plugin or the last surface goes away.
     */
    let quotaTimer: ReturnType<typeof setInterval> | undefined
    const interestedRefs = (): Set<string> => {
      const refs = new Set<string>()
      for (const listener of listeners) refs.add(activeRef(listener.scope))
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

    function build(scope: Scope, locale: Locale): ConsoleData {
      const t = COPY[locale]
      const cfg = config()
      const ref = activeRef(scope)
      const accounts = accountsOf(cfg)
      let activeIndex = accounts.findIndex(account => account.apiKeyEnv === ref)
      if (activeIndex < 0) activeIndex = 0
      const active = accounts[activeIndex]
      const quota = quotaCache.get(ref)
      const failure = quota?.failure
      const error = failure === 'missing' ? t.missingCredential : failure === 'unavailable' ? t.unavailable : undefined
      const rows = quotaRows(quota?.usage, locale, now(), error)
      const accountRows: ListRow[] = accounts.length === 0
        ? [{ title: t.noAccounts }]
        : accounts.map((account, index) => ({
            title: account.name?.trim() || t.defaultAccount,
            subtitle: PLAN_LABEL[accountPlanOf(account, cfg.goPlan)],
            ...(index === activeIndex ? { trailing: t.current } : {}),
          }))
      const accountOptions: SelectOption[] = accounts.map((account, index) => ({
        label: t.accountOption(account.name?.trim() || t.defaultAccount, PLAN_LABEL[accountPlanOf(account, cfg.goPlan)]),
        value: String(index),
      }))
      const filtered = filteredModels(modelCache.catalog, state.modelQuery)
      const pageCount = Math.max(1, Math.ceil(filtered.length / MODEL_PAGE_SIZE))
      const page = Math.min(Math.max(0, state.modelPage), pageCount - 1)
      state.modelPage = page
      const pageModels = filtered.slice(page * MODEL_PAGE_SIZE, (page + 1) * MODEL_PAGE_SIZE)
      const modelOptions: SelectOption[] = pageModels.map(model => ({
        label: modelName(model),
        value: model.id,
        description: [model.id, model.deprecated ? (locale === 'zh' ? '已弃用' : 'deprecated') : ''].filter(Boolean).join(' · '),
      }))
      const modelSelected = pageModels.filter(model => isModelEnabled(model, cfg.modelVisibility)).map(model => model.id)
      const legacyModels: ListRow[] = filtered.slice(0, MODEL_ROWS).map(model => ({
        title: modelName(model),
        subtitle: model.name?.trim() ? model.id : undefined,
        trailing: isModelEnabled(model, cfg.modelVisibility) ? (locale === 'zh' ? '开' : 'On') : (locale === 'zh' ? '关' : 'Off'),
      }))
      const modelsNote = !modelCache.catalog
        ? (modelCache.error ? t.unavailable : t.loading)
        : filtered.length === 0
          ? t.noModels
          : t.modelCount(filtered.length)
      return {
        accountLabel: active?.name?.trim() || t.defaultAccount,
        planLabel: PLAN_LABEL[accountPlanOf(active, cfg.goPlan)],
        scopeLabel: activeScopeLabel(scope, locale),
        updated: updatedText(quota?.at ?? 0, locale, now()),
        notice: quota?.failure === undefined ? state.notice : error ?? t.unavailable,
        quota: rows,
        quotaRows: rows.map(row => ({ title: row.label, subtitle: row.caption, trailing: `${row.percent}%` })),
        accountOptions,
        selectedAccount: String(activeIndex),
        accounts: accountRows,
        currentPlan: accountPlanOf(active, cfg.goPlan),
        autoSwitch: cfg.autoSwitch === true,
        modelOptions,
        modelSelected,
        modelPageLabel: filtered.length === 0 ? '—' : t.pageLabel(page + 1, pageCount),
        models: legacyModels,
        modelQuery: state.modelQuery,
        modelsNote,
      }
    }

    const v2View = (caps?: Caps): object => {
      const t = COPY[language(caps?.locale)]
      return {
        v: 2,
        type: 'tabs',
        accent: 'app',
        items: [
          { label: t.quotaTab, children: [
            { type: 'keyValue', items: [
              [t.currentAccount, { $: 'data.accountLabel' }],
              [t.plan, { $: 'data.planLabel' }],
              [t.updated, { $: 'data.updated' }],
            ] },
            { type: 'progress', label: t.fiveHour, value: { $: 'data.quota.0.percent' }, caption: { $: 'data.quota.0.caption' }, tone: { $: 'data.quota.0.tone' } },
            { type: 'progress', label: t.weekly, value: { $: 'data.quota.1.percent' }, caption: { $: 'data.quota.1.caption' }, tone: { $: 'data.quota.1.tone' } },
            { type: 'progress', label: t.monthly, value: { $: 'data.quota.2.percent' }, caption: { $: 'data.quota.2.caption' }, tone: { $: 'data.quota.2.tone' } },
            { type: 'text', text: { $: 'data.notice' }, style: { size: 'caption', color: 'amber' } },
            { type: 'actions', items: [{ label: t.refreshQuota, action: 'refresh-quota', icon: 'refresh' }] },
          ] },
          { label: t.accountsTab, children: [
            { type: 'select', label: t.currentAccount, bind: 'data.selectedAccount', options: { $: 'data.accountOptions' }, onChange: 'switch-account' },
            { type: 'select', label: t.currentPlan, bind: 'data.currentPlan', options: planOptions(t), onChange: 'set-plan' },
            { type: 'toggle', label: t.autoSwitch, bind: 'data.autoSwitch', onChange: 'auto-switch' },
            { type: 'collapsible', label: t.addAccount, children: [
              { type: 'form', label: t.addAccount, submit: 'add-account', submitLabel: t.add, children: [
                { type: 'textField', label: t.name, bind: 'data.form.name', required: true, maxLength: 80 },
                { type: 'textField', label: t.key, bind: 'data.form.key', required: true, maxLength: 400, placeholder: t.keyPlaceholder },
                { type: 'select', label: t.plan, bind: 'data.form.plan', options: planOptions(t) },
              ] },
              { type: 'text', text: t.keyWarning, style: { size: 'caption', color: 'gray' } },
            ] },
            { type: 'collapsible', label: t.dangerZone, children: [
              { type: 'text', text: t.removeHint, style: { size: 'caption', color: 'gray' } },
              { type: 'confirm', id: 'remove-current', confirmLabel: t.removeCurrent, cancelLabel: t.cancel },
            ] },
          ] },
          { label: t.modelsTab, children: [
            { type: 'textField', label: t.searchModels, bind: 'data.modelQuery', onChange: 'model-search', placeholder: t.searchPlaceholder },
            { type: 'options', id: 'models-toggle', multi: true, options: { $: 'data.modelOptions' }, selected: { $: 'data.modelSelected' } },
            { type: 'text', text: { $: 'data.modelPageLabel' }, style: { size: 'caption', color: 'gray' } },
            { type: 'actions', items: [
              { label: t.prevPage, action: 'models-prev' },
              { label: t.nextPage, action: 'models-next' },
            ] },
            { type: 'text', text: { $: 'data.modelsNote' }, style: { size: 'caption', color: 'gray' } },
            { type: 'actions', items: [
              { label: t.enableAll, action: 'models-all-on' },
              { label: t.disableAll, action: 'models-all-off' },
              { label: t.refreshModels, action: 'refresh-models', icon: 'refresh' },
            ] },
          ] },
        ],
      }
    }

    const v1View = (caps?: Caps): object => {
      const t = COPY[language(caps?.locale)]
      return {
        type: 'stack',
        children: [
          { type: 'keyValue', items: [
            [t.accounts, { $: 'data.accountLabel' }],
            [t.plan, { $: 'data.planLabel' }],
            [t.updated, { $: 'data.updated' }],
          ] },
          { type: 'list', items: { $: 'data.quotaRows' } },
          { type: 'text', text: t.accounts, tone: 'muted' },
          { type: 'list', items: { $: 'data.accounts' } },
          { type: 'text', text: t.models, tone: 'muted' },
          { type: 'list', items: { $: 'data.models' } },
          { type: 'actions', items: [{ label: t.refreshQuota, action: 'refresh-quota', icon: 'refresh' }] },
        ],
      }
    }

    bridge.panel('go-console', {
      view: (_scope, caps) => {
        const components = caps?.components ?? []
        const canEdit = ['form', 'textField', 'select', 'tabs', 'options', 'collapsible'].every(component => components.includes(component))
        return canEdit ? v2View(caps) : v1View(caps)
      },
      data: (scope, emit, caps) => {
        const normalized: Scope = isScope(scope) ? scope as Scope : {}
        const locale = language(caps?.locale)
        const push = (): void => {
          try { emit(build(normalized, locale)) } catch { /* one failed snapshot must not break the subscription */ }
        }
        const listener = { scope: normalized, emit, locale }
        listeners.add(listener)
        syncQuotaTimer()
        push()
        void readQuota(activeRef(normalized), false)
        void readModels(false)
        return () => { listeners.delete(listener); syncQuotaTimer() }
      },
      actions: {
        'refresh-quota': (scope, event) => {
          const normalized: Scope = isScope(scope) ? scope as Scope : {}
          void readQuota(activeRef(normalized), true)
          return { toast: COPY[language(event.locale)].refreshStarted }
        },
        'refresh-models': (_scope, event) => {
          void readModels(true)
          return { toast: COPY[language(event.locale)].refreshStarted }
        },
        'switch-account': async (scope, event) => {
          const normalized: Scope = isScope(scope) ? scope as Scope : {}
          const locale = language(event.locale)
          const index = Number(eventString(event, 'value'))
          const account = Number.isInteger(index) ? accountsOf(config())[index] : undefined
          if (!account) return { toast: COPY[locale].switchFailed }
          try {
            if (typeof normalized.sessionId === 'string' && normalized.sessionId.length > 0) {
              options.accountManager.selectSession(normalized.sessionId, account.apiKeyEnv)
            } else {
              const status = await options.accountManager.execute({ kind: 'select', ref: account.apiKeyEnv })
              if (status !== 'applied') return { toast: COPY[locale].switchFailed }
            }
            notify()
            void readQuota(activeRef(normalized), true)
            syncQuotaTimer()
            return { toast: COPY[locale].switched }
          } catch { return { toast: COPY[locale].switchFailed } }
        },
        'set-plan': async (scope, event) => {
          const normalized: Scope = isScope(scope) ? scope as Scope : {}
          const locale = language(event.locale)
          const plan = eventString(event, 'value') as GoPlan
          if (!GO_PLANS.includes(plan)) return { toast: COPY[locale].planFailed }
          const status = await options.accountManager.execute({ kind: 'set-plan', ref: activeRef(normalized), plan })
          notify()
          return { toast: status === 'applied' ? COPY[locale].planChanged : COPY[locale].planFailed }
        },
        'auto-switch': async (_scope, event) => {
          const locale = language(event.locale)
          const value = eventBoolean(event)
          if (value === undefined) return { toast: COPY[locale].autoFailed }
          const status = await options.accountManager.execute({ kind: 'auto-switch', value })
          notify()
          return { toast: status === 'applied' ? COPY[locale].autoChanged : COPY[locale].autoFailed }
        },
        'model-search': (_scope, event) => {
          state.modelQuery = eventString(event, 'value')
          state.modelPage = 0
          notify()
          return undefined
        },
        'models-prev': (_scope, event) => {
          const locale = language(event.locale)
          const pageCount = Math.max(1, Math.ceil(filteredModels(modelCache.catalog, state.modelQuery).length / MODEL_PAGE_SIZE))
          state.modelPage = Math.max(0, Math.min(pageCount - 1, state.modelPage - 1))
          notify()
          return { toast: COPY[locale].pageLabel(state.modelPage + 1, pageCount) }
        },
        'models-next': (_scope, event) => {
          const locale = language(event.locale)
          const pageCount = Math.max(1, Math.ceil(filteredModels(modelCache.catalog, state.modelQuery).length / MODEL_PAGE_SIZE))
          state.modelPage = Math.max(0, Math.min(pageCount - 1, state.modelPage + 1))
          notify()
          return { toast: COPY[locale].pageLabel(state.modelPage + 1, pageCount) }
        },
        'models-toggle': async (_scope, event) => {
          const locale = language(event.locale)
          const payload = event.value as { values?: unknown } | undefined
          const selected = new Set(Array.isArray(payload?.values) ? payload.values.filter(value => typeof value === 'string') : [])
          const cfg = config()
          const filtered = filteredModels(modelCache.catalog, state.modelQuery)
          const pageCount = Math.max(1, Math.ceil(filtered.length / MODEL_PAGE_SIZE))
          const page = Math.min(Math.max(0, state.modelPage), pageCount - 1)
          const pageModels = filtered.slice(page * MODEL_PAGE_SIZE, (page + 1) * MODEL_PAGE_SIZE)
          const next = { ...(cfg.modelVisibility ?? {}) }
          for (const model of pageModels) next[model.id] = selected.has(model.id)
          const status = await options.accountManager.updateProfile({ modelVisibility: next })
          notify()
          return { toast: status === 'applied' ? COPY[locale].toggled : COPY[locale].toggleFailed }
        },
        'models-all-on': async (_scope, event) => {
          const locale = language(event.locale)
          const cfg = config()
          const needle = state.modelQuery.trim().toLowerCase()
          const next = { ...(cfg.modelVisibility ?? {}) }
          for (const model of modelCache.catalog?.models ?? []) {
            if (model.configurationMissing) continue
            if (needle && !model.id.toLowerCase().includes(needle) && !modelName(model).toLowerCase().includes(needle)) continue
            next[model.id] = true
          }
          const status = await options.accountManager.updateProfile({ modelVisibility: next })
          notify()
          return { toast: status === 'applied' ? COPY[locale].allUpdated : COPY[locale].toggleFailed }
        },
        'models-all-off': async (_scope, event) => {
          const locale = language(event.locale)
          const cfg = config()
          const needle = state.modelQuery.trim().toLowerCase()
          const next = { ...(cfg.modelVisibility ?? {}) }
          for (const model of modelCache.catalog?.models ?? []) {
            if (model.configurationMissing) continue
            if (needle && !model.id.toLowerCase().includes(needle) && !modelName(model).toLowerCase().includes(needle)) continue
            next[model.id] = false
          }
          const status = await options.accountManager.updateProfile({ modelVisibility: next })
          notify()
          return { toast: status === 'applied' ? COPY[locale].allUpdated : COPY[locale].toggleFailed }
        },
        'add-account': (scope, event) => {
          const normalized: Scope = isScope(scope) ? scope as Scope : {}
          const payload = event.value as { values?: unknown } | undefined
          const values = payload?.values
          const locale = language(event.locale)
          const name = formValue(values, 'name')
          const key = formValue(values, 'key')
          const plan = formValue(values, 'plan') ?? FORM_PLAN_DEFAULT
          return {
            pending: { label: locale === 'zh' ? '正在添加账号…' : 'Adding account…', timeoutMs: 20_000 },
            result: async () => {
              if (typeof name !== 'string' || name.trim().length === 0 || name.trim().length > 80
                || typeof key !== 'string' || key.trim().length === 0 || key.length > 400
                || typeof plan !== 'string' || !GO_PLANS.includes(plan as GoPlan)) {
                state.notice = COPY[locale].addFailed
                notify()
                return { patch: { notice: state.notice, form: { key: '' } } }
              }
              const id = randomUUID().replaceAll('-', '')
              const status = await options.accountManager.execute({ kind: 'add', id, name: name.trim(), key: key.trim(), plan: plan as GoPlan })
              if (status === 'applied') {
                state.notice = COPY[locale].addedSelect
                notify()
                void readQuota(activeRef(normalized), true)
                syncQuotaTimer()
                return [{ type: 'patch', data: { form: { name: '', key: '', plan: FORM_PLAN_DEFAULT } } }, { type: 'toast', text: COPY[locale].added }]
              }
              state.notice = COPY[locale].addFailed
              notify()
              return { patch: { notice: state.notice, form: { key: '' } } }
            },
          }
        },
        'remove-current': async (scope, event) => {
          const normalized: Scope = isScope(scope) ? scope as Scope : {}
          const locale = language(event.locale)
          const confirmed = (event.value as { confirmed?: unknown } | undefined)?.confirmed === true
          if (!confirmed) return undefined
          const ref = activeRef(normalized)
          const account = accountsOf(config()).find(entry => entry.apiKeyEnv === ref)
          if (!account || account.id.startsWith('legacy:')) return { toast: COPY[locale].removeFailed }
          const status = await options.accountManager.execute({ kind: 'remove', ref })
          if (status === 'applied') {
            notify()
            void readQuota(activeRef(normalized), true)
            syncQuotaTimer()
          }
          return { toast: status === 'applied' ? COPY[locale].removed : COPY[locale].removeFailed }
        },
      },
    })

    if (typeof bridge.strip === 'function') {
      bridge.strip('go-quota', (scope, emit, caps) => {
        const normalized: Scope = isScope(scope) ? scope as Scope : {}
        const locale = language(caps?.locale)
        const listener: StripListener = { scope: normalized, emit, locale }
        stripListeners.add(listener)
        try { emit(stripPayload(normalized, locale)) } catch { /* one failed snapshot must not break the subscription */ }
        syncQuotaTimer()
        void readQuota(activeRef(normalized), false)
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
