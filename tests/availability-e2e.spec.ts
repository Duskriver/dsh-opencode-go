import { afterEach, describe, expect, it, vi } from 'vitest'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { markAgentLoopRequest } from '@deepseek-ai/dsh-llm'
import AgentRegistry, { agentEvents, type Agent, type SessionStartSource } from '@deepseek-ai/dsh-agent'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import { apply } from '../src/index.ts'
import { Config, type LiveConfig, type OpencodeGoConfig } from '../src/config.ts'
import { PROVIDER_ID, type GoAccount } from '../src/contracts.ts'
import { configOf, context, invokeRemote, mountRemotes, requestOf } from './support/host.ts'
import { fixtureModels, modelEntry, modelsDocument, protocolEntry } from './support/data.ts'

type AccountBehavior =
  | { kind: 'ok'; text?: string; delayMs?: number }
  | { kind: 'rate-limit'; retryAfterSec: number }
  | { kind: 'rate-limit-then-ok'; remainingFailures: number; retryAfterSec: number }
  | { kind: 'quota'; style?: 'go-limit' | 'credits-402' }
  | { kind: 'auth-401' }
  | { kind: 'mid-stream-error'; partialText: string }

interface GatewayHit {
  key: string
  path: string
  sessionId: string | undefined
}

const labServers: Server[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await Promise.all(labServers.splice(0).map(server => new Promise<void>(resolve => {
    server.closeAllConnections()
    server.close(() => { resolve() })
  })))
})

function extractKey(req: IncomingMessage): string {
  const auth = req.headers.authorization
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) return auth.slice('Bearer '.length)
  const apiKey = req.headers['x-api-key']
  if (typeof apiKey === 'string') return apiKey
  const googleKey = req.headers['x-goog-api-key']
  return typeof googleKey === 'string' ? googleKey : ''
}

function writeGoogleStream(res: ServerResponse, text: string): void {
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const events = [
    { candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 2, totalTokenCount: 6 } },
  ]
  for (const event of events) res.write(`data: ${JSON.stringify(event)}\n\n`)
  res.end()
}

function writeOpenAiStream(res: ServerResponse, text: string): void {
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const events = [
    JSON.stringify({ choices: [{ delta: { role: 'assistant', content: '' }, index: 0, finish_reason: null }] }),
    JSON.stringify({ choices: [{ delta: { content: text }, index: 0, finish_reason: null }] }),
    JSON.stringify({ choices: [{ delta: {}, index: 0, finish_reason: 'stop' }], usage: { prompt_tokens: 4, completion_tokens: 2 } }),
    '[DONE]',
  ]
  for (const event of events) res.write(`data: ${event}\n\n`)
  res.end()
}

function writeAnthropicStream(res: ServerResponse, text: string): void {
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const events: Array<[string, unknown]> = [
    ['message_start', { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'minimax-m2.5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 4, output_tokens: 0 } } }],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 2 } }],
    ['message_stop', { type: 'message_stop' }],
  ]
  for (const [name, payload] of events) res.write(`event: ${name}\ndata: ${JSON.stringify(payload)}\n\n`)
  res.end()
}

/** Key-aware local HTTP gateway supporting both OpenAI and Anthropic protocols and per-key fault injection. */
async function createLabGateway() {
  const behaviors = new Map<string, AccountBehavior>()
  const hits: GatewayHit[] = []
  const listing = modelsDocument({
    ...fixtureModels(),
    'gemini-lab-pro': modelEntry({ name: 'Gemini Lab Pro', api: protocolEntry('generate-content') }),
  })

  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => { chunks.push(chunk) })
    req.on('end', () => {
      const path = req.url ?? ''
      if ((path === '/models' || path === '/v1/models') && req.method === 'GET') {
        const payload = Buffer.from(JSON.stringify(listing))
        res.writeHead(200, { 'content-type': 'application/json', 'content-length': String(payload.byteLength) })
        res.end(payload)
        return
      }
      const key = extractKey(req)
      const sessionHeader = req.headers['x-opencode-session']
      hits.push({ key, path, sessionId: typeof sessionHeader === 'string' ? sessionHeader : undefined })
      const behavior = behaviors.get(key) ?? { kind: 'ok' }
      const isAnthropic = path.includes('/messages')
      const isGoogle = path.includes(':streamGenerateContent')

      const respond = (): void => {
        if (behavior.kind === 'rate-limit-then-ok') {
          if (behavior.remainingFailures > 0) {
            behavior.remainingFailures -= 1
            res.writeHead(429, {
              'content-type': 'application/json',
              'retry-after': String(behavior.retryAfterSec),
            })
            res.end(JSON.stringify({ error: { type: 'RateLimitError', message: 'Transient burst limit' } }))
            return
          }
        }
        if (behavior.kind === 'rate-limit') {
          res.writeHead(429, {
            'content-type': 'application/json',
            'retry-after': String(behavior.retryAfterSec),
          })
          res.end(JSON.stringify({ error: { type: 'RateLimitError', message: 'Too many requests' } }))
          return
        }
        if (behavior.kind === 'quota') {
          if (behavior.style === 'credits-402') {
            res.writeHead(402, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ error: { type: 'CreditsError', message: 'Insufficient credits for account' } }))
          } else {
            res.writeHead(429, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ error: { type: 'GoUsageLimitError', message: 'Monthly usage limit exceeded' } }))
          }
          return
        }
        if (behavior.kind === 'auth-401') {
          res.writeHead(401, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: { type: 'AuthError', message: 'Invalid API key' } }))
          return
        }
        if (behavior.kind === 'mid-stream-error') {
          res.writeHead(200, { 'content-type': 'text/event-stream' })
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { role: 'assistant', content: '' }, index: 0, finish_reason: null }] })}\n\n`)
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: behavior.partialText }, index: 0, finish_reason: null }] })}\n\n`)
          res.write(`data: ${JSON.stringify({ error: { message: 'Upstream stream dropped mid-response' } })}\n\n`)
          res.end()
          return
        }
        const reply = behavior.kind === 'ok' && behavior.text ? behavior.text : `ok:${key}`
        if (isAnthropic) writeAnthropicStream(res, reply)
        else if (isGoogle) writeGoogleStream(res, reply)
        else writeOpenAiStream(res, reply)
      }

      if (behavior.kind === 'ok' && behavior.delayMs) setTimeout(respond, behavior.delayMs)
      else respond()
    })
  })

  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve) })
  labServers.push(server)
  const address = server.address() as { port: number }
  return {
    url: `http://127.0.0.1:${address.port}/v1`,
    hits,
    setBehavior: (key: string, behavior: AccountBehavior) => { behaviors.set(key, behavior) },
    clearHits: () => { hits.length = 0 },
  }
}

async function mountLabHost(options: {
  accounts?: readonly GoAccount[]
  keys?: Record<string, string>
  autoSwitch?: boolean
  autoAssignSubagents?: boolean
  excludeDefaultFromSubagentPool?: boolean
  useProjection?: boolean
} = {}) {
  const ctx: Context = context()
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(SessionStore)
  await mountRemotes(ctx, false)

  const gateway = await createLabGateway()
  const accounts: GoAccount[] = [...(options.accounts ?? [
    { id: 'acc-1', name: 'Primary', apiKeyEnv: 'KEY_1', participateInSubagentPool: true },
    { id: 'acc-2', name: 'Backup-2', apiKeyEnv: 'KEY_2', participateInSubagentPool: true },
    { id: 'acc-3', name: 'Backup-3', apiKeyEnv: 'KEY_3', participateInSubagentPool: true },
  ])]
  const secrets = new Map<string, string>(Object.entries(options.keys ?? {
    KEY_1: 'sk-lab-1',
    KEY_2: 'sk-lab-2',
    KEY_3: 'sk-lab-3',
  }))

  let config: OpencodeGoConfig = configOf(gateway.url, {
    apiKeyEnv: accounts[0]!.apiKeyEnv,
    accounts,
    autoSwitch: options.autoSwitch ?? true,
    autoAssignSubagents: options.autoAssignSubagents ?? false,
    excludeDefaultFromSubagentPool: options.excludeDefaultFromSubagentPool ?? false,
  })
  let revision = 0

  // Provide real settings + credentials services so RPC commands (replace-key, remove, toggle) run end-to-end.
  ctx.provide('settings', {
    describe: () => [{ ns: 'opencode-go', revision, value: structuredClone(config) }],
    mutate: async (ns: string, ops: readonly { op: 'set'; path: string[]; value: unknown }[], expected?: number) => {
      if (ns !== 'opencode-go' || expected !== revision) throw new Error('SETTINGS_CONFLICT')
      const next = { ...config, ...Object.fromEntries(ops.map(op => [op.path[0], structuredClone(op.value)])) }
      config = next
      revision++
      ctx.emit('settings/document-updated', 'opencode-go')
      ctx.emit('loader/volatile-update', [])
    },
  } as never)

  ctx.provide('credentials', {
    describe: async (ref: string) => {
      const bare = ref.replace(/^env:/, '')
      return { ref, configured: secrets.has(bare), writable: true }
    },
    resolve: async (ref: string) => {
      const bare = ref.replace(/^env:/, '')
      return secrets.has(bare) ? { ref, value: secrets.get(bare)!, source: 'lab' } : undefined
    },
    set: async (ref: string, value: string) => {
      const bare = ref.replace(/^env:/, '')
      secrets.set(bare, value)
      ctx.emit('credentials/reference-updated' as never, bare as never)
    },
    unset: async (ref: string) => {
      const bare = ref.replace(/^env:/, '')
      secrets.delete(bare)
      ctx.emit('credentials/reference-updated' as never, bare as never)
    },
  } as never)

  const projections = new Map<string, { mode: string; seq: number }>()
  if (options.useProjection) {
    ctx.provide('sessionProjections' as never, {
      snapshot: (session: Agent['session']) => ({
        values: { subagent: projections.get(session.id) ?? null },
      }),
    } as never)
  }

  const live = Object.fromEntries(Object.keys(Config()).map(key =>
    [key, { get: () => config[key as keyof OpencodeGoConfig] }])) as LiveConfig
  apply(ctx, live)

  // Wait for initial async credential verification to publish health states.
  await vi.waitFor(async () => {
    const pool = await invokeRemote(ctx, { namespace: 'opencodeGoAccounts', method: 'readSubagentPool', args: {} }) as {
      accounts: Array<{ state: string }>
    }
    expect(pool.accounts.every(row => row.state !== 'unknown')).toBe(true)
  })

  const publishAgent = async (id: string, opts: {
    owner?: Agent
    source?: SessionStartSource
    projection?: { mode: string; seq: number; ownSeq: boolean }
  } = {}): Promise<Agent> => {
    const session = ctx.sessions.create(SessionId(id), opts.owner
      ? { meta: { origin: 'subagent', parentSession: opts.owner.id } } : undefined)
    if (opts.projection) {
      projections.set(session.id, { mode: opts.projection.mode, seq: opts.projection.seq })
      ;(session as unknown as { isOwnSeq: (seq: number) => boolean }).isOwnSeq = () => opts.projection!.ownSeq
    }
    const agent = { id: session.id, session, ctx } as Agent
    ctx.agents.enter(agent, opts.owner)
    await ctx.agents.announce(agent, opts.source ?? 'startup')
    return agent
  }

  const runModelStep = async (agent: Agent, opts: { model?: string; step?: number; turn?: number; signal?: AbortSignal } = {}) => {
    const signal = opts.signal ?? new AbortController().signal
    const model = opts.model ?? 'deepseek-v4.1-flash'
    const proposal = await agentEvents(ctx, agent).waterfall(
      'agent/request',
      { turn: opts.turn ?? 1, step: opts.step ?? 1, signal },
      async () => ({ provider: PROVIDER_ID, model }),
    )
    const call = await ctx.llm.prepareCall(proposal, signal)
    const chunks = await Array.fromAsync(call.stream(markAgentLoopRequest(requestOf({ ...call.config, sessionId: agent.id, signal }))))
    const text = chunks.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.text).join('')
    return { chunks, text, finish: chunks.at(-1) }
  }

  const executeCommand = (command: Record<string, unknown>) =>
    invokeRemote(ctx, { namespace: 'opencodeGoAccounts', method: 'execute', args: { command } })

  const readSession = (agent: Agent) =>
    invokeRemote(ctx, { namespace: 'opencodeGoAccounts', method: 'readSession', args: { sessionId: agent.id } })

  const readPool = () =>
    invokeRemote(ctx, { namespace: 'opencodeGoAccounts', method: 'readSubagentPool', args: {} })

  return { ctx, gateway, secrets, publishAgent, runModelStep, executeCommand, readSession, readPool }
}

describe('end-to-end availability: automatic backup account fallback', () => {
  it('borrows backup temporarily on 429 rate-limit, skips cooling primary, and returns to primary after Retry-After expires', async () => {
    const lab = await mountLabHost({ autoSwitch: true })
    const parent = await lab.publishAgent('parent-rl')
    const baseNow = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(baseNow)

    lab.gateway.setBehavior('sk-lab-1', { kind: 'rate-limit', retryAfterSec: 5 })
    const first = await lab.runModelStep(parent, { step: 1 })
    expect(first.text).toBe('ok:sk-lab-2')
    expect(await lab.readSession(parent)).toMatchObject({
      ref: 'KEY_1',
      notice: { fromRef: 'KEY_1', toRef: 'KEY_2', reason: 'rate-limit' },
    })
    expect(lab.gateway.hits.map(hit => hit.key)).toEqual(['sk-lab-1', 'sk-lab-2'])

    // Within 5s cooldown window, primary is skipped locally without hitting gateway again.
    clock.mockReturnValue(baseNow + 2_000)
    lab.gateway.clearHits()
    const second = await lab.runModelStep(parent, { step: 2 })
    expect(second.text).toBe('ok:sk-lab-2')
    expect(lab.gateway.hits.map(hit => hit.key)).toEqual(['sk-lab-2'])

    // Once cooldown expires and primary recovers, conversation automatically returns to primary and clears notice.
    lab.gateway.setBehavior('sk-lab-1', { kind: 'ok' })
    clock.mockReturnValue(baseNow + 6_000)
    lab.gateway.clearHits()
    const third = await lab.runModelStep(parent, { step: 3 })
    expect(third.text).toBe('ok:sk-lab-1')
    expect(lab.gateway.hits.map(hit => hit.key)).toEqual(['sk-lab-1'])
    expect(await lab.readSession(parent)).toEqual({ ref: 'KEY_1' })
  })

  it('promotes backup to session primary on quota exhaustion while keeping new conversations on the global default', async () => {
    const lab = await mountLabHost({ autoSwitch: true })
    const convA = await lab.publishAgent('conv-a')
    const convB = await lab.publishAgent('conv-b')
    const baseNow = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(baseNow)

    lab.gateway.setBehavior('sk-lab-1', { kind: 'quota', style: 'go-limit' })
    const turn1 = await lab.runModelStep(convA, { step: 1 })
    expect(turn1.text).toBe('ok:sk-lab-2')
    expect(await lab.readSession(convA)).toMatchObject({
      ref: 'KEY_2',
      notice: { fromRef: 'KEY_1', toRef: 'KEY_2', reason: 'quota' },
    })

    // Even after the 5-minute quota cooldown passes and KEY_1 recovers, convA stays on promoted KEY_2 while new convB starts on KEY_1.
    lab.gateway.setBehavior('sk-lab-1', { kind: 'ok' })
    clock.mockReturnValue(baseNow + 6 * 60_000)
    lab.gateway.clearHits()

    const turn2 = await lab.runModelStep(convA, { step: 2 })
    expect(turn2.text).toBe('ok:sk-lab-2')
    const newConvTurn = await lab.runModelStep(convB, { step: 1 })
    expect(newConvTurn.text).toBe('ok:sk-lab-1')
    expect(lab.gateway.hits.map(hit => hit.key)).toEqual(['sk-lab-2', 'sk-lab-1'])
  })

  it('cascades across quota and 401 auth failures to backup #3 and unfreezes #1 immediately after replace-key', async () => {
    const lab = await mountLabHost({ autoSwitch: true })
    const conv = await lab.publishAgent('conv-cascade')

    lab.gateway.setBehavior('sk-lab-1', { kind: 'quota', style: 'credits-402' })
    lab.gateway.setBehavior('sk-lab-2', { kind: 'auth-401' })

    const first = await lab.runModelStep(conv, { step: 1 })
    expect(first.text).toBe('ok:sk-lab-3')
    expect(lab.gateway.hits.map(hit => hit.key)).toEqual(['sk-lab-1', 'sk-lab-2', 'sk-lab-3'])
    expect(await lab.readSession(conv)).toMatchObject({
      ref: 'KEY_3',
      notice: { fromRef: 'KEY_1', toRef: 'KEY_3', reason: 'quota' },
    })

    // Replace KEY_1 credential through the real account command RPC: new conversation immediately uses rotated key without waiting 5 minutes.
    expect(await lab.executeCommand({ kind: 'replace-key', ref: 'KEY_1', key: 'sk-lab-1-rotated' })).toBe('applied')
    const freshConv = await lab.publishAgent('conv-after-rotate')
    lab.gateway.clearHits()
    const rotated = await lab.runModelStep(freshConv, { step: 1 })
    expect(rotated.text).toBe('ok:sk-lab-1-rotated')
    expect(lab.gateway.hits.map(hit => hit.key)).toEqual(['sk-lab-1-rotated'])
  })

  it('never replays on a backup account after partial streamed text was already emitted', async () => {
    const lab = await mountLabHost({ autoSwitch: true })
    const conv = await lab.publishAgent('conv-partial')

    lab.gateway.setBehavior('sk-lab-1', { kind: 'mid-stream-error', partialText: 'partial-answer' })
    const result = await lab.runModelStep(conv, { step: 1 })
    expect(result.text).toBe('partial-answer')
    expect(result.finish).toMatchObject({ type: 'finish', reason: { kind: 'error' } })
    // Backup #2 and #3 were never called — zero duplicate billing or spliced output.
    expect(lab.gateway.hits.map(hit => hit.key)).toEqual(['sk-lab-1'])
  })

  it('bounds retries to one pass when all accounts fail and reports the earliest retryable RATE_LIMIT deadline', async () => {
    const lab = await mountLabHost({ autoSwitch: true })
    const conv = await lab.publishAgent('conv-all-fail')

    lab.gateway.setBehavior('sk-lab-1', { kind: 'rate-limit', retryAfterSec: 12 })
    lab.gateway.setBehavior('sk-lab-2', { kind: 'rate-limit', retryAfterSec: 3 })
    lab.gateway.setBehavior('sk-lab-3', { kind: 'auth-401' })

    const result = await lab.runModelStep(conv, { step: 1 })
    expect(lab.gateway.hits.map(hit => hit.key)).toEqual(['sk-lab-1', 'sk-lab-2', 'sk-lab-3'])
    expect(result.finish).toMatchObject({
      type: 'finish',
      reason: { kind: 'error', failure: { code: 'RATE_LIMIT' } },
    })
    const failure = result.finish?.type === 'finish' && result.finish.reason.kind === 'error' ? result.finish.reason.failure : undefined
    expect(failure?.providerRetryAfterMs).toBeGreaterThan(0)
    expect(failure?.providerRetryAfterMs).toBeLessThanOrEqual(4_000)
  })

  it('triggers seamless backup failover across Anthropic Messages and Google GenerateContent protocols as well as OpenAI', async () => {
    const lab = await mountLabHost({ autoSwitch: true })
    const anthropicConv = await lab.publishAgent('conv-anthropic')

    lab.gateway.setBehavior('sk-lab-1', { kind: 'quota', style: 'go-limit' })
    const anthropicRes = await lab.runModelStep(anthropicConv, { model: 'minimax-m3', step: 1 })
    expect(anthropicRes.text).toBe('ok:sk-lab-2')
    expect(lab.gateway.hits.map(hit => hit.key)).toEqual(['sk-lab-1', 'sk-lab-2'])
    expect(lab.gateway.hits.every(hit => hit.path.includes('/messages'))).toBe(true)
    expect(await lab.readSession(anthropicConv)).toMatchObject({
      ref: 'KEY_2',
      notice: { fromRef: 'KEY_1', toRef: 'KEY_2', reason: 'quota' },
    })

    // Fresh host for Google GenerateContent protocol failover verification.
    const googleLab = await mountLabHost({ autoSwitch: true })
    const googleConv = await googleLab.publishAgent('conv-google')
    googleLab.gateway.setBehavior('sk-lab-1', { kind: 'rate-limit', retryAfterSec: 10 })
    const googleRes = await googleLab.runModelStep(googleConv, { model: 'gemini-lab-pro', step: 1 })
    expect(googleRes.text).toBe('ok:sk-lab-2')
    expect(googleLab.gateway.hits.map(hit => hit.key)).toEqual(['sk-lab-1', 'sk-lab-2'])
    expect(googleLab.gateway.hits.every(hit => hit.path.includes(':streamGenerateContent'))).toBe(true)
    expect(await googleLab.readSession(googleConv)).toMatchObject({
      ref: 'KEY_1',
      notice: { fromRef: 'KEY_1', toRef: 'KEY_2', reason: 'rate-limit' },
    })
  })
})

describe('end-to-end availability: subagent assignment, concurrency, and isolation', () => {
  it('distributes 6 concurrent subagents 2/2/2 across 3 accounts and preserves sticky bindings across multi-step tool loops', async () => {
    const lab = await mountLabHost({ autoSwitch: true, autoAssignSubagents: true, excludeDefaultFromSubagentPool: false })
    const parent = await lab.publishAgent('parent-concurrent')
    const children = await Promise.all(Array.from({ length: 6 }, (_, i) => lab.publishAgent(`sub-${i}`, { owner: parent })))

    // Launch all 6 subagents concurrently on step 1.
    const step1 = await Promise.all(children.map(child => lab.runModelStep(child, { step: 1 })))
    const assigned = step1.map(res => res.text)
    const counts = assigned.reduce<Record<string, number>>((acc, key) => ({ ...acc, [key]: (acc[key] ?? 0) + 1 }), {})
    expect(counts).toEqual({ 'ok:sk-lab-1': 2, 'ok:sk-lab-2': 2, 'ok:sk-lab-3': 2 })

    // Steps 2 & 3 on every subagent stay strictly sticky on their originally bound account.
    for (const step of [2, 3]) {
      const results = await Promise.all(children.map(child => lab.runModelStep(child, { step })))
      expect(results.map(res => res.text)).toEqual(assigned)
    }
  })

  it('isolates parent on default account #1 and distributes 4 concurrent subagents strictly 2/2 across #2 and #3 when default is excluded', async () => {
    const lab = await mountLabHost({ autoSwitch: true, autoAssignSubagents: true, excludeDefaultFromSubagentPool: true })
    const parent = await lab.publishAgent('parent-isolated')
    const children = await Promise.all(Array.from({ length: 4 }, (_, i) => lab.publishAgent(`iso-${i}`, { owner: parent })))

    const parentRes = await lab.runModelStep(parent, { step: 1 })
    expect(parentRes.text).toBe('ok:sk-lab-1')

    lab.gateway.clearHits()
    const childRes = await Promise.all(children.map(child => lab.runModelStep(child, { step: 1 })))
    const counts = childRes.reduce<Record<string, number>>((acc, res) => ({ ...acc, [res.text]: (acc[res.text] ?? 0) + 1 }), {})
    expect(counts).toEqual({ 'ok:sk-lab-2': 2, 'ok:sk-lab-3': 2 })
    expect(lab.gateway.hits.some(hit => hit.key === 'sk-lab-1')).toBe(false)
  })

  it('keeps subagent failover inside the pool, never leaks to excluded default #1 when whole pool cools, and recovers after cooldown', async () => {
    const lab = await mountLabHost({ autoSwitch: true, autoAssignSubagents: true, excludeDefaultFromSubagentPool: true })
    const parent = await lab.publishAgent('parent-pool-failover')
    const baseNow = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(baseNow)

    // Subagent 1 gets KEY_2; KEY_2 rate-limits -> borrows KEY_3 inside pool.
    lab.gateway.setBehavior('sk-lab-2', { kind: 'rate-limit', retryAfterSec: 10 })
    const sub1 = await lab.publishAgent('sub-pf-1', { owner: parent })
    const res1 = await lab.runModelStep(sub1, { step: 1 })
    expect(res1.text).toBe('ok:sk-lab-3')
    expect(lab.gateway.hits.map(hit => hit.key)).toEqual(['sk-lab-2', 'sk-lab-3'])

    // Now KEY_3 also rate-limits -> whole pool (#2 and #3) is cooling.
    lab.gateway.setBehavior('sk-lab-3', { kind: 'rate-limit', retryAfterSec: 6 })
    const sub2 = await lab.publishAgent('sub-pf-2', { owner: parent })
    lab.gateway.clearHits()
    const res2 = await lab.runModelStep(sub2, { step: 1 })
    expect(res2.finish).toMatchObject({ type: 'finish', reason: { kind: 'error', failure: { code: 'RATE_LIMIT' } } })
    // Must never leak to excluded default sk-lab-1.
    expect(lab.gateway.hits.map(hit => hit.key)).toEqual(['sk-lab-3'])

    // A third subagent launched while both #2 and #3 are already cooling fails locally with 0 gateway hits and 0 leaks to #1.
    const sub3 = await lab.publishAgent('sub-pf-3', { owner: parent })
    lab.gateway.clearHits()
    const res3 = await lab.runModelStep(sub3, { step: 1 })
    expect(res3.finish).toMatchObject({ type: 'finish', reason: { kind: 'error', failure: { code: 'RATE_LIMIT' } } })
    expect(lab.gateway.hits).toHaveLength(0)

    // After 7s, KEY_3 cooldown expires -> sub3 retries and binds to KEY_3 cleanly.
    lab.gateway.setBehavior('sk-lab-3', { kind: 'ok' })
    clock.mockReturnValue(baseNow + 7_000)
    const recovered = await lab.runModelStep(sub3, { step: 2 })
    expect(recovered.text).toBe('ok:sk-lab-3')
    expect(lab.gateway.hits.map(hit => hit.key)).toEqual(['sk-lab-3'])
  })

  it('keeps parent turns, purpose calls, and ordinary inherited-descriptor forks out of subagent assignment', async () => {
    const lab = await mountLabHost({ autoSwitch: false, autoAssignSubagents: true, excludeDefaultFromSubagentPool: true, useProjection: true })
    const parent = await lab.publishAgent('parent-proj')
    const fork = await lab.publishAgent('ordinary-fork', {
      owner: parent,
      projection: { mode: 'continuable', seq: 3, ownSeq: false },
    })
    const realSub = await lab.publishAgent('real-subagent', {
      owner: parent,
      projection: { mode: 'continuable', seq: 1, ownSeq: true },
    })

    // Parent turn + purpose call + ordinary fork must all stay on default KEY_1 without advancing the subagent cursor.
    expect((await lab.runModelStep(parent, { step: 1 })).text).toBe('ok:sk-lab-1')
    const purposeChunks = await Array.fromAsync(lab.ctx.llm.stream(requestOf({ sessionId: realSub.id, purpose: 'session-title' })))
    expect(purposeChunks.filter(c => c.type === 'text-delta').map(c => c.text).join('')).toBe('ok:sk-lab-1')
    expect((await lab.runModelStep(fork, { step: 1 })).text).toBe('ok:sk-lab-1')

    // Real subagent gets the first eligible pool account (KEY_2).
    expect((await lab.runModelStep(realSub, { step: 1 })).text).toBe('ok:sk-lab-2')
  })

  it('handles live pool edits, deleting a bound subagent account, and duplicate-key folding without breaking active subagents', async () => {
    const lab = await mountLabHost({ autoSwitch: true, autoAssignSubagents: true, excludeDefaultFromSubagentPool: true })
    const parent = await lab.publishAgent('parent-live')
    const subA = await lab.publishAgent('sub-live-a', { owner: parent })
    const subB = await lab.publishAgent('sub-live-b', { owner: parent })

    expect((await lab.runModelStep(subA, { step: 1 })).text).toBe('ok:sk-lab-2')
    expect((await lab.runModelStep(subB, { step: 1 })).text).toBe('ok:sk-lab-3')

    // Uncheck KEY_3 live: already-bound subB keeps using KEY_3; newly created subC only gets KEY_2.
    expect(await lab.executeCommand({ kind: 'set-subagent-pool-participation', ref: 'KEY_3', value: false })).toBe('applied')
    expect((await lab.runModelStep(subB, { step: 2 })).text).toBe('ok:sk-lab-3')
    const subC = await lab.publishAgent('sub-live-c', { owner: parent })
    expect((await lab.runModelStep(subC, { step: 1 })).text).toBe('ok:sk-lab-2')

    // Re-enable KEY_3, then delete KEY_2 while subA is still running -> subA migrates to pool account KEY_3, never excluded KEY_1.
    expect(await lab.executeCommand({ kind: 'set-subagent-pool-participation', ref: 'KEY_3', value: true })).toBe('applied')
    expect(await lab.executeCommand({ kind: 'remove', ref: 'KEY_2' })).toBe('applied')
    lab.gateway.clearHits()
    expect((await lab.runModelStep(subA, { step: 2 })).text).toBe('ok:sk-lab-3')
    expect(lab.gateway.hits.map(hit => hit.key)).toEqual(['sk-lab-3'])

    // Rotate KEY_3 to match KEY_1 -> duplicate key folds out of pool immediately.
    expect(await lab.executeCommand({ kind: 'replace-key', ref: 'KEY_3', key: 'sk-lab-1' })).toBe('applied')
    const pool = await lab.readPool() as { configuredCount: number; eligibleRefs: string[]; ready: boolean }
    expect(pool).toMatchObject({ configuredCount: 1, eligibleRefs: [], ready: false })
  })

  it('survives a 12-way concurrent subagent wave under transient pool rate limits with 100% completion and zero default-account leaks', async () => {
    const lab = await mountLabHost({ autoSwitch: true, autoAssignSubagents: true, excludeDefaultFromSubagentPool: true })
    const parent = await lab.publishAgent('parent-chaos')
    const children = await Promise.all(Array.from({ length: 12 }, (_, i) => lab.publishAgent(`chaos-${i}`, { owner: parent })))

    // KEY_2 hits a transient 429 burst on its first request while KEY_3 stays healthy with slight jitter.
    lab.gateway.setBehavior('sk-lab-2', { kind: 'rate-limit-then-ok', remainingFailures: 1, retryAfterSec: 2 })
    lab.gateway.setBehavior('sk-lab-3', { kind: 'ok', delayMs: 5 })

    const [parentResult, ...childResults] = await Promise.all([
      lab.runModelStep(parent, { step: 1 }),
      ...children.map(child => lab.runModelStep(child, { step: 1 })),
    ])

    expect(parentResult.text).toBe('ok:sk-lab-1')
    expect(childResults).toHaveLength(12)
    for (const res of childResults) {
      expect(res.finish).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
      expect(['ok:sk-lab-2', 'ok:sk-lab-3']).toContain(res.text)
    }
    // Parent got exactly 1 hit on sk-lab-1; none of the 12 concurrent subagents ever leaked onto sk-lab-1.
    expect(lab.gateway.hits.filter(hit => hit.key === 'sk-lab-1')).toHaveLength(1)
  })
})
