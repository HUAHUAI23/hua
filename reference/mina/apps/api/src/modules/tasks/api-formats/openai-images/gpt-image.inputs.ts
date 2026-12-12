/**
 * Turns task image inputs into the files `/images/edits` uploads. Unlike providers that fetch a URL
 * themselves, OpenAI takes the bytes, so this server does the reading — and decides which addresses
 * it is willing to read.
 */
import type { MediaInput } from '@mina/contracts/modules/tasks'

import { readResponseBytes, requestDeadline } from '../../../../lib/http/abortable-response'
import type { CredentialHttpTransport } from '../../../ai-credentials/credential-http-transport'
import type { OpenAiImageFile } from './client'

/** OpenAI's own per-file ceiling for edit inputs. */
const MAX_INPUT_IMAGE_BYTES = 50 * 1024 * 1024
const READ_TIMEOUT_MS = 60_000
const DATA_URL = /^data:([^;,]+)?(?:;[^,]*)?;base64,(.*)$/s

export class OpenAiInputImageError extends Error {
  constructor(
    readonly code: 'PROVIDER_INPUT_IMAGE_UNSUPPORTED' | 'PROVIDER_INPUT_IMAGE_UNAVAILABLE',
    message: string,
  ) {
    super(message)
    this.name = 'OpenAiInputImageError'
  }
}

/** Edits accept PNG, JPEG and WebP; the bytes decide, since a file name or header can lie. */
const sniffImageType = (bytes: Uint8Array): { extension: string; mimeType: string } | undefined => {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return { extension: 'png', mimeType: 'image/png' }
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { extension: 'jpg', mimeType: 'image/jpeg' }
  }
  if (bytes.length >= 12
    && String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF'
    && String.fromCharCode(...bytes.subarray(8, 12)) === 'WEBP') {
    return { extension: 'webp', mimeType: 'image/webp' }
  }
  return undefined
}

/** A platform media object was signed by this server a moment ago, so its URL is trusted as-is. */
const isPlatformMedia = (input: MediaInput): boolean =>
  Boolean(input.mediaObjectId) || input.source?.type === 'media_object'

export interface OpenAiInputImageReader {
  /** For URLs this server did not sign: DNS-pinned HTTPS that refuses private addresses. */
  externalTransport: CredentialHttpTransport
  fetch?: typeof fetch
}

const readPlatformUrl = async (url: string, signal: AbortSignal | undefined, fetchImpl: typeof fetch): Promise<Uint8Array> => {
  const deadline = requestDeadline(READ_TIMEOUT_MS, signal)
  try {
    const response = await fetchImpl(url, { signal: deadline.signal })
    if (!response.ok) throw new Error(`Input image read failed with HTTP ${response.status}.`)
    return await readResponseBytes(response, MAX_INPUT_IMAGE_BYTES, deadline.signal)
  } finally { deadline.dispose() }
}

const readBytes = async (input: MediaInput, reader: OpenAiInputImageReader, signal?: AbortSignal): Promise<Uint8Array> => {
  const dataUrl = DATA_URL.exec(input.url)
  if (dataUrl) return new Uint8Array(Buffer.from(dataUrl[2] ?? '', 'base64'))
  if (isPlatformMedia(input)) return readPlatformUrl(input.url, signal, reader.fetch ?? fetch)
  if (input.url.startsWith('https://')) {
    const response = await reader.externalTransport.request({
      url: input.url,
      method: 'GET',
      timeoutMs: READ_TIMEOUT_MS,
      maxResponseBytes: MAX_INPUT_IMAGE_BYTES,
      ...(signal ? { signal } : {}),
    })
    if (response.status < 200 || response.status >= 300) throw new Error(`Input image read failed with HTTP ${response.status}.`)
    return response.body
  }
  throw new OpenAiInputImageError('PROVIDER_INPUT_IMAGE_UNSUPPORTED', 'OpenAI image inputs must be uploaded media, data URLs or public HTTPS URLs.')
}

export const loadOpenAiInputImages = async (
  inputs: readonly MediaInput[],
  reader: OpenAiInputImageReader,
  signal?: AbortSignal,
): Promise<OpenAiImageFile[]> => Promise.all(inputs.map(async (input, index) => {
  let bytes: Uint8Array
  try {
    bytes = await readBytes(input, reader, signal)
  } catch (error) {
    signal?.throwIfAborted()
    if (error instanceof OpenAiInputImageError) throw error
    throw new OpenAiInputImageError('PROVIDER_INPUT_IMAGE_UNAVAILABLE', `Input image ${index + 1} could not be read.`)
  }
  if (bytes.byteLength > MAX_INPUT_IMAGE_BYTES) {
    throw new OpenAiInputImageError('PROVIDER_INPUT_IMAGE_UNSUPPORTED', `Input image ${index + 1} exceeds 50 MB.`)
  }
  const type = sniffImageType(bytes)
  if (!type) {
    throw new OpenAiInputImageError('PROVIDER_INPUT_IMAGE_UNSUPPORTED', `Input image ${index + 1} must be PNG, JPEG or WebP.`)
  }
  return { bytes, filename: `image-${index + 1}.${type.extension}`, mimeType: type.mimeType }
}))
