/** Host contracts for canvas flow runs and their per-node state. */
import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { CanvasOrigin } from '@hua/canvas'
import type { ModelKey, SelectedOutput } from '@hua/contracts'
import type { GenTask, GenTasks } from '@hua/gen-tasks'
import { uuidv7, type CanvasId, type GenTaskId, type MediaObjectId, type NodeId } from '@hua/ids'
import type { Dependencies } from './dependencies.ts'

/** UUIDv7 for one invocation, shared by all its member nodes. */
export type FlowRunId = Branded<'HuaFlowRunId'>

/** @returns A fresh identifier for a flow invocation. */
export function newFlowRunId(): FlowRunId {
  return brandString<FlowRunId>(uuidv7())
}

/** Stable errors for callers and persisted member failures. */
export const HUA_FLOW_ERROR_CODES = [
  'HUA_FLOW_RUN_NOT_FOUND',
  'HUA_FLOW_TARGET_INVALID',
  'HUA_FLOW_CYCLE',
  'HUA_FLOW_CYCLE_DETECTED',
  'HUA_FLOW_NO_OUTPUT',
  'HUA_FLOW_TAIL_FRAME_FAILED',
  'HUA_FLOW_INPUT_CHANGED',
  'HUA_FLOW_INPUT_UNSUPPORTED',
  'HUA_FLOW_INPUT_LIMIT',
  'HUA_FLOW_TASK_FAILED',
  'HUA_FLOW_UPSTREAM_FAILED',
  'HUA_FLOW_STORAGE_FAILED',
] as const

/** A failure code suitable for routing a localized report. */
export type FlowErrorCode = typeof HUA_FLOW_ERROR_CODES[number]

/** Flow failure with the underlying exception kept off the public message. */
export class FlowError extends HarnessError {
  override readonly code: FlowErrorCode

  constructor(code: FlowErrorCode, options?: ErrorOptions) {
    super(code, code, options)
    this.name = 'FlowError'
    this.code = code
  }
}

/** Resolved draft and billing source for a single node, before a run is reserved. */
export type NodeTaskRequest = Pick<Parameters<GenTasks['create']>[0], 'draft' | 'source'>

/** A group target runs every generator inside it, including nested groups. */
export type FlowTarget = { readonly nodeId: NodeId } | { readonly groupId: NodeId }

/** 向下重跑传入本次调度的直接前驱运行。单独运行节点时省略，组内依赖由组计划确定。 */
export type FlowRunRequest =
  | { readonly nodeId: NodeId; readonly selectedServiceId?: GenTask['selectedServiceId']; readonly predecessorRuns?: readonly FlowRunId[] }
  | { readonly groupId: NodeId; readonly memberIds?: readonly NodeId[] }

/** An unknown generation outcome requires confirmation before retrying. */
export type FlowRunStatus = 'running' | 'succeeded' | 'failed' | 'cancelled' | 'unknown'

/** A member can wait for inputs or be skipped after an upstream failure. */
export type NodeRunStatus = FlowRunStatus | 'queued' | 'skipped'

/** One invocation with its original target and Unix millisecond timestamps. */
export interface FlowRun {
  readonly id: FlowRunId
  readonly canvasId: CanvasId
  readonly target: FlowTarget
  readonly origin: CanvasOrigin
  readonly status: FlowRunStatus
  readonly createdAt: number
  readonly updatedAt: number
  readonly settledAt?: number
}

/** Input change since the last successful generation, prioritizing uploads over a direct continuation. */
export type NodeStaleReason = 'upload' | 'continuation' | 'upstream'

/** Inputs known before task binding. A missing media ID denotes an unresolved slot. */
export interface PlannedGeneration {
  readonly selectedServiceId?: GenTask['selectedServiceId']
  readonly model?: ModelKey | undefined
  readonly params: Readonly<Record<string, string | number>>
  readonly media: readonly {
    readonly kind: 'image' | 'video' | 'audio'
    readonly role: 'reference' | 'first_frame' | 'last_frame' | 'input'
    readonly mediaObjectId?: MediaObjectId | undefined
  }[]
}

/** One member's state for the task idempotency key `<runId>:<nodeId>`. */
export interface NodeRunState {
  readonly runId: FlowRunId
  readonly nodeId: NodeId
  readonly status: NodeRunStatus
  /** Live freshness of the node's last success, independent of this attempt's execution status. */
  readonly stale?: boolean
  readonly staleReason?: NodeStaleReason
  readonly plannedInput?: PlannedGeneration
  readonly genTaskId?: GenTaskId
  readonly errorCode?: FlowErrorCode
  /** Safe diagnostic summary without provider payloads or credentials. */
  readonly errorDetail?: string
  readonly createdAt: number
  readonly updatedAt: number
  readonly startedAt?: number
  readonly settledAt?: number
}

/** Consistent snapshot of a run and all its members at a single commit. */
export interface FlowRunView extends FlowRun {
  readonly nodes: readonly NodeRunState[]
}

/** What the Host approved for one request. An Agent task on the cloud source carries the quote it was approved with. */
export type TaskAuthorization = Pick<Parameters<GenTasks['create']>[0], 'approvalDigest' | 'quote'>

/** Resolved generation request and the media used to prepare it. */
export interface NodeTaskInput {
  readonly request: NodeTaskRequest & TaskAuthorization
  readonly dependencies: Dependencies
  readonly continuation?: { readonly source: NodeId; readonly videoId: MediaObjectId }
}

/** 单个流程成员获批时的预算与可选模型参数快照；省略的模型与参数由 `Flows.run` 按当前画布快照固化。 */
export type FlowMemberApproval = Pick<GenTask['estimate'], 'amount' | 'currency' | 'spec' | 'cloud' | 'direct'> & {
  readonly metrics?: GenTask['estimate']['metrics']
  readonly model?: GenTask['draft']['model']
  readonly params?: Readonly<Record<string, unknown>>
}

/** flow_run 的逐成员预算与报价约束，包含尚在排队或等待派生输入的节点。 */
export interface FlowApproval {
  readonly estimates: ReadonlyMap<NodeId, FlowMemberApproval>
}

/** A single-node quote that must still match before a run is reserved. */
export interface NodeApproval {
  readonly input: NodeTaskInput
  readonly config: GenTask['config']
  readonly estimate: GenTask['estimate']
  readonly signal: AbortSignal
}

/** Host service shared by canvas controls and agent tools. */
export interface Flows {
  /**
   * Starts live input tracking for a canvas without reading or publishing run state.
   * @param canvasId - canvas to observe.
   */
  observe(canvasId: CanvasId): void
  /**
   * Starts a new, potentially billable invocation on every call.
   * @param canvasId - canvas containing the target.
   * @param target - runnable node or group, optionally restricted to an explicit nonempty member list.
   * @param origin - initiator assigned by the Host.
   * @param approval - Return the approved digest and any cloud quote for a final image request, or supply a prepared video quote or per-member flow estimates.
   * @returns The newly accepted run. Flow estimates are reserved even for deferred members.
   */
  run(canvasId: CanvasId, target: FlowRunRequest, origin: CanvasOrigin, approval?: FlowApproval | NodeApproval | ((request: NodeTaskRequest) => TaskAuthorization | undefined)): FlowRun
  /**
   * Requests cancellation of unfinished members. Repeated cancellation is safe.
   * @param runId - existing invocation.
   * @returns Resolves once cancellation is requested.
   */
  cancel(runId: FlowRunId): Promise<void>
  /**
   * @param runId - invocation to inspect.
   * @returns Its current snapshot.
   * @throws FlowError with HUA_FLOW_RUN_NOT_FOUND for an unknown ID.
   */
  status(runId: FlowRunId): FlowRunView
  /**
   * @param canvasId - 运行所属画布。
   * @returns 仍在执行的所有运行，包括节点被后续运行覆盖的组。
   */
  activeRuns(canvasId: CanvasId): readonly FlowRunView[]
  /**
   * @param canvasId - canvas containing the node.
   * @param nodeId - member to inspect.
   * @returns State in its most recently started run, or undefined before first use.
   */
  nodeState(canvasId: CanvasId, nodeId: NodeId): NodeRunState | undefined
  /**
   * @param canvasId - canvas containing the node.
   * @param nodeId - source of downstream inputs.
   * @returns The selected item alone, otherwise all items of the last completed success, or undefined.
   */
  effectiveOutput(canvasId: CanvasId, nodeId: NodeId): MediaObjectId[] | undefined
  /**
   * Pins one successful output for display and downstream inputs until explicitly cleared.
   * @param canvasId - canvas containing the node.
   * @param nodeId - image or video generation node.
   * @param selected - task and zero-based item index, or null to follow the latest success.
   * @param origin - initiator assigned by the Host.
   * @throws FlowError if the node or requested output is unavailable.
   */
  selectOutput(canvasId: CanvasId, nodeId: NodeId, selected: SelectedOutput | null, origin: CanvasOrigin): void
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Canvas workflow execution and output selection. */
    flows: Flows
  }

  interface Events {
    /**
     * 运行或所属任务收到停止请求。下游调度立即停止，已提交节点仍可结算。
     * @mode emit
     * @param view - 收到停止请求的运行快照，可为已完成的下游起点。
     * @param related - 调度器同步加入同一条链仍活跃的运行 ID，禁止它们发起新提交。
     */
    'hua/canvas/run-cancel-requested'(view: FlowRunView, related: Set<FlowRunId>): void
    /**
     * A run was created, its execution changed, or a member’s output freshness changed.
     * @mode emit
     * @param view - committed snapshot including member states.
     */
    'hua/canvas/run-state'(view: FlowRunView): void
  }
}
