import type { ReactElement } from 'react'

export const GO_ROW_GEOMETRY = {
  viewBox: 24,
  strokeWidth: 2.05,
  path: 'M12.15 4.25C6.45 3.45 2.5 6.8 2.5 11.85c0 4.92 3.3 7.95 8.02 7.95 1.17 0 2.3-.15 3.13-.55M10.52 14.25v5.55',
  stone: { cx: 10.65, cy: 12.3, r: 3.75 },
  outline: { cx: 17.85, cy: 12.05, r: 3.73, strokeWidth: 1.95 },
} as const

export function GoRowIcon(owner: { size?: number; active?: boolean; className?: string }): ReactElement {
  const size = owner.size ?? 16
  const glyph = GO_ROW_GEOMETRY
  return (
    <svg
      viewBox={'0 0 ' + glyph.viewBox + ' ' + glyph.viewBox}
      width={size}
      height={size}
      className={owner.className}
      fill="none"
      aria-hidden="true"
      style={{ display: 'block' }}
    >
      <path
        d={glyph.path}
        stroke="currentColor"
        strokeWidth={glyph.strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx={glyph.stone.cx} cy={glyph.stone.cy} r={glyph.stone.r} fill="currentColor" />
      <circle cx={glyph.outline.cx} cy={glyph.outline.cy} r={glyph.outline.r}
        stroke="currentColor" strokeWidth={glyph.outline.strokeWidth} />
    </svg>
  )
}
