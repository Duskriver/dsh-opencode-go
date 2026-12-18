// Adapted from OpenCode v2.5.1, packages/core/src/image/photon-normalize.ts (MIT).
import { parentPort } from 'node:worker_threads'
import photon from '@silvia-odwyer/photon-node'
import { fits, MAX_BYTES, MAX_EDGE, SMALL_PIXELS, type RequestImage } from './image-policy.ts'

const qualities = [80, 70, 55, 40]

function transparent(pixels: Uint8Array, width: number, height: number): boolean {
  const columns = Math.min(64, width)
  const rows = Math.min(64, height)
  let count = 0
  for (let row = 0; row < rows; row++) {
    const y = Math.floor((row + 0.5) * height / rows)
    for (let column = 0; column < columns; column++) {
      const x = Math.floor((column + 0.5) * width / columns)
      if (pixels[(y * width + x) * 4 + 3] < 250) count++
    }
  }
  return count > rows * columns * 0.05
}

interface WorkerImageInput extends RequestImage {
  forceTranscode?: boolean
  allowPng?: boolean
  allowJpeg?: boolean
}

function normalize(input: WorkerImageInput): RequestImage | undefined {
  const forceTranscode = input.forceTranscode ?? false
  const allowPng = input.allowPng ?? true
  const allowJpeg = input.allowJpeg ?? true
  const decoded = photon.PhotonImage.new_from_byteslice(input.data)
  try {
    const w = decoded.get_width(), h = decoded.get_height()
    const alpha = input.mediaType !== 'image/jpeg' && transparent(decoded.get_raw_pixels(), w, h)
    if (!forceTranscode && fits({ ...input, width: w, height: h })) {
      if (alpha || !allowJpeg) return
      const data = decoded.get_bytes_jpeg(qualities[0])
      if (Math.ceil(data.length / 3) >= Math.ceil(input.data.length / 3)) return
      return { data, mediaType: 'image/jpeg', width: w, height: h }
    }
    if (!allowPng && !allowJpeg) throw new Error('Image format is not supported by this model')
    const scale = Math.min(1, MAX_EDGE / w, MAX_EDGE / h)
    let width = Math.max(1, Math.round(w * scale))
    let height = Math.max(1, Math.round(h * scale))
    for (let step = 0; step < 32; step++) {
      const resized = width === w && height === h ? decoded
        : photon.resize(decoded, width, height, photon.SamplingFilter.Lanczos3)
      try {
        const pngFirst = alpha || width * height <= SMALL_PIXELS
        const rawFormats = pngFirst ? [0, ...qualities] : [...qualities, 0]
        const formats = rawFormats.filter(q => q === 0 ? allowPng : allowJpeg)
        for (const quality of formats) {
          const data = quality ? resized.get_bytes_jpeg(quality) : resized.get_bytes()
          if (data.length <= MAX_BYTES) return { data, mediaType: quality ? 'image/jpeg' : 'image/png', width, height }
        }
      } finally {
        if (resized !== decoded) resized.free()
      }
      if (width === 1 && height === 1) break
      width = Math.max(1, Math.floor(width * 0.75))
      height = Math.max(1, Math.floor(height * 0.75))
    }
    throw new Error('Image exceeds the request limit')
  } finally {
    decoded.free()
  }
}

parentPort!.on('message', (input: WorkerImageInput) => {
  try {
    const image = normalize(input)
    parentPort!.postMessage(image, image ? [image.data.buffer as ArrayBuffer] : [])
  } catch {
    parentPort!.postMessage(null)
  }
})
