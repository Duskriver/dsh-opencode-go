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
  type GoModel,
  type GoModelCatalog,
  type GoPlan,
  type GoUsage,
} from './contracts.ts'

const QUOTA_TTL_MS = 30_000
const MODEL_TTL_MS = 5 * 60_000
const MODEL_ROWS = 50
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
    sessionAccount: 'Session account', defaultScope: 'Default account',
  },
} as const

type Locale = keyof typeof COPY
type Scope = { sessionId?: string }
type Event = { value?: unknown; locale?: string }
type Caps = { locale?: string; components?: readonly string[] }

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

interface ConsoleData {
  accountLabel: string
  planLabel: string
  scopeLabel: string
  updated: string
  notice: string
  quota: ProgressRow[]
  quotaRows: LegacyRow[]
  accounts: ListRow[]
  currentPlan: GoPlan
  autoSwitch: boolean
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
}
interface QuotaCache {
  usage?: GoUsage
  at: number
  error?: string
  loading?: boolean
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

function modelRows(catalog: GoModelCatalog | undefined, visibility: Readonly<Record<string, boolean>> | undefined, query: string, locale: Locale): { rows: ListRow[]; note: string } {
  const t = COPY[locale]
  const all = (catalog?.models ?? []).filter(model => !model.configurationMissing)
  const needle = query.trim().toLowerCase()
  const filtered = needle
    ? all.filter(model => model.id.toLowerCase().includes(needle) || modelName(model).toLowerCase().includes(needle))
    : all
  const rows = filtered.slice(0, MODEL_ROWS).map((model): ListRow => {
    const enabled = isModelEnabled(model, visibility)
    return {
      title: modelName(model),
      subtitle: model.name?.trim() ? model.id : undefined,
      trailing: enabled ? (locale === 'zh' ? '开' : 'On') : (locale === 'zh' ? '关' : 'Off'),
      action: { id: 'toggle-model', args: { id: model.id } },
    }
  })
  const note = !catalog
    ? t.loading
    : filtered.length === 0
      ? t.noModels
      : t.showing(Math.min(filtered.length, MODEL_ROWS), filtered.length)
  return { rows, note }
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
    const state: ConsoleState = { notice: '', modelQuery: '' }
    const listeners = new Set<{ scope: Scope; emit: (data: ConsoleData) => void; locale: Locale }>()
    const quotaCache = new Map<string, QuotaCache>()
    const quotaInflight = new Map<string, Promise<void>>()
    let modelCache: ModelCache = { at: 0 }
    let modelInflight: Promise<void> | undefined

    const config = (): OpencodeGoConfig => options.current()

    const notify = (): void => {
      for (const listener of listeners) {
        try { listener.emit(build(listener.scope, listener.locale)) } catch { /* one subscriber must not break the rest */ }
      }
    }

    const sessionRef = (scope: Scope): string | undefined => {
      if (typeof scope.sessionId !== 'string' || scope.sessionId.length === 0) return undefined
      try { return options.accountManager.sessionAccount(scope.sessionId).ref } catch { return undefined }
    }
    const activeRef = (scope: Scope): string => sessionRef(scope) ?? accountRefOf(config())
    const activeScopeLabel = (scope: Scope, locale: Locale): string => sessionRef(scope) ? COPY[locale].sessionAccount : COPY[locale].defaultScope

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
            error: missing ? COPY.en.missingCredential : COPY.en.unavailable,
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

    function build(scope: Scope, locale: Locale): ConsoleData {
      const t = COPY[locale]
      const cfg = config()
      const ref = activeRef(scope)
      const accounts = accountsOf(cfg)
      let activeIndex = accounts.findIndex(account => account.apiKeyEnv === ref)
      if (activeIndex < 0) activeIndex = 0
      const active = accounts[activeIndex]
      const quota = quotaCache.get(ref)
      const error = quota?.error
        ? (quota.error.startsWith('No API key') || quota.error.startsWith('还没有') ? t.missingCredential : t.unavailable)
        : undefined
      const rows = quotaRows(quota?.usage, locale, now(), error)
      const accountRows: ListRow[] = accounts.length === 0
        ? [{ title: t.noAccounts }]
        : accounts.map((account, index) => ({
            title: account.name?.trim() || t.defaultAccount,
            subtitle: PLAN_LABEL[accountPlanOf(account, cfg.goPlan)],
            ...(index === activeIndex ? { trailing: t.current } : {}),
            action: { id: 'switch', args: { index } },
          }))
      const modelView = modelRows(modelCache.catalog, cfg.modelVisibility, state.modelQuery, locale)
      if (!modelCache.catalog && modelCache.error) modelView.note = t.unavailable
      return {
        accountLabel: active?.name?.trim() || t.defaultAccount,
        planLabel: PLAN_LABEL[accountPlanOf(active, cfg.goPlan)],
        scopeLabel: activeScopeLabel(scope, locale),
        updated: updatedText(quota?.at ?? 0, locale, now()),
        notice: quota?.error === undefined ? state.notice : error ?? t.unavailable,
        quota: rows,
        quotaRows: rows.map(row => ({ title: row.label, subtitle: row.caption, trailing: `${row.percent}%` })),
        accounts: accountRows,
        currentPlan: accountPlanOf(active, cfg.goPlan),
        autoSwitch: cfg.autoSwitch === true,
        models: modelView.rows,
        modelQuery: state.modelQuery,
        modelsNote: modelView.note,
      }
    }

    const v2View = (caps?: Caps): object => {
      const t = COPY[language(caps?.locale)]
      return {
        v: 2,
        type: 'stack',
        accent: 'app',
        style: { gap: 'M' },
        children: [
          { type: 'keyValue', items: [
            [t.accounts, { $: 'data.accountLabel' }],
            [t.plan, { $: 'data.planLabel' }],
            [t.updated, { $: 'data.updated' }],
          ] },
          { type: 'progress', label: t.fiveHour, value: { $: 'data.quota.0.percent' }, caption: { $: 'data.quota.0.caption' }, tone: { $: 'data.quota.0.tone' } },
          { type: 'progress', label: t.weekly, value: { $: 'data.quota.1.percent' }, caption: { $: 'data.quota.1.caption' }, tone: { $: 'data.quota.1.tone' } },
          { type: 'progress', label: t.monthly, value: { $: 'data.quota.2.percent' }, caption: { $: 'data.quota.2.caption' }, tone: { $: 'data.quota.2.tone' } },
          { type: 'text', text: { $: 'data.notice' }, style: { size: 'caption', color: 'amber' } },
          { type: 'actions', items: [{ label: t.refreshQuota, action: 'refresh-quota', icon: 'refresh' }] },
          { type: 'divider' },
          { type: 'text', text: t.accounts, style: { size: 'subtitle', weight: 'semibold' } },
          { type: 'list', items: { $: 'data.accounts' } },
          { type: 'select', label: t.currentPlan, bind: 'data.currentPlan', options: planOptions(t), onChange: 'set-plan' },
          { type: 'toggle', label: t.autoSwitch, bind: 'data.autoSwitch', onChange: 'auto-switch' },
          { type: 'form', label: t.addAccount, submit: 'add-account', submitLabel: t.add, children: [
            { type: 'textField', label: t.name, bind: 'data.form.name', required: true, maxLength: 80 },
            { type: 'textField', label: t.key, bind: 'data.form.key', required: true, maxLength: 400, placeholder: t.keyPlaceholder },
            { type: 'select', label: t.plan, bind: 'data.form.plan', options: planOptions(t) },
          ] },
          { type: 'text', text: t.keyWarning, style: { size: 'caption', color: 'gray' } },
          { type: 'confirm', id: 'remove-current', confirmLabel: t.removeCurrent, cancelLabel: t.cancel },
          { type: 'divider' },
          { type: 'text', text: t.models, style: { size: 'subtitle', weight: 'semibold' } },
          { type: 'textField', label: t.searchModels, bind: 'data.modelQuery', onChange: 'model-search', placeholder: t.searchPlaceholder },
          { type: 'list', items: { $: 'data.models' } },
          { type: 'text', text: { $: 'data.modelsNote' }, style: { size: 'caption', color: 'gray' } },
          { type: 'actions', items: [
            { label: t.enableAll, action: 'models-all-on' },
            { label: t.disableAll, action: 'models-all-off' },
            { label: t.refreshModels, action: 'refresh-models', icon: 'refresh' },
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
        const canEdit = components.includes('form') && components.includes('textField') && components.includes('select')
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
        push()
        void readQuota(activeRef(normalized), false)
        void readModels(false)
        return () => { listeners.delete(listener) }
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
        switch: async (scope, event) => {
          const normalized: Scope = isScope(scope) ? scope as Scope : {}
          const locale = language(event.locale)
          const index = Number(eventString(event, 'index'))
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
          notify()
          return undefined
        },
        'toggle-model': async (_scope, event) => {
          const locale = language(event.locale)
          const id = eventString(event, 'id')
          const cfg = config()
          const model = modelCache.catalog?.models.find(entry => entry.id === id)
          if (!id || !model) return { toast: COPY[locale].toggleFailed }
          const next = { ...(cfg.modelVisibility ?? {}) }
          next[id] = !isModelEnabled(model, cfg.modelVisibility)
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
        'add-account': (_scope, event) => {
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
          notify()
          return { toast: status === 'applied' ? COPY[locale].removed : COPY[locale].removeFailed }
        },
      },
    })
  })
}
