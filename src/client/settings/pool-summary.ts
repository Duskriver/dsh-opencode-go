import type { Translate } from '../i18n/index.ts'
import type { GoAccountsState } from './account-status.ts'

export function poolSummary(state: GoAccountsState, t: Translate) {
  const pool = state.pool
  const available = pool?.eligibleRefs.filter(ref => !pool.coolingRefs?.includes(ref)).length
  const hintKey = state.balanceOnly ? 'usageBalanceHint' : state.mode === 'single' ? 'singleHint' : 'poolHint'
  if (state.mode === 'single') {
    const selected = state.entries.find(row => row.apiKeyEnv === state.activeRef)
    const statusKey = selected || !state.entries.length ? hintKey : 'singleMissing'
    return {
      enabled: !!selected, available, availability: t('modeSingle'),
      activity: selected?.name ?? t('singleChoose'),
      status: t(statusKey),
      isGenericHint: statusKey === 'poolHint' || statusKey === 'singleHint',
    }
  }
  const enabled = state.entries.some(entry => entry.enabled !== false)
  const statusKey = !enabled && state.entries.length ? 'poolPaused' : hintKey
  return {
    available, enabled,
    availability: available === undefined ? t('accountsStatusUnknown') : t('poolAvailability', { ready: available, total: state.entries.length }),
    status: t(statusKey),
    isGenericHint: statusKey === 'poolHint' || statusKey === 'singleHint',
    activity: pool?.loads ? t('poolLoad', {
      requests: pool.loads.reduce((sum, load) => sum + load.inFlight, 0),
      sessions: pool.loads.reduce((sum, load) => sum + load.sessions, 0),
    }) : t('accountsStatusUnknown'),
  }
}

export function rowStatus(state: GoAccountsState, index: number, t: Translate) {
  const row = state.entries[index]!
  const health = state.pool?.accounts[index]
  const load = state.pool?.loads?.[index]
  const cooldown = load?.cooldown
  const original = state.entries.find(entry => entry.apiKeyEnv === health?.duplicateOf)
  const activity = load && state.entries.length > 1 && (load.inFlight || load.sessions)
    ? t('poolLoad', { requests: load.inFlight, sessions: load.sessions }) : ''
  if (row.enabled === false) return { tone: 'muted', text: t('poolOff'), load: activity }
  if (original) return { tone: 'warning', text: t('poolDuplicate', { name: original.name }) }
  if (health?.state === 'unavailable' || row.configured === false) return { tone: 'error', text: t('keyMissing') }
  if (cooldown) {
    const key = cooldown.reason === 'rate-limit' ? 'poolCooling' : cooldown.reason === 'quota' ? 'poolQuota' : 'poolCredential'
    const seconds = Math.max(0, Math.ceil((cooldown.until - Date.now()) / 1000))
    return { tone: cooldown.reason === 'credential' ? 'error' : 'warning', text: t(key, { seconds }), load: activity }
  }
  if (row.failed && row.configured === undefined) return { tone: 'warning', text: t('accountsStatusUnknown') }
  if (row.loading && !row.usage) return { tone: 'muted', text: t('usageLoading'), load: activity }
  if (state.mode === 'single' && row.configured) {
    return row.apiKeyEnv === state.activeRef
      ? { tone: 'ready', text: t('singleCurrent'), load: activity }
      : { tone: 'muted', text: t('keyConfigured') }
  }
  if (health?.state !== 'configured') return { tone: 'muted', text: t('accountsStatusUnknown') }
  return { tone: load?.inFlight ? 'busy' : 'ready', text: t(load?.inFlight ? 'poolBusy' : 'poolIdle'), load: activity }
}
