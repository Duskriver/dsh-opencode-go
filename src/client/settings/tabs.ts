export const SETTINGS_TABS = ['overview', 'models', 'appearance', 'advanced'] as const

export type SettingsTab = typeof SETTINGS_TABS[number]

export function settingsTabId(tab: SettingsTab): string {
  return `opencode-go-tab-${tab}`
}
