// Compiled against both package entry points after declaration bundling.
import type { Context } from '@deepseek-ai/cordis'
import {
  Config, PlainConfig, NS, inject, name, apply, PROVIDER_ID, DISPLAY_NAME, DEFAULT_BASE_URL, CONSOLE_BASE_URL,
  assertBaseURL, assertProxyURL, type OpencodeGoConfig,
} from 'dsh-opencode-go'
import type { OpencodeGoSettings, PageTab, setPageTab } from 'dsh-opencode-go/client'

const config: OpencodeGoConfig = PlainConfig({
  accounts: [{ id: 'test', name: 'Test', apiKeyEnv: 'GO_TEST_KEY', allowBalance: false }],
})
Config(config)

export function mount(ctx: Context) {
  apply(ctx, config)
  return {
    name, inject, NS, PROVIDER_ID, DISPLAY_NAME,
    baseURL: assertBaseURL(DEFAULT_BASE_URL),
    consoleBaseURL: assertBaseURL(CONSOLE_BASE_URL),
    proxy: assertProxyURL(config.proxyURL),
  }
}

export function openAccounts(open: typeof setPageTab, settings: OpencodeGoSettings) {
  const tab: PageTab = 'accounts'
  open(tab, settings.accounts?.[0]?.apiKeyEnv)
}
