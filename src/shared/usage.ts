import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { parseAccountSwitch, type GoAccountSwitch } from './accounts.ts'

export const USAGE_WINDOWS = ['rolling', 'weekly', 'monthly'] as const

export interface UsageWindow {
  status: 'ok' | 'rate-limited'
  percent: number
  resetsAt: string
}

export interface GoUsage {
  source?: string
  lastSwitch?: GoAccountSwitch
  rolling: UsageWindow
  weekly: UsageWindow
  monthly: UsageWindow
}

export function parseGoUsage(value: unknown): GoUsage {
  if (!value || typeof value !== 'object') throw new Error('Invalid OpenCode Go usage response')
  const source = value as Record<string, unknown>
  const result = {} as GoUsage
  if (source.source !== undefined) {
    if (typeof source.source !== 'string' || source.source.length === 0 || source.source.length > 128) {
      throw new Error('Invalid OpenCode Go usage source')
    }
    result.source = source.source
  }
  if (source.lastSwitch !== undefined) {
    result.lastSwitch = parseAccountSwitch(source.lastSwitch)
  }
  for (const key of USAGE_WINDOWS) {
    const row = source[key] as Partial<UsageWindow> | undefined
    if (!row || (row.status !== 'ok' && row.status !== 'rate-limited')
      || typeof row.percent !== 'number' || !Number.isFinite(row.percent) || row.percent < 0 || row.percent > 100
      || typeof row.resetsAt !== 'string' || !Number.isFinite(Date.parse(row.resetsAt))) {
      throw new Error('Invalid OpenCode Go usage response')
    }
    result[key] = { status: row.status, percent: row.percent, resetsAt: row.resetsAt }
  }
  return result
}

export type UsageUnavailableReason = 'balance-only' | 'no-go-subscription'

export function isGoSubscriptionUnavailable(status: number, text: string | undefined): boolean {
  if (status !== 403 || !text) return false
  return /\bentitlement[ _-]?error\b/i.test(text)
    || /\bgo\s+subscription\b.*\b(?:ended|expired|required|inactive|canceled|cancelled)\b/i.test(text)
    || /\b(?:no\s+active|requires?\s+(?:an?\s+active\s+)?)\s*(?:opencode\s+)?go\s+subscription\b/i.test(text)
    || /\bsubscription\s+(?:has\s+ended|required|inactive)\b/i.test(text)
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    'opencode-go/usage-unavailable': {
      readonly retryable: boolean
      readonly retainPrevious: boolean
      readonly missingCredential?: true
      readonly reason?: UsageUnavailableReason
      readonly source?: string
      readonly lastSwitch?: GoAccountSwitch
    }
  }
  interface TypertRemoteNamespaceMap {
    opencodeGoUsage: {
      read(): Promise<RemoteResult<GoUsage>>
      readAccount(ref: string): Promise<RemoteResult<GoUsage>>
    }
  }
}
