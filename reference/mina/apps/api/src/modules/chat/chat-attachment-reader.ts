/** 把聊天附件和节点视频转成受大小、数量与时限约束的模型输入。 */
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { UserModelMessage } from 'ai'
import type { ChatMessagePart } from '@mina/contracts/modules/chat'
import type { MinaLocale } from '@mina/i18n'

import { ObjectStorageReadLimitError } from '../../lib/storage/object-storage'
import { DOCUMENT_TOTAL_TEXT, isTextDocument } from '@mina/contracts/modules/media/document-text'
import { extractDocumentText } from '../../lib/documents/extract-document-text'
import { attachmentTextNotFound, type AttachmentTextRepository } from '../media/attachment-text.repository'
import { HttpError } from '../../lib/http/http-error'
import { runMediaCommand } from './media-command'
import {
  MODEL_IMAGE_SOURCE_BYTES,
  prepareImageForModel,
  type ModelImage,
  type ModelImageResizer,
} from './model-image'
import {
  MAX_NODE_FORM_VISUAL_COUNT,
  planVideoFrameSampling,
  type VideoFrameSamplingOptions,
  videoFrameSelectFilter,
} from './video-frame-sampling'

export const MAX_FILE_PART_BYTES = 8 * 1024 * 1024
export const MAX_NODE_FORM_VIDEO_BYTES = 64 * 1024 * 1024
const MAX_NODE_FORM_VIDEO_COUNT = 2
const VIDEO_FRAME_TIMEOUT_MS = 15_000
const VIDEO_FRAME_CACHE_TTL_MS = 5 * 60_000
const MAX_VIDEO_FRAME_CACHE_ENTRIES = 16
/**
 * How many attachments are decoded (and shrunk) at once. A turn with ten photos
 * should not pay ten sequential resizes, and should not hold ten originals in
 * memory either.
 */
const ATTACHMENT_CONCURRENCY = 4

/**
 * What all of one turn's images may weigh together, before base64 inflates them
 * by a third inside the request body. A single photo gets the full per-part
 * ceiling; a burst of them shrinks further instead of pushing the request past
 * what the model transport will carry.
 */
const TURN_IMAGE_BUDGET_BYTES = 16 * 1024 * 1024
/** Below this there is no legible picture left, so stop dividing. */
const MIN_IMAGE_BUDGET_BYTES = 256 * 1024

const imageBudgetBytes = (imageCount: number): number => Math.min(
  MAX_FILE_PART_BYTES,
  Math.max(MIN_IMAGE_BUDGET_BYTES, Math.floor(TURN_IMAGE_BUDGET_BYTES / Math.max(1, imageCount))),
)

/** Keeps results in the order the parts were written in, whatever finishes first. */
const mapWithConcurrency = async <TItem, TResult>(
  items: readonly TItem[],
  limit: number,
  map: (item: TItem) => Promise<TResult>,
): Promise<TResult[]> => {
  const results = new Array<TResult>(items.length)
  let cursor = 0
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor
      cursor += 1
      results[index] = await map(items[index]!)
    }
  }))
  return results
}

export interface ChatAttachmentMediaReader {
  readBody(accountId: string, mediaObjectId: string, maxBytes?: number): Promise<Uint8Array>
}

export type UserModelContentPart = Exclude<UserModelMessage['content'], string>[number]

export interface LabeledChatImage {
  byteSize?: number
  label: string
  mediaObjectId: string
  mimeType?: string
}

export interface NodeFormVideoContextInput {
  byteSize?: number
  label: string
  mediaObjectId: string
  mimeType?: string
}

export interface ExtractedVideoFrame {
  data: Uint8Array
  timestampSeconds?: number
}

export interface ChatAttachmentReaderOptions {
  attachmentTexts?: AttachmentTextRepository
  now?: () => number
  /** Injectable so tests exercise the size policy without the media tools. */
  imageResizer?: ModelImageResizer
  videoFrameExtractor?: (
    body: Uint8Array,
    options: VideoFrameSamplingOptions,
  ) => Promise<ExtractedVideoFrame[]>
}

interface VideoFrameCacheEntry {
  expiresAt: number
  frames: ExtractedVideoFrame[]
}

const imageBindingText = (locale: MinaLocale, image: LabeledChatImage, index: number, total: number): string =>
  locale === 'zh-Hans'
    ? `[视觉材料 ${index}/${total}：${image.label}。紧随其后的图片仅对应此标签，请勿与其他视觉材料交叉匹配。]`
    : `[Visual ${index}/${total}: ${image.label}. The immediately following image belongs only to this label; do not cross-assign it to another visual.]`

const videoFrameBindingText = (
  locale: MinaLocale,
  video: NodeFormVideoContextInput,
  frame: ExtractedVideoFrame,
  index: number,
  total: number,
): string => {
  const timestamp = frame.timestampSeconds === undefined
    ? ''
    : ` · t=${Number(frame.timestampSeconds.toFixed(3))}s`
  return locale === 'zh-Hans'
    ? `[${video.label}${timestamp} · 代表帧 ${index}/${total}。紧随其后的图片仅对应此标签；这些离散帧不代表完整视频时间线。]`
    : `[${video.label}${timestamp} · representative frame ${index}/${total}. The immediately following image belongs only to this label; these stills do not represent the full video timeline.]`
}

/**
 * 把已存储的聊天消息片段转换为 AI SDK 模型内容；从对象存储读取支持的附件，
 * 并把超限或不支持的文件表示为元数据文本。
 */
export class ChatAttachmentReader {
  private readonly now: () => number
  private readonly imageResizer: ModelImageResizer | undefined
  private readonly videoFrameCache = new Map<string, VideoFrameCacheEntry>()
  private readonly videoFrameExtractor: (
    body: Uint8Array,
    options: VideoFrameSamplingOptions,
  ) => Promise<ExtractedVideoFrame[]>

  constructor(
    private readonly media: ChatAttachmentMediaReader,
    private readonly options: ChatAttachmentReaderOptions = {},
  ) {
    this.now = options.now ?? Date.now
    this.imageResizer = options.imageResizer
    this.videoFrameExtractor = options.videoFrameExtractor ?? extractRepresentativeVideoFrames
  }

  async toUserContent(
    accountId: string,
    parts: ChatMessagePart[],
  ): Promise<UserModelMessage['content']> {
    const budget = imageBudgetBytes(parts.filter((part) =>
      part.type === 'image' || (part.type === 'file' && (part.mimeType ?? '').startsWith('image/'))).length)
    let documentTextLength = 0
    const groups = await mapWithConcurrency(parts, ATTACHMENT_CONCURRENCY, async (part): Promise<UserModelContentPart[]> => {
      if (part.type === 'text') {
        return [{ type: 'text', text: part.text }]
      }
      if (part.type === 'image') {
        return [await this.toImageContent(accountId, part, budget)]
      }
      if (part.type === 'file') {
        if (part.extractedRef || part.extracted || isTextDocument(part.name, part.mimeType)) {
          if (part.extractedRef && !this.options.attachmentTexts) throw attachmentTextNotFound()
          const extracted = part.extractedRef
            ? await this.options.attachmentTexts!.read(accountId, part.mediaObjectId, part.extractedRef)
            : part.extracted ?? await extractDocumentText(
              await this.media.readBody(accountId, part.mediaObjectId, MAX_FILE_PART_BYTES), part.name, part.mimeType ?? '',
            )
          documentTextLength += extracted.text.length
          if (documentTextLength > DOCUMENT_TOTAL_TEXT) throw new HttpError(422, 'ATTACHMENT_TOTAL_TEXT_LIMIT', { fallbackMessage: '本条消息的附件文字不能超过 20 万字符，请分批发送。' })
          return [{ type: 'text', text: `[Attached file: ${part.name}]\n${extracted.text}` }]
        }
        const fileContent = await this.toSupportedFileContent(accountId, part, budget)
        return [fileContent ?? {
          type: 'text',
          text: `[Attached file: ${part.name}${part.mimeType ? `, ${part.mimeType}` : ''}${part.byteSize === undefined ? '' : `, ${part.byteSize} bytes`}]`,
        }]
      }
      return []
    })
    const content = groups.flat()
    return content.length === 1 && content[0]?.type === 'text' ? content[0].text : content
  }

  /** 把来源说明直接放在对应图片之前，避免模型按裸图片顺序猜测语义。 */
  async labeledImagesToUserContent(
    accountId: string,
    images: LabeledChatImage[],
    locale: MinaLocale,
  ): Promise<UserModelContentPart[]> {
    const budget = imageBudgetBytes(images.length)
    const imageContent = await mapWithConcurrency(images, ATTACHMENT_CONCURRENCY, (image) => this.toImageContent(accountId, {
      ...(image.byteSize !== undefined ? { byteSize: image.byteSize } : {}),
      mediaObjectId: image.mediaObjectId,
      ...(image.mimeType ? { mimeType: image.mimeType } : {}),
      type: 'image',
    }, budget))
    return images.flatMap((image, index) => [
      { text: imageBindingText(locale, image, index + 1, images.length), type: 'text' as const },
      imageContent[index] as UserModelContentPart,
    ])
  }

  /**
   * 视频模型能力并不统一，因此节点助手把视频降级为有界临时代表帧。
   * 帧只存在于本轮模型请求中，不写入媒体库，也不会制造重复派生对象。
   */
  async videoFramesToUserContent(
    accountId: string,
    videos: NodeFormVideoContextInput[],
    locale: MinaLocale,
    sampling: VideoFrameSamplingOptions = { intervalSeconds: 2, maxFrames: MAX_NODE_FORM_VISUAL_COUNT },
  ): Promise<UserModelContentPart[]> {
    const content: UserModelContentPart[] = []
    let remainingFrames = Math.max(0, Math.min(MAX_NODE_FORM_VISUAL_COUNT, Math.floor(sampling.maxFrames)))
    for (const video of videos.slice(0, MAX_NODE_FORM_VIDEO_COUNT)) {
      if (remainingFrames === 0) break
      if (video.byteSize !== undefined && video.byteSize > MAX_NODE_FORM_VIDEO_BYTES) {
        content.push({
          type: 'text',
          text: `[${video.label}; video omitted from visual context: ${video.mediaObjectId}, ${video.byteSize} bytes]`,
        })
        continue
      }
      try {
        const extractionOptions = {
          intervalSeconds: sampling.intervalSeconds,
          maxFrames: remainingFrames,
        }
        const frames = await this.cachedVideoFrames(accountId, video, extractionOptions)
        if (frames.length === 0) throw new Error('Video produced no representative frames.')
        remainingFrames -= frames.length
        content.push(...frames.flatMap((frame, index): UserModelContentPart[] => [
          {
            text: videoFrameBindingText(locale, video, frame, index + 1, frames.length),
            type: 'text',
          },
          {
            data: frame.data,
            filename: `${video.mediaObjectId}-frame-${index + 1}.jpg`,
            mediaType: 'image/jpeg',
            type: 'file',
          },
        ]))
      } catch {
        content.push({
          type: 'text',
          text: `[${video.label}; video representative frames unavailable: ${video.mediaObjectId}${video.mimeType ? `, ${video.mimeType}` : ''}]`,
        })
      }
    }
    return content
  }

  private async cachedVideoFrames(
    accountId: string,
    video: NodeFormVideoContextInput,
    options: VideoFrameSamplingOptions,
  ): Promise<ExtractedVideoFrame[]> {
    const now = this.now()
    const cacheKey = [
      accountId,
      video.mediaObjectId,
      options.intervalSeconds,
      options.maxFrames,
    ].join(':')
    const cached = this.videoFrameCache.get(cacheKey)
    if (cached && cached.expiresAt > now) {
      this.videoFrameCache.delete(cacheKey)
      this.videoFrameCache.set(cacheKey, cached)
      return cached.frames
    }
    if (cached) this.videoFrameCache.delete(cacheKey)

    const body = await this.media.readBody(accountId, video.mediaObjectId, MAX_NODE_FORM_VIDEO_BYTES)
    const frames = await this.videoFrameExtractor(body, options)
    if (frames.length > 0) {
      this.videoFrameCache.set(cacheKey, {
        expiresAt: now + VIDEO_FRAME_CACHE_TTL_MS,
        frames,
      })
    }
    while (this.videoFrameCache.size > MAX_VIDEO_FRAME_CACHE_ENTRIES) {
      const oldestKey = this.videoFrameCache.keys().next().value
      if (oldestKey === undefined) break
      this.videoFrameCache.delete(oldestKey)
    }
    return frames
  }

  private async toImageContent(
    accountId: string,
    part: Extract<ChatMessagePart, { type: 'image' }>,
    maxBytes = MAX_FILE_PART_BYTES,
  ): Promise<UserModelContentPart> {
    if (part.byteSize !== undefined && part.byteSize > MODEL_IMAGE_SOURCE_BYTES) {
      return { type: 'text', text: this.attachmentMetadataText(part) }
    }
    try {
      const body = await this.media.readBody(accountId, part.mediaObjectId, MODEL_IMAGE_SOURCE_BYTES)
      const image = await this.fitImage({ data: body, mediaType: part.mimeType ?? 'image/*' }, maxBytes)
      return image
        ? { type: 'file', data: image.data, mediaType: image.mediaType }
        : { type: 'text', text: this.attachmentMetadataText(part) }
    } catch (error) {
      if (error instanceof ObjectStorageReadLimitError) {
        return { type: 'text', text: this.attachmentMetadataText(part) }
      }
      throw error
    }
  }

  /** One ceiling for every inlined image, wherever in a turn it came from. */
  private fitImage(image: ModelImage, maxBytes: number): Promise<ModelImage | undefined> {
    return prepareImageForModel(image, {
      maxBytes,
      ...(this.imageResizer ? { resize: this.imageResizer } : {}),
    })
  }

  private async toSupportedFileContent(
    accountId: string,
    part: Extract<ChatMessagePart, { type: 'file' }>,
    imageMaxBytes = MAX_FILE_PART_BYTES,
  ): Promise<UserModelContentPart | undefined> {
    const mediaType = part.mimeType ?? 'application/octet-stream'
    // Images are shrunk to fit further down, so they answer to their own, larger
    // source ceiling; everything else has to arrive small enough to send as is.
    const sourceLimit = mediaType.startsWith('image/') ? MODEL_IMAGE_SOURCE_BYTES : MAX_FILE_PART_BYTES
    if (part.byteSize !== undefined && part.byteSize > sourceLimit) {
      return undefined
    }
    if (mediaType.startsWith('image/')) {
      // An image attached as a file is still an image: it gets the same
      // shrink-to-fit treatment rather than a different size cliff.
      const body = await this.readAttachmentBody(accountId, part.mediaObjectId, MODEL_IMAGE_SOURCE_BYTES)
      if (!body) {
        return undefined
      }
      const image = await this.fitImage({ data: body, mediaType }, imageMaxBytes)
      return image
        ? { type: 'file', data: image.data, filename: part.name, mediaType: image.mediaType }
        : undefined
    }
    if (mediaType.startsWith('audio/')) {
      const body = await this.readAttachmentBody(accountId, part.mediaObjectId)
      if (!body) {
        return undefined
      }
      return {
        type: 'file',
        data: body,
        filename: part.name,
        mediaType,
      }
    }
    return undefined
  }

  private async readAttachmentBody(
    accountId: string,
    mediaObjectId: string,
    maxBytes = MAX_FILE_PART_BYTES,
  ): Promise<Uint8Array | undefined> {
    try {
      return await this.media.readBody(accountId, mediaObjectId, maxBytes)
    } catch (error) {
      if (error instanceof ObjectStorageReadLimitError) {
        return undefined
      }
      throw error
    }
  }

  private attachmentMetadataText(part: Extract<ChatMessagePart, { type: 'file' | 'image' }>): string {
    const label = part.type === 'file' ? `Attached file: ${part.name}` : `Attached image: ${part.mediaObjectId}`
    const details = [
      label,
      part.mimeType,
      part.byteSize === undefined ? undefined : `${part.byteSize} bytes`,
    ].filter((value): value is string => Boolean(value))
    return `[${details.join(', ')}]`
  }
}

const extractRepresentativeVideoFrames = async (
  body: Uint8Array,
  options: VideoFrameSamplingOptions,
): Promise<ExtractedVideoFrame[]> => {
  const directory = await mkdtemp(join(tmpdir(), 'mina-node-form-video-'))
  const inputPath = join(directory, 'input-video')
  const outputPattern = join(directory, 'frame-%02d.jpg')
  try {
    await writeFile(inputPath, body)
    const durationSeconds = await probeVideoDuration(inputPath).catch(() => undefined)
    const plan = planVideoFrameSampling(durationSeconds, options)
    const result = await runMediaCommand('ffmpeg', [
      '-y',
      '-i', inputPath,
      '-vf', `${videoFrameSelectFilter(plan)},scale=min(1024\\,iw):-2,showinfo`,
      '-frames:v', String(plan.frameCount),
      '-fps_mode', 'vfr',
      '-q:v', '3',
      outputPattern,
    ], VIDEO_FRAME_TIMEOUT_MS)
    const names = (await readdir(directory)).filter((name) => name.startsWith('frame-')).sort()
    const timestamps = [...result.stderr.matchAll(/pts_time:([+-]?(?:\d+(?:\.\d+)?|\.\d+))/g)]
      .map((match) => Number(match[1]))
      .filter(Number.isFinite)
    return Promise.all(names.slice(0, plan.frameCount).map(async (name, index) => ({
      data: new Uint8Array(await readFile(join(directory, name))),
      ...(timestamps[index] !== undefined ? { timestampSeconds: timestamps[index] } : {}),
    })))
  } finally {
    await rm(directory, { force: true, recursive: true })
  }
}

const probeVideoDuration = async (inputPath: string): Promise<number | undefined> => {
  const result = await runMediaCommand('ffprobe', [
    '-v', 'error',
    '-show_entries', 'format=duration',
    '-of', 'default=noprint_wrappers=1:nokey=1',
    inputPath,
  ], VIDEO_FRAME_TIMEOUT_MS)
  const durationSeconds = Number(result.stdout.trim())
  return Number.isFinite(durationSeconds) && durationSeconds > 0 ? durationSeconds : undefined
}
