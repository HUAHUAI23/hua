/** 复用 Harness 的纯图片处理步骤，原件由媒体库持久化。 */
import { AttachmentError, type ImageAttachmentLimits, type SaveImageAttachment } from '@deepseek-ai/dsh-attachment'
import {
  DEFAULT_IMAGE_COMPRESSION_CONCURRENCY,
  DEFAULT_MAX_IMAGE_BYTES,
  DEFAULT_MAX_IMAGE_DIMENSION,
  DEFAULT_MAX_IMAGE_PIXELS,
  DEFAULT_MAX_IMAGES_PER_MESSAGE,
  DEFAULT_MAX_MESSAGE_IMAGE_BYTES,
  DEFAULT_NORMALIZED_IMAGE_MAX_BYTES,
  DEFAULT_NORMALIZED_IMAGE_MAX_DIMENSION,
  DEFAULT_NORMALIZED_IMAGE_MAX_PIXELS,
  MAX_IMAGE_COMPRESSION_CONCURRENCY,
  prepareImageFile,
} from '@deepseek-ai/dsh-attachment-local'
import type { ImageRuntime } from '@hua/media-derive'
import { attachmentDecoder, results } from './decoder.ts'
import Schema from '@deepseek-ai/schemastery'
import pLimit from 'p-limit'

const limit = (value: number) => Schema.natural().min(1).max(Number.MAX_SAFE_INTEGER).default(value)

/** 来源限制、规范化目标与每个服务实例的解码并发上限。 */
export const Config = Schema.object({
  imageTimeoutMs: Schema.natural().min(1).max(2147483647).default(30_000),
  dshHome: Schema.string(),
  maxImageBytes: limit(DEFAULT_MAX_IMAGE_BYTES),
  maxImagesPerMessage: limit(DEFAULT_MAX_IMAGES_PER_MESSAGE),
  maxMessageImageBytes: limit(DEFAULT_MAX_MESSAGE_IMAGE_BYTES),
  maxImagePixels: limit(DEFAULT_MAX_IMAGE_PIXELS),
  maxImageDimension: limit(DEFAULT_MAX_IMAGE_DIMENSION),
  normalizedImageMaxPixels: limit(DEFAULT_NORMALIZED_IMAGE_MAX_PIXELS),
  normalizedImageMaxDimension: limit(DEFAULT_NORMALIZED_IMAGE_MAX_DIMENSION),
  normalizedImageMaxBytes: limit(DEFAULT_NORMALIZED_IMAGE_MAX_BYTES),
  requestImageMinShrinkFactor: Schema.number().min(1 + Number.EPSILON).max(Number.MAX_VALUE).default(1.1),
  requestImageByteHeadroom: Schema.number().min(Number.MIN_VALUE).max(1).default(0.95),
  imageCompressionConcurrency: Schema.natural().min(1).max(MAX_IMAGE_COMPRESSION_CONCURRENCY)
    .default(DEFAULT_IMAGE_COMPRESSION_CONCURRENCY),
  maxAttachmentBytes: limit(64 * 1024 ** 2),
  maxVideoDurationMs: limit(600_000),
  maxAudioDurationMs: limit(3_600_000),
  maxVideoFrames: Schema.natural().min(1).max(8).default(6),
  videoFrameIntervalMs: limit(5_000),
  maxDocumentTokens: Schema.natural().min(1).max(Number.MAX_SAFE_INTEGER).default(3_000),
})
export type Config = ReturnType<typeof Config>

/** 单张与批量保存共享同一套限制。规范化可能直接复用输入，排队前须保留字节快照。 */
export function imageAdmission(config: Config, runtime?: ImageRuntime) {
  const lifetime = new AbortController()
  const decode = attachmentDecoder(runtime, config.imageTimeoutMs, lifetime.signal)
  const limits: ImageAttachmentLimits = Object.freeze({
    maxImageBytes: config.maxImageBytes,
    maxImagesPerMessage: config.maxImagesPerMessage,
    maxMessageImageBytes: config.maxMessageImageBytes,
    maxImagePixels: config.maxImagePixels,
    maxImageDimension: config.maxImageDimension,
    mediaTypes: Object.freeze(['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const),
  })
  const policy = {
    maxPixels: config.normalizedImageMaxPixels,
    maxDimension: config.normalizedImageMaxDimension,
    maxBytes: config.normalizedImageMaxBytes,
  }
  const limitImage = pLimit({ concurrency: config.imageCompressionConcurrency, rejectOnClear: true })
  const pending = new Set<Promise<unknown>>()
  async function run<T>(task: () => Promise<T>): Promise<T> {
    lifetime.signal.throwIfAborted()
    const result = limitImage(() => {
      lifetime.signal.throwIfAborted()
      return task()
    })
    pending.add(result)
    try {
      return await result
    } finally {
      pending.delete(result)
    }
  }
  return {
    limits,
    run,
    async dispose() {
      lifetime.abort()
      limitImage.clearQueue()
      await Promise.allSettled(pending)
    },
    decode,
    async prepare(input: SaveImageAttachment) {
      if (input.data.byteLength > limits.maxImageBytes) {
        throw new AttachmentError('图片超过单张字节上限。', 'IMAGE_TOO_LARGE')
      }
      const snapshot = { ...input, data: new Uint8Array(input.data) }
      return run(() => decode ? decode({
        method: 'prepareImageFile', args: [{ mediaType: snapshot.mediaType, name: snapshot.name }, limits, policy],
        data: snapshot.data, maxBytes: Math.max(limits.maxImageBytes, policy.maxBytes, policy.maxPixels * 4),
      }, results.stored) : prepareImageFile(snapshot, limits, policy))
    },
  }
}
