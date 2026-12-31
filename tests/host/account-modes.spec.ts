import { afterEach, describe, expect, it, vi } from 'vitest'
import { createGoAccountRouter } from '../../src/host/accounts/index.ts'
import { OpencodeGoAdapter } from '../../src/host/llm/adapter.ts'
import { accountModeOf, CONSOLE_BASE_URL, DEFAULT_BASE_URL, enabledAccounts, parseAccountCommand, parseSessionAccount, previewRefOf } from '../../src/shared/contracts.ts'
import { accountHarness, drain, requestOf } from '../support/host.ts'
import { modelsDocument, pricedGoEntry } from '../support/data.ts'
import { closeMockGateways, listingBody, mockGateway, textEvents } from '../support/gateway.ts'

const accounts = ['A', 'B', 'C'].map(id => ({ id, name: id, apiKeyEnv: 'KEY_' + id, enabled: id !== 'B' }))
const single = { kind: 'set-account-mode', mode: 'single' } as const
const smart = { kind: 'set-account-mode', mode: 'smart' } as const
const choose = (id: string) => ({ kind: 'select-single-account' as const, ref: 'KEY_' + id })
const chat = (id: string) => requestOf({ sessionId: id as never })
afterEach(closeMockGateways)

async function fixture() {
  const gateway = await mockGateway({ status: 200, body: listingBody([requestOf().model]) })
  const host = accountHarness({ accounts, baseURL: gateway.url, accountMode: 'single', singleAccountId: 'B' })
  const adapter = new OpencodeGoAdapter({
    config: host.value, accountRouter: createGoAccountRouter(host.manager), resolveApiKey: async cfg => cfg.apiKeyEnv,
  })
  const sent = () => gateway.headers.flatMap(header => header.authorization ? [header.authorization] : [])
  return { ...host, adapter, gateway, sent }
}

describe('account modes', () => {
  it('selects only the first new account and keeps existing profiles in smart mode', async () => {
    const host = accountHarness()
    expect(accountModeOf(host.value())).toBe('single')
    for (const id of ['a', 'b']) {
      expect(await host.manager.execute({ kind: 'add', name: id, key: 'test-' + id, id: id.repeat(32) })).toBe('applied')
    }
    expect(host.value()).toMatchObject({ accountMode: 'single', singleAccountId: 'a'.repeat(32) })
    expect(enabledAccounts(host.value()).map(row => row.name)).toEqual(['a'])
    expect(accountModeOf({ accounts })).toBe('smart')
    expect(() => parseAccountCommand({ ...single, mode: 'invalid' })).toThrow()
    expect(() => parseAccountCommand({ ...choose('A'), mode: 'smart' })).toThrow()
  })

  it('pauses Console until a single account is selected and restores Go pool choices on return', async () => {
    const { manager, value, externalEdit } = accountHarness({ accounts, accountMode: 'smart' })
    manager.selectSession('chat', 'KEY_C')
    externalEdit({ baseURL: CONSOLE_BASE_URL })
    expect(manager.sessionAccount('chat')).toMatchObject({ ref: '', paused: true })
    expect(enabledAccounts(value())).toEqual([])
    expect(await manager.execute(smart)).toBe('rejected')
    expect(await manager.execute({ kind: 'set-account-enabled', ref: 'KEY_B', value: true })).toBe('rejected')
    expect(() => manager.selectSession('chat', 'KEY_A')).toThrow()
    expect(await manager.execute(choose('B'))).toBe('applied')
    expect(manager.sessionAccount('chat').ref).toBe('KEY_B')
    expect(manager.sessionAccount('other').ref).toBe('KEY_B')
    expect(await manager.execute({ kind: 'remove', ref: 'KEY_B' })).toBe('applied')
    expect(manager.sessionAccount('chat')).toMatchObject({ ref: '', paused: true })
    externalEdit({ baseURL: DEFAULT_BASE_URL })
    expect(accountModeOf(value())).toBe('smart')
    expect(enabledAccounts(value()).map(row => row.id)).toEqual(['A', 'C'])
    expect(manager.sessionAccount('chat').ref).toBe('KEY_C')
  })

  it('keeps the saved pool mode when adding the first and removing the last Console account', async () => {
    const { manager, value } = accountHarness({ accounts: [], baseURL: CONSOLE_BASE_URL, accountMode: 'smart' })
    const id = 'a'.repeat(32)
    expect(await manager.execute({ kind: 'add', name: 'test', key: 'test-key', id })).toBe('applied')
    expect(value()).toMatchObject({ accountMode: 'smart', singleAccountId: id })
    expect(await manager.execute({ kind: 'remove', ref: previewRefOf(value()) })).toBe('applied')
    expect(value()).toMatchObject({ accountMode: 'smart', singleAccountId: '' })
  })

  it('does not enroll a new Console key in a saved pool, including legacy smart profiles', async () => {
    const { manager, value, externalEdit } = accountHarness({ accounts })
    externalEdit({ baseURL: CONSOLE_BASE_URL })
    const id = 'd'.repeat(32)
    expect(await manager.execute({ kind: 'add', name: 'Console', key: 'console-key', id })).toBe('applied')
    const ref = value().accounts.find(row => row.id === id)!.apiKeyEnv
    expect(await manager.execute({ kind: 'select-single-account', ref })).toBe('applied')
    expect(previewRefOf(value())).toBe(ref)
    for (const baseURL of [DEFAULT_BASE_URL, 'https://gateway.example/v1']) {
      externalEdit({ baseURL })
      expect(enabledAccounts(value())).toEqual([accounts[0], accounts[2]])
    }
    expect(await manager.execute({ kind: 'set-account-enabled', ref, value: true })).toBe('applied')
    expect(enabledAccounts(value()).at(-1)?.id).toBe(id)
  })

  it('does not enroll a Console key if the gateway changes while credentials are being saved', async () => {
    const host = accountHarness({ accounts, baseURL: CONSOLE_BASE_URL })
    host.credentials.set.mockImplementationOnce(async (ref, key) => {
      host.secrets.set(ref, key)
      host.externalEdit({ baseURL: DEFAULT_BASE_URL })
    })
    expect(await host.manager.execute({ kind: 'add', name: 'Console', key: 'new-key', id: 'd'.repeat(32) })).toBe('applied')
    expect(enabledAccounts(host.value())).toEqual([accounts[0], accounts[2]])
  })

  it('preserves the Go session load and rotation across repeated Console calls', async () => {
    const host = accountHarness({ accounts, accountMode: 'smart', singleAccountId: 'A' })
    const { manager, health, externalEdit, value } = host
    manager.selectSession('existing', 'KEY_C')
    health.load.reserve('KEY_C', 'existing')()
    const before = manager.readPool().loads
    const order = () => health.candidates(value(), DEFAULT_BASE_URL)
    const expected = order()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      if (String(input).endsWith('/models')) return Response.json(modelsDocument({ paid: pricedGoEntry() }))
      return new Response(textEvents.map(event => 'data: ' + event + '\n\n').join(''), {
        headers: { 'content-type': 'text/event-stream' },
      })
    })
    const adapter = new OpencodeGoAdapter({
      config: value, accountRouter: createGoAccountRouter(manager), resolveApiKey: async cfg => cfg.apiKeyEnv,
    })
    try {
      for (const id of ['existing', 'new']) {
        externalEdit({ baseURL: CONSOLE_BASE_URL })
        const chunks = await drain(adapter.stream({ ...chat(id), model: 'paid' }))
        expect(chunks.at(-1)).toMatchObject({ reason: { kind: 'stop' } })
        externalEdit({ baseURL: DEFAULT_BASE_URL })
        expect(manager.sessionAccount('existing').ref).toBe('KEY_C')
        expect(manager.readPool().loads).toEqual(before)
        expect(order()).toEqual(expected)
      }
    } finally { await adapter.dispose() }
  })

  it('never charges a second Console key after a credit rejection with a saved smart pool', async () => {
    const host = accountHarness({ accounts, accountMode: 'smart', singleAccountId: 'B', baseURL: CONSOLE_BASE_URL })
    const sent: (string | null)[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (String(input).endsWith('/models')) return Response.json(modelsDocument({ paid: pricedGoEntry() }))
      sent.push(new Headers(init?.headers).get('authorization'))
      return Response.json({ error: { type: 'CreditsError', message: 'No credit' } }, { status: 402 })
    })
    const adapter = new OpencodeGoAdapter({
      config: host.value, accountRouter: createGoAccountRouter(host.manager), resolveApiKey: async cfg => cfg.apiKeyEnv,
    })
    try {
      const chunks = await drain(adapter.stream(requestOf({ model: 'paid' })))
      expect(chunks.at(-1)).toMatchObject({ reason: { failure: { code: 'QUOTA', status: 402 } } })
      expect(sent).toEqual(['Bearer KEY_B'])
    } finally { await adapter.dispose() }
  })

  it('preserves smart membership and session choices and pauses after the global account is removed', async () => {
    const { manager, value } = accountHarness({ accounts })
    manager.selectSession('chat', 'KEY_C')
    expect(await manager.execute(single)).toBe('applied')
    expect(await manager.execute(choose('B'))).toBe('applied')
    expect(manager.sessionAccount('chat').ref).toBe('KEY_B')
    expect(manager.sessionAccount('other').ref).toBe('KEY_B')
    expect(() => manager.selectSession('chat', 'KEY_A')).toThrow()
    expect(await manager.execute(smart)).toBe('applied')
    expect(enabledAccounts(value()).map(row => row.id)).toEqual(['A', 'C'])
    expect(manager.sessionAccount('chat').ref).toBe('KEY_C')
    expect(await manager.execute(choose('A'))).toBe('rejected')
    expect(await manager.execute(single)).toBe('applied')
    expect(previewRefOf(value())).toBe('KEY_B')
    expect(await manager.execute({ kind: 'remove', ref: 'KEY_B' })).toBe('applied')
    expect(enabledAccounts(value())).toEqual([])
    expect(parseSessionAccount(manager.sessionAccount('chat'))).toEqual({ ref: '', paused: true })
    expect(manager.health.candidates(value(), value().baseURL)).toEqual([])
    expect(await manager.execute(choose('C'))).toBe('applied')
    expect(manager.sessionAccount('chat').ref).toBe('KEY_C')
  })

  it('excludes quota from retries even with a custom or unbounded policy, and restores smart routing policy', async () => {
    const { adapter, manager, externalEdit } = await fixture()
    try {
      externalEdit({ retryPolicy: { mode: 'normal', retryableCodes: ['QUOTA', 'RATE_LIMIT'] } })
      expect(adapter.providerRetryPolicy('go')).toMatchObject({ mode: 'normal', retryableCodes: ['RATE_LIMIT'] })
      externalEdit({ retryPolicy: { mode: 'always' } })
      const policy = adapter.providerRetryPolicy('go')
      expect(policy?.mode).toBe('normal')
      if (policy?.mode === 'normal') expect(policy.retryableCodes).not.toContain('QUOTA')
      await manager.execute(smart)
      expect(adapter.providerRetryPolicy('go')?.mode).toBe('always')
    } finally { await adapter.dispose() }
  })

  it.each([
    [429, 'RateLimitError', 'RATE_LIMIT'],
    [403, 'BudgetLimitError', 'QUOTA'],
    [401, 'AuthError', 'INVALID_CREDENTIAL'],
  ] as const)('does not send another key on %s %s', async (status, type, code) => {
    const { manager, adapter, gateway, sent } = await fixture()
    try {
      gateway.pushCompletions({ status, body: JSON.stringify({ error: { type, message: 'denied' } }) })
      gateway.pushCompletions({ events: textEvents })
      expect((await drain(adapter.stream(chat('chat')))).at(-1)).toMatchObject({ reason: { failure: { code } } })
      expect(sent()).toEqual(['Bearer KEY_B'])
      expect(manager.sessionAccount('chat')).toMatchObject({ ref: 'KEY_B' })
      expect(manager.sessionAccount('chat').notice).toBeUndefined()
      await expect(drain(adapter.stream(requestOf()))).rejects.toMatchObject({ code })
      expect(sent()).toHaveLength(1)
      await manager.execute(choose('A'))
      await drain(adapter.stream(chat('chat')))
      expect(sent()).toEqual(['Bearer KEY_B', 'Bearer KEY_A'])
    } finally { await adapter.dispose() }
  })

  it('uses the live choice for prepared, auxiliary, child, and sessionless calls without interrupting an active response', async () => {
    const { manager, adapter, gateway, sent } = await fixture()
    try {
      const prepared = await adapter.prepareCall(requestOf().provider, requestOf().model)
      gateway.pushCompletions({ events: textEvents, delayMs: 15 })
      const stream = prepared.stream(chat('main'))[Symbol.asyncIterator]()
      await stream.next()
      await manager.execute(choose('C'))
      const rest = await drain({ [Symbol.asyncIterator]: () => stream })
      expect(rest.at(-1)).toMatchObject({ reason: { kind: 'stop' } })
      for (const req of [requestOf(), chat('child'), { ...chat('main'), purpose: 'title' } as never]) {
        gateway.pushCompletions({ events: textEvents })
        await drain(prepared.stream(req))
      }
      expect(sent()).toEqual(['Bearer KEY_B', 'Bearer KEY_C', 'Bearer KEY_C', 'Bearer KEY_C'])
      await manager.execute({ kind: 'remove', ref: 'KEY_C' })
      await expect(drain(prepared.stream(chat('main')))).rejects.toMatchObject({ code: 'MISSING_CREDENTIAL' })
      expect(sent()).toHaveLength(4)
      await manager.execute(smart)
      gateway.pushCompletions({ events: textEvents })
      await drain(prepared.stream(chat('main')))
      expect(sent().at(-1)).toBe('Bearer KEY_A')
    } finally { await adapter.dispose() }
  })
})
