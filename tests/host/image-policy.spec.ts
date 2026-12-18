import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AttachmentId, type ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import photon from '@silvia-odwyer/photon-node'
import { OpencodeGoAdapter } from '../../src/host/llm/adapter.ts'
import { ImageProcessor } from '../../src/host/llm/image-processor.ts'
import { imageTarget, MAX_BYTES } from '../../src/host/llm/image-policy.ts'
import { ImageLimits, retainedImages } from '../../src/host/llm/image-limits.ts'
import { configOf, drain, requestOf } from '../support/host.ts'
import { listingBody, mockGateway, textEvents } from '../support/gateway.ts'
import { modelEntry, modelsDocument } from '../support/data.ts'

function make16x16Gif(): Uint8Array {
  const bits: number[] = []
  const push3 = (v: number) => { bits.push(v & 1, (v >> 1) & 1, (v >> 2) & 1) }
  push3(4)
  for (let i = 0; i < 256; i++) {
    push3(0)
    if (i % 2 === 1 && i < 255) push3(4)
  }
  push3(5)
  const lzw: number[] = []
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0
    for (let j = 0; j < 8 && i + j < bits.length; j++) byte |= bits[i + j]! << j
    lzw.push(byte)
  }
  const subblocks: number[] = []
  for (let i = 0; i < lzw.length; i += 255) {
    const chunk = lzw.slice(i, i + 255)
    subblocks.push(chunk.length, ...chunk)
  }
  return Uint8Array.from([
    0x47, 0x49, 0x46, 0x38, 0x39, 0x61,
    16, 0, 16, 0,
    0x80, 0, 0,
    0xff, 0xff, 0xff, 0x00, 0x00, 0x00,
    0x2c, 0, 0, 0, 0, 16, 0, 16, 0, 0,
    2,
    ...subblocks,
    0,
    0x3b,
  ])
}

function make16x16Webp(): Uint8Array {
  const source = new photon.PhotonImage(new Uint8Array(16 * 16 * 4).fill(255), 16, 16)
  try { return source.get_bytes_webp() }
  finally { source.free() }
}

const MiB = 1024 * 1024
const ref: ImageAttachmentRef = {
  attachmentId: AttachmentId('sha256:' + '1'.repeat(64)), width: 10, height: 10, bytes: 3, mediaType: 'image/png',
}

describe('OpenCode image projection', () => {
  let processor: ImageProcessor
  const signal = new AbortController().signal
  beforeEach(() => { processor = new ImageProcessor() })
  afterEach(async () => { await processor.dispose() })

  it('keeps small images, optimizes opaque PNGs and retains alpha for transparent PNGs', async () => {
    const small = { ...ref, data: Uint8Array.of(1, 2, 3) }
    expect(await processor.normalize(small, signal)).toBe(small)
    const pixels = new Uint8Array(512 * 512 * 4)
    let state = 12345
    for (let i = 0; i < pixels.length; i++) {
      state = (Math.imul(1664525, state) + 1013904223) >>> 0
      pixels[i] = i % 4 === 3 ? 255 : state >>> 24
    }
    const png = () => {
      const source = new photon.PhotonImage(pixels, 512, 512)
      try { return { ...ref, data: source.get_bytes(), width: 512, height: 512 } }
      finally { source.free() }
    }
    const original = png()
    expect(original.data.length).toBeGreaterThan(288 * 1024)
    const jpeg = await processor.normalize(original, signal)
    expect(jpeg).toMatchObject({ mediaType: 'image/jpeg', width: 512, height: 512 })
    expect(jpeg!.data.length).toBeLessThan(original.data.length)
    expect(await processor.normalize(original, signal)).toBe(jpeg)
    for (let i = 3; i < pixels.length; i += 4) pixels[i] = 128
    const transparent = png()
    expect(await processor.normalize(transparent, signal)).toBe(transparent)
  })

  it('re-encodes a real PNG exceeding 5 MiB base64 even when its dimensions already fit', async () => {
    const { randomFillSync } = await import('node:crypto')
    const pixels = randomFillSync(new Uint8Array(1280 * 1280 * 4))
    for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255
    const source = new photon.PhotonImage(pixels, 1280, 1280)
    const data = source.get_bytes()
    source.free()
    expect(data.length).toBeGreaterThan(MAX_BYTES)
    const image = await processor.normalize({ data, width: 1280, height: 1280, mediaType: 'image/png' }, signal)
    expect(image).toMatchObject({ width: 1280, height: 1280, mediaType: 'image/jpeg' })
    expect(4 * Math.ceil(image!.data.length / 3)).toBeLessThanOrEqual(5 * MiB)
  })

  it('transcodes unsupported image/gif to image/png while keeping supported image/webp untouched', async () => {
    const gif = { data: make16x16Gif(), width: 16, height: 16, mediaType: 'image/gif' as const }
    const webp = { data: make16x16Webp(), width: 16, height: 16, mediaType: 'image/webp' as const }
    const grokAllowed = ['image/jpeg', 'image/png', 'image/webp']

    const normalizedGif = await processor.normalize(gif, signal, grokAllowed)
    expect(normalizedGif).toMatchObject({ mediaType: 'image/png', width: 16, height: 16 })
    const decoded = photon.PhotonImage.new_from_byteslice(normalizedGif!.data)
    try {
      expect(decoded.get_width()).toBe(16)
      expect(decoded.get_height()).toBe(16)
    } finally { decoded.free() }

    expect(await processor.normalize(webp, signal, grokAllowed)).toBe(webp)
  })

  it('does not collide in ImageProcessor cache across models with different allowed image MIME types', async () => {
    const gif = { data: make16x16Gif(), width: 16, height: 16, mediaType: 'image/gif' as const }
    const withGif = ['image/jpeg', 'image/png', 'image/gif', 'image/webp']
    const withoutGif = ['image/jpeg', 'image/png', 'image/webp']

    expect(await processor.normalize(gif, signal, withGif)).toBe(gif)
    const transcodedFirst = await processor.normalize(gif, signal, withoutGif)
    expect(transcodedFirst).toMatchObject({ mediaType: 'image/png', width: 16, height: 16 })
    expect(await processor.normalize(gif, signal, withGif)).toBe(gif)

    const reverse = new ImageProcessor()
    try {
      const transcodedSecond = await reverse.normalize(gif, signal, withoutGif)
      expect(transcodedSecond).toMatchObject({ mediaType: 'image/png', width: 16, height: 16 })
      expect(await reverse.normalize(gif, signal, withGif)).toBe(gif)
    } finally { await reverse.dispose() }

    const source = new photon.PhotonImage(new Uint8Array(2048 * 16 * 4).fill(255), 2048, 16)
    const oversizedPng = { data: source.get_bytes(), width: 2048, height: 16, mediaType: 'image/png' as const }
    source.free()
    const pngResized = await processor.normalize(oversizedPng, signal, ['image/png'])
    expect(pngResized).toMatchObject({ mediaType: 'image/png', width: 2000, height: 16 })
    const jpegResized = await processor.normalize(oversizedPng, signal, ['image/jpeg'])
    expect(jpegResized).toMatchObject({ mediaType: 'image/jpeg', width: 2000, height: 16 })
    expect(await processor.normalize(oversizedPng, signal, ['image/png'])).toBe(pngResized)
  })

  it('respects JPEG-only and PNG-only model image policies', async () => {
    const gif = { data: make16x16Gif(), width: 16, height: 16, mediaType: 'image/gif' as const }
    const smallSource = new photon.PhotonImage(new Uint8Array(16 * 16 * 4).fill(255), 16, 16)
    const smallPng = { data: smallSource.get_bytes(), width: 16, height: 16, mediaType: 'image/png' as const }
    smallSource.free()

    expect(await processor.normalize(gif, signal, ['image/jpeg'])).toMatchObject({ mediaType: 'image/jpeg', width: 16, height: 16 })
    expect(await processor.normalize(smallPng, signal, ['image/jpeg'])).toMatchObject({ mediaType: 'image/jpeg', width: 16, height: 16 })

    const pixels = new Uint8Array(512 * 512 * 4)
    let state = 67890
    for (let i = 0; i < pixels.length; i++) {
      state = (Math.imul(1664525, state) + 1013904223) >>> 0
      pixels[i] = i % 4 === 3 ? 255 : state >>> 24
    }
    const largeSource = new photon.PhotonImage(pixels, 512, 512)
    const largePng = { data: largeSource.get_bytes(), width: 512, height: 512, mediaType: 'image/png' as const }
    largeSource.free()
    expect(largePng.data.length).toBeGreaterThan(288 * 1024)
    expect(await processor.normalize(largePng, signal, ['image/png'])).toBe(largePng)
    expect(await processor.normalize(gif, signal, ['image/webp'])).toBeNull()
  })
})

it('transcodes unsupported GIF while keeping WebP end-to-end for models declaring explicit image modalities', async () => {
  const gifBytes = make16x16Gif()
  const webpBytes = make16x16Webp()
  const gifRef: ImageAttachmentRef = {
    attachmentId: AttachmentId('sha256:' + '2'.repeat(64)), width: 16, height: 16, bytes: gifBytes.length, mediaType: 'image/gif',
  }
  const webpRef: ImageAttachmentRef = {
    attachmentId: AttachmentId('sha256:' + '3'.repeat(64)), width: 16, height: 16, bytes: webpBytes.length, mediaType: 'image/webp',
  }
  const gateway = await mockGateway({
    status: 200,
    body: modelsDocument({
      'grok-4.7': modelEntry({ modalities: { input: ['text', 'image/jpeg', 'image/png', 'image/webp'], output: ['text'] } }),
    }),
  })
  const adapter = new OpencodeGoAdapter({
    config: () => configOf(gateway.url, { transport: 'http' }),
    resolveApiKey: async () => 'test-key',
    imageAccess: {
      resolveImageAccess: () => undefined,
      resolveAttachments: () => ({
        readImage: vi.fn(async (target: ImageAttachmentRef) => ({
          ref: target,
          data: target.attachmentId === gifRef.attachmentId ? gifBytes : webpBytes,
        })),
      }) as never,
    },
  })
  try {
    gateway.pushCompletions({ events: textEvents })
    const chunks = await drain(adapter.stream(requestOf({
      model: 'grok-4.7',
      messages: [createUserMessage({
        source: { kind: 'plugin', plugin: 'test' },
        content: [{ type: 'image', attachment: gifRef }, { type: 'image', attachment: webpRef }],
      })],
    })))
    expect(chunks.at(-1)).toMatchObject({ reason: { kind: 'stop' } })
    const payload = JSON.stringify(gateway.bodies[0])
    expect(payload).not.toContain('data:image/gif;')
    expect(payload).toContain('data:image/png;base64,')
    expect(payload).toContain(`data:image/webp;base64,${Buffer.from(webpBytes).toString('base64')}`)
  } finally { await adapter.dispose() }
})

it('limits both dimensions and counts base64 padding against the 5 MiB cap', () => {
  expect(imageTarget({ ...ref, width: 2500, height: 5000, bytes: 6 * MiB })).toEqual({
    width: 1000, height: 2000, maxImageBytes: MAX_BYTES, imageTargetBytes: MAX_BYTES,
  })
  expect(4 * Math.ceil(MAX_BYTES / 3)).toBe(5 * MiB)
  expect(retainedImages(Array(5).fill(5 * MiB), 'websocket').cut).toBe(0)
  expect(retainedImages([...Array(5).fill(5 * MiB), 4], 'websocket').cut).toBe(3)
  expect(retainedImages(Array(10).fill(5 * MiB), 'http')).toEqual({ count: 10, cut: 0, bytes: 50 * MiB })
  expect(retainedImages(Array(11).fill(5 * MiB), 'http')).toEqual({ count: 6, cut: 5, bytes: 30 * MiB })
  expect([9, 10, 11, 12, 13].map(n => retainedImages(Array(n).fill(3 * MiB), 'websocket').cut)).toEqual([4, 4, 4, 4, 8])
})

it('never restores an omitted image when count and byte budgets cross at different times', () => {
  const project = (n: number) => retainedImages(Array(n).fill(MiB), 'websocket', { count: 6 })
  expect(project(25)).toEqual({ cut: 21, count: 4, bytes: 4 * MiB })
  expect(project(26)).toEqual({ cut: 21, count: 5, bytes: 5 * MiB })

  const sizes: number[] = []
  const limits = { count: 6, bytes: { trigger: 11 * MiB, target: 5 * MiB } }
  let cut = 0
  for (let i = 0; i < 100; i++) {
    sizes.push((i % 4 + 1) * MiB)
    const next = retainedImages(sizes, 'websocket', limits)
    expect(next.cut).toBeGreaterThanOrEqual(cut)
    expect(next.count).toBeLessThanOrEqual(limits.count)
    expect(next.bytes).toBeLessThanOrEqual(limits.bytes.trigger)
    expect(next.bytes).toBe(sizes.slice(next.cut).reduce((sum, bytes) => sum + bytes, 0))
    cut = next.cut
  }
})

it('shares explicit per-route counts, isolates inferred limits, and clears session limits after compaction', () => {
  const limits = new ImageLimits()
  const model = { id: 'model', baseURL: 'https://gateway.invalid/', api: 'responses' } as const
  const http = limits.forRequest('a', model, 'http')
  const first = limits.forRequest('a', model, 'websocket')
  const second = limits.forRequest('b', model, 'websocket')
  const sent = retainedImages(Array(8).fill(3), 'websocket')
  first.recover({ kind: 'count', detail: 'at most 6 images' }, sent)
  expect(second.bounds().count).toBe(6)
  expect(limits.forRequest('a', { ...model, id: 'other' }, 'websocket').bounds().count).toBeUndefined()
  first.recover({ kind: 'count', detail: 'too many images, limit of 2 per turn' }, retainedImages([1, 2, 3], 'websocket'))
  first.recover({ kind: 'bytes' }, sent)
  expect(first.bounds()).toEqual({ count: 2, bytes: { trigger: 23, target: 11 } })
  expect(second.bounds()).toEqual({ count: 6, bytes: undefined })
  expect(http.bounds()).toEqual({ count: undefined, bytes: undefined })
  http.recover({ kind: 'bytes' }, retainedImages([9, 9], 'http'))
  expect(http.bounds().bytes).toEqual({ trigger: 17, target: 8 })
  expect(first.bounds().bytes).toEqual({ trigger: 23, target: 11 })
  expect(limits.forRequest('a', model, 'http').bounds().bytes).toBeUndefined()
  first.commit()
  http.commit()
  expect(limits.forRequest('a', model, 'http').bounds().bytes).toEqual({ trigger: 17, target: 8 })
  expect(first.bounds().count).toBe(6)
  limits.clearSession('a')
  expect(http.bounds().bytes).toBeUndefined()
  expect(first.bounds()).toEqual(second.bounds())
})

it('merges concurrent recoveries without reviving a limit after compaction', () => {
  const limits = new ImageLimits()
  const request = () => limits.forRequest('a', { id: 'model', baseURL: 'https://gateway.invalid/', api: 'responses' }, 'http')
  const older = request(), newer = request(), stale = request()
  older.recover({ kind: 'bytes' }, retainedImages([10, 10, 10], 'http'))
  older.recover({ kind: 'count', detail: 'Too many images' }, retainedImages([2, 2, 2, 2], 'http'))
  newer.recover({ kind: 'bytes' }, retainedImages([5, 5, 5], 'http'))
  stale.recover({ kind: 'bytes' }, retainedImages([3, 3, 3], 'http'))
  expect(request().bounds()).toEqual({ count: undefined, bytes: undefined })
  newer.commit()
  older.commit()
  expect(request().bounds()).toEqual({ count: 2, bytes: { trigger: 14, target: 7 } })
  limits.clearSession('a')
  stale.commit()
  expect(request().bounds()).toEqual({ count: undefined, bytes: undefined })
})

async function harness() {
  const gateway = await mockGateway({ status: 200, body: listingBody(['deepseek-v4.1-flash']) })
  const read = vi.fn(async () => ({ ref, data: Uint8Array.of(1, 2, 3) }))
  const adapter = new OpencodeGoAdapter({
    config: () => configOf(gateway.url, { transport: 'http' }), resolveApiKey: async () => 'test-key',
    imageAccess: { resolveImageAccess: () => undefined, resolveAttachments: () => ({ readImage: read }) as never },
  })
  const run = (n: number, id = 'a') => drain(adapter.stream(requestOf({
    sessionId: id as never,
    messages: [createUserMessage({ source: { kind: 'plugin', plugin: 'test' },
      content: Array.from({ length: n }, () => ({ type: 'image' as const, attachment: ref })) })],
  })))
  const counts = () => gateway.bodies.map(body => JSON.stringify(body).split('data:image/png;').length - 1)
  return { gateway, run, counts, read, adapter }
}

it('shrinks rejected HTTP requests once per occurrence and reuses the session cap without repeated IO', async () => {
  const { gateway, run, counts, read, adapter } = await harness()
  try {
    gateway.pushCompletions({ status: 413, body: '{"error":{"message":"Request body too large"}}' })
    for (let i = 0; i < 4; i++) gateway.pushCompletions({ events: textEvents })
    expect((await run(4)).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
    expect(read).toHaveBeenCalledTimes(1)
    await run(4)
    await run(4, 'b')
    adapter.clearImageLimits('a')
    await run(4)
    expect(counts()).toEqual([4, 1, 1, 4, 4])
  } finally { await adapter.dispose() }
})

it.each([200, 413])('discards the byte guess after a text-only retry with HTTP %i', async status => {
  const { gateway, run, counts, adapter } = await harness()
  try {
    const reject = { status: 413, body: 'Request body too large' }
    gateway.pushCompletions(reject)
    gateway.pushCompletions(status === 200 ? { events: textEvents } : reject)
    gateway.pushCompletions({ events: textEvents })
    expect((await run(1)).at(-1)).toMatchObject({ reason: { kind: status === 200 ? 'stop' : 'error' } })
    expect((await run(1)).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
    expect(counts()).toEqual([1, 0, 1])
  } finally { await adapter.dispose() }
})

it('preserves a previously successful byte cap when a tighter retry fails', async () => {
  const { gateway, run, counts, adapter } = await harness()
  try {
    const reject = { status: 413, body: 'Request body too large' }
    gateway.pushCompletions(reject)
    gateway.pushCompletions({ events: textEvents })
    gateway.pushCompletions(reject)
    gateway.pushCompletions({ status: 500, body: 'server error' })
    gateway.pushCompletions({ events: textEvents })
    await run(8)
    await run(8)
    await run(8)
    expect(counts()).toEqual([8, 3, 3, 2, 3])
  } finally { await adapter.dispose() }
})

it.each([
  ['Too many images. Max 1 MB per image, at most 3 images.', 2, 3, 3],
  ['Too many images. Max 1 MB per image.', 2, 1, 5],
  ['At most 1 new image', 1, 5, 5],
  ['A maximum of 1 image per user message', 1, 5, 5],
  ['At most 1 image per user', 1, 5, 5],
  ['Too many images, limit of 1 per turn', 1, 5, 5],
  ['Maximum number of images is 2', 2, 1, 1],
] as const)('scopes image counts from "%s" to the correct requests', async (message, retry, same, other) => {
  const { gateway, run, counts, adapter } = await harness()
  try {
    gateway.pushCompletions({ status: 400, body: JSON.stringify({ error: { code: 'too_many_images', message } }) })
    for (let i = 0; i < 3; i++) gateway.pushCompletions({ events: textEvents })
    await run(4)
    await run(5)
    await run(5, 'b')
    expect(counts()).toEqual([4, retry, same, other])
  } finally { await adapter.dispose() }
})

it.each([
  { error: { code: 'too_many_pdfs', message: 'limit of 2' } },
  { error: { code: 'too_many_videos', message: 'limit of 2' } },
  { error: { code: 'too_many_audios', message: 'limit of 2' } },
  { code: 'invalid_request', error: { code: 'too_many_pdfs', message: 'limit of 2' } },
])('does not shrink images for %j', async body => {
  const { gateway, run, counts, adapter } = await harness()
  try {
    gateway.pushCompletions({ status: 400, body: JSON.stringify(body) })
    gateway.pushCompletions({ events: textEvents })
    expect((await run(4)).at(-1)).toMatchObject({ reason: { kind: 'error' } })
    await run(4, 'b')
    expect(counts()).toEqual([4, 4])
  } finally { await adapter.dispose() }
})

it('stops after four smaller attempts on repeated image count rejections', async () => {
  const { gateway, run, counts, adapter } = await harness()
  try {
    for (let i = 0; i < 5; i++) gateway.pushCompletions({ status: 400, body: '{"error":{"code":"too_many_images","message":"Too many images"}}' })
    expect((await run(64)).at(-1)).toMatchObject({ reason: { kind: 'error' } })
    expect(counts()).toHaveLength(5)
    expect(counts()).toEqual([...new Set(counts())].sort((a, b) => b - a))
    gateway.pushCompletions({ events: textEvents })
    await run(64)
    expect(counts().at(-1)).toBe(64)
  } finally { await adapter.dispose() }
})

it.each([
  { usageMetadata: { totalTokenCount: 1 } },
  { response: { error: { usage: { total_tokens: 0, output_tokens_details: { reasoning_tokens: '2' } } } } },
  { choices: [{ delta: { content: 'partial' } }] },
  { choices: [{ message: { tool_calls: [{ id: 'call_1' }] } }] },
  { candidates: [{ content: { parts: [{ text: 'partial' }] } }] },
  { message: { role: 'assistant', content: [{ type: 'tool_use', name: 'probe' }] } },
  { interaction: { steps: [{ type: 'model_output', content: [{ text: 'partial' }] }] } },
])('blocks HTTP replay when the rejection also reports execution %j', async evidence => {
  const { gateway, run, counts, adapter } = await harness()
  try {
    gateway.pushCompletions({ status: 400, body: JSON.stringify({ error: { code: 'too_many_images' }, ...evidence }) })
    gateway.pushCompletions({ events: textEvents })
    expect((await run(4)).at(-1)).toMatchObject({ reason: { failure: { code: 'AMBIGUOUS_DELIVERY' } } })
    await run(4)
    expect(counts()).toEqual([4, 4])
  } finally { await adapter.dispose() }
})

it('checks array-wrapped errors and still permits recovery for empty output and zero usage', async () => {
  const { gateway, run, counts, adapter } = await harness()
  try {
    const error = { message: 'Request body too large' }
    gateway.pushCompletions({ status: 413, body: JSON.stringify([{ error, usage: { total_tokens: 1 } }]) })
    gateway.pushCompletions({ status: 413, body: JSON.stringify([{ error, output: [], choices: [],
      usageMetadata: { totalTokenCount: 0 }, request: { messages: [{ content: 'input' }] } }]) })
    gateway.pushCompletions({ events: textEvents })
    expect((await run(4)).at(-1)).toMatchObject({ reason: { failure: { code: 'AMBIGUOUS_DELIVERY' } } })
    expect((await run(4)).at(-1)).toMatchObject({ reason: { kind: 'stop' } })
    expect(counts()).toEqual([4, 4, 1])
  } finally { await adapter.dispose() }
})

it.each([
  [413, { error: { message: 'Request body too large' }, usage: { input_tokens: 1 } }],
  [400, { error: { message: 'Too many images', output: ['partial'] } }],
  [500, { error: { message: 'Request body too large' } }],
  [400, { error: { message: 'Invalid request' } }],
])('does not retry unrelated or possibly accepted rejections %i %j', async (status, body) => {
  const { gateway, run, counts, adapter } = await harness()
  try {
    gateway.pushCompletions({ status, body: JSON.stringify(body) })
    expect((await run(4)).at(-1)).toMatchObject({ reason: { kind: 'error' } })
    expect(counts()).toEqual([4])
  } finally { await adapter.dispose() }
})
