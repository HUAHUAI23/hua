/** 用可控的帧和单批视觉模型模拟采样与外发前检查。 */
import { createHash } from 'node:crypto'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { uuidv7 } from '@hua/ids'
import {
  ReferenceVideoError, type AnalysisInput, type Approval, type Budget, type InputFingerprint, type Quote,
  type Reference, type RequestId, type Sample, type SampleId,
} from './contract.ts'
import { RangeMsSchema, type RangeMs } from './shots.ts'

/** 仅包含当前可读的媒体和已解码的预览帧。 */
export interface FakeSource {
  readonly hasVideo: boolean
  readonly durationMs: number
  readonly sha256: string
  readonly frames: Sample['frames']
}

/** 单批视觉模型夹具。费用上界已计入最大输出量。 */
export interface FakeVisionModel {
  readonly maxFrames: number
  readonly maxOutputTokens: number
  readonly cost: Budget
}

function digest(data: unknown): string {
  return createHash('sha256').update(JSON.stringify(data)).digest('hex')
}

function frameDigest(frames: Sample['frames']): string {
  return digest(frames.map(frame => [frame.timeMs, frame.sha256]))
}

function framesIn(source: FakeSource, range: RangeMs): Sample['frames'] {
  const frames = source.frames.filter(({ timeMs }) => Number.isSafeInteger(timeMs) && timeMs >= range.startMs && timeMs < range.endMs)
  return [...new Map(frames.map(frame => [frame.timeMs, frame])).values()].sort((a, b) => a.timeMs - b.timeMs)
}

/**
 * @param reference - 当前可读绑定。
 * @param source - 该绑定的帧夹具。
 * @param range - 选段。
 * @param samples - 仅在当前绑定内复用采样标识。
 * @returns 命中缓存或新生成的采样。
 */
export function sampleFrames(reference: Reference, source: FakeSource, range: RangeMs, samples: Map<SampleId, Sample>): Sample {
  if (!RangeMsSchema.safeParse(range).success || range.endMs > reference.durationMs) {
    throw new ReferenceVideoError('HUA_REF_INVALID_RANGE')
  }
  const frames = framesIn(source, range)
  if (!frames.length) throw new ReferenceVideoError('HUA_REF_SAMPLE_FAILED')
  for (const sample of samples.values()) {
    if (sample.range.startMs === range.startMs && sample.range.endMs === range.endMs
      && frameDigest(sample.frames) === frameDigest(frames)) return sample
  }
  const sample: Sample = structuredClone({
    referenceId: reference.referenceId, sampleId: brandString<SampleId>(uuidv7()), range, frames,
    limitations: [frames.length === 1 ? '只有一帧，无法判断运镜' : '采样可能漏掉快速切换的镜头'],
  })
  samples.set(sample.sampleId, sample)
  return sample
}

/**
 * @param input - 原始分析参数。
 * @returns 与字段顺序和侧重排列无关的请求身份。
 */
export function requestDigest(input: AnalysisInput): string {
  const { referenceId, sampleId, model, instructions, focus } = input
  return digest([referenceId, sampleId, model, instructions, [...new Set(focus)].sort()])
}

/**
 * @param input - 当前分析请求。
 * @param reference - 已鉴权的绑定。
 * @param source - 可复核的预览帧。
 * @param sample - 本次请求指定的采样。
 * @param model - 模型能力和报价，缺失表示不支持视觉输入。
 * @returns 与完整输入、帧内容和单批输出上限绑定的估价。
 */
export function quote(input: AnalysisInput, reference: Reference, source: FakeSource, sample?: Sample, model?: FakeVisionModel): Quote {
  if (!sample) throw new ReferenceVideoError('HUA_REF_NOT_FOUND')
  const frames = frameDigest(sample.frames)
  if (frames !== frameDigest(framesIn(source, sample.range))) throw new ReferenceVideoError('HUA_REF_SAMPLE_FAILED')
  const frameCount = sample.frames.length
  if (!model || frameCount > model.maxFrames) throw new ReferenceVideoError('HUA_REF_INPUT_LIMIT')
  if (!Number.isFinite(model.cost.amount) || model.cost.amount < 0 || !model.cost.currency.trim()) {
    throw new ReferenceVideoError('HUA_REF_APPROVAL_REQUIRED')
  }
  const fingerprint = digest([requestDigest(input), reference.mediaId, reference.sha256, frames, model.maxOutputTokens])
  return {
    frameCount, fingerprint: brandString<InputFingerprint>(fingerprint), cost: { ...model.cost },
    summary: `向 ${input.model} 发送 ${frameCount} 帧及改编要求，侧重 ${[...new Set(input.focus)].sort().join('、')}`,
  }
}

/**
 * @param estimate - 入队前复核的估价。
 * @param approval - 可信调用方提供的审批。
 * @param key - 未使用的请求键。
 * @param sessionId - 当前服务调用的会话。
 */
export function checkApproval(estimate: Quote, approval: Approval, key: RequestId, sessionId: SessionId): void {
  const { budget } = approval
  if (approval.key !== key || approval.sessionId !== sessionId || approval.fingerprint !== estimate.fingerprint
    || !Number.isFinite(budget.amount) || budget.amount < estimate.cost.amount || budget.currency !== estimate.cost.currency) {
    throw new ReferenceVideoError('HUA_REF_APPROVAL_REQUIRED')
  }
}

/**
 * 重放不产生新费用，按原运行获批时的指纹和预算核验。
 * @param original - 入队时保存的审批。
 * @param approval - 重放请求携带的审批。
 * @param sessionId - 当前调用会话。
 */
export function checkReplayApproval(original: Approval, approval: Approval, sessionId: SessionId): void {
  if (original.sessionId !== sessionId || approval.sessionId !== sessionId || approval.key !== original.key
    || approval.fingerprint !== original.fingerprint || approval.budget.amount !== original.budget.amount
    || approval.budget.currency !== original.budget.currency) {
    throw new ReferenceVideoError('HUA_REF_APPROVAL_REQUIRED')
  }
}
