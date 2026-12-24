import { z } from 'zod'
import { GatewayHttpError } from '../admission/errors.ts'
import { matchesMime } from '../media/content-type.ts'

/** Operator settings for the images one logical LLM accepts. */
export type ImageLimits = {
  /** Most input tokens the provider bills for one image within the other limits, at any detail level. */
  readonly tokensPerImage: number
  /** Images in one request, counting repeated ones. */
  readonly maxImages: number
  /** Longest side in pixels. */
  readonly maxEdge: number
  /** Size of one decoded file. */
  readonly maxBytes: number
}

type Size = { readonly width: number; readonly height: number }

/** Extra fields are refused because they could change what the provider bills. */
const imagePart = z.strictObject({
  type: z.literal('image_url'),
  image_url: z.strictObject({ url: z.string() }),
})
const DATA_URL = /^data:(image\/(?:png|jpeg|webp|gif));base64,/

/** Start-of-frame markers carry the size. C4, C8 and CC share the range but hold other tables. */
function isFrame(marker: number) {
  return marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
}

function jpegSize(file: Buffer): Size | undefined {
  for (let at = 2; at + 9 <= file.length;) {
    if (file[at] !== 0xff) return undefined
    const marker = file.readUInt8(at + 1)
    // Any number of FF bytes may pad a marker.
    if (marker === 0xff) at += 1
    else if (isFrame(marker)) return { height: file.readUInt16BE(at + 5), width: file.readUInt16BE(at + 7) }
    // Image data starts here, so a frame header can no longer follow.
    else if (marker === 0xda) return undefined
    else at += 2 + file.readUInt16BE(at + 2)
  }
  return undefined
}

function webpSize(file: Buffer): Size | undefined {
  if (file.length < 30) return undefined
  switch (file.toString('latin1', 12, 16)) {
    case 'VP8X': return { width: file.readUIntLE(24, 3) + 1, height: file.readUIntLE(27, 3) + 1 }
    case 'VP8 ': return { width: file.readUInt16LE(26) & 0x3fff, height: file.readUInt16LE(28) & 0x3fff }
    case 'VP8L': {
      const packed = file.readUInt32LE(21)
      return { width: (packed & 0x3fff) + 1, height: ((packed >>> 14) & 0x3fff) + 1 }
    }
    default: return undefined
  }
}

/** Read the size from the header. The pixels are never decoded here. */
function imageSize(file: Buffer, mime: string): Size | undefined {
  if (!matchesMime(file, mime)) return undefined
  switch (mime) {
    case 'image/png': return file.length < 24 ? undefined : { width: file.readUInt32BE(16), height: file.readUInt32BE(20) }
    case 'image/gif': return file.length < 10 ? undefined : { width: file.readUInt16LE(6), height: file.readUInt16LE(8) }
    case 'image/jpeg': return jpegSize(file)
    case 'image/webp': return webpSize(file)
    default: return undefined
  }
}

function invalid(message: string): never {
  throw new GatewayHttpError('HUA_GW_INVALID_REQUEST', message)
}

function tooLarge(message: string): never {
  throw new GatewayHttpError('HUA_GW_INPUT_TOO_LARGE', message)
}

/**
 * Check one `image_url` content part against the model limits.
 * Only inline data is accepted, because the size of a remote image is unknown before the call and can change after it.
 * @param part - Content part from the client.
 * @param limits - Image settings of the requested model.
 * @returns Length of the data URL, which is ASCII and is billed as an image instead of text.
 */
export function checkImage(part: Readonly<Record<string, unknown>>, limits: ImageLimits): number {
  const parsed = imagePart.safeParse(part)
  if (!parsed.success) invalid('Unsupported content part')
  const { url } = parsed.data.image_url
  const [prefix, mime] = DATA_URL.exec(url) ?? invalid('Images must be inline PNG, JPEG, WebP or GIF data')
  const data = url.slice(prefix.length)
  // Checked before decoding, so an oversized file is never copied.
  if (data.length > Math.ceil(limits.maxBytes / 3) * 4) tooLarge(`An image exceeds ${limits.maxBytes} bytes`)
  const file = Buffer.from(data, 'base64')
  if (file.toString('base64') !== data) invalid('An image is not valid base64')
  if (file.length > limits.maxBytes) tooLarge(`An image exceeds ${limits.maxBytes} bytes`)
  const size = imageSize(file, mime!)
  if (!size?.width || !size.height) invalid('An image cannot be read')
  if (Math.max(size.width, size.height) > limits.maxEdge) tooLarge(`An image exceeds ${limits.maxEdge} pixels per side`)
  return url.length
}
