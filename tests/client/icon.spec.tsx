import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { inflateSync } from 'node:zlib'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { GO_ROW_GEOMETRY, GoLogo, GoMark, GoRowIcon } from '../../src/client/GoMark.tsx'

afterEach(() => { cleanup() })

const HAND_DRAWN_GO = 'M12.15 4.25C6.45 3.45 2.5 6.8 2.5 11.85c0 4.92 3.3 7.95 8.02 7.95 1.17 0 2.3-.15 3.13-.55M10.52 14.25v5.55'

function decodeRgbaPng(bytes: Buffer): { width: number; height: number; pixels: Buffer } {
  let offset = 8
  let width = 0
  let height = 0
  let colorType = 0
  let bitDepth = 0
  const data: Buffer[] = []
  while (offset + 8 <= bytes.length) {
    const length = bytes.readUInt32BE(offset)
    const type = bytes.toString('ascii', offset + 4, offset + 8)
    if (type === 'IHDR') {
      width = bytes.readUInt32BE(offset + 8)
      height = bytes.readUInt32BE(offset + 12)
      bitDepth = bytes[offset + 16]!
      colorType = bytes[offset + 17]!
      if (bytes[offset + 20] !== 0) throw new Error('unsupported PNG interlace method')
    } else if (type === 'IDAT') {
      data.push(bytes.subarray(offset + 8, offset + 8 + length))
    } else if (type === 'IEND') break
    offset += 12 + length
  }
  if (bitDepth !== 8) throw new Error(`unsupported PNG bit depth ${bitDepth}`)
  if (colorType !== 6) throw new Error(`unsupported PNG colour type ${colorType}`)
  const channels = 4
  const stride = width * channels
  const raw = inflateSync(Buffer.concat(data))
  if (raw.length !== height * (stride + 1)) throw new Error('unexpected PNG scanline data length')
  const pixels = Buffer.alloc(height * stride)
  let cursor = 0
  for (let y = 0; y < height; y += 1) {
    const filter = raw[cursor]!
    if (filter > 4) throw new Error(`unsupported PNG filter ${filter}`)
    cursor += 1
    const source = raw.subarray(cursor, cursor + stride)
    cursor += stride
    const row = pixels.subarray(y * stride, (y + 1) * stride)
    const previous = y === 0 ? Buffer.alloc(stride) : pixels.subarray((y - 1) * stride, y * stride)
    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? row[x - channels]! : 0
      const above = previous[x]!
      const upperLeft = x >= channels ? previous[x - channels]! : 0
      const value = source[x]!
      if (filter === 0) row[x] = value
      else if (filter === 1) row[x] = (value + left) & 0xff
      else if (filter === 2) row[x] = (value + above) & 0xff
      else if (filter === 3) row[x] = (value + ((left + above) >> 1)) & 0xff
      else {
        const estimate = left + above - upperLeft
        const toLeft = Math.abs(estimate - left)
        const toAbove = Math.abs(estimate - above)
        const toUpperLeft = Math.abs(estimate - upperLeft)
        const predictor = toLeft <= toAbove && toLeft <= toUpperLeft ? left : toAbove <= toUpperLeft ? above : upperLeft
        row[x] = (value + predictor) & 0xff
      }
    }
  }
  return { width, height, pixels }
}

describe('sidebar row mark', () => {
  it('renders the hand-drawn go mark in a 24-unit box', () => {
    const { container } = render(<GoRowIcon size={16} />)
    const svg = container.querySelector('svg') as SVGElement
    expect(svg).not.toBeNull()
    expect(svg.getAttribute('viewBox')).toBe('0 0 24 24')
    expect(svg.getAttribute('width')).toBe('16')
    expect(svg.getAttribute('height')).toBe('16')
    expect(svg.getAttribute('fill')).toBe('none')
    expect(svg.getAttribute('aria-hidden')).toBe('true')
    expect(svg.style.display).toBe('block')

    const path = container.querySelector('path') as SVGPathElement
    expect(path.getAttribute('d')).toBe(HAND_DRAWN_GO)
    expect(path.getAttribute('stroke')).toBe('currentColor')
    expect(path.getAttribute('stroke-width')).toBe('2.05')
    expect(path.getAttribute('stroke-linecap')).toBe('round')
    expect(path.getAttribute('stroke-linejoin')).toBe('round')

    const circles = [...container.querySelectorAll('circle')]
    expect(circles).toHaveLength(2)
    const [stone, outline] = circles as SVGElement[]
    expect(stone.getAttribute('cx')).toBe('10.65')
    expect(stone.getAttribute('cy')).toBe('12.3')
    expect(stone.getAttribute('r')).toBe('3.75')
    expect(stone.getAttribute('fill')).toBe('currentColor')
    expect(outline.getAttribute('cx')).toBe('17.85')
    expect(outline.getAttribute('cy')).toBe('12.05')
    expect(outline.getAttribute('r')).toBe('3.73')
    expect(outline.getAttribute('stroke')).toBe('currentColor')
    expect(outline.getAttribute('stroke-width')).toBe('1.95')
    expect(outline.getAttribute('fill')).toBeNull()
  })

  it('honours the expanded, collapsed and default host sizes', () => {
    const renderAt = (size?: number) => {
      const { container, unmount } = render(size === undefined ? <GoRowIcon /> : <GoRowIcon size={size} />)
      const svg = container.querySelector('svg') as SVGElement
      const size_ = [svg.getAttribute('width'), svg.getAttribute('height')]
      unmount()
      return size_
    }
    expect(renderAt()).toEqual(['16', '16'])
    expect(renderAt(16)).toEqual(['16', '16'])
    expect(renderAt(18)).toEqual(['18', '18'])
    expect(renderAt(24)).toEqual(['24', '24'])
  })

  it('inherits the host colour and never bakes one in', () => {
    const { container } = render(<GoRowIcon size={18} />)
    expect(container.innerHTML).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgb\(|hsl\(/)
    expect(container.innerHTML).toContain('currentColor')
  })

  it('keeps the same geometry when the host marks the row active', () => {
    const idle = render(<GoRowIcon size={16} />)
    const idleHtml = idle.container.innerHTML
    idle.unmount()
    const active = render(<GoRowIcon size={16} active />)
    expect(active.container.innerHTML).toBe(idleHtml)
  })
})

describe('page brand mark', () => {
  it('keeps the wave mark inside the coloured tile', () => {
    const { container } = render(<GoLogo size={32} />)
    const tile = container.querySelector('span') as HTMLElement
    expect(tile).not.toBeNull()
    expect(tile.style.background).toContain('linear-gradient')
    expect(tile.getAttribute('aria-hidden')).toBe('true')

    const mark = tile.querySelector('svg') as SVGElement
    expect(mark.getAttribute('viewBox')).toBe('0 0 16 16')
    expect(mark.getAttribute('width')).toBe('18')
    expect(mark.getAttribute('height')).toBe('18')
    expect(mark.querySelectorAll('path')).toHaveLength(2)
    expect(mark.querySelectorAll('circle')).toHaveLength(1)
  })

  it('scales the nested mark with the tile', () => {
    const { container } = render(<GoLogo size={64} />)
    const mark = container.querySelector('svg') as SVGElement
    expect(mark.getAttribute('width')).toBe('36')
    expect(mark.getAttribute('height')).toBe('36')
  })

  it('renders the standalone wave mark at its requested size', () => {
    const { container } = render(<GoMark size={24} />)
    const mark = container.querySelector('svg') as SVGElement
    expect(mark.getAttribute('viewBox')).toBe('0 0 16 16')
    expect(mark.getAttribute('width')).toBe('24')
    expect(mark.getAttribute('height')).toBe('24')
    expect(mark.getAttribute('aria-hidden')).toBe('true')
  })
})

describe('package icon', () => {
  const png = readFileSync(resolve('assets/icon.png'))
  const source = readFileSync(resolve('assets/icon.svg'), 'utf8')
  const root = new DOMParser().parseFromString(source, 'image/svg+xml').documentElement
  const attrs = (element: Element | null) =>
    Object.fromEntries([...(element?.attributes ?? [])].map(({ name, value }) => [name, value]))
  const gradient = (id: string) => root.querySelector(`linearGradient[id="${id}"]`)
  const stops = (id: string) =>
    [...root.querySelectorAll(`linearGradient[id="${id}"] stop`)].map(stop => stop.getAttribute('stop-color'))
  const precedes = (first: Element | null, second: Element | null) =>
    Boolean(first && second && (first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING))
  const mark = root.querySelector('g[transform]')
  const outline = root.querySelector('path')
  const [stone, hollow] = [...root.querySelectorAll('circle')]

  it('is the manifest icon, ships in the package and stays under the Host size cap', () => {
    const pkg = JSON.parse(readFileSync(resolve('package.json'), 'utf8'))
    expect(pkg.icon).toBe('assets/icon.png')
    expect(pkg.files).toContain('assets/icon.png')
    expect(pkg.files).toContain('assets/icon.svg')
    expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
    expect(Buffer.byteLength(png)).toBeLessThanOrEqual(256 * 1024)
  })

  it('keeps the brand colour on a transparent canvas for both icon surfaces', () => {
    const decoded = decodeRgbaPng(png)
    expect(decoded.width).toBe(512)
    expect(decoded.height).toBe(512)
    const pixel = (x: number, y: number): number[] => {
      const index = (y * decoded.width + x) * 4
      return [
        decoded.pixels[index]!,
        decoded.pixels[index + 1]!,
        decoded.pixels[index + 2]!,
        decoded.pixels[index + 3]!,
      ]
    }
    expect(pixel(0, 0)).toEqual([0, 0, 0, 0])
    expect(pixel(decoded.width - 1, 0)).toEqual([0, 0, 0, 0])
    expect(pixel(0, decoded.height - 1)).toEqual([0, 0, 0, 0])
    expect(pixel(decoded.width - 1, decoded.height - 1)).toEqual([0, 0, 0, 0])
    expect(pixel(259, 91)).toEqual([105, 185, 255, 255])
    expect(pixel(224, 420)).toEqual([74, 124, 238, 255])
    expect(pixel(227, 220)).toEqual([56, 213, 163, 255])
    expect(pixel(227, 340)).toEqual([42, 194, 161, 255])
    expect(pixel(460, 257)).toEqual([90, 155, 247, 255])
    let opaque = 0
    let coloured = 0
    for (let index = 0; index < decoded.pixels.length; index += 4) {
      const red = decoded.pixels[index]!
      const green = decoded.pixels[index + 1]!
      const blue = decoded.pixels[index + 2]!
      if (decoded.pixels[index + 3]! <= 16) continue
      opaque += 1
      if (Math.max(red, green, blue) - Math.min(red, green, blue) > 8) coloured += 1
    }
    expect(opaque).toBeGreaterThan(0)
    expect(coloured / opaque).toBeGreaterThan(0.9)
  })

  it('maps the 24-unit sidebar mark across the 36-unit image canvas without double padding', () => {
    expect(root.getAttribute('viewBox')).toBe('0 0 36 36')
    const placed = /translate\(([\d.]+) ([\d.]+)\) scale\(([\d.]+)\)/.exec(mark?.getAttribute('transform') ?? '')?.slice(1).map(Number)
    expect(placed?.slice(0, 2)).toEqual([0, 0])
    expect(placed?.[2]).toBeCloseTo(36 / GO_ROW_GEOMETRY.viewBox, 4)
    expect(attrs(mark)).toMatchObject({ fill: 'none', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })
  })

  it('traces GO_ROW_GEOMETRY, so the row icon and the package icon cannot drift apart', () => {
    expect(outline?.getAttribute('d')).toBe(GO_ROW_GEOMETRY.path)
    expect(attrs(stone)).toMatchObject({
      cx: String(GO_ROW_GEOMETRY.stone.cx), cy: String(GO_ROW_GEOMETRY.stone.cy), r: String(GO_ROW_GEOMETRY.stone.r),
    })
    expect(attrs(hollow)).toMatchObject({
      cx: String(GO_ROW_GEOMETRY.outline.cx), cy: String(GO_ROW_GEOMETRY.outline.cy), r: String(GO_ROW_GEOMETRY.outline.r),
    })
  })

  it('wears the Host palette: blue outline and hollow stone, green-to-teal filled stone', () => {
    expect(attrs(outline)).toMatchObject({ 'stroke-width': '2.3' })
    expect(outline?.parentElement?.getAttribute('stroke')).toBe('url(#a)')
    expect(attrs(stone)).toMatchObject({ fill: 'url(#b)', stroke: 'none' })
    expect(attrs(hollow)).toMatchObject({ 'stroke-width': '2.15' })
    expect(hollow?.parentElement?.getAttribute('stroke')).toBe('url(#a)')
    expect(hollow?.getAttribute('fill')).toBeNull()
    expect(precedes(outline, stone)).toBe(true)
    expect(precedes(stone, hollow)).toBe(true)
    expect(stops('a')).toEqual(['#69B9FF', '#324DE2'])
    expect(stops('b')).toEqual(['#45E7A4', '#05909D'])
    for (const id of ['a', 'b']) {
      expect(attrs(gradient(id))).toMatchObject({ gradientUnits: 'userSpaceOnUse', x1: '18.004', x2: '18.004', y1: '4.473', y2: '31.425' })
    }
  })

  it('renders as a standalone image: no inherited colour, script, style or external reference', () => {
    expect(source).not.toMatch(/currentColor|<script\b|<style\b|<foreignObject\b|\bhref\s*=|@import|url\(\s*['"]?https?:/i)
    expect(root.querySelector('parsererror')).toBeNull()
  })
})
