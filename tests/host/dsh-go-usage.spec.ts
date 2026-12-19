import { Context } from '@deepseek-ai/cordis'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_CONFIG } from '../../src/host/config.ts'
import { installDshGoUsage } from '../../src/host/dsh-go/usage.ts'
import type { AnalyticsReport, OpencodeGoConfig } from '../../src/shared/contracts.ts'

const REF_A = 'DSH_OPENCODE_GO_ACCOUNT_' + 'A'.repeat(32)
const REF_B = 'DSH_OPENCODE_GO_ACCOUNT_' + 'B'.repeat(32)
const ID_A = 'a'.repeat(32)
const ID_B = 'b'.repeat(32)

const config = (): OpencodeGoConfig => ({
  ...DEFAULT_CONFIG,
  accounts: [
    { id: ID_A, name: 'work', apiKeyEnv: REF_A },
    { id: ID_B, name: 'home', apiKeyEnv: REF_B },
  ],
  apiKeyEnv: REF_A,
})

const totals = {
  requests: '120', inputTokens: '1000', outputTokens: '2000', cacheReadTokens: '3000',
  cacheWrite5mTokens: '0', cacheWrite1hTokens: '0', cacheWriteTokens: '0', tokens: '6000', costMicroCents: '123000000',
}

function report(overrides: Partial<AnalyticsReport> = {}): AnalyticsReport {
  return {
    accountRef: REF_B,
    source: 'source-1',
    generatedAt: Date.parse('2026-12-01T06:00:00Z'),
    period: '7d',
    range: { from: Date.parse('2026-11-24T00:00:00Z'), to: Date.parse('2026-12-01T00:00:00Z') },
    timeZone: 'UTC',
    totals,
    byModel: [
      { provider: 'opencode', model: 'claude-sonnet-4-5', ...totals },
      { provider: 'opencode', model: 'gpt-5-codex', ...totals, costMicroCents: '1000000' },
    ],
    ...overrides,
  }
}

const contexts: Context[] = []
afterEach(async () => {
  for (const context of contexts.splice(0)) await context.fiber.dispose()
})

async function fixture(options: {
  read?: (...args: any[]) => Promise<AnalyticsReport>
  accounts?: ReturnType<typeof config>['accounts']
} = {}) {
  const context = new Context()
  contexts.push(context)
  const panels = new Map<string, any>()
  const panel = vi.fn((id: string, definition: any) => { panels.set(id, definition) })
  const read = vi.fn(options.read ?? (async () => report()))
  const releaseSession = vi.fn()
  const watchSession = vi.fn((_id: string, _listener: () => void) => releaseSession)
  const sessionAccount = vi.fn(() => ({ ref: REF_B }))
  const current = options.accounts === undefined ? config() : { ...config(), accounts: options.accounts }
  context.provide('dshGo', { panel })
  context.provide('opencodeGoAnalytics', { read })
  installDshGoUsage(context, {
    current: () => current,
    accountManager: { sessionAccount, watchSession } as never,
    now: () => Date.parse('2026-12-02T00:00:00Z'),
  })
  await vi.waitFor(() => expect(panels.has('go-usage')).toBe(true))
  return { context, current, panel: panels.get('go-usage'), read, sessionAccount, watchSession, releaseSession }
}

async function dataOf(panel: any, scope: Record<string, unknown> = {}) {
  const emit = vi.fn<(data: any) => void>()
  const close = panel.data(scope, emit, { locale: 'zh-CN' })
  await vi.waitFor(() => expect(emit.mock.lastCall?.[0]?.notice).not.toBe('正在读取用量历史…'))
  return { emit, close }
}

const capsFull = {
  locale: 'zh-CN',
  components: ['select', 'chips', 'segmented', 'grid', 'emptyState'],
}
const capsBase = { locale: 'zh-CN', components: ['select', 'chips'] }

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

describe('DSH Go usage history panel', () => {
  it('follows a live session change until the reader explicitly picks an account', async () => {
    const { panel, watchSession, releaseSession, sessionAccount, read } = await fixture()
    const scope = { sessionId: 'watch' }
    const { emit, close } = await dataOf(panel, scope)
    const [, publish] = watchSession.mock.calls[0]
    sessionAccount.mockReturnValue({ ref: REF_A })
    publish()
    expect(emit.mock.lastCall?.[0].accountLabel).toBe('work')
    expect(read).toHaveBeenLastCalledWith({ accountRef: REF_A, range: '7d', includeDays: true }, expect.any(AbortSignal))
    const id = emit.mock.lastCall?.[0].accountId
    await panel.actions['usage-account'](scope, { value: { value: id } })
    sessionAccount.mockReturnValue({ ref: REF_B })
    publish()
    expect(emit.mock.lastCall?.[0].accountLabel).toBe('work')
    close()
    expect(releaseSession).toHaveBeenCalledOnce()
  })

  it('reads the session account and renders a compact v2 view', async () => {
    const { panel, read } = await fixture()
    const view = panel.view({}, { locale: 'zh-CN', components: ['select', 'chips'] })
    expect(view.v).toBe(2)
    expect(JSON.stringify(view)).toContain('usage-range')
    expect(JSON.stringify(view)).toContain('"segmented"')
    expect(JSON.stringify(view)).toContain('"table"')
    const serialized = JSON.stringify(view)
    expect(serialized.indexOf('data.notice')).toBeLessThan(serialized.indexOf('data.totals.requests'))

    const { emit, close } = await dataOf(panel, { sessionId: 's1' })
    await vi.waitFor(() => expect(read).toHaveBeenCalledWith({ accountRef: REF_B, range: '7d', includeDays: true }, expect.any(AbortSignal)))
    const data = emit.mock.lastCall?.[0]
    expect(data.accountLabel).toBe('home')
    expect(data.totals.requests).toBe('120')
    expect(data.totals.cacheHit).toBe('75.0%')
    expect(data.totals.cost).toContain('$1.23')
    expect(data.rows).toHaveLength(2)
    expect(data.rows[0][0]).toBe('claude-sonnet-4-5')
    expect(data.rows[0][3]).toContain('$1.23')
    expect(JSON.stringify(data)).not.toMatch(/DSH_OPENCODE_GO_ACCOUNT|source-1/)
    close()
  })

  it('switches range and account and refreshes the current selection', async () => {
    const { panel, read } = await fixture()
    const { emit, close } = await dataOf(panel)
    expect(emit.mock.lastCall?.[0].rangeOptions.map((option: { value: string }) => option.value))
      .toEqual(['today', '7d', '30d', '90d'])
    for (const range of ['today', '90d', '30d']) {
      await panel.actions['usage-range']({}, { value: { value: range }, locale: 'zh-CN' })
      expect(read).toHaveBeenLastCalledWith({ accountRef: REF_A, range, includeDays: true }, expect.any(AbortSignal))
    }
    await panel.actions['usage-account']({}, { value: { value: ID_B }, locale: 'zh-CN' })
    await vi.waitFor(() => expect(emit.mock.lastCall?.[0]).toMatchObject({ accountId: ID_B, range: '30d', loading: false }))
    expect(read).toHaveBeenCalledWith({ accountRef: REF_B, range: '30d', includeDays: true }, expect.any(AbortSignal))
    panel.actions['usage-refresh']({}, { locale: 'en' })
    expect(read).toHaveBeenLastCalledWith({ accountRef: REF_B, range: '30d', includeDays: true, refresh: true }, expect.any(AbortSignal))
    close()
  })

  it('maps an analytics failure to a human notice without leaking the message', async () => {
    const { panel } = await fixture({
      read: async () => { throw new RemoteError('opencode-go/analytics-unavailable', 'private detail', { retryable: false, retainPrevious: false, reason: 'missing-credential' }) },
    })
    const { emit, close } = await dataOf(panel)
    expect(emit.mock.lastCall?.[0].notice).toBe('当前账号没有可用的 API Key')
    expect(JSON.stringify(emit.mock.lastCall?.[0])).not.toContain('private detail')
    close()
  })

  it('shares a forced history refresh and retains totals and rows only for the same source', async () => {
    const { panel, read } = await fixture()
    const { emit, close } = await dataOf(panel)
    const latest = () => emit.mock.lastCall?.[0]
    const original = latest()
    for (const source of ['source-1', 'source-2']) {
      const next = Promise.withResolvers<AnalyticsReport>()
      read.mockReturnValueOnce(next.promise)
      const before = read.mock.calls.length
      panel.actions['usage-refresh']({}, {})
      panel.actions['usage-refresh']({}, {})
      expect(read).toHaveBeenCalledTimes(before + 1)
      expect(latest()).toMatchObject({ loading: true, error: '', totals: original.totals })
      next.reject(new RemoteError('opencode-go/analytics-unavailable', 'private', {
        reason: 'network', retryable: true, retainPrevious: true, source,
      }))
      await vi.waitFor(() => expect(latest().error).toBe('网络不可用，请检查连接后重试'))
      expect(latest().totals.requests).toBe(source === 'source-1' ? '120' : '—')
      expect(latest().rows).toEqual(source === 'source-1' ? original.rows : [])
    }
    close()
  })

  it('invalidates history per credential, ignores late reports and translates failure per listener', async () => {
    const old = Promise.withResolvers<AnalyticsReport>()
    const { panel, read, context } = await fixture()
    read.mockReturnValueOnce(old.promise)
    const zh = vi.fn(), en = vi.fn()
    const closeZh = panel.data({}, zh, { locale: 'zh-CN' })
    const closeEn = panel.data({}, en, { locale: 'en-US' })
    read.mockRejectedValueOnce(new RemoteError('opencode-go/analytics-unavailable', 'private', {
      retryable: false, retainPrevious: false, reason: 'missing-credential',
    }))
    context.emit('credentials/reference-updated', REF_A)
    expect(read.mock.calls[0][1].aborted).toBe(true)
    await vi.waitFor(() => expect(zh.mock.lastCall?.[0].error).toBe('当前账号没有可用的 API Key'))
    old.resolve(report())
    await new Promise(resolve => setImmediate(resolve))
    expect(en.mock.lastCall?.[0].error).toBe('The current account has no usable API key')
    expect(en.mock.lastCall?.[0].totals.requests).toBe('—')
    closeZh()
    closeEn()
  })

  it('cancels pending history and ignores late reports after bridge disposal', async () => {
    const pending = Promise.withResolvers<AnalyticsReport>()
    const { context, panel, read } = await fixture({ read: async () => pending.promise })
    const emit = vi.fn()
    panel.data({}, emit, { locale: 'en' })
    await context.fiber.dispose()
    emit.mockClear()
    pending.resolve(report())
    await new Promise(resolve => setImmediate(resolve))
    expect(emit).not.toHaveBeenCalled()
    expect(read.mock.calls[0][1].aborted).toBe(true)
  })

  it('drops history from a removed credential provider even without a reference update', async () => {
    const { panel, read, context } = await fixture()
    const stop = context.provide('credentials', {} as never)
    const { emit, close } = await dataOf(panel)
    expect(emit.mock.lastCall?.[0].totals.requests).not.toBe('—')
    const next = Promise.withResolvers<AnalyticsReport>()
    read.mockReturnValueOnce(next.promise)
    await stop()
    expect(emit.mock.lastCall?.[0].totals.requests).toBe('—')
    next.resolve(report())
    await vi.waitFor(() => expect(emit.mock.lastCall?.[0].totals.requests).not.toBe('—'))
    close()
  })

  it('always renders the interactive v2 history panel', async () => {
    const { panel } = await fixture()
    const view = panel.view({}, { locale: 'en-US', components: [] })
    expect(view.v).toBe(2)
    expect(view.type).toBe('stack')
    expect(JSON.stringify(view)).toContain('data.totals.requests')
  })

  it('uses a segmented date range and a 2x2 KPI grid', async () => {
    const { panel } = await fixture()
    const view = panel.view({}, capsFull)
    const serialized = JSON.stringify(view)
    expect(serialized).toContain('"type":"segmented"')
    expect(serialized).toContain('"type":"grid"')
    expect(serialized).toContain('"columns":2')
    expect(serialized.match(/"type":"metric"/g)).toHaveLength(4)
    expect(serialized).toContain('"type":"chart"')
    expect(serialized).toContain('"type":"keyValue"')
    expect(serialized).toContain('usage-copy')
    expect(serialized).not.toMatch(/usage-export|usage-metric/)
    expect(serialized).toContain('"text":{"$":"data.notice"},"tone":"muted"')
    expect(serialized).not.toContain('"color":"gray"')
    const measured = measureView(view)
    expect(Buffer.byteLength(serialized, 'utf8')).toBeLessThan(32 * 1024)
    expect(measured.nodes).toBeLessThanOrEqual(120)
    expect(measured.depth).toBeLessThanOrEqual(8)

    const { emit, close } = await dataOf(panel)
    const data = emit.mock.lastCall?.[0]
    expect(data.notice).toContain('更新于')
    expect(data.noticeStyle).not.toHaveProperty('color')
    expect(data.generated).toContain('更新于')
    close()
  })

  it('uses the same v2 controls without inspecting the component list', async () => {
    const { panel } = await fixture()
    expect(panel.view({}, capsBase)).toEqual(panel.view({}, capsFull))
    const none = await fixture({ accounts: [] })
    const views = [panel, none.panel].map(panel => JSON.stringify(panel.view({}, capsBase))).join('')
    const actions = [...views.matchAll(/"(?:onChange|action)":"([^"]+)"/g)].map(match => match[1])
    expect(new Set(actions)).toEqual(new Set(Object.keys(panel.actions)))
  })

  it('collapses the account picker when only one account exists', async () => {
    const { panel } = await fixture({ accounts: [config().accounts![0]] })
    const serialized = JSON.stringify(panel.view({}, capsFull))
    expect(serialized).not.toContain('data.accountId')
    expect(serialized).toContain('data.accountLabel')
  })

  it('shows an empty state that can open the accounts panel without accounts', async () => {
    const { panel } = await fixture({ accounts: [] })
    const view = panel.view({}, capsFull)
    const serialized = JSON.stringify(view)
    expect(serialized).toContain('"type":"emptyState"')
    expect(serialized).toContain('usage-open-accounts')
    expect(serialized).not.toContain('"type":"segmented"')
    expect(JSON.stringify(panel.view({}, capsBase))).toBe(serialized)
    expect(panel.actions['usage-open-accounts']({}, {})).toEqual({ open: 'panel:go-accounts' })
    const { emit, close } = await dataOf(panel)
    expect(emit.mock.lastCall?.[0].accountOptions).toEqual([])
    close()
  })

  it('keeps range and account selection inside each session scope', async () => {
    const { panel } = await fixture()
    const s1 = await dataOf(panel, { sessionId: 's1' })
    const s2 = await dataOf(panel, { sessionId: 's2' })
    await panel.actions['usage-range']({ sessionId: 's1' }, { value: { value: '30d' }, locale: 'zh-CN' })
    await vi.waitFor(() => expect(s1.emit.mock.lastCall?.[0].range).toBe('30d'))
    expect(s2.emit.mock.lastCall?.[0].range).toBe('7d')
    await panel.actions['usage-account']({ sessionId: 's1' }, { value: { value: ID_A }, locale: 'zh-CN' })
    await vi.waitFor(() => expect(s1.emit.mock.lastCall?.[0].accountId).toBe(ID_A))
    expect(s2.emit.mock.lastCall?.[0].accountId).toBe(ID_B)
    s1.close()
    s2.close()
  })

  it('uses the session account when switching range before explicit account selection', async () => {
    const { panel, read } = await fixture()
    await panel.actions['usage-range']({ sessionId: 's1' }, { value: { value: '30d' }, locale: 'zh-CN' })
    await vi.waitFor(() => expect(read).toHaveBeenCalledWith({ accountRef: REF_B, range: '30d', includeDays: true }, expect.any(AbortSignal)))
  })

  it('annotates disabled accounts and defaults to an enabled account in usage panel', async () => {
    const { panel, read } = await fixture({
      accounts: [
        { id: ID_A, name: 'work', apiKeyEnv: REF_A, enabled: false },
        { id: ID_B, name: 'home', apiKeyEnv: REF_B, enabled: true },
      ],
      apiKeyEnv: REF_A,
    })
    const { emit, close } = await dataOf(panel)
    expect(emit.mock.lastCall?.[0].accountId).toBe(ID_B)
    expect(emit.mock.lastCall?.[0].accountOptions).toEqual([
      { label: 'work (已停用)', value: ID_A },
      { label: 'home', value: ID_B },
    ])
    await vi.waitFor(() => expect(read).toHaveBeenCalledWith({ accountRef: REF_B, range: '7d', includeDays: true }, expect.any(AbortSignal)))
    close()
  })

  it('buckets 90-day daily activity within DSH Go 60-point chart limit and copies credential-free summary', async () => {
    const start = Date.parse('2026-09-02T00:00:00Z')
    const ninetyDays = Array.from({ length: 90 }, (_, idx) => ({
      ...totals,
      day: new Date(start + idx * 86_400_000).toISOString().slice(0, 10),
      tokens: String((idx + 1) * 20_000),
    }))
    const { panel } = await fixture({
      read: async () => report({ period: '90d', byDay: ninetyDays }),
    })
    const { emit, close } = await dataOf(panel, { sessionId: 's1' })
    const data = emit.mock.lastCall?.[0]
    expect(data.chart.categories.length).toBeLessThanOrEqual(60)
    expect(data.chart.categories).toHaveLength(45)
    expect(data.chart.series[0].values).toHaveLength(45)
    expect(data.chart.series[0].name).toBe('每 2 日 Tokens')
    expect(data.chart.caption).toContain('每 2 日 Tokens')
    expect(data.chart.caption).toContain('2 日峰值')
    expect(data.chart.caption).not.toContain('每日 Tokens')
    expect(data.chart.unit).toBe('K')
    expect(data.tokenBreakdown).toHaveLength(2)

    const copied = panel.actions['usage-copy']({ sessionId: 's1' }, { locale: 'zh-CN' }) as Array<{ type: string; text: string }>
    expect(copied).toHaveLength(2)
    expect(copied[0].type).toBe('copy')
    expect(copied[0].text).toContain('OpenCode Go · home')
    expect(copied[0].text).toContain('claude-sonnet-4-5')
    expect(copied[0].text).not.toMatch(/DSH_OPENCODE_GO_ACCOUNT|source-1/)
    expect(copied[1]).toEqual({ type: 'toast', text: '已复制用量摘要' })
    close()
  })

  it('cleans control characters from account names and reports unsupported-gateway separately from outages', async () => {
    const { panel } = await fixture({
      accounts: [
        { id: ID_A, name: 'work\u0007\nname', apiKeyEnv: REF_A },
        { id: ID_B, name: 'home\tlab', apiKeyEnv: REF_B },
      ],
      read: async () => {
        throw new RemoteError('opencode-go/analytics-unavailable', 'custom gateway', {
          retryable: false, retainPrevious: false, reason: 'unsupported-gateway',
        })
      },
    })
    const { emit, close } = await dataOf(panel, { sessionId: 's1' })
    const data = emit.mock.lastCall?.[0]
    expect(data.accountOptions.map((o: { label: string }) => o.label)).toEqual(['work name', 'home lab'])
    expect(data.accountLabel).toBe('home lab')
    expect(data.error).not.toBe('官方控制台暂时不可用，请稍后重试')
    expect(data.error).toContain('官方网关')
    close()
  })
})
