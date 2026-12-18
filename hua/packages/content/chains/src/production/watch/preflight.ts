/** 看片链能力、权限与区间预检，以及基于 Host 媒体库与附件服务的分段读帧适配器。 */
import type { ImageBlock, LlmResolvedModelInfo } from '@deepseek-ai/dsh-llm'
import type { MediaObjectId } from '@hua/ids'
import { ChainError } from '../../errors.ts'
import type { ChainInputServices, ChainMediaSource } from '../../input.ts'
import type { ChainAttachmentBlock } from '../../replay.ts'
import type { ChainScope, WatchSegment } from '../../requests.ts'

const WATCHABLE_IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const
type WatchableImageMime = typeof WATCHABLE_IMAGE_MIMES[number]

function isWatchableImageMime(mime: string): mime is WatchableImageMime {
  return WATCHABLE_IMAGE_MIMES.some(candidate => candidate === mime)
}

/** Host 媒体对象只读视图，与 `@hua/media-store` 的 `MediaObject` 结构兼容。 */
export interface WatchMediaRecord {
  readonly id: MediaObjectId
  readonly mime: string
  readonly bytes: number
  readonly durationMs: number | null
  readonly status: 'ready' | 'trashed' | 'purging' | 'purged'
}

/** 单帧抽取结果，与 `@hua/media-store` 的 `MediaDerive` 帧输出兼容。 */
export interface WatchDerivedFrame {
  readonly timeMs: number
  readonly bytes: Uint8Array
}

/** Host 媒体抽帧入口，与 `@hua/media-store` 的 `MediaDerive` 兼容。 */
export interface WatchMediaDeriver {
  derive(
    id: MediaObjectId,
    request: { readonly kind: 'frames'; readonly timesMs: readonly number[] },
    signal?: AbortSignal,
  ): Promise<{ readonly frames: readonly WatchDerivedFrame[] }>
}

/** Host 媒体库只读视图，与 `@hua/media-store` 的 `MediaStore` 兼容。 */
export interface WatchMediaLibrary {
  get(id: MediaObjectId): WatchMediaRecord | undefined
  open(
    id: MediaObjectId,
    range?: { readonly start: number; readonly end: number },
    signal?: AbortSignal,
  ): Promise<{ readonly stream: AsyncIterable<Uint8Array> }>
}

/** Host 图片附件存储视图，与 `@deepseek-ai/dsh-attachment` / `@hua/attachments-media` 兼容。 */
export interface WatchImageAttachmentStore {
  saveImages(
    inputs: readonly {
      readonly data: Uint8Array
      readonly mediaType: WatchableImageMime
      readonly name?: string
    }[],
  ): Promise<readonly ImageBlock['attachment'][]>
}

/** 由 Host Config 校验注入的看片采样与体积上限。 */
export interface WatchMediaSamplingConfig {
  readonly maxFramesPerSegment: number
  readonly frameIntervalMs: number
  readonly maxSegmentDurationMs?: number
  readonly maxImageBytes?: number
}

/** 创建看片媒体读取器所需的 Host 授权、媒体与附件依赖。 */
export interface WatchMediaReaderOptions {
  /** 先于读取媒体库复核作用域授权，未授权返回 false，避免暴露其他作用域媒体是否存在。 */
  readonly authorizeMedia: (scope: ChainScope, mediaId: MediaObjectId) => boolean | Promise<boolean>
  readonly mediaStore: WatchMediaLibrary
  readonly mediaDerive: WatchMediaDeriver
  readonly attachments: WatchImageAttachmentStore
  readonly config: WatchMediaSamplingConfig
}

function formatSeconds(ms: number): string {
  return (ms / 1000).toFixed(3).replace(/\.?0+$/, '')
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

function validateSamplingConfig(config: WatchMediaSamplingConfig): void {
  const { maxFramesPerSegment, frameIntervalMs, maxSegmentDurationMs, maxImageBytes } = config
  if (
    !Number.isSafeInteger(maxFramesPerSegment) || maxFramesPerSegment < 1
    || !Number.isSafeInteger(frameIntervalMs) || frameIntervalMs < 1
    || (maxSegmentDurationMs !== undefined && (!Number.isSafeInteger(maxSegmentDurationMs) || maxSegmentDurationMs < 1))
    || (maxImageBytes !== undefined && (!Number.isSafeInteger(maxImageBytes) || maxImageBytes < 1))
  ) {
    throw new ChainError('HUA_CHAIN_INVALID_INPUT')
  }
}

/**
 * 预检模型是否具备看片必需的视觉输入模态；缺模态时立即拒绝，禁止退化为仅按文本臆测画面。
 * @param modalities - 已解析模型声明的输入模态列表。
 */
export function preflightWatchModalities(modalities: LlmResolvedModelInfo['inputModalities']): void {
  if (!modalities?.includes('image')) {
    throw new ChainError('HUA_CHAIN_MODEL_UNAVAILABLE', {
      diagnostics: [{
        code: 'MISSING_VISUAL_MODALITY',
        message: '所选模型不支持视觉输入（缺少 image 模态），已停止看片。',
      }],
    })
  }
}

/**
 * 校验单段看片区间的毫秒边界是否为合法半开正长度区间。
 * @param segment - 待校验的看片区间。
 */
export function validateWatchSegment(segment: WatchSegment): void {
  const { fromMs, toMs } = segment
  if (!Number.isSafeInteger(fromMs) || !Number.isSafeInteger(toMs) || fromMs < 0 || toMs <= fromMs) {
    throw new ChainError('HUA_CHAIN_INVALID_INPUT', {
      diagnostics: [{
        code: 'INVALID_WATCH_RANGE',
        message: '看片区间起止时间无效，须满足 0 <= fromMs < toMs 且为整数毫秒。',
      }],
    })
  }
}

/**
 * 校验看片区间列表非空且逐项区间有效。
 * @param segments - 请求中的全部看片区间。
 */
export function validateWatchSegments(segments: readonly WatchSegment[]): void {
  if (!segments.length) {
    throw new ChainError('HUA_CHAIN_INVALID_INPUT', {
      diagnostics: [{
        code: 'EMPTY_WATCH_SEGMENTS',
        message: '看片请求至少需要一个观察区间。',
      }],
    })
  }
  for (const segment of segments) validateWatchSegment(segment)
}

/**
 * 为单个已校验的视频看片区间计算确定性抽帧时间点，全部严格落在 `[fromMs, toMs - 1]` 内且按升序去重。
 * @param fromMs - 区间起点（毫秒）。
 * @param toMs - 区间终点（毫秒，不含）。
 * @param config - 每段最大帧数与采样间隔配置。
 * @returns 严格有序且去重的绝对源时间戳（毫秒）。
 */
export function sampleWatchFrameTimes(
  fromMs: number,
  toMs: number,
  config: Pick<WatchMediaSamplingConfig, 'maxFramesPerSegment' | 'frameIntervalMs'>,
): readonly number[] {
  if (
    !Number.isSafeInteger(fromMs) || !Number.isSafeInteger(toMs) || fromMs < 0 || toMs <= fromMs
    || !Number.isSafeInteger(config.maxFramesPerSegment) || config.maxFramesPerSegment < 1
    || !Number.isSafeInteger(config.frameIntervalMs) || config.frameIntervalMs < 1
  ) {
    throw new ChainError('HUA_CHAIN_INVALID_INPUT')
  }
  const spanMs = toMs - fromMs
  const lastMs = toMs - 1
  const count = Math.min(config.maxFramesPerSegment, Math.max(1, Math.ceil(spanMs / config.frameIntervalMs)))
  if (count === 1 || lastMs === fromMs) return [fromMs]
  const times: number[] = []
  for (let index = 0; index < count; index++) {
    const timeMs = fromMs + Math.floor((index * (lastMs - fromMs)) / (count - 1))
    if (times.at(-1) !== timeMs) times.push(timeMs)
  }
  return times
}

async function readStreamBytes(
  stream: AsyncIterable<Uint8Array>,
  maxBytes: number | undefined,
  signal: AbortSignal,
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = []
  let total = 0
  for await (const chunk of stream) {
    signal.throwIfAborted()
    total += chunk.byteLength
    if (maxBytes !== undefined && total > maxBytes) {
      throw new ChainError('HUA_CHAIN_MEDIA_UNAVAILABLE', {
        diagnostics: [{ code: 'MEDIA_TOO_LARGE', message: '图片体积超出看片限制。' }],
      })
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, total)
}

/**
 * 构造符合 `ChainInputServices['readMedia']` 契约的看片媒体读取器。
 * 按「模型视觉模态 → 区间语法与时长预算 → 作用域授权 → 媒体可用性与实际时长边界 → 抽帧并持久化附件」顺序执行预检，
 * 文本说明中不泄露媒体 ID 或本地路径，仅输出可经 Session 回放的持久图片附件块。
 * @param options - Host 注入的授权检查、媒体库、抽帧服务、附件存储与采样配置。
 * @returns 可直接传给 `ChainInputServices.readMedia` 的读取函数。
 */
export function createWatchMediaReader(options: WatchMediaReaderOptions): ChainInputServices['readMedia'] {
  validateSamplingConfig(options.config)
  const config = { ...options.config }

  return async (
    scope: ChainScope,
    source: ChainMediaSource,
    modalities: LlmResolvedModelInfo['inputModalities'],
    signal: AbortSignal,
  ): Promise<readonly ChainAttachmentBlock[]> => {
    signal.throwIfAborted()
    preflightWatchModalities(modalities)

    const ranged = 'fromMs' in source ? source : undefined
    if (ranged) {
      validateWatchSegment(ranged)
      if (config.maxSegmentDurationMs !== undefined && ranged.toMs - ranged.fromMs > config.maxSegmentDurationMs) {
        throw new ChainError('HUA_CHAIN_INVALID_INPUT', {
          diagnostics: [{ code: 'WATCH_SEGMENT_TOO_LONG', message: '单个看片区间超出允许的最大时长。' }],
        })
      }
    }

    const authorized = await options.authorizeMedia(scope, source.mediaId)
    signal.throwIfAborted()
    if (!authorized) {
      throw new ChainError('HUA_CHAIN_FORBIDDEN', {
        diagnostics: [{ code: 'MEDIA_UNAUTHORIZED', message: '当前作用域无权访问所选媒体。' }],
      })
    }

    const media = options.mediaStore.get(source.mediaId)
    if (!media || media.status !== 'ready') {
      throw new ChainError('HUA_CHAIN_MEDIA_UNAVAILABLE', {
        diagnostics: [{ code: 'MEDIA_NOT_READY', message: '所选媒体不存在或当前不可用。' }],
      })
    }

    if (isWatchableImageMime(media.mime)) {
      if (ranged && ranged.fromMs !== 0) {
        throw new ChainError('HUA_CHAIN_INVALID_INPUT', {
          diagnostics: [{ code: 'WATCH_RANGE_OUT_OF_BOUNDS', message: '静态图片仅支持从 0 ms 开始观察。' }],
        })
      }
      if (config.maxImageBytes !== undefined && media.bytes > config.maxImageBytes) {
        throw new ChainError('HUA_CHAIN_MEDIA_UNAVAILABLE', {
          diagnostics: [{ code: 'MEDIA_TOO_LARGE', message: '图片体积超出看片限制。' }],
        })
      }
      let saved: readonly ImageBlock['attachment'][]
      try {
        const opened = await options.mediaStore.open(source.mediaId, undefined, signal)
        signal.throwIfAborted()
        const data = await readStreamBytes(opened.stream, config.maxImageBytes, signal)
        signal.throwIfAborted()
        saved = await options.attachments.saveImages([{ data, mediaType: media.mime, name: 'watch-still' }])
      } catch (error) {
        if (signal.aborted || isAbortError(error) || error instanceof ChainError) throw error
        throw new ChainError('HUA_CHAIN_MEDIA_UNAVAILABLE', {
          cause: error,
          diagnostics: [{ code: 'MEDIA_READ_FAILED', message: '读取静态图片附件失败，无法看片。' }],
        })
      }
      signal.throwIfAborted()
      const attachment = saved[0]
      if (!attachment) {
        throw new ChainError('HUA_CHAIN_MEDIA_UNAVAILABLE', {
          diagnostics: [{ code: 'MISSING_VISUAL_ATTACHMENT', message: '未生成可回放的图片附件，无法看片。' }],
        })
      }
      return [
        { type: 'text', text: 'Still image source (0 s). Observe only directly visible picture facts.' },
        { type: 'image', attachment },
      ]
    }

    if (!media.mime.startsWith('video/')) {
      throw new ChainError('HUA_CHAIN_MEDIA_UNAVAILABLE', {
        diagnostics: [{ code: 'UNSUPPORTED_MEDIA_TYPE', message: '所选媒体不是视频或图片，无法执行视觉看片。' }],
      })
    }

    const durationMs = media.durationMs
    if (durationMs === null || !Number.isSafeInteger(durationMs) || durationMs <= 0) {
      throw new ChainError('HUA_CHAIN_MEDIA_UNAVAILABLE', {
        diagnostics: [{ code: 'MEDIA_DURATION_UNKNOWN', message: '视频缺少有效时长元数据，无法按区间看片。' }],
      })
    }

    const fromMs = ranged ? ranged.fromMs : 0
    const toMs = ranged ? ranged.toMs : durationMs
    if (fromMs >= durationMs || toMs > durationMs) {
      throw new ChainError('HUA_CHAIN_INVALID_INPUT', {
        diagnostics: [{ code: 'WATCH_RANGE_OUT_OF_BOUNDS', message: '请求的看片区间超出视频实际时长。' }],
      })
    }

    const timesMs = sampleWatchFrameTimes(fromMs, toMs, config)
    let frames: readonly WatchDerivedFrame[]
    let saved: readonly ImageBlock['attachment'][]
    try {
      const derived = await options.mediaDerive.derive(source.mediaId, { kind: 'frames', timesMs }, signal)
      signal.throwIfAborted()
      frames = derived.frames
      if (!frames.length) {
        throw new ChainError('HUA_CHAIN_MEDIA_UNAVAILABLE', {
          diagnostics: [{ code: 'MISSING_VISUAL_ATTACHMENT', message: '视频抽帧结果为空，无法看片。' }],
        })
      }
      saved = await options.attachments.saveImages(frames.map((frame, index) => ({
        data: frame.bytes,
        mediaType: 'image/png',
        name: `watch-frame-${index + 1}.png`,
      })))
    } catch (error) {
      if (signal.aborted || isAbortError(error) || error instanceof ChainError) throw error
      throw new ChainError('HUA_CHAIN_MEDIA_UNAVAILABLE', {
        cause: error,
        diagnostics: [{ code: 'MEDIA_DERIVE_FAILED', message: '视频抽帧或保存附件失败，无法看片。' }],
      })
    }
    signal.throwIfAborted()
    if (saved.length !== frames.length) {
      throw new ChainError('HUA_CHAIN_MEDIA_UNAVAILABLE', {
        diagnostics: [{ code: 'MISSING_VISUAL_ATTACHMENT', message: '视频抽帧附件数量不完整，无法看片。' }],
      })
    }

    const timestamps = frames.map(frame => `${formatSeconds(frame.timeMs)} s`).join(', ')
    const caption = `Source range ${formatSeconds(fromMs)}–${formatSeconds(toMs)} s (${fromMs}–${toMs} ms; source duration ${formatSeconds(durationMs)} s). Sampled frames in order at absolute source timestamps: ${timestamps}.`
    return [
      { type: 'text', text: caption },
      ...saved.map((attachment): ImageBlock => ({ type: 'image', attachment })),
    ]
  }
}
