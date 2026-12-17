import { ReadableStream } from 'node:stream/web'
import type { Context } from '@deepseek-ai/cordis'
import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import { MediaObjectIdSchema } from '@hua/contracts'
import type { MediaObjectId } from '@hua/ids'
import { MediaError } from '@hua/media-store'
import type { ContentBlock, ImageBlock, ModelModality, TextBlock } from '@deepseek-ai/dsh-llm'

const MEDIA_TYPES = [
  'video/mp4', 'video/webm', 'audio/mpeg', 'audio/wav', 'audio/mp4', 'audio/ogg',
  'text/plain', 'text/markdown', 'application/pdf',
] as const

/** Durable attachment identity backed by the media library. */
export interface MediaAttachmentRef {
  /** Stable media library identity. */
  readonly mediaId: MediaObjectId
  /** Verified media type. */
  readonly mediaType: typeof MEDIA_TYPES[number]
  /** Exact imported byte length. */
  readonly bytes: number
  /** Sanitized display name. */
  readonly name: string
  /** Probe duration for audio or video, when available. */
  readonly durationMs?: number
}

/** Input for one bounded, non-image conversation attachment. */
export interface SaveMediaAttachment {
  /** Encoded source bytes. */
  readonly data: Uint8Array
  /** Declared media type, verified by the media store. */
  readonly mediaType: MediaAttachmentRef['mediaType']
  /** Optional display filename. */
  readonly name?: string
}

/**
 * Resolve a durable attachment to deterministic model-visible blocks.
 * @param ctx - Host services that own media and derived image attachments.
 * @param ref - durable image or media identity.
 * @param inputModalities - capabilities advertised by the selected model route.
 * @param config - validated frame and document text budgets.
 * @param signal - optional cancellation for reads and video derivation.
 * @returns persisted image blocks and bounded text metadata in model input order.
 */
export async function toModelInput(
  ctx: Context,
  ref: MediaAttachmentRef | ImageAttachmentRef,
  inputModalities: readonly ModelModality[] | undefined,
  config: {
    maxVideoFrames: number
    maxVideoDurationMs: number
    videoFrameIntervalMs: number
    maxDocumentTokens: number
  },
  signal?: AbortSignal,
): Promise<readonly ContentBlock[]> {
  signal?.throwIfAborted()
  if ('attachmentId' in ref) {
    if (inputModalities?.includes('image')) return [{ type: 'image', attachment: ref }]
    return [{ type: 'text', text: `Image ${ref.name ?? ref.attachmentId}; image input is not supported by this model.` }]
  }
  const object = ctx.mediaStore.get(ref.mediaId)
  if (!object || object.mime !== ref.mediaType || object.bytes !== ref.bytes) {
    throw new MediaError('HUA_MEDIA_UNAVAILABLE')
  }
  const identity = `${ref.name} (media ${ref.mediaId})`
  if (ref.mediaType.startsWith('video/')) {
    const durationMs = object.durationMs
    if (durationMs === null) throw new MediaError('HUA_MEDIA_UNAVAILABLE')
    if (durationMs > config.maxVideoDurationMs) throw new MediaError('HUA_MEDIA_DURATION_LIMIT')
    const description = `Video ${identity}; ${ref.mediaType}; ${durationMs} ms.`
    if (!inputModalities?.includes('image')) {
      return [{ type: 'text', text: `${description} This model does not accept image input, so no video frames were sent.` }]
    }
    const count = Math.min(config.maxVideoFrames, Math.max(1, Math.ceil(durationMs / config.videoFrameIntervalMs)))
    const timesMs = Array.from({ length: count }, (_, index) => count === 1
      ? 0
      : Math.floor(index * Math.max(0, durationMs - 1) / (count - 1)))
    const frames = await ctx.mediaDerive.derive(ref.mediaId, { kind: 'frames', timesMs }, signal)
    const images = await ctx.attachments.saveImages(frames.frames.map((frame, index) => ({
      data: frame.bytes,
      mediaType: 'image/png',
      name: `${ref.name}-frame-${index + 1}.png`,
    })))
    return [
      { type: 'text', text: `${description} Sampled frames at ${frames.frames.map(frame => frame.timeMs).join(', ')} ms.` },
      ...images.map((attachment): ImageBlock => ({ type: 'image', attachment })),
    ]
  }
  if (ref.mediaType.startsWith('audio/')) {
    const duration = object.durationMs === null ? 'unknown duration' : `${object.durationMs} ms`
    return [{ type: 'text', text: `Audio ${identity}; ${ref.mediaType}; ${duration}. Audio bytes were not sent to this model.` }]
  }
  if (ref.mediaType === 'application/pdf') {
    return [{ type: 'text', text: `PDF ${identity}; ${ref.bytes} bytes. PDF text extraction is unavailable. Use the media reference to inspect it with an appropriate tool.` }]
  }
  const data = await readAll(ctx, ref, signal)
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(data)
  } catch (_invalidUtf8) {
    throw new MediaError('HUA_MEDIA_UNSUPPORTED_TYPE')
  }
  const maxDocumentChars = config.maxDocumentTokens * 4
  const truncated = text.length > maxDocumentChars
  const body = truncated ? text.slice(0, maxDocumentChars) : text
  const suffix = truncated ? `\n[Document text truncated at the ${config.maxDocumentTokens}-token budget (4 characters per token).]` : ''
  const block: TextBlock = { type: 'text', text: `Document ${identity}\n${body}${suffix}` }
  return [block]
}

/**
 * Persist one non-image upload under a media-store identity.
 * @param ctx - Host services that own media and attachment references.
 * @param input - source bytes, declared media type, and optional display name.
 * @param config - validated attachment size and duration limits.
 * @returns stable media identity, verified type, size, and probed duration.
 */
export async function saveMedia(
  ctx: Context,
  input: SaveMediaAttachment,
  config: { maxAttachmentBytes: number; maxVideoDurationMs: number; maxAudioDurationMs: number },
): Promise<MediaAttachmentRef> {
  if (!MEDIA_TYPES.includes(input.mediaType)) throw new MediaError('HUA_MEDIA_UNSUPPORTED_TYPE')
  if (input.data.byteLength > config.maxAttachmentBytes) throw new MediaError('HUA_MEDIA_TOO_LARGE')
  const data = Buffer.from(input.data)
  const object = await ctx.mediaStore.importStream(new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(data)
      controller.close()
    },
  }), { purpose: 'chat_attachment', mimeHint: input.mediaType })
  const isVideo = input.mediaType.startsWith('video/')
  const isAudio = input.mediaType.startsWith('audio/')
  if (isVideo && object.durationMs !== null && object.durationMs > config.maxVideoDurationMs) {
    throw new MediaError('HUA_MEDIA_DURATION_LIMIT')
  }
  if (isAudio && object.durationMs !== null && object.durationMs > config.maxAudioDurationMs) {
    throw new MediaError('HUA_MEDIA_DURATION_LIMIT')
  }
  const name = cleanName(input.name)
  ctx.huaDb.transaction(db => ctx.mediaStore.ref(object.id, {
    kind: 'chat_attachment', id: String(object.id), role: 'media',
  }, db))
  return {
    mediaId: MediaObjectIdSchema.parse(object.id), mediaType: object.mime as MediaAttachmentRef['mediaType'],
    bytes: object.bytes, name,
    ...object.durationMs === null ? {} : { durationMs: object.durationMs },
  }
}

async function readAll(ctx: Context, ref: MediaAttachmentRef, signal?: AbortSignal): Promise<Buffer> {
  const { stream } = await ctx.mediaStore.open(ref.mediaId, undefined, signal)
  const chunks: Uint8Array[] = []
  for await (const chunk of stream) {
    signal?.throwIfAborted()
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, ref.bytes)
}

function cleanName(input: string | undefined): string {
  const leaf = input?.split(/[\\/]/).at(-1)?.normalize('NFC').replace(/[\u0000-\u001f\u007f]/g, '').trim()
  return leaf?.slice(0, 255) || 'attachment'
}
