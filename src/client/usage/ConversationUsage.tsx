import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { ModelDirectory } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import { attachReasoningMemory } from '../models/reasoning-selection.ts'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { useLayoutEffect, useRef, useState } from 'react'
import { enabledAccounts, type GoSessionAccount, type OpencodeGoSettings } from '../../shared/contracts.ts'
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

  function ConversationUsage({ sessionId, selectionDirectory, ...props }: UsagePillProps & {
    sessionId: string; selectionDirectory?: ModelDirectory
  }) {
    const version = useRef(0)
    const [snapshot, setSnapshot] = useState<Conversation>()
    const config = useSettingsSnapshot(settings)
    const active = config.status === 'ready' && config.value?.enabled !== false
    useLayoutEffect(() => {
      if (active && selectionDirectory) return attachReasoningMemory(selectionDirectory)
    }, [active, selectionDirectory])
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

    const select = async (ref: string): Promise<boolean> => {
      const current = settings.getSnapshot()
      if (!current.writable || !enabledAccounts(current.value ?? {}).some(account => account.apiKeyEnv === ref)) return false
      const request = ++version.current
      try { return await sessions.select(sessionId, ref) && request === version.current }
      catch { return false }
    }
    const account = snapshot?.id === sessionId ? snapshot.account : undefined
    return <UsagePill {...props} sessionId={sessionId} sessionAccount={account} selectAccount={select} />
  }
  return { activeConversation, ConversationUsage }
}
