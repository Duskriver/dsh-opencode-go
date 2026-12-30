import { clampPercent, historyMoney, historyNumber, resetInterval, windowTone, worstTone } from '../../shared/formatters.ts'
import type { Context } from '@deepseek-ai/cordis'
import {
  accountsOf, isConsoleGatewayURL, visibleAccounts, PROFILE_ENTRY_ID, USAGE_WINDOWS,
  type GoUsage, type OpencodeGoConfig,
} from '../../shared/contracts.ts'

export type Locale = 'zh' | 'en'
export type Scope = { sessionId?: string }
export type Event = { value?: unknown; locale?: string }
export interface Caps { locale?: string }
type StripTone = 'warn' | 'bad'
export interface StripData { text: string | null; tone?: StripTone }

interface ProgressRow {
  percent: number
  caption: string
  ringCaption: string
  resetText: string
  tone?: 'warn' | 'bad'
}
export type NoticeStyle = { size: 'caption'; color?: 'green' | 'amber' | 'red' }

export function noticeStyle(color: 'green' | 'amber' | 'red' | 'gray'): NoticeStyle {
  return color === 'gray' ? { size: 'caption' } : { size: 'caption', color }
}
export interface SelectOption { label: string; value: string; description?: string }
export type KeyValueRow = [string, string] | { label: string; value: string; tone?: 'good' | 'warn' | 'bad' | 'info' | 'muted' }
export interface AccountListItem {
  title: string
  subtitle: string
  trailing: string
  icon: 'account'
  tone?: 'good' | 'warn' | 'bad' | 'info' | 'muted'
  action: { id: 'focus-account'; args: { id: string } }
}
export type ModelFilter = 'all' | 'on' | 'off'

export interface AccountRow {
  id: string
  label: string
  active: boolean
  enabled: boolean
  allowBalance: boolean
  state: 'configured' | 'unavailable' | 'unknown'
}

export interface AccountDetails {
  state: AccountRow['state']
  stateLabel: string
  poolLabel: string
  stateTone: 'good' | 'bad' | 'muted'
  poolTone: 'good' | 'warn' | 'bad' | 'muted'
  note: string
  removeHint: string
}

interface AccountFormState {
  add: { name: string; key: string }
  rename: string
  key: string
  settings?: { baseURL: string; proxyURL: string }
}

interface ConsoleSettingsData {
  enabled: boolean
  transport: 'websocket' | 'http'
  showComposerQuota: boolean
  gatewayPreset: 'go' | 'console' | 'custom'
}

export interface ConsoleData {
  accountMode: 'single' | 'smart'
  accountModes: SelectOption[]
  scopeLabel: string
  scopeHint: string
  scopeLine: string
  accountLabel: string
  poolSummaryTag: string
  poolSummaryTone: 'good' | 'warn' | 'bad' | 'muted'
  poolReadyValue: string
  poolLoadValue: string
  poolLoadCaption: string
  quotaNotice: string
  quotaNoticeColor: 'green' | 'amber' | 'red' | 'gray'
  quotaNoticeStyle: NoticeStyle
  accountsNotice: string
  accountsNoticeStyle: NoticeStyle
  quota: ProgressRow[]
  quotaResets: KeyValueRow[]
  previewAccountId: string
  previewAccountLabel: string
  previewOptions: SelectOption[]
  accountOptions: SelectOption[]
  accountList: AccountListItem[]
  focusedAccountId: string
  focusedAccountTitle: string
  accountsSummary: string
  accountRows: AccountRow[]
  focusedAccount: AccountDetails
  focusedEnabled: boolean
  focusedAllowBalance: boolean
  autoEnableNewModels: boolean
  modelFilter: ModelFilter
  modelFilterOptions: SelectOption[]
  modelOptions: SelectOption[]
  modelPageLabel: string
  modelQuery: string
  modelsNote: string
  settings?: ConsoleSettingsData
  transportOptions?: SelectOption[]
  gatewayPresetOptions?: SelectOption[]
  settingsNotice?: string
  settingsNoticeStyle?: NoticeStyle
  proxyCredentialHint?: string
  form: AccountFormState
}

export interface PanelBinding {
  readonly $: string
}

// Only describe the v2 container and event fields used by these panels.
// Layout, styles and data bindings are owned by the native renderer.
export interface PanelNode<A extends string> {
  type?: string
  children?: PanelNode<A>[]
  items?: PanelNode<A>[] | PanelBinding
  action?: A | PanelNode<A>
  id?: A
  onChange?: A
  submit?: A
  [field: string]: unknown
}
export type PanelView<A extends string> = PanelNode<A> & { v: 2; type: 'stack' | 'tabs' }
export type PanelHandlers<A extends string> = Record<A, (scope: Scope, event: Event) => unknown>

interface DshGoPanel<T> {
  view(scope: unknown, caps?: Caps): object
  data(scope: unknown, emit: (data: T) => void, caps?: Caps): () => void
  actions: Record<string, (scope: unknown, event: Event) => unknown>
}

export interface DshGoBridge {
  panel<T>(id: string, definition: DshGoPanel<T>): void
  strip(id: string, data: (scope: unknown, emit: (data: StripData) => void, caps?: Caps) => () => void): void
}

export interface PanelOptions {
  current: () => OpencodeGoConfig
  accountManager: import('../accounts/index.ts').GoAccountManager
  now?: () => number
}

export interface PanelEntry<T, E> {
  at: number
  value?: T
  error?: E
  pending?: AbortController
}

// A failed read must never carry data across credentials or gateways.
export function failedReading<T extends { source?: string }, E>(
  previous: PanelEntry<T, E>, error: E,
  details?: { retainPrevious?: boolean; source?: string; missingCredential?: boolean },
): PanelEntry<T, E> {
  return details?.retainPrevious && !details.missingCredential && details.source && details.source === previous.value?.source
    ? { value: previous.value, at: previous.at, error }
    : { at: 0, error }
}

export function panelCache<T, E>(ctx: Context, options: {
  ttl: number
  now: () => number
  notify: () => void
  notifyLoading?: boolean
  failure: (error: unknown, previous: PanelEntry<T, E>) => PanelEntry<T, E>
}) {
  const entries = new Map<string, PanelEntry<T, E>>()
  let disposed = false
  const invalidate = (matches?: (key: string) => boolean) => {
    for (const [key, entry] of entries) {
      if (matches && !matches(key)) continue
      entries.delete(key)
      entry.pending?.abort()
    }
  }
  ctx.effect(() => () => {
    disposed = true
    invalidate()
  })

  // Keep the same entry until invalidation, even if a read finishes during a key change.
  const load = async (key: string, force: boolean, read: (signal: AbortSignal) => Promise<T>) => {
    const entry = entries.get(key) ?? { at: 0 }
    if (disposed || entry.pending || (!force && entry.value !== undefined && options.now() - entry.at < options.ttl)) return
    const pending = new AbortController()
    entry.pending = pending
    entries.set(key, entry)
    if (options.notifyLoading) {
      entry.error = undefined
      options.notify()
      if (pending.signal.aborted) return
    }
    let next: PanelEntry<T, E>
    try {
      next = { value: await read(pending.signal), at: options.now() }
    } catch (error) {
      if (pending.signal.aborted) return
      next = options.failure(error, entry)
    }
    // Quota and catalog services do not accept a signal. Ignore their late results too.
    if (pending.signal.aborted) return
    entry.pending = undefined
    entry.value = next.value
    entry.at = next.at
    entry.error = next.error
    options.notify()
  }
  return { get: (key: string) => entries.get(key), load, invalidate }
}

// Panels in one session share selection and drafts until their last listener closes.
export function panelScopes<S, L extends { scope: Scope }>(
  ctx: Context, fresh: () => S, emit: (listener: L) => void,
) {
  const states = new Map<string, S>()
  const listeners = new Set<L>()
  ctx.effect(() => () => {
    listeners.clear()
    states.clear()
  })
  const stateFor = (scope: Scope): S => {
    const key = scopeKey(scope)
    let state = states.get(key)
    if (state === undefined) {
      state = fresh()
      states.set(key, state)
    }
    return state
  }
  const push = (listener: L) => {
    try { emit(listener) } catch {}
  }
  const notify = (only?: Scope) => {
    const key = only && scopeKey(only)
    for (const listener of listeners) {
      if (!key || scopeKey(listener.scope) === key) push(listener)
    }
  }
  const subscribe = (listener: L) => {
    const key = scopeKey(listener.scope)
    const hasListeners = () => [...listeners].some(entry => scopeKey(entry.scope) === key)
    if (!hasListeners()) states.set(key, fresh())
    listeners.add(listener)
    push(listener)
    return () => {
      if (listeners.delete(listener) && !hasListeners()) states.delete(key)
    }
  }
  return { listeners, stateFor, notify, subscribe }
}

// The composer strip and panels may share a session. Attach once, and
// release on the last close or when the native bridge itself is unloaded.
export function sessionSubscriptions(
  ctx: Context,
  manager: PanelOptions['accountManager'],
  changed: (scope: Scope) => void,
) {
  const active = new Map<string, { count: number; close: () => void }>()
  ctx.effect(() => () => {
    for (const entry of active.values()) entry.close()
    active.clear()
  })
  return ({ sessionId }: Scope) => {
    if (typeof sessionId !== 'string' || !sessionId) return () => {}
    let entry = active.get(sessionId)
    if (!entry) {
      entry = { count: 0, close: manager.watchSession(sessionId, () => changed({ sessionId })) }
      active.set(sessionId, entry)
    }
    entry.count++
    let closed = false
    return () => {
      if (closed || active.get(sessionId) !== entry) return
      closed = true
      if (--entry.count === 0) {
        active.delete(sessionId)
        entry.close()
      }
    }
  }
}

export function watchPanelInputs(
  ctx: Context,
  current: PanelOptions['current'],
  refresh: (networkChanged: boolean, changedRefs: ReadonlySet<string>) => void,
): void {
  const identity = () => {
    const config = current()
    return {
      network: JSON.stringify([config.baseURL, config.proxyURL]),
      accounts: new Map(accountsOf(config).map(account => [account.apiKeyEnv, account.id])),
    }
  }
  let before = identity()
  const sync = () => {
    const after = identity()
    const changed = new Set([...before.accounts.keys(), ...after.accounts.keys()])
    for (const ref of changed) if (before.accounts.get(ref) === after.accounts.get(ref)) changed.delete(ref)
    const networkChanged = before.network !== after.network
    before = after
    refresh(networkChanged, changed)
  }
  ctx.on('loader/volatile-update', sync)
  ctx.on('settings/document-updated', ns => { if (ns === PROFILE_ENTRY_ID) sync() })
  let provider = ctx.get('credentials')
  ctx.on('internal/service', name => {
    if (name !== 'credentials' || ctx.get('credentials') === provider) return
    provider = ctx.get('credentials')
    refresh(false, new Set(before.accounts.keys()))
  })
  ctx.on('credentials/reference-updated', ref => {
    if (before.accounts.has(ref)) refresh(false, new Set([ref]))
  })
}

export const COPY = {
  zh: {
    modeLabel: '账号模式', single: '单账号', smart: '智能路由', singleUse: '所有会话使用',
    singleHint: '所有会话和子智能体只用此账号。套餐用完后默认暂停付费请求，开启「允许使用余额」后可按 Console 设置继续扣费。',
    singleMissing: '请求已暂停，请选择账号', singleInactive: '未选用',
    accountsTab: '账号池', poolToggle: '启用此账号', poolDisabled: '已停用',
    allowBalanceToggle: '允许使用余额',
    routeHint: '优先使用剩余套餐额度。套餐都用完后，仅已开启「允许使用余额」（且 Console 开启 Use balance）的账号继续扣费。',
    loadHint: (count: number, sessions: number) => `${count} 个请求进行中 · ${sessions} 个活跃会话`,
    loadCompact: (count: number, sessions: number) => `${count} 请求中 · ${sessions} 会话`,
    poolSummary: (ready: number, total: number) => `${ready}/${total} 个账号可用`,
    poolSummaryShort: (ready: number, total: number) => `${ready}/${total} 可用`,
    poolReadyMetric: '可用账号',
    poolLoadMetric: '池负载',
    poolLoadCaption: '请求中 · 活跃会话',
    poolAverageLabel: (count: number) => `池平均已用（${count} 账号）`,
    quotaReset5h: '5 小时重置',
    quotaResetWeek: '本周重置',
    quotaResetMonth: '本月重置',
    accountsListTitle: '账号列表',
    accountsListHint: '点按查看与编辑',
    accountCurrentTag: '当前',
    accountSelectedTag: '已选',
    accountCurrentSelectedTag: '当前 · 已选',
    accountReadyTag: '可用',
    autoEnableNewModels: '自动启用新模型',
    modelFilterLabel: '状态筛选',
    modelFilterAll: '全部',
    modelFilterOn: '已开启',
    modelFilterOff: '已关闭',
    fiveHour: '5 小时', weekly: '本周', monthly: '本月',
    used: '已用',
    addAccount: '添加账号',
    keyPlaceholder: '粘贴 API Key（提交后不在页面回显）',
    cancel: '取消',
    searchModels: '搜索模型', searchPlaceholder: '输入模型名称或 ID',
    enableFiltered: '开启筛选', disableFiltered: '关闭筛选', refreshModels: '刷新目录',
    refreshQuota: '刷新额度',
    fiveHourShort: '5h', weekShort: '周', monthShort: '月',
    stripLoading: '读取额度…', stripNoKey: '未配置 Key', stripUnavailable: '额度不可用',
    stripBalanceMode: '余额模式',
    balanceOnlyNotice: 'Console 按量付费模式，直接消耗余额，无 Go 套餐额度窗口',
    noGoSubscriptionNotice: '无有效 Go 订阅；如需仅用余额，可在设置切换为 Console 余额模式',
    justNow: '刚刚更新', minutesAgo: (n: number) => `${n} 分钟前更新`,
    resetMinutes: (n: number) => `${n} 分钟后重置`,
    resetHours: (n: number) => `${n} 小时后重置`,
    resetDays: (n: number) => `${n} 天后重置`,
    resetDue: '即将重置', resetUnknown: '重置时间未知',
    limited: '已达套餐上限', exhausted: '已用完', unavailable: '暂时无法读取额度',
    missingCredential: '还没有可用的 API Key，请在下方添加账号',
    loading: '正在读取额度…', never: '尚未读取',
    defaultAccount: '默认账号', noAccounts: '还没有账号，先添加一个',
    noModels: '目录里还没有可用模型',
    quotaEmptyTitle: '还没有 OpenCode Go 账号',
    quotaEmptyMessage: '切到「账号池」页添加 API Key 后，即可查看 5 小时、本周与本月额度。',
    refreshView: '刷新界面',
    addedRefresh: '账号已添加，点「刷新界面」查看详情',
    addedRefreshMulti: '账号已添加，可在账号列表中选择；点「刷新额度」或重开以显示多账号控件',
    accountsEmptyHint: '添加首个账号后即可查看额度或替换 Key。',
    keyWarning: 'API Key 只写入主机凭据服务，不会在页面回显；输入框本身是明文，请确保周围无人。',
    added: '账号已添加', addedSelect: '账号已添加，可在账号列表中选择切换',
    addFailed: '添加账号失败，请检查名称与 Key 后重试',
    switched: '已切换账号', switchFailed: '切换失败，请重试',
    switchDisabled: '该账号已停用，请先启用后再用于本会话',
    removed: '当前账号已删除', removedRefresh: '当前账号已删除，点「刷新界面」查看空状态', removeFailed: '删除账号失败，请刷新后重试',
    toggled: '模型开关已更新', toggleFailed: '模型更新失败',
    allUpdated: '已更新当前筛选的模型', refreshStarted: '正在刷新…',
    quotaTab: '额度', modelsTab: '模型', settingsTab: '设置',
    settingsGeneralTitle: '常规与协议',
    settingsEnabled: '启用 OpenCode Go',
    settingsTransport: '传输协议',
    settingsTransportWs: 'WebSocket（优先）',
    settingsTransportHttp: 'HTTP',
    settingsStrip: '输入框上方显示额度条',
    settingsNetworkTitle: '网关与代理',
    settingsGatewayPreset: '网关模式',
    settingsGatewayGo: 'Go 订阅',
    settingsGatewayConsole: 'Console 余额',
    settingsGatewayCustom: '自定义',
    settingsGatewayCustomHint: '请在下方「网关地址」输入自定义网关并保存',
    settingsBaseUrl: '网关地址',
    settingsProxyUrl: '代理地址（可选）',
    settingsProxyPlaceholder: '留空沿用宿主网络设置，支持 HTTP(S) / SOCKS5',
    settingsSaveNetwork: '保存网络设置',
    settingsSaved: '设置已保存',
    settingsSaveFailed: '设置保存失败，请稍后重试',
    settingsInvalidUrl: '网关或代理地址格式无效',
    settingsProxyRedacted: '当前代理含认证凭据（页面已脱敏，不回显用户名密码）；保持地址不变将保留原凭据，清空可取消代理。',
    settingsHint: '超时与刷新间隔等高级项可在 DSH Go 插件管理中调整。',
    settingsOpenPlugins: '打开插件管理',
    prevPage: '上一页', nextPage: '下一页',
    pageLabel: (page: number, total: number) => `第 ${page}/${total} 页`,
    modelCount: (total: number) => `共 ${total} 个模型，每页 8 个`,
    scopeSession: '本会话账号',
    previewLabel: '预览账号',
    alreadyCurrent: '已经是当前账号',
    accountConfigured: 'Key 已配置', accountMissing: '未配置 Key', accountUnknown: '状态未知',
    accountHint: '重命名、替换 Key 和删除在下方展开。',
    accountPoolIncluded: '已启用',
    accountPoolDuplicate: '同一 Key',
    accountPoolLimited: '已限流',
    accountPoolQuota: '额度耗尽',
    accountPoolCredential: '凭据异常',
    accountDetails: '账号详情', accountSetSession: '本会话使用',
    accountRename: '重命名', accountReplaceKey: '替换 Key',
    accountRemoveConfirm: '确认删除', accountRemoveTitle: '删除账号',
    externalRemoveHint: (name: string) => `移除「${name}」后，主机会保留它引用的外部凭据。`,
    accountRemoveHint: (name: string) => `删除「${name}」会同时删除它在主机凭据服务中的 Key，且不可撤销。`,
    accountRenamed: '名称已更新', accountRenameFailed: '重命名失败',
    accountKeyReplaced: 'Key 已更新', accountKeyReplaceFailed: '替换 Key 失败',
    accountFormName: '账号名称', accountFormKey: 'API Key',
    accountFormSubmit: '添加账号',
    poolChangeFailed: '账号池更新失败',
    fallbackNotice: (from: string, to: string) => `已从「${from}」自动回退到「${to}」`,
    modelDeprecated: '已弃用',
    usageRange: '时间范围',
    usageRangeToday: '今日', usageRange7d: '7 天', usageRange30d: '30 天', usageRange90d: '90 天',
    usageRequests: '请求', usageTokens: 'Tokens', usageCacheHit: '缓存命中', usageSpend: '花费',
    usageDailyChart: '每日 Tokens',
    usageBucketChart: (days: number) => `每 ${days} 日 Tokens`,
    usagePeak: (value: string) => `峰值 ${value}`,
    usageBucketPeak: (days: number, value: string) => `${days} 日峰值 ${value}`,
    usageDailyAvg: (value: string) => `日均 ${value}`,
    usageInputOutput: '输入 / 输出',
    usageCacheReadWrite: '缓存读 / 缓存写',
    usageCopy: '复制摘要',
    usageCopied: '已复制用量摘要',
    usageCopyEmpty: '暂无可复制的用量',
    usageByModel: '模型排行',
    usageLoading: '正在读取用量历史…', usageEmpty: '所选范围内没有用量记录',
    usageRefresh: '刷新',
    usageUpdated: (time: string) => `更新于 ${time}`, usageGenerated: '按 UTC 统计',
    usageModel: '模型', usageAccount: '统计账号',
    usageErrorMissing: '当前账号没有可用的 API Key',
    usageErrorCredential: '无法读取账号凭据，请在网页版重新填写 Key',
    usageErrorProxy: '代理配置不可用，请检查高级设置',
    usageErrorPermission: '当前凭据没有查看用量历史的权限',
    usageErrorUpstream: '官方控制台暂时不可用，请稍后重试',
    usageErrorUnsupported: '用量历史仅支持 OpenCode 官方网关，当前账号使用了其他网关',
    usageErrorNetwork: '网络不可用，请检查连接后重试',
    usageErrorTimeout: '读取超时，请稍后重试',
    usageErrorInvalid: '官方返回的数据无法解析',
    usageErrorUnknown: '读取失败，请稍后重试',
    usageNoAccountsTitle: '还没有 OpenCode Go 账号',
    usageNoAccountsMessage: '先到「账号池」页添加 API Key，再回来查看用量。',
    usageGoAccounts: '去添加账号',
  },
  en: {
    modeLabel: 'Account mode', single: 'Single account', smart: 'Smart routing', singleUse: 'Use for all sessions',
    singleHint: 'All sessions and agents use this account. Paid requests pause after limits unless “Allow balance” is enabled here and “Use balance” is on in Console.',
    singleMissing: 'Requests paused. Choose an account.', singleInactive: 'Not selected',
    accountsTab: 'Account pool', poolToggle: 'Enable this account', poolDisabled: 'Disabled',
    allowBalanceToggle: 'Allow balance',
    routeHint: 'Accounts with plan allowance left go first. After limits, only accounts with “Allow balance” enabled (and Console “Use balance”) pay per request.',
    loadHint: (count: number, sessions: number) => `${count} in flight · ${sessions} active sessions`,
    loadCompact: (count: number, sessions: number) => `${count} active · ${sessions} sess`,
    poolSummary: (ready: number, total: number) => `${ready}/${total} accounts available`,
    poolSummaryShort: (ready: number, total: number) => `${ready}/${total} ready`,
    poolReadyMetric: 'Available',
    poolLoadMetric: 'Pool load',
    poolLoadCaption: 'In flight · sessions',
    poolAverageLabel: (count: number) => `Pool avg (${count} accts)`,
    quotaReset5h: '5h reset',
    quotaResetWeek: 'Weekly reset',
    quotaResetMonth: 'Monthly reset',
    accountsListTitle: 'Accounts',
    accountsListHint: 'Tap to inspect & edit',
    accountCurrentTag: 'Current',
    accountSelectedTag: 'Selected',
    accountCurrentSelectedTag: 'Current · Selected',
    accountReadyTag: 'Ready',
    autoEnableNewModels: 'Automatically enable new models',
    modelFilterLabel: 'Filter',
    modelFilterAll: 'All',
    modelFilterOn: 'Enabled',
    modelFilterOff: 'Disabled',
    fiveHour: '5 hours', weekly: 'Weekly', monthly: 'Monthly',
    used: 'used',
    addAccount: 'Add account',
    keyPlaceholder: 'Paste an API key (never echoed back)',
    cancel: 'Cancel',
    searchModels: 'Search models', searchPlaceholder: 'Name or model ID',
    enableFiltered: 'Enable filtered', disableFiltered: 'Disable filtered', refreshModels: 'Refresh catalog',
    refreshQuota: 'Refresh quota',
    fiveHourShort: '5h', weekShort: 'W', monthShort: 'M',
    stripLoading: 'Reading quota…', stripNoKey: 'No API key', stripUnavailable: 'Quota unavailable',
    stripBalanceMode: 'Balance',
    balanceOnlyNotice: 'Console pay-as-you-go mode; bills from Console balance with no Go quota windows',
    noGoSubscriptionNotice: 'No active Go subscription; switch Gateway mode in Settings to Console balance',
    justNow: 'updated just now', minutesAgo: (n: number) => `updated ${n} min ago`,
    resetMinutes: (n: number) => `resets in ${n} min`,
    resetHours: (n: number) => `resets in ${n} h`,
    resetDays: (n: number) => `resets in ${n} d`,
    resetDue: 'resets soon', resetUnknown: 'reset time unknown',
    limited: 'plan limit reached', exhausted: 'exhausted', unavailable: 'Quota is unavailable right now',
    missingCredential: 'No API key yet; add an account below',
    loading: 'Reading quota…', never: 'Not read yet',
    defaultAccount: 'Default account', noAccounts: 'No account yet; add one below',
    noModels: 'No usable models in the catalog',
    quotaEmptyTitle: 'No OpenCode Go account yet',
    quotaEmptyMessage: 'Add an API key on the Account pool tab to see the 5-hour, weekly and monthly quota.',
    refreshView: 'Refresh view',
    addedRefresh: 'Account added; tap “Refresh view” for details',
    addedRefreshMulti: 'Account added; pick it in the account list, or refresh quota for multi-account controls',
    accountsEmptyHint: 'Add an account to view quota or replace keys.',
    keyWarning: 'The API key is written to the host credential service and is never echoed; the input itself is plain text.',
    added: 'Account added', addedSelect: 'Account added; choose it in the account list to switch',
    addFailed: 'Could not add the account; check the name and key',
    switched: 'Account switched', switchFailed: 'Switch failed; try again',
    switchDisabled: 'Account is disabled; enable it first',
    removed: 'Current account removed', removedRefresh: 'Current account removed; tap “Refresh view” to update', removeFailed: 'Could not remove the account. Refresh and try again.',
    toggled: 'Model updated', toggleFailed: 'Could not update the model',
    allUpdated: 'Updated the currently filtered models', refreshStarted: 'Refreshing…',
    quotaTab: 'Quota', modelsTab: 'Models', settingsTab: 'Settings',
    settingsGeneralTitle: 'General & transport',
    settingsEnabled: 'Enable OpenCode Go',
    settingsTransport: 'Transport',
    settingsTransportWs: 'WebSocket (preferred)',
    settingsTransportHttp: 'HTTP',
    settingsStrip: 'Show composer quota strip',
    settingsNetworkTitle: 'Gateway & proxy',
    settingsGatewayPreset: 'Gateway mode',
    settingsGatewayGo: 'Go plan',
    settingsGatewayConsole: 'Console balance',
    settingsGatewayCustom: 'Custom',
    settingsGatewayCustomHint: 'Enter a custom gateway URL below and save',
    settingsBaseUrl: 'Gateway URL',
    settingsProxyUrl: 'Proxy URL (optional)',
    settingsProxyPlaceholder: 'HTTP(S) or SOCKS5. Blank uses host networking.',
    settingsSaveNetwork: 'Save network',
    settingsSaved: 'Settings saved',
    settingsSaveFailed: 'Could not save settings; try again',
    settingsInvalidUrl: 'Invalid gateway or proxy URL',
    settingsProxyRedacted: 'Current proxy includes credentials (redacted here); keeping this host preserves them, clearing removes the proxy.',
    settingsHint: 'Adjust timeouts and refresh interval in DSH Go Plugin settings.',
    settingsOpenPlugins: 'Open plugin settings',
    prevPage: 'Previous', nextPage: 'Next',
    pageLabel: (page: number, total: number) => `Page ${page}/${total}`,
    modelCount: (total: number) => `${total} models, 8 per page`,
    scopeSession: 'Session account',
    previewLabel: 'Preview account',
    alreadyCurrent: 'Already the current account',
    accountConfigured: 'Key configured', accountMissing: 'No key', accountUnknown: 'State unknown',
    accountHint: 'Rename, replace key and remove are below.',
    accountPoolIncluded: 'Enabled',
    accountPoolDuplicate: 'Same key',
    accountPoolLimited: 'Rate limited',
    accountPoolQuota: 'Quota exhausted',
    accountPoolCredential: 'Credential rejected',
    accountDetails: 'Account details', accountSetSession: 'Use in this session',
    accountRename: 'Rename', accountReplaceKey: 'Replace key',
    accountRemoveConfirm: 'Remove', accountRemoveTitle: 'Remove account',
    externalRemoveHint: (name: string) => `Removing “${name}” keeps the external credential on the host.`,
    accountRemoveHint: (name: string) => `Removing “${name}” also deletes its key from the host. This cannot be undone.`,
    accountRenamed: 'Name updated', accountRenameFailed: 'Could not rename the account',
    accountKeyReplaced: 'Key updated', accountKeyReplaceFailed: 'Could not replace the key',
    accountFormName: 'Account name', accountFormKey: 'API Key',
    accountFormSubmit: 'Add account',
    poolChangeFailed: 'Could not update the pool',
    fallbackNotice: (from: string, to: string) => `Automatically fell back from “${from}” to “${to}”`,
    modelDeprecated: 'deprecated',
    usageRange: 'Range',
    usageRangeToday: 'Today', usageRange7d: '7 days', usageRange30d: '30 days', usageRange90d: '90 days',
    usageRequests: 'Requests', usageTokens: 'Tokens', usageCacheHit: 'Cache hit', usageSpend: 'Spend',
    usageDailyChart: 'Daily tokens',
    usageBucketChart: (days: number) => `${days}-day tokens`,
    usagePeak: (value: string) => `Peak ${value}`,
    usageBucketPeak: (days: number, value: string) => `${days}-day peak ${value}`,
    usageDailyAvg: (value: string) => `Avg ${value}/d`,
    usageInputOutput: 'Input / Output',
    usageCacheReadWrite: 'Cache read / write',
    usageCopy: 'Copy summary',
    usageCopied: 'Usage summary copied',
    usageCopyEmpty: 'No usage to copy yet',
    usageByModel: 'Model ranking',
    usageLoading: 'Reading usage history…', usageEmpty: 'No usage in the selected range',
    usageRefresh: 'Refresh',
    usageUpdated: (time: string) => `Updated ${time}`, usageGenerated: 'Figures are UTC',
    usageModel: 'Model', usageAccount: 'Account',
    usageErrorMissing: 'The current account has no usable API key',
    usageErrorCredential: 'Could not read the account credential; re-enter the key in the Web page',
    usageErrorProxy: 'The proxy is unavailable; check Advanced settings',
    usageErrorPermission: 'This credential cannot read usage history',
    usageErrorUpstream: 'The official console is unavailable; try again later',
    usageErrorUnsupported: 'Usage history requires the official OpenCode gateway; this account uses another gateway',
    usageErrorNetwork: 'Network unavailable; check the connection and retry',
    usageErrorTimeout: 'The request timed out; try again later',
    usageErrorInvalid: 'The official response could not be parsed',
    usageErrorUnknown: 'Could not read usage history; try again later',
    usageNoAccountsTitle: 'No OpenCode Go account yet',
    usageNoAccountsMessage: 'Add an API key on the Account pool tab, then come back for usage.',
    usageGoAccounts: 'Add account',
  },
} as const

export type Copy = (typeof COPY)[Locale]

export const language = (locale?: string): Locale => /^zh(?:[-_]|$)/i.test(locale ?? '') ? 'zh' : 'en'

export function panelActions(handlers: PanelHandlers<string>): DshGoPanel<unknown>['actions'] {
  return Object.fromEntries(Object.entries(handlers).map(([name, handle]) => [
    name, (scope: unknown, event: Event) => handle(isScope(scope) ? scope : {}, event),
  ]))
}

export const isScope = (value: unknown): value is Scope => !!value && typeof value === 'object'

export function scopeKey(scope: Scope): string {
  return typeof scope.sessionId === 'string' && scope.sessionId.length > 0 ? 's:' + scope.sessionId : 'global'
}

function resetText(resetsAt: string, locale: Locale, now: number): string {
  const t = COPY[locale]
  const { unit, value } = resetInterval(resetsAt, now)
  switch (unit) {
    case 'unknown': return t.resetUnknown
    case 'due': return t.resetDue
    case 'minutes': return t.resetMinutes(value)
    case 'hours': return t.resetHours(value)
    case 'days': return t.resetDays(value)
  }
}

export function updatedText(at: number, locale: Locale, now: number): string {
  const t = COPY[locale]
  if (!at) return t.never
  const minutes = Math.floor(Math.max(0, now - at) / 60_000)
  return minutes < 1 ? t.justNow : t.minutesAgo(minutes)
}

export function cleanAccountName(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
}

function truncateText(value: string, max: number): string {
  const points = [...value]
  if (points.length <= max) return value
  if (max <= 1) return '…'
  return points.slice(0, max - 1).join('') + '…'
}

export type QuotaFailure = 'missing' | 'unavailable' | 'balance-only' | 'no-go-subscription'

export function stripPayload(
  cfg: OpencodeGoConfig, ref: string, cached: PanelEntry<GoUsage, QuotaFailure> | undefined, locale: Locale,
): StripData {
  const t = COPY[locale]
  if (!cfg.showComposerQuota) return { text: null }
  const accounts = visibleAccounts(cfg)
  if (!ref && accounts.length) return { text: t.singleMissing, tone: 'warn' }
  if (accounts.length === 0) return { text: t.stripNoKey, tone: 'warn' }
  if (accounts.every(row => row.enabled === false)) return { text: t.poolDisabled, tone: 'warn' }
  const account = accounts.find(entry => entry.apiKeyEnv === ref)?.name?.trim() || t.defaultAccount
  if (isConsoleGatewayURL(cfg.baseURL) || cached?.error === 'balance-only') {
    return { text: stripStatus(account, t.stripBalanceMode) }
  }
  if (cached?.value) {
    const tone = cached.error ? 'warn' : quotaTone(cached.value)
    return { text: stripText(cached.value, locale, account), ...(tone ? { tone } : {}) }
  }
  if (cached?.error === 'missing') return { text: stripStatus(account, t.stripNoKey), tone: 'warn' }
  if (cached?.error === 'unavailable' || cached?.error === 'no-go-subscription') {
    return { text: stripStatus(account, t.stripUnavailable), tone: 'warn' }
  }
  return { text: stripStatus(account, t.stripLoading) }
}

const STRIP_TEXT_MAX = 24

function stripText(usage: GoUsage, locale: Locale, accountName: string): string {
  const t = COPY[locale]
  const percent = (value: number): number => Math.round(clampPercent(value))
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

function stripStatus(accountName: string, text: string): string {
  const account = cleanAccountName(accountName)
  const budget = STRIP_TEXT_MAX - [...text].length - 1
  return account && budget >= 1 ? truncateText(account, budget) + ' ' + text : text
}

export function formatContextWindow(tokens?: number): string {
  if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens <= 0) return ''
  if (tokens >= 1_000_000) {
    const millions = tokens / 1_000_000
    return `${Number.isInteger(millions) ? millions : millions.toFixed(1)}M`
  }
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}K`
  return `${tokens}`
}

export function quotaProgress(usage: GoUsage | undefined, locale: Locale, now: number, error: string | undefined): ProgressRow[] {
  const t = COPY[locale]
  return USAGE_WINDOWS.map(key => {
    const window = usage?.[key]
    const percent = window ? Math.round(clampPercent(window.percent)) : 0
    const limited = window?.status === 'rate-limited'
    const exhausted = window ? window.percent >= 100 : false
    const status = limited ? t.limited : exhausted ? t.exhausted : ''
    const reset = window ? resetText(window.resetsAt, locale, now) : ''
    const caption = !window
      ? (error ?? t.loading)
      : `${percent}% ${t.used}${status ? ` · ${status}` : ''}${reset ? ` · ${reset}` : ''}`
    const ringCaption = window ? `${percent}%` : '—'
    const resetLabel = !window
      ? '—'
      : [status, reset].filter(Boolean).join(' · ') || '—'
    const tone = window && progressTone(windowTone(window))
    return { percent, caption, ringCaption, resetText: resetLabel, ...(tone ? { tone } : {}) }
  })
}

function progressTone(tone: ReturnType<typeof windowTone>): 'warn' | 'bad' | undefined {
  return tone === 'limited' ? 'bad' : tone === 'high' ? 'warn' : undefined
}

export function quotaTone(usage: GoUsage): StripTone | undefined {
  return progressTone(worstTone(usage.rolling, usage.weekly, usage.monthly))
}

export function formatNumber(value: string, locale: Locale, compact = false): string {
  return historyNumber(value, locale === 'zh' ? 'zh-CN' : 'en-US', compact)
}

export function formatMoney(microCents: string, locale: Locale): string {
  return historyMoney(microCents, locale === 'zh' ? 'zh-CN' : 'en-US')
}

export function clockLabel(at: number, locale: Locale): string {
  if (!at) return '—'
  return new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en-US', {
    hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'UTC',
  }).format(new Date(at))
}

export function eventString(event: Event, key: 'value' | 'id'): string {
  const value = (event.value as Record<string, unknown> | undefined)?.[key]
  return typeof value === 'string' ? value : ''
}

export function eventBoolean(event: Event): boolean | undefined {
  const value = event.value
  if (!value || typeof value !== 'object') return undefined
  const record = value as Record<string, unknown>
  return typeof record.value === 'boolean' ? record.value : undefined
}

export function eventStrings(event: Event): string[] | undefined {
  const payload = event.value
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return
  const record = payload as Record<string, unknown>
  const raw = Object.hasOwn(record, 'values') ? record.values : record.value
  if (!Array.isArray(raw) || new Set(raw).size !== raw.length
    || !Array.from(raw).every(id => typeof id === 'string' && id.length > 0)) return
  return raw
}

export function formValue(
  event: Event,
  path: 'rename' | 'key' | 'add.name' | 'add.key' | 'settings.baseURL' | 'settings.proxyURL',
): unknown {
  const values = (event.value as { values?: unknown } | undefined)?.values
  if (!values || typeof values !== 'object') return undefined
  return (values as Record<string, unknown>)[`data.form.${path}`]
}
