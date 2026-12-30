/**
 * Host Canvas Service Definition, operation contracts and stable errors.
 *
 * @module @hua/canvas
 */

import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { CanvasId, EdgeId, MediaObjectId, NodeId, ProjectId } from '@hua/ids'
import type {
  CanvasEdge,
  ImageMark,
  CanvasSection,
  CanvasNode,
  EdgeInit,
  MediaSlotName,
  InsertPlanResult,
  NodeFrame,
  NodeInit,
  NodePatch,
  PlanGraph,
  ScriptId,
  DocumentIdSchema,
} from '@hua/contracts'

export type { InsertPlanResult } from '@hua/contracts'

import type { CanvasCollageInput, CanvasCollageResult } from './collage.ts'
export * from './collage.ts'
export * from './error.ts'
export { canvasGroupPadding, groupDisplayPositions } from './group-layout.ts'
export { collectGroupMemberIds, collectGroupRunIds, ensureSection, findSection, missingRunInputs } from './sections.ts'
export { createFakePlanCanvas, type FakePlanCanvas } from './fake.ts'
export { canvasProject, scopeProject } from './project.ts'

/** Origin assigned by the authenticated Host caller. */
export type CanvasOrigin =
  | { readonly author: 'person'; readonly clientId: string }
  | { readonly author: 'agent'; readonly sessionId: string; readonly callId: string }
  | { readonly author: 'plan'; readonly planRunId: string }

/** A connected person's gestures, one Agent call in its initiating Session, or one plan run. */
export type UndoScope = Extract<CanvasOrigin, { author: 'person' | 'agent' | 'plan' }>

/** Host 为已确认的编译结果指定的事务来源。 */
export type PlanOrigin = Extract<CanvasOrigin, { author: 'plan' }>

/** CHN 在审阅时固定的目标和输入。应用前由 Host 复核文档版本和媒体绑定。 */
export interface InsertPlanInput {
  /** 项目画布按项目归属，独立画布只属于自身。 */
  readonly scope: { readonly kind: 'project'; readonly id: ProjectId } | { readonly kind: 'canvas'; readonly id: CanvasId }
  /** 即使同属一个项目，也不能将已确认的计划转投另一画布。 */
  readonly canvasId: CanvasId
  /** 审阅时的 CanvasService.fingerprint，与逐镜 inputFingerprint 无关。 */
  readonly expectedFingerprint: string
  readonly graph: PlanGraph
  /** 计划的分集归属。新建的顶层节点和组在同一事务中放入该分区，标题只在新建分区时使用。 */
  readonly section?: { readonly target: CanvasSection; readonly title: string }
}

/** Call identity carried by a trusted Agent transaction origin. */
export type AgentCallId = Extract<CanvasOrigin, { readonly author: 'agent' }>['callId']

/** Current authorization state for undoing one recorded Agent call. */
export type AgentUndoStatus = 'available' | 'undone' | 'history-cleared' | 'superseded' | 'already-undone' | 'unknown-call'

/** A UTF-16 half-open text replacement based on a confirmed canvas sequence. */
export interface ReplaceTextRange {
  readonly nodeId: NodeId
  readonly field: 'prompt' | 'text'
  readonly baseSeq: number
  readonly from: number
  readonly to: number
  readonly insert: string
}

/** Connection to a node created earlier in the same batch. */
export type CanvasIncomingEdge =
  | { readonly kind: 'media'; readonly source: NodeId; readonly targetSlot: MediaSlotName }
  | { readonly kind: 'continuation' | 'reference'; readonly source: NodeId }

/** Explicit selections on this canvas. An absent kind has not been chosen yet. */
export interface CanvasGenerationChoice {
  readonly model: string
  readonly params: Readonly<Record<string, string | number | boolean>>
}

export type CanvasGenerationDefaults = Partial<Record<'image' | 'video', CanvasGenerationChoice>>

/** One validated Canvas Service operation. */
export type CanvasOp =
  | { readonly op: 'set_real_person_mode'; readonly enabled: boolean }
  | { readonly op: 'set_generation_default'; readonly kind: 'image' | 'video'; readonly choice: CanvasGenerationChoice | null }
  | { readonly op: 'add_node'; readonly node: NodeInit; readonly frame?: NodeFrame; readonly tempId?: string }
  | { readonly op: 'update_node'; readonly nodeId: NodeId; readonly patch: NodePatch }
  | { readonly op: 'remove_node'; readonly nodeId: NodeId }
  /** `order` sets the position of the new item in a media slot. Omitted, the item goes last. */
  | { readonly op: 'connect'; readonly edge: EdgeInit; readonly order?: number }
  | { readonly op: 'connect'; readonly incoming: CanvasIncomingEdge; readonly targetTempId: string }
  | { readonly op: 'disconnect'; readonly edgeId: EdgeId }
  | {
    readonly op: 'group'
    readonly nodeIds: readonly NodeId[]
    /** Members created earlier in the same batch by `add_node` or `group` with these `tempId` values. */
    readonly memberTempIds?: readonly string[]
    /** Required anchor when creating a group without members. */
    readonly emptyPosition?: NodeFrame['position']
    readonly emptySize?: NodeFrame['size']
    /** Allows a new group to be nested in another group in this batch. */
    readonly tempId?: string
    readonly title?: string
  }
  | { readonly op: 'ensure_section'; readonly section: CanvasSection; readonly title: string; readonly tempId: string }
  | ({
    readonly op: 'insert_section_nodes'
    /** Root nodes and groups, including those created earlier in this batch. */
    readonly nodeIds: readonly NodeId[]
    readonly memberTempIds?: readonly string[]
  } & ({ readonly sectionId: NodeId } | { readonly sectionTempId: string }))
  | {
    readonly op: 'attach_to_group'
    readonly groupId: NodeId
    readonly nodeIds: readonly NodeId[]
    /** Absolute drop position for a single member. Its descendants move with it. */
    readonly position?: NodeFrame['position']
  }
  | { readonly op: 'ungroup'; readonly groupId: NodeId }
  | { readonly op: 'move'; readonly detach?: boolean; readonly frames: Readonly<Record<string, NodeFrame>> }
  | { readonly op: 'replace_text_range'; readonly range: ReplaceTextRange }

/** Data returned from read and the Y.Doc snapshot codec. */
export interface CanvasSnapshot {
  readonly realPersonMode?: boolean
  readonly generationDefaults?: CanvasGenerationDefaults
  readonly id: CanvasId
  readonly seq: number
  readonly nodes: readonly CanvasNode[]
  readonly edges: readonly CanvasEdge[]
}

/** Persisted canvas metadata. */
export interface CanvasMeta {
  readonly id: CanvasId
  readonly title: string
  readonly projectId?: ProjectId
  readonly sessionId?: SessionId
  readonly createdAt: number
  readonly updatedAt: number
}

/** Filters accepted by the canvas list operation. */
export interface CanvasFilter {
  readonly projectId?: ProjectId
}

/** Successful atomic application of a batch of Canvas Operations. */
export interface ApplyResult {
  readonly seq: number
  /** Caller-supplied temporary IDs, including existing groups resolved by ensure_section. */
  readonly created: Readonly<Record<string, NodeId>>
}

/** A compact change record reconstructed from one persisted update. */
export interface CanvasChange {
  readonly seq: number
  readonly origin: CanvasOrigin
  readonly kind: 'node_added' | 'node_removed' | 'field_changed' | 'edge_changed' | 'output_selected'
  readonly nodeId?: NodeId
  readonly field?: string
  /** Bounded human-readable new-state detail for facts and diagnostics. */
  readonly summary?: string
}

/** Options for filtering a canvas change summary. */
export interface ChangeOptions {
  readonly excludeOrigin?: CanvasOrigin['author']
}

/** Delete requires the exact title that was presented for confirmation. */
export interface CanvasManagement {
  readonly canvasId: CanvasId
  readonly action: 'rename' | 'duplicate' | 'delete'
  readonly title: string
}

/** 本机工作区映射。目录与会话清单只在 Host 使用。 */
export interface CanvasWorkspace {
  readonly projectId: ProjectId
  readonly workspaceId?: WorkspaceId
  readonly title: string
  readonly path: string
  readonly sessionIds: readonly SessionId[]
  /** 用户已同意在这里做多部片子，换片子时不再询问。 */
  readonly keepHere?: boolean
}

/** 拆分时由 Host 核对的作品定稿。 */
export interface CanvasDraft {
  readonly scriptId: ScriptId
  readonly documentId: ReturnType<typeof DocumentIdSchema.parse>
  readonly version: number
}

/** 一次拆分只接收 Host 从原文截取的片段。再次提交须带用户选定的批次。 */
export interface CanvasSplit {
  readonly projectId: ProjectId
  readonly sourceKey: string
  readonly draft?: CanvasDraft
  readonly digest: string
  readonly parts: readonly { title: string; text: string }[]
  readonly decision?: { batchId: string; action: 'update' | 'copy' }
}

/** 按原文顺序返回。existing 只列出已有画布，不写入。 */
export interface CanvasSplitResult {
  status: 'existing' | 'created' | 'updated' | 'undone'
  batchId: string
  /** 仅在已有画布不能整批更新时返回 true。原文节点已删除的画布省略 nodeId。 */
  copyOnly?: boolean
  canvases: { canvasId: CanvasId; nodeId?: NodeId; title: string }[]
}

/** Supported crop aspect presets across canvas UI and Agent tools. */
export const CANVAS_CROP_ASPECTS = ['free', 'original', '1:1', '16:9', '9:16', '4:3', '3:4'] as const

/** Crop aspect ratio preset accepted by {@link CanvasService.cropImage}. */
export type CanvasCropAspect = typeof CANVAS_CROP_ASPECTS[number]

/** Subject anchor positions supported when cropping by aspect ratio. */
export const CANVAS_CROP_POSITIONS = [
  'center', 'top', 'bottom', 'left', 'right', 'top_left', 'top_right', 'bottom_left', 'bottom_right',
] as const

/** Subject anchor position accepted by {@link CanvasService.cropImage}. */
export type CanvasCropPosition = typeof CANVAS_CROP_POSITIONS[number]

/** Integer pixel crop rectangle in auto-oriented source image coordinates. */
export interface CanvasCropRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** Non-destructive image crop request shared by the canvas UI and Agent tools. */
export interface CanvasCropImageInput {
  readonly canvasId: CanvasId
  readonly nodeId: NodeId
  readonly sourceMediaId?: MediaObjectId | undefined
  readonly rect?: CanvasCropRect | undefined
  readonly aspect?: CanvasCropAspect | undefined
  readonly position?: CanvasCropPosition | undefined
  /** Create an adjacent image upload node instead of appending a version on the source node. */
  readonly asNewNode?: boolean | undefined
}

/** Replace the editable annotations of a node image, always starting from its unmarked original. */
export interface CanvasAnnotateImageInput {
  readonly canvasId: CanvasId
  readonly nodeId: NodeId
  readonly sourceMediaId?: MediaObjectId | undefined
  readonly marks: ImageMark[]
}

/** Committed canvas version or adjacent node created by {@link CanvasService.cropImage}. */
export interface CanvasCropImageResult {
  readonly canvasId: CanvasId
  readonly seq: number
  readonly nodeId: NodeId
  readonly sourceNodeId: NodeId
  readonly sourceMediaId: MediaObjectId
  readonly mediaId: MediaObjectId
  readonly width: number
  readonly height: number
  readonly rect: CanvasCropRect
  readonly versionNumber: number
  readonly createdNode?: boolean | undefined
}

/** Host-owned Canvas Service used by Client remotes and in-process callers. */
export interface CanvasService {
  /** @param input - 工作区、来源摘要与原文片段。@param origin - 发起调用。@returns 可整体撤销的拆分批次。 */
  splitText?(input: CanvasSplit, origin: Extract<CanvasOrigin, { author: 'agent' }>): CanvasSplitResult
  /** @param batchId - 原始批次。@param origin - 当前会话的撤销调用。@returns 已撤销的批次。 */
  undoSplit?(batchId: string, origin: Extract<CanvasOrigin, { author: 'agent' }>): CanvasSplitResult
  /** @returns 当前登记的工作区和保留的历史归属，默认工作区在前。 */
  workspaces?(): readonly CanvasWorkspace[]
  /**
   * 等待首次工作区登记。失败或取消时调用方不得写入画布。
   * @param signal - 创建请求的取消信号。
   * @returns 默认目录准备完成或不适用时结束。
   */
  prepareWorkspace?(signal: AbortSignal): Promise<void>
  /** @param projectId - 用户同意继续放入其他片子的工作区。 */
  keepWorkspace?(projectId: ProjectId): void
  /** @param sessionId - 当前会话。@param cwd - 会话头记录的目录。@returns 会话所属的创作范围。 */
  projectForSession?(sessionId: SessionId, cwd?: string): ProjectId | undefined
  /**
   * Rename, duplicate or soft-delete a persisted canvas.
   * @param input - Target and new title, or confirmed current title for deletion.
   * @returns The updated metadata, new copy or removed entry.
   */
  manage(input: CanvasManagement): CanvasMeta
  /**
   * Creates an empty persisted canvas.
   * @param input - canvas title and optional project identity.
   * @returns the persisted metadata for the new canvas.
   */
  create(input: { readonly title: string; readonly projectId?: ProjectId }): CanvasMeta
  /**
   * Lists non-deleted canvases.
   * @param filter - optional project filter.
   * @returns matching canvas metadata.
   */
  list(filter?: CanvasFilter): readonly CanvasMeta[]
  /**
   * Reads a validated snapshot of one canvas.
   * @param id - canvas identity.
   * @returns the current node and edge values with their persisted sequence.
   */
  read(id: CanvasId): CanvasSnapshot
  /** Reads persisted metadata for one canvas. */
  get(id: CanvasId): CanvasMeta
  /**
   * Binds a Session to an unbound canvas without replacing an existing binding.
   * @param id - canvas identity.
   * @param sessionId - candidate Session identity.
   * @returns the existing or newly bound Session identity.
   */
  bindSession(id: CanvasId, sessionId: SessionId): SessionId
  /**
   * Resolves the executing Agent's main canvas on the Host.
   * @param sessionId - current Session identity.
   * @returns the active canvas ID or undefined when unbound.
   */
  canvasForSession(sessionId: SessionId): CanvasId | undefined
  /**
   * Lists the canvases that a Session's Agent tool calls changed.
   * @param sessionId - Session identity recorded with each change.
   * @returns IDs of canvases that still exist, in creation order.
   */
  canvasesChangedBy?(sessionId: SessionId): readonly CanvasId[]
  /**
   * Validates and applies an atomic operation batch.
   * @param id - canvas identity.
   * @param ops - operations applied together.
   * @param origin - source assigned by the trusted Host caller.
   * @returns the committed sequence and IDs assigned to new entities.
   */
  apply(id: CanvasId, ops: readonly CanvasOp[], origin: CanvasOrigin): ApplyResult
  /**
   * Preview or create a new upload node from ordered image nodes in one undo step.
   * @param input - Active source nodes, layout and optional version guard.
   * @param origin - Authenticated editor.
   * @param signal - Cancels preflight or rendering before the canvas write.
   * @returns Measured layout, configured limit or committed node.
   */
  collageImages?(input: CanvasCollageInput, origin: CanvasOrigin, signal?: AbortSignal): Promise<CanvasCollageResult>
  /**
   * Non-destructively crop the active image of an image generation or image upload node,
   * appending and selecting a new version (or creating an adjacent image node) in one undoable transaction.
   * @param input - Target canvas/node and explicit pixel rectangle or aspect ratio with optional subject position.
   * @param origin - Authenticated person or Agent transaction origin.
   * @param signal - Optional cancellation signal.
   * @returns Committed canvas sequence, derived media identity, pixel size, and active version number.
   */
  cropImage?(input: CanvasCropImageInput, origin: CanvasOrigin, signal?: AbortSignal): Promise<CanvasCropImageResult>
  /**
   * @param input - Source node and full set of marks in normalized coordinates.
   * @param origin - Authenticated undo owner.
   * @param signal - Optional cancellation before committing the version.
   * @returns New image version and dimensions.
   */
  annotateImage?(input: CanvasAnnotateImageInput, origin: CanvasOrigin, signal?: AbortSignal): Promise<CanvasCropImageResult>
  /**
   * 原子插入整图，按文档、镜号和节点键重用映射。保留布局、成功输出及手改提示词，不启动流程或生成。
   * 指定 section 时找到或新建托管分区，只收纳本次新建的顶层节点和组，已有节点留在用户放置的位置。
   * @param id - Host 从会话或已认证的 UI 上下文确认的目标画布。
   * @param input - 已审阅计划。归属或目标不符、画布指纹过期、图无效或含阻塞项时拒绝整图，零写入。
   * @param origin - Host 指定的计划运行来源。
   * @returns 提交后的序号、逐镜映射、跳过与过期标记，以及保留的孤儿节点。无变更时沿用当前序号。
   */
  insertPlan?(id: CanvasId, input: InsertPlanInput, origin: PlanOrigin): InsertPlanResult
  /** Reverts one gesture or all writes from one Agent call or plan run. Empty stacks leave the sequence unchanged. */
  undo(id: CanvasId, scope: UndoScope): void
  /** Restores one gesture or all writes from one previously undone Agent call or plan run. */
  redo(id: CanvasId, scope: UndoScope): void
  /** Reports whether the Host still authorizes undo for one Agent call.
   * @param canvasId - canvas containing the recorded call.
   * @param callId - ID from the trusted Agent origin.
   * @param seq - Recorded write sequence. Only Host callers with an unambiguous call ID may omit it.
   * @returns the Host's current undo state.
   */
  canUndoAgentCall(canvasId: CanvasId, callId: AgentCallId, seq?: number): AgentUndoStatus
  /** Undoes only the Agent-originated update group associated with a recorded call.
   * @param canvasId - canvas containing the recorded call.
   * @param callId - ID from the trusted Agent origin.
   * @param seq - Recorded write sequence. Only Host callers with an unambiguous call ID may omit it.
   * @returns `undone` or the current state that prevents an undo.
   */
  undoAgentCall(canvasId: CanvasId, callId: AgentCallId, seq?: number): AgentUndoStatus
  /** Restores an undone call in its initiating Session and returns its current undo state.
   * @param canvasId - canvas containing the recorded call.
   * @param callId - ID from the trusted Agent origin.
   * @param seq - Recorded write sequence. Only Host callers with an unambiguous call ID may omit it.
   * @returns `available` when restored, or the current state preventing redo.
   */
  redoAgentCall(canvasId: CanvasId, callId: AgentCallId, seq?: number): AgentUndoStatus
  /** Returns a stable fingerprint of the current canvas content. */
  fingerprint(id: CanvasId): string
  /** Returns persisted changes after a sequence, excluding an optional origin. */
  describeChanges(id: CanvasId, sinceSeq: number, options?: ChangeOptions): readonly CanvasChange[]
}

/** CHN 所需的画布能力。尚未实现计划插入的 Host 不能用作计划应用目标。 */
export type PlanCanvasService = Required<Pick<CanvasService, 'insertPlan' | 'read' | 'fingerprint'>>

/** 一次画布编辑涉及的分组及成员，供流程服务检查运行状态。 */
export interface CanvasMembershipCheck {
  readonly canvasId: CanvasId
  readonly nodeIds: ReadonlySet<NodeId>
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * Checks whether changing group membership would affect a running workflow.
     * @mode bail
     * @param change - Canvas, groups and members affected by the edit.
     */
    'hua/canvas/membership-busy'(change: CanvasMembershipCheck): true | undefined
  }
  interface Context {
    /** Host-authoritative canvas data and operations. */
    canvas: CanvasService
  }
}
