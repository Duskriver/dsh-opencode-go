import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ModelDirectoryState } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type { OpencodeGoSettings } from '../../src/shared/contracts.ts'
import { createSessionRemote } from '../../src/client/remotes.ts'
import { createConversationUsage } from '../../src/client/usage/ConversationUsage.tsx'
import { createConfigForm, testUsageStore } from '../support/client.ts'
import { sessionTransport } from '../support/session-stream.ts'

afterEach(cleanup)

function composer(mounted = Promise.resolve()) {
  const host = sessionTransport()
  const execute = vi.fn(async () => ({ ok: true, value: 'applied' }))
  const remote = { $stream: host.$stream, opencodeGoAccounts: { ...host.accounts, execute } }
  const settings = createConfigForm<OpencodeGoSettings>({
    usageDisplay: 'off', showSidebarQuota: true, showComposerUsage: false,
    accounts: [{ id: 'a', name: 'One', apiKeyEnv: 'ACCOUNT_A' }, { id: 'b', name: 'Two', apiKeyEnv: 'ACCOUNT_B' }],
  })
  const sessions = createSessionRemote({ remote } as never, mounted)
  const { activeConversation, ConversationUsage } = createConversationUsage(sessions, settings.form)
  const directory = createSnapshotStore<ModelDirectoryState>({
    current: null, routable: false, groups: [], failures: [], status: 'ready', error: null,
  })
  const readUsage = vi.fn()
  const props = { settings: settings.form, directory, usageStore: testUsageStore(readUsage), t: String }
  const app = (id: string) => <ConversationUsage {...props} sessionId={id} />
  return { host, app, settings, sessions, execute, current: activeConversation.getSnapshot, readUsage }
}

it('follows snapshots with only the sidebar enabled, including notice removal, without polling', async () => {
  vi.useFakeTimers()
  const { host, current, app, settings, readUsage } = composer()
  const view = render(app('chat'))
  await act(async () => {})
  expect(current()).toEqual({ id: 'chat', account: { ref: 'ACCOUNT_A' } })
  const notice = { fromRef: 'ACCOUNT_A', toRef: 'ACCOUNT_B', at: 1234, reason: 'rate-limit' } as const
  await act(async () => host.publish('chat', { ref: 'ACCOUNT_A', notice }))
  expect(current()?.account).toEqual({ ref: 'ACCOUNT_A', notice })
  await act(async () => host.publish('chat', { ref: 'ACCOUNT_B' }))
  expect(current()?.account).toEqual({ ref: 'ACCOUNT_B' })
  await act(async () => vi.advanceTimersByTimeAsync(30_000))
  expect(host.accounts.followSession).toHaveBeenCalledOnce()
  expect(readUsage).not.toHaveBeenCalled()
  await act(async () => settings.publish({ value: { ...settings.form.getSnapshot().value!, showSidebarQuota: false } }))
  expect(host.open.size).toBe(0)
  await act(async () => settings.publish({ value: { ...settings.form.getSnapshot().value!, showComposerUsage: true } }))
  expect(current()?.account).toEqual({ ref: 'ACCOUNT_B' })
  view.unmount()
  expect(current()).toBeUndefined()
  expect(host.open.size).toBe(0)
})

it('waits for mount and cancels retired sessions even before the stream opened', async () => {
  const pending = Promise.withResolvers<void>()
  const { host, current, app } = composer(pending.promise)
  const view = render(app('one'))
  await act(async () => view.rerender(app('two')))
  expect(host.open.size).toBe(0)
  await act(async () => pending.resolve())
  expect(host.accounts.followSession).toHaveBeenCalledExactlyOnceWith('two', expect.anything())
  const previous = [...host.open.keys()][0]!
  await act(async () => view.rerender(app('three')))
  expect(previous.aborted).toBe(true)
  await act(async () => host.publish('two', { ref: 'ACCOUNT_B' }))
  expect(current()).toEqual({ id: 'three', account: { ref: 'ACCOUNT_A' } })
  expect(host.open.size).toBe(1)
  view.unmount()
  expect(host.open.size).toBe(0)
})

it('resumes from a fresh baseline after losing the carrier and stops waiting on unmount', async () => {
  const { host, current, app } = composer()
  const view = render(app('one'))
  await act(async () => {})
  await act(async () => host.disconnect())
  host.publish('one', { ref: 'ACCOUNT_B' })
  expect(host.accounts.followSession).toHaveBeenCalledOnce()
  await act(async () => host.reconnect())
  expect(host.accounts.followSession).toHaveBeenCalledTimes(2)
  expect(current()?.account).toEqual({ ref: 'ACCOUNT_B' })
  await act(async () => host.disconnect())
  view.unmount()
  await act(async () => host.reconnect())
  expect(host.accounts.followSession).toHaveBeenCalledTimes(2)
})

it.each(['bad-notice', 'bad-ref', 'rejected'])('fails closed on %s without accepting or retrying a bad frame', async reason => {
  const { host, current, app } = composer()
  const view = render(app('one'))
  await act(async () => {})
  await act(async () => {
    if (reason === 'rejected') host.disconnect(new Error('owner required'))
    else host.publish('one', reason === 'bad-ref' ? { ref: '' } : { ref: 'ACCOUNT_B', notice: {} as never })
  })
  expect(current()?.account).toBeUndefined()
  expect(host.open.size).toBe(0)
  await act(async () => host.reconnect())
  expect(host.accounts.followSession).toHaveBeenCalledOnce()
  view.unmount()
})

it('keeps the last mounted composer authoritative and restores the previous one on close', async () => {
  const { host, current, app } = composer()
  const one = render(app('one'))
  const two = render(app('two'))
  await act(async () => host.publish('one', { ref: 'ACCOUNT_B' }))
  expect(current()).toEqual({ id: 'two', account: { ref: 'ACCOUNT_A' } })
  two.unmount()
  expect(current()).toEqual({ id: 'one', account: { ref: 'ACCOUNT_B' } })
  one.unmount()
  expect(host.open.size).toBe(0)
})

it('does not let a late selection acknowledgement overwrite a newer Host snapshot', async () => {
  const { host, current, app, sessions } = composer()
  const ack = Promise.withResolvers<{ ok: true; value: { ref: string } }>()
  host.accounts.selectSession.mockReturnValueOnce(ack.promise)
  const view = render(app('one'))
  const selection = sessions.select('one', 'ACCOUNT_B')
  await act(async () => host.publish('one', { ref: 'ACCOUNT_B' }))
  await act(async () => host.publish('one', { ref: 'ACCOUNT_A' }))
  ack.resolve({ ok: true, value: { ref: 'ACCOUNT_B' } })
  await expect(selection).resolves.toBe(true)
  expect(current()?.account).toEqual({ ref: 'ACCOUNT_A' })
  host.accounts.selectSession.mockResolvedValueOnce({ ok: true, value: { ref: 'ACCOUNT_A' } })
  await expect(sessions.select('one', 'ACCOUNT_B')).resolves.toBe(false)
  view.unmount()
})

it('offers only manual selection when switching from a smart pool to Console without a selected account', async () => {
  const { app, settings } = composer()
  settings.publish({ status: 'ready', writable: true, value: {
    ...settings.form.getSnapshot().value!, usageDisplay: 'always', accountMode: 'smart', baseURL: 'https://opencode.ai/inference/v1',
  } })
  const view = render(app('chat-console'))
  await act(async () => {})
  fireEvent.click(screen.getByRole('button', { name: /usageTitle/ }))
  expect(screen.getByText('singleMissing')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'accountSwitchTitle' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'enableSmartRouting' })).toBeNull()
  view.unmount()
})

it('offers global selection and smart routing when a single account runs out of quota', async () => {
  const { host, app, settings, readUsage, execute } = composer()
  const limit = { status: 'rate-limited', percent: 100, resetsAt: new Date(Date.now() + 60_000).toISOString() }
  readUsage.mockResolvedValue({ rolling: limit, weekly: limit, monthly: limit })
  settings.publish({ status: 'ready', writable: true, value: {
    ...settings.form.getSnapshot().value!, usageDisplay: 'always', accountMode: 'single', singleAccountId: 'b',
  } })
  const view = render(app('chat-single'))
  await act(async () => {})
  fireEvent.click(screen.getByRole('button', { name: /usageTitle/ }))
  expect(screen.getByText('singleExhausted')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'accountSwitchTitle' }))
  expect(screen.getByText('singleSwitchHint')).toBeTruthy()
  await act(async () => { fireEvent.click(screen.getByRole('option', { name: /One/ })) })
  expect(execute).toHaveBeenCalledWith({ kind: 'select-single-account', ref: 'ACCOUNT_A' })
  expect(host.accounts.selectSession).not.toHaveBeenCalled()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'enableSmartRouting' })) })
  expect(execute).toHaveBeenLastCalledWith({ kind: 'set-account-mode', mode: 'smart' })
  view.unmount()
})

it('allows ConversationUsage session account selection when settings are read-only (writable: false)', async () => {
  const { host, app, settings, readUsage } = composer()
  readUsage.mockResolvedValue({
    rolling: { status: 'ok', percent: 10, resetsAt: '2026-12-01T00:00:00Z' },
    weekly: { status: 'ok', percent: 20, resetsAt: '2026-12-07T00:00:00Z' },
    monthly: { status: 'ok', percent: 30, resetsAt: '2026-12-31T00:00:00Z' },
  })
  settings.publish({
    status: 'ready', writable: false,
    value: {
      usageDisplay: 'always', showSidebarQuota: false, showComposerUsage: false,
      accounts: [{ id: 'a', name: 'One', apiKeyEnv: 'ACCOUNT_A' }, { id: 'b', name: 'Two', apiKeyEnv: 'ACCOUNT_B' }],
    },
  })
  const view = render(app('chat-ro'))
  await act(async () => {})
  fireEvent.click(screen.getByRole('button', { name: /usageTitle/ }))
  fireEvent.click(screen.getByRole('button', { name: /accountSwitchAction/ }))
  await act(async () => { fireEvent.click(screen.getByRole('option', { name: /Two/ })) })
  expect(host.accounts.selectSession).toHaveBeenCalledExactlyOnceWith('chat-ro', 'ACCOUNT_B')
  view.unmount()
})
