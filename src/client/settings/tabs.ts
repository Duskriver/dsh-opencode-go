export const SETTINGS_TABS = ['overview', 'models', 'appearance', 'advanced'] as const

export type SettingsTab = typeof SETTINGS_TABS[number]

export type SettingsPanel = 'accounts' | Exclude<SettingsTab, 'overview'>
