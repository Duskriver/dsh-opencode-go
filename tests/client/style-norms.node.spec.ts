import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const CLIENT_ROOT = fileURLToPath(new URL('../../src/client', import.meta.url))

function listCssFiles(dir: string, base = dir): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...listCssFiles(full, base))
    else if (entry.name.endsWith('.module.css')) out.push(relative(base, full).split(sep).join('/'))
  }
  return out.sort()
}

const cssFiles = listCssFiles(CLIENT_ROOT)
const readCss = (rel: string): string => readFileSync(join(CLIENT_ROOT, rel), 'utf8')

// Strip /* ... */ comments while preserving line count for accurate violation line numbers.
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, match => match.replace(/[^\n]/g, ' '))
}

const ALLOWED_FONT_WEIGHTS = new Set(['400', '500', '600', '700', 'var(--go-display-weight)', 'inherit'])
const ALLOWED_MOTION_MS = new Set(['80ms', '120ms', '240ms'])
const ODD_SPACING_TAIL = /^-?(?:5|7|9|11|13|15)px$/

// Miniature visual preview blocks in Appearance and host-matched settings entry card
// intentionally keep sub-scale spacing proportions.
function isSpacingExempt(file: string, lineIndex: number, lines: readonly string[]): boolean {
  if (file === 'settings/ModelsEntry.module.css') return true
  if (file === 'settings/Appearance.module.css') {
    const start = lines.findIndex(line => line.includes('.panelStylePreview {'))
    const end = lines.findIndex(line => line.includes('@container (max-width: 560px) {'))
    if (start >= 0 && end > start && lineIndex >= start && lineIndex < end) return true
  }
  return false
}

describe('client CSS style norms', () => {
  it('uses only semantic --go-* tokens and color-mix() for colors (no raw hex or non-shadow rgb/hsl)', () => {
    const violations: string[] = []
    for (const file of cssFiles) {
      const lines = stripComments(readCss(file)).split(/\r?\n/)
      lines.forEach((line, index) => {
        if (/#[0-9a-f]{3,8}\b/i.test(line)) {
          violations.push(`${file}:${index + 1} raw hex color: ${line.trim()}`)
        }
        if (/\bhsla?\(/i.test(line)) {
          violations.push(`${file}:${index + 1} raw hsl color: ${line.trim()}`)
        }
        for (const match of line.matchAll(/\brgba?\([^)]*\)/gi)) {
          const isBlackOverlay = /^rgb\(\s*0\s+0\s+0\s*\/\s*\d+%\s*\)$/i.test(match[0])
          if (!isBlackOverlay) violations.push(`${file}:${index + 1} raw rgb color: ${match[0]}`)
        }
      })
    }
    expect(violations).toEqual([])
  })

  it('standardizes pill radii to 999px and keeps segmented inner radii on the shared formula', () => {
    const violations: string[] = []
    for (const file of cssFiles) {
      const lines = stripComments(readCss(file)).split(/\r?\n/)
      lines.forEach((line, index) => {
        if (/\bborder-(?:(?:top|bottom)-(?:left|right)-)?radius\s*:[^;{}]*\b99px\b/.test(line)) {
          violations.push(`${file}:${index + 1} use 999px instead of 99px: ${line.trim()}`)
        }
        if (/calc\(var\(--go-radius-control\)\s*-\s*3px\)|calc\(var\(--go-radius-option\)\s*-\s*1px\)/.test(line)) {
          violations.push(`${file}:${index + 1} outdated segmented inner radius formula: ${line.trim()}`)
        }
      })
    }
    expect(violations).toEqual([])
  })

  it('uses only token font families and the 4-step font-weight scale (400/500/600/700)', () => {
    const violations: string[] = []
    for (const file of cssFiles) {
      const lines = stripComments(readCss(file)).split(/\r?\n/)
      lines.forEach((line, index) => {
        for (const match of line.matchAll(/\bfont-family\s*:\s*([^;{}]+)/g)) {
          const value = match[1]!.trim()
          if (value !== 'inherit' && !value.includes('var(--go-')) {
            violations.push(`${file}:${index + 1} non-token font-family: ${value}`)
          }
        }
        for (const match of line.matchAll(/\bfont-weight\s*:\s*([^;{}]+)/g)) {
          const value = match[1]!.trim()
          if (!ALLOWED_FONT_WEIGHTS.has(value)) {
            violations.push(`${file}:${index + 1} non-standard font-weight: ${value}`)
          }
        }
      })
    }
    expect(violations).toEqual([])
  })

  it('keeps UI transitions on the 120ms / 240ms motion scale', () => {
    const violations: string[] = []
    for (const file of cssFiles) {
      const lines = stripComments(readCss(file)).split(/\r?\n/)
      lines.forEach((line, index) => {
        for (const match of line.matchAll(/\b(?:transition(?:-duration)?|animation(?:-duration)?)\s*:\s*([^;{}]+)/g)) {
          const value = match[1]!.trim()
          for (const dur of value.matchAll(/(?<![\w.])(\d*\.?\d+)(ms|s)\b/g)) {
            const token = dur[0]
            const unit = dur[2]
            if (unit === 'ms') {
              if (!ALLOWED_MOTION_MS.has(token)) {
                violations.push(`${file}:${index + 1} non-standard duration ${token}: ${value}`)
              }
            } else if (unit === 's') {
              const seconds = Number(dur[1])
              const isSpinner = /spin\s+\.8s/.test(value)
              if (!isSpinner && seconds < 1) {
                violations.push(`${file}:${index + 1} sub-second duration ${token} should use 120ms or 240ms: ${value}`)
              }
            }
          }
        }
      })
    }
    expect(violations).toEqual([])
  })

  it('avoids odd tail spacing pixels and redundant spacing shorthands in standard UI rules', () => {
    const violations: string[] = []
    for (const file of cssFiles) {
      const rawLines = readCss(file).split(/\r?\n/)
      const lines = stripComments(rawLines.join('\n')).split(/\r?\n/)
      lines.forEach((line, index) => {
        for (const match of line.matchAll(/(?<![a-z-])((?:padding|margin)(?:-(?:top|right|bottom|left|inline|block|inline-start|inline-end|block-start|block-end))?|(?:row-|column-)?gap)\s*:\s*([^;{}]+)/g)) {
          const prop = match[1]!
          const value = match[2]!.trim()
          const tokens = value.match(/(?:var\([^)]+\)|calc\([^)]+\)|[^\s]+)/g) ?? []
          if ((tokens.length === 2 && tokens[0] === tokens[1])
            || (tokens.length === 3 && tokens[0] === tokens[2])
            || (tokens.length === 4 && tokens[0] === tokens[2] && tokens[1] === tokens[3])) {
            violations.push(`${file}:${index + 1} redundant shorthand: ${prop}: ${value}`)
          }
          if (isSpacingExempt(file, index, rawLines)) continue
          const cleaned = value.replace(/(?:calc|var|min|max|clamp)\([^)]*\)/g, '')
          for (const token of cleaned.split(/\s+/)) {
            if (ODD_SPACING_TAIL.test(token)) {
              violations.push(`${file}:${index + 1} odd tail spacing ${token}: ${prop}: ${value}`)
            }
          }
        }
      })
    }
    expect(violations).toEqual([])
  })

  it('centralizes segmented control track and selection styling in Segmented.module.css', () => {
    const segmentedCss = readCss('Segmented.module.css')
    expect(segmentedCss).toContain(':where(.track, .sliding)')
    expect(segmentedCss).toContain(':where(.mini)')
    expect(segmentedCss).toContain('calc(var(--go-radius-control) - 2px)')
    expect(segmentedCss).toContain('calc(var(--go-radius-small) - 1px)')
    expect(segmentedCss).toContain('border-color: var(--go-border-elevated)')

    const duplicateTracks: string[] = []
    for (const file of cssFiles) {
      if (file === 'Segmented.module.css') continue
      const content = stripComments(readCss(file))
      // Section.module.css intentionally layers an opaque sticky backdrop over --go-segment-track.
      if (file !== 'settings/Section.module.css' && content.includes('var(--go-segment-track)')) {
        duplicateTracks.push(`${file} defines its own --go-segment-track`)
      }
      // Fields.module.css animates an explicit sliding thumb; Appearance.module.css uses large chip cards.
      if (file !== 'settings/Fields.module.css' && file !== 'settings/Appearance.module.css'
        && content.includes('var(--go-segment-selected)')) {
        duplicateTracks.push(`${file} defines its own --go-segment-selected`)
      }
    }
    expect(duplicateTracks).toEqual([])
  })
})
