import type { Context } from '@deepseek-ai/cordis'
import type { Session, SessionHeaderMeta, SessionId } from '@deepseek-ai/dsh-session'
import type { SessionData, SessionDataCreateOptions } from '@deepseek-ai/dsh-session-data'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionStore, { Session as StoredSession } from '@deepseek-ai/dsh-session-store'

export async function mountSessions(ctx: Context) {
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionStore)
}

type Options = SessionDataCreateOptions & { meta?: SessionHeaderMeta }

export async function prepareSession(ctx: Context, id: SessionId | SessionData, { meta, ...options }: Options = {}) {
  const data = typeof id === 'string' ? await ctx.sessionData.create(id, meta, options) : id
  ctx.effect(() => () => data.close())
  const session = ctx.sessions.prepare(data, { mode: 'create' })
  await data.flush()
  return session
}

export async function createSession(ctx: Context, id: SessionId | SessionData, options?: Options) {
  const session = await prepareSession(ctx, id, options)
  ctx.sessions.enter(session)
  ctx.sessions.announce(session)
  return session
}

export async function restoreSession(ctx: Context, source: Session) {
  const saved = JSON.parse(JSON.stringify({
    header: source.header, seed: await source.readEvents(), inheritedEventCount: source.inheritedEventCount,
  }))
  const data = await ctx.sessionData.create(saved.header, { seed: saved.seed, inheritedEventCount: saved.inheritedEventCount })
  ctx.effect(() => () => data.close())
  return StoredSession.fromData(data, { mode: 'restore' })
}
