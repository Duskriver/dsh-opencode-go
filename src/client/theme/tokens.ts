import type { CSSProperties } from 'react'
import type { OpencodeGoTheme } from '../../shared/contracts.ts'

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
  readonly quotaRolling: string
  readonly quotaWeekly: string
  readonly quotaMonthly: string
  readonly chartPalette: keyof typeof CHART_PALETTES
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

export type QuotaWindowKey = 'rolling' | 'weekly' | 'monthly'

export const QUOTA_WINDOW_VAR: Record<QuotaWindowKey, string> = {
  rolling: 'var(--go-quota-rolling)',
  weekly: 'var(--go-quota-weekly)',
  monthly: 'var(--go-quota-monthly)',
}

const quotaToneStyleCache: Record<QuotaWindowKey, CSSProperties> = {
  rolling: { '--go-window-color': QUOTA_WINDOW_VAR.rolling } as CSSProperties,
  weekly: { '--go-window-color': QUOTA_WINDOW_VAR.weekly } as CSSProperties,
  monthly: { '--go-window-color': QUOTA_WINDOW_VAR.monthly } as CSSProperties,
}

export function quotaToneStyle(window: QuotaWindowKey): CSSProperties {
  return quotaToneStyleCache[window]
}

const CLASSIC_FONT = '"Anthropic Sans Web", "Anthropic Sans", "Styrene B", -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif'
const CLASSIC_DISPLAY_FONT = '"Anthropic Serif Web", "Anthropic Serif", "Tiempos Text", Charter, "Songti SC", "Noto Serif SC", SimSun, Georgia, serif'
const CLASSIC_NUMBER_FONT = '"Anthropic Mono Web", "Anthropic Mono", "SFMono-Regular", Consolas, "Liberation Mono", monospace'
const NATIVE_FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif'
const NATIVE_NUMBER_FONT = '"SFMono-Regular", Consolas, "Liberation Mono", monospace'

export const QUOTA_TRACK_PERCENT = 18

// Series order: input, output, cache write, then three additional model colors.
const CHART_PALETTES = {
  nativeLight: { series: ['#4176e6', '#17bcae', '#ffa354', '#8275f5', '#ee739e', '#3989a4'], read: '#9eafc7', focus: '#758eaf' },
  nativeDark: { series: ['#7aaaff', '#4ed17e', '#f7ad31', '#a78bfa', '#fa91b5', '#52cbe0'], read: '#5987b5', focus: '#75a1cf' },
  classicLight: { series: ['#bf6145', '#40977f', '#e5a046', '#9472b8', '#ca7090', '#5289a6'], read: '#efba94', focus: '#da9266' },
  classicDark: { series: ['#e7a18a', '#9bc6a7', '#efbf6c', '#c2a5df', '#ee94a1', '#83c2cb'], read: '#a77c61', focus: '#c48e69' },
} as const

export const GO_THEME_FALLBACKS: Record<GoThemeScheme, GoThemeTokens> = {
  dark: {
    bg: '#242422', surface: '#2d2c29', surface2: '#353430', border: '#49473f', borderStrong: '#8a877d',
    text: '#eceae3', muted: '#b7b4a8', accent: '#e7a18a', activity: '#e7a18a',
    accentSoft: '#49342b', quotaRolling: '#e7a18a', quotaWeekly: '#9bc6a7', quotaMonthly: '#c2a5df',
    chartPalette: 'classicDark', onAccent: '#382017',
    shadow: '0 18px 48px #00000040', success: '#9bc6a7', warning: '#d6b274', danger: '#e6a09c',
    font: CLASSIC_FONT, displayFont: CLASSIC_DISPLAY_FONT, numberFont: CLASSIC_NUMBER_FONT,
    radiusSmall: '4px', radiusControl: '8px', radiusPill: '99px', radiusOption: '6px', radiusCard: '10px', radiusPopover: '12px', radiusModal: '14px',
    focusWidth: '2px', displayWeight: '400', displayTracking: '-.025em',
  },
  light: {
    bg: '#faf9f5', surface: '#fffefb', surface2: '#f0eee7', border: '#dedbd2', borderStrong: '#736f66',
    text: '#30312e', muted: '#6b6a61', accent: '#a94e35', activity: '#a94e35',
    accentSoft: '#f5e7df', quotaRolling: '#a94e35', quotaWeekly: '#297863', quotaMonthly: '#8055a1',
    chartPalette: 'classicLight', onAccent: '#ffffff',
    shadow: '0 18px 48px #28261b18', success: '#38654c', warning: '#8c6526', danger: '#a83e42',
    font: CLASSIC_FONT, displayFont: CLASSIC_DISPLAY_FONT, numberFont: CLASSIC_NUMBER_FONT,
    radiusSmall: '4px', radiusControl: '8px', radiusPill: '99px', radiusOption: '6px', radiusCard: '10px', radiusPopover: '12px', radiusModal: '14px',
    focusWidth: '2px', displayWeight: '400', displayTracking: '-.025em',
  },
}

export const NATIVE_THEME_FALLBACKS: Record<GoThemeScheme, GoThemeTokens> = {
  dark: {
    bg: '#0f0f0f', surface: '#212123', surface2: '#292929', border: '#3c3c3d', borderStrong: '#808288',
    text: '#f5f5f5', muted: '#a2a4a6', accent: '#7aaaff', activity: '#7aaaff',
    accentSoft: '#1c2b45', quotaRolling: '#7aaaff', quotaWeekly: '#45d6bf', quotaMonthly: '#b19aff',
    chartPalette: 'nativeDark', onAccent: '#0f0f0f',
    shadow: '0 18px 48px #00000066', success: '#4ed17e', warning: '#f7ad31', danger: '#f87171',
    font: NATIVE_FONT, displayFont: NATIVE_FONT, numberFont: NATIVE_NUMBER_FONT,
    radiusSmall: '4px', radiusControl: '8px', radiusPill: '8px', radiusOption: '8px', radiusCard: '12px', radiusPopover: '12px', radiusModal: '16px',
    focusWidth: '2px', displayWeight: '600', displayTracking: 'normal',
  },
  light: {
    bg: '#fafafa', surface: '#ffffff', surface2: '#f5f5f5', border: '#e5e5e5', borderStrong: '#7f8287',
    text: '#292929', muted: '#65676b', accent: '#4176e6', activity: '#4176e6',
    accentSoft: '#edf3fe', quotaRolling: '#4176e6', quotaWeekly: '#008677', quotaMonthly: '#7155d9',
    chartPalette: 'nativeLight', onAccent: '#ffffff',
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
    borderStrong: fallback.borderStrong,
    text: `var(--dsw-alias-label-primary, ${fallback.text})`,
    muted: `var(--dsw-alias-label-secondary, ${fallback.muted})`,
    accent: `var(--dsw-alias-brand-primary, ${fallback.accent})`,
    activity: `var(--dsw-alias-state-business-primary, ${fallback.activity})`,
    quotaRolling: `var(--dsw-alias-state-business-primary, ${fallback.quotaRolling})`,
    quotaWeekly: fallback.quotaWeekly,
    quotaMonthly: fallback.quotaMonthly,
    chartPalette: fallback.chartPalette,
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

export const GO_THEME_TOKENS: Record<OpencodeGoTheme, Record<GoThemeScheme, GoThemeTokens>> = {
  native: { dark: nativeTheme('dark'), light: nativeTheme('light') },
  classic: { dark: GO_THEME_FALLBACKS.dark, light: GO_THEME_FALLBACKS.light },
}

const tokenSchemes = new WeakMap<GoThemeTokens, GoThemeScheme>([
  [GO_THEME_FALLBACKS.dark, 'dark'],
  [GO_THEME_FALLBACKS.light, 'light'],
  [NATIVE_THEME_FALLBACKS.dark, 'dark'],
  [NATIVE_THEME_FALLBACKS.light, 'light'],
  [GO_THEME_TOKENS.native.dark, 'dark'],
  [GO_THEME_TOKENS.native.light, 'light'],
])

const themeStyleCache = new WeakMap<GoThemeTokens, CSSProperties>()

export function themeStyle(tokens: GoThemeTokens): CSSProperties {
  let style = themeStyleCache.get(tokens)
  if (style) return style
  const scheme = tokenSchemes.get(tokens) ?? (tokens.bg.trim().toLowerCase().startsWith('#f') ? 'light' : 'dark')
  const dark = scheme === 'dark'
  const chart = CHART_PALETTES[tokens.chartPalette]
  style = {
    '--go-model-0': chart.series[0],
    '--go-model-1': chart.series[1],
    '--go-model-2': chart.series[2],
    '--go-model-3': chart.series[3],
    '--go-model-4': chart.series[4],
    '--go-model-5': chart.series[5],
    '--go-chart-cache-read': chart.read,
    '--go-chart-cache-focus': chart.focus,
    '--go-quota-rolling': tokens.quotaRolling,
    '--go-quota-weekly': tokens.quotaWeekly,
    '--go-quota-monthly': tokens.quotaMonthly,
    '--go-bg': tokens.bg,
    '--go-surface': tokens.surface,
    '--go-surface-2': tokens.surface2,
    '--go-surface-sunken': dark
      ? `color-mix(in srgb, ${tokens.bg} 55%, ${tokens.surface})`
      : `color-mix(in srgb, ${tokens.surface2} 95%, #000000)`,
    '--go-surface-panel': dark
      ? `color-mix(in srgb, ${tokens.bg} 40%, ${tokens.surface})`
      : `color-mix(in srgb, ${tokens.bg} 65%, ${tokens.surface2})`,
    '--go-surface-drawer': dark
      ? `color-mix(in srgb, ${tokens.surface} 80%, ${tokens.bg})`
      : tokens.surface2,
    '--go-surface-elevated': dark
      ? `color-mix(in srgb, ${tokens.surface} 45%, ${tokens.surface2})`
      : `color-mix(in srgb, ${tokens.surface} 40%, #ffffff)`,
    '--go-surface-3': dark
      ? `color-mix(in srgb, ${tokens.surface2} 95%, #ffffff)`
      : `color-mix(in srgb, ${tokens.surface} 45%, ${tokens.surface2})`,
    '--go-border': tokens.border,
    '--go-border-subtle': `color-mix(in srgb, ${tokens.border} 60%, transparent)`,
    '--go-border-strong': tokens.borderStrong,
    '--go-border-elevated': dark
      ? `color-mix(in srgb, ${tokens.borderStrong} 52%, ${tokens.border})`
      : `color-mix(in srgb, ${tokens.borderStrong} 40%, ${tokens.border})`,
    '--go-highlight': dark
      ? 'color-mix(in srgb, #ffffff 7%, transparent)'
      : 'color-mix(in srgb, #ffffff 80%, transparent)',
    '--go-highlight-soft': dark
      ? 'color-mix(in srgb, #ffffff 4%, transparent)'
      : 'color-mix(in srgb, #ffffff 60%, transparent)',
    '--go-card-shadow': dark ? 'inset 0 1px 0 var(--go-highlight-soft)' : '0 1px 2px #0000000b',
    '--go-tile-shadow': dark ? 'inset 0 1px 0 var(--go-highlight), 0 1px 3px #00000033' : '0 1px 3px #00000012',
    '--go-text': tokens.text,
    '--go-muted': tokens.muted,
    '--go-muted-soft': `color-mix(in srgb, ${tokens.muted} 86%, ${tokens.surface})`,
    '--go-accent': tokens.accent,
    '--go-activity': tokens.activity,
    '--go-accent-soft': tokens.accentSoft,
    '--go-on-accent': tokens.onAccent,
    '--go-shadow': tokens.shadow,
    '--go-success': tokens.success,
    '--go-warning': tokens.warning,
    '--go-danger': tokens.danger,
    '--go-font': tokens.font,
    '--go-display-font': tokens.displayFont,
    '--go-number-font': tokens.numberFont,
    '--go-fs-2xs': '11px',
    '--go-fs-xs': '12px',
    '--go-fs-sm': '13px',
    '--go-fs-md': '15px',
    '--go-fs-lg': '18px',
    '--go-fs-xl': '24px',
    '--go-fs-2xl': '28px',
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
