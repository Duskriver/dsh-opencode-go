import { GO_PLANS } from '../../shared/contracts.ts'
import { COPY, hasComponents, isScope, language, planLabel, type Caps, type Copy, type SelectOption } from './shared.ts'

const V2_COMPONENTS = [
  'tabs', 'keyValue', 'progress', 'text', 'actions', 'select', 'toggle',
  'collapsible', 'form', 'textField', 'options', 'confirm', 'chips', 'callout',
] as const

const planOptions = (): SelectOption[] =>
  GO_PLANS.map(plan => ({ label: planLabel(plan), value: plan }))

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

const modelsTab = (t: Copy): object => ({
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

const consoleV2 = (caps: Caps | undefined, session: boolean, count: number): object => {
  const t = COPY[language(caps?.locale)]
  return {
    v: 2, type: 'tabs', accent: 'app',
    items: [quotaTab(t, caps, session, count), accountsTab(t, caps, session, count), poolTab(t), modelsTab(t)],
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
  count: () => number,
  v2: (caps: Caps | undefined, session: boolean, count: number) => object,
  v1: (caps?: Caps) => object,
) => (scope: unknown, caps?: Caps) => {
  const session = isScope(scope) && typeof scope.sessionId === 'string' && scope.sessionId.length > 0
  return canV2(caps) ? v2(caps, session, count()) : v1(caps)
}

export function consoleViews(count: () => number) {
  return {
    consoleView: viewFor(count, consoleV2, consoleV1),
    accountsView: viewFor(count, accountsV2, accountsV1),
  }
}
