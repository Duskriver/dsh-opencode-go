import { afterEach, expect, it, vi, describe } from 'vitest'
import { Context, Service } from '@deepseek-ai/cordis'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import {
  createMessage,
  createUserMessage,
  isAgentLoopRequest,
  LlmAdapter,
  markAgentLoopRequest,
  ReasoningEffortId,
  type GenerateOptions,
  type StreamChunk,
  MessageId,
  userAgent,
} from '@deepseek-ai/dsh-llm'
import * as OpencodeGo from '../src/index.ts'
import { apply } from '../src/index.ts'
import { configOf, context, mountRemotes, invokeRemote, requestOf } from './support/host.ts'
import { closeMockGateways, listingBody, mockGateway, textEvents, fullLiveListing } from './support/gateway.ts'
import SettingsForms from '@deepseek-ai/dsh-settings'
import { readFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { satisfies } from 'semver'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import {
  AttachmentId,
  AttachmentStore,
  ImageVariantId,
  type ImageAttachmentLimits,
  type ImageAttachmentRef,
  type ImageRequestTarget,
  type RequestImageAttachment,
  type SaveImageAttachment,
  type StoredImageAttachment,
} from '@deepseek-ai/dsh-attachment'
import { Config, DEFAULT_CONFIG, normalizeConfig, type LiveConfig, type OpencodeGoConfig } from '../src/config.ts'
import { OpencodeGoCatalog } from '../src/catalog.ts'
import { FreeBunTransport } from '../src/free-transport.ts'
import { ProxyTransport } from '../src/transport.ts'
import { modelsDocument, modelEntry, pricedGoEntry, protocolEntry } from './support/data.ts'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { LocalCredentialProvider } from '@deepseek-ai/dsh-credentials-local'
import AgentRegistry, { agentEvents, type Agent, type SessionStartSource } from '@deepseek-ai/dsh-agent'
import SessionStore, { SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import { installSubagentRouting, routeSubagentSteps } from '../src/subagent-routing.ts'

describe('subagent route eligibility', () => {
  const accountRows = ['A', 'B', 'D', 'C'].map(id => ({ id, name: id, apiKeyEnv: `KEY_${id}`, participateInSubagentPool: id !== 'D' }))

  async function routingHost(autoAssignSubagents: boolean, autoSwitch: boolean, excludeDefaultFromSubagentPool = false,
    beforeApply?: (ctx: Context) => void, overrides: Partial<OpencodeGoConfig> = {},
  ) {
    const ctx = context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(SessionStore)
    await mountRemotes(ctx, false)
    const gateway = await mockGateway({ status: 200, body: listingBody(['deepseek-v4.1-flash']) })
    for (const { id, apiKeyEnv } of accountRows) vi.stubEnv(apiKeyEnv, `fixture-${id}`)
    beforeApply?.(ctx)
    let config = configOf(gateway.url, { apiKeyEnv: 'KEY_A', accounts: accountRows, autoSwitch, autoAssignSubagents,
      excludeDefaultFromSubagentPool, ...overrides })
    const live = Object.fromEntries(Object.keys(Config()).map(key =>
      [key, { get: () => config[key as keyof OpencodeGoConfig] }])) as LiveConfig
    apply(ctx, live)
    const setConfig = (patch: Partial<OpencodeGoConfig>) => {
      config = { ...config, ...patch }
      ctx.emit('loader/volatile-update', [])
    }
    const publish = async (id: string, owner?: Agent, source: SessionStartSource = 'startup') => {
      const session = ctx.sessions.create(SessionId(id), owner ? { meta: { origin: 'subagent', parentSession: owner.id } } : undefined)
      const agent = { id: session.id, session, ctx } as Agent
      ctx.agents.enter(agent, owner)
      await ctx.agents.announce(agent, source)
      return agent
    }
    const parent = await publish('parent')
    const propose = (agent: Agent, signal: AbortSignal, step = 1) => agentEvents(ctx, agent)
      .waterfall('agent/request', { turn: 1, step, signal }, async () => ({ provider: 'dsh-opencode-go', model: 'deepseek-v4.1-flash' }))
    const goStep = async (agent: Agent, signal = new AbortController().signal, step = 1) => {
      const proposal = await propose(agent, signal, step)
      const call = await ctx.llm.prepareCall(proposal, signal)
      return {
        run: () => Array.fromAsync(call.stream(markAgentLoopRequest(requestOf({ ...call.config, sessionId: agent.id, signal })))),
      }
    }
    const readSession = (agent: Agent) => invokeRemote(ctx, { namespace: 'opencodeGoAccounts', method: 'readSession', args: { sessionId: agent.id } })
    return { ctx, parent, gateway, publish, propose, goStep, readSession, setConfig }
  }

  it('binds eight fresh model steps in 3/3/2 order and shares a reservation for concurrent steps of one child', async () => {
    const { ctx, parent, gateway, publish, goStep, readSession } = await routingHost(true, false)
    const children = await Promise.all(Array.from({ length: 8 }, (_, index) => publish(`child-${index}`, parent)))
    const restored = await publish('restored', parent, 'resume')
    gateway.pushCompletions({ events: textEvents })
    await Array.fromAsync(ctx.llm.stream(requestOf({ sessionId: children[1]!.id, purpose: 'session-title' })))
    const prepared = await Promise.all([...children, children[0]!].map(agent => goStep(agent)))
    expect(await readSession(children[1]!)).toEqual({ ref: 'KEY_A' })
    for (const call of prepared) {
      gateway.pushCompletions({ events: textEvents })
      expect((await call.run()).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
    }
    const expected = ['A', 'B', 'C', 'A', 'B', 'C', 'A', 'B']
    expect(await Promise.all(children.map(readSession))).toEqual(expected.map(id => ({ ref: `KEY_${id}` })))
    expect(gateway.headers.filter(header => header.authorization).map(header => header.authorization))
      .toEqual(['A', ...expected, 'A'].map(id => `Bearer fixture-${id}`))
    for (const agent of [parent, restored, children[1]!]) {
      gateway.pushCompletions({ events: textEvents })
      await (await goStep(agent, new AbortController().signal, 2)).run()
    }
    expect(gateway.headers.slice(-3).map(header => header.authorization)).toEqual(['Bearer fixture-A', 'Bearer fixture-A', 'Bearer fixture-B'])
  })

  it.each([
    { assign: false, fallback: false, expected: ['A'] },
    { assign: false, fallback: true, expected: ['A', 'B'] },
    { assign: true, fallback: false, expected: ['B'] },
    { assign: true, fallback: true, expected: ['B', 'C'] },
  ])('keeps assignment $assign and failover $fallback independent', async ({ assign, fallback, expected }) => {
    const { parent, gateway, publish, goStep, readSession } = await routingHost(assign, fallback, true)
    const child = await publish('child', parent)
    gateway.pushCompletions({ status: 429, body: JSON.stringify({ error: { message: 'Monthly usage limit exceeded' } }) })
    if (fallback) gateway.pushCompletions({ events: textEvents })
    const chunks = await (await goStep(child)).run()
    expect(chunks.at(-1)).toMatchObject({ reason: { kind: fallback ? 'stop' : 'error' } })
    expect(gateway.headers.filter(header => header.authorization).map(header => header.authorization)).toEqual(expected.map(id => `Bearer fixture-${id}`))
    expect(await readSession(child)).toEqual({ ref: `KEY_${expected.at(-1)}`,
      ...(fallback ? { notice: { fromRef: `KEY_${expected[0]}`, toRef: `KEY_${expected[1]}`, reason: 'quota', at: expect.any(Number) } } : {}) })
  })

  it('keeps a new child inside a cooling pool and allows a manual binding to use dedicated failover', async () => {
    const { ctx, parent, gateway, publish, goStep, readSession } = await routingHost(true, true, true)
    const limited = { status: 429, headers: { 'retry-after': '20' }, body: JSON.stringify({ error: { message: 'Too many requests' } }) }
    gateway.pushCompletions(limited)
    gateway.pushCompletions(limited)
    const first = await publish('first', parent)
    expect((await (await goStep(first)).run()).at(-1)).toMatchObject({ reason: { kind: 'error', failure: { code: 'RATE_LIMIT' } } })
    expect(await readSession(first)).toEqual({ ref: 'KEY_B' })
    const second = await publish('second', parent)
    expect((await (await goStep(second)).run()).at(-1)).toMatchObject({ reason: { kind: 'error', failure: { code: 'RATE_LIMIT' } } })
    expect(gateway.headers.filter(header => header.authorization).map(header => header.authorization)).toEqual(['Bearer fixture-B', 'Bearer fixture-C'])
    await invokeRemote(ctx, { namespace: 'opencodeGoAccounts', method: 'selectSession', args: { sessionId: second.id, ref: 'KEY_A' } })
    gateway.pushCompletions({ status: 429, body: JSON.stringify({ error: { message: 'Monthly usage limit exceeded' } }) })
    gateway.pushCompletions({ events: textEvents })
    expect((await (await goStep(second, new AbortController().signal, 2)).run()).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
    expect(gateway.headers.slice(-2).map(header => header.authorization)).toEqual(['Bearer fixture-A', 'Bearer fixture-D'])
    expect(await readSession(second)).toMatchObject({ ref: 'KEY_D', notice: { fromRef: 'KEY_A', toRef: 'KEY_D', reason: 'quota' } })
  })

  it('releases a provisional account when an outer hook routes elsewhere or the step is cancelled', async () => {
    let rewrite = true
    const { ctx, parent, gateway, publish, propose, goStep, readSession } = await routingHost(true, false, true, ctx => {
      ctx.on('agent/request', async (_step, next) => {
        const request = await next()
        return rewrite ? { ...request, provider: 'other-provider' } : request
      })
    })
    const child = await publish('rewritten', parent)
    const signal = new AbortController().signal
    const proposal = await propose(child, signal)
    expect(proposal.provider).toBe('other-provider')
    await Array.fromAsync(ctx.llm.stream(markAgentLoopRequest(requestOf({ ...proposal, sessionId: child.id, signal }))))
    expect(await readSession(child)).toEqual({ ref: 'KEY_A' })
    rewrite = false
    const cancelled = await publish('cancelled', parent)
    const abort = new AbortController()
    await propose(cancelled, abort.signal)
    abort.abort()
    expect(await readSession(cancelled)).toEqual({ ref: 'KEY_A' })
    gateway.pushCompletions({ events: textEvents })
    await (await goStep(child, new AbortController().signal, 2)).run()
    expect(await readSession(child)).toEqual({ ref: 'KEY_B' })
  })

  it('discards an unused reservation at the host step end even when the turn signal is still live', async () => {
    const { ctx, parent, gateway, publish, propose, readSession } = await routingHost(true, false, true)
    const child = await publish('ended', parent)
    const signal = new AbortController().signal
    child.session.append('turn/start', { turn: 1 })
    child.session.append('step/start', { turn: 1, step: 1 })
    await propose(child, signal)
    child.session.append('step/end', { turn: 1, step: 1 })
    child.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    gateway.pushCompletions({ events: textEvents })
    const chunks = await Array.fromAsync(ctx.llm.stream(markAgentLoopRequest(requestOf({ sessionId: child.id, signal }))))
    expect(chunks.at(-1)).toMatchObject({ reason: { kind: 'stop' } })
    expect(await readSession(child)).toEqual({ ref: 'KEY_A' })
    expect(gateway.headers.at(-1)?.authorization).toBe('Bearer fixture-A')
  })

  it('does not settle-lock a fresh child whose unbound stream had no proposed step', async () => {
    const { ctx, parent, gateway, publish, goStep, readSession } = await routingHost(true, false, true)
    const child = await publish('unbound', parent)
    const signal = new AbortController().signal
    gateway.pushCompletions({ events: textEvents })
    await Array.fromAsync(ctx.llm.stream(markAgentLoopRequest(requestOf({ sessionId: child.id, signal }))))
    expect(await readSession(child)).toEqual({ ref: 'KEY_A' })

    gateway.pushCompletions({ events: textEvents })
    expect((await (await goStep(child, new AbortController().signal, 2)).run()).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
    expect(await readSession(child)).toEqual({ ref: 'KEY_B' })
  })

  const limited = (retry = '20') => ({ status: 429, headers: { 'retry-after': retry },
    body: JSON.stringify({ error: { message: 'Too many requests' } }) })

  it('never binds the excluded default while the whole pool cools, then reassigns from the pool after expiry', async () => {
    const { ctx, parent, gateway, publish, propose, goStep, readSession } = await routingHost(true, false, true)
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    try {
      const first = await publish('first', parent)
      const second = await publish('second', parent)
      gateway.pushCompletions(limited())
      expect((await (await goStep(first)).run()).at(-1)).toMatchObject({ reason: { kind: 'error', failure: { code: 'RATE_LIMIT' } } })
      gateway.pushCompletions(limited())
      expect((await (await goStep(second)).run()).at(-1)).toMatchObject({ reason: { kind: 'error', failure: { code: 'RATE_LIMIT' } } })

      const third = await publish('third', parent)
      const signal = new AbortController().signal
      const proposal = await propose(third, signal)
      const attempt = async () => {
        const call = await ctx.llm.prepareCall(proposal, signal)
        return Array.fromAsync(call.stream(markAgentLoopRequest(requestOf({ ...call.config, sessionId: third.id, signal }))))
      }
      const before = gateway.headers.length
      const cooled = await attempt()
      expect(cooled.at(-1)).toMatchObject({ reason: { kind: 'error',
        failure: { code: 'RATE_LIMIT', providerRetryAfterMs: 20_000 } } })
      expect(gateway.headers).toHaveLength(before)
      expect(await readSession(third)).toEqual({ ref: 'KEY_A' })
      expect(gateway.headers.filter(header => header.authorization).map(header => header.authorization))
        .toEqual(['Bearer fixture-B', 'Bearer fixture-C'])

      clock.mockReturnValue(now + 21_000)
      gateway.pushCompletions({ events: textEvents })
      expect((await attempt()).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
      expect(await readSession(third)).toMatchObject({ ref: 'KEY_B' })
      expect(gateway.headers.filter(header => header.authorization).map(header => header.authorization))
        .toEqual(['Bearer fixture-B', 'Bearer fixture-C', 'Bearer fixture-B'])
    } finally { clock.mockRestore() }
  })

  it('uses the default route while the pool is not ready and enters the pool once it is', async () => {
    const { parent, gateway, publish, goStep, readSession, setConfig } = await routingHost(true, false, true, undefined, {
      accounts: [{ ...accountRows[0]! }],
    })
    const first = await publish('first', parent)
    gateway.pushCompletions({ events: textEvents })
    expect((await (await goStep(first)).run()).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
    expect(await readSession(first)).toEqual({ ref: 'KEY_A' })
    expect(gateway.headers.at(-1)?.authorization).toBe('Bearer fixture-A')

    setConfig({ accounts: [accountRows[0]!, accountRows[1]!] })
    const second = await publish('second', parent)
    gateway.pushCompletions({ events: textEvents })
    expect((await (await goStep(second)).run()).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
    expect(await readSession(second)).toEqual({ ref: 'KEY_B' })
    expect(gateway.headers.at(-1)?.authorization).toBe('Bearer fixture-B')
  })

  it('uses the default route when no pool account participates and enters the pool after opt-in', async () => {
    const inactive = [accountRows[0]!, accountRows[1]!].map(account => ({ ...account, participateInSubagentPool: false }))
    const { parent, gateway, publish, goStep, readSession, setConfig } = await routingHost(true, false, true, undefined, {
      accounts: inactive,
    })
    const first = await publish('first', parent)
    gateway.pushCompletions({ events: textEvents })
    expect((await (await goStep(first)).run()).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
    expect(await readSession(first)).toEqual({ ref: 'KEY_A' })
    expect(gateway.headers.at(-1)?.authorization).toBe('Bearer fixture-A')

    setConfig({ accounts: [accountRows[0]!, accountRows[1]!] })
    const second = await publish('second', parent)
    gateway.pushCompletions({ events: textEvents })
    expect((await (await goStep(second)).run()).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
    expect(await readSession(second)).toEqual({ ref: 'KEY_B' })
    expect(gateway.headers.at(-1)?.authorization).toBe('Bearer fixture-B')
  })


  it('re-reads the pool at dispatch when a proposed step waits into another account cooldown', async () => {
    const { ctx, parent, gateway, publish, propose, goStep, readSession } = await routingHost(true, false, true)
    const target = await publish('target', parent)
    const signal = new AbortController().signal
    const proposal = await propose(target, signal)
    const first = await publish('first', parent)
    gateway.pushCompletions(limited())
    expect((await (await goStep(first)).run()).at(-1)).toMatchObject({ reason: { kind: 'error', failure: { code: 'RATE_LIMIT' } } })
    gateway.pushCompletions({ events: textEvents })
    const call = await ctx.llm.prepareCall(proposal, signal)
    expect((await Array.fromAsync(call.stream(markAgentLoopRequest(requestOf({ ...call.config, sessionId: target.id, signal }))))).at(-1))
      .toMatchObject({ reason: { kind: 'stop' } })
    expect(await readSession(target)).toMatchObject({ ref: 'KEY_C' })
    expect(gateway.headers.at(-1)?.authorization).toBe('Bearer fixture-C')
  })


  it('preserves the loop identity at the host stream seam and leaves auxiliary calls unmarked', async () => {
    const ctx = context()
    await ctx.plugin(LlmRuntime)
    const gateway = await mockGateway({ status: 200, body: listingBody(['deepseek-v4.1-flash']) })
    vi.stubEnv('OPENCODE_API_KEY', 'fixture-subagent-key')
    apply(ctx, configOf(gateway.url))
    const observed = vi.fn()
    ctx.on('llm/stream', (options, next) => {
      observed(isAgentLoopRequest(options), options.sessionId, options.purpose)
      return next()
    })

    const id = SessionId('child')
    const main = markAgentLoopRequest(requestOf({ sessionId: id }))
    const title = requestOf({ sessionId: id, purpose: 'session-title' })
    const compaction = requestOf({ sessionId: id, purpose: 'compaction' })
    for (const options of [main, title, compaction, requestOf()]) {
      gateway.pushCompletions({ events: textEvents })
      expect((await Array.fromAsync(ctx.llm.stream(options))).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
    }
    expect(observed.mock.calls).toEqual([
      [true, id, undefined], [false, id, 'session-title'], [false, id, 'compaction'], [false, undefined, undefined],
    ])
  })

  it('observes real scoped agent events only for fresh, locally owned Go model steps', async () => {
    const ctx = context()
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(SessionStore)
    const observe = vi.fn()
    const makeAgent = (id: string, parent?: Agent, kind: 'subagent' | 'fork' = 'subagent', seeded = false): Agent => {
      const session = ctx.sessions.prepare(SessionId(id), {
        ...(parent ? { meta: { ...(kind === 'subagent' ? { origin: kind } : {}), parentSession: parent.id, isSeeded: seeded } } : {}),
        ...(seeded ? { seed: [], inheritedEventCount: SessionLogOffset(0) } : {}),
      })
      return { id: session.id, session, ctx } as Agent
    }
    const publish = async (agent: Agent, owner?: Agent, source: SessionStartSource = 'startup') => {
      const detach = ctx.agents.enter(agent, owner)
      await ctx.agents.announce(agent, source)
      return detach
    }
    const request = (agent: Agent, provider = 'dsh-opencode-go', signal = new AbortController().signal) =>
      agentEvents(ctx, agent).waterfall('agent/request', { turn: 1, step: 1, signal }, async () => ({ provider, model: 'test' }))

    const parent = makeAgent('parent')
    await publish(parent)
    const alreadyRunning = makeAgent('previous-mount', parent)
    await publish(alreadyRunning, parent)
    installSubagentRouting(ctx, observe)
    const child = makeAgent('child', parent, 'subagent', true)
    const disposeChild = await publish(child, parent)
    const fork = makeAgent('fork', parent, 'fork', true)
    const external = makeAgent('external-with-lineage', parent)
    const noId = { ...makeAgent('missing-id', parent), id: '' } as Agent
    await publish(fork, parent)
    await publish(external)
    await agentEvents(ctx, noId).serial('agent/created', { source: 'startup' })
    for (const source of ['resume', 'clear', 'compact'] as const) {
      const restored = makeAgent(source, parent)
      await publish(restored, parent, source)
      await request(restored)
    }
    for (const agent of [parent, alreadyRunning, fork, external, noId]) await request(agent)
    await request(child, 'dsh-opencode-free')
    await request(child, 'dsh-opencode-go', AbortSignal.abort())
    expect(observe).not.toHaveBeenCalled()

    const resolved = Promise.withResolvers<{ provider: string; model: string }>()
    const inWaterfall = agentEvents(ctx, child).waterfall('agent/request', { turn: 1, step: 1, signal: new AbortController().signal }, () => resolved.promise)
    expect(observe).not.toHaveBeenCalled()
    const proposal = { provider: 'dsh-opencode-go', model: 'test' }
    resolved.resolve(proposal)
    expect(await inWaterfall).toBe(proposal)
    expect(observe).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ agent: child, turn: 1, step: 1 }))

    disposeChild()
    const replacement = makeAgent('child', parent)
    await publish(replacement, parent, 'resume')
    await request(child)
    await request(replacement)
    expect(observe).toHaveBeenCalledTimes(1)
  })

  it('requires a locally written continuable descriptor on hosts with the projection contract', async () => {
    const ctx = context()
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(SessionStore)
    // DSH 0.2.2 keeps the older ownership predicate next to the projection
    // contract; the projection must win or an inherited descriptor would pass.
    Object.defineProperty(ctx.agents, 'isOwnedBy', { value: () => true, configurable: true })
    const observe = vi.fn()
    const identity = new Map<string, { mode: string; seq: number }>()
    ctx.provide('sessionProjections', {
      snapshot: (session: Agent['session'], keys: readonly string[]) => {
        expect(keys).toEqual(['subagent'])
        return { values: { subagent: identity.get(session.id) } }
      },
    } as never)
    installSubagentRouting(ctx, observe)
    const parentSession = ctx.sessions.create(SessionId('parent'))
    const makeAgent = (session: Agent['session']) => ({ id: session.id, session, ctx }) as Agent
    const parent = makeAgent(parentSession)
    ctx.agents.enter(parent, undefined)
    await ctx.agents.announce(parent, 'startup')

    async function child(id: string, descriptor: 'own' | 'inherited' | 'one-shot' | 'missing') {
      const first = parentSession.append('test/seed' as never, {} as never)
      const session = ctx.sessions.create(SessionId(id), {
        meta: { origin: 'subagent', parentSession: parent.id, isSeeded: true },
        seed: [{ ...first, seq: 0 }] as never, inheritedEventCount: SessionLogOffset(1),
      })
      const agent = makeAgent(session)
      ctx.agents.enter(agent, undefined)
      await ctx.agents.announce(agent, 'startup')
      if (descriptor === 'inherited') identity.set(id, { mode: 'continuable', seq: 0 })
      else if (descriptor !== 'missing') {
        const record = session.append('subagent/descriptor' as never, {} as never)
        identity.set(id, { mode: descriptor === 'own' ? 'continuable' : 'one-shot', seq: record.seq })
      }
      await agentEvents(ctx, agent).waterfall('agent/request', { turn: 1, step: 1, signal: new AbortController().signal },
        async () => ({ provider: 'dsh-opencode-go', model: 'test' }))
      return agent
    }
    await child('inherited', 'inherited')
    await child('one-shot', 'one-shot')
    await child('missing', 'missing')
    const local = await child('local', 'own')
    expect(observe).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ agent: local }))
  })

  it('forwards return(value) and throw(error) through the model-step iterator wrapper', async () => {
    const ctx = context()
    const steps = routeSubagentSteps(ctx)
    const options = markAgentLoopRequest(requestOf({ sessionId: SessionId('child'), signal: new AbortController().signal }))
    const downstream = {
      next: vi.fn(async () => ({ done: true as const, value: undefined })),
      return: vi.fn(async (value?: unknown) => {
        expect(steps.isModelStep(options)).toBe(true)
        return { done: true as const, value }
      }),
      throw: vi.fn(async (error?: unknown) => {
        expect(steps.isModelStep(options)).toBe(true)
        throw error
      }),
    }
    const iterable = ctx.waterfall(ctx as never, 'llm/stream', options,
      () => ({ [Symbol.asyncIterator]: () => downstream }) as AsyncIterable<StreamChunk>)
    const iterator = iterable[Symbol.asyncIterator]()
    await expect(iterator.return?.(42)).resolves.toEqual({ done: true, value: 42 })
    expect(downstream.return).toHaveBeenCalledWith(42)
    const failure = new Error('downstream failure')
    await expect(iterator.throw?.(failure)).rejects.toBe(failure)
    expect(downstream.throw).toHaveBeenCalledWith(failure)

    // A downstream iterator without throw still closes through return and
    // rethrows the original failure, with the model-step context intact.
    const fallback = {
      next: vi.fn(async () => ({ done: true as const, value: undefined })),
      return: vi.fn(async (value?: unknown) => {
        expect(steps.isModelStep(options)).toBe(true)
        return { done: true as const, value }
      }),
    }
    const closing = ctx.waterfall(ctx as never, 'llm/stream', options,
      () => ({ [Symbol.asyncIterator]: () => fallback }) as AsyncIterable<StreamChunk>)[Symbol.asyncIterator]()
    const fallbackFailure = new Error('fallback failure')
    await expect(closing.throw?.(fallbackFailure)).rejects.toBe(fallbackFailure)
    expect(fallback.return).toHaveBeenCalledTimes(1)
  })
})

describe("route lifecycle", () => {
  const HOST_IMAGE_PATH = '/host/.dsh/attachments/objects/aa/object'

  const MODEL_IMAGE_PATH = '/model/.dsh/attachments/objects/aa/object'

  async function waitForRoute(ctx: Context): Promise<void> {
    await expect.poll(() => ctx.llm.listProviders(), { timeout: 10_000 }).toContainEqual({ id: 'dsh-opencode-go', name: 'DSH OpenCode Go' })
  }

  class MappedFileSystem extends Service {
    constructor(ctx: Context) {
      super(ctx, 'fs')
    }

    processPathFromHostPath(hostPath: string): string | undefined {
      return hostPath === HOST_IMAGE_PATH ? MODEL_IMAGE_PATH : undefined
    }
  }

  afterEach(async () => {
    vi.unstubAllEnvs()
    await closeMockGateways()
  })

  class StubAdapter extends LlmAdapter {
    override async *stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
      throw new Error('stub')
    }
  }

  describe('llm-opencode-go plugin mount', () => {

    it('notifies the host picker when a disk-backed startup finishes refreshing metadata', async () => {
      const id = 'persisted-model'
      const gateway = await mockGateway({ status: 200, body: listingBody([id, 'new-model']) })
      const original = globalThis.fetch
      vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) => String(input) === `${gateway.url}/models`
        ? Promise.resolve(Response.json(modelsDocument({ [id]: modelEntry() }))) : original(input, init))
      await new OpencodeGoCatalog(gateway.url, 60_000, () => {}, () => {}).snapshot(true)
      const metadata = Promise.withResolvers<Response>()
      vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) => String(input) === `${gateway.url}/models`
        ? metadata.promise : original(input, init))
      vi.stubEnv('OPENCODE_API_KEY', 'test-key')
      const ctx = new Context()
      await ctx.plugin(LlmRuntime)
      apply(ctx, configOf(gateway.url))
      const updated = vi.fn()
      ctx.on('llm/adapters-updated', updated)
      try {
        expect((await ctx.llm.listModels('dsh-opencode-go')).map(model => model.id)).toEqual([id])
        expect(updated).not.toHaveBeenCalled()
        metadata.resolve(Response.json(modelsDocument({ [id]: modelEntry(), 'new-model': modelEntry() })))
        await expect.poll(() => updated.mock.calls.length).toBe(1)
        expect((await ctx.llm.listModels('dsh-opencode-go')).map(model => model.id)).toEqual([id, 'new-model'])
      } finally {
        metadata.resolve(Response.json(modelsDocument()))
        await ctx.fiber.dispose()
      }
    })

    it('releases both adapters and their Free transports when the plugin unloads', async () => {
      vi.stubEnv('OPENCODE_API_KEY', 'test-key')
      const gateway = await mockGateway({ status: 200, body: listingBody(fullLiveListing()) })
      const ctx = new Context()
      await ctx.plugin(LlmRuntime)
      const freeTransportDispose = vi.spyOn(FreeBunTransport.prototype, 'dispose')
      const transportDispose = vi.spyOn(ProxyTransport.prototype, 'dispose')
      try {
        apply(ctx, configOf(gateway.url, { freeEnabled: true }))
        await expect.poll(() => ctx.llm.listProviders().map(provider => provider.id).sort())
          .toEqual(['dsh-opencode-free', 'dsh-opencode-go'])

        await ctx.fiber.dispose()

        // Each adapter owns one Free transport (Bun workers and SOCKS tunnels).
        expect(freeTransportDispose).toHaveBeenCalledTimes(2)
        // The Host owns the shared ProxyTransport; the adapters must not
        // dispose a transport they did not create.
        expect(transportDispose).toHaveBeenCalledTimes(1)
      } finally {
        freeTransportDispose.mockRestore()
        transportDispose.mockRestore()
        await ctx.fiber.dispose()
      }
    })

    it('registers the route and answers model discovery from the live listing', async () => {
      const gateway = await mockGateway({ status: 200, body: listingBody(fullLiveListing()) })
      const ctx = new Context()
      await ctx.plugin(LlmRuntime)
      apply(ctx, configOf(gateway.url))

      const models = await ctx.llm.discoverModels('llm-opencode-go', { provider: 'dsh-opencode-go' })

      expect(models.map(model => model.id)).toContain('deepseek-v4.1-flash')
    })

    it('refuses discovery for endpoints that are not OpenCode zen/go', async () => {
      const ctx = new Context()
      await ctx.plugin(LlmRuntime)
      apply(ctx, configOf('https://opencode.ai/zen/go/v1'))

      await expect(ctx.llm.discoverModels('llm-opencode-go', { baseURL: 'https://gateway.example/v1' }))
        .rejects.toMatchObject({ code: 'DISCOVERY_UNSUPPORTED' })
      // A draft naming another provider with no endpoint at all is equally not ours.
      await expect(ctx.llm.discoverModels('llm-opencode-go', { provider: 'someone-else' }))
        .rejects.toMatchObject({ code: 'DISCOVERY_UNSUPPORTED' })
    })

    it('keeps discovery working when another adapter family owns the route', async () => {
      vi.stubEnv('OPENCODE_API_KEY', 'test-key')
      const gateway = await mockGateway({ status: 200, body: listingBody(fullLiveListing()) })
      const ctx = new Context()
      await ctx.plugin(LlmRuntime)
      ctx.llm.registerAdapter(['dsh-opencode-go'], new StubAdapter())

      // The conflicting registration is logged, not thrown, and discovery — whose
      // value does not depend on owning the route — still registers.
      apply(ctx, configOf(gateway.url))

      const models = await ctx.llm.discoverModels('llm-opencode-go', { provider: 'dsh-opencode-go' })
      expect(models.map(model => model.id)).toContain('deepseek-v4.1-flash')
    })

    it('keeps a duplicate mount loading when it already owns the discovery namespace', async () => {
      vi.stubEnv('OPENCODE_API_KEY', 'test-key')
      const gateway = await mockGateway({ status: 200, body: listingBody(fullLiveListing()) })
      const ctx = new Context()
      await ctx.plugin(LlmRuntime)
      apply(ctx, configOf(gateway.url))
      const errors: string[] = []
      ctx.logger.error = ((message: string) => { errors.push(message) }) as typeof ctx.logger.error

      // A second mount on the same context meets the first one's discovery
      // registration; the refusal must degrade the way the route's does instead
      // of failing the whole entry.
      apply(ctx, configOf(gateway.url))

      expect(errors.some(message => message.includes('not registering model discovery'))).toBe(true)
      const models = await ctx.llm.discoverModels('llm-opencode-go', { provider: 'dsh-opencode-go' })
      expect(models.map(model => model.id)).toContain('deepseek-v4.1-flash')
    })

    it('keeps private inference data on the gateway while fetching public model metadata', async () => {
      const apiKey = 'private-fixture-key'
      const prompt = 'private fixture conversation'
      const sessionId = 'private-fixture-session'
      vi.stubEnv('OPENCODE_API_KEY', apiKey)
      const gateway = await mockGateway({ status: 200, body: listingBody(fullLiveListing()) })
      gateway.pushCompletions({ events: textEvents })
      const fetch = globalThis.fetch
      const metadataRequests: Request[] = []
      const destinations: string[] = []
      vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) => {
        const url = input instanceof Request ? input.url : String(input)
        destinations.push(url)
        if (url === `${gateway.url}/models`) metadataRequests.push(new Request(input, init))
        return fetch(input, init)
      })
      const ctx = new Context()
      await ctx.plugin(LlmRuntime)
      try {
        apply(ctx, configOf(gateway.url))
        const chunks: StreamChunk[] = []
        for await (const chunk of ctx.llm.stream({
          provider: 'dsh-opencode-go', model: 'deepseek-v4.1-flash', sessionId: sessionId as never,
          messages: [createUserMessage({ content: [{ type: 'text', text: prompt }], source: { kind: 'plugin', plugin: 'test' } })],
        })) chunks.push(chunk)
        expect(chunks).toContainEqual(expect.objectContaining({ type: 'text-delta', text: 'hello' }))
        expect(gateway.headers.at(-1)?.authorization).toBe(`Bearer ${apiKey}`)
        expect(JSON.stringify(gateway.bodies)).toContain(prompt)
        expect(metadataRequests.length).toBeGreaterThan(0)
        for (const request of metadataRequests) {
          expect(request.method).toBe('GET')
          expect(request.body).toBeNull()
          expect(request.headers.get('authorization')).toBeNull()
          expect(request.headers.get('cookie')).toBeNull()
          expect(request.headers.get('x-opencode-session')).toBeNull()
          const publicRequest = JSON.stringify([request.url, [...request.headers]])
          for (const privateValue of [apiKey, prompt, sessionId]) expect(publicRequest).not.toContain(privateValue)
        }
        expect(destinations.every(url => url === `${gateway.url}/models` || url.startsWith(`${gateway.url}/`))).toBe(true)
      } finally { await ctx.fiber.dispose() }
    })

    it('streams through the mounted route, resolving the credential from the environment', async () => {
      vi.stubEnv('OPENCODE_API_KEY', 'test-key')
      const gateway = await mockGateway({ status: 200, body: listingBody(fullLiveListing()) })
      gateway.pushCompletions({ events: textEvents })
      const ctx = new Context()
      await ctx.plugin(LlmRuntime)
      // A trailing slash must not corrupt the derived listing path.
      apply(ctx, configOf(`${gateway.url}/`))

      const chunks: StreamChunk[] = []
      for await (const chunk of ctx.llm.stream({
        provider: 'dsh-opencode-go',
        model: 'deepseek-v4.1-flash',
        messages: [createUserMessage({
          content: [{ type: 'text', text: 'hi' }],
          source: { kind: 'plugin', plugin: 'test' },
        })],
        sessionId: 'mounted-session' as never,
      })) chunks.push(chunk)

      expect(gateway.paths).toEqual(['/models', '/chat/completions'])
      expect(gateway.headers[1]?.['x-opencode-session']).toBe('mounted-session')
      expect(chunks.find(chunk => chunk.type === 'finish')).toMatchObject({ reason: { kind: 'stop' } })
    })

    it('leaves thinking to the service when the picker is left on default', async () => {
      vi.stubEnv('OPENCODE_API_KEY', 'test-key')
      const gateway = await mockGateway({ status: 200, body: listingBody(fullLiveListing()) })
      gateway.pushCompletions({ events: textEvents })
      const ctx = new Context()
      await ctx.plugin(LlmRuntime)
      apply(ctx, configOf(gateway.url))

      // No `reasoningEffort`: this is the "Default" entry of the model picker.
      for await (const _chunk of ctx.llm.stream({
        provider: 'dsh-opencode-go',
        model: 'deepseek-v4.1-flash',
        messages: [createUserMessage({
          content: [{ type: 'text', text: 'hi' }],
          source: { kind: 'plugin', plugin: 'test' },
        })],
        sessionId: 'default-effort' as never,
      })) { /* drain the stream: only the request body is asserted */ }

      expect(gateway.bodies[0]).not.toHaveProperty('thinking')
      expect(gateway.bodies[0]).not.toHaveProperty('reasoning_effort')
    })

    it('refuses to call a model never confirmed by the gateway', async () => {
      vi.stubEnv('OPENCODE_API_KEY', 'test-key')
      const gateway = await mockGateway({ status: 503, body: {} })
      gateway.pushCompletions({ events: textEvents })
      const ctx = new Context()
      await ctx.plugin(LlmRuntime)
      apply(ctx, configOf(gateway.url))

      const chunks: StreamChunk[] = []
      for await (const chunk of ctx.llm.stream({
        provider: 'dsh-opencode-go',
        model: 'deepseek-v4.1-flash',
        messages: [createUserMessage({
          content: [{ type: 'text', text: 'hi' }],
          source: { kind: 'plugin', plugin: 'test' },
        })],
      })) chunks.push(chunk)

      expect(chunks.find(chunk => chunk.type === 'finish')).toMatchObject({ reason: { kind: 'error' } })
      expect(gateway.paths).toEqual(['/models'])
    })

    it('resolves the credential through the credentials seam when one is mounted', async () => {
      const gateway = await mockGateway({ status: 200, body: listingBody(fullLiveListing()) })
      gateway.pushCompletions({ events: textEvents })
      const ctx = new Context()
      await ctx.plugin(LlmRuntime)
      ctx.provide('credentials', {
        resolve: () => Promise.resolve({ value: 'seam-key', source: 'test' }),
        describe: () => Promise.resolve({ configured: true, writable: true }),
      } as never)
      apply(ctx, configOf(gateway.url))
      await waitForRoute(ctx)

      const chunks: StreamChunk[] = []
      for await (const chunk of ctx.llm.stream({
        provider: 'dsh-opencode-go',
        model: 'deepseek-v4.1-flash',
        messages: [createUserMessage({
          content: [{ type: 'text', text: 'hi' }],
          source: { kind: 'plugin', plugin: 'test' },
        })],
      })) chunks.push(chunk)

      expect(gateway.headers[1]?.authorization).toBe('Bearer seam-key')
      expect(chunks.find(chunk => chunk.type === 'finish')).toMatchObject({ reason: { kind: 'stop' } })
    })

    it('keeps unconfigured live ids visible with an explicit diagnostic', async () => {
      vi.stubEnv('OPENCODE_API_KEY', 'test-key')
      const gateway = await mockGateway({
        status: 200,
        body: { data: [...(listingBody(fullLiveListing()) as { data: unknown[] }).data, { id: 'mystery-model', ...modelEntry({ api: {} }) }] },
      })
      gateway.pushCompletions({ events: textEvents })
      const ctx = new Context()
      await ctx.plugin(LlmRuntime)
      apply(ctx, configOf(gateway.url))

      const models = await ctx.llm.discoverModels('llm-opencode-go', { provider: 'dsh-opencode-go' })
      expect(models.find(model => model.id === 'mystery-model')?.name).toContain('configuration unavailable')
      expect(models.map(model => model.id)).toContain('deepseek-v4.1-flash')
    })

    it('reports replay degradation through the mounted adapter', async () => {
      vi.stubEnv('OPENCODE_API_KEY', 'test-key')
      const gateway = await mockGateway({ status: 200, body: listingBody(fullLiveListing()) })
      gateway.pushCompletions({ events: textEvents })
      const warnings: string[] = []
      const ctx = new Context()
      await ctx.plugin(LlmRuntime)
      ctx.logger.warn = ((message: string) => {
        warnings.push(message)
      }) as typeof ctx.logger.warn
      apply(ctx, configOf(gateway.url))

      const chunks: StreamChunk[] = []
      for await (const chunk of ctx.llm.stream({
        provider: 'dsh-opencode-go',
        model: 'deepseek-v4.1-flash',
        messages: [
          createUserMessage({
            content: [{ type: 'text', text: 'hi' }],
            source: { kind: 'plugin', plugin: 'test' },
          }),
          {
            id: MessageId('m1'),
            role: 'assistant',
            content: [{ type: 'text', text: 'earlier answer' }],
            source: {
              kind: 'model',
              provider: 'dsh-opencode-go',
              model: 'deepseek-v4.1-flash',
              replayState: { kind: 'foreign-adapter' },
            },
          },
        ],
      })) chunks.push(chunk)

      expect(warnings.some(message => message.includes('unusable replay state'))).toBe(true)
      expect(chunks.find(chunk => chunk.type === 'finish')).toMatchObject({ reason: { kind: 'stop' } })
    })

    it('discovers by an OpenCode baseURL alone, without the route name', async () => {
      vi.stubEnv('OPENCODE_API_KEY', 'test-key')
      const gateway = await mockGateway({ status: 200, body: listingBody(fullLiveListing()) })
      const ctx = new Context()
      await ctx.plugin(LlmRuntime)
      apply(ctx, configOf(gateway.url))

      const models = await ctx.llm.discoverModels('llm-opencode-go', { baseURL: 'https://opencode.ai/zen/go/v1' })

      expect(models.map(model => model.id)).toContain('deepseek-v4.1-flash')
    })

    it('honors discovery cancellation while the shared catalog refresh continues', async () => {
      vi.stubEnv('OPENCODE_API_KEY', 'test-key')
      const gateway = await mockGateway({ status: 200, body: listingBody(fullLiveListing()) })
      const original = globalThis.fetch
      let modelsRequests = 0
      const metadata = Promise.withResolvers<Response>()
      vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) => {
        if (String(input) !== `${gateway.url}/models`) return original(input, init)
        modelsRequests += 1
        return modelsRequests === 1 ? metadata.promise : Promise.resolve(Response.json(listingBody(fullLiveListing())))
      })
      const ctx = new Context()
      await ctx.plugin(LlmRuntime)
      apply(ctx, configOf(gateway.url))
      try {
        const controller = new AbortController()
        const reason = new Error('caller cancelled discovery')
        const discovery = ctx.llm.discoverModels('llm-opencode-go', { provider: 'dsh-opencode-go' }, controller.signal)
        await vi.waitFor(() => expect(modelsRequests).toBe(1))
        controller.abort(reason)
        // The callback forwards the signal into the shared snapshot waiter, so
        // this caller settles with the catalog abort error instead of waiting
        // for the shared catalog refresh.
        const cancelled = await discovery.catch(error => error)
        expect(cancelled).toMatchObject({ code: 'ABORTED', message: expect.stringContaining('aborted by caller') })
        expect(cancelled.cause).toBe(reason)
        expect(modelsRequests).toBe(1)

        // An already-aborted caller never starts a catalog request at all.
        const preAborted = new AbortController()
        preAborted.abort(new Error('already cancelled discovery'))
        await expect(ctx.llm.discoverModels('llm-opencode-go', { provider: 'dsh-opencode-go' }, preAborted.signal))
          .rejects.toMatchObject({ code: 'ABORTED', message: expect.stringContaining('aborted by caller') })
        expect(modelsRequests).toBe(1)

        // The shared refresh itself was not aborted: a later discovery answers.
        metadata.resolve(Response.json(listingBody(fullLiveListing())))
        await expect.poll(async () => (await ctx.llm.discoverModels('llm-opencode-go', { provider: 'dsh-opencode-go' })).length)
          .toBeGreaterThan(0)
      } finally {
        await ctx.fiber.dispose()
      }
    })

    it('activates only Free until a usable credential enables Go', async () => {
      Reflect.deleteProperty(process.env, 'OPENCODE_API_KEY')
      const gateway = await mockGateway({ status: 200, body: listingBody(fullLiveListing()) })
      const ctx = new Context()
      await ctx.plugin(LlmRuntime)
      apply(ctx, configOf(gateway.url, { freeEnabled: true }))

      // No key anywhere: the route stays dormant so first-run onboarding never
      // mistakes it for a usable provider, and no request reaches the gateway.
      await new Promise(resolve => setTimeout(resolve, 200))
      expect(ctx.llm.listProviders()).toEqual([{ id: 'dsh-opencode-free', name: 'DSH OpenCode Free' }])
      expect(gateway.paths).toEqual([])
    })

    it.each([
      ['blank', '   \t\n  '],
      ['illegal-characters', 'bad\nkey'],
      ['non-ascii', 'sk-密钥'],
    ])('keeps Go dormant when the resolved API key is unusable (%s)', async (_label, invalidKey) => {
      vi.stubEnv('OPENCODE_API_KEY', invalidKey)
      const gateway = await mockGateway({ status: 200, body: listingBody(fullLiveListing()) })
      const ctx = new Context()
      await ctx.plugin(LlmRuntime)
      try {
        apply(ctx, configOf(gateway.url, { freeEnabled: true }))
        await new Promise(resolve => setTimeout(resolve, 200))
        expect(ctx.llm.listProviders()).toEqual([{ id: 'dsh-opencode-free', name: 'DSH OpenCode Free' }])
        expect(gateway.paths).toEqual([])
      } finally {
        await ctx.fiber.dispose()
      }
    })

    it('trims surrounding whitespace from a usable API key', async () => {
      vi.stubEnv('OPENCODE_API_KEY', '  padded-key\n')
      const gateway = await mockGateway({ status: 200, body: listingBody(fullLiveListing()) })
      gateway.pushCompletions({ events: textEvents })
      const ctx = new Context()
      await ctx.plugin(LlmRuntime)
      try {
        apply(ctx, configOf(gateway.url))
        const chunks: StreamChunk[] = []
        for await (const chunk of ctx.llm.stream({
          provider: 'dsh-opencode-go',
          model: 'deepseek-v4.1-flash',
          sessionId: 'trimmed-key-session' as never,
          messages: [createUserMessage({ content: [{ type: 'text', text: 'hi' }], source: { kind: 'plugin', plugin: 'test' } })],
        })) chunks.push(chunk)
        expect(chunks).toContainEqual(expect.objectContaining({ type: 'text-delta', text: 'hello' }))
        expect(gateway.headers.at(-1)?.authorization).toBe('Bearer padded-key')
      } finally {
        await ctx.fiber.dispose()
      }
    })

    it('converts image attachments for the multimodal model end to end', async () => {
      vi.stubEnv('OPENCODE_API_KEY', 'test-key')
      const gateway = await mockGateway({ status: 200, body: listingBody(fullLiveListing()) })
      gateway.pushCompletions({ events: textEvents })
      const attachmentId = AttachmentId(`sha256:${'a'.repeat(64)}`)
      const ref: ImageAttachmentRef = {
        attachmentId,
        mediaType: 'image/png',
        bytes: 1,
        width: 4096,
        height: 4096,
      }
      const readImageRequest = vi.fn((
        value: ImageAttachmentRef,
        _policy: ImageRequestTarget,
        _signal?: AbortSignal,
      ): Promise<RequestImageAttachment> => (
        Promise.resolve({
          variantId: ImageVariantId(`sha256:${'b'.repeat(64)}`),
          attachment: value,
          data: Uint8Array.of(1),
          mediaType: value.mediaType,
          bytes: 1,
          width: value.width,
          height: value.height,
          depth: 'uchar',
          space: 'srgb',
          hasAlpha: true,
        })
      ))

      class LateAttachmentStore extends AttachmentStore {
        readonly imageLimits: ImageAttachmentLimits = {
          maxImageBytes: 1,
          maxImagesPerMessage: 1,
          maxMessageImageBytes: 1,
          maxImagePixels: 1,
          maxImageDimension: 2000,
          mediaTypes: ['image/png'],
        }

        validateImage(_input: SaveImageAttachment): Promise<void> {
          return Promise.reject(new Error('not used'))
        }

        saveImage(_input: SaveImageAttachment): Promise<ImageAttachmentRef> {
          return Promise.reject(new Error('not used'))
        }

        readImage(_value: ImageAttachmentRef): Promise<StoredImageAttachment> {
          return Promise.reject(new Error('not used'))
        }

        override imageHostPath(_ref: ImageAttachmentRef): string {
          return HOST_IMAGE_PATH
        }

        override readImageRequest(
          value: ImageAttachmentRef,
          policy: ImageRequestTarget,
          signal?: AbortSignal,
        ): Promise<RequestImageAttachment> {
          return readImageRequest(value, policy, signal)
        }
      }

      const ctx = new Context()
      await ctx.plugin(LlmRuntime)
      apply(ctx, configOf(gateway.url))
      await ctx.plugin(LateAttachmentStore)
      await ctx.plugin(MappedFileSystem)

      const chunks: StreamChunk[] = []
      for await (const chunk of ctx.llm.stream({
        provider: 'dsh-opencode-go',
        model: 'deepseek-v4.1-flash',
        messages: [createUserMessage({
          content: [{ type: 'image', attachment: ref }],
          source: { kind: 'plugin', plugin: 'test' },
        })],
      })) chunks.push(chunk)

      expect(readImageRequest).toHaveBeenCalledWith(ref, {
        width: 2048,
        height: 2048,
        maxPixels: 2048 * 2048,
        maxBytes: 1024 * 1024,
        maxImageBytes: 1024 * 1024,
        imageTargetBytes: 1024 * 1024,
      }, expect.any(AbortSignal))
      expect(JSON.stringify(gateway.bodies[0])).toContain(MODEL_IMAGE_PATH)
      expect(chunks.find(chunk => chunk.type === 'finish')).toMatchObject({ reason: { kind: 'stop' } })
    })

    it('fails loud at load on an unusable baseURL', () => {
      const ctx = new Context()
      return expect(Promise.resolve().then(async () => {
        await ctx.plugin(LlmRuntime)
        apply(ctx, configOf('not-a-url'))
      })).rejects.toThrow(/baseURL "not-a-url" is not a valid URL/)
    })

    it.each([
      ['ftp://gateway.example/v1', /must be http or https/],
      ['https://gateway.example/v1?tenant=1', /must not carry a query or fragment/],
      ['https://gateway.example/v1#frag', /must not carry a query or fragment/],
    ])('refuses the unusable baseURL %s at load', (baseURL, message) => {
      const ctx = new Context()
      return expect(Promise.resolve().then(async () => {
        await ctx.plugin(LlmRuntime)
        apply(ctx, configOf(baseURL))
      })).rejects.toThrow(message)
    })

    it('refuses an empty selected apiKeyEnv instead of silently deregistering the route', async () => {
      const ctx = new Context()
      await ctx.plugin(LlmRuntime)
      // Composition layer: the schema pattern fails the load rather than letting
      // an empty reference match no account while the default credential works.
      expect(() => apply(ctx, { ...configOf('https://gateway.example/v1'), apiKeyEnv: '' })).toThrow(/match regexp/)
      // A live reference carries the field-level message.
      const config = { ...configOf('https://gateway.example/v1'), apiKeyEnv: '' }
      const live = Object.fromEntries(Object.keys(Config()).map(key => [key, { get: () => config[key as keyof typeof config] }])) as LiveConfig
      expect(() => apply(ctx, live)).toThrow(/apiKeyEnv "" must be an environment variable name/)
    })
  })
})

describe("Loader composition", () => {
  let root: string | undefined

  const contexts: Context[] = []

  const tempDirs: string[] = []

  afterEach(async () => {
    await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
    if (root !== undefined) await rm(root, { recursive: true, force: true })
    root = undefined
    await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
    await closeMockGateways()
    vi.unstubAllEnvs()
  })

  async function loadComposition(lines: readonly string[]): Promise<Context> {
    root = await mkdtemp(join(tmpdir(), 'dsh-opencode-go-loader-'))
    const configPath = join(root, 'cordis.yml')
    await writeFile(configPath, [...lines, ''].join('\n'))
    const ctx = new Context()
    contexts.push(ctx)
    ctx.baseUrl = pathToFileURL(root).href + '/'
    await ctx.plugin(Loader)
    ctx.loader.builtins.include = Include
    const modules = new Map<string, unknown>([
      ['@deepseek-ai/dsh-llm', LlmRuntime],
      ['@deepseek-ai/dsh-credentials-local', LocalCredentialProvider],
      ['dsh-opencode-go', OpencodeGo],
    ])
    ctx.loader.internal = {
      version: 'v2',
      async import(specifier: string) {
        if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
        return modules.get(specifier)
      },
    } as unknown as NonNullable<typeof ctx.loader.internal>
    await ctx.loader.create({
      name: 'cordis:include',
      config: { path: pathToFileURL(configPath).href },
    })
    await ctx.loader.await()
    const unloaded = [...ctx.loader.entries()]
      .filter(entry => entry.fiber === undefined && !entry.disabled)
      .map(entry => entry.options.name)
    expect(unloaded).toEqual([])
    return ctx
  }

  describe('llm-opencode-go through a real Loader composition', () => {
    it('loads profile entries with fields outside the plugin schema', async () => {
      vi.stubEnv('OPENCODE_API_KEY', 'loader-key')
      const gateway = await mockGateway({ status: 200, body: listingBody(fullLiveListing()) })
      const ctx = await loadComposition([
        "- name: '@deepseek-ai/dsh-llm'",
        "- name: 'dsh-opencode-go'",
        '  config:',
        `    baseURL: ${gateway.url}`,
        '    modelLimits:',
        '      deepseek-v4.1-flash:',
        '        contextWindow: 123456',
        // Schemastery preserves unknown profile fields without wrapping them
        // in volatile references. None of these values has a callable get().
        '    provider: dsh-opencode-go',
        '    legacyEnabled: true',
        '    legacyLimit: 42',
        '    legacyOption: null',
        '    legacyModels: []',
        '    legacySettings: { get: false }',
      ])

      await expect.poll(() => ctx.llm.listProviders())
        .toContainEqual({ id: 'dsh-opencode-go', name: 'DSH OpenCode Go' })
      expect((await ctx.llm.resolveModelInfo('dsh-opencode-go', 'deepseek-v4.1-flash')).context?.contextWindow)
        .toBe(123456)
      expect(gateway.paths).toEqual(['/models'])
    })

    it('serves the gateway catalog and routes a stream with the session header', async () => {
      vi.stubEnv('OPENCODE_API_KEY', 'loader-key')
      const gateway = await mockGateway({ status: 200, body: listingBody(fullLiveListing()) })
      gateway.pushCompletions({ events: textEvents })
      const ctx = await loadComposition([
        "- name: '@deepseek-ai/dsh-llm'",
        "- name: 'dsh-opencode-go'",
        '  config:',
        `    baseURL: ${gateway.url}`,
      ])

      await expect.poll(() => ctx.llm.listProviders(), { timeout: 10_000 })
        .toContainEqual({ id: 'dsh-opencode-go', name: 'DSH OpenCode Go' })
      // The supplemented model reaches the picker through the loaded row.
      await expect(ctx.llm.listModels('dsh-opencode-go')).resolves.toContainEqual(
        expect.objectContaining({ id: 'deepseek-v4.1-flash' }),
      )

      const chunks: StreamChunk[] = []
      for await (const chunk of ctx.llm.stream({
        provider: 'dsh-opencode-go',
        model: 'deepseek-v4.1-flash',
        messages: [createUserMessage({
          content: [{ type: 'text', text: 'hi' }],
          source: { kind: 'plugin', plugin: 'loader-test' },
        })],
        sessionId: 'loader-session' as never,
      })) chunks.push(chunk)

      expect(chunks.some(chunk => chunk.type === 'text-delta')).toBe(true)
      expect(gateway.paths).toEqual(['/models', '/chat/completions'])
      const request = gateway.headers[1]
      expect(request?.['x-opencode-session']).toBe('loader-session')
      expect(request?.['user-agent']).toBe(userAgent())
      expect(request?.authorization).toBe('Bearer loader-key')
    })

    it('registers the route when the credentials seam becomes active after the plugin', async () => {
      const gateway = await mockGateway({ status: 200, body: listingBody(fullLiveListing()) })
      const credDir = await mkdtemp(join(tmpdir(), 'dsh-opencode-go-cred-'))
      tempDirs.push(credDir)
      const credPath = join(credDir, '.credentials.yaml')
      await writeFile(credPath, 'version: 1\nrefs:\n  OPENCODE_API_KEY: loader-key\n', { mode: 0o600 })
      // The Loader starts every entry concurrently, and this plugin injects only
      // `llm`, so it applies before the credential provider finishes its
      // asynchronous document load. The stored key must still register the route
      // at boot, not only at the next credentials write.
      const ctx = await loadComposition([
        "- name: '@deepseek-ai/dsh-llm'",
        "- name: 'dsh-opencode-go'",
        '  config:',
        `    baseURL: ${gateway.url}`,
        "- name: '@deepseek-ai/dsh-credentials-local'",
        '  config:',
        `    path: ${credPath}`,
        '    watch: false',
      ])

      await expect.poll(() => ctx.llm.listProviders(), { timeout: 10_000 })
        .toContainEqual({ id: 'dsh-opencode-go', name: 'DSH OpenCode Go' })
    })
  })
})

describe('profile forms and live configuration', () => {
  it('keeps late credential checks from replacing the current pool state', async () => {
    const ctx = context()
    await ctx.plugin(LlmRuntime)
    await mountRemotes(ctx, false)
    const oldKey = Promise.withResolvers<{ value: string; source: string }>()
    let phase: 'checking' | 'rotated' | 'unreadable' = 'checking'
    const resolve = vi.fn(async (ref: string) => {
      if (ref === 'OPENCODE_API_KEY') return { value: 'shared-fixture-key', source: 'test' }
      if (phase === 'checking') return oldKey.promise
      if (phase === 'unreadable') throw new Error('Credential store unavailable')
      return { value: 'rotated-fixture-key', source: 'test' }
    })
    ctx.provide('credentials', { describe: async () => ({ configured: true }), resolve } as never)
    apply(ctx, configOf('https://gateway.invalid/v1', { accounts: [
      { id: 'a', name: 'Primary', apiKeyEnv: 'OPENCODE_API_KEY' },
      { id: 'b', name: 'Backup', apiKeyEnv: 'BACKUP_KEY', participateInSubagentPool: true },
    ] }))
    const pool = () => invokeRemote(ctx, { namespace: 'opencodeGoAccounts', method: 'readSubagentPool', args: {} })
    try {
      await expect.poll(() => resolve.mock.calls).toContainEqual(['BACKUP_KEY'])
      await expect.poll(pool).toMatchObject({ accounts: [{ state: 'configured' }, { state: 'unknown' }], ready: false })
      phase = 'rotated'
      ctx.emit('credentials/reference-updated', 'BACKUP_KEY')
      await expect.poll(pool).toMatchObject({ configuredCount: 2, eligibleRefs: ['BACKUP_KEY'], ready: true })
      oldKey.resolve({ value: 'shared-fixture-key', source: 'test' })
      await new Promise<void>(done => setImmediate(done))
      expect(await pool()).toMatchObject({ configuredCount: 2, ready: true })
      phase = 'unreadable'
      ctx.emit('credentials/reference-updated', 'BACKUP_KEY')
      // A transient read failure keeps the last verified state instead of
      // downgrading the pool to unknown.
      await expect.poll(() => resolve.mock.calls.filter(([ref]) => ref === 'BACKUP_KEY')).toHaveLength(4)
      expect(await pool()).toMatchObject({ accounts: [{ state: 'configured' }, { state: 'configured' }], ready: true })
      expect(ctx.llm.listProviders()).toContainEqual({ id: 'dsh-opencode-go', name: 'DSH OpenCode Go' })
    } finally { oldKey.resolve({ value: 'shared-fixture-key', source: 'test' }) }
  })

  it('keeps the Go route registered after replacing a single valid key', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody(['deepseek-v4.1-flash']) })
    const { ctx } = await profile(gateway.url)
    await expect.poll(() => ctx.llm.listProviders()).toContainEqual({ id: 'dsh-opencode-go', name: 'DSH OpenCode Go' })
    const pool = () => invokeRemote(ctx, { namespace: 'opencodeGoAccounts', method: 'readSubagentPool', args: {} })
    await expect(invokeRemote(ctx, {
      namespace: 'opencodeGoAccounts', method: 'execute',
      args: { command: { kind: 'replace-key', ref: 'OPENCODE_API_KEY', key: 'replacement-valid-key' } },
    })).resolves.toBe('applied')
    await new Promise<void>(done => setImmediate(done))
    await expect.poll(pool).toMatchObject({ accounts: [{ ref: 'OPENCODE_API_KEY', state: 'configured' }] })
    expect(ctx.llm.listProviders()).toContainEqual({ id: 'dsh-opencode-go', name: 'DSH OpenCode Go' })
  })


  it('only rereads new or invalidated credentials and keeps verified state across transient failures', async () => {
    const ctx = context()
    await ctx.plugin(LlmRuntime)
    await mountRemotes(ctx, false)
    let unreadable = false
    const keys = new Map([
      ['OPENCODE_API_KEY', 'primary-key-1'],
      ['BACKUP_KEY', 'backup-key-1'],
    ])
    const resolve = vi.fn(async (ref: string) => {
      if (unreadable && ref === 'BACKUP_KEY') throw new Error('Credential store unavailable')
      return { value: keys.get(ref)!, source: 'test' }
    })
    const describe = vi.fn(async () => ({ configured: true, writable: true }))
    ctx.provide('credentials', { describe, resolve } as never)
    apply(ctx, configOf('https://gateway.invalid/v1', { accounts: [
      { id: 'a', name: 'Primary', apiKeyEnv: 'OPENCODE_API_KEY' },
      { id: 'b', name: 'Backup', apiKeyEnv: 'BACKUP_KEY', participateInSubagentPool: true },
    ] }))
    const pool = () => invokeRemote(ctx, { namespace: 'opencodeGoAccounts', method: 'readSubagentPool', args: {} })
    await expect.poll(pool).toMatchObject({ configuredCount: 2, ready: true })
    describe.mockClear()
    resolve.mockClear()

    ctx.emit('loader/volatile-update', [['appearanceTheme']])
    await new Promise<void>(done => setImmediate(done))
    expect(describe).not.toHaveBeenCalled()
    expect(resolve).not.toHaveBeenCalled()

    unreadable = true
    ctx.emit('credentials/reference-updated', 'BACKUP_KEY')
    // A concurrent volatile update must neither drop the invalidated ref nor
    // re-read the already-verified primary account.
    ctx.emit('loader/volatile-update', [['appearanceTheme']])
    const backupReads = () => resolve.mock.calls.filter(([ref]) => ref === 'BACKUP_KEY').length
    await expect.poll(backupReads).toBe(2)
    expect(resolve.mock.calls.filter(([ref]) => ref === 'OPENCODE_API_KEY')).toHaveLength(0)
    expect(await pool()).toMatchObject({
      accounts: [{ state: 'configured' }, { state: 'configured' }], configuredCount: 2, ready: true,
    })

    // The failed invalidation stays queued and converges on the next sync.
    unreadable = false
    ctx.emit('loader/volatile-update', [['appearanceTheme']])
    await expect.poll(backupReads).toBe(3)
    expect(await pool()).toMatchObject({
      accounts: [{ state: 'configured' }, { state: 'configured' }], configuredCount: 2, ready: true,
    })

    // Two reference updates in flight together still publish both final states.
    // Both keys really change to the same new value, so a swallowed publish
    // would leave a distinct fingerprint and fail the duplicate assertion.
    keys.set('BACKUP_KEY', 'rotated-shared-key')
    keys.set('OPENCODE_API_KEY', 'rotated-shared-key')
    ctx.emit('credentials/reference-updated', 'BACKUP_KEY')
    ctx.emit('credentials/reference-updated', 'OPENCODE_API_KEY')
    await expect.poll(() => resolve.mock.calls.filter(([ref]) => ref === 'OPENCODE_API_KEY').length).toBeGreaterThan(0)
    await expect.poll(pool).toMatchObject({
      accounts: [{ state: 'configured' }, { state: 'configured', duplicateOf: 'OPENCODE_API_KEY' }],
      configuredCount: 1,
    })
    expect(ctx.llm.listProviders()).toContainEqual({ id: 'dsh-opencode-go', name: 'DSH OpenCode Go' })
  })

  it('defaults sidebar quota on and preserves an explicit false', () => {
    expect(DEFAULT_CONFIG).toMatchObject({ showSidebarQuota: true, showComposerQuota: true, sidebarEntry: false, usagePillStyle: 'badge', usagePillBorder: true })
    // An old profile omits the field: the new default shows the board.
    expect(normalizeConfig()).toMatchObject({ showSidebarQuota: true, showComposerQuota: true, usagePillStyle: 'badge', usagePillBorder: true })
    // A reader who explicitly turned it off stays off.
    expect(normalizeConfig({ showSidebarQuota: false })).toMatchObject({ showSidebarQuota: false })
    expect(normalizeConfig({ showComposerQuota: false })).toMatchObject({ showComposerQuota: false })
    expect(normalizeConfig({ showSidebarQuota: true, usagePillStyle: 'concentric', usagePillBorder: false }))
      .toMatchObject({ showSidebarQuota: true, usagePillStyle: 'concentric', usagePillBorder: false })
    expect(normalizeConfig({ showSidebarQuota: true, usagePillStyle: 'plain' as never }))
      .toMatchObject({ showSidebarQuota: true, usagePillStyle: 'badge', usagePillBorder: false })
    expect(DEFAULT_CONFIG).toMatchObject({ showSidebarQuota: true, usagePillStyle: 'badge', usagePillBorder: true })
    expect(() => normalizeConfig({ usagePillStyle: 'neon' as never })).toThrow()
    expect(() => normalizeConfig({ usagePillBorder: 'false' as never })).toThrow()
    expect(() => normalizeConfig({ showSidebarQuota: 'true' as never })).toThrow()
  })

  async function profile(baseURL: string) {
    const ctx = context()
    const secrets = new Map([['OPENCODE_API_KEY', 'profile-key']])
    ctx.provide('credentials', {
      resolve: async (ref: string) => secrets.has(ref) ? { value: secrets.get(ref), source: 'test' } : undefined,
      describe: async (ref: string) => ({ configured: secrets.has(ref), writable: true }),
      set: async (ref: string, value: string) => { secrets.set(ref, value); ctx.emit('credentials/reference-updated', ref) },
      unset: async (ref: string) => { secrets.delete(ref); ctx.emit('credentials/reference-updated', ref) },
    } as never)
    await ctx.plugin(Loader)
    await mountRemotes(ctx, false)
    ctx.loader.internal = { version: 'v2', import: async (name: string) => {
      if (name === 'runtime') return { default: LlmRuntime }
      if (name === 'opencode-go') return OpencodeGo
      throw new Error(`Unexpected test profile module ${name}`)
    } } as never
    await ctx.loader.create({ id: 'runtime', name: 'runtime' })
    const id = await ctx.loader.create({ id: 'opencode-go', name: 'opencode-go', config: { baseURL } })
    await ctx.loader.await()
    const entry = ctx.loader.resolve(id), fiber = entry.fiber!
    expect(fiber).toBeDefined()
    ctx.provide('profileContext', { home: process.env.DSH_HOME! } as never)
    // The persistence boundary delegates validation and hot updates to the real Loader.
    ctx.provide('configEditor', {
      entries: () => [entry],
      configuration: () => [{ entry, inherited: {}, override: structuredClone(entry.options.config) }],
      edit: async (_entry: unknown, change: (current: Record<string, unknown>, inherited: Record<string, unknown>) => unknown) => {
        const next = change(structuredClone(entry.options.config ?? {}), {})
        const validated = fiber.ctx.waterfall(fiber, 'internal/config', next, () => next)
        await entry.update({ config: validated as object })
      },
    } as never)
    await ctx.plugin(SettingsForms)
    await ctx.loader.await()
    const view = () => ctx.settings.describe().find(row => row.ns === 'opencode-go')!
    expect(view().autoGenerate).toBe(false)
    return { ctx, entry, fiber, view, secrets }
  }

  it('exposes one custom form and changes activation, model visibility and capacities without remounting', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody(['deepseek-v4.1-flash']) })
    const { ctx, entry, fiber, view } = await profile(gateway.url)
    await expect.poll(() => ctx.llm.listProviders()).toContainEqual({ id: 'dsh-opencode-go', name: 'DSH OpenCode Go' })
    expect((await ctx.llm.listModels('dsh-opencode-go')).map(model => model.id)).toEqual(['deepseek-v4.1-flash'])
    const before = view()
    await ctx.settings.update('opencode-go', { enabled: false }, before.revision)
    await expect.poll(() => ctx.llm.listProviders()).toEqual([])
    expect(entry.fiber).toBe(fiber)
    await ctx.settings.update('opencode-go', { enabled: true, modelVisibility: { 'deepseek-v4.1-flash': false } })
    await expect.poll(() => ctx.llm.listProviders()).toHaveLength(1)
    expect(await ctx.llm.listModels('dsh-opencode-go')).toEqual([])
    await ctx.settings.update('opencode-go', { modelVisibility: {}, modelLimits: { 'deepseek-v4.1-flash': { contextWindow: 123456, maxTokens: 2048 } } })
    const resolved = await ctx.llm.resolveModelInfo('dsh-opencode-go', 'deepseek-v4.1-flash')
    expect(resolved).toMatchObject({ context: { contextWindow: 123456 }, defaultMaxTokens: 2048 })
    await expect(ctx.settings.update('opencode-go', { proxyURL: 'ftp://bad-proxy' })).rejects.toThrow(/proxy/)
    await expect(ctx.settings.update('opencode-go', { maxImages: 0 })).rejects.toThrow()
    await expect(ctx.settings.update('opencode-go', { enabled: false }, before.revision)).rejects.toMatchObject({ code: 'SETTINGS_CONFLICT' })
    expect(view().value).toMatchObject({ enabled: true, proxyURL: '' })
    expect(entry.fiber).toBe(fiber)
    expect(gateway.modelListings).toBe(1)
  })

  it('warns once about an ignored configured thinking budget and keeps the model usable', async () => {
    const gateway = await mockGateway({ status: 200, body: modelsDocument({
      budgeted: modelEntry({ api: protocolEntry('messages'), limit: { context: 10_000, output: 5_000 },
        capabilities: { reasoning: { supported: true, toggle: true, budget: { min: 1024, max: 4096 } } } }),
    }) })
    const { ctx } = await profile(gateway.url)
    const warnings: string[] = []
    ctx.logger.warn = ((message: string) => { warnings.push(message) }) as typeof ctx.logger.warn
    const budgetWarnings = () => warnings.filter(message => message.includes('thinking budget'))

    await ctx.settings.update('opencode-go', { modelLimits: { budgeted: { thinkingBudgets: [60_000, 3000] } } })
    const resolved = await ctx.llm.resolveModelInfo('dsh-opencode-go', 'budgeted')
    expect(String(resolved.reasoning?.efforts.map(effort => effort.id))).not.toContain('budget:60000')
    await ctx.llm.resolveModelInfo('dsh-opencode-go', 'budgeted')

    // De-duplicated per (model, reason): one warning for the stale setting.
    expect(budgetWarnings()).toHaveLength(1)
    expect(budgetWarnings()[0]).toContain('budgeted')
    expect(budgetWarnings()[0]).toContain('60000')

    // A usable configuration is silent.
    await ctx.settings.update('opencode-go', { modelLimits: { budgeted: { thinkingBudgets: [3000] } } })
    await ctx.llm.resolveModelInfo('dsh-opencode-go', 'budgeted')
    expect(budgetWarnings()).toHaveLength(1)
  })

  it('persists quota placement and appearance through the live profile without remounting the provider', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody(['deepseek-v4.1-flash']) })
    const { ctx, entry, fiber, view } = await profile(gateway.url)
    expect(view().value).toMatchObject({ showSidebarQuota: true, usagePillStyle: 'badge', usagePillBorder: true })
    await ctx.settings.update('opencode-go', { showSidebarQuota: true, usagePillStyle: 'concentric', usagePillBorder: false }, view().revision)
    expect(view().value).toMatchObject({ showSidebarQuota: true, usagePillStyle: 'concentric', usagePillBorder: false })
    expect(entry.options.config).toMatchObject({ showSidebarQuota: true, usagePillStyle: 'concentric', usagePillBorder: false })
    expect(entry.fiber).toBe(fiber)
    for (const style of ['fill', 'bars', 'rings'] as const) {
      await ctx.settings.update('opencode-go', { usagePillStyle: style })
      expect(view().value).toMatchObject({ usagePillStyle: style, usagePillBorder: false })
    }
    await expect(ctx.settings.update('opencode-go', { usagePillStyle: 'neon' })).rejects.toThrow()
    await expect(ctx.settings.update('opencode-go', { usagePillBorder: 'false' })).rejects.toThrow()
    await expect(ctx.settings.update('opencode-go', { showSidebarQuota: 'true' })).rejects.toThrow()
    expect(view().value).toMatchObject({ showSidebarQuota: true, usagePillStyle: 'rings', usagePillBorder: false })
    await ctx.settings.update('opencode-go', { showSidebarQuota: false, usagePillStyle: 'badge', usagePillBorder: true })
    expect(view().value).toMatchObject({ showSidebarQuota: false, usagePillStyle: 'badge', usagePillBorder: true })
    expect(entry.fiber).toBe(fiber)
  })

  it('publishes duplicate and eligible rows after adding or rotating credentials through the RPC', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody(['deepseek-v4.1-flash']) })
    const { ctx, entry, view, secrets } = await profile(gateway.url)
    const command = (command: unknown) => invokeRemote(ctx, { namespace: 'opencodeGoAccounts', method: 'execute', args: { command } })
    const pool = () => invokeRemote(ctx, { namespace: 'opencodeGoAccounts', method: 'readSubagentPool', args: {} })
    const first = 'OPENCODE_API_KEY'
    const ref = 'DSH_OPENCODE_GO_ACCOUNT_' + 'A'.repeat(32)
    expect(entry.options.config).toEqual({ baseURL: gateway.url })
    await expect.poll(pool).toMatchObject({ configuredCount: 1, eligibleRefs: [], ready: false })
    expect(await command({ kind: 'add', id: 'a'.repeat(32), name: 'Backup', key: 'profile-key' })).toBe('applied')
    await expect.poll(pool).toEqual({ accounts: [
      { ref: first, state: 'configured' }, { ref, state: 'configured', duplicateOf: first },
    ], configuredCount: 1, eligibleRefs: [], ready: false })
    expect(await command({ kind: 'set-subagent-pool-participation', ref, value: true })).toBe('rejected')
    expect(await command({ kind: 'replace-key', ref, key: 'different-fixture-key' })).toBe('applied')
    await expect.poll(pool).toMatchObject({ configuredCount: 2, eligibleRefs: [], ready: false })
    expect(await command({ kind: 'set-subagent-pool-participation', ref: first, value: true })).toBe('applied')
    expect(await command({ kind: 'set-subagent-pool-participation', ref, value: true })).toBe('applied')
    expect(await command({ kind: 'set-exclude-default-from-subagent-pool', value: true })).toBe('applied')
    expect(await command({ kind: 'set-auto-assign-subagents', value: true })).toBe('applied')
    expect(view().value).toMatchObject({ autoSwitch: false, autoAssignSubagents: true })
    await expect.poll(pool).toMatchObject({ configuredCount: 2, eligibleRefs: [ref], ready: true })
    expect(await command({ kind: 'move', ref, toIndex: 0 })).toBe('applied')
    await expect.poll(pool).toMatchObject({ eligibleRefs: [first], ready: true })
    expect(await command({ kind: 'rename', ref, name: 'Renamed' })).toBe('applied')
    expect(await command({ kind: 'set-plan', ref, plan: 'go-plus' })).toBe('applied')
    expect(await command({ kind: 'replace-key', ref, key: 'profile-key' })).toBe('applied')
    await expect.poll(pool).toMatchObject({ configuredCount: 1, eligibleRefs: [], ready: false,
      accounts: [{ ref }, { ref: first, duplicateOf: ref }] })
    expect(view().value).toMatchObject({ autoAssignSubagents: true, accounts: [{ participateInSubagentPool: true }, { participateInSubagentPool: true }] })
    expect(JSON.stringify([view(), await pool()])).not.toMatch(/profile-key|different-fixture-key|[0-9a-f]{64}/)
    expect(await command({ kind: 'remove', ref })).toBe('applied')
    expect(secrets.has(ref)).toBe(false)
    await expect.poll(pool).toMatchObject({ accounts: [{ ref: first, state: 'configured' }], configuredCount: 1, eligibleRefs: [], ready: false })
  })

  it('runs account commands through current RPC and forms, keeping secrets outside the configuration document', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody(['deepseek-v4.1-flash']) })
    const { ctx, entry, fiber, view, secrets } = await profile(gateway.url)
    const command = (command: unknown) => invokeRemote(ctx, { namespace: 'opencodeGoAccounts', method: 'execute', args: { command } })
    expect(await command({ kind: 'add', id: 'a'.repeat(32), name: 'Backup', key: 'backup-fixture-key' })).toBe('applied')
    const ref = 'DSH_OPENCODE_GO_ACCOUNT_' + 'A'.repeat(32)
    expect(secrets.get(ref)).toBe('backup-fixture-key')
    expect(await command({ kind: 'select', ref })).toBe('applied')
    expect(view().value).toMatchObject({ apiKeyEnv: ref, accounts: [expect.objectContaining({ name: 'Backup' }), expect.objectContaining({ apiKeyEnv: 'OPENCODE_API_KEY' })] })
    expect(JSON.stringify([view(), entry.options.config])).not.toContain('backup-fixture-key')
    expect(await command({ kind: 'replace-key', ref, key: 'rotated-fixture-key' })).toBe('applied')
    expect(await command({ kind: 'remove', ref })).toBe('applied')
    expect(secrets.has(ref)).toBe(false)
    expect(view().value).toMatchObject({ apiKeyEnv: 'OPENCODE_API_KEY' })
    expect(entry.fiber).toBe(fiber)
    await expect(command({ kind: 'select', ref: 'invalid reference' })).rejects.toMatchObject({ code: 'gateway/input-invalid' })
  })

  it('reads and switches a session account through the real owner RPC without rewriting the profile', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody(['deepseek-v4.1-flash']) })
    const { ctx, view } = await profile(gateway.url)
    const call = (method: string, args: Record<string, unknown>) =>
      invokeRemote(ctx, { namespace: 'opencodeGoAccounts', method, args })
    await expect(call('execute', { command: { kind: 'add', id: 'a'.repeat(32), name: 'Backup', key: 'backup-fixture-key' } }))
      .resolves.toBe('applied')
    const ref = 'DSH_OPENCODE_GO_ACCOUNT_' + 'A'.repeat(32)
    const initial = view()
    await expect(call('readSession', { sessionId: 'first' })).resolves.toEqual({ ref: 'OPENCODE_API_KEY' })
    await expect(call('selectSession', { sessionId: 'first', ref })).resolves.toEqual({ ref })
    await expect(call('readSession', { sessionId: 'first' })).resolves.toEqual({ ref })
    await expect(call('readSession', { sessionId: 'new-chat' })).resolves.toEqual({ ref: 'OPENCODE_API_KEY' })
    expect(view()).toMatchObject({ value: initial.value, revision: initial.revision })
  })

  it('preserves prepared model capacities on the same gateway and rejects dispatch across a gateway change', async () => {
    const first = await mockGateway({ status: 200, body: listingBody(['deepseek-v4.1-flash']) })
    const second = await mockGateway({ status: 200, body: listingBody(['deepseek-v4.1-flash']) })
    const { ctx, entry, fiber } = await profile(first.url)
    const adapter = new OpencodeGo.OpencodeGoAdapter({ config: () => OpencodeGo.PlainConfig(ctx.settings.describe()[0]!.value), resolveApiKey: async config => config.apiKeyEnv })
    try {
      await ctx.settings.update('opencode-go', { modelLimits: { 'deepseek-v4.1-flash': { maxTokens: 1024 } } })
      const prepared = await adapter.prepareCall('dsh-opencode-go', 'deepseek-v4.1-flash')
      const options = requestOf()
      first.pushCompletions({ events: textEvents })
      await ctx.settings.update('opencode-go', { modelLimits: { 'deepseek-v4.1-flash': { maxTokens: 1536 } } })
      await Array.fromAsync(prepared.stream(options))
      const stale = await adapter.prepareCall('dsh-opencode-go', 'deepseek-v4.1-flash')
      await ctx.settings.update('opencode-go', { baseURL: second.url, apiKeyEnv: 'SECOND_KEY', modelLimits: { 'deepseek-v4.1-flash': { maxTokens: 2048 } } })
      second.pushCompletions({ events: textEvents })
      await expect(Array.fromAsync(stale.stream(options))).rejects.toMatchObject({ code: 'INVALID_PREPARED_CALL' })
      expect(first.bodies).toHaveLength(1)
      for await (const _ of adapter.stream(options)) { /* drain */ }
      const allowance = (body: any) => body.max_tokens ?? body.max_completion_tokens
      expect(allowance(first.bodies[0])).toBe(1024)
      expect(allowance(second.bodies[0])).toBe(2048)
      expect(first.headers.at(-1)?.authorization).toBe('Bearer OPENCODE_API_KEY')
      expect(second.headers.at(-1)?.authorization).toBe('Bearer SECOND_KEY')
      expect(entry.fiber).toBe(fiber)
    } finally { await adapter.dispose() }
  })

  it('declares the current host baseline and retains both published entry exports', async () => {
    const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
    for (const version of ['0.2.1-rc.4', '0.2.0', '0.1.6']) expect(satisfies(version, pkg.engines.dsh, { includePrerelease: true })).toBe(false)
    for (const version of ['0.2.1-rc.5', '0.2.1', '0.3.0']) expect(satisfies(version, pkg.engines.dsh, { includePrerelease: true })).toBe(true)
    expect(satisfies('4.0.5', pkg.peerDependencies['@deepseek-ai/cordis'])).toBe(true)
    expect(satisfies('4.1.0', pkg.peerDependencies['@deepseek-ai/cordis'])).toBe(true)
    expect(satisfies('4.0.4', pkg.peerDependencies['@deepseek-ai/cordis'])).toBe(false)
    for (const entry of ['.', './client']) {
      expect(pkg.exports[entry]).toMatchObject({ types: expect.stringMatching(/\.d\.ts$/), default: expect.stringMatching(/\.js$/) })
      expect((await readFile(new URL('../' + pkg.exports[entry].default, import.meta.url))).byteLength).toBeGreaterThan(0)
    }
  })
})

describe("independent provider identity and durable continuation", () => {
  const route = 'dsh-opencode-go'

  class HostAdapter extends LlmAdapter {
    override providerInfo(provider: string) { return { id: provider, name: 'Host pi-ai' } }
    override async listModels(provider: string) { return [{ provider, id: 'host-model', name: 'Host model' }] }
    override async resolveModel(provider: string, id: string) { return { provider, id, name: 'Host model' } }
    override async *stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
      yield { type: 'text-delta', index: 0, text: 'host answer' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }

  const user = () => createUserMessage({ content: [{ type: 'text', text: 'hello' }], source: { kind: 'plugin', plugin: 'test' } })

  async function drain(ctx: Context, options: GenerateOptions): Promise<StreamChunk[]> {
    const chunks: StreamChunk[] = []
    for await (const chunk of ctx.llm.stream(options)) chunks.push(chunk)
    return chunks
  }

  afterEach(async () => {
    vi.unstubAllEnvs()
    await closeMockGateways()
  })

  it.each(['before', 'after'])('coexists with the host opencode-go route when mounted %s it', async order => {
    vi.stubEnv('OPENCODE_API_KEY', 'test-key')
    const gateway = await mockGateway({ status: 200, body: listingBody(['deepseek-v4.1-flash']) })
    gateway.pushCompletions({ events: textEvents })
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    try {
      if (order === 'after') ctx.llm.registerAdapter(['opencode-go'], new HostAdapter())
      apply(ctx, configOf(gateway.url))
      if (order === 'before') ctx.llm.registerAdapter(['opencode-go'], new HostAdapter())
      expect(ctx.llm.listProviders()).toEqual(expect.arrayContaining([
        { id: 'opencode-go', name: 'Host pi-ai' }, { id: route, name: 'DSH OpenCode Go' },
      ]))
      expect(await ctx.llm.listModels('opencode-go')).toEqual([{ provider: 'opencode-go', id: 'host-model', name: 'Host model' }])
      expect(await ctx.llm.resolveModelInfo(route, 'deepseek-v4.1-flash')).toMatchObject({ provider: route })
      const host = await drain(ctx, { provider: 'opencode-go', model: 'host-model', messages: [user()] })
      expect(host).toContainEqual({ type: 'text-delta', index: 0, text: 'host answer' })
      const plugin = await drain(ctx, { provider: route, model: 'deepseek-v4.1-flash', messages: [user()], sessionId: 'isolated-route' as never })
      expect(plugin).toContainEqual({ type: 'text-delta', index: 0, text: 'hello' })
      expect(gateway.headers.at(-1)?.['x-opencode-session']).toBe('isolated-route')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('preserves OpenCode reasoning replay across the DSH route and SDK provider identities', async () => {
    vi.stubEnv('OPENCODE_API_KEY', 'test-key')
    const gateway = await mockGateway({ status: 200, body: listingBody(['glm-5.3']) })
    gateway.pushCompletions({ events: [
      '{"choices":[{"delta":{"role":"assistant","reasoning":"think"},"index":0,"finish_reason":null}]}',
      '{"choices":[{"delta":{"content":"answer"},"index":0,"finish_reason":null}]}',
      '{"choices":[{"delta":{},"index":0,"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":1}}', '[DONE]',
    ] })
    gateway.pushCompletions({ events: textEvents })
    gateway.pushCompletions({ events: textEvents })
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    try {
      apply(ctx, configOf(gateway.url))
      const request = { provider: route, model: 'glm-5.3', messages: [user()] }
      const chunks = await drain(ctx, request)
      const finish = chunks.find(chunk => chunk.type === 'finish')
      expect(finish?.replayState).toMatchObject({
        response: { provider: route, sdkProvider: 'opencode-go' },
        blocks: expect.arrayContaining([{ type: 'reasoning', thinkingSignature: 'reasoning_content' }]),
      })
      const assistant = createMessage({ role: 'assistant',
        content: chunks.filter(chunk => chunk.type === 'block-end').map(chunk => chunk.block),
        source: { kind: 'model', provider: route, model: request.model, replayState: finish?.replayState },
      })
      const restored = JSON.parse(JSON.stringify(assistant))
      await drain(ctx, { ...request, messages: [...request.messages, restored, user()] })
      const body = gateway.bodies[1] as { messages: { role: string; reasoning_content?: string; content?: string }[] }
      expect(body.messages.find(message => message.role === 'assistant')).toMatchObject({ reasoning_content: 'think', content: 'answer' })

      // Switching an old session to the new route still carries its durable text.
      restored.source.provider = 'opencode-go'
      restored.source.replayState.response.provider = 'opencode-go'
      delete restored.source.replayState.response.sdkProvider
      await drain(ctx, { ...request, messages: [...request.messages, restored, user()] })
      const migrated = gateway.bodies[2] as { messages: { role: string; content?: string }[] }
      expect(migrated.messages.find(message => message.role === 'assistant')?.content).toContain('answer')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it.each(['minimax-m3', 'claude-haiku-5-5'])('preserves signed %s thinking across a returned model alias and JSON-restored continuation', async modelId => {
    vi.stubEnv('OPENCODE_API_KEY', 'test-key')
    const gateway = await mockGateway({ status: 200, body: listingBody([modelId, 'union-alpha']) })
    const events = [
      { type: 'message_start', message: { id: 'msg_alias', type: 'message', role: 'assistant', model: `${modelId}-reported-alias`,
        content: [], stop_reason: null, usage: { input_tokens: 3, output_tokens: 0 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'signed thought' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'fixture-signature' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'answer' } },
      { type: 'content_block_stop', index: 1 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 2 } },
      { type: 'message_stop' },
    ].map(event => JSON.stringify(event))
    for (let i = 0; i < 3; i++) gateway.pushCompletions({ events, namedEvents: true })
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    try {
      apply(ctx, configOf(`${gateway.url}/v1`))
      const request = { provider: route, model: modelId, messages: [user()], reasoningEffort: ReasoningEffortId('high') }
      const chunks = await drain(ctx, request)
      const finish = chunks.find(chunk => chunk.type === 'finish')
      expect(finish).toMatchObject({ reason: { kind: 'stop' }, replayState: { response: {
        model: request.model, responseModel: `${modelId}-reported-alias`, provider: route, sdkProvider: 'opencode-go',
      } } })
      const restored = JSON.parse(JSON.stringify(createMessage({ role: 'assistant',
        content: chunks.filter(chunk => chunk.type === 'block-end').map(chunk => chunk.block),
        source: { kind: 'model', provider: route, model: request.model, replayState: finish?.replayState },
      })))
      const messages = [...request.messages, restored, user()]
      await drain(ctx, { ...request, messages })
      const assistant = (gateway.bodies[1] as { messages: { role: string; content: unknown[] }[] }).messages.find(m => m.role === 'assistant')
      expect(assistant?.content).toContainEqual({ type: 'thinking', thinking: 'signed thought', signature: 'fixture-signature' })

      // A real model switch must still strip signatures that belong to the previous model.
      await drain(ctx, { provider: route, model: 'union-alpha', messages })
      expect(JSON.stringify(gateway.bodies[2])).not.toContain('fixture-signature')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('re-captures the Go retry policy when live settings update without a restart', async () => {
    vi.stubEnv('OPENCODE_API_KEY', 'test-key')
    let livePolicy: OpencodeGo.OpencodeGoConfig['retryPolicy'] = {
      mode: 'normal',
      maxRetries: 5,
      retryableCodes: ['EMPTY_RESPONSE', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT'],
      backoff: { initialDelayMs: 500, maxDelayMs: 30_000, jitterRatio: 0.1 },
    }
    const base = configOf('https://gateway.example/v1')
    const live = Config(base) as LiveConfig
    live.retryPolicy = { get: () => livePolicy }
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    try {
      apply(ctx, live)
      expect(ctx.llm.providerRetryPolicy(route)).toMatchObject({ mode: 'normal', maxRetries: 5, maxDelayMs: 30_000 })
      const updates: number[] = []
      ctx.on('llm/adapters-updated', () => { updates.push(ctx.llm.providerRetryPolicy(route).maxDelayMs) })

      livePolicy = { mode: 'always', backoff: { initialDelayMs: 500, maxDelayMs: 60_000, jitterRatio: 0.1 } }
      ctx.emit('loader/volatile-update', [['retryPolicy']])

      expect(ctx.llm.providerRetryPolicy(route)).toEqual({
        mode: 'always',
        initialDelayMs: 500,
        maxDelayMs: 60_000,
        jitterRatio: 0.1,
      })
      expect(updates).toEqual([60_000])
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('asks open pickers to reread the catalog when a tariff window flips, the multiplier switch or the active plan changes', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(Date.parse('2026-11-16T00:59:30Z')) // Monday: the peak schedule opens at 01:00 UTC
    vi.stubEnv('OPENCODE_API_KEY', 'test-key')
    // The listing comes from a stub, so nothing here depends on the network or on the real clock.
    const original = globalThis.fetch
    const listing = modelsDocument({ priced: pricedGoEntry() })
    vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) => String(input) === 'https://gateway.example/v1/models'
      ? Promise.resolve(Response.json(listing)) : original(input, init))
    const base = configOf('https://gateway.example/v1')
    const live = Config(base) as LiveConfig
    let showModelMultiplier = true
    let goPlan: OpencodeGo.OpencodeGoConfig['goPlan'] = 'go'
    live.showModelMultiplier = { get: () => showModelMultiplier }
    live.goPlan = { get: () => goPlan }
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    const stale = vi.fn()
    const refreshed = vi.fn()
    ctx.on('llm/models-updated', stale)
    ctx.on('llm/adapters-updated', refreshed)
    try {
      apply(ctx, live)
      expect((await ctx.llm.listModels('dsh-opencode-go')).map(model => model.id)).toEqual(['priced'])

      // 01:00 UTC: the badge published with that listing no longer holds.
      expect(stale).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(30_050)
      expect(stale).toHaveBeenCalledExactlyOnceWith('dsh-opencode-go')

      // A setting that changes the published badge is a picker refresh; an unrelated one is not.
      const before = refreshed.mock.calls.length
      ctx.emit('loader/volatile-update', [['streamIdleTimeoutMs']])
      expect(refreshed).toHaveBeenCalledTimes(before)
      showModelMultiplier = false
      ctx.emit('loader/volatile-update', [['showModelMultiplier']])
      expect(refreshed).toHaveBeenCalledTimes(before + 1)
      showModelMultiplier = true
      goPlan = 'go-plus'
      ctx.emit('loader/volatile-update', [['goPlan']])
      expect(refreshed).toHaveBeenCalledTimes(before + 2)
    } finally {
      await ctx.fiber.dispose()
    }
    // Unloaded: the window that closes at 04:00 UTC never reaches the pickers.
    await vi.advanceTimersByTimeAsync(3 * 60 * 60_000)
    expect(stale).toHaveBeenCalledTimes(1)
  })
})

describe('Models settings provider entry', () => {
  afterEach(async () => {
    vi.unstubAllEnvs()
    await closeMockGateways()
  })

  it('declares the route on the official configurable-provider directory', async () => {
    vi.stubEnv('OPENCODE_API_KEY', 'test-key')
    const gateway = await mockGateway({ status: 200, body: listingBody(['model-a']) })
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    try {
      apply(ctx, configOf(gateway.url))
      // The Models page lists this directory; the client card keys off
      // `settingsNs` and renders the jump into the plugin settings page.
      expect(ctx.llm.listConfigurableProviders()).toContainEqual(expect.objectContaining({
        provider: 'dsh-opencode-go',
        displayName: 'DSH OpenCode Go',
        settingsNs: 'opencode-go',
        settingsPath: [],
        declared: false,
        defaultBaseURL: 'https://opencode.ai/inference/go/v1',
      }))
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('withdraws the directory entry from the same runtime when the plugin unloads', async () => {
    vi.stubEnv('OPENCODE_API_KEY', 'test-key')
    const gateway = await mockGateway({ status: 200, body: listingBody(['model-a']) })
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    const llm = ctx.llm
    try {
      apply(ctx, configOf(gateway.url))
      expect(llm.listConfigurableProviders().some(entry => entry.provider === 'dsh-opencode-go')).toBe(true)
    } finally {
      await ctx.fiber.dispose()
    }
    // The context drops the service, but the same runtime withdraws its own entry.
    expect(llm.listConfigurableProviders().some(entry => entry.provider === 'dsh-opencode-go')).toBe(false)
  })

  it('keeps the first directory entry when the plugin is applied twice on the same context', async () => {
    vi.stubEnv('OPENCODE_API_KEY', 'test-key')
    const gateway = await mockGateway({ status: 200, body: listingBody(['model-a']) })
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    const errors: string[] = []
    try {
      apply(ctx, configOf(gateway.url))
      ctx.logger.error = ((message: string) => { errors.push(message) }) as typeof ctx.logger.error
      apply(ctx, configOf(gateway.url))
      expect(errors.some(message => message.includes('not declaring the Models provider entry') && message.includes('already declared'))).toBe(true)
      expect(ctx.llm.listConfigurableProviders().filter(entry => entry.provider === 'dsh-opencode-go')).toHaveLength(1)
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
