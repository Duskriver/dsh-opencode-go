import { readFileSync } from 'node:fs'
import { transform } from 'lightningcss'
import { describe, expect, it } from 'vitest'

type UsageModule = 'ComposerUsage.module.css' | 'UsagePill.module.css' | 'SidebarQuota.module.css'

function compileUsageModule(file: UsageModule): { css: string; classes: Record<string, string> } {
  const filename = `src/client/usage/${file}`
  const result = transform({
    filename,
    code: readFileSync(new URL(`../../${filename}`, import.meta.url)),
    // Keep these options aligned with scripts/build.mjs so the assertions cover
    // the minified CSS and hashed class/container names that actually ship.
    cssModules: { pattern: '[hash]_[local]' },
    minify: true,
  })
  return {
    css: result.code.toString(),
    classes: Object.fromEntries(Object.entries(result.exports).map(([key, value]) => [key, value.name])),
  }
}

describe('DSH layout compatibility in built CSS modules', () => {
  it('scopes the inline session summary to the composer width and hides it below 699px', () => {
    const { css, classes } = compileUsageModule('ComposerUsage.module.css')
    const composer = `div:has(>[data-composer-dock] .${classes.root})`
    expect(css).toContain(`${composer}{box-sizing:border-box;width:100%;container:${classes['go-composer-root']}/inline-size}`)
    expect(css).toContain(`${composer} .${classes.value}{flex:0 auto}`)
    expect(css).toContain(`${composer} .${classes.trigger}{overflow:hidden}`)
    expect(css).toContain(`@container ${classes['go-composer-root']} (width<=699px){.${classes.root}{display:none}}`)
  })

  it('gives the per-turn chart a definite height so bars survive the task details wrapper', () => {
    const { css, classes } = compileUsageModule('ComposerUsage.module.css')
    const rule = css.match(new RegExp(`\\.${classes.spark},[^{]*\\{([^}]*)\\}`))
    expect(rule, '.spark rule must exist').not.toBeNull()
    expect(rule![1], '.spark needs an explicit height for percentage bars').toMatch(/(?:^|;)height:40px(?:;|$)/)
  })

  it('keeps the account button accessible in narrow composer rows and only hides its full reading', () => {
    const { css, classes } = compileUsageModule('UsagePill.module.css')
    expect(css).toContain(`.${classes.account}{`)
    expect(css).toMatch(new RegExp(`\\.${classes.account}\\{[^}]*max-width:80px`))
    expect(css).toContain(`.${classes.fullReading}{display:contents}`)
    expect(css).toContain(`.${classes.compactIcon}{display:none}`)
    const medium = css.split('@container (width<=960px){')[1]!
    expect(medium).toContain(`.${classes.root} .${classes.account},.${classes.root} .${classes.accountSep},.${classes.root} .${classes.suffixSep}{display:none}`)
    expect(css).toContain(`@container (width<=760px){.${classes.root} .${classes.unit}{display:none}`)
    const narrow = css.split('@container (width<=543px){')[1]!
    expect(narrow).toContain(`[data-composer-card] .${classes.fullReading}{display:none}`)
    expect(narrow).toContain(`[data-composer-card] .${classes.compactIcon}{display:inline-flex}`)
    expect(narrow).not.toContain(`.${classes.root}{display:none}`)
    expect(narrow).not.toContain(`.${classes.trigger}{display:none}`)
  })

  it('wraps sidebar footer actions and keeps the quota card at its natural width beside other actions', () => {
    const { css, classes } = compileUsageModule('SidebarQuota.module.css')
    expect(css).toContain(`div:has(>[data-slot="sidebar.footer.action"]>[data-plugin=dsh-opencode-go] .${classes.sidebarRoot}){flex-wrap:wrap;row-gap:4px}`)
    expect(css).toContain(`[data-slot="sidebar.footer.action"] [data-plugin=dsh-opencode-go]>.${classes.sidebarRoot}{flex:none}`)
  })
})
