import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { satisfies } from 'semver'
import {
  Config,
  DEFAULT_CONFIG,
  PlainConfig,
  validateGoConfig,
} from '../../src/host/config.ts'
import { installDshGoConsole } from '../../src/host/dsh-go/console.ts'
import { installDshGoUsage } from '../../src/host/dsh-go/usage.ts'
import { accountModeOf, accountsOf, enabledAccounts, previewRefOf, PROFILE_ENTRY_ID } from '../../src/shared/contracts.ts'
import { GoUsageService } from '../../src/host/usage.ts'
import { GoAnalyticsService } from '../../src/host/analytics.ts'
import { GoCatalogManager, GoModelsService } from '../../src/host/llm/catalog.ts'
import { ProxyTransport } from '../../src/host/transport.ts'
import { diagnosticURL } from '../../src/host/redaction.ts'

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)))

// Mirror dsh-Go 2.0.0 runtime/bridge/dsh-go-bridge/lib/native/limits.js
export const BRIDGE_LIMITS = {
  manifestBytes: 16384,
  perPlugin: {
    'composer.actions': 2,
    'message.actions': 2,
    'composer.strip': 1,
    panels: 4,
    'composer.tools': 2,
    'session.actions': 2,
    'turn.note': 1,
  },
  textChars: {
    composerTool: 8,
    sessionAction: 12,
    turnNote: 16,
    pluginTitle: 24,
    composerAction: 10,
    messageAction: 12,
    panelTitle: 16,
    stripText: 24,
    toast: 40,
  },
  viewBytes: 32768,
  viewNodes: 120,
  viewDepth: 8,
  dataBytes: 32768,
  patchBytes: 16384,
}

const KNOWN_V2_TYPES = new Set([
  'stack', 'row', 'grid', 'tabs', 'text', 'callout', 'steps', 'compare',
  'metric', 'chart', 'progress', 'list', 'keyValue', 'table', 'actions',
  'image', 'emptyState', 'gallery', 'select', 'segmented', 'toggle',
  'collapsible', 'accordion', 'form', 'textField', 'options', 'confirm',
  'chips', 'tag', 'divider',
])

const PLUMBING_KEY_RE = /(Ms|Millis|Seconds|Sec|Bytes|Tokens|Timeout|Interval|Threshold|Padding|Grace|Retries|Retry|Backoff|Concurrency|Pending|Probe|Buffer|Cache|Ttl|TTL|Debug|Verbose|Log|Logs|Path|Root|Dir|Directory|File|Origin|Origins|Endpoint|Endpoints)$/
const PLUMBING_PREFIX_RE = /^(max|min|debug|verbose|log)([A-Z_]|$)/

const REF_A = 'DSH_OPENCODE_GO_ACCOUNT_' + 'A'.repeat(32)
const REF_B = 'DSH_OPENCODE_GO_ACCOUNT_' + 'B'.repeat(32)
const REF_C = 'DSH_OPENCODE_GO_ACCOUNT_' + 'C'.repeat(32)
const REF_D = 'DSH_OPENCODE_GO_ACCOUNT_' + 'D'.repeat(32)

const BASE_MODELS = [
  {
    id: 'deepseek-v4.1-flash',
    name: 'DeepSeek V4.1 Flash',
    contextWindow: 131072,
    maxTokens: 32768,
    price: { input: 0.14, output: 0.28, cacheRead: 0.014, cacheWrite: 0.175 },
  },
  {
    id: 'claude-sonnet-4-5',
    name: 'Claude Sonnet 4.5',
    contextWindow: 200000,
    maxTokens: 64000,
    price: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  },
  {
    id: 'gpt-5-codex',
    name: 'GPT-5 Codex',
    contextWindow: 272000,
    maxTokens: 32768,
    price: { input: 1.5, output: 6, cacheRead: 0.15, cacheWrite: 1.875 },
  },
  {
    id: 'glm-5',
    name: 'GLM-5',
    contextWindow: 128000,
    maxTokens: 16384,
    price: { input: 0.5, output: 2, cacheRead: 0.05, cacheWrite: 0.6 },
  },
  {
    id: 'kimi-k2.5',
    name: 'Kimi K2.5',
    contextWindow: 262144,
    maxTokens: 32768,
    price: { input: 0.6, output: 2.5, cacheRead: 0.06, cacheWrite: 0.75 },
  },
  {
    id: 'qwen4-max',
    name: 'Qwen4 Max',
    contextWindow: 131072,
    maxTokens: 32768,
    price: { input: 1.2, output: 4.8, cacheRead: 0.12, cacheWrite: 1.5 },
  },
  {
    id: 'mimo-v2.6-flash',
    name: 'MiMo V2.6 Flash',
    contextWindow: 131072,
    maxTokens: 16384,
    price: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  },
  {
    id: 'minimax-m2.5',
    name: 'MiniMax M2.5',
    contextWindow: 196608,
    maxTokens: 32768,
    price: { input: 0.3, output: 1.2, cacheRead: 0.03, cacheWrite: 0.375 },
  },
  {
    id: 'legacy-coder-v1',
    name: 'Legacy Coder v1',
    deprecated: true,
    contextWindow: 65536,
    maxTokens: 8192,
    price: { input: 0.4, output: 1.6, cacheRead: 0.04, cacheWrite: 0.5 },
  },
  {
    id: 'claude-opus-4-6',
    name: 'Claude Opus 4.6',
    contextWindow: 200000,
    maxTokens: 64000,
    price: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  },
]

function futureIso(offsetMinutes) {
  return new Date(Date.now() + offsetMinutes * 60_000).toISOString()
}

function makeReport(accountRef, range, factor = 1, includeDays = true) {
  const days = range === 'today' ? 1 : range === '7d' ? 7 : range === '30d' ? 30 : 90
  const scale = BigInt(Math.max(1, Math.round(days * factor)))
  const makeRow = (model, provider, reqBase, inBase, outBase, crBase, cwBase, costBase) => {
    const req = BigInt(reqBase) * scale
    const input = BigInt(inBase) * scale
    const output = BigInt(outBase) * scale
    const cr = BigInt(crBase) * scale
    const cw = BigInt(cwBase) * scale
    return {
      provider,
      model,
      requests: String(req),
      inputTokens: String(input),
      outputTokens: String(output),
      cacheReadTokens: String(cr),
      cacheWrite5mTokens: String(cw / 2n),
      cacheWrite1hTokens: String(cw - cw / 2n),
      cacheWriteTokens: String(cw),
      tokens: String(input + output + cr + cw),
      costMicroCents: String(BigInt(costBase) * scale),
    }
  }
  const byModel = [
    makeRow('claude-sonnet-4-5', 'opencode-go', 18, 42000, 18500, 380000, 24000, 9600000),
    makeRow('deepseek-v4.1-flash', 'opencode-go', 26, 65000, 29000, 510000, 32000, 4200000),
    makeRow('gpt-5-codex', 'opencode-go', 9, 28000, 12000, 190000, 14000, 5800000),
    makeRow('kimi-k2.5', 'opencode-go', 6, 19000, 8200, 110000, 9000, 1900000),
  ]
  const sum = field => String(byModel.reduce((acc, row) => acc + BigInt(row[field]), 0n))
  const now = Date.now()
  const byDay = includeDays
    ? Array.from({ length: days }, (_, idx) => {
      const date = new Date(now - (days - 1 - idx) * 86_400_000)
      const day = date.toISOString().slice(0, 10)
      const wave = 0.55 + 0.65 * Math.abs(Math.sin((idx + 1) * 0.85 + factor))
      const mult = Math.max(1, Math.round(factor * wave * 100))
      const req = BigInt(Math.max(1, Math.round(59 * mult / 100)))
      const input = BigInt(154000) * BigInt(mult) / 100n
      const output = BigInt(67700) * BigInt(mult) / 100n
      const cr = BigInt(1190000) * BigInt(mult) / 100n
      const cw = BigInt(79000) * BigInt(mult) / 100n
      const cost = BigInt(21500000) * BigInt(mult) / 100n
      return {
        day,
        requests: String(req),
        inputTokens: String(input),
        outputTokens: String(output),
        cacheReadTokens: String(cr),
        cacheWrite5mTokens: String(cw / 2n),
        cacheWrite1hTokens: String(cw - cw / 2n),
        cacheWriteTokens: String(cw),
        tokens: String(input + output + cr + cw),
        costMicroCents: String(cost),
      }
    })
    : undefined
  return {
    accountRef,
    source: `mock:${accountRef}`,
    generatedAt: now,
    period: range,
    range: { from: now - days * 86_400_000, to: now },
    timeZone: 'UTC',
    totals: {
      requests: sum('requests'),
      inputTokens: sum('inputTokens'),
      outputTokens: sum('outputTokens'),
      cacheReadTokens: sum('cacheReadTokens'),
      cacheWrite5mTokens: sum('cacheWrite5mTokens'),
      cacheWrite1hTokens: sum('cacheWrite1hTokens'),
      cacheWriteTokens: sum('cacheWriteTokens'),
      tokens: sum('tokens'),
      costMicroCents: sum('costMicroCents'),
    },
    byModel,
    ...(byDay ? { byDay } : {}),
  }
}

export const SCENARIOS = {
  'multi-healthy': {
    label: { zh: '多账号常规（主力 + 备用 + 停用）', en: 'Multi-account healthy' },
    description: { zh: '3 个账号含 1 个已停用，正常额度、完整模型与 7/30 天用量', en: '3 accounts (1 disabled), normal quotas & usage' },
    build() {
      return {
        config: {
          ...DEFAULT_CONFIG,
          apiKeyEnv: REF_A,
          accounts: [
            { id: 'acc-work', name: '主力账号', apiKeyEnv: REF_A, enabled: true },
            { id: 'acc-backup', name: '备用研究', apiKeyEnv: REF_B, enabled: true },
            { id: 'acc-old', name: '旧测试号', apiKeyEnv: REF_C, enabled: false },
          ],
          modelVisibility: { 'legacy-coder-v1': false },
        },
        sessionRef: REF_A,
        usages: {
          [REF_A]: {
            rolling: { percent: 24, status: 'ok', resetsAt: futureIso(185) },
            weekly: { percent: 48, status: 'ok', resetsAt: futureIso(4200) },
            monthly: { percent: 62, status: 'ok', resetsAt: futureIso(19200) },
            source: 'mock:A',
          },
          [REF_B]: {
            rolling: { percent: 8, status: 'ok', resetsAt: futureIso(240) },
            weekly: { percent: 15, status: 'ok', resetsAt: futureIso(5100) },
            monthly: { percent: 31, status: 'ok', resetsAt: futureIso(21000) },
            source: 'mock:B',
          },
          [REF_C]: {
            rolling: { percent: 0, status: 'ok', resetsAt: futureIso(300) },
            weekly: { percent: 0, status: 'ok', resetsAt: futureIso(6000) },
            monthly: { percent: 12, status: 'ok', resetsAt: futureIso(22000) },
            source: 'mock:C',
          },
        },
        poolHealth: {
          [REF_A]: { state: 'configured', inFlight: 1, sessions: 3 },
          [REF_B]: { state: 'configured', inFlight: 0, sessions: 1 },
          [REF_C]: { state: 'configured', inFlight: 0, sessions: 0 },
        },
        catalog: { stale: false, models: BASE_MODELS },
        analyticsFactor: { [REF_A]: 1.4, [REF_B]: 0.7, [REF_C]: 0.2 },
      }
    },
  },
  'multi-stress': {
    label: { zh: '极限边界（100% 满额 / 超长名 / 冷却 / 重复 Key）', en: 'Stress (100% cap / long names / cooldown)' },
    description: { zh: '测试 24 字 strip 截断、限流回退提示、重复 Key 与凭据异常标签', en: 'Tests 24-char strip truncation, fallback notices, duplicates & errors' },
    build() {
      return {
        config: {
          ...DEFAULT_CONFIG,
          apiKeyEnv: REF_A,
          accounts: [
            { id: 'acc-long', name: '生产集群超长名称主力账号Alpha', apiKeyEnv: REF_A, enabled: true },
            { id: 'acc-dup', name: '共享Key镜像号', apiKeyEnv: REF_B, enabled: true },
            { id: 'acc-quota', name: '额度已满账号', apiKeyEnv: REF_C, enabled: true },
            { id: 'acc-bad', name: '失效凭据号', apiKeyEnv: REF_D, enabled: true },
          ],
          modelVisibility: {},
        },
        sessionRef: REF_A,
        sessionNotice: { fromRef: REF_C, toRef: REF_A },
        usages: {
          [REF_A]: {
            rolling: { percent: 100, status: 'rate-limited', resetsAt: futureIso(42) },
            weekly: { percent: 88, status: 'ok', resetsAt: futureIso(1800) },
            monthly: { percent: 100, status: 'ok', resetsAt: futureIso(9600) },
            source: 'mock:A',
          },
          [REF_B]: {
            rolling: { percent: 82, status: 'ok', resetsAt: futureIso(90) },
            weekly: { percent: 65, status: 'ok', resetsAt: futureIso(3000) },
            monthly: { percent: 79, status: 'ok', resetsAt: futureIso(12000) },
            source: 'mock:B',
          },
          [REF_C]: {
            rolling: { percent: 100, status: 'ok', resetsAt: futureIso(15) },
            weekly: { percent: 100, status: 'ok', resetsAt: futureIso(2400) },
            monthly: { percent: 100, status: 'ok', resetsAt: futureIso(10000) },
            source: 'mock:C',
          },
        },
        usageErrors: {
          [REF_D]: new RemoteError('opencode-go/usage-unavailable', 'Missing key', { missingCredential: true }),
        },
        poolHealth: {
          [REF_A]: { state: 'configured', inFlight: 3, sessions: 5, cooldown: { reason: 'rate-limit', until: Date.now() + 45_000 } },
          [REF_B]: { state: 'configured', inFlight: 1, sessions: 2, duplicateOf: REF_A },
          [REF_C]: { state: 'configured', inFlight: 0, sessions: 0, cooldown: { reason: 'quota', until: Date.now() + 120_000 } },
          [REF_D]: { state: 'unavailable', inFlight: 0, sessions: 0, cooldown: { reason: 'credential', until: Date.now() + 60_000 } },
        },
        catalog: { stale: false, models: BASE_MODELS },
        analyticsFactor: { [REF_A]: 2.8, [REF_B]: 1.1, [REF_C]: 3.5 },
      }
    },
  },
  'single-account': {
    label: { zh: '单账号常规态', en: 'Single account' },
    description: { zh: '仅配置 1 个账号，检验单账号界面简化（隐藏切换下拉等）', en: 'Single account layout simplification' },
    build() {
      return {
        config: {
          ...DEFAULT_CONFIG,
          apiKeyEnv: REF_A,
          accountMode: 'single',
          singleAccountId: 'acc-solo',
          accounts: [{ id: 'acc-solo', name: '个人主号', apiKeyEnv: REF_A, enabled: true }],
          modelVisibility: {},
        },
        sessionRef: REF_A,
        usages: {
          [REF_A]: {
            rolling: { percent: 12, status: 'ok', resetsAt: futureIso(220) },
            weekly: { percent: 33, status: 'ok', resetsAt: futureIso(4800) },
            monthly: { percent: 41, status: 'ok', resetsAt: futureIso(16000) },
            source: 'mock:A',
          },
        },
        poolHealth: { [REF_A]: { state: 'configured', inFlight: 0, sessions: 1 } },
        catalog: { stale: false, models: BASE_MODELS },
        analyticsFactor: { [REF_A]: 1 },
      }
    },
  },
  'empty-zero': {
    label: { zh: '0 账号冷启动空态', en: 'Empty (0 accounts)' },
    description: { zh: '测试未添加任何账号时的空状态引导与添加表单自动展开', en: 'First-run empty state & expanded add-account form' },
    build() {
      return {
        config: { ...DEFAULT_CONFIG, accounts: [], modelVisibility: {} },
        sessionRef: undefined,
        usages: {},
        poolHealth: {},
        catalog: { stale: false, models: BASE_MODELS },
        analyticsFactor: {},
      }
    },
  },
  errors: {
    label: { zh: '接口报错 / 权限拒绝态', en: 'Error & permission-denied' },
    description: { zh: '模拟额度读取失败、模型目录失败、用量 Key 缺少 Usage 权限', en: 'Simulates quota failure, catalog failure & analytics permission-denied' },
    build() {
      return {
        config: {
          ...DEFAULT_CONFIG,
          apiKeyEnv: REF_A,
          accounts: [{ id: 'acc-err', name: '受限账号', apiKeyEnv: REF_A, enabled: true }],
          modelVisibility: {},
        },
        sessionRef: REF_A,
        usages: {},
        usageErrors: {
          [REF_A]: new RemoteError('opencode-go/usage-unavailable', 'Upstream 502', { retryable: true }),
        },
        analyticsError: new RemoteError('opencode-go/analytics-unavailable', 'Forbidden', { reason: 'permission-denied', retryable: false }),
        catalogError: new Error('Catalog network timeout'),
        poolHealth: { [REF_A]: { state: 'configured', inFlight: 0, sessions: 1 } },
      }
    },
  },
  live: {
    label: { zh: '直连真实网关（环境变量 OPENCODE_API_KEY）', en: 'Live gateway (OPENCODE_API_KEY)' },
    description: { zh: '使用本机环境变量 OPENCODE_API_KEY 直连官方网关拉取真实额度与用量', en: 'Reads live quota, catalog & analytics using local OPENCODE_API_KEY' },
    build() {
      const hasKey = Boolean(process.env.OPENCODE_API_KEY?.trim())
      return {
        live: true,
        config: {
          ...DEFAULT_CONFIG,
          apiKeyEnv: 'OPENCODE_API_KEY',
          accounts: hasKey
            ? [{ id: 'acc-live', name: '本机环境变量 Key', apiKeyEnv: 'OPENCODE_API_KEY', enabled: true }]
            : [],
          modelVisibility: {},
        },
        sessionRef: hasKey ? 'OPENCODE_API_KEY' : undefined,
        poolHealth: hasKey ? { OPENCODE_API_KEY: { state: 'configured', inFlight: 0, sessions: 1 } } : {},
      }
    },
  },
}

function humanizeKey(key) {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, c => c.toUpperCase())
}

function unitFor(key) {
  if (/Ms$|Millis$/.test(key)) return 'ms'
  if (/Minutes$/.test(key)) return 'min'
  if (/Seconds$|Sec$/.test(key)) return 's'
  if (/Bytes$/.test(key)) return 'B'
  return ''
}

const COMMON_KEY_LABELS = {
  enabled: { zh: '启用', en: 'Enabled' },
  baseURL: { zh: '接口地址', en: 'Base URL' },
  proxyURL: { zh: '代理地址', en: 'Proxy URL' },
  transport: { zh: '传输方式', en: 'Transport' },
  refreshMinutes: { zh: '刷新间隔', en: 'Refresh interval' },
}

// Mirror dsh-Go app/lib/ui/plugins/config/plugin_config_entries.dart:leadingPhrase
function splitLeadingPhrase(text, isZh) {
  if (!text || typeof text !== 'string') return { title: null, hint: null }
  const trimmed = text.trim()
  if (isZh) {
    const idx = trimmed.indexOf('（')
    if (idx >= 2 && idx <= 18) {
      const head = trimmed.slice(0, idx).trim()
      const tail = trimmed.slice(idx + 1).replace(/）$/, '').trim()
      return { title: head, hint: tail || null }
    }
    const colon = trimmed.search(/[：:]/)
    if (colon >= 2 && colon <= 18) {
      return { title: trimmed.slice(0, colon).trim(), hint: trimmed.slice(colon + 1).trim() || null }
    }
    if (trimmed.length <= 18) return { title: trimmed, hint: null }
    return { title: null, hint: trimmed }
  }
  const paren = trimmed.indexOf(' (')
  if (paren >= 2 && paren <= 32) {
    return {
      title: trimmed.slice(0, paren).trim(),
      hint: trimmed.slice(paren + 2).replace(/\)$/, '').trim() || null,
    }
  }
  const dash = trimmed.indexOf(' — ')
  if (dash >= 2 && dash <= 32) {
    return { title: trimmed.slice(0, dash).trim(), hint: trimmed.slice(dash + 3).trim() || null }
  }
  if (trimmed.length <= 32) return { title: trimmed, hint: null }
  return { title: null, hint: trimmed }
}

function serializeSchemaField(key, rawNode, value, baseValue) {
  const meta = rawNode.meta ?? {}
  const inner = rawNode.inner
  const innerMeta = inner?.meta ?? {}
  const type = rawNode.type
  const role = meta.role ?? innerMeta.role ?? null
  // Mirror dsh-Go schema_fields.dart: effective.isCredentialRef -> FieldKind.hidden
  const isCredentialRef = role === 'credential-ref'
  const hidden = Boolean(meta.hidden || innerMeta.hidden || isCredentialRef)
  const volatile = Boolean(meta.volatile || innerMeta.volatile)
  const desc = meta.description ?? innerMeta.description ?? null
  const required = Boolean(meta.required || innerMeta.required)
  const defaultValue = meta.default !== undefined ? meta.default : innerMeta.default

  let kind = 'text'
  let choices = null
  let choiceDescriptions = null
  if (role === 'secret') kind = 'credential'
  else if (type === 'boolean') kind = 'toggle'
  else if (type === 'number') kind = 'number'
  else if (type === 'union' && Array.isArray(rawNode.list)) {
    const constItems = rawNode.list.filter(item => item.type === 'const')
    if (constItems.length > 0 && constItems.length === rawNode.list.length) {
      kind = 'choice'
      choices = constItems.map(item => item.value)
      choiceDescriptions = Object.fromEntries(
        constItems.map(item => [String(item.value), item.meta?.description ?? null]),
      )
    } else {
      kind = 'complex'
    }
  } else if (type === 'array' || type === 'dict' || type === 'object') {
    kind = 'complex'
  }

  const hasWorkingDefault = defaultValue !== undefined && defaultValue !== null
  const isPlumbing = PLUMBING_KEY_RE.test(key) || PLUMBING_PREFIX_RE.test(key)
  const unit = kind === 'number' ? unitFor(key) : ''

  const zhDesc = typeof desc === 'string' ? desc : desc?.zh ?? null
  const enDesc = typeof desc === 'string' ? desc : desc?.en ?? null
  const zhPhrase = splitLeadingPhrase(zhDesc, true)
  const enPhrase = splitLeadingPhrase(enDesc, false)
  const fallback = COMMON_KEY_LABELS[key]

  return {
    key,
    labelFallback: humanizeKey(key),
    displayTitle: {
      zh: zhPhrase.title ?? fallback?.zh ?? humanizeKey(key),
      en: enPhrase.title ?? fallback?.en ?? humanizeKey(key),
    },
    displayHint: {
      zh: zhPhrase.hint ?? (zhPhrase.title ? null : zhDesc),
      en: enPhrase.hint ?? (enPhrase.title ? null : enDesc),
    },
    type,
    kind,
    role,
    hidden,
    volatile,
    required,
    description: desc,
    defaultValue,
    min: meta.min ?? null,
    max: meta.max ?? null,
    step: meta.step ?? null,
    unit,
    choices,
    choiceDescriptions,
    isPlumbing,
    hasWorkingDefault,
    tier: 'regular',
    value: value ?? defaultValue ?? null,
    baseValue: baseValue ?? defaultValue ?? null,
  }
}

// Mirror dsh-Go app/lib/ui/plugins/config/plugin_config_layout.dart:configTierOf
function assignConfigTiers(visibleFields) {
  const allLive = visibleFields.length > 0 && visibleFields.every(f => f.volatile)
  for (const field of visibleFields) {
    const live = !allLive && field.volatile
    if (field.kind === 'credential' || (field.required && !field.hasWorkingDefault)) {
      field.tier = 'primary'
    } else if (field.isPlumbing && !live) {
      field.tier = 'advanced'
    } else if (field.unit && !live) {
      field.tier = 'advanced'
    } else if (live || field.kind === 'toggle' || field.kind === 'choice') {
      field.tier = 'primary'
    } else {
      field.tier = 'regular'
    }
  }
  return allLive
}

function resolvePath(root, dotted) {
  const parts = dotted.split('.')
  let cur = root
  for (const part of parts) {
    if (cur == null || typeof cur !== 'object') return { ok: false, value: undefined }
    if (Array.isArray(cur)) {
      const idx = Number(part)
      if (!Number.isInteger(idx) || idx < 0 || idx >= cur.length) return { ok: false, value: undefined }
      cur = cur[idx]
    } else {
      if (!Object.hasOwn(cur, part)) return { ok: false, value: undefined }
      cur = cur[part]
    }
  }
  return { ok: true, value: cur }
}

function measureAndAuditView(panelId, view, data) {
  let nodes = 0
  let maxDepth = 0
  const unknownTypes = []
  const brokenBindings = []
  const limitViolations = []
  const seenBindings = new Set()

  const resolveBinding = val => {
    if (val && typeof val === 'object' && typeof val.$ === 'string' && Object.keys(val).length === 1) {
      const target = val.$.startsWith('data.') ? val.$.slice(5) : val.$
      const res = resolvePath(data, target)
      return res.ok ? res.value : undefined
    }
    return val
  }

  function walk(val, depth, path) {
    if (!val || typeof val !== 'object') return
    if (Array.isArray(val)) {
      val.forEach((item, index) => walk(item, depth, `${path}[${index}]`))
      return
    }
    if (typeof val.$ === 'string' && Object.keys(val).length === 1) {
      const expr = val.$
      if (!seenBindings.has(expr)) {
        seenBindings.add(expr)
        const target = expr.startsWith('data.') ? expr.slice(5) : expr
        const res = resolvePath(data, target)
        // Optional leaf style/tone attributes (e.g. data.quota.0.tone) are omitted when default.
        const optionalLeaf = path.endsWith('.tone')
        if (!res.ok) {
          const parentPath = target.includes('.') ? target.slice(0, target.lastIndexOf('.')) : ''
          const parentOk = optionalLeaf && parentPath ? resolvePath(data, parentPath).ok : false
          if (!parentOk) brokenBindings.push({ path, expr })
        }
      }
      return
    }
    let nextDepth = depth
    if (typeof val.type === 'string') {
      nodes += 1
      nextDepth = depth + 1
      if (nextDepth > maxDepth) maxDepth = nextDepth
      if (!KNOWN_V2_TYPES.has(val.type)) unknownTypes.push({ path, type: val.type })
      if (val.type === 'chart') {
        const cats = resolveBinding(val.categories)
        if (Array.isArray(cats) && cats.length > 60) {
          limitViolations.push(`${path}: chart categories ${cats.length} > 60`)
        }
      }
      if (val.type === 'list') {
        const items = resolveBinding(val.items)
        if (Array.isArray(items) && items.length > 50) {
          limitViolations.push(`${path}: list items ${items.length} > 50`)
        }
      }
      if (val.type === 'keyValue') {
        const items = resolveBinding(val.items)
        if (Array.isArray(items) && items.length > 24) {
          limitViolations.push(`${path}: keyValue items ${items.length} > 24`)
        }
      }
    }
    for (const [k, v] of Object.entries(val)) {
      walk(v, nextDepth, path ? `${path}.${k}` : k)
    }
  }

  walk(view, 0, '')
  const viewBytes = Buffer.byteLength(JSON.stringify(view), 'utf8')
  const dataBytes = Buffer.byteLength(JSON.stringify(data ?? {}), 'utf8')
  return {
    panelId,
    nodes,
    maxNodes: BRIDGE_LIMITS.viewNodes,
    depth: maxDepth,
    maxDepth: BRIDGE_LIMITS.viewDepth,
    viewBytes,
    maxViewBytes: BRIDGE_LIMITS.viewBytes,
    dataBytes,
    maxDataBytes: BRIDGE_LIMITS.dataBytes,
    unknownTypes,
    brokenBindings,
    limitViolations,
  }
}

export async function createDshGoSimulator(initialScenario = 'multi-healthy') {
  const manifest = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8'))
  const cordisPatch = readFileSync(resolve(ROOT, 'cordis.patch.yml'), 'utf8')

  let ctx = null
  let transport = null
  let scenarioId = SCENARIOS[initialScenario] ? initialScenario : 'multi-healthy'
  let locale = 'zh-CN'
  let useSession = true
  let bridgeConfigMode = 'bridge' // 'bridge' | 'volatile-fallback'
  let revision = 1
  let state = null
  let panels = new Map()
  let strips = new Map()
  let activeUnsubscribes = []
  let panelSnapshots = {}
  let stripSnapshots = {}
  let eventLog = []
  let changeListeners = new Set()

  const emitChange = (payload = { type: 'state' }) => {
    for (const fn of changeListeners) {
      try { fn(payload) } catch {}
    }
  }

  const SENSITIVE_KEY_RE = /(^|[._-])(key|apiKey|secret|password|token|authorization)$/i

  function sanitizeLogValue(value, keyName = '') {
    if (SENSITIVE_KEY_RE.test(keyName)) {
      return typeof value === 'string' && value.length === 0 ? '' : '[REDACTED]'
    }
    if (typeof value === 'string') {
      if (/^(?:https?|socks5):\/\/[^/\s@]+@/.test(value)) return diagnosticURL(value)
      return value
    }
    if (Array.isArray(value)) return value.map(item => sanitizeLogValue(item))
    if (value && typeof value === 'object') {
      const out = {}
      for (const [k, v] of Object.entries(value)) {
        out[k] = sanitizeLogValue(v, k)
      }
      return out
    }
    return value
  }

  const pushLog = entry => {
    const safe = sanitizeLogValue(entry)
    eventLog.unshift({ id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, at: Date.now(), ...safe })
    if (eventLog.length > 60) eventLog.length = 60
  }

  function currentScope() {
    return useSession ? { sessionId: 'sim-session-1' } : {}
  }

  function currentCaps() {
    return {
      locale,
      components: [...KNOWN_V2_TYPES],
    }
  }

  function clearSubscriptions() {
    for (const fn of activeUnsubscribes) {
      try { fn() } catch {}
    }
    activeUnsubscribes = []
  }

  function subscribeAll() {
    clearSubscriptions()
    panelSnapshots = {}
    stripSnapshots = {}
    const scope = currentScope()
    const caps = currentCaps()
    for (const [id, def] of panels) {
      const view = def.view(scope, caps)
      panelSnapshots[id] = { view, data: null }
      const unsub = def.data(scope, data => {
        panelSnapshots[id] = { view: def.view(scope, caps), data }
        emitChange({ type: 'panel-data', panelId: id })
      }, caps)
      activeUnsubscribes.push(unsub)
    }
    for (const [id, feed] of strips) {
      const unsub = feed(scope, data => {
        stripSnapshots[id] = data
        emitChange({ type: 'strip-data', stripId: id })
      }, caps)
      activeUnsubscribes.push(unsub)
    }
  }

  async function bootScenario(nextScenario) {
    if (!SCENARIOS[nextScenario]) throw new Error(`Unknown scenario: ${nextScenario}`)
    clearSubscriptions()
    if (ctx) {
      try { await ctx.fiber.dispose() } catch {}
      ctx = null
    }
    if (transport) {
      try { transport.dispose() } catch {}
      transport = null
    }

    scenarioId = nextScenario
    revision = 1
    state = SCENARIOS[scenarioId].build()
    panels = new Map()
    strips = new Map()
    eventLog = []

    ctx = new Context()
    const sessionWatchers = new Map()
    const notifySession = sessionId => {
      const set = sessionWatchers.get(sessionId)
      if (!set) return
      for (const fn of set) {
        try { fn() } catch {}
      }
    }

    const accountManager = {
      sessionAccount(sessionId) {
        if (accountModeOf(state.config) === 'single') return { ref: previewRefOf(state.config) }
        if (!state.sessionRef) return undefined
        return {
          ref: state.sessionRef,
          ...(state.sessionNotice ? { notice: state.sessionNotice } : {}),
        }
      },
      watchSession(sessionId, fn) {
        let set = sessionWatchers.get(sessionId)
        if (!set) {
          set = new Set()
          sessionWatchers.set(sessionId, set)
        }
        set.add(fn)
        return () => { set.delete(fn) }
      },
      selectSession(sessionId, ref) {
        state.sessionRef = ref
        state.sessionNotice = undefined
        notifySession(sessionId)
        return { ref }
      },
      readPool() {
        const accounts = accountsOf(state.config)
        const healthRows = accounts.map(acc => {
          const info = state.poolHealth?.[acc.apiKeyEnv]
          return {
            ref: acc.apiKeyEnv,
            state: info?.state ?? 'configured',
            ...(info?.duplicateOf ? { duplicateOf: info.duplicateOf } : {}),
          }
        })
        const eligibleRefs = enabledAccounts(state.config)
          .filter(acc => (state.poolHealth?.[acc.apiKeyEnv]?.state ?? 'configured') === 'configured')
          .map(acc => acc.apiKeyEnv)
        const coolingRefs = accounts
          .filter(acc => Boolean(state.poolHealth?.[acc.apiKeyEnv]?.cooldown))
          .map(acc => acc.apiKeyEnv)
        const loads = accounts.map(acc => {
          const info = state.poolHealth?.[acc.apiKeyEnv]
          return {
            ref: acc.apiKeyEnv,
            inFlight: info?.inFlight ?? 0,
            sessions: info?.sessions ?? 0,
            ...(info?.cooldown ? { cooldown: info.cooldown } : {}),
          }
        })
        return {
          accounts: healthRows,
          eligibleRefs,
          configuredCount: healthRows.filter(r => r.state === 'configured').length,
          ready: eligibleRefs.length > coolingRefs.length,
          coolingRefs,
          loads,
        }
      },
      async execute(command) {
        pushLog({ kind: 'account-cmd', command })
        const list = [...accountsOf(state.config)]
        const mode = accountModeOf(state.config)
        if (command.kind === 'set-account-mode' || command.kind === 'select-single-account') {
          const selected = list.find(row => row.apiKeyEnv === command.ref)
          if (command.kind === 'select-single-account' && (!selected || mode !== 'single')) return 'rejected'
          state.config = command.kind === 'set-account-mode'
            ? { ...state.config, accountMode: command.mode }
            : { ...state.config, singleAccountId: selected.id }
          revision += 1
          ctx.emit('settings/document-updated', PROFILE_ENTRY_ID)
          return 'applied'
        }
        if (command.kind === 'add') {
          const ref = `DSH_OPENCODE_GO_ACCOUNT_${command.id.toUpperCase().slice(0, 32).padEnd(32, '0')}`
          list.push({ id: command.id, name: command.name, apiKeyEnv: ref, enabled: true })
          state.config = {
            ...state.config, accounts: list, accountMode: mode, apiKeyEnv: state.config.apiKeyEnv || ref,
            ...(list.length === 1 && mode === 'single' ? { singleAccountId: command.id } : {}),
          }
          state.poolHealth = { ...(state.poolHealth ?? {}), [ref]: { state: 'configured', inFlight: 0, sessions: 0 } }
          state.usages = {
            ...(state.usages ?? {}),
            [ref]: {
              rolling: { percent: 0, status: 'ok', resetsAt: futureIso(300) },
              weekly: { percent: 0, status: 'ok', resetsAt: futureIso(6000) },
              monthly: { percent: 0, status: 'ok', resetsAt: futureIso(25000) },
              source: `mock:${ref}`,
            },
          }
          if (!state.sessionRef) state.sessionRef = ref
          revision += 1
          ctx.emit('settings/document-updated', PROFILE_ENTRY_ID)
          return 'applied'
        }
        if (command.kind === 'rename') {
          state.config = {
            ...state.config,
            accounts: list.map(a => (a.apiKeyEnv === command.ref ? { ...a, name: command.name } : a)),
          }
          revision += 1
          ctx.emit('settings/document-updated', PROFILE_ENTRY_ID)
          return 'applied'
        }
        if (command.kind === 'replace-key') {
          state.poolHealth = {
            ...(state.poolHealth ?? {}),
            [command.ref]: { ...(state.poolHealth?.[command.ref] ?? {}), state: 'configured', cooldown: undefined },
          }
          if (state.usageErrors) delete state.usageErrors[command.ref]
          ctx.emit('credentials/reference-updated', command.ref)
          return 'applied'
        }
        if (command.kind === 'set-account-enabled') {
          state.config = {
            ...state.config,
            accounts: list.map(a => (a.apiKeyEnv === command.ref ? { ...a, enabled: command.value } : a)),
          }
          revision += 1
          ctx.emit('settings/document-updated', PROFILE_ENTRY_ID)
          return 'applied'
        }
        if (command.kind === 'remove') {
          const next = list.filter(a => a.apiKeyEnv !== command.ref)
          state.config = {
            ...state.config, accounts: next, accountMode: mode,
            ...(!next.some(row => row.id === state.config.singleAccountId) ? { singleAccountId: '' } : {}),
          }
          if (state.sessionRef === command.ref) state.sessionRef = next.find(a => a.enabled !== false)?.apiKeyEnv ?? next[0]?.apiKeyEnv
          revision += 1
          ctx.emit('settings/document-updated', PROFILE_ENTRY_ID)
          return 'applied'
        }
        return 'rejected'
      },
    }

    const settingsService = {
      writable: true,
      describe: () => [{ ns: PROFILE_ENTRY_ID, revision, value: state.config }],
      async mutate(ns, ops) {
        if (ns !== PROFILE_ENTRY_ID) return
        const next = structuredClone(state.config)
        for (const op of ops) {
          if (op.op === 'set' && Array.isArray(op.path) && op.path.length > 0) {
            let cursor = next
            for (let i = 0; i < op.path.length - 1; i += 1) {
              const seg = op.path[i]
              if (cursor[seg] == null || typeof cursor[seg] !== 'object') cursor[seg] = {}
              cursor = cursor[seg]
            }
            cursor[op.path.at(-1)] = op.value
          }
        }
        state.config = next
        revision += 1
        ctx.emit('settings/document-updated', PROFILE_ENTRY_ID)
      },
    }

    ctx.provide('settings', settingsService)
    ctx.provide('dshGo', {
      panel(id, def) { panels.set(id, def) },
      strip(id, feed) { strips.set(id, feed) },
    })

    if (state.live) {
      transport = new ProxyTransport()
      const resolveApiKey = async ref => {
        const key = process.env[ref ?? 'OPENCODE_API_KEY']?.trim()
        return key || undefined
      }
      const sharedOpts = {
        baseURL: () => state.config.baseURL,
        proxyURL: () => state.config.proxyURL,
        transport,
        resolveApiKey,
        accountRefs: () => accountsOf(state.config).map(a => a.apiKeyEnv),
      }
      ctx.plugin(GoUsageService, {
        ...sharedOpts,
        activeRef: () => state.config.apiKeyEnv,
        onUsage: () => {},
        lastSwitch: () => undefined,
      })
      const catalogs = new GoCatalogManager({
        transport,
        onFallback: () => {},
        onOmitted: () => {},
        onWarning: () => {},
        onRefresh: () => {},
      })
      ctx.plugin(GoModelsService, {
        catalog: () => catalogs.forConfig(state.config),
        config: () => state.config,
        transport,
        onRefresh: () => {},
      })
      ctx.plugin(GoAnalyticsService, sharedOpts)
    } else {
      ctx.provide('opencodeGoUsage', {
        async readAccount(ref) {
          await new Promise(r => setTimeout(r, 40))
          if (state.usageErrors?.[ref]) throw state.usageErrors[ref]
          const reading = state.usages?.[ref]
          if (!reading) throw new RemoteError('opencode-go/usage-unavailable', 'No reading', { missingCredential: true })
          return reading
        },
      })
      ctx.provide('opencodeGoModels', {
        async read() {
          await new Promise(r => setTimeout(r, 40))
          if (state.catalogError) throw state.catalogError
          return state.catalog ?? { stale: false, models: BASE_MODELS }
        },
      })
      ctx.provide('opencodeGoAnalytics', {
        async read(query) {
          await new Promise(r => setTimeout(r, 60))
          if (state.analyticsError) throw state.analyticsError
          const factor = state.analyticsFactor?.[query.accountRef] ?? 1
          return makeReport(query.accountRef, query.range, factor, query.includeDays !== false)
        },
      })
    }

    installDshGoConsole(ctx, { current: () => state.config, accountManager })
    installDshGoUsage(ctx, { current: () => state.config, accountManager })

    await new Promise(r => setTimeout(r, 30))
    subscribeAll()
    await new Promise(r => setTimeout(r, 90))
    emitChange({ type: 'scenario', scenarioId })
  }

  function buildConfigPageState() {
    const dict = Config.dict
    const allFields = Object.entries(dict).map(([key, node]) =>
      serializeSchemaField(key, node, state.config[key], DEFAULT_CONFIG[key]),
    )
    const visibleFields = allFields.filter(field => {
      if (field.hidden) return false
      if (bridgeConfigMode === 'volatile-fallback' && !field.volatile) return false
      return true
    })

    // Mirror plugin_config_layout.dart: allLive + _foldFrom = 7, _minFolded = 3
    const allLive = assignConfigTiers(visibleFields)
    const primary = visibleFields.filter(f => f.tier === 'primary')
    const regular = visibleFields.filter(f => f.tier === 'regular')
    const advancedCandidates = visibleFields.filter(f => f.tier === 'advanced')
    const shouldFold = visibleFields.length >= 7 && advancedCandidates.length >= 3 && (primary.length + regular.length) > 0
    const mainFields = shouldFold ? [...primary, ...regular] : [...primary, ...regular, ...advancedCandidates]
    const foldedAdvanced = shouldFold ? advancedCandidates : []

    return {
      mode: bridgeConfigMode,
      configureAutoFalse: true,
      revision,
      visibleFields,
      mainFields,
      foldedAdvanced,
      hiddenFields: allFields.filter(f => f.hidden),
      allFields,
      foldMeta: {
        totalVisible: visibleFields.length,
        foldFrom: 7,
        minFolded: 3,
        advancedCandidates: advancedCandidates.length,
        allLive,
        folded: shouldFold,
      },
    }
  }

  function buildDiagnostics() {
    const checks = []
    const dshRange = manifest.engines?.dsh ?? ''
    const nodeRange = manifest.engines?.node ?? ''

    // 1. Check the pinned development host alongside stable 0.3.x versions.
    const devHost = manifest.devDependencies['@deepseek-ai/dsh-llm']
    const fitsDevHost = dshRange ? satisfies(devHost, dshRange, { includePrerelease: true }) : true
    const fits030 = dshRange ? satisfies('0.3.0', dshRange, { includePrerelease: true }) : true
    const fits031 = dshRange ? satisfies('0.3.1', dshRange, { includePrerelease: true }) : true
    const nodeFits = nodeRange ? satisfies('24.22.3', nodeRange) : true
    const compatible = fitsDevHost && fits030 && fits031 && nodeFits

    checks.push({
      level: compatible ? 'ok' : 'error',
      area: 'enable',
      title: compatible
        ? `版本声明兼容 DSH ${devHost}、0.3.0 和 0.3.1`
        : 'DSH 0.3.0 / 0.3.x 兼容性未完全满足',
      detail: `engines.dsh="${dshRange}" (${devHost}=${fitsDevHost}, 0.3.0=${fits030}, 0.3.1=${fits031}), engines.node="${nodeRange}"`,
    })

    // 2. cordis.patch.yml & peerDependencies check
    const hasEntryId = /id:\s*opencode-go/.test(cordisPatch)
    const dshPeers = Object.entries(manifest.peerDependencies ?? {}).filter(([k]) => k.startsWith('@deepseek-ai/dsh-'))
    const peerMismatch = dshPeers.filter(([, v]) => v !== dshRange)
    checks.push({
      level: hasEntryId && peerMismatch.length === 0 ? 'ok' : 'error',
      area: 'enable',
      title: hasEntryId && peerMismatch.length === 0
        ? `cordis.patch.yml 与 ${dshPeers.length} 项 @deepseek-ai/dsh-* peerDependencies 范围完全对齐`
        : 'cordis.patch.yml 或 peerDependencies 范围存在不一致',
      detail: peerMismatch.length ? `不一致: ${peerMismatch.map(([k, v]) => `${k}=${v}`).join(', ')}` : cordisPatch.trim(),
    })

    // 3. Manifest limits check
    const dshGo = manifest.dshGo ?? {}
    const contributes = dshGo.contributes ?? {}
    const manifestBytes = Buffer.byteLength(JSON.stringify(dshGo), 'utf8')
    const manifestIssues = []
    if (manifestBytes > BRIDGE_LIMITS.manifestBytes) manifestIssues.push(`dshGo 清单超出 ${BRIDGE_LIMITS.manifestBytes} B`)
    for (const [surface, limit] of Object.entries(BRIDGE_LIMITS.perPlugin)) {
      const count = Array.isArray(contributes[surface]) ? contributes[surface].length : 0
      if (count > limit) manifestIssues.push(`${surface} 声明了 ${count} 项（上限 ${limit}）`)
    }
    checks.push({
      level: manifestIssues.length ? 'error' : 'ok',
      area: 'manifest',
      title: manifestIssues.length ? `dshGo 清单存在 ${manifestIssues.length} 项超限` : `dshGo 清单合规（${manifestBytes} / ${BRIDGE_LIMITS.manifestBytes} B）`,
      detail: manifestIssues.length ? manifestIssues.join('；') : '所有插槽数量和字段符合 v2 桥接预算。',
    })

    // 4. Native plugin-config audit (src/host/config.ts)
    const cfgPage = buildConfigPageState()
    const missingDesc = cfgPage.visibleFields.filter(f => !f.description)
    checks.push({
      level: missingDesc.length > 0 ? 'warn' : 'ok',
      area: 'config',
      title: missingDesc.length > 0
        ? `原生设置页有 ${missingDesc.length}/${cfgPage.visibleFields.length} 个可见字段缺少中英文 description`
        : `原生设置页 ${cfgPage.visibleFields.length} 个可见字段已全部配齐中英文说明，${cfgPage.foldedAdvanced.length} 项自动折叠进「高级」`,
      detail: missingDesc.length > 0
        ? `缺少说明的字段会退回英文键名：${missingDesc.map(f => f.key).join(', ')}`
        : `主界面 ${cfgPage.mainFields.length} 项（${cfgPage.mainFields.map(f => f.key).join(', ')}）· 高级折叠 ${cfgPage.foldedAdvanced.length} 项（${cfgPage.foldedAdvanced.map(f => f.key).join(', ')}）`,
    })
    const hasLegacyApiKeyEnv = cfgPage.visibleFields.some(f => f.key === 'apiKeyEnv')
    if (hasLegacyApiKeyEnv) {
      checks.push({
        level: 'warn',
        area: 'config',
        title: '旧版单账号字段 apiKeyEnv 仍暴露在原生设置页中',
        detail: '0.7.0 已全面改用账号池管理多账号（Go 控制台 › 账号池），顶层 apiKeyEnv 建议加入 DSH_GO_HIDDEN_FIELDS。',
      })
    }

    // 5. Strip 24-char budget check
    const strip = stripSnapshots['go-quota']
    const stripChars = strip?.text ? [...strip.text].length : 0
    checks.push({
      level: stripChars > BRIDGE_LIMITS.textChars.stripText ? 'error' : 'ok',
      area: 'strip',
      title: strip?.text
        ? `Composer Strip 长度 ${stripChars}/${BRIDGE_LIMITS.textChars.stripText} 字符`
        : 'Composer Strip 当前隐藏（text: null）',
      detail: strip?.text ? `"${strip.text}"${strip.tone ? ` · tone=${strip.tone}` : ''}` : '由 showComposerQuota=false 控制隐藏。',
    })

    // 6. Per-panel view audits
    const panelAudits = {}
    for (const [id, snap] of Object.entries(panelSnapshots)) {
      const audit = measureAndAuditView(id, snap.view, snap.data)
      panelAudits[id] = audit
      if (audit.unknownTypes.length || audit.brokenBindings.length || audit.limitViolations.length || audit.nodes > audit.maxNodes || audit.depth > audit.maxDepth) {
        checks.push({
          level: 'error',
          area: 'view',
          title: `面板 ${id} 存在协议告警`,
          detail: `nodes=${audit.nodes}/${audit.maxNodes}, depth=${audit.depth}/${audit.maxDepth}, unknown=${audit.unknownTypes.length}, brokenBindings=${audit.brokenBindings.length}, limits=${audit.limitViolations.join('; ') || 'ok'}`,
        })
      }
    }

    if (state.live) {
      const consoleData = panelSnapshots['go-console']?.data
      const usageData = panelSnapshots['go-usage']?.data
      const liveIssues = []
      if (consoleData?.quotaNoticeColor === 'amber' && consoleData?.quotaNotice) {
        liveIssues.push(`额度: ${consoleData.quotaNotice}`)
      }
      if (usageData?.error) {
        liveIssues.push(`用量: ${usageData.error}`)
      }
      if (liveIssues.length > 0) {
        checks.push({
          level: 'warn',
          area: 'live',
          title: '真实网关模式存在读取异常',
          detail: liveIssues.join('；'),
        })
      }
    }

    return { checks, panelAudits }
  }

  async function invokeAction(panelId, actionId, payload = {}) {
    const def = panels.get(panelId)
    if (!def) throw new Error(`Unknown panel: ${panelId}`)
    const handler = def.actions?.[actionId]
    if (typeof handler !== 'function') throw new Error(`Unknown action "${actionId}" on panel "${panelId}"`)
    const scope = currentScope()
    const started = Date.now()
    const event = { value: payload, locale }
    const raw = await handler(scope, event)

    let effects = []
    let pendingLabel = null
    const normalize = res => {
      if (!res) return []
      if (Array.isArray(res)) return res
      const list = []
      if (res.toast) list.push({ type: 'toast', text: res.toast })
      if (res.copy) list.push({ type: 'copy', text: res.copy })
      if (res.open) list.push({ type: 'open', page: res.open })
      if (res.refresh) list.push({ type: 'refresh' })
      if (res.patch) list.push({ type: 'patch', data: res.patch })
      return list
    }

    if (raw && typeof raw === 'object' && typeof raw.result === 'function') {
      pendingLabel = raw.pending?.label ?? 'Working…'
      emitChange({ type: 'pending', panelId, actionId, label: pendingLabel })
      const resolved = await raw.result()
      effects = normalize(resolved)
    } else {
      effects = normalize(raw)
    }

    // Apply patch / refresh semantics like the real DSH Go app
    const caps = currentCaps()
    for (const eff of effects) {
      if (eff.type === 'refresh') {
        const snap = panelSnapshots[panelId]
        if (snap) snap.view = def.view(scope, caps)
      }
      if (eff.type === 'patch' && eff.data && panelSnapshots[panelId]?.data) {
        panelSnapshots[panelId].data = deepMerge(panelSnapshots[panelId].data, eff.data)
      }
    }
    // Always re-evaluate view in case counts changed on refresh
    if (panelSnapshots[panelId]) {
      panelSnapshots[panelId].view = def.view(scope, caps)
    }

    const durationMs = Date.now() - started
    pushLog({ kind: 'action', panelId, actionId, payload, pendingLabel, effects, durationMs })
    emitChange({ type: 'action-done', panelId, actionId, effects })
    return { effects, pendingLabel, durationMs }
  }

  function deepMerge(target, patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return patch
    const out = Array.isArray(target) ? [...target] : { ...(target && typeof target === 'object' ? target : {}) }
    for (const [k, v] of Object.entries(patch)) {
      out[k] = v && typeof v === 'object' && !Array.isArray(v) ? deepMerge(out[k], v) : v
    }
    return out
  }

  async function updateConfigField(key, value) {
    const next = { ...state.config, [key]: value }
    try {
      const parsed = PlainConfig(next)
      validateGoConfig(parsed)
      state.config = parsed
      revision += 1
      ctx.emit('settings/document-updated', PROFILE_ENTRY_ID)
      pushLog({ kind: 'config-edit', key, value, ok: true })
      emitChange({ type: 'config-updated', key })
      return { ok: true, config: state.config }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      pushLog({ kind: 'config-edit', key, value, ok: false, error: message })
      return { ok: false, error: message }
    }
  }

  function getSnapshot() {
    return {
      version: manifest.version,
      packageName: manifest.name,
      scenarioId,
      scenarios: Object.entries(SCENARIOS).map(([id, s]) => ({ id, label: s.label, description: s.description })),
      locale,
      useSession,
      bridgeConfigMode,
      dshGoManifest: manifest.dshGo,
      strips: stripSnapshots,
      panels: panelSnapshots,
      configPage: buildConfigPageState(),
      diagnostics: buildDiagnostics(),
      eventLog,
      liveKeyAvailable: Boolean(process.env.OPENCODE_API_KEY?.trim()),
    }
  }

  await bootScenario(scenarioId)

  return {
    getSnapshot,
    bootScenario,
    invokeAction,
    updateConfigField,
    setOptions({ nextLocale, nextUseSession, nextBridgeConfigMode }) {
      let resub = false
      if (nextLocale && nextLocale !== locale) { locale = nextLocale; resub = true }
      if (typeof nextUseSession === 'boolean' && nextUseSession !== useSession) { useSession = nextUseSession; resub = true }
      if (nextBridgeConfigMode && nextBridgeConfigMode !== bridgeConfigMode) { bridgeConfigMode = nextBridgeConfigMode }
      if (resub) subscribeAll()
      emitChange({ type: 'options' })
    },
    onChange(fn) {
      changeListeners.add(fn)
      return () => changeListeners.delete(fn)
    },
    async dispose() {
      clearSubscriptions()
      if (ctx) await ctx.fiber.dispose()
      if (transport) transport.dispose()
    },
  }
}
