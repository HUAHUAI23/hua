/** 从已鉴权采样构造连续批次，报价与实际发送共用同一份指令。 */
import { createHash } from 'node:crypto'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { LlmResolvedModelInfo } from '@deepseek-ai/dsh-llm'
import {
  ReferenceVideoError, type AnalysisInput, type InputFingerprint, type Quote, type Reference, type Sample,
} from '@hua/reference-video'
import { Big } from 'big.js'

/** Host 对指定连接的能力快照和计价上界。每帧与消息开销均按最坏情况配置。 */
export interface VisionRoute {
  readonly model: LlmResolvedModelInfo
  readonly maxFrames: number
  readonly maxOutputTokens: number
  readonly tokensPerFrame: number
  readonly messageOverheadTokens: number
  readonly currency: string
  readonly inputPerMillion: number
  readonly outputPerMillion: number
}

/** 固定币种与每百万 token 单价快照，用于根据真实用量核算费用。 */
export interface VisionPricing {
  readonly currency: string
  readonly inputPerMillion: number
  readonly outputPerMillion: number
}

/** 本批独立发送的提示词、附件顺序及费用上限。 */
export interface VisionBatch {
  readonly prompt: string
  readonly frames: Sample['frames']
  readonly inputTokens: number
  readonly amount: number
}

function positive(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0
}

// 改编 mina readStills 的独立静帧、时间顺序和跨批上下文提示。
function promptFor(input: AnalysisInput, frames: Sample['frames'], overlap: boolean) {
  return [
    '依据静帧逐镜拆解参考片。只能看到这些静帧，运镜为推断，台词只按画面字幕记录，读不到就留空。',
    '每一帧单独一张图，按时间排序。只用本批采样时间作为候选切点。',
    overlap ? '首帧与上批末帧相同，供衔接上下文。' : '',
    '只返回 JSON 对象 {"overview":{"style":"画面风格、光色","structure":"段落与节奏","narrative":"叙事节拍","cast":"出场人物与物品"},"cuts":[{"timeMs":整数,"framing":"景别","camera":"运镜","action":"动作","transition":"转场","refs":[],"videoPrompt":"逐镜提示词","limitations":[]}]}。每项描述从 timeMs 开始的镜头，timeMs 必须逐字取自本批图片时间，按升序且不重复。第一批第一项必须从首个采样时间开始。不得补写图片时间中不存在的切点。',
    `图片时间（毫秒）：${frames.map(frame => frame.timeMs).join('、')}`,
    `侧重：${[...new Set(input.focus)].sort().join('、')}`,
    `改编要求：${input.instructions}`,
  ].filter(Boolean).join('\n')
}

/**
 * @param input - 完整改编要求和模型选择。
 * @param selection - Host 从当前绑定读取的采样。
 * @param route - 与模型键对应的已解析能力和价格，未知时禁止估价。
 * @returns 含重复帧、每批输出上限和完整模型输入指纹的只读报价与分批计划。
 */
export function planVision(
  input: AnalysisInput, selection: { reference: Reference; sample: Sample }, route: VisionRoute | undefined,
) {
  const { reference, sample } = selection
  const window = route?.model.context?.contextWindow
  if (!route || !route.model.inputModalities?.includes('image') || !window || !positive(window)
    || !positive(route.maxFrames) || !positive(route.maxOutputTokens) || !positive(route.tokensPerFrame)
    || !positive(route.messageOverheadTokens) || (route.maxFrames === 1 && sample.frames.length > 1)) {
    throw new ReferenceVideoError('HUA_REF_INPUT_LIMIT')
  }
  const { model, maxFrames, maxOutputTokens, inputPerMillion, outputPerMillion, currency } = route
  if (!currency.trim() || ![inputPerMillion, outputPerMillion].every(price => Number.isFinite(price) && price >= 0)) {
    throw new ReferenceVideoError('HUA_REF_APPROVAL_REQUIRED')
  }

  const batches: VisionBatch[] = []
  let frameCount = 0
  let total = new Big(0)
  for (let start = 0; start < sample.frames.length; start += maxFrames - 1) {
    const frames = sample.frames.slice(start, start + maxFrames)
    const prompt = promptFor(input, frames, start > 0)
    const inputTokens = Buffer.byteLength(prompt) + route.messageOverheadTokens + frames.length * route.tokensPerFrame
    if (inputTokens + maxOutputTokens > window) throw new ReferenceVideoError('HUA_REF_INPUT_LIMIT')
    const cost = new Big(inputPerMillion).times(inputTokens).plus(new Big(outputPerMillion).times(maxOutputTokens))
      .times('0.000001').round(6, Big.roundUp)
    total = total.plus(cost)
    if (total.gt(Number.MAX_SAFE_INTEGER)) throw new ReferenceVideoError('HUA_REF_APPROVAL_REQUIRED')
    batches.push({ prompt, frames, inputTokens, amount: cost.toNumber() })
    frameCount += frames.length
    if (start + frames.length === sample.frames.length) break
  }
  const hash = createHash('sha256').update(JSON.stringify([
    reference.referenceId, reference.mediaId, reference.sha256, sample.sampleId, sample.range.startMs, sample.range.endMs,
    input.model, model.provider, model.id, maxFrames, maxOutputTokens, currency, inputPerMillion, outputPerMillion,
    batches.map(batch => [batch.prompt, batch.inputTokens, batch.frames.map(frame => [frame.timeMs, frame.sha256])]),
  ])).digest('hex')
  const quote: Quote = {
    fingerprint: brandString<InputFingerprint>(hash), frameCount, cost: { amount: total.toNumber(), currency },
    summary: `向 ${model.provider}/${model.id} 分 ${batches.length} 批发送 ${frameCount} 张静帧（含重复帧）、采样时间、侧重和改编要求，不发送原片或音轨。`,
  }
  return {
    quote, batches, provider: model.provider, model: model.id, maxOutputTokens,
    pricing: { currency, inputPerMillion, outputPerMillion } satisfies VisionPricing,
  }
}
