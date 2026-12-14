import type { Context } from '@deepseek-ai/cordis'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { createElement, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { accountsOf, type GoSessionAccount, type OpencodeGoSettings } from '../../shared/contracts.ts'
import { UsagePill, type UsagePillProps } from './UsagePill.tsx'

export function createConversationUsage(ready: Context, settings: ConfigForm<OpencodeGoSettings>) {
  const activeConversation = createSnapshotStore<{ id: string; account?: GoSessionAccount } | undefined>(undefined, { flush: 'sync' })
  const mountedComposers = new Map<object, { id: string; account?: GoSessionAccount }>()
  const publishConversation = () => activeConversation.set([...mountedComposers.values()].at(-1))
  let sessionRemote: Context['remote']['opencodeGoAccounts'] | undefined
  ready.inject(['remote.opencodeGoAccounts'], connected => {
    connected.effect(() => {
      const remote = connected.remote.opencodeGoAccounts
      sessionRemote = remote
      return () => { if (sessionRemote === remote) sessionRemote = undefined }
    })
  })

  function ConversationUsage({ sessionId, ...props }: UsagePillProps & { sessionId: string }) {
    const seat = useRef({})
    const version = useRef(0)
    const [snapshot, setSnapshot] = useState<{ id: string; account?: GoSessionAccount }>()
    const account = snapshot?.id === sessionId ? snapshot?.account : undefined
    useLayoutEffect(() => {
      const token = seat.current
      mountedComposers.set(token, { id: sessionId })
      publishConversation()
      return () => {
        mountedComposers.delete(token)
        publishConversation()
      }
    }, [sessionId])
    useLayoutEffect(() => {
      mountedComposers.set(seat.current, { id: sessionId, account })
      if ([...mountedComposers.keys()].at(-1) === seat.current) publishConversation()
    }, [sessionId, account])
    useEffect(() => {
      let disposed = false
      let pending = false
      const refresh = async () => {
        const remote = sessionRemote
        if (pending || document.visibilityState === 'hidden' || !remote?.readSession) return
        pending = true
        const requestVersion = version.current
        try {
          const result = await remote.readSession(sessionId)
          if (result.ok && !disposed && version.current === requestVersion) {
            setSnapshot(previous => previous?.id === sessionId && previous.account?.ref === result.value.ref
              && JSON.stringify(previous.account?.notice) === JSON.stringify(result.value.notice)
              ? previous : { id: sessionId, account: result.value })
          }
        } catch {}
        finally { pending = false }
      }
      void refresh()
      const timer = setInterval(() => { void refresh() }, 2500)
      const visible = () => { void refresh() }
      document.addEventListener('visibilitychange', visible)
      const unsubscribe = settings.subscribe(visible)
      return () => {
        disposed = true
        version.current++
        clearInterval(timer)
        unsubscribe()
        document.removeEventListener('visibilitychange', visible)
      }
    }, [sessionId])
    const select = async (ref: string): Promise<boolean> => {
      const config = settings.getSnapshot()
      if (!config.writable || !accountsOf(config.value ?? {}).some(account => account.apiKeyEnv === ref)) return false
      const remote = sessionRemote
      if (!remote?.selectSession) return props.selectAccount?.(ref) ?? false
      const requestVersion = ++version.current
      try {
        const result = await remote.selectSession(sessionId, ref)
        if (!result.ok || requestVersion !== version.current) return false
        version.current++
        setSnapshot({ id: sessionId, account: result.value })
        return true
      } catch { return false }
    }
    return createElement(UsagePill, { ...props, sessionId, sessionAccount: account, selectAccount: select })
  }
  return { activeConversation, ConversationUsage }
}
