import {
  LlmError, contentHasImage, offloadedImageText, projectOffloadedImages, requiredImageOffload, IMAGE_OFFLOAD_REQUIRED_CODE,
  type ContentBlock, type RequestMessage as Message, type ImageAttachmentAccess, type ImageAttachmentAccessResolver,
} from '@deepseek-ai/dsh-llm'
import {
  requestImageDimensions, type ImageAttachmentRef, type AttachmentId, type AttachmentStore,
  type ImageRequestTarget, type RequestImageAttachment,
} from '@deepseek-ai/dsh-attachment'
import { DEFAULT_REQUEST_IMAGE_MAX_BYTES, DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET, type OpencodeGoConfig } from '../../shared/contracts.ts'
import type { Model } from '../../shared/sdk-types.ts'
import { waitWithSignal } from '../transport.ts'

export interface OpencodeGoImageAccess {
  resolveAttachments: () => AttachmentStore | undefined
  resolveImageAccess: (attachments: AttachmentStore, ref: ImageAttachmentRef) => ImageAttachmentAccess | undefined
}

export interface ImageRequestContext {
  attachments: AttachmentStore
  resolveImageAccess: ImageAttachmentAccessResolver
  maxImages?: number
  maxRequestImageBytes?: number
  requestImagePolicy?: ImageRequestBudget
}

export interface ImageRequestBudget {
  maxPixels: number
  maxBytes: number
}

export function requestImageTargetFor(
  ref: ImageAttachmentRef,
  budget: ImageRequestBudget,
): ImageRequestTarget {
  return {
    ...requestImageDimensions(ref.width, ref.height, budget.maxPixels),
    maxBytes: budget.maxBytes,
  }
}

export function imageContextForRequest(
  messages: readonly Message[], model: Model, config: OpencodeGoConfig, access?: OpencodeGoImageAccess,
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
    maxImages: config.maxImages ?? undefined,
    maxRequestImageBytes: config.maxRequestImageBytes,
    requestImagePolicy: {
      maxPixels: config.requestImagePixelBudget,
      maxBytes: config.requestImageMaxBytes,
    },
  }
}

interface ImageProjectionPolicy {
  maxImages?: number
  maxBytes?: number
  byteLength: (ref: ImageAttachmentRef) => number
  placeholder: (ref: ImageAttachmentRef) => string
  exact: boolean
}

function projectRequestImages(messages: readonly Message[], policy: ImageProjectionPolicy): readonly Message[] {
  if ((policy.exact && policy.maxBytes !== undefined) || policy.maxImages !== undefined) {
    const offloadImages = requiredImageOffload(messages,
      { representation: 'base64', maxBytes: policy.exact ? policy.maxBytes : undefined, maxImages: policy.maxImages, countQuantum: 1 },
      block => policy.exact ? policy.byteLength(block.attachment) : 0)
    if (offloadImages > 0) throw new LlmError(
      `OpenCode request images exceed the configured image count or base64 payload bound; ${offloadImages} more oldest occurrence(s) must be offloaded.`,
      IMAGE_OFFLOAD_REQUIRED_CODE, { offloadImages })
  }
  return policy.exact ? projectOffloadedImages(messages, policy.placeholder) : messages
}

function collectImageRefs(
  blocks: readonly ContentBlock[],
  refs: Map<AttachmentId, ImageAttachmentRef>,
  occurrences: Map<AttachmentId, number>,
): void {
  for (const block of blocks) {
    if (block.type === 'image') {
      if (block.offloaded !== true) {
        refs.set(block.attachment.attachmentId, block.attachment)
        occurrences.set(block.attachment.attachmentId, (occurrences.get(block.attachment.attachmentId) ?? 0) + 1)
      }
    }
  }
}

async function prepareRequestImages(
  messages: readonly Message[],
  attachments: AttachmentStore,
  budget: ImageRequestBudget,
  signal?: AbortSignal,
  maxEncodedBytes?: number,
  checkBudget?: (versions: ReadonlyMap<AttachmentId, RequestImageAttachment>) => void,
): Promise<Map<AttachmentId, RequestImageAttachment>> {
  const refs = new Map<AttachmentId, ImageAttachmentRef>()
  const occurrences = new Map<AttachmentId, number>()
  for (const message of messages) collectImageRefs(message.content, refs, occurrences)
  const orderedRefs = [...refs.values()]
  const versions = new Map<AttachmentId, RequestImageAttachment>()
  const cancelled = new AbortController()
  const preparationSignal = signal ? AbortSignal.any([signal, cancelled.signal]) : cancelled.signal
  let next = 0
  let failed = false
  let failure: unknown
  let encodedBytes = 0
  const worker = async (): Promise<void> => {
    try {
      while (next < orderedRefs.length) {
        preparationSignal.throwIfAborted()
        const ref = orderedRefs[next++]!
        const image = await waitWithSignal(() => attachments.readImageRequest(ref, requestImageTargetFor(ref, budget), preparationSignal), preparationSignal)
        preparationSignal.throwIfAborted()
        versions.set(ref.attachmentId, image)
        encodedBytes += Math.ceil(image.bytes / 3) * 4 * occurrences.get(ref.attachmentId)!
        if (maxEncodedBytes !== undefined && encodedBytes > maxEncodedBytes) checkBudget?.(versions)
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
  let exactMessages = messages
  let requestImages = new Map<AttachmentId, RequestImageAttachment>()
  const resolveImageAccess = images?.resolveImageAccess ?? (() => undefined)
  if (images) {
    const { attachments, maxImages, maxRequestImageBytes } = images
    const requestImagePolicy = images.requestImagePolicy ?? {
      maxPixels: DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET,
      maxBytes: DEFAULT_REQUEST_IMAGE_MAX_BYTES,
    }
    const projection = {
      maxImages,
      maxBytes: maxRequestImageBytes,
      placeholder: (ref: ImageAttachmentRef) => offloadedImageText(ref, resolveImageAccess(ref)),
    }
    const requestMessages = projectRequestImages(messages, {
      ...projection, exact: false,
      byteLength: ref => Math.min(ref.bytes, requestImagePolicy.maxBytes),
    })
    requestImages = await prepareRequestImages(requestMessages, attachments, requestImagePolicy, signal, maxRequestImageBytes, versions => {
      projectRequestImages(requestMessages, { ...projection, exact: true,
        byteLength: ref => versions.get(ref.attachmentId)?.bytes ?? 0 })
    })
    exactMessages = projectRequestImages(requestMessages, {
      ...projection, exact: true,
      byteLength: ref => (requestImages.get(ref.attachmentId) as RequestImageAttachment).bytes,
    })
  } else if (messages.some(message => contentHasImage(message.content))) {
    throw new LlmError('Image input requires attachment access', 'UNSUPPORTED_CONTENT')
  }
  return { exactMessages, requestImages, resolveImageAccess }
}
