import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/dsh-config-editor'
import { DEFAULT_BASE_URL, PROFILE_ENTRY_ID } from '../shared/contracts.ts'

export function migrateGatewayBaseURL(baseURL: string): string {
  return baseURL.replace(/\/+$/, '') === 'https://opencode.ai/zen/go/v1'
    ? DEFAULT_BASE_URL : baseURL
}

export function removeRetiredSettings<T extends Record<string, unknown>>(raw: T): T {
  let clean = raw
  for (const key of [
    'freeEnabled', 'freeBaseURL',
    'maxImages', 'maxRequestImageBytes', 'requestImagePixelBudget', 'requestImageMaxBytes',
  ]) {
    if (!Object.hasOwn(raw, key)) continue
    if (clean === raw) clean = { ...raw }
    delete clean[key]
  }
  for (const field of ['modelVisibility', 'modelLimits']) {
    const map = raw[field]
    if (!map || typeof map !== 'object' || Array.isArray(map)) continue
    const keys = Object.keys(map).filter(id => id.startsWith('dsh-opencode-free/'))
    if (keys.length === 0) continue
    const filtered = { ...map } as Record<string, unknown>
    for (const key of keys) delete filtered[key]
    clean = { ...clean, [field]: filtered }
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
