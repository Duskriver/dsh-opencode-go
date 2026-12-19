import {
  LlmError, contentHasImage, offloadedImageText, projectOffloadedImages,
  type RequestMessage as Message, type ImageAttachmentAccess, type ImageAttachmentAccessResolver,
} from '@deepseek-ai/dsh-llm'
import { uniqueRequestImageRefs } from '@deepseek-ai/dsh-llm/message'
import type {
  ImageAttachmentRef, AttachmentId, AttachmentStore,
} from '@deepseek-ai/dsh-attachment'
import { retainedImages, type RequestLimits } from './image-limits.ts'
import type { RequestImage } from './image-policy.ts'
import type { ImageProcessor } from './image-processor.ts'
import type { DirectoryModel } from './directory.ts'
import { waitWithSignal } from '../transport.ts'

export interface OpencodeGoImageAccess {
  resolveAttachments: () => AttachmentStore | undefined
  resolveImageAccess: (attachments: AttachmentStore, ref: ImageAttachmentRef) => ImageAttachmentAccess | undefined
}

export interface ImageRequestContext {
  attachments: AttachmentStore
  processor?: ImageProcessor
  allowedMediaTypes?: readonly string[]
  limits?: RequestLimits
  retryCache?: { versions?: Map<AttachmentId, RequestImage | null> }
  sent?: ReturnType<typeof retainedImages>
  resolveImageAccess: ImageAttachmentAccessResolver
}

export function imageContextForRequest(
  messages: readonly Message[], model: DirectoryModel,
  processor: ImageProcessor, limits: RequestLimits, access?: OpencodeGoImageAccess,
): ImageRequestContext | undefined {
  if (!messages.some(message => contentHasImage(message.content))) return undefined
  if (!model.input.includes('image')) {
    throw new LlmError(`opencode-go model "${model.id}" does not support image input`, 'UNSUPPORTED_CONTENT')
  }
  const store = access?.resolveAttachments()
  if (!access || !store) {
    throw new LlmError('llm-opencode-go image input requires the durable attachment service', 'UNSUPPORTED_CONTENT')
  }
  return {
    attachments: store,
    resolveImageAccess: ref => access.resolveImageAccess(store, ref),
    processor, limits, retryCache: {},
    ...(model.imageMediaTypes === undefined ? {} : { allowedMediaTypes: model.imageMediaTypes }),
  }
}

async function prepareRequestImages(
  messages: readonly Message[],
  images: ImageRequestContext,
  signal?: AbortSignal,
): Promise<Map<AttachmentId, RequestImage | null>> {
  const orderedRefs = uniqueRequestImageRefs(messages)
  const versions = new Map<AttachmentId, RequestImage | null>()
  const cancelled = new AbortController()
  const preparationSignal = signal ? AbortSignal.any([signal, cancelled.signal]) : cancelled.signal
  let next = 0
  let failed = false
  let failure: unknown
  const worker = async (): Promise<void> => {
    try {
      while (next < orderedRefs.length) {
        preparationSignal.throwIfAborted()
        const ref = orderedRefs[next++]!
        // Read verified normalized bytes. Asking DSH for a request variant would
        // allow a second encoder to alter the image before Photon sees it.
        const { data } = await waitWithSignal(() => images.attachments.readImage(ref, preparationSignal), preparationSignal)
        const image = { data, mediaType: ref.mediaType, width: ref.width, height: ref.height }
        preparationSignal.throwIfAborted()
        versions.set(ref.attachmentId, images.processor
          ? await images.processor.normalize(image, preparationSignal, images.allowedMediaTypes)
          : image)
      }
    } catch (error) {
      if (!failed) { failed = true; failure = error; cancelled.abort(error) }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, orderedRefs.length) }, worker))
  if (failed) throw failure
  return versions
}

export async function prepareMessageImages(
  messages: readonly Message[], images?: ImageRequestContext, signal?: AbortSignal,
) {
  const resolveImageAccess = images?.resolveImageAccess ?? (() => undefined)
  if (!images) {
    if (messages.some(message => contentHasImage(message.content))) {
      throw new LlmError('Image input requires attachment access', 'UNSUPPORTED_CONTENT')
    }
    return { exactMessages: messages, requestImages: new Map<AttachmentId, RequestImage | null>(), resolveImageAccess }
  }

  // One verified read per attachment per logical request. Charge every occurrence
  // on the wire, including repeats and the data URL header in tool results.
  const requestImages = images.retryCache?.versions ?? await prepareRequestImages(messages, images, signal)
  if (images.retryCache) images.retryCache.versions = requestImages
  const sizes: number[] = []
  for (const message of messages) {
    for (const block of message.content) {
      if (block.type !== 'image' || block.offloaded) continue
      const image = requestImages.get(block.attachment.attachmentId)
      if (!image) {
        if (message.role === 'tool') continue
        throw new LlmError('Image could not be decoded or resized to fit the request.', 'UNSUPPORTED_CONTENT')
      }
      const header = message.role === 'tool' ? `data:${image.mediaType};base64,`.length : 0
      sizes.push(4 * Math.ceil(image.data.byteLength / 3) + header)
    }
  }
  const sent = images.sent = retainedImages(sizes, images.limits?.transport ?? 'http', images.limits?.bounds())
  let position = 0
  const projected = messages.map(message => {
    if (!contentHasImage(message.content)) return message
    const content = message.content.map(block => {
      if (block.type !== 'image' || block.offloaded) return block
      if (!requestImages.get(block.attachment.attachmentId)) {
        return { type: 'text' as const, text: '[Image omitted: could not decode or resize tool output.]' }
      }
      if (position++ >= sent.cut) return block
      return { type: 'text' as const, text: offloadedImageText(block.attachment, resolveImageAccess(block.attachment))
        + ' This image is no longer visible. Retrieve it again if needed. Do not infer its contents from memory.' }
    })
    return { ...message, content }
  })
  const exactMessages = projectOffloadedImages(projected, ref => offloadedImageText(ref, resolveImageAccess(ref)))
  return { exactMessages, requestImages, resolveImageAccess }
}
