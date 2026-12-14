import { usesAccountPool, accountPlanOf, accountRefOf, type GoAccount, type OpencodeGoConfig, type SubagentPoolStatus as PoolStatus } from '../../shared/contracts.ts'
import { ownsAccountCredential } from '../accounts/commands.ts'
import { cleanAccountName, planLabel, type AccountRow, type Copy, type PoolRow, type PoolView } from './shared.ts'

export const accountRows = (
  accounts: readonly GoAccount[], cfg: OpencodeGoConfig, active: string, pool: PoolStatus, t: Copy,
): AccountRow[] => {
  const unified = usesAccountPool(cfg)
  const preferred = accountRefOf(cfg)
  return accounts.map((account, index) => {
    const ref = account.apiKeyEnv
    const health = pool.accounts.find(row => row.ref === ref)
    const credentialState = health?.state ?? 'unknown'
    const duplicate = health?.duplicateOf !== undefined
    const participate = unified ? account.enabled !== false : account.participateInSubagentPool === true
    const excludedDefault = !unified && cfg.excludeDefaultFromSubagentPool === true && ref === preferred
    const label = cleanAccountName(account.name) || t.defaultAccount
    const stateLabel = credentialState === 'configured' ? t.accountConfigured
      : credentialState === 'unavailable' ? t.accountMissing : t.accountUnknown
    const load = pool.loads?.[index]
    const poolLabel = unified && !participate ? t.poolDisabled : load?.cooldown ? t.limited : duplicate ? t.accountPoolDuplicate
      : excludedDefault ? t.accountPoolDefaultExcluded
        : participate ? t.accountPoolIncluded : t.accountPoolExcluded
    const stateTone: AccountRow['stateTone'] = credentialState === 'configured' ? 'good'
      : credentialState === 'unavailable' ? 'bad' : 'muted'
    const poolTone: AccountRow['poolTone'] = duplicate ? 'warn'
      : excludedDefault ? 'muted'
        : participate ? 'good' : 'muted'
    const rankLabel = t.accountRank(index + 1)
    const activeLabel = ref === active ? t.previewActive : ref === preferred ? t.scopeDefault : t.previewOther
    return {
      id: account.id,
      label,
      plan: planLabel(accountPlanOf(account, cfg.goPlan)),
      rank: index + 1,
      active: ref === active,
      isDefault: ref === preferred,
      state: credentialState,
      stateLabel,
      rankLabel,
      roleLabel: `${rankLabel} · ${activeLabel}`,
      poolLabel,
      activeLabel,
      statusLabel: `${stateLabel} · ${poolLabel}`,
      stateTone,
      poolTone,
      note: load ? t.loadHint(load.inFlight, load.sessions) : t.accountHint,
      removeHint: ownsAccountCredential(account) ? t.accountRemoveHint(label) : t.externalRemoveHint(label),
      duplicate,
      participate,
      excludedDefault,
      cooling: pool.coolingRefs?.includes(ref) === true,
    }
  })
}

export const poolView = (cfg: OpencodeGoConfig, pool: PoolStatus, rows: AccountRow[], t: Copy): PoolView => {
  const eligible = pool.eligibleRefs.length
  const cooling = eligible > 0 && pool.coolingRefs?.length === eligible
  let status: string
  let tone: PoolView['tone']
  let paused = false
  if (cfg.autoAssignSubagents !== true) {
    status = t.poolStatusOff
    tone = 'info'
  } else if (!pool.ready) {
    status = pool.accounts.some(account => account.state === 'unknown') ? t.poolStatusPending
      : pool.configuredCount < 2 ? t.poolStatusNeedsAccounts : t.poolStatusNeedsSelection
    tone = 'warn'
    paused = true
  } else if (eligible === 0) {
    status = t.poolStatusNeedsSelection
    tone = 'warn'
  } else if (cooling) {
    status = t.poolStatusCooling
    tone = 'warn'
  } else {
    status = t.poolStatusOn(eligible)
    tone = 'good'
  }
  const poolRows: PoolRow[] = rows.map(row => ({
    id: row.id,
    label: row.label,
    state: row.state,
    duplicate: row.duplicate,
    participate: row.participate,
    excludedDefault: row.excludedDefault,
    cooling: row.cooling,
  }))
  const options = poolRows.map(row => {
    const suffix = row.duplicate ? ` · ${t.poolDuplicate}`
      : row.state === 'unavailable' ? ` · ${t.poolMissing}`
        : row.state === 'unknown' ? ` · ${t.accountUnknown}`
          : row.excludedDefault ? ` · ${t.poolDefaultExcluded}` : ''
    return { label: row.label + suffix, value: row.id }
  })
  return {
    enabled: cfg.autoAssignSubagents === true,
    excludeDefault: cfg.excludeDefaultFromSubagentPool === true,
    ready: pool.ready,
    configuredCount: pool.configuredCount,
    eligibleCount: eligible,
    cooling,
    paused,
    status,
    tone,
    options,
    selected: poolRows.filter(row => row.participate).map(row => row.id),
    rows: poolRows,
  }
}
