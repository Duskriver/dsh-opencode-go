import type { AccountCommand, AccountMode, SettingsWriteResult } from '../../shared/contracts.ts'

export type ExecuteAccountCommand = (command: AccountCommand) => Promise<SettingsWriteResult>

function operationId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')
}

export interface GoAccountsActions {
  setAccountMode: (mode: AccountMode) => Promise<boolean>
  selectSingleAccount: (ref: string) => Promise<boolean>
  setAccountEnabled: (ref: string, value: boolean) => Promise<boolean>
  setAccountAllowBalance: (ref: string, value: boolean) => Promise<boolean>
  refreshPool: () => void
  loadAccounts: () => void
  addAccount: (name: string, key: string, allowBalance?: boolean) => Promise<boolean>
  resetAddition: () => void
  renameAccount: (ref: string, name: string) => Promise<boolean>
  removeAccount: (ref: string) => Promise<boolean>
  replaceAccountKey: (ref: string, key: string) => Promise<boolean>
}

export function createAccountActions(
  run: (command: AccountCommand) => Promise<boolean>,
  loadAccounts: () => void,
  refreshPool: () => void,
  onInvalid?: () => void,
): GoAccountsActions {
  // Retry an ambiguous add under the same operation id without retaining the key.
  let addition: { name: string; id: string } | undefined
  return {
    loadAccounts, refreshPool,
    setAccountMode: mode => run({ kind: 'set-account-mode', mode }),
    selectSingleAccount: ref => run({ kind: 'select-single-account', ref }),
    setAccountEnabled: (ref, value) => run({ kind: 'set-account-enabled', ref, value }),
    setAccountAllowBalance: (ref, value) => run({ kind: 'set-account-allow-balance', ref, value }),
    resetAddition: () => { addition = undefined },
    addAccount: async (name, key, allowBalance = false) => {
      const label = name.trim()
      if (!label || label.length > 80 || !key.trim()) {
        onInvalid?.()
        return false
      }
      if (addition?.name !== label) addition = { name: label, id: operationId() }
      const request = addition
      const accepted = await run({ kind: 'add', id: request.id, name, key, ...(allowBalance ? { allowBalance: true } : {}) })
      if (accepted && request === addition) addition = undefined
      return accepted
    },
    renameAccount: (ref, name) => run({ kind: 'rename', ref, name }),
    removeAccount: ref => run({ kind: 'remove', ref }),
    replaceAccountKey: (ref, key) => run({ kind: 'replace-key', ref, key }),
  }
}
