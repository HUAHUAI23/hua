import { z } from 'zod'
import { GatewayHttpError } from '../admission/errors.ts'
import { imageSize } from '../media/content-type.ts'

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

/** Extra fields are refused because they could change what the provider bills. */
const imagePart = z.strictObject({
  type: z.literal('image_url'),
  image_url: z.strictObject({ url: z.string() }),
})
const DATA_URL = /^data:(image\/(?:png|jpeg|webp|gif));base64,/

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
