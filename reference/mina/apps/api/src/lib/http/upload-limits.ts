import type { MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'

import { HttpError } from './http-error'

export const DEFAULT_MULTIPART_UPLOAD_OVERHEAD_BYTES = 1024 * 1024

export const mediaUploadTooLargeError = (): HttpError =>
  new HttpError(413, 'MEDIA_UPLOAD_TOO_LARGE', {
    fallbackMessage: 'Media upload is too large.',
    messageKey: 'api_error_media_upload_too_large',
  })

const requestContentLength = (value: string | undefined): number | undefined => {
  if (!value?.trim() || !/^\d+$/.test(value.trim())) {
    return undefined
  }
  const length = Number(value)
  return Number.isSafeInteger(length) ? length : undefined
}

export const multipartUploadMaxBodyBytes = (
  maxFileBytes: number,
  overheadBytes = DEFAULT_MULTIPART_UPLOAD_OVERHEAD_BYTES,
): number => maxFileBytes + overheadBytes

export const assertMultipartRequestWithinLimit = (
  contentLengthHeader: string | undefined,
  maxFileBytes: number,
  createError: () => HttpError = mediaUploadTooLargeError,
): void => {
  const contentLength = requestContentLength(contentLengthHeader)
  if (contentLength === undefined) {
    return
  }
  if (contentLength > multipartUploadMaxBodyBytes(maxFileBytes)) {
    throw createError()
  }
}

export const multipartBodyLimit = (
  maxFileBytes: number,
  createError: () => HttpError = mediaUploadTooLargeError,
): MiddlewareHandler =>
  bodyLimit({
    maxSize: multipartUploadMaxBodyBytes(maxFileBytes),
    onError: () => {
      throw createError()
    },
  })
