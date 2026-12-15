import { afterEach, describe, expect, it } from 'vitest'
import {
  mountPluginStyles,
  registerPluginStyle,
  resetPluginStyleRegistryForTests,
} from '../../src/client/plugin-styles.ts'

describe('plugin stylesheet lifecycle', () => {
  afterEach(() => {
    resetPluginStyleRegistryForTests()
    for (const style of Array.from(document.querySelectorAll('style[data-plugin="dsh-opencode-go"]'))) {
      style.remove()
    }
  })

  it('replaces stale styles left by an older plugin build and cleans up orphaned css modules', () => {
    const stale = document.createElement('style')
    stale.dataset.plugin = 'dsh-opencode-go'
    stale.dataset.pluginCss = 'dsh-opencode-go/UsagePill.module.css'
    stale.textContent = '.mAjYhq_old{color:red}'
    document.head.appendChild(stale)

    const orphan = document.createElement('style')
    orphan.dataset.plugin = 'dsh-opencode-go'
    orphan.dataset.pluginCss = 'dsh-opencode-go/SettingsModelsEntry.module.css'
    orphan.textContent = '.old_orphan{color:blue}'
    document.head.appendChild(orphan)

    const runtime = document.createElement('style')
    runtime.dataset.plugin = 'dsh-opencode-go'
    runtime.dataset.pluginCss = 'dsh-opencode-go/settings-nav-icon'
    runtime.textContent = '[data-opencode-go-nav-icon]{color:inherit}'
    document.head.appendChild(runtime)

    registerPluginStyle('dsh-opencode-go/UsagePill.module.css', '.W0wN9q_new{color:green}')
    expect(stale.textContent).toBe('.W0wN9q_new{color:green}')

    const dispose = mountPluginStyles()
    expect(document.querySelectorAll('style[data-plugin-css="dsh-opencode-go/UsagePill.module.css"]')).toHaveLength(1)
    expect(document.querySelector('style[data-plugin-css="dsh-opencode-go/SettingsModelsEntry.module.css"]')).toBeNull()
    expect(document.querySelector('style[data-plugin-css="dsh-opencode-go/settings-nav-icon"]')).toBe(runtime)
    dispose()
  })

  it('re-injects styles when re-enabled after host cleanup or plugin disposal', () => {
    registerPluginStyle('dsh-opencode-go/ComposerUsage.module.css', '._6R2BYW_root{display:inline-flex}')
    const firstDispose = mountPluginStyles()
    expect(document.querySelector('style[data-plugin-css="dsh-opencode-go/ComposerUsage.module.css"]')).not.toBeNull()

    // Simulate host removing styles when disabling or reloading a plugin.
    for (const style of Array.from(document.querySelectorAll('style[data-plugin="dsh-opencode-go"]'))) {
      style.remove()
    }
    expect(document.querySelector('style[data-plugin-css="dsh-opencode-go/ComposerUsage.module.css"]')).toBeNull()

    firstDispose()
    const secondDispose = mountPluginStyles()
    const restored = document.querySelector<HTMLStyleElement>('style[data-plugin-css="dsh-opencode-go/ComposerUsage.module.css"]')
    expect(restored?.textContent).toBe('._6R2BYW_root{display:inline-flex}')

    secondDispose()
    expect(document.querySelector('style[data-plugin-css="dsh-opencode-go/ComposerUsage.module.css"]')).toBeNull()
  })

  it('does not delete a newer bundle instance stylesheet when an older owner disposes later', () => {
    registerPluginStyle('dsh-opencode-go/Section.module.css', '.IT-rVq_page{display:flex}')
    const oldDispose = mountPluginStyles()
    const style = document.querySelector<HTMLStyleElement>('style[data-plugin-css="dsh-opencode-go/Section.module.css"]')!
    // Simulate a newer hot-upgraded bundle taking ownership before old dispose runs.
    style.dataset.pluginOwner = 'newer-bundle-1'
    style.textContent = '.NEW_page{display:grid}'

    oldDispose()
    const surviving = document.querySelector<HTMLStyleElement>('style[data-plugin-css="dsh-opencode-go/Section.module.css"]')
    expect(surviving).toBe(style)
    expect(surviving?.textContent).toBe('.NEW_page{display:grid}')
  })
})
