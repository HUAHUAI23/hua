/** 帧内容由 MED 缓存，REF 每个绑定只保留当前采样的摘要与预览凭据。 */
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { uuidv7 } from '@hua/ids'
import { MediaError } from '@hua/media-store'
import {
  ReferenceVideoError, type FramePreview, type RangeMs, type ReferenceId, type Sample, type SampleId,
} from '@hua/reference-video'
import type { z } from 'zod'
import type { LocalReference } from './storage.ts'
import { displayTimes, planSampling, SamplingConfig, timingArgs } from './timeline.ts'

/** 每次调用最多处理的选段时长与目标帧数。 */
export type SamplingOptions = z.input<typeof SamplingConfig>

interface Selection {
  readonly rev: number
  readonly times: readonly number[]
  readonly sample: Sample
}

async function local<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation()
  } catch (cause) {
    if (cause instanceof ReferenceVideoError) throw cause
    if (cause instanceof MediaError && cause.code === 'HUA_MEDIA_NOT_FOUND') throw new ReferenceVideoError('HUA_REF_NOT_FOUND')
    throw new ReferenceVideoError('HUA_REF_SAMPLE_FAILED', { cause })
  }
}

/**
 * @param ctx - 只使用本地 MED 和 Host 管理的 FFmpeg。
 * @param resolve - 按当前权限重新读取有效绑定。
 * @param options - 由 Host 传入的采样预算。
 * @param requireIdle - 开始采样与发布结果前检查同一绑定的活动作业。
 * @returns 本地采样、预览和解除绑定后的清理操作。
 */
export function createSampling(ctx: Context, resolve: (id: ReferenceId) => LocalReference, options: SamplingOptions, requireIdle: (id: ReferenceId) => void) {
  const config = SamplingConfig.parse(options)
  const selections = new Map<ReferenceId, Selection>()

  function source(id: ReferenceId, rev?: number) {
    const ref = resolve(id)
    if (!ref.previewAvailable) throw new ReferenceVideoError('HUA_REF_INVALID_SOURCE')
    if (rev !== undefined && ref.rev !== rev) throw new ReferenceVideoError('HUA_REF_NOT_FOUND')
    return ref
  }

  async function frame(ref: LocalReference, timeMs: number) {
    const result = await ctx.mediaDerive.derive(ref.mediaId, { kind: 'frames', timesMs: [timeMs] })
    const image = result.frames[0]
    if (!image || image.timeMs !== timeMs) throw new ReferenceVideoError('HUA_REF_SAMPLE_FAILED')
    return image
  }

  async function sample(id: ReferenceId, input: RangeMs): Promise<Sample> {
    const ref = source(id)
    requireIdle(id)
    const plan = planSampling(input, ref.durationMs, config)
    const { range } = plan
    const meta = await local(() => ctx.mediaDerive.probe(ref.mediaId))
    if (!meta.mime.startsWith('video/') || !meta.width || !meta.height || meta.durationMs !== ref.durationMs) {
      throw new ReferenceVideoError('HUA_REF_INVALID_SOURCE')
    }
    source(id, ref.rev)
    const prior = selections.get(id)
    const sameRange = prior?.rev === ref.rev && prior.sample.range.startMs === range.startMs && prior.sample.range.endMs === range.endMs
    const times = sameRange ? prior.times : displayTimes(await local(() =>
      ctx.ffmpeg.run(timingArgs(ctx.mediaStore.pathFor(ref.mediaId), range))), plan)

    const frames: Sample['frames'][number][] = []
    source(id, ref.rev)
    for (const timeMs of times) {
      const image = await local(async () => {
        try {
          return await frame(ref, timeMs)
        } catch (cause) {
          if (cause instanceof MediaError && cause.code === 'HUA_MEDIA_DERIVE_FAILED') return
          throw cause
        }
      })
      if (image) frames.push({ timeMs, sha256: image.sha256, preview: brandString<FramePreview>(uuidv7()) })
    }
    source(id, ref.rev)
    if (!frames.length) throw new ReferenceVideoError('HUA_REF_SAMPLE_FAILED')
    if (selections.get(id) !== prior) throw new ReferenceVideoError('HUA_REF_BUSY')
    if (sameRange && prior.sample.frames.length === frames.length && frames.every(({ timeMs, sha256 }, i) => {
      const prev = prior.sample.frames[i]
      return prev !== undefined && prev.timeMs === timeMs && prev.sha256 === sha256
    })) {
      return structuredClone(prior.sample)
    }
    const limitations = [frames.length === 1 ? '只有一帧，无法判断运镜' : '采样可能漏掉快速切换的镜头']
    if (frames.length < times.length) limitations.push(`有 ${times.length - frames.length} 帧未能解码`)
    const result = { referenceId: id, sampleId: brandString<SampleId>(uuidv7()), range, frames, limitations }
    requireIdle(id)
    selections.set(id, { rev: ref.rev, times, sample: result })
    return structuredClone(result)
  }

  async function preview(id: ReferenceId, token: FramePreview): Promise<Buffer> {
    const selection = selections.get(id)
    const ref = source(id, selection?.rev)
    const expected = selection?.sample.frames.find(item => item.preview === token)
    if (!expected) throw new ReferenceVideoError('HUA_REF_NOT_FOUND')
    const image = await local(() => frame(ref, expected.timeMs))
    source(id, ref.rev)
    if (selection !== selections.get(id)) throw new ReferenceVideoError('HUA_REF_NOT_FOUND')
    if (image.sha256 !== expected.sha256) throw new ReferenceVideoError('HUA_REF_SAMPLE_FAILED')
    return Buffer.from(image.bytes)
  }

  function currentSample(id: ReferenceId, sampleId: SampleId) {
    const selection = selections.get(id)
    const ref = source(id, selection?.rev)
    if (!selection || selection.sample.sampleId !== sampleId) throw new ReferenceVideoError('HUA_REF_NOT_FOUND')
    return { reference: ref, sample: structuredClone(selection.sample) }
  }

  return { sample, preview, currentSample, forget: (id: ReferenceId) => selections.delete(id) }
}
