import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { GO_THEME_FALLBACKS, GO_THEME_TOKENS, NATIVE_THEME_FALLBACKS, QUOTA_TRACK_PERCENT, themeStyle, type GoThemeScheme, type GoThemeTokens } from '../../src/client/theme/tokens.ts'

function luminance(hex: string): number {
  const channel = (offset: number): number => {
    const value = parseInt(hex.slice(offset, offset + 2), 16) / 255
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5)
}

function contrast(foreground: string, background: string): number {
  const first = luminance(foreground), second = luminance(background)
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05)
}

function expectContrastAtLeast3(foreground: string, background: string, label: string): void {
  expect(contrast(foreground, background), `${label}: ${foreground} on ${background}`).toBeGreaterThanOrEqual(3)
}

function blend(foreground: string, background: string, alpha: number): string {
  const channel = (offset: number): string => {
    const value = alpha * parseInt(foreground.slice(offset, offset + 2), 16) + (1 - alpha) * parseInt(background.slice(offset, offset + 2), 16)
    return Math.round(value).toString(16).padStart(2, '0')
  }
  return `#${channel(1)}${channel(3)}${channel(5)}`
}

const SCHEMES: readonly GoThemeScheme[] = ['light', 'dark']
const SURFACES: readonly (keyof GoThemeTokens)[] = ['bg', 'surface', 'surface2']

for (const [theme, fallbacks] of [['native', NATIVE_THEME_FALLBACKS], ['classic', GO_THEME_FALLBACKS]] as const) {
  describe(`${theme} local fallbacks`, () => {
    it.each(SCHEMES)('keeps the accent legible on every surface in %s', scheme => {
      const tokens = fallbacks[scheme]
      for (const surface of SURFACES) {
        expectContrastAtLeast3(tokens.accent, tokens[surface], scheme + ' accent/' + surface)
        expectContrastAtLeast3(tokens.quotaMonthly, tokens[surface], scheme + ' monthly/' + surface)
      }
    })

    it.each(SCHEMES)('keeps the strong control border at WCAG 1.4.11 >= 3:1 in %s', scheme => {
      const tokens = fallbacks[scheme]
      for (const surface of SURFACES) expectContrastAtLeast3(tokens.borderStrong, tokens[surface], `${scheme} borderStrong/${surface}`)
      expect(contrast(tokens.borderStrong, tokens.surface)).toBeGreaterThan(contrast(tokens.border, tokens.surface))
    })

    it.each(SCHEMES)('keeps the quota track visible on every surface in %s', scheme => {
      const tokens = fallbacks[scheme]
      for (const surface of SURFACES) {
        const track = blend(tokens.text, tokens[surface], QUOTA_TRACK_ALPHA)
        expectQuotaTrackVisible(track, tokens[surface], `${scheme} ${theme} track/${surface}`)
        for (const fill of [tokens.quotaRolling, tokens.quotaWeekly, tokens.quotaMonthly]) {
          expectContrastAtLeast3(fill, tokens[surface], `${scheme} ${theme} fill/${surface}`)
          expect(contrast(fill, track), `${scheme} ${theme} fill/track ${surface}: ${fill} on ${track}`).toBeGreaterThanOrEqual(2.5)
        }
      }
    })
  })
}

const HOST_SURFACE_ANCHORS: Record<GoThemeScheme, readonly string[]> = {
  light: ['#ffffff', '#fafafa', '#f5f5f5'],
  dark: ['#151517', '#232324', '#2c2c2e'],
}

const QUOTA_TRACK_ALPHA = QUOTA_TRACK_PERCENT / 100

function expectQuotaTrackVisible(track: string, surface: string, label: string): void {
  expect(contrast(track, surface), `${label}: track ${track} on ${surface}`).toBeGreaterThanOrEqual(1.3)
}

describe('Native contrast-checked tokens ignore the Host palette', () => {
  it.each(SCHEMES)('uses a fixed strong control boundary in %s', scheme => {
    const tokens = GO_THEME_TOKENS.native[scheme]
    expect(tokens.borderStrong).toMatch(/^#[0-9a-f]{6}$/)
  })

  it.each(SCHEMES)('keeps the strong border at WCAG 1.4.11 3:1 across the Host surface range in %s', scheme => {
    const tokens = GO_THEME_TOKENS.native[scheme]
    for (const surface of HOST_SURFACE_ANCHORS[scheme]) {
      expectContrastAtLeast3(tokens.borderStrong, surface, scheme + ' borderStrong/host ' + surface)
    }
  })

  it.each(SCHEMES)('keeps the quota track visible across the Host surface range in %s', scheme => {
    const text = NATIVE_THEME_FALLBACKS[scheme].text
    for (const surface of HOST_SURFACE_ANCHORS[scheme]) {
      const track = blend(text, surface, QUOTA_TRACK_ALPHA)
      expectQuotaTrackVisible(track, surface, `${scheme} track/host ${surface}`)
    }
  })
})

describe('Native theme follows public Host semantics', () => {
  it.each(SCHEMES)('maps Host color, state and elevation values with neutral fallbacks in %s', scheme => {
    const tokens = GO_THEME_TOKENS.native[scheme], fallback = NATIVE_THEME_FALLBACKS[scheme]
    const mapped: ReadonlyArray<readonly [keyof GoThemeTokens, string]> = [
      ['bg', '--dsw-alias-bg-base'],
      ['surface', '--dsw-alias-bg-layer-1'],
      ['surface2', '--dsw-alias-bg-layer-2'],
      ['border', '--dsw-alias-border-l1'],
      ['text', '--dsw-alias-label-primary'],
      ['muted', '--dsw-alias-label-secondary'],
      ['accent', '--dsw-alias-brand-primary'],
      ['activity', '--dsw-alias-state-business-primary'],
      ['quotaRolling', '--dsw-alias-state-business-primary'],
      ['onAccent', '--dsw-alias-bg-base'],
      ['shadow', '--dsw-elevation-prominent'],
      ['success', '--dsw-alias-state-success-primary'],
      ['warning', '--dsw-alias-state-warn-primary'],
      ['danger', '--dsw-alias-state-error-primary'],
    ]
    for (const [key, hostVariable] of mapped) {
      expect(tokens[key], `${scheme} ${key} must read ${hostVariable}`).toContain(`var(${hostVariable}, `)
      expect(tokens[key], `${scheme} ${key} must retain its neutral fallback`).toContain(fallback[key])
    }
    expect(tokens.accentSoft).toContain('--dsw-alias-brand-primary')
    expect(tokens.accentSoft).toContain('--dsw-alias-bg-base')
    expect(tokens.bg).not.toBe(GO_THEME_FALLBACKS[scheme].bg)
  })

  it.each(SCHEMES)('uses Host typography, radii and focus geometry in %s', scheme => {
    const tokens = GO_THEME_TOKENS.native[scheme]
    const style = themeStyle(tokens) as Record<string, string>
    expect(tokens.font).toContain('var(--dsw-font-family,')
    expect(tokens.displayFont).toContain('var(--dsw-font-family,')
    expect(tokens.numberFont).toContain('var(--ds-font-family-code,')
    expect(tokens.font).toContain('--dsh-font-family-text')
    expect(tokens.numberFont).toContain('--dsh-font-family-code')
    expect(tokens.displayFont).not.toContain('Serif')
    expect(tokens.radiusSmall).toContain('--dsw-radius-xs')
    expect(tokens.radiusControl).toContain('--dsw-radius-sm')
    expect(tokens.radiusPill).toContain('--dsw-radius-sm')
    expect(tokens.radiusCard).toContain('--dsw-radius-md')
    expect(tokens.radiusModal).toContain('--dsw-radius-lg')
    expect(tokens.focusWidth).toContain('--dsw-focus-ring-width')
    expect(style['--go-display-weight']).toBe('600')
    expect(style['--go-display-tracking']).toBe('normal')
  })
})

describe('Classic theme preserves the independent plugin identity', () => {
  it.each(SCHEMES)('keeps fixed palette, serif display type and geometry in %s', scheme => {
    const tokens = GO_THEME_TOKENS.classic[scheme]
    expect(tokens).toBe(GO_THEME_FALLBACKS[scheme])
    expect(tokens.bg).toMatch(/^#[0-9a-f]{6}$/)
    expect(tokens.accent).toMatch(/^#[0-9a-f]{6}$/)
    expect(tokens.success).toMatch(/^#[0-9a-f]{6}$/)
    expect(tokens.displayFont).toContain('Anthropic Serif')
    expect(tokens.displayFont).not.toContain('--dsw-')
    expect(tokens.shadow).toMatch(/^0 18px 48px #[0-9a-f]{8}$/)
    expect(tokens.radiusPill).toBe('99px')
    expect(tokens.displayWeight).toBe('400')
    expect(tokens.displayTracking).toBe('-.025em')
  })
})

describe('themeStyle', () => {
  it.each(SCHEMES)('publishes distinct Native and Classic chart palettes and three quota fills in %s', scheme => {
    const native = themeStyle(GO_THEME_TOKENS.native[scheme]) as Record<string, string>
    const classic = themeStyle(GO_THEME_TOKENS.classic[scheme]) as Record<string, string>
    for (const key of ['--go-model-0', '--go-model-1', '--go-model-2', '--go-chart-cache-read', '--go-chart-cache-focus']) {
      expect(native[key]).toBeTruthy()
      expect(classic[key]).toBeTruthy()
      expect(native[key]).not.toBe(classic[key])
    }
    expect(new Set([
      NATIVE_THEME_FALLBACKS[scheme].quotaRolling,
      NATIVE_THEME_FALLBACKS[scheme].quotaWeekly,
      NATIVE_THEME_FALLBACKS[scheme].quotaMonthly,
    ]).size).toBe(3)
  })

  it('publishes every internal derived variable without fetching fonts', () => {
    const style = themeStyle(GO_THEME_TOKENS.native.light) as Record<string, string>
    const expected = [
      '--go-bg', '--go-surface', '--go-surface-2', '--go-border', '--go-border-strong',
      '--go-text', '--go-muted', '--go-accent', '--go-activity', '--go-accent-soft',
      '--go-quota-rolling', '--go-quota-weekly', '--go-quota-monthly', '--go-on-accent',
      '--go-model-0', '--go-model-1', '--go-model-2', '--go-model-3', '--go-model-4', '--go-model-5',
      '--go-chart-cache-read', '--go-chart-cache-focus',
      '--go-shadow', '--go-success', '--go-warning', '--go-danger',
      '--go-font', '--go-display-font', '--go-number-font', '--go-radius-small', '--go-radius-control',
      '--go-radius-pill', '--go-radius-option', '--go-radius-card', '--go-radius-popover', '--go-radius-modal', '--go-focus-width',
      '--go-display-weight', '--go-display-tracking', '--go-track',
    ]
    for (const property of expected) expect(style[property], property).toBeTruthy()
    expect(style['--go-track']).toContain('color-mix(in srgb,')
    expect(style['--go-track']).toContain(`${QUOTA_TRACK_PERCENT}%`)
    for (const property of ['--go-font', '--go-display-font', '--go-number-font']) {
      expect(style[property]).not.toContain('url(')
      expect(style[property]).not.toContain('@import')
    }
  })

  it('limits the account select appearance reset to browsers without base-select', () => {
    const css = readFileSync(new URL('../../src/client/AccountSelect.module.css', import.meta.url), 'utf8')
    const fallback = /@supports not \(appearance: base-select\)\s*\{\s*\.root select\s*\{[^}]*\}\s*\}/
    expect(css.match(fallback)?.[0]).toContain('appearance: none')
    expect(css.replace(fallback, '')).not.toMatch(/appearance:\s*none/)
  })

  it('keeps native select option fallback and avoids overriding host Tag internals', () => {
    const selectCss = readFileSync(new URL('../../src/client/Select.module.css', import.meta.url), 'utf8')
    const modelsCss = readFileSync(new URL('../../src/client/settings/Models.module.css', import.meta.url), 'utf8')
    expect(selectCss.split('@supports')[0]).toContain('.picker option')
    expect(modelsCss).not.toMatch(/\.budget(?:Tags\s+|SummaryTag)\[data-tone=/)
  })
})

describe('quota bar tracks', () => {
  const tracks: ReadonlyArray<readonly [string, readonly string[]]> = [
    ['settings/Accounts.module.css', ['.accountBar', '.accountUsage progress']],
    ['usage/AnalyticsDialog.module.css', ['.quotaWindow progress']],
    ['usage/UsagePill.module.css', ['.win progress:where(:not(.srOnly))', '.miniProgress']],
    ['usage/SidebarQuota.module.css', ['.sidebarQuotaLine progress', '.sidebarCompactRow progress']],
  ]
  const clearedPseudoBars: ReadonlyArray<readonly [string, readonly string[]]> = [
    ['settings/Accounts.module.css', ['.accountUsage progress::-webkit-progress-bar']],
    ['usage/AnalyticsDialog.module.css', ['.quotaWindow progress::-webkit-progress-bar']],
    ['usage/UsagePill.module.css', ['.win progress::-webkit-progress-bar', '.miniProgress::-webkit-progress-bar']],
    ['usage/SidebarQuota.module.css', ['.sidebarQuotaLine progress::-webkit-progress-bar', '.sidebarCompactRow progress::-webkit-progress-bar']],
  ]

  function ruleBody(css: string, selector: string): string | null {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const match = css.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`))
    return match ? match[1]! : null
  }

  it('paints every quota track with the visible track token', () => {
    for (const [file, selectors] of tracks) {
      const css = readFileSync(new URL(`../../src/client/${file}`, import.meta.url), 'utf8')
      for (const selector of selectors) {
        const body = ruleBody(css, selector)
        expect(body, `${file} ${selector} rule must exist`).not.toBeNull()
        expect(body, `${file} ${selector} must paint var(--go-track)`).toContain('var(--go-track)')
        expect(body, `${file} ${selector} must not paint a surface layer`).not.toContain('--go-surface-2')
      }
    }
  })

  it('clears the WebKit progress bar so the translucent track is painted once', () => {
    for (const [file, selectors] of clearedPseudoBars) {
      const css = readFileSync(new URL(`../../src/client/${file}`, import.meta.url), 'utf8')
      for (const selector of selectors) {
        const body = ruleBody(css, selector)
        expect(body, `${file} ${selector} rule must exist`).not.toBeNull()
        expect(body, `${file} ${selector} must stay transparent`).toMatch(/background:\s*transparent/)
        expect(body, `${file} ${selector} must not repeat the track colour`).not.toContain('var(--go-track)')
      }
    }
  })
})

describe('settings page host-height contract', () => {
  function ruleBody(css: string, selector: string): string | null {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const match = css.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`))
    return match ? match[1]! : null
  }

  const css = readFileSync(new URL('../../src/client/settings/Section.module.css', import.meta.url), 'utf8')

  it('contains the page inline only, so block size follows the content', () => {
    const body = ruleBody(css, '.page')
    expect(body, '.page rule must exist').not.toBeNull()
    expect(body, '.page must not contain its block size').not.toContain('container-type: size')
    expect(body, '.page must query the inline axis only').toMatch(/container-type:\s*inline-size/)
  })

  it('keeps an automatic flex basis on the scroll body', () => {
    const body = ruleBody(css, '.pageBody')
    expect(body, '.pageBody rule must exist').not.toBeNull()
    expect(body, '.pageBody must size from its content when the page is content-sized').toMatch(/flex:\s*1 1 auto/)
  })
})

describe('model split-pane scroll contract', () => {
  const sectionCss = readFileSync(new URL('../../src/client/settings/Section.module.css', import.meta.url), 'utf8')
  const modelsCss = readFileSync(new URL('../../src/client/settings/Models.module.css', import.meta.url), 'utf8')
  const pageCss = readFileSync(new URL('../../src/client/pages/Page.module.css', import.meta.url), 'utf8')
  const analyticsCss = readFileSync(new URL('../../src/client/usage/AnalyticsDialog.module.css', import.meta.url), 'utf8')
  const pillCss = readFileSync(new URL('../../src/client/usage/UsagePill.module.css', import.meta.url), 'utf8')

  function allRuleBodies(cssText: string, selector: string): string {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const matches = [...cssText.matchAll(new RegExp(`(^|\\n|,\\s*)${escaped}\\s*(?:,[^{]*)?\\{([^}]*)\\}`, 'g'))]
    return matches.map(match => match[2] ?? '').join('\n')
  }

  it('bounds the model grid row track so both panes overflow independently', () => {
    const layoutBody = allRuleBodies(modelsCss, '.modelLayout')
    expect(layoutBody).toMatch(/grid-template-rows:\s*minmax\(0,\s*1fr\)/)
    expect(layoutBody).toMatch(/max-height:\s*clamp\(/)
    const pageLayoutBody = allRuleBodies(modelsCss, '.cardModelsPage .modelLayout')
    expect(pageLayoutBody).toMatch(/max-height:\s*none/)
    expect(allRuleBodies(modelsCss, '.cardModelsPage .modelDetails')).not.toMatch(/overflow(?:-y)?:\s*visible/)
    const stackedMatch = modelsCss.match(/@container\s*\(max-width:\s*440px\)\s*\{([\s\S]*?)\n\}/)
    expect(stackedMatch, '@container (max-width: 440px) block must exist').not.toBeNull()
    expect(stackedMatch![1]).toMatch(/grid-template-rows:\s*auto/)
  })

  it('keeps the tab strip visible and lets the page scroll below the pane minimum', () => {
    const pageSource = readFileSync(new URL('../../src/client/pages/Page.tsx', import.meta.url), 'utf8')
    expect(pageSource).toContain('data-page-tab={tab}')
    expect(allRuleBodies(pageCss, '.head')).toMatch(/flex:\s*none/)
    expect(allRuleBodies(pageCss, '.head')).not.toMatch(/margin-bottom\s*:/)
    expect(allRuleBodies(pageCss, '.tabs')).toMatch(/flex:\s*none/)
    expect(allRuleBodies(pageCss, '.scroller')).toMatch(/overflow-y:\s*auto/)
    expect(allRuleBodies(pageCss, ".root[data-page-tab='models'] .scroller")).toMatch(/display:\s*flex/)
    expect(allRuleBodies(pageCss, ".root[data-page-tab='models'] .body")).toMatch(/display:\s*flex/)
    for (const selector of ['page', 'body', 'settingsPage']) {
      const body = allRuleBodies(pageCss, `.root[data-page-tab='models'] .${selector}`)
      expect(body, selector).toMatch(/flex:\s*1 0 auto/)
    }
    for (const selector of ['.cardModelsPage', '.cardModelsPage > .modelsBody', '.cardModelsPage .modelPanel', '.limitsEditor']) {
      expect(allRuleBodies(modelsCss, selector), selector).toMatch(/flex:\s*1 0 auto/)
    }
  })

  it('reserves space for the split panes without sizing the page to the entire catalog', () => {
    expect(allRuleBodies(modelsCss, '.cardModelsPage .modelLayout')).toMatch(/min-height:\s*144px/)
    expect(modelsCss).toMatch(/@media\s*\(height > 480px\)\s*\{\s*@container\s*\(width > 440px\)\s*\{\s*\.cardModelsPage \.modelLayout\s*\{\s*contain:\s*size/)
  })

  it('keeps both model panes scrollable with parent scroll chaining and contained outer scrollers', () => {
    for (const selector of ['.modelList', '.modelDetailScroll']) {
      const body = allRuleBodies(modelsCss, selector)
      expect(body, `${selector} must scroll vertically`).toMatch(/overflow-y:\s*auto/)
      expect(body, `${selector} must allow shrinking to its grid track`).toMatch(/min-height:\s*0/)
      expect(body, `${selector} must allow vertical scroll chaining to the parent page`).toMatch(/overscroll-behavior-y:\s*auto/)
      expect(body, `${selector} must not trap vertical overscroll`).not.toMatch(/overscroll-behavior:\s*contain/)
      expect(body, `${selector} must reserve scrollbar gutter`).toMatch(/scrollbar-gutter:\s*stable/)
      expect(body, `${selector} must reserve keyboard scroll padding`).toMatch(/scroll-padding-block:\s*6px/)
      expect(body, `${selector} must set accessible scrollbar width`).toMatch(/scrollbar-width:\s*auto/)
      expect(body, `${selector} must use contrast-checked thumb token`).toContain('--go-border-strong')
    }
    expect(allRuleBodies(sectionCss, '.pageBody')).toMatch(/overscroll-behavior:\s*contain/)
    expect(allRuleBodies(pageCss, '.scroller')).toMatch(/overscroll-behavior:\s*contain/)
    expect(sectionCss).toContain('@supports not (scrollbar-color: auto)')
    expect(modelsCss).toContain('@supports not (scrollbar-color: auto)')
    expect(pageCss).toContain('@supports not (scrollbar-color: auto)')
  })

  it('contains horizontal overscroll and uses contrast-checked scrollbars on page tabs, analytics, and usage popover', () => {
    expect(allRuleBodies(pageCss, '.tabs')).toMatch(/overscroll-behavior-x:\s*contain/)
    expect(allRuleBodies(analyticsCss, '.shell[role="dialog"]')).toMatch(/overscroll-behavior:\s*contain/)
    expect(allRuleBodies(analyticsCss, '.chartScroll')).toMatch(/overscroll-behavior-x:\s*contain/)
    expect(allRuleBodies(analyticsCss, '.tableScroll')).toMatch(/overscroll-behavior-x:\s*contain/)
    expect(analyticsCss).toContain('--go-border-strong')
    expect(analyticsCss).toContain('@supports not (scrollbar-color: auto)')
    expect(allRuleBodies(pillCss, '.body')).toContain('--go-border-strong')
  })

  it('keeps the sidebar width responsive and the composer portal themed', () => {
    const sidebar = readFileSync(new URL('../../src/client/usage/SidebarQuota.module.css', import.meta.url), 'utf8')
    const composer = readFileSync(new URL('../../src/client/usage/ComposerUsage.module.css', import.meta.url), 'utf8')
    expect(allRuleBodies(sidebar, '.sidebarCard')).toMatch(/container-type:\s*inline-size/)
    expect(allRuleBodies(sidebar, '.sidebarCard')).not.toContain('container-type: size')
    expect(allRuleBodies(composer, '.panel')).toMatch(/font-family:\s*var\(--go-font\)/)
    expect(allRuleBodies(composer, '.barButton i')).toContain('var(--go-chart-bar-opacity, .88)')
    expect(allRuleBodies(sidebar, '.sidebarTrendBar i')).toContain('var(--go-chart-bar-opacity, .88)')
  })

  it('enables inline container queries on console settings pages without constraining height', () => {
    const settingsPagesCss = allRuleBodies(pageCss, '.settingsPage')
    expect(settingsPagesCss).toMatch(/container-type:\s*inline-size/)
    expect(settingsPagesCss).not.toContain('container-type: size')
  })
})

describe('history dialog KPI grid (#132)', () => {
  const analyticsCss = readFileSync(new URL('../../src/client/usage/AnalyticsDialog.module.css', import.meta.url), 'utf8')

  function containerBlock(maxWidth: number): string | null {
    const start = analyticsCss.indexOf(`@container (max-width: ${maxWidth}px)`)
    if (start === -1) return null
    const open = analyticsCss.indexOf('{', start)
    let depth = 0
    for (let index = open; index < analyticsCss.length; index += 1) {
      if (analyticsCss[index] === '{') depth += 1
      else if (analyticsCss[index] === '}') {
        depth -= 1
        if (depth === 0) return analyticsCss.slice(open + 1, index)
      }
    }
    return null
  }

  it('measures the dialog itself instead of the window', () => {
    const shell = analyticsCss.match(/(?:^|\n)\.shell\[role="dialog"\]\s*\{([^}]*)\}/)
    expect(shell, 'override the host Modal regardless of stylesheet order').not.toBeNull()
    expect(shell![1]).toContain('width: min(1100px, 100%)')
    expect(shell![1]).toContain('max-height: 100%')
    expect(shell![1]).toContain('overflow: auto')
    expect(analyticsCss).toMatch(/@media \(max-width: 760px\)\s*\{\s*\.shell\[role="dialog"\]\s*\{[^}]*width: auto/)
    expect(shell![1], '.shell must be an inline-size container for the dashboard').toMatch(/container-type:\s*inline-size/)
  })

  it('folds the totals into two rows instead of ellipsizing every value', () => {
    const block = containerBlock(560)
    expect(block, 'the dialog must declare a 560px container query').not.toBeNull()
    expect(block).toMatch(/\.kpis\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/)
    expect(analyticsCss).toMatch(/\.kpis strong\s*\{[^}]*font:\s*\d+\s+var\(--go-fs-xl\)/)
    expect(block, 'a dialog-sized rule must not depend on the viewport').not.toMatch(/\d+(?:\.\d+)?vw/)
  })
})

describe('usage pill monthly alert alignment', () => {
  const pillCss = readFileSync(new URL('../../src/client/usage/UsagePill.module.css', import.meta.url), 'utf8')

  it('keeps monthly alerts aligned with the pill reading font and symmetric separators', () => {
    const alert = pillCss.match(/(?:^|\n)\.monthAlert\s*\{([^}]*)\}/)
    expect(alert, '.monthAlert rule must exist').not.toBeNull()
    expect(alert![1]).toMatch(/font-family:\s*var\(--go-font\)/)
    expect(alert![1]).toMatch(/font-size:\s*inherit/)
    expect(alert![1]).toMatch(/line-height:\s*inherit/)
    expect(pillCss).toMatch(/\.suffixSep\s*\{[^}]*margin-inline:\s*-4px/)
  })
})
