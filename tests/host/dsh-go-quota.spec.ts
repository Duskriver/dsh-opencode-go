import { Context } from '@deepseek-ai/cordis'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import manifest from '../../package.json'
import { DEFAULT_CONFIG } from '../../src/host/config.ts'
import { installDshGoConsole } from '../../src/host/dsh-go/console.ts'
import { CONSOLE_BASE_URL, DEFAULT_BASE_URL, type GoModelCatalog, type GoUsage, type OpencodeGoConfig } from '../../src/shared/contracts.ts'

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
    { id: ID_A, name: 'work', apiKeyEnv: REF_A },
    { id: ID_B, name: 'home', apiKeyEnv: REF_B },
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
  const readPool = vi.fn().mockReturnValue({
    accounts: [
      { ref: REF_A, state: 'configured' },
      { ref: REF_B, state: 'configured' },
    ],
    eligibleRefs: [REF_A, REF_B], configuredCount: 2, ready: true,
  })
  const current = { ...baseConfig(), ...overrides }
  let revision = 7
  context.provide('settings', { describe: () => [{ ns: 'opencode-go', revision, value: current }], mutate } as never)
  context.provide('dshGo', { panel, strip })
  context.provide('opencodeGoUsage', { readAccount })
  context.provide('opencodeGoModels', { read: readModels })
  installDshGoConsole(context, {
    current: () => current,
    accountManager: { execute, selectSession, sessionAccount, readPool, watchSession } as never,
    now: clock,
  })
  await vi.waitFor(() => expect(panels.has('go-console')).toBe(true))
  await vi.waitFor(() => expect(panels.has('go-accounts')).toBe(true))
  await vi.waitFor(() => expect(strip).toHaveBeenCalledOnce())
  return {
    context, current, panels,
    setRevision: (next: number) => { revision = next },
    consolePanel: panels.get('go-console'),
    accountsPanel: panels.get('go-accounts'),
    strip: strip.mock.calls[0][1],
    readAccount, readModels, execute, selectSession, mutate, sessionAccount, readPool, watchSession, releaseSession,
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
    expect(dsh.contributes['composer.actions']).toBeUndefined()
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
    expect(view.items.map((item: any) => item.label)).toEqual(['额度', '账号池', '模型', '设置'])
    expect(JSON.stringify(view)).toContain('"shape":"ring"')
    expect(JSON.stringify(view)).toContain('data.quotaResets')
    expect(JSON.stringify(view)).toContain('data.form.add.key')
    expect(JSON.stringify(view)).toContain('set-account-enabled')
    expect(JSON.stringify(view)).toContain('data.accountList')
    expect(JSON.stringify(view)).toContain('"type":"callout"')
    expect(JSON.stringify(view)).toContain('model-filter')
    expect(JSON.stringify(view)).toContain('open-plugin-settings')
    expect(JSON.stringify(view)).not.toContain('set-session-account')

    const sessionView = panels.get('go-console').view({ sessionId: 's1' }, v2)
    expect(JSON.stringify(sessionView)).toContain('set-session-account')

    const accountsView = panels.get('go-accounts').view({}, v2)
    expect(accountsView.items).toHaveLength(1)
    expect(JSON.stringify(accountsView)).toContain('data.accountList')
    expect(JSON.stringify(accountsView)).toContain('"type":"list"')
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
    const { consolePanel, readAccount, readModels } = await fixture()
    const { emit, close } = await consoleData(consolePanel, { sessionId: 's1' })
    await vi.waitFor(() => expect(readAccount).toHaveBeenCalled())
    await vi.waitFor(() => expect(readModels).toHaveBeenCalledOnce())
    const data = emit.mock.lastCall?.[0]!
    expect(data.accountLabel).toBe('home')
    expect(data.scopeLabel).toBe('本会话账号')
    expect(data.quota.map((row: any) => row.percent)).toEqual([0, 84, 100])
    expect(data.quota[1]).toMatchObject({ tone: 'warn' })
    expect(data.quota[2]).toMatchObject({ tone: 'bad' })
    expect(data.accountRows.map((row: any) => row.label)).toEqual(['work', 'home'])
    expect(data.accountRows.find((row: any) => row.active)?.id).toBe(ID_B)
    expect(data.focusedAccountId).toBe(ID_B)
    expect(data.accountsSummary).toBe('2/2 个账号可用')
    expect(data.focusedEnabled).toBe(true)
    expect(data.accountRows.map((row: any) => row.enabled)).toEqual([true, true])
    expect(data.modelOptions.map((option: any) => option.value)).toContain('off:go-a')
    expect(JSON.stringify(data)).not.toMatch(/DSH_OPENCODE_GO_ACCOUNT|source-1|API Key/)
    expect(data.form.add).toEqual({ name: '', key: '' })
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
      expect(call[0].form.add).toEqual({ name: '', key: '' })
    }
    close()
  })

  it('switches accounts by stable id and updates the quota notice', async () => {
    const { consolePanel, selectSession, mutate } = await fixture()
    const { emit, close } = await consoleData(consolePanel, { sessionId: 's1' })

    await consolePanel.actions['preview-account']({ sessionId: 's1' }, { value: { value: ID_A }, locale: 'zh-CN' })
    const switched = await consolePanel.actions['switch-preview']({ sessionId: 's1' }, { locale: 'zh-CN' })
    expect(switched).toEqual({ toast: '已切换账号' })
    expect(emit.mock.lastCall?.[0]).toMatchObject({ quotaNotice: '已切换账号', quotaNoticeColor: 'green' })
    expect(selectSession).toHaveBeenCalledWith('s1', REF_A)

    await consolePanel.actions['models-toggle']({}, { value: { values: ['off:go-a'] }, locale: 'zh-CN' })
    expect(mutate).toHaveBeenCalledWith('opencode-go', [{ op: 'set', path: ['modelVisibility', 'go-a'], value: false }], 7)
    close()
  })

  it('saves the whole catalog when switching off auto-enable from a filtered page', async () => {
    const { consolePanel, readModels, mutate } = await fixture()
    const models = Array.from({ length: 10 }, (_, i) => ({ id: 'item-' + i }))
    readModels.mockResolvedValue({ stale: false, models })
    const { emit, close } = await consoleData(consolePanel)
    await vi.waitFor(() => expect(emit.mock.lastCall?.[0].modelOptions).toHaveLength(8))
    expect(emit.mock.lastCall?.[0].autoEnableNewModels).toBe(true)
    const { actions } = consolePanel
    actions['model-search']({}, { value: { value: 'item-1' } })
    const latest = [...models, { id: 'new' }]
    readModels.mockResolvedValue({ stale: false, models: latest })
    await actions['models-auto-enable']({}, { value: { value: false } })
    expect(mutate).toHaveBeenCalledWith('opencode-go', [
      { op: 'set', path: ['autoEnableNewModels'], value: false },
      { op: 'set', path: ['knownModelIds'], value: latest.map(({ id }) => id) },
    ], 7)
    mutate.mockRejectedValueOnce(new Error('conflict'))
    await expect(actions['models-auto-enable']({}, { value: { value: false } }))
      .resolves.toMatchObject({ patch: { autoEnableNewModels: true } })
    close()
  })

  it('rejects a stale refresh and defers new models on a successful retry', async () => {
    const { consolePanel, readModels, mutate } = await fixture({
      autoEnableNewModels: false, knownModelIds: catalog.models.map(model => model.id),
    })
    const { emit, close } = await consoleData(consolePanel)
    await vi.waitFor(() => expect(emit.mock.lastCall?.[0].modelOptions).toHaveLength(3))
    const enable = () => consolePanel.actions['models-auto-enable']({}, { value: { value: true } })
    readModels.mockResolvedValueOnce({ ...catalog, stale: true })
    await expect(enable()).resolves.toMatchObject({ patch: { autoEnableNewModels: false } })
    expect(mutate).not.toHaveBeenCalled()
    readModels.mockResolvedValueOnce({ ...catalog, models: [...catalog.models, { id: 'new' }] })
    await enable()
    expect(mutate).toHaveBeenCalledWith('opencode-go', [
      { op: 'set', path: ['autoEnableNewModels'], value: true },
      { op: 'set', path: ['knownModelIds'], value: [] },
      { op: 'set', path: ['deferredModelIds'], value: ['new'] },
    ], 7)
    close()
  })

  it('lets the disabled filter and toggle opt in an unlisted model', async () => {
    const { consolePanel, mutate } = await fixture({ autoEnableNewModels: false, modelVisibility: { 'claude-sonnet-4-5': true } })
    const { emit, close } = await consoleData(consolePanel)
    const { actions } = consolePanel
    await vi.waitFor(() => expect(emit.mock.lastCall?.[0].modelOptions).toHaveLength(3))
    actions['model-filter']({}, { value: { value: 'off' } })
    expect(emit.mock.lastCall?.[0].modelOptions.map((o: any) => o.value)).toEqual(['on:go-a', 'on:gpt-5-codex'])
    await actions['models-toggle']({}, { value: { value: 'on:go-a' } })
    expect(mutate).toHaveBeenCalledWith('opencode-go', [{ op: 'set', path: ['modelVisibility', 'go-a'], value: true }], 7)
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

    const result = await consolePanel.actions['switch-preview']({ sessionId: 's1' }, { locale: 'zh-CN' })
    expect(result).toEqual({ toast: '已切换账号' })
    expect(selectSession).toHaveBeenCalledWith('s1', REF_A)
    close()
  })

  it('adds an account to the pool and clears the form', async () => {
    const { consolePanel, execute } = await fixture()
    const { emit, close } = await consoleData(consolePanel)
    const pending = consolePanel.actions['add-account']({}, {
      locale: 'zh-CN',
      value: { values: {
        'data.form.add.name': 'new', 'data.form.add.key': 'secret-key',
      } },
    }) as { result: () => Promise<unknown> }
    const result = await pending.result()
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ kind: 'add', name: 'new', key: 'secret-key' }))
    expect(execute).toHaveBeenCalledOnce()
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ kind: 'add' }))
    expect(JSON.stringify(result)).toContain('"key":""')
    expect(emit.mock.lastCall?.[0].form.add).toEqual({ name: '', key: '' })
    close()
  })

  it('rejects illegal keys in add-account and replace-key without calling execute or throwing', async () => {
    const { consolePanel, execute } = await fixture()
    const { emit, close } = await consoleData(consolePanel)

    for (const badKey of ['Bearer sk-go-12345', 'bad\nkey', 'sk-中文', 'sk-\x00']) {
      const addPending = consolePanel.actions['add-account']({}, {
        locale: 'en-US',
        value: { values: { 'data.form.add.name': 'new', 'data.form.add.key': badKey } },
      }) as { result: () => Promise<unknown> }
      const addResult = await addPending.result()
      expect(execute).not.toHaveBeenCalled()
      expect(addResult).toMatchObject({
        patch: {
          accountsNotice: 'Could not add the account; check the name and key',
          form: { add: { key: '' } },
        },
      })

      const replacePending = consolePanel.actions['replace-key']({}, {
        locale: 'en-US',
        value: { values: { 'data.form.key': badKey } },
      }) as { result: () => Promise<unknown> }
      const replaceResult = await replacePending.result()
      expect(execute).not.toHaveBeenCalled()
      expect(replaceResult).toMatchObject({
        patch: {
          accountsNotice: 'Could not replace the key',
          form: { key: '' },
        },
      })
    }

    const paddedAdd = consolePanel.actions['add-account']({}, {
      locale: 'en-US',
      value: { values: { 'data.form.add.name': 'padded', 'data.form.add.key': '  sk-valid-padded  ' } },
    }) as { result: () => Promise<unknown> }
    await paddedAdd.result()
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ kind: 'add', name: 'padded', key: 'sk-valid-padded' }))

    execute.mockRejectedValueOnce(new Error('Invalid account credential'))
    const thrownReplace = consolePanel.actions['replace-key']({}, {
      locale: 'en-US',
      value: { values: { 'data.form.key': 'sk-valid-key' } },
    }) as { result: () => Promise<unknown> }
    expect(await thrownReplace.result()).toMatchObject({
      patch: {
        accountsNotice: 'Could not replace the key',
        form: { key: '' },
      },
    })
    expect(emit.mock.lastCall?.[0].accountsNotice).toBe('Could not replace the key')
    close()
  })

  it('counts a single verified account while another credential is pending', async () => {
    const { consolePanel, readPool } = await fixture()
    readPool.mockReturnValue({
      accounts: [{ ref: REF_A, state: 'configured' }, { ref: REF_B, state: 'unknown' }],
      eligibleRefs: [REF_A], configuredCount: 1, ready: true,
    })
    const { emit, close } = await consoleData(consolePanel)
    expect(emit.mock.lastCall?.[0].accountsSummary).toBe('1/2 个账号可用')
    expect(emit.mock.lastCall?.[0].accountRows[1].state).toBe('unknown')
    expect(emit.mock.lastCall?.[0].focusedAccount).toMatchObject({ stateLabel: 'Key 已配置', stateTone: 'good' })
    consolePanel.actions['focus-account']({}, { value: { id: ID_B } })
    expect(emit.mock.lastCall?.[0].focusedAccount).toMatchObject({ stateLabel: '状态未知', stateTone: 'muted' })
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

  it('defers account removal and uses the command queue', async () => {
    const { consolePanel, execute, mutate } = await fixture()
    const { close } = await consoleData(consolePanel)
    consolePanel.actions['focus-account']({}, { value: { id: ID_B }, locale: 'zh-CN' })
    const pending = consolePanel.actions['remove-account']({}, { value: { confirmed: true }, locale: 'zh-CN' }) as { result: () => Promise<unknown> }
    await pending.result()
    expect(execute).toHaveBeenCalledWith({ kind: 'remove', ref: REF_B })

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

  it.each([true, false])('refreshes once if old quota finishes during key replacement (credential event: %s)', async withEvent => {
    const { context, consolePanel, execute, readAccount } = await fixture()
    const old = Promise.withResolvers<GoUsage>()
    const replacement = Promise.withResolvers<string>()
    readAccount.mockReturnValueOnce(old.promise)
    execute.mockReturnValueOnce(replacement.promise)
    const { emit, close } = await consoleData(consolePanel)
    const pending = consolePanel.actions['replace-key']({}, {
      value: { values: { 'data.form.key': 'replacement-secret' } },
    }).result()
    old.resolve({ ...usage, weekly: { ...usage.weekly, percent: 11 } })
    await vi.waitFor(() => expect(emit.mock.lastCall?.[0].quota[1].percent).toBe(11))
    if (withEvent) context.emit('credentials/reference-updated', REF_A)
    replacement.resolve('applied')
    expect(await pending).toMatchObject({
      patch: {
        accountsNotice: 'Key updated',
        form: { key: '' },
      },
      toast: 'Key updated',
    })
    await vi.waitFor(() => expect(emit.mock.lastCall?.[0].quota[1].percent).toBe(84))
    expect(readAccount.mock.calls.filter(([ref]) => ref === REF_A)).toHaveLength(2)
    expect(JSON.stringify(emit.mock.calls)).not.toContain('replacement-secret')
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

  it('shares pending reads across surfaces and expires quota before the catalog', async () => {
    let now = 1
    const { consolePanel, strip, readAccount, readModels } = await fixture({}, () => now)
    const pending = Promise.withResolvers<GoUsage>()
    readAccount.mockReturnValueOnce(pending.promise)
    const feed = vi.fn()
    const closeStrip = strip({}, feed, v2)
    const closePanel = consolePanel.data({}, vi.fn(), v2)
    consolePanel.actions['refresh-quota']({}, {})
    consolePanel.actions['refresh-models']({}, {})
    const callsForA = () => readAccount.mock.calls.filter(([ref]) => ref === REF_A).length
    expect(callsForA()).toBe(1)
    expect(readModels).toHaveBeenCalledOnce()
    pending.resolve(usage)
    await vi.waitFor(() => expect(feed.mock.lastCall?.[0].text).toContain('84%'))
    closePanel()
    closeStrip()

    for (const [elapsed, quotas, catalogs] of [[29_999, 1, 1], [30_000, 2, 1], [300_000, 3, 2]]) {
      now = 1 + elapsed
      const { close } = await consoleData(consolePanel)
      expect(callsForA()).toBe(quotas)
      expect(readModels).toHaveBeenCalledTimes(catalogs)
      close()
    }
  })

  it('retains quota with a warning only when a refresh failure matches the last source', async () => {
    const { consolePanel, strip, readAccount } = await fixture()
    const { emit, close } = await consoleData(consolePanel)
    const feed = vi.fn()
    const closeStrip = strip({}, feed, v2)
    await vi.waitFor(() => expect(feed.mock.lastCall?.[0].text).toContain('84%'))
    const fail = (source: string) => {
      readAccount.mockRejectedValueOnce(new RemoteError('opencode-go/usage-unavailable', 'private', {
        retryable: true, retainPrevious: true, source,
      }))
      consolePanel.actions['refresh-quota']({}, {})
    }
    fail('source-1')
    await vi.waitFor(() => expect(feed.mock.lastCall?.[0].tone).toBe('warn'))
    expect(feed.mock.lastCall?.[0].text).toContain('84%')
    expect(emit.mock.lastCall?.[0].quotaNoticeStyle.color).toBe('amber')
    fail('source-2')
    await vi.waitFor(() => expect(feed.mock.lastCall?.[0].text).toContain('额度不可用'))
    expect(emit.mock.lastCall?.[0].quota[1].percent).toBe(0)
    closeStrip()
    close()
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
    await vi.waitFor(() => expect(readAccount).toHaveBeenCalledWith(REF_A))
    const beforeSwitch = readAccount.mock.calls.filter(([ref]) => ref === REF_B).length
    await consolePanel.actions['focus-account']({ sessionId: 's1' }, { value: { value: ID_B }, locale: 'zh-CN' })
    await consolePanel.actions['set-session-account']({ sessionId: 's1' }, { locale: 'zh-CN' })
    await vi.waitFor(() => expect(readAccount.mock.calls.filter(([ref]) => ref === REF_B).length).toBe(beforeSwitch + 1))
    expect(readAccount).toHaveBeenLastCalledWith(REF_B)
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
    expect(JSON.stringify(one.accountsPanel.view({}, v2))).toContain('data.accountList')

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
    const single = await fixture({ accountMode: 'single', singleAccountId: ID_B })
    for (const panel of [single.consolePanel, single.accountsPanel, consolePanel, accountsPanel, none.consolePanel, none.accountsPanel, pooled.consolePanel, pooled.accountsPanel]) {
      for (const scope of [{}, { sessionId: 's1' }]) {
        const view = panel.view(scope, v2Base)
        expect(view).toEqual(panel.view(scope, v2))
        visit(view)
      }
    }
    const { emit, close } = await consoleData(accountsPanel, { sessionId: 's1' })
    for (const item of emit.mock.lastCall?.[0]?.accountList ?? []) {
      if (typeof item?.action?.id === 'string') referenced.add(item.action.id)
    }
    close()
    expect(referenced).toEqual(new Set(Object.keys(consolePanel.actions)))
  })

  it('uses a global selection instead of changing pool membership in single mode', async () => {
    const { accountsPanel, execute, selectSession } = await fixture({
      accountMode: 'single', singleAccountId: ID_B, accounts: baseConfig().accounts.map(row => ({ ...row, enabled: false })),
    })
    const view = JSON.stringify(accountsPanel.view({}, v2))
    expect(view).toContain('select-single-account')
    expect(view).not.toContain('set-account-enabled')
    const { emit, close } = await consoleData(accountsPanel, {})
    expect(emit.mock.lastCall![0]).toMatchObject({ accountMode: 'single', accountLabel: 'home' })
    expect(emit.mock.lastCall![0].scopeHint).toContain('使用余额')
    await accountsPanel.actions['focus-account']({}, { value: { id: ID_A } })
    await accountsPanel.actions['select-single-account']({}, {})
    expect(execute).toHaveBeenCalledWith({ kind: 'select-single-account', ref: REF_A })
    expect(selectSession).not.toHaveBeenCalled()
    await accountsPanel.actions['set-account-mode']({}, { value: { value: 'smart' } })
    expect(execute).toHaveBeenCalledWith({ kind: 'set-account-mode', mode: 'smart' })
    close()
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
        form: { rename: 'work', key: '' },
        accountsNotice: expect.stringContaining('使用余额'),
      },
    })
    expect((result as any).patch.accountsNoticeStyle).not.toHaveProperty('color')
    close()
  })

  it('toggles only the focused account and rejects malformed events without writing', async () => {
    const { consolePanel, execute, mutate } = await fixture()
    const { close } = await consoleData(consolePanel)
    consolePanel.actions['focus-account']({}, { value: { id: ID_B } })
    const toggle = consolePanel.actions['set-account-enabled']
    await toggle({}, { value: { value: 'false' } })
    expect(execute).not.toHaveBeenCalled()
    await toggle({}, { value: { value: false } })
    expect(execute).toHaveBeenCalledExactlyOnceWith({ kind: 'set-account-enabled', ref: REF_B, value: false })
    expect(mutate).not.toHaveBeenCalled()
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

    const { close } = await consoleData(consolePanel, { sessionId: 's1' })
    execute.mockResolvedValueOnce('rejected')
    const failedPool = await consolePanel.actions['set-account-enabled']({ sessionId: 's1' }, { value: { value: false }, locale: 'zh-CN' })
    expect(failedPool).toMatchObject({ patch: { focusedEnabled: true }, toast: '账号池更新失败' })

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
      value: { values: { 'data.form.add.name': 'second', 'data.form.add.key': 'secret-key-2' } },
    }) as { result: () => Promise<unknown> }
    expect(JSON.stringify(await addSecond.result())).toContain('可在账号列表中选择')
    singleData.close()
  })

  it('keeps switchDisabled toast within 40 chars and avoids stale dropdown copy', async () => {
    const { COPY } = await import('../../src/host/dsh-go/shared.ts')
    expect(COPY.en.switchDisabled.length).toBeLessThanOrEqual(40)
    expect(COPY.zh.switchDisabled.length).toBeLessThanOrEqual(40)
    expect(COPY.zh.addedRefreshMulti).not.toContain('下拉')
    expect(COPY.zh.addedSelect).not.toContain('下拉')
    expect(COPY.en.addedRefreshMulti).not.toMatch(/dropdown/i)
    expect(COPY.en.addedSelect).not.toMatch(/dropdown/i)
  })

  it('clears state.rename once config catches up so subsequent external renames appear in form.rename', async () => {
    const { PROFILE_ENTRY_ID } = await import('../../src/shared/contracts.ts')
    const { consolePanel, current, execute, context } = await fixture()
    const { emit: dataEmit, close } = await consoleData(consolePanel, { sessionId: 's1' })
    execute.mockImplementationOnce(async (cmd: { kind: string; name?: string }) => {
      if (cmd.kind === 'rename' && cmd.name) {
        current.accounts![0].name = cmd.name
      }
      return 'applied'
    })
    consolePanel.actions['focus-account']({ sessionId: 's1' }, { value: { id: ID_A }, locale: 'zh-CN' })
    await consolePanel.actions['rename-account']({ sessionId: 's1' }, {
      value: { values: { 'data.form.rename': 'renamed-local' } },
      locale: 'zh-CN',
    })
    expect(dataEmit.mock.lastCall?.[0].form.rename).toBe('renamed-local')
    current.accounts![0].name = 'renamed-external'
    context.emit('settings/document-updated', PROFILE_ENTRY_ID)
    await vi.waitFor(() => expect(dataEmit.mock.lastCall?.[0].form.rename).toBe('renamed-external'))
    close()
  })

  it('distinguishes quota, credential, and rate-limit cooldown labels in both zh and en', async () => {
    const { consolePanel, readPool } = await fixture({
      accounts: [
        { id: ID_A, name: 'work', apiKeyEnv: REF_A },
        { id: ID_B, name: 'home', apiKeyEnv: REF_B },
        { id: 'c'.repeat(32), name: 'travel', apiKeyEnv: 'DSH_OPENCODE_GO_ACCOUNT_' + 'C'.repeat(32) },
      ],
    })
    const refC = 'DSH_OPENCODE_GO_ACCOUNT_' + 'C'.repeat(32)
    readPool.mockReturnValue({
      accounts: [
        { ref: REF_A, state: 'configured' },
        { ref: REF_B, state: 'configured' },
        { ref: refC, state: 'configured' },
      ],
      eligibleRefs: [REF_A, REF_B, refC],
      configuredCount: 3,
      ready: true,
      coolingRefs: [REF_A, REF_B, refC],
      loads: [
        { inFlight: 0, sessions: 1, cooldown: { until: Date.parse('2026-12-01T00:05:00Z'), reason: 'quota' } },
        { inFlight: 0, sessions: 0, cooldown: { until: Date.parse('2026-12-01T00:05:00Z'), reason: 'credential' } },
        { inFlight: 0, sessions: 0, cooldown: { until: Date.parse('2026-12-01T00:00:30Z'), reason: 'rate-limit' } },
      ],
    })
    const zhEmit = vi.fn<(data: any) => void>()
    const zhClose = consolePanel.data({}, zhEmit, { locale: 'zh-CN' })
    await vi.waitFor(() => expect(zhEmit.mock.lastCall?.[0]?.focusedAccount).toBeTruthy())
    expect(zhEmit.mock.lastCall?.[0].focusedAccount).toMatchObject({ poolLabel: '额度耗尽', poolTone: 'warn' })
    consolePanel.actions['focus-account']({}, { value: { id: ID_B }, locale: 'zh-CN' })
    expect(zhEmit.mock.lastCall?.[0].focusedAccount).toMatchObject({ poolLabel: '凭据异常', poolTone: 'bad' })
    consolePanel.actions['focus-account']({}, { value: { id: 'c'.repeat(32) }, locale: 'zh-CN' })
    expect(zhEmit.mock.lastCall?.[0].focusedAccount).toMatchObject({ poolLabel: '已限流', poolTone: 'warn' })
    zhClose()

    const enEmit = vi.fn<(data: any) => void>()
    const enClose = consolePanel.data({ sessionId: 'en-s' }, enEmit, { locale: 'en-US' })
    await vi.waitFor(() => expect(enEmit.mock.lastCall?.[0]?.focusedAccount).toBeTruthy())
    consolePanel.actions['focus-account']({ sessionId: 'en-s' }, { value: { id: ID_A }, locale: 'en-US' })
    expect(enEmit.mock.lastCall?.[0].focusedAccount).toMatchObject({ poolLabel: 'Quota exhausted', poolTone: 'warn' })
    consolePanel.actions['focus-account']({ sessionId: 'en-s' }, { value: { id: ID_B }, locale: 'en-US' })
    expect(enEmit.mock.lastCall?.[0].focusedAccount).toMatchObject({ poolLabel: 'Credential rejected', poolTone: 'bad' })
    consolePanel.actions['focus-account']({ sessionId: 'en-s' }, { value: { id: 'c'.repeat(32) }, locale: 'en-US' })
    expect(enEmit.mock.lastCall?.[0].focusedAccount).toMatchObject({ poolLabel: 'Rate limited', poolTone: 'warn' })
    enClose()
  })

  it('excludes disabled accounts from quota preview controls and explains disabled session switches', async () => {
    const { consolePanel, selectSession } = await fixture({
      accounts: [
        { id: ID_A, name: 'work', apiKeyEnv: REF_A, enabled: true },
        { id: ID_B, name: 'home', apiKeyEnv: REF_B, enabled: false },
      ],
    })
    const view = JSON.stringify(consolePanel.view({ sessionId: 's1' }, v2))
    expect(view).not.toContain('data.previewAccountId')
    expect(view).not.toContain('switch-preview')

    const { emit, close } = await consoleData(consolePanel, { sessionId: 's1' })
    expect(emit.mock.lastCall?.[0].previewOptions).toEqual([{ label: 'work', value: ID_A }])
    expect(emit.mock.lastCall?.[0].accountOptions).toEqual([
      { label: 'work', value: ID_A },
      { label: 'home (已停用)', value: ID_B },
    ])
    consolePanel.actions['focus-account']({ sessionId: 's1' }, { value: { id: ID_B }, locale: 'zh-CN' })
    const result = await consolePanel.actions['set-session-account']({ sessionId: 's1' }, { locale: 'zh-CN' })
    expect(result).toEqual({ toast: '该账号已停用，请先启用后再用于本会话' })
    expect(selectSession).not.toHaveBeenCalled()
    close()
  })

  it('filters models by enabled/disabled status and shows context window in descriptions', async () => {
    const { consolePanel, readModels } = await fixture()
    readModels.mockResolvedValue({
      stale: false,
      models: [
        { id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5', contextWindow: 200_000 },
        { id: 'go-a', name: 'Go A', contextWindow: 131_072 },
        { id: 'gpt-5-codex', deprecated: true, contextWindow: 1_000_000 },
      ],
    })
    const { emit, close } = await consoleData(consolePanel)
    await vi.waitFor(() => expect(emit.mock.lastCall?.[0].modelOptions).toHaveLength(3))
    expect(emit.mock.lastCall?.[0].modelOptions[0].description).toContain('200K')
    expect(emit.mock.lastCall?.[0].modelOptions[2].description).toContain('1M')

    consolePanel.actions['model-filter']({}, { value: { value: 'on' } })
    expect(emit.mock.lastCall?.[0].modelFilter).toBe('on')
    expect(emit.mock.lastCall?.[0].modelOptions.map((o: any) => o.value)).toEqual(['off:claude-sonnet-4-5', 'off:go-a'])

    consolePanel.actions['model-filter']({}, { value: { value: 'off' } })
    expect(emit.mock.lastCall?.[0].modelFilter).toBe('off')
    expect(emit.mock.lastCall?.[0].modelOptions.map((o: any) => o.value)).toEqual(['on:gpt-5-codex'])

    consolePanel.actions['model-filter']({}, { value: { value: 'all' } })
    expect(emit.mock.lastCall?.[0].modelOptions).toHaveLength(3)
    close()
  })

  it('computes unified pool average immediately on open using eligibleRefs, usedPercent, and freshness', async () => {
    let now = Date.parse('2026-12-01T00:00:00Z')
    const { consolePanel, readAccount, readPool } = await fixture({}, () => now)
    readAccount.mockImplementation(async ref => (ref === REF_A
      ? {
          rolling: { status: 'rate-limited', percent: 20, resetsAt: '2026-12-01T04:30:00Z' },
          weekly: { status: 'ok', percent: 40, resetsAt: '2026-12-07T00:00:00Z' },
          monthly: { status: 'ok', percent: 60, resetsAt: '2026-12-15T00:00:00Z' },
          source: 'src-a',
        }
      : {
          rolling: { status: 'ok', percent: 60, resetsAt: '2026-12-01T04:30:00Z' },
          weekly: { status: 'ok', percent: 80, resetsAt: '2026-12-07T00:00:00Z' },
          monthly: { status: 'ok', percent: 40, resetsAt: '2026-12-15T00:00:00Z' },
          source: 'src-b',
        }))
    const { emit, close } = await consoleData(consolePanel, { sessionId: 's1' })
    await vi.waitFor(() => expect(emit.mock.lastCall?.[0].quotaResets).toHaveLength(4))
    // REF_A rolling is rate-limited (counted as 100% by usedPercent): avg(100, 60) = 80%
    expect(emit.mock.lastCall?.[0].quotaResets[3]).toEqual({
      label: '池平均已用（2 账号）',
      value: '80% · 60% · 50%',
      tone: 'info',
    })

    // Duplicate-key collapse (only 1 eligible ref) hides pool average
    readPool.mockReturnValue({
      accounts: [
        { ref: REF_A, state: 'configured' },
        { ref: REF_B, state: 'configured', duplicateOf: REF_A },
      ],
      eligibleRefs: [REF_A], configuredCount: 2, ready: true,
    })
    consolePanel.actions['focus-account']({ sessionId: 's1' }, { value: { id: ID_A }, locale: 'zh-CN' })
    expect(emit.mock.lastCall?.[0].quotaResets).toHaveLength(3)

    // Restore 2 eligible refs, then advance clock past staleness window (> 120s) without refresh
    readPool.mockReturnValue({
      accounts: [
        { ref: REF_A, state: 'configured' },
        { ref: REF_B, state: 'configured' },
      ],
      eligibleRefs: [REF_A, REF_B], configuredCount: 2, ready: true,
    })
    now += 125_000
    consolePanel.actions['focus-account']({ sessionId: 's1' }, { value: { id: ID_B }, locale: 'zh-CN' })
    expect(emit.mock.lastCall?.[0].quotaResets).toHaveLength(3)
    close()
  })

  it('never labels unavailable, unknown, or duplicate accounts as Ready in accountList', async () => {
    const idC = 'c'.repeat(32)
    const idD = 'd'.repeat(32)
    const refC = 'DSH_OPENCODE_GO_ACCOUNT_' + 'C'.repeat(32)
    const refD = 'DSH_OPENCODE_GO_ACCOUNT_' + 'D'.repeat(32)
    const { accountsPanel, readPool } = await fixture({
      accounts: [
        { id: ID_A, name: 'ok', apiKeyEnv: REF_A },
        { id: ID_B, name: 'missing', apiKeyEnv: REF_B },
        { id: idC, name: 'pending', apiKeyEnv: refC },
        { id: idD, name: 'dup', apiKeyEnv: refD },
      ],
    })
    readPool.mockReturnValue({
      accounts: [
        { ref: REF_A, state: 'configured' },
        { ref: REF_B, state: 'unavailable' },
        { ref: refC, state: 'unknown' },
        { ref: refD, state: 'configured', duplicateOf: REF_A },
      ],
      eligibleRefs: [REF_A], configuredCount: 2, ready: true,
    })
    const { emit, close } = await consoleData(accountsPanel)
    const byTitle = Object.fromEntries(emit.mock.lastCall?.[0].accountList.map((row: any) => [row.title, row]))
    expect(byTitle.missing.trailing).toBe('未配置 Key')
    expect(byTitle.missing.tone).toBe('bad')
    expect(byTitle.pending.trailing).toBe('状态未知')
    expect(byTitle.pending.tone).toBe('muted')
    expect(byTitle.dup.trailing).toBe('同一 Key')
    expect(byTitle.dup.tone).toBe('warn')
    expect(byTitle.missing.trailing).not.toBe('可用')
    expect(byTitle.pending.trailing).not.toBe('可用')
    expect(byTitle.dup.trailing).not.toBe('可用')
    close()
  })

  it('redacts proxy credentials in go-console, isolates them from go-accounts, and preserves them on host-unchanged saves', async () => {
    const secretProxy = 'http://alice:super-secret-pass@127.0.0.1:7890/'
    const { consolePanel, accountsPanel, mutate } = await fixture({ proxyURL: secretProxy })
    const consoleSub = await consoleData(consolePanel)
    const accountsSub = await consoleData(accountsPanel)

    const consoleSnap = consoleSub.emit.mock.lastCall?.[0]
    const accountsSnap = accountsSub.emit.mock.lastCall?.[0]
    expect(JSON.stringify(consoleSnap)).not.toMatch(/alice|super-secret-pass/)
    expect(JSON.stringify(accountsSnap)).not.toMatch(/alice|super-secret-pass|127\.0\.0\.1:7890/)
    expect(accountsSnap.settings).toBeUndefined()
    expect(accountsSnap.form.settings).toBeUndefined()
    expect(consoleSnap.form.settings.proxyURL).toBe('http://127.0.0.1:7890/')
    expect(consoleSnap.proxyCredentialHint).toContain('认证凭据')

    // Saving a new baseURL while keeping the redacted proxy host preserves the stored credentials
    const preserved = await consolePanel.actions['settings-network']({}, {
      locale: 'zh-CN',
      value: { values: { 'data.form.settings.baseURL': 'https://next.example/v1', 'data.form.settings.proxyURL': 'http://127.0.0.1:7890/' } },
    })
    expect(mutate).toHaveBeenLastCalledWith('opencode-go', [
      { op: 'set', path: ['baseURL'], value: 'https://next.example/v1' },
      { op: 'set', path: ['proxyURL'], value: secretProxy },
    ], 7)
    expect(JSON.stringify(preserved)).not.toMatch(/alice|super-secret-pass/)

    // Clearing the proxy field removes the proxy completely
    await consolePanel.actions['settings-network']({}, {
      locale: 'zh-CN',
      value: { values: { 'data.form.settings.baseURL': 'https://next.example/v1', 'data.form.settings.proxyURL': '' } },
    })
    expect(mutate).toHaveBeenLastCalledWith('opencode-go', [
      { op: 'set', path: ['baseURL'], value: 'https://next.example/v1' },
      { op: 'set', path: ['proxyURL'], value: '' },
    ], 7)

    consoleSub.close()
    accountsSub.close()
  })

  it('edits core plugin settings inside the Settings tab and opens native plugin management', async () => {
    const { consolePanel, mutate } = await fixture()
    const { emit, close } = await consoleData(consolePanel)
    expect(emit.mock.lastCall?.[0].settings).toEqual({
      enabled: true,
      transport: 'websocket',
      showComposerQuota: true,
      gatewayPreset: 'go',
    })

    const t1 = await consolePanel.actions['settings-enabled']({}, { value: { value: false }, locale: 'zh-CN' })
    expect(t1).toMatchObject({ toast: '设置已保存' })
    expect(mutate).toHaveBeenLastCalledWith('opencode-go', [{ op: 'set', path: ['enabled'], value: false }], 7)

    const t2 = await consolePanel.actions['settings-transport']({}, { value: { value: 'http' }, locale: 'zh-CN' })
    expect(t2).toMatchObject({ toast: '设置已保存' })
    expect(mutate).toHaveBeenLastCalledWith('opencode-go', [{ op: 'set', path: ['transport'], value: 'http' }], 7)

    const t3 = await consolePanel.actions['settings-strip']({}, { value: { value: false }, locale: 'zh-CN' })
    expect(t3).toMatchObject({ toast: '设置已保存' })
    expect(mutate).toHaveBeenLastCalledWith('opencode-go', [{ op: 'set', path: ['showComposerQuota'], value: false }], 7)

    mutate.mockClear()
    const badNet = await consolePanel.actions['settings-network']({}, {
      locale: 'zh-CN',
      value: { values: { 'data.form.settings.baseURL': 'ftp://invalid', 'data.form.settings.proxyURL': '' } },
    })
    expect(badNet).toMatchObject({ toast: '网关或代理地址格式无效' })
    expect(mutate).not.toHaveBeenCalled()

    const goodNet = await consolePanel.actions['settings-network']({}, {
      locale: 'zh-CN',
      value: { values: { 'data.form.settings.baseURL': 'https://proxy.example/v1/', 'data.form.settings.proxyURL': 'http://127.0.0.1:7890' } },
    })
    expect(goodNet).toMatchObject({ toast: '设置已保存' })
    expect(mutate).toHaveBeenCalledWith('opencode-go', [
      { op: 'set', path: ['baseURL'], value: 'https://proxy.example/v1' },
      { op: 'set', path: ['proxyURL'], value: 'http://127.0.0.1:7890/' },
    ], 7)

    expect(consolePanel.actions['open-plugin-settings']({}, { locale: 'zh-CN' })).toEqual({ open: 'plugins' })
    close()
  })

  it('clears form.key in replace-key on success, validation failure, missing account, and backend rejection', async () => {
    const { consolePanel, execute } = await fixture()
    const { emit, close } = await consoleData(consolePanel)

    const successPending = consolePanel.actions['replace-key']({}, {
      locale: 'en-US',
      value: { values: { 'data.form.key': 'sk-replace-success' } },
    }) as { result: () => Promise<any> }
    const successResult = await successPending.result()
    expect(execute).toHaveBeenCalledExactlyOnceWith({ kind: 'replace-key', ref: REF_A, key: 'sk-replace-success' })
    expect(successResult).toMatchObject({
      patch: {
        accountsNotice: 'Key updated',
        form: { key: '' },
      },
      toast: 'Key updated',
    })
    expect(successResult.patch.form.key).toBe('')
    expect(emit.mock.lastCall?.[0].form.key).toBe('')

    execute.mockClear()
    for (const invalidValues of [{ 'data.form.key': '' }, {}, { 'data.form.key': 'x'.repeat(401) }]) {
      const invalidPending = consolePanel.actions['replace-key']({}, {
        locale: 'en-US',
        value: { values: invalidValues },
      }) as { result: () => Promise<any> }
      const invalidResult = await invalidPending.result()
      expect(execute).not.toHaveBeenCalled()
      expect(invalidResult).toMatchObject({
        patch: {
          accountsNotice: 'Could not replace the key',
          form: { key: '' },
        },
      })
      expect(invalidResult.patch.form.key).toBe('')
    }

    for (const status of ['rejected', 'unknown'] as const) {
      execute.mockResolvedValueOnce(status)
      const rejectedPending = consolePanel.actions['replace-key']({}, {
        locale: 'en-US',
        value: { values: { 'data.form.key': 'sk-rejected-key' } },
      }) as { result: () => Promise<any> }
      const rejectedResult = await rejectedPending.result()
      expect(rejectedResult).toMatchObject({
        patch: {
          accountsNotice: 'Could not replace the key',
          form: { key: '' },
        },
      })
      expect(rejectedResult.patch.form.key).toBe('')
    }
    close()

    const empty = await fixture({ accounts: [] })
    const emptySub = await consoleData(empty.consolePanel)
    const missingAccountPending = empty.consolePanel.actions['replace-key']({}, {
      locale: 'en-US',
      value: { values: { 'data.form.key': 'sk-no-account' } },
    }) as { result: () => Promise<any> }
    const missingAccountResult = await missingAccountPending.result()
    expect(empty.execute).not.toHaveBeenCalled()
    expect(missingAccountResult).toMatchObject({
      patch: {
        accountsNotice: 'Could not replace the key',
        form: { key: '' },
      },
    })
    expect(missingAccountResult.patch.form.key).toBe('')
    emptySub.close()
  })

  it('rolls back settings-network form fields and proxyCredentialHint when save fails', async () => {
    const secretProxy = 'http://alice:super-secret@127.0.0.1:7890/'
    const { consolePanel, mutate } = await fixture({ proxyURL: secretProxy })
    const { close } = await consoleData(consolePanel)

    mutate.mockRejectedValueOnce(new Error('SETTINGS_CONFLICT'))
    const failedClear = await consolePanel.actions['settings-network']({}, {
      locale: 'zh-CN',
      value: { values: { 'data.form.settings.baseURL': 'https://unsaved.example/v1', 'data.form.settings.proxyURL': '' } },
    })
    expect(failedClear).toMatchObject({
      toast: '设置保存失败，请稍后重试',
      patch: {
        proxyCredentialHint: expect.stringContaining('认证凭据'),
        form: { settings: { baseURL: DEFAULT_CONFIG.baseURL, proxyURL: 'http://127.0.0.1:7890/' } },
      },
    })
    expect(JSON.stringify(failedClear)).not.toMatch(/alice|super-secret|unsaved\.example/)
    close()

    const direct = await fixture({ proxyURL: '' })
    const directSub = await consoleData(direct.consolePanel)
    direct.mutate.mockRejectedValueOnce(new Error('SETTINGS_CONFLICT'))
    const failedSet = await direct.consolePanel.actions['settings-network']({}, {
      locale: 'en-US',
      value: { values: { 'data.form.settings.baseURL': 'https://unsaved.example/v1', 'data.form.settings.proxyURL': 'http://bob:pw@127.0.0.1:8080' } },
    })
    expect(failedSet).toMatchObject({
      toast: 'Could not save settings; try again',
      patch: {
        proxyCredentialHint: '',
        form: { settings: { baseURL: DEFAULT_CONFIG.baseURL, proxyURL: '' } },
      },
    })
    expect(JSON.stringify(failedSet)).not.toMatch(/bob|pw|127\.0\.0\.1:8080|unsaved\.example/)
    directSub.close()
  })

  it('reads the fresh settings revision after awaiting readModels in models-auto-enable', async () => {
    const { consolePanel, current, readModels, mutate, setRevision } = await fixture()
    const { emit, close } = await consoleData(consolePanel)
    await vi.waitFor(() => expect(emit.mock.lastCall?.[0].modelOptions).toHaveLength(3))

    const gate = Promise.withResolvers<GoModelCatalog>()
    readModels.mockReturnValueOnce(gate.promise)
    const pending = consolePanel.actions['models-auto-enable']({}, { value: { value: false }, locale: 'zh-CN' })
    setRevision(8)
    current.modelVisibility = { 'gpt-5-codex': false, 'go-a': false }
    gate.resolve(catalog)

    const result = await pending
    expect(result).toEqual({ toast: '设置已保存' })
    expect(mutate).toHaveBeenCalledWith('opencode-go', [
      { op: 'set', path: ['autoEnableNewModels'], value: false },
      { op: 'set', path: ['knownModelIds'], value: ['claude-sonnet-4-5'] },
    ], 8)
    close()
  })

  it('skips quota reads, keeps safe focusedAccount bindings, and offers view refresh when removing the last account', async () => {
    const { consolePanel, accountsPanel, current, execute, readAccount } = await fixture({
      accounts: [baseConfig().accounts![0]],
      apiKeyEnv: REF_A,
    })
    const { emit, close } = await consoleData(consolePanel)
    await vi.waitFor(() => expect(readAccount).toHaveBeenCalledOnce())
    readAccount.mockClear()

    // Non-empty accounts tab exposes refresh-view so a 1->0 removal can refresh into empty state.
    expect(JSON.stringify(accountsPanel.view({}, v2))).toContain('refresh-view')

    execute.mockImplementationOnce(async () => {
      current.accounts = []
      return 'applied'
    })
    const pending = consolePanel.actions['remove-account']({}, { value: { confirmed: true }, locale: 'zh-CN' }) as {
      result: () => Promise<unknown>
    }
    const effects = await pending.result()
    expect(readAccount).not.toHaveBeenCalled()
    expect(JSON.stringify(effects)).not.toContain('"type":"refresh"')
    expect(JSON.stringify(effects)).toContain('刷新界面')

    const latest = emit.mock.lastCall?.[0]
    expect(latest.focusedAccount).toEqual({
      state: 'unknown',
      stateLabel: expect.stringMatching(/\S/),
      stateTone: 'muted',
      poolLabel: expect.stringMatching(/\S/),
      poolTone: 'muted',
      note: expect.stringMatching(/\S/),
      removeHint: expect.stringMatching(/\S/),
    })
    close()
  })

  it('toggles per-account allowBalance, switches gateway presets including Custom guidance, and renders balance-only and no-go-subscription notices', async () => {
    const { consolePanel, strip, current, execute, mutate, readAccount } = await fixture()
    const { emit, close } = await consoleData(consolePanel)

    expect(emit.mock.lastCall?.[0].focusedAllowBalance).toBe(false)
    const allowResult = await consolePanel.actions['set-account-allow-balance']({}, { value: { value: true }, locale: 'zh-CN' })
    expect(allowResult).toMatchObject({ patch: expect.any(Object) })
    expect(execute).toHaveBeenCalledWith({ kind: 'set-account-allow-balance', ref: REF_A, value: true })

    execute.mockResolvedValueOnce('rejected')
    const rejected = await consolePanel.actions['set-account-allow-balance']({}, { value: { value: true }, locale: 'zh-CN' })
    expect(rejected).toMatchObject({ patch: { focusedAllowBalance: false } })

    const switchConsole = await consolePanel.actions['settings-gateway-preset']({}, { value: { value: 'console' }, locale: 'zh-CN' })
    expect(switchConsole).toMatchObject({ toast: '设置已保存' })
    expect(mutate).toHaveBeenLastCalledWith('opencode-go', [{ op: 'set', path: ['baseURL'], value: CONSOLE_BASE_URL }], 7)

    const switchCustom = await consolePanel.actions['settings-gateway-preset']({}, { value: { value: 'custom' }, locale: 'zh-CN' })
    expect(switchCustom).toMatchObject({
      patch: {
        settings: { gatewayPreset: 'custom' },
        settingsNotice: expect.stringContaining('网关地址'),
      },
    })

    const switchGo = await consolePanel.actions['settings-gateway-preset']({}, { value: { value: 'go' }, locale: 'zh-CN' })
    expect(switchGo).toMatchObject({ toast: '设置已保存' })
    expect(mutate).toHaveBeenLastCalledWith('opencode-go', [{ op: 'set', path: ['baseURL'], value: DEFAULT_BASE_URL }], 7)

    // No active Go subscription renders guidance in the quota notice.
    readAccount.mockRejectedValueOnce(new RemoteError('opencode-go/usage-unavailable', 'HTTP 403', {
      retryable: false, retainPrevious: false, reason: 'no-go-subscription', source: 'source-2',
    }))
    consolePanel.actions['refresh-quota']({}, { locale: 'zh-CN' })
    await vi.waitFor(() => expect(emit.mock.lastCall?.[0].quotaNotice).toContain('Console 余额模式'))

    // Console pay-as-you-go gateway renders calm balance strip and quota notice.
    current.baseURL = CONSOLE_BASE_URL
    readAccount.mockRejectedValue(new RemoteError('opencode-go/usage-unavailable', 'Balance only', {
      retryable: false, retainPrevious: false, reason: 'balance-only', source: 'source-3',
    }))
    const stripEmit = vi.fn()
    const closeStrip = strip({}, stripEmit, { locale: 'zh-CN' })
    expect(stripEmit.mock.lastCall?.[0]).toEqual({ text: 'work 余额模式' })
    closeStrip()
    close()
  })
})
