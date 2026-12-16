// Image-only adaptation of OpenCode Core's session/model-request and media-limit (MIT).
import type { OpencodeGoConfig } from '../../shared/contracts.ts'
import type { DirectoryModel } from './directory.ts'

interface Window { trigger: number; target: number }
interface Limits { count?: number; bytes?: Window }
export type ImageRejection = { kind: 'count'; detail: string } | { kind: 'bytes' }

export type ImageTransport = OpencodeGoConfig['transport']
const MiB = 1024 * 1024
// These are inline image budgets. Leave room under Go's 32/64 MiB wire
// limits for the prompt, tools, request metadata and image placeholders.
const budgets = {
  websocket: { trigger: 25 * MiB, target: 15 * MiB },
  http: { trigger: 50 * MiB, target: 30 * MiB },
} satisfies Record<ImageTransport, Window>

// All budgets see the same retained suffix. Replaying a longer transcript
// must never bring back an image dropped at an earlier crossing.
export function retainedImages(sizes: readonly number[], transport: ImageTransport, limits: Limits = {}) {
  const budget = budgets[transport]
  const maxCount = limits.count ?? Infinity
  const targetCount = maxCount <= 1 ? maxCount : Math.floor(maxCount * 0.75)
  let cut = 0, bytes = 0
  for (let i = 0; i < sizes.length; i++) {
    bytes += sizes[i]
    const countTarget = i + 1 - cut > maxCount ? targetCount : Infinity
    let byteTarget = bytes > budget.trigger ? budget.target : Infinity
    if (limits.bytes && bytes > limits.bytes.trigger) byteTarget = Math.min(byteTarget, limits.bytes.target)
    while (bytes > byteTarget || i + 1 - cut > countTarget) bytes -= sizes[cut++]
  }
  return { cut, count: sizes.length - cut, bytes }
}

// Only a number explicitly tied to an image count can constrain other
// sessions. A gateway may mention MB, pixels or other limits in the same error.
function imageCount(detail: string) {
  const text = detail.toLowerCase().replace(/\s+/g, ' ')
  const scoped = /\b(?:new images?|turns?|messages?|conversations?|sessions?)\b/.test(text)
    || /\bper (?!request\b|prompt\b|image\b)/.test(text)
  const raw = /\b(?:at most|max(?:imum)?(?: of)?|limit of|may include) (one|\d+) (?:new )?images?\b(?! (?:pixels?|tokens?|bytes?))/.exec(text)?.[1]
    ?? /\b(?:max(?:imum)?(?: allowed)? (?:number of images|image count|images)|image count limit)(?: for model \S+)?(?: is| of)? *[:(]? *(\d+)\b/.exec(text)?.[1]
    ?? (scoped ? /\blimit of (\d+) per\b/.exec(text)?.[1] : undefined)
  const count = raw === 'one' ? 1 : Number(raw)
  return { count: Number.isSafeInteger(count) && count > 0 ? count : undefined, scoped }
}

function remember<K, V>(map: Map<K, V>, key: K, value: V) {
  map.delete(key)
  map.set(key, value)
  if (map.size > 512) map.delete(map.keys().next().value!)
}

export class ImageLimits {
  private routes = new Map<string, number>()
  private sessions = new Map<string, Map<string, Limits>>()

  clearSession(session: string) { this.sessions.delete(session) }

  forRequest(session: string, model: Pick<DirectoryModel, 'baseURL' | 'api' | 'id'>, transport: ImageTransport) {
    const key = JSON.stringify([model.baseURL, model.api, model.id, transport])
    let routes: Map<string, Limits> | undefined
    let pending: Limits = {}
    let scopedCount: number | undefined
    const inferred = (): Limits => {
      const local = this.sessions.get(session)?.get(key)
      const count = Math.min(local?.count ?? Infinity, pending.count ?? Infinity)
      const bytes = pending.bytes && pending.bytes.trigger < (local?.bytes?.trigger ?? Infinity) ? pending.bytes : local?.bytes
      return { count: Number.isFinite(count) ? count : undefined, bytes }
    }
    const bounds = (): Limits => {
      const local = inferred()
      const count = Math.min(this.routes.get(key) ?? Infinity, local.count ?? Infinity, scopedCount ?? Infinity)
      return { count: Number.isFinite(count) ? count : undefined, bytes: local.bytes }
    }
    // Capture the session map on first recovery. Compaction or session close
    // detaches it, so a late success cannot restore stale limits.
    const stage = (change: Limits) => {
      if (!routes) {
        routes = this.sessions.get(session) ?? new Map<string, Limits>()
        remember(this.sessions, session, routes)
      }
      pending = { ...pending, ...change }
    }
    const commit = () => {
      scopedCount = undefined
      if (routes && routes === this.sessions.get(session)) remember(routes, key, inferred())
      routes = undefined
      pending = {}
    }
    const recover = (failure: ImageRejection, sent: ReturnType<typeof retainedImages>) => {
      if (!sent.count) return false
      const previous = bounds()
      if (failure.kind === 'bytes') {
        if (!sent.bytes) return false
        const trigger = Math.min(previous.bytes?.trigger ?? Infinity, sent.bytes) - 1
        if (trigger < 0) return false
        stage({ bytes: { trigger, target: Math.floor(trigger / 2) } })
        return true
      }
      if (/\b(?:too_many_)?(?:pdfs?|videos?|audios?)\b/i.test(failure.detail) && !/images?/i.test(failure.detail)) return false
      const { count: max, scoped } = imageCount(failure.detail)
      const prev = previous.count ?? Infinity
      if (prev < sent.count && (max === undefined || max >= prev)) return true
      if (max !== undefined && max < sent.count && max < prev) {
        if (scoped) scopedCount = max
        else remember(this.routes, key, max)
        return true
      }
      if (sent.count <= 1) return false
      const reduced = Math.floor(sent.count / 2)
      if (scoped) scopedCount = reduced
      else stage({ count: reduced })
      return true
    }
    return { transport, bounds, recover, commit }
  }
}

export type RequestLimits = ReturnType<ImageLimits['forRequest']>
