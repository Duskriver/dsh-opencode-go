import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/dsh-config-editor'
import { CONSOLE_BASE_URL, DEFAULT_BASE_URL, PROFILE_ENTRY_ID } from '../shared/contracts.ts'

export function migrateGatewayBaseURL(baseURL: string): string {
  const normalized = baseURL.replace(/\/+$/, '')
  if (normalized === 'https://opencode.ai/zen/go/v1' || normalized === 'https://opencode.ai/inference/go') {
    return DEFAULT_BASE_URL
  }
  if (normalized === 'https://opencode.ai/zen/v1' || normalized === 'https://opencode.ai/inference') {
    return CONSOLE_BASE_URL
  }
  return baseURL
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function removeRetiredSettings<T extends Record<string, unknown>>(raw: T): T {
  if (!isRecord(raw)) return raw
  let clean = raw
  for (const key of [
    'appearanceTheme', 'autoSwitch', 'autoAssignSubagents', 'excludeDefaultFromSubagentPool',
    'goPlan', 'freeEnabled', 'freeBaseURL', 'modelLimits', 'modelCompactionManaged', 'protocolOverrides',
    'imageCompression', 'maxImages', 'maxRequestImageBytes', 'requestImagePixelBudget', 'requestImageMaxBytes',
  ]) {
    if (!Object.hasOwn(raw, key)) continue
    if (clean === raw) clean = { ...raw }
    delete clean[key]
  }
  if (Object.hasOwn(raw, 'usagePillBorderAlert')) {
    if (clean === raw) clean = { ...raw }
    const legacyMonthlyBorder = raw.usagePillBorderAlert
    if (typeof legacyMonthlyBorder === 'boolean' && raw.usagePillMonthlyBorder === undefined) {
      clean = { ...clean, usagePillMonthlyBorder: legacyMonthlyBorder ? 'alert' : 'off' } as T
    }
    delete clean.usagePillBorderAlert
  }
  const entries = raw.accounts
  const hasRetiredFields = (row: unknown) => isRecord(row)
    && (Object.hasOwn(row, 'participateInSubagentPool') || Object.hasOwn(row, 'plan'))
  if (Array.isArray(entries) && entries.some(hasRetiredFields)) {
    const accounts = entries.map(account => {
      if (!hasRetiredFields(account)) return account
      const { participateInSubagentPool: _retired, plan: _plan, ...entry } = account
      return entry
    })
    clean = { ...clean, accounts }
  }
  const visibility = raw.modelVisibility
  if (isRecord(visibility)) {
    const entries = Object.entries(visibility)
    const active = entries.filter(([id]) => !id.startsWith('dsh-opencode-free/'))
    if (active.length !== entries.length) clean = { ...clean, modelVisibility: Object.fromEntries(active) }
  }
  return clean
}

export function installProfileMigrations(ctx: Context): void {
  ctx.inject(['settings'], settingsCtx => {
    settingsCtx.effect(() => settingsCtx.settings.configure({ auto: false }, ctx.fiber))
    let migrating = false
    const migrateSavedProfile = (cleanRetired = true): void => {
      if (migrating || !settingsCtx.settings.writable) return
      const row = settingsCtx.settings.describe().find(row => row.ns === PROFILE_ENTRY_ID)
      // The settings form omits fields absent from the schema. Read the raw
      // override and derive the edit from the live profile to preserve unrelated changes.
      const editor = settingsCtx.get('configEditor')
      const saved = editor?.configuration().find(({ entry }) => entry.options.id === PROFILE_ENTRY_ID)
      if (cleanRetired && editor && saved && removeRetiredSettings(saved.override) !== saved.override) {
        migrating = true
        void editor.edit(saved.entry, removeRetiredSettings)
          .then(() => { migrating = false; migrateSavedProfile(false) })
          .catch(() => { migrating = false; ctx.logger.warn('llm-opencode-go: could not remove retired provider settings') })
        return
      }
      if (!row) return
      const user = row.user as { baseURL?: unknown } | undefined
      if (typeof user?.baseURL !== 'string') return
      const baseURL = migrateGatewayBaseURL(user.baseURL)
      if (baseURL === user.baseURL) return
      migrating = true
      void settingsCtx.settings.mutate(PROFILE_ENTRY_ID, [{ op: 'set', path: ['baseURL'], value: baseURL }], row.revision)
        .catch(() => { ctx.logger.warn('llm-opencode-go: could not save migrated profile settings') })
        .finally(() => { migrating = false })
    }
    settingsCtx.on('settings/document-updated', ns => { if (ns === PROFILE_ENTRY_ID) migrateSavedProfile() })
    migrateSavedProfile()
  })
}
