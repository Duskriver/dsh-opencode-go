import type { Context } from '@deepseek-ai/cordis'
import { assertProxyURL } from '../shared/contracts.ts'
import { assertBaseURL } from './config.ts'
import { ProxyTransport, waitWithSignal } from './transport.ts'

export interface AccountConnection {
  baseURL: () => string
  proxyURL?: () => string
  transport?: ProxyTransport
}

export interface AccountNetwork { baseURL: string; proxyURL: string }

export function accountTransport(ctx: Context, shared?: ProxyTransport): ProxyTransport {
  if (shared) return shared
  const transport = new ProxyTransport()
  ctx.effect(() => () => transport.dispose())
  return transport
}

export class InvalidAccountProxy extends Error {}

export function accountNetwork(options: AccountConnection): AccountNetwork {
  const baseURL = assertBaseURL(options.baseURL())
  try { return { baseURL, proxyURL: assertProxyURL(options.proxyURL?.()) } }
  catch { throw new InvalidAccountProxy('The OpenCode proxy address is invalid') }
}

export function sameNetwork(a: AccountNetwork | undefined, b: AccountNetwork): boolean {
  return a?.baseURL === b.baseURL && a.proxyURL === b.proxyURL
}

export async function accountKey(
  resolve: () => Promise<string | undefined>, signal?: AbortSignal,
): Promise<{ key: string } | { missing: boolean; cause?: unknown }> {
  try {
    const key = await waitWithSignal(resolve, signal)
    signal?.throwIfAborted()
    return key?.trim() && !/[\r\n\0]/.test(key) ? { key } : { missing: true }
  } catch (cause) {
    signal?.throwIfAborted()
    const missing = !!cause && typeof cause === 'object' && 'code' in cause && cause.code === 'MISSING_CREDENTIAL'
    return { missing, cause }
  }
}

export function temporaryStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500
}
