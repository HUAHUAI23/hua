/** 单链终态、候选与已提交的应用回执。 */
import type { Branded } from '@deepseek-ai/dsh-brand'
import type { JobId } from '@deepseek-ai/dsh-jobs'
import type { InsertPlanResult, PlanGraph, ShotId } from '@hua/contracts'
import type { BasisRef } from '@hua/documents'
import type { CostEstimate } from '@hua/generation'
import type { CanvasId } from '@hua/ids'
import type { AssetId, AssetInput } from '@hua/story-assets'
import type { StyleProfileInput } from '@hua/style-profiles'
import type { ChainDiagnostic, ChainErrorCode } from './errors.ts'
import type { ChainKey, ChainRunId, ChainScope, StyleSource, WatchSegment } from './requests.ts'

/** 运行内稳定的资产候选项，独立于 AST 最终分配的引用键。 */
export type AssetCandidateId = Branded<'HuaAssetCandidateId'>

/** 原文依据与待确认的新增或更新。 */
export interface AssetCandidate {
  readonly itemId: AssetCandidateId
  readonly evidence: string
  readonly input: Omit<AssetInput, 'id' | 'createOnly'> & (
    | { readonly createOnly: true; readonly id?: never }
    | { readonly id: AssetId; readonly createOnly?: false }
  )
}

/** 分镜文档中可稳定定位的一镜。 */
export interface StoryboardShot {
  readonly shotId: ShotId
  readonly body: string
  readonly durationSeconds: number
  readonly predecessor?: ShotId
}

/** 审阅结论按镜头定位，不可直接修改原稿。 */
export interface ShotReview {
  readonly shotId: ShotId
  readonly evidence: string
  readonly deviations: readonly string[]
  readonly suggestions: readonly string[]
  readonly unknowns: readonly string[]
}

/** 每个授权区间的独立观察。 */
export interface WatchObservation extends WatchSegment {
  readonly observation: string
  readonly matches: readonly string[]
  readonly differences: readonly string[]
  readonly unknowns: readonly string[]
}

/** 文档候选携带实际读取的依据。图中的逐镜报告可含阻塞项。 */
export type ChainCandidate =
  | { readonly chain: 'screenplay'; readonly content: string; readonly basisRefs: readonly BasisRef[] }
  | { readonly chain: 'style'; readonly profile: StyleProfileInput; readonly unchanged?: true }
  | { readonly chain: 'assets_extract'; readonly items: readonly AssetCandidate[] }
  | { readonly chain: 'storyboard'; readonly content: string; readonly basisRefs: readonly BasisRef[]; readonly shots: readonly StoryboardShot[] }
  | { readonly chain: 'shots_compile'; readonly graph: PlanGraph }
  | { readonly chain: 'review'; readonly shots: readonly ShotReview[] }
  | { readonly chain: 'watch'; readonly observations: readonly WatchObservation[] }

/** 文档、风格、计划整份确认，资产逐项确认。 */
export type Selection = { readonly kind: 'all' } | { readonly kind: 'asset'; readonly itemId: AssetCandidateId }

/** PLY 记录检查点所需的实际 DOC 版本。 */
export type DocumentReceipt = { readonly kind: 'document'; readonly runId: ChainRunId } & BasisRef

/** 重放返回首份回执，保留 AST 分配的键和画布投影的跳过原因。 */
export type ApplyReceipt =
  | DocumentReceipt
  | ({ readonly kind: 'style'; readonly runId: ChainRunId } & StyleSource)
  | { readonly kind: 'asset'; readonly runId: ChainRunId; readonly itemId: AssetCandidateId; readonly assetId: AssetId; readonly refKey: string }
  | { readonly kind: 'plan'; readonly runId: ChainRunId; readonly result: InsertPlanResult }

/** 各次尝试合计的用量和可定位的诊断。 */
export interface ChainAccounting {
  readonly usage: CostEstimate
  readonly diagnostics: readonly ChainDiagnostic[]
}

/** 执行器只产生候选和用量，应用回执由 Host 单独追加。 */
export type ChainCompletion = ChainAccounting & (
  | { readonly status: 'succeeded'; readonly candidate: ChainCandidate }
  | { readonly status: 'failed' | 'interrupted' | 'unknown'; readonly errorCode: ChainErrorCode }
  | { readonly status: 'cancelled' }
)

/** 只有终态可查，未应用时回执列表为空。 */
export type ChainOutcome = ChainCompletion & {
  readonly runId: ChainRunId
  readonly receipts: readonly ApplyReceipt[]
}

/** 单链 job 的只读快照，进度按镜头、媒体区间或单次写作计数。 */
export interface ChainRun {
  readonly id: ChainRunId
  /** 登记后尚未取得 job 或派发中断时为空。 */
  readonly jobId: JobId | null
  /** 最后提交的通知序号和执行阶段，终态仍保留最后一次尝试。 */
  readonly seq: number
  readonly stage: 'queued' | 'running' | 'repair'
  readonly attempt: number
  readonly scope: ChainScope
  readonly chain: ChainKey
  /** 编译计划只能在冻结请求指定的画布上应用。 */
  readonly targetCanvasId?: CanvasId
  /** 修订已有风格时，冻结请求指定的档案版本。 */
  readonly styleBaseRev?: number
  readonly application: 'direct' | 'playbook' | 'none'
  readonly status: 'running' | ChainCompletion['status']
  readonly progress: { readonly completed: number; readonly total: number }
}
