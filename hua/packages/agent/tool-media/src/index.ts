/** Read imported images and requested video frames into durable, model-visible tool results. */

import { buffer } from 'node:stream/consumers'
import type { Context } from '@deepseek-ai/cordis'
import { AttachmentId, isImageAdmissionError } from '@deepseek-ai/dsh-attachment'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type {} from '@deepseek-ai/dsh-llm'
import { defineHuaTool, huaToolText } from '@hua/agent-kit'
import { MediaObjectIdSchema } from '@hua/contracts'
import { MediaError, type MediaObject } from '@hua/media-store'

export const name = 'hua-tool-media'
export const inject = ['huaTools', 'mediaStore', 'mediaDerive', 'attachments', 'llm']

const dimensions = {
  width: { type: 'integer', required: true },
  height: { type: 'integer', required: true },
} as const

const image = {
  type: 'object', required: true, additionalProperties: false,
  properties: {
    type: { type: 'string', required: true, const: 'image' },
    attachment: {
      type: 'object', required: true, additionalProperties: false,
      properties: {
        attachmentId: { type: 'string', required: true },
        mediaType: { type: 'string', required: true, enum: ['image/jpeg', 'image/png', 'image/gif', 'image/webp'] },
        bytes: { type: 'integer', required: true },
        ...dimensions,
        originalDimensions: { type: 'object', additionalProperties: false, properties: dimensions },
        name: { type: 'string' },
      },
    },
  },
} as const

const source = {
  mediaId: { type: 'string', required: true },
  mime: { type: 'string', required: true },
  ...dimensions,
} as const

const schema = {
  oneOf: [
    { type: 'object', additionalProperties: false, properties: { ...source, image } },
    {
      type: 'object', additionalProperties: false,
      properties: {
        ...source,
        durationMs: { type: 'integer', required: true },
        derivationId: { type: 'string', required: true },
        frames: {
          type: 'array', required: true,
          items: {
            type: 'object', additionalProperties: false,
            properties: { timeMs: { type: 'integer', required: true }, image },
          },
        },
      },
    },
  ],
} as const

class MediaViewError extends HarnessError {}

function missingMedia() {
  return new MediaViewError('Check the media ID or re-import the media.', 'HUA_MEDIA_NOT_FOUND')
}

function viewFailure(error: unknown): MediaViewError {
  if (error instanceof MediaViewError) return error
  if (error instanceof MediaError && error.code === 'HUA_MEDIA_NOT_FOUND') return missingMedia()
  if (error instanceof MediaError && error.code === 'HUA_MEDIA_DERIVE_FAILED') {
    return new MediaViewError('Could not extract frames. Try fewer times or a shorter video.', error.code)
  }
  if (isImageAdmissionError(error)) {
    return new MediaViewError('Try fewer frames or a smaller, supported image.', error.code)
  }
  return new MediaViewError('Could not load the media. Check local storage and re-import it if needed.',
    error instanceof MediaError ? error.code : 'HUA_MEDIA_UNAVAILABLE')
}

async function readFrames(ctx: Context, media: MediaObject, timesMs: readonly number[] | undefined, signal: AbortSignal) {
  const { durationMs } = media
  if (!durationMs) throw new MediaError('HUA_MEDIA_UNAVAILABLE')
  if (!timesMs?.length || timesMs.some(time => !Number.isSafeInteger(time) || time < 0 || time >= durationMs)) {
    throw new MediaViewError(`Provide frameTimesMs as integer milliseconds from 0 to ${durationMs - 1}.`, 'HUA_MEDIA_INVALID_ARGS')
  }
  const { maxImagesPerMessage } = ctx.attachments.imageLimits
  if (timesMs.length > maxImagesPerMessage) {
    throw new MediaViewError(`Request at most ${maxImagesPerMessage} frames at once.`, 'TOO_MANY_IMAGES')
  }
  const batch = await ctx.mediaDerive.derive(media.id, { kind: 'frames', timesMs }, signal)
  signal.throwIfAborted()
  if (batch.frames.length !== timesMs.length || batch.frames.some((frame, i) => frame.timeMs !== timesMs[i])) {
    throw new MediaError('HUA_MEDIA_DERIVE_FAILED')
  }
  const attachments = await ctx.attachments.saveImages(batch.frames.map(frame => ({
    data: frame.bytes, mediaType: 'image/png',
  })))
  signal.throwIfAborted()
  return {
    mediaId: media.id, mime: media.mime, width: batch.width, height: batch.height,
    durationMs, derivationId: batch.id,
    frames: batch.frames.map(({ timeMs }, index) => {
      const attachment = attachments[index]
      if (!attachment) throw new MediaError('HUA_MEDIA_UNAVAILABLE')
      return { timeMs, image: { type: 'image' as const, attachment } }
    }),
  }
}

async function readImage(ctx: Context, media: MediaObject, signal: AbortSignal) {
  const limits = ctx.attachments.imageLimits
  const mediaType = limits.mediaTypes.find(type => type === media.mime)
  if (!mediaType) {
    throw new MediaViewError('Choose a supported still image or video.', 'HUA_MEDIA_UNSUPPORTED_TYPE')
  }
  if (media.bytes > Math.min(limits.maxImageBytes, limits.maxMessageImageBytes)) {
    throw new MediaViewError('Import a smaller image.', 'HUA_MEDIA_TOO_LARGE')
  }
  const { stream } = await ctx.mediaStore.open(media.id, undefined, signal)
  const data = await buffer(stream)
  signal.throwIfAborted()
  if (data.byteLength !== media.bytes) throw new MediaError('HUA_MEDIA_UNAVAILABLE')
  const [attachment] = await ctx.attachments.saveImages([{ data, mediaType }])
  signal.throwIfAborted()
  if (!attachment) throw new MediaError('HUA_MEDIA_UNAVAILABLE')
  return {
    mediaId: media.id, mime: media.mime,
    width: media.width ?? attachment.width, height: media.height ?? attachment.height,
    image: { type: 'image' as const, attachment },
  }
}

/**
 * Register media_view for the lifetime of the Host plugin.
 * @param ctx - Host with the Hua registry, media, attachment and model services.
 */
export function apply(ctx: Context): void {
  const logger = ctx.logger(name)
  const tool = defineHuaTool({
    name: 'media_view',
    description: 'View an imported image or selected video frames with an image-capable model. Frames appear in request order.',
    hua: { sideEffect: 'read', kind: 'instant' },
    parameters: {
      mediaId: { type: 'string', required: true, description: 'Stable UUIDv7 of an imported image or video.' },
      frameTimesMs: { type: 'array', items: { type: 'number' }, description: 'Required for video. List integer milliseconds from zero up to but excluding the duration. Omit for images.' },
    },
    output: {
      schema,
      render(_args, result) {
        const { mediaId, mime, width, height } = result
        const details = `${mediaId} (${mime}, ${width} × ${height} px`
        const summary = 'frames' in result
          ? `Video ${details}, ${result.durationMs} ms). Frames at ${result.frames.map(frame => frame.timeMs).join(', ')} ms in order.`
          : `Image ${details})`
        const images = 'frames' in result ? result.frames.map(frame => frame.image) : [result.image]
        return [
          ...huaToolText(summary),
          ...images.map(({ type, attachment }) => ({
            type, attachment: { ...attachment, attachmentId: AttachmentId(attachment.attachmentId) },
          })),
        ]
      },
      presentationMeta(_args, result) {
        const { mediaId, mime, width, height } = result
        return {
          schema: 'hua.media-view.v1', version: 1, mediaId, mime, width, height,
          durationMs: 'frames' in result ? result.durationMs : null,
          thumbnail: { mediaId, variant: 'thumb' },
          frames: 'frames' in result ? result.frames.map(({ timeMs, image }, index) => ({
            timeMs, derivationId: result.derivationId, index, attachmentId: image.attachment.attachmentId,
          })) : [],
        }
      },
    },
    async execute(args, { agent, signal }) {
      try {
        signal.throwIfAborted()
        if (Object.keys(args).some(key => key !== 'mediaId' && key !== 'frameTimesMs')) {
          throw new MediaViewError('Provide only mediaId and, for video, frameTimesMs.', 'HUA_MEDIA_INVALID_ARGS')
        }
        const route = agent?.session.requestHeader()?.config ?? agent?.model.current()
        const info = route && await ctx.llm.resolveModelInfo(route.provider, route.model, signal)
        signal.throwIfAborted()
        if (!info?.inputModalities?.includes('image')) {
          throw new MediaViewError('Switch to a model with image input or ask for a text description.', 'HUA_MEDIA_MODALITY_UNSUPPORTED')
        }
        const parsed = MediaObjectIdSchema.safeParse(args.mediaId)
        if (!parsed.success) throw new MediaViewError('Use a valid imported media ID (UUIDv7).', 'HUA_MEDIA_INVALID_ARGS')
        const media = ctx.mediaStore.get(parsed.data)
        if (!media) throw missingMedia()
        if (media.mime.startsWith('video/')) return await readFrames(ctx, media, args.frameTimesMs, signal)
        if (args.frameTimesMs !== undefined) {
          throw new MediaViewError('Only videos accept frameTimesMs. Omit it for images.', 'HUA_MEDIA_INVALID_ARGS')
        }
        return await readImage(ctx, media, signal)
      } catch (error) {
        signal.throwIfAborted()
        const failure = viewFailure(error)
        logger.warn('Media view failed', { tool: 'media_view', code: failure.code })
        throw failure
      }
    },
  })
  ctx.effect(() => ctx.huaTools.register(tool), 'media_view')
}
