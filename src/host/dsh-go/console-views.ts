import {
  isModelEnabled, type AccountPoolStatus, type GoAccount, type GoModel, type GoModelCatalog, type OpencodeGoConfig,
} from '../../shared/contracts.ts'
import { resolveModelCatalogBadge } from '../../shared/pricing.ts'
import { ownsAccountCredential } from '../accounts/commands.ts'
import {
  COPY, cleanAccountName, isScope, language, type Caps, type ConsoleData, type Copy, type Locale,
  type PanelEntry, type PanelNode, type PanelView, type SelectOption,
} from './shared.ts'

export type ConsoleAction =
  | 'refresh-quota' | 'refresh-view' | 'refresh-models' | 'preview-account'
  | 'focus-account' | 'switch-preview' | 'set-session-account'
  | 'model-search'
  | 'models-prev' | 'models-next' | 'models-toggle' | 'models-all-on'
  | 'models-all-off' | 'rename-account'
  | 'set-account-enabled'
  | 'replace-key' | 'add-account' | 'remove-account'

export function accountData(
  accounts: readonly GoAccount[], active: string, focusedId: string | undefined, pool: AccountPoolStatus, t: Copy,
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
  if (!focused) return { rows, activeRow, focused, details: null }

  const index = rows.indexOf(focused)
  const account = accounts[index]
  const duplicate = health.get(account.apiKeyEnv)?.duplicateOf !== undefined
  const load = pool.loads?.[index]
  const { state, enabled, label } = focused
  const cooldown = load?.cooldown
  const cooldownLabel = cooldown
    ? cooldown.reason === 'quota' ? t.accountPoolQuota
      : cooldown.reason === 'credential' ? t.accountPoolCredential
        : t.accountPoolLimited
    : undefined
  const details: ConsoleData['focusedAccount'] = {
    state,
    stateLabel: state === 'configured' ? t.accountConfigured : state === 'unavailable' ? t.accountMissing : t.accountUnknown,
    stateTone: state === 'configured' ? 'good' : state === 'unavailable' ? 'bad' : 'muted',
    poolLabel: !enabled ? t.poolDisabled : cooldownLabel ?? (duplicate ? t.accountPoolDuplicate : t.accountPoolIncluded),
    poolTone: !enabled ? 'muted' : cooldown?.reason === 'credential' ? 'bad' : duplicate || cooldown ? 'warn' : 'good',
    note: load ? t.loadHint(load.inFlight, load.sessions) : t.accountHint,
    removeHint: ownsAccountCredential(account) ? t.accountRemoveHint(label) : t.externalRemoveHint(label),
  }
  return { rows, activeRow, focused, details }
}

export interface ModelState { modelPage: number; modelQuery: string }

type CatalogEntry = PanelEntry<GoModelCatalog, boolean> | undefined

const MODEL_PAGE_SIZE = 8
function modelName(model: GoModel): string {
  return model.name?.trim() || model.id
}

function filteredModels(
  catalog: GoModelCatalog | undefined,
  query: string,
): GoModel[] {
  const all = (catalog?.models ?? []).filter(model => !model.configurationMissing)
  const needle = query.trim().toLowerCase()
  return needle
    ? all.filter(model => model.id.toLowerCase().includes(needle) || modelName(model).toLowerCase().includes(needle))
    : all
}

export const modelPage = (state: ModelState, catalog: CatalogEntry, offset = 0) => {
  const filtered = filteredModels(catalog?.value, state.modelQuery)
  const pageCount = Math.max(1, Math.ceil(filtered.length / MODEL_PAGE_SIZE))
  const page = Math.min(Math.max(0, state.modelPage + offset), pageCount - 1)
  const pageModels = filtered.slice(page * MODEL_PAGE_SIZE, (page + 1) * MODEL_PAGE_SIZE)
  return { filtered, pageCount, page, pageModels }
}

export const modelData = (
  state: ModelState, locale: Locale, cfg: OpencodeGoConfig, catalog: CatalogEntry, nowMs: number,
) => {
  const t = COPY[locale]
  const { filtered, page, pageCount, pageModels } = modelPage(state, catalog)
  state.modelPage = page
  const modelOptions: SelectOption[] = pageModels.map(model => {
    const enabled = isModelEnabled(model, cfg.modelVisibility)
    const badge = resolveModelCatalogBadge({ model, nowMs })
    const multiplier = typeof badge?.text === 'string' ? badge.text : badge?.text[locale]
    return {
      label: (enabled ? '✓ ' : '○ ') + modelName(model),
      value: (enabled ? 'off:' : 'on:') + model.id,
      description: [
        model.id,
        'Go',
        model.deprecated ? t.modelDeprecated : '',
        multiplier,
      ].filter(Boolean).join(' · '),
    }
  })
  const modelsNote = !catalog?.value
    ? (catalog?.error ? t.unavailable : t.loading)
    : filtered.length === 0
      ? t.noModels
      : t.modelCount(filtered.length)
  return {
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
          type: 'text',
          text: { $: 'data.accountLabel' },
          style: { size: 'body', weight: 'semibold' },
        },
        scopeLine(),
      ], 'tinted'),
      ...enabledCount > 1
        ? [{ type: 'select', label: t.previewLabel, bind: 'data.previewAccountId', options: { $: 'data.previewOptions' }, onChange: 'preview-account' as const }]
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

const accountDetail = (t: Copy, session: boolean): Node[] => {
  const identity: Node = {
    type: 'row',
    style: { gap: 'S' },
    children: [
      { type: 'tag', text: { $: 'data.focusedAccount.stateLabel' }, tone: { $: 'data.focusedAccount.stateTone' } },
      { type: 'tag', text: { $: 'data.focusedAccount.poolLabel' }, tone: { $: 'data.focusedAccount.poolTone' } },
    ],
  }
  return [
    { type: 'text', text: t.accountDetails, style: { size: 'subtitle', weight: 'semibold' } },
    identity,
    { type: 'toggle', label: t.poolToggle, bind: 'data.focusedEnabled', onChange: 'set-account-enabled' },
    { type: 'text', text: { $: 'data.focusedAccount.note' }, tone: 'muted', style: { size: 'caption' } },
    ...session ? [{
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
    { type: 'text', text: t.keyWarning, tone: 'muted', style: { size: 'caption' } },
  ],
})

const accountsTab = (
  t: Copy,
  session: boolean,
  count: number,
): Node => {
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
        addAccountForm(t, false),
      ]),
      { type: 'divider' },
      card([
        { type: 'select', label: t.editAccount, bind: 'data.focusedAccountId', options: { $: 'data.accountOptions' }, onChange: 'focus-account' },
        ...accountDetail(t, session),
      ]),
    ])],
  }
}

const modelsTab = (t: Copy): Node => ({
  label: t.modelsTab,
  children: [tabBody([
    card([
      { type: 'textField', label: t.searchModels, bind: 'data.modelQuery', onChange: 'model-search', placeholder: t.searchPlaceholder },
      { type: 'options', id: 'models-toggle', multi: false, options: { $: 'data.modelOptions' }, selected: [] },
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

export function consoleViews(counts: () => { total: number; enabled: number }) {
  const viewFor = (full: boolean) => (scope: unknown, caps?: Caps) => {
    const session = isScope(scope) && typeof scope.sessionId === 'string' && scope.sessionId.length > 0
    const t = COPY[language(caps?.locale)]
    const { total, enabled } = counts()
    const accounts = accountsTab(t, session, total)
    return {
      v: 2, type: 'tabs', accent: 'app',
      items: full ? [quotaTab(t, session, total, enabled), accounts, modelsTab(t)] : [accounts],
    } satisfies PanelView<ConsoleAction>
  }
  return { consoleView: viewFor(true), accountsView: viewFor(false) }
}
