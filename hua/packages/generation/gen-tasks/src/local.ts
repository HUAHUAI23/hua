/** TSK 本地执行接口。清单、文件和媒体引用由执行器所属模块管理。 */
import type { Branded } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { JobId } from '@deepseek-ai/dsh-jobs'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { CanvasIdSchema, ProjectIdSchema, type TaskInitiator } from '@hua/contracts'
import type { SqliteSession } from '@hua/db'
import type { CanvasId, MediaObjectId, ProjectId } from '@hua/ids'

/** project_id 保留原项目 UUID，独立画布另用带前缀的键，两个 ID 空间互不相交。 */
export type LocalTaskScope = ProjectId | `canvas:${CanvasId}`

/**
 * @param value - 本地队列或合成表中的归属键。
 * @returns 经校验的项目或独立画布键。
 */
export function parseLocalTaskScope(value: unknown): LocalTaskScope {
  return typeof value === 'string' && value.startsWith('canvas:')
    ? `canvas:${CanvasIdSchema.parse(value.slice(7))}`
    : ProjectIdSchema.parse(value)
}

/**
 * @param scope - 本地任务归属键。
 * @returns 项目键保持原值，独立画布键解析为画布 ID。
 */
export function localTaskOwner(scope: LocalTaskScope) {
  return !scope.startsWith('canvas:')
    ? { kind: 'project' as const, id: ProjectIdSchema.parse(scope) }
    : { kind: 'canvas' as const, id: CanvasIdSchema.parse(scope.slice(7)) }
}

/** TSK 为 compose 分配的 UUIDv7，与 CMP 的 ComposeTaskId 共用品牌。 */
export type LocalTaskId = Branded<'HuaComposeTaskId'>

/** 提交键在项目或独立画布内唯一。inputDigest 由 CMP 对规范化清单计算。 */
export interface LocalTaskRequest {
  readonly kind: 'compose'
  readonly projectId: LocalTaskScope
  readonly initiator: TaskInitiator
  readonly idempotencyKey: string
  readonly inputDigest: string
}

/** 当前阶段的片段数或步骤数。 */
export interface LocalTaskProgress {
  readonly stage: 'check' | 'transcode' | 'join' | 'mix' | 'subtitle' | 'mux' | 'import'
  readonly completed: number
  readonly total: number
}

/** 仅公开稳定错误码和失败位置。 */
export interface LocalTaskFailure {
  readonly code: `HUA_COMPOSE_${string}`
  readonly stage: LocalTaskProgress['stage']
  readonly itemIndex?: number
}

/** 执行器释放资源后提交的终态候选。 */
export type LocalTaskOutcome =
  | { readonly status: 'succeeded'; readonly outputMediaId: MediaObjectId }
  | { readonly status: 'failed'; readonly error: LocalTaskFailure }
  | { readonly status: 'cancelled' }

interface LocalTaskSnapshot extends LocalTaskRequest {
  readonly taskId: LocalTaskId
  readonly statusVersion: number
  readonly generation: number
  readonly cancelRequested: boolean
  readonly progress: LocalTaskProgress
}

/** 可通过 get/list 补读的已提交快照。 */
export type LocalTask = LocalTaskSnapshot & ({ readonly status: 'queued' | 'running' } | LocalTaskOutcome)

/** 开工时绑定代次。旧执行器无法为后续代次提交进度或结果。 */
export interface LocalTaskExecution {
  readonly projectId: LocalTaskScope
  readonly taskId: LocalTaskId
  readonly generation: number
  readonly signal: AbortSignal
  /**
   * @param progress - 当前阶段已完成的工作量。失去执行权时抛出 HUA_TASK_STATE_CONFLICT。
   */
  reportProgress(progress: LocalTaskProgress): void
}

/** 由 CMP 注册，执行期间不占用数据库写事务。 */
export interface LocalTaskExecutor {
  /**
   * @param execution - 本次认领的执行上下文。
   * @returns 释放资源后的结果，最终状态由 TSK 在事务中裁决。
   */
  run(execution: LocalTaskExecution): Promise<LocalTaskOutcome>
  /**
   * 在终态事务中同步更新引用，含排队取消。抛错时回滚，不发布终态。
   * @param db - 当前写事务。
   * @param task - 已核对执行代次和取消请求的终态。
   */
  onSettled?(db: SqliteSession, task: LocalTaskSnapshot & LocalTaskOutcome): void
}

/** 本地队列操作失败，区别于执行器返回的业务错误。 */
export class LocalTaskError extends HarnessError {
  constructor(override readonly code: 'HUA_TASK_NOT_FOUND' | 'HUA_TASK_KEY_CONFLICT' | 'HUA_TASK_OWNER_MISMATCH' | 'HUA_TASK_STATE_CONFLICT' | 'HUA_TASK_INVALID_INPUT') {
    super(code, code)
  }
}

/** Host 本地任务服务。跨项目访问与任务不存在均报 HUA_TASK_NOT_FOUND。 */
export interface LocalTasks {
  /**
   * @param kind - 本地任务种类，同一时刻只允许一个执行器。
   * @param executor - 执行与终态事务回调。
   * @returns 供 ctx.effect 释放注册的函数。
   */
  registerExecutor(kind: LocalTaskRequest['kind'], executor: LocalTaskExecutor): () => void
  /**
   * 预检前查询。相同发起者和清单返回原任务，冲突报 HUA_TASK_KEY_CONFLICT。
   * @param request - 本次提交的标识与清单摘要。
   * @returns 既有任务或 undefined。
   */
  findByKey(request: LocalTaskRequest): LocalTask | undefined
  /**
   * @param request - 已预检的提交。
   * @param write - 仅首次入队时在同一事务内同步写清单和输入引用，失败回滚。
   * @returns 提交后的排队快照，重放时返回原任务现状。
   */
  enqueue(request: LocalTaskRequest, write: (db: SqliteSession, taskId: LocalTaskId) => void): LocalTask
  /**
   * @param projectId - 所属项目或独立画布。
   * @param taskId - 任务 ID。
   * @returns 当前快照。
   */
  get(projectId: LocalTaskScope, taskId: LocalTaskId): LocalTask
  /**
   * @param taskId - 已提交任务的 ID。
   * @param sessionId - 发起工具调用的真实会话。
   * @returns 该会话所提交任务的原项目或独立画布，任务不存在或属于其他发起者时返回 undefined。
   */
  projectForSession(taskId: LocalTaskId, sessionId: SessionId): LocalTaskScope | undefined
  /**
   * @param projectId - 所属项目或独立画布。
   * @param limit - 条数，1–20。
   * @returns 按创建时间、任务 ID 倒序排列的快照。
   */
  list(projectId: LocalTaskScope, limit: number): readonly LocalTask[]
  /**
   * @param projectId - 所属项目或独立画布。
   * @param taskId - 任务 ID。
   * @returns 排队时直接取消，执行中请求中止并等待执行器释放资源后结算。已提交的终态不变。
   */
  cancel(projectId: LocalTaskScope, taskId: LocalTaskId): Promise<LocalTask>
  /**
   * @param projectId - 所属项目或独立画布。
   * @param taskId - 任务 ID。
   * @param owner - 原发起 Agent 的 Session，个人任务拒绝绑定。
   * @returns 本进程的监视 Job，重复绑定复用活跃 Job。
   */
  attachJob(projectId: LocalTaskScope, taskId: LocalTaskId, owner: SessionId): JobId
}

type EventFields = Pick<LocalTask, 'kind' | 'projectId' | 'taskId' | 'statusVersion'>

/** 提交后的排队、开工和阶段进度。 */
export type LocalTaskUpdated = EventFields & { readonly status: 'queued' | 'running'; readonly progress: LocalTaskProgress }
/** 每次终态提交只发一次，结果与错误互斥。 */
export type LocalTaskSettled = EventFields & Pick<LocalTask, 'progress' | 'initiator'> & LocalTaskOutcome
/** 启动对账完成后可用的版本与代次。 */
export type LocalTaskRecovered = EventFields & Pick<LocalTask, 'status' | 'generation'>

declare module '@deepseek-ai/dsh-jobs' {
  interface JobKindMap {
    'hua-compose': 'hua-compose'
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 不经生成草稿和厂商连接的本地任务。 */
    localTasks: LocalTasks
  }
  interface Events {
    /**
     * A local task entered the queue, started running, or reported progress.
     * @mode emit
     * @param event - Committed status, version, and progress for the current stage.
     */
    'hua/task/local-updated'(event: LocalTaskUpdated): void
    /**
     * A local task committed its final status after success, failure, or cancellation.
     * @mode emit
     * @param event - Task initiator, final progress, and outcome.
     */
    'hua/task/local-settled'(event: LocalTaskSettled): void
    /**
     * Startup reconciliation completed for a local task.
     * @mode emit
     * @param event - Reconciled status, execution generation, and status version.
     */
    'hua/task/local-recovered'(event: LocalTaskRecovered): void
  }
}
