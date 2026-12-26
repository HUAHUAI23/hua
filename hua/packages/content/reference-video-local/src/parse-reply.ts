/** 解析单批视觉模型输出并按该批采样时间轴校验候选切点。 */
import type { RangeMs, Sample } from '@hua/reference-video'
import { observations } from './brief.ts'
import { z } from 'zod'
import { VisionCutSchema, type VisionBatchReply } from './vision-merge.ts'

const EDGE_NOISE = /^[\s\u200B\u200C\u200D\u2060\uFEFF]+|[\s\u200B\u200C\u200D\u2060\uFEFF]+$/g
const SINGLE_JSON_FENCE = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i

const VisionReplySchema = z.strictObject({
  cuts: z.array(VisionCutSchema), overview: observations.optional(),
})

/**
 * 解析并校验单批视觉模型文本，不合法或包含虚构时间点时返回失败批次。
 * @param raw - 模型单批流式输出拼接后的文本。
 * @param frames - 该批实际发送的采样帧（按显示时间升序）。
 * @param range - 原片上的半开分析区间。
 * @param batch - 从零开始的批次序号。
 * @returns 供 `mergeVisionBatches` 使用的单批解析结果。
 */
export function parseVisionBatchReply(
  raw: string,
  frames: Sample['frames'],
  range: RangeMs,
  batch: number,
): VisionBatchReply {
  const firstFrame = frames[0]
  if (!firstFrame) return { state: 'failed' }

  const trimmed = raw.replace(EDGE_NOISE, '')
  if (!trimmed) return { state: 'failed' }
  const fenced = SINGLE_JSON_FENCE.exec(trimmed)
  const payload = fenced?.[1] ?? trimmed

  let json: unknown
  try {
    json = JSON.parse(payload)
  } catch (error) {
    // 非法 JSON 直接记为坏批次，禁止自动付费重试。
    void error
    return { state: 'failed' }
  }

  const parsed = VisionReplySchema.safeParse(json)
  if (!parsed.success) return { state: 'failed' }

  const { cuts } = parsed.data
  if (batch === 0 && cuts[0]?.timeMs !== firstFrame.timeMs) {
    return { state: 'failed' }
  }

  const allowed = new Set(frames.map(frame => frame.timeMs))
  let previous = -1
  for (const cut of cuts) {
    if (!allowed.has(cut.timeMs) || cut.timeMs < firstFrame.timeMs || cut.timeMs >= range.endMs || cut.timeMs <= previous) {
      return { state: 'failed' }
    }
    previous = cut.timeMs
  }

  return { state: 'succeeded', cuts, ...parsed.data.overview && { overview: parsed.data.overview } }
}
