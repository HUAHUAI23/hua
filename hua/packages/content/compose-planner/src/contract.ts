/** Host 端成片规划服务契约，从分镜与画布选版生成固定媒体 ID 的 EDL v1。 */
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { Cut, EditList } from '@hua/compose'
import type { InsertPlanResult, ShotId } from '@hua/contracts'
import type { DocumentId, DocumentScope } from '@hua/documents'
import type { CanvasId, GenTaskId, MediaObjectId, NodeId } from '@hua/ids'

/** 成片规划向调用方报告的稳定错误码。 */
export const HUA_COMPOSE_PLANNER_ERROR_CODES = [
  'HUA_COMPOSE_PLANNER_NOT_FOUND',
  'HUA_COMPOSE_PLANNER_INVALID_STORYBOARD',
  'HUA_COMPOSE_PLANNER_MISSING_SHOTS',
  'HUA_COMPOSE_PLANNER_AMBIGUOUS',
  'HUA_COMPOSE_PLANNER_MEDIA_UNAVAILABLE',
  'HUA_COMPOSE_PLANNER_UNCONFIRMED_SEAM',
  'HUA_COMPOSE_PLANNER_INVALID_INPUT',
] as const

/** 成片规划失败分类，供 UI 和 Agent 决定定位、选版或重投。 */
export type ComposePlannerErrorCode = typeof HUA_COMPOSE_PLANNER_ERROR_CODES[number]

/** 逐镜或作用域级别的问题原因。 */
export type ComposePlanIssueReason =
  | 'unknown_shot'
  | 'missing_shot_id'
  | 'missing_node'
  | 'invalid_node_type'
  | 'missing_output'
  | 'media_missing'
  | 'media_not_ready'
  | 'media_wrong_kind'
  | 'media_invalid_duration'
  | 'multiple_outputs'
  | 'multiple_nodes'
  | 'multiple_storyboards'
  | 'multiple_canvases'
  | 'seam_conflict'
  | 'unread_continuation'
  | 'stale_predecessor'
  | 'unconfirmed_seam'
  | 'invalid_clip_range'
  | 'invalid_edl'

/** 可定位到具体清单下标、镜号与候选项的规划诊断。 */
export interface ComposePlanIssue {
  readonly reason: ComposePlanIssueReason
  /** 在目标剪辑清单中的 0-based 位置。 */
  readonly itemIndex?: number
  /** 分镜文档中的 1-based 镜号序号。 */
  readonly shotIndex?: number
  readonly shotId?: ShotId
  readonly nodeId?: NodeId
  readonly mediaId?: MediaObjectId
  readonly candidateNodeIds?: readonly NodeId[]
  readonly candidateMediaIds?: readonly MediaObjectId[]
  readonly candidateDocumentIds?: readonly DocumentId[]
  readonly candidateCanvasIds?: readonly CanvasId[]
  readonly message: string
}

/** 规划失败时保留首条问题位置与全部逐镜诊断，禁止静默跳过或替换。 */
export class ComposePlannerError extends HarnessError {
  readonly itemIndex: number | undefined
  readonly issues: readonly ComposePlanIssue[]

  constructor(
    override readonly code: ComposePlannerErrorCode,
    options?: ErrorOptions & { readonly itemIndex?: number; readonly issues?: readonly ComposePlanIssue[] },
  ) {
    super(code, code, options)
    this.name = 'ComposePlannerError'
    this.itemIndex = options?.itemIndex ?? options?.issues?.find(issue => issue.itemIndex !== undefined)?.itemIndex
    this.issues = options?.issues ? structuredClone(options.issues) : []
  }
}

/** 单个镜头的裁剪、原声与转场覆写。 */
export interface ShotClipOptions {
  readonly inMs?: number
  readonly outMs?: number
  readonly audio?: Cut['audio']
  readonly dissolveMs?: number
}

/** 由调用方或尾帧探测提供的接缝对齐提示。 */
export interface ShotSeamHint {
  /** 该镜作为接续前驱时，尾帧距离视频末尾的毫秒偏移；0 表示取末帧。 */
  readonly tailOffsetMs?: number
  /** 显式说明该镜当前选版是否确以所接续前驱的当前尾帧开场。 */
  readonly opensOnContinuedTail?: boolean
}

/** 生成固定媒体 ID 的 EDL v1 所需的规划请求。 */
export interface PlanComposeInput {
  /** 项目或独立画布作用域，用于校验分镜与画布归属。 */
  readonly scope: DocumentScope
  /** 分镜文档 ID；省略时在作用域内查找唯一 storyboard 文档，多份时按歧义停下。 */
  readonly documentId?: DocumentId
  /** 指定读取的分镜文档版本；省略时读取当前版本。 */
  readonly documentVersion?: number
  /** 画布 ID；在 project 作用域省略时查找项目下唯一画布，多个时按歧义停下。 */
  readonly canvasId?: CanvasId
  /** 可选的目标镜号顺序；省略时按分镜顺序包含全部镜头。 */
  readonly shotIds?: readonly ShotId[]
  /** 显式镜号到画布视频节点的映射，优先于投影表与标题匹配。 */
  readonly shotNodes?: Readonly<Record<string, NodeId | readonly NodeId[]>>
  /** 可选的 insertPlan 回执，用于直接解析镜号到视频节点的映射。 */
  readonly planReceipt?: InsertPlanResult
  /** 按镜号索引的单镜裁剪、原声与叠化覆写。 */
  readonly clipOptions?: Readonly<Record<string, ShotClipOptions>>
  /** 按镜号索引的尾帧偏移与接缝开场确认提示。 */
  readonly seamHints?: Readonly<Record<string, ShotSeamHint>>
  /** 为 true 时，遇到未确认或前驱已换版的接续接缝将报错停下，否则按原样拼接。 */
  readonly requireConfirmedSeams?: boolean
  /** 附加混音轨，经校验后深拷贝进 EDL。 */
  readonly tracks?: EditList['tracks']
  /** 字幕轨，经校验后深拷贝进 EDL。 */
  readonly captions?: EditList['captions']
  /** 输出画幅；省略时按首镜视频方向推断，无法推断时默认 1920x1080。 */
  readonly outputSize?: EditList['output']['size']
  /** 未逐镜指定时的默认原声开关，默认 keep。 */
  readonly defaultAudio?: Cut['audio']
}

/** 单镜解析后的版本来源与固定片段。 */
export interface PlannedShot {
  readonly itemIndex: number
  readonly shotIndex: number
  readonly shotId: ShotId
  readonly title?: string
  readonly nodeId: NodeId
  readonly mediaId: MediaObjectId
  readonly taskId?: GenTaskId
  /** 该输出是否来自节点上显式选定的版本。 */
  readonly selected: boolean
  readonly sourceDurationMs: number
  readonly sourceFps: number | null
  readonly cut: Cut
}

/** 相邻或声明接续的接缝确认结论。 */
export type SeamStatus =
  | 'aligned'
  | 'non_adjacent'
  | 'not_continued_on_canvas'
  | 'stale_predecessor'
  | 'unconfirmed'
  | 'overridden'

/** 每个接续镜头在本次规划中的接缝核对结果。 */
export interface PlannedSeam {
  readonly itemIndex: number
  readonly shotId: ShotId
  readonly continuesShotId: ShotId
  readonly previousItemIndex?: number
  readonly status: SeamStatus
  readonly aligned: boolean
  readonly previousOutMs?: number
  readonly currentInMs?: number
  readonly tailOffsetMs?: number
}

/** 独立于上游实时状态的成片规划快照，可直接交给 ctx.compose 执行。 */
export interface ComposePlan {
  readonly documentId: DocumentId
  readonly documentVersion: number
  readonly canvasId: CanvasId
  readonly canvasSeq: number
  readonly edl: EditList
  readonly durationMs: number
  readonly shots: readonly PlannedShot[]
  readonly seams: readonly PlannedSeam[]
}

/** 从分镜顺序与画布有效选版生成 EDL v1 的 Host 服务。 */
export interface ComposePlanner {
  /**
   * 解析分镜顺序、从 flows.effectiveOutput 取已选版本、核对接缝并生成固定媒体 ID 的 EDL v1。
   * @param input - 作用域、分镜、画布与可选编辑覆写。
   * @returns 独立快照形式的规划结果与已校验 EDL。
   */
  plan(input: PlanComposeInput): ComposePlan
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 成片规划服务：从分镜选版生成 EDL v1。 */
    composePlanner: ComposePlanner
  }
}
