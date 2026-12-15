import type { Context } from '@deepseek-ai/cordis'
import { GoRowIcon } from '../GoMark.tsx'
import { SETTINGS_SECTION_ICON_SLOT, SETTINGS_SECTION_ID } from '../host-slots.ts'

export function installSettingsNavIcon(ctx: Context): () => void {
  return ctx.slots.inject(SETTINGS_SECTION_ICON_SLOT, () => ctx.slots.register({
    name: SETTINGS_SECTION_ICON_SLOT,
    id: SETTINGS_SECTION_ID,
  }, ({ size }) => <GoRowIcon size={size} />))
}
