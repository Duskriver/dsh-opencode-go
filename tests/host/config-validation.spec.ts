import { describe, expect, it } from 'vitest'
import { readFile } from 'node:fs/promises'
import { Context } from '@deepseek-ai/cordis'
import { installProfileMigrations, removeRetiredSettings } from '../../src/host/migrations.ts'
import { SETTING_LIMITS, type NumericFieldLimit, type NumericSetting } from '../../src/shared/setting-limits.ts'
import {
  Config,
  DEFAULT_CONFIG,
  PlainConfig,
  assertBaseURL,
  installHostSettings,
  readConfig,
  validateGoConfig,
  type LiveConfig,
} from '../../src/host/config.ts'
import {
  DEFAULT_BASE_URL,
  DEFAULT_SIDEBAR_QUOTA_STYLE,
  DEFAULT_SHOW_COMPOSER_USAGE,
  SIDEBAR_QUOTA_STYLES,
  DEFAULT_USAGE_PANEL_STYLE,
  USAGE_PANEL_STYLES,
  resolveUsagePanelStyle,
  DEFAULT_USAGE_PILL_MONTHLY_BORDER,
  USAGE_PILL_MONTHLY_BORDER_MODES,
  resolveUsagePillMonthlyBorder,
  resolveGoRetryPolicyInput,
  PROFILE_ENTRY_ID,
  SETTINGS_NAMESPACE,
  accountsOf,
  assertAccounts,
  assertProxyURL,
  type OpencodeGoConfig,
} from '../../src/shared/contracts.ts'

describe('quota and composer appearance configuration', () => {
  it('defaults the new optional surfaces without changing existing toggles', () => {
    expect(SIDEBAR_QUOTA_STYLES).toEqual(['segmented', 'gauge', 'compact'])
    expect(DEFAULT_SIDEBAR_QUOTA_STYLE).toBe('segmented')
    expect(USAGE_PANEL_STYLES).toEqual(['precision', 'tonal', 'segmented'])
    expect(DEFAULT_USAGE_PANEL_STYLE).toBe('precision')
    expect(USAGE_PILL_MONTHLY_BORDER_MODES).toEqual(['off', 'always', 'alert'])
    expect(DEFAULT_USAGE_PILL_MONTHLY_BORDER).toBe('alert')
    expect(DEFAULT_SHOW_COMPOSER_USAGE).toBe(true)
    expect(PlainConfig({})).toMatchObject({
      sidebarQuotaModules: [],
      sidebarQuotaStyle: 'segmented',
      usagePanelStyle: 'precision',
      usagePillMonthlyBorder: 'alert',
      showComposerUsage: true,
      showSidebarQuota: false,
    })
    const sidebarQuotaModules = ['console', 'quota', 'tabs', 'content'] as const
    expect(PlainConfig({ sidebarQuotaModules: [...sidebarQuotaModules] }).sidebarQuotaModules).toEqual(sidebarQuotaModules)
    expect(() => PlainConfig({ sidebarQuotaModules: ['invalid' as never] })).toThrow()
    for (const sidebarQuotaStyle of SIDEBAR_QUOTA_STYLES) {
      expect(PlainConfig({ sidebarQuotaStyle }).sidebarQuotaStyle).toBe(sidebarQuotaStyle)
    }
    expect(resolveUsagePanelStyle(['tonal'])).toBe('precision')
    expect(resolveUsagePanelStyle(Object.create(null))).toBe('precision')
    for (const usagePanelStyle of USAGE_PANEL_STYLES) {
      expect(resolveUsagePanelStyle(usagePanelStyle)).toBe(usagePanelStyle)
      expect(PlainConfig({ usagePanelStyle }).usagePanelStyle).toBe(usagePanelStyle)
    }
    expect(resolveUsagePillMonthlyBorder('invalid')).toBe('alert')
    expect(resolveUsagePillMonthlyBorder(false)).toBe('alert')
    for (const usagePillMonthlyBorder of USAGE_PILL_MONTHLY_BORDER_MODES) {
      expect(resolveUsagePillMonthlyBorder(usagePillMonthlyBorder)).toBe(usagePillMonthlyBorder)
      expect(PlainConfig({ usagePillMonthlyBorder }).usagePillMonthlyBorder).toBe(usagePillMonthlyBorder)
    }
    expect(() => PlainConfig({ sidebarQuotaStyle: 'fancy' as never })).toThrow()
    expect(() => PlainConfig({ usagePanelStyle: 'neon' as never })).toThrow()
    expect(() => PlainConfig({ usagePillMonthlyBorder: 'sometimes' as never })).toThrow()
    expect(() => PlainConfig({ usagePillMonthlyBorder: true as never })).toThrow()
    expect(() => PlainConfig({ showComposerUsage: 'true' as never })).toThrow()
  })
})

function config(patch: Partial<OpencodeGoConfig> = {}): OpencodeGoConfig {
  return { ...DEFAULT_CONFIG, ...patch }
}

it.each(Object.keys(SETTING_LIMITS) as NumericSetting[])('matches the shared default and bounds for %s', key => {
  const { min, max, step, defaultValue }: NumericFieldLimit = SETTING_LIMITS[key]
  const meta = PlainConfig.dict![key]!.meta
  expect(DEFAULT_CONFIG[key]).toBe(defaultValue)
  expect(meta.min).toBe(min)
  expect(meta.max).toBe(max)
  expect(meta.step).toBe(step === 'any' ? undefined : step)
  expect(PlainConfig({ [key]: min })[key]).toBe(min)
  expect(() => PlainConfig({ [key]: 0 })).toThrow()
  if (max !== undefined) expect(() => PlainConfig({ [key]: max + 1 })).toThrow()
  if (step === 1) expect(() => PlainConfig({ [key]: 1.5 })).toThrow()
})

describe('account pool settings', () => {
  it('starts with an explicit empty list even with a top-level credential reference', () => {
    expect(accountsOf(PlainConfig({ apiKeyEnv: 'EXTERNAL' }))).toEqual([])
  })

  it('validates optional enabled flags and cleans retired settings without rewriting unrelated fields', () => {
    const account = { id: 'a', name: 'A', apiKeyEnv: 'KEY_A' }
    const disabled = { id: 'b', name: 'B', apiKeyEnv: 'KEY_B', enabled: false }
    const raw = {
      autoSwitch: true, autoAssignSubagents: true, excludeDefaultFromSubagentPool: false,
      goPlan: 'go-plus', imageCompression: true,
      protocolOverrides: { 'deepseek-v4.1-flash': null },
      accounts: [{ ...account, participateInSubagentPool: false, plan: 'go' }, { ...disabled, plan: 'go-plus' }], other: 123,
      usagePillBorderAlert: false,
    }
    const clean = removeRetiredSettings(raw)
    expect(clean).toEqual({ accounts: [account, disabled], other: 123, usagePillMonthlyBorder: 'off' })
    expect(removeRetiredSettings(clean)).toBe(clean)
    expect(removeRetiredSettings({ usagePillBorderAlert: true, other: 1 })).toEqual({ usagePillMonthlyBorder: 'alert', other: 1 })
    expect(removeRetiredSettings({ usagePillBorderAlert: false, usagePillMonthlyBorder: 'always' }))
      .toEqual({ usagePillMonthlyBorder: 'always' })
    expect(removeRetiredSettings({ usagePillBorderAlert: 'corrupt', other: 1 })).toEqual({ other: 1 })
    expect(raw.accounts[1]).toHaveProperty('plan', 'go-plus')
    expect(raw.accounts[0]).toHaveProperty('participateInSubagentPool', false)
    expect(raw).toHaveProperty('protocolOverrides', { 'deepseek-v4.1-flash': null })
    expect(PlainConfig({ accounts: [account] }).accounts).toEqual([account])
    expect(PlainConfig({ accounts: [{ ...account, allowBalance: true }] }).accounts).toEqual([{ ...account, allowBalance: true }])
    expect(() => PlainConfig({ accounts: [{ ...account, enabled: 'yes' as never }] })).toThrow()
    expect(() => assertAccounts([{ ...account, enabled: null as never }])).toThrow()
    expect(() => PlainConfig({ accounts: [{ ...account, allowBalance: 'yes' as never }] })).toThrow()
    expect(() => assertAccounts([{ ...account, allowBalance: null as never }])).toThrow()
  })
})

describe('gateway base URL validation', () => {
  it('normalizes acceptable addresses', () => {
    expect(assertBaseURL('https://gateway.example/v1/')).toBe('https://gateway.example/v1')
    expect(assertBaseURL('http://127.0.0.1:8080')).toBe('http://127.0.0.1:8080')
    expect(assertBaseURL('https://opencode.ai/zen/go/v1')).toBe('https://opencode.ai/inference/go/v1')
    expect(assertBaseURL('https://opencode.ai/inference/go/')).toBe('https://opencode.ai/inference/go/v1')
    expect(assertBaseURL('https://opencode.ai/zen/v1')).toBe('https://opencode.ai/inference/v1')
    expect(assertBaseURL('https://opencode.ai/inference')).toBe('https://opencode.ai/inference/v1')
    expect(assertBaseURL('https://opencode.ai/inference/v1/')).toBe('https://opencode.ai/inference/v1')
  })

  it.each(['baseURL'] as const)('rejects embedded credentials in %s without echoing them', field => {
    let message = ''
    try {
      assertBaseURL('https://gateway-user:gateway-super-secret@gateway.example/v1', field)
    } catch (error) {
      message = String(error)
    }
    expect(message).toContain('must not embed credentials')
    expect(message).toContain(field)
    expect(message).not.toContain('gateway-super-secret')
    expect(message).not.toContain('gateway-user:')
  })

  it.each([
    ['not-a-url', /is not a valid URL/],
    ['ftp://gateway.example/v1', /must be http or https/],
    ['https://gateway.example/v1?tenant=1', /must not carry a query or fragment/],
    ['https://gateway.example/v1#frag', /must not carry a query or fragment/],
    ['https://opencode.ai/zen/go/v1?', /must not carry a query or fragment/],
    ['https://opencode.ai/inference/go/v1#', /must not carry a query or fragment/],
    ['https://gateway.example/v1?', /must not carry a query or fragment/],
    ['https://gateway.example/v1#', /must not carry a query or fragment/],
    ['https://gateway.example/v1?#', /must not carry a query or fragment/],
  ])('keeps rejecting malformed %s', (address, expected) => {
    expect(() => assertBaseURL(address)).toThrow(expected)
  })

  it('does not echo a credential-like fragment from an unparseable URL', () => {
    let message = ''
    try {
      assertBaseURL('not a url gateway-user:gateway-super-secret@host')
    } catch (error) {
      message = String(error)
    }
    expect(message).toContain('[redacted URL]')
    expect(message).not.toContain('gateway-super-secret')
  })

  it('validateGoConfig rejects both base URLs before any request is built', () => {
    expect(() => validateGoConfig(config({ baseURL: 'https://user:secret@gateway.example/v1' })))
      .toThrow(/baseURL must not embed credentials/)
    expect(() => validateGoConfig(config())).not.toThrow()
  })
})

describe('proxy URL credentials', () => {
  it('keeps userinfo in proxy addresses and passes configuration validation', () => {
    const proxy = 'socks5://proxy-user:proxy%40pass@proxy.example:1080'
    expect(assertProxyURL(proxy)).toContain('proxy-user')
    expect(() => validateGoConfig(config({ proxyURL: proxy }))).not.toThrow()
    expect(() => validateGoConfig(config({ proxyURL: 'https://plain.example:8443' }))).not.toThrow()
  })
})

describe('retired appearance settings', () => {
  it.each(['native', 'classic'])('removes %s without changing layout or account preferences', appearanceTheme => {
    const retained = { usagePillStyle: 'bars', showSidebarQuota: true, accounts: [{ id: 'a', name: 'A', apiKeyEnv: 'A' }] }
    const saved = { ...retained, appearanceTheme }
    const cleaned = removeRetiredSettings(saved)
    expect(cleaned).toEqual(retained)
    expect(removeRetiredSettings(cleaned)).toBe(cleaned)
    expect(saved.appearanceTheme).toBe(appearanceTheme)
    expect(DEFAULT_CONFIG).not.toHaveProperty('appearanceTheme')
  })
})

describe('profile entry identity', () => {
  it('keeps the settings row id in sync with the shipped profile patch entry', async () => {
    const patch = await readFile(new URL('../../cordis.patch.yml', import.meta.url), 'utf8')
    const ids = [...patch.matchAll(/^\s*-\s*id:\s*(\S+)\s*$/gm)].map(match => match[1])
    expect(ids).toContain(PROFILE_ENTRY_ID)
    expect(PROFILE_ENTRY_ID).toBe('opencode-go')
    expect(PROFILE_ENTRY_ID).not.toBe(SETTINGS_NAMESPACE)
    expect(SETTINGS_NAMESPACE).toBe('llm-opencode-go')
  })
})

describe('retry policy configuration', () => {
  it('defaults to the OpenCode session retry schedule', () => {
    expect(DEFAULT_CONFIG.retryPolicy).toEqual({
      mode: 'normal',
      maxRetries: 10,
      retryableCodes: ['EMPTY_RESPONSE', 'INVALID_TOOL_ARGUMENTS', 'RATE_LIMIT', 'SERVER', 'STREAM_CLOSED', 'TIMEOUT', 'TRANSPORT'],
      backoff: {
        initialDelayMs: 2_000,
        maxDelayMs: 10_000,
        jitterRatio: 0.2,
      },
    })
    expect(PlainConfig({}).retryPolicy).toEqual(DEFAULT_CONFIG.retryPolicy)
    expect(PlainConfig({ retryPolicy: { mode: 'normal', maxRetries: 3 } }).retryPolicy).toEqual({
      ...DEFAULT_CONFIG.retryPolicy,
      maxRetries: 3,
    })
  })

  it.each([
    [{ maxDelayMs: 1_000 }, 1_000, 1_000],
    [{ initialDelayMs: 15_000 }, 15_000, 15_000],
    [{ initialDelayMs: 500, maxDelayMs: 30_000 }, 500, 30_000],
  ] as const)('respects previously valid backoff settings %j', (bounds, initialDelayMs, maxDelayMs) => {
    const config = PlainConfig({ retryPolicy: { mode: 'normal', maxRetries: 0, backoff: { ...bounds, jitterRatio: 0 } } })
    validateGoConfig(config)
    expect(resolveGoRetryPolicyInput(config.retryPolicy)).toMatchObject({
      maxRetries: 0, backoff: { initialDelayMs, maxDelayMs, jitterRatio: 0 },
    })
  })

  it('accepts valid normal and always retry policies and rejects invalid bounds', () => {
    expect(() => validateGoConfig(config({
      retryPolicy: { mode: 'normal', maxRetries: 3, backoff: { initialDelayMs: 1000, maxDelayMs: 45_000, jitterRatio: 0.2 } },
    }))).not.toThrow()
    expect(() => validateGoConfig(config({
      retryPolicy: { mode: 'always', backoff: { initialDelayMs: 500, maxDelayMs: 60_000, jitterRatio: 0 } },
    }))).not.toThrow()
    for (const bad of [
      { mode: 'normal', maxRetries: -1 },
      { mode: 'normal', retryableCodes: [] },
      { mode: 'normal', backoff: { initialDelayMs: 0, maxDelayMs: 30_000 } },
      { mode: 'normal', backoff: { initialDelayMs: 1000, maxDelayMs: 500 } },
      { mode: 'always', backoff: { maxDelayMs: 0 } },
      { mode: 'always', backoff: { jitterRatio: 1.5 } },
    ] as const) {
      expect(() => validateGoConfig(config({ retryPolicy: bad as never }))).toThrow()
    }
  })
})

describe('installHostSettings internal/config hook', () => {
  it('treats undefined, null, empty, and non-object configs as {} and returns Schemastery defaults', async () => {
    const root = new Context()
    const fiber = await root.plugin({
      name: 'test-host-settings',
      Config,
      apply(ctx) {
        installHostSettings(ctx)
      },
    })
    const sibling = await root.plugin({
      name: 'test-sibling',
      apply() {},
    })
    try {
      for (const candidate of [undefined, null, {}, [], 'bad', 42, true]) {
        const resolved = fiber.resolveConfig(candidate) as LiveConfig
        expect(readConfig(resolved)).toEqual(DEFAULT_CONFIG)
      }
      const migrated = fiber.resolveConfig({
        baseURL: 'https://opencode.ai/zen/go/v1',
        goPlan: 'pro',
        protocolOverrides: { 'deepseek-v4.1-flash': null },
      }) as LiveConfig
      expect(readConfig(migrated).baseURL).toBe(DEFAULT_BASE_URL)
      expect(readConfig(migrated)).not.toHaveProperty('protocolOverrides')
      expect(() => fiber.resolveConfig({ apiKeyEnv: 'bad env!' })).toThrow(/must be an environment variable name/)
      expect(sibling.resolveConfig(undefined)).toBeUndefined()
    } finally {
      await root.fiber.dispose()
    }
  })

  it('ignores non-record inputs in removeRetiredSettings without throwing', () => {
    for (const value of [undefined, null, [], 'bad', 42]) {
      expect(removeRetiredSettings(value as never)).toBe(value)
    }
  })

  it('removes retired protocol and theme settings from saved profiles during migration', async () => {
    const root = new Context()
    let override: Record<string, unknown> = {
      appearanceTheme: 'classic',
      protocolOverrides: { 'deepseek-v4.1-flash': null },
      other: 'keep',
    }
    const entry = { options: { id: PROFILE_ENTRY_ID } }
    let editCalls = 0
    const settingsService = {
      writable: true,
      configure: () => () => {},
      describe: () => [{ ns: PROFILE_ENTRY_ID, user: override, revision: 1 }],
      mutate: async () => {},
    }
    const configEditorService = {
      configuration: () => [{ entry, override }],
      edit: async (_entry: unknown, updater: (current: Record<string, unknown>) => Record<string, unknown>) => {
        editCalls += 1
        override = updater(override)
      },
    }
    root.provide('settings', settingsService as never)
    root.provide('configEditor', configEditorService as never)
    await root.plugin({
      name: 'test-profile-migrations',
      apply(ctx) {
        installProfileMigrations(ctx)
      },
    })
    try {
      await Promise.resolve()
      await Promise.resolve()
      expect(editCalls).toBe(1)
      expect(override).toEqual({ other: 'keep' })
    } finally {
      await root.fiber.dispose()
    }
  })
})

describe('per-model context window overrides', () => {
  it('defaults to an empty map and accepts only positive integer tokens', () => {
    expect(DEFAULT_CONFIG.modelContextWindows).toEqual({})
    expect(PlainConfig({}).modelContextWindows).toEqual({})
    expect(PlainConfig({ modelContextWindows: { 'deepseek-v4.1-flash': 200_000 } }).modelContextWindows)
      .toEqual({ 'deepseek-v4.1-flash': 200_000 })
    expect(() => PlainConfig({ modelContextWindows: { alpha: 0 } })).toThrow()
    expect(() => PlainConfig({ modelContextWindows: { alpha: 1.5 } })).toThrow()
    expect(() => validateGoConfig(config({ modelContextWindows: { '': 200_000 } }))).toThrow(/modelContextWindows/)
  })

  it('keeps context and default effort overrides while cleaning retired fields including modelCompactionManaged', () => {
    expect(removeRetiredSettings({
      modelLimits: { alpha: { contextWindow: 1 } },
      modelCompactionManaged: { alpha: { headroomTokens: 40_000, maxTokens: 65_536 } },
      modelContextWindows: { alpha: 200_000 },
      modelDefaultEffort: { alpha: 'high' },
    })).toEqual({
      modelContextWindows: { alpha: 200_000 },
      modelDefaultEffort: { alpha: 'high' },
    })
    expect(DEFAULT_CONFIG.modelDefaultEffort).toEqual({})
    expect(PlainConfig({ modelDefaultEffort: { alpha: 'high', beta: '' } }).modelDefaultEffort)
      .toEqual({ alpha: 'high', beta: '' })
    expect(() => validateGoConfig(config({ modelDefaultEffort: { alpha: 'high', beta: '' } }))).not.toThrow()
    expect(() => validateGoConfig(config({ modelDefaultEffort: { '': 'high' } }))).toThrow(/modelDefaultEffort/)
    expect(() => validateGoConfig(config({ modelDefaultEffort: { ['a'.repeat(513)]: 'high' } }))).toThrow(/modelDefaultEffort/)
    expect(() => validateGoConfig(config({ modelDefaultEffort: { alpha: 'x'.repeat(65) } }))).toThrow(/modelDefaultEffort/)
    expect(() => validateGoConfig(config({ modelDefaultEffort: { alpha: 'high\n' } }))).toThrow(/modelDefaultEffort/)
  })
})
