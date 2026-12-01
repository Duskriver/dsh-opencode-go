import { Context } from '@deepseek-ai/cordis'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import manifest from '../package.json'
import { DEFAULT_CONFIG } from '../src/config.ts'
import { installDshGoConsole } from '../src/dsh-go-quota.ts'
import type { GoModelCatalog, GoUsage, OpencodeGoConfig } from '../src/contracts.ts'

interface Row { title: string; subtitle?: string; trailing?: string }
interface Data {
  accountLabel: string
  planLabel: string
  updated: string
  notice: string
  quota: { label: string; percent: number; caption: string; tone?: string }[]
  quotaRows: Row[]
  accounts: Row[]
  currentPlan: string
  autoSwitch: boolean
  models: Row[]
  modelQuery: string
  modelsNote: string
}
interface Panel {
  view(scope: unknown, caps: { locale?: string; components?: string[] }): { v?: number; type: string; children: unknown[] }
  data(scope: unknown, emit: (data: Data) => void, caps: { locale?: string }): () => void
  actions: Record<string, (scope: unknown, event: { value?: unknown; locale?: string }) => unknown>
}
interface StripData { text: string | null; tone?: string }
interface StripFeed {
  (scope: unknown, emit: (data: StripData) => void, caps: { locale?: string }): () => void
}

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
    { id: 'gpt-5-codex', deprecated: true },
  ],
}

const config = (): OpencodeGoConfig => ({
  ...DEFAULT_CONFIG,
  accounts: [
    { id: 'a'.repeat(32), name: 'work', apiKeyEnv: 'DSH_OPENCODE_GO_ACCOUNT_' + 'A'.repeat(32), plan: 'go-plus' },
    { id: 'b'.repeat(32), name: 'home', apiKeyEnv: 'DSH_OPENCODE_GO_ACCOUNT_' + 'B'.repeat(32), plan: 'go' },
  ],
  apiKeyEnv: 'DSH_OPENCODE_GO_ACCOUNT_' + 'A'.repeat(32),
  modelVisibility: { 'gpt-5-codex': false },
})

const contexts: Context[] = []
afterEach(async () => {
  for (const context of contexts.splice(0)) await context.fiber.dispose()
})

async function fixture(overrides: Partial<OpencodeGoConfig> = {}, clock: () => number = () => Date.parse('2026-12-01T00:00:00Z')) {
  const context = new Context()
  contexts.push(context)
  const panel = vi.fn<(id: string, definition: Panel) => void>()
  const strip = vi.fn<(id: string, feed: StripFeed) => void>()
  const readAccount = vi.fn<(ref: string) => Promise<GoUsage>>().mockResolvedValue(usage)
  const readModels = vi.fn<() => Promise<GoModelCatalog>>().mockResolvedValue(catalog)
  const execute = vi.fn<(command: Record<string, unknown>) => Promise<string>>().mockResolvedValue('applied')
  const selectSession = vi.fn<(sessionId: string, ref: string) => unknown>().mockImplementation((_sessionId, ref) => ({ ref }))
  const updateProfile = vi.fn<(patch: Record<string, unknown>) => Promise<string>>().mockResolvedValue('applied')
  const sessionAccount = vi.fn<(sessionId: string) => { ref: string }>().mockReturnValue({ ref: 'DSH_OPENCODE_GO_ACCOUNT_' + 'B'.repeat(32) })
  const current = { ...config(), ...overrides }
  context.provide('dshGo', { panel, strip })
  context.provide('opencodeGoUsage', { readAccount })
  context.provide('opencodeGoModels', { read: readModels })
  installDshGoConsole(context, {
    current: () => current,
    accountManager: { execute, selectSession, updateProfile, sessionAccount } as never,
    now: clock,
  })
  await vi.waitFor(() => expect(panel).toHaveBeenCalledOnce())
  await vi.waitFor(() => expect(strip).toHaveBeenCalledOnce())
  return { panel: panel.mock.calls[0][1], strip: strip.mock.calls[0][1], readAccount, readModels, execute, selectSession, updateProfile, sessionAccount }
}

describe('DSH Go native console', () => {
  it('registers a v2 console with account and model entry points', async () => {
    const { panel } = await fixture()
    expect(manifest.dshGo.contributes.panels.map(item => item.id)).toEqual(['go-console'])
    expect(manifest.dshGo.contributes['composer.actions'].map(item => item.effect))
      .toEqual([{ type: 'open', page: 'panel:go-console' }])
    expect(manifest.dshGo.contributes['composer.strip'])
      .toEqual([{ id: 'go-quota', panel: 'go-console' }])
    const view = panel.view({}, { locale: 'zh-CN', components: ['form', 'textField', 'select', 'tabs', 'options', 'collapsible', 'progress'] })
    expect(view.v).toBe(2)
    expect(view.type).toBe('tabs')
    expect(JSON.stringify(view)).toContain('data.form.key')
    expect(JSON.stringify(view)).toContain('"submit":"add-account"')
    expect(JSON.stringify(view)).toContain('models-toggle')

    const v1 = panel.view({}, { locale: 'en-US', components: [] })
    expect(v1.v).toBeUndefined()
    expect(v1.type).toBe('stack')
  })

  it('publishes quota, accounts, plans and model switches without credentials', async () => {
    const { panel, readAccount, readModels } = await fixture()
    const emit = vi.fn<(data: Data) => void>()
    const close = panel.data({}, emit, { locale: 'zh-CN' })
    await vi.waitFor(() => expect(readAccount).toHaveBeenCalledOnce())
    await vi.waitFor(() => expect(readModels).toHaveBeenCalledOnce())
    await vi.waitFor(() => expect(emit).toHaveBeenCalledTimes(3))
    const data = emit.mock.lastCall?.[0]!
    expect(data.accountLabel).toBe('work')
    expect(data.planLabel).toBe('Go Plus ($40)')
    expect(data.quota.map(row => row.percent)).toEqual([0, 84, 100])
    expect(data.quota[1]).toMatchObject({ tone: 'warn' })
    expect(data.quota[2]).toMatchObject({ tone: 'bad' })
    expect(data.quota[0].caption).toContain('已用')
    expect(data.accounts).toHaveLength(2)
    expect(data.accounts[0]).toMatchObject({ title: 'work', trailing: '当前' })
    expect(data.models[0]).toMatchObject({ title: 'Claude Sonnet 4.5', trailing: '开' })
    expect(data.models[1]).toMatchObject({ title: 'gpt-5-codex', trailing: '关' })
    expect(JSON.stringify(data)).not.toMatch(/DSH_OPENCODE_GO_ACCOUNT|source-1|API Key/)
    close()
  })

  it('switches accounts, updates plan/model visibility, and adds an account', async () => {
    const { panel, execute, selectSession, updateProfile } = await fixture()
    const emit = vi.fn<(data: Data) => void>()
    panel.data({ sessionId: 's1' }, emit, { locale: 'zh-CN' })
    await vi.waitFor(() => expect(emit).toHaveBeenCalled())

    expect(await panel.actions['switch-account']({ sessionId: 's1' }, { value: { bind: 'data.selectedAccount', value: '1' }, locale: 'zh-CN' }))
      .toEqual({ toast: '已切换账号' })
    expect(selectSession).toHaveBeenCalledWith('s1', 'DSH_OPENCODE_GO_ACCOUNT_' + 'B'.repeat(32))

    await panel.actions['set-plan']({ sessionId: 's1' }, { value: { value: 'go-teams' }, locale: 'zh-CN' })
    expect(execute).toHaveBeenCalledWith({ kind: 'set-plan', ref: 'DSH_OPENCODE_GO_ACCOUNT_' + 'B'.repeat(32), plan: 'go-teams' })

    await panel.actions['auto-switch']({}, { value: { value: true }, locale: 'zh-CN' })
    expect(execute).toHaveBeenCalledWith({ kind: 'auto-switch', value: true })

    await panel.actions['models-toggle']({}, { value: { values: [] }, locale: 'zh-CN' })
    expect(updateProfile).toHaveBeenCalledWith({ modelVisibility: expect.objectContaining({ 'claude-sonnet-4-5': false }) })

    const pending = panel.actions['add-account']({}, {
      locale: 'zh-CN',
      value: { values: { 'data.form.name': 'new', 'data.form.key': 'secret-key', 'data.form.plan': 'go' } },
    }) as { result: () => Promise<unknown> }
    const result = await pending.result()
    const command = execute.mock.calls.at(-1)![0]
    expect(command).toMatchObject({ kind: 'add', name: 'new', key: 'secret-key', plan: 'go' })
    expect(String(command.id)).toMatch(/^[a-f0-9]{32}$/)
    expect(JSON.stringify(result)).toContain('\"key\":\"\"')
    const lastData = emit.mock.lastCall?.[0]
    expect(JSON.stringify(lastData)).not.toContain('secret-key')
  })

  it('shows the account and all three quota windows in the composer strip', async () => {
    const { strip, readAccount } = await fixture()
    const emit = vi.fn<(data: StripData) => void>()
    strip({ sessionId: 's1' }, emit, { locale: 'zh-CN' })
    await vi.waitFor(() => expect(readAccount).toHaveBeenCalledOnce())
    await vi.waitFor(() => expect(emit.mock.lastCall?.[0].text).toBe('home 5h 0%·周 84%·月 100%'))
    expect(emit.mock.lastCall?.[0]).toMatchObject({ text: 'home 5h 0%·周 84%·月 100%', tone: 'bad' })
    expect([...(emit.mock.lastCall?.[0].text ?? '')].length).toBeLessThanOrEqual(24)
  })

  it('uses the requested spaced text when all values fit', async () => {
    const base = config()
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
    const emit = vi.fn<(data: StripData) => void>()
    strip({}, emit, { locale: 'zh-CN' })
    await vi.waitFor(() => expect(emit.mock.lastCall?.[0].text).toBe('工作 5h 6% · 周 7% · 月 12%'))
    expect([...(emit.mock.lastCall?.[0].text ?? '')].length).toBe(23)
  })

  it('keeps every number at 100% by tightening separators', async () => {
    const base = config()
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
    const emit = vi.fn<(data: StripData) => void>()
    strip({}, emit, { locale: 'zh-CN' })
    await vi.waitFor(() => expect(emit.mock.lastCall?.[0].text).toBe('工作 5h 100%·周 100%·月 100%'))
    expect([...(emit.mock.lastCall?.[0].text ?? '')].length).toBe(24)
  })

  it('hides the composer strip when showComposerQuota is off', async () => {
    const { strip } = await fixture({ showComposerQuota: false })
    const emit = vi.fn<(data: StripData) => void>()
    strip({}, emit, { locale: 'zh-CN' })
    await vi.waitFor(() => expect(emit).toHaveBeenCalled())
    expect(emit.mock.lastCall?.[0]).toEqual({ text: null })
  })

  it('refreshes the strip on the shared quota timer', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      let clock = Date.parse('2026-12-01T00:00:00Z')
      const { strip, readAccount } = await fixture({}, () => clock)
      const emit = vi.fn<(data: StripData) => void>()
      strip({ sessionId: 's1' }, emit, { locale: 'zh-CN' })
      await vi.waitFor(() => expect(readAccount).toHaveBeenCalledTimes(1))
      clock += 61_000
      await vi.advanceTimersByTimeAsync(60_000)
      expect(readAccount).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('loads the new account quota after a switch without a manual refresh', async () => {
    const { panel, readAccount, sessionAccount, selectSession } = await fixture()
    const first = 'DSH_OPENCODE_GO_ACCOUNT_' + 'A'.repeat(32)
    const second = 'DSH_OPENCODE_GO_ACCOUNT_' + 'B'.repeat(32)
    let active = first
    sessionAccount.mockImplementation(() => ({ ref: active }))
    selectSession.mockImplementation((_sessionId, ref) => { active = ref; return { ref } })
    const emit = vi.fn<(data: Data) => void>()
    panel.data({ sessionId: 's1' }, emit, { locale: 'zh-CN' })
    await vi.waitFor(() => expect(readAccount).toHaveBeenLastCalledWith(first))
    expect(await panel.actions['switch-account']({ sessionId: 's1' }, { value: { value: '1' }, locale: 'zh-CN' }))
      .toEqual({ toast: '已切换账号' })
    await vi.waitFor(() => expect(readAccount).toHaveBeenLastCalledWith(second))
  })

  it('keeps the last quota and explains a missing credential', async () => {
    const { panel, readAccount } = await fixture()
    readAccount.mockRejectedValueOnce(new RemoteError('opencode-go/usage-unavailable', 'private detail', {
      retryable: false, retainPrevious: false, missingCredential: true,
    }))
    const emit = vi.fn<(data: Data) => void>()
    panel.data({}, emit, { locale: 'en-US' })
    await vi.waitFor(() => expect(emit.mock.lastCall?.[0].notice).toContain('No API key'))
    expect(JSON.stringify(emit.mock.lastCall?.[0])).not.toContain('private detail')
  })
})
