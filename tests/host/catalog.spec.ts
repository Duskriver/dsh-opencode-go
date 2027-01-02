import { expect, it, vi, beforeEach, describe } from 'vitest'
import { readFile, readdir, writeFile, mkdir, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { brotliCompressSync, deflateSync, gzipSync } from 'node:zlib'
import { modelBaseURL, readModelDirectory } from '../../src/host/llm/directory.ts'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import {
  GoModelsService, GoCatalogManager, discoverSettingsModels, OpencodeGoCatalog,
  discoverCatalogModels, probeGatewayEndpoint,
  catalogCachePath, catalogETag, readCatalogCache, writeCatalogCache, MODEL_LISTING_MAX_BYTES,
} from '../../src/host/llm/catalog.ts'
import { OpencodeGoAdapter } from '../../src/host/llm/adapter.ts'
import { ProxyTransport } from '../../src/host/transport.ts'
import { PlainConfig, validateGoConfig } from '../../src/host/config.ts'
import { selectTransport } from '../../src/host/llm/transport-policy.ts'
import { autoEnableModelOps, CONSOLE_BASE_URL, DEFAULT_BASE_URL, isModelEnabled, isNewModel, sortModels, parseGoModelCatalog } from '../../src/shared/contracts.ts'
import { listingBody, mockGateway, textEvents } from '../support/gateway.ts'
import { modelsDocument, modelEntry, peakMultipliers, pricedGoEntry, protocolEntry, zeroCost } from '../support/data.ts'
import { configOf, context, drain, mountRemotes, invokeRemote, requestOf } from '../support/host.ts'
import type { PeerScope } from '@deepseek-ai/dsh-typert-protocol'

const catalog = (url: string, options: { fetcher?: typeof fetch; onRefresh?: () => void; onFallback?: ReturnType<typeof vi.fn>; onWarning?: ReturnType<typeof vi.fn>; onPricesReady?: () => void } = {}) =>
  new OpencodeGoCatalog(url, 60_000, options.onFallback, undefined, options.onRefresh, options.fetcher, options.onWarning, options.onPricesReady)
const url = 'https://gateway.example/v1'
const model = (id: string, entry: Record<string, unknown> = modelEntry()) => readModelDirectory(modelsDocument({ [id]: entry }), url).models.get(id)!

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.UTC(2026, 10, 2)) })

describe('gateway directory parsing', () => {
  it('selects only declared chat rows and deduplicates within a source', () => {
    const body = { data: [{ id: 'chat', ...modelEntry() }, { id: 'chat', ...modelEntry() },
      { id: 'image', type: 'image' }, { id: 'embedding', type: 'embedding' }, { id: 'legacy' }] }
    expect([...readModelDirectory(body, url).models.keys()]).toEqual(['chat'])
  })
  it('reports bounded invalid row positions without copying row content', () => {
    const { warning } = readModelDirectory({ data: [{ id: 'a', ...modelEntry() }, ...Array(12).fill({ secret: 'private-row' })] }, url)
    expect(warning).toContain('12 of 13')
    expect(warning).toContain('rows 2, 3, 4, 5, 6, 7, 8, 9, …')
    expect(warning).not.toContain('private-row')
  })
  it.each([{}, { data: {} }, { data: [null, { id: '' }] }])('rejects malformed documents %j', body => {
    expect(() => readModelDirectory(body, url)).toThrow()
  })
  it('accepts confirmed empty and entirely non-chat listings', () => {
    for (const data of [[], [{ id: 'image', type: 'image' }]]) expect(readModelDirectory({ data }, url).models.size).toBe(0)
  })
  it.each(['chat-completions', 'responses', 'compatible-responses', 'messages', 'generate-content', 'interactions'])(
    'configures an arbitrary future %s model without a static entry', api => {
      const result = model('never-seen-before', modelEntry({ api: protocolEntry(api) }))
      expect(result).toMatchObject({ id: 'never-seen-before', api, contextWindow: 262144, maxTokens: 131072,
        input: ['text', 'image'], price: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } })
      expect(result.baseURL).toBe(url)
    },
  )
  it.each([
    { limit: { context: 0, output: 100 } }, { limit: { context: 100, output: '100' } },
    { api: { unknown: {} } }, { modalities: { input: ['audio/wav'] } },
  ])('isolates invalid model declarations %j', invalid => {
    const result = readModelDirectory(modelsDocument({ valid: modelEntry(), invalid: modelEntry(invalid) }), url)
    expect([...result.models.keys()]).toEqual(['valid'])
    expect(result.errors.get('invalid')).toEqual(expect.any(String))
  })
  it('uses the recommended supported protocol regardless of object key order', () => {
    const api = { ...protocolEntry('generate-content'), ...protocolEntry('interactions') }
    expect(model('alias', modelEntry({ api, recommended_api: 'interactions' })).api).toBe('interactions')
    expect(model('alias', modelEntry({ api, recommended_api: 'future' })).api).toBe('generate-content')
    expect(model('alias', modelEntry({ api: protocolEntry('responses', {
      sdk: { opencodeai: '@opencode/ai/providers/openai-compatible/responses' },
    }) })).api).toBe('compatible-responses')
  })

  it('normalizes MIME and short modalities, preserving all display modalities in stable order', () => {
    const result = readModelDirectory(modelsDocument({ mime: modelEntry({ modalities: {
      input: ['video/*', 'image/jpeg', 'audio/wav', 'application/pdf', 'text/plain', 'IMAGE', 'audio/*', 'other'],
    }, status: 'deprecated', release_date: '2026-11-01' }) }), url)
    expect(result.details.get('mime')).toEqual({ deprecated: true, releaseDate: '2026-11-01', inputModalities: ['text', 'image', 'audio', 'video', 'pdf'] })
    expect(result.models.get('mime')?.input).toEqual(['text', 'image'])
    expect(result.models.get('mime')?.imageMediaTypes).toBeUndefined()
  })
  it('preserves explicit image/* MIME types on DirectoryModel and leaves generic image unrestricted', () => {
    const result = readModelDirectory(modelsDocument({
      grok: modelEntry({ modalities: { input: ['text', 'image/jpeg', 'image/png', 'image/webp'] } }),
      normalized: modelEntry({ modalities: { input: ['text', ' image/JPG ', 'image/PNG', 'image/jpeg'] } }),
      generic: modelEntry({ modalities: { input: ['text', 'image'] } }),
      wildcard: modelEntry({ modalities: { input: ['text', 'image/*'] } }),
      textOnly: modelEntry({ modalities: { input: ['text'] } }),
    }), url)
    expect(result.models.get('grok')?.imageMediaTypes).toEqual(['image/jpeg', 'image/png', 'image/webp'])
    expect(result.models.get('normalized')?.imageMediaTypes).toEqual(['image/jpeg', 'image/png'])
    expect(result.models.get('generic')?.imageMediaTypes).toBeUndefined()
    expect(result.models.get('wildcard')?.imageMediaTypes).toBeUndefined()
    expect(result.models.get('textOnly')?.imageMediaTypes).toBeUndefined()
  })
  it('reads only the positive numeric Go allowance and ignores other monthly entries', () => {
    const result = readModelDirectory(modelsDocument({
      base: modelEntry({ go: { monthly_usage: { go: 15, extra: null } } }),
      missing: modelEntry({ go: { monthly_usage: { extra: 30 } } }),
      invalid: modelEntry({ go: { monthly_usage: { go: '15' } } }),
    }), url)
    expect(result.details.get('base')?.goMonthlyUsage).toBe(15)
    expect(result.details.get('missing')?.goMonthlyUsage).toBeUndefined()
    expect(result.details.get('invalid')?.goMonthlyUsage).toBeUndefined()
  })
  it('publishes the gateway tariff to the settings listing, tiers and multipliers included', async () => {
    const gateway = await mockGateway({ status: 200, body: modelsDocument({
      priced: modelEntry({ cost: {
        text: { input: { price: 1, cache: { read: 0.1, write: 1.25 } }, output: { price: 4, overrides: [{ when: { context: { gt: 200000 } }, price: 8 }] } },
        multipliers: peakMultipliers,
      } }),
      unpriced: modelEntry({ cost: undefined }),
      paidWrite: modelEntry({ cost: { text: {
        input: { price: 0, cache: { write: { '5m': 0, '1h': 1 } } }, output: { price: 0 },
      } } }),
    }) })
    const result = await discoverSettingsModels(catalog(gateway.url))
    expect(result.models).toContainEqual(expect.objectContaining({ id: 'priced', price: {
      input: 1, output: 4, cacheRead: 0.1, cacheWrite: 1.25, multipliers: true,
      tiers: [{ inputTokensAbove: 200000, input: 1, output: 8, cacheRead: 0.1, cacheWrite: 1.25 }],
    } }))
    expect(result.models.find(entry => entry.id === 'unpriced')).not.toHaveProperty('price')
    expect(result.models.find(entry => entry.id === 'paidWrite')).not.toHaveProperty('price')
  })
  it('takes official protocol URLs from the listing and keeps custom prefixes', () => {
    const entry = pricedGoEntry({ api: protocolEntry('messages', { base_url: 'https://opencode.ai/new/anthropic/v1/' }) })
    expect(readModelDirectory(modelsDocument({ a: entry }), DEFAULT_BASE_URL).models.get('a')?.baseURL).toBe('https://opencode.ai/new/anthropic/v1')
    expect(readModelDirectory(modelsDocument({ a: entry }), CONSOLE_BASE_URL).models.get('a')?.baseURL).toBe('https://opencode.ai/new/anthropic/v1')
    expect(modelBaseURL('responses', CONSOLE_BASE_URL)).toBe('https://opencode.ai/inference/openai/v1')
    expect(modelBaseURL('messages', CONSOLE_BASE_URL)).toBe('https://opencode.ai/inference/anthropic/v1')
    expect(modelBaseURL('generate-content', CONSOLE_BASE_URL)).toBe('https://opencode.ai/inference/google/v1beta')
    expect(readModelDirectory(modelsDocument({ a: entry }), 'https://custom.example/prefix/v1/').models.get('a')?.baseURL).toBe('https://custom.example/prefix/v1')
  })
  it('filters Console free-tier chat models on the Console pay-as-you-go gateway while keeping paid models and Go free models', () => {
    const doc = modelsDocument({
      'paid-claude': modelEntry({
        api: protocolEntry('messages', { base_url: 'https://opencode.ai/inference/anthropic/v1' }),
        cost: { text: { input: { price: 2 }, output: { price: 10 } } },
      }),
      'paid-gpt': pricedGoEntry({
        api: protocolEntry('responses', { base_url: 'https://opencode.ai/inference/openai/v1' }),
        cost: { text: { input: { price: 1 }, output: { price: 4 } } },
      }),
      'console-free': modelEntry({
        api: protocolEntry('chat-completions', { base_url: 'https://opencode.ai/inference/openai/v1' }),
        cost: { text: { input: { price: 0 }, output: { price: 0 } } },
      }),
    })
    const consoleDir = readModelDirectory(doc, CONSOLE_BASE_URL)
    expect([...consoleDir.models.keys()].sort()).toEqual(['paid-claude', 'paid-gpt'])
    expect(consoleDir.details.has('console-free')).toBe(false)
    expect(consoleDir.details.get('paid-gpt')).not.toHaveProperty('goMonthlyUsage')

    const goDir = readModelDirectory(doc, DEFAULT_BASE_URL)
    expect(goDir.models.has('console-free')).toBe(true)
    expect(goDir.details.get('paid-gpt')?.goMonthlyUsage).toBe(15)

    const gpt = consoleDir.models.get('paid-gpt')!
    expect(selectTransport(configOf(CONSOLE_BASE_URL), gpt, { stableSession: true }))
      .toEqual({ transport: 'websocket', reason: 'configured' })
  })
  it('reads standard Console chat prices without applying batch or optional service tiers', () => {
    const cost = { text: { input: { price: 1 }, output: { price: 4 } } }
    const dated = { when: { date: { gte: '2027-01-01' } }, factor: 2 }
    const entry = (...multipliers: unknown[]) => modelEntry({ cost: { ...cost, multipliers } })
    const directory = readModelDirectory(modelsDocument({
      regular: entry({ when: { batch: { equals: true } }, factor: { text: 0.5 } }),
      dated: entry({ when: { service_tier: { equals: 'priority' } }, factor: { text: 2 } }, dated),
      unknown: entry({ when: { future: { equals: true } }, factor: 3 }),
    }), CONSOLE_BASE_URL)
    expect(directory.models.get('regular')?.price).toEqual({ input: 1, output: 4, cacheRead: 0, cacheWrite: 0 })
    expect(directory.details.get('dated')?.pricingMultipliers).toEqual([dated])
    expect(directory.models.get('unknown')?.price).toBeUndefined()
  })

  it('switches the catalog and inference endpoint together without probing quota or falling back to Go', async () => {
    let baseURL = DEFAULT_BASE_URL
    const adapter = new OpencodeGoAdapter({ config: () => configOf(baseURL, { singleAccountId: 'primary' }), resolveApiKey: async () => 'fixture-key' })
    const urls: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input)
      urls.push(url)
      if (url.endsWith('/models')) {
        const endpoint = new URL('openai/v1', url.replace('/models', '')).href
        return Response.json(modelsDocument({
          [url.startsWith(CONSOLE_BASE_URL) ? 'console-paid' : 'go-paid']: pricedGoEntry({
            api: protocolEntry('chat-completions', { base_url: endpoint }),
          }),
        }))
      }
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer fixture-key')
      return new Response(textEvents.map(event => 'data: ' + event + '\n\n').join(''), {
        headers: { 'content-type': 'text/event-stream' },
      })
    })
    try {
      const models = async () => (await adapter.listModels(requestOf().provider)).map(model => model.id)
      expect(await models()).toEqual(['go-paid'])
      baseURL = CONSOLE_BASE_URL
      expect(await models()).toEqual(['console-paid'])
      const chunks = await drain(adapter.stream(requestOf({ model: 'console-paid' })))
      expect(chunks.at(-1)).toMatchObject({ reason: { kind: 'stop' } })
      expect(urls).toEqual([DEFAULT_BASE_URL + '/models', CONSOLE_BASE_URL + '/models',
        'https://opencode.ai/inference/openai/v1/chat/completions'])
      baseURL = DEFAULT_BASE_URL
      expect(await models()).toEqual(['go-paid'])
    } finally { await adapter.dispose() }
  })

  it('does not use listing credentials or headers for inference', () => {
    const result = model('future', modelEntry({ headers: { authorization: 'secret' }, api: protocolEntry('chat-completions', { headers: { 'x-key': 'secret' } }) }))
    expect(result).not.toHaveProperty('headers')
    expect(result.baseURL).toBe(url)
  })
  it('uses the endpoint reasoning declaration and temperature instead of family defaults', () => {
    const result = model('alias', modelEntry({
      canonical_id: 'deepseek/future',
      capabilities: { reasoning: { supported: true, effort: ['low', 'high'] }, temperature: true },
      api: protocolEntry('chat-completions', { compatibility: { reasoning_field: 'reasoning_content' },
        capabilities: { reasoning: { effort: ['max'] }, temperature: false } }),
    }))
    expect(result).toMatchObject({ efforts: ['max'], temperature: false, reasoningField: 'reasoning_content' })
  })
  it.each(['chat-completions', 'responses', 'messages'])('ignores unrelated tool and system flags for %s', protocol => {
    const result = model('future', modelEntry({ capabilities: { tools: { strict: true }, system_updates: true },
      api: protocolEntry(protocol, { capabilities: { tools: { updates: true } } }) }))
    const plain = model('future', modelEntry({ capabilities: {}, api: protocolEntry(protocol, { capabilities: {} }) }))
    expect(result).toEqual(plain)
  })
  it.each(['mimo-v2.6-flash', 'arbitrary-new-name'])('never invents reasoning levels for %s', id => {
    const result = model(id, modelEntry({ family: 'mimo', capabilities: { reasoning: { supported: true } } }))
    expect(result.efforts).toEqual([])
  })
  it('honors a protocol capability override of reasoning support', () => {
    const result = model('future', modelEntry({ api: protocolEntry('chat-completions', { capabilities: { reasoning: { supported: false } } }) }))
    expect(result.efforts).toEqual([])
  })
  it('recognizes reasoning.toggle on non-deepseek chat-completions families and exposes off', () => {
    const flashFast = model('deepseek-v4.1-flash-fast', modelEntry({
      family: 'deepseek-flash-fast',
      capabilities: { reasoning: { supported: true, toggle: true, effort: ['low', 'high', 'max'] } },
    }))
    const longcat = model('longcat-2.5', modelEntry({
      family: 'longcat',
      capabilities: { reasoning: { supported: true, toggle: true } },
    }))
    expect(flashFast.efforts).toEqual(['off', 'low', 'high', 'max'])
    expect(flashFast.disableThinking).toBe(true)
    expect(longcat.efforts).toEqual(['off'])
    expect(longcat.disableThinking).toBe(true)
  })
  it('marks absent or invalid prices unpriced in Go', () => {
    const body = modelsDocument({ absent: modelEntry({ cost: undefined }), invalid: modelEntry({ cost: { text: { input: { price: -1 }, output: { price: 0 } } } }), valid: modelEntry() })
    const go = readModelDirectory(body, url)
    expect([...go.models.keys()]).toEqual(['absent', 'invalid', 'valid'])
    expect(go.models.get('absent')).not.toHaveProperty('price')
    expect(go.models.get('invalid')).not.toHaveProperty('price')
    expect(go.models.get('valid')?.price).toEqual({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 })
  })
})

describe('cache freshness and degradation', () => {
  it('reuses snapshots during the TTL and coalesces concurrent forced refreshes', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody(['future']) })
    const instance = catalog(gateway.url)
    const first = await instance.snapshot()
    expect(await instance.snapshot()).toBe(first)
    expect(gateway.modelListings).toBe(1)
    const snapshots = await Promise.all(Array.from({ length: 8 }, () => instance.snapshot(true)))
    expect(snapshots.every(snapshot => snapshot === snapshots[0])).toBe(true)
    expect(gateway.modelListings).toBe(2)
    gateway.setModelListing(200, listingBody(['new']))
    vi.setSystemTime(Date.now() + 60_000)
    expect([...(await instance.snapshot()).models.keys()]).toEqual(['new'])
    expect(gateway.modelListings).toBe(3)
  })
  it('serves known models during a background refresh, while manual and unknown calls wait', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody(['old']) })
    const release = Promise.withResolvers<Response>()
    let delayed = false
    const fetcher = vi.fn((input, init) => delayed ? release.promise : fetch(input, init)) as typeof fetch
    const instance = catalog(gateway.url, { fetcher })
    const first = await instance.snapshot()
    vi.setSystemTime(Date.now() + 60_000)
    delayed = true
    const known = instance.forModel('old')
    const manual = instance.snapshot(true)
    const unknown = instance.forModel('new')
    const completed = vi.fn()
    void manual.then(completed); void unknown.then(completed)
    expect(await known).toBe(first)
    expect(completed).not.toHaveBeenCalled()
    release.resolve(Response.json(listingBody(['new'])))
    expect((await unknown).models.has('new')).toBe(true)
    await manual
    expect(fetcher).toHaveBeenCalledTimes(2)
    delayed = false; gateway.setModelListing(200, listingBody(['new']))
    expect((await instance.forModel('old')).models.has('old')).toBe(false)
  })
  it('waits beyond the stale grace window even after a failed refresh', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody(['old']) })
    const release = Promise.withResolvers<Response>()
    const refreshStarted = Promise.withResolvers<void>()
    let delayed = false
    const instance = catalog(gateway.url, { fetcher: (input, init) => {
      if (!delayed) return fetch(input, init)
      refreshStarted.resolve()
      return release.promise
    } })
    await instance.snapshot()
    gateway.setModelListing(503, {})
    await instance.snapshot(true)
    vi.setSystemTime(Date.now() + 360_001)
    delayed = true
    const completed = vi.fn()
    const pending = instance.forModel('old').then(completed)
    await refreshStarted.promise
    expect(completed).not.toHaveBeenCalled()
    release.resolve(Response.json(listingBody(['old'])))
    await pending
    expect(completed).toHaveBeenCalledOnce()
  })
  it('revalidates unknown and previously unconfigured ids within a fresh TTL', async () => {
    const gateway = await mockGateway({ status: 200, body: modelsDocument({ bad: modelEntry({ api: {} }) }) })
    const instance = catalog(gateway.url)
    await instance.snapshot()
    await expect(instance.forModel('bad')).rejects.toMatchObject({ code: 'MODEL_METADATA_UNAVAILABLE' })
    gateway.setModelListing(200, listingBody(['new', 'bad']))
    expect((await instance.forModel('new')).models.has('new')).toBe(true)
    expect((await instance.forModel('bad')).models.has('bad')).toBe(true)
    expect(gateway.modelListings).toBe(3)
  })
  it.each([{}, { data: [null, { id: 1 }] }, '{broken'])('retains the last verified snapshot on malformed data %j', async body => {
    const gateway = await mockGateway({ status: 200, body: listingBody(['kept']) })
    const instance = catalog(gateway.url)
    await instance.snapshot()
    gateway.setModelListing(200, body)
    const failed = await instance.snapshot(true)
    expect(failed.live).toBe(false)
    expect([...failed.models.keys()]).toEqual(['kept'])
    await expect(discoverCatalogModels(instance)).rejects.toMatchObject({ code: 'DISCOVERY_FAILED' })
  })
  it('uses a verified empty listing across memory, disk and subsequent outages', async () => {
    const gateway = await mockGateway({ status: 200, body: listingBody(['retired']) })
    const instance = catalog(gateway.url)
    await instance.snapshot()
    gateway.setModelListing(200, { data: [] })
    expect((await instance.snapshot(true)).models.size).toBe(0)
    gateway.setModelListing(503, {})
    expect((await instance.snapshot(true)).models.size).toBe(0)
    expect((await catalog(gateway.url).snapshot(true)).models.size).toBe(0)
  })
  it('distinguishes a cold unreachable listing from a confirmed unknown model', async () => {
    const gateway = await mockGateway({ status: 503, body: {} })
    const adapter = new OpencodeGoAdapter({ config: () => configOf(gateway.url), resolveApiKey: async () => 'key' })
    await expect(adapter.resolveModel('dsh-opencode-go', 'missing')).rejects.toMatchObject({ code: 'DISCOVERY_FAILED' })
    gateway.setModelListing(200, { data: [] })
    await adapter.catalogOf(configOf(gateway.url)).snapshot(true)
    await expect(adapter.resolveModel('dsh-opencode-go', 'missing')).rejects.toMatchObject({ code: 'UNKNOWN_MODEL' })
  })
  it('keeps endpoint and HTTP diagnostics in settings and clears them after recovery', async () => {
    const gateway = await mockGateway({ status: 503, body: {} })
    const instance = catalog(gateway.url)
    const failed = await discoverSettingsModels(instance)
    expect(failed).toMatchObject({ stale: true, models: [], error: expect.stringContaining('HTTP 503') })
    expect(failed.error).toContain(`${gateway.url}/models`)
    gateway.setModelListing(200, listingBody(['recovered']))
    expect(await discoverSettingsModels(instance)).toMatchObject({ stale: false, updatedAt: expect.any(Number) })
  })
  it('backs off failed refreshes and caps retries at one minute', async () => {
    const gateway = await mockGateway({ status: 503, body: {} })
    const instance = catalog(gateway.url)
    await instance.snapshot()
    for (const delay of [5000, 10000, 20000, 40000, 60000, 60000]) {
      const calls = gateway.modelListings
      vi.setSystemTime(Date.now() + delay - 1)
      await instance.snapshot()
      expect(gateway.modelListings).toBe(calls)
      vi.setSystemTime(Date.now() + 1)
      await instance.snapshot()
      expect(gateway.modelListings).toBe(calls + 1)
    }
    gateway.setModelListing(200, listingBody(['ready']))
    expect((await instance.snapshot(true)).live).toBe(true)
    vi.setSystemTime(Date.now() + 59_999)
    await instance.snapshot()
    expect(gateway.modelListings).toBe(8)
  })
  it('preserves mixed-row warnings and clears them on a clean refresh', async () => {
    const body = modelsDocument({
      valid: modelEntry({ capabilities: { reasoning: { supported: true, toggle: true, effort: ['low', 'high'] } } }),
    })
    body.data.push(null as never)
    const gateway = await mockGateway({ status: 200, body })
    const onWarning = vi.fn(), instance = catalog(gateway.url, { onWarning })
    const initial = await discoverSettingsModels(instance)
    expect(initial.warning).toContain('1 of 2')
    expect(initial.models[0]?.efforts).toEqual(['off', 'low', 'high'])
    expect(onWarning).toHaveBeenCalledOnce()
    gateway.setModelListing(200, listingBody(['valid']))
    expect((await discoverSettingsModels(instance)).warning).toBeUndefined()
  })
  it('honors cancellation before initialization and on a cached model lookup', async () => {
    const fetcher = vi.fn(async () => Response.json(listingBody(['ready'])))
    const instance = catalog(url, { fetcher })
    const controller = new AbortController()
    const stopped = instance.snapshot(true, controller.signal)
    controller.abort(new Error('cancelled before initialization'))
    const aborted = { code: 'ABORTED', cause: controller.signal.reason }
    await expect(stopped).rejects.toMatchObject(aborted)
    expect(fetcher).not.toHaveBeenCalled()
    const snapshot = await instance.snapshot(true)
    expect(snapshot.models.has('ready')).toBe(true)
    await expect(instance.forModel('ready', controller.signal)).rejects.toMatchObject(aborted)
    expect(await instance.forModel('ready')).toBe(snapshot)
    expect(fetcher).toHaveBeenCalledOnce()
  })

  it('cancels one waiter without aborting the shared transport or other waiter', async () => {
    const release = Promise.withResolvers<Response>(), started = Promise.withResolvers<void>()
    let signal: AbortSignal | null | undefined
    const instance = catalog(url, { fetcher: async (_input, init) => { signal = init?.signal; started.resolve(); return release.promise } })
    const controller = new AbortController()
    const cancelled = instance.snapshot(true, controller.signal).catch(error => error)
    const other = instance.snapshot(true)
    await started.promise
    controller.abort()
    expect(await cancelled).toMatchObject({ code: 'ABORTED', cause: controller.signal.reason })
    expect(signal?.aborted).toBe(false)
    release.resolve(Response.json(listingBody(['ready'])))
    expect((await other).models.has('ready')).toBe(true)
  })

  it('cancels one discovery caller while the shared refresh keeps serving others', async () => {
    const release = Promise.withResolvers<Response>(), started = Promise.withResolvers<void>()
    let signal: AbortSignal | null | undefined
    const instance = catalog(url, { fetcher: async (_input, init) => { signal = init?.signal; started.resolve(); return release.promise } })
    const controller = new AbortController()
    const cancelled = discoverCatalogModels(instance, controller.signal).catch(error => error)
    const other = discoverCatalogModels(instance)
    await started.promise
    controller.abort(new Error('caller stopped discovery'))
    expect(await cancelled).toMatchObject({ code: 'ABORTED', cause: controller.signal.reason })
    expect(signal?.aborted).toBe(false)
    release.resolve(Response.json(listingBody(['ready'])))
    expect((await other).map(model => model.id)).toEqual(['ready'])
    const preAborted = new AbortController()
    preAborted.abort(new Error('already stopped'))
    expect(await discoverCatalogModels(instance, preAborted.signal).catch(error => error))
      .toMatchObject({ code: 'ABORTED', cause: preAborted.signal.reason })
  })
})

describe('persistent source caches', () => {
  it('persists raw declarations and safe ETags, revalidates 304 and preserves timestamps on failure', async () => {
    const requests: Headers[] = []
    const responses = [Response.json(listingBody(['saved']), { headers: { etag: '"v1"' } }),
      new Response(null, { status: 304, headers: { etag: 'W/"v2"' } }), new Response(null, { status: 503 })]
    const onPricesReady = vi.fn()
    const instance = catalog(url, { onPricesReady, fetcher: async (_input, init) => { requests.push(new Headers(init?.headers)); return responses.shift()! } })
    await instance.snapshot(true)
    vi.setSystemTime(Date.now() + 1000)
    const verified = await instance.snapshot(true)
    const saved = await readCatalogCache(catalogCachePath(), `${url}/models`)
    expect(saved).toMatchObject({ etag: 'W/"v2"', savedAtMs: verified.updatedAtMs, body: listingBody(['saved']) })
    expect(requests[0].has('authorization')).toBe(false)
    expect(requests[1].get('if-none-match')).toBe('"v1"')
    expect(requests[0].get('user-agent')).toMatch(/^deepseek-harness\//)
    if (process.platform !== 'win32') expect((await stat(catalogCachePath())).mode & 0o777).toBe(0o600)
    vi.setSystemTime(Date.now() + 1000)
    expect((await instance.snapshot(true)).updatedAtMs).toBe(verified.updatedAtMs)
    expect((await readCatalogCache(catalogCachePath(), `${url}/models`))?.savedAtMs).toBe(saved?.savedAtMs)
    expect(onPricesReady).toHaveBeenCalledOnce()
  })
  it('restores offline models immediately, shares refreshes, and publishes the committed catalog', async () => {
    await catalog(url, { fetcher: async () => Response.json(listingBody(['saved']), { headers: { etag: '"saved"' } }) }).snapshot(true)
    const release = Promise.withResolvers<Response>(), onRefresh = vi.fn(), fetcher = vi.fn(() => release.promise)
    const instance = catalog(url, { fetcher, onRefresh })
    const early = await instance.snapshot()
    expect(early).toMatchObject({ live: false, updatedAtMs: expect.any(Number) })
    expect([...early.models.keys()]).toEqual(['saved'])
    const manual = instance.snapshot(true), unknown = instance.forModel('new')
    release.resolve(Response.json(listingBody(['new'])))
    expect([...(await manual).models.keys()]).toEqual(['new'])
    expect((await unknown).models.has('new')).toBe(true)
    expect(onRefresh).toHaveBeenCalledOnce()
    expect(fetcher).toHaveBeenCalledOnce()
  })
  it('retains disk data through offline refreshes without advertising a cold static table', async () => {
    await catalog(url, { fetcher: async () => Response.json(listingBody(['saved'])) }).snapshot(true)
    const offline = catalog(url, { fetcher: async () => { throw new Error('offline') } })
    const snapshot = await offline.snapshot(true)
    expect(snapshot.live).toBe(false)
    expect([...snapshot.models.keys()]).toEqual(['saved'])
    await expect(discoverCatalogModels(offline)).rejects.toMatchObject({ code: 'DISCOVERY_FAILED' })
    expect((await catalog('https://other.example/v1', { fetcher: async () => { throw new Error('offline') } }).snapshot(true)).models.size).toBe(0)
  })
  it.each(['broken JSON', 'wrong version', 'wrong source', 'future timestamp', 'bad etag', 'invalid body', 'oversized'])('ignores corrupt caches: %s', async mode => {
    const path = catalogCachePath()
    await mkdir(dirname(path), { recursive: true })
    const saved = { version: 1, sourceURL: `${url}/models`, savedAtMs: Date.now(), body: listingBody(['poison']) }
    const content = mode === 'broken JSON' ? '{broken' : mode === 'oversized' ? ' '.repeat(MODEL_LISTING_MAX_BYTES + 5000)
      : JSON.stringify({ ...saved, ...mode === 'wrong version' ? { version: 0 } : mode === 'wrong source' ? { sourceURL: 'elsewhere' }
        : mode === 'future timestamp' ? { savedAtMs: Date.now() + 1000 } : mode === 'bad etag' ? { etag: 'x\r\nsecret' } : { body: {} } })
    await writeFile(path, content)
    const requests: Headers[] = []
    const instance = catalog(url, { fetcher: async (_input, init) => { requests.push(new Headers(init?.headers)); return Response.json(listingBody(['clean'])) } })
    expect([...(await instance.snapshot()).models.keys()]).toEqual(['clean'])
    expect(requests[0].has('if-none-match')).toBe(false)
  })
  it('keeps the last valid file when an online response is malformed', async () => {
    await catalog(url, { fetcher: async () => Response.json(listingBody(['saved'])) }).snapshot(true)
    const before = await readFile(catalogCachePath(), 'utf8')
    const result = await catalog(url, { fetcher: async () => Response.json({}) }).snapshot(true)
    expect(result.models.has('saved')).toBe(true)
    expect(await readFile(catalogCachePath(), 'utf8')).toBe(before)
  })
  it('keeps successful online discovery when persistence is unavailable', async () => {
    await mkdir(dirname(catalogCachePath()), { recursive: true })
    await mkdir(catalogCachePath())
    expect((await catalog(url, { fetcher: async () => Response.json(listingBody(['online'])) }).snapshot(true)).live).toBe(true)
  })
  it('writes complete files atomically under concurrent writers and removes temporary files', async () => {
    const snapshots = await Promise.all(Array.from({ length: 8 }, () => catalog(url, { fetcher: async () => Response.json(listingBody(['complete'])) }).snapshot(true)))
    expect(snapshots.every(snapshot => snapshot.live)).toBe(true)
    expect((await readCatalogCache(catalogCachePath(), `${url}/models`))?.body).toEqual(listingBody(['complete']))
    expect(await readdir(dirname(catalogCachePath()))).toEqual(['go.models.json'])
    expect(await writeCatalogCache(catalogCachePath(), `${url}/models`, { savedAtMs: Date.now(), body: 'x'.repeat(MODEL_LISTING_MAX_BYTES + 5000) })).toBe(false)
  })
  it.each(['"safe"', 'W/"safe"', 'bad', '"bad\r\n"', 'x'.repeat(1025)])('validates HTTP ETags %j', value => {
    expect(catalogETag(value)).toBe(['"safe"', 'W/"safe"'].includes(value) ? value : undefined)
  })
})

describe('directory transport and manager', () => {
  it.each([
    { name: 'identity', compress: (body: Buffer) => body, headers: {} },
    { name: 'gzip', compress: gzipSync, headers: { 'content-encoding': 'gzip' } },
    { name: 'deflate', compress: deflateSync, headers: { 'content-encoding': 'deflate' } },
    { name: 'brotli', compress: brotliCompressSync, headers: { 'content-encoding': 'br' } },
    { name: 'lost gzip header', compress: gzipSync, headers: {} },
  ])('reads full declarations over real HTTP with $name', async ({ compress, headers }) => {
    const gateway = await mockGateway({ status: 200, body: listingBody(['dynamic']), responseBodyTransform: body => compress(body), responseHeaders: headers })
    const snapshot = await catalog(gateway.url).snapshot(true)
    expect(snapshot.live).toBe(true)
    expect(snapshot.models.get('dynamic')).toMatchObject({ id: 'dynamic', contextWindow: 262144, maxTokens: 131072 })
    expect(gateway.headers[0]['accept-encoding']).toBe('gzip')
  })
  it.each(['json', 'size', 'timeout', 'connection'])('retains data on a transport %s failure with useful diagnostics', async mode => {
    let failing = false
    const instance = catalog(url, { fetcher: async () => {
      if (!failing) return Response.json(listingBody(['saved']))
      if (mode === 'json') return new Response('{broken')
      if (mode === 'size') return new Response('x'.repeat(MODEL_LISTING_MAX_BYTES + 1))
      if (mode === 'timeout') throw new DOMException('timed out', 'TimeoutError')
      throw Object.assign(new Error('connection failed'), { code: 'ECONNRESET' })
    } })
    await instance.snapshot(true); failing = true
    const result = await discoverSettingsModels(instance)
    expect(result.stale).toBe(true)
    expect(result.models.map(model => model.id)).toEqual(['saved'])
    expect(result.error).toContain(mode === 'json' ? 'invalid JSON' : mode === 'size' ? 'byte limit' : mode === 'timeout' ? 'timed out' : 'ECONNRESET')
  })
  it('uses a bounded 30-second discovery deadline', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    await catalog(url, { fetcher: async () => Response.json({ data: [] }) }).snapshot(true)
    expect(timeout).toHaveBeenCalledWith(30_000)
  })
  it('refuses directory redirects, reports the diagnostic URL and does not follow them', async () => {
    const requests: (RequestInit | undefined)[] = []
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(init)
      return new Response(null, { status: 302, headers: { location: 'http://127.0.0.1:1/models' } })
    }) as typeof fetch
    const onFallback = vi.fn()
    const snapshot = await catalog(url, { fetcher, onFallback }).snapshot(true)
    expect(snapshot.live).toBe(false)
    expect(snapshot.failure).toMatchObject({ code: 'DISCOVERY_FAILED', message: expect.stringContaining('HTTP 302') })
    expect(fetcher).toHaveBeenCalledOnce()
    expect(requests[0]?.redirect).toBe('error')
    expect(onFallback).toHaveBeenCalledOnce()
    expect(onFallback.mock.calls[0]?.[0]?.url).toBe(`${url}/models`)
  })
  it('never reports a credential-bearing directory URL through the fallback channel', async () => {
    const onFallback = vi.fn()
    expect(() => catalog('https://user:directory-secret@gateway.example/v1')).toThrow(/must not embed credentials/)
    try { catalog('https://user:directory-secret@gateway.example/v1') } catch (error) {
      expect(String(error)).not.toContain('directory-secret')
    }
    await catalog(url, { fetcher: async () => { throw Object.assign(new Error('offline'), { code: 'ECONNRESET' }) }, onFallback }).snapshot(true)
    expect(onFallback.mock.calls[0]?.[0]?.url).toBe(`${url}/models`)
    expect(onFallback.mock.calls[0]?.[0]?.url).not.toContain('@')
  })
  it('rebuilds only the changed source and ignores late refresh notifications from replaced catalogs', async () => {
    const release = Promise.withResolvers<Response>(), onRefresh = vi.fn()
    let calls = 0
    const transport = { forProxy: () => async () => ++calls === 1 ? Response.json(listingBody(['old'])) : release.promise } as unknown as ProxyTransport
    const manager = new GoCatalogManager({ transport, onRefresh })
    const config = configOf(url)
    const old = manager.forConfig(config)
    await old.snapshot()
    vi.setSystemTime(Date.now() + 60_000)
    await old.forModel('old')
    const next = manager.forConfig({ ...config, baseURL: 'https://new.example/v1' })
    expect(next).not.toBe(old)
    release.resolve(Response.json(listingBody(['late'])))
    await old.snapshot(true)
    expect(onRefresh).not.toHaveBeenCalled()
  })
  it('reuses the catalog and updates TTL when only refreshMinutes changes, while recreating on endpoint or proxy changes', async () => {
    const gateway = await mockGateway({ status: 200, body: modelsDocument({ priced: pricedGoEntry() }) })
    const transport = new ProxyTransport()
    try {
      const manager = new GoCatalogManager({ transport })
      const config = configOf(gateway.url, { refreshMinutes: 60 })
      const instance = manager.forConfig(config)
      const first = await instance.snapshot()
      const expectedPrice = { input: 0.66, output: 1.98, cacheRead: 0.022, cacheWrite: 0, multipliers: true }
      expect(first.models.get('priced')?.price).toEqual(expectedPrice)
      expect(gateway.modelListings).toBe(1)

      // Advance 5 minutes: snapshot is still fresh under 60-minute TTL.
      vi.setSystemTime(Date.now() + 5 * 60_000)
      expect(await instance.snapshot()).toBe(first)
      expect(gateway.modelListings).toBe(1)

      // Shortening refreshMinutes reuses the instance, preserves peek() + pricing, and invalidates TTL for next snapshot().
      gateway.setModelListing(200, modelsDocument({ priced: pricedGoEntry(), added: modelEntry() }))
      const reused = manager.forConfig({ ...config, refreshMinutes: 1 })
      expect(reused).toBe(instance)
      expect(reused.peek()).toBe(first)
      expect(reused.peek()?.models.get('priced')?.price).toEqual(expectedPrice)

      const refreshed = await reused.snapshot()
      expect(gateway.modelListings).toBe(2)
      expect(refreshed.models.has('added')).toBe(true)

      // Increasing refreshMinutes preserves freshness across an interval that would have expired under the old setting.
      vi.setSystemTime(Date.now() + 2 * 60_000)
      const extended = manager.forConfig({ ...config, refreshMinutes: 60 })
      expect(extended).toBe(instance)
      expect(await extended.snapshot()).toBe(refreshed)
      expect(gateway.modelListings).toBe(2)

      // Changing refreshMinutes mid-flight preserves the pending refresh instead of discarding it.
      const release = Promise.withResolvers<Response>()
      const pendingGateway = await mockGateway({ status: 200, body: modelsDocument({ alpha: pricedGoEntry() }) })
      let fetches = 0
      const pendingTransport = {
        forProxy: () => async () => ++fetches === 1 ? release.promise : Response.json(modelsDocument({ beta: modelEntry() })),
      } as unknown as ProxyTransport
      const pendingManager = new GoCatalogManager({ transport: pendingTransport })
      const pendingCfg = configOf(pendingGateway.url, { refreshMinutes: 60 })
      const pendingCatalog = pendingManager.forConfig(pendingCfg)
      const inFlight = pendingCatalog.snapshot(true)
      const stillSame = pendingManager.forConfig({ ...pendingCfg, refreshMinutes: 1 })
      expect(stillSame).toBe(pendingCatalog)
      release.resolve(Response.json(modelsDocument({ alpha: pricedGoEntry() })))
      expect((await inFlight).models.has('alpha')).toBe(true)
      expect(stillSame.peek()?.models.has('alpha')).toBe(true)
      expect(fetches).toBe(1)

      // Changing baseURL or proxyURL still creates a brand-new OpencodeGoCatalog instance.
      expect(manager.forConfig({ ...config, baseURL: 'https://other.example/v1' })).not.toBe(instance)
      expect(manager.forConfig({ ...config, proxyURL: 'http://127.0.0.1:7890' })).not.toBe(instance)
    } finally {
      await transport.dispose()
    }
  })
})

describe('settings RPC and lifecycle', () => {
  it('returns the Go declarations through the real Host RPC codec', async () => {
    const go = await mockGateway({ status: 200, body: modelsDocument({ same: modelEntry(), bad: modelEntry({ api: {} }) }) })
    const ctx = context(); await mountRemotes(ctx)
    const first = catalog(go.url)
    await ctx.plugin(GoModelsService, { catalog: () => first })
    const read = () => invokeRemote(ctx, { namespace: 'opencodeGoModels', method: 'read', args: {} })
    const result = parseGoModelCatalog(await read())
    expect(result.models.map(model => [model.id, model.configurationMissing])).toEqual([['same', undefined], ['bad', true]])
    expect(result.updatedAt).toEqual(expect.any(Number))
    expect(result.models[0]).not.toHaveProperty('source')
  })
  it('validates catalog timestamps and modality fields in the wire contract', () => {
    const value = { models: [{ id: 'same', inputModalities: ['application/pdf', 'image/png', 'text'] }], stale: false,
      updatedAt: Date.now(), warning: 'partial' }
    expect(parseGoModelCatalog(value)).toMatchObject({ models: [{ inputModalities: ['text', 'image', 'pdf'] }], updatedAt: value.updatedAt, warning: value.warning })
    for (const updatedAt of [-1, NaN, Infinity, 1.5, '1', 8_640_000_000_000_001]) expect(() => parseGoModelCatalog({ ...value, updatedAt })).toThrow(/timestamp/)
    expect(() => parseGoModelCatalog({ ...value, error: 1 })).toThrow(/status/)
    expect(() => parseGoModelCatalog({ ...value, warning: 3 })).toThrow(/warning/)
    const price = { input: 1, output: 4, cacheRead: 0.1, cacheWrite: 1.25, multipliers: true,
      tiers: [{ inputTokensAbove: 200000, input: 2, output: 8, cacheRead: 0.1, cacheWrite: 1.25 }] }
    expect(parseGoModelCatalog({ ...value, models: [{ id: 'same', price }] }).models[0]?.price).toEqual(price)
    for (const broken of [{ ...price, input: -1 }, { ...price, output: '4' }, { ...price, cacheRead: Number.NaN }]) {
      expect(parseGoModelCatalog({ ...value, models: [{ id: 'same', price: broken }] }).models[0]?.price).toBeUndefined()
    }
    const zeroThresholdPrice = { ...price, tiers: [{ ...price.tiers[0], inputTokensAbove: 0 }] }
    expect(parseGoModelCatalog({ ...value, models: [{ id: 'same', price: zeroThresholdPrice }] }).models[0]?.price)
      .toEqual(zeroThresholdPrice)
    for (const tiers of [[{ ...price.tiers[0], inputTokensAbove: -1 }], [{ ...price.tiers[0], inputTokensAbove: 1.5 }],
      [{ ...price.tiers[0], inputTokensAbove: Number.NaN }], [{ ...price.tiers[0], cacheWrite: -1 }], 'free']) {
      expect(parseGoModelCatalog({ ...value, models: [{ id: 'same', price: { ...price, tiers } }] }).models[0]?.price)
        .toEqual({ input: 1, output: 4, cacheRead: 0.1, cacheWrite: 1.25, multipliers: true })
    }
    const goMonthlyUsage = 15
    const parsedQuota = parseGoModelCatalog({ ...value, models: [{
      id: 'same', goMonthlyUsage, pricingMultipliers: peakMultipliers,
    }] }).models[0]!
    expect(parsedQuota.goMonthlyUsage).toEqual(goMonthlyUsage)
    expect(parsedQuota.pricingMultipliers).toEqual(peakMultipliers)
    const brokenQuota = parseGoModelCatalog({ ...value, models: [{
      id: 'same', goMonthlyUsage: 0, pricingMultipliers: [{ factor: -1, when: {} }],
    }] }).models[0]!
    expect(brokenQuota.id).toBe('same')
    expect(brokenQuota.goMonthlyUsage).toBeUndefined()
    expect(brokenQuota.pricingMultipliers).toBeUndefined()
  })
  it('keeps unconfigured rows in settings/discovery and out of the Host picker until repaired', async () => {
    const gateway = await mockGateway({ status: 200, body: modelsDocument({ bad: modelEntry({ api: {} }), valid: modelEntry() }) })
    const config = configOf(gateway.url), adapter = new OpencodeGoAdapter({ config: () => config, resolveApiKey: async () => 'key' })
    const ctx = context(); await ctx.plugin(LlmRuntime); ctx.llm.registerAdapter(['dsh-opencode-go'], adapter)
    expect((await ctx.llm.listModels('dsh-opencode-go')).map(model => model.id)).toEqual(['valid'])
    expect((await discoverSettingsModels(adapter.catalogOf(config))).models).toContainEqual(expect.objectContaining({ id: 'bad', configurationMissing: true }))
    expect(await discoverCatalogModels(adapter.catalogOf(config))).toContainEqual(expect.objectContaining({ id: 'bad' }))
    await expect(ctx.llm.resolveModelInfo('dsh-opencode-go', 'bad')).rejects.toMatchObject({ code: 'MODEL_METADATA_UNAVAILABLE' })
    gateway.setModelListing(200, listingBody(['bad', 'valid']))
    expect((await adapter.resolveModel('dsh-opencode-go', 'bad')).id).toBe('bad')
  })
  it('uses own boolean overrides and lifecycle defaults without confusing the two routes', () => {
    expect(isModelEnabled({ id: 'a', deprecated: true })).toBe(false)
    expect(isModelEnabled({ id: 'a', deprecated: true }, { modelVisibility: { a: true } })).toBe(true)
    expect(isModelEnabled({ id: 'a' }, { modelVisibility: Object.create({ a: false }) })).toBe(true)
    expect(isModelEnabled({ id: 'a', configurationMissing: true }, { modelVisibility: { a: true } })).toBe(false)
    expect(() => PlainConfig({ modelVisibility: { a: 'false' } })).toThrow()
  })
  it('keeps catalog history separate from manual overrides and lifecycle defaults', () => {
    expect(PlainConfig()).toMatchObject({ autoEnableNewModels: true, knownModelIds: [], deferredModelIds: [] })
    expect(() => PlainConfig({ autoEnableNewModels: 'true' as never })).toThrow()
    expect(() => PlainConfig({ knownModelIds: [42 as never] })).toThrow()
    const settings = { autoEnableNewModels: false, knownModelIds: ['a', 'b'], modelVisibility: { b: false, old: true } }
    expect(isModelEnabled({ id: 'a' }, settings)).toBe(true)
    expect(isModelEnabled({ id: 'a', deprecated: true }, settings)).toBe(false)
    expect(isModelEnabled({ id: 'b' }, settings)).toBe(false)
    expect(isModelEnabled({ id: 'old', deprecated: true }, settings)).toBe(true)
    expect(isModelEnabled({ id: 'old', configurationMissing: true }, settings)).toBe(false)
    expect(isModelEnabled({ id: 'new' }, settings)).toBe(false)
    expect(isModelEnabled({ id: 'new' }, { ...settings, modelVisibility: Object.create({ new: true }) })).toBe(false)
  })
  it('saves new deferred IDs even when the previous list contains duplicates', () => {
    const settings = PlainConfig({ autoEnableNewModels: false, deferredModelIds: ['x', 'x'] })
    expect(autoEnableModelOps([{ id: 'b' }], settings, true)).toContainEqual({
      op: 'set', path: ['deferredModelIds'], value: ['x', 'b'],
    })
  })
  it('excludes unconfigured, deprecated, and manually hidden models from knownModelIds when disabling auto-enable', () => {
    const initial = [
      { id: 'a' },
      { id: 'b', configurationMissing: true },
      { id: 'c', deprecated: true },
      { id: 'd', deprecated: true },
      { id: 'e' },
    ]
    const settings = PlainConfig({
      autoEnableNewModels: true,
      modelVisibility: { b: true, d: true, e: false },
    })
    const ops = autoEnableModelOps(initial, settings, false)
    expect(ops).toEqual([
      { op: 'set', path: ['autoEnableNewModels'], value: false },
      { op: 'set', path: ['knownModelIds'], value: ['a', 'd'] },
    ])

    const disabledSettings = PlainConfig({
      ...settings,
      autoEnableNewModels: false,
      knownModelIds: ['a', 'd'],
    })
    expect(isModelEnabled({ id: 'a' }, disabledSettings)).toBe(true)
    expect(isModelEnabled({ id: 'd', deprecated: true }, disabledSettings)).toBe(true)
    expect(isModelEnabled({ id: 'e' }, disabledSettings)).toBe(false)
    // When b becomes configured (without explicit override) or c becomes non-deprecated, they must stay disabled.
    const cleanDisabled = PlainConfig({
      autoEnableNewModels: false,
      knownModelIds: (ops[1]!.value as string[]),
      modelVisibility: { d: true, e: false },
    })
    expect(isModelEnabled({ id: 'b' }, cleanDisabled)).toBe(false)
    expect(isModelEnabled({ id: 'c' }, cleanDisabled)).toBe(false)
    expect(isModelEnabled({ id: 'a' }, cleanDisabled)).toBe(true)
    expect(isModelEnabled({ id: 'd' }, cleanDisabled)).toBe(true)
    expect(isModelEnabled({ id: 'e' }, cleanDisabled)).toBe(false)

    // While b and c remain unconfigured/deprecated, re-enabling auto-enable must not pollute deferredModelIds.
    const stillUnavailable = [
      { id: 'a' },
      { id: 'b', configurationMissing: true },
      { id: 'c', deprecated: true },
      { id: 'd', deprecated: true },
      { id: 'e' },
    ]
    expect(autoEnableModelOps(stillUnavailable, cleanDisabled, true)).toEqual([
      { op: 'set', path: ['autoEnableNewModels'], value: true },
      { op: 'set', path: ['knownModelIds'], value: [] },
    ])

    // If b became configured and c became non-deprecated while auto-enable was off, resuming auto-enable defers them.
    const nowAvailable = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }, { id: 'e' }]
    expect(autoEnableModelOps(nowAvailable, cleanDisabled, true)).toEqual([
      { op: 'set', path: ['autoEnableNewModels'], value: true },
      { op: 'set', path: ['knownModelIds'], value: [] },
      { op: 'set', path: ['deferredModelIds'], value: ['b', 'c'] },
    ])
  })
  it('uses real UTC calendar dates for the seven-day badge and sorts deprecated models last', () => {
    const now = Date.parse('2026-11-02T23:59:59Z')
    expect(isNewModel({ id: 'a', releaseDate: '2026-10-27' }, now)).toBe(true)
    expect(isNewModel({ id: 'a', releaseDate: '2026-10-26' }, now)).toBe(false)
    expect(isNewModel({ id: 'a', releaseDate: '2026-11-03' }, now)).toBe(false)
    expect(isNewModel({ id: 'a', releaseDate: '2026-02-30' }, now)).toBe(false)
    expect(sortModels([{ id: 'old' }, { id: 'retired', deprecated: true }, { id: 'new', releaseDate: '2026-11-02' }], now).map(model => model.id)).toEqual(['new', 'old', 'retired'])
  })
  it('prefers WebSocket on the official gateway and respects an explicit HTTP setting', () => {
    expect(PlainConfig({})).toMatchObject({ baseURL: DEFAULT_BASE_URL, transport: 'websocket' })
    expect(PlainConfig({ transport: 'http' }).transport).toBe('http')
  })
  it('probes the Go endpoint safely without leaking proxy credentials', async () => {
    const gateway = await mockGateway({ status: 200, body: modelsDocument({ alpha: modelEntry(), beta: modelEntry() }) })
    const ok = await probeGatewayEndpoint(gateway.url)
    expect(ok).toMatchObject({ ok: true, status: 200, modelCount: 2 })
    expect(ok.latencyMs).toBeGreaterThanOrEqual(0)

    const badStatus = await mockGateway({ status: 502, body: { error: 'bad gateway' } })
    const failed = await probeGatewayEndpoint(badStatus.url)
    expect(failed).toMatchObject({ ok: false, status: 502, error: 'HTTP 502' })

    const ctx = context()
    await mountRemotes(ctx)
    const transport = new ProxyTransport()
    const config = configOf(gateway.url)
    await ctx.plugin(GoModelsService, {
      catalog: () => catalog(gateway.url),
      config: () => config,
      transport,
    })
    const probe = await invokeRemote(ctx, {
      namespace: 'opencodeGoModels',
      method: 'probe',
      args: { input: { baseURL: gateway.url } },
    }) as { ok: boolean; modelCount?: number }
    expect(probe.ok).toBe(true)
    expect(probe.modelCount).toBe(2)

    for (const baseURL of ['invalid?tenant=private', 'ftp://example.test/' + 'x'.repeat(1800) + '?tenant=private']) {
      const invalid = await invokeRemote(ctx, { namespace: 'opencodeGoModels', method: 'probe', args: { input: { baseURL } } }) as { ok: boolean; error: string }
      expect(invalid.ok).toBe(false)
      expect(invalid.error.length).toBeLessThanOrEqual(1024)
      expect(invalid.error).not.toContain('private')
    }
    const badProxy = await invokeRemote(ctx, {
      namespace: 'opencodeGoModels',
      method: 'probe',
      args: { input: { baseURL: gateway.url, proxyURL: 'ftp://secretUser:secretPass@proxy.test:8080' } },
    }) as { ok: boolean; error?: string }
    expect(badProxy.ok).toBe(false)
    expect(badProxy.error).not.toContain('secretUser')
    expect(badProxy.error).not.toContain('secretPass')
    await transport.dispose()
  })
  it('does not retire or replace the shared transport dispatcher when probing draft proxies', async () => {
    const gateway = await mockGateway({ status: 200, body: modelsDocument({ alpha: modelEntry(), beta: modelEntry() }) })
    const ctx = context()
    await mountRemotes(ctx)
    const transport = new ProxyTransport()
    try {
      const liveDispatcher = transport.dispatcherFor('http://127.0.0.1:7890/')
      expect(liveDispatcher).toBeDefined()
      const config = configOf(gateway.url, { proxyURL: 'http://127.0.0.1:7890/' })
      await ctx.plugin(GoModelsService, {
        catalog: () => catalog(gateway.url),
        config: () => config,
        transport,
      })

      const directProbe = await invokeRemote(ctx, {
        namespace: 'opencodeGoModels',
        method: 'probe',
        args: { input: { baseURL: gateway.url, proxyURL: '' } },
      }) as { ok: boolean; modelCount?: number }
      expect(directProbe).toMatchObject({ ok: true, modelCount: 2 })
      expect(transport.dispatcherFor('http://127.0.0.1:7890/')).toBe(liveDispatcher)

      const draftProxyProbe = await invokeRemote(ctx, {
        namespace: 'opencodeGoModels',
        method: 'probe',
        args: { input: { baseURL: gateway.url, proxyURL: 'http://127.0.0.1:9999/' } },
      }) as { ok: boolean; error?: string }
      expect(draftProxyProbe.ok).toBe(false)
      expect(transport.dispatcherFor('http://127.0.0.1:7890/')).toBe(liveDispatcher)
    } finally {
      await transport.dispose()
    }
  })
  it('rejects non-owner RPC calls to read and probe without making any outbound HTTP requests, while allowing owner and in-process calls', async () => {
    const gateway = await mockGateway({ status: 200, body: modelsDocument({ alpha: modelEntry() }) })
    const ctx = context()
    await mountRemotes(ctx)
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const onRefresh = vi.fn()
    await ctx.plugin(GoModelsService, {
      catalog: () => catalog(gateway.url),
      config: () => configOf(gateway.url),
      onRefresh,
    })
    const service = ctx.get('opencodeGoModels') as GoModelsService
    vi.spyOn(ctx.remoteAccess, 'decide').mockReturnValue({ kind: 'allow' })
    const guestPeer: PeerScope = {
      id: 'models-guest' as PeerScope['id'], ctx, principal: { kind: 'guest' } as never,
      signal: new AbortController().signal, interactions: 'none', dispose: () => ctx.fiber.dispose(),
    }

    try {
      await expect(ctx.typertGateway.invoke({
        namespace: 'opencodeGoModels',
        method: 'read',
        args: {},
        peer: guestPeer,
      })).rejects.toMatchObject({ code: 'gateway/bad-request', message: expect.stringMatching(/owner/) })
      for (const input of [{ baseURL: gateway.url }, { baseURL: gateway.url, proxyURL: 'http://127.0.0.1:9999/' }]) {
        await expect(ctx.typertGateway.invoke({
          namespace: 'opencodeGoModels',
          method: 'probe',
          args: { input },
          peer: guestPeer,
        })).rejects.toMatchObject({ code: 'gateway/bad-request', message: expect.stringMatching(/owner/) })
      }
      expect(fetchSpy).not.toHaveBeenCalled()
      expect(onRefresh).not.toHaveBeenCalled()
      expect(gateway.paths).toEqual([])
      expect(gateway.modelListings).toBe(0)

      await expect(invokeRemote(ctx, {
        namespace: 'opencodeGoModels',
        method: 'read',
        args: {},
      })).resolves.toMatchObject({ models: [expect.objectContaining({ id: 'alpha' })] })
      await expect(service.read()).resolves.toMatchObject({ models: [expect.objectContaining({ id: 'alpha' })] })
      await expect(invokeRemote(ctx, {
        namespace: 'opencodeGoModels',
        method: 'probe',
        args: { input: { baseURL: gateway.url } },
      })).resolves.toMatchObject({ ok: true, modelCount: 1 })
      await expect(service.probe({ baseURL: gateway.url })).resolves.toMatchObject({ ok: true, modelCount: 1 })
    } finally {
      fetchSpy.mockRestore()
    }
  })
})
