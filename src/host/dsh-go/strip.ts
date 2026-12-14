import { accountsOf, type GoUsage, type OpencodeGoConfig } from '../../shared/contracts.ts'
import { COPY, quotaTone, stripStatus, stripText, type Locale, type StripData } from './shared.ts'

export interface QuotaCache {
  usage?: GoUsage
  at: number
  failure?: 'missing' | 'unavailable'
}

export function stripPayload(
  cfg: OpencodeGoConfig, ref: string, cached: QuotaCache | undefined, locale: Locale,
): StripData {
  const t = COPY[locale]
  if (!cfg.showComposerQuota) return { text: null }
  const accounts = accountsOf(cfg)
  if (accounts.length === 0) return { text: t.stripNoKey, tone: 'warn' }
  if (accounts.every(row => row.enabled === false)) return { text: t.poolDisabled, tone: 'warn' }
  const account = accounts.find(entry => entry.apiKeyEnv === ref)?.name?.trim() || t.defaultAccount
  if (cached?.usage) {
    const tone = cached.failure ? 'warn' : quotaTone(cached.usage)
    return { text: stripText(cached.usage, locale, account), ...(tone ? { tone } : {}) }
  }
  if (cached?.failure === 'missing') return { text: stripStatus(account, t.stripNoKey), tone: 'warn' }
  if (cached?.failure === 'unavailable') return { text: stripStatus(account, t.stripUnavailable), tone: 'warn' }
  return { text: stripStatus(account, t.stripLoading) }
}
