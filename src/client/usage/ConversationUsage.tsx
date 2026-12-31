import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { useLayoutEffect, useRef, useState } from 'react'
import { accountModeOf, supportsSmartRouting, visibleAccounts, enabledAccounts, type GoSessionAccount, type OpencodeGoSettings } from '../../shared/contracts.ts'
import type { createSessionRemote } from '../remotes.ts'
import { useSettingsSnapshot } from './usage-shared.tsx'
import { UsagePill, type UsagePillProps } from './UsagePill.tsx'

interface Conversation {
  id: string
  account?: GoSessionAccount
}

export function createConversationUsage(sessions: ReturnType<typeof createSessionRemote>, settings: ConfigForm<OpencodeGoSettings>) {
  const activeConversation = createSnapshotStore<Conversation | undefined>(undefined, { flush: 'sync' })
  const mountedComposers = new Map<object, Conversation>()
  const publishConversation = () => activeConversation.set([...mountedComposers.values()].at(-1))

  function ConversationUsage({ sessionId, ...props }: UsagePillProps & { sessionId: string }) {
    const version = useRef(0)
    const [snapshot, setSnapshot] = useState<Conversation>()
    const config = useSettingsSnapshot(settings)
    const follow = config.status === 'ready' && config.value?.enabled !== false
      && (config.value?.usageDisplay !== 'off' || config.value.showSidebarQuota === true || config.value.showComposerUsage !== false)
    useLayoutEffect(() => {
      const token = {}
      const update = (account?: GoSessionAccount) => {
        const next = { id: sessionId, account }
        mountedComposers.set(token, next)
        setSnapshot(next)
        publishConversation()
      }
      update()
      const stop = follow ? sessions.follow(sessionId, update) : undefined
      return () => {
        version.current++
        stop?.()
        mountedComposers.delete(token)
        publishConversation()
      }
    }, [sessionId, follow])

    const cfg = config.value ?? {}
    const single = accountModeOf(cfg) === 'single'
    const writable = config.writable && config.status === 'ready'
    const canEnableSmart = single && writable && supportsSmartRouting(cfg)
    const select = async (ref: string): Promise<boolean> => {
      const current = settings.getSnapshot()
      const cfg = current.value ?? {}
      if (single !== (accountModeOf(cfg) === 'single') || (single && !current.writable)) return false
      const accounts = single ? visibleAccounts(cfg) : enabledAccounts(cfg)
      if (!accounts.some(account => account.apiKeyEnv === ref)) return false
      const request = ++version.current
      try {
        const applied = await (single ? sessions.changeGlobal({ kind: 'select-single-account', ref }) : sessions.select(sessionId, ref))
        return applied && request === version.current
      } catch { return false }
    }
    const account = snapshot?.id === sessionId ? snapshot.account : undefined
    return <UsagePill {...props} sessionId={sessionId} sessionAccount={account}
      selectAccount={!single || writable ? select : undefined}
      enableSmartRouting={canEnableSmart ? () => sessions.changeGlobal({ kind: 'set-account-mode', mode: 'smart' }) : undefined} />
  }
  return { activeConversation, ConversationUsage }
}
