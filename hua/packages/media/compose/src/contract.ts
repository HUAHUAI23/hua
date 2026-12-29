/** Host 端成片合成服务，供工具和工作台共用。 */
import type { LocalTaskScope } from '@hua/gen-tasks'
import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { TaskInitiator } from '@hua/contracts'
import { UUID_V7_PATTERN, type MediaObjectId } from '@hua/ids'
import { z } from 'zod'
import type { EditList } from './edl.ts'

/** 由 TSK 分配的本地成片任务 ID。 */
export type ComposeTaskId = Branded<'HuaComposeTaskId'>

/** 从外部输入读取小写 UUIDv7。 */
export const ComposeTaskIdSchema = z.string().regex(UUID_V7_PATTERN).transform(id => brandString<ComposeTaskId>(id))

/** 成片任务进度和故障定位共用的阶段。 */
export type Stage = 'check' | 'transcode' | 'join' | 'mix' | 'subtitle' | 'mux' | 'import'

/** CMP §8 的稳定错误码，供调用方区分修复与重试操作。 */
export const HUA_COMPOSE_ERROR_CODES = [
  'HUA_COMPOSE_INVALID_EDL', 'HUA_COMPOSE_MEDIA_UNAVAILABLE',
  'HUA_COMPOSE_NOT_FOUND', 'HUA_COMPOSE_KEY_CONFLICT',
  'HUA_COMPOSE_UNSUPPORTED', 'HUA_COMPOSE_NO_SPACE',
  'HUA_COMPOSE_TIMEOUT', 'HUA_COMPOSE_RENDER_FAILED', 'HUA_COMPOSE_INVALID_OUTPUT',
  'HUA_COMPOSE_IMPORT_FAILED', 'HUA_COMPOSE_PERSISTENCE_FAILED',
  'HUA_COMPOSE_INTERRUPTED', 'HUA_COMPOSE_EXPORT_FAILED',
] as const

/** 服务异常与任务摘要共用的失败分类。 */
export type ComposeErrorCode = typeof HUA_COMPOSE_ERROR_CODES[number]

/** 源错误仅供 Host 诊断，条目索引从 0 开始。 */
export class ComposeError extends HarnessError {
  readonly stage: Stage | undefined
  readonly itemIndex: number | undefined
  readonly section: 'clips' | 'tracks' | undefined

  constructor(override readonly code: ComposeErrorCode, options?: ErrorOptions & { stage?: Stage; itemIndex?: number; section?: 'clips' | 'tracks' }) {
    super(code, code, options)
    this.stage = options?.stage
    this.itemIndex = options?.itemIndex
    this.section = options?.section
  }
}

/** 指定版本的任务快照。成功时返回媒体 ID，失败时只公开错误码与位置。 */
export interface ComposeView {
  readonly taskId: ComposeTaskId
  readonly status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'
  readonly statusVersion: number
  readonly durationMs: number
  readonly progress: { readonly stage: Stage; readonly completed: number; readonly total: number }
  readonly outputMediaId?: MediaObjectId
  readonly error?: { readonly code: ComposeErrorCode; readonly stage: Stage; readonly itemIndex?: number }
}

/** 项目或独立画布内的成片合成任务。单项缺失与跨项目访问均报 HUA_COMPOSE_NOT_FOUND。 */
export interface Compose {
  /**
   * 检查清单、素材可读性、编码能力与空间，不预留资源。
   * @param projectId - 当前项目或独立画布。
   * @param edl - EDL v1 合成清单。
   * @returns 扣除叠化后的时长与所需字节数。
   */
  validate(projectId: LocalTaskScope, edl: EditList): Promise<{ durationMs: number; requiredBytes: number }>
  /**
   * 先查项目内提交键，新请求通过预检后原子入队。异参重放报 HUA_COMPOSE_KEY_CONFLICT。
   * @param projectId - 当前项目或独立画布。
   * @param edl - EDL v1 合成清单。
   * @param initiator - 用户或 Agent 的工具调用。
   * @param idempotencyKey - 用户提交的 UUID 或 Agent 的 sessionId:callId。
   * @returns 新任务的排队快照，或相同发起者与清单已提交的任务现状。
   */
  create(projectId: LocalTaskScope, edl: EditList, initiator: TaskInitiator, idempotencyKey: string): Promise<ComposeView>
  /**
   * @param projectId - 当前项目或独立画布。
   * @param taskId - 本地任务 ID。
   * @returns 任务当前快照。
   */
  get(projectId: LocalTaskScope, taskId: ComposeTaskId): ComposeView
  /**
   * 读取指定任务入队时保存的合成清单；任务不存在或不属于该项目时报 HUA_COMPOSE_NOT_FOUND。
   * @param projectId - 当前项目或独立画布。
   * @param taskId - 本地任务 ID。
   * @returns 任务固定的不可变 EDL 副本。
   */
  edl(projectId: LocalTaskScope, taskId: ComposeTaskId): EditList
  /**
   * @param projectId - 当前项目或独立画布。
   * @param limit - 返回条数，1–20。
   * @returns 按创建时间、任务 ID 依次倒序排列的快照。
   */
  list(projectId: LocalTaskScope, limit: number): readonly ComposeView[]
  /**
   * 请求取消，已提交的终态保持不变。
   * @param projectId - 当前项目或独立画布。
   * @param taskId - 本地任务 ID。
   * @returns 请求后的当前快照，运行中的任务须等资源释放后才结算。
   */
  cancel(projectId: LocalTaskScope, taskId: ComposeTaskId): Promise<ComposeView>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 本机成片合成服务。 */
    compose: Compose
  }
}
