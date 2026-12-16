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
  readonly accent2: string
  readonly quotaMonthly: string
  readonly accentSoft: string
  readonly onAccent: string
  readonly cacheRead: string
  readonly cacheWrite: string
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

const CLASSIC_FONT = '"Anthropic Sans Web", "Anthropic Sans", "Styrene B", -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif'
const CLASSIC_DISPLAY_FONT = '"Anthropic Serif Web", "Anthropic Serif", "Tiempos Text", Charter, "Songti SC", "Noto Serif SC", SimSun, Georgia, serif'
const CLASSIC_NUMBER_FONT = '"Anthropic Mono Web", "Anthropic Mono", "SFMono-Regular", Consolas, "Liberation Mono", monospace'
const NATIVE_FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif'
const NATIVE_NUMBER_FONT = '"SFMono-Regular", Consolas, "Liberation Mono", monospace'

export const QUOTA_TRACK_PERCENT = 18

export const GO_THEME_FALLBACKS: Record<GoThemeScheme, GoThemeTokens> = {
  dark: {
    bg: '#242422', surface: '#2d2c29', surface2: '#353430', border: '#49473f', borderStrong: '#8a877d',
    text: '#eceae3', muted: '#b7b4a8', accent: '#e7a18a', accent2: '#b09a87',
    accentSoft: '#49342b', quotaMonthly: '#b09a87', onAccent: '#382017', cacheRead: '#8f8678', cacheWrite: '#a5aa8c',
    shadow: '0 18px 48px #00000040', success: '#9bc6a7', warning: '#d6b274', danger: '#e6a09c',
    font: CLASSIC_FONT, displayFont: CLASSIC_DISPLAY_FONT, numberFont: CLASSIC_NUMBER_FONT,
    radiusSmall: '4px', radiusControl: '8px', radiusPill: '99px', radiusOption: '6px', radiusCard: '10px', radiusPopover: '12px', radiusModal: '14px',
    focusWidth: '2px', displayWeight: '400', displayTracking: '-.025em',
  },
  light: {
    bg: '#faf9f5', surface: '#fffefb', surface2: '#f0eee7', border: '#dedbd2', borderStrong: '#736f66',
    text: '#30312e', muted: '#6b6a61', accent: '#a94e35', accent2: '#8a735f',
    accentSoft: '#f5e7df', quotaMonthly: '#8a735f', onAccent: '#ffffff', cacheRead: '#8a7766', cacheWrite: '#787c6b',
    shadow: '0 18px 48px #28261b18', success: '#38654c', warning: '#8c6526', danger: '#a83e42',
    font: CLASSIC_FONT, displayFont: CLASSIC_DISPLAY_FONT, numberFont: CLASSIC_NUMBER_FONT,
    radiusSmall: '4px', radiusControl: '8px', radiusPill: '99px', radiusOption: '6px', radiusCard: '10px', radiusPopover: '12px', radiusModal: '14px',
    focusWidth: '2px', displayWeight: '400', displayTracking: '-.025em',
  },
}

export const NATIVE_THEME_FALLBACKS: Record<GoThemeScheme, GoThemeTokens> = {
  dark: {
    bg: '#0f0f0f', surface: '#212123', surface2: '#292929', border: '#3c3c3d', borderStrong: '#808288',
    text: '#f5f5f5', muted: '#a2a4a6', accent: '#7aaaff', accent2: '#4ed17e',
    accentSoft: '#1c2b45', quotaMonthly: '#a78bfa', onAccent: '#0f0f0f', cacheRead: '#a2a4a6', cacheWrite: '#f7ad31',
    shadow: '0 18px 48px #00000066', success: '#4ed17e', warning: '#f7ad31', danger: '#f87171',
    font: NATIVE_FONT, displayFont: NATIVE_FONT, numberFont: NATIVE_NUMBER_FONT,
    radiusSmall: '4px', radiusControl: '8px', radiusPill: '8px', radiusOption: '8px', radiusCard: '12px', radiusPopover: '12px', radiusModal: '16px',
    focusWidth: '2px', displayWeight: '600', displayTracking: 'normal',
  },
  light: {
    bg: '#fafafa', surface: '#ffffff', surface2: '#f5f5f5', border: '#e5e5e5', borderStrong: '#7f8287',
    text: '#292929', muted: '#65676b', accent: '#4176e6', accent2: '#2f7d4f',
    accentSoft: '#edf3fe', quotaMonthly: '#7c5ce6', onAccent: '#ffffff', cacheRead: '#65676b', cacheWrite: '#9a5b07',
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
    accent2: fallback.accent2,
    quotaMonthly: fallback.quotaMonthly,
    accentSoft: `color-mix(in srgb, var(--dsw-alias-brand-primary, ${fallback.accent}) 16%, var(--dsw-alias-bg-base, ${fallback.bg}))`,
    onAccent: `var(--dsw-alias-bg-base, ${fallback.onAccent})`,
    cacheRead: fallback.cacheRead,
    cacheWrite: fallback.cacheWrite,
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
  style = {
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
    '--go-accent-2': tokens.accent2,
    '--go-quota-monthly': tokens.quotaMonthly,
    '--go-accent-soft': tokens.accentSoft,
    '--go-on-accent': tokens.onAccent,
    '--go-cache-read': tokens.cacheRead,
    '--go-cache-write': tokens.cacheWrite,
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
