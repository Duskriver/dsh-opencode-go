import { describe, afterEach, expect, it, vi } from 'vitest'
import { createServer } from 'node:http'
import { brotliCompressSync, deflateSync, gzipSync } from 'node:zlib'
import { Context } from '@deepseek-ai/cordis'
import { RemoteError, type PeerScope } from '@deepseek-ai/dsh-typert-protocol'
import { AccountIdentityRegistry, InvalidAccountProxy } from '../../src/host/account-access.ts'
import { GoUsageService } from '../../src/host/usage.ts'
import { CONSOLE_BASE_URL, parseGoUsage, PROFILE_ENTRY_ID } from '../../src/shared/contracts.ts'
import { fetchJsonResponse, readUsageError } from '../../src/host/transport.ts'
import { mountRemotes, invokeRemote } from '../support/host.ts'

describe("official quota RPC", () => {
  const window = { status: 'ok', percent: 10, resetsAt: '2026-09-21T00:00:00Z' }

  const usage = { rolling: { ...window, percent: 0 }, weekly: window, monthly: { ...window, percent: 7 } }

  const cleanups: Array<() => Promise<unknown>> = []

  afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close() })

  it('queries authenticated account usage through the actual Host RPC gateway and follows credential changes', async () => {
    const requests: Array<{ url?: string; auth?: string; encoding?: string }> = []
    let status = 200
    const server = createServer((req, res) => {
      requests.push({ url: req.url, auth: req.headers.authorization, encoding: req.headers['accept-encoding'] })
      res.writeHead(status, { 'Content-Type': 'application/json' })
      const body = Buffer.from(JSON.stringify(status === 200 ? { usage }
        : { error: { message: 'Invalid API key', credential: req.headers.authorization } }))
      res.end(req.headers['accept-encoding'] === 'identity' ? body : brotliCompressSync(body))
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    cleanups.push(() => new Promise<void>(resolve => server.close(() => resolve())))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('missing address')
    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    await mountRemotes(ctx)
    let key = 'first-key'
    await ctx.plugin(GoUsageService, {
      baseURL: () => `http://127.0.0.1:${address.port}/v1`, resolveApiKey: async () => key,
    })
    const read = () => invokeRemote(ctx, { namespace: 'opencodeGoUsage', method: 'read', args: {} })
    const first = await read()
    expect(first).toEqual({ ...usage, source: expect.any(String) })
    key = 'second-key'
    const second = await read()
    expect(second).toEqual({ ...usage, source: expect.any(String) })
    expect(second.source).not.toBe(first.source)
    expect(requests).toEqual([
      { url: '/v1/usage', auth: 'Bearer first-key', encoding: 'identity' },
      { url: '/v1/usage', auth: 'Bearer second-key', encoding: 'identity' },
    ])
    status = 401
    await expect(read()).rejects.toThrow('HTTP 401')
  })

  it.each(['gateway', 'proxy', 'account'])('does not send a credential after a %s change during resolution', async change => {
    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    const pending = Promise.withResolvers<string>()
    let baseURL = 'https://gateway.invalid/v1', proxyURL = '', refs = ['ACCOUNT_A']
    const fetcher = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected fetch'))
    try {
      const service = new GoUsageService(ctx, {
        baseURL: () => baseURL, proxyURL: () => proxyURL, accountRefs: () => refs,
        resolveApiKey: () => pending.promise,
      })
      const read = service.readAccount('ACCOUNT_A')
      if (change === 'gateway') baseURL = 'https://other.invalid/v1'
      if (change === 'proxy') proxyURL = 'http://proxy.invalid:8080'
      if (change === 'account') refs = []
      pending.resolve('fixture-key')
      await expect(read).rejects.toMatchObject({ code: 'opencode-go/usage-unavailable', details: { retainPrevious: false } })
      expect(fetcher).not.toHaveBeenCalled()
    } finally { fetcher.mockRestore() }
  })

  it.each([false, true])('does not let a late old-key resolution abort or overwrite a rotated usage fetch (withEvent=%s)', async withEvent => {
    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    const slowOld = Promise.withResolvers<string>()
    const fetchGate = Promise.withResolvers<Response>()
    let resolveCount = 0
    const onUsage = vi.fn()
    let liveSignal: AbortSignal | undefined
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => {
      liveSignal = init?.signal ?? undefined
      return fetchGate.promise
    })
    try {
      const service = new GoUsageService(ctx, {
        baseURL: () => 'https://gateway.invalid/v1',
        accountRefs: () => ['ACCOUNT_A'],
        resolveApiKey: () => (++resolveCount === 1 ? slowOld.promise : Promise.resolve('new-key')),
        onUsage,
      })

      const call1 = service.readAccount('ACCOUNT_A')
      await vi.waitFor(() => expect(resolveCount).toBe(1))
      if (withEvent) ctx.emit('credentials/reference-updated', 'ACCOUNT_A')

      const call2 = service.readAccount('ACCOUNT_A')
      await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1))
      expect(new Headers(fetcher.mock.calls[0][1]?.headers).get('authorization')).toBe('Bearer new-key')

      slowOld.resolve('old-key')
      await expect(call1).rejects.toMatchObject({
        code: 'opencode-go/usage-unavailable',
        details: { retryable: true, retainPrevious: false },
      })
      expect(liveSignal?.aborted).toBe(false)
      expect(fetcher).toHaveBeenCalledTimes(1)

      fetchGate.resolve(Response.json({ usage }))
      await expect(call2).resolves.toMatchObject({ rolling: usage.rolling, source: expect.any(String) })
      expect(onUsage).toHaveBeenCalledTimes(1)
      expect(onUsage).toHaveBeenCalledWith('ACCOUNT_A', 'new-key', 'https://gateway.invalid/v1', expect.any(Object))
    } finally { fetcher.mockRestore() }
  })

  it.each(['credential', 'proxy', 'removed-account', 'settings', 'dispose'] as const)(
    'aborts in-flight usage fetch and clears identity on %s invalidation',
    async trigger => {
      const ctx = new Context()
      cleanups.push(() => ctx.fiber.dispose())
      let proxyURL = ''
      let refs = ['ACCOUNT_A']
      const onUsage = vi.fn()
      let capturedSignal: AbortSignal | undefined
      const fetchGate = Promise.withResolvers<Response>()
      const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => {
        capturedSignal = init?.signal ?? undefined
        return new Promise<Response>((resolve, reject) => {
          capturedSignal?.addEventListener('abort', () => reject(capturedSignal!.reason), { once: true })
          void fetchGate.promise.then(resolve, reject)
        })
      })
      try {
        const service = new GoUsageService(ctx, {
          baseURL: () => 'https://gateway.invalid/v1',
          proxyURL: () => proxyURL,
          accountRefs: () => refs,
          resolveApiKey: async () => 'fixture-key',
          onUsage,
        })
        const pending = service.readAccount('ACCOUNT_A')
        await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1))

        if (trigger === 'credential') ctx.emit('credentials/reference-updated', 'ACCOUNT_A')
        if (trigger === 'proxy') {
          proxyURL = 'http://proxy.invalid:8080'
          ctx.emit('loader/volatile-update', [['proxyURL']])
        }
        if (trigger === 'removed-account') {
          refs = ['ACCOUNT_B']
          ctx.emit('loader/volatile-update', [['accounts']])
        }
        if (trigger === 'settings') {
          proxyURL = 'http://proxy.invalid:8080'
          ctx.emit('settings/document-updated', PROFILE_ENTRY_ID)
        }
        if (trigger === 'dispose') await ctx.fiber.dispose()

        await expect(pending).rejects.toMatchObject({
          code: 'opencode-go/usage-unavailable',
          details: { retryable: true, retainPrevious: false },
        })
        expect(capturedSignal?.aborted).toBe(true)
        fetchGate.resolve(Response.json({ usage }))
        expect(onUsage).not.toHaveBeenCalled()
      } finally { fetcher.mockRestore() }
    },
  )

  it('aborts in-flight default read() on credentials/reference-updated even without activeRef', async () => {
    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    let capturedSignal: AbortSignal | undefined
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => {
      capturedSignal = init?.signal ?? undefined
      return new Promise<Response>((_resolve, reject) => {
        capturedSignal?.addEventListener('abort', () => reject(capturedSignal!.reason), { once: true })
      })
    })
    try {
      const service = new GoUsageService(ctx, {
        baseURL: () => 'https://gateway.invalid/v1',
        resolveApiKey: async () => 'fixture-key',
      })
      const pending = service.read()
      await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1))

      ctx.emit('credentials/reference-updated', 'OPENCODE_API_KEY')
      await expect(pending).rejects.toMatchObject({
        code: 'opencode-go/usage-unavailable',
        details: { retryable: true, retainPrevious: false },
      })
      expect(capturedSignal?.aborted).toBe(true)
    } finally { fetcher.mockRestore() }
  })

  it('keeps unavailable or malformed usage distinct from zero', () => {
    expect(parseGoUsage(usage).rolling.percent).toBe(0)
    for (const value of [null, {}, { ...usage, weekly: {} }, { ...usage, weekly: { ...window, percent: NaN } }]) {
      expect(() => parseGoUsage(value)).toThrow('Invalid OpenCode Go usage response')
    }
  })

  it('rejects a window percentage outside 0..100 rather than rendering it raw', () => {
    for (const percent of [100.5, 5000, 1e308]) {
      expect(() => parseGoUsage({ ...usage, rolling: { ...window, percent } })).toThrow('Invalid OpenCode Go usage response')
    }
    expect(parseGoUsage({ ...usage, rolling: { ...window, percent: 100 } }).rolling.percent).toBe(100)
  })

  it('reads named accounts through the real RPC contract without switching the active account or exposing keys', async () => {
    const calls: string[] = []
    let status = 200
    const server = createServer((req, res) => {
      calls.push(req.headers.authorization ?? '')
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ usage }))
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    cleanups.push(() => new Promise<void>(resolve => server.close(() => resolve())))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('missing address')
    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    await mountRemotes(ctx)
    const active = 'ACCOUNT_A'
    let backupKey = 'backup-private-key'
    await ctx.plugin(GoUsageService, {
      baseURL: () => `http://127.0.0.1:${address.port}/v1`, activeRef: () => active,
      accountRefs: () => ['ACCOUNT_A', 'ACCOUNT_B'],
      resolveApiKey: async ref => ref === 'ACCOUNT_B' ? backupKey : 'primary-private-key',
      lastSwitch: () => ({ fromRef: 'ACCOUNT_A', toRef: 'ACCOUNT_B', reason: 'credential', at: 1 }),
    })
    const readAccount = (ref: string) => invokeRemote(ctx, { namespace: 'opencodeGoUsage', method: 'readAccount', args: { ref } })
    const first = await readAccount('ACCOUNT_A')
    const backup = await readAccount('ACCOUNT_B')
    expect(first.source).not.toBe(backup.source)
    expect((await readAccount('ACCOUNT_A')).source).toBe(first.source)
    backupKey = 'rotated-private-key'
    const rotated = await readAccount('ACCOUNT_B')
    expect(rotated.source).not.toBe(backup.source)
    expect(active).toBe('ACCOUNT_A')
    expect(calls).toEqual(['Bearer primary-private-key', 'Bearer backup-private-key', 'Bearer primary-private-key', 'Bearer rotated-private-key'])
    await expect(readAccount('NOT_A_SAVED_ACCOUNT')).rejects.toMatchObject({ code: 'gateway/bad-request' })
    expect(calls).toHaveLength(4)
    expect(JSON.stringify([first, backup, rotated])).not.toContain('private-key')
    status = 401
    await expect(invokeRemote(ctx, { namespace: 'opencodeGoUsage', method: 'read', args: {} }))
      .rejects.toMatchObject({ details: { retainPrevious: false,
        lastSwitch: { fromRef: 'ACCOUNT_A', toRef: 'ACCOUNT_B', reason: 'credential', at: 1 } } })
  })

  async function usageReader(body: Buffer, headers: Record<string, string> = {}) {
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json', ...headers })
      res.end(body)
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    cleanups.push(() => new Promise<void>(resolve => server.close(() => resolve())))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('missing address')
    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    await mountRemotes(ctx)
    await ctx.plugin(GoUsageService, {
      baseURL: () => `http://127.0.0.1:${address.port}/v1`, resolveApiKey: async () => 'fixture-key',
    })
    return () => invokeRemote(ctx, { namespace: 'opencodeGoUsage', method: 'read', args: {} })
  }

  it.each([
    { encoding: 'br', compress: brotliCompressSync },
    { encoding: 'gzip', compress: gzipSync },
    { encoding: 'deflate', compress: deflateSync },
  ])('reads $encoding usage decoded by fetch through Host RPC', async ({ encoding, compress }) => {
    const read = await usageReader(compress(Buffer.from(JSON.stringify({ usage }))),
      { 'content-encoding': encoding })
    expect(await read()).toEqual({ ...usage, source: expect.any(String) })
  })

  it.each([false, true])('bounds usage response bytes, compressed=%s', async (compressed) => {
    const body = Buffer.from(JSON.stringify({ usage, padding: 'x'.repeat(1024 * 1024) }))
    const read = await usageReader(compressed ? gzipSync(body) : body,
      compressed ? { 'content-encoding': 'gzip' } : {})
    await expect(read()).rejects.toThrow(/exceeds.*byte limit/)
  })

  it('keeps safe network diagnostics and account identity through Host RPC without retaining another account', async () => {
    let mode: 'ok' | 'reset' | 'reset-once' | 'unauthorized' = 'ok'
    let requests = 0
    const server = createServer((req, res) => {
      requests++
      if (mode === 'reset' || mode === 'reset-once') {
        if (mode === 'reset-once') mode = 'ok'
        req.socket.destroy()
        return
      }
      res.writeHead(mode === 'unauthorized' ? 401 : 200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(mode === 'unauthorized'
        ? { error: { message: 'Account access denied', credential: req.headers.authorization } } : { usage }))
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    cleanups.push(() => new Promise<void>(resolve => server.close(() => resolve())))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('missing address')
    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    await mountRemotes(ctx)
    let key: string | undefined = 'private-account-one'
    let credentialError = false
    let baseURL = `http://127.0.0.1:${address.port}/v1`
    await ctx.plugin(GoUsageService, { baseURL: () => baseURL, resolveApiKey: async () => {
      if (credentialError) throw Object.assign(new Error('private account credential detail'), { code: 'MISSING_CREDENTIAL' })
      return key
    } })
    const read = () => invokeRemote(ctx, { namespace: 'opencodeGoUsage', method: 'read', args: {} })
    const first = await read()
    expect(first.source).toEqual(expect.any(String))
    expect(await read()).toEqual(first)
    mode = 'reset-once'
    expect(await read()).toEqual(first)
    mode = 'reset'
    const failed = await read().catch((error: unknown) => error)
    expect(failed).toMatchObject({ code: 'opencode-go/usage-unavailable',
      message: expect.stringContaining('network error (UND_ERR_SOCKET)'),
      details: { retainPrevious: true, retryable: true, source: first.source } })
    key = 'private-account-two'
    const changed = await read().catch((error: unknown) => error)
    expect(changed).toMatchObject({ details: { source: expect.any(String) } })
    expect((changed as { details: { source: string } }).details.source).not.toBe(first.source)
    mode = 'ok'
    const second = await read()
    baseURL = `http://127.0.0.1:${address.port}/other`
    const other = await read()
    expect(other.source).not.toBe(second.source)
    mode = 'unauthorized'
    const count = requests
    await expect(read()).rejects.toMatchObject({ code: 'opencode-go/usage-unavailable',
      message: 'OpenCode Go usage unavailable (HTTP 401) Upstream: Account access denied',
      details: { retainPrevious: false, retryable: false, source: other.source } })
    expect(requests - count).toBe(1)
    key = undefined
    await expect(read()).rejects.toMatchObject({ details: { retainPrevious: false, retryable: false } })
    expect(requests - count).toBe(1)
    credentialError = true
    await expect(read()).rejects.toMatchObject({ code: 'opencode-go/usage-unavailable',
      message: 'OpenCode Go API key is not configured',
      details: { retainPrevious: false, retryable: false, missingCredential: true } })
    expect(JSON.stringify([first, second, other, failed, changed])).not.toMatch(/private-account|private account/)
  })

  it.each([
    { status: 403, body: { error: { type: 'PermissionError', message: 'Go subscription is inactive', apiKey: 'private-usage-key' } },
      reason: 'Go subscription is inactive', temporary: false },
    { status: 401, body: { error: { data: { message: 'Invalid API key: private-usage-key' } } },
      reason: 'Invalid API key: [REDACTED]', temporary: false },
    { status: 429, body: { error: 'Rate limit reached', token: 'unrelated-private-token' },
      reason: 'Rate limit reached', temporary: true },
    { status: 503, body: { message: 'Gateway temporarily unavailable', headers: { authorization: 'private-usage-key' } },
      reason: 'Gateway temporarily unavailable', temporary: true },
  ])('preserves a safe upstream reason for HTTP $status through both usage RPCs without retrying', async ({ status, body, reason, temporary }) => {
    let requests = 0
    const server = createServer((_req, res) => {
      requests++
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    cleanups.push(() => new Promise<void>(resolve => server.close(() => resolve())))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('missing address')
    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    await mountRemotes(ctx)
    await ctx.plugin(GoUsageService, {
      baseURL: () => `http://127.0.0.1:${address.port}/v1`, resolveApiKey: async () => 'private-usage-key',
      activeRef: () => 'ACCOUNT_A', accountRefs: () => ['ACCOUNT_A'],
    })
    for (const method of ['read', 'readAccount']) {
      const error = await invokeRemote(ctx, { namespace: 'opencodeGoUsage', method,
        args: method === 'read' ? {} : { ref: 'ACCOUNT_A' } }).catch((error: unknown) => error)
      expect(error).toMatchObject({ code: 'opencode-go/usage-unavailable',
        message: expect.stringContaining(`Upstream: ${reason}`),
        details: { retryable: temporary, retainPrevious: temporary, source: expect.any(String) } })
      const serialized = JSON.stringify({ ...error as object, message: (error as Error).message })
      expect(serialized).toContain(`HTTP ${status}`)
      expect(serialized.includes('Check your API key and Go subscription permissions.')).toBe(status === 403)
      expect(serialized).not.toMatch(/private-usage-key|unrelated-private-token|credential|authorization/)
    }
    expect(requests).toBe(2)
  })

  it('reports balance-only without network requests on the Console pay-as-you-go gateway and flags missing Go subscriptions on HTTP 403', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch')
    try {
      const ctx = new Context()
      cleanups.push(() => ctx.fiber.dispose())
      await mountRemotes(ctx)
      let key: string | undefined = 'console-balance-key'
      await ctx.plugin(GoUsageService, {
        baseURL: () => CONSOLE_BASE_URL,
        activeRef: () => 'ACCOUNT_A',
        accountRefs: () => ['ACCOUNT_A'],
        resolveApiKey: async () => key,
      })

      await expect(invokeRemote(ctx, { namespace: 'opencodeGoUsage', method: 'read', args: {} })).rejects.toMatchObject({
        code: 'opencode-go/usage-unavailable',
        details: { retryable: false, retainPrevious: false, reason: 'balance-only', source: expect.any(String) },
      })
      await expect(invokeRemote(ctx, { namespace: 'opencodeGoUsage', method: 'readAccount', args: { ref: 'ACCOUNT_A' } })).rejects.toMatchObject({
        code: 'opencode-go/usage-unavailable',
        details: { retryable: false, retainPrevious: false, reason: 'balance-only', source: expect.any(String) },
      })
      expect(fetcher).not.toHaveBeenCalled()

      key = undefined
      await expect(invokeRemote(ctx, { namespace: 'opencodeGoUsage', method: 'read', args: {} })).rejects.toMatchObject({
        code: 'opencode-go/usage-unavailable',
        details: { retryable: false, retainPrevious: false },
      })
      expect(fetcher).not.toHaveBeenCalled()
    } finally {
      fetcher.mockRestore()
    }

    const server = createServer((_req, res) => {
      res.writeHead(403, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        error: {
          type: 'EntitlementError',
          message: 'Your OpenCode Go subscription has ended. Get it back at https://opencode.ai/console/org_123/go.',
        },
      }))
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    cleanups.push(() => new Promise<void>(resolve => server.close(() => resolve())))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('missing address')
    const goCtx = new Context()
    cleanups.push(() => goCtx.fiber.dispose())
    await mountRemotes(goCtx)
    let captured: GoUsageService | undefined
    await goCtx.plugin(GoUsageService, {
      baseURL: () => `http://127.0.0.1:${address.port}/v1`,
      activeRef: () => 'ACCOUNT_A',
      accountRefs: () => ['ACCOUNT_A'],
      resolveApiKey: async () => 'ended-go-key',
      onInstance: service => { captured = service },
    })
    await expect(invokeRemote(goCtx, { namespace: 'opencodeGoUsage', method: 'readAccount', args: { ref: 'ACCOUNT_A' } })).rejects.toMatchObject({
      code: 'opencode-go/usage-unavailable',
      details: { retryable: false, retainPrevious: false, reason: 'no-go-subscription', source: expect.any(String) },
    })
    expect(await captured!.preflightAccount('ACCOUNT_A')).toEqual({ status: 'no-go-subscription', key: 'ended-go-key' })
  })

  it('preflightAccount deduplicates in-flight reads, handles timeouts fail-open, and respects caller aborts', async () => {
    let calls = 0
    let respondSlow = false
    let releaseSlow: (() => void) | undefined
    const server = createServer((_req, res) => {
      calls++
      if (respondSlow) {
        releaseSlow = () => {
          releaseSlow = undefined
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ usage }))
        }
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ usage }))
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    cleanups.push(() => new Promise<void>(resolve => {
      releaseSlow?.()
      server.close(() => resolve())
    }))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('missing address')
    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    await mountRemotes(ctx)
    let captured: GoUsageService | undefined
    const onUsage = vi.fn()
    await ctx.plugin(GoUsageService, {
      baseURL: () => `http://127.0.0.1:${address.port}/v1`,
      activeRef: () => 'ACCOUNT_A',
      accountRefs: () => ['ACCOUNT_A'],
      resolveApiKey: async () => 'preflight-key',
      onUsage,
      onInstance: service => { captured = service },
    })

    const [first, second] = await Promise.all([
      captured!.preflightAccount('ACCOUNT_A'),
      captured!.preflightAccount('ACCOUNT_A'),
    ])
    expect(first).toEqual({ status: 'ok', usage: expect.objectContaining({ weekly: window }), key: 'preflight-key' })
    expect(second).toEqual(first)
    expect(calls).toBe(1)
    expect(onUsage).toHaveBeenCalledTimes(1)

    // Short timeout fails open as unavailable while allowing the background fetch to finish and warm the cache.
    respondSlow = true
    const timedOut = await captured!.preflightAccount('ACCOUNT_A', undefined, 30)
    expect(timedOut).toEqual({ status: 'unavailable' })
    releaseSlow?.()
    await vi.waitFor(() => expect(onUsage).toHaveBeenCalledTimes(2))

    // Caller abort rethrows instead of silently failing open.
    const abort = new AbortController()
    abort.abort(new Error('caller aborted'))
    await expect(captured!.preflightAccount('ACCOUNT_A', abort.signal, 500)).rejects.toThrow('caller aborted')
  })

  it('keeps HTTP 403 and its guidance when the upstream provides no usable reason', async () => {
    const server = createServer((_req, res) => { res.writeHead(403); res.end('{"error":broken}') })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    cleanups.push(() => new Promise<void>(resolve => server.close(() => resolve())))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('missing address')
    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    await mountRemotes(ctx)
    await ctx.plugin(GoUsageService, {
      baseURL: () => `http://127.0.0.1:${address.port}/v1`, resolveApiKey: async () => 'private-usage-key',
    })
    await expect(invokeRemote(ctx, { namespace: 'opencodeGoUsage', method: 'read', args: {} }))
      .rejects.toMatchObject({ message: 'OpenCode Go usage unavailable (HTTP 403). Check your API key and Go subscription permissions.',
        details: { retryable: false, retainPrevious: false } })
  })

  it.each([
    { label: 'invalid proxyURL', baseURL: 'https://gateway.invalid/v1', proxyURL: 'ftp://alice:proxy-secret@proxy.invalid:8080',
      secret: /alice|proxy-secret/, causeType: InvalidAccountProxy },
    { label: 'baseURL with credentials', baseURL: 'https://alice:base-secret@gateway.invalid/v1', proxyURL: '',
      secret: /alice|base-secret/, causeType: Error },
    { label: 'unparseable baseURL', baseURL: 'not a url base-secret', proxyURL: '',
      secret: /base-secret/, causeType: Error },
    { label: 'baseURL with query', baseURL: 'https://gateway.invalid/v1?token=base-secret', proxyURL: '',
      secret: /base-secret/, causeType: Error },
  ])('throws typed non-retryable RemoteError without leaking secrets on $label', async ({ baseURL, proxyURL, secret, causeType }) => {
    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    await mountRemotes(ctx)
    const resolveApiKey = vi.fn(async () => 'fixture-key')
    const fetcher = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected fetch'))
    const options = {
      baseURL: () => baseURL,
      proxyURL: () => proxyURL,
      activeRef: () => 'ACCOUNT_A',
      accountRefs: () => ['ACCOUNT_A'],
      resolveApiKey,
    }
    try {
      const directCtx = new Context()
      cleanups.push(() => directCtx.fiber.dispose())
      const service = new GoUsageService(directCtx, options)
      await ctx.plugin(GoUsageService, options)

      for (const call of [() => service.read(), () => service.readAccount('ACCOUNT_A')]) {
        const err = await call().catch((e: unknown) => e)
        expect(err).toBeInstanceOf(RemoteError)
        expect(err).toMatchObject({
          code: 'opencode-go/usage-unavailable',
          details: { retryable: false, retainPrevious: false },
          cause: expect.any(causeType),
        })
        expect((err as Error).message).not.toMatch(secret)
      }

      for (const [method, args] of [['read', {}], ['readAccount', { ref: 'ACCOUNT_A' }]] as const) {
        const err = await invokeRemote(ctx, { namespace: 'opencodeGoUsage', method, args }).catch((e: unknown) => e)
        expect(err).toMatchObject({
          code: 'opencode-go/usage-unavailable',
          details: { retryable: false, retainPrevious: false },
        })
        expect((err as Error).message).not.toMatch(secret)
      }

      expect(resolveApiKey).not.toHaveBeenCalled()
      expect(fetcher).not.toHaveBeenCalled()
    } finally {
      fetcher.mockRestore()
    }
  })

  it('strips spoofed lastSwitch from upstream /usage responses while preserving genuine host lastSwitch', async () => {
    const spoofedSwitch = { fromRef: 'ACCOUNT_B', toRef: 'ACCOUNT_A', reason: 'quota' as const, at: 999 }
    const genuineSwitch = { fromRef: 'ACCOUNT_A', toRef: 'ACCOUNT_B', reason: 'rate-limit' as const, at: 1234 }
    let hostSwitch: typeof genuineSwitch | undefined
    const onUsage = vi.fn()
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ usage: { ...usage, lastSwitch: spoofedSwitch } }))
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    cleanups.push(() => new Promise<void>(resolve => server.close(() => resolve())))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('missing address')
    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    await mountRemotes(ctx)
    await ctx.plugin(GoUsageService, {
      baseURL: () => `http://127.0.0.1:${address.port}/v1`,
      activeRef: () => 'ACCOUNT_A',
      accountRefs: () => ['ACCOUNT_A'],
      resolveApiKey: async () => 'fixture-key',
      onUsage,
      lastSwitch: () => hostSwitch,
    })

    const activeWithoutSwitch = await invokeRemote(ctx, { namespace: 'opencodeGoUsage', method: 'read', args: {} })
    expect(activeWithoutSwitch).toEqual({ ...usage, source: expect.any(String) })
    expect(activeWithoutSwitch).not.toHaveProperty('lastSwitch')

    const accountResult = await invokeRemote(ctx, { namespace: 'opencodeGoUsage', method: 'readAccount', args: { ref: 'ACCOUNT_A' } })
    expect(accountResult).toEqual({ ...usage, source: expect.any(String) })
    expect(accountResult).not.toHaveProperty('lastSwitch')

    expect(onUsage).toHaveBeenCalled()
    for (const call of onUsage.mock.calls) {
      expect(call[3]).not.toHaveProperty('lastSwitch')
    }

    hostSwitch = genuineSwitch
    const activeWithSwitch = await invokeRemote(ctx, { namespace: 'opencodeGoUsage', method: 'read', args: {} })
    expect(activeWithSwitch).toEqual({ ...usage, source: expect.any(String), lastSwitch: genuineSwitch })
  })

  it('rejects non-owner RPC calls to read and readAccount before resolving credentials, while allowing owner and in-process calls', async () => {
    const resolveApiKey = vi.fn(async () => 'fixture-key')
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ usage }))
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    cleanups.push(() => new Promise<void>(resolve => server.close(() => resolve())))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('missing address')
    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    await mountRemotes(ctx)
    await ctx.plugin(GoUsageService, {
      baseURL: () => `http://127.0.0.1:${address.port}/v1`,
      activeRef: () => 'ACCOUNT_A',
      accountRefs: () => ['ACCOUNT_A'],
      resolveApiKey,
    })
    const service = ctx.get('opencodeGoUsage') as GoUsageService
    vi.spyOn(ctx.remoteAccess, 'decide').mockReturnValue({ kind: 'allow' })
    const guestPeer: PeerScope = {
      id: 'usage-guest' as PeerScope['id'], ctx, principal: { kind: 'guest' } as never,
      signal: new AbortController().signal, interactions: 'none', dispose: () => ctx.fiber.dispose(),
    }

    await expect(ctx.typertGateway.invoke({
      namespace: 'opencodeGoUsage', method: 'read', args: {}, peer: guestPeer,
    })).rejects.toMatchObject({ code: 'gateway/bad-request', message: expect.stringMatching(/owner/) })
    await expect(ctx.typertGateway.invoke({
      namespace: 'opencodeGoUsage', method: 'readAccount', args: { ref: 'ACCOUNT_A' }, peer: guestPeer,
    })).rejects.toMatchObject({ code: 'gateway/bad-request', message: expect.stringMatching(/owner/) })
    expect(resolveApiKey).not.toHaveBeenCalled()

    await expect(invokeRemote(ctx, { namespace: 'opencodeGoUsage', method: 'read', args: {} }))
      .resolves.toMatchObject(usage)
    await expect(service.read()).resolves.toMatchObject(usage)
    await expect(service.readAccount('ACCOUNT_A')).resolves.toMatchObject(usage)
  })
})

describe("safe upstream reasons", () => {
  const options = () => ({ apiKey: 'private-usage-key', baseURL: 'https://gateway.invalid/v1', proxyURL: '',
    signal: AbortSignal.timeout(2000) })

  it.each([
    { body: '{"error":{"message":"Go access denied","key":"do-not-expose"}}', reason: 'Go access denied' },
    { body: '{"error":{"type":"PermissionError"}}', reason: 'PermissionError' },
    { body: '{"detail":"No active Go subscription"}', reason: 'No active Go subscription' },
    { body: 'Forbidden: Go subscription required', reason: 'Forbidden: Go subscription required' },
    { body: '<html><head><style>private style</style></head><body><h1>Access denied</h1><script>private script</script></body></html>', reason: 'Access denied' },
    { body: '', reason: undefined },
    { body: '{"error":broken,"key":"do-not-expose"}', reason: undefined },
    { body: '{"request":{"authorization":"do-not-expose"}}', reason: undefined },
  ])('extracts a usage error reason from $body', async ({ body, reason }) => {
    await expect(readUsageError(new Response(body), options())).resolves.toBe(reason)
  })

  it('redacts API keys, escaped/encoded credentials, proxy authentication, and credential fields', async () => {
    const apiKey = 'private-"key\\value'
    const proxyPassword = 'proxy"password'
    const basicAuth = Buffer.from(`proxy-user:${proxyPassword}`).toString('base64')
    const message = `Access denied: ${apiKey}; ${JSON.stringify(apiKey).slice(1, -1)}; ${encodeURIComponent(apiKey)}; `
      + `${proxyPassword}; proxy%22password; ${basicAuth}; base-password; `
      + 'Bearer unknown-token; token=unknown-token; api_key="unknown-key"; '
      + 'https://other-user:other-password@edge.invalid/usage?access_token=query-secret#fragment-secret'
    const result = await readUsageError(Response.json({ error: { message }, key: 'unselected-secret' }), {
      ...options(), apiKey, baseURL: 'https://base-user:base-password@gateway.invalid/v1',
      proxyURL: 'http://proxy-user:proxy%22password@proxy.invalid',
    })
    expect(result).toContain('Access denied: [REDACTED]')
    expect(result).toContain('https://edge.invalid/usage')
    for (const secret of [apiKey, proxyPassword, 'proxy%22password', basicAuth, 'base-password',
      'unknown-token', 'unknown-key', 'other-user', 'other-password', 'query-secret', 'fragment-secret', 'unselected-secret']) {
      expect(result).not.toContain(secret)
    }
  })

  it('stops at the exact byte cap even when the response never ends and releases the reader', async () => {
    const cancel = vi.fn()
    const extraRead = vi.fn()
    const response = new Response(new ReadableStream({
      start(controller) { controller.enqueue(Buffer.from(' '.repeat(16 * 1024 - 5) + 'priva')) },
      pull: extraRead,
      cancel,
    }, { highWaterMark: 0 }))
    const reason = await readUsageError(response, options())
    expect(reason).toBe('[REDACTED]…')
    expect(extraRead).not.toHaveBeenCalled()
    expect(cancel).toHaveBeenCalledOnce()
    expect(response.body?.locked).toBe(false)
  })

  it('cancels an oversized body and redacts a key crossing the byte limit', async () => {
    const cancel = vi.fn()
    let reads = 0
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        reads++
        controller.enqueue(Buffer.from(' '.repeat(16 * 1024 - 5) + 'private-usage-key'))
      }, cancel,
    }, { highWaterMark: 0 })
    const result = await readUsageError(new Response(body), options())
    expect(cancel).toHaveBeenCalledOnce()
    expect(reads).toBe(1)
    expect(result).toBe('[REDACTED]…')
  })

  it('redacts a form-encoded proxy password truncated in a lowercase escape', async () => {
    const partial = 'proxy+pass%2f%2'
    const result = await readUsageError(new Response(' '.repeat(16 * 1024 - partial.length) + partial), {
      ...options(), proxyURL: 'http://alice:proxy%20pass%2F%2B@proxy.invalid',
    })
    expect(result).toBe('[REDACTED]…')
  })

  it('redacts authentication headers and cookie values embedded in an upstream reason', async () => {
    const message = 'Permission denied\nCookie: sid=private-cookie; second=another-private-cookie\n'
      + 'Authorization: Bearer unrelated-token\npassword="private\\\"password"\napi_key=unrelated-key'
    const result = await readUsageError(Response.json({ error: { message } }), options())
    expect(result).toContain('Permission denied')
    expect(result).not.toMatch(/private-cookie|another-private-cookie|unrelated-token|private|password"|unrelated-key/)
  })

  it('redacts a credential before shortening the displayed reason', async () => {
    const result = await readUsageError(new Response('x'.repeat(250) + 'private-usage-key'), options())
    expect(result?.length).toBe(257)
    expect(result).not.toContain('private')
    expect(result).toMatch(/…$/)
  })

  it('redacts the partial credential when a response disconnects mid-key', async () => {
    let reads = 0
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (++reads === 1) controller.enqueue(Buffer.from('Permission denied: private-usage'))
        else controller.error(Object.assign(new Error('private transport detail'), { code: 'ECONNRESET' }))
      },
    }, { highWaterMark: 0 })
    const fetcher = vi.fn().mockResolvedValue(new Response(body, { status: 403 }))
    const result = await fetchJsonResponse('https://gateway.invalid/usage', {}, 1024, 'identity', fetcher,
      response => readUsageError(response, options()))
    expect(result.response.status).toBe(403)
    expect(result.body).toBe('Permission denied: [REDACTED]…')
    expect(fetcher).toHaveBeenCalledOnce()
  })

  it('stops reading a stalled error body, preserving the status without retrying', async () => {
    const cancel = vi.fn()
    const fetcher = vi.fn().mockResolvedValue(new Response(new ReadableStream({ cancel }), { status: 403 }))
    const result = await fetchJsonResponse('https://gateway.invalid/usage', {}, 1024, 'identity', fetcher,
      response => readUsageError(response, options()))
    expect(result.response.status).toBe(403)
    expect(result.body).toBeUndefined()
    expect(fetcher).toHaveBeenCalledOnce()
    expect(cancel).toHaveBeenCalledOnce()
  })

  it('uses the original request signal while reading an error body', async () => {
    const cancel = vi.fn()
    const controller = new AbortController()
    const pending = readUsageError(new Response(new ReadableStream({ cancel })), { ...options(), signal: controller.signal })
    controller.abort(new Error('private cancellation reason'))
    await expect(pending).resolves.toBeUndefined()
    expect(cancel).toHaveBeenCalledOnce()
  })
})

describe('AccountIdentityRegistry lifecycle and pruning', () => {
  it('prunes removed account refs after invalidation and after in-flight resolutions settle', async () => {
    const ctx = new Context()
    let refs = ['ACC_1', 'ACC_2']
    const gate = Promise.withResolvers<string | undefined>()
    const registry = new AccountIdentityRegistry(ctx, {
      accountRefs: () => refs,
      network: () => ({ baseURL: 'https://opencode.ai/inference/go/v1', proxyURL: '' }),
      resolveApiKey: ref => ref === 'ACC_2' ? gate.promise : Promise.resolve('key-1'),
      cancelled: source => new RemoteError('opencode-go/usage-unavailable', 'cancelled', { retryable: true, retainPrevious: false, ...(source ? { source } : {}) }),
      missingCredential: () => new RemoteError('opencode-go/usage-unavailable', 'missing', { retryable: false, retainPrevious: false }),
      verifyAfterResolve: (ref) => {
        if (ref && !refs.includes(ref)) {
          throw new RemoteError('opencode-go/usage-unavailable', 'removed', { retryable: true, retainPrevious: false })
        }
      },
      onForget: () => {},
    })
    try {
      await registry.resolve('ACC_1')
      expect(registry.trackedRefCount()).toBe(1)

      const pending = registry.resolve('ACC_2')
      expect(registry.trackedRefCount()).toBe(2)

      // Removing both accounts prunes idle ACC_1 immediately, while keeping ACC_2 until its in-flight resolve settles.
      refs = []
      registry.invalidateChanged()
      expect(registry.trackedRefCount()).toBe(1)

      gate.resolve('key-2')
      await expect(pending).rejects.toMatchObject({ code: 'opencode-go/usage-unavailable' })
      expect(registry.trackedRefCount()).toBe(0)
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
