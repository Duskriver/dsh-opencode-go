import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { GO_THEME_TOKENS, NATIVE_THEME_FALLBACKS, QUOTA_TRACK_PERCENT, themeStyle, type GoThemeScheme, type GoThemeTokens } from '../../src/client/theme/tokens.ts'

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

describe('DSH local fallbacks', () => {
  const fallbacks = NATIVE_THEME_FALLBACKS
  it.each(SCHEMES)('keeps the accent legible on every surface in %s', scheme => {
    const tokens = fallbacks[scheme]
    for (const surface of SURFACES) {
      expectContrastAtLeast3(tokens.accent, tokens[surface], scheme + ' accent/' + surface)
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
      expectQuotaTrackVisible(track, tokens[surface], `${scheme} track/${surface}`)
      expectContrastAtLeast3(tokens.activity, tokens[surface], scheme + ' fill/' + surface)
      expect(contrast(tokens.activity, track), scheme + ' fill/track ' + surface).toBeGreaterThanOrEqual(2.5)
    }
  })
})

const HOST_SURFACE_ANCHORS: Record<GoThemeScheme, readonly string[]> = {
  light: ['#ffffff', '#fafafa', '#f5f5f5'],
  dark: ['#151517', '#232324', '#2c2c2e'],
}

const QUOTA_TRACK_ALPHA = QUOTA_TRACK_PERCENT / 100

function expectQuotaTrackVisible(track: string, surface: string, label: string): void {
  expect(contrast(track, surface), `${label}: track ${track} on ${surface}`).toBeGreaterThanOrEqual(1.3)
}

describe('Host control and track contrast fallbacks', () => {
  it.each(SCHEMES)('keeps the strong border at WCAG 1.4.11 3:1 across the Host surface range in %s', scheme => {
    const tokens = NATIVE_THEME_FALLBACKS[scheme]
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
    const tokens = GO_THEME_TOKENS[scheme], fallback = NATIVE_THEME_FALLBACKS[scheme]
    const mapped: ReadonlyArray<readonly [keyof GoThemeTokens, string]> = [
      ['bg', '--dsw-alias-bg-base'],
      ['surface', '--dsw-alias-bg-layer-1'],
      ['surface2', '--dsw-alias-bg-layer-2'],
      ['border', '--dsw-alias-border-l1'],
      ['text', '--dsw-alias-label-primary'],
      ['muted', '--dsw-alias-label-secondary'],
      ['accent', '--dsw-alias-brand-primary'],
      ['activity', '--dsw-alias-state-business-primary'],
      ['borderStrong', '--dsw-alias-label-tertiary'],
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
  })

  it.each(SCHEMES)('uses Host typography, radii and focus geometry in %s', scheme => {
    const tokens = GO_THEME_TOKENS[scheme]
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

interface Rgba {
  r: number
  g: number
  b: number
  a: number
}

function splitTopLevel(input: string, delimiter: string): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let index = 0; index < input.length; index += 1) {
    const ch = input[index]
    if (ch === '(') depth += 1
    else if (ch === ')') depth -= 1
    else if (ch === delimiter && depth === 0) {
      parts.push(input.slice(start, index).trim())
      start = index + 1
    }
  }
  parts.push(input.slice(start).trim())
  return parts
}

function parseColor(raw: string, vars: Readonly<Record<string, string>>): Rgba {
  const value = raw.trim()
  if (value === 'transparent') return { r: 0, g: 0, b: 0, a: 0 }
  if (value.startsWith('var(') && value.endsWith(')')) {
    const inner = value.slice(4, -1)
    const parts = splitTopLevel(inner, ',')
    const name = parts[0]!
    if (name in vars) return parseColor(vars[name]!, vars)
    const fallback = parts.slice(1).join(',').trim()
    if (!fallback) throw new Error(`Unresolved CSS variable: ${name}`)
    return parseColor(fallback, vars)
  }
  if (value.startsWith('color-mix(') && value.endsWith(')')) {
    const inner = value.slice('color-mix('.length, -1)
    const parts = splitTopLevel(inner, ',')
    const parseStop = (stop: string): { color: Rgba; weight?: number } => {
      const match = stop.match(/^(.*?)\s+(\d+(?:\.\d+)?)%$/)
      if (match) return { color: parseColor(match[1]!, vars), weight: Number(match[2]) / 100 }
      return { color: parseColor(stop, vars) }
    }
    const first = parseStop(parts[1]!)
    const second = parseStop(parts[2]!)
    const w1 = first.weight ?? (second.weight !== undefined ? 1 - second.weight : 0.5)
    const w2 = second.weight ?? (1 - w1)
    const a = first.color.a * w1 + second.color.a * w2
    if (a === 0) return { r: 0, g: 0, b: 0, a: 0 }
    return {
      r: (first.color.r * first.color.a * w1 + second.color.r * second.color.a * w2) / a,
      g: (first.color.g * first.color.a * w1 + second.color.g * second.color.a * w2) / a,
      b: (first.color.b * first.color.a * w1 + second.color.b * second.color.a * w2) / a,
      a,
    }
  }
  const rgbaMatch = value.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/)
  if (rgbaMatch) {
    return {
      r: Number(rgbaMatch[1]),
      g: Number(rgbaMatch[2]),
      b: Number(rgbaMatch[3]),
      a: rgbaMatch[4] === undefined ? 1 : Number(rgbaMatch[4]),
    }
  }
  if (/^#[0-9a-f]{6}$/i.test(value)) {
    return {
      r: parseInt(value.slice(1, 3), 16),
      g: parseInt(value.slice(3, 5), 16),
      b: parseInt(value.slice(5, 7), 16),
      a: 1,
    }
  }
  throw new Error(`Unsupported color expression: ${value}`)
}

function composite(fg: Rgba, bg: Rgba): Rgba {
  const a = fg.a + bg.a * (1 - fg.a)
  if (a === 0) return { r: 0, g: 0, b: 0, a: 0 }
  return {
    r: (fg.r * fg.a + bg.r * bg.a * (1 - fg.a)) / a,
    g: (fg.g * fg.a + bg.g * bg.a * (1 - fg.a)) / a,
    b: (fg.b * fg.a + bg.b * bg.a * (1 - fg.a)) / a,
    a,
  }
}

function toHex(color: Rgba): string {
  const channel = (value: number): string => Math.round(Math.max(0, Math.min(255, value))).toString(16).padStart(2, '0')
  return `#${channel(color.r)}${channel(color.g)}${channel(color.b)}`
}

function rgbDistance(first: Rgba, second: Rgba): number {
  return Math.max(Math.abs(first.r - second.r), Math.abs(first.g - second.g), Math.abs(first.b - second.b))
}

// Mirrors @deepseek-ai/dsh-client-ui-theme/src/styles/design-platform.css & base.css.
const DSH_HOST_VARS: Record<GoThemeScheme, Readonly<Record<string, string>>> = {
  light: {
    '--dsw-alias-bg-base': '#ffffff',
    '--dsw-alias-bg-layer-1': '#ffffff',
    '--dsw-alias-bg-layer-2': '#ffffff',
    '--dsw-alias-bg-layer-3': '#ffffff',
    '--dsw-alias-settings-card-fill': '#ffffff',
    '--dsw-alias-bg-module-platform': '#f5f6f7',
    '--dsw-alias-interactive-bg-hover': 'rgba(38, 49, 72, 0.06)',
    '--dsw-alias-interactive-bg-active': 'rgba(38, 49, 72, 0.1)',
    '--dsw-alias-label-primary': '#0f1115',
  },
  dark: {
    '--dsw-alias-bg-base': '#151517',
    '--dsw-alias-bg-layer-1': '#232324',
    '--dsw-alias-bg-layer-2': '#2c2c2e',
    '--dsw-alias-bg-layer-3': '#353638',
    '--dsw-alias-settings-card-fill': '#2c2c2e',
    '--dsw-alias-bg-module-platform': '#353638',
    '--dsw-alias-interactive-bg-hover': 'rgba(255, 255, 255, 0.08)',
    '--dsw-alias-interactive-bg-active': 'rgba(255, 255, 255, 0.14)',
    '--dsw-alias-label-primary': '#f9fafb',
  },
}

describe('themeStyle', () => {
  it('maintains a strictly ascending dark surface ladder in both DSH and fallback modes', () => {
    const style = themeStyle(GO_THEME_TOKENS.dark) as Record<string, string>
    const ladder = [
      '--go-bg',
      '--go-surface-sunken',
      '--go-surface',
      '--go-surface-2',
      '--go-surface-elevated',
      '--go-elevated-hover',
    ] as const
    for (const [env, vars] of [['DSH dark', DSH_HOST_VARS.dark], ['fallback dark', {}]] as const) {
      const lum = ladder.map(token => {
        const resolved = parseColor(style[token]!, vars)
        expect(resolved.a, `${env} ${token} must be opaque`).toBe(1)
        return luminance(toHex(resolved))
      })
      for (let index = 1; index < ladder.length; index += 1) {
        expect(lum[index], `${env}: ${ladder[index]} must be brighter than ${ladder[index - 1]}`)
          .toBeGreaterThan(lum[index - 1]!)
      }
    }
  })

  it.each(SCHEMES)('keeps segmented tracks and active selections distinct on every host surface in %s', scheme => {
    const style = themeStyle(GO_THEME_TOKENS[scheme]) as Record<string, string>
    const hostSurfaces = ['--go-bg', '--go-surface', '--go-settings-fill', '--go-surface-sunken'] as const
    for (const [env, vars] of [[`DSH ${scheme}`, DSH_HOST_VARS[scheme]], [`fallback ${scheme}`, {}]] as const) {
      const textHex = toHex(parseColor(style['--go-text']!, vars))
      const trackRaw = parseColor(style['--go-segment-track']!, vars)
      const selectedRaw = parseColor(style['--go-segment-selected']!, vars)
      for (const surface of hostSurfaces) {
        const host = parseColor(style[surface]!, vars)
        const track = composite(trackRaw, host)
        const selected = composite(selectedRaw, track)
        expect(rgbDistance(track, host), `${env}: track on ${surface}`).toBeGreaterThanOrEqual(5)
        expect(rgbDistance(selected, track), `${env}: selected on ${surface}`).toBeGreaterThanOrEqual(8)
        expect(contrast(textHex, toHex(selected)), `${env}: text on selected (${surface})`).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  it.each(SCHEMES)('keeps tonal panels, elevated inner cards, and hover/active states distinct in %s', scheme => {
    const style = themeStyle(GO_THEME_TOKENS[scheme]) as Record<string, string>
    for (const [env, vars] of [[`DSH ${scheme}`, DSH_HOST_VARS[scheme]], [`fallback ${scheme}`, {}]] as const) {
      const panel = parseColor(style['--go-surface-panel']!, vars)
      const elevated = parseColor(style['--go-surface-elevated']!, vars)
      const elevatedHover = parseColor(style['--go-elevated-hover']!, vars)
      expect(rgbDistance(elevated, panel), `${env}: tonal card vs panel`).toBeGreaterThanOrEqual(5)
      expect(rgbDistance(elevatedHover, elevated), `${env}: tonal hover vs card`).toBeGreaterThanOrEqual(8)
      expect(rgbDistance(elevatedHover, panel), `${env}: tonal hover vs panel`).toBeGreaterThanOrEqual(5)

      const surface = parseColor(style['--go-surface']!, vars)
      const surfaceHover = parseColor(style['--go-surface-hover']!, vars)
      expect(surfaceHover.a, `${env}: --go-surface-hover must be opaque for sticky columns`).toBe(1)
      expect(rgbDistance(surfaceHover, surface), `${env}: surface hover vs surface`).toBeGreaterThanOrEqual(8)

      const hoverOver = composite(parseColor(style['--go-hover']!, vars), surface)
      const activeOver = composite(parseColor(style['--go-active']!, vars), surface)
      expect(rgbDistance(hoverOver, surface), `${env}: hover over surface`).toBeGreaterThanOrEqual(6)
      expect(rgbDistance(activeOver, hoverOver), `${env}: active over surface vs hover`).toBeGreaterThanOrEqual(6)
    }
  })

  it.each(SCHEMES)('inherits host chart, surface and text scale in %s', scheme => {
    const style = themeStyle(GO_THEME_TOKENS[scheme]) as Record<string, string>
    expect(style['--go-model-0']).toContain('--dsw-alias-chart-messages')
    expect(style['--go-model-1']).toContain('--dsw-alias-chart-tools')
    expect(style['--go-chart-cache-read']).toContain('--dsw-alias-chart-system')
    expect(style['--go-surface-sunken']).toContain(
      scheme === 'light' ? '--dsw-alias-bg-module-platform' : '--dsw-alias-bg-base',
    )
    expect(style['--go-surface-elevated']).toContain('--dsw-alias-bg-layer-3')
    expect(style['--go-segment-track']).toContain('--dsw-alias-interactive-bg-hover')
    expect(style['--go-active']).toContain('--dsw-alias-interactive-bg-active')
    expect(style['--go-font-size']).toContain('--dsh-content-font-size')
    expect(style['--go-warning-text']).toContain('--dsw-alias-state-warn-primary')
  })

  it('keeps sticky segmented tracks, tonal hovers, and sticky table rows opaque and non-colliding', () => {
    const sectionCss = readFileSync(new URL('../../src/client/settings/Section.module.css', import.meta.url), 'utf8')
    const pillCss = readFileSync(new URL('../../src/client/usage/UsagePill.module.css', import.meta.url), 'utf8')
    const analyticsCss = readFileSync(new URL('../../src/client/usage/AnalyticsDialog.module.css', import.meta.url), 'utf8')
    expect(sectionCss).toMatch(/\.pageTabs\s*\{[^}]*background:\s*linear-gradient\(var\(--go-segment-track\),\s*var\(--go-segment-track\)\),\s*var\(--go-bg\)/)
    expect(pillCss).toContain('.panel[data-panel-style=\'tonal\'] button.accChip:hover:not(:disabled) { background: var(--go-elevated-hover);')
    expect(pillCss).toContain('.panel[data-panel-style=\'tonal\'] .actions .hist:hover, .panel[data-panel-style=\'tonal\'] .actions .hist:active { background: var(--go-elevated-hover); }')
    expect(pillCss).toContain('.accountPopover[data-panel-style=\'tonal\'] .option:hover:not(:disabled):not([data-selected]) { background: var(--go-elevated-hover); }')
    expect(analyticsCss).toMatch(/\.modelRow\[data-focused='true'\]\s+th\.stickyCol\s*\{\s*background:\s*var\(--go-surface-hover\)/)
  })

  it('publishes every internal derived variable without fetching fonts', () => {
    const style = themeStyle(GO_THEME_TOKENS.light) as Record<string, string>
    const expected = [
      '--go-bg', '--go-surface', '--go-surface-2', '--go-border', '--go-border-strong',
      '--go-text', '--go-muted', '--go-accent', '--go-activity', '--go-accent-soft',
      '--go-on-accent',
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
    const modelBudgetCss = readFileSync(new URL('../../src/client/settings/ModelBudget.module.css', import.meta.url), 'utf8')
    expect(selectCss.split('@supports')[0]).toContain('.picker option')
    expect(modelBudgetCss).not.toMatch(/\.budget(?:Tags\s+|SummaryTag)\[data-tone=/)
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

  it('uses the host activity color for all periods and preserves status overrides', () => {
    for (const [file] of tracks) {
      const css = readFileSync(new URL(`../../src/client/${file}`, import.meta.url), 'utf8')
      expect(css, file).toContain('var(--go-activity)')
      expect(css, file).not.toMatch(/--go-(?:window-color|quota-(?:rolling|weekly|monthly))/)
      expect(css, file).toContain('var(--go-warning)')
      expect(css, file).toContain('var(--go-danger)')
    }
  })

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
    const pageLayoutBody = allRuleBodies(modelsCss, ".modelsGroups[data-surface='page'] .modelLayout")
    expect(pageLayoutBody).toMatch(/max-height:\s*none/)
    expect(allRuleBodies(modelsCss, ".modelsGroups[data-surface='page'] .modelDetails")).not.toMatch(/overflow(?:-y)?:\s*visible/)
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
    for (const selector of [
      ".modelsGroups[data-surface='page']",
      ".modelsGroups[data-surface='page'] .modelsGroup",
      ".modelsGroups[data-surface='page'] .modelsCard",
      ".modelsGroups[data-surface='page'] .modelsBody",
      ".modelsGroups[data-surface='page'] .limitsEditor",
    ]) {
      expect(allRuleBodies(modelsCss, selector), selector).toMatch(/flex:\s*1 0 auto/)
    }
  })

  it('reserves space for the split panes without sizing the page to the entire catalog', () => {
    expect(allRuleBodies(modelsCss, ".modelsGroups[data-surface='page'] .modelLayout")).toMatch(/min-height:\s*144px/)
    expect(modelsCss).toMatch(/@media\s*\(height > 480px\)\s*\{\s*@container\s*\(width > 440px\)\s*\{\s*\.modelsGroups\[data-surface='page'\] \.modelLayout\s*\{\s*contain:\s*size/)
  })

  it('keeps detail fact rows at their intended height and aligns settings group headers across tabs', () => {
    const layoutCss = readFileSync(new URL('../../src/client/settings/SettingsLayout.module.css', import.meta.url), 'utf8')
    const modelDetailsCss = readFileSync(new URL('../../src/client/settings/ModelDetails.module.css', import.meta.url), 'utf8')
    expect(allRuleBodies(modelDetailsCss, '.fact')).toMatch(/box-sizing:\s*border-box/)
    expect(allRuleBodies(modelDetailsCss, '.effortSelect')).toMatch(/box-sizing:\s*border-box/)
    expect(allRuleBodies(layoutCss, '.groupHead')).toMatch(/min-height:\s*28px/)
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

describe('model popover, motion, and font token contracts', () => {
  const modelsCss = readFileSync(new URL('../../src/client/settings/Models.module.css', import.meta.url), 'utf8')
  const modelDetailsCss = readFileSync(new URL('../../src/client/settings/ModelDetails.module.css', import.meta.url), 'utf8')
  const modelBudgetCss = readFileSync(new URL('../../src/client/settings/ModelBudget.module.css', import.meta.url), 'utf8')
  const modelStylesheets = [
    ['Models.module.css', modelsCss],
    ['ModelDetails.module.css', modelDetailsCss],
    ['ModelBudget.module.css', modelBudgetCss],
  ] as const

  function ruleBodies(css: string, selector: string): string {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const matches = [...css.matchAll(new RegExp(`(?:^|\\n)\\s*${escaped}(?:\\s*,[^{]*)?\\s*\\{([^}]*)\\}`, 'g'))]
    return matches.map(match => match[1] ?? '').join('\n')
  }

  function blockAt(source: string, marker: string): { start: number; end: number; body: string } {
    const start = source.indexOf(marker)
    expect(start, `${marker} must exist`).toBeGreaterThanOrEqual(0)
    const open = source.indexOf('{', start)
    let depth = 0
    for (let index = open; index < source.length; index += 1) {
      if (source[index] === '{') depth += 1
      else if (source[index] === '}') {
        depth -= 1
        if (depth === 0) return { start, end: index + 1, body: source.slice(open + 1, index) }
      }
    }
    throw new Error(`Unclosed block for ${marker}`)
  }

  it('keeps the filter popover on a fixed portal layer without clipping-context inset overrides', () => {
    const filterBody = ruleBodies(modelsCss, '.filterPopover')
    expect(filterBody).toMatch(/position:\s*fixed/)
    expect(filterBody).toMatch(/box-sizing:\s*border-box/)
    expect(filterBody).toMatch(/overflow-y:\s*auto/)
    expect(filterBody).not.toMatch(/inset-inline/)
    expect(modelsCss).not.toMatch(/\.modelLayout\s+\.modelPopover/)
    expect(modelsCss).not.toContain('.modelHint')
  })

  it('scales detail heading and spec value sizes from the host content font token', () => {
    const headings = ruleBodies(modelsCss, '.modelDetails h3')
    const specs = ruleBodies(modelDetailsCss, '.specValue')
    for (const [label, body] of [['.modelDetails h3', headings], ['.specValue', specs]] as const) {
      const sizes = [...body.matchAll(/font-size:\s*([^;}]+)/g)].map(match => match[1]!.trim())
      expect(sizes.length, `${label} must declare responsive font sizes`).toBeGreaterThanOrEqual(2)
      for (const size of sizes) {
        expect(size, `${label} font-size "${size}" must scale from var(--go-font-size)`).toContain('var(--go-font-size)')
        expect(size, `${label} font-size "${size}" must not be a raw px value`).not.toMatch(/^\d+(?:\.\d+)?px$/)
      }
    }
  })

  it('disables every non-none transition across model stylesheets under prefers-reduced-motion', () => {
    let totalAnimated = 0
    for (const [name, cssText] of modelStylesheets) {
      const reduced = blockAt(cssText, '@media (prefers-reduced-motion: reduce)')
      const base = cssText.slice(0, reduced.start) + cssText.slice(reduced.end)
      expect(reduced.body, `${name} must reset transition: none`).toMatch(/transition:\s*none/)
      const reducedClasses = new Set([...reduced.body.matchAll(/\.([A-Za-z_][\w-]*)/g)].map(match => match[1]))
      const animatedClasses = new Set<string>()
      for (const match of base.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (!/\btransition\s*:\s*(?!none\b)[^;}]+/.test(match[2]!)) continue
        for (const cls of match[1]!.matchAll(/\.([A-Za-z_][\w-]*)/g)) animatedClasses.add(cls[1]!)
      }
      expect(animatedClasses.size, `${name} should have at least one transitioning class`).toBeGreaterThanOrEqual(1)
      for (const cls of animatedClasses) {
        expect(reducedClasses.has(cls), `${name}: .${cls} missing reduced-motion rule`).toBe(true)
      }
      totalAnimated += animatedClasses.size
    }
    expect(totalAnimated).toBeGreaterThanOrEqual(10)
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
