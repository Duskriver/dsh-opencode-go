/** DSH Go's v1 read-only quota panel. The optional bridge owns rendering. */
import type { Context } from '@deepseek-ai/cordis'
import { remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import type { GoUsageService } from './accounts.ts'
import type { GoUsage } from './contracts.ts'

const copy = {
  zh: {
    account: '默认账号额度',
    rolling: '5 小时', weekly: '本周', monthly: '本月',
    resets: '重置时间', checked: '查询时间', limited: '已限流', exhausted: '已用完',
    loading: '正在读取额度…', refresh: '刷新',
    unconfigured: '请先在 OpenCode Go 插件设置中配置 API Key。',
    unavailable: '暂时无法读取额度，请刷新重试。',
  },
  en: {
    account: 'Default account quota',
    rolling: '5 hours', weekly: 'Weekly', monthly: 'Monthly',
    resets: 'Resets', checked: 'Checked', limited: 'Rate limited', exhausted: 'Exhausted',
    loading: 'Reading quota…', refresh: 'Refresh',
    unconfigured: 'Set an API key in OpenCode Go plugin settings first.',
    unavailable: 'Quota is unavailable. Refresh to try again.',
  },
}

type Locale = keyof typeof copy
const language = (locale?: string): Locale => /^zh(?:[-_]|$)/i.test(locale ?? '') ? 'zh' : 'en'

interface QuotaRow {
  title: string
  subtitle?: string
  trailing?: string
  tone?: 'bad' | 'warn' | 'muted'
}

const quotaView = (locale: Locale) => ({
  type: 'stack',
  children: [
    { type: 'text', text: copy[locale].account },
    { type: 'list', items: { $: 'data.rows' } },
    { type: 'actions', items: [{ label: copy[locale].refresh, action: 'refresh', icon: 'refresh' }] },
  ],
})

type ViewCaps = { locale?: string }
interface DshGoBridge {
  panel(id: string, panel: {
    view(scope: unknown, caps: ViewCaps): ReturnType<typeof quotaView>
    data(scope: unknown, emit: (data: { rows: QuotaRow[] }) => void, caps: ViewCaps): () => void
    actions: {
      refresh(scope: unknown, event: ViewCaps): {
        pending: { label: string; timeoutMs: number }
        result: (signal: AbortSignal) => Promise<{ patch: { rows: QuotaRow[] } } | undefined>
      }
    }
  }): void
}

function quotaRows(usage: GoUsage, locale: Locale): QuotaRow[] {
  const text = copy[locale]
  const date = new Intl.DateTimeFormat(locale, {
    timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short',
  })
  const rows = (['rolling', 'weekly', 'monthly'] as const).map((key): QuotaRow => {
    const window = usage[key]
    const limited = window.status === 'rate-limited'
    const exhausted = window.percent >= 100
    const reset = `${text.resets} ${date.format(new Date(window.resetsAt))}`
    const status = limited ? text.limited : exhausted ? text.exhausted : ''
    return {
      title: text[key],
      subtitle: status ? `${status} · ${reset}` : reset,
      trailing: `${window.percent}%`,
      ...(status ? { tone: 'bad' } : {}),
    }
  })
  rows.push({ title: text.checked, subtitle: date.format(new Date()), tone: 'muted' })
  return rows
}

async function readRows(usage: GoUsageService, locale: Locale): Promise<QuotaRow[]> {
  try {
    return quotaRows(await usage.read(), locale)
  } catch (error: unknown) {
    const failure = remoteErrorOf(error)
    const missing = failure?.code === 'opencode-go/usage-unavailable' && failure.details.missingCredential
    const text = copy[locale]
    return [{ title: missing ? text.unconfigured : text.unavailable, tone: 'warn' }]
  }
}

export function installDshGoQuotaPanel(ctx: Context): void {
  ctx.inject(['dshGo', 'opencodeGoUsage'], ready => {
    const bridge: DshGoBridge = ready.get('dshGo')
    const usage: GoUsageService = ready.get('opencodeGoUsage')
    bridge.panel('go-quota', {
      view: (_scope, caps) => quotaView(language(caps?.locale)),
      data: (_scope, emit, caps) => {
        const locale = language(caps?.locale)
        const text = copy[locale]
        let closed = false
        emit({ rows: [{ title: text.loading }] })
        void readRows(usage, locale).then(rows => {
          if (!closed) emit({ rows })
        })
        return () => { closed = true }
      },
      actions: {
        refresh: (_scope, event) => {
          const locale = language(event.locale)
          return {
            pending: { label: copy[locale].loading, timeoutMs: 15_000 },
            result: async signal => {
              if (signal.aborted) return
              const rows = await readRows(usage, locale)
              if (!signal.aborted) return { patch: { rows } }
            },
          }
        },
      },
    })
  })
}
