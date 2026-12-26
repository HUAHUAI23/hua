/** Host 参考片服务及其提交后通知。 */
import type { Branded } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { JobId } from '@deepseek-ai/dsh-jobs'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ModelKey, ShotId } from '@hua/contracts'
import type { DocumentAuthor, DocumentId, DocumentScope, DocumentVersion } from '@hua/documents'
import type { MediaObjectId } from '@hua/ids'
import type { RangeMs, Shot, ShotEdit, ShotQuery } from './shots.ts'

/** 文档与原片的一次绑定。 */
export type ReferenceId = Branded<'HuaReferenceId'>
/** 本绑定的一组采样帧。 */
export type SampleId = Branded<'HuaRefSampleId'>
/** 一次获批的分析。 */
export type RefRunId = Branded<'HuaRefRunId'>
/** 限定绑定、数据来源和版本的不透明翻页凭据。 */
export type RefCursor = Branded<'HuaRefCursor'>
/** 作用域内的幂等键，来自客户端 UUID 或工具 sessionId:callId。 */
export type RequestId = Branded<'HuaRefRequestId'>
/** 授权预览使用的帧引用，客户端不能据此访问文件路径。 */
export type FramePreview = Branded<'HuaRefFramePreview'>
/** 模型、帧、指令和分批方案的摘要。 */
export type InputFingerprint = Branded<'HuaRefInputFingerprint'>

/** REF §8 的稳定错误码。DOC 版本冲突等下游错误保留各自的代码。 */
export const HUA_REF_ERROR_CODES = [
  'HUA_REF_NOT_FOUND', 'HUA_REF_INVALID_SOURCE', 'HUA_REF_INVALID_RANGE',
  'HUA_REF_SAMPLE_FAILED', 'HUA_REF_INPUT_LIMIT', 'HUA_REF_APPROVAL_REQUIRED',
  'HUA_REF_LOG_FAILED', 'HUA_REF_BUSY', 'HUA_REF_KEY_CONFLICT', 'HUA_REF_INVALID_SHOT',
  'HUA_REF_INVALID_OUTPUT', 'HUA_REF_OUTCOME_UNKNOWN', 'HUA_REF_STORAGE_FAILED',
] as const

/** 服务异常与运行进度共用的分类。 */
export type ReferenceErrorCode = typeof HUA_REF_ERROR_CODES[number]

/** 可跨进程安全透传的参考片错误定位信息。 */
export interface ReferenceErrorDetails {
  readonly model?: string
  /** 仅当该模型没有任何可用价格时出现。 */
  readonly priceMissing?: true
  readonly shotId?: ShotId
  readonly batch?: number
}

/** 按镜号、批次或模型标识定位失败。底层原因仅供 Host 诊断。 */
export class ReferenceVideoError extends HarnessError {
  /** 允许 Typert Gateway 跨进程透传 code 和 details，不暴露 cause 或堆栈。 */
  readonly isDSHRemoteError: true = true
  readonly model: string | undefined
  readonly priceMissing: boolean
  readonly shotId: ShotId | undefined
  readonly batch: number | undefined
  readonly details: ReferenceErrorDetails

  constructor(
    override readonly code: ReferenceErrorCode,
    options?: ErrorOptions & { model?: string; priceMissing?: boolean; shotId?: ShotId; batch?: number },
  ) {
    super(code, code, options)
    this.name = 'ReferenceVideoError'
    const model = options?.model?.trim() || undefined
    this.model = model
    this.priceMissing = model !== undefined && options?.priceMissing === true
    this.shotId = options?.shotId
    this.batch = options?.batch
    this.details = {
      ...(model !== undefined ? { model } : {}),
      ...(this.priceMissing ? { priceMissing: true as const } : {}),
      ...(options?.shotId !== undefined ? { shotId: options.shotId } : {}),
      ...(options?.batch !== undefined ? { batch: options.batch } : {}),
    }
  }
}

/** 同一文档最多有一个有效绑定。 */
export interface Reference {
  readonly referenceId: ReferenceId
  readonly scope: DocumentScope
  readonly documentId: DocumentId
  readonly mediaId: MediaObjectId
  readonly durationMs: number
  readonly sha256: string
  readonly rev: number
}

/** 绑定变化通知，仅携带定位和去重所需的信息。 */
export interface ReferenceChanged extends Pick<Reference, 'scope' | 'referenceId' | 'documentId' | 'rev'> {
  readonly operation: 'attach' | 'detach' | 'update'
}

/** 采样帧按实际显示时间升序去重。 */
export interface Sample {
  readonly sampleId: SampleId
  readonly referenceId: ReferenceId
  readonly range: RangeMs
  readonly frames: readonly { readonly timeMs: number; readonly sha256: string; readonly preview: FramePreview }[]
  readonly limitations: readonly string[]
}

/** 移植自 mina 的参考片分析侧重。 */
export const REFERENCE_FOCUS = ['style', 'camera', 'narrative', 'structure', 'cast'] as const
/** 调用方提交的顺序和重复项不改变侧重集合。 */
export type Focus = typeof REFERENCE_FOCUS[number]

/** 一次分析所需的采样、模型、侧重和完整改编要求。 */
export interface AnalysisInput {
  readonly referenceId: ReferenceId
  readonly sampleId: SampleId
  readonly focus: readonly Focus[]
  readonly model: ModelKey
  readonly instructions: string
}

/** 计入邻批重复帧和输出上限的费用上界。 */
export interface Budget {
  readonly amount: number
  readonly currency: string
}

/** 帧数按实际发送次数计算，摘要用于确认外发内容。 */
export interface Quote {
  readonly frameCount: number
  readonly summary: string
  readonly cost: Budget
  readonly fingerprint: InputFingerprint
}

/** 由可信 Host 审批流程为单个请求签发，不能直接采用客户端提交的值。 */
export interface Approval {
  readonly sessionId: SessionId
  readonly key: RequestId
  readonly fingerprint: InputFingerprint
  readonly budget: Budget
}

/** 运行内 seq 单调递增。done 和 total 以批为单位。 */
export interface RefProgress {
  readonly scope: DocumentScope
  readonly referenceId: ReferenceId
  readonly runId: RefRunId
  readonly seq: number
  readonly state: 'queued' | 'running' | 'succeeded' | 'failed' | 'interrupted' | 'cancelling' | 'cancelled'
  readonly done: number
  readonly total: number
  readonly errorCode?: ReferenceErrorCode
}

/** 可通过 job 跟踪的分析运行快照。 */
export interface RefRun extends RefProgress {
  readonly jobId: JobId
}

/** 指定运行时返回其摘要和候选，否则返回最近运行摘要和当前文档的分镜。 */
export interface RefPage {
  readonly reference: Reference
  readonly version: number
  readonly run?: RefRun
  readonly shots: readonly Shot[]
  readonly nextCursor?: RefCursor
}

/** 每次调用都按可信上下文核对访问权，越权和资源缺失统一报 HUA_REF_NOT_FOUND。 */
export interface ReferenceVideo {
  /**
   * @param scope - 当前项目或画布。
   * @returns 仍可访问的有效绑定。
   */
  list(scope: DocumentScope): readonly Reference[]
  /**
   * @param scope - 当前项目或画布。
   * @param documentId - 同域分镜文档。
   * @param mediaId - 可读且含视频流的本地原片。
   * @returns 同源复用已有绑定。更换原片须先解除绑定。
   */
  attach(scope: DocumentScope, documentId: DocumentId, mediaId: MediaObjectId): Reference
  /**
   * @param id - 有效绑定。
   * @param query - 读当前稿或指定运行的候选。旧游标报 HUA_REF_INVALID_RANGE，须从首页重读。
   * @returns 当前版本、运行摘要和分镜快照。
   */
  read(id: ReferenceId, query: ShotQuery): RefPage
  /**
   * @param id - 有效绑定。
   * @param range - 原片内非空选段。
   * @returns 可复用的本地采样和漏采提示。
   */
  sample(id: ReferenceId, range: RangeMs): Promise<Sample>
  /**
   * @param input - 拟发送的输入。
   * @returns 只读估价，无法确认视觉能力或输入上限时停止。
   */
  estimate(input: AnalysisInput): Quote
  /**
   * @param input - 与估价一致的输入。
   * @param key - 域内同键异参报 HUA_REF_KEY_CONFLICT。
   * @param approval - 新键须重新审批，每批发送前复核帧摘要和剩余额度。重放须在原会话中使用相同审批，否则报 HUA_REF_APPROVAL_REQUIRED。
   * @returns 排队快照或同键同输入的原运行现状。
   */
  analyze(input: AnalysisInput, key: RequestId, approval: Approval): RefRun
  /**
   * @param runId - 待取消的运行。
   * @returns 取消中的状态或原终态，迟到结果不能覆盖取消。
   */
  cancel(runId: RefRunId): RefRun
  /**
   * @param id - 有效绑定。
   * @param expectedVersion - DOC 当前版本，过期时保留 HUA_DOC_VERSION_CONFLICT。
   * @param edits - 整批校验并一次提交，只能采纳本绑定成功运行中的镜头。
   * @param author - 由可信上下文确定的作者。
   * @returns DOC 追加的新版本。
   */
  save(id: ReferenceId, expectedVersion: number, edits: readonly ShotEdit[], author: DocumentAuthor): DocumentVersion
  /**
   * @param id - 待解除的绑定。活跃运行须先取消并等到终态。重复解除无操作，保留文档。
   */
  detach(id: ReferenceId): void
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 参考片绑定与分镜改编服务。 */
    referenceVideo: ReferenceVideo
  }

  interface Events {
    /** 绑定或解除已提交。
     * @mode emit
     * @param change - 绑定修订号与操作。
     */
    'hua/reference/changed'(change: ReferenceChanged): void
    /** 分析运行进度已提交。
     * @mode emit
     * @param progress - 运行序号、状态与批次进度。
     */
    'hua/reference/progress'(progress: RefProgress): void
  }
}
