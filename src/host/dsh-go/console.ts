import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-settings'
import { remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import type { GoAccountManager } from '../accounts/index.ts'
import type { GoUsageService } from '../usage.ts'
import type { GoModelsService } from '../llm/catalog.ts'
import type { OpencodeGoConfig } from '../config.ts'
import {
  accountPlanOf,
  previewRefOf, usesAccountPool,
  accountsOf,
  DEFAULT_GO_PLAN,
  isGoPlan,
  isModelEnabled,
  PROFILE_ENTRY_ID,
} from '../../shared/contracts.ts'
import { modelPage, modelData, type ModelCache, type ModelState } from './console-models.ts'
import { accountRows, poolView } from './console-pool.ts'
import { stripPayload, type QuotaCache } from './strip.ts'
import { consoleViews, type ConsoleAction } from './console-views.ts'
import {
  COPY,
  cleanAccountName,
  eventBoolean,
  eventString,
  eventStrings,
  formValue,
  isScope,
  language,
  noticeStyle,
  panelActions,
  planLabel,
  quotaProgress,
  scopeKey,
  sessionSubscriptions,
  updatedText,
  watchPanelInputs,
  type AccountFormState,
  type Caps,
  type ConsoleData,
  type DshGoBridge,
  type DshGoConsoleOptions,
  type Event,
  type PanelHandlers,
  type Locale,
  type Scope,
  type SelectOption,
  type StripData,
} from './shared.ts'

const QUOTA_TTL_MS = 30_000
const QUOTA_REFRESH_MS = 60_000
const MODEL_TTL_MS = 5 * 60_000
type PoolStatus = ReturnType<GoAccountManager['subagentPool']>

type NoticeDomain = 'quota' | 'accounts' | 'pool'
type NoticeTone = 'good' | 'warn' | 'bad' | 'info'

interface ConsoleState extends ModelState {
  notices: Record<NoticeDomain, { text: string; tone: NoticeTone }>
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
  form: { add: { name: '', key: '', plan: DEFAULT_GO_PLAN, participate: false }, rename: '', key: '' },
})

interface Listener { consoleOpen: boolean; scope: Scope; emit: (data: ConsoleData) => void; locale: Locale }
interface StripListener { scope: Scope; emit: (data: StripData) => void; locale: Locale }

const toneColor = (tone: NoticeTone): 'green' | 'amber' | 'red' | 'gray' =>
  tone === 'good' ? 'green' : tone === 'bad' ? 'red' : tone === 'warn' ? 'amber' : 'gray'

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
    const activeRef = (scope: Scope): string => sessionFor(scope)?.ref ?? previewRefOf(config())

    const accountForId = (id: string) => accountsOf(config()).find(account => account.id === id)
    const poolStatus = (): PoolStatus => {
      try { return options.accountManager.subagentPool() } catch {
        return { accounts: [], eligibleRefs: [], configuredCount: 0, ready: false }
      }
    }

    const stripFor = (scope: Scope, locale: Locale) => {
      const ref = activeRef(scope)
      return stripPayload(config(), ref, quotaCache.get(ref), locale)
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
        try { listener.emit(stripFor(listener.scope, listener.locale)) } catch {}
      }
    }

    const readQuota = (ref: string, force: boolean): Promise<void> => {
      const cached = quotaCache.get(ref)
      const fresh = cached !== undefined && !force && now() - cached.at < QUOTA_TTL_MS && cached.usage !== undefined
      if (fresh) return Promise.resolve()
      const running = quotaInflight.get(ref)
      if (running) return running
      const task = usage.readAccount(ref).then(value => {
        if (quotaInflight.get(ref) === task) quotaCache.set(ref, { usage: value, at: now() })
      }, error => {
        if (quotaInflight.get(ref) !== task) return
        const failure = remoteErrorOf(error)
        const details = failure?.code === 'opencode-go/usage-unavailable' ? failure.details : undefined
        const retain = !details?.missingCredential && details?.retainPrevious && details.source && details.source === cached?.usage?.source
        quotaCache.set(ref, {
          ...(retain ? { usage: cached.usage } : {}),
          at: retain ? cached.at : 0,
          failure: details?.missingCredential ? 'missing' : 'unavailable',
        })
      }).finally(() => {
        if (quotaInflight.get(ref) !== task) return
        quotaInflight.delete(ref)
        notify()
      })
      quotaInflight.set(ref, task)
      return task
    }

    const readModels = (force: boolean): Promise<void> => {
      if (!force && modelCache.catalog && now() - modelCache.at < MODEL_TTL_MS) return Promise.resolve()
      if (modelInflight) return modelInflight
      modelCache = { ...modelCache, loading: true }
      const task = models.read().then(catalog => {
        if (modelInflight === task) modelCache = { catalog, at: now() }
      }, () => {
        if (modelInflight === task) modelCache = { ...modelCache, at: now(), error: true }
      }).finally(() => {
        if (modelInflight !== task) return
        modelInflight = undefined
        notify()
      })
      modelInflight = task
      return task
    }

    let loadTimer: ReturnType<typeof setInterval> | undefined
    let quotaTimer: ReturnType<typeof setInterval> | undefined
    const interestedRefs = (): Set<string> => {
      const refs = new Set<string>()
      if (accountsOf(config()).length === 0) return refs
      for (const listener of listeners) {
        if (!listener.consoleOpen) continue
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
      const showLoads = listeners.size > 0 && usesAccountPool(config()) && config().accounts.length > 1
      if (showLoads && !loadTimer) {
        loadTimer = setInterval(() => {
          for (const listener of listeners) {
            try { listener.emit(build(listener.scope, listener.locale)) } catch {}
          }
        }, 3000)
        loadTimer.unref()
      } else if (!showLoads && loadTimer) {
        clearInterval(loadTimer)
        loadTimer = undefined
      }
      const subscribed = [...listeners].some(listener => listener.consoleOpen) || config().showComposerQuota && stripListeners.size > 0
      if (!subscribed) {
        if (quotaTimer !== undefined) { clearInterval(quotaTimer); quotaTimer = undefined }
        return
      }
      if (quotaTimer !== undefined) return
      quotaTimer = setInterval(() => {
        refreshInterested()
        notify()
      }, QUOTA_REFRESH_MS)
      quotaTimer.unref()
    }
    ready.effect(() => () => {
      if (loadTimer) clearInterval(loadTimer)
      listeners.clear()
      stripListeners.clear()
      states.clear()
      quotaCache.clear()
      quotaInflight.clear()
      modelInflight = undefined
      if (quotaTimer !== undefined) { clearInterval(quotaTimer); quotaTimer = undefined }
    })

    function build(scope: Scope, locale: Locale): ConsoleData {
      const t = COPY[locale]
      const state = stateFor(scope)
      const cfg = config()
      const session = sessionFor(scope)
      const ref = session?.ref ?? previewRefOf(cfg)
      const unified = usesAccountPool(cfg)
      const accounts = accountsOf(cfg)
      const pool = poolStatus()
      const rows = accountRows(accounts, cfg, ref, pool, t)
      const activeRow = rows.find(row => row.active)
      const focused = rows.find(row => row.id === state.accountId) ?? activeRow ?? rows[0] ?? null
      state.accountId = focused?.id
      const previewAccount = rows.find(row => row.id === state.previewId) ?? activeRow ?? rows[0]
      const previewId = previewAccount?.id ?? ''
      const preview = quotaCache.get(accounts.find(account => account.id === previewId)?.apiKeyEnv ?? ref)
      const failure = preview?.failure
      const error = failure === 'missing' ? t.missingCredential : failure === 'unavailable' ? t.unavailable : undefined
      const quota = quotaProgress(preview?.usage, locale, now(), error)
      const sessionNotice = session?.notice
      const accountName = (ref: string) => cleanAccountName(accounts.find(account => account.apiKeyEnv === ref)?.name ?? '') || t.defaultAccount
      const fallbackNotice = sessionNotice
        ? t.fallbackNotice(accountName(sessionNotice.fromRef), accountName(sessionNotice.toRef))
        : ''
      const quotaNotice = [fallbackNotice, failure ? (error ?? t.unavailable) : state.notices.quota.text || updatedText(preview?.at ?? 0, locale, now())]
        .filter(Boolean).join(' · ')
      const quotaNoticeColor = failure ? 'amber' : state.notices.quota.text ? toneColor(state.notices.quota.tone) : fallbackNotice ? 'amber' : 'gray'
      const accountsNotice = state.notices.accounts.text || (rows.length === 0 ? t.accountsEmptyHint : unified ? '' : t.accountsHint)
      const accountsNoticeColor = state.notices.accounts.text ? toneColor(state.notices.accounts.tone) : 'gray'
      const poolNotice = state.notices.pool.text || t.poolEnabledHint
      const poolNoticeColor = state.notices.pool.text ? toneColor(state.notices.pool.tone) : 'gray'
      const accountOptions: SelectOption[] = rows.map(row => ({
        label: t.accountOption(row.label, row.plan),
        value: row.id,
      }))
      const currentPlan = accountPlanOf(accounts.find(account => account.apiKeyEnv === ref), cfg.goPlan)
      const renameValue = state.form.rename || (focused ? focused.label : '')
      const scopeLabel = session?.ref ? t.scopeSession : unified ? t.unifiedPool : t.scopeDefault
      const scopeHint = unified ? t.routeHint : session?.ref ? t.scopeHintSession : t.scopeHintDefault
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
        previewAccountId: previewId,
        previewAccountLabel: previewAccount?.label ?? t.defaultAccount,
        previewPlanLabel: previewAccount?.plan ?? planLabel(cfg.goPlan),
        previewIsActive: previewId === (activeRow?.id ?? ''),
        previewOptions: accountOptions,
        accountOptions,
        selectedAccount: activeRow?.id ?? '',
        focusedAccountId: focused?.id ?? '',
        accountsSummary: rows.length === 0 ? t.noAccounts : unified
          ? t.poolSummary(pool.eligibleRefs.length - (pool.coolingRefs?.length ?? 0), rows.length) : t.accountsSummary(rows.length, activeRow?.label ?? t.defaultAccount),
        accountRows: rows,
        focusedAccount: focused,
        focusedEnabled: focused?.participate === true,
        focusedPlan: focused ? accountPlanOf(accounts.find(account => account.id === focused.id), cfg.goPlan) : cfg.goPlan,
        currentPlan,
        autoSwitch: cfg.autoSwitch === true,
        pool: poolView(cfg, pool, rows, t),
        ...modelData(state, locale, cfg, currentPlan, modelCache, now()),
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

    const removeFocused = (scope: Scope, event: Event, locale: Locale) => {
      const t = COPY[locale]
      const state = stateFor(scope)
      const confirmed = (event.value as { confirmed?: unknown } | undefined)?.confirmed === true
      if (!confirmed) return undefined
      const account = accountForId(state.accountId ?? '')
      if (!account) return patchNotice(scope, 'accounts', t.removeFailed, 'bad')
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
            const nextRename = nextFocused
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

    const switchQuotaAccount = async (scope: Scope, event: Event) => {
      const state = stateFor(scope)
      const t = COPY[language(event.locale)]
      const failed = () => ({ toast: t.switchFailed })
      const account = state.previewId ? accountForId(state.previewId) : accountsOf(config()).find(row => row.apiKeyEnv === activeRef(scope))
      if (!account) return failed()
      if (account.apiKeyEnv === activeRef(scope)) return { toast: t.alreadyCurrent }
      try {
        if (typeof scope.sessionId === 'string' && scope.sessionId.length > 0) {
          options.accountManager.selectSession(scope.sessionId, account.apiKeyEnv)
        } else {
          if (usesAccountPool(config())) return failed()
          const status = await options.accountManager.execute({ kind: 'select', ref: account.apiKeyEnv })
          if (status !== 'applied') return failed()
        }
        state.accountId = account.id
        state.previewId = undefined
        publishNotice(scope, 'quota', t.switched, 'good')
        void readQuota(activeRef(scope), true)
        syncQuotaTimer()
        return { toast: t.switched }
      } catch { return failed() }
    }

    const turnModelPage = (scope: Scope, offset: -1 | 1) => {
      const state = stateFor(scope)
      state.modelPage = modelPage(state, modelCache, offset).page
      notify(scope)
    }

    const setModelVisibility = async (scope: Scope, event: Event, selection: boolean | string) => {
      const t = COPY[language(event.locale)]
      const { filtered, pageModels } = modelPage(stateFor(scope), modelCache)
      const settings = ready.get('settings')
      const row = settings?.describe().find(row => row.ns === PROFILE_ENTRY_ID)
      if (!settings || !row) return { toast: t.toggleFailed }
      const visibility = (row.value as OpencodeGoConfig).modelVisibility
      const bulk = typeof selection === 'boolean'
      // A tap identifies one specific change. Never interpret a stale page as a new set of unchecked rows.
      const next = bulk ? selection : selection.startsWith('on:')
      const targets = bulk ? filtered : pageModels.filter(model => {
        const prefix = isModelEnabled(model, visibility) ? 'off:' : 'on:'
        return selection === prefix + model.id
      })
      if (!targets.length) return { toast: t.toggleFailed }
      const ops = targets.map(model => ({ op: 'set' as const, path: ['modelVisibility', model.id], value: next }))
      try {
        await settings.mutate(row.ns, ops, row.revision)
        notify()
        return { toast: bulk ? t.allUpdated : t.toggled }
      } catch {
        notify()
        return { toast: t.toggleFailed }
      }
    }

    const moveAccount = async (scope: Scope, event: Event, direction: -1 | 1) => {
      const t = COPY[language(event.locale)]
      const id = stateFor(scope).accountId
      const accounts = accountsOf(config())
      const from = accounts.findIndex(account => account.id === id)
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

    const selectPool = async (scope: Scope, event: Event, kind: 'select-eligible-subagent-pool' | 'clear-subagent-pool') => {
      const t = COPY[language(event.locale)]
      const status = await options.accountManager.execute({ kind })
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
        void readModels(true)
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
        state.accountId = account.id
        state.form.rename = cleanAccountName(account.name) || COPY[locale].defaultAccount
        state.form.key = ''
        state.notices.accounts = { text: '', tone: 'info' }
        notify(scope)
        return {
          patch: {
            focusedAccountId: account.id,
            focusedPlan: accountPlanOf(account, cfg.goPlan),
            focusedEnabled: account.enabled !== false,
            accountsNotice: usesAccountPool(cfg) ? COPY[locale].routeHint : COPY[locale].accountsHint,
            accountsNoticeColor: 'gray',
            accountsNoticeStyle: noticeStyle('gray'),
            form: { rename: state.form.rename, key: '' },
          },
        }
      },
      'switch-preview': (scope, event) => switchQuotaAccount(scope, event),
      'set-default-account': async (scope, event) => {
        const state = stateFor(scope)
        const t = COPY[language(event.locale)]
        const account = accountForId(state.accountId ?? '')
        if (!account) return { toast: t.switchFailed }
        const status = await options.accountManager.execute({ kind: 'select', ref: account.apiKeyEnv })
        if (status === 'applied') {
          state.accountId = account.id
          state.previewId = undefined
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
        if (!account || account.enabled === false) return { toast: t.switchFailed }
        try { options.accountManager.selectSession(scope.sessionId, account.apiKeyEnv) }
        catch { return { toast: t.switchFailed } }
        state.accountId = account.id
        state.previewId = undefined
        setNotice(scope, 'accounts', t.switched, 'good')
        notify(scope)
        void readQuota(activeRef(scope), true)
        syncQuotaTimer()
        return { toast: t.switched }
      },
      'set-plan': async (scope, event) => {
        const state = stateFor(scope)
        const t = COPY[language(event.locale)]
        const plan = eventString(event, 'value')
        if (!isGoPlan(plan)) return patchNotice(scope, 'accounts', t.planFailed, 'bad')
        const focused = accountForId(state.accountId ?? '')
        const ref = focused?.apiKeyEnv ?? activeRef(scope)
        const status = await options.accountManager.execute({ kind: 'set-plan', ref, plan })
        return publishNotice(scope, 'accounts', status === 'applied' ? t.planChanged : t.planFailed, status === 'applied' ? 'good' : 'bad')
      },
      'enable-pool': async (scope, event) => {
        const t = COPY[language(event.locale)]
        const status = await options.accountManager.execute({ kind: 'enable-pool' })
        return publishNotice(scope, 'accounts', status === 'applied' ? t.migrateHint : t.poolChangeFailed, status === 'applied' ? 'good' : 'bad')
      },
      'set-account-enabled': async (scope, event) => {
        const t = COPY[language(event.locale)]
        const account = accountForId(stateFor(scope).accountId ?? '')
        const value = eventBoolean(event)
        if (!account || value === undefined) return patchNotice(scope, 'accounts', t.poolChangeFailed, 'bad')
        const status = await options.accountManager.execute({ kind: 'set-account-enabled', ref: account.apiKeyEnv, value })
        notify()
        if (status !== 'applied') return { patch: { focusedEnabled: account.enabled !== false }, toast: t.poolChangeFailed }
        return publishNotice(scope, 'accounts', t.routeHint, 'good')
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
        if (!ids || ids.some(id => !accountForId(id))) return patchNotice(scope, 'pool', t.poolChangeFailed, 'bad')
        const status = await options.accountManager.execute({ kind: 'set-subagent-pool', ids })
        return publishNotice(scope, 'pool', status === 'applied' ? t.poolChanged : t.poolChangeFailed, status === 'applied' ? 'good' : 'bad')
      },
      'pool-select-all': (scope, event) => selectPool(scope, event, 'select-eligible-subagent-pool'),
      'pool-clear': (scope, event) => selectPool(scope, event, 'clear-subagent-pool'),
      'model-search': (scope, event) => {
        const state = stateFor(scope)
        state.modelQuery = eventString(event, 'value')
        state.modelPage = 0
        notify(scope)
        return undefined
      },
      'models-prev': scope => turnModelPage(scope, -1),
      'models-next': scope => turnModelPage(scope, 1),
      'models-toggle': (scope, event) => {
        const ids = eventStrings(event)
        const selection = ids ? (ids.length === 1 ? ids[0] : '') : eventString(event, 'value')
        if (!selection) return undefined
        return setModelVisibility(scope, event, selection)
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
        if (!account || typeof name !== 'string' || name.trim().length === 0 || name.trim().length > 80) {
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
            if (!account || typeof key !== 'string' || key.trim().length === 0 || key.length > 400) {
              return publishNotice(scope, 'accounts', t.accountKeyReplaceFailed, 'bad')
            }
            const previous = quotaCache.get(account.apiKeyEnv)
            const pending = quotaInflight.get(account.apiKeyEnv)
            const status = await options.accountManager.execute({ kind: 'replace-key', ref: account.apiKeyEnv, key: key.trim() })
            if (status === 'applied') {
              if (previous === quotaCache.get(account.apiKeyEnv) && pending === quotaInflight.get(account.apiKeyEnv)) {
                quotaCache.delete(account.apiKeyEnv)
                quotaInflight.delete(account.apiKeyEnv)
                refreshInterested()
              }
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
        const plan = formValue(values, 'add.plan') ?? DEFAULT_GO_PLAN
        const participate = formValue(values, 'add.participate') === true
        return {
          pending: { label: locale === 'zh' ? '正在添加账号…' : 'Adding account…', timeoutMs: 20_000 },
          result: async () => {
            if (typeof name !== 'string' || name.trim().length === 0 || name.trim().length > 80
              || typeof key !== 'string' || key.trim().length === 0 || key.length > 400
              || !isGoPlan(plan)) {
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
            const status = await options.accountManager.execute({ kind: 'add', id, name: name.trim(), key: key.trim(), plan, participate })
            if (status === 'applied') {
              state.form.add = { name: '', key: '', plan: DEFAULT_GO_PLAN, participate: false }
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
                    form: { add: { name: '', key: '', plan: DEFAULT_GO_PLAN, participate: false } },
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
    } satisfies PanelHandlers<ConsoleAction>)

    const watchSession = sessionSubscriptions(ready, options.accountManager, scope => {
      notify(scope)
      if (accountsOf(config()).length === 0) return
      const visible = [...listeners].some(listener => listener.consoleOpen && listener.scope.sessionId === scope.sessionId)
        || config().showComposerQuota && [...stripListeners].some(listener => listener.scope.sessionId === scope.sessionId)
      if (visible) void readQuota(activeRef(scope), false)
    })

    const data = (consoleOpen: boolean) => (scope: unknown, emit: (data: ConsoleData) => void, caps?: Caps): (() => void) => {
      const normalized: Scope = isScope(scope) ? scope : {}
      const locale = language(caps?.locale)
      const key = scopeKey(normalized)
      const first = ![...listeners].some(listener => scopeKey(listener.scope) === key)
      const push = (): void => {
        try { emit(build(normalized, locale)) } catch {}
      }
      const listener: Listener = { consoleOpen, scope: normalized, emit, locale }
      const release = watchSession(normalized)
      listeners.add(listener)
      if (first) {
        states.set(key, freshState())
      }
      syncQuotaTimer()
      push()
      if (consoleOpen && accountsOf(config()).length > 0) {
        void readQuota(activeRef(normalized), false)
        void readQuota(previewRef(normalized), false)
      }
      if (consoleOpen) void readModels(false)
      return () => {
        release()
        listeners.delete(listener)
        if (![...listeners].some(entry => scopeKey(entry.scope) === key)) states.delete(key)
        syncQuotaTimer()
      }
    }

    const { consoleView, accountsView } = consoleViews(() => accountsOf(config()).length, () => usesAccountPool(config()))
    bridge.panel('go-console', {
      view: consoleView,
      data: data(true),
      actions,
    })
    bridge.panel('go-accounts', {
      view: accountsView,
      data: data(false),
      actions,
    })

    bridge.strip('go-quota', (scope, emit, caps) => {
      const normalized: Scope = isScope(scope) ? scope : {}
      const locale = language(caps?.locale)
      const listener: StripListener = { scope: normalized, emit, locale }
      const release = watchSession(normalized)
      stripListeners.add(listener)
      try { emit(stripFor(normalized, locale)) } catch {}
      syncQuotaTimer()
      if (config().showComposerQuota && accountsOf(config()).length > 0) void readQuota(activeRef(normalized), false)
      return () => { release(); stripListeners.delete(listener); syncQuotaTimer() }
    })

    // A credentials probe may finish after an accounts-only panel has opened.
    ready.on('opencode-go/account-health-updated', () => notify())
    watchPanelInputs(ready, config, (networkChanged, changed) => {
      if (networkChanged) {
        quotaCache.clear()
        quotaInflight.clear()
        modelCache = { at: 0 }
        modelInflight = undefined
        if ([...listeners].some(listener => listener.consoleOpen)) void readModels(false)
      }
      for (const ref of changed) {
        quotaCache.delete(ref)
        quotaInflight.delete(ref)
      }
      notify()
      syncQuotaTimer()
      refreshInterested()
    })
  })
}
