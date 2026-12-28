/** CMP-2c 的 Host 预检、配方空间估算和能力检查。 */
import type { LocalTaskScope } from '@hua/gen-tasks'
import type { Ffmpeg } from '@hua/ffmpeg'
import { checkComposeCapabilities } from '@hua/ffmpeg'
import { z } from 'zod'
import { ComposeError, type ComposeErrorCode } from './contract.ts'
import { EditListSchema, timelineDurationMs, type EditList } from './edl.ts'
import type { MediaObjectId } from '@hua/ids'

/** Host 可调的合成预检限额与配方码率。 */
export const ComposeConfigSchema = z.strictObject({
  recoveryProbeTimeoutMs: z.int().positive().max(2147483647).default(5000),
  recoveryProbeIntervalMs: z.int().positive().max(2147483647).default(100),
  recoveryProbeGraceMs: z.int().positive().max(2147483647).default(1000),
  maxDurationMs: z.int().positive().default(2 * 60 * 60 * 1000),
  maxTracks: z.int().nonnegative().max(1024).default(32),
  maxCaptionBytes: z.int().nonnegative().default(256 * 1024),
  maxTempBytes: z.int().positive().default(20 * 1024 ** 3),
  safetyMarginBytes: z.int().nonnegative().default(512 * 1024 ** 2),
  videoBitrate: z.int().positive().default(8_000_000),
  audioBitrate: z.int().positive().default(192_000),
})

export type ComposeConfig = z.output<typeof ComposeConfigSchema>

/** CMP 预检读取的项目内素材信息。 */
export interface ComposeMediaInfo {
  readonly kind: 'video' | 'audio'
  readonly durationMs: number
  readonly status?: 'ready' | 'trashed' | 'purging' | 'purged'
  readonly readable?: boolean
}

/** 预检使用的磁盘空间读取器。 */
export type AvailableBytes = number | (() => number | Promise<number>)

/** 估算结果，便于 UI 和诊断展示峰值构成。 */
export interface ComposeSpaceEstimate {
  readonly normalizedBytes: number
  readonly outputBytes: number
  readonly importCopyBytes: number
  readonly safetyMarginBytes: number
  readonly requiredBytes: number
}

/** 预检所需的 Host 能力和资源读取器。 */
export interface ComposePreflightOptions {
  readonly media: (projectId: LocalTaskScope, mediaId: MediaObjectId) => ComposeMediaInfo | undefined
  readonly config?: Partial<ComposeConfig>
  readonly ffmpeg?: Ffmpeg
  readonly availableBytes?: AvailableBytes
  /** 测试或 Host 可提供自定义配方估算。 */
  readonly estimateBytes?: (projectId: LocalTaskScope, edl: EditList, durationMs: number) => number
  readonly signal?: AbortSignal
}

/**
 * 解析并校验 Host 配置，避免无效限额进入执行器。
 * @param config - Host 覆盖的限额和码率。
 * @returns 带默认值的有效配置。
 */
export function resolveComposeConfig(config: Partial<ComposeConfig> = {}): ComposeConfig {
  return ComposeConfigSchema.parse(config)
}

function composeErrorCode(value: unknown): value is ComposeErrorCode {
  return value === 'HUA_COMPOSE_UNSUPPORTED' || value === 'HUA_COMPOSE_NO_SPACE'
}

function addBytes(values: readonly number[]): number {
  const total = values.reduce((sum, value) => {
    if (!Number.isSafeInteger(value) || value < 0 || sum > Number.MAX_SAFE_INTEGER - value) {
      throw new ComposeError('HUA_COMPOSE_NO_SPACE', { stage: 'check', cause: new RangeError('Compose byte estimate exceeds safe integer range') })
    }
    return sum + value
  }, 0)
  return total
}

/**
 * 按规范化配方、成片和导入副本计算峰值临时空间。
 * @param edl - 已通过 EDL schema 的清单。
 * @param durationMs - 叠化后的时间线时长。
 * @param config - 合成码率和安全余量。
 * @returns 各类文件占用和总峰值。
 */
export function estimateComposeBytes(edl: EditList, durationMs: number, config: ComposeConfig): ComposeSpaceEstimate {
  const bitratePerSecond = (config.videoBitrate + config.audioBitrate) / 8
  const normalizedBytes = addBytes(edl.clips.map(clip => Math.ceil((clip.outMs - clip.inMs) * bitratePerSecond / 1000)))
  const outputBytes = Math.ceil(durationMs * bitratePerSecond / 1000)
  const importCopyBytes = outputBytes
  const requiredBytes = addBytes([normalizedBytes, outputBytes, importCopyBytes, config.safetyMarginBytes])
  return { normalizedBytes, outputBytes, importCopyBytes, safetyMarginBytes: config.safetyMarginBytes, requiredBytes }
}

async function readAvailableBytes(value: AvailableBytes | undefined): Promise<number | undefined> {
  if (value === undefined) return undefined
  const available = typeof value === 'function' ? await value() : value
  if (!Number.isSafeInteger(available) || available < 0) throw new ComposeError('HUA_COMPOSE_NO_SPACE', { stage: 'check' })
  return available
}

/**
 * 校验 EDL、项目素材、Host 限额、编码能力和峰值空间。
 * @param options - Host 的素材、配置和能力读取器。
 * @param projectId - 当前项目或独立画布。
 * @param edl - 外部或持久化的 EDL v1。
 * @returns 成片时长与峰值空间估算。
 */
export async function preflightCompose(options: ComposePreflightOptions, projectId: LocalTaskScope, edl: EditList): Promise<{ durationMs: number; requiredBytes: number; space: ComposeSpaceEstimate }> {
  const parsed = EditListSchema.safeParse(edl)
  if (!parsed.success) {
    const index = parsed.error.issues.find(issue => typeof issue.path[1] === 'number')?.path[1]
    throw new ComposeError('HUA_COMPOSE_INVALID_EDL', {
      stage: 'check', ...(typeof index === 'number' ? { itemIndex: index } : {}), cause: parsed.error,
    })
  }
  const config = resolveComposeConfig(options.config)
  const durationMs = timelineDurationMs(parsed.data.clips)
  if (durationMs > config.maxDurationMs) throw new ComposeError('HUA_COMPOSE_INVALID_EDL', { stage: 'check' })
  if (parsed.data.tracks.length > config.maxTracks) throw new ComposeError('HUA_COMPOSE_INVALID_EDL', { stage: 'check' })
  const captionBytes = parsed.data.captions.reduce((sum, caption) => sum + Buffer.byteLength(caption.text, 'utf8'), 0)
  if (captionBytes > config.maxCaptionBytes) throw new ComposeError('HUA_COMPOSE_INVALID_EDL', { stage: 'check' })

  for (const [kind, items] of [['video', parsed.data.clips], ['audio', parsed.data.tracks]] as const) {
    for (const [itemIndex, item] of items.entries()) {
      const media = options.media(projectId, item.mediaId)
      if (!media || media.kind !== kind || media.status !== undefined && media.status !== 'ready' || media.readable === false) {
        throw new ComposeError('HUA_COMPOSE_MEDIA_UNAVAILABLE', { stage: 'check', itemIndex, section: kind === 'video' ? 'clips' : 'tracks' })
      }
      if (!Number.isSafeInteger(media.durationMs) || media.durationMs < 0 || item.outMs > media.durationMs) {
        throw new ComposeError('HUA_COMPOSE_INVALID_EDL', { stage: 'check', itemIndex, section: kind === 'video' ? 'clips' : 'tracks' })
      }
    }
  }

  const space = options.estimateBytes
    ? { normalizedBytes: 0, outputBytes: 0, importCopyBytes: 0, safetyMarginBytes: 0, requiredBytes: options.estimateBytes(projectId, parsed.data, durationMs) }
    : estimateComposeBytes(parsed.data, durationMs, config)
  if (!Number.isSafeInteger(space.requiredBytes) || space.requiredBytes < 0) {
    throw new ComposeError('HUA_COMPOSE_NO_SPACE', { stage: 'check' })
  }
  if (space.requiredBytes > config.maxTempBytes) throw new ComposeError('HUA_COMPOSE_NO_SPACE', { stage: 'check' })
  const available = await readAvailableBytes(options.availableBytes)
  if (available !== undefined && space.requiredBytes > available) throw new ComposeError('HUA_COMPOSE_NO_SPACE', { stage: 'check' })

  if (options.ffmpeg) {
    try {
      await checkComposeCapabilities(options.ffmpeg, {
        dissolve: parsed.data.clips.some(clip => clip.dissolveMs > 0),
        captions: parsed.data.captions.length > 0,
      }, options.signal ?? new AbortController().signal)
    } catch (cause) {
      if (cause instanceof ComposeError) throw cause
      if (cause instanceof DOMException && (cause.name === 'AbortError' || cause.name === 'TimeoutError')) throw cause
      if (cause && typeof cause === 'object' && 'code' in cause && composeErrorCode(cause.code)) {
        throw new ComposeError(cause.code, { stage: 'check', cause })
      }
      throw new ComposeError('HUA_COMPOSE_UNSUPPORTED', { stage: 'check', cause })
    }
  }

  return { durationMs, requiredBytes: space.requiredBytes, space }
}
