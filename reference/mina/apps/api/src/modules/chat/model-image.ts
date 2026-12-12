/** Fits an attached image into what a model call can actually carry. */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { runMediaCommand } from './media-command'

/**
 * Vision models resample what they receive anyway, so a phone photo's full
 * resolution buys nothing and costs the whole request budget. 2048 on the long
 * edge keeps a screenshot's text legible while bringing a 12 MP photo down to
 * roughly a megabyte.
 */
export const MODEL_IMAGE_LONG_EDGE = 2048

/** Second pass for a turn whose images have to share a tighter budget. */
export const MODEL_IMAGE_SMALL_LONG_EDGE = 1024

/** Under this an image travels untouched: re-encoding it would only lose detail. */
export const MODEL_IMAGE_PASSTHROUGH_BYTES = 2 * 1024 * 1024

/**
 * How much of an original we are willing to read and hand to the resizer. Above
 * this the attachment stays a text placeholder, as it did before: an image this
 * large is not a photo someone meant to discuss.
 */
export const MODEL_IMAGE_SOURCE_BYTES = 40 * 1024 * 1024

const RESIZE_TIMEOUT_MS = 15_000

export interface ModelImage {
  data: Uint8Array
  mediaType: string
}

export type ModelImageResizer = (input: ModelImage, longEdge: number) => Promise<ModelImage>

const extensionFor = (mediaType: string): string => {
  const subtype = mediaType.split('/')[1]?.split('+')[0]?.toLowerCase()
  return subtype && /^[a-z0-9]{1,5}$/.test(subtype) ? subtype : 'img'
}

/** Alpha survives as PNG; everything else goes to JPEG, where the size actually falls. */
const hasAlphaChannel = (pixelFormat: string): boolean =>
  pixelFormat.includes('a') || pixelFormat === 'pal8'

/**
 * Only these can carry transparency worth preserving. A JPEG never can, so it
 * skips the probe entirely — one fewer process per attachment, which is the
 * difference between a quick turn and a slow one when a dozen photos arrive.
 */
const ALPHA_CAPABLE_TYPES = new Set([
  'image/png', 'image/gif', 'image/webp', 'image/avif', 'image/heic', 'image/heif', 'image/tiff',
])

/**
 * Scales an image down with the media tools the API already ships with. The
 * filter only ever shrinks — `force_original_aspect_ratio=decrease` with
 * `min(iw,…)` leaves a small image at its own size rather than blowing it up —
 * and `-update 1` makes ffmpeg write one still rather than an image sequence.
 */
export const resizeImageWithFfmpeg: ModelImageResizer = async (input, longEdge = MODEL_IMAGE_LONG_EDGE) => {
  const directory = await mkdtemp(join(tmpdir(), 'mina-model-image-'))
  const inputPath = join(directory, `source.${extensionFor(input.mediaType)}`)
  try {
    await writeFile(inputPath, input.data)
    const probe = ALPHA_CAPABLE_TYPES.has(input.mediaType.toLowerCase())
      ? await runMediaCommand('ffprobe', [
        '-v', 'error',
        '-select_streams', 'v:0',
        '-show_entries', 'stream=pix_fmt',
        '-of', 'default=noprint_wrappers=1:nokey=1',
        inputPath,
      ], RESIZE_TIMEOUT_MS).catch(() => ({ stdout: '', stderr: '' }))
      : { stdout: '', stderr: '' }
    const keepAlpha = hasAlphaChannel(probe.stdout.trim())
    const mediaType = keepAlpha ? 'image/png' : 'image/jpeg'
    const outputPath = join(directory, keepAlpha ? 'scaled.png' : 'scaled.jpg')
    await runMediaCommand('ffmpeg', [
      '-y',
      '-i', inputPath,
      '-vf', `scale=min(${longEdge}\\,iw):min(${longEdge}\\,ih):force_original_aspect_ratio=decrease`,
      '-frames:v', '1',
      '-update', '1',
      ...(keepAlpha ? [] : ['-q:v', '4']),
      outputPath,
    ], RESIZE_TIMEOUT_MS)
    return { data: new Uint8Array(await readFile(outputPath)), mediaType }
  } finally {
    await rm(directory, { force: true, recursive: true })
  }
}

/**
 * Returns the image to send, or `undefined` when it cannot be made to fit.
 *
 * An oversized attachment used to become a line of text — the model was told a
 * picture existed and never saw it, and the person who attached it was told
 * nothing at all. Shrinking it first means the ordinary case (a photo straight
 * off a phone) is simply answered, and the placeholder is left for what really
 * cannot travel.
 */
export const prepareImageForModel = async (
  image: ModelImage,
  options: { maxBytes: number; resize?: ModelImageResizer },
): Promise<ModelImage | undefined> => {
  if (image.data.byteLength <= Math.min(MODEL_IMAGE_PASSTHROUGH_BYTES, options.maxBytes)) {
    return image
  }
  const resize = options.resize ?? resizeImageWithFfmpeg
  const original = image.data.byteLength <= options.maxBytes ? image : undefined
  // A tight budget cannot hold a 2048px still, so start where the result can
  // actually land instead of paying for a pass that is certain to overshoot.
  const passes = options.maxBytes >= MODEL_IMAGE_PASSTHROUGH_BYTES / 2
    ? [MODEL_IMAGE_LONG_EDGE, MODEL_IMAGE_SMALL_LONG_EDGE]
    : [MODEL_IMAGE_SMALL_LONG_EDGE]
  try {
    for (const longEdge of passes) {
      const resized = await resize(image, longEdge)
      if (resized.data.byteLength <= options.maxBytes) {
        return resized
      }
    }
    // Shrinking did not get there (an already-compressed source, or a budget
    // this image cannot meet): the original is the better candidate if it fits.
    return original
  } catch {
    return original
  }
}
