import type { Context } from '@deepseek-ai/cordis'
import { attributionHeaders } from '@deepseek-ai/dsh-llm'
import { RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import {
  ANALYTICS_TOTAL_FIELDS, parseAnalyticsQuery, validReleaseDate,
  type AnalyticsQuery, type AnalyticsRange, type AnalyticsTotals, type AnalyticsReport,
  type AnalyticsFailureReason,
} from '../shared/contracts.ts'
import {
  AccountIdentityRegistry, accountNetwork, accountTransport, InvalidAccountProxy, sameNetwork, temporaryStatus,
  type AccountConnection, type AccountIdentity, type AccountNetwork,
} from './account-access.ts'
import { requireHostOwner } from './rpc-auth.ts'
import { type ProxyTransport, readBoundedBody, readUsageError, transportFailure, waitWithSignal } from './transport.ts'

export const ANALYTICS_MAX_BYTES = 16 * 1024 * 1024
const CACHE_MS = 30_000
const REQUEST_TIMEOUT_MS = 30_000
const CONSOLE_ORIGIN = 'https://opencode.ai'
const DAY_MS = 86_400_000
const CSV_COLUMNS = ['day', 'user_type', 'user_id', 'user_name', 'provider', 'model', 'requests',
  'input_tokens', 'output_tokens', 'cache_read_tokens', 'cache_write_5m_tokens',
  'cache_write_1h_tokens', 'cost_micro_cents', 'cost_usd'] as const

export interface AnalyticsOptions extends AccountConnection {
  resolveApiKey: (ref: string) => Promise<string | undefined>
  accountRefs: () => readonly string[]
  now?: () => number
  fetch?: typeof globalThis.fetch
}

type BigTotals = Record<keyof AnalyticsTotals, bigint>
interface HistoryRow { day: string; provider: string; model: string; totals: BigTotals }
interface Dataset { rows: HistoryRow[]; generatedAt: number; day: string; source: string }
interface Pending { promise: Promise<Dataset>; day: string; shared: boolean }

function invalidCsv(): never { throw new SyntaxError('Invalid official usage CSV') }

function csvRecords(raw: string): string[][] {
  const csv = raw.replace(/^\uFEFF/, '')
  if (!csv || csv.includes('\0')) return invalidCsv()
  const records: string[][] = []
  let row: string[] = [], field = ''
  let state: 'start' | 'bare' | 'quoted' | 'closed' = 'start'
  let ended = false
  for (let index = 0; index < csv.length; index++) {
    const char = csv[index]
    ended = false
    if (state === 'quoted') {
      if (char === '"') {
        if (csv[index + 1] === '"') { field += '"'; index++ }
        else state = 'closed'
      } else field += char
      continue
    }
    if (char === ',') { row.push(field); field = ''; state = 'start'; continue }
    if (char === '\r' || char === '\n') {
      if (char === '\r') {
        if (csv[index + 1] !== '\n') return invalidCsv()
        index++
      }
      row.push(field)
      if (row.some(value => value !== '')) records.push(row)
      row = []; field = ''; state = 'start'; ended = true
      continue
    }
    if (state === 'closed') return invalidCsv()
    if (char === '"') {
      if (state !== 'start') return invalidCsv()
      state = 'quoted'
    } else { field += char; state = 'bare' }
  }
  if (state === 'quoted') return invalidCsv()
  if (!ended) {
    row.push(field)
    if (row.some(value => value !== '')) records.push(row)
  }
  return records
}

function exactInteger(value: string): bigint {
  if (!/^\d{1,100}$/.test(value)) return invalidCsv()
  return BigInt(value)
}

function zero(): BigTotals {
  return { requests: 0n, inputTokens: 0n, outputTokens: 0n, cacheReadTokens: 0n,
    cacheWrite5mTokens: 0n, cacheWrite1hTokens: 0n, cacheWriteTokens: 0n, tokens: 0n, costMicroCents: 0n }
}

function add(target: BigTotals, value: BigTotals): void {
  for (const field of ANALYTICS_TOTAL_FIELDS) target[field] += value[field]
}

function strings(value: BigTotals): AnalyticsTotals {
  return Object.fromEntries(ANALYTICS_TOTAL_FIELDS.map(field => [field, value[field].toString()])) as unknown as AnalyticsTotals
}

function parseCsv(csv: string): HistoryRow[] {
  const [header, ...records] = csvRecords(csv)
  if (!header || header.length !== CSV_COLUMNS.length || new Set(header).size !== header.length
    || CSV_COLUMNS.some(column => !header.includes(column))) return invalidCsv()
  const columns = Object.fromEntries(header.map((column, index) => [column, index]))
  return records.map(fields => {
    if (fields.length < header.length) return invalidCsv()
    const get = (column: typeof CSV_COLUMNS[number]): string => fields[columns[column]]
    const day = get('day'), provider = get('provider'), model = get('model')
    if (!validReleaseDate(day) || !provider.trim() || !model.trim() || provider.length > 1024 || model.length > 1024
      || /[\u0000-\u001f\u007f]/.test(provider + model)) return invalidCsv()
    const totals: BigTotals = {
      requests: exactInteger(get('requests')), inputTokens: exactInteger(get('input_tokens')),
      outputTokens: exactInteger(get('output_tokens')), cacheReadTokens: exactInteger(get('cache_read_tokens')),
      cacheWrite5mTokens: exactInteger(get('cache_write_5m_tokens')), cacheWrite1hTokens: exactInteger(get('cache_write_1h_tokens')),
      cacheWriteTokens: 0n, tokens: 0n, costMicroCents: exactInteger(get('cost_micro_cents')),
    }
    totals.cacheWriteTokens = totals.cacheWrite5mTokens + totals.cacheWrite1hTokens
    totals.tokens = totals.inputTokens + totals.outputTokens + totals.cacheReadTokens + totals.cacheWriteTokens
    return { day, provider, model, totals }
  })
}

function utcDay(now: number): string { return new Date(now).toISOString().slice(0, 10) }

function rangeOf(period: AnalyticsRange, now: number): { from: number; to: number } {
  const days = period === 'today' ? 1 : Number(period.slice(0, -1))
  return { from: Math.floor(now / DAY_MS) * DAY_MS - (days - 1) * DAY_MS, to: now }
}

function aggregate(data: Dataset, query: AnalyticsQuery): AnalyticsReport {
  const totals = zero()
  const models = new Map<string, { provider: string; model: string; totals: BigTotals }>()
  const range = rangeOf(query.range, data.generatedAt)
  const days = new Map<string, BigTotals>()
  if (query.includeDays) {
    for (let time = range.from; time <= range.to; time += DAY_MS) days.set(utcDay(time), zero())
  }
  const from = utcDay(range.from)
  for (const row of data.rows) {
    if (row.day < from || row.day > data.day) continue
    add(totals, row.totals)
    if (query.includeDays) add(days.get(row.day)!, row.totals)
    const id = JSON.stringify([row.provider, row.model])
    let model = models.get(id)
    if (!model) { model = { provider: row.provider, model: row.model, totals: zero() }; models.set(id, model) }
    add(model.totals, row.totals)
  }
  return {
    accountRef: query.accountRef, source: data.source, generatedAt: data.generatedAt,
    period: query.range, range, timeZone: 'UTC', totals: strings(totals),
    ...(query.includeDays ? { byDay: [...days].map(([day, value]) => ({ day, ...strings(value) })) } : {}),
    byModel: [...models.values()].sort((a, b) => a.totals.costMicroCents > b.totals.costMicroCents ? -1
      : a.totals.costMicroCents < b.totals.costMicroCents ? 1 : a.provider.localeCompare(b.provider) || a.model.localeCompare(b.model))
      .map(row => ({ provider: row.provider, model: row.model, ...strings(row.totals) })),
  }
}

export class GoAnalyticsService extends TypertRemoteService {
  private readonly cache = new Map<string, Dataset>()
  private readonly pending = new Map<string, Pending>()
  private readonly identities: AccountIdentityRegistry
  private readonly transport: ProxyTransport

  constructor(ctx: Context, private readonly options: AnalyticsOptions) {
    super(ctx, 'opencodeGoAnalytics')
    this.transport = accountTransport(ctx, options.transport)
    this.identities = new AccountIdentityRegistry(ctx, {
      accountRefs: options.accountRefs,
      network: () => this.network(),
      resolveApiKey: ref => options.resolveApiKey(ref!),
      cancelled: source => this.cancelled(source),
      missingCredential: missing => this.failure(missing ? 'missing-credential' : 'credential-unavailable',
        missing ? 'The selected OpenCode account has no API key' : 'Could not resolve the selected OpenCode account API key', !missing, undefined, false),
      beforeResolve: ref => {
        if (!ref || !options.accountRefs().includes(ref)) {
          throw this.failure('unknown-account', 'The selected OpenCode account no longer exists', false)
        }
      },
      verifyAfterResolve: (ref, network) => {
        this.assertCurrentNetwork(network)
        if (!ref || !options.accountRefs().includes(ref)) {
          throw this.failure('unknown-account', 'The selected OpenCode account no longer exists', false)
        }
      },
      onForget: identity => {
        for (const period of ['7d', '30d', '90d']) {
          const key = identity.source + ':' + period
          this.cache.delete(key)
          this.pending.delete(key)
        }
      },
      onDispose: () => {
        this.cache.clear()
        this.pending.clear()
      },
    })
  }

  async read(raw: AnalyticsQuery, signal?: AbortSignal): Promise<AnalyticsReport> {
    requireHostOwner(this.ctx, 'OpenCode Go analytics access requires the host owner', { allowInProcess: true })
    let query: AnalyticsQuery
    try { query = parseAnalyticsQuery(raw) }
    catch { throw this.failure('invalid-query', 'Invalid official usage history query', false) }
    return aggregate(await this.dataset(query, signal), query)
  }

  private failure(reason: AnalyticsFailureReason, message: string, retryable: boolean, source?: string, retainPrevious = retryable): RemoteError {
    return new RemoteError('opencode-go/analytics-unavailable', message, {
      reason, retryable, retainPrevious, ...(source ? { source } : {}),
    })
  }

  private cancelled(source?: string): RemoteError {
    return this.failure('network',
      'The official usage history request was superseded by an account, credential or connection change; retry it',
      true, source, false)
  }

  private network(): AccountNetwork {
    try {
      const network = accountNetwork(this.options)
      if (new URL(network.baseURL).origin === CONSOLE_ORIGIN) return network
    } catch (error) {
      if (error instanceof InvalidAccountProxy) throw this.failure('invalid-proxy', error.message, false)
    }
    throw this.failure('unsupported-gateway', 'Official usage history is only available with the official OpenCode gateway', false)
  }

  private assertCurrentNetwork(identity: AccountNetwork & { source?: string }): void {
    if (!sameNetwork(this.network(), identity)) {
      throw this.failure('network', 'The OpenCode connection changed; retry the usage history request', true, identity.source, false)
    }
  }

  private async dataset(query: AnalyticsQuery, signal?: AbortSignal): Promise<Dataset> {
    const identity = await this.identities.resolve(query.accountRef, signal)
    signal?.throwIfAborted()
    const now = this.options.now?.() ?? Date.now()
    const period = query.range === 'today' ? '7d' : query.range
    const key = identity.source + ':' + period
    const day = utcDay(now)
    for (const [id, cached] of this.cache) {
      if (day !== cached.day || now < cached.generatedAt || now - cached.generatedAt >= CACHE_MS) this.cache.delete(id)
    }
    const cached = this.cache.get(key)
    if (!query.refresh && cached) return cached
    const pending = this.pending.get(key)
    if (!query.refresh && pending?.day === day) {
      pending.shared = true
      return waitWithSignal(() => pending.promise, signal)
    }

    // A single caller can cancel its fetch. Once shared, callers only cancel
    // their own wait. Identity changes and timeouts still stop the entire fetch.
    this.cache.delete(key)
    const controller = new AbortController()
    const request = AbortSignal.any([controller.signal, identity.controller.signal])
    const promise = this.fetchDataset(identity, period, now, request).then(data => {
      if (!this.identities.disposed && !identity.controller.signal.aborted && this.pending.get(key)?.promise === promise) {
        this.cache.set(key, data)
      }
      return data
    }).finally(() => {
      if (this.pending.get(key)?.promise === promise) this.pending.delete(key)
    })
    void promise.catch(() => {})
    const task = { promise, day, shared: false }
    this.pending.set(key, task)
    try {
      return await waitWithSignal(() => promise, signal)
    } finally {
      if (signal?.aborted && !task.shared) {
        if (this.pending.get(key) === task) this.pending.delete(key)
        controller.abort()
      }
    }
  }

  private async fetchDataset(identity: AccountIdentity, period: Exclude<AnalyticsRange, 'today'>, now: number, caller: AbortSignal): Promise<Dataset> {
    const signal = AbortSignal.any([caller, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
    const url = CONSOLE_ORIGIN + '/console/api/v2/usage/export?range=' + period
    const fetcher = this.options.fetch ?? this.transport.forProxy(identity.proxyURL) ?? globalThis.fetch
    let response: Response | undefined
    try {
      response = await waitWithSignal(async () => {
        this.assertCurrentNetwork(identity)
        if (!this.options.accountRefs().includes(identity.ref)) {
          throw this.failure('unknown-account', 'The selected OpenCode account no longer exists', false)
        }
        const result = await fetcher(url, {
          method: 'GET', headers: { ...attributionHeaders(), Authorization: 'Bearer ' + identity.key,
            Accept: 'text/csv', 'Accept-Encoding': 'identity' }, redirect: 'error', signal,
        })
        if (signal.aborted) { void result.body?.cancel().catch(() => {}); signal.throwIfAborted() }
        return result
      }, signal)
      if (!response.ok) {
        const reason = await readUsageError(response, {
          apiKey: identity.key, baseURL: identity.baseURL, proxyURL: identity.proxyURL, signal,
        })
        signal.throwIfAborted()
        const retryable = temporaryStatus(response.status)
        throw this.failure(response.status === 401 || response.status === 403 ? 'permission-denied' : 'upstream',
          'Official usage history unavailable (HTTP ' + response.status + ')' + (reason ? ': ' + reason : ''), retryable, identity.source)
      }
      if (!/^text\/csv(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) {
        void response.body?.cancel().catch(() => {})
        throw new SyntaxError('Expected CSV')
      }
      if (!response.body) throw new SyntaxError('Missing CSV')
      const bytes = await readBoundedBody(response, ANALYTICS_MAX_BYTES, signal)
      const csv = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      const rows = parseCsv(csv)
      signal.throwIfAborted()
      if (this.identities.disposed) throw this.cancelled(identity.source)
      return { rows, generatedAt: now, day: utcDay(now), source: identity.source }
    } catch (error) {
      caller.throwIfAborted()
      if (error instanceof RemoteError) throw error
      if (signal.aborted) throw this.failure('timeout', 'Official usage history request timed out', true, identity.source)
      const invalid = error instanceof SyntaxError || error instanceof RangeError
        || error instanceof TypeError && 'code' in error && error.code === 'ERR_ENCODING_INVALID_ENCODED_DATA'
      throw this.failure(invalid ? 'invalid-response' : 'network',
        invalid ? 'Official usage history returned invalid or oversized CSV' : 'Could not read official usage history: ' + transportFailure(error),
        !invalid, identity.source)
    } finally { void response?.body?.cancel().catch(() => {}) }
  }
}
