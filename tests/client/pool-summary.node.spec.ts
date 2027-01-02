import { describe, expect, it } from 'vitest'
import { en, type Translate } from '../../src/client/i18n/index.ts'
import type { GoAccountView, GoAccountsState } from '../../src/client/settings/account-status.ts'
import { poolSummary } from '../../src/client/settings/pool-summary.ts'

const tEn: Translate = (key, params) => String(en[key]).replace(/\{(\w+)\}/g, (match, name: string) =>
  String(params?.[name] ?? match))

function account(id: string, enabled = true): GoAccountView {
  return { id, name: id, apiKeyEnv: 'KEY_' + id.toUpperCase(), enabled }
}

function stateOf(overrides: Partial<GoAccountsState>): GoAccountsState {
  return {
    entries: [], mode: 'smart', activeRef: 'KEY_A', busy: false, blocked: false, refreshing: false,
    ...overrides,
  }
}

describe('poolSummary structured status', () => {
  it('marks poolHint and singleHint as generic hints and specific statuses as non-generic', () => {
    const a = account('a')
    const b = account('b')
    const smart = poolSummary(stateOf({ mode: 'smart', entries: [a, b] }), tEn)
    expect(smart.status).toBe(tEn('poolHint'))
    expect(smart.isGenericHint).toBe(true)

    const paused = poolSummary(stateOf({ mode: 'smart', entries: [account('a', false), account('b', false)] }), tEn)
    expect(paused.status).toBe(tEn('poolPaused'))
    expect(paused.isGenericHint).toBe(false)

    const singleSelected = poolSummary(stateOf({ mode: 'single', entries: [a, b], activeRef: a.apiKeyEnv }), tEn)
    expect(singleSelected.status).toBe(tEn('singleHint'))
    expect(singleSelected.isGenericHint).toBe(true)

    const singleMissing = poolSummary(stateOf({ mode: 'single', entries: [a], activeRef: 'KEY_MISSING' }), tEn)
    expect(singleMissing.status).toBe(tEn('singleMissing'))
    expect(singleMissing.enabled).toBe(false)
    expect(singleMissing.isGenericHint).toBe(false)

    const singleEmpty = poolSummary(stateOf({ mode: 'single', entries: [] }), tEn)
    expect(singleEmpty.status).toBe(tEn('singleHint'))
    expect(singleEmpty.isGenericHint).toBe(true)
  })

  it('keeps balance-only usage hints visible and never infers kind from translated text', () => {
    const balanceOnly = poolSummary(stateOf({ balanceOnly: true, entries: [account('a')] }), tEn)
    expect(balanceOnly.status).toBe(tEn('usageBalanceHint'))
    expect(balanceOnly.isGenericHint).toBe(false)

    const collide: Translate = () => 'same translated copy'
    const paused = poolSummary(stateOf({ mode: 'smart', entries: [account('a', false)] }), collide)
    const active = poolSummary(stateOf({ mode: 'smart', entries: [account('a')] }), collide)
    expect(paused.status).toBe(active.status)
    expect(paused.isGenericHint).toBe(false)
    expect(active.isGenericHint).toBe(true)
  })
})
