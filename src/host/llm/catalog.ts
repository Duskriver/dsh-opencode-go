import { LlmError, attributionHeaders, type LlmDiscoveredModel } from '@deepseek-ai/dsh-llm'
import {
  type GoModel,
  DEFAULT_BASE_URL,
  type OpencodeGoConfig,
  sortModels,
  type GoModelCatalog,
  assertProxyURL,
  type ConnectionProbeInput,
  type ProbeEndpointResult,
} from '../../shared/contracts.ts'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { cachePath, writeCacheFile } from '../cache-file.ts'
import { diagnosticURL } from '../redaction.ts'
import { fetchJsonResponse, ProxyTransport, transportFailure, waitWithSignal } from '../transport.ts'
import { assertBaseURL } from '../config.ts'
import type { Context } from '@deepseek-ai/cordis'
import { RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { readModelDirectory, type DirectoryModel, type ModelDirectory } from './directory.ts'

export const MODEL_LISTING_MAX_BYTES = 16 * 1024 * 1024
const CACHE_MAX_BYTES = MODEL_LISTING_MAX_BYTES + 4096
const FETCH_TIMEOUT_MS = 30_000
const STALE_WHILE_REVALIDATE_MS = 5 * 60_000

interface CachedDirectory { readonly body: unknown; readonly etag?: string; readonly savedAtMs: number }

export function catalogCachePath(): string {
  return cachePath('go.models.json')
}

export function catalogETag(value: unknown): string | undefined {
  return typeof value === 'string' && value.length <= 1024 && /^(W\/)?"[\x21\x23-\x7e\x80-\xff]*"$/.test(value) ? value : undefined
}

export async function readCatalogCache(path: string, sourceURL: string): Promise<CachedDirectory | undefined> {
  try {
    const info = await stat(path)
    if (!info.isFile() || info.size > CACHE_MAX_BYTES) return undefined
    const chunks: Buffer[] = []; let size = 0
    for await (const chunk of createReadStream(path)) {
      size += (chunk as Buffer).length
      if (size > CACHE_MAX_BYTES) return undefined
      chunks.push(chunk as Buffer)
    }
    const value = JSON.parse(Buffer.concat(chunks, size).toString('utf8')) as Record<string, unknown> | null
    if (value?.version !== 1 || value.sourceURL !== sourceURL
      || typeof value.savedAtMs !== 'number' || !Number.isSafeInteger(value.savedAtMs) || value.savedAtMs < 0 || value.savedAtMs > Date.now()
      || value.etag !== undefined && catalogETag(value.etag) === undefined) return undefined
    return { body: value.body, savedAtMs: value.savedAtMs, etag: catalogETag(value.etag) }
  } catch { return undefined }
}

export async function writeCatalogCache(path: string, sourceURL: string, value: CachedDirectory): Promise<boolean> {
  return writeCacheFile(path, { version: 1, sourceURL, ...value }, CACHE_MAX_BYTES)
}

export { PROVIDER_ID, DISPLAY_NAME, DEFAULT_BASE_URL } from '../../shared/contracts.ts'

export interface CatalogSnapshot {
  readonly details: ModelDirectory['details']
  readonly models: ReadonlyMap<string, DirectoryModel>
  readonly unavailable: ReadonlyMap<string, string>
  readonly live: boolean
  readonly failure?: unknown
  readonly warning?: string
  readonly updatedAtMs?: number
  readonly fetchedAtMs: number
}

function catalogAborted(signal: AbortSignal): LlmError {
  return new LlmError('opencode-go catalog request aborted by caller', 'ABORTED', { cause: signal.reason })
}

export class OpencodeGoCatalog {
  private served: CatalogSnapshot | undefined
  private pending: Promise<CatalogSnapshot> | undefined
  private initialized: Promise<void> | undefined
  private cached: CachedDirectory | undefined
  private startupCache: CatalogSnapshot | undefined
  private refreshAtMs = 0
  private failures = 0
  private readonly url: string
  private readonly cachePath: string

  constructor(
    private readonly baseURL: string,
    private refreshMs: number,
    private readonly onFallback: (detail: { url: string; error: unknown; kept: number }) => void = () => {},
    private readonly onOmitted: (ids: readonly string[]) => void = () => {},
    private readonly onRefresh: () => void = () => {},
    private readonly fetcher?: typeof globalThis.fetch,
    private readonly onWarning?: (warning: string) => void,
    private readonly onPricesReady?: () => void,
  ) {
    this.baseURL = assertBaseURL(baseURL)
    this.url = `${this.baseURL}/models`
    this.cachePath = catalogCachePath()
  }

  peek(): CatalogSnapshot | undefined {
    return this.served
  }

  /** Update the cache TTL without discarding the served snapshot or any in-flight refresh. */
  setRefreshMinutes(minutes: number): void {
    const nextMs = minutes * 60_000
    if (this.refreshMs === nextMs) return
    this.refreshMs = nextMs
    if (this.served !== undefined && this.served !== this.startupCache) {
      this.refreshAtMs = this.nextRefreshAtMs(this.served.fetchedAtMs)
    }
  }

  private nextRefreshAtMs(fetchedAtMs: number): number {
    return fetchedAtMs + (this.failures === 0
      ? this.refreshMs
      : Math.min(this.refreshMs, 5000 * 2 ** (this.failures - 1), 60_000))
  }

  async snapshot(force = false, signal?: AbortSignal): Promise<CatalogSnapshot> {
    await waitWithSignal(() => this.initialized ??= this.restore(), signal, catalogAborted)
    if (!force && this.served && Date.now() < this.refreshAtMs) return this.served
    const background = !force && this.startupCache !== undefined && this.served === this.startupCache
    const pending = this.pending ??= this.refresh(!force && this.served !== undefined).finally(() => { this.pending = undefined; this.startupCache = undefined })
    void pending.catch(() => {})
    return background ? this.served! : waitWithSignal(() => pending, signal, catalogAborted)
  }

  private empty(): CatalogSnapshot {
    return { details: new Map(), models: new Map(), unavailable: new Map(),
      live: false, fetchedAtMs: Date.now() }
  }

  private build(directory: ModelDirectory, live: boolean, updatedAtMs: number): CatalogSnapshot {
    return { details: directory.details, models: directory.models, unavailable: directory.errors,
      live,
      updatedAtMs, fetchedAtMs: Date.now(), ...directory.warning === undefined ? {} : { warning: directory.warning } }
  }

  private async restore(): Promise<void> {
    const cached = await readCatalogCache(this.cachePath, this.url)
    if (!cached) return
    try {
      this.served = this.build(readModelDirectory(cached.body, this.baseURL), false, cached.savedAtMs)
      this.startupCache = this.served
      this.cached = cached
      this.onPricesReady?.()
    } catch {}
  }

  private async refresh(notify: boolean): Promise<CatalogSnapshot> {
    const previousBody = this.cached?.body
    let snapshot: CatalogSnapshot
    try {
      const { response, body } = await fetchJsonResponse(this.url, {
        method: 'GET', cache: 'no-cache', headers: { ...attributionHeaders(), accept: 'application/json',
          ...this.cached?.etag === undefined ? {} : { 'if-none-match': this.cached.etag } },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        redirect: 'error',
      }, MODEL_LISTING_MAX_BYTES, 'gzip', this.fetcher)
      const notModified = response.status === 304 && this.cached !== undefined
      if (!notModified && !response.ok) throw new LlmError(`HTTP ${response.status}`, 'DISCOVERY_FAILED')
      const document = notModified ? this.cached!.body : body
      let directory: ModelDirectory
      try { directory = readModelDirectory(document, this.baseURL) }
      catch (error) { throw new LlmError(`invalid model listing: ${error instanceof Error ? error.message : 'invalid data'}`, 'DISCOVERY_FAILED', { cause: error }) }
      this.cached = { body: document, savedAtMs: Date.now(),
        etag: catalogETag(response.headers.get('etag')) ?? (notModified ? this.cached?.etag : undefined) }
      snapshot = this.build(directory, true, this.cached.savedAtMs)
      await writeCatalogCache(this.cachePath, this.url, this.cached)
      this.failures = 0
    } catch (error) {
      const detail = error instanceof LlmError ? error.message : error instanceof SyntaxError ? 'invalid JSON response'
        : error instanceof RangeError ? `response exceeds the ${MODEL_LISTING_MAX_BYTES} byte limit` : transportFailure(error)
      const failure = new LlmError(`could not refresh ${diagnosticURL(this.url)}: ${detail}`, 'DISCOVERY_FAILED', { cause: error })
      snapshot = { ...(this.served ?? this.empty()), live: false, failure, fetchedAtMs: Date.now() }
      this.failures = Math.min(this.failures + 1, 5)
      try { this.onFallback({ url: diagnosticURL(this.url), error: failure, kept: snapshot.models.size }) } catch {}
    }
    const pricesUpdated = snapshot.live && this.cached?.body !== previousBody
    this.served = snapshot
    this.refreshAtMs = this.nextRefreshAtMs(snapshot.fetchedAtMs)
    try {
      if (pricesUpdated) this.onPricesReady?.()
      if (snapshot.warning && snapshot.live) this.onWarning?.(snapshot.warning)
      if (snapshot.unavailable.size) this.onOmitted([...snapshot.unavailable.keys()])
      if (notify) this.onRefresh()
    } catch {}
    return snapshot
  }

  async forModel(id: string, signal?: AbortSignal): Promise<CatalogSnapshot> {
    if (signal?.aborted) throw catalogAborted(signal)
    const cached = this.served
    if (cached?.models.has(id) && cached.updatedAtMs !== undefined && Date.now() < cached.updatedAtMs + this.refreshMs + STALE_WHILE_REVALIDATE_MS) {
      void this.snapshot().catch(() => {})
      return cached
    }
    let snapshot = await this.snapshot(false, signal)
    if ((!snapshot.models.has(id) && (snapshot === cached || this.pending !== undefined))
      || this.pending !== undefined && snapshot.updatedAtMs !== undefined && Date.now() >= snapshot.updatedAtMs + this.refreshMs + STALE_WHILE_REVALIDATE_MS) {
      snapshot = await this.snapshot(true, signal)
    }
    if (snapshot.unavailable.has(id)) throw LlmError.fromFailure({
      code: 'MODEL_METADATA_UNAVAILABLE',
      message: `opencode-go model "${id}" cannot be configured (${snapshot.unavailable.get(id)}). Refresh the model list to retry.`,
    })
    if (!snapshot.models.has(id) && !snapshot.live) throw listingError(snapshot)
    return snapshot
  }
}

function listingError(snapshot: CatalogSnapshot): LlmError {
  return new LlmError(`llm-opencode-go: ${snapshot.failure instanceof Error ? snapshot.failure.message : 'the live model listing is unreachable'}; refresh the model list to retry`, 'DISCOVERY_FAILED', { cause: snapshot.failure })
}

export function catalogGoModel(snapshot: CatalogSnapshot, model: DirectoryModel): GoModel {
  const { id, name, price } = model
  return { id, name, ...(price && { price }), ...snapshot.details.get(id) }
}

function describeCatalog(snapshot: CatalogSnapshot): GoModel[] {
  return sortModels([
    ...[...snapshot.models.values()].map(model => ({
      ...catalogGoModel(snapshot, model), contextWindow: model.contextWindow, maxTokens: model.maxTokens,
    })),
    ...[...snapshot.unavailable.keys()].map(id => ({ id, name: id, configurationMissing: true, ...snapshot.details.get(id) })),
  ])
}

export async function discoverCatalogModels(catalog: OpencodeGoCatalog, signal?: AbortSignal): Promise<readonly LlmDiscoveredModel[]> {
  const snapshot = await catalog.snapshot(true, signal)
  if (!snapshot.live) throw listingError(snapshot)
  return describeCatalog(snapshot).map(({ id, name, contextWindow, maxTokens }) => ({ id,
    name: snapshot.unavailable.has(id) ? `${id} (configuration unavailable: ${snapshot.unavailable.get(id)})` : name,
    contextWindow, maxTokens }))
}

export async function discoverSettingsModels(catalog: OpencodeGoCatalog): Promise<GoModelCatalog> {
  const snapshot = await catalog.snapshot(true)
  const error = snapshot.live ? undefined : listingError(snapshot).message
  return {
    models: describeCatalog(snapshot), stale: !snapshot.live,
    ...snapshot.updatedAtMs === undefined ? {} : { updatedAt: snapshot.updatedAtMs },
    ...(error && { error }),
    ...snapshot.warning === undefined ? {} : { warning: snapshot.warning },
  }
}

export class GoCatalogManager {
  private current?: { key: string; catalog: OpencodeGoCatalog }
  constructor(private readonly options: {
    transport: ProxyTransport
    onFallback?: (detail: { url: string; error: unknown; kept: number }) => void
    onOmitted?: (ids: readonly string[]) => void
    onRefresh?: () => void
    onPricesReady?: () => void
    onWarning?: (warning: string) => void
  }) {}

  forConfig(config: OpencodeGoConfig): OpencodeGoCatalog {
    const baseURL = assertBaseURL(config.baseURL)
    const key = JSON.stringify([baseURL, assertProxyURL(config.proxyURL)])
    if (this.current?.key !== key) {
      const catalog = new OpencodeGoCatalog(baseURL, config.refreshMinutes * 60_000, this.options.onFallback, this.options.onOmitted,
        () => { if (this.current?.catalog === catalog) this.options.onRefresh?.() },
        this.options.transport.forProxy(config.proxyURL), this.options.onWarning,
        () => { if (this.current?.catalog === catalog) this.options.onPricesReady?.() })
      this.current = { key, catalog }
    } else {
      this.current.catalog.setRefreshMinutes(config.refreshMinutes)
    }
    return this.current.catalog
  }
}

const PROBE_TIMEOUT_MS = 10_000

export async function probeGatewayEndpoint(
  rawBaseURL: string,
  fetcher?: typeof globalThis.fetch,
): Promise<ProbeEndpointResult> {
  const started = Date.now()
  let baseURL: string
  try {
    baseURL = assertBaseURL(rawBaseURL)
  } catch (error) {
    return { ok: false, latencyMs: 0, error: (error instanceof Error ? error.message : String(error)).slice(0, 1024) }
  }
  const url = `${baseURL}/models`
  const safeUrl = diagnosticURL(url).slice(0, 2048)
  try {
    const { response, body } = await fetchJsonResponse(url, {
      method: 'GET',
      cache: 'no-cache',
      headers: { ...attributionHeaders(), accept: 'application/json' },
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      redirect: 'error',
    }, MODEL_LISTING_MAX_BYTES, 'gzip', fetcher)
    const latencyMs = Math.max(0, Date.now() - started)
    if (!response.ok) {
      return { ok: false, url: safeUrl, status: response.status, latencyMs, error: `HTTP ${response.status}` }
    }
    try {
      const directory = readModelDirectory(body, baseURL)
      return { ok: true, url: safeUrl, status: response.status, latencyMs, modelCount: directory.models.size }
    } catch (error) {
      return {
        ok: false,
        url: safeUrl,
        status: response.status,
        latencyMs,
        error: ('invalid model listing: ' + (error instanceof Error ? error.message : 'invalid data')).slice(0, 1024),
      }
    }
  } catch (error) {
    const latencyMs = Math.max(0, Date.now() - started)
    const detail = error instanceof LlmError ? error.message
      : error instanceof SyntaxError ? 'invalid JSON response'
      : error instanceof RangeError ? `response exceeds the ${MODEL_LISTING_MAX_BYTES} byte limit`
      : transportFailure(error)
    return { ok: false, url: safeUrl, latencyMs, error: detail.slice(0, 1024) }
  }
}

export class GoModelsService extends TypertRemoteService {
  constructor(ctx: Context, private readonly options: {
    catalog: () => OpencodeGoCatalog
    config?: () => OpencodeGoConfig
    transport?: ProxyTransport
    onRefresh?: () => void
  }) { super(ctx, 'opencodeGoModels') }

  async read(): Promise<GoModelCatalog> {
    try { return await discoverSettingsModels(this.options.catalog()) }
    finally { this.options.onRefresh?.() }
  }

  async probe(input: ConnectionProbeInput = {}): Promise<ProbeEndpointResult> {
    this.requireOwner()
    const live = this.options.config?.()
    const rawProxy = input.proxyURL !== undefined ? input.proxyURL.trim() : (live?.proxyURL ?? '')
    let proxy: string
    try {
      proxy = assertProxyURL(rawProxy)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { ok: false, latencyMs: 0, error: message.slice(0, 1024) }
    }
    const baseURL = input.baseURL?.trim() || live?.baseURL || DEFAULT_BASE_URL
    if (!proxy) return probeGatewayEndpoint(baseURL)
    const probeTransport = new ProxyTransport()
    try {
      return await probeGatewayEndpoint(baseURL, probeTransport.forProxy(proxy))
    } finally {
      await probeTransport.dispose()
    }
  }

  private requireOwner(): void {
    // Direct in-process host calls have no Remote invocation; any RPC caller must be the owner.
    if (this.ctx.invocation !== undefined && this.ctx.invocation.peer.principal.kind !== 'owner') {
      throw new RemoteError('gateway/bad-request', 'OpenCode Go gateway probing requires the host owner', {})
    }
  }
}
