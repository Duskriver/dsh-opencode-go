import { afterEach, expect, it, vi, describe } from 'vitest'
import { Context, Service } from '@deepseek-ai/cordis'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import {
  createMessage,
  createUserMessage,
  isAgentLoopRequest,
  markAgentLoopRequest,
  LlmAdapter,
  ReasoningEffortId,
  type GenerateOptions,
  type StreamChunk,
  MessageId,
  userAgent,
} from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as OpencodeGo from '../../src/index.ts'
import { apply } from '../../src/index.ts'
import { autoEnableModelOps, CONSOLE_BASE_URL, DEFAULT_BASE_URL, parseGoModelCatalog } from '../../src/shared/contracts.ts'
import { configOf, context, mountRemotes, invokeRemote, requestOf } from '../support/host.ts'
import { createSession, mountSessions } from '../support/sessions.ts'
import { closeMockGateways, listingBody, mockGateway, textEvents, fullLiveListing } from '../support/gateway.ts'
import SettingsForms from '@deepseek-ai/dsh-settings'
import { readFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { satisfies } from 'semver'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import {
  AttachmentId,
  AttachmentStore,
  type ImageAttachmentLimits,
  type ImageAttachmentRef,
  type SaveImageAttachment,
  type StoredImageAttachment,
} from '@deepseek-ai/dsh-attachment'
import { Config, DEFAULT_CONFIG, type LiveConfig, type OpencodeGoConfig } from '../../src/host/config.ts'
import { OpencodeGoAdapter } from '../../src/host/llm/adapter.ts'
import { OpencodeGoCatalog } from '../../src/host/llm/catalog.ts'
import { ProxyTransport } from '../../src/host/transport.ts'
import { modelsDocument, modelEntry, pricedGoEntry, protocolEntry } from '../support/data.ts'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { LocalCredentialProvider } from '@deepseek-ai/dsh-credentials-local'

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

  it('balances eight sessions 3/3/2 without agent services and preserves cooldowns across preview changes', async () => {
    const ctx = context()
    await ctx.plugin(LlmRuntime)
    await mountRemotes(ctx, false)
    const gateway = await mockGateway({ status: 200, body: listingBody([requestOf().model]) })
    const accounts = ['A', 'B', 'C'].map(id => ({ id, name: id, apiKeyEnv: 'KEY_' + id }))
    for (const account of accounts) vi.stubEnv(account.apiKeyEnv, 'fixture-' + account.id)
    const config = configOf(gateway.url, { accounts, apiKeyEnv: 'KEY_C' })
    const live = Object.fromEntries(Object.keys(Config()).map(key =>
      [key, { get: () => config[key as keyof OpencodeGoConfig] }])) as LiveConfig
    apply(ctx, live)
    const pool = () => invokeRemote(ctx, { namespace: 'opencodeGoAccounts', method: 'readPool', args: {} })
    await expect.poll(pool).toMatchObject({ eligibleRefs: ['KEY_A', 'KEY_B', 'KEY_C'] })
    const prepare = () => ctx.llm.prepareCall({ provider: requestOf().provider, model: requestOf().model })
    const ids = [0, 1, 2, 3, 4, 5, 6, 7, 0]
    const calls = await Promise.all(ids.map(prepare))
    for (const _id of ids) gateway.pushCompletions({ events: textEvents })
    const results = await Promise.all(calls.map((call, i) => Array.fromAsync(call.stream(
      requestOf({ ...call.config, sessionId: SessionId(`pool-${ids[i]}`) }),
    ))))
    for (const chunks of results) expect(chunks.at(-1)).toMatchObject({ reason: { kind: 'stop' } })
    expect(await pool()).toMatchObject({ loads: [3, 3, 2].map(sessions => ({ inFlight: 0, sessions })) })
    expect(gateway.headers.filter(h => h['x-opencode-session'] === 'pool-0').map(h => h.authorization))
      .toEqual(['Bearer fixture-A', 'Bearer fixture-A'])

    gateway.pushCompletions({ status: 429, body: JSON.stringify({ error: { type: 'RateLimitError', message: 'denied' } }) })
    gateway.pushCompletions({ events: textEvents })
    expect((await Array.fromAsync(ctx.llm.stream(requestOf({ sessionId: SessionId('pool-0') })))).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
    expect(await pool()).toMatchObject({ coolingRefs: ['KEY_A'] })
    config.apiKeyEnv = 'KEY_A'
    ctx.emit('loader/volatile-update', [])
    expect(await pool()).toMatchObject({ coolingRefs: ['KEY_A'] })
  })

  it('exposes parent and subagent routes to the owner without leaking prompts or credentials', async () => {
    const ctx = context()
    await ctx.plugin(LlmRuntime)
    await mountRemotes(ctx, false)
    await mountSessions(ctx)
    const gateway = await mockGateway({ status: 200, body: listingBody([requestOf().model]) })
    const accounts = ['A', 'B'].map(id => ({ id, name: id, apiKeyEnv: 'KEY_' + id }))
    for (const account of accounts) vi.stubEnv(account.apiKeyEnv, 'fixture-' + account.id)
    apply(ctx, configOf(gateway.url, { accounts, apiKeyEnv: 'KEY_A', accountMode: 'smart' }))
    await waitForRoute(ctx)
    const parent = await createSession(ctx, SessionId('route-root'))
    const child = await createSession(ctx, SessionId('route-child'), {
      meta: { origin: 'subagent', parentSession: parent.id },
    })
    parent.append('session/title' as never, { title: 'My task', source: 'user', messageSeqs: [] } as never)
    for (const sessionId of [parent.id, child.id]) {
      gateway.pushCompletions({ events: textEvents })
      await Array.fromAsync(ctx.llm.stream(requestOf({ sessionId })))
    }
    const routes = await invokeRemote(ctx, { namespace: 'opencodeGoAccounts', method: 'readRoutes', args: {} })
    expect(routes).toMatchObject({ sessions: [
      { id: parent.id, title: 'My task', active: [], last: { model: requestOf().model } },
      { id: child.id, parent: parent.id, active: [], last: { model: requestOf().model } },
    ] })
    expect(JSON.stringify(routes)).not.toMatch(/fixture-|hello/)

    const nested = await createSession(ctx, SessionId('route-nested'), {
      meta: { origin: 'subagent', parentSession: child.id },
    })
    for (const id of ['A', 'B']) {
      await expect(invokeRemote(ctx, {
        namespace: 'opencodeGoAccounts', method: 'setRouteRule',
        args: { sessionId: parent.id, rule: { mode: 'lock', children: true, ref: 'KEY_' + id } },
      })).resolves.toBe('applied')
      for (const sessionId of [child.id, nested.id]) {
        gateway.pushCompletions({ events: textEvents })
        await Array.fromAsync(ctx.llm.stream(requestOf({ sessionId })))
        expect(gateway.headers.at(-1)?.authorization).toBe('Bearer fixture-' + id)
      }
    }
  })

  it('prefers Cordis use when both registration APIs exist', async () => {
    const ctx = context()
    await ctx.plugin(LlmRuntime)
    const use = vi.fn(ctx.plugin.bind(ctx))
    Object.defineProperty(ctx, 'use', { value: use, configurable: true })
    const gateway = await mockGateway({ status: 200, body: listingBody(['deepseek-v4.1-flash']) })
    vi.stubEnv('OPENCODE_API_KEY', 'fixture-cordis-use')
    apply(ctx, configOf(gateway.url))
    await waitForRoute(ctx)
    expect(use).toHaveBeenCalledTimes(5)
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

  class StubAdapter extends LlmAdapter {
    override async *stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
      throw new Error('stub')
    }
  }

  describe('llm-opencode-go plugin mount', () => {
    it('exposes only the DSH plugin contract and configuration helpers', () => {
      expect(Object.keys(OpencodeGo).sort()).toEqual([
        'Config', 'PlainConfig', 'NS', 'name', 'inject', 'apply', 'PROVIDER_ID', 'DISPLAY_NAME',
        'DEFAULT_BASE_URL', 'assertBaseURL', 'assertProxyURL',
      ].sort())
    })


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
      const routes = vi.fn()
      ctx.on('llm/models-updated', updated)
      ctx.on('llm/adapters-updated', routes)
      try {
        expect((await ctx.llm.listModels('dsh-opencode-go')).map(model => model.id)).toEqual([id])
        expect(updated).not.toHaveBeenCalled()
        metadata.resolve(Response.json(modelsDocument({ [id]: modelEntry(), 'new-model': modelEntry() })))
        await expect.poll(() => updated.mock.calls.length).toBe(1)
        expect(updated).toHaveBeenCalledWith('dsh-opencode-go')
        expect(routes).not.toHaveBeenCalled()
        expect((await ctx.llm.listModels('dsh-opencode-go')).map(model => model.id)).toEqual([id, 'new-model'])
      } finally {
        metadata.resolve(Response.json(modelsDocument()))
        await ctx.fiber.dispose()
      }
    })

    it('does not route an undeclared environment credential', async () => {
      vi.stubEnv('OPENCODE_API_KEY', 'should-not-be-used')
      const ctx = context()
      await ctx.plugin(LlmRuntime)
      apply(ctx, OpencodeGo.PlainConfig({ apiKeyEnv: 'OPENCODE_API_KEY' }))
      expect(ctx.llm.listProviders()).toEqual([])
    })

    it('releases the adapter and transport when the plugin unloads', async () => {
      vi.stubEnv('OPENCODE_API_KEY', 'test-key')
      const gateway = await mockGateway({ status: 200, body: listingBody(fullLiveListing()) })
      const ctx = new Context()
      await ctx.plugin(LlmRuntime)
      const transportDispose = vi.spyOn(ProxyTransport.prototype, 'dispose')
      try {
        apply(ctx, configOf(gateway.url))
        await expect.poll(() => ctx.llm.listProviders().map(provider => provider.id).sort())
          .toEqual(['dsh-opencode-go'])

        await ctx.fiber.dispose()

        expect(transportDispose).toHaveBeenCalledTimes(1)
      } finally {
        transportDispose.mockRestore()
        await ctx.fiber.dispose()
      }
    })

    it('registers model discovery from the live listing without polluting configurable providers', async () => {
      const gateway = await mockGateway({ status: 200, body: listingBody(fullLiveListing()) })
      const ctx = new Context()
      await ctx.plugin(LlmRuntime)
      apply(ctx, configOf(gateway.url))

      expect(ctx.llm.listConfigurableProviders()).toEqual([])
      const models = await ctx.llm.discoverModels('opencode-go', { provider: 'dsh-opencode-go' })

      expect(models.map(model => model.id)).toContain('deepseek-v4.1-flash')
    })

    it('refuses discovery for endpoints that are not OpenCode zen/go', async () => {
      const ctx = new Context()
      await ctx.plugin(LlmRuntime)
      apply(ctx, configOf('https://opencode.ai/zen/go/v1'))

      await expect(ctx.llm.discoverModels('opencode-go', { baseURL: 'https://gateway.example/v1' }))
        .rejects.toMatchObject({ code: 'DISCOVERY_UNSUPPORTED' })
      await expect(ctx.llm.discoverModels('opencode-go', { provider: 'someone-else' }))
        .rejects.toMatchObject({ code: 'DISCOVERY_UNSUPPORTED' })
    })

    it('keeps discovery working when another adapter family owns the route', async () => {
      vi.stubEnv('OPENCODE_API_KEY', 'test-key')
      const gateway = await mockGateway({ status: 200, body: listingBody(fullLiveListing()) })
      const ctx = new Context()
      await ctx.plugin(LlmRuntime)
      ctx.llm.registerAdapter(['dsh-opencode-go'], new StubAdapter())

      apply(ctx, configOf(gateway.url))

      const models = await ctx.llm.discoverModels('opencode-go', { provider: 'dsh-opencode-go' })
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

      apply(ctx, configOf(gateway.url))

      expect(errors.some(message => message.includes('not registering model discovery'))).toBe(true)
      const models = await ctx.llm.discoverModels('opencode-go', { provider: 'dsh-opencode-go' })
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

      for await (const _chunk of ctx.llm.stream({
        provider: 'dsh-opencode-go',
        model: 'deepseek-v4.1-flash',
        messages: [createUserMessage({
          content: [{ type: 'text', text: 'hi' }],
          source: { kind: 'plugin', plugin: 'test' },
        })],
        sessionId: 'default-effort' as never,
      })) {}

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

      const models = await ctx.llm.discoverModels('opencode-go', { provider: 'dsh-opencode-go' })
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

    it.each(['https://opencode.ai/zen/go/v1', 'https://opencode.ai/inference/v1'])('discovers by OpenCode URL %s alone', async baseURL => {
      vi.stubEnv('OPENCODE_API_KEY', 'test-key')
      const gateway = await mockGateway({ status: 200, body: listingBody(fullLiveListing()) })
      const ctx = new Context()
      await ctx.plugin(LlmRuntime)
      apply(ctx, configOf(gateway.url))

      const models = await ctx.llm.discoverModels('opencode-go', { baseURL })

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
        const discovery = ctx.llm.discoverModels('opencode-go', { provider: 'dsh-opencode-go' }, controller.signal)
        await vi.waitFor(() => expect(modelsRequests).toBe(1))
        controller.abort(reason)
        const cancelled = await discovery.catch(error => error)
        expect(cancelled).toMatchObject({ code: 'ABORTED', message: expect.stringContaining('aborted by caller') })
        expect(cancelled.cause).toBe(reason)
        expect(modelsRequests).toBe(1)

        const preAborted = new AbortController()
        preAborted.abort(new Error('already cancelled discovery'))
        await expect(ctx.llm.discoverModels('opencode-go', { provider: 'dsh-opencode-go' }, preAborted.signal))
          .rejects.toMatchObject({ code: 'ABORTED', message: expect.stringContaining('aborted by caller') })
        expect(modelsRequests).toBe(1)

        metadata.resolve(Response.json(listingBody(fullLiveListing())))
        await expect.poll(async () => (await ctx.llm.discoverModels('opencode-go', { provider: 'dsh-opencode-go' })).length)
          .toBeGreaterThan(0)
      } finally {
        await ctx.fiber.dispose()
      }
    })

    it('keeps Go inactive until a usable credential is available', async () => {
      Reflect.deleteProperty(process.env, 'OPENCODE_API_KEY')
      const gateway = await mockGateway({ status: 200, body: listingBody(fullLiveListing()) })
      const ctx = new Context()
      await ctx.plugin(LlmRuntime)
      apply(ctx, configOf(gateway.url))

      await new Promise(resolve => setTimeout(resolve, 200))
      expect(ctx.llm.listProviders()).toEqual([])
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
        apply(ctx, configOf(gateway.url))
        await new Promise(resolve => setTimeout(resolve, 200))
        expect(ctx.llm.listProviders()).toEqual([])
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
        width: 1,
        height: 1,
      }
      const read = vi.fn(async (value: ImageAttachmentRef, _signal?: AbortSignal) => ({ ref: value, data: Uint8Array.of(1) }))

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

        readImage(value: ImageAttachmentRef, signal?: AbortSignal): Promise<StoredImageAttachment> {
          return read(value, signal)
        }

        override imageHostPath(_ref: ImageAttachmentRef): string {
          return HOST_IMAGE_PATH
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

      expect(read).toHaveBeenCalledWith(ref, expect.any(AbortSignal))
      expect(JSON.stringify(gateway.bodies[0])).toContain(MODEL_IMAGE_PATH)
      expect(chunks.find(chunk => chunk.type === 'finish')).toMatchObject({ reason: { kind: 'stop' } })
    })

    it('fails loud at load on an unusable baseURL', () => {
      const ctx = new Context()
      return expect(Promise.resolve().then(async () => {
        await ctx.plugin(LlmRuntime)
        apply(ctx, configOf('not-a-url'))
      })).rejects.toThrow(/baseURL "\[redacted URL\]" is not a valid URL/)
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
      expect(() => apply(ctx, { ...configOf('https://gateway.example/v1'), apiKeyEnv: '' })).toThrow(/match regexp/)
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
        '    accounts: [{ id: primary, name: Primary, apiKeyEnv: OPENCODE_API_KEY }]',
        '    modelLimits:',
        '      deepseek-v4.1-flash:',
        '        contextWindow: 123456',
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
        .toBe(262144)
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
        '    accounts: [{ id: primary, name: Primary, apiKeyEnv: OPENCODE_API_KEY }]',
      ])

      await expect.poll(() => ctx.llm.listProviders(), { timeout: 10_000 })
        .toContainEqual({ id: 'dsh-opencode-go', name: 'DSH OpenCode Go' })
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
      const ctx = await loadComposition([
        "- name: '@deepseek-ai/dsh-llm'",
        "- name: 'dsh-opencode-go'",
        '  config:',
        `    baseURL: ${gateway.url}`,
        '    accounts: [{ id: primary, name: Primary, apiKeyEnv: OPENCODE_API_KEY }]',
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
      { id: 'b', name: 'Backup', apiKeyEnv: 'BACKUP_KEY' },
    ] }))
    const pool = () => invokeRemote(ctx, { namespace: 'opencodeGoAccounts', method: 'readPool', args: {} })
    try {
      await expect.poll(() => resolve.mock.calls).toContainEqual(['BACKUP_KEY'])
      await expect.poll(pool).toMatchObject({ accounts: [{ state: 'configured' }, { state: 'unknown' }], ready: true })
      phase = 'rotated'
      ctx.emit('credentials/reference-updated', 'BACKUP_KEY')
      await expect.poll(pool).toMatchObject({ configuredCount: 2, eligibleRefs: ['OPENCODE_API_KEY', 'BACKUP_KEY'], ready: true })
      oldKey.resolve({ value: 'shared-fixture-key', source: 'test' })
      await new Promise<void>(done => setImmediate(done))
      expect(await pool()).toMatchObject({ configuredCount: 2, ready: true })
      phase = 'unreadable'
      ctx.emit('credentials/reference-updated', 'BACKUP_KEY')
      await expect.poll(() => resolve.mock.calls.filter(([ref]) => ref === 'BACKUP_KEY')).toHaveLength(3)
      expect(await pool()).toMatchObject({ accounts: [{ state: 'configured' }, { state: 'configured' }], ready: true })
      expect(ctx.llm.listProviders()).toContainEqual({ id: 'dsh-opencode-go', name: 'DSH OpenCode Go' })
    } finally { oldKey.resolve({ value: 'shared-fixture-key', source: 'test' }) }
  })

  it('keeps the Go route registered after replacing a single valid key', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody(['deepseek-v4.1-flash']) })
    const { ctx } = await profile(gateway.url)
    await expect.poll(() => ctx.llm.listProviders()).toContainEqual({ id: 'dsh-opencode-go', name: 'DSH OpenCode Go' })
    const pool = () => invokeRemote(ctx, { namespace: 'opencodeGoAccounts', method: 'readPool', args: {} })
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
      { id: 'b', name: 'Backup', apiKeyEnv: 'BACKUP_KEY' },
    ] }))
    const pool = () => invokeRemote(ctx, { namespace: 'opencodeGoAccounts', method: 'readPool', args: {} })
    await expect.poll(pool).toMatchObject({ configuredCount: 2, ready: true })
    describe.mockClear()
    resolve.mockClear()

    ctx.emit('loader/volatile-update', [['usagePanelStyle']])
    await new Promise<void>(done => setImmediate(done))
    expect(describe).not.toHaveBeenCalled()
    expect(resolve).not.toHaveBeenCalled()

    unreadable = true
    ctx.emit('credentials/reference-updated', 'BACKUP_KEY')
    ctx.emit('loader/volatile-update', [['usagePanelStyle']])
    const backupReads = () => resolve.mock.calls.filter(([ref]) => ref === 'BACKUP_KEY').length
    await expect.poll(backupReads).toBe(2)
    expect(resolve.mock.calls.filter(([ref]) => ref === 'OPENCODE_API_KEY')).toHaveLength(0)
    expect(await pool()).toMatchObject({
      accounts: [{ state: 'configured' }, { state: 'configured' }], configuredCount: 2, ready: true,
    })

    unreadable = false
    ctx.emit('loader/volatile-update', [['usagePanelStyle']])
    await expect.poll(backupReads).toBe(3)
    expect(await pool()).toMatchObject({
      accounts: [{ state: 'configured' }, { state: 'configured' }], configuredCount: 2, ready: true,
    })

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

  it('defaults sidebar quota off and preserves explicit choices', () => {
    expect(DEFAULT_CONFIG).toMatchObject({ showSidebarQuota: false, showComposerQuota: true, sidebarEntry: false, usagePillStyle: 'badge', usagePillBorder: true })
    expect(OpencodeGo.PlainConfig()).toMatchObject({ showSidebarQuota: false, showComposerQuota: true, usagePillStyle: 'badge', usagePillBorder: true })
    expect(OpencodeGo.PlainConfig({ showSidebarQuota: false })).toMatchObject({ showSidebarQuota: false })
    expect(OpencodeGo.PlainConfig({ showComposerQuota: false })).toMatchObject({ showComposerQuota: false })
    expect(OpencodeGo.PlainConfig({ showSidebarQuota: true, usagePillStyle: 'concentric', usagePillBorder: false }))
      .toMatchObject({ showSidebarQuota: true, usagePillStyle: 'concentric', usagePillBorder: false })
    expect(() => OpencodeGo.PlainConfig({ usagePillStyle: 'plain' as never })).toThrow()
    expect(DEFAULT_CONFIG).toMatchObject({ showSidebarQuota: false, usagePillStyle: 'badge', usagePillBorder: true })
    expect(() => OpencodeGo.PlainConfig({ usagePillStyle: 'neon' as never })).toThrow()
    expect(() => OpencodeGo.PlainConfig({ usagePillBorder: 'false' as never })).toThrow()
    expect(() => OpencodeGo.PlainConfig({ showSidebarQuota: 'true' as never })).toThrow()
  })

  async function profile(baseURL: string, saved: Record<string, unknown> = {}) {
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
    const id = await ctx.loader.create({ id: 'opencode-go', name: 'opencode-go', config: { baseURL, accounts: [{ id: 'primary', name: 'Primary', apiKeyEnv: 'OPENCODE_API_KEY' }], ...saved } })
    await ctx.loader.await()
    const entry = ctx.loader.resolve(id), fiber = entry.fiber!
    expect(fiber).toBeDefined()
    ctx.provide('profileContext', { home: process.env.DSH_HOME! } as never)
    ctx.provide('configEditor', {
      entries: () => [entry],
      configuration: () => [{ entry, inherited: {}, override: structuredClone(entry.options.config) }],
      edit: async (_entry: unknown, change: (current: Record<string, unknown>, inherited: Record<string, unknown>) => unknown) => {
        const next = change(structuredClone(entry.options.config ?? {}), {})
        fiber.resolveConfig(next)
        await entry.update({ config: next as object })
      },
    } as never)
    await ctx.plugin(SettingsForms)
    await ctx.loader.await()
    const view = () => ctx.settings.describe().find(row => row.ns === 'opencode-go')!
    expect(view().autoGenerate).toBe(false)
    return { ctx, entry, fiber, view, secrets }
  }

  it('atomically updates individual model paths and rejects a stale revision in SettingsForms', async () => {
    const { ctx, view } = await profile('https://gateway.invalid/v1', { modelVisibility: { untouched: true } })
    const { revision } = view()
    const ops = ['provider/model', 'model.with.dots'].map(id => ({ op: 'set' as const, path: ['modelVisibility', id], value: false }))
    await ctx.settings.mutate('opencode-go', ops, revision)
    expect(view().value).toMatchObject({ modelVisibility: { untouched: true, 'provider/model': false, 'model.with.dots': false } })
    await expect(ctx.settings.mutate('opencode-go', [{ op: 'set', path: ['modelVisibility', 'untouched'], value: false }], revision))
      .rejects.toMatchObject({ code: 'SETTINGS_CONFLICT' })
    expect(view().value).toMatchObject({ modelVisibility: { untouched: true } })
  })

  it('exposes one custom form and changes activation, model visibility without remounting', async () => {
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
    await ctx.settings.update('opencode-go', { modelVisibility: {} })
    const resolved = await ctx.llm.resolveModelInfo('dsh-opencode-go', 'deepseek-v4.1-flash')
    expect(resolved).toMatchObject({ context: { contextWindow: 262144 } })
    expect(resolved).not.toHaveProperty('defaultMaxTokens')
    await expect(ctx.settings.update('opencode-go', { proxyURL: 'ftp://bad-proxy' })).rejects.toThrow(/proxy/)
    await expect(ctx.settings.update('opencode-go', { refreshMinutes: 0 })).rejects.toThrow()
    await expect(ctx.settings.update('opencode-go', { enabled: false }, before.revision)).rejects.toMatchObject({ code: 'SETTINGS_CONFLICT' })
    expect(view().value).toMatchObject({ enabled: true, proxyURL: '' })
    expect(entry.fiber).toBe(fiber)
    expect(gateway.modelListings).toBe(1)
  })

  it('keeps current picker entries when auto-enable is switched off and hides subsequent additions', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody(['a', 'b']) })
    const { ctx, view } = await profile(gateway.url)
    const read = async () => parseGoModelCatalog(await invokeRemote(ctx, { namespace: 'opencodeGoModels', method: 'read', args: {} }))
    const ids = async () => (await ctx.llm.listModels('dsh-opencode-go')).map(model => model.id)
    await expect.poll(() => ctx.llm.listProviders()).toHaveLength(1)
    const catalog = await read()
    expect(await ids()).toEqual(['a', 'b'])
    const { value, revision } = view()
    await ctx.settings.mutate('opencode-go', autoEnableModelOps(catalog.models, value as OpencodeGoConfig, false), revision)
    expect(view().user).toMatchObject({ autoEnableNewModels: false, knownModelIds: ['a', 'b'] })
    expect(view().user).not.toHaveProperty('modelVisibility')
    expect(await ids()).toEqual(['a', 'b'])
    gateway.setModelListing(200, modelsDocument({ a: modelEntry({ status: 'deprecated' }), b: modelEntry(), c: modelEntry() }))
    const refreshed = await read()
    expect(refreshed.models.map(model => model.id)).toContain('c')
    expect(await ids()).toEqual(['b'])
    const saved = view()
    await ctx.settings.mutate('opencode-go', autoEnableModelOps(refreshed.models, saved.value as OpencodeGoConfig, true), saved.revision)
    expect(view().user).not.toHaveProperty('modelVisibility')
    expect(view().value).toMatchObject({ autoEnableNewModels: true, knownModelIds: [], deferredModelIds: ['c'] })
    expect(await ids()).toEqual(['b'])
  })

  it('does not auto-enable configurationMissing or deprecated models when they become available while auto-enable is off', async () => {
    const gateway = await mockGateway({
      status: 200,
      body: modelsDocument({
        a: modelEntry(),
        b: modelEntry({ api: {} }),
        c: modelEntry({ status: 'deprecated' }),
        d: modelEntry({ status: 'deprecated' }),
      }),
    })
    const { ctx, view } = await profile(gateway.url, { modelVisibility: { d: true } })
    const read = async () => parseGoModelCatalog(await invokeRemote(ctx, { namespace: 'opencodeGoModels', method: 'read', args: {} }))
    const ids = async () => (await ctx.llm.listModels('dsh-opencode-go')).map(model => model.id)
    await expect.poll(() => ctx.llm.listProviders()).toHaveLength(1)
    const catalog = await read()
    expect(await ids()).toEqual(['a', 'd'])
    const { value, revision } = view()
    await ctx.settings.mutate('opencode-go', autoEnableModelOps(catalog.models, value as OpencodeGoConfig, false), revision)
    expect(view().user).toMatchObject({ autoEnableNewModels: false, knownModelIds: ['a', 'd'] })
    gateway.setModelListing(200, modelsDocument({
      a: modelEntry(),
      b: modelEntry(),
      c: modelEntry(),
      d: modelEntry({ status: 'deprecated' }),
    }))
    await read()
    expect(await ids()).toEqual(['a', 'd'])
  })

  it('treats a model absent when auto-enable resumes as a future addition when it returns', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody(['a', 'b']) })
    const { ctx, view } = await profile(gateway.url, { autoEnableNewModels: false, knownModelIds: ['a'] })
    const read = async () => parseGoModelCatalog(await invokeRemote(ctx, { namespace: 'opencodeGoModels', method: 'read', args: {} }))
    const ids = async () => (await ctx.llm.listModels('dsh-opencode-go')).map(model => model.id)
    await expect.poll(() => ctx.llm.listProviders()).toHaveLength(1)
    expect(await ids()).toEqual(['a'])
    gateway.setModelListing(200, listingBody(['a']))
    const catalog = await read()
    const { value, revision } = view()
    await ctx.settings.mutate('opencode-go', autoEnableModelOps(catalog.models, value as OpencodeGoConfig, true), revision)
    gateway.setModelListing(200, listingBody(['a', 'b']))
    await read()
    expect(await ids()).toEqual(['a', 'b'])
  })

  it('refreshes the picker when only the default visibility changes and preserves explicit choices', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody(['approved', 'hidden', 'new']) })
    const { ctx, entry, fiber } = await profile(gateway.url, {
      modelVisibility: { approved: true, hidden: false }, autoEnableNewModels: false,
    })
    const ids = async () => (await ctx.llm.listModels('dsh-opencode-go')).map(model => model.id)
    await expect.poll(() => ctx.llm.listProviders()).toHaveLength(1)
    expect(await ids()).toEqual(['approved'])
    const updated = vi.fn()
    ctx.on('llm/models-updated', updated)
    await ctx.settings.update('opencode-go', { autoEnableNewModels: true })
    expect(updated).toHaveBeenCalledWith('dsh-opencode-go')
    expect(await ids()).toEqual(['approved', 'new'])
    updated.mockClear()
    await ctx.settings.update('opencode-go', { autoEnableNewModels: false })
    expect(updated).toHaveBeenCalledWith('dsh-opencode-go')
    expect(await ids()).toEqual(['approved'])
    expect(entry.fiber).toBe(fiber)
  })

  it('refreshes the picker and effective DSH metadata when model context window or default effort overrides change', async () => {
    const gateway = await mockGateway({ status: 200, body: modelsDocument({
      'deepseek-v4.1-flash': modelEntry({
        limit: { context: 1_000_000, output: 384_000 },
        capabilities: { reasoning: { supported: true, toggle: true, effort: ['low', 'high'] } },
      }),
    }) })
    const { ctx, view } = await profile(gateway.url)
    await expect.poll(() => ctx.llm.listProviders()).toHaveLength(1)
    expect((await ctx.llm.resolveModelInfo('dsh-opencode-go', 'deepseek-v4.1-flash')).context?.contextWindow).toBe(1_000_000)
    expect((await ctx.llm.resolveModelInfo('dsh-opencode-go', 'deepseek-v4.1-flash')).reasoning?.defaultEffort).toBeUndefined()
    const updated = vi.fn()
    ctx.on('llm/models-updated', updated)
    await ctx.settings.mutate('opencode-go', [
      { op: 'set', path: ['modelContextWindows', 'deepseek-v4.1-flash'], value: 200_000 },
    ], view().revision)
    expect(updated).toHaveBeenCalledWith('dsh-opencode-go')
    expect((await ctx.llm.resolveModelInfo('dsh-opencode-go', 'deepseek-v4.1-flash')).context?.contextWindow).toBe(200_000)

    updated.mockClear()
    await ctx.settings.mutate('opencode-go', [
      { op: 'set', path: ['modelDefaultEffort', 'deepseek-v4.1-flash'], value: 'high' },
    ], view().revision)
    expect(updated).toHaveBeenCalledWith('dsh-opencode-go')
    expect((await ctx.llm.resolveModelInfo('dsh-opencode-go', 'deepseek-v4.1-flash')).reasoning?.defaultEffort).toBe('high')
  })

  it('keeps catalog pricing intact for session USD cost calculation when refreshMinutes changes', async () => {
    const gateway = await mockGateway({ status: 200, body: modelsDocument({ 'deepseek-v4.1-flash': pricedGoEntry() }) })
    const { ctx } = await profile(gateway.url, { refreshMinutes: 60 })
    await mountSessions(ctx)
    await expect.poll(() => ctx.llm.listProviders()).toHaveLength(1)
    expect((await ctx.llm.listModels('dsh-opencode-go')).map(model => model.id)).toEqual(['deepseek-v4.1-flash'])
    const session = await createSession(ctx, SessionId('usage-refresh-minutes'))
    session.append('assistant/message', {
      turn: 1,
      message: { source: { kind: 'model', provider: 'dsh-opencode-go', model: 'deepseek-v4.1-flash' } },
      usage: { inputTokens: 1000, outputTokens: 500, cacheReadTokens: 2000, cacheWriteTokens: 0 },
    } as never, { surfaceOp: 'append' })
    const readUsage = () => invokeRemote(ctx, {
      namespace: 'opencodeGoSessionUsage', method: 'read', args: { sessionId: session.id },
    }) as Promise<{ costComplete: boolean; costMicroCents?: number }>
    const before = await readUsage()
    expect(before.costComplete).toBe(true)
    expect(before.costMicroCents).toBeGreaterThan(0)

    await ctx.settings.update('opencode-go', { refreshMinutes: 15 })
    const after = await readUsage()
    expect(after.costComplete).toBe(true)
    expect(after.costMicroCents).toBe(before.costMicroCents)
  })

  it('upgrades a previous profile and persists transport without remounting or enabling a legacy route', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody(['deepseek-v4.1-flash']) })
    const { ctx, entry, fiber, view } = await profile(gateway.url, {
      autoSwitch: false, autoAssignSubagents: true, excludeDefaultFromSubagentPool: true,
      accounts: [{ id: 'primary', name: 'Primary', apiKeyEnv: 'OPENCODE_API_KEY', participateInSubagentPool: false, plan: 'go' }], goPlan: 'go',
      freeEnabled: true, freeBaseURL: 'https://retired.invalid/v1',
      maxImages: 2, maxRequestImageBytes: 4096, requestImagePixelBudget: 1024, requestImageMaxBytes: 512,
      modelLimits: { 'dsh-opencode-free/old': { contextWindow: 4096 }, active: { contextWindow: 8192 } },
      modelVisibility: { 'dsh-opencode-free/old': true, active: false },
    })
    await vi.waitFor(() => expect(entry.options.config).toEqual({
      baseURL: gateway.url, accounts: [{ id: 'primary', name: 'Primary', apiKeyEnv: 'OPENCODE_API_KEY' }], modelVisibility: { active: false },
    }))
    expect(view().value).toMatchObject({ transport: 'websocket' })
    await ctx.settings.update('opencode-go', { transport: 'http' }, view().revision)
    expect(view().value).toMatchObject({ transport: 'http' })
    expect(entry.options.config).toMatchObject({ transport: 'http' })
    expect(entry.fiber).toBe(fiber)
    await expect.poll(() => ctx.llm.listProviders().map(provider => provider.id)).toEqual(['dsh-opencode-go'])
    for (const key of ['goPlan', 'autoSwitch', 'autoAssignSubagents', 'excludeDefaultFromSubagentPool', 'participateInSubagentPool', 'freeEnabled', 'maxImages', 'maxRequestImageBytes', 'requestImagePixelBudget', 'requestImageMaxBytes']) {
      expect(JSON.stringify(view().schema)).not.toContain(key)
      expect(view().value).not.toHaveProperty(key)
    }
  })

  it('persists quota placement and appearance through the live profile without remounting the provider', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody(['deepseek-v4.1-flash']) })
    const { ctx, entry, fiber, view } = await profile(gateway.url)
    expect(view().value).toMatchObject({ showSidebarQuota: false, usagePillStyle: 'badge', usagePillBorder: true })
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
    const pool = () => invokeRemote(ctx, { namespace: 'opencodeGoAccounts', method: 'readPool', args: {} })
    const first = 'OPENCODE_API_KEY'
    const ref = 'DSH_OPENCODE_GO_ACCOUNT_' + 'A'.repeat(32)
    expect(entry.options.config).toEqual({ baseURL: gateway.url, accounts: [{ id: 'primary', name: 'Primary', apiKeyEnv: first }] })
    await expect.poll(pool).toMatchObject({ configuredCount: 1, eligibleRefs: [first], ready: true })
    expect(await command({ kind: 'add', id: 'a'.repeat(32), name: 'Backup', key: 'profile-key' })).toBe('applied')
    await expect.poll(pool).toMatchObject({ accounts: [
      { ref: first, state: 'configured' }, { ref, state: 'configured', duplicateOf: first },
    ], configuredCount: 1, eligibleRefs: [first], ready: true, loads: [
      { sessions: 0, inFlight: 0 }, { sessions: 0, inFlight: 0 },
    ] })
    expect(await command({ kind: 'set-account-enabled', ref: first, value: false })).toBe('applied')
    await expect.poll(pool).toMatchObject({ configuredCount: 1, eligibleRefs: [ref], ready: true })
    expect(await command({ kind: 'replace-key', ref, key: 'different-fixture-key' })).toBe('applied')
    expect(await command({ kind: 'set-account-enabled', ref: first, value: true })).toBe('applied')
    await expect.poll(pool).toMatchObject({ configuredCount: 2, eligibleRefs: [first, ref], ready: true })
    expect(await command({ kind: 'rename', ref, name: 'Renamed' })).toBe('applied')
    expect(await command({ kind: 'replace-key', ref, key: 'profile-key' })).toBe('applied')
    await expect.poll(pool).toMatchObject({ configuredCount: 1, eligibleRefs: [first], ready: true,
      accounts: [{ ref: first }, { ref, duplicateOf: first }] })
    expect(view().value).toMatchObject({ accounts: [{ enabled: true }, { enabled: true }] })
    expect(JSON.stringify([view(), await pool()])).not.toMatch(/profile-key|different-fixture-key|[0-9a-f]{64}/)
    expect(await command({ kind: 'remove', ref })).toBe('applied')
    expect(secrets.has(ref)).toBe(false)
    await expect.poll(pool).toMatchObject({ accounts: [{ ref: first, state: 'configured' }], configuredCount: 1, eligibleRefs: [first], ready: true })
  })

  it('runs account commands through current RPC and forms, keeping secrets outside the configuration document', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody(['deepseek-v4.1-flash']) })
    const { ctx, entry, fiber, view, secrets } = await profile(gateway.url)
    const command = (command: unknown) => invokeRemote(ctx, { namespace: 'opencodeGoAccounts', method: 'execute', args: { command } })
    expect(await command({ kind: 'add', id: 'a'.repeat(32), name: 'Backup', key: 'backup-fixture-key' })).toBe('applied')
    const ref = 'DSH_OPENCODE_GO_ACCOUNT_' + 'A'.repeat(32)
    expect(secrets.get(ref)).toBe('backup-fixture-key')
    expect(await command({ kind: 'set-account-enabled', ref, value: false })).toBe('applied')
    expect(view().value).toMatchObject({ apiKeyEnv: 'OPENCODE_API_KEY', accounts: [{ apiKeyEnv: 'OPENCODE_API_KEY' }, { name: 'Backup', enabled: false }] })
    expect(JSON.stringify([view(), entry.options.config])).not.toContain('backup-fixture-key')
    expect(await command({ kind: 'replace-key', ref, key: 'rotated-fixture-key' })).toBe('applied')
    expect(await command({ kind: 'remove', ref })).toBe('applied')
    expect(secrets.has(ref)).toBe(false)
    expect(view().value).toMatchObject({ apiKeyEnv: 'OPENCODE_API_KEY' })
    expect(entry.fiber).toBe(fiber)
    await expect(command({ kind: 'remove', ref: 'invalid reference' })).rejects.toMatchObject({ code: 'gateway/input-invalid' })
    await expect(command({ kind: 'add', id: 'b'.repeat(32), name: 'Bad', key: 'Bearer sk-go-12345' })).rejects.toMatchObject({ code: 'gateway/input-invalid' })
    await expect(command({ kind: 'replace-key', ref: 'OPENCODE_API_KEY', key: 'bad\nkey' })).rejects.toMatchObject({ code: 'gateway/input-invalid' })
    expect(secrets.get('OPENCODE_API_KEY')).toBe('profile-key')
    expect(await command({ kind: 'replace-key', ref: 'OPENCODE_API_KEY', key: '  trimmed-fixture-key  ' })).toBe('applied')
    expect(secrets.get('OPENCODE_API_KEY')).toBe('trimmed-fixture-key')
  })

  it('reads and switches a session account through the real owner RPC without rewriting the profile', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody(['deepseek-v4.1-flash']) })
    const { ctx, view } = await profile(gateway.url)
    const call = (method: string, args: Record<string, unknown>) =>
      invokeRemote(ctx, { namespace: 'opencodeGoAccounts', method, args })
    await expect(call('execute', { command: { kind: 'add', id: 'a'.repeat(32), name: 'Backup', key: 'backup-fixture-key' } }))
      .resolves.toBe('applied')
    const ref = 'DSH_OPENCODE_GO_ACCOUNT_' + 'A'.repeat(32)
    const readSession = async (sessionId: string) => {
      const controller = new AbortController()
      const peer = {
        id: 'stream-owner' as never, ctx, principal: { kind: 'owner' as const },
        signal: controller.signal, interactions: 'none' as const, dispose: () => ctx.fiber.dispose(),
      }
      const stream = (await ctx.typertGateway.stream({
        namespace: 'opencodeGoAccounts', method: 'followSession', args: { sessionId },
        peer, signal: controller.signal,
      }))[Symbol.asyncIterator]()
      try {
        return (await stream.next()).value
      } finally {
        controller.abort()
        await stream.next().catch(() => {})
      }
    }
    const initial = view()
    await expect(readSession('first')).resolves.toEqual({ ref: 'OPENCODE_API_KEY' })
    await expect(call('selectSession', { sessionId: 'first', ref })).resolves.toEqual({ ref })
    await expect(readSession('first')).resolves.toEqual({ ref })
    await expect(readSession('new-chat')).resolves.toEqual({ ref: 'OPENCODE_API_KEY' })
    expect(view()).toMatchObject({ value: initial.value, revision: initial.revision })
  })

  it('applies both modes live through SettingsForms and keeps the selected account independent of the pool', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody([requestOf().model]) })
    const { ctx, entry, fiber, view } = await profile(gateway.url, { accounts: [], retryPolicy: { mode: 'always' } })
    const execute = async (command: unknown) => {
      expect(await invokeRemote(ctx, { namespace: 'opencodeGoAccounts', method: 'execute', args: { command } })).toBe('applied')
    }
    const run = async () => {
      await expect.poll(() => ctx.llm.listProviders().map(row => row.id)).toContain(requestOf().provider)
      gateway.pushCompletions({ events: textEvents })
      await Array.fromAsync(ctx.llm.stream(requestOf({ sessionId: SessionId('mode-change') })))
    }
    for (const id of ['a', 'b']) await execute({ kind: 'add', id: id.repeat(32), name: id, key: 'test-' + id })
    const ref = 'DSH_OPENCODE_GO_ACCOUNT_' + 'A'.repeat(32)
    expect(view().value).toMatchObject({ accountMode: 'single', singleAccountId: 'a'.repeat(32) })
    await run()
    expect(ctx.llm.providerRetryPolicy(requestOf().provider)).toMatchObject({ mode: 'normal' })
    await execute({ kind: 'set-account-mode', mode: 'smart' })
    await execute({ kind: 'set-account-enabled', ref, value: false })
    await run()
    expect(ctx.llm.providerRetryPolicy(requestOf().provider)).toMatchObject({ mode: 'always' })
    await execute({ kind: 'set-account-mode', mode: 'single' })
    await run()
    expect(gateway.headers.flatMap(row => row.authorization ?? [])).toEqual(['Bearer test-a', 'Bearer test-b', 'Bearer test-a'])
    await execute({ kind: 'remove', ref })
    await expect.poll(() => ctx.llm.listProviders()).toHaveLength(0)
    await execute({ kind: 'select-single-account', ref: 'DSH_OPENCODE_GO_ACCOUNT_' + 'B'.repeat(32) })
    await run()
    expect(gateway.headers.at(-1)?.authorization).toBe('Bearer test-b')
    expect(entry.fiber).toBe(fiber)
  })

  it('restores the live Go route, retry policy and session after pausing and selecting a Console account', async () => {
    const sent: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      if (url.endsWith('/models')) return Response.json(modelsDocument({
        paid: pricedGoEntry({ api: protocolEntry('chat-completions', { base_url: undefined }) }),
      }))
      sent.push(url + ' ' + new Headers(init?.headers).get('authorization'))
      return new Response(textEvents.map(event => 'data: ' + event + '\n\n').join(''), {
        headers: { 'content-type': 'text/event-stream' },
      })
    })
    const { ctx, view, entry, fiber } = await profile(DEFAULT_BASE_URL, { accountMode: 'smart', retryPolicy: { mode: 'always' } })
    const call = (method: string, args: Record<string, unknown>) =>
      invokeRemote(ctx, { namespace: 'opencodeGoAccounts', method, args })
    const request = requestOf({ model: 'paid', sessionId: SessionId('round-trip') })
    const run = async (mode: string) => {
      await expect.poll(() => ctx.llm.listProviders().map(row => row.id)).toContain(request.provider)
      expect(ctx.llm.providerRetryPolicy(request.provider)).toMatchObject({ mode })
      expect((await Array.fromAsync(ctx.llm.stream(request))).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
    }
    await call('execute', { command: { kind: 'add', id: 'b'.repeat(32), name: 'Backup', key: 'backup' } })
    await call('selectSession', { sessionId: request.sessionId, ref: 'DSH_OPENCODE_GO_ACCOUNT_' + 'B'.repeat(32) })
    await run('always')
    await ctx.settings.update('opencode-go', { baseURL: CONSOLE_BASE_URL })
    await expect.poll(() => ctx.llm.listProviders()).toHaveLength(0)
    await expect(call('execute', { command: { kind: 'set-account-mode', mode: 'smart' } })).resolves.toBe('rejected')
    await call('execute', { command: { kind: 'select-single-account', ref: 'OPENCODE_API_KEY' } })
    await run('normal')
    await ctx.settings.update('opencode-go', { baseURL: DEFAULT_BASE_URL })
    await run('always')
    expect(sent).toEqual([
      'https://opencode.ai/inference/go/openai/v1/chat/completions Bearer backup',
      'https://opencode.ai/inference/openai/v1/chat/completions Bearer profile-key',
      'https://opencode.ai/inference/go/openai/v1/chat/completions Bearer backup',
    ])
    expect(view().value).toMatchObject({ accountMode: 'smart', singleAccountId: 'primary' })
    expect(entry.fiber).toBe(fiber)
  })

  it('routes a prepared call to the only enabled account added after preparation', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody(['deepseek-v4.1-flash']) })
    const { ctx } = await profile(gateway.url)
    const request = requestOf()
    await expect.poll(() => ctx.llm.listProviders().map(row => row.id)).toContain(request.provider)
    const prepared = await ctx.llm.prepareCall({ provider: request.provider, model: request.model })
    const execute = (command: unknown) =>
      invokeRemote(ctx, { namespace: 'opencodeGoAccounts', method: 'execute', args: { command } })
    await expect(execute({ kind: 'add', id: 'b'.repeat(32), name: 'New default', key: 'new-account-fixture' }))
      .resolves.toBe('applied')
    await expect(execute({ kind: 'set-account-enabled', ref: 'OPENCODE_API_KEY', value: false })).resolves.toBe('applied')
    gateway.pushCompletions({ events: textEvents })
    await Array.fromAsync(prepared.stream({ ...request, ...prepared.config }))
    expect(gateway.headers.filter(row => row.authorization).map(row => row.authorization))
      .toEqual(['Bearer new-account-fixture'])
  })

  it('preserves prepared model capacities on the same gateway and rejects dispatch across a gateway change', async () => {
    const first = await mockGateway({ status: 200, body: listingBody(['deepseek-v4.1-flash']) })
    const second = await mockGateway({ status: 200, body: listingBody(['deepseek-v4.1-flash']) })
    const { ctx, entry, fiber } = await profile(first.url)
    const adapter = new OpencodeGoAdapter({ config: () => OpencodeGo.PlainConfig(ctx.settings.describe()[0]!.value), resolveApiKey: async config => config.apiKeyEnv })
    try {
      const prepared = await adapter.prepareCall('dsh-opencode-go', 'deepseek-v4.1-flash')
      const options = requestOf({ maxTokens: 1024 })
      first.pushCompletions({ events: textEvents })
      await Array.fromAsync(prepared.stream(options))
      const stale = await adapter.prepareCall('dsh-opencode-go', 'deepseek-v4.1-flash')
      await ctx.settings.update('opencode-go', { baseURL: second.url, apiKeyEnv: 'SECOND_KEY', accounts: [{ id: 'second', name: 'Second', apiKeyEnv: 'SECOND_KEY' }] })
      second.pushCompletions({ events: textEvents })
      await expect(Array.fromAsync(stale.stream(options))).rejects.toMatchObject({ code: 'INVALID_PREPARED_CALL' })
      expect(first.bodies).toHaveLength(1)
      for await (const _ of adapter.stream({ ...options, maxTokens: 2048 })) {}
      const allowance = (body: any) => body.max_tokens ?? body.max_completion_tokens
      expect(allowance(first.bodies[0])).toBe(1024)
      expect(allowance(second.bodies[0])).toBe(2048)
      expect(first.headers.at(-1)?.authorization).toBe('Bearer OPENCODE_API_KEY')
      expect(second.headers.at(-1)?.authorization).toBe('Bearer SECOND_KEY')
      expect(entry.fiber).toBe(fiber)
    } finally { await adapter.dispose() }
  })

  it('declares the current host baseline and retains both published entry exports', async () => {
    const pkg = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'))
    for (const version of ['24.22.3', '26.13.1', '26.15.1']) {
      expect(satisfies(version, pkg.engines.node), `node@${version}`).toBe(true)
    }
    for (const version of ['22.19.0', '24.22.2', '25.0.0', '26.13.0']) {
      expect(satisfies(version, pkg.engines.node), `node@${version}`).toBe(false)
    }
    const ranges = { dsh: pkg.engines.dsh, ...pkg.peerDependencies }
    for (const [name, range] of Object.entries<string>(ranges)) {
      if (name !== 'dsh' && !name.startsWith('@deepseek-ai/dsh-')) continue
      // DSH includes prereleases in its engine check. npm peers use default semver rules.
      const includePrerelease = name === 'dsh'
      for (const version of [
        '0.3.0-rc.1', '0.3.0-rc.2', '0.3.0-rc.3', '0.3.0-rc.4', '0.3.0', '0.3.1',
        '0.4.0-alpha.1', '0.4.0-alpha.2', '0.4.0-alpha.10', '0.4.0-beta.1', '0.4.0-rc.1', '0.4.0-rc.2', '0.4.0', '0.4.1-alpha.1', '0.4.1-alpha.2', '0.4.1-rc.1', '0.4.1',
      ]) {
        expect(satisfies(version, range, { includePrerelease }), `${name}@${version}`).toBe(true)
      }
      for (const version of ['0.2.2-rc.1', '0.2.2', '0.3.0-rc.0', '0.4.0-alpha.0', '0.5.0-alpha.1', '0.5.0', '1.0.0']) {
        expect(satisfies(version, range, { includePrerelease }), `${name}@${version}`).toBe(false)
      }
      expect(satisfies('0.4.2-alpha.1', range, { includePrerelease }), name).toBe(includePrerelease)
    }
    for (const version of ['4.2.0', '4.2.1', '4.2.2-alpha.3', '4.2.2-alpha.4', '4.2.2', '4.3.0', '4.3.1-alpha.1']) {
      expect(satisfies(version, pkg.peerDependencies['@deepseek-ai/cordis']), `cordis@${version}`).toBe(true)
    }
    for (const version of ['4.1.0', '4.2.2-alpha.2', '4.3.0-alpha.1', '4.4.0']) {
      expect(satisfies(version, pkg.peerDependencies['@deepseek-ai/cordis']), `cordis@${version}`).toBe(false)
    }
    for (const version of ['3.20.0', '3.20.1', '3.20.2-alpha.3', '3.20.2-alpha.4', '3.20.2', '3.21.0', '3.21.1-alpha.1']) {
      expect(satisfies(version, pkg.peerDependencies['@deepseek-ai/schemastery']), `schemastery@${version}`).toBe(true)
    }
    for (const version of ['3.19.0', '3.20.2-alpha.2', '3.21.0-alpha.1', '3.22.0']) {
      expect(satisfies(version, pkg.peerDependencies['@deepseek-ai/schemastery']), `schemastery@${version}`).toBe(false)
    }
    for (const entry of ['.', './client']) {
      expect(pkg.exports[entry]).toMatchObject({ types: expect.stringMatching(/\.d\.ts$/), default: expect.stringMatching(/\.js$/) })
      expect((await readFile(new URL('../../' + pkg.exports[entry].default, import.meta.url))).byteLength).toBeGreaterThan(0)
    }
  })
})

describe("independent provider identity and durable continuation", () => {
  const route = 'dsh-opencode-go'

  class HostAdapter extends LlmAdapter {
    override providerInfo(provider: string) { return { id: provider, name: 'Host Go' } }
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
        { id: 'opencode-go', name: 'Host Go' }, { id: route, name: 'DSH OpenCode Go' },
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

  it.each([
    { finish: 'stop', content: null, kind: 'error' },
    { finish: 'stop', content: 'answer', kind: 'stop' },
    { finish: 'stop', content: '已完成', kind: 'stop' },
    { finish: 'length', content: null, kind: 'max-tokens' },
    { finish: 'stop', content: '\u200b', kind: 'error' },
    { finish: 'tool_calls', content: null, kind: 'error' },
    { finish: 'tool_calls', content: ' \u2060\n', kind: 'error' },
    { finish: 'tool_calls', content: '👩‍💻', kind: 'stop' },
  ])('checks $finish after reasoning_content with content=$content', async ({ finish, content, kind }) => {
    vi.stubEnv('OPENCODE_API_KEY', 'test-key')
    const model = 'deepseek-v4.1-flash'
    const gateway = await mockGateway({ status: 200, body: listingBody([model]) })
    gateway.pushCompletions({ events: [
      '{"choices":[{"delta":{"role":"assistant","reasoning_content":"think"},"index":0,"finish_reason":null}]}',
      JSON.stringify({ choices: [{ delta: { content }, index: 0, finish_reason: finish }], usage: { prompt_tokens: 3, completion_tokens: 1 } }),
      '[DONE]',
    ] })
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    try {
      apply(ctx, configOf(gateway.url))
      const chunks = await drain(ctx, { provider: route, model, messages: [user()] })
      const blocks = chunks.filter(chunk => chunk.type === 'block-end').map(chunk => chunk.block)
      expect(blocks).toContainEqual(expect.objectContaining({ type: 'reasoning', text: 'think' }))
      if (content) expect(blocks).toContainEqual(expect.objectContaining({ type: 'text', text: content }))
      else expect(blocks).toHaveLength(1)
      expect(gateway.bodies).toHaveLength(1)
      expect(chunks.filter(chunk => chunk.type === 'usage')).toMatchObject([{ usage: { totalTokens: 4 } }])
      expect(chunks.at(-1)).toMatchObject({
        type: 'finish',
        reason: kind === 'error' ? { kind, failure: { code: 'EMPTY_RESPONSE' } } : { kind },
        replayState: expect.any(Object),
      })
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
        response: { provider: route, kind: 'opencode-ai', version: 1 },
        blocks: expect.arrayContaining([{ type: 'reasoning', native: { 'openai-compatible': { reasoningField: 'reasoning_content' } } }]),
      })
      const assistant = createMessage({ role: 'assistant',
        content: chunks.filter(chunk => chunk.type === 'block-end').map(chunk => chunk.block),
        source: { kind: 'model', provider: route, model: request.model, replayState: finish?.replayState },
      })
      const restored = JSON.parse(JSON.stringify(assistant))
      await drain(ctx, { ...request, messages: [...request.messages, restored, user()] })
      const body = gateway.bodies[1] as { messages: { role: string; reasoning_content?: string; content?: string }[] }
      expect(body.messages.find(message => message.role === 'assistant')).toMatchObject({ reasoning_content: 'think', content: 'answer' })

      restored.source.provider = 'opencode-go'
      restored.source.replayState.response.provider = 'opencode-go'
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
      const request = { provider: route, model: modelId, messages: [user()],
        ...modelId === 'minimax-m3' ? {} : { reasoningEffort: ReasoningEffortId('high') } }
      const chunks = await drain(ctx, request)
      const finish = chunks.find(chunk => chunk.type === 'finish')
      expect(finish).toMatchObject({ reason: { kind: 'stop' }, replayState: { response: {
        model: request.model, provider: route, kind: 'opencode-ai', version: 1,
      } } })
      const restored = JSON.parse(JSON.stringify(createMessage({ role: 'assistant',
        content: chunks.filter(chunk => chunk.type === 'block-end').map(chunk => chunk.block),
        source: { kind: 'model', provider: route, model: request.model, replayState: finish?.replayState },
      })))
      const messages = [...request.messages, restored, user()]
      await drain(ctx, { ...request, messages })
      const assistant = (gateway.bodies[1] as { messages: { role: string; content: unknown[] }[] }).messages.find(m => m.role === 'assistant')
      expect(assistant?.content).toContainEqual({ type: 'thinking', thinking: 'signed thought', signature: 'fixture-signature' })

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
      retryableCodes: ['EMPTY_RESPONSE', 'INVALID_TOOL_ARGUMENTS', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT'],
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

  it('asks open pickers to reread the catalog when a tariff window flips or the multiplier switch changes', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(Date.parse('2026-11-16T00:59:30Z'))
    vi.stubEnv('OPENCODE_API_KEY', 'test-key')
    const original = globalThis.fetch
    const listing = modelsDocument({ priced: pricedGoEntry() })
    vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) => String(input) === 'https://gateway.example/v1/models'
      ? Promise.resolve(Response.json(listing)) : original(input, init))
    const base = configOf('https://gateway.example/v1')
    const live = Config(base) as LiveConfig
    let showModelMultiplier = true
    live.showModelMultiplier = { get: () => showModelMultiplier }
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    const stale = vi.fn()
    const refreshed = vi.fn()
    ctx.on('llm/models-updated', stale)
    ctx.on('llm/adapters-updated', refreshed)
    try {
      apply(ctx, live)
      expect((await ctx.llm.listModels('dsh-opencode-go')).map(model => model.id)).toEqual(['priced'])

      expect(stale).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(30_050)
      expect(stale).toHaveBeenCalledExactlyOnceWith('dsh-opencode-go')

      const before = refreshed.mock.calls.length
      ctx.emit('loader/volatile-update', [['streamIdleTimeoutMs']])
      expect(refreshed).toHaveBeenCalledTimes(before)
      showModelMultiplier = false
      ctx.emit('loader/volatile-update', [['showModelMultiplier']])
      expect(stale).toHaveBeenCalledTimes(2)
      showModelMultiplier = true
      ctx.emit('loader/volatile-update', [['showModelMultiplier']])
      expect(stale).toHaveBeenCalledTimes(3)
      expect(refreshed).toHaveBeenCalledTimes(before)
    } finally {
      await ctx.fiber.dispose()
    }
    await vi.advanceTimersByTimeAsync(3 * 60 * 60_000)
    expect(stale).toHaveBeenCalledTimes(3)
  })
})

describe('Models settings provider entry', () => {
  afterEach(async () => {
    vi.unstubAllEnvs()
    await closeMockGateways()
  })

  it('keeps the route off the configurable-provider list while activating the live adapter', async () => {
    vi.stubEnv('OPENCODE_API_KEY', 'test-key')
    const gateway = await mockGateway({ status: 200, body: listingBody(['model-a']) })
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    const llm = ctx.llm
    try {
      apply(ctx, configOf(gateway.url))
      expect(llm.listConfigurableProviders().some(entry => entry.provider === 'dsh-opencode-go')).toBe(false)
      await expect.poll(() => llm.listProviders()).toContainEqual({ id: 'dsh-opencode-go', name: 'DSH OpenCode Go' })
    } finally {
      await ctx.fiber.dispose()
    }
    expect(llm.listProviders().some(entry => entry.id === 'dsh-opencode-go')).toBe(false)
  })
})
