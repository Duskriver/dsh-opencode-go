import { describe, expect, it } from 'vitest'
import { readFile } from 'node:fs/promises'
import { DEFAULT_CONFIG, PlainConfig, assertBaseURL, validateGoConfig } from '../../src/host/config.ts'
import {
  DEFAULT_OPENCODE_GO_THEME,
  DEFAULT_SIDEBAR_QUOTA_STYLE,
  DEFAULT_SHOW_COMPOSER_USAGE,
  MAX_THINKING_BUDGET_TOKENS,
  OPENCODE_GO_THEMES,
  PROFILE_ENTRY_ID,
  SIDEBAR_QUOTA_STYLES,
  SETTINGS_NAMESPACE,
  accountsOf,
  assertAccounts,
  assertProxyURL,
  type OpencodeGoConfig,
} from '../../src/shared/contracts.ts'

function config(patch: Partial<OpencodeGoConfig> = {}): OpencodeGoConfig {
  return { ...DEFAULT_CONFIG, ...patch }
}

describe('subagent account settings', () => {
  it('defaults old profiles without changing implicit and explicit empty account lists', () => {
    const legacy = PlainConfig({ autoSwitch: true })
    expect(legacy).toMatchObject({ autoAssignSubagents: false, excludeDefaultFromSubagentPool: false, autoSwitch: true })
    expect(accountsOf(legacy)).toEqual([{ id: 'legacy:OPENCODE_API_KEY', name: '', apiKeyEnv: 'OPENCODE_API_KEY' }])
    expect(accountsOf(PlainConfig({ accounts: null }))).toEqual(accountsOf(legacy))
    expect(accountsOf(PlainConfig({ accounts: [] }))).toEqual([])
    expect(PlainConfig({ autoAssignSubagents: true }).autoSwitch).toBe(false)
  })

  it('validates the switches and optional per-account participation as booleans', () => {
    const account = { id: 'a', name: 'A', apiKeyEnv: 'OPENCODE_API_KEY' }
    expect(PlainConfig({ accounts: [account] }).accounts).toEqual([account])
    expect(PlainConfig({ accounts: [{ ...account, participateInSubagentPool: true }] }).accounts?.[0]?.participateInSubagentPool).toBe(true)
    expect(() => PlainConfig({ autoAssignSubagents: 'true' as never })).toThrow()
    expect(() => PlainConfig({ excludeDefaultFromSubagentPool: 1 as never })).toThrow()
    expect(() => PlainConfig({ accounts: [{ ...account, participateInSubagentPool: 'yes' as never }] })).toThrow()
    expect(() => assertAccounts([{ ...account, participateInSubagentPool: null as never }])).toThrow()
  })
})

describe('gateway base URL validation', () => {
  it('normalizes acceptable addresses', () => {
    expect(assertBaseURL('https://gateway.example/v1/')).toBe('https://gateway.example/v1')
    expect(assertBaseURL('http://127.0.0.1:8080')).toBe('http://127.0.0.1:8080')
    expect(assertBaseURL('https://opencode.ai/zen/go/v1')).toBe('https://opencode.ai/inference/go/v1')
    expect(assertBaseURL('https://free.example/v1/', 'freeBaseURL')).toBe('https://free.example/v1')
  })

  it.each(['baseURL', 'freeBaseURL'] as const)('rejects embedded credentials in %s without echoing them', field => {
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
    expect(() => validateGoConfig(config({ freeBaseURL: 'https://user:secret@gateway.example/v1' })))
      .toThrow(/freeBaseURL must not embed credentials/)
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

describe('appearance theme configuration', () => {
  it('defaults old profiles to native and accepts exactly native or classic', () => {
    expect(OPENCODE_GO_THEMES).toEqual(['native', 'classic'])
    expect(DEFAULT_OPENCODE_GO_THEME).toBe('native')
    expect(DEFAULT_CONFIG.appearanceTheme).toBe('native')
    expect(PlainConfig({}).appearanceTheme).toBe('native')
    expect(PlainConfig({ appearanceTheme: 'native' }).appearanceTheme).toBe('native')
    expect(PlainConfig({ appearanceTheme: 'classic' }).appearanceTheme).toBe('classic')
    for (const appearanceTheme of ['system', 'Native', '', true, 1]) {
      expect(() => PlainConfig({ appearanceTheme: appearanceTheme as never }), JSON.stringify(appearanceTheme)).toThrow()
    }
  })
})

describe('quota and composer appearance configuration', () => {
  it('defaults the new optional surfaces without changing existing toggles', () => {
    expect(SIDEBAR_QUOTA_STYLES).toEqual(['segmented', 'gauge', 'compact'])
    expect(DEFAULT_SIDEBAR_QUOTA_STYLE).toBe('segmented')
    expect(DEFAULT_SHOW_COMPOSER_USAGE).toBe(true)
    expect(PlainConfig({})).toMatchObject({ sidebarQuotaStyle: 'segmented', showComposerUsage: true, showSidebarQuota: false })
    for (const sidebarQuotaStyle of SIDEBAR_QUOTA_STYLES) {
      expect(PlainConfig({ sidebarQuotaStyle }).sidebarQuotaStyle).toBe(sidebarQuotaStyle)
    }
    expect(() => PlainConfig({ sidebarQuotaStyle: 'fancy' as never })).toThrow()
    expect(() => PlainConfig({ showComposerUsage: 'true' as never })).toThrow()
  })
})

describe('thinking budget bounds', () => {
  it('accepts the schema ceiling and rejects values outside it', () => {
    expect(PlainConfig({ modelLimits: { model: { thinkingBudgets: [MAX_THINKING_BUDGET_TOKENS] } } })
      .modelLimits.model?.thinkingBudgets).toEqual([MAX_THINKING_BUDGET_TOKENS])
    expect(() => PlainConfig({ modelLimits: { model: { thinkingBudgets: [MAX_THINKING_BUDGET_TOKENS + 1] } } }))
      .toThrow()
    for (const tokens of [0, -1, 1.5, NaN]) {
      expect(() => PlainConfig({ modelLimits: { model: { thinkingBudgets: [tokens] } } })).toThrow()
    }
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
  it('defaults to normal mode with a 30s maxDelayMs cap to absorb Go 429 Retry-After delays', () => {
    expect(DEFAULT_CONFIG.retryPolicy).toEqual({
      mode: 'normal',
      maxRetries: 5,
      retryableCodes: ['EMPTY_RESPONSE', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT'],
      backoff: {
        initialDelayMs: 500,
        maxDelayMs: 30_000,
        jitterRatio: 0.1,
      },
    })
    expect(PlainConfig({}).retryPolicy).toEqual(DEFAULT_CONFIG.retryPolicy)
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
