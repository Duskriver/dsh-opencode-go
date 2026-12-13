import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/dsh-config-editor'
import { RetryPolicySchema, resolveRetryPolicy } from '@deepseek-ai/dsh-llm'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import {
  DEFAULT_MAX_REQUEST_IMAGE_BYTES,
  DEFAULT_REQUEST_IMAGE_MAX_BYTES,
  DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET,
  DEFAULT_BASE_URL,
  DEFAULT_REFRESH_MINUTES,
  DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  DEFAULT_REQUEST_PREPARATION_TIMEOUT_MS,
  DEFAULT_REQUEST_TIMEOUT_MS,
  migrateGatewayBaseURL,
  DEFAULT_USAGE_DISPLAY,
  USAGE_DISPLAY_MODES,
  DEFAULT_USAGE_PILL_STYLE,
  USAGE_PILL_STYLES,
  DEFAULT_USAGE_PILL_BORDER,
  DEFAULT_SHOW_MODEL_MULTIPLIER,
  DEFAULT_SHOW_SIDEBAR_QUOTA,
  DEFAULT_SHOW_COMPOSER_USAGE,
  DEFAULT_SIDEBAR_QUOTA_STYLE,
  SIDEBAR_QUOTA_STYLES,
  type SidebarQuotaStyle,
  LEGACY_USAGE_PILL_STYLE,
  resolveUsagePillAppearance,
  type UsagePillStyle,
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
  PROFILE_ENTRY_ID,
  assertProxyURL,
  assertAccounts,
} from '../shared/contracts.ts'
import type { Context } from '@deepseek-ai/cordis'

export type { OpencodeGoConfig } from '../shared/contracts.ts'

const fields = {
  enabled: z.boolean().default(true),
  transport: z.union([z.const('http'), z.const('websocket')]).default('http')
    .description({ zh: '传输协议（WebSocket 为实验功能）', en: 'Transport (WebSocket is experimental)' } as never),
  sidebarEntry: z.boolean().default(false),
  usageDisplay: z.union(USAGE_DISPLAY_MODES.map(mode => z.const(mode))).default(DEFAULT_USAGE_DISPLAY),
  showSidebarQuota: z.boolean().default(DEFAULT_SHOW_SIDEBAR_QUOTA),
  showComposerQuota: z.boolean().default(true)
    .description({ zh: '额度在输入框常驻显示', en: 'Keep the Go quota above the composer' } as never),
  showComposerUsage: z.boolean().default(DEFAULT_SHOW_COMPOSER_USAGE),
  sidebarQuotaStyle: z.union(SIDEBAR_QUOTA_STYLES.map(style => z.const(style)))
    .default(DEFAULT_SIDEBAR_QUOTA_STYLE) as unknown as z<SidebarQuotaStyle>,
  showModelMultiplier: z.boolean().default(DEFAULT_SHOW_MODEL_MULTIPLIER),
  usagePillStyle: z.union([...USAGE_PILL_STYLES, LEGACY_USAGE_PILL_STYLE].map(style => z.const(style)))
    .default(DEFAULT_USAGE_PILL_STYLE) as unknown as z<UsagePillStyle>,
  usagePillBorder: z.boolean().default(DEFAULT_USAGE_PILL_BORDER),
  appearanceTheme: z.union(OPENCODE_GO_THEMES.map(theme => z.const(theme))).default(DEFAULT_OPENCODE_GO_THEME),
  goPlan: z.union(GO_PLANS.map(plan => z.const(plan))).default(DEFAULT_GO_PLAN),
  modelVisibility: z.dict(z.boolean().required()).default({}),
  apiKeyEnv: z.string().role('credential-ref').pattern(ACCOUNT_REF_PATTERN).default(DEFAULT_ACCOUNT_REF),
  accounts: z.union([z.const(null), z.array(z.object({
    id: z.string().required(), name: z.string().required(),
    apiKeyEnv: z.string().role('credential-ref').pattern(ACCOUNT_REF_PATTERN).required(),
    plan: z.union(GO_PLANS.map(plan => z.const(plan))),
    participateInSubagentPool: z.boolean(),
  })).max(MAX_ACCOUNTS)]).default(null),
  autoSwitch: z.boolean().default(false),
  autoAssignSubagents: z.boolean().default(false),
  excludeDefaultFromSubagentPool: z.boolean().default(false),
  baseURL: z.string().default(DEFAULT_BASE_URL),
  proxyURL: z.string().default(''),
  refreshMinutes: z.number().step(1).min(1).max(7 * 24 * 60).default(DEFAULT_REFRESH_MINUTES),
  streamIdleTimeoutMs: z.number().min(Number.MIN_VALUE).max(MAX_TIMER_DELAY_MS).default(DEFAULT_STREAM_IDLE_TIMEOUT_MS),
  requestPreparationTimeoutMs: z.number().step(1).min(1).max(MAX_TIMER_DELAY_MS).default(DEFAULT_REQUEST_PREPARATION_TIMEOUT_MS),
  requestTimeoutMs: z.number().step(1).min(1).max(MAX_TIMER_DELAY_MS).default(DEFAULT_REQUEST_TIMEOUT_MS),
  retryPolicy: RetryPolicySchema.default(defaultGoRetryPolicy()),
  maxImages: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER),
  maxRequestImageBytes: z.number().step(1).min(1).default(DEFAULT_MAX_REQUEST_IMAGE_BYTES),
  requestImagePixelBudget: z.number().step(1).min(1).default(DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET),
  requestImageMaxBytes: z.number().step(1).min(1).default(DEFAULT_REQUEST_IMAGE_MAX_BYTES),
  modelLimits: z.dict(z.union([z.const(null), z.object({
    contextWindow: z.union([z.const(null), z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER)]),
    maxTokens: z.union([z.const(null), z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER)]),
    thinkingBudgets: z.union([z.const(null), z.array(z.number().step(1).min(1).max(MAX_THINKING_BUDGET_TOKENS).required()).max(16)]),
  })])).default({}),
}

export const PlainConfig: z<OpencodeGoConfig> = z.object(fields)

export const DEFAULT_CONFIG: Readonly<OpencodeGoConfig> = PlainConfig()

function removeRetiredSettings<T extends Record<string, unknown>>(raw: T): T {
  let clean = raw
  for (const key of ['freeEnabled', 'freeBaseURL']) {
    if (!Object.hasOwn(raw, key)) continue
    if (clean === raw) clean = { ...raw }
    delete clean[key]
  }
  for (const field of ['modelVisibility', 'modelLimits']) {
    const map = raw[field]
    if (!map || typeof map !== 'object' || Array.isArray(map)) continue
    const keys = Object.keys(map).filter(id => id.startsWith('dsh-opencode-free/'))
    if (keys.length === 0) continue
    const filtered = { ...map } as Record<string, unknown>
    for (const key of keys) delete filtered[key]
    clean = { ...clean, [field]: filtered }
  }
  return clean
}

export function normalizeConfig(value: Partial<OpencodeGoConfig> = {}): OpencodeGoConfig {
  const config = PlainConfig(removeRetiredSettings({ ...DEFAULT_CONFIG, ...value }))
  const rawStyle = (value as { usagePillStyle?: unknown }).usagePillStyle
  const pill = rawStyle === LEGACY_USAGE_PILL_STYLE
    ? resolveUsagePillAppearance(rawStyle, value.usagePillBorder, Object.hasOwn(value, 'usagePillBorder'))
    : { style: config.usagePillStyle, border: config.usagePillBorder }
  return {
    ...config,
    baseURL: migrateGatewayBaseURL(config.baseURL),
    usagePillStyle: pill.style,
    usagePillBorder: pill.border,
  }
}

export type LiveConfig = { [K in keyof OpencodeGoConfig]-?: { get(): OpencodeGoConfig[K] } }

const DSH_GO_HIDDEN_FIELDS = new Set<keyof typeof fields>([
  'sidebarEntry', 'usageDisplay', 'showSidebarQuota', 'showComposerUsage', 'sidebarQuotaStyle', 'showModelMultiplier',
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
  const value = Object.fromEntries((Object.keys(fields) as Array<keyof OpencodeGoConfig>)
    .map(key => [key, config[key].get()])) as unknown as OpencodeGoConfig
  const pill = (value.usagePillStyle as string) === LEGACY_USAGE_PILL_STYLE
    ? resolveUsagePillAppearance(value.usagePillStyle, value.usagePillBorder, false)
    : { style: value.usagePillStyle, border: value.usagePillBorder }
  return {
    ...removeRetiredSettings({ ...value }),
    baseURL: migrateGatewayBaseURL(value.baseURL),
    usagePillStyle: pill.style,
    usagePillBorder: pill.border,
  }
}

function diagnosticBaseURL(raw: string): string {
  try {
    const url = new URL(raw)
    url.username = ''
    url.password = ''
    url.search = ''
    url.hash = ''
    return url.href
  } catch {
    return raw.includes('@') ? '[redacted URL]' : raw
  }
}

export function assertBaseURL(raw: string): string {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error(`llm-opencode-go: baseURL "${diagnosticBaseURL(raw)}" is not a valid URL`)
  }
  if (url.username || url.password) {
    throw new Error(`llm-opencode-go: baseURL must not embed credentials; remove the user:password@ part`)
  }
  const display = diagnosticBaseURL(raw)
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
  assertAccounts(value.accounts, value.apiKeyEnv)
  if (value.retryPolicy !== undefined) {
    resolveRetryPolicy(value.retryPolicy, 'llm-opencode-go.retryPolicy')
  }
}

export function installHostSettings(ctx: Context): void {
  ctx.inject(['settings'], settingsCtx => {
    settingsCtx.effect(() => settingsCtx.settings.configure({ auto: false }, ctx.fiber))
    let migrating = false
    const migrateSavedProfile = (cleanRetired = true): void => {
      if (migrating || !settingsCtx.settings.writable) return
      const row = settingsCtx.settings.describe().find(row => row.ns === PROFILE_ENTRY_ID)
      // The settings form omits fields absent from the schema. Read the raw
      // override and derive the edit from the live profile to preserve unrelated changes.
      const editor = settingsCtx.get('configEditor')
      const saved = editor?.configuration?.().find(({ entry }) => entry.options.id === PROFILE_ENTRY_ID)
      if (cleanRetired && saved && removeRetiredSettings(saved.override) !== saved.override) {
        migrating = true
        void editor!.edit(saved.entry, removeRetiredSettings)
          .then(() => { migrating = false; migrateSavedProfile(false) })
          .catch(() => { migrating = false; ctx.logger.warn('llm-opencode-go: could not remove retired provider settings') })
        return
      }
      const user = row?.user as { baseURL?: unknown; usagePillStyle?: unknown; usagePillBorder?: unknown } | undefined
      if (!user) return
      const ops: Array<{ op: 'set'; path: string[]; value: unknown } | { op: 'unset'; path: string[] }> = []
      if (typeof user.baseURL === 'string' && migrateGatewayBaseURL(user.baseURL) !== user.baseURL) {
        ops.push({ op: 'set', path: ['baseURL'], value: migrateGatewayBaseURL(user.baseURL) })
      }
      if (user.usagePillStyle === LEGACY_USAGE_PILL_STYLE) {
        const pill = resolveUsagePillAppearance(user.usagePillStyle, user.usagePillBorder, Object.hasOwn(user, 'usagePillBorder'))
        ops.push({ op: 'set', path: ['usagePillStyle'], value: pill.style })
        if (!Object.hasOwn(user, 'usagePillBorder')) {
          ops.push({ op: 'set', path: ['usagePillBorder'], value: pill.border })
        }
      }
      if (!ops.length) return
      migrating = true
      void settingsCtx.settings.mutate(PROFILE_ENTRY_ID, ops, row!.revision)
        .catch(() => { ctx.logger.warn('llm-opencode-go: could not save migrated profile settings') })
        .finally(() => { migrating = false })
    }
    settingsCtx.on('settings/document-updated', ns => { if (ns === PROFILE_ENTRY_ID) migrateSavedProfile() })
    migrateSavedProfile()
  })
  ctx.on('internal/config', function (_raw, next) {
    const value = next()
    if (this !== ctx.fiber) return value
    const raw = value as { apiKeyEnv?: unknown; baseURL?: unknown; usagePillStyle?: unknown; usagePillBorder?: unknown }
    if (typeof raw.apiKeyEnv === 'string') assertApiKeyEnv(raw.apiKeyEnv)
    validateGoConfig(PlainConfig(value))
    let migrated = removeRetiredSettings(value as Record<string, unknown>)
    if (typeof raw.baseURL === 'string') {
      const nextBase = migrateGatewayBaseURL(raw.baseURL)
      if (nextBase !== raw.baseURL) migrated = { ...migrated, baseURL: nextBase }
    }
    if (raw.usagePillStyle === LEGACY_USAGE_PILL_STYLE) {
      const pill = resolveUsagePillAppearance(raw.usagePillStyle, raw.usagePillBorder, Object.hasOwn(raw, 'usagePillBorder'))
      migrated = { ...migrated, usagePillStyle: pill.style, usagePillBorder: pill.border }
    }
    return migrated
  })
}
