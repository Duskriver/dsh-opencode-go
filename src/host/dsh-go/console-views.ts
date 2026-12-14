import { GO_PLANS } from '../../shared/contracts.ts'
import { COPY, type PanelNode, type PanelView, isScope, language, planLabel, type Caps, type Copy, type SelectOption } from './shared.ts'

export type ConsoleAction =
  | 'refresh-quota' | 'refresh-view' | 'refresh-models' | 'preview-account'
  | 'focus-account' | 'switch-preview' | 'set-default-account' | 'set-session-account'
  | 'set-plan' | 'auto-switch' | 'set-auto-assign' | 'set-exclude-default'
  | 'set-pool-participation' | 'pool-select-all' | 'pool-clear' | 'model-search'
  | 'models-prev' | 'models-next' | 'models-toggle' | 'models-all-on'
  | 'models-all-off' | 'move-account-up' | 'move-account-down' | 'rename-account'
  | 'replace-key' | 'add-account' | 'remove-account'

type Node = PanelNode<ConsoleAction>

const planOptions = (): SelectOption[] =>
  GO_PLANS.map(plan => ({ label: planLabel(plan), value: plan }))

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

const quotaTab = (t: Copy, session: boolean, count: number): Node => {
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
          ...count > 1
            ? [{ label: session ? t.accountSetSession : t.switchToDefault, action: 'switch-preview' as const, icon: 'account' }]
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

const accountDetail = (
  t: Copy,
  session: boolean,
  count: number,
): Node[] => {
  const identity: Node = {
    type: 'row',
    style: { gap: 'S' },
    children: [
      { type: 'tag', text: { $: 'data.focusedAccount.rankLabel' }, tone: 'info' },
      { type: 'tag', text: { $: 'data.focusedAccount.stateLabel' }, tone: { $: 'data.focusedAccount.stateTone' } },
      { type: 'tag', text: { $: 'data.focusedAccount.poolLabel' }, tone: { $: 'data.focusedAccount.poolTone' } },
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
        ...session ? [{ label: t.accountSetSession, action: 'set-session-account' as const, icon: 'account' }] : [],
      ],
    },
    ...count > 1
      ? [{
          type: 'actions',
          items: [
            { label: t.accountMoveUp, action: 'move-account-up' as const },
            { label: t.accountMoveDown, action: 'move-account-down' as const },
          ],
        }]
      : [],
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
        { type: 'select', label: t.accountFormPlan, bind: 'data.form.add.plan', options: planOptions() },
        { type: 'toggle', label: t.accountAddParticipate, bind: 'data.form.add.participate' },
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
        { type: 'toggle', label: t.autoSwitch, bind: 'data.autoSwitch', onChange: 'auto-switch' },
        addAccountForm(t, false),
      ]),
      { type: 'divider' },
      card([
        { type: 'select', label: t.editAccount, bind: 'data.focusedAccountId', options: { $: 'data.accountOptions' }, onChange: 'focus-account' },
        ...accountDetail(t, session, count),
      ]),
    ])],
  }
}

const poolTab = (t: Copy): Node => ({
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

export function consoleViews(count: () => number) {
  const viewFor = (full: boolean) => (scope: unknown, caps?: Caps) => {
    const session = isScope(scope) && typeof scope.sessionId === 'string' && scope.sessionId.length > 0
    const t = COPY[language(caps?.locale)]
    const size = count()
    const accounts = accountsTab(t, session, size)
    const pool = poolTab(t)
    return {
      v: 2, type: 'tabs', accent: 'app',
      items: full ? [quotaTab(t, session, size), accounts, pool, modelsTab(t)] : [accounts, pool],
    } satisfies PanelView<ConsoleAction>
  }
  return { consoleView: viewFor(true), accountsView: viewFor(false) }
}
