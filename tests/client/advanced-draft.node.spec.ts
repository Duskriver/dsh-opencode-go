import { expect, it } from 'vitest'
import type { ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { OpencodeGoSettings } from '../../src/shared/contracts.ts'
import { editDraft, planDraft } from '../../src/client/settings/advanced-draft.ts'

const snapshot: ConfigFormSnapshot<OpencodeGoSettings> = {
  status: 'ready', writable: true, revision: 3, user: {}, base: {},
  value: { retryPolicy: { mode: 'normal', retryableCodes: ['RATE_LIMIT'], backoff: {
    initialDelayMs: 75, maxDelayMs: 1_000, jitterRatio: 0.3,
  } } },
}

it('combines virtual retry edits into one policy without changing the draft or snapshot', () => {
  const original = structuredClone(snapshot)
  const invalid = editDraft(new Map(), 'retryMaxRetries', { kind: 'text', text: '-1' })
  const always = editDraft(invalid, 'retryMode', { kind: 'text', text: 'always' })
  const delay = editDraft(always, 'retryMaxDelayMs', { kind: 'text', text: '100' })
  expect(planDraft(snapshot, invalid).invalid).toBe(true)
  expect(planDraft(snapshot, always).fields.retryMaxRetries.invalid).toBe(false)
  const plan = planDraft(snapshot, delay)
  expect(plan.ops).toEqual([{ op: 'set', path: ['retryPolicy'], value: {
    mode: 'always', backoff: { initialDelayMs: 75, maxDelayMs: 100, jitterRatio: 0.3 },
  } }])
  expect(planDraft(snapshot, delay)).toEqual(plan)
  expect(snapshot).toEqual(original)
  expect(invalid.size).toBe(1)
  expect(always.size).toBe(1)
})

it('checks the live backoff floor and preserves custom retry codes through independent scalar edits', () => {
  const short = editDraft(new Map(), 'retryMaxDelayMs', { kind: 'text', text: '74' })
  expect(planDraft(snapshot, short)).toMatchObject({ invalid: true, dirty: true })
  const delay = editDraft(short, 'retryMaxDelayMs', { kind: 'text', text: '75' })
  const draft = editDraft(delay, 'refreshMinutes', { kind: 'text', text: '120' })
  expect(planDraft(snapshot, draft).ops).toMatchObject([
    { op: 'set', path: ['refreshMinutes'], value: 120 },
    { op: 'set', path: ['retryPolicy'], value: {
      mode: 'normal', retryableCodes: ['RATE_LIMIT'], backoff: { initialDelayMs: 75, maxDelayMs: 75, jitterRatio: 0.3 },
    } },
  ])
})

it('unsets proxyURL when cleared with an empty base and ignores whitespace-only no-ops', () => {
  const customProxy: ConfigFormSnapshot<OpencodeGoSettings> = {
    status: 'ready', writable: true, revision: 1,
    base: { proxyURL: '' },
    user: { proxyURL: 'http://127.0.0.1:7890' },
    value: { proxyURL: 'http://127.0.0.1:7890' },
  }
  const cleared = editDraft(new Map(), 'proxyURL', { kind: 'text', text: '' })
  const clearPlan = planDraft(customProxy, cleared)
  expect(clearPlan.ops).toEqual([{ op: 'unset', path: ['proxyURL'] }])
  expect(clearPlan.fields.proxyURL).toMatchObject({ text: '', invalid: false, overridden: false })
  expect(clearPlan.dirty).toBe(true)

  const emptyBase: ConfigFormSnapshot<OpencodeGoSettings> = {
    status: 'ready', writable: true, revision: 1,
    base: { proxyURL: '' },
    user: {},
    value: { proxyURL: '' },
  }
  const spaces = editDraft(new Map(), 'proxyURL', { kind: 'text', text: '   ' })
  const spacePlan = planDraft(emptyBase, spaces)
  expect(spacePlan.ops).toEqual([])
  expect(spacePlan.fields.proxyURL).toMatchObject({ invalid: false, overridden: false })
  expect(spacePlan.dirty).toBe(false)
})

it('toggles STREAM_CLOSED inside retryableCodes, restores default order on re-enable, and blocks empty retryableCodes', () => {
  const defaultSnapshot: ConfigFormSnapshot<OpencodeGoSettings> = {
    status: 'ready', writable: true, revision: 1, user: {}, base: {}, value: {},
  }
  const disabledDraft = editDraft(new Map(), 'retryStreamClosed', { kind: 'text', text: 'false' })
  const disabledPlan = planDraft(defaultSnapshot, disabledDraft)
  expect(disabledPlan.dirty).toBe(true)
  expect(disabledPlan.invalid).toBe(false)
  expect(disabledPlan.fields.retryStreamClosed).toMatchObject({ text: 'false', overridden: true, invalid: false })
  expect(disabledPlan.ops).toEqual([{ op: 'set', path: ['retryPolicy'], value: {
    mode: 'normal',
    maxRetries: 10,
    retryableCodes: ['EMPTY_RESPONSE', 'INVALID_TOOL_ARGUMENTS', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT'],
    backoff: { initialDelayMs: 2_000, maxDelayMs: 10_000, jitterRatio: 0.2 },
  } }])

  const storedDisabledSnapshot: ConfigFormSnapshot<OpencodeGoSettings> = {
    status: 'ready', writable: true, revision: 2, base: {},
    user: { retryPolicy: (disabledPlan.ops[0] as { value: OpencodeGoSettings['retryPolicy'] }).value },
    value: { retryPolicy: (disabledPlan.ops[0] as { value: OpencodeGoSettings['retryPolicy'] }).value },
  }
  const reenabledDraft = editDraft(new Map(), 'retryStreamClosed', { kind: 'text', text: 'true' })
  const reenabledPlan = planDraft(storedDisabledSnapshot, reenabledDraft)
  expect(reenabledPlan.dirty).toBe(true)
  expect(reenabledPlan.invalid).toBe(false)
  expect(reenabledPlan.ops).toEqual([{ op: 'unset', path: ['retryPolicy'] }])

  const customWithStreamClosed = editDraft(new Map(), 'retryStreamClosed', { kind: 'text', text: 'true' })
  expect(planDraft(snapshot, customWithStreamClosed).ops).toEqual([{ op: 'set', path: ['retryPolicy'], value: {
    mode: 'normal',
    maxRetries: 10,
    retryableCodes: ['RATE_LIMIT', 'STREAM_CLOSED'],
    backoff: { initialDelayMs: 75, maxDelayMs: 1_000, jitterRatio: 0.3 },
  } }])

  const soleStreamClosedSnapshot: ConfigFormSnapshot<OpencodeGoSettings> = {
    status: 'ready', writable: true, revision: 1, user: {}, base: {},
    value: { retryPolicy: { mode: 'normal', retryableCodes: ['STREAM_CLOSED'] } },
  }
  const emptyPlan = planDraft(soleStreamClosedSnapshot, disabledDraft)
  expect(emptyPlan.invalid).toBe(true)
  expect(emptyPlan.fields.retryStreamClosed.invalid).toBe(true)
  expect(emptyPlan.ops).toEqual([])
})
