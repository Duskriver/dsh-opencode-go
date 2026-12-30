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

function isConnectFailure(code: string): boolean {
  return CONNECT_CODES.has(code) || /^UND_ERR_SOCKS5_REPLY_\d{1,3}$/.test(code)
    || code === 'PROXY_TUNNEL_REJECTED' || code === 'MULTIPLE_CONNECT_FAILURES'
}

export interface NetworkDiagnostic {
  code: string
  connect: boolean
  timeoutMs?: number
}

// Diagnostics only. A timeout without a connect syscall can also be a read timeout.
export function networkDiagnostic(error: unknown): NetworkDiagnostic | undefined {
  let remaining = 32
  function inspect(value: unknown, depth: number): NetworkDiagnostic | undefined {
    if (!value || typeof value !== 'object' || depth > 6 || --remaining < 0) return
    if (value instanceof AggregateError) {
      if (!value.errors.length || value.errors.length > remaining) return
      const paths = value.errors.map(item => inspect(item, depth + 1))
      const connect = paths.every(path => path?.connect)
      const first = paths[0]?.code
      const code = first && paths.every(path => path?.code === first)
        ? first : connect ? 'MULTIPLE_CONNECT_FAILURES' : 'MULTIPLE_NETWORK_FAILURES'
      return { code, connect }
    }
    const code = 'code' in value && typeof value.code === 'string' ? value.code : ''
    if (code === 'UND_ERR_ABORTED' && value instanceof Error
      && /^Proxy response \(\d{3}\) !== 200 when HTTP Tunneling$/.test(value.message)) {
      return { code: 'PROXY_TUNNEL_REJECTED', connect: true }
    }
    if (isConnectFailure(code)) {
      // Keep only the configured duration, never attempted addresses or credentials.
      const ms = code === 'UND_ERR_CONNECT_TIMEOUT' && value instanceof Error
        ? /\btimeout: (\d{1,9})ms\)?$/.exec(value.message)?.[1] : undefined
      return { code, connect: true, ...(ms && { timeoutMs: Number(ms) }) }
    }
    if (NETWORK_CODES.has(code)) {
      return { code, connect: code === 'ETIMEDOUT' && 'syscall' in value && value.syscall === 'connect' }
    }
    if ('cause' in value) return inspect(value.cause, depth + 1)
  }
  return inspect(error, 0)
}
