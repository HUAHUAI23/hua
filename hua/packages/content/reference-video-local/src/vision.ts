/** 逐批复核 Host 审批，持久化模型的实际输入后才能开始流式调用。 */
import { createHash } from 'node:crypto'
import type { AttachmentStore } from '@deepseek-ai/dsh-attachment'
import type { GenerateOptions, LlmCallConfig, LlmRuntime, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { Session, SessionStore } from '@deepseek-ai/dsh-session'
import type { HuaPolicy } from '@hua/policy'
import {
  ReferenceVideoError, type AnalysisInput, type Approval, type Quote, type RequestId,
} from '@hua/reference-video'
import { Big } from 'big.js'
import type { createReferenceStorage } from './storage.ts'
import { planVision, type VisionBatch, type VisionRoute } from './vision-plan.ts'

type Source = Pick<ReturnType<typeof createReferenceStorage>, 'currentSample' | 'preview'>
type Request = LlmCallConfig & Required<Pick<GenerateOptions, 'messages' | 'sessionId'>>

/** 与当前 Host 同生命周期的服务。策略只在已取得单次审批后核对剩余额度。 */
export interface VisionHost {
  readonly attachments: Pick<AttachmentStore, 'imageLimits' | 'saveImages'>
  readonly llm: Pick<LlmRuntime, 'prepareCall'>
  readonly sessions: Pick<SessionStore, 'flush'>
  readonly huaPolicy: Pick<HuaPolicy, 'evaluate'>
}

/** 一次准备派发的请求。帧按附件顺序记录原始摘要，不含预览凭据或媒体路径。 */
export interface VisionRecord {
  readonly approval: Approval
  readonly batch: number
  readonly total: number
  readonly amount: number
  readonly frames: readonly { timeMs: number; sha256: string }[]
  readonly request: Request
}

declare module '@deepseek-ai/dsh-session/types' {
  interface IgnorableSessionEventMap {
    'hua/reference-request': true
  }
  interface SessionEventMap {
    /** 记录参考片分析每批派发前的审批、金额、帧时间与摘要，以及含持久附件引用的模型请求。 */
    'hua/reference-request': VisionRecord
  }
}

/**
 * @param session - 已恢复的所属会话。
 * @returns 按日志顺序重建的请求和持久附件引用，不读取原片或重新调用模型。
 */
export async function readVisionRequests(session: Session): Promise<readonly VisionRecord[]> {
  return (await session.readEvents()).flatMap(event => event.type === 'hua/reference-request' ? [event.data] : [])
}

async function logRequest(host: VisionHost, session: Session, record: VisionRecord) {
  try {
    const event = session.append('hua/reference-request', record, { ignorable: true })
    if (!await host.sessions.flush(session)) throw new Error('未持久化参考片请求')
    return structuredClone(event.data.request)
  } catch (cause) {
    throw new ReferenceVideoError('HUA_REF_LOG_FAILED', { batch: record.batch, cause })
  }
}

async function saveFrames(
  host: VisionHost, source: Source, input: AnalysisInput, batch: VisionBatch, index: number, signal: AbortSignal,
) {
  const images = []
  let bytes = 0
  const limits = host.attachments.imageLimits
  for (const frame of batch.frames) {
    signal.throwIfAborted()
    const data = await source.preview(input.referenceId, frame.preview)
    if (createHash('sha256').update(data).digest('hex') !== frame.sha256) {
      throw new ReferenceVideoError('HUA_REF_SAMPLE_FAILED', { batch: index })
    }
    bytes += data.byteLength
    if (data.byteLength > limits.maxImageBytes || bytes > limits.maxMessageImageBytes) {
      throw new ReferenceVideoError('HUA_REF_INPUT_LIMIT', { batch: index })
    }
    images.push({ data, mediaType: 'image/png' as const })
  }
  signal.throwIfAborted()
  try {
    const refs = await host.attachments.saveImages(images)
    if (refs.length !== images.length) throw new Error('静帧附件不完整')
    return refs.map(attachment => ({ type: 'image' as const, attachment }))
  } catch (cause) {
    throw new ReferenceVideoError('HUA_REF_LOG_FAILED', { batch: index, cause })
  }
}

/**
 * @param host - 当前连接、媒体附件、Session 持久化和花费策略。
 * @param source - 来自同一 Host 的本地采样与鉴权预览。
 * @param resolve - 按模型键同步读取当前连接的能力和报价快照。
 * @returns 只读估价和供新运行使用的审批检查。请求键的持久去重由运行层负责。
 */
export function createReferenceVision(
  host: VisionHost, source: Source, resolve: (key: AnalysisInput['model']) => VisionRoute | undefined,
) {
  function plan(input: AnalysisInput) {
    const selection = source.currentSample(input.referenceId, input.sampleId)
    const route = resolve(input.model)
    const limit = host.attachments.imageLimits.maxImagesPerMessage
    const planned = planVision(input, selection, route && { ...route, maxFrames: Math.min(route.maxFrames, limit) })
    return { ...planned, sample: selection.sample }
  }

  function estimate(input: AnalysisInput): Quote {
    return plan(input).quote
  }

  function prepare(session: Session, request: AnalysisInput, key: RequestId, granted: Approval | null) {
    if (!granted || granted.sessionId !== session.id || granted.key !== key) {
      throw new ReferenceVideoError('HUA_REF_APPROVAL_REQUIRED')
    }
    const approval = structuredClone(granted)
    const input = structuredClone(request)
    const { budget } = approval
    const { batches, provider, model, maxOutputTokens, quote, pricing, sample } = plan(input)
    if (approval.fingerprint !== quote.fingerprint || budget.currency !== quote.cost.currency
      || !Number.isFinite(budget.amount) || budget.amount < quote.cost.amount) {
      throw new ReferenceVideoError('HUA_REF_APPROVAL_REQUIRED')
    }

    let spent = new Big(0)
    let next = 0
    let active = false

    function check(amount: number, frames: number) {
      if (spent.plus(amount).gt(budget.amount)) throw new ReferenceVideoError('HUA_REF_APPROVAL_REQUIRED')
      try {
        const decision = host.huaPolicy.evaluate(session, 'reference_analyze', {
          // 未标价的文字模型只记 token，沿用本地默认币种检查会话是否已耗尽。
          amount, currency: budget.currency === 'unpriced' ? 'CNY' : budget.currency, metrics: { frames },
        }, key)
        if (decision.kind === 'deny_budget') throw new Error('会话剩余额度不足')
      } catch (cause) {
        throw new ReferenceVideoError('HUA_REF_APPROVAL_REQUIRED', { cause })
      }
    }

    check(quote.cost.amount, quote.frameCount)

    async function* sendNext(signal: AbortSignal, onBeforeSend?: (batch: number) => void): AsyncGenerator<StreamChunk> {
      signal.throwIfAborted()
      const batch = batches[next]
      if (active || !batch) throw new ReferenceVideoError('HUA_REF_BUSY')
      active = true
      const index = next
      try {
        const recheck = () => {
          signal.throwIfAborted()
          if (estimate(input).fingerprint !== approval.fingerprint) {
            throw new ReferenceVideoError('HUA_REF_APPROVAL_REQUIRED', { batch: index })
          }
          check(batch.amount, batch.frames.length)
        }

        recheck()
        const call = await host.llm.prepareCall({ provider, model, maxTokens: maxOutputTokens }, signal)
        if (!call.inputModalities?.includes('image') || !call.context
          || batch.inputTokens + maxOutputTokens > call.context.contextWindow) {
          throw new ReferenceVideoError('HUA_REF_INPUT_LIMIT', { batch: index })
        }
        const images = await saveFrames(host, source, input, batch, index, signal)
        signal.throwIfAborted()
        const request = await logRequest(host, session, {
          approval, batch: index, total: batches.length, amount: batch.amount,
          frames: batch.frames.map(({ timeMs, sha256 }) => ({ timeMs, sha256 })),
          request: {
            ...call.config, sessionId: session.id,
            messages: [{ role: 'user', content: [{ type: 'text', text: batch.prompt }, ...images] }],
          },
        })
        recheck()
        onBeforeSend?.(index)
        // 派发后即使流中断也不能再次使用这批额度。
        spent = spent.plus(batch.amount)
        next++
        yield* call.stream({ ...request, signal })
      } finally {
        active = false
      }
    }

    return { total: batches.length, batches, sample, quote, pricing, sendNext }
  }

  return { estimate, prepare }
}
