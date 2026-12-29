import { AIError } from '@opencode/ai'
import {
  CONTEXT_WINDOW_EXCEEDED_CODE, QUOTA_EXCEEDED_CODE, LlmError,
  isContextWindowExceededError, isQuotaExceededError,
} from '@deepseek-ai/dsh-llm'
import { redact } from '../redaction.ts'

const MAX_BODY_BYTES = 16 * 1024
const LARGE_CONTEXT_HINT_TOKENS = 200_000

export interface ContextBudget {
  contextWindow?: number
  reservedMaxTokens?: number
  estimatedContextTokens?: number
}

function largeContextServerHint(status: number | undefined, code: string, options: ContextBudget): string {
  if (code !== 'SERVER' || status === undefined || status < 500) return ''
  const { estimatedContextTokens, contextWindow } = options
  if (estimatedContextTokens === undefined || !Number.isFinite(estimatedContextTokens)) return ''
  const high = estimatedContextTokens >= LARGE_CONTEXT_HINT_TOKENS
    || (contextWindow !== undefined && Number.isFinite(contextWindow) && contextWindow > 0
      && estimatedContextTokens >= contextWindow * 0.5)
  if (!high) return ''
  return ` [Large context (~${Math.round(estimatedContextTokens / 1000)}k tokens). If this persists, try /compact or start a new session.]`
}

export interface GatewayDiagnostics extends ContextBudget {
  maxTokens?: number
  provider: string
  model: string
  apiKey: string
  proxyURL?: string
}

// Only known runtime codes can enter timing logs. A connector's arbitrary code
// or a gateway message can contain credentials or request data.
const CONNECT_CODES = new Set([
  'UND_ERR_CONNECT_TIMEOUT', 'ERR_TLS_HANDSHAKE_TIMEOUT', 'ECONNREFUSED', 'ENOTFOUND',
  'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'ENETDOWN', 'ERR_TLS_CERT_ALTNAME_INVALID',
  'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'UNABLE_TO_GET_ISSUER_CERT',
  'CERT_NOT_YET_VALID', 'CERT_REVOKED', 'CERT_SIGNATURE_FAILURE', 'ERR_TLS_CERT_ALTNAME_FORMAT',
  'UND_ERR_PRX_TLS', 'UND_ERR_PRX_CONN', 'UND_ERR_SOCKS5', 'UND_ERR_SOCKS5_VERSION',
  'UND_ERR_SOCKS5_AUTH_REJECTED', 'UND_ERR_SOCKS5_AUTH_METHOD', 'UND_ERR_SOCKS5_AUTH_VERSION',
  'UND_ERR_SOCKS5_AUTH_FAILED', 'UND_ERR_SOCKS5_REPLY_VERSION', 'UND_ERR_SOCKS5_ADDR_TYPE',
])
const NETWORK_CODES = new Set([
  'ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'UND_ERR_SOCKET',
  'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'ERR_HTTP2_STREAM_ERROR',
])

export function isConnectFailure(code: string): boolean {
  return CONNECT_CODES.has(code) || /^UND_ERR_SOCKS5_REPLY_\d{1,3}$/.test(code)
    || code === 'PROXY_TUNNEL_REJECTED' || code === 'MULTIPLE_CONNECT_FAILURES'
}

// Inspect native errors first. The SDK can flatten a proxy failure to the
// socket code inside it. An aggregate is conclusive only if every path failed
// before sending. Bound both depth and total work for custom connectors.
export function networkCodeOf(error: unknown): string | undefined {
  let remaining = 32
  function inspect(value: unknown, depth: number): string | undefined {
    if (!value || typeof value !== 'object' || depth > 6 || --remaining < 0) return
    if (value instanceof AggregateError) {
      if (!value.errors.length || value.errors.length > remaining) return
      return value.errors.every(item => isConnectFailure(inspect(item, depth + 1) ?? ''))
        ? 'MULTIPLE_CONNECT_FAILURES' : 'MULTIPLE_NETWORK_FAILURES'
    }
    const code = 'code' in value && typeof value.code === 'string' ? value.code : ''
    if (code === 'UND_ERR_ABORTED' && value instanceof Error
      && /^Proxy response \(\d{3}\) !== 200 when HTTP Tunneling$/.test(value.message)) return 'PROXY_TUNNEL_REJECTED'
    if (NETWORK_CODES.has(code) || isConnectFailure(code)) return code
    if ('cause' in value) return inspect(value.cause, depth + 1)
  }
  if (!(error instanceof AIError)) return inspect(error, 0)
  if (error.reason._tag !== 'Network') return
  const { cause, code } = error.reason
  return inspect(cause, 0) ?? (code && (NETWORK_CODES.has(code) || isConnectFailure(code)) ? code : undefined)
}

function overloaded(message: string): boolean {
  return /\b(?:inference service|server|model|upstream|service) (?:is )?(?:temporarily )?overloaded\b/i.test(message)
}

// OpenCode's session retry policy excludes certificate failures even when the
// SDK marks the underlying connection failure retryable.
function certificateFailure(reason: AIError.Network): boolean {
  let failure: unknown = reason
  for (let i = 0; i < 6 && failure instanceof Error; i++, failure = failure.cause) {
    const code = 'code' in failure && typeof failure.code === 'string' ? failure.code : ''
    const detail = code + ' ' + failure.message
    if (/ERR_(?:TLS_)?CERT_|CERT_HAS_EXPIRED|CERT_NOT_YET_VALID|CERT_SIGNATURE_FAILURE|CERT_REVOKED/i.test(detail)
      || /UNABLE_TO_(?:GET_ISSUER_CERT|VERIFY_LEAF_SIGNATURE)|HOSTNAME_MISMATCH|UNKNOWN_CA/i.test(detail)
      || /certificate verify failed|self[ _-]signed[ _-]cert/i.test(detail)) return true
  }
  return false
}

function untypedCode(message: string): string {
  // Untyped errors can still come from a custom connector or the caller.
  if (isContextWindowExceededError(message)) return CONTEXT_WINDOW_EXCEEDED_CODE
  if (isQuotaExceededError(message)) return QUOTA_EXCEEDED_CODE
  if (/\b(?:401|403)\b/.test(message)) return 'AUTH'
  if (overloaded(message)) return 'SERVER'
  if (/\b429\b|rate.?limit/i.test(message)) return 'RATE_LIMIT'
  if (/\b(?:400|413)\b|invalid.?request|failed to buffer the request body:\s*length limit exceeded|payload too large|request body too large/i.test(message)) return 'INVALID_REQUEST'
  if (/\b5\d\d\b/.test(message)) return 'SERVER'
  if (/\btime(?:d)?\s*out\b|timeout/i.test(message)) return 'TIMEOUT'
  if (/stream ended (?:before|without)\b/i.test(message)) return 'TRANSPORT'
  if (/\b(?:network|connection|socket|fetch)\b|\bECONN[A-Z]+\b/i.test(message)
    || /\b(?:other side closed|HTTP2 request did not get a response|WebSocket closed unexpectedly)\b/i.test(message)
    || /\bterminated\b|premature close/i.test(message)) {
    return 'TRANSPORT'
  }
  return 'AI_ERROR'
}

// Go can supply a more specific rejection than the SDK's generic HTTP reason.
// The same codes are sent on the first rejected WebSocket frame.
export function gatewayCode(
  reason: AIError['reason'] | undefined, status = 0, body?: string | Record<string, unknown>, budget: ContextBudget = {},
): string {
  let error: { type?: unknown; code?: unknown; message?: unknown } | undefined
  let modelOnly = false
  try {
    const parsed = typeof body === 'string' ? JSON.parse(body) : body
    error = parsed?.error && typeof parsed.error === 'object' ? parsed.error : parsed
    modelOnly = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      && typeof parsed.model === 'string' && Object.keys(parsed).length === 1
  } catch {}
  const types = [error?.type, error?.code, reason && 'code' in reason ? reason.code : undefined]
    .filter((value): value is string => typeof value === 'string')
    .map(value => value.replace(/[^a-z0-9]/gi, '').toLowerCase())
  if (types.some(type => ['modelerror', 'modelnotfound', 'unknownmodel'].includes(type))) return 'UNKNOWN_MODEL'
  if (types.some(type => [
    'creditserror', 'monthlylimiterror', 'userlimiterror', 'gousagelimiterror',
    'budgetlimiterror', 'freeusagelimiterror', 'freelimitgoactiveerror',
    'billingerror', 'creditlimitexceeded', 'usagenotincluded',
    'insufficientquota', 'quotaexceeded',
  ].includes(type))) return 'QUOTA'
  if (types.some(type => ['autherror', 'authenticationerror', 'invalidapikey', 'invalidkey'].includes(type))) return 'INVALID_CREDENTIAL'
  if (types.some(type => ['regionerror', 'datapolicyerror', 'permissionerror', 'permissiondenied'].includes(type))) return 'PERMISSION_DENIED'
  const message = typeof error?.message === 'string' ? error.message
    : typeof body === 'string' && body.length > 0 ? body
    : typeof reason?.message === 'string' ? reason.message : ''
  // A saturated inference service is shared by accounts. A plain 429 still means rate limiting.
  if ((status === 429 || status === 0) && (types.some(type => [
    'overloaded', 'overloadederror', 'serveroverloaded', 'modeloverloaded', 'serviceoverloaded',
  ].includes(type)) || overloaded(message))) return 'SERVER'
  if (types.some(type => ['ratelimiterror', 'ratelimitexceeded'].includes(type)) && reason?._tag !== 'QuotaExceeded') return 'RATE_LIMIT'
  if (reason?._tag === 'ContentFilter' || types.some(type => [
    'contentpolicyviolation', 'contentfilter', 'sensitivewordsdetected', 'cyberpolicy',
  ].includes(type))) return 'CONTENT_REFUSED'
  if (reason?._tag === 'Network' && reason.transport === 'http' && reason.delivery !== 'rejected') {
    if (reason.delivery === 'ambiguous' || reason.delivery === 'accepted') return 'AMBIGUOUS_DELIVERY'
    if (!reason.isRetryable || certificateFailure(reason)) return 'NETWORK'
    // The request executor combines this transport diagnosis with the actual
    // dispatch and output state before exposing a retry decision to the host.
    if (status < 400) return 'TRANSPORT'
  }
  // A proxy's 5xx page can quote an unrelated provider error. Only a
  // structured gateway code above can turn it into an account rejection.
  if (status === 408 || status === 504) return 'TIMEOUT'
  if (status >= 500) return 'SERVER'
  switch (reason?._tag) {
    case 'ContextOverflow': return CONTEXT_WINDOW_EXCEEDED_CODE
    case 'QuotaExceeded':
      // The SDK also tags generic 402 responses as quota. Go uses 402
      // for permission denials, which must not rotate accounts; a malformed
      // 400 mentioning credits without a quota code stays INVALID_REQUEST.
      if (status === 0 || status === 401 || status === 403 || status === 429) return QUOTA_EXCEEDED_CODE
      break
    case 'RateLimit': return isQuotaExceededError(message) ? QUOTA_EXCEEDED_CODE : 'RATE_LIMIT'
    case 'Timeout': return 'TIMEOUT'
    case 'Network':
      if (reason.transport === 'websocket' && reason.delivery !== 'rejected') return 'TRANSPORT'
      break
    case 'PayloadTooLarge':
    case 'InvalidReasoning':
    case 'MediaLimit': return 'INVALID_REQUEST'
    case 'Provider':
      if (reason.problem === 'incomplete-stream') return 'TRANSPORT'
      if (reason.problem === 'internal') return 'SERVER'
      break
  }

  // Generic Authentication / InvalidRequest and raw WebSocket rejections
  // need the gateway's status to distinguish permission, key and model errors.
  if (status === 404) return 'UNKNOWN_MODEL'
  if (status === 429) return isQuotaExceededError(message) ? QUOTA_EXCEEDED_CODE : 'RATE_LIMIT'
  if (reason?._tag === 'Authentication' || [401, 402, 403].includes(status)) {
    if (isQuotaExceededError(message)) return QUOTA_EXCEEDED_CODE
    if (/(?:invalid|incorrect|expired)[ _-]?(?:api[ _-]?)?key|invalid credential/i.test(message)) return 'INVALID_CREDENTIAL'
    return status === 402 || status === 403 ? 'PERMISSION_DENIED' : 'AUTH'
  }
  if (reason?._tag === 'InvalidRequest' || [400, 413, 422].includes(status)) {
    if (isContextWindowExceededError([error?.type, error?.code, message].join(' '))) return 'CONTEXT_WINDOW_EXCEEDED'
    // A dynamic output ceiling can span nearly the whole window even for a tiny prompt.
    const { contextWindow, estimatedContextTokens, reservedMaxTokens = 0 } = budget
    if (status === 400 && modelOnly && contextWindow !== undefined && Number.isFinite(contextWindow) && contextWindow > 0
      && estimatedContextTokens !== undefined && Number.isFinite(estimatedContextTokens) && estimatedContextTokens >= 0
      && Number.isFinite(reservedMaxTokens) && reservedMaxTokens >= 0
      && estimatedContextTokens + reservedMaxTokens >= contextWindow * 0.8) return 'CONTEXT_WINDOW_EXCEEDED'
    return 'INVALID_REQUEST'
  }
  return 'AI_ERROR'
}

// The SDK parses retry hints. Correct absolute dates for server clock skew and
// retain Retry-After on HTTP errors whose SDK reason carries no delay.
function retryDelay(headers: Readonly<Record<string, string>>, retryAfterMs?: number): number | undefined {
  const raw = headers['retry-after']?.trim()
  if (raw && !headers['retry-after-ms']?.trim() && /^[a-z]/i.test(raw)) {
    const server = Date.parse(headers.date)
    const until = Date.parse(raw)
    if (Number.isFinite(until)) return until - (Number.isFinite(server) ? server : Date.now())
  }
  return retryAfterMs ?? (raw && /^\d+$/.test(raw) ? Number(raw) * 1000 : undefined)
}

// Only expose the redacted SDK message and bounded diagnostics. Never read the
// HTTP stream again or forward the raw response, headers, or cause.
export function gatewayFailure(options: GatewayDiagnostics, error: unknown): LlmError['failure'] {
  const raw = error instanceof Error ? error.message : String(error)
  let message = options.provider + '/' + options.model + ': ' + redact(raw, options)
  if (error instanceof LlmError) {
    const hint = largeContextServerHint(error.failure.status, error.failure.code, options)
    return { ...error.failure, message: message + hint }
  }
  if (!(error instanceof AIError)) return { code: untypedCode(raw), message }

  const { http, body } = error.reason
  if (!http && error.reason._tag === 'Network' && error.reason.transport === 'http' && error.reason.operation === 'request') {
    const code = networkCodeOf(error)
    if (code === 'UND_ERR_CONNECT_TIMEOUT' || code === 'ERR_TLS_HANDSHAKE_TIMEOUT') {
      const hint = options.proxyURL?.trim()
        ? 'Check the configured proxy and gateway reachability in OpenCode Go advanced settings.'
        : 'Check gateway reachability. If a proxy is required, set its address in OpenCode Go advanced settings.'
      message = `${options.provider}/${options.model}: ${code}: HTTP connection timed out before a response. ${hint}`
    }
  }
  const bytes = Buffer.from((body ?? '').slice(0, MAX_BODY_BYTES + 1))
  const truncated = bytes.length > MAX_BODY_BYTES
  const text = bytes.subarray(0, MAX_BODY_BYTES).toString('utf8').replace(/\uFFFD$/, '')
  const delay = http ? retryDelay(http.headers, error.retryAfterMs) : error.retryAfterMs
  const retryAfter = delay !== undefined && Number.isSafeInteger(delay) && delay > 0 ? { providerRetryAfterMs: delay } : {}
  if (!http || http.status < 400) {
    return { code: gatewayCode(error.reason, 0, text || undefined, options), message, ...retryAfter }
  }
  const { status } = http
  const code = gatewayCode(error.reason, status, text, options)
  const presence = text ? 'nonempty' : body === undefined ? 'unavailable' : 'empty'
  message += ` [HTTP ${status}; response body: ${presence}${truncated ? ', truncated' : ''}${body === undefined ? ', incomplete read' : ''}]`
  if (status === 413) {
    message += ' [Request body too large. Reduce attachment sizes or compact the conversation (/compact) before retrying.]'
  } else if ((status === 400 || status === 422) && code !== 'CONTENT_REFUSED') {
    const { maxTokens, contextWindow } = options
    const allowance = typeof maxTokens === 'number' ? `max_tokens=${maxTokens}` : 'output allowance unavailable'
    const window = typeof contextWindow === 'number' ? `; context window=${contextWindow}` : ''
    message += ` [${allowance}${window}. For context capacity failures, compact the conversation (/compact), then retry.]`
  } else if (status >= 500) {
    message += largeContextServerHint(status, code, options)
  }
  return { code, message, status, ...retryAfter }
}
