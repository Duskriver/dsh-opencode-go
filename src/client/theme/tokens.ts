import type { CSSProperties } from 'react'

/**
 * UI style conventions across `src/client/**\/*.module.css` (enforced by tests/client/style-norms.spec.ts):
 * - Color: semantic `--go-*` tokens and `color-mix()` only (no raw hex).
 * - Radius: `--go-radius-*` tokens; `999px` for pills; nested segmented items use
 *   `calc(var(--go-radius-control) - 2px)` (standard) or `calc(var(--go-radius-small) - 1px)` (mini).
 * - Typography: `--go-font` / `--go-display-font` / `--go-number-font`, `--go-fs-*` scale,
 *   and weights `400 / 500 / 600 / 700` (plus `--go-display-weight`).
 * - Spacing: even px steps (`0 / 2 / 4 / 6 / 8 / 10 / 12 / 14 / 16 / 18 / 20 / 24px`, 1/3px hairline).
 * - Motion: `120ms` for interactive feedback, `240ms` for smooth panel/progress transitions (`80ms` reduced).
 * - Segmented controls: compose `src/client/Segmented.module.css` (`.track`, `.sliding`, `.mini`).
 */
export interface GoThemeTokens {
  readonly bg: string
  readonly surface: string
  readonly surface2: string
  readonly border: string
  readonly borderStrong: string
  readonly text: string
  readonly muted: string
  readonly accent: string
  readonly activity: string
  readonly scheme: GoThemeScheme
  readonly accentSoft: string
  readonly onAccent: string
  readonly shadow: string
  readonly success: string
  readonly warning: string
  readonly danger: string
  readonly font: string
  readonly displayFont: string
  readonly numberFont: string
  readonly radiusSmall: string
  readonly radiusControl: string
  readonly radiusPill: string
  readonly radiusOption: string
  readonly radiusCard: string
  readonly radiusPopover: string
  readonly radiusModal: string
  readonly focusWidth: string
  readonly displayWeight: string
  readonly displayTracking: string
}

export type GoThemeScheme = 'dark' | 'light'

const NATIVE_FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif'
const NATIVE_NUMBER_FONT = '"SFMono-Regular", Consolas, "Liberation Mono", monospace'

export const QUOTA_TRACK_PERCENT = 18

// Series order: input, output, cache write, then three additional model colors.
const CHART_PALETTES = {
  light: { series: ['#4176e6', '#17bcae', '#ffa354', '#8275f5', '#ee739e', '#3989a4'], read: '#9eafc7', focus: '#758eaf' },
  dark: { series: ['#7aaaff', '#4ed17e', '#f7ad31', '#a78bfa', '#fa91b5', '#52cbe0'], read: '#5987b5', focus: '#75a1cf' },
} as const

export const NATIVE_THEME_FALLBACKS: Record<GoThemeScheme, GoThemeTokens> = {
  dark: {
    bg: '#0f0f0f', surface: '#212123', surface2: '#292929', border: '#3c3c3d', borderStrong: '#808288',
    text: '#f5f5f5', muted: '#a2a4a6', accent: '#7aaaff', activity: '#7aaaff',
    accentSoft: '#1c2b45',
    scheme: 'dark', onAccent: '#0f0f0f',
    shadow: '0 18px 48px #00000066', success: '#4ed17e', warning: '#f7ad31', danger: '#f87171',
    font: NATIVE_FONT, displayFont: NATIVE_FONT, numberFont: NATIVE_NUMBER_FONT,
    radiusSmall: '4px', radiusControl: '8px', radiusPill: '8px', radiusOption: '8px', radiusCard: '12px', radiusPopover: '12px', radiusModal: '16px',
    focusWidth: '2px', displayWeight: '600', displayTracking: 'normal',
  },
  light: {
    bg: '#fafafa', surface: '#ffffff', surface2: '#f5f5f5', border: '#e5e5e5', borderStrong: '#7f8287',
    text: '#292929', muted: '#65676b', accent: '#4176e6', activity: '#4176e6',
    accentSoft: '#edf3fe',
    scheme: 'light', onAccent: '#ffffff',
    shadow: '0 18px 48px #00000026', success: '#2f7d4f', warning: '#9a5b07', danger: '#b4232d',
    font: NATIVE_FONT, displayFont: NATIVE_FONT, numberFont: NATIVE_NUMBER_FONT,
    radiusSmall: '4px', radiusControl: '8px', radiusPill: '8px', radiusOption: '8px', radiusCard: '12px', radiusPopover: '12px', radiusModal: '16px',
    focusWidth: '2px', displayWeight: '600', displayTracking: 'normal',
  },
}

function nativeTheme(scheme: GoThemeScheme): GoThemeTokens {
  const fallback = NATIVE_THEME_FALLBACKS[scheme]
  return {
    bg: `var(--dsw-alias-bg-base, ${fallback.bg})`,
    surface: `var(--dsw-alias-bg-layer-1, ${fallback.surface})`,
    surface2: `var(--dsw-alias-bg-layer-2, ${fallback.surface2})`,
    border: `var(--dsw-alias-border-l1, ${fallback.border})`,
    borderStrong: `var(--dsw-alias-label-tertiary, ${fallback.borderStrong})`,
    text: `var(--dsw-alias-label-primary, ${fallback.text})`,
    muted: `var(--dsw-alias-label-secondary, ${fallback.muted})`,
    accent: `var(--dsw-alias-brand-primary, ${fallback.accent})`,
    activity: `var(--dsw-alias-state-business-primary, ${fallback.activity})`,
    scheme,
    accentSoft: `color-mix(in srgb, var(--dsw-alias-brand-primary, ${fallback.accent}) 16%, var(--dsw-alias-bg-base, ${fallback.bg}))`,
    onAccent: `var(--dsw-alias-bg-base, ${fallback.onAccent})`,
    shadow: `var(--dsw-elevation-prominent, ${fallback.shadow})`,
    success: `var(--dsw-alias-state-success-primary, ${fallback.success})`,
    warning: `var(--dsw-alias-state-warn-primary, ${fallback.warning})`,
    danger: `var(--dsw-alias-state-error-primary, ${fallback.danger})`,
    font: `var(--dsw-font-family, var(--dsh-font-family-text, ${fallback.font}))`,
    displayFont: `var(--dsw-font-family, var(--dsh-font-family-text, ${fallback.displayFont}))`,
    numberFont: `var(--ds-font-family-code, var(--dsh-font-family-code, ${fallback.numberFont}))`,
    radiusSmall: `var(--dsw-radius-xs, ${fallback.radiusSmall})`,
    radiusControl: `var(--dsw-radius-sm, ${fallback.radiusControl})`,
    radiusPill: `var(--dsw-radius-sm, ${fallback.radiusPill})`,
    radiusOption: `var(--dsw-radius-sm, ${fallback.radiusOption})`,
    radiusCard: `var(--dsw-radius-md, ${fallback.radiusCard})`,
    radiusPopover: `var(--dsw-radius-md, ${fallback.radiusPopover})`,
    radiusModal: `var(--dsw-radius-lg, ${fallback.radiusModal})`,
    focusWidth: `var(--dsw-focus-ring-width, ${fallback.focusWidth})`,
    displayWeight: fallback.displayWeight,
    displayTracking: fallback.displayTracking,
  }
}

export const GO_THEME_TOKENS: Record<GoThemeScheme, GoThemeTokens> = {
  dark: nativeTheme('dark'),
  light: nativeTheme('light'),
}

const themeStyleCache = new WeakMap<GoThemeTokens, CSSProperties>()

export function themeStyle(tokens: GoThemeTokens): CSSProperties {
  let style = themeStyleCache.get(tokens)
  if (style) return style
  const chart = CHART_PALETTES[tokens.scheme]
  // DSH dark maps bg-module-platform to the same #353638 as bg-layer-3 (brightest layer),
  // whereas light uses it as a recessed well. Keep dark sunken between bg and surface,
  // panel backdrops on layer-1, and segmented tracks translucent so they adapt to any host surface.
  const dark = tokens.scheme === 'dark'
  const platform = `var(--dsw-alias-bg-module-platform, ${tokens.surface2})`
  const elevated = `var(--dsw-alias-bg-layer-3, ${dark ? `color-mix(in srgb, ${tokens.surface2} 94%, #ffffff)` : tokens.surface})`
  const hover = `var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, ${tokens.text} ${dark ? 8 : 6}%, transparent))`
  const active = `var(--dsw-alias-interactive-bg-active, color-mix(in srgb, ${tokens.text} ${dark ? 14 : 10}%, transparent))`
  style = {
    // DSH supplies three chart aliases. Keep separate series for additional models.
    '--go-model-0': `var(--dsw-alias-chart-messages, ${chart.series[0]})`,
    '--go-model-1': `var(--dsw-alias-chart-tools, ${chart.series[1]})`,
    '--go-model-2': `var(--dsw-static-amber-400, ${chart.series[2]})`,
    '--go-model-3': `var(--dsw-static-green-400, ${chart.series[3]})`,
    '--go-model-4': chart.series[4],
    '--go-model-5': chart.series[5],
    '--go-chart-cache-read': `var(--dsw-alias-chart-system, ${chart.read})`,
    '--go-chart-cache-focus': `var(--dsw-alias-label-tertiary, ${chart.focus})`,
    '--go-bg': tokens.bg,
    '--go-surface': tokens.surface,
    '--go-surface-2': tokens.surface2,
    '--go-settings-fill': `var(--dsw-alias-settings-card-fill, ${tokens.surface})`,
    '--go-settings-stroke': `var(--dsw-alias-settings-card-stroke, ${tokens.border})`,
    '--go-surface-sunken': dark ? `color-mix(in srgb, ${tokens.bg} 55%, ${tokens.surface})` : platform,
    '--go-surface-panel': dark ? tokens.surface : `var(--dsw-alias-bg-module-platform, ${tokens.bg})`,
    '--go-surface-drawer': tokens.surface2,
    '--go-surface-elevated': elevated,
    '--go-surface-3': elevated,
    '--go-hover': hover,
    '--go-active': active,
    '--go-surface-hover': `color-mix(in srgb, ${tokens.text} 6%, ${tokens.surface})`,
    '--go-elevated-hover': `color-mix(in srgb, ${tokens.text} 7%, ${elevated})`,
    '--go-segment-track': hover,
    '--go-segment-selected': dark ? active : elevated,
    '--go-border': tokens.border,
    '--go-border-subtle': tokens.border,
    '--go-border-strong': tokens.borderStrong,
    '--go-border-elevated': `var(--dsw-alias-border-l2, ${tokens.border})`,
    '--go-text': tokens.text,
    '--go-muted': tokens.muted,
    '--go-muted-soft': `var(--dsw-alias-label-tertiary, ${tokens.muted})`,
    '--go-accent': tokens.accent,
    '--go-activity': tokens.activity,
    '--go-accent-soft': tokens.accentSoft,
    '--go-on-accent': tokens.onAccent,
    '--go-shadow': tokens.shadow,
    '--go-success': tokens.success,
    '--go-warning': tokens.warning,
    '--go-danger': tokens.danger,
    // Small status labels need more contrast than the host's indicator fills.
    '--go-warning-text': `color-mix(in srgb, ${tokens.warning} ${tokens.scheme === 'light' ? 52 : 90}%, ${tokens.text})`,
    '--go-font': tokens.font,
    '--go-display-font': tokens.displayFont,
    '--go-number-font': tokens.numberFont,
    // Keep compact controls readable when DSH scales conversation text.
    '--go-font-size': 'clamp(13px, var(--dsh-content-font-size, 14px), 18px)',
    '--go-fs-2xs': 'max(11px, calc(var(--go-font-size) - 3px))',
    '--go-fs-xs': 'calc(var(--go-font-size) - 2px)',
    '--go-fs-sm': 'calc(var(--go-font-size) - 1px)',
    '--go-fs-md': 'calc(var(--go-font-size) + 1px)',
    '--go-fs-lg': 'calc(var(--go-font-size) + 4px)',
    '--go-fs-xl': 'calc(var(--go-font-size) + 10px)',
    '--go-fs-2xl': 'calc(var(--go-font-size) + 14px)',
    '--go-radius-small': tokens.radiusSmall,
    '--go-radius-control': tokens.radiusControl,
    '--go-radius-pill': tokens.radiusPill,
    '--go-radius-option': tokens.radiusOption,
    '--go-radius-card': tokens.radiusCard,
    '--go-radius-popover': tokens.radiusPopover,
    '--go-radius-modal': tokens.radiusModal,
    '--go-focus-width': tokens.focusWidth,
    '--go-display-weight': tokens.displayWeight,
    '--go-display-tracking': tokens.displayTracking,
    '--go-track': `color-mix(in srgb, ${tokens.text} ${QUOTA_TRACK_PERCENT}%, transparent)`,
  } as CSSProperties
  themeStyleCache.set(tokens, style)
  return style
}
