import type { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import type { Session } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { z } from 'zod'
import { mountSessions } from './sessions.ts'

const identity = z.object({ mode: z.enum(['continuable', 'one-shot']), seq: z.number() }).nullable()

// Use the real registries and session log. Supply only the projection owned
// by the optional subagent plugin, without starting an agent loop.
export async function mountAgents(ctx: Context) {
  await mountSessions(ctx)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.sessionProjections.register({
    key: 'subagent',
    stateVersion: 2,
    stateSchema: identity,
    init: () => null,
    apply: (previous: z.infer<typeof identity>, event: { type: string; data: { mode: string }; seq: number }) =>
      event.type === 'subagent/descriptor' ? { mode: event.data.mode, seq: event.seq } : previous,
    wire: { viewSchema: identity, view: (value: z.infer<typeof identity>) => value },
  } as never)
  await ctx.plugin(AgentRegistry)
  if (!ctx.get('agents')) throw new Error('Agent registry did not activate')
}

export function appendDescriptor(session: Session, mode = 'continuable') {
  return session.append('subagent/descriptor' as never, { version: 3, provider: 'local', label: 'fixture', mode } as never)
}
