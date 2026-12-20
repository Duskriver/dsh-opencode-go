import { describe, expect, it } from 'vitest'
import { stabilizeFullReplay } from '../../src/host/llm/wire-normalize.ts'

const assistantMessage = { type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: '' }] }
const reasoning = { type: 'reasoning', id: 'rs_1', summary: [{ type: 'summary_text', text: 'think' }], encrypted_content: null }
const call = (id: string) => ({
  type: 'function_call', id: 'fc_' + id, call_id: 'call_' + id, name: 'probe', arguments: '{}', status: 'completed',
})
const output = (id: string) => ({ type: 'function_call_output', call_id: 'call_' + id, output: 'done' })
const user = (text: string) => ({ type: 'message', role: 'user', content: [{ type: 'input_text', text }] })
const body = (input: unknown[], extra: Record<string, unknown> = {}) => JSON.stringify({ model: 'beam-contributor', input, ...extra })

describe('stabilizeFullReplay', () => {
  it('adds an assistant text item to every textless assistant turn of a full replay', () => {
    const frame = body([user('task'), reasoning, call('1'), output('1'), call('2'), output('2')])
    const result = JSON.parse(stabilizeFullReplay(frame, 'chat-completions'))
    expect(result.input).toEqual([
      user('task'), reasoning, call('1'), assistantMessage, output('1'), call('2'), assistantMessage, output('2'),
    ])
  })

  it('adds an assistant text item to a reasoning-only turn', () => {
    const frame = body([user('task'), reasoning, user('next')])
    const result = JSON.parse(stabilizeFullReplay(frame, 'chat-completions'))
    expect(result.input).toEqual([user('task'), reasoning, assistantMessage, user('next')])
  })

  it('keeps a turn that already carries assistant text unchanged', () => {
    const text = { type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'checking' }] }
    const frame = body([user('task'), reasoning, text, call('1'), output('1')])
    expect(stabilizeFullReplay(frame, 'chat-completions')).toBe(frame)
  })

  it('does not touch incremental continuations', () => {
    const frame = body([output('1')], { previous_response_id: 'resp_1' })
    expect(stabilizeFullReplay(frame, 'chat-completions')).toBe(frame)
  })

  it.each(['responses', 'compatible-responses', 'messages'] as const)('does not touch %s routes', api => {
    const frame = body([user('task'), reasoning, call('1'), output('1')])
    expect(stabilizeFullReplay(frame, api)).toBe(frame)
  })

  it('leaves malformed or non-replay frames untouched', () => {
    expect(stabilizeFullReplay('not json', 'chat-completions')).toBe('not json')
    const frame = body([], { previous_response_id: 'resp_1' })
    expect(stabilizeFullReplay(frame, 'chat-completions')).toBe(frame)
  })
})
