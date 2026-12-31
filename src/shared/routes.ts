import { parseAccountPoolStatus, parseRef, parseSessionId, type AccountPoolStatus, type GoAccountSwitch } from './accounts.ts'

export type RouteMode = 'auto' | 'lock' | 'follow'
export interface RouteRule {
  mode: RouteMode
  children: boolean
  ref?: string
}

export interface RouteControl {
  mode: RouteMode
  children: boolean
  inheritedFrom?: string
  unavailable?: boolean
}

function modeOf(value: unknown): RouteMode {
  if (value !== 'auto' && value !== 'lock' && value !== 'follow') throw new Error('Invalid route mode')
  return value
}

export function parseRouteRule(value: unknown): RouteRule {
  const rule = value as RouteRule
  const mode = modeOf(rule?.mode)
  if (typeof rule.children !== 'boolean' || (mode === 'lock') !== (rule.ref !== undefined)
    || Object.keys(rule).some(key => !['mode', 'children', 'ref'].includes(key))) throw new Error('Invalid route rule')
  return { mode, children: rule.children, ...(mode === 'lock' && { ref: parseRef(rule.ref) }) }
}

function parseControl(control: RouteControl): RouteControl {
  const mode = modeOf(control?.mode)
  if (typeof control.children !== 'boolean' || control.unavailable !== undefined && control.unavailable !== true) {
    throw new Error('Invalid route control')
  }
  return { mode, children: control.children,
    ...(control.inheritedFrom !== undefined && { inheritedFrom: parseSessionId(control.inheritedFrom) }),
    ...(control.unavailable && { unavailable: true }),
  }
}

const sources = ['lock', 'follow', 'manual', 'restored', 'balanced', 'free', 'quota', 'credential', 'rate-limit'] as const
export type RouteSource = typeof sources[number]
export interface RouteAttempt {
  ref: string
  model: string
  reason: RouteSource
}

export interface RouteSession {
  id: string
  title?: string
  parent?: string
  preferred?: string
  control?: RouteControl
  active: RouteAttempt[]
  last?: RouteAttempt
}

export interface RouteChange extends Omit<GoAccountSwitch, 'reason'> {
  id: string
  reason: GoAccountSwitch['reason'] | 'manual'
}

export interface RouteSnapshot {
  pool: AccountPoolStatus
  sessions: RouteSession[]
  changes: RouteChange[]
}

function attempt(value: RouteAttempt): RouteAttempt {
  if (!value || !sources.includes(value.reason)) throw new Error('Invalid route reason')
  return { ref: parseRef(value.ref), model: parseSessionId(value.model), reason: value.reason }
}

export function parseRoutes(value: unknown): RouteSnapshot {
  const data = value as RouteSnapshot
  if (!Array.isArray(data?.sessions) || !Array.isArray(data.changes) || data.changes.length > 50) {
    throw new Error('Invalid route snapshot')
  }
  return {
    pool: parseAccountPoolStatus(data.pool),
    sessions: data.sessions.map(row => {
      if (!Array.isArray(row?.active)) throw new Error('Invalid route activity')
      return {
        id: parseSessionId(row.id),
        ...(row.parent !== undefined && { parent: parseSessionId(row.parent) }),
        ...(row.title !== undefined && { title: parseSessionId(row.title) }),
        ...(row.preferred !== undefined && { preferred: parseRef(row.preferred) }),
        ...(row.control !== undefined && { control: parseControl(row.control) }),
        active: row.active.map(attempt), ...(row.last !== undefined && { last: attempt(row.last) }),
      }
    }),
    changes: data.changes.map(row => {
      if (!['manual', 'quota', 'credential', 'rate-limit'].includes(row?.reason)
        || !Number.isSafeInteger(row.at) || row.at < 0 || row.at > 8_640_000_000_000_000) {
        throw new Error('Invalid route change')
      }
      return { id: parseSessionId(row.id), fromRef: parseRef(row.fromRef), toRef: parseRef(row.toRef), at: row.at, reason: row.reason }
    }),
  }
}
