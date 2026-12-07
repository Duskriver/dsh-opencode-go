import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-session-projection'
import { isAgentLoopRequest, type GenerateOptions } from '@deepseek-ai/dsh-llm'
import { AsyncLocalStorage } from 'node:async_hooks'
import { PROVIDER_ID } from './catalog.ts'

type Session = Agent['session']
type OwnSequence = Parameters<Session['isOwnSeq']>[0]

interface SubagentProjectionReader {
  snapshot(session: Session, keys: readonly string[]): { values: { subagent?: { mode?: unknown; seq?: unknown } | null } }
}

export interface GoSubagentStep {
  agent: Agent
  turn: number
  step: number
  signal: AbortSignal
}

type PendingStep = GoSubagentStep & { unsubscribe(): void }

/** Correlate the proposed step with the actual request before the host copies its envelope. */
export function routeSubagentSteps(ctx: Context) {
  const pending = new Map<string, Set<PendingStep>>()
  const modelStep = new AsyncLocalStorage<GenerateOptions>()

  const clear = (entry: PendingStep) => {
    const entries = pending.get(entry.agent.id)
    if (!entries?.delete(entry)) return
    if (entries.size === 0) pending.delete(entry.agent.id)
    entry.unsubscribe()
  }
  const identities = installSubagentRouting(ctx, step => {
    const entries = pending.get(step.agent.id) ?? new Set<PendingStep>()
    for (const old of entries) {
      if (old.agent !== step.agent || old.turn !== step.turn || old.step !== step.step) clear(old)
      else if (old.signal === step.signal) return
    }
    const cancel = () => { clear(entry) }
    const entry = { ...step, unsubscribe: () => { step.signal.removeEventListener('abort', cancel) } }
    entries.add(entry)
    pending.set(step.agent.id, entries)
    step.signal.addEventListener('abort', cancel, { once: true })
  })

  ctx.on('session/event', (session, event) => {
    if (event.type !== 'step/end') return
    for (const entry of pending.get(session.id) ?? []) {
      if (entry.agent.session === session && entry.turn === event.data.turn && entry.step === event.data.step) clear(entry)
    }
  })
  ctx.on('agent/disposed', ({ agent }) => {
    for (const entry of pending.get(agent.id) ?? []) if (entry.agent === agent) clear(entry)
  })
  ctx.on('api-session/removed', sessionId => {
    for (const entry of pending.get(sessionId) ?? []) clear(entry)
  })
  ctx.effect(() => () => { for (const entries of pending.values()) for (const entry of entries) clear(entry) })
  ctx.on('llm/stream', (options, next) => {
    if (!options.sessionId || options.purpose || !isAgentLoopRequest(options)) return next()
    if (options.provider !== PROVIDER_ID) {
      for (const entry of pending.get(options.sessionId) ?? []) if (entry.signal === options.signal) clear(entry)
      return next()
    }
    return {
      [Symbol.asyncIterator]() {
        const iterator = modelStep.run(options, () => next()[Symbol.asyncIterator]())
        return {
          next: () => modelStep.run(options, () => iterator.next()),
          return: (value?: unknown) => modelStep.run(options, () => iterator.return
            ? iterator.return(value) : Promise.resolve({ done: true as const, value })),
          throw: (error?: unknown) => modelStep.run(options, () => {
            if (iterator.throw) return iterator.throw(error)
            return Promise.resolve(iterator.return?.()).then(() => { throw error })
          }),
        }
      },
    }
  })

  const isModelStep = (options: GenerateOptions): boolean => {
    const original = modelStep.getStore()
    return original !== undefined && original.sessionId === options.sessionId && original.signal === options.signal
      && options.provider === PROVIDER_ID && !options.purpose && !options.signal?.aborted
  }
  return {
    isFresh: (sessionId: string) => identities.has(sessionId),
    isModelStep,
    /** A model step also carrying the verified local-subagent identity for this exact stream. */
    isSubagentModelStep(options: GenerateOptions): boolean {
      if (!isModelStep(options)) return false
      const entry = [...(pending.get(String(options.sessionId)) ?? [])].find(candidate => candidate.signal === options.signal)
      return entry !== undefined && identities.matches(entry.agent)
    },
  }
}

/** Observe fresh local identities and the real model-step waterfall. */
export function installSubagentRouting(ctx: Context, onGoStep?: (step: GoSubagentStep) => void) {
  const fresh = new Map<string, Agent>()

  const isLocal = (agent: Agent): boolean => {
    const { parentSession } = agent.session.header
    const agents = ctx.get('agents')
    if (!parentSession || parentSession === agent.id || typeof agents?.get !== 'function' || agents.get(agent.id) !== agent) return false
    const parent = agents.get(parentSession)
    if (!parent) return false

    // DSH 0.2.2 creates its descriptor during setup. An ordinary fork can
    // inherit it, so the projection must point to the child's own event. When
    // the host exposes the projection contract it is authoritative; only a
    // host without it falls back to the older ownership predicate.
    const projections = ctx.get('sessionProjections') as SubagentProjectionReader | undefined
    if (typeof projections?.snapshot === 'function') {
      try {
        const identity = projections.snapshot(agent.session, ['subagent']).values?.subagent
        const seq = identity?.seq
        return identity?.mode === 'continuable' && typeof seq === 'number' && Number.isSafeInteger(seq) && seq >= 0
          && typeof agent.session.isOwnSeq === 'function' && agent.session.isOwnSeq(seq as OwnSequence)
      } catch { return false }
    }
    if (typeof agents.isOwnedBy === 'function') {
      try { return agents.isOwnedBy(agent.id, parent) } catch { return false }
    }
    return false
  }

  ctx.on('agent/created', ({ agent, source, signal }) => {
    if (source === 'startup' && !signal?.aborted && agent?.id && agent.session?.header?.origin === 'subagent') {
      // Recheck at the request boundary so a projection that materializes
      // after publication can still participate.
      fresh.set(agent.id, agent)
    }
    return undefined
  })
  ctx.on('agent/disposed', ({ agent }) => {
    if (fresh.get(agent.id) === agent) fresh.delete(agent.id)
  })
  ctx.on('api-session/removed', sessionId => { fresh.delete(sessionId) })
  if (onGoStep) ctx.on('agent/request', async (step, next) => {
    const request = await next()
    // Titles and compaction call the LLM without this model-step hook. On
    // 0.2.1 an outer waterfall listener can still change the proposed route.
    // Register only the verified local-subagent model step; account selection
    // happens synchronously at dispatch, where the pool is read.
    if (request.provider === PROVIDER_ID && !step.signal.aborted
      && fresh.get(step.agent.id) === step.agent && isLocal(step.agent)) onGoStep(step)
    return request
  })
  return {
    has: (sessionId: string) => { const agent = fresh.get(sessionId); return agent !== undefined && isLocal(agent) },
    matches: (agent: Agent) => fresh.get(agent.id) === agent && isLocal(agent),
  }
}
