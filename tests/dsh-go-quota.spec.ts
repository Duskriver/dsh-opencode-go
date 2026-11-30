import { Context } from '@deepseek-ai/cordis'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import manifest from '../package.json'
import { installDshGoQuotaPanel } from '../src/dsh-go-quota.ts'
import type { GoUsage } from '../src/contracts.ts'

interface Row {
  title: string
  subtitle?: string
  trailing?: string
}

type Data = { rows: Row[] }
interface Panel {
  view(scope: unknown, caps: { locale: string }): unknown
  data(scope: unknown, emit: (data: Data) => void, caps: { locale: string }): () => void
  actions: {
    refresh(scope: unknown, event: { locale: string }): {
      result(signal: AbortSignal): Promise<{ patch: Data } | undefined>
    }
  }
}

const limits = { status: 'ok', percent: 0, resetsAt: '2026-12-01T04:30:00Z' } as const
const quota: GoUsage = {
  rolling: limits,
  weekly: { ...limits, percent: 84, status: 'rate-limited' },
  monthly: { ...limits, percent: 100 },
  source: 'internal-source',
}

const contexts: Context[] = []
afterEach(async () => {
  for (const context of contexts.splice(0)) await context.fiber.dispose()
})

async function fixture() {
  const context = new Context()
  contexts.push(context)
  const read = vi.fn<() => Promise<GoUsage>>().mockResolvedValue(quota)
  const register = vi.fn<(id: string, panel: Panel) => void>()
  context.provide('opencodeGoUsage', { read })
  installDshGoQuotaPanel(context)
  expect(register).not.toHaveBeenCalled()
  expect(read).not.toHaveBeenCalled()
  context.provide('dshGo', { panel: register })
  await vi.waitFor(() => expect(register).toHaveBeenCalledOnce())
  return { read, id: register.mock.calls[0][0], panel: register.mock.calls[0][1] }
}

describe('DSH Go native quota page', () => {
  it('registers after the bridge arrives, then publishes a sanitized snapshot on open', async () => {
    const { read, id, panel } = await fixture()
    expect(manifest.dshGo.contributes.panels.map(item => item.id)).toEqual([id])
    expect(manifest.dshGo.contributes['composer.actions'].map(item => item.effect))
      .toEqual([{ type: 'open', page: `panel:${id}` }])
    expect(panel.view({}, { locale: 'zh-CN' })).toMatchObject({
      children: [{ text: '默认账号额度' }, { items: { $: 'data.rows' } }, { type: 'actions' }],
    })
    expect(read).not.toHaveBeenCalled()

    const emit = vi.fn<(data: Data) => void>()
    const close = panel.data({ sessionId: 'example' }, emit, { locale: 'zh-CN' })
    expect(emit).toHaveBeenCalledWith({ rows: [{ title: '正在读取额度…' }] })
    await vi.waitFor(() => expect(emit).toHaveBeenCalledTimes(2))
    expect(read).toHaveBeenCalledExactlyOnceWith()
    expect(emit.mock.lastCall?.[0]).toEqual({ rows: [
      { title: '5 小时', subtitle: expect.stringContaining('04:30'), trailing: '0%' },
      { title: '本周', subtitle: expect.stringContaining('已限流'), trailing: '84%', tone: 'bad' },
      { title: '本月', subtitle: expect.stringContaining('已用完'), trailing: '100%', tone: 'bad' },
      { title: '查询时间', subtitle: expect.any(String), tone: 'muted' },
    ] })
    close()
  })

  it('discards closed subscriptions and refreshes without exposing raw failures', async () => {
    const { read, panel } = await fixture()
    let finish!: (value: GoUsage) => void
    read.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    const emit = vi.fn()
    const close = panel.data({}, emit, { locale: 'en-US' })
    close()
    finish(quota)
    await Promise.resolve()
    await Promise.resolve()
    expect(emit).toHaveBeenCalledOnce()

    read.mockRejectedValueOnce(new RemoteError('opencode-go/usage-unavailable', 'credential details', {
      retryable: false, retainPrevious: false, missingCredential: true,
    }))
    read.mockRejectedValueOnce(new Error('private upstream response'))
    const refresh = () => panel.actions.refresh({}, { locale: 'en-US' }).result(new AbortController().signal)
    await expect(refresh()).resolves.toEqual({ patch: { rows: [
      { title: 'Set an API key in OpenCode Go plugin settings first.', tone: 'warn' },
    ] } })
    await expect(refresh()).resolves.toEqual({ patch: { rows: [
      { title: 'Quota is unavailable. Refresh to try again.', tone: 'warn' },
    ] } })
    await expect(refresh()).resolves.toMatchObject({ patch: { rows: [{ trailing: '0%' },
      { trailing: '84%' }, { trailing: '100%' }, { title: 'Checked' }] } })
    expect(read).toHaveBeenCalledTimes(4)
  })
})
