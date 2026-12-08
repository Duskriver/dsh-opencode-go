/**
 * Shared DSH Go native surface types, copy and formatting.
 *
 * The native console, the account/pool pages and the usage history panel all
 * read the same dictionaries so a label never drifts between surfaces. Nothing
 * in this module touches credentials: account values are opaque ids (the legacy
 * environment account is exposed as `legacy`).
 */
import type { GoPlan, GoUsage } from './contracts.ts'

export type Locale = 'zh' | 'en'
export type Scope = { sessionId?: string }
export type Event = { value?: unknown; locale?: string; action?: string }
export interface Caps {
  protocol?: number
  app?: string
  locale?: string
  surfaces?: readonly string[]
  components?: readonly string[]
}
export type StripTone = 'good' | 'warn' | 'bad' | 'info' | 'muted'
export interface StripData { text: string | null; icon?: string; tone?: StripTone }

export interface ProgressRow {
  label: string
  title: string
  percent: number
  caption: string
  tone?: 'warn' | 'bad'
}
export type NoticeStyle = { size: 'caption'; color?: 'green' | 'amber' | 'red' }

/** Idle captions use the host's pre-calibrated muted tone, not a literal gray. */
export function noticeStyle(color: 'green' | 'amber' | 'red' | 'gray'): NoticeStyle {
  return color === 'gray' ? { size: 'caption' } : { size: 'caption', color }
}
export interface LegacyRow { title: string; subtitle?: string; trailing?: string }
export interface ActionRef { id: string; args: Record<string, unknown> }
export interface ListRow { title: string; subtitle?: string; trailing?: string; action?: ActionRef }
export interface SelectOption { label: string; value: string; description?: string }

export type ModelSourceFilter = 'all' | 'go' | 'free'

export interface AccountRow {
  /** Stable non-secret id: UUID for owned accounts, `legacy` for the environment account. */
  id: string
  label: string
  plan: string
  rank: number
  active: boolean
  isDefault: boolean
  legacy: boolean
  state: 'configured' | 'unavailable' | 'unknown'
  stateLabel: string
  rankLabel: string
  roleLabel: string
  poolLabel: string
  activeLabel: string
  /** Combined state + pool text for the two-row keyValue fallback. */
  statusLabel: string
  stateTone: 'good' | 'warn' | 'bad' | 'info' | 'muted'
  poolTone: 'good' | 'warn' | 'bad' | 'info' | 'muted'
  note: string
  removeHint: string
  duplicate: boolean
  participate: boolean
  excludedDefault: boolean
  cooling: boolean
}

export interface PoolRow {
  id: string
  label: string
  state: 'configured' | 'unavailable' | 'unknown'
  duplicate: boolean
  participate: boolean
  excludedDefault: boolean
  cooling: boolean
}

export interface PoolView {
  enabled: boolean
  excludeDefault: boolean
  ready: boolean
  configuredCount: number
  eligibleCount: number
  cooling: boolean
  paused: boolean
  status: string
  tone: 'good' | 'warn' | 'bad' | 'info'
  options: SelectOption[]
  selected: string[]
  rows: PoolRow[]
}

export interface AccountFormState {
  add: { name: string; key: string; plan: GoPlan; participate: boolean }
  rename: string
  key: string
}

export interface ConsoleData {
  scopeLabel: string
  scopeHint: string
  /** `scopeLabel · scopeHint`, one compact line under the account summary. */
  scopeLine: string
  accountLabel: string
  accountSummary: string
  planLabel: string
  updated: string
  quotaNotice: string
  quotaNoticeColor: 'green' | 'amber' | 'red' | 'gray'
  quotaNoticeStyle: NoticeStyle
  accountsNotice: string
  accountsNoticeColor: 'green' | 'amber' | 'red' | 'gray'
  accountsNoticeStyle: NoticeStyle
  poolNotice: string
  poolNoticeColor: 'green' | 'amber' | 'red' | 'gray'
  poolNoticeStyle: NoticeStyle
  accountCount: number
  quota: ProgressRow[]
  quotaRows: LegacyRow[]
  previewAccountId: string
  previewAccountLabel: string
  previewPlanLabel: string
  previewIsActive: boolean
  previewOptions: SelectOption[]
  accountOptions: SelectOption[]
  selectedAccount: string
  focusedAccountId: string
  accountsSummary: string
  accounts: ListRow[]
  accountRows: AccountRow[]
  focusedAccount: AccountRow | null
  focusedPlan: GoPlan
  currentPlan: GoPlan
  autoSwitch: boolean
  pool: PoolView
  modelOptions: SelectOption[]
  modelSelected: string[]
  modelPageLabel: string
  modelSource: ModelSourceFilter
  modelSourceOptions: SelectOption[]
  models: ListRow[]
  modelQuery: string
  modelsNote: string
  form: AccountFormState
}

export interface DshGoPanel<T> {
  view(scope: unknown, caps?: Caps): object
  data(scope: unknown, emit: (data: T) => void, caps?: Caps): () => void
  actions: Record<string, (scope: unknown, event: Event) => unknown>
}

export interface DshGoBridge {
  panel<T>(id: string, definition: DshGoPanel<T>): void
  /** One line above the composer; absent on hosts whose bridge predates it. */
  strip?(id: string, data: (scope: unknown, emit: (data: StripData) => void, caps?: Caps) => () => void): void
}

export interface DshGoConsoleOptions {
  current: () => import('./config.ts').OpencodeGoConfig
  accountManager: import('./accounts.ts').GoAccountManager
  /** Narrows the clock only in unit tests. */
  now?: () => number
}

export const PLAN_LABEL: Record<GoPlan, string> = {
  go: 'Go ($10)',
  'go-plus': 'Go Plus ($40)',
  'go-teams': 'Go Teams ($20)',
}

export const COPY = {
  zh: {
    fiveHour: '5 小时', weekly: '本周', monthly: '本月',
    used: '已用', current: '当前', currentPlan: '当前账号套餐',
    autoSwitch: '当前账号不可用时自动切换备用账号',
    accounts: '账号', addAccount: '添加账号', add: '添加', name: '账号名称',
    key: 'API Key', keyPlaceholder: '粘贴 API Key（提交后不在页面回显）',
    plan: '订阅套餐', removeCurrent: '删除当前账号', cancel: '取消',
    models: '模型开关', searchModels: '搜索模型', searchPlaceholder: '输入模型名称或 ID',
    enableAll: '全部开启', disableAll: '全部关闭', enableFiltered: '开启筛选', disableFiltered: '关闭筛选', refreshModels: '刷新目录',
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
    quotaEmptyTitle: '还没有 OpenCode Go 账号',
    quotaEmptyMessage: '切到「账号」页添加 API Key 后，即可查看 5 小时、本周与本月额度。',
    refreshView: '刷新界面',
    addedRefresh: '账号已添加，点「刷新界面」查看详情',
    addedRefreshMulti: '账号已添加，可在下拉中选择；点「刷新额度」或重开以显示多账号控件',
    accountsEmptyHint: '添加首个账号后即可切换、改套餐、替换 Key 或加入分配池。',
    keyWarning: 'API Key 只写入主机凭据服务，不会在页面回显；输入框本身是明文，请确保周围无人。',
    added: '账号已添加', addedSelect: '账号已添加，可在下拉中选择切换',
    addFailed: '添加账号失败，请检查名称与 Key 后重试',
    switched: '已切换账号', switchFailed: '切换失败，请重试',
    planChanged: '套餐已更新', planFailed: '套餐更新失败',
    autoChanged: '自动切换已更新', autoFailed: '自动切换更新失败',
    removed: '当前账号已删除', removeFailed: '删除失败（可能是最后一个/环境变量账号）',
    toggled: '模型开关已更新', toggleFailed: '模型更新失败',
    allUpdated: '已更新当前筛选的模型', refreshStarted: '正在刷新…',
    accountPlan: (plan: string) => plan,
    showing: (shown: number, total: number) => `显示 ${shown}/${total} 个模型；搜索可缩小范围`,
    quotaTab: '额度', accountsTab: '账号', modelsTab: '模型', poolTab: '分配',
    quotaTitle: '额度', accountsTitle: '账号', modelsTitle: '模型', poolTitle: '子智能体分配',
    scope: '作用域', rank: '顺位', state: '状态', role: '角色',
    currentAccount: '当前账号', dangerZone: '删除当前账号',
    removeHint: '删除当前账号会同时删除它在主机凭据服务中的 Key，且不可撤销。',
    prevPage: '上一页', nextPage: '下一页',
    pageLabel: (page: number, total: number) => `第 ${page}/${total} 页`,
    modelCount: (total: number) => `共 ${total} 个模型，每页 8 个`,
    accountOption: (name: string, plan: string) => `${name} · ${plan}`,
    sessionAccount: '本会话账号', defaultScope: '默认账号',
    scopeDefault: '默认账号', scopeSession: '本会话账号',
    scopeHintDefault: '切换会改变新会话的默认账号',
    scopeHintSession: '切换只影响当前会话，不改默认账号',
    previewLabel: '预览账号', previewHint: '只查看额度，不切换账号', previewPlan: '预览套餐',
    previewActive: '当前账号', previewOther: '备用账号',
    switchToAccount: '切换到此账号', switchToDefault: '设为默认账号', switchToSession: '本会话使用',
    alreadyCurrent: '已经是当前账号',
    moveTop: '已经在列表顶部', moveBottom: '已经在列表底部',
    editAccount: '选择要编辑的账号',
    accountsHint: '选择账号后可切换、改套餐、替换 Key 或调整顺序。',
    accountsSummary: (count: number, name: string) => `${count} 个账号 · 当前 ${name}`,
    accountConfigured: 'Key 已配置', accountMissing: '未配置 Key', accountUnknown: '状态未知',
    accountLegacy: '环境变量账号', accountLegacyHint: '由环境变量提供，不能在插件内删除或改名',
    accountHint: '重命名、替换 Key 和删除在下方展开。',
    accountRank: (n: number) => `第 ${n} 位`, accountPool: '子智能体分配',
    accountPoolIncluded: '已参与', accountPoolExcluded: '未参与',
    accountPoolDuplicate: '同一 Key', accountPoolDefaultExcluded: '默认排除',
    accountDetails: '账号详情', accountSetDefault: '设为默认', accountSetSession: '本会话使用',
    accountRename: '重命名', accountReplaceKey: '替换 Key', accountMoveUp: '上移', accountMoveDown: '下移',
    accountRemove: '删除账号', accountRemoveConfirm: '确认删除', accountRemoveTitle: '删除账号',
    accountRemoveHint: (name: string) => `删除「${name}」会同时删除它在主机凭据服务中的 Key，且不可撤销。`,
    accountRenamed: '名称已更新', accountRenameFailed: '重命名失败',
    accountKeyReplaced: 'Key 已更新', accountKeyReplaceFailed: '替换 Key 失败',
    accountMoved: '顺序已更新', accountMoveFailed: '调整顺序失败',
    accountNoKey: '该账号还没有可用的 Key，只能查看列表',
    accountAddParticipate: '加入子智能体分配池',
    accountFormName: '账号名称', accountFormKey: 'API Key', accountFormPlan: '订阅套餐',
    accountFormSubmit: '添加账号', accountFormCancel: '取消',
    poolEnabled: '自动为子智能体分配账号',
    poolEnabledHint: '启动本地子智能体时，按列表顺序轮流使用已勾选的账号。',
    poolExcludeDefault: '默认号不参与子智能体分配',
    poolEligible: (n: number) => `${n} 个账号参与轮换`,
    poolNone: '还没有账号参与轮换',
    poolNeedsAccounts: '需要至少两个使用不同 API Key 的账号',
    poolNeedsSelection: '请至少勾选一个参与账号',
    poolPending: '正在等待宿主确认账号凭据',
    poolCooling: '参与账号都在冷却，重试时机由宿主管理',
    poolPaused: '已暂停',
    poolSelectAll: '一键勾选可用账号', poolClear: '全部取消',
    poolParticipate: '参与分配', poolDuplicate: '同一 Key', poolMissing: '未配置',
    poolDefaultExcluded: '默认排除',
    poolChanged: '分配池已更新', poolChangeFailed: '分配池更新失败',
    poolStatusOff: '未开启 · 新子智能体使用默认账号',
    poolStatusOn: (n: number) => `已开启 · ${n} 个账号参与轮换`,
    poolStatusCooling: '已开启 · 参与账号都在冷却',
    poolStatusPaused: '已开启 · 分配池尚未就绪',
    poolStatusNeedsAccounts: '需要至少两个使用不同 API Key 的账号',
    poolStatusNeedsSelection: '请至少勾选一个参与账号',
    poolStatusPending: '正在等待宿主确认账号凭据',
    fallbackNotice: (from: string, to: string) => `已从「${from}」自动回退到「${to}」`,
    modelSource: '渠道', modelSourceAll: '全部', modelSourceGo: 'Go', modelSourceFree: 'Free',
    modelFree: 'Free', modelDeprecated: '已弃用', modelMultiplier: (value: string) => `×${value}`,
    modelEstimate: (calls: number) => `约 ${calls} 次/月`,
    modelNoKey: '未配置 Key',
    usageTab: '用量', usageTitle: '用量历史', usageRange: '时间范围',
    usageRangeToday: '今日', usageRange7d: '7 天', usageRange30d: '30 天', usageRange90d: '90 天',
    usageRequests: '请求', usageTokens: 'Tokens', usageCacheHit: '缓存命中', usageSpend: '花费',
    usageByDay: '每日趋势', usageByModel: '模型排行', usageMetric: '指标',
    usageMetricTokens: 'Tokens', usageMetricRequests: '请求', usageMetricCost: '花费',
    usageLoading: '正在读取用量历史…', usageEmpty: '所选范围内没有用量记录',
    usageMissingCredential: '当前账号还没有可用的 API Key',
    usageUnavailable: '暂时无法读取用量历史', usageRetry: '重试', usageRefresh: '刷新',
    usageUpdated: (time: string) => `更新于 ${time}`, usageGenerated: '按 UTC 统计',
    usageModel: '模型', usageAccount: '统计账号', usageNoData: '暂无数据',
    usageExport: '复制 CSV', usageExported: 'CSV 已复制', usageTooLarge: '数据过大，请在网页版导出',
    usageErrorMissing: '当前账号没有可用的 API Key',
    usageErrorCredential: '无法读取账号凭据，请在网页版重新填写 Key',
    usageErrorProxy: '代理配置不可用，请检查高级设置',
    usageErrorPermission: '当前凭据没有查看用量历史的权限',
    usageErrorUpstream: '官方控制台暂时不可用，请稍后重试',
    usageErrorNetwork: '网络不可用，请检查连接后重试',
    usageErrorTimeout: '读取超时，请稍后重试',
    usageErrorInvalid: '官方返回的数据无法解析',
    usageErrorUnknown: '读取失败，请稍后重试',
    usageDays: (n: number) => `${n} 天`,
    usageAverage: (value: string) => `日均 ${value}`,
    usageEmptyTitle: '还没有用量记录',
    usageEmptyMessage: '所选范围内没有记录，换一个时间范围试试。',
    usageNoAccountsTitle: '还没有 OpenCode Go 账号',
    usageNoAccountsMessage: '先到「账号」页添加 API Key，再回来查看用量。',
    usageGoAccounts: '去添加账号',
  },
  en: {
    fiveHour: '5 hours', weekly: 'Weekly', monthly: 'Monthly',
    used: 'used', current: 'Current', currentPlan: 'Current plan',
    autoSwitch: 'Fail over to another account when the current one is unavailable',
    accounts: 'Accounts', addAccount: 'Add account', add: 'Add', name: 'Account name',
    key: 'API Key', keyPlaceholder: 'Paste an API key (never echoed back)',
    plan: 'Plan', removeCurrent: 'Remove current account', cancel: 'Cancel',
    models: 'Models', searchModels: 'Search models', searchPlaceholder: 'Name or model ID',
    enableAll: 'Enable all', disableAll: 'Disable all', enableFiltered: 'Enable filtered', disableFiltered: 'Disable filtered', refreshModels: 'Refresh catalog',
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
    quotaEmptyTitle: 'No OpenCode Go account yet',
    quotaEmptyMessage: 'Add an API key on the Accounts tab to see the 5-hour, weekly and monthly quota.',
    refreshView: 'Refresh view',
    addedRefresh: 'Account added; tap “Refresh view” for details',
    addedRefreshMulti: 'Account added; pick it in the dropdown, or refresh quota for multi-account controls',
    accountsEmptyHint: 'Add the first account to switch, change plans, replace keys or join the pool.',
    keyWarning: 'The API key is written to the host credential service and is never echoed; the input itself is plain text.',
    added: 'Account added', addedSelect: 'Account added; choose it in the dropdown to switch',
    addFailed: 'Could not add the account; check the name and key',
    switched: 'Account switched', switchFailed: 'Switch failed; try again',
    planChanged: 'Plan updated', planFailed: 'Could not update the plan',
    autoChanged: 'Auto-switch updated', autoFailed: 'Could not update auto-switch',
    removed: 'Current account removed', removeFailed: 'Could not remove (last account or environment account)',
    toggled: 'Model updated', toggleFailed: 'Could not update the model',
    allUpdated: 'Updated the currently filtered models', refreshStarted: 'Refreshing…',
    accountPlan: (plan: string) => plan,
    showing: (shown: number, total: number) => `Showing ${shown}/${total} models; search to narrow`,
    quotaTab: 'Quota', accountsTab: 'Accounts', modelsTab: 'Models', poolTab: 'Pool',
    quotaTitle: 'Quota', accountsTitle: 'Accounts', modelsTitle: 'Models', poolTitle: 'Subagent pool',
    scope: 'Scope', rank: 'Rank', state: 'Status', role: 'Role',
    currentAccount: 'Current account', dangerZone: 'Remove current account',
    removeHint: 'Removing the current account also removes its key from the host credential service; this cannot be undone.',
    prevPage: 'Previous', nextPage: 'Next',
    pageLabel: (page: number, total: number) => `Page ${page}/${total}`,
    modelCount: (total: number) => `${total} models, 8 per page`,
    accountOption: (name: string, plan: string) => `${name} · ${plan}`,
    sessionAccount: 'Session account', defaultScope: 'Default account',
    scopeDefault: 'Default account', scopeSession: 'Session account',
    scopeHintDefault: 'Switching changes the default for new sessions',
    scopeHintSession: 'Switching affects this session only',
    previewLabel: 'Preview account', previewHint: 'Inspect quota without switching', previewPlan: 'Preview plan',
    previewActive: 'Current', previewOther: 'Backup',
    switchToAccount: 'Switch to this account', switchToDefault: 'Set as default', switchToSession: 'Use in this session',
    alreadyCurrent: 'Already the current account',
    moveTop: 'Already at the top', moveBottom: 'Already at the bottom',
    editAccount: 'Account to edit',
    accountsHint: 'Choose an account to switch, change its plan, replace its key or reorder.',
    accountsSummary: (count: number, name: string) => `${count} accounts · current ${name}`,
    accountConfigured: 'Key configured', accountMissing: 'No key', accountUnknown: 'State unknown',
    accountLegacy: 'Environment account', accountLegacyHint: 'Provided by an environment variable; cannot be renamed or removed here',
    accountHint: 'Rename, replace key and remove are below.',
    accountRank: (n: number) => `#${n}`, accountPool: 'Subagent assignment',
    accountPoolIncluded: 'Included', accountPoolExcluded: 'Not included',
    accountPoolDuplicate: 'Same key', accountPoolDefaultExcluded: 'Default excluded',
    accountDetails: 'Account details', accountSetDefault: 'Set as default', accountSetSession: 'Use in this session',
    accountRename: 'Rename', accountReplaceKey: 'Replace key', accountMoveUp: 'Move up', accountMoveDown: 'Move down',
    accountRemove: 'Remove account', accountRemoveConfirm: 'Remove', accountRemoveTitle: 'Remove account',
    accountRemoveHint: (name: string) => `Removing “${name}” also removes its key from the host credential service; this cannot be undone.`,
    accountRenamed: 'Name updated', accountRenameFailed: 'Could not rename the account',
    accountKeyReplaced: 'Key updated', accountKeyReplaceFailed: 'Could not replace the key',
    accountMoved: 'Order updated', accountMoveFailed: 'Could not move the account',
    accountNoKey: 'This account has no usable key and is read-only',
    accountAddParticipate: 'Add to the subagent pool',
    accountFormName: 'Account name', accountFormKey: 'API Key', accountFormPlan: 'Plan',
    accountFormSubmit: 'Add account', accountFormCancel: 'Cancel',
    poolEnabled: 'Assign accounts to subagents',
    poolEnabledHint: 'New local subagents use checked accounts in list order.',
    poolExcludeDefault: 'Exclude the default account from subagent assignment',
    poolEligible: (n: number) => `${n} accounts in rotation`,
    poolNone: 'No account is in rotation yet',
    poolNeedsAccounts: 'Configure at least two accounts with different API keys',
    poolNeedsSelection: 'Select at least one participating account',
    poolPending: 'Waiting for the host to verify account credentials',
    poolCooling: 'All participating accounts are cooling down; the host controls retry timing',
    poolPaused: 'Paused',
    poolSelectAll: 'Select all eligible', poolClear: 'Clear all',
    poolParticipate: 'Participate', poolDuplicate: 'Same key', poolMissing: 'No key',
    poolDefaultExcluded: 'Default excluded',
    poolChanged: 'Pool updated', poolChangeFailed: 'Could not update the pool',
    poolStatusOff: 'Off · new subagents use the default account',
    poolStatusOn: (n: number) => `On · ${n} accounts in rotation`,
    poolStatusCooling: 'On · every participating account is cooling down',
    poolStatusPaused: 'On · the pool is not ready yet',
    poolStatusNeedsAccounts: 'Configure at least two accounts with different API keys',
    poolStatusNeedsSelection: 'Select at least one participating account',
    poolStatusPending: 'Waiting for the host to verify account credentials',
    fallbackNotice: (from: string, to: string) => `Automatically fell back from “${from}” to “${to}”`,
    modelSource: 'Source', modelSourceAll: 'All', modelSourceGo: 'Go', modelSourceFree: 'Free',
    modelFree: 'Free', modelDeprecated: 'deprecated', modelMultiplier: (value: string) => `×${value}`,
    modelEstimate: (calls: number) => `~${calls} calls/mo`,
    modelNoKey: 'No key',
    usageTab: 'Usage', usageTitle: 'Usage history', usageRange: 'Range',
    usageRangeToday: 'Today', usageRange7d: '7 days', usageRange30d: '30 days', usageRange90d: '90 days',
    usageRequests: 'Requests', usageTokens: 'Tokens', usageCacheHit: 'Cache hit', usageSpend: 'Spend',
    usageByDay: 'Daily trend', usageByModel: 'Model ranking', usageMetric: 'Metric',
    usageMetricTokens: 'Tokens', usageMetricRequests: 'Requests', usageMetricCost: 'Spend',
    usageLoading: 'Reading usage history…', usageEmpty: 'No usage in the selected range',
    usageMissingCredential: 'The current account has no usable API key',
    usageUnavailable: 'Usage history is unavailable right now', usageRetry: 'Retry', usageRefresh: 'Refresh',
    usageUpdated: (time: string) => `Updated ${time}`, usageGenerated: 'Figures are UTC',
    usageModel: 'Model', usageAccount: 'Account', usageNoData: 'No data',
    usageExport: 'Copy CSV', usageExported: 'CSV copied', usageTooLarge: 'Too large; export from the Web page',
    usageErrorMissing: 'The current account has no usable API key',
    usageErrorCredential: 'Could not read the account credential; re-enter the key in the Web page',
    usageErrorProxy: 'The proxy is unavailable; check Advanced settings',
    usageErrorPermission: 'This credential cannot read usage history',
    usageErrorUpstream: 'The official console is unavailable; try again later',
    usageErrorNetwork: 'Network unavailable; check the connection and retry',
    usageErrorTimeout: 'The request timed out; try again later',
    usageErrorInvalid: 'The official response could not be parsed',
    usageErrorUnknown: 'Could not read usage history; try again later',
    usageDays: (n: number) => `${n} days`,
    usageAverage: (value: string) => `avg ${value}`,
    usageEmptyTitle: 'No usage yet',
    usageEmptyMessage: 'No records in this range; try another range.',
    usageNoAccountsTitle: 'No OpenCode Go account yet',
    usageNoAccountsMessage: 'Add an API key on the Accounts tab, then come back for usage.',
    usageGoAccounts: 'Add account',
  },
} as const

export type Copy = (typeof COPY)[Locale]

export const language = (locale?: string): Locale => /^zh(?:[-_]|$)/i.test(locale ?? '') ? 'zh' : 'en'
export const isScope = (value: unknown): value is Scope => !!value && typeof value === 'object'

/** Session panels and the global console never share transient UI state. */
export function scopeKey(scope: Scope): string {
  return typeof scope.sessionId === 'string' && scope.sessionId.length > 0 ? 's:' + scope.sessionId : 'global'
}

export function planLabel(plan: GoPlan): string {
  return PLAN_LABEL[plan] ?? plan
}

/** Relative reset time; the exact timestamp stays in the tooltip on the Web side. */
export function resetText(resetsAt: string, locale: Locale, now: number): string {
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

export function updatedText(at: number, locale: Locale, now: number): string {
  const t = COPY[locale]
  if (!at) return t.never
  const minutes = Math.floor(Math.max(0, now - at) / 60_000)
  return minutes < 1 ? t.justNow : t.minutesAgo(minutes)
}

export function cleanAccountName(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
}

export function truncateText(value: string, max: number): string {
  const points = [...value]
  if (points.length <= max) return value
  if (max <= 1) return '…'
  return points.slice(0, max - 1).join('') + '…'
}

const STRIP_TEXT_MAX = 24

/** Account + the three windows; spaces around "·" are kept while the 24-char budget allows. */
export function stripText(usage: GoUsage, locale: Locale, accountName: string): string {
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
export function stripStatus(accountName: string, text: string): string {
  const account = cleanAccountName(accountName)
  const budget = STRIP_TEXT_MAX - [...text].length - 1
  return account && budget >= 1 ? truncateText(account, budget) + ' ' + text : text
}

export function quotaRows(usage: GoUsage | undefined, locale: Locale, now: number, error: string | undefined): ProgressRow[] {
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
export function quotaTone(usage: GoUsage): StripTone | undefined {
  const windows = [usage.rolling, usage.weekly, usage.monthly]
  if (windows.some(window => window.status === 'rate-limited' || window.percent >= 100)) return 'bad'
  return windows.some(window => window.percent >= 80) ? 'warn' : undefined
}

export function formatNumber(value: string | number, locale: Locale, compact = false): string {
  const number = typeof value === 'string' ? Number(value) : value
  if (!Number.isFinite(number)) return '—'
  return new Intl.NumberFormat(locale === 'zh' ? 'zh-CN' : 'en-US', compact
    ? { notation: 'compact', maximumFractionDigits: 1 }
    : {}).format(number)
}

/** One USD is 100,000,000 micro cents on the analytics wire. */
export function formatMoney(microCents: string | number, locale: Locale): string {
  const number = typeof microCents === 'string' ? Number(microCents) : microCents
  if (!Number.isFinite(number)) return '—'
  const usd = number / 100_000_000
  const digits = usd !== 0 && Math.abs(usd) < 0.01 ? 4 : 2
  return new Intl.NumberFormat(locale === 'zh' ? 'zh-CN' : 'en-US', {
    style: 'currency', currency: 'USD', minimumFractionDigits: digits, maximumFractionDigits: digits,
  }).format(usd)
}

export function cacheHitRate(totals: { inputTokens: string; cacheReadTokens: string; cacheWriteTokens: string }): number {
  const input = BigInt(totals.inputTokens) + BigInt(totals.cacheReadTokens) + BigInt(totals.cacheWriteTokens)
  return input === 0n ? 0 : Number(BigInt(totals.cacheReadTokens) * 100_000n / input) / 1000
}

/** Short UTC day label (MM-DD) for charts and tables. */
export function dayLabel(day: string): string {
  return day.length >= 10 ? day.slice(5) : day
}

/** `metric.trend` wants 2–30 points; skip the line when there is no shape to draw. */
export function trendPoints(values: readonly number[]): number[] | undefined {
  const points = values.slice(-30)
  return points.length >= 2 && points.filter(Number.isFinite).length >= 2 ? points : undefined
}

export function clockLabel(at: number, locale: Locale): string {
  if (!at) return '—'
  return new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en-US', {
    hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'UTC',
  }).format(new Date(at))
}

/** `true` when the host advertises a named component; missing caps mean an old host. */
export function hasComponents(caps: Caps | undefined, names: readonly string[]): boolean {
  if (!caps?.components) return false
  return names.every(name => caps.components!.includes(name))
}

export function eventString(event: Event, key: 'value' | 'bind' | 'id' | 'index'): string {
  const value = event.value
  if (!value || typeof value !== 'object') return ''
  const record = value as Record<string, unknown>
  if (key === 'value') return typeof record.value === 'string' ? record.value : ''
  if (key === 'bind') return typeof record.bind === 'string' ? record.bind : ''
  if (key === 'index') return Number.isInteger(record.index) ? String(record.index) : ''
  if (key === 'id') return typeof record.id === 'string' ? record.id : ''
  return ''
}

export function eventBoolean(event: Event): boolean | undefined {
  const value = event.value
  if (!value || typeof value !== 'object') return undefined
  const record = value as Record<string, unknown>
  return typeof record.value === 'boolean' ? record.value : undefined
}

export function eventStrings(event: Event): string[] {
  const value = event.value
  if (!value || typeof value !== 'object') return []
  const record = value as Record<string, unknown>
  const raw = Array.isArray(record.values) ? record.values
    : Array.isArray(record.value) ? record.value
      : typeof record.value === 'string' ? [record.value]
        : []
  return raw.filter((entry): entry is string => typeof entry === 'string')
}

export function formValue(values: unknown, path: string): unknown {
  if (!values || typeof values !== 'object') return undefined
  return (values as Record<string, unknown>)[`data.form.${path}`]
}
