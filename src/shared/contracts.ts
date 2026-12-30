import type { BackoffConfig, RetryPolicyConfig } from '@deepseek-ai/dsh-llm'
import type { AccountSettings, GoAccount } from './accounts.ts'

export { validReleaseDate, type PriceMultiplier } from './pricing.ts'
export * from './accounts.ts'
export * from './models.ts'
export * from './usage.ts'
export * from './session-usage.ts'
export * from './analytics.ts'
export * from './rpc.ts'

export const PROVIDER_ID = 'dsh-opencode-go'

export const DISPLAY_NAME = 'DSH OpenCode Go'

export const DEFAULT_BASE_URL = 'https://opencode.ai/inference/go/v1'

export const CONSOLE_BASE_URL = 'https://opencode.ai/inference/v1'

export function normalizeOfficialGatewayBaseURL(raw: string | undefined): string {
  const trimmed = raw?.trim().replace(/\/+$/, '') ?? ''
  if (!trimmed || trimmed === 'https://opencode.ai/zen/go/v1' || trimmed === 'https://opencode.ai/inference/go') {
    return DEFAULT_BASE_URL
  }
  if (trimmed === 'https://opencode.ai/zen/v1' || trimmed === 'https://opencode.ai/inference') {
    return CONSOLE_BASE_URL
  }
  return trimmed
}

export function isGoGatewayURL(raw: string | undefined): boolean {
  return normalizeOfficialGatewayBaseURL(raw) === DEFAULT_BASE_URL
}

export function isConsoleGatewayURL(raw: string | undefined): boolean {
  return normalizeOfficialGatewayBaseURL(raw) === CONSOLE_BASE_URL
}

export function isOfficialGatewayURL(raw: string | undefined): boolean {
  const normalized = normalizeOfficialGatewayBaseURL(raw)
  return normalized === DEFAULT_BASE_URL || normalized === CONSOLE_BASE_URL
}

export const DEFAULT_TRANSPORT = 'websocket'

export const DEFAULT_REFRESH_MINUTES = 60

export const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 300_000

export const DEFAULT_REQUEST_PREPARATION_TIMEOUT_MS = 60_000

export const DEFAULT_REQUEST_TIMEOUT_MS = 30 * 60_000

/**
 * Reports whether a parsed URL carries a query or fragment, including an empty
 * trailing `?` or `#` where WHATWG `URL.search` and `URL.hash` are `""`.
 */
export function hasQueryOrFragment(url: URL): boolean {
  return url.href.includes('?') || url.href.includes('#')
}

export function assertProxyURL(raw: string | undefined): string {
  const value = raw?.trim() ?? ''
  if (!value) return ''
  let url: URL
  try { url = new URL(value) }
  catch { throw new Error('OpenCode Go: proxy address must be a valid URL') }
  if (!['http:', 'https:', 'socks5:'].includes(url.protocol)) {
    throw new Error('OpenCode Go: proxy address must use http://, https:// or socks5://')
  }
  if (!url.hostname || url.port === '0' || (url.pathname !== '' && url.pathname !== '/') || hasQueryOrFragment(url)) {
    throw new Error('OpenCode Go: proxy address must contain a host and optional port, without a path, query or fragment')
  }
  try { decodeURIComponent(url.username); decodeURIComponent(url.password) }
  catch { throw new Error('OpenCode Go: proxy credentials contain invalid URL encoding') }
  return url.href
}

export const USAGE_DISPLAY_MODES = ['auto', 'always', 'off'] as const

type UsageDisplayMode = typeof USAGE_DISPLAY_MODES[number]

export const DEFAULT_USAGE_DISPLAY: UsageDisplayMode = 'auto'

export const USAGE_PILL_STYLES = ['badge', 'concentric', 'fill', 'bars', 'rings'] as const

export type UsagePillStyle = typeof USAGE_PILL_STYLES[number]

export const DEFAULT_USAGE_PILL_STYLE: UsagePillStyle = 'badge'

export const USAGE_PANEL_STYLES = ['precision', 'tonal', 'segmented'] as const

export type UsagePanelStyle = typeof USAGE_PANEL_STYLES[number]

export const DEFAULT_USAGE_PANEL_STYLE: UsagePanelStyle = 'precision'

export function resolveUsagePanelStyle(value: unknown): UsagePanelStyle {
  return USAGE_PANEL_STYLES.find(style => style === value) ?? DEFAULT_USAGE_PANEL_STYLE
}

export const DEFAULT_USAGE_PILL_BORDER = true

export const USAGE_PILL_MONTHLY_BORDER_MODES = ['off', 'always', 'alert'] as const

export type UsagePillMonthlyBorderMode = typeof USAGE_PILL_MONTHLY_BORDER_MODES[number]

export const DEFAULT_USAGE_PILL_MONTHLY_BORDER: UsagePillMonthlyBorderMode = 'alert'

export function resolveUsagePillMonthlyBorder(value: unknown): UsagePillMonthlyBorderMode {
  return typeof value === 'string' && (USAGE_PILL_MONTHLY_BORDER_MODES as readonly string[]).includes(value)
    ? value as UsagePillMonthlyBorderMode
    : DEFAULT_USAGE_PILL_MONTHLY_BORDER
}

export const DEFAULT_SHOW_MODEL_MULTIPLIER = true

export const DEFAULT_SHOW_SIDEBAR_QUOTA = false

export const DEFAULT_SHOW_COMPOSER_USAGE = true

export const SIDEBAR_QUOTA_STYLES = ['segmented', 'gauge', 'compact'] as const

export type SidebarQuotaStyle = typeof SIDEBAR_QUOTA_STYLES[number]

export const DEFAULT_SIDEBAR_QUOTA_STYLE: SidebarQuotaStyle = 'segmented'

export function resolveSidebarQuotaStyle(value: unknown): SidebarQuotaStyle {
  return (SIDEBAR_QUOTA_STYLES as readonly string[]).includes(String(value))
    ? value as SidebarQuotaStyle : DEFAULT_SIDEBAR_QUOTA_STYLE
}

export const SETTINGS_NAMESPACE = 'llm-opencode-go'

export const PROFILE_ENTRY_ID = 'opencode-go'

export const RETRY_MODES = ['normal', 'always'] as const

export type RetryMode = RetryPolicyConfig['mode']

export const DEFAULT_RETRY_MODE: RetryMode = 'normal'

// OpenCode's general session retry schedule. DSH owns the cancellable waits.
export const DEFAULT_RETRY_MAX_RETRIES = 10

export const DEFAULT_RETRY_INITIAL_DELAY_MS = 2_000

export const DEFAULT_RETRY_MAX_DELAY_MS = 10_000

export const DEFAULT_RETRY_JITTER_RATIO = 0.2

export const STREAM_CLOSED_RETRY_CODE = 'STREAM_CLOSED'

export const DEFAULT_RETRYABLE_CODES = [
  'EMPTY_RESPONSE',
  'INVALID_TOOL_ARGUMENTS',
  'RATE_LIMIT',
  'SERVER',
  STREAM_CLOSED_RETRY_CODE,
  'TIMEOUT',
  'TRANSPORT',
] as const

export const DEFAULT_RETRY_STREAM_CLOSED = true

// Older profiles can specify just a cap below 2s or just a start above 10s.
// Adjust only the missing bound. Explicitly inverted bounds still fail validation.
export function resolveGoBackoff(backoff: BackoffConfig = {}): Required<BackoffConfig> {
  return {
    ...backoff,
    initialDelayMs: backoff.initialDelayMs ?? Math.min(DEFAULT_RETRY_INITIAL_DELAY_MS, backoff.maxDelayMs ?? DEFAULT_RETRY_MAX_DELAY_MS),
    maxDelayMs: backoff.maxDelayMs ?? Math.max(DEFAULT_RETRY_MAX_DELAY_MS, backoff.initialDelayMs ?? DEFAULT_RETRY_INITIAL_DELAY_MS),
    jitterRatio: backoff.jitterRatio ?? DEFAULT_RETRY_JITTER_RATIO,
  }
}

export function defaultGoRetryPolicy(): RetryPolicyConfig {
  return resolveGoRetryPolicyInput()
}

export function resolveGoRetryPolicyInput(policy?: RetryPolicyConfig): RetryPolicyConfig {
  const backoff = resolveGoBackoff(policy?.backoff)
  if (policy?.mode === 'always') return { ...policy, backoff }
  return {
    ...policy,
    mode: policy?.mode ?? DEFAULT_RETRY_MODE,
    maxRetries: policy?.maxRetries ?? DEFAULT_RETRY_MAX_RETRIES,
    retryableCodes: policy?.retryableCodes ?? [...DEFAULT_RETRYABLE_CODES],
    backoff,
  }
}

interface ResolvedGoRetryFields {
  mode: RetryMode
  maxRetries: number
  initialDelayMs: number
  maxDelayMs: number
  jitterRatio: number
  retryableCodes: string[]
}

export function resolveGoRetryFields(policy?: RetryPolicyConfig): ResolvedGoRetryFields {
  const mode: RetryMode = policy?.mode === 'always' ? 'always' : DEFAULT_RETRY_MODE
  const maxRetries = policy?.mode === 'normal' && typeof policy.maxRetries === 'number'
    ? policy.maxRetries
    : DEFAULT_RETRY_MAX_RETRIES
  const retryableCodes = policy?.mode === 'normal' && Array.isArray(policy.retryableCodes)
    ? [...policy.retryableCodes]
    : [...DEFAULT_RETRYABLE_CODES]
  return {
    mode,
    maxRetries,
    ...resolveGoBackoff(policy?.backoff),
    retryableCodes,
  }
}

export function mergeGoRetryPolicy(
  base: RetryPolicyConfig | undefined,
  patch: { mode?: RetryMode; maxRetries?: number; maxDelayMs?: number; retryableCodes?: readonly string[] },
): RetryPolicyConfig {
  const resolved = resolveGoRetryFields(base)
  const mode = patch.mode ?? resolved.mode
  const backoff: BackoffConfig = {
    initialDelayMs: resolved.initialDelayMs,
    maxDelayMs: patch.maxDelayMs ?? resolved.maxDelayMs,
    jitterRatio: resolved.jitterRatio,
  }
  if (mode === 'always') return { mode: 'always', backoff }
  return {
    mode: 'normal',
    maxRetries: patch.maxRetries ?? resolved.maxRetries,
    retryableCodes: patch.retryableCodes ? [...patch.retryableCodes] : resolved.retryableCodes,
    backoff,
  }
}

export interface OpencodeGoConfig extends AccountSettings {
  enabled: boolean
  transport: 'http' | 'websocket'
  sidebarEntry: boolean
  usageDisplay: UsageDisplayMode
  showSidebarQuota: boolean
  showComposerQuota: boolean
  showComposerUsage: boolean
  sidebarQuotaModules: import('./quota-layout.ts').ModuleId[]
  sidebarQuotaStyle: SidebarQuotaStyle
  showModelMultiplier: boolean
  usagePillStyle: UsagePillStyle
  usagePanelStyle: UsagePanelStyle
  usagePillBorder: boolean
  usagePillMonthlyBorder: UsagePillMonthlyBorderMode
  autoEnableNewModels?: boolean
  knownModelIds?: string[]
  deferredModelIds?: string[]
  modelVisibility?: Record<string, boolean>
  modelDefaultEffort?: Record<string, string>
  /** Per-model effective context window overrides. Missing entries inherit the catalog value. */
  modelContextWindows?: Record<string, number>
  apiKeyEnv: string
  accounts: GoAccount[]
  baseURL: string
  proxyURL: string
  refreshMinutes: number
  streamIdleTimeoutMs: number
  requestPreparationTimeoutMs?: number
  requestTimeoutMs?: number
  retryPolicy?: RetryPolicyConfig
}

export type OpencodeGoSettings = Partial<OpencodeGoConfig>
