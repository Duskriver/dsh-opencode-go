import { diagnosticURL } from './redaction.ts'
import z from '@deepseek-ai/schemastery'
import { installProfileMigrations, isRecord, migrateGatewayBaseURL, removeRetiredSettings } from './migrations.ts'
import {
  RETRY_CODE_CHOICES,
  resolveRetryPolicy,
  type AlwaysRetryPolicyConfig,
  type BackoffConfig,
  type NormalRetryPolicyConfig,
  type RetryPolicyConfig,
} from '@deepseek-ai/dsh-llm'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import { SETTING_LIMITS, type NumericFieldLimit, type NumericSetting } from '../shared/setting-limits.ts'
import {
  DEFAULT_BASE_URL,
  DEFAULT_TRANSPORT,
  DEFAULT_USAGE_DISPLAY,
  USAGE_DISPLAY_MODES,
  DEFAULT_USAGE_PILL_STYLE,
  USAGE_PILL_STYLES,
  DEFAULT_USAGE_PANEL_STYLE,
  USAGE_PANEL_STYLES,
  DEFAULT_USAGE_PILL_BORDER,
  USAGE_PILL_MONTHLY_BORDER_MODES,
  DEFAULT_USAGE_PILL_MONTHLY_BORDER,
  DEFAULT_SHOW_MODEL_MULTIPLIER,
  DEFAULT_SHOW_SIDEBAR_QUOTA,
  DEFAULT_SHOW_COMPOSER_USAGE,
  DEFAULT_SIDEBAR_QUOTA_STYLE,
  SIDEBAR_QUOTA_STYLES,
  DEFAULT_OPENCODE_GO_THEME,
  OPENCODE_GO_THEMES,
  ACCOUNT_REF_PATTERN,
  DEFAULT_ACCOUNT_REF,
  MAX_ACCOUNTS,
  DEFAULT_RETRY_INITIAL_DELAY_MS,
  DEFAULT_RETRY_JITTER_RATIO,
  DEFAULT_RETRY_MAX_DELAY_MS,
  DEFAULT_RETRY_MAX_RETRIES,
  DEFAULT_RETRYABLE_CODES,
  defaultGoRetryPolicy,
  type OpencodeGoConfig,
  assertProxyURL,
  assertAccounts,
  hasQueryOrFragment,
} from '../shared/contracts.ts'
import type { Context } from '@deepseek-ai/cordis'

export type { OpencodeGoConfig } from '../shared/contracts.ts'

function numericSetting(name: NumericSetting) {
  const { min, max, step, defaultValue }: NumericFieldLimit = SETTING_LIMITS[name]
  let field = z.number().min(min)
  if (step !== 'any') field = field.step(step)
  if (max !== undefined) field = field.max(max)
  if (defaultValue !== undefined) field = field.default(defaultValue)
  return field
}

const goBackoffSchema: z<BackoffConfig> = z.object({
  initialDelayMs: z.number().min(Number.MIN_VALUE).max(MAX_TIMER_DELAY_MS).default(DEFAULT_RETRY_INITIAL_DELAY_MS),
  maxDelayMs: z.number().min(Number.MIN_VALUE).max(MAX_TIMER_DELAY_MS).default(DEFAULT_RETRY_MAX_DELAY_MS),
  jitterRatio: z.number().min(0).max(1).default(DEFAULT_RETRY_JITTER_RATIO),
})

const goRetryPolicySchema: z<RetryPolicyConfig> = z.union([
  z.object({
    mode: z.const('normal').required(),
    maxRetries: z.number().step(1).min(0).max(Number.MAX_SAFE_INTEGER).default(DEFAULT_RETRY_MAX_RETRIES),
    retryableCodes: z.array(z.union([...RETRY_CODE_CHOICES.map(code => z.const(code)), z.string().min(1)]))
      .min(1).default([...DEFAULT_RETRYABLE_CODES]),
    backoff: goBackoffSchema,
  }) as z<NormalRetryPolicyConfig>,
  z.object({
    mode: z.const('always').required(),
    backoff: goBackoffSchema,
  }) as z<AlwaysRetryPolicyConfig>,
])

const fields = {
  enabled: z.boolean().default(true)
    .description({ zh: '启用 OpenCode Go（在对话模型选择器中显示 Go 模型）', en: 'Enable OpenCode Go (show Go models in conversations)' } as never),
  transport: z.union([
    z.const('websocket').description({ zh: 'WebSocket（优先）', en: 'WebSocket' } as never),
    z.const('http').description({ zh: 'HTTP', en: 'HTTP' } as never),
  ]).default(DEFAULT_TRANSPORT)
    .description({ zh: '传输协议（优先 WebSocket，不支持或失败时自动回退 HTTP）', en: 'Transport (prefer WebSocket; fall back to HTTP on failure)' } as never),
  sidebarEntry: z.boolean().default(false),
  usageDisplay: z.union(USAGE_DISPLAY_MODES.map(mode => z.const(mode))).default(DEFAULT_USAGE_DISPLAY),
  showSidebarQuota: z.boolean().default(DEFAULT_SHOW_SIDEBAR_QUOTA),
  showComposerQuota: z.boolean().default(true)
    .description({ zh: '输入框上方显示额度条（常驻显示当前账号 5h / 周 / 月已用）', en: 'Keep the Go quota above the composer' } as never),
  showComposerUsage: z.boolean().default(DEFAULT_SHOW_COMPOSER_USAGE),
  sidebarQuotaStyle: z.union(SIDEBAR_QUOTA_STYLES.map(style => z.const(style))).default(DEFAULT_SIDEBAR_QUOTA_STYLE),
  showModelMultiplier: z.boolean().default(DEFAULT_SHOW_MODEL_MULTIPLIER),
  usagePillStyle: z.union(USAGE_PILL_STYLES.map(style => z.const(style)))
    .default(DEFAULT_USAGE_PILL_STYLE),
  usagePanelStyle: z.union(USAGE_PANEL_STYLES.map(style => z.const(style)))
    .default(DEFAULT_USAGE_PANEL_STYLE),
  usagePillBorder: z.boolean().default(DEFAULT_USAGE_PILL_BORDER),
  usagePillMonthlyBorder: z.union(USAGE_PILL_MONTHLY_BORDER_MODES.map(mode => z.const(mode))).default(DEFAULT_USAGE_PILL_MONTHLY_BORDER),
  appearanceTheme: z.union(OPENCODE_GO_THEMES.map(theme => z.const(theme))).default(DEFAULT_OPENCODE_GO_THEME),
  autoEnableNewModels: z.boolean().default(true),
  knownModelIds: z.array(z.string().required()).default([]),
  deferredModelIds: z.array(z.string().required()).default([]),
  modelVisibility: z.dict(z.boolean().required()).default({}),
  modelContextWindows: z.dict(z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER)).default({}),
  modelCompactionManaged: z.dict(z.object({
    headroomTokens: z.number().step(1).min(0).max(Number.MAX_SAFE_INTEGER),
    maxTokens: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER),
    previousHeadroomTokens: z.number().step(1).min(0).max(Number.MAX_SAFE_INTEGER),
  })).default({}),
  apiKeyEnv: z.string().role('credential-ref').pattern(ACCOUNT_REF_PATTERN).default(DEFAULT_ACCOUNT_REF),
  accounts: z.array(z.object({
    id: z.string().required(), name: z.string().required(),
    apiKeyEnv: z.string().role('credential-ref').pattern(ACCOUNT_REF_PATTERN).required(),
    enabled: z.boolean(),
  })).max(MAX_ACCOUNTS).default([]),
  baseURL: z.string().default(DEFAULT_BASE_URL)
    .description({ zh: 'Go 网关地址（官方网关自动匹配端点，自定义网关填前缀）', en: 'Go gateway URL (official endpoints auto-selected)' } as never),
  proxyURL: z.string().default('')
    .description({ zh: '代理地址（支持 HTTP(S) / SOCKS5，留空直连）', en: 'Proxy address (HTTP(S) or SOCKS5; empty for direct)' } as never),
  refreshMinutes: numericSetting('refreshMinutes')
    .description({ zh: '目录缓存（分钟；模型目录本地缓存时长）', en: 'Catalog cache (minutes)' } as never),
  streamIdleTimeoutMs: numericSetting('streamIdleTimeoutMs')
    .description({ zh: '流式空闲超时（流式事件间隔上限）', en: 'Stream idle timeout' } as never),
  requestPreparationTimeoutMs: numericSetting('requestPreparationTimeoutMs')
    .description({ zh: '请求准备超时（路由、凭据与附件准备上限）', en: 'Request preparation timeout' } as never),
  requestTimeoutMs: numericSetting('requestTimeoutMs')
    .description({ zh: '请求总超时（含重试与账号回退的整体上限）', en: 'Request timeout' } as never),
  retryPolicy: goRetryPolicySchema.default(defaultGoRetryPolicy()),
}

export const PlainConfig: z<Partial<OpencodeGoConfig>, OpencodeGoConfig> = z.object(fields)

export const DEFAULT_CONFIG: Readonly<OpencodeGoConfig> = PlainConfig()

export type LiveConfig = { [K in keyof OpencodeGoConfig]-?: { get(): OpencodeGoConfig[K] } }

const DSH_GO_HIDDEN_FIELDS = new Set<keyof typeof fields>([
  'sidebarEntry', 'usageDisplay', 'showSidebarQuota', 'showComposerUsage', 'sidebarQuotaStyle', 'showModelMultiplier',
  'usagePillStyle', 'usagePanelStyle', 'usagePillBorder', 'usagePillMonthlyBorder', 'appearanceTheme',
  'apiKeyEnv', 'accounts', 'autoEnableNewModels', 'knownModelIds', 'deferredModelIds', 'modelVisibility',
  'modelContextWindows', 'modelCompactionManaged',
  'retryPolicy',
])

export const Config = z.object(Object.fromEntries(
  Object.entries(fields).map(([key, schema]) => [key,
    (DSH_GO_HIDDEN_FIELDS.has(key as keyof typeof fields) ? schema.hidden() : schema).volatile(),
  ]),
)) as z<Partial<OpencodeGoConfig>, LiveConfig>

export function readConfig(config: LiveConfig): OpencodeGoConfig {
  const keys = Object.keys(fields) as Array<keyof OpencodeGoConfig>
  const value = Object.assign({ ...DEFAULT_CONFIG }, Object.fromEntries(keys.map(key => [key, config[key].get()])))
  return {
    ...removeRetiredSettings(value),
    baseURL: migrateGatewayBaseURL(value.baseURL),
  }
}

export function assertBaseURL(raw: string): string {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error(`llm-opencode-go: baseURL "${diagnosticURL(raw)}" is not a valid URL`)
  }
  if (url.username || url.password) {
    throw new Error(`llm-opencode-go: baseURL must not embed credentials; remove the user:password@ part`)
  }
  const display = diagnosticURL(raw)
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error(`llm-opencode-go: baseURL "${display}" must be http or https`)
  }
  if (hasQueryOrFragment(url)) {
    throw new Error(`llm-opencode-go: baseURL "${display}" must not carry a query or fragment`)
  }
  const normalized = url.toString().replace(/\/+$/, '')
  return migrateGatewayBaseURL(normalized)
}

function assertApiKeyEnv(raw: string): void {
  if (!ACCOUNT_REF_PATTERN.test(raw)) {
    throw new Error(`llm-opencode-go: apiKeyEnv "${raw}" must be an environment variable name ([A-Za-z_][A-Za-z0-9_]*)`)
  }
}

export function validateGoConfig(value: OpencodeGoConfig): void {
  assertBaseURL(value.baseURL)
  assertProxyURL(value.proxyURL)
  assertApiKeyEnv(value.apiKeyEnv)
  assertAccounts(value.accounts)
  for (const [id, contextWindow] of Object.entries(value.modelContextWindows ?? {})) {
    if (id.length === 0 || id.length > 512 || !Number.isSafeInteger(contextWindow) || contextWindow <= 0) {
      throw new Error(`llm-opencode-go: modelContextWindows has an invalid entry for "${id.slice(0, 64)}"`)
    }
  }
  for (const [id, managed] of Object.entries(value.modelCompactionManaged ?? {})) {
    if (id.length === 0 || id.length > 512
      || managed.headroomTokens !== undefined && (!Number.isSafeInteger(managed.headroomTokens) || managed.headroomTokens < 0)
      || managed.maxTokens !== undefined && (!Number.isSafeInteger(managed.maxTokens) || managed.maxTokens <= 0)
      || managed.previousHeadroomTokens !== undefined && (!Number.isSafeInteger(managed.previousHeadroomTokens) || managed.previousHeadroomTokens < 0)) {
      throw new Error(`llm-opencode-go: modelCompactionManaged has an invalid entry for "${id.slice(0, 64)}"`)
    }
  }
  if (value.retryPolicy !== undefined) {
    resolveRetryPolicy(value.retryPolicy, 'llm-opencode-go.retryPolicy')
  }
}

export function installHostSettings(ctx: Context): void {
  installProfileMigrations(ctx)
  ctx.on('internal/config', (fiber, next) => {
    const value = next()
    if (fiber !== ctx.fiber) return value
    const raw = isRecord(value) ? value : {}
    if (typeof raw.apiKeyEnv === 'string') assertApiKeyEnv(raw.apiKeyEnv)
    validateGoConfig(PlainConfig(raw))
    let migrated = removeRetiredSettings(raw)
    if (typeof raw.baseURL === 'string') {
      const nextBase = migrateGatewayBaseURL(raw.baseURL)
      if (nextBase !== raw.baseURL) migrated = { ...migrated, baseURL: nextBase }
    }
    return migrated
  })
}
