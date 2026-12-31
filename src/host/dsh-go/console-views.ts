import {
  isModelEnabled, type AccountPoolStatus, type GoAccount, type GoModel, type GoModelCatalog,
  type OpencodeGoConfig,
} from '../../shared/contracts.ts'
import { resolveModelCatalogBadge } from '../../shared/pricing.ts'
import { ownsAccountCredential } from '../accounts/commands.ts'
import {
  COPY, cleanAccountName, formatContextWindow, isScope, language, type AccountListItem, type Caps, type ConsoleData,
  type Copy, type Locale, type ModelFilter, type PanelEntry, type PanelNode, type PanelView, type SelectOption,
} from './shared.ts'

export type ConsoleAction =
  | 'refresh-quota' | 'refresh-view' | 'refresh-models' | 'preview-account'
  | 'focus-account' | 'switch-preview' | 'set-session-account'
  | 'model-search' | 'model-filter' | 'models-auto-enable'
  | 'models-prev' | 'models-next' | 'models-toggle' | 'models-all-on'
  | 'models-all-off' | 'rename-account'
  | 'set-account-enabled' | 'set-account-mode' | 'select-single-account'
  | 'replace-key' | 'add-account' | 'remove-account'
  | 'settings-enabled' | 'settings-transport' | 'settings-strip'
  | 'gateway-go' | 'gateway-console' | 'settings-network' | 'open-plugin-settings'

export function accountData(
  accounts: readonly GoAccount[], active: string, focusedId: string | undefined, pool: AccountPoolStatus, t: Copy, single = false,
) {
  const health = new Map(pool.accounts.map(row => [row.ref, row]))
  const rows: ConsoleData['accountRows'] = accounts.map(account => ({
    id: account.id,
    label: cleanAccountName(account.name) || t.defaultAccount,
    active: account.apiKeyEnv === active,
    enabled: account.enabled !== false,
    state: health.get(account.apiKeyEnv)?.state ?? 'unknown',
  }))
  const activeRow = rows.find(row => row.active)
  const focused = rows.find(row => row.id === focusedId) ?? activeRow ?? rows[0]
  const accountRefs = new Set(accounts.map(account => account.apiKeyEnv))
  const eligibleRefs = [...new Set(pool.eligibleRefs.filter(ref => accountRefs.has(ref)))]
  const coolingSet = new Set(pool.coolingRefs ?? [])
  const readyCount = eligibleRefs.filter(ref => !coolingSet.has(ref)).length
  const poolSummaryTag = t.poolSummaryShort(readyCount, rows.length)
  const poolSummaryTone: ConsoleData['poolSummaryTone'] = rows.length === 0
    ? 'muted'
    : readyCount === 0 ? 'bad' : readyCount < rows.length ? 'warn' : 'good'
  const poolReadyValue = `${readyCount} / ${rows.length}`
  const totalInFlight = (pool.loads ?? []).reduce((sum, entry) => sum + (entry?.inFlight ?? 0), 0)
  const totalSessions = (pool.loads ?? []).reduce((sum, entry) => sum + (entry?.sessions ?? 0), 0)
  const poolLoadValue = `${totalInFlight} · ${totalSessions}`
  if (!focused) {
    const details: ConsoleData['focusedAccount'] = {
      state: 'unknown',
      stateLabel: '—',
      stateTone: 'muted',
      poolLabel: '—',
      poolTone: 'muted',
      note: t.accountsEmptyHint,
      removeHint: t.noAccounts,
    }
    return {
      rows, activeRow, focused, details, accountList: [] as AccountListItem[],
      eligibleRefs, readyCount, poolSummaryTag, poolSummaryTone, poolReadyValue, poolLoadValue,
    }
  }

  const statusFor = (index: number) => {
    const row = rows[index]
    const account = accounts[index]
    const duplicate = health.get(account.apiKeyEnv)?.duplicateOf !== undefined
    const load = pool.loads?.[index]
    const cooldown = load?.cooldown
    const cooldownLabel = !cooldown ? undefined
      : cooldown.scope === 'paid' ? t.accountPoolPaidQuota
        : cooldown.scope === 'free' ? t.accountPoolFreeQuota
          : cooldown.reason === 'quota' ? t.accountPoolQuota
            : cooldown.reason === 'credential' ? t.accountPoolCredential : t.accountPoolLimited
    const stateLabel = row.state === 'configured' ? t.accountConfigured
      : row.state === 'unavailable' ? t.accountMissing : t.accountUnknown
    const stateTone: 'good' | 'bad' | 'muted' = row.state === 'configured' ? 'good'
      : row.state === 'unavailable' ? 'bad' : 'muted'
    const poolLabel = single ? cooldownLabel ?? (row.active ? t.accountCurrentTag : t.singleInactive) : !row.enabled ? t.poolDisabled : cooldownLabel ?? (duplicate ? t.accountPoolDuplicate : t.accountPoolIncluded)
    const poolTone: 'good' | 'warn' | 'bad' | 'muted' = !row.enabled || (single && !row.active) ? 'muted'
      : cooldown?.reason === 'credential' ? 'bad' : duplicate || cooldown ? 'warn' : 'good'
    return { row, account, duplicate, load, cooldown, cooldownLabel, stateLabel, stateTone, poolLabel, poolTone }
  }

  const accountList: AccountListItem[] = rows.map((row, index) => {
    const info = statusFor(index)
    const selected = row.id === focused.id
    const subtitle = info.load
      ? `${info.poolLabel} · ${t.loadCompact(info.load.inFlight, info.load.sessions)}`
      : `${info.stateLabel} · ${info.poolLabel}`
    const issueLabel = !row.enabled
      ? t.poolDisabled
      : info.cooldownLabel
        ?? (row.state === 'unavailable' ? t.accountMissing
          : row.state === 'unknown' ? t.accountUnknown
            : info.duplicate ? t.accountPoolDuplicate : undefined)
    const trailing = issueLabel
      ?? (row.active && selected ? t.accountCurrentSelectedTag
        : row.active ? t.accountCurrentTag
          : selected ? t.accountSelectedTag : t.accountReadyTag)
    const tone: AccountListItem['tone'] = !row.enabled
      ? 'muted'
      : row.state === 'unavailable' || info.cooldown?.reason === 'credential'
        ? 'bad'
        : info.cooldown || info.duplicate
          ? 'warn'
          : row.state === 'unknown'
            ? 'muted'
            : row.active
              ? 'good'
              : selected ? 'info' : undefined
    return {
      title: row.label,
      subtitle,
      trailing,
      icon: 'account',
      ...(tone ? { tone } : {}),
      action: { id: 'focus-account', args: { id: row.id } },
    }
  })

  const focusedInfo = statusFor(rows.indexOf(focused))
  const details: ConsoleData['focusedAccount'] = {
    state: focused.state,
    stateLabel: focusedInfo.stateLabel,
    stateTone: focusedInfo.stateTone,
    poolLabel: focusedInfo.poolLabel,
    poolTone: focusedInfo.poolTone,
    note: focusedInfo.load ? t.loadHint(focusedInfo.load.inFlight, focusedInfo.load.sessions) : t.accountHint,
    removeHint: ownsAccountCredential(focusedInfo.account)
      ? t.accountRemoveHint(focused.label)
      : t.externalRemoveHint(focused.label),
  }
  return {
    rows, activeRow, focused, details, accountList,
    eligibleRefs, readyCount, poolSummaryTag, poolSummaryTone, poolReadyValue, poolLoadValue,
  }
}

export interface ModelState { modelPage: number; modelQuery: string; modelFilter: ModelFilter }

type CatalogEntry = PanelEntry<GoModelCatalog, boolean> | undefined

const MODEL_PAGE_SIZE = 8
function modelName(model: GoModel): string {
  return model.name?.trim() || model.id
}

function filteredModels(
  catalog: GoModelCatalog | undefined,
  query: string,
  filter: ModelFilter,
  cfg: OpencodeGoConfig,
): GoModel[] {
  const all = (catalog?.models ?? []).filter(model => !model.configurationMissing)
  const byStatus = filter === 'all'
    ? all
    : all.filter(model => isModelEnabled(model, cfg) === (filter === 'on'))
  const needle = query.trim().toLowerCase()
  return needle
    ? byStatus.filter(model => model.id.toLowerCase().includes(needle) || modelName(model).toLowerCase().includes(needle))
    : byStatus
}

export const modelPage = (
  state: ModelState,
  catalog: CatalogEntry,
  cfg: OpencodeGoConfig,
  offset = 0,
) => {
  const filtered = filteredModels(catalog?.value, state.modelQuery, state.modelFilter, cfg)
  const pageCount = Math.max(1, Math.ceil(filtered.length / MODEL_PAGE_SIZE))
  const page = Math.min(Math.max(0, state.modelPage + offset), pageCount - 1)
  const pageModels = filtered.slice(page * MODEL_PAGE_SIZE, (page + 1) * MODEL_PAGE_SIZE)
  return { filtered, pageCount, page, pageModels }
}

export const modelData = (
  state: ModelState, locale: Locale, cfg: OpencodeGoConfig, catalog: CatalogEntry, nowMs: number,
) => {
  const t = COPY[locale]
  const { filtered, page, pageCount, pageModels } = modelPage(state, catalog, cfg)
  state.modelPage = page
  const modelOptions: SelectOption[] = pageModels.map(model => {
    const enabled = isModelEnabled(model, cfg)
    const badge = resolveModelCatalogBadge({ model, nowMs })
    const multiplier = typeof badge?.text === 'string' ? badge.text : badge?.text[locale]
    return {
      label: (enabled ? '✓ ' : '○ ') + modelName(model),
      value: (enabled ? 'off:' : 'on:') + model.id,
      description: [
        model.id,
        formatContextWindow(model.contextWindow),
        'Go',
        model.deprecated ? t.modelDeprecated : '',
        multiplier,
      ].filter(Boolean).join(' · '),
    }
  })
  const modelFilterOptions: SelectOption[] = [
    { label: t.modelFilterAll, value: 'all' },
    { label: t.modelFilterOn, value: 'on' },
    { label: t.modelFilterOff, value: 'off' },
  ]
  const modelsNote = !catalog?.value
    ? (catalog?.error ? t.unavailable : t.loading)
    : filtered.length === 0
      ? t.noModels
      : t.modelCount(filtered.length)
  return {
    autoEnableNewModels: cfg.autoEnableNewModels !== false,
    modelFilter: state.modelFilter,
    modelFilterOptions,
    modelOptions,
    modelPageLabel: filtered.length === 0 ? '—' : t.pageLabel(page + 1, pageCount),
    modelQuery: state.modelQuery,
    modelsNote,
  }
}

type Node = PanelNode<ConsoleAction>

const tabBody = (children: Node[]): Node => ({ type: 'stack', style: { gap: 'S' }, children })
const card = (children: Node[], kind: 'tinted' | 'surface' = 'surface'): Node => ({
  type: 'stack',
  style: { card: kind, padding: 'M', gap: 'S' },
  children,
})
const noticeLine = (field: string, styleField: string): Node =>
  ({ type: 'text', text: { $: field }, tone: 'muted', style: { $: styleField } })
const scopeLine = (): Node => ({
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

const quotaTab = (t: Copy, session: boolean, count: number, enabledCount: number): Node => {
  if (count === 0) {
    return {
      label: t.quotaTab,
      children: [tabBody([
        {
          type: 'emptyState',
          icon: 'wallet',
          title: t.quotaEmptyTitle,
          message: t.quotaEmptyMessage,
          action: { label: t.refreshView, action: 'refresh-view', icon: 'refresh' },
        },
      ])],
    }
  }
  return {
    label: t.quotaTab,
    children: [tabBody([
      card([
        {
          type: 'row',
          style: { gap: 'S', align: 'center' },
          children: [
            {
              type: 'text',
              text: { $: 'data.accountLabel' },
              style: { size: 'subtitle', weight: 'semibold' },
            },
            {
              type: 'tag',
              text: { $: 'data.poolSummaryTag' },
              tone: { $: 'data.poolSummaryTone' },
            },
          ],
        },
        scopeLine(),
        ...enabledCount > 1
          ? [{ type: 'select', label: t.previewLabel, bind: 'data.previewAccountId', options: { $: 'data.previewOptions' }, onChange: 'preview-account' as const }]
          : [],
      ], 'tinted'),
      card([
        noticeLine('data.quotaNotice', 'data.quotaNoticeStyle'),
        {
          type: 'row',
          style: { columns: [1, 1, 1], gap: 'S' },
          children: [
            { type: 'progress', shape: 'ring', label: t.fiveHour, value: { $: 'data.quota.0.percent' }, caption: { $: 'data.quota.0.ringCaption' }, tone: { $: 'data.quota.0.tone' } },
            { type: 'progress', shape: 'ring', label: t.weekly, value: { $: 'data.quota.1.percent' }, caption: { $: 'data.quota.1.ringCaption' }, tone: { $: 'data.quota.1.tone' } },
            { type: 'progress', shape: 'ring', label: t.monthly, value: { $: 'data.quota.2.percent' }, caption: { $: 'data.quota.2.ringCaption' }, tone: { $: 'data.quota.2.tone' } },
          ],
        },
        { type: 'divider' },
        { type: 'keyValue', items: { $: 'data.quotaResets' } },
      ]),
      {
        type: 'actions',
        items: [
          { label: t.refreshQuota, action: 'refresh-quota', icon: 'refresh' },
          ...enabledCount > 1 && session
            ? [{ label: t.accountSetSession, action: 'switch-preview' as const, icon: 'account' }]
            : [],
        ],
      },
    ])],
  }
}

const accountGroups = (t: Copy): Node[] => [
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
      { type: 'callout', text: t.keyWarning, tone: 'info' },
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

const accountDetail = (t: Copy, session: boolean, single: boolean): Node[] => {
  const identity: Node = {
    type: 'row',
    style: { gap: 'S', align: 'center' },
    children: [
      { type: 'text', text: { $: 'data.focusedAccountTitle' }, style: { size: 'subtitle', weight: 'semibold' } },
      { type: 'tag', text: { $: 'data.focusedAccount.stateLabel' }, tone: { $: 'data.focusedAccount.stateTone' } },
      { type: 'tag', text: { $: 'data.focusedAccount.poolLabel' }, tone: { $: 'data.focusedAccount.poolTone' } },
    ],
  }
  return [
    identity,
    single
      ? { type: 'actions', items: [{ label: t.singleUse, action: 'select-single-account', icon: 'account' }] }
      : { type: 'toggle', label: t.poolToggle, bind: 'data.focusedEnabled', onChange: 'set-account-enabled' },
    { type: 'text', text: { $: 'data.focusedAccount.note' }, tone: 'muted', style: { size: 'caption' } },
    ...session && !single ? [{
      type: 'actions',
      items: [{ label: t.accountSetSession, action: 'set-session-account' as const, icon: 'account' }],
    }] : [],
    { type: 'accordion', items: accountGroups(t) },
  ]
}

const addAccountForm = (t: Copy, expanded: boolean): Node => ({
  type: 'collapsible',
  label: t.addAccount,
  ...(expanded ? { expanded: true } : {}),
  children: [
    {
      type: 'form', label: t.addAccount, submit: 'add-account', submitLabel: t.accountFormSubmit, children: [
        { type: 'textField', label: t.accountFormName, bind: 'data.form.add.name', required: true, maxLength: 80 },
        { type: 'textField', label: t.accountFormKey, bind: 'data.form.add.key', required: true, maxLength: 400, placeholder: t.keyPlaceholder },
      ],
    },
    { type: 'callout', text: t.keyWarning, tone: 'info' },
  ],
})

const accountsTab = (
  t: Copy,
  session: boolean,
  count: number,
  single: boolean,
  balanceOnly: boolean,
): Node => {
  const label = balanceOnly ? t.accountsListTitle : t.accountsTab
  const mode: Node[] = balanceOnly ? [] : [{ type: 'segmented', label: t.modeLabel, bind: 'data.accountMode', options: { $: 'data.accountModes' }, onChange: 'set-account-mode' }]
  const summary = { type: 'text', text: { $: 'data.accountsSummary' }, style: { size: 'body', weight: 'semibold' } }
  const scope = scopeLine()
  const notice = noticeLine('data.accountsNotice', 'data.accountsNoticeStyle')
  if (count === 0) {
    return {
      label,
      children: [tabBody([
        ...mode, summary,
        scope,
        notice,
        addAccountForm(t, true),
        { type: 'actions', items: [{ label: t.refreshView, action: 'refresh-view', icon: 'refresh' }] },
      ])],
    }
  }
  return {
    label,
    children: [tabBody([
      ...mode,
      single ? { type: 'text', text: { $: 'data.accountLabel' }, style: { size: 'subtitle', weight: 'semibold' } } : {
        type: 'grid',
        columns: 2,
        children: [
          { type: 'metric', label: t.poolReadyMetric, value: { $: 'data.poolReadyValue' }, caption: { $: 'data.accountsSummary' } },
          { type: 'metric', label: t.poolLoadMetric, value: { $: 'data.poolLoadValue' }, caption: { $: 'data.poolLoadCaption' } },
        ],
      },
      card([
        {
          type: 'row',
          style: { gap: 'S', align: 'center' },
          children: [
            { type: 'text', text: t.accountsListTitle, style: { size: 'subtitle', weight: 'semibold' } },
            { type: 'text', text: t.accountsListHint, tone: 'muted', style: { size: 'caption' } },
          ],
        },
        scope,
        notice,
        { type: 'list', items: { $: 'data.accountList' } },
      ]),
      card(accountDetail(t, session, single)),
      addAccountForm(t, false),
      { type: 'actions', items: [{ label: t.refreshView, action: 'refresh-view', icon: 'refresh' }] },
    ])],
  }
}

const modelsTab = (t: Copy): Node => ({
  label: t.modelsTab,
  children: [tabBody([
    card([
      { type: 'toggle', label: t.autoEnableNewModels, bind: 'data.autoEnableNewModels', onChange: 'models-auto-enable' },
      { type: 'textField', label: t.searchModels, bind: 'data.modelQuery', onChange: 'model-search', placeholder: t.searchPlaceholder },
      { type: 'segmented', label: t.modelFilterLabel, bind: 'data.modelFilter', options: { $: 'data.modelFilterOptions' }, onChange: 'model-filter' },
      { type: 'options', id: 'models-toggle', multi: false, options: { $: 'data.modelOptions' }, selected: [] },
      {
        type: 'row',
        style: { gap: 'S', align: 'center' },
        children: [
          { type: 'text', text: { $: 'data.modelPageLabel' }, tone: 'muted', style: { size: 'caption' } },
          { type: 'text', text: { $: 'data.modelsNote' }, tone: 'muted', style: { size: 'caption' } },
        ],
      },
      { type: 'actions', items: [
        { label: t.prevPage, action: 'models-prev' },
        { label: t.nextPage, action: 'models-next' },
      ] },
    ]),
    { type: 'actions', items: [
      { label: t.enableFiltered, action: 'models-all-on' },
      { label: t.disableFiltered, action: 'models-all-off' },
      { label: t.refreshModels, action: 'refresh-models', icon: 'refresh' },
    ] },
  ])],
})

const settingsTab = (t: Copy): Node => ({
  label: t.settingsTab,
  children: [tabBody([
    card([
      { type: 'text', text: t.settingsGeneralTitle, style: { size: 'subtitle', weight: 'semibold' } },
      noticeLine('data.settingsNotice', 'data.settingsNoticeStyle'),
      { type: 'toggle', label: t.settingsEnabled, bind: 'data.settings.enabled', onChange: 'settings-enabled' },
      { type: 'segmented', label: t.settingsTransport, bind: 'data.settings.transport', options: { $: 'data.transportOptions' }, onChange: 'settings-transport' },
      { type: 'toggle', label: t.settingsStrip, bind: 'data.settings.showComposerQuota', onChange: 'settings-strip' },
    ]),
    card([
      { type: 'text', text: { $: 'data.gatewayStatus' }, style: { size: 'subtitle', weight: 'semibold' } },
      { type: 'text', text: t.gatewayScope, tone: 'muted', style: { size: 'caption' } },
      { type: 'actions', items: [
        { label: t.useGo, action: 'gateway-go' },
        { label: t.useConsole, action: 'gateway-console' },
      ] },
      {
        type: 'form',
        label: t.settingsNetworkTitle,
        submit: 'settings-network',
        submitLabel: t.settingsSaveNetwork,
        children: [
          { type: 'textField', label: t.settingsProxyUrl, bind: 'data.form.settings.proxyURL', maxLength: 2048, placeholder: t.settingsProxyPlaceholder },
        ],
      },
      { type: 'text', text: { $: 'data.proxyCredentialHint' }, tone: 'muted', style: { size: 'caption' } },
      { type: 'text', text: t.settingsHint, tone: 'muted', style: { size: 'caption' } },
    ]),
    {
      type: 'actions',
      items: [
        { label: t.settingsOpenPlugins, action: 'open-plugin-settings', icon: 'settings' },
      ],
    },
  ])],
})

export function consoleViews(counts: () => { total: number; enabled: number; single: boolean; balanceOnly: boolean }) {
  const viewFor = (full: boolean) => (scope: unknown, caps?: Caps) => {
    const session = isScope(scope) && typeof scope.sessionId === 'string' && scope.sessionId.length > 0
    const t = COPY[language(caps?.locale)]
    const { total, enabled, single, balanceOnly } = counts()
    const accounts = accountsTab(t, session, total, single, balanceOnly)
    return {
      v: 2, type: 'tabs', accent: 'app',
      items: full ? [
        ...(balanceOnly ? [] : [quotaTab(t, session && !single, total, enabled)]),
        accounts, modelsTab(t), settingsTab(t),
      ] : [accounts],
    } satisfies PanelView<ConsoleAction>
  }
  return { consoleView: viewFor(true), accountsView: viewFor(false) }
}
