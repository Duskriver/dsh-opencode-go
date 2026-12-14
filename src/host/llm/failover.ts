import { isTokenDelta, LlmError, type StreamChunk, type TokenUsage } from '@deepseek-ai/dsh-llm'
import { usesAccountPool, accountRefOf, accountsOf, assertProxyURL, type GoAccountSwitch, type OpencodeGoConfig } from '../../shared/contracts.ts'
import { accountGateway, type GoCooldown } from '../accounts/health.ts'
import type { GoAccountSettlement, GoSessionRoute } from '../accounts/index.ts'

type Finish = Extract<StreamChunk, { type: 'finish' }>
export type UsageChunk = Extract<StreamChunk, { type: 'usage' }>
export type AccountTrace = Pick<GoAccountSwitch, 'fromRef' | 'reason'>

export function accountCandidates(
  config: OpencodeGoConfig, session: GoSessionRoute | undefined, eligible: readonly string[],
) {
  const unified = usesAccountPool(config)
  const pooled = unified || session?.source === 'subagent-pool'
  const preferred = unified ? session?.ref ?? eligible[0] : pooled ? session?.ref : session?.ref ?? accountRefOf(config)
  const roster = new Map(accountsOf(config).map(account => [account.apiKeyEnv, account.id]))
  const fallback = (unified || config.autoSwitch === true) && preferred !== undefined
  const backups = pooled ? eligible : [...roster.keys()]
  const ordered = preferred === undefined ? [] : [preferred, ...(fallback ? backups.filter(ref => ref !== preferred) : [])]
  return { pooled, preferred, roster, fallback, ordered }
}

type AccountSkip = { cooldown: GoCooldown } | 'missing' | 'ineligible' | 'duplicate'
export class GoAttemptSkipped extends Error {
  constructor(readonly reason: AccountSkip) { super('OpenCode Go account became unavailable during preparation') }
}

export function hasGoOutput(chunk: Exclude<StreamChunk, { type: 'usage' | 'finish' }>): boolean {
  // A completed block can carry the entire result without a preceding delta.
  return isTokenDelta(chunk) || chunk.type === 'block-end'
    && (chunk.block.type !== 'text' && chunk.block.type !== 'reasoning' || Boolean(chunk.block.text))
}

// A provider can report billed work even when it omits or zeroes the total.
export function hasPositiveUsage(usage: TokenUsage): boolean {
  const { inputTokens, outputTokens, totalTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens } = usage
  return [inputTokens, outputTokens, totalTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens]
    .some(tokens => (tokens ?? 0) > 0)
}

interface AttemptOutcome {
  failure: { code: string }
  emitted: boolean
  billed: boolean
  aborted: boolean
}

export function accountFallback(outcome: AttemptOutcome): GoAccountSwitch['reason'] | undefined {
  if (outcome.emitted || outcome.billed || outcome.aborted) return undefined
  switch (outcome.failure.code) {
    case 'RATE_LIMIT': return 'rate-limit'
    case 'QUOTA': return 'quota'
    case 'AUTH':
    case 'MISSING_CREDENTIAL':
    case 'INVALID_CREDENTIAL': return 'credential'
    default: return undefined
  }
}

const REJECTED_KEY_TTL_MS = 5 * 60_000
const DEFAULT_RATE_LIMIT_KEY_TTL_MS = 15_000
const MIN_RATE_LIMIT_KEY_TTL_MS = 1_000

export function isGatewayKeyRejection(failure: { code: string }): boolean {
  return ['INVALID_CREDENTIAL', 'AUTH', 'RATE_LIMIT', 'QUOTA'].includes(failure.code)
}

export function gatewayKeyRejectionTtlMs(failure: { code: string; providerRetryAfterMs?: number }): number | undefined {
  if (!isGatewayKeyRejection(failure)) return undefined
  if (failure.code === 'RATE_LIMIT') {
    const raw = failure.providerRetryAfterMs
    const delay = typeof raw === 'number' && Number.isFinite(raw) && raw > 0
      ? Math.ceil(raw)
      : DEFAULT_RATE_LIMIT_KEY_TTL_MS
    return Math.min(Math.max(delay, MIN_RATE_LIMIT_KEY_TTL_MS), REJECTED_KEY_TTL_MS)
  }
  return REJECTED_KEY_TTL_MS
}

function cooldownFailure(cooldown: GoCooldown, now: number): LlmError {
  const code = cooldown.reason === 'rate-limit' ? 'RATE_LIMIT' : cooldown.reason === 'quota' ? 'QUOTA' : 'INVALID_CREDENTIAL'
  const message = cooldown.reason === 'rate-limit' ? 'OpenCode Go account was rate limited and is cooling down'
    : cooldown.reason === 'quota' ? 'OpenCode Go account quota is exhausted and cooling down'
      : 'OpenCode Go credential was rejected and is cooling down'
  return new LlmError(message, code, cooldown.reason === 'rate-limit'
    ? { providerRetryAfterMs: Math.max(1, cooldown.until - now) } : undefined)
}

function failureRank(code: string | undefined): number {
  switch (code) {
    case 'RATE_LIMIT': return 4
    case 'QUOTA': return 3
    case 'AUTH':
    case 'INVALID_CREDENTIAL': return 2
    case 'MISSING_CREDENTIAL': return 1
    default: return 0
  }
}

function cooldownRank(cooldown: GoCooldown): number {
  return failureRank(cooldown.reason === 'rate-limit' ? 'RATE_LIMIT'
    : cooldown.reason === 'quota' ? 'QUOTA' : 'INVALID_CREDENTIAL')
}

export type AttemptFailure = ({ chunk: Finish; usage?: UsageChunk } | { error: LlmError }) & { retryUntil?: number }

function failureOf(entry: AttemptFailure): LlmError['failure'] | undefined {
  if ('error' in entry) return entry.error.failure
  return entry.chunk.reason.kind === 'error' ? entry.chunk.reason.failure : undefined
}

// Prefer an actionable retry time over a permanent failure. Among rate
// limits compare absolute deadlines because each attempt starts later.
function shouldReplace(
  rank: number, retryUntil: number | undefined, nextRank: number, nextRetry: number | undefined,
): boolean {
  if (nextRank !== rank) return nextRank > rank
  return rank === failureRank('RATE_LIMIT') && (nextRetry ?? Infinity) < (retryUntil ?? Infinity)
}

export function preferFailure(current: AttemptFailure | undefined, next: AttemptFailure, now: number): AttemptFailure {
  const failure = failureOf(next)
  const retryUntil = failure?.code === 'RATE_LIMIT'
    ? now + (gatewayKeyRejectionTtlMs(failure) ?? DEFAULT_RATE_LIMIT_KEY_TTL_MS) : undefined
  if (current && !shouldReplace(
    failureRank(failureOf(current)?.code), current.retryUntil, failureRank(failure?.code), retryUntil,
  )) return current
  return retryUntil === undefined ? next : { ...next, retryUntil }
}

export function preferCooldown(current: GoCooldown | undefined, next: GoCooldown | undefined): GoCooldown | undefined {
  if (!current || !next) return current ?? next
  const rank = cooldownRank(next) - cooldownRank(current)
  return rank > 0 || (rank === 0 && next.until < current.until) ? next : current
}

export function finalAccountFailure(
  attempt: AttemptFailure | undefined, cooldown: GoCooldown | undefined, primaryRemoved: boolean, now: number,
): AttemptFailure {
  if (cooldown && (!attempt || shouldReplace(
    failureRank(failureOf(attempt)?.code), attempt.retryUntil, cooldownRank(cooldown), cooldown.until,
  ))) return { error: cooldownFailure(cooldown, now) }
  return attempt ?? { error: new LlmError(primaryRemoved
    ? 'The session account was removed; select an OpenCode Go account'
    : 'OpenCode Go has no usable credential for this request', 'MISSING_CREDENTIAL') }
}

export function sameAccountEndpoint(
  current: OpencodeGoConfig, snapshot: OpencodeGoConfig, ref: string, accountId: string | undefined,
): boolean {
  return accountGateway(current) === accountGateway(snapshot)
    && assertProxyURL(current.proxyURL) === assertProxyURL(snapshot.proxyURL)
    && accountsOf(current).some(account => account.apiKeyEnv === ref && account.id === accountId)
}

export function accountSettlement(
  call: { generation: number; sessionAccount?: GoSessionRoute; routeSessionId?: string },
  result: Pick<GoAccountSettlement, 'seq' | 'config' | 'ref' | 'credentialVersion'>,
  trace: AccountTrace | undefined, now: number,
): GoAccountSettlement {
  const { generation, sessionAccount, routeSessionId } = call
  return {
    ...result, generation,
    notice: trace ? { ...trace, toRef: result.ref, at: now } : undefined,
    ...(sessionAccount && routeSessionId ? { sessionId: routeSessionId, sessionRevision: sessionAccount.revision } : {}),
  }
}
