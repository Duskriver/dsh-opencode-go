// Compiled against the package exports after rollup generates the declarations.
import {
  Config, GoAccountHealth, OpencodeGoAdapter, PlainConfig,
  type GoAccountRouter, type GoAccountSettlement, type GoSessionRoute, type OpencodeGoAdapterOptions,
  type OpencodeGoConfig, type OpencodeGoImageAccess,
} from 'dsh-opencode-go'
import type { OpencodeGoSettings, PageTab, setPageTab } from 'dsh-opencode-go/client'

const config: OpencodeGoConfig = PlainConfig({
  accounts: [{ id: 'test', name: 'Test', apiKeyEnv: 'GO_TEST_KEY' }],
})
Config(config)

const sessions = new Map<string, GoSessionRoute>()
const settlements: GoAccountSettlement[] = []
const accountRouter: GoAccountRouter = {
  health: new GoAccountHealth(),
  capture: () => 1,
  session: (id, settings) => sessions.get(id) ?? { ref: settings.apiKeyEnv, revision: 1 },
  isSessionCurrent: (id, revision) => revision === (sessions.get(id)?.revision ?? 1),
  canSettleSession: () => true,
  settle: event => settlements.push(event),
}

export function adapter(imageAccess?: OpencodeGoImageAccess) {
  const options: OpencodeGoAdapterOptions = {
    config: () => config,
    accountRouter,
    imageAccess,
    resolveApiKey: async () => undefined,
  }
  return new OpencodeGoAdapter(options)
}

export function openAccounts(open: typeof setPageTab, settings: OpencodeGoSettings) {
  const tab: PageTab = 'accounts'
  open(tab, settings.accounts?.[0]?.apiKeyEnv)
}
