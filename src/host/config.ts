import { diagnosticURL } from './redaction.ts'
import z from '@deepseek-ai/schemastery'
import { installProfileMigrations, migrateGatewayBaseURL, removeRetiredSettings } from './migrations.ts'
import { RetryPolicySchema, resolveRetryPolicy } from '@deepseek-ai/dsh-llm'
import { SETTING_LIMITS, type NumericFieldLimit, type NumericSetting } from '../shared/setting-limits.ts'
import {
  DEFAULT_BASE_URL,
  DEFAULT_TRANSPORT,
  DEFAULT_USAGE_DISPLAY,
  USAGE_DISPLAY_MODES,
  DEFAULT_USAGE_PILL_STYLE,
  USAGE_PILL_STYLES,
  DEFAULT_USAGE_PILL_BORDER,
  DEFAULT_SHOW_MODEL_MULTIPLIER,
  DEFAULT_SHOW_SIDEBAR_QUOTA,
  DEFAULT_OPENCODE_GO_THEME,
  OPENCODE_GO_THEMES,
  DEFAULT_GO_PLAN,
  GO_PLANS,
  ACCOUNT_REF_PATTERN,
  DEFAULT_ACCOUNT_REF,
  MAX_ACCOUNTS,
  MAX_THINKING_BUDGET_TOKENS,
  defaultGoRetryPolicy,
  type OpencodeGoConfig,
  assertProxyURL,
  assertAccounts,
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

const fields = {
  enabled: z.boolean().default(true),
  transport: z.union([z.const('http'), z.const('websocket')]).default(DEFAULT_TRANSPORT)
    .description({ zh: '传输协议（默认优先使用 WebSocket，不支持或连接失败时使用 HTTP）', en: 'Transport (prefer WebSocket by default and use HTTP if unsupported or unable to connect)' } as never),
  sidebarEntry: z.boolean().default(false),
  usageDisplay: z.union(USAGE_DISPLAY_MODES.map(mode => z.const(mode))).default(DEFAULT_USAGE_DISPLAY),
  showSidebarQuota: z.boolean().default(DEFAULT_SHOW_SIDEBAR_QUOTA),
  showComposerQuota: z.boolean().default(true)
    .description({ zh: '额度在输入框常驻显示', en: 'Keep the Go quota above the composer' } as never),
  showModelMultiplier: z.boolean().default(DEFAULT_SHOW_MODEL_MULTIPLIER),
  usagePillStyle: z.union(USAGE_PILL_STYLES.map(style => z.const(style)))
    .default(DEFAULT_USAGE_PILL_STYLE),
  usagePillBorder: z.boolean().default(DEFAULT_USAGE_PILL_BORDER),
  appearanceTheme: z.union(OPENCODE_GO_THEMES.map(theme => z.const(theme))).default(DEFAULT_OPENCODE_GO_THEME),
  goPlan: z.union(GO_PLANS.map(plan => z.const(plan))).default(DEFAULT_GO_PLAN),
  modelVisibility: z.dict(z.boolean().required()).default({}),
  apiKeyEnv: z.string().role('credential-ref').pattern(ACCOUNT_REF_PATTERN).default(DEFAULT_ACCOUNT_REF),
  accounts: z.array(z.object({
    id: z.string().required(), name: z.string().required(),
    apiKeyEnv: z.string().role('credential-ref').pattern(ACCOUNT_REF_PATTERN).required(),
    plan: z.union(GO_PLANS.map(plan => z.const(plan))),
    participateInSubagentPool: z.boolean(),
  })).max(MAX_ACCOUNTS).default([]),
  autoSwitch: z.boolean().default(false),
  autoAssignSubagents: z.boolean().default(false),
  excludeDefaultFromSubagentPool: z.boolean().default(false),
  baseURL: z.string().default(DEFAULT_BASE_URL),
  proxyURL: z.string().default(''),
  refreshMinutes: numericSetting('refreshMinutes'),
  streamIdleTimeoutMs: numericSetting('streamIdleTimeoutMs'),
  requestPreparationTimeoutMs: numericSetting('requestPreparationTimeoutMs'),
  requestTimeoutMs: numericSetting('requestTimeoutMs'),
  retryPolicy: RetryPolicySchema.default(defaultGoRetryPolicy()),
  maxImages: numericSetting('maxImages'),
  maxRequestImageBytes: numericSetting('maxRequestImageBytes'),
  requestImagePixelBudget: numericSetting('requestImagePixelBudget'),
  requestImageMaxBytes: numericSetting('requestImageMaxBytes'),
  modelLimits: z.dict(z.union([z.const(null), z.object({
    contextWindow: z.union([z.const(null), z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER)]),
    maxTokens: z.union([z.const(null), z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER)]),
    thinkingBudgets: z.union([z.const(null), z.array(z.number().step(1).min(1).max(MAX_THINKING_BUDGET_TOKENS).required()).max(16)]),
  })])).default({}),
}

export const PlainConfig: z<Partial<OpencodeGoConfig>, OpencodeGoConfig> = z.object(fields)

export const DEFAULT_CONFIG: Readonly<OpencodeGoConfig> = PlainConfig()

export function normalizeConfig(value: Partial<OpencodeGoConfig> = {}): OpencodeGoConfig {
  const config = PlainConfig(removeRetiredSettings({ ...DEFAULT_CONFIG, ...value }))
  return {
    ...config,
    baseURL: migrateGatewayBaseURL(config.baseURL),
  }
}

export type LiveConfig = { [K in keyof OpencodeGoConfig]-?: { get(): OpencodeGoConfig[K] } }

const DSH_GO_HIDDEN_FIELDS = new Set<keyof typeof fields>([
  'sidebarEntry', 'usageDisplay', 'showSidebarQuota', 'showModelMultiplier',
  'usagePillStyle', 'usagePillBorder', 'appearanceTheme',
  'accounts', 'autoSwitch', 'autoAssignSubagents', 'excludeDefaultFromSubagentPool', 'modelVisibility',
  'modelLimits', 'retryPolicy',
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
  if (url.search.length > 0 || url.hash.length > 0) {
    throw new Error(`llm-opencode-go: baseURL "${display}" must not carry a query or fragment`)
  }
  const normalized = url.toString().replace(/\/+$/, '')
  return migrateGatewayBaseURL(normalized)
}

export function assertApiKeyEnv(raw: string): void {
  if (!ACCOUNT_REF_PATTERN.test(raw)) {
    throw new Error(`llm-opencode-go: apiKeyEnv "${raw}" must be an environment variable name ([A-Za-z_][A-Za-z0-9_]*)`)
  }
}

export function validateGoConfig(value: OpencodeGoConfig): void {
  assertBaseURL(value.baseURL)
  assertProxyURL(value.proxyURL)
  assertApiKeyEnv(value.apiKeyEnv)
  assertAccounts(value.accounts)
  if (value.retryPolicy !== undefined) {
    resolveRetryPolicy(value.retryPolicy, 'llm-opencode-go.retryPolicy')
  }
}

export function installHostSettings(ctx: Context): void {
  installProfileMigrations(ctx)
  ctx.on('internal/config', (fiber, next) => {
    const value = next()
    if (fiber !== ctx.fiber) return value
    const raw = value as { apiKeyEnv?: unknown; baseURL?: unknown }
    if (typeof raw.apiKeyEnv === 'string') assertApiKeyEnv(raw.apiKeyEnv)
    validateGoConfig(PlainConfig(value))
    let migrated = removeRetiredSettings(value as Record<string, unknown>)
    if (typeof raw.baseURL === 'string') {
      const nextBase = migrateGatewayBaseURL(raw.baseURL)
      if (nextBase !== raw.baseURL) migrated = { ...migrated, baseURL: nextBase }
    }
    return migrated
  })
}
