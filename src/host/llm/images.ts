import {
  LlmError, contentHasImage, offloadedImageText, projectOffloadedImages,
  type RequestMessage as Message, type ImageAttachmentAccess, type ImageAttachmentAccessResolver,
} from '@deepseek-ai/dsh-llm'
import { uniqueRequestImageRefs } from '@deepseek-ai/dsh-llm/message'
import type {
  ImageAttachmentRef, AttachmentId, AttachmentStore, ImageRequestTarget, RequestImageAttachment,
} from '@deepseek-ai/dsh-attachment'
import type { DirectoryModel } from './directory.ts'
import { waitWithSignal } from '../transport.ts'

export interface OpencodeGoImageAccess {
  resolveAttachments: () => AttachmentStore | undefined
  resolveImageAccess: (attachments: AttachmentStore, ref: ImageAttachmentRef) => ImageAttachmentAccess | undefined
}

export interface ImageRequestContext {
  attachments: AttachmentStore
  resolveImageAccess: ImageAttachmentAccessResolver
  resolveImageTarget: (ref: ImageAttachmentRef) => ImageRequestTarget
}

export function imageContextForRequest(
  messages: readonly Message[], model: DirectoryModel,
  resolveImageTarget: ImageRequestContext['resolveImageTarget'], access?: OpencodeGoImageAccess,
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
    resolveImageTarget,
  }
}

async function prepareRequestImages(
  messages: readonly Message[],
  images: ImageRequestContext,
  signal?: AbortSignal,
): Promise<Map<AttachmentId, RequestImageAttachment>> {
  const orderedRefs = uniqueRequestImageRefs(messages)
  const versions = new Map<AttachmentId, RequestImageAttachment>()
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
        const image = await waitWithSignal(
          () => images.attachments.readImageRequest(ref, images.resolveImageTarget(ref), preparationSignal), preparationSignal,
        )
        preparationSignal.throwIfAborted()
        versions.set(ref.attachmentId, image)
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
    return { exactMessages: messages, requestImages: new Map<AttachmentId, RequestImageAttachment>(), resolveImageAccess }
  }

  const requestImages = await prepareRequestImages(messages, images, signal)
  const exactMessages = projectOffloadedImages(messages, ref => offloadedImageText(ref, resolveImageAccess(ref)))
  return { exactMessages, requestImages, resolveImageAccess }
}
