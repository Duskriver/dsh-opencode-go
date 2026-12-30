import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { normalizeApiKey } from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-settings'
import { remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import type { GoAccountManager } from '../accounts/index.ts'
import type { GoUsageService } from '../usage.ts'
import type { GoModelsService } from '../llm/catalog.ts'
import { assertBaseURL, type OpencodeGoConfig } from '../config.ts'
import { diagnosticURL } from '../redaction.ts'
import {
  CONSOLE_BASE_URL,
  DEFAULT_BASE_URL,
  isConsoleGatewayURL,
  isGoGatewayURL,
  previewRefOf,
  accountModeOf, visibleAccounts,
  assertProxyURL,
  autoEnableModelOps,
  isModelEnabled,
  PROFILE_ENTRY_ID,
  type GoModelCatalog,
  type GoUsage,
  type SettingsWriteResult,
} from '../../shared/contracts.ts'
import { poolAveragePercents } from '../../shared/formatters.ts'
import { accountData, consoleViews, modelData, modelPage, type ConsoleAction, type ModelState } from './console-views.ts'
import {
  COPY,
  cleanAccountName,
  eventBoolean,
  eventString,
  eventStrings,
  failedReading,
  formValue,
  isScope,
  language,
  noticeStyle,
  panelActions,
  panelCache,
  panelScopes,
  quotaProgress,
  scopeKey,
  sessionSubscriptions,
  stripPayload,
  updatedText,
  watchPanelInputs,
  type Caps,
  type ConsoleData,
  type DshGoBridge,
  type PanelOptions,
  type Event,
  type PanelHandlers,
  type Locale,
  type Scope,
  type QuotaFailure,
  type StripData,
} from './shared.ts'

const QUOTA_TTL_MS = 30_000
const QUOTA_REFRESH_MS = 60_000
const QUOTA_POOL_STALE_MS = QUOTA_REFRESH_MS * 2
const MODEL_TTL_MS = 5 * 60_000
type PoolStatus = ReturnType<GoAccountManager['readPool']>

function hasProxyCredentials(raw: string): boolean {
  if (!raw.trim()) return false
  try {
    const url = new URL(raw)
    return Boolean(url.username || url.password)
  } catch {
    return false
  }
}

function displayProxyURL(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  return hasProxyCredentials(trimmed) ? diagnosticURL(trimmed) : trimmed
}

const accountNotice = (text: string, color: 'green' | 'red' | 'gray') => ({
  accountsNotice: text,
  accountsNoticeStyle: noticeStyle(color),
})

const settingsNotice = (text: string, color: 'green' | 'red' | 'gray') => ({
  settingsNotice: text,
  settingsNoticeStyle: noticeStyle(color),
})

interface ConsoleState extends ModelState {
  quotaNotice?: string
  accountNotice?: ReturnType<typeof accountNotice>
  settingsNotice?: ReturnType<typeof settingsNotice>
  accountId?: string
  previewId?: string
  rename?: string
}

const freshState = (): ConsoleState => ({ modelQuery: '', modelPage: 0, modelFilter: 'all' })

interface Listener { consoleOpen: boolean; scope: Scope; emit: (data: ConsoleData) => void; locale: Locale }
interface StripListener { scope: Scope; emit: (data: StripData) => void; locale: Locale }

export function installDshGoConsole(ctx: Context, options: PanelOptions): void {
  ctx.inject(['dshGo', 'opencodeGoUsage', 'opencodeGoModels'], ready => {
    const bridge = ready.get('dshGo') as DshGoBridge
    const usage = ready.get('opencodeGoUsage') as GoUsageService
    const models = ready.get('opencodeGoModels') as GoModelsService
    const now = options.now ?? (() => Date.now())
    const stripListeners = new Set<StripListener>()
    const { listeners, stateFor, subscribe, notify: notifyPanels } = panelScopes<ConsoleState, Listener>(
      ready, freshState, ({ consoleOpen, emit, scope, locale }) => emit(build(scope, locale, consoleOpen)),
    )
    const config = (): OpencodeGoConfig => options.current()

    const sessionFor = (scope: Scope) => {
      if (typeof scope.sessionId !== 'string' || scope.sessionId.length === 0) return undefined
      try { return options.accountManager.sessionAccount(scope.sessionId) } catch { return undefined }
    }
    const activeRef = (scope: Scope): string => sessionFor(scope)?.ref ?? previewRefOf(config())

    const accountForId = (id: string) => visibleAccounts(config()).find(account => account.id === id)
    const poolStatus = (): PoolStatus => {
      try { return options.accountManager.readPool() } catch {
        return { accounts: [], eligibleRefs: [], configuredCount: 0, ready: false, coolingRefs: [], loads: [] }
      }
    }

    const stripFor = (scope: Scope, locale: Locale) => {
      const ref = activeRef(scope)
      return stripPayload(config(), ref, quotas.get(ref), locale)
    }

    const previewRef = (scope: Scope): string => {
      const id = stateFor(scope).previewId
      if (id !== undefined) {
        const account = accountForId(id)
        if (account && account.enabled !== false) return account.apiKeyEnv
      }
      return activeRef(scope)
    }

    const notify = (only?: Scope): void => {
      notifyPanels(only)
      const key = only && scopeKey(only)
      for (const listener of stripListeners) {
        if (key !== undefined && scopeKey(listener.scope) !== key) continue
        try { listener.emit(stripFor(listener.scope, listener.locale)) } catch {}
      }
    }

    const quotas = panelCache<GoUsage, QuotaFailure>(ready, {
      ttl: QUOTA_TTL_MS, now, notify,
      failure(error, previous) {
        const failure = remoteErrorOf(error)
        const details = failure?.code === 'opencode-go/usage-unavailable' ? failure.details : undefined
        const kind: QuotaFailure = details?.missingCredential ? 'missing'
          : details?.reason === 'balance-only' ? 'balance-only'
            : details?.reason === 'no-go-subscription' ? 'no-go-subscription'
              : 'unavailable'
        return failedReading(previous, kind, details)
      },
    })
    const catalog = panelCache<GoModelCatalog, boolean>(ready, {
      ttl: MODEL_TTL_MS, now, notify,
      failure: (_error, previous) => ({ value: previous.value, at: now(), error: true }),
    })
    const readQuota = (ref: string, force = false) => ref ? quotas.load(ref, force, () => usage.readAccount(ref)) : undefined
    const eligiblePoolRefs = (): string[] => {
      const accountRefs = new Set(visibleAccounts(config()).map(account => account.apiKeyEnv))
      return [...new Set(poolStatus().eligibleRefs.filter(ref => accountRefs.has(ref)))]
    }
    const readScopeQuota = (scope: Scope, force = false) => {
      const refs = new Set<string>([activeRef(scope), previewRef(scope)])
      const eligible = eligiblePoolRefs()
      if (eligible.length >= 2) {
        for (const ref of eligible) refs.add(ref)
      }
      for (const ref of refs) void readQuota(ref, force)
    }
    const readModels = (force = false) => catalog.load('catalog', force, () => models.read())

    let loadTimer: ReturnType<typeof setInterval> | undefined
    let quotaTimer: ReturnType<typeof setInterval> | undefined
    const interestedRefs = (): Set<string> => {
      const refs = new Set<string>()
      if (visibleAccounts(config()).length === 0) return refs
      let anyConsoleOpen = false
      for (const listener of listeners) {
        if (!listener.consoleOpen) continue
        anyConsoleOpen = true
        refs.add(activeRef(listener.scope))
        refs.add(previewRef(listener.scope))
      }
      if (anyConsoleOpen) {
        const eligible = eligiblePoolRefs()
        if (eligible.length >= 2) {
          for (const ref of eligible) refs.add(ref)
        }
      }
      if (config().showComposerQuota) for (const listener of stripListeners) refs.add(activeRef(listener.scope))
      return refs
    }
    const refreshInterested = (): void => {
      for (const ref of interestedRefs()) void readQuota(ref)
    }
    const syncQuotaTimer = (): void => {
      const showLoads = listeners.size > 0 && config().accounts.length > 1
      if (showLoads && !loadTimer) {
        loadTimer = setInterval(notifyPanels, 3000)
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
      stripListeners.clear()
      if (quotaTimer) clearInterval(quotaTimer)
    })

    function build(scope: Scope, locale: Locale, consoleOpen: boolean): ConsoleData {
      const t = COPY[locale]
      const state = stateFor(scope)
      const cfg = config()
      const session = sessionFor(scope)
      const ref = session?.ref ?? previewRefOf(cfg)
      const accounts = visibleAccounts(cfg)
      const accountMode = accountModeOf(cfg)
      const single = accountMode === 'single'
      const pool = poolStatus()
      const {
        rows, activeRow, focused, details, accountList,
        eligibleRefs, readyCount, poolSummaryTag, poolSummaryTone, poolReadyValue, poolLoadValue,
      } = accountData(accounts, ref, state.accountId, pool, t, single)
      if (state.accountId !== focused?.id || state.rename === focused?.label) state.rename = undefined
      state.accountId = focused?.id
      const enabledRows = rows.filter(row => row.enabled)
      const previewAccount = enabledRows.find(row => row.id === state.previewId)
        ?? (activeRow?.enabled ? activeRow : undefined)
        ?? enabledRows[0]
        ?? activeRow
        ?? rows[0]
      if (state.previewId && !enabledRows.some(row => row.id === state.previewId)) state.previewId = undefined
      const previewId = previewAccount?.id ?? ''
      const preview = quotas.get(accounts.find(account => account.id === previewId)?.apiKeyEnv ?? ref)
      const balanceGateway = isConsoleGatewayURL(cfg.baseURL)
      const failure = preview?.error ?? (balanceGateway ? 'balance-only' : undefined)
      const error = failure === 'missing' ? t.missingCredential
        : failure === 'balance-only' ? t.balanceOnlyNotice
          : failure === 'no-go-subscription' ? t.noGoSubscriptionNotice
            : failure === 'unavailable' ? t.unavailable : undefined
      const currentNow = now()
      const quota = quotaProgress(balanceGateway ? undefined : preview?.value, locale, currentNow, error)
      const poolAverage = balanceGateway ? undefined : poolAveragePercents(eligibleRefs, poolRef => {
        const entry = quotas.get(poolRef)
        if (!entry?.value || entry.error || !entry.at) return undefined
        if (currentNow - entry.at >= QUOTA_POOL_STALE_MS) return undefined
        return entry.value
      })
      const quotaResets: ConsoleData['quotaResets'] = [
        [t.quotaReset5h, quota[0]?.resetText ?? '—'],
        [t.quotaResetWeek, quota[1]?.resetText ?? '—'],
        [t.quotaResetMonth, quota[2]?.resetText ?? '—'],
      ]
      if (poolAverage) {
        quotaResets.push({
          label: t.poolAverageLabel(eligibleRefs.length),
          value: poolAverage.map(pct => `${pct}%`).join(' · '),
          tone: 'info',
        })
      }
      const sessionNotice = session?.notice
      const accountName = (ref: string) => cleanAccountName(accounts.find(account => account.apiKeyEnv === ref)?.name ?? '') || t.defaultAccount
      const fallbackNotice = sessionNotice
        ? t.fallbackNotice(accountName(sessionNotice.fromRef), accountName(sessionNotice.toRef))
        : ''
      const quotaNotice = [fallbackNotice, error || state.quotaNotice || updatedText(preview?.at ?? 0, locale, currentNow)]
        .filter(Boolean).join(' · ')
      const quotaNoticeColor = failure === 'balance-only' ? 'gray' : failure ? 'amber' : state.quotaNotice ? 'green' : fallbackNotice ? 'amber' : 'gray'
      const scopeLabel = single ? t.single : session?.ref ? t.scopeSession : t.accountsTab
      const scopeHint = single ? ref ? t.singleHint : t.singleMissing : t.routeHint
      const gatewayPreset: 'go' | 'console' | 'custom' = isGoGatewayURL(cfg.baseURL) ? 'go'
        : balanceGateway ? 'console' : 'custom'
      const settingsFields = consoleOpen ? {
        settings: {
          enabled: cfg.enabled !== false,
          transport: (cfg.transport === 'http' ? 'http' : 'websocket') as 'websocket' | 'http',
          showComposerQuota: cfg.showComposerQuota !== false,
          gatewayPreset,
        },
        transportOptions: [
          { label: t.settingsTransportWs, value: 'websocket' },
          { label: t.settingsTransportHttp, value: 'http' },
        ],
        gatewayPresetOptions: [
          { label: t.settingsGatewayGo, value: 'go' },
          { label: t.settingsGatewayConsole, value: 'console' },
          { label: t.settingsGatewayCustom, value: 'custom' },
        ],
        ...(state.settingsNotice ?? settingsNotice('', 'gray')),
        proxyCredentialHint: hasProxyCredentials(cfg.proxyURL) ? t.settingsProxyRedacted : '',
      } : {}
      return {
        accountMode,
        accountModes: [{ label: t.single, value: 'single' }, { label: t.smart, value: 'smart' }],
        scopeLabel,
        scopeHint,
        scopeLine: `${scopeLabel} · ${scopeHint}`,
        accountLabel: activeRow?.label ?? (single && rows.length ? t.singleMissing : t.defaultAccount),
        poolSummaryTag: single ? t.single : poolSummaryTag,
        poolSummaryTone: single ? readyCount ? 'good' : 'muted' : poolSummaryTone,
        poolReadyValue,
        poolLoadValue,
        poolLoadCaption: t.poolLoadCaption,
        quotaNotice,
        quotaNoticeColor,
        quotaNoticeStyle: noticeStyle(quotaNoticeColor),
        ...(state.accountNotice ?? accountNotice(rows.length ? '' : t.accountsEmptyHint, 'gray')),
        quota,
        quotaResets,
        previewAccountId: previewId,
        previewAccountLabel: previewAccount?.label ?? t.defaultAccount,
        previewOptions: enabledRows.map(row => ({ label: row.label, value: row.id })),
        accountOptions: rows.map(row => ({
          label: row.enabled ? row.label : `${row.label} (${t.poolDisabled})`,
          value: row.id,
        })),
        accountList,
        focusedAccountId: focused?.id ?? '',
        focusedAccountTitle: focused?.label ?? t.accountDetails,
        accountsSummary: rows.length === 0 ? t.noAccounts : single ? scopeHint : t.poolSummary(readyCount, rows.length),
        accountRows: rows,
        focusedAccount: details,
        focusedEnabled: focused?.enabled === true,
        focusedAllowBalance: focused?.allowBalance === true,
        ...modelData(state, locale, cfg, catalog.get('catalog'), currentNow),
        ...settingsFields,
        form: {
          add: { name: '', key: '' },
          rename: state.rename ?? focused?.label ?? '',
          key: '',
          ...(consoleOpen
            ? { settings: { baseURL: cfg.baseURL, proxyURL: displayProxyURL(cfg.proxyURL) } }
            : {}),
        },
      }
    }

    const publishAccountNotice = (scope: Scope, text: string, color: 'red' | 'green', publish = true) => {
      const patch = accountNotice(text, color)
      stateFor(scope).accountNotice = patch
      if (publish) notify()
      return { patch }
    }

    const removeFocused = (scope: Scope, event: Event, locale: Locale) => {
      const t = COPY[locale]
      const state = stateFor(scope)
      const confirmed = (event.value as { confirmed?: unknown } | undefined)?.confirmed === true
      if (!confirmed) return undefined
      const account = accountForId(state.accountId ?? '')
      if (!account) return publishAccountNotice(scope, t.removeFailed, 'red', false)
      return {
        pending: { label: locale === 'zh' ? '正在删除账号…' : 'Removing account…', timeoutMs: 20_000 },
        result: async () => {
          const status = await options.accountManager.execute({ kind: 'remove', ref: account.apiKeyEnv })
          if (status === 'applied') {
            state.accountId = undefined
            state.previewId = undefined
            state.rename = undefined
            const remaining = visibleAccounts(config()).filter(entry => entry.apiKeyEnv !== account.apiKeyEnv)
            const ref = activeRef(scope)
            const nextFocused = remaining.find(entry => entry.apiKeyEnv === ref) ?? remaining[0]
            const nextRename = nextFocused
              ? (cleanAccountName(nextFocused.name) || COPY[locale].defaultAccount)
              : ''
            const noticeText = remaining.length === 0 ? t.removedRefresh : t.removed
            const { patch } = publishAccountNotice(scope, noticeText, 'green')
            if (nextFocused) void readQuota(nextFocused.apiKeyEnv, true)
            syncQuotaTimer()
            return [
              { type: 'patch', data: { ...patch, form: { rename: nextRename, key: '' } } },
              { type: 'toast', text: t.removed },
            ]
          }
          return publishAccountNotice(scope, t.removeFailed, 'red')
        },
      }
    }

    const switchAccount = (scope: Scope, event: Event, preview: boolean) => {
      const state = stateFor(scope)
      const t = COPY[language(event.locale)]
      const account = preview && !state.previewId
        ? visibleAccounts(config()).find(row => row.apiKeyEnv === activeRef(scope))
        : accountForId((preview ? state.previewId : state.accountId) ?? '')
      if (account?.enabled === false) return { toast: t.switchDisabled }
      if (typeof scope.sessionId !== 'string' || !scope.sessionId || !account) {
        return { toast: t.switchFailed }
      }
      if (preview && account.apiKeyEnv === activeRef(scope)) return { toast: t.alreadyCurrent }
      try { options.accountManager.selectSession(scope.sessionId, account.apiKeyEnv) }
      catch { return { toast: t.switchFailed } }
      if (state.accountId !== account.id) state.rename = undefined
      state.accountId = account.id
      state.previewId = undefined
      if (preview) state.quotaNotice = t.switched
      else state.accountNotice = accountNotice(t.switched, 'green')
      notify(preview ? undefined : scope)
      void readQuota(activeRef(scope), true)
      syncQuotaTimer()
      return { toast: t.switched }
    }

    const turnModelPage = (scope: Scope, offset: -1 | 1) => {
      const state = stateFor(scope)
      state.modelPage = modelPage(state, catalog.get('catalog'), config(), offset).page
      notify(scope)
    }

    const setModelVisibility = async (scope: Scope, event: Event, selection: boolean | string) => {
      const t = COPY[language(event.locale)]
      const settings = ready.get('settings')
      const row = settings?.describe().find(row => row.ns === PROFILE_ENTRY_ID)
      if (!settings || !row) return { toast: t.toggleFailed }
      const cfg = row.value as OpencodeGoConfig
      const { filtered, pageModels } = modelPage(stateFor(scope), catalog.get('catalog'), cfg)
      const bulk = typeof selection === 'boolean'
      // A tap identifies one specific change. Never interpret a stale page as a new set of unchecked rows.
      const next = bulk ? selection : selection.startsWith('on:')
      const targets = bulk ? filtered : pageModels.filter(model => {
        const prefix = isModelEnabled(model, cfg) ? 'off:' : 'on:'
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

    const publishSettingsNotice = (scope: Scope, text: string, color: 'red' | 'green', publish = true) => {
      const patch = settingsNotice(text, color)
      stateFor(scope).settingsNotice = patch
      if (publish) notify()
      return { patch }
    }

    const mutateSettings = async (
      scope: Scope,
      event: Event,
      ops: Array<{ op: 'set'; path: string[]; value: unknown }>,
      rollbackPatch?: Record<string, unknown> | (() => Record<string, unknown>),
      successPatch?: Record<string, unknown>,
    ) => {
      const t = COPY[language(event.locale)]
      const settings = ready.get('settings')
      const row = settings?.describe().find(entry => entry.ns === PROFILE_ENTRY_ID)
      const rollback = () => (typeof rollbackPatch === 'function' ? rollbackPatch() : rollbackPatch)
      if (!settings || !row) {
        const { patch } = publishSettingsNotice(scope, t.settingsSaveFailed, 'red')
        return { patch: { ...patch, ...rollback() }, toast: t.settingsSaveFailed }
      }
      try {
        await settings.mutate(row.ns, ops, row.revision)
        const { patch } = publishSettingsNotice(scope, t.settingsSaved, 'green')
        syncQuotaTimer()
        refreshInterested()
        return { patch: { ...patch, ...successPatch }, toast: t.settingsSaved }
      } catch {
        const { patch } = publishSettingsNotice(scope, t.settingsSaveFailed, 'red')
        return { patch: { ...patch, ...rollback() }, toast: t.settingsSaveFailed }
      }
    }

    const actions = panelActions({
      'refresh-quota': (scope, event) => {
        readScopeQuota(scope, true)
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
        const account = id ? accountForId(id) : undefined
        if (id && (!account || account.enabled === false)) return undefined
        state.previewId = id || undefined
        state.quotaNotice = undefined
        const ref = previewRef(scope)
        void readQuota(ref)
        notify(scope)
        return undefined
      },
      'focus-account': (scope, event) => {
        const state = stateFor(scope)
        const id = eventString(event, 'id') || eventString(event, 'value')
        const account = id ? accountForId(id) : undefined
        if (!account) return undefined
        const locale = language(event.locale)
        state.accountId = account.id
        state.rename = undefined
        state.accountNotice = undefined
        notify(scope)
        const label = cleanAccountName(account.name) || COPY[locale].defaultAccount
        return {
          patch: {
            focusedAccountId: account.id,
            focusedAccountTitle: label,
            focusedEnabled: account.enabled !== false,
            focusedAllowBalance: account.allowBalance === true,
            ...accountNotice(accountModeOf(config()) === 'single' ? COPY[locale].singleHint : COPY[locale].routeHint, 'gray'),
            form: { rename: label, key: '' },
          },
        }
      },
      'switch-preview': (scope, event) => switchAccount(scope, event, true),
      'set-session-account': (scope, event) => switchAccount(scope, event, false),
      'set-account-mode': async (scope, event) => {
        const mode = eventString(event, 'value')
        const t = COPY[language(event.locale)]
        if (mode !== 'single' && mode !== 'smart') return { toast: t.poolChangeFailed }
        const status = await options.accountManager.execute({ kind: 'set-account-mode', mode })
        if (status !== 'applied') return { patch: { accountMode: accountModeOf(config()) }, toast: t.poolChangeFailed }
        stateFor(scope).accountNotice = undefined
        stateFor(scope).previewId = undefined
        notify()
        return { refresh: true }
      },
      'select-single-account': async (scope, event) => {
        const t = COPY[language(event.locale)]
        const state = stateFor(scope)
        const account = accountForId(state.accountId ?? '')
        if (!account || accountModeOf(config()) !== 'single') return { toast: t.switchFailed }
        const status = await options.accountManager.execute({ kind: 'select-single-account', ref: account.apiKeyEnv })
        if (status !== 'applied') return { toast: t.switchFailed }
        state.previewId = undefined
        state.accountNotice = accountNotice(t.switched, 'green')
        notify()
        void readQuota(account.apiKeyEnv, true)
        return { toast: t.switched, refresh: true }
      },
      'set-account-enabled': async (scope, event) => {
        const t = COPY[language(event.locale)]
        const account = accountForId(stateFor(scope).accountId ?? '')
        const value = eventBoolean(event)
        if (!account || value === undefined) return publishAccountNotice(scope, t.poolChangeFailed, 'red', false)
        const status = await options.accountManager.execute({ kind: 'set-account-enabled', ref: account.apiKeyEnv, value })
        if (status === 'applied') return publishAccountNotice(scope, t.routeHint, 'green')
        notify()
        return { patch: { focusedEnabled: account.enabled !== false }, toast: t.poolChangeFailed }
      },
      'set-account-allow-balance': async (scope, event) => {
        const t = COPY[language(event.locale)]
        const account = accountForId(stateFor(scope).accountId ?? '')
        const value = eventBoolean(event)
        if (!account || value === undefined) return publishAccountNotice(scope, t.poolChangeFailed, 'red', false)
        const status = await options.accountManager.execute({ kind: 'set-account-allow-balance', ref: account.apiKeyEnv, value })
        if (status === 'applied') return publishAccountNotice(scope, accountModeOf(config()) === 'single' ? t.singleHint : t.routeHint, 'green')
        notify()
        return { patch: { focusedAllowBalance: account.allowBalance === true }, toast: t.poolChangeFailed }
      },
      'model-search': (scope, event) => {
        const state = stateFor(scope)
        state.modelQuery = eventString(event, 'value')
        state.modelPage = 0
        notify(scope)
        return undefined
      },
      'model-filter': (scope, event) => {
        const value = eventString(event, 'value')
        if (value !== 'all' && value !== 'on' && value !== 'off') return undefined
        const state = stateFor(scope)
        state.modelFilter = value
        state.modelPage = 0
        notify(scope)
        return undefined
      },
      'models-auto-enable': async (_scope, event) => {
        const next = eventBoolean(event)
        if (next === undefined) return undefined
        const t = COPY[language(event.locale)]
        const failed = () => ({ patch: { autoEnableNewModels: config().autoEnableNewModels !== false }, toast: t.toggleFailed })
        const entry = catalog.get('catalog')
        if (!ready.get('settings')?.describe().some(row => row.ns === PROFILE_ENTRY_ID) || !entry || entry.pending) return failed()
        await readModels(true)
        if (catalog.get('catalog') !== entry || !entry.value || entry.pending || entry.error || entry.value.stale) return failed()
        const settings = ready.get('settings')
        const row = settings?.describe().find(entry => entry.ns === PROFILE_ENTRY_ID)
        if (!settings || !row) return failed()
        const ops = autoEnableModelOps(entry.value.models, row.value as OpencodeGoConfig, next)
        try {
          await settings.mutate(row.ns, ops, row.revision)
          notify()
          return { toast: t.settingsSaved }
        } catch {
          notify()
          return failed()
        }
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
      'rename-account': async (scope, event) => {
        const state = stateFor(scope)
        const t = COPY[language(event.locale)]
        const name = formValue(event, 'rename')
        const account = accountForId(state.accountId ?? '')
        if (!account || typeof name !== 'string' || name.trim().length === 0 || name.trim().length > 80) {
          return { toast: t.accountRenameFailed }
        }
        const status = await options.accountManager.execute({ kind: 'rename', ref: account.apiKeyEnv, name: name.trim() })
        const applied = status === 'applied'
        const cleaned = cleanAccountName(name.trim())
        if (applied && state.accountId === account.id) state.rename = cleaned || name.trim()
        const toast = applied ? t.accountRenamed : t.accountRenameFailed
        publishAccountNotice(scope, toast, applied ? 'green' : 'red')
        return { toast }
      },
      'replace-key': (scope, event) => {
        const state = stateFor(scope)
        const locale = language(event.locale)
        const t = COPY[locale]
        const key = formValue(event, 'key')
        const account = accountForId(state.accountId ?? '')
        return {
          pending: { label: locale === 'zh' ? '正在更新 Key…' : 'Updating key…', timeoutMs: 20_000 },
          result: async () => {
            const failed = () => {
              const { patch } = publishAccountNotice(scope, t.accountKeyReplaceFailed, 'red')
              return { patch: { ...patch, form: { key: '' } } }
            }
            const parsed = typeof key === 'string' ? normalizeApiKey(key) : { ok: false as const }
            if (!account || !parsed.ok || typeof key !== 'string' || key.length > 400) {
              return failed()
            }
            const previous = quotas.get(account.apiKeyEnv)
            let status: SettingsWriteResult
            try { status = await options.accountManager.execute({ kind: 'replace-key', ref: account.apiKeyEnv, key: parsed.value }) }
            catch { status = 'rejected' }
            if (status === 'applied') {
              // A credential event may already have started the replacement read.
              if (previous === quotas.get(account.apiKeyEnv)) {
                quotas.invalidate(ref => ref === account.apiKeyEnv)
                refreshInterested()
              }
              const { patch } = publishAccountNotice(scope, t.accountKeyReplaced, 'green')
              return { patch: { ...patch, form: { key: '' } }, toast: t.accountKeyReplaced }
            }
            return failed()
          },
        }
      },
      'add-account': (scope, event) => {
        const locale = language(event.locale)
        const t = COPY[locale]
        const before = visibleAccounts(config()).length
        const name = formValue(event, 'add.name')
        const key = formValue(event, 'add.key')
        return {
          pending: { label: locale === 'zh' ? '正在添加账号…' : 'Adding account…', timeoutMs: 20_000 },
          result: async () => {
            const failed = () => {
              const { patch } = publishAccountNotice(scope, t.addFailed, 'red')
              return { patch: { ...patch, form: { add: { key: '' } } } }
            }
            const parsed = typeof key === 'string' ? normalizeApiKey(key) : { ok: false as const }
            if (typeof name !== 'string' || name.trim().length === 0 || name.trim().length > 80
              || !parsed.ok || typeof key !== 'string' || key.length > 400) return failed()
            const id = randomUUID().replaceAll('-', '')
            let status: SettingsWriteResult
            try { status = await options.accountManager.execute({ kind: 'add', id, name: name.trim(), key: parsed.value }) }
            catch { status = 'rejected' }
            if (status !== 'applied') return failed()
            const message = before === 0 ? t.addedRefresh : before === 1 ? t.addedRefreshMulti : t.addedSelect
            const { patch } = publishAccountNotice(scope, message, 'green')
            readScopeQuota(scope, true)
            syncQuotaTimer()
            return [
              { type: 'patch', data: { ...patch, form: { add: { name: '', key: '' } } } },
              { type: 'toast', text: t.added },
            ]
          },
        }
      },
      'remove-account': (scope, event) => removeFocused(scope, event, language(event.locale)),
      'settings-enabled': (scope, event) => {
        const value = eventBoolean(event)
        if (value === undefined) return undefined
        return mutateSettings(scope, event, [{ op: 'set', path: ['enabled'], value }], {
          settings: { enabled: config().enabled !== false },
        })
      },
      'settings-transport': (scope, event) => {
        const value = eventString(event, 'value')
        if (value !== 'websocket' && value !== 'http') return undefined
        return mutateSettings(scope, event, [{ op: 'set', path: ['transport'], value }], {
          settings: { transport: config().transport === 'http' ? 'http' : 'websocket' },
        })
      },
      'settings-strip': (scope, event) => {
        const value = eventBoolean(event)
        if (value === undefined) return undefined
        return mutateSettings(scope, event, [{ op: 'set', path: ['showComposerQuota'], value }], {
          settings: { showComposerQuota: config().showComposerQuota !== false },
        })
      },
      'settings-gateway-preset': (scope, event) => {
        const t = COPY[language(event.locale)]
        const value = eventString(event, 'value')
        if (value === 'custom') {
          const notice = settingsNotice(t.settingsGatewayCustomHint, 'gray')
          stateFor(scope).settingsNotice = notice
          return { patch: { settings: { gatewayPreset: 'custom' }, ...notice } }
        }
        if (value !== 'go' && value !== 'console') return undefined
        const nextBaseURL = value === 'console' ? CONSOLE_BASE_URL : DEFAULT_BASE_URL
        const persisted = config().baseURL
        const persistedPreset = isGoGatewayURL(persisted) ? 'go' : isConsoleGatewayURL(persisted) ? 'console' : 'custom'
        return mutateSettings(
          scope,
          event,
          [{ op: 'set', path: ['baseURL'], value: nextBaseURL }],
          { settings: { gatewayPreset: persistedPreset }, form: { settings: { baseURL: persisted } } },
          { settings: { gatewayPreset: value }, form: { settings: { baseURL: nextBaseURL } } },
        )
      },
      'settings-network': async (scope, event) => {
        const t = COPY[language(event.locale)]
        const rawBase = formValue(event, 'settings.baseURL')
        const rawProxy = formValue(event, 'settings.proxyURL')
        const currentCfg = config()
        let baseURL: string
        let proxyURL: string
        try {
          if (typeof rawBase !== 'string' || !rawBase.trim()) throw new Error('missing baseURL')
          baseURL = assertBaseURL(rawBase.trim())
          const trimmedProxy = typeof rawProxy === 'string' ? rawProxy.trim() : ''
          if (!trimmedProxy) {
            proxyURL = ''
          } else {
            const parsedProxy = assertProxyURL(trimmedProxy)
            proxyURL = hasProxyCredentials(currentCfg.proxyURL)
              && !hasProxyCredentials(parsedProxy)
              && diagnosticURL(parsedProxy) === diagnosticURL(currentCfg.proxyURL)
              ? currentCfg.proxyURL
              : parsedProxy
          }
        } catch {
          const { patch } = publishSettingsNotice(scope, t.settingsInvalidUrl, 'red')
          return { patch, toast: t.settingsInvalidUrl }
        }
        return mutateSettings(
          scope,
          event,
          [
            { op: 'set', path: ['baseURL'], value: baseURL },
            { op: 'set', path: ['proxyURL'], value: proxyURL },
          ],
          () => {
            const persisted = config()
            const persistedPreset = isGoGatewayURL(persisted.baseURL) ? 'go'
              : isConsoleGatewayURL(persisted.baseURL) ? 'console' : 'custom'
            return {
              settings: { gatewayPreset: persistedPreset },
              proxyCredentialHint: hasProxyCredentials(persisted.proxyURL) ? t.settingsProxyRedacted : '',
              form: { settings: { baseURL: persisted.baseURL, proxyURL: displayProxyURL(persisted.proxyURL) } },
            }
          },
          {
            settings: {
              gatewayPreset: isGoGatewayURL(baseURL) ? 'go' : isConsoleGatewayURL(baseURL) ? 'console' : 'custom',
            },
            proxyCredentialHint: hasProxyCredentials(proxyURL) ? t.settingsProxyRedacted : '',
            form: { settings: { baseURL, proxyURL: displayProxyURL(proxyURL) } },
          },
        )
      },
      'open-plugin-settings': () => ({ open: 'plugins' }),
    } satisfies PanelHandlers<ConsoleAction>)

    const watchSession = sessionSubscriptions(ready, options.accountManager, scope => {
      notify(scope)
      if (visibleAccounts(config()).length === 0) return
      const visible = [...listeners].some(listener => listener.consoleOpen && listener.scope.sessionId === scope.sessionId)
        || config().showComposerQuota && [...stripListeners].some(listener => listener.scope.sessionId === scope.sessionId)
      if (visible) void readQuota(activeRef(scope))
    })

    const data = (consoleOpen: boolean) => (scope: unknown, emit: (data: ConsoleData) => void, caps?: Caps): (() => void) => {
      const normalized: Scope = isScope(scope) ? scope : {}
      const locale = language(caps?.locale)
      const release = watchSession(normalized)
      const unsubscribe = subscribe({ consoleOpen, scope: normalized, emit, locale })
      syncQuotaTimer()
      if (consoleOpen && visibleAccounts(config()).length > 0) readScopeQuota(normalized)
      if (consoleOpen) void readModels()
      return () => {
        release()
        unsubscribe()
        syncQuotaTimer()
      }
    }

    const { consoleView, accountsView } = consoleViews(() => {
      const all = visibleAccounts(config())
      return { total: all.length, single: accountModeOf(config()) === 'single', enabled: all.filter(account => account.enabled !== false).length }
    })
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
      if (config().showComposerQuota && visibleAccounts(config()).length > 0) void readQuota(activeRef(normalized))
      return () => { release(); stripListeners.delete(listener); syncQuotaTimer() }
    })

    // A credentials probe may finish after an accounts-only panel has opened.
    ready.on('opencode-go/account-health-updated', () => {
      notify()
      refreshInterested()
    })
    watchPanelInputs(ready, config, (networkChanged, changed) => {
      quotas.invalidate(ref => networkChanged || changed.has(ref))
      if (networkChanged) {
        catalog.invalidate()
        if ([...listeners].some(listener => listener.consoleOpen)) void readModels()
      }
      notify()
      syncQuotaTimer()
      refreshInterested()
    })
  })
}
