import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  OpencodeGoSectionController,
  TEXT_FIELDS,
  type OpencodeGoSettings,
} from '../../src/client/settings/controller.ts'
import { sectionController, acceptFormWrites, createConfigForm } from '../support/client.ts'

const controllers: OpencodeGoSectionController[] = []
afterEach(() => { for (const controller of controllers.splice(0)) controller.dispose() })

function setup(initial: { value?: OpencodeGoSettings; base?: OpencodeGoSettings; user?: OpencodeGoSettings } = {}) {
  const host = createConfigForm<OpencodeGoSettings>()
  acceptFormWrites(host)
  host.publish({ status: 'ready', writable: true, value: initial.value ?? {}, base: initial.base ?? {}, user: initial.user ?? {} })
  const controller = sectionController(host.form)
  controllers.push(controller)
  const actions = controller.inject()
  return { controller, actions, form: host.form, set: host.set, unset: host.unset, mutate: host.mutate,
    snapshot: actions.hooks.opencodeGo.getSnapshot }
}

describe('appearance settings', () => {
  it.each(['classic', 'native'])('ignores the retired %s preference while preserving display choices', appearanceTheme => {
    const value = { appearanceTheme, usagePanelStyle: 'tonal' as const }
    const { snapshot, set, unset } = setup({ value, user: value })
    expect(TEXT_FIELDS).not.toContain('appearanceTheme')
    expect(snapshot()).not.toHaveProperty('appearanceTheme')
    expect(snapshot().usagePanelStyle).toMatchObject({ text: 'tonal', overridden: true })
    expect(set).not.toHaveBeenCalled()
    expect(unset).not.toHaveBeenCalled()
  })

  it('tracks the explicit border independently from the style', async () => {
    const { actions, set, snapshot } = setup({
      value: { usagePillStyle: 'badge', usagePillBorder: false },
      user: { usagePillStyle: 'badge', usagePillBorder: false },
    })
    expect(snapshot()).toMatchObject({
      usagePillStyle: { text: 'badge', overridden: true, invalid: false },
      usagePillBorder: { text: 'false', overridden: true, invalid: false },
    })
    actions.edit('usagePillBorder', 'true')
    expect(set).toHaveBeenCalledWith('usagePillBorder', true)
    await vi.waitFor(() => {
      expect(snapshot().usagePillBorder).toMatchObject({ text: 'true', overridden: true, invalid: false })
    })
  })
})
