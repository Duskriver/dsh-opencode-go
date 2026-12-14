import { Context } from '@deepseek-ai/cordis'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import manifest from '../../package.json'
import { DEFAULT_CONFIG } from '../../src/host/config.ts'
import { installDshGoConsole } from '../../src/host/dsh-go/console.ts'
import type { GoModelCatalog, GoUsage, OpencodeGoConfig } from '../../src/shared/contracts.ts'

const REF_A = 'DSH_OPENCODE_GO_ACCOUNT_' + 'A'.repeat(32)
const REF_B = 'DSH_OPENCODE_GO_ACCOUNT_' + 'B'.repeat(32)
const ID_A = 'a'.repeat(32)
const ID_B = 'b'.repeat(32)

const usage: GoUsage = {
  rolling: { status: 'ok', percent: 0, resetsAt: '2026-12-01T04:30:00Z' },
  weekly: { status: 'ok', percent: 84, resetsAt: '2026-12-07T00:00:00Z' },
  monthly: { status: 'rate-limited', percent: 100, resetsAt: '2026-12-01T06:42:00Z' },
  source: 'source-1',
}

const catalog: GoModelCatalog = {
  stale: false,
  models: [
    { id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5' },
    { id: 'go-a', name: 'Go A' },
    { id: 'gpt-5-codex', deprecated: true },
  ],
}

const baseConfig = (): OpencodeGoConfig => ({
  ...DEFAULT_CONFIG,
  accounts: [
    { id: ID_A, name: 'work', apiKeyEnv: REF_A, plan: 'go-plus', participateInSubagentPool: true },
    { id: ID_B, name: 'home', apiKeyEnv: REF_B, plan: 'go', participateInSubagentPool: false },
  ],
  apiKeyEnv: REF_A,
  modelVisibility: { 'gpt-5-codex': false },
})

const contexts: Context[] = []
afterEach(async () => {
  for (const context of contexts.splice(0)) await context.fiber.dispose()
})

async function fixture(overrides: Partial<OpencodeGoConfig> = {}, clock: () => number = () => Date.parse('2026-12-01T00:00:00Z')) {
  const context = new Context()
  contexts.push(context)
  const panels = new Map<string, any>()
  const panel = vi.fn((id: string, definition: any) => { panels.set(id, definition) })
  const strip = vi.fn<(id: string, feed: any) => void>()
  const readAccount = vi.fn<(ref: string) => Promise<GoUsage>>().mockResolvedValue(usage)
  const readModels = vi.fn<() => Promise<GoModelCatalog>>().mockResolvedValue(catalog)
  const execute = vi.fn<(command: Record<string, unknown>) => Promise<string>>().mockResolvedValue('applied')
  const releaseSession = vi.fn()
  const watchSession = vi.fn((_id: string, _listener: () => void) => releaseSession)
  const selectSession = vi.fn<(sessionId: string, ref: string) => unknown>().mockImplementation((_sessionId, ref) => ({ ref }))
  const mutate = vi.fn(async () => {})
  const sessionAccount = vi.fn<(sessionId: string) => { ref: string }>().mockReturnValue({ ref: REF_B })
  const subagentPool = vi.fn().mockReturnValue({
    accounts: [
      { ref: REF_A, state: 'configured' },
      { ref: REF_B, state: 'configured' },
    ],
    eligibleRefs: [REF_A, REF_B], configuredCount: 2, ready: true,
  })
  const current = { ...baseConfig(), ...overrides }
  context.provide('settings', { describe: () => [{ ns: 'opencode-go', revision: 7, value: current }], mutate } as never)
  context.provide('dshGo', { panel, strip })
  context.provide('opencodeGoUsage', { readAccount })
  context.provide('opencodeGoModels', { read: readModels })
  installDshGoConsole(context, {
    current: () => current,
    accountManager: { execute, selectSession, sessionAccount, subagentPool, watchSession } as never,
    now: clock,
  })
  await vi.waitFor(() => expect(panels.has('go-console')).toBe(true))
  await vi.waitFor(() => expect(panels.has('go-accounts')).toBe(true))
  await vi.waitFor(() => expect(strip).toHaveBeenCalledOnce())
  return {
    context, current, panels,
    consolePanel: panels.get('go-console'),
    accountsPanel: panels.get('go-accounts'),
    strip: strip.mock.calls[0][1],
    readAccount, readModels, execute, selectSession, mutate, sessionAccount, subagentPool, watchSession, releaseSession,
  }
}

const v2 = {
  locale: 'zh-CN',
  components: [
    'tabs', 'keyValue', 'progress', 'text', 'actions', 'select', 'toggle', 'collapsible',
    'form', 'textField', 'options', 'confirm', 'chips', 'callout', 'segmented', 'grid',
    'accordion', 'tag', 'divider', 'emptyState',
  ],
}
const v2Base = {
  locale: 'zh-CN',
  components: ['tabs', 'keyValue', 'progress', 'text', 'actions', 'select', 'toggle', 'collapsible', 'form', 'textField', 'options', 'confirm', 'chips', 'callout'],
}

function measureView(node: unknown): { nodes: number; depth: number } {
  let nodes = 0
  let depth = 0
  const walk = (value: unknown, level: number): void => {
    if (!value || typeof value !== 'object') return
    if (Array.isArray(value)) {
      for (const child of value) walk(child, level)
      return
    }
    const record = value as Record<string, unknown>
    if (typeof record.type === 'string') {
      nodes++
      depth = Math.max(depth, level + 1)
      level++
    }
    for (const child of Object.values(record)) walk(child, level)
  }
  walk(node, 0)
  return { nodes, depth }
}

async function consoleData(panel: any, scope: Record<string, unknown> = {}) {
  const emit = vi.fn<(data: any) => void>()
  const close = panel.data(scope, emit, { locale: 'zh-CN' })
  await vi.waitFor(() => expect(emit.mock.lastCall?.[0]?.accountLabel).toBeTruthy())
  return { emit, close }
}

describe('DSH Go native console', () => {
  it('registers console, account and usage entry points within manifest limits', async () => {
    const { panels } = await fixture()
    const dsh = (manifest as any).dshGo
    expect([...panels.keys()]).toEqual(['go-console', 'go-accounts'])
    expect(dsh.contributes.panels.map((item: any) => item.id)).toEqual(['go-console', 'go-accounts', 'go-usage'])
    expect(dsh.contributes['composer.actions'].map((item: any) => item.effect))
      .toEqual([{ type: 'open', page: 'panel:go-console' }])
    expect(dsh.contributes['composer.strip']).toEqual([{ id: 'go-quota', panel: 'go-console' }])
    expect(dsh.contributes['composer.tools'].map((item: any) => item.panel)).toEqual(['go-accounts', 'go-usage'])
    expect(dsh.contributes['session.actions'].map((item: any) => item.effect.page))
      .toEqual(['panel:go-accounts', 'panel:go-usage'])

    const ids = new Set<string>()
    for (const entries of Object.values(dsh.contributes) as any[]) {
      for (const entry of entries) {
        expect(ids.has(entry.id)).toBe(false)
        ids.add(entry.id)
      }
    }
    expect(Buffer.byteLength(JSON.stringify(dsh), 'utf8')).toBeLessThan(16 * 1024)

    const view = panels.get('go-console').view({}, v2)
    expect(view.v).toBe(2)
    expect(view.type).toBe('tabs')
    expect(view.items).toHaveLength(4)
    expect(JSON.stringify(view)).toContain('data.form.add.key')
    expect(JSON.stringify(view)).toContain('set-pool-participation')
    expect(JSON.stringify(view)).toContain('data.focusedAccountId')
    expect(JSON.stringify(view)).not.toContain('set-session-account')

    const sessionView = panels.get('go-console').view({ sessionId: 's1' }, v2)
    expect(JSON.stringify(sessionView)).toContain('set-session-account')

    const accountsView = panels.get('go-accounts').view({}, v2)
    expect(accountsView.items).toHaveLength(2)
    expect(JSON.stringify(accountsView)).toContain('data.focusedAccountId')
    expect(JSON.stringify(accountsView)).not.toContain('"type":"list"')
    expect(JSON.stringify(accountsView)).toContain('data.accountsNotice')

    for (const candidate of [view, accountsView]) {
      const measured = measureView(candidate)
      expect(Buffer.byteLength(JSON.stringify(candidate), 'utf8')).toBeLessThan(32 * 1024)
      expect(measured.nodes).toBeLessThanOrEqual(120)
      expect(measured.depth).toBeLessThanOrEqual(8)
    }

    const native = panels.get('go-console').view({}, { locale: 'en-US', components: [] })
    expect(native).toMatchObject({ v: 2, type: 'tabs' })
  })

  it('publishes quota, account rows, pool state and Go model keys', async () => {
    const { consolePanel, readAccount, readModels } = await fixture({ autoAssignSubagents: true })
    const { emit, close } = await consoleData(consolePanel, { sessionId: 's1' })
    await vi.waitFor(() => expect(readAccount).toHaveBeenCalled())
    await vi.waitFor(() => expect(readModels).toHaveBeenCalledOnce())
    const data = emit.mock.lastCall?.[0]!
    expect(data.accountLabel).toBe('home')
    expect(data.scopeLabel).toBe('本会话账号')
    expect(data.planLabel).toBe('Go ($10)')
    expect(data.quota.map((row: any) => row.percent)).toEqual([0, 84, 100])
    expect(data.quota[1]).toMatchObject({ tone: 'warn' })
    expect(data.quota[2]).toMatchObject({ tone: 'bad' })
    expect(data.accountRows.map((row: any) => row.label)).toEqual(['work', 'home'])
    expect(data.accountRows.find((row: any) => row.active)?.id).toBe(ID_B)
    expect(data.focusedAccountId).toBe(ID_B)
    expect(data.accountsSummary).toBe('2 个账号 · 当前 home')
    expect(data.previewPlanLabel).toBe('Go ($10)')
    expect(data.pool.selected).toEqual([ID_A])
    expect(data.pool.status).toBe('已开启 · 2 个账号参与轮换')
    expect(data.modelOptions.map((option: any) => option.value)).toContain('off:go-a')
    expect(JSON.stringify(data)).not.toMatch(/DSH_OPENCODE_GO_ACCOUNT|source-1|API Key/)
    expect(data.form.add).toEqual({ name: '', key: '', plan: 'go', participate: false })
    close()
  })

  it('keeps the add-account form in every snapshot', async () => {
    const { consolePanel, readAccount } = await fixture()
    const { emit, close } = await consoleData(consolePanel)
    const before = emit.mock.calls.length
    readAccount.mockResolvedValue({ ...usage, rolling: { ...usage.rolling, percent: 1 } })
    consolePanel.actions['refresh-quota']({}, { locale: 'zh-CN' })
    await vi.waitFor(() => expect(emit.mock.calls.length).toBeGreaterThan(before))
    for (const call of emit.mock.calls) {
      expect(call[0].form.add).toMatchObject({ plan: 'go', participate: false })
    }
    close()
  })

  it('switches accounts by stable id and updates the quota notice', async () => {
    const { consolePanel, execute, selectSession, mutate } = await fixture()
    const { emit, close } = await consoleData(consolePanel, { sessionId: 's1' })

    await consolePanel.actions['preview-account']({ sessionId: 's1' }, { value: { value: ID_A }, locale: 'zh-CN' })
    const switched = await consolePanel.actions['switch-preview']({ sessionId: 's1' }, { locale: 'zh-CN' })
    expect(switched).toEqual({ toast: '已切换账号' })
    expect(emit.mock.lastCall?.[0]).toMatchObject({ quotaNotice: '已切换账号', quotaNoticeColor: 'green' })
    expect(selectSession).toHaveBeenCalledWith('s1', REF_A)

    await consolePanel.actions['set-plan']({ sessionId: 's1' }, { value: { value: 'go-teams' }, locale: 'zh-CN' })
    expect(execute).toHaveBeenCalledWith({ kind: 'set-plan', ref: REF_A, plan: 'go-teams' })

    const auto = await consolePanel.actions['auto-switch']({}, { value: { value: true }, locale: 'zh-CN' })
    expect(auto).toMatchObject({ patch: { accountsNoticeColor: 'green' } })
    expect(execute).toHaveBeenCalledWith({ kind: 'auto-switch', value: true })

    await consolePanel.actions['models-toggle']({}, { value: { values: ['off:go-a'] }, locale: 'zh-CN' })
    expect(mutate).toHaveBeenCalledWith('opencode-go', [{ op: 'set', path: ['modelVisibility', 'go-a'], value: false }], 7)
    close()
  })

  it('limits model selection to the current page and bulk changes to the filtered list', async () => {
    const { consolePanel, readModels, mutate } = await fixture()
    const models = Array.from({ length: 10 }, (_, i) => ({ id: 'item-' + i }))
    readModels.mockResolvedValue({ stale: false, models })
    const { emit, close } = await consoleData(consolePanel)
    const { actions } = consolePanel
    const page = () => emit.mock.lastCall?.[0].modelOptions.map(({ value }: { value: string }) => value)
    await vi.waitFor(() => expect(page()).toHaveLength(8))
    actions['models-next']({}, {})
    actions['models-next']({}, {})
    expect(page()).toEqual(['off:item-8', 'off:item-9'])
    for (const values of [undefined, [], [null], ['off:item-1'], ['off:item-1', 'off:item-8'], ['on:item-8']]) {
      await actions['models-toggle']({}, { value: { values } })
    }
    expect(mutate).not.toHaveBeenCalled()
    await actions['models-toggle']({}, { value: { value: 'off:item-9' } })
    expect(mutate).toHaveBeenLastCalledWith('opencode-go', [{ op: 'set', path: ['modelVisibility', 'item-9'], value: false }], 7)
    await actions['models-all-on']({}, {})
    expect(mutate).toHaveBeenLastCalledWith('opencode-go', models.map(({ id }) => ({
      op: 'set', path: ['modelVisibility', id], value: true,
    })), 7)
    actions['models-prev']({}, {})
    actions['models-prev']({}, {})
    expect(page()).toEqual(models.slice(0, 8).map(({ id }) => 'off:' + id))
    actions['model-search']({}, { value: { value: 'item-1' } })
    await actions['models-all-off']({}, {})
    expect(mutate).toHaveBeenLastCalledWith('opencode-go', [{ op: 'set', path: ['modelVisibility', 'item-1'], value: false }], 7)
    close()
  })

  it('previews a backup quota and switches from the quota tab', async () => {
    const { consolePanel, selectSession } = await fixture()
    const { emit, close } = await consoleData(consolePanel, { sessionId: 's1' })
    await consolePanel.actions['preview-account']({ sessionId: 's1' }, { value: { value: ID_A }, locale: 'zh-CN' })
    await vi.waitFor(() => expect(emit.mock.lastCall?.[0].previewAccountLabel).toBe('work'))
    expect(emit.mock.lastCall?.[0].previewPlanLabel).toBe('Go Plus ($40)')

    const result = await consolePanel.actions['switch-preview']({ sessionId: 's1' }, { locale: 'zh-CN' })
    expect(result).toEqual({ toast: '已切换账号' })
    expect(selectSession).toHaveBeenCalledWith('s1', REF_A)
    close()
  })

  it('moves accounts in either direction without crossing the list boundaries', async () => {
    const { consolePanel, execute } = await fixture()
    const { close } = await consoleData(consolePanel)
    consolePanel.actions['focus-account']({}, { value: { value: ID_A }, locale: 'zh-CN' })
    const result = await consolePanel.actions['move-account-up']({}, { locale: 'zh-CN' })
    expect(result).toEqual({ toast: '已经在列表顶部' })
    await consolePanel.actions['move-account-down']({}, { locale: 'zh-CN' })
    expect(execute).toHaveBeenLastCalledWith({ kind: 'move', ref: REF_A, toIndex: 1 })
    consolePanel.actions['focus-account']({}, { value: { value: ID_B }, locale: 'zh-CN' })
    expect(await consolePanel.actions['move-account-down']({}, { locale: 'zh-CN' })).toEqual({ toast: '已经在列表底部' })
    await consolePanel.actions['move-account-up']({}, { locale: 'zh-CN' })
    expect(execute).toHaveBeenLastCalledWith({ kind: 'move', ref: REF_B, toIndex: 0 })
    expect(execute).toHaveBeenCalledTimes(2)
    close()
  })

  it('keeps the pool disabled until it is ready', async () => {
    const { consolePanel, execute, subagentPool } = await fixture()
    subagentPool.mockReturnValue({ accounts: [{ ref: REF_A, state: 'configured' }], eligibleRefs: [], configuredCount: 1, ready: false })
    const { close } = await consoleData(consolePanel)
    const result = await consolePanel.actions['set-auto-assign']({}, { value: { value: true }, locale: 'zh-CN' })
    expect(result).toMatchObject({
      patch: { poolNotice: '需要至少两个使用不同 API Key 的账号', pool: { enabled: false } },
    })
    expect(execute).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'set-auto-assign-subagents' }))
    close()
  })

  it('adds an account with initial pool participation and clears the form', async () => {
    const { consolePanel, execute } = await fixture()
    const { emit, close } = await consoleData(consolePanel)
    const pending = consolePanel.actions['add-account']({}, {
      locale: 'zh-CN',
      value: { values: {
        'data.form.add.name': 'new', 'data.form.add.key': 'secret-key',
        'data.form.add.plan': 'go', 'data.form.add.participate': true,
      } },
    }) as { result: () => Promise<unknown> }
    const result = await pending.result()
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ kind: 'add', name: 'new', key: 'secret-key' }))
    expect(execute).toHaveBeenCalledOnce()
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ kind: 'add', participate: true }))
    expect(JSON.stringify(result)).toContain('"key":""')
    expect(emit.mock.lastCall?.[0].form.add).toEqual({ name: '', key: '', plan: 'go', participate: false })
    close()
  })

  it('ignores malformed pool events but accepts intentional empty selections and bulk actions', async () => {
    const { consolePanel, execute } = await fixture()
    const set = consolePanel.actions['set-pool-participation']
    for (const value of [null, 'x', {}, { value: 'x' }, { values: [ID_A, null] }, { value: [ID_A, ID_A] }, { value: ['unknown'] }]) {
      await set({}, { value })
    }
    expect(execute).not.toHaveBeenCalled()
    await set({}, { value: { values: [] } })
    await consolePanel.actions['pool-select-all']({}, {})
    await consolePanel.actions['pool-clear']({}, {})
    expect(execute.mock.calls.map(([command]) => command)).toEqual([
      { kind: 'set-subagent-pool', ids: [] }, { kind: 'select-eligible-subagent-pool' }, { kind: 'clear-subagent-pool' },
    ])
  })

  it('distinguishes a pending pool check from an insufficient number of accounts', async () => {
    const { consolePanel, subagentPool } = await fixture({ autoAssignSubagents: true })
    subagentPool.mockReturnValue({
      accounts: [{ ref: REF_A, state: 'configured' }, { ref: REF_B, state: 'unknown' }],
      eligibleRefs: [REF_A], configuredCount: 1, ready: false,
    })
    const { emit, close } = await consoleData(consolePanel)
    expect(emit.mock.lastCall?.[0].pool.status).toBe('正在等待宿主确认账号凭据')
    close()
  })

  it('explains the actual credential ownership before removing the focused account', async () => {
    const { accountsPanel } = await fixture({ accounts: [
      ...baseConfig().accounts, { id: 'external', name: 'shared', apiKeyEnv: 'KEY_SHARED' },
    ] })
    const { emit, close } = await consoleData(accountsPanel)
    expect(emit.mock.lastCall?.[0].focusedAccount.removeHint).toContain('同时删除')
    accountsPanel.actions['focus-account']({}, { value: { id: 'external' }, locale: 'zh-CN' })
    const hint = emit.mock.lastCall?.[0].focusedAccount.removeHint
    expect(hint).toContain('保留')
    expect(hint).not.toContain('KEY_SHARED')
    close()
  })

  it('defers account removal and keeps the pool write atomic', async () => {
    const { consolePanel, execute, mutate } = await fixture()
    const { close } = await consoleData(consolePanel)
    consolePanel.actions['focus-account']({}, { value: { id: ID_B }, locale: 'zh-CN' })
    const pending = consolePanel.actions['remove-account']({}, { value: { confirmed: true }, locale: 'zh-CN' }) as { result: () => Promise<unknown> }
    await pending.result()
    expect(execute).toHaveBeenCalledWith({ kind: 'remove', ref: REF_B })

    await consolePanel.actions['set-pool-participation']({}, { value: { value: [ID_B] }, locale: 'zh-CN' })
    expect(execute).toHaveBeenLastCalledWith({ kind: 'set-subagent-pool', ids: [ID_B] })
    expect(mutate).not.toHaveBeenCalled()
    close()
  })

  it('shows the account and all three quota windows in the composer strip', async () => {
    const { strip, readAccount } = await fixture()
    const emit = vi.fn<(data: any) => void>()
    strip({ sessionId: 's1' }, emit, { locale: 'zh-CN' })
    await vi.waitFor(() => expect(readAccount).toHaveBeenCalledOnce())
    await vi.waitFor(() => expect(emit.mock.lastCall?.[0].text).toBe('home 5h 0%·周 84%·月 100%'))
    expect(emit.mock.lastCall?.[0]).toMatchObject({ text: 'home 5h 0%·周 84%·月 100%', tone: 'bad' })
    expect([...(emit.mock.lastCall?.[0].text ?? '')].length).toBeLessThanOrEqual(24)
  })

  it('uses the requested spaced text when all values fit', async () => {
    const base = baseConfig()
    const { strip, readAccount } = await fixture({
      accounts: [
        { ...base.accounts![0], name: '工作' },
        { ...base.accounts![1], name: '家' },
      ],
    })
    readAccount.mockResolvedValue({
      ...usage,
      rolling: { ...usage.rolling, status: 'ok', percent: 6 },
      weekly: { ...usage.weekly, status: 'ok', percent: 7 },
      monthly: { ...usage.monthly, status: 'ok', percent: 12 },
    })
    const emit = vi.fn<(data: any) => void>()
    strip({}, emit, { locale: 'zh-CN' })
    await vi.waitFor(() => expect(emit.mock.lastCall?.[0].text).toBe('工作 5h 6% · 周 7% · 月 12%'))
    expect([...(emit.mock.lastCall?.[0].text ?? '')].length).toBe(23)
  })

  it('keeps every number at 100% by tightening separators', async () => {
    const base = baseConfig()
    const { strip, readAccount } = await fixture({
      accounts: [
        { ...base.accounts![0], name: '工作' },
        { ...base.accounts![1], name: '家' },
      ],
    })
    readAccount.mockResolvedValue({
      ...usage,
      rolling: { ...usage.rolling, status: 'ok', percent: 100 },
      weekly: { ...usage.weekly, status: 'ok', percent: 100 },
      monthly: { ...usage.monthly, status: 'ok', percent: 100 },
    })
    const emit = vi.fn<(data: any) => void>()
    strip({}, emit, { locale: 'zh-CN' })
    await vi.waitFor(() => expect(emit.mock.lastCall?.[0].text).toBe('工作 5h 100%·周 100%·月 100%'))
    expect([...(emit.mock.lastCall?.[0].text ?? '')].length).toBe(24)
  })

  it('stops reading quota when the composer strip is disabled', async () => {
    const { strip, readAccount } = await fixture({ showComposerQuota: false })
    const emit = vi.fn<(data: any) => void>()
    strip({}, emit, { locale: 'zh-CN' })
    await vi.waitFor(() => expect(emit).toHaveBeenCalled())
    expect(emit.mock.lastCall?.[0]).toEqual({ text: null })
    expect(readAccount).not.toHaveBeenCalled()
  })

  it('starts and stops an already mounted strip when the setting changes', async () => {
    const { context, current, strip, readAccount } = await fixture({ showComposerQuota: false })
    const emit = vi.fn()
    const close = strip({}, emit, { locale: 'en' })
    expect(readAccount).not.toHaveBeenCalled()
    current.showComposerQuota = true
    context.emit('settings/document-updated', 'opencode-go')
    await vi.waitFor(() => expect(emit.mock.lastCall?.[0].text).toContain('84%'))
    current.showComposerQuota = false
    context.emit('settings/document-updated', 'opencode-go')
    expect(emit.mock.lastCall?.[0]).toEqual({ text: null })
    close()
  })

  it('drops stale data on key or gateway changes and rejects late quota and directory responses', async () => {
    const { context, current, consolePanel, readAccount, readModels } = await fixture()
    const oldUsage = Promise.withResolvers<GoUsage>()
    const oldModels = Promise.withResolvers<GoModelCatalog>()
    readAccount.mockReturnValueOnce(oldUsage.promise)
    readModels.mockReturnValueOnce(oldModels.promise)
    const { emit, close } = await consoleData(consolePanel)
    current.baseURL = 'https://new.example/v1'
    context.emit('settings/document-updated', 'opencode-go')
    await vi.waitFor(() => expect(emit.mock.lastCall?.[0].quota[1].percent).toBe(84))
    oldUsage.resolve({ ...usage, weekly: { ...usage.weekly, percent: 11 } })
    oldModels.resolve({ stale: false, models: [] })
    await new Promise(resolve => setImmediate(resolve))
    expect(emit.mock.lastCall?.[0].quota[1].percent).toBe(84)
    expect(emit.mock.lastCall?.[0].modelOptions).toHaveLength(3)
    readAccount.mockRejectedValueOnce(new RemoteError('opencode-go/usage-unavailable', 'private', {
      retryable: false, retainPrevious: false, missingCredential: true,
    }))
    context.emit('credentials/reference-updated', REF_A)
    await vi.waitFor(() => expect(emit.mock.lastCall?.[0].quotaNotice).toContain('还没有可用的 API Key'))
    expect(emit.mock.lastCall?.[0].quota[1].percent).toBe(0)
    close()
  })

  it('evicts visible quota when the credential service changes without a reference update', async () => {
    const { context, consolePanel, readAccount, readModels } = await fixture()
    const { emit, close } = await consoleData(consolePanel)
    await vi.waitFor(() => expect(emit.mock.lastCall?.[0].quota[1].percent).toBe(84))
    const next = Promise.withResolvers<GoUsage>()
    readAccount.mockReturnValueOnce(next.promise)
    context.provide('credentials', {} as never)
    expect(emit.mock.lastCall?.[0].quota[1].percent).toBe(0)
    next.resolve({ ...usage, weekly: { ...usage.weekly, percent: 51 } })
    await vi.waitFor(() => expect(emit.mock.lastCall?.[0].quota[1].percent).toBe(51))
    expect(readModels).toHaveBeenCalledOnce()
    close()
  })

  it('never publishes delayed quota or models to a disposed bridge', async () => {
    const { context, consolePanel, strip, readAccount, readModels } = await fixture()
    const pending = Promise.withResolvers<GoUsage>()
    const models = Promise.withResolvers<GoModelCatalog>()
    readAccount.mockReturnValueOnce(pending.promise)
    readModels.mockReturnValueOnce(models.promise)
    const { emit } = await consoleData(consolePanel)
    const feed = vi.fn()
    strip({}, feed, { locale: 'en' })
    await context.fiber.dispose()
    emit.mockClear()
    feed.mockClear()
    pending.resolve(usage)
    models.resolve(catalog)
    await new Promise(resolve => setImmediate(resolve))
    expect(emit).not.toHaveBeenCalled()
    expect(feed).not.toHaveBeenCalled()
  })

  it('evicts previous quota when a forced refresh reports missing credentials', async () => {
    const { consolePanel, readAccount } = await fixture()
    const { emit, close } = await consoleData(consolePanel)
    await vi.waitFor(() => expect(emit.mock.lastCall?.[0].quota[1].percent).toBe(84))
    readAccount.mockRejectedValueOnce(new RemoteError('opencode-go/usage-unavailable', 'private', {
      retryable: false, retainPrevious: false, missingCredential: true,
    }))
    consolePanel.actions['refresh-quota']({}, {})
    await vi.waitFor(() => expect(emit.mock.lastCall?.[0].quota[1].percent).toBe(0))
    close()
  })

  it('refreshes the strip on the shared quota timer', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      let clock = Date.parse('2026-12-01T00:00:00Z')
      const { strip, readAccount } = await fixture({}, () => clock)
      const emit = vi.fn<(data: any) => void>()
      strip({ sessionId: 's1' }, emit, { locale: 'zh-CN' })
      await vi.waitFor(() => expect(readAccount).toHaveBeenCalledTimes(1))
      clock += 61_000
      await vi.advanceTimersByTimeAsync(60_000)
      expect(readAccount).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('shares one local subscription and follows committed account changes and transient notices immediately', async () => {
    const { consolePanel, strip, watchSession, releaseSession, sessionAccount, readAccount } = await fixture()
    const scope = { sessionId: 'watch' }
    const { emit, close } = await consoleData(consolePanel, scope)
    const composer = vi.fn()
    const releaseStrip = strip(scope, composer, v2)
    expect(watchSession).toHaveBeenCalledOnce()
    const [, publish] = watchSession.mock.calls[0]
    sessionAccount.mockReturnValue({ ref: REF_B, notice: { fromRef: REF_B, toRef: REF_A, reason: 'rate-limit', at: 42 } })
    publish()
    expect(emit.mock.lastCall?.[0].quotaNotice).toContain('work')
    sessionAccount.mockReturnValue({ ref: REF_A })
    publish()
    expect(emit.mock.lastCall?.[0]).toMatchObject({ accountLabel: 'work', previewAccountId: ID_A })
    expect(emit.mock.lastCall?.[0].quotaNotice).not.toContain('work')
    await vi.waitFor(() => expect(readAccount).toHaveBeenLastCalledWith(REF_A))
    await vi.waitFor(() => expect(composer.mock.lastCall?.[0].text).toContain('work'))
    close()
    close()
    expect(releaseSession).not.toHaveBeenCalled()
    releaseStrip()
    expect(releaseSession).toHaveBeenCalledOnce()
  })

  it('loads the new account quota after a switch without a manual refresh', async () => {
    const { consolePanel, readAccount, sessionAccount, selectSession } = await fixture()
    let active = REF_A
    sessionAccount.mockImplementation(() => ({ ref: active }))
    selectSession.mockImplementation((_sessionId, ref) => { active = ref; return { ref } })
    const { close } = await consoleData(consolePanel, { sessionId: 's1' })
    await vi.waitFor(() => expect(readAccount).toHaveBeenLastCalledWith(REF_A))
    await consolePanel.actions['focus-account']({ sessionId: 's1' }, { value: { value: ID_B }, locale: 'zh-CN' })
    await consolePanel.actions['set-session-account']({ sessionId: 's1' }, { locale: 'zh-CN' })
    await vi.waitFor(() => expect(readAccount).toHaveBeenLastCalledWith(REF_B))
    close()
  })

  it('explains a missing credential without private details', async () => {
    const { consolePanel, readAccount } = await fixture()
    readAccount.mockRejectedValueOnce(new RemoteError('opencode-go/usage-unavailable', 'private detail', {
      retryable: false, retainPrevious: false, missingCredential: true,
    }))
    const { emit, close } = await consoleData(consolePanel)
    await vi.waitFor(() => expect(emit.mock.lastCall?.[0].quotaNotice).toContain('还没有可用的 API Key'))
    expect(JSON.stringify(emit.mock.lastCall?.[0])).not.toContain('private detail')
    close()
  })

  it('renders 0, 1 and many account layouts and can re-read the view', async () => {
    const none = await fixture({ accounts: [] })
    const emptyConsole = none.consolePanel.view({}, v2)
    const emptyAccounts = none.accountsPanel.view({}, v2)
    expect(JSON.stringify(emptyConsole)).toContain('"type":"emptyState"')
    expect(JSON.stringify(emptyAccounts)).toContain('"expanded":true')
    expect(JSON.stringify(emptyAccounts)).toContain('refresh-view')
    expect(JSON.stringify(emptyAccounts)).not.toContain('data.focusedAccountId')
    expect(none.consolePanel.actions['refresh-view']({}, {})).toEqual({ refresh: true })
    expect(none.consolePanel.actions['refresh-quota']({}, { locale: 'zh-CN' })).toMatchObject({ refresh: true })

    const one = await fixture({ accounts: [baseConfig().accounts![0]] })
    const oneConsole = JSON.stringify(one.consolePanel.view({}, v2))
    expect(oneConsole).not.toContain('data.previewAccountId')
    expect(oneConsole).not.toContain('switch-preview')
    expect(oneConsole).toContain('refresh-quota')
    expect(JSON.stringify(one.accountsPanel.view({}, v2))).toContain('data.focusedAccountId')

    const many = await fixture()
    const manyConsole = many.consolePanel.view({ sessionId: 's1' }, v2)
    expect(JSON.stringify(manyConsole)).toContain('data.previewAccountId')
    expect(JSON.stringify(manyConsole)).toContain('switch-preview')
    expect(JSON.stringify(many.accountsPanel.view({ sessionId: 's1' }, v2))).toContain('"type":"accordion"')

    for (const candidate of [
      emptyConsole, emptyAccounts, manyConsole,
      many.accountsPanel.view({ sessionId: 's1' }, v2),
      many.consolePanel.view({}, v2),
    ]) {
      const serialized = JSON.stringify(candidate)
      expect(serialized).not.toContain('"color":"gray"')
      const measured = measureView(candidate)
      expect(Buffer.byteLength(serialized, 'utf8')).toBeLessThan(32 * 1024)
      expect(measured.nodes).toBeLessThanOrEqual(120)
      expect(measured.depth).toBeLessThanOrEqual(8)
    }
  })

  it('connects every console action to the full v2 views regardless of the capability list', async () => {
    const { consolePanel, accountsPanel } = await fixture()
    const none = await fixture({ accounts: [] })
    const pooled = await fixture({ accounts: baseConfig().accounts.map(account => ({ ...account, enabled: true })) })
    const serialized = JSON.stringify(pooled.accountsPanel.view({}, v2))
    expect(serialized).toContain('set-account-enabled')
    expect(serialized).not.toMatch(/set-default-account|move-account-(up|down)|set-pool-participation|auto-switch/)
    const referenced = new Set<string>()
    function visit(node: unknown): void {
      if (!node || typeof node !== 'object') return
      for (const [key, value] of Object.entries(node)) {
        if (['id', 'action', 'submit', 'onChange'].includes(key) && typeof value === 'string') referenced.add(value)
        else visit(value)
      }
    }
    for (const panel of [consolePanel, accountsPanel, none.consolePanel, none.accountsPanel, pooled.consolePanel, pooled.accountsPanel]) {
      for (const scope of [{}, { sessionId: 's1' }]) {
        const view = panel.view(scope, v2Base)
        expect(view).toEqual(panel.view(scope, v2))
        visit(view)
      }
    }
    expect(referenced).toEqual(new Set(Object.keys(consolePanel.actions)))
  })

  it('does not request models or quota while only the accounts panel is open', async () => {
    const { accountsPanel, consolePanel, context, current, readAccount, readModels } = await fixture()
    const close = accountsPanel.data({}, vi.fn(), v2)
    current.baseURL = 'https://another.example/v1'
    context.emit('settings/document-updated', 'opencode-go')
    expect(readModels).not.toHaveBeenCalled()
    expect(readAccount).not.toHaveBeenCalled()
    const release = consolePanel.data({}, vi.fn(), v2)
    await vi.waitFor(() => expect(readModels).toHaveBeenCalledOnce())
    release()
    current.baseURL = 'https://third.example/v1'
    context.emit('settings/document-updated', 'opencode-go')
    expect(readModels).toHaveBeenCalledOnce()
    close()
  })

  it('patches the local rename draft when the edited account changes', async () => {
    const { consolePanel } = await fixture()
    const { close } = await consoleData(consolePanel, { sessionId: 's1' })
    const result = consolePanel.actions['focus-account']({ sessionId: 's1' }, { value: { id: ID_A }, locale: 'zh-CN' })
    expect(result).toMatchObject({
      patch: {
        focusedAccountId: ID_A,
        focusedPlan: 'go-plus',
        form: { rename: 'work', key: '' },
        accountsNotice: '选择账号后可切换、改套餐、替换 Key 或调整顺序。',
      },
    })
    expect((result as any).patch.accountsNoticeStyle).not.toHaveProperty('color')
    close()
  })

  it('turns the pool on and selects every eligible account in one step', async () => {
    const { consolePanel, execute, mutate, subagentPool } = await fixture({ autoAssignSubagents: false })
    subagentPool.mockReturnValue({
      accounts: [{ ref: REF_A, state: 'configured' }, { ref: REF_B, state: 'configured' }],
      eligibleRefs: [], configuredCount: 2, ready: false,
    })
    const { close } = await consoleData(consolePanel)
    const result = await consolePanel.actions['set-auto-assign']({}, { value: { value: true }, locale: 'zh-CN' })
    expect(execute).toHaveBeenCalledOnce()
    expect(mutate).not.toHaveBeenCalled()
    expect(execute).toHaveBeenCalledWith({ kind: 'set-auto-assign-subagents', value: true })
    expect(result).toMatchObject({ patch: { poolNotice: '分配池已更新' } })
    close()
  })

  it('keeps preview and focus state inside each session scope', async () => {
    const { consolePanel, accountsPanel } = await fixture()
    const s1 = await consoleData(consolePanel, { sessionId: 's1' })
    const s2 = await consoleData(consolePanel, { sessionId: 's2' })
    await vi.waitFor(() => expect(s1.emit.mock.lastCall?.[0].previewAccountId).toBe(ID_B))
    await vi.waitFor(() => expect(s2.emit.mock.lastCall?.[0].previewAccountId).toBe(ID_B))

    await consolePanel.actions['preview-account']({ sessionId: 's1' }, { value: { value: ID_A }, locale: 'zh-CN' })
    await vi.waitFor(() => expect(s1.emit.mock.lastCall?.[0].previewAccountId).toBe(ID_A))
    expect(s2.emit.mock.lastCall?.[0].previewAccountId).toBe(ID_B)

    const global = await consoleData(consolePanel, {})
    const session = await consoleData(accountsPanel, { sessionId: 's1' })
    await accountsPanel.actions['focus-account']({ sessionId: 's1' }, { value: { id: ID_B }, locale: 'zh-CN' })
    await vi.waitFor(() => expect(session.emit.mock.lastCall?.[0].focusedAccountId).toBe(ID_B))
    expect(global.emit.mock.lastCall?.[0].focusedAccountId).toBe(ID_A)

    s1.close()
    s2.close()
    global.close()
    session.close()
  })

  it('asks for a view refresh after the first account instead of an illegal deferred refresh', async () => {
    const { consolePanel } = await fixture({ accounts: [] })
    const { close } = await consoleData(consolePanel)
    const pending = consolePanel.actions['add-account']({}, {
      locale: 'zh-CN',
      value: { values: {
        'data.form.add.name': 'first', 'data.form.add.key': 'secret-key',
        'data.form.add.plan': 'go', 'data.form.add.participate': false,
      } },
    }) as { result: () => Promise<unknown> }
    const result = JSON.stringify(await pending.result())
    expect(result).toContain('账号已添加，点「刷新界面」查看详情')
    expect(result).not.toContain('"type":"refresh"')
    close()
  })

  it('uses muted tone on notice lines, clears drafts on removal, and rolls back failed pool toggles', async () => {
    const { consolePanel, execute } = await fixture()
    const view = JSON.stringify(consolePanel.view({ sessionId: 's1' }, v2))
    expect(view).toContain('"text":{"$":"data.quotaNotice"},"tone":"muted"')
    expect(view).toContain('"text":{"$":"data.accountsNotice"},"tone":"muted"')
    expect(view).toContain('"text":{"$":"data.poolNotice"},"tone":"muted"')

    const { close } = await consoleData(consolePanel, { sessionId: 's1' })
    execute.mockResolvedValueOnce('rejected')
    const failedPool = await consolePanel.actions['set-auto-assign']({ sessionId: 's1' }, { value: { value: true }, locale: 'zh-CN' })
    expect(failedPool).toMatchObject({ patch: { pool: { enabled: false }, poolNoticeColor: 'red' } })

    consolePanel.actions['focus-account']({ sessionId: 's1' }, { value: { id: ID_B }, locale: 'zh-CN' })
    const removePending = consolePanel.actions['remove-account']({ sessionId: 's1' }, { value: { confirmed: true }, locale: 'zh-CN' }) as { result: () => Promise<unknown> }
    const removed = await removePending.result()
    expect(removed).toEqual([
      expect.objectContaining({ type: 'patch', data: expect.objectContaining({ form: { rename: 'work', key: '' } }) }),
      { type: 'toast', text: '当前账号已删除' },
    ])
    close()

    const single = await fixture({ accounts: [baseConfig().accounts![0]] })
    const singleData = await consoleData(single.consolePanel)
    const addSecond = single.consolePanel.actions['add-account']({}, {
      locale: 'zh-CN',
      value: { values: { 'data.form.add.name': 'second', 'data.form.add.key': 'secret-key-2', 'data.form.add.plan': 'go', 'data.form.add.participate': false } },
    }) as { result: () => Promise<unknown> }
    expect(JSON.stringify(await addSecond.result())).toContain('可在下拉中选择')
    singleData.close()
  })
})
