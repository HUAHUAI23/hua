/** Read imported still images into durable, model-visible tool results. */

import { buffer } from 'node:stream/consumers'
import type { Context } from '@deepseek-ai/cordis'
import { AttachmentId, isImageAdmissionError } from '@deepseek-ai/dsh-attachment'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type {} from '@deepseek-ai/dsh-llm'
import { defineHuaTool, huaToolText } from '@hua/agent-kit'
import { MediaObjectIdSchema } from '@hua/contracts'
import { MediaError } from '@hua/media-store'

export const name = 'hua-tool-media'
export const inject = ['huaTools', 'mediaStore', 'attachments', 'llm']

const dimensions = {
  width: { type: 'integer', required: true },
  height: { type: 'integer', required: true },
} as const

const imageSchema = {
  type: 'object', additionalProperties: false,
  properties: {
    mediaId: { type: 'string', required: true },
    mime: { type: 'string', required: true },
    ...dimensions,
    image: {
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
    },
  },
} as const

class MediaViewError extends HarnessError {}

function missingImage() {
  return new MediaViewError('Check the media ID or re-import the image.', 'HUA_MEDIA_NOT_FOUND')
}

function viewFailure(error: unknown): MediaViewError {
  if (error instanceof MediaViewError) return error
  if (error instanceof MediaError && error.code === 'HUA_MEDIA_NOT_FOUND') return missingImage()
  if (isImageAdmissionError(error)) {
    return new MediaViewError('Import a smaller, valid image in a supported format.', error.code)
  }
  return new MediaViewError('Could not load the image. Check local storage and re-import it if needed.',
    error instanceof MediaError ? error.code : 'HUA_MEDIA_UNAVAILABLE')
}

async function readImage(ctx: Context, id: string, signal: AbortSignal) {
  const parsed = MediaObjectIdSchema.safeParse(id)
  if (!parsed.success) throw new MediaViewError('Use a valid imported media ID (UUIDv7).', 'HUA_MEDIA_INVALID_ARGS')
  const media = ctx.mediaStore.get(parsed.data)
  if (!media) throw missingImage()

  const limits = ctx.attachments.imageLimits
  const mediaType = limits.mediaTypes.find(type => type === media.mime)
  if (!mediaType) {
    throw new MediaViewError('Choose a supported still image. Audio and video are unavailable.', 'HUA_MEDIA_UNSUPPORTED_TYPE')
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
    description: 'View an imported still image by media ID using an image-capable model. No path or URL is needed.',
    hua: { sideEffect: 'read', kind: 'instant' },
    parameters: {
      mediaId: { type: 'string', required: true, description: 'Stable UUIDv7 of an imported image.' },
      frameTimesMs: { type: 'array', items: { type: 'number' }, description: 'Reserved for video frames. Omit for images.' },
    },
    output: {
      schema: imageSchema,
      render(_args, { mediaId, mime, width, height, image }) {
        const { attachment } = image
        return [
          ...huaToolText(`Image ${mediaId} (${mime}, ${width} × ${height} px)`),
          { type: 'image', attachment: { ...attachment, attachmentId: AttachmentId(attachment.attachmentId) } },
        ]
      },
      presentationMeta(_args, { mediaId, mime, width, height }) {
        return {
          schema: 'hua.media-view.v1', version: 1, mediaId, mime, width, height, durationMs: null,
          thumbnail: { mediaId, variant: 'thumb' }, frames: [],
        }
      },
    },
    async execute(args, { agent, signal }) {
      try {
        signal.throwIfAborted()
        if (args.frameTimesMs !== undefined || Object.keys(args).some(key => key !== 'mediaId')) {
          throw new MediaViewError('Provide only mediaId for a still image. Video frames are unavailable.', 'HUA_MEDIA_INVALID_ARGS')
        }
        const route = agent?.session.requestHeader()?.config ?? agent?.model.current()
        const info = route && await ctx.llm.resolveModelInfo(route.provider, route.model, signal)
        signal.throwIfAborted()
        if (!info?.inputModalities?.includes('image')) {
          throw new MediaViewError('Switch to a model with image input or ask for a text description.', 'HUA_MEDIA_MODALITY_UNSUPPORTED')
        }
        return await readImage(ctx, args.mediaId, signal)
      } catch (error) {
        signal.throwIfAborted()
        const failure = viewFailure(error)
        logger.warn('Image view failed', { tool: 'media_view', code: failure.code })
        throw failure
      }
    },
  })
  ctx.effect(() => ctx.huaTools.register(tool), 'media_view')
}
