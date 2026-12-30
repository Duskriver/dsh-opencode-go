export const SETTINGS_TABS = ['overview', 'models', 'appearance', 'advanced'] as const

export type SettingsTab = typeof SETTINGS_TABS[number]

export type SettingsPanel = 'accounts' | Exclude<SettingsTab, 'overview'>

export function settingsTabId(tab: SettingsTab): string {
  return `opencode-go-tab-${tab}`
}
