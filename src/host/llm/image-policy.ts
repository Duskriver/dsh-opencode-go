import type { ImageAttachmentRef, ImageRequestTarget, RequestImageAttachment } from '@deepseek-ai/dsh-attachment'

export type RequestImage = Pick<RequestImageAttachment, 'data' | 'mediaType' | 'width' | 'height'>
export const MAX_EDGE = 2000
// Five MiB of Base64, including padding.
export const MAX_BYTES = 5 * 1024 * 1024 / 4 * 3
export const SMALL_PIXELS = 256 * 256

export function fits(image: RequestImage): boolean {
  return image.width <= MAX_EDGE && image.height <= MAX_EDGE && image.data.byteLength <= MAX_BYTES
}

export function imageTarget({ width, height, bytes }: ImageAttachmentRef): ImageRequestTarget {
  const scale = Math.min(1, MAX_EDGE / width, MAX_EDGE / height)
  const limit = scale < 1 ? MAX_BYTES : Math.min(bytes, MAX_BYTES)
  return {
    width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)),
    maxImageBytes: limit, imageTargetBytes: limit,
  }
}
