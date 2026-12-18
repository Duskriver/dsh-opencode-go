import { Worker } from 'node:worker_threads'
import { createHash } from 'node:crypto'
import { fits, SMALL_PIXELS, type RequestImage } from './image-policy.ts'

// Serialize Photon jobs off the host thread. Cache only transformed bytes and
// passthrough decisions, never paths, attachment permissions or failed decodes.
export class ImageProcessor {
  private worker?: Worker
  private tail: Promise<void> = Promise.resolve()
  private disposed = false
  private cache = new Map<string, RequestImage | undefined>()
  private bytes = 0

  async normalize(
    input: RequestImage,
    signal: AbortSignal,
    allowedMediaTypes?: readonly string[],
  ): Promise<RequestImage | null> {
    signal.throwIfAborted()
    const mediaType = input.mediaType.toLowerCase()
    const supported = !allowedMediaTypes || allowedMediaTypes.includes(mediaType)
    const allowPng = !allowedMediaTypes || allowedMediaTypes.includes('image/png')
    const allowJpeg = !allowedMediaTypes || allowedMediaTypes.includes('image/jpeg')
    if (supported && fits(input) && (mediaType !== 'image/png' || !allowJpeg
      || input.data.byteLength <= 288 * 1024 || input.width * input.height <= SMALL_PIXELS)) return input
    const key = createHash('sha256')
      .update(mediaType)
      .update('\0')
      .update(`${supported ? 1 : 0}${allowPng ? 1 : 0}${allowJpeg ? 1 : 0}`)
      .update('\0')
      .update(input.data)
      .digest('hex')
    const task = this.tail.then(async () => {
      signal.throwIfAborted()
      if (this.disposed) throw new Error('Image processor disposed')
      if (this.cache.has(key)) return this.cache.get(key) ?? input
      const result = await this.encode(input, signal, { forceTranscode: !supported, allowPng, allowJpeg })
      if (result === null) return null
      this.cache.set(key, result)
      this.bytes += result?.data.byteLength ?? 0
      while (this.bytes > 32 * 1024 * 1024 || this.cache.size > 512) {
        const oldest = this.cache.keys().next().value!
        this.bytes -= this.cache.get(oldest)?.data.byteLength ?? 0
        this.cache.delete(oldest)
      }
      return result ?? input
    })
    this.tail = task.then(() => {}, () => {})
    return task
  }

  private async encode(
    input: RequestImage,
    signal: AbortSignal,
    options: { forceTranscode: boolean; allowPng: boolean; allowJpeg: boolean },
  ) {
    const file = import.meta.url.endsWith('.ts') ? './image-worker.ts' : './image-worker.js'
    const worker = this.worker ??= new Worker(new URL(file, import.meta.url), { execArgv: [] })
    worker.ref()
    const job = Promise.withResolvers<RequestImage | null | undefined>()
    const exit = () => job.reject(new Error('Image worker stopped'))
    const cancel = () => job.reject(signal.reason)
    signal.addEventListener('abort', cancel, { once: true })
    worker.once('message', job.resolve).once('error', job.reject).once('exit', exit)
    try {
      worker.postMessage({
        data: input.data,
        mediaType: input.mediaType,
        width: input.width,
        height: input.height,
        forceTranscode: options.forceTranscode,
        allowPng: options.allowPng,
        allowJpeg: options.allowJpeg,
      })
      return await job.promise
    } catch (error) {
      this.worker = undefined
      await worker.terminate()
      throw error
    } finally {
      signal.removeEventListener('abort', cancel)
      worker.off('message', job.resolve).off('error', job.reject).off('exit', exit).unref()
    }
  }

  async dispose() {
    this.disposed = true
    await this.worker?.terminate()
    this.cache.clear()
    this.bytes = 0
  }
}
