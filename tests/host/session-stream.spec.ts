import { describe, expect, it, vi } from 'vitest'
import type { PeerScope } from '@deepseek-ai/dsh-typert-protocol'
import { GoAccountManager, GoAccountsService } from '../../src/host/accounts/index.ts'
import { parseSessionAccount, type GoAccountSwitch } from '../../src/shared/contracts.ts'
import { accountHarness, context, invokeRemote, mountRemotes } from '../support/host.ts'

const accounts = ['A', 'B', 'C'].map(ref => ({ id: ref, name: ref, apiKeyEnv: ref }))
const sessionId = 'watch'
const request = { namespace: 'opencodeGoAccounts', method: 'followSession', args: { sessionId } }
const initial = { accounts, apiKeyEnv: 'A' }

async function fixture() {
  const ctx = context()
  const host = accountHarness(initial)
  await mountRemotes(ctx)
  const service = await ctx.plugin(GoAccountsService, { manager: host.manager })
  const connection = new AbortController()
  const peer: PeerScope = {
    id: 'stream-owner' as PeerScope['id'], ctx, principal: { kind: 'owner' },
    signal: connection.signal, interactions: 'none', dispose: () => ctx.fiber.dispose(),
  }
  const open = async (signal?: AbortSignal) =>
    (await ctx.typertGateway.stream({ ...request, peer, signal }))[Symbol.asyncIterator]()
  return { ctx, host, service, peer, connection, open }
}

describe('post-commit session snapshots', () => {
  it('keeps the connection-close hook separate and publishes committed state only to that session', () => {
    const closed = vi.fn()
    const config = accountHarness(initial).value()
    const manager = new GoAccountManager(() => config, { warn: vi.fn() }, undefined, closed)
    const received = vi.fn(snapshot => expect(manager.sessionAccount(sessionId)).toMatchObject(snapshot))
    const release = manager.watchSession(sessionId, received)
    const other = vi.fn()
    const stop = manager.watchSession('other', other)
    manager.selectSession(sessionId, 'B')
    expect(closed).toHaveBeenCalledExactlyOnceWith(sessionId)
    expect(received).toHaveBeenCalledExactlyOnceWith({ ref: 'B' })
    expect(other).not.toHaveBeenCalled()
    release()
    release()
    manager.selectSession(sessionId, 'C')
    expect(received).toHaveBeenCalledOnce()
    stop()
  })

  it('streams the baseline, a manual switch, borrowing, notice clearance, promotion and live refresh via the real Gateway', async () => {
    const { ctx, host, open } = await fixture()
    const stream = await open()
    const expectFrame = async (expected: object) => {
      const frame = await stream.next()
      expect(frame).toEqual({ done: false, value: expected })
      expect(parseSessionAccount(frame.value)).toEqual(expected)
    }
    await expectFrame({ ref: 'A' })
    await invokeRemote(ctx, { ...request, method: 'selectSession', args: { sessionId, ref: 'B' } })
    await expectFrame({ ref: 'B' })
    const settle = (seq: number, notice?: GoAccountSwitch) => {
      const { revision } = host.manager.bindPoolSession(sessionId)
      host.manager.settle({ sessionId, sessionRevision: revision, generation: host.manager.capture(), seq, config: host.value(),
        ref: notice?.toRef ?? 'B', notice })
    }
    const borrowed = { at: 12, fromRef: 'B', toRef: 'C', reason: 'rate-limit' as const }
    settle(1, borrowed)
    await expectFrame({ ref: 'B', notice: borrowed })
    settle(2)
    await expectFrame({ ref: 'B' })
    const promoted = { ...borrowed, reason: 'quota' as const }
    settle(3, promoted)
    await expectFrame({ ref: 'C', notice: promoted })
    host.manager.credentialChanged()
    await expectFrame({ ref: 'C' })
    host.externalEdit({ apiKeyEnv: 'B', accounts: accounts.slice(0, 2) })
    await expectFrame({ ref: 'B' })
    await stream.return!()
  })

  it('limits a slow consumer to the latest snapshot and reopens with current state', async () => {
    const { host, open } = await fixture()
    const stream = await open()
    expect((await stream.next()).value).toEqual({ ref: 'A' })
    for (const ref of ['B', 'A', 'B', 'C']) host.manager.selectSession(sessionId, ref)
    expect((await stream.next()).value).toEqual({ ref: 'C' })
    await stream.return!()
    host.manager.selectSession(sessionId, 'B')
    const reopened = await open()
    expect((await reopened.next()).value).toEqual({ ref: 'B' })
    await reopened.return!()
  })

  it.each(['carrier', 'peer', 'return', 'service'] as const)('releases a listener when closed by %s', async source => {
    const { host, open, connection, service } = await fixture()
    const original = host.manager.watchSession.bind(host.manager)
    const released = vi.fn()
    vi.spyOn(host.manager, 'watchSession').mockImplementation((key, listener) => {
      const close = original(key, listener)
      return () => { close(); released() }
    })
    const carrier = new AbortController()
    const stream = await open(carrier.signal)
    await stream.next()
    if (source === 'return') await stream.return!()
    else {
      const pending = stream.next()
      if (source === 'service') {
        await service.dispose()
        expect((await pending).done).toBe(true)
      } else {
        ;(source === 'peer' ? connection : carrier).abort()
        await expect(pending).rejects.toThrow()
      }
    }
    expect(released).toHaveBeenCalledOnce()
  })

  it('requires the host owner before any account command enters the write queue', async () => {
    const { ctx, host, peer } = await fixture()
    const execute = vi.spyOn(host.manager, 'execute')
    vi.spyOn(ctx.remoteAccess, 'decide').mockReturnValue({ kind: 'allow' })
    await expect(ctx.typertGateway.invoke({
      namespace: 'opencodeGoAccounts', method: 'execute', args: { command: { kind: 'set-account-enabled', ref: 'A', value: false } },
      peer: { ...peer, principal: { kind: 'guest' } as never },
    })).rejects.toThrow(/owner/)
    expect(execute).not.toHaveBeenCalled()
    expect(host.settings.mutate).not.toHaveBeenCalled()
  })

  it('checks the session ID and owner before attaching any listener', async () => {
    const { ctx, host, peer } = await fixture()
    const subscribed = vi.spyOn(host.manager, 'watchSession')
    await expect(ctx.typertGateway.stream({ ...request, peer, args: { sessionId: '' } })).rejects.toThrow()
    vi.spyOn(ctx.remoteAccess, 'decide').mockReturnValue({ kind: 'allow' })
    await expect(ctx.typertGateway.stream({ ...request, peer: { ...peer, principal: { kind: 'guest' } as never } }))
      .rejects.toThrow(/owner/)
    expect(subscribed).not.toHaveBeenCalled()
  })
})

it.each(['readRoutes', 'resetSession', 'setRouteRule'])('requires owner access for %s', async method => {
  const { ctx, peer } = await fixture()
  vi.spyOn(ctx.remoteAccess, 'decide').mockReturnValue({ kind: 'allow' })
  await expect(ctx.typertGateway.invoke({
    namespace: 'opencodeGoAccounts', method, args: method === 'setRouteRule'
      ? { sessionId, rule: { mode: 'lock', ref: 'A', children: true } } : method === 'resetSession' ? { sessionId } : {},
    peer: { ...peer, principal: { kind: 'guest' } as never },
  })).rejects.toThrow(/owner/)
})
