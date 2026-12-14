import type { AccountCommand, GoPlan, SettingsWriteResult } from '../../shared/contracts.ts'

export type ExecuteAccountCommand = (command: AccountCommand) => Promise<SettingsWriteResult>

function operationId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')
}

export interface GoAccountsActions {
  enablePool: () => Promise<boolean>
  setAccountEnabled: (ref: string, value: boolean) => Promise<boolean>
  refreshPool: () => void
  loadAccounts: () => void
  addAccount: (name: string, key: string, plan?: GoPlan) => Promise<boolean>
  resetAddition: () => void
  renameAccount: (ref: string, name: string) => Promise<boolean>
  removeAccount: (ref: string) => Promise<boolean>
  selectAccount: (ref: string) => Promise<boolean>
  setAutoSwitch: (next: boolean) => Promise<boolean>
  setAutoAssignSubagents: (next: boolean) => Promise<boolean>
  setExcludeDefaultFromSubagentPool: (next: boolean) => Promise<boolean>
  selectEligibleSubagentPool: () => Promise<boolean>
  setSubagentPoolParticipation: (ref: string, next: boolean) => Promise<boolean>
  replaceAccountKey: (ref: string, key: string) => Promise<boolean>
  moveAccount: (ref: string, toIndex: number) => Promise<boolean>
  setAccountPlan: (ref: string, plan: GoPlan) => Promise<boolean>
}

export function createAccountActions(
  run: (command: AccountCommand) => Promise<boolean>,
  loadAccounts: () => void,
  refreshPool: () => void,
): GoAccountsActions {
  // Retry an ambiguous add under the same operation id without retaining the key.
  let addition: { name: string; id: string } | undefined
  return {
    loadAccounts, refreshPool,
    enablePool: () => run({ kind: 'enable-pool' }),
    setAccountEnabled: (ref, value) => run({ kind: 'set-account-enabled', ref, value }),
    resetAddition: () => { addition = undefined },
    addAccount: async (name, key, plan) => {
      const label = name.trim()
      if (!label || label.length > 80 || !key.trim()) return false
      if (addition?.name !== label) addition = { name: label, id: operationId() }
      const request = addition
      const accepted = await run({ kind: 'add', id: request.id, name, key, ...(plan ? { plan } : {}) })
      if (accepted && request === addition) addition = undefined
      return accepted
    },
    renameAccount: (ref, name) => run({ kind: 'rename', ref, name }),
    removeAccount: ref => run({ kind: 'remove', ref }),
    selectAccount: ref => run({ kind: 'select', ref }),
    setAutoSwitch: value => run({ kind: 'auto-switch', value }),
    setAutoAssignSubagents: value => run({ kind: 'set-auto-assign-subagents', value }),
    selectEligibleSubagentPool: () => run({ kind: 'select-eligible-subagent-pool' }),
    setExcludeDefaultFromSubagentPool: value => run({ kind: 'set-exclude-default-from-subagent-pool', value }),
    setSubagentPoolParticipation: (ref, value) => run({ kind: 'set-subagent-pool-participation', ref, value }),
    replaceAccountKey: (ref, key) => run({ kind: 'replace-key', ref, key }),
    moveAccount: (ref, toIndex) => run({ kind: 'move', ref, toIndex }),
    setAccountPlan: (ref, plan) => run({ kind: 'set-plan', ref, plan }),
  }
}
