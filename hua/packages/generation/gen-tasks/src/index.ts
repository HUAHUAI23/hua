import { setTimeout as delay } from 'node:timers/promises'
import { ReadableStream } from 'node:stream/web'
import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import Schema from '@deepseek-ai/schemastery'
import { Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { JobHandle, JobHooks, JobId, JobOutcome, JobSpec } from '@deepseek-ai/dsh-jobs'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { CostEstimate, GenerationTaskDraft, GenerationService, ValidatedGeneration, ConnectionRoute } from '@hua/generation'
import { GenerationTaskDraftSchema, GenerationError, InputMediaError, RetryableSubmissionRejection, HUA_GEN_ERROR_CODES, quoteExpired, quoteStillValid } from '@hua/generation'
import type { GenerationRouteResolver, ResolvedRoute } from '@hua/generation-route'
import { ReviewError, type PreparedReview, type TaskMediaReview, type VideoRelay } from '@hua/media-review'
import { ConnectionRecordSchema, endpointIssue, type ConnectionRecord } from '@hua/connections'

import { type ConnectionId, type GenTaskId, newGenTaskId, uuidv7 } from '@hua/ids'
import { CLOUD_CREDIT_CURRENCY, ConnectionIdSchema, GenTaskIdSchema, MediaObjectIdSchema, TaskInitiatorSchema, TaskOriginSchema, GenTaskStatusSchema, type TaskOrigin, type GenTaskStatus } from '@hua/contracts'
import type { MediaObjectId } from '@hua/ids'
import {
  ProviderCallerError,
  type ConnectionSource,
  type ModelCaller,
  type ProviderCallContext,
  type ProviderOutput,
  type ProviderPoll,
  type ProviderStart,
  type ProviderTask,
} from '@hua/provider-callers'
import { consumeTaskRestore, type HuaDb, type SqliteSession } from '@hua/db'
import { registerRestartProbe } from '@hua/restart-guard'
import { MediaError, type ImportOptions, type MediaOwnerScope, type MediaStoreHost } from '@hua/media-store'
import { canvasProject, type CanvasService } from '@hua/canvas'
import { GEN_TASK_MIGRATIONS } from './schema.ts'
import { deriveCloudTaskDisplayPhase, checkCloudTaskBinding, type CloudTaskBinding } from './cloud-recovery.ts'
import { canReadInput, cloudInputPreparer, prepareMedia } from './media.ts'
import { Receipts, type DeliveryReceipts } from './receipts.ts'

export type { DeliveryLease, DeliveryReceipts, TaskNotice } from './receipts.ts'
export * from './cloud-recovery.ts'
export { canvasReferencesMedia } from './media.ts'
export * from './local.ts'
export * from './local-fake.ts'
export * from './local-persistent.ts'
import { LOCAL_TASK_MIGRATIONS } from './schema.ts'
import { createPersistentLocalTasks } from './local-persistent.ts'
export { GEN_TASK_MIGRATIONS, LOCAL_TASK_MIGRATIONS } from './schema.ts'

/** Stable errors exposed by the generation-task service. */
export const HUA_TASK_ERROR_CODES = [
  'HUA_TASK_MEDIA_REVIEW_FAILED', 'HUA_TASK_APPROVAL_REQUIRED', 'HUA_TASK_INVALID_INPUT', 'HUA_TASK_NOT_FOUND', 'HUA_TASK_STATE_CONFLICT',
  'HUA_TASK_SUBMISSION_UNKNOWN', 'HUA_TASK_DOWNLOAD_FAILED', 'HUA_TASK_RESULT_EXPIRED',
  'HUA_TASK_DEADLINE_EXCEEDED', 'HUA_TASK_ROUTE_UNAVAILABLE', 'HUA_TASK_OWNER_MISMATCH', 'HUA_TASK_CANCELLED', 'HUA_TASK_CANCEL_UNCONFIRMED', 'HUA_TASK_PERSISTENCE_FAILED',
] as const

/** Stable generation-task error code. */
export type GenTaskErrorCode = typeof HUA_TASK_ERROR_CODES[number]

/** Structured failure with a stable code safe for persistence and UI routing. */
export class GenTaskError extends HarnessError {
  override readonly code: GenTaskErrorCode
  constructor(code: GenTaskErrorCode, options?: ErrorOptions) {
    super(code, code, options)
    this.name = 'GenTaskError'
    this.code = code
  }
}

/** Persisted media resource attached to one task result. */
export interface GenTaskResource {
  readonly role: string
  readonly slot: string
  readonly mediaId: MediaObjectId
  readonly ordinal: number
}

/** Account-safe presentation data. Revision orders updates within one durable status version. */
export interface CloudTaskDisplay {
  readonly revision: number
  readonly phase: ReturnType<typeof deriveCloudTaskDisplayPhase> | 'expired' | 'download_failed'
  readonly pause?: NonNullable<ReturnType<typeof checkCloudTaskBinding>>
}

/** 生成插件停用时的任务暂停状态。`revision` 为同一状态版本内的更新排序。 */
export interface ModelTaskDisplay {
  readonly revision: number
  /** 为真时任务已暂停，重新启用插件后继续。为假表示已恢复。 */
  readonly unavailable: boolean
  /** 排队期间已备案的不同素材数与总数。 */
  readonly review?: { ready: number; total: number }
}

type AgentInitiator = Extract<TaskOrigin['initiator'], { author: 'agent' }>

interface RetryOptions {
  readonly confirmUnknown?: boolean
  readonly downloadOnly?: boolean
  /** 重新生成时由助手提供。界面重试使用原任务审批，恢复下载沿用已提交尝试。 */
  readonly approval?: {
    readonly initiator: AgentInitiator
    readonly estimate: CostEstimate
    readonly digest: string
  }
}

/** Safe task projection. Credentials, submission tokens and provider response bodies are omitted. */
export interface GenTask {
  readonly id: GenTaskId
  readonly origin: TaskOrigin
  /** 本次重试的审批会话与调用。任务归属和写回仍沿用 origin。 */
  readonly retryInitiator?: AgentInitiator
  readonly idempotencyKey: string
  readonly model: string
  readonly draft: GenerationTaskDraft
  readonly config: Readonly<Record<string, unknown>>
  readonly source: ConnectionSource
  /** 用户确认的服务。未确认时按原规则自动选线。 */
  readonly selectedServiceId?: ConnectionId
  /** 提交时保存的服务名，后续改名或移除服务不影响历史。 */
  readonly serviceName?: string
  readonly connectionId?: string
  readonly providerTaskId?: string
  /** 仅当前尝试被明确整单拒绝，或轮询原任务确认失败且无产物时为真。 */
  readonly providerFailureConfirmed?: boolean
  readonly status: GenTaskStatus
  readonly statusVersion: number
  readonly attempt: number
  readonly errorCode?: string
  readonly errorDetail?: string
  readonly nextPollAt?: number
  /** Durable cloud cancellation intent for this attempt, independent of gateway confirmation. */
  readonly cancelRequestedAt?: number
  /** Last in-flight gateway receipt reports an unresolved billing or provider outcome. */
  readonly reconciling?: boolean
  readonly cloudDisplay?: CloudTaskDisplay
  /** 仅本次运行中因插件停用暂停过的未结束任务有此字段。 */
  readonly modelDisplay?: ModelTaskDisplay
  readonly deadlineAt: number
  readonly estimate: CostEstimate
  /** Amount reported by the provider on a successful receipt. An estimate is never substituted. */
  readonly actualAmount?: number
  readonly createdAt: number
  readonly updatedAt: number
  readonly settledAt?: number
  readonly resources: readonly GenTaskResource[]
}

/** Criteria for the local task list. */
export interface GenTaskFilter {
  readonly origin?: TaskOrigin
  /** 匹配首次提交或任一次已入队的助手重试，包括未选到连接的重试。 */
  readonly acceptedCall?: AgentInitiator
  readonly statuses?: readonly GenTaskStatus[]
  readonly errorCode?: string
  /** 只返回排在该任务之后的更早任务，用于逐页读取历史。 */
  readonly before?: Pick<GenTask, 'id' | 'createdAt'>
  readonly limit?: number
}

/** 一个将要停用的生成厂商注册的内容。 */
export interface RemovedVendor {
  readonly id: string
  /** 随插件一起移除的模型。 */
  readonly modelKeys: ReadonlySet<string>
  /** 模型与中转渠道的全部键。 */
  readonly keys: ReadonlySet<string>
}

/** A read-only lookup returns the original receipt or no conclusive match. It must never start a task. */
export interface TaskCaller extends ModelCaller {
  readonly queryByToken?: (task: ProviderTask, context: ProviderCallContext & { readonly submissionToken: string }) => Promise<ProviderStart | undefined>
}

/** Services owned by the Host composition that TSK consumes. */
export interface GenTaskDependencies {
  readonly database: HuaDb
  readonly validate: GenerationService['validate']
  readonly estimate: (task: ValidatedGeneration) => CostEstimate
  readonly quoteCloud: (task: ValidatedGeneration, signal: AbortSignal) => Promise<CostEstimate>
  readonly mediaReview?: TaskMediaReview | undefined
  readonly waitForMediaReview?: (signal: AbortSignal) => Promise<void>
  readonly candidates?: (request: { kind: ValidatedGeneration['kind']; model: string; source: ConnectionSource }) => readonly ConnectionRecord[]
  readonly selectConnection: (request: {
    kind: ValidatedGeneration['kind']; model: string; source: ConnectionSource
    excludedConnectionIds?: readonly ConnectionId[]; allowedConnectionIds?: readonly ConnectionId[]
    selectedServiceId?: ConnectionId
  }) => ConnectionRecord
  readonly reportConnectionSuccess: (selection: ConnectionRecord) => void
  readonly reportConnectionFailure: (selection: ConnectionRecord, errorCode: GenerationError['code']) => void
  readonly releaseConnection: (selection: ConnectionRecord) => void
  readonly listConnections: (kind: ValidatedGeneration['kind']) => readonly ConnectionRecord[]
  /** 当前插件仍提供该连接绑定的模型和格式。 */
  readonly channelAvailable?: (connection: ConnectionRecord, model: string) => boolean
  /** Online identity only. Absent in profiles without an authenticated cloud gateway. */
  readonly currentCloudBinding?: () => CloudTaskBinding | null
  readonly resolveRoute: GenerationRouteResolver['resolve']
  /** 插件路由在调用厂商前同步触发 beforeStart。 */
  readonly submit: (task: ValidatedGeneration, route: ConnectionRoute) => Promise<ProviderStart>
  readonly resolveCaller: (format: string, model: ValidatedGeneration['model']) => TaskCaller
  /** 用注册的模型类型生成后台任务名称，模型下架不影响已提交任务的监控。 */
  readonly modelKind?: (key: string) => ValidatedGeneration['kind'] | undefined
  readonly startJob: (spec: JobSpec) => JobId
  readonly canvas?: () => Pick<CanvasService, 'get' | 'read'> | undefined
  readonly mediaStore: MediaStoreHost
  readonly emit?: (event: 'hua/task/updated' | 'hua/task/settled' | 'hua/task/cancel-requested', task: GenTask, previousStatus?: GenTaskStatus) => void
  readonly callFinished?: (event: GenerationCallFinishedEvent) => void
  readonly recovered?: (id: GenTaskId, status: GenTaskStatus) => void
  readonly now?: () => number
  readonly createToken?: () => string
  readonly config?: Partial<Config>
}

/** A provider start, poll or cancellation completed with safe attribution and optional reference price. */
export interface GenerationCallFinishedEvent {
  readonly callRef: string
  readonly operation: 'start' | 'poll' | 'cancel'
  readonly sessionId?: SessionId
  readonly taskId: GenTaskId
  readonly connectionId: ConnectionId
  readonly source: ConnectionSource
  readonly modelKey: string
  readonly currency?: string
  readonly metric: string
  readonly quantity: number
  readonly costRef?: number
  readonly latencyMs: number
  readonly outcome: 'succeeded' | 'failed' | 'cancelled' | 'unknown'
  readonly createdAt: number
}

/**
 * @param draft - Original request, including omitted model defaults.
 * @param validated - Resolved model parameters and caller configuration.
 * @param estimate - Full quote shown for approval.
 * @param source - Billing source selected for submission.
 * @param selectedServiceId - 本次确认的服务，自动选线时省略。
 * @returns The same digest for approval, persistence and provider dispatch.
 */
export function taskApprovalDigest(draft: GenerationTaskDraft, validated: ValidatedGeneration, estimate: CostEstimate, source: ConnectionSource, selectedServiceId?: ConnectionId): string {
  return createHash('sha256').update(JSON.stringify({ draft, validated, estimate, source, selectedServiceId })).digest('hex')
}

function matchesService(task: GenTask, record: ConnectionRecord): boolean {
  return task.selectedServiceId === undefined || (record.serviceId ?? record.id) === task.selectedServiceId
}

/** Persistent generation task operations implemented by the Host. */
export interface GenTasks {
  /** 按指定的毫秒租期操作生成和本地任务的通知收据。 */
  deliveryReceipts(leaseMs: number): DeliveryReceipts
  create(input: {
    readonly draft: GenerationTaskDraft
    readonly origin: TaskOrigin
    readonly source: ConnectionSource
    readonly idempotencyKey: string
    /** 预览时确认的服务，约束备案、提交和重试。 */
    readonly selectedServiceId?: ConnectionId
    /** 本次调度直接依赖的生成任务。独立任务省略，重试沿用入队时的依赖。 */
    readonly upstreamTaskIds?: readonly GenTaskId[]
    readonly approvalDigest?: string
    /** Approved cloud quote from `ctx.generation.quote`. Required for Agent tasks on the cloud source and rejected for BYOK. */
    readonly quote?: CostEstimate
  }): GenTask
  get(id: GenTaskId): GenTask | undefined
  list(filter?: GenTaskFilter): readonly GenTask[]
  /**
   * 读取会话的生成记录。关闭启动恢复的 Host 只接管这些会话在启动时遗留的自备密钥任务，每次尝试至多接管一次。
   * @param sessions - 本次要查看或继续的会话，包括关联的子会话。
   * @param mode - observe 只查看，recover 在有凭据时接管未完成的自备密钥任务。
   * @returns 按创建顺序排列的任务快照，重试以本次发起人为准。
   */
  resumeSessions(sessions: readonly SessionId[], mode: 'observe' | 'recover'): readonly GenTask[]
  retry(id: GenTaskId, options?: RetryOptions): GenTask
  /**
   * Prevent new submissions without interrupting receipt reconciliation.
   * @param db - The caller's cancellation transaction.
   * @param idempotencyKey - Identifies the task even before the caller has bound its ID.
   */
  blockSubmission(db: SqliteSession, idempotencyKey: string): void
  /** Cloud cancellation requires confirmation. Only unsupported BYOK cancellation stops polling locally. */
  cancel(id: GenTaskId): Promise<void>
  /** Monitor a task for its initiating Session. Only an explicit kill requests task cancellation. */
  attachJob(id: GenTaskId, owner: SessionId): JobId
  /**
   * 判断停用厂商插件是否会新暂停一个任务，依据任务实际走的连接、备案占用和其他可用渠道。
   * @param task - 任务快照。
   * @param vendors - 同时停用的厂商。
   * @returns 已暂停、已结束和还有其他渠道可走的任务返回 false。
   */
  pausedByRemoval(task: GenTask, vendors: readonly RemovedVendor[]): boolean
}

const delayMs = Schema.natural().min(1).max(2_147_483_647)

/** Host scheduling limits. All delays are milliseconds. */
export const Config = Schema.object({
  /** 是否接管上次退出前的全部未完成任务。关闭后可显式继续指定会话。 */
  recoverOnStartup: Schema.boolean().default(true),
  /** Concurrent poll requests across all connections, excluding backoff and download time. */
  globalConcurrency: Schema.natural().min(1).max(Number.MAX_SAFE_INTEGER).default(4),
  /** Concurrent poll requests on one bound connection. */
  perConnectionConcurrency: Schema.natural().min(1).max(Number.MAX_SAFE_INTEGER).default(2),
  /** 真人备案准备和参考视频中转各自的时限。 */
  preparationDeadlineMs: delayMs.default(1_800_000),
  defaultDeadlineMs: delayMs.default(900_000),
  downloadRetryLimit: Schema.natural().max(Number.MAX_SAFE_INTEGER).default(3),
  pollBackoffMs: Schema.array(Schema.natural().min(1).max(2_147_483_647)).min(1).default([2000, 4000, 8000, 16000, 30000]),
})
export type Config = ReturnType<typeof Config>

/** Admit the oldest eligible poll without blocking other connections behind a full one. */
class PollSlots {
  readonly #counts = new Map<ConnectionId, { active: number }>()
  readonly #waiting = new Set<() => boolean>()
  #active = 0

  constructor(private readonly config: Config) {}

  acquire(id: ConnectionId, signal: AbortSignal): Promise<(() => void) | undefined> {
    return new Promise(resolve => {
      const cancel = () => {
        this.#waiting.delete(admit)
        resolve(undefined)
      }
      const admit = () => {
        const connection = this.#counts.get(id) ?? { active: 0 }
        if (this.#active >= this.config.globalConcurrency || connection.active >= this.config.perConnectionConcurrency) return false
        this.#waiting.delete(admit)
        signal.removeEventListener('abort', cancel)
        this.#active++
        connection.active++
        this.#counts.set(id, connection)
        // A caller can settle long after its attempt expired. Release its slot only once.
        let released = false
        const release = () => {
          if (released) return
          released = true
          signal.removeEventListener('abort', release)
          this.#active--
          connection.active--
          if (!connection.active) this.#counts.delete(id)
          for (const next of this.#waiting) if (next()) break
        }
        signal.addEventListener('abort', release, { once: true })
        resolve(release)
        return true
      }
      if (!admit()) {
        this.#waiting.add(admit)
        signal.addEventListener('abort', cancel, { once: true })
      }
    })
  }
}

type ReviewDraft = GenerationTaskDraft | ReturnType<typeof GenerationTaskDraftSchema.parse>

function needsVideoRelay(task: GenTask, validated: ValidatedGeneration) {
  return validated.kind === 'video' && validated.media.some(input => input.kind === 'video') && relaySource(task)
}

/** 排队任务没有校验结果时，按提交内容判断是否需要中转。 */
function needsDraftVideoRelay(task: GenTask) {
  return task.model.startsWith('video/') && !!task.draft.media?.some(input => input.kind === 'video') && relaySource(task)
}

function relaySource(task: GenTask) {
  return process.env.HUA_MODEL_MODE === 'real' && task.source === 'byok'
}

interface Attempt {
  readonly token: string
  readonly videos?: Pick<VideoRelay, 'current'> & { put(id: MediaObjectId, signal: AbortSignal): Promise<string> }
  readonly cleanupVideos?: () => void
  /** 未发送就退回队列时恢复原期限。 */
  readonly queuedDeadlineAt: number
  readonly connection: ConnectionRecord
  readonly selection?: ConnectionRecord
  readonly validated: ValidatedGeneration
  readonly controller: AbortController
  deadline: ReturnType<typeof setTimeout>
  submission: 'unsent' | 'sent' | 'recovering'
  cancellation?: Promise<void>
  cancelAfterPollAt?: number
  reconciling?: boolean
}

interface TransitionFields {
  readonly errorCode?: string | null
  readonly errorDetail?: string
  readonly providerTaskId?: string
  readonly providerFailureConfirmed?: 1
  readonly usageJson?: string
  readonly nextPollAt?: number
  readonly providerResultJson?: string | null
}

const TASK_OWNER_ROLE = 'result'

// 选线失败不会产生厂商尝试。按入队时写入的调用记录去重。
const acceptedCallClause = `(
  (json_extract(origin_json,'$.initiator.sessionId') = ? AND json_extract(origin_json,'$.initiator.callId') = ?)
  OR EXISTS (SELECT 1 FROM json_each(retry_calls_json)
    WHERE json_extract(value,'$.sessionId') = ? AND json_extract(value,'$.callId') = ?)
)`

function callParameters({ sessionId, callId }: AgentInitiator) {
  return [sessionId, callId, sessionId, callId]
}

// 只沿本次派发时的依赖查找，画布编辑和同节点的其他运行不改变停止范围。
function submissionBlocked(db: SqliteSession, ids: readonly GenTaskId[]): boolean {
  return !!db.get(`WITH RECURSIVE required(id) AS (
    SELECT value FROM json_each(?)
    UNION
    SELECT parent.value FROM required r JOIN gen_tasks t ON t.id=r.id, json_each(t.upstream_task_ids_json) parent
  )
  SELECT 1 FROM required r LEFT JOIN gen_tasks t ON t.id=r.id
  WHERE t.id IS NULL OR t.submission_blocked=1 LIMIT 1`, [JSON.stringify(ids)])
}

/** Owns task persistence, submission, result import and transient jobs. */
export class GenTasksService implements GenTasks {
  readonly #listeners = new Map<string, Set<(task: GenTask, previous?: GenTaskStatus) => void>>()
  readonly #jobs = new Map<GenTaskId, { id: JobId; release: () => void }>()
  #disposed = false
  readonly #now: () => number
  readonly #token: (source: ConnectionSource) => string
  readonly #downloads = new Map<GenTaskId, AbortController>()
  readonly #active = new Map<GenTaskId, Attempt>()
  readonly #deferred = new Map<GenTaskId, number>()
  #displayRevision = Date.now()
  #offline = false
  readonly #paused = new Set<GenTaskId>()
  readonly #preparing = new Map<GenTaskId, { controller: AbortController; deadline: ReturnType<typeof setTimeout> }>()
  readonly #waitingForVendor = new Map<GenTaskId, { model: string; deadline?: ReturnType<typeof setTimeout> }>()
  readonly #modelDisplay = new Map<GenTaskId, ModelTaskDisplay>()
  readonly #pollSlots: PollSlots
  readonly #config: Config

  constructor(readonly dependencies: GenTaskDependencies) {
    this.#config = Config(dependencies.config ?? {})
    this.#pollSlots = new PollSlots(this.#config)
    this.#now = dependencies.now ?? Date.now
    this.#token = source => dependencies.createToken?.() ?? (source === 'cloud' ? uuidv7() : randomUUID())
    const restored: GenTask[] = []
    const pending = dependencies.database.transaction(db => {
      const rows = db.all(
        "SELECT id,status_version,submission_token,draft_json FROM gen_tasks WHERE status IN ('queued','submitting','running','downloading')",
      )
      // 备份后的提交记录可能已经丢失。标记和状态一起提交，失败时下次启动仍会拦截。
      if (consumeTaskRestore(db, 'gen-tasks')) {
        for (const row of rows) {
          const task = readTask(db, text(row.id), this.#active, dependencies, this.#displayRevision, this.#offline, this.#modelDisplay)
          if (!task) throw new GenTaskError('HUA_TASK_NOT_FOUND')
          this.#writeTransition(db, task, 'unknown', { errorCode: 'HUA_TASK_SUBMISSION_UNKNOWN' })
          restored.push(task)
        }
        return []
      }
      if (!this.#config.recoverOnStartup) {
        for (const row of rows) this.#deferred.set(GenTaskIdSchema.parse(row.id), integer(row.status_version))
        return []
      }
      for (const row of rows) {
        const draft = GenerationTaskDraftSchema.parse(parseJson(row.draft_json))
        inputRefs(dependencies.mediaStore, db, GenTaskIdSchema.parse(row.id), draft, 'ref')
      }
      return rows
    })
    for (const { id, status } of restored) this.#notify(this.requireTask(id), status)
    for (const row of pending) this.#scheduleRecovery(GenTaskIdSchema.parse(row.id), integer(row.status_version), row.submission_token)
  }

  #scheduleRecovery(id: GenTaskId, version: number, token: unknown): void {
    queueMicrotask(() => {
      if (this.#disposed) return
      void this.#recover(id, version, token).catch((error: unknown) => { this.#backgroundFailure(id, error) })
    })
  }

  resumeSessions(sessions: readonly SessionId[], mode: 'observe' | 'recover'): readonly GenTask[] {
    if (this.#disposed) throw new GenTaskError('HUA_TASK_STATE_CONFLICT')
    const entries = this.dependencies.database.transaction(db => db.all(
      `SELECT id,submission_token FROM gen_tasks
       WHERE json_extract(coalesce(retry_approval_json,origin_json),'$.initiator.sessionId') IN (SELECT value FROM json_each(?))
       ORDER BY created_at,rowid`, [JSON.stringify(sessions)],
    ).map(row => {
      const task = readTask(db, text(row.id), this.#active, this.dependencies, this.#displayRevision, this.#offline, this.#modelDisplay)
      if (!task) throw new GenTaskError('HUA_TASK_NOT_FOUND')
      const resume = mode === 'recover' && task.source === 'byok' && this.#deferred.get(task.id) === task.statusVersion
      if (resume) inputRefs(this.dependencies.mediaStore, db, task.id, task.draft, 'ref')
      return { task, resume, token: row.submission_token }
    }))
    for (const { task, resume, token } of entries) {
      if (resume && this.#deferred.delete(task.id)) this.#scheduleRecovery(task.id, task.statusVersion, token)
    }
    return entries.map(entry => entry.task)
  }

  deliveryReceipts(leaseMs: number): DeliveryReceipts {
    return new Receipts(this.dependencies.database, leaseMs)
  }

  #needsReview(draft: ReviewDraft, validated?: ValidatedGeneration): boolean {
    if (!draft.realPersonMode || !(validated?.media.length || draft.media?.length)) return false
    const kind = validated?.kind ?? this.dependencies.modelKind?.(draft.model) ?? draft.model.split('/')[0]
    return kind === 'video'
  }

  #queuedDeadline(now: number, draft: ReviewDraft, validated?: ValidatedGeneration): number {
    return now + (this.#needsReview(draft, validated) ? this.#config.preparationDeadlineMs : this.#config.defaultDeadlineMs)
  }

  create(input: Parameters<GenTasks['create']>[0]): GenTask {
    if (this.#disposed) throw new GenTaskError('HUA_TASK_STATE_CONFLICT')
    const idempotencyKey = input.idempotencyKey.trim()
    if (!idempotencyKey || idempotencyKey.length > 500) throw new GenTaskError('HUA_TASK_INVALID_INPUT')
    const origin = TaskOriginSchema.parse(input.origin)
    const selectedServiceId = input.selectedServiceId === undefined ? undefined : ConnectionIdSchema.parse(input.selectedServiceId)
    const validated = this.dependencies.validate(input.draft)
    if (input.quote ? Boolean(input.quote.cloud) !== (input.source === 'cloud') || (!input.quote.cloud && !input.quote.direct)
      : input.source === 'cloud' && origin.initiator.author === 'agent') throw new GenTaskError('HUA_TASK_APPROVAL_REQUIRED')
    const estimate = input.quote ?? (input.source === 'cloud'
      ? { currency: CLOUD_CREDIT_CURRENCY, amount: 0, metrics: {} }
      : this.dependencies.estimate(validated))
    const digest = origin.initiator.author === 'agent' ? taskApprovalDigest(input.draft, validated, estimate, input.source, selectedServiceId) : null
    if (input.approvalDigest !== undefined && digest !== input.approvalDigest) throw new GenTaskError('HUA_TASK_APPROVAL_REQUIRED')
    const now = this.#now()
    const id = newGenTaskId()
    const deadlineAt = this.#queuedDeadline(now, input.draft, validated)
    try {
      this.dependencies.database.transaction(db => {
        const upstream = input.upstreamTaskIds ?? []
        if (upstream.length && submissionBlocked(db, upstream)) throw new GenTaskError('HUA_TASK_CANCELLED')
        const cloud = input.source === 'cloud' ? this.#pinCloud(validated, input.quote?.cloud, selectedServiceId) : undefined
        db.run(`INSERT INTO gen_tasks(id,origin_json,idempotency_key,model_key,draft_json,config_json,
          connection_source,connection_id,selected_service_id,cloud_account_id,cloud_environment,status,status_version,attempt,deadline_at,cost_estimate_json,approval_digest,created_at,updated_at,upstream_task_ids_json)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,'queued',1,0,?,?,?,?,?,?)`, [
          id, JSON.stringify(origin), idempotencyKey, String(validated.model), JSON.stringify(input.draft),
          JSON.stringify(validated.config), input.source, cloud?.connectionId ?? null, selectedServiceId ?? null, cloud?.accountId ?? null,
          cloud?.environment ?? null, deadlineAt, JSON.stringify(estimate), digest, now, now, JSON.stringify(upstream),
        ])
        inputRefs(this.dependencies.mediaStore, db, id, input.draft, 'ref')
      })
    } catch (error) {
      const existing = this.dependencies.database.read(db => db.get('SELECT id FROM gen_tasks WHERE idempotency_key=?', [idempotencyKey]))
      if (typeof existing?.id === 'string') {
        const prior = this.requireTask(existing.id)
        if (JSON.stringify(prior.origin) !== JSON.stringify(origin) || prior.source !== input.source || prior.selectedServiceId !== selectedServiceId
          || (prior.source === 'cloud' && !this.#matchingBinding(prior.id))) throw new GenTaskError('HUA_TASK_OWNER_MISMATCH')
        return prior
      }
      throw error
    }
    const task = this.requireTask(id)
    this.#notify(task)
    this.#schedule(task)
    return task
  }

  #pinCloud(task: ValidatedGeneration, quote: CloudTaskBinding | undefined, selectedServiceId?: ConnectionId): CloudTaskBinding & { connectionId: ConnectionId } {
    const current = this.dependencies.currentCloudBinding?.()
    if (!current?.accountId || !current.environment) throw new GenerationError('Cloud sign-in required', 'HUA_GEN_CONNECTION_MISSING')
    if (quote && checkCloudTaskBinding(current, true, quote)) throw new GenTaskError('HUA_TASK_APPROVAL_REQUIRED')
    const selected = this.dependencies.selectConnection({
      kind: task.kind, model: task.model, source: 'cloud', ...(selectedServiceId && { selectedServiceId }),
    })
    try {
      if ((selectedServiceId && selected.id !== selectedServiceId) || !selected.enabled || selected.source !== 'cloud' || selected.kind !== task.kind || selected.secretRef !== undefined) {
        throw new GenTaskError('HUA_TASK_ROUTE_UNAVAILABLE')
      }
      return { connectionId: selected.id, accountId: current.accountId, environment: current.environment }
    } finally {
      this.dependencies.releaseConnection(selected)
    }
  }

  #matchingBinding(id: GenTaskId): CloudTaskBinding | undefined {
    const row = this.dependencies.database.read(db => db.get(
      'SELECT cloud_account_id,cloud_environment FROM gen_tasks WHERE id=?', [id],
    ))
    if (typeof row?.cloud_account_id !== 'string' || !row.cloud_account_id
      || typeof row.cloud_environment !== 'string' || !row.cloud_environment) return undefined
    const pinned = { accountId: row.cloud_account_id, environment: row.cloud_environment }
    return checkCloudTaskBinding(this.dependencies.currentCloudBinding?.() ?? null, true, pinned) ? undefined : pinned
  }

  #requeueUnsent(task: GenTask, attempt: Attempt): void {
    const now = this.#now()
    this.dependencies.database.transaction(db => {
      updateTaskState(this.dependencies.mediaStore, db, task, 'queued', now, {
        submissionToken: null, deadlineAt: attempt.queuedDeadlineAt,
      }, attempt.token)
      db.run(`UPDATE gen_task_attempts SET state='failed',settled_at=?,error_code='HUA_GEN_CONNECTION_MISSING'
        WHERE task_id=? AND attempt=? AND submission_token=?`, [now, task.id, task.attempt, attempt.token])
    })
    if (attempt.selection) this.dependencies.releaseConnection(attempt.selection)
  }

  #pauseIfUnbound(task: GenTask): boolean {
    if (task.source !== 'cloud' || this.#matchingBinding(task.id)) return false
    const attempt = this.#active.get(task.id)
    if (task.status === 'submitting' && attempt?.submission === 'unsent') this.#requeueUnsent(task, attempt)
    this.#stop(task.id)
    this.#paused.add(task.id)
    if (attempt?.submission === 'unsent') this.#notify(this.requireTask(task.id), task.status)
    return true
  }

  /** 未发送的任务重新排队，发送中的等待回执，已受理的按原任务号恢复轮询。
   * @param event 本次注册或移除的模型。
   */
  vendorChanged(event: { keys: readonly string[]; available: boolean; channel?: string }): void {
    if (this.#disposed) return
    if (!event.available) {
      for (const id of this.#preparing.keys()) {
        const task = this.requireTask(id)
        if (!event.channel && event.keys.includes(task.model)) this.#pauseForVendor(task)
      }
      for (const [id, attempt] of this.#active) {
        if (!event.keys.includes(attempt.validated.model)
          || (event.channel && attempt.connection.vendor !== event.channel)) continue
        const task = this.requireTask(id)
        if (task.status === 'submitting' && attempt.submission === 'unsent') this.#requeueUnsent(task, attempt)
        else if (task.status !== 'running') continue
        this.#pauseForVendor(this.requireTask(id), task.status)
      }
      for (const id of this.#downloads.keys()) {
        const task = this.requireTask(id)
        if (!event.channel && task.source === 'cloud' && task.status === 'downloading' && event.keys.includes(task.model)) {
          this.#pauseForVendor(task)
        }
      }
      return
    }
    for (const [id, waiting] of this.#waitingForVendor) {
      if (!event.keys.includes(waiting.model)) continue
      const task = this.requireTask(id)
      const kind = task.model.split('/')[0]
      if (kind !== 'image' && kind !== 'video') continue
      const bound = this.dependencies.listConnections(kind).find(record => record.id === task.connectionId)
      if (event.channel && bound && bound.vendor !== event.channel) continue
      if (bound?.pluginVendor && this.dependencies.channelAvailable?.(bound, task.model) === false) continue
      clearTimeout(waiting.deadline)
      this.#waitingForVendor.delete(id)
      this.#showModel(id, false)
      const row = this.dependencies.database.read(db => db.get(
        "SELECT status_version,submission_token FROM gen_tasks WHERE id=? AND status IN ('running','queued','submitting','downloading')", [id]))
      if (row) void this.#recover(id, integer(row.status_version), row.submission_token)
        .catch((error: unknown) => { this.#backgroundFailure(id, error) })
    }
  }

  pausedByRemoval(task: GenTask, vendors: readonly RemovedVendor[]): boolean {
    if (task.modelDisplay?.unavailable || task.cloudDisplay?.pause) return false
    const owned = vendors.some(vendor => vendor.modelKeys.has(task.model))
    if (task.status === 'downloading') return owned && task.source === 'cloud'
    if (task.status !== 'queued' && task.status !== 'submitting' && task.status !== 'running') return false
    if (owned) return true
    const kind = task.model.split('/')[0]
    if (task.source !== 'byok' || (kind !== 'image' && kind !== 'video')) return false
    const removed = (connection: ConnectionRecord) => vendors.some(vendor => connection.vendor === vendor.id && vendor.keys.has(task.model))
    if (task.status !== 'queued') {
      const connection = this.#active.get(task.id)?.connection
        ?? this.dependencies.listConnections(kind).find(entry => entry.id === task.connectionId)
      return !!connection && removed(connection)
    }
    // 提交前的确认、备案和中转共同限定可用连接。
    let routes = this.dependencies.candidates?.({ kind, model: task.model, source: task.source })
      ?? this.dependencies.listConnections(kind)
    routes = routes.filter(item => matchesService(task, item))
    const { mediaReview } = this.dependencies
    if (this.#needsReview(task.draft)) routes = mediaReview?.routes(task.id, routes) ?? []
    if (needsDraftVideoRelay(task)) routes = routes.filter(connection => mediaReview?.videoRelay(connection, task.model))
    return routes.length > 0 && routes.every(removed)
  }

  #pauseForVendor(task: GenTask, previous: GenTaskStatus = task.status): void {
    this.#stop(task.id)
    // 已结算结果的有效期由网关判定，生成截止时间不再适用。
    this.#waitingForVendor.set(task.id, { model: task.model, ...(task.status !== 'downloading' && { deadline: this.#deadline(task) }) })
    this.#showModel(task.id, true, previous)
  }

  #showModel(id: GenTaskId, unavailable: boolean, previous?: GenTaskStatus): void {
    this.#modelDisplay.set(id, { revision: ++this.#displayRevision, unavailable })
    const task = this.requireTask(id)
    this.#notify(task, previous ?? task.status)
  }

  #waitForVendor(task: GenTask, error: unknown): boolean {
    if (!(error instanceof GenerationError) || error.code !== 'HUA_GEN_MODEL_NOT_FOUND') return false
    const [kind, vendor] = task.model.split('/')
    if (kind !== 'image' && kind !== 'video') return false
    if (task.source === 'byok' && !this.dependencies.listConnections(kind).some(record => record.pluginVendor
      && matchesService(task, record) && (record.vendor === vendor || task.connectionId === record.id || record.models.includes(task.model))
      && record.enabled && (!record.models.length || record.models.includes(task.model))
      && (task.connectionId === undefined || record.id === task.connectionId))) return false
    this.#pauseForVendor(task)
    return true
  }

  /** Recheck paused tasks after Host sign-in without resubmitting an existing attempt. */
  resumeCloudTasks(): void {
    if (this.#disposed) return
    for (const id of [...this.#paused]) {
      if (!this.#matchingBinding(id)) continue
      this.#paused.delete(id)
      const row = this.dependencies.database.read(db => db.get('SELECT status_version,submission_token FROM gen_tasks WHERE id=?', [id]))
      if (row) void this.#recover(id, integer(row.status_version), row.submission_token)
        .catch((error: unknown) => { this.#backgroundFailure(id, error) })
    }
  }

  /** Refresh open cards without settling tasks or mutating the provider attempt.
   * @param offline Whether the account service reports a network outage.
   */
  refreshCloudDisplay(offline: boolean): void {
    this.#offline = offline
    this.#displayRevision++
    const rows = this.dependencies.database.read(db => db.all(
      `SELECT id FROM gen_tasks WHERE connection_source='cloud' AND status NOT IN ('succeeded','cancelled')
        AND (error_code IS NULL OR error_code <> 'HUA_TASK_RESULT_EXPIRED')`,
    ))
    for (const row of rows) {
      const task = this.requireTask(GenTaskIdSchema.parse(row.id))
      this.dependencies.emit?.('hua/task/updated', task, task.status)
    }
  }

  /** Stop cloud downloads whose original account is no longer online. {@link resumeCloudTasks} restarts them. */
  pauseCloudDownloads(): void {
    for (const id of [...this.#downloads.keys()]) this.#pauseIfUnbound(this.requireTask(id))
  }

  get(id: GenTaskId): GenTask | undefined {
    const parsedId = GenTaskIdSchema.parse(id)
    return this.dependencies.database.read(db => readTask(db, parsedId, this.#active, this.dependencies, this.#displayRevision, this.#offline, this.#modelDisplay))
  }

  list(filter: GenTaskFilter = {}): readonly GenTask[] {
    const limit = filter.limit ?? 100
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new GenTaskError('HUA_TASK_INVALID_INPUT')
    const params: (string | number)[] = []
    const clauses: string[] = []
    if (filter.statuses?.length) {
      clauses.push(`status IN (${filter.statuses.map(() => '?').join(',')})`)
      params.push(...filter.statuses)
    }
    if (filter.errorCode !== undefined) {
      clauses.push('error_code=?')
      params.push(filter.errorCode)
    }
    if (filter.origin) {
      clauses.push('origin_json=?')
      params.push(JSON.stringify(TaskOriginSchema.parse(filter.origin)))
    }
    if (filter.acceptedCall) {
      clauses.push(acceptedCallClause)
      params.push(...callParameters(filter.acceptedCall))
    }
    if (filter.before) {
      clauses.push('(created_at, id) < (?, ?)')
      params.push(filter.before.createdAt, GenTaskIdSchema.parse(filter.before.id))
    }
    params.push(limit)
    return this.dependencies.database.read(db => db.all(
      `SELECT id FROM gen_tasks ${clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''} ORDER BY created_at DESC, id DESC LIMIT ?`, params,
    ).flatMap(row => typeof row.id === 'string' ? [readTask(db, row.id, this.#active, this.dependencies, this.#displayRevision, this.#offline, this.#modelDisplay)].filter((task): task is GenTask => task !== undefined) : []))
  }

  retry(id: GenTaskId, options: RetryOptions = {}): GenTask {
    if (this.#disposed) throw new GenTaskError('HUA_TASK_STATE_CONFLICT')
    const now = this.#now()
    const taskId = GenTaskIdSchema.parse(id)
    const changed = this.dependencies.database.transaction(db => {
      const prior = db.get(`SELECT draft_json,status,status_version,attempt,provider_result_json,error_code,connection_source,
        provider_task_id,provider_failure_confirmed FROM gen_tasks WHERE id=?`, [taskId])
      if (!prior || typeof prior.status !== 'string') throw new GenTaskError('HUA_TASK_NOT_FOUND')
      if (options.approval && db.get(`SELECT id FROM gen_tasks WHERE ${acceptedCallClause}`, callParameters(options.approval.initiator))) {
        throw new GenTaskError('HUA_TASK_STATE_CONFLICT')
      }
      if (prior.error_code === 'HUA_TASK_APPROVAL_REQUIRED') throw new GenTaskError('HUA_TASK_APPROVAL_REQUIRED')
      if (prior.connection_source === 'cloud' && !this.#matchingBinding(taskId)) throw new GenTaskError('HUA_TASK_OWNER_MISMATCH')
      const retryDownload = prior.status === 'failed' && typeof prior.provider_result_json === 'string'
        && prior.error_code === 'HUA_TASK_DOWNLOAD_FAILED'
      if (!retryDownload && (options.downloadOnly || prior.error_code === 'HUA_TASK_DOWNLOAD_FAILED')) throw new GenTaskError('HUA_TASK_STATE_CONFLICT')
      if (!retryDownload && prior.status !== 'failed' && !(prior.status === 'unknown' && options.confirmUnknown === true)) {
        throw new GenTaskError('HUA_TASK_STATE_CONFLICT')
      }
      if (options.approval && (retryDownload || prior.status !== 'failed' ||
        ((integer(prior.attempt) > 0 || prior.provider_task_id !== null) && prior.provider_failure_confirmed !== 1))) {
        throw new GenTaskError('HUA_TASK_STATE_CONFLICT')
      }
      if (!retryDownload && submissionBlocked(db, [taskId])) throw new GenTaskError('HUA_TASK_CANCELLED')
      const target = retryDownload ? 'downloading' : 'queued'
      const draft = GenerationTaskDraftSchema.parse(parseJson(prior.draft_json))
      const deadlineAt = retryDownload ? now + this.#config.defaultDeadlineMs : this.#queuedDeadline(now, draft)
      const update = db.run(`UPDATE gen_tasks SET status=?,status_version=status_version+1,
        retry_approval_json=CASE WHEN ?='downloading' THEN retry_approval_json ELSE ? END,
        service_name=CASE WHEN ?='downloading' THEN service_name ELSE NULL END,
        submission_token=CASE WHEN ?='downloading' THEN submission_token ELSE NULL END,
        provider_task_id=CASE WHEN ?='downloading' THEN provider_task_id ELSE NULL END,provider_failure_confirmed=0,
        provider_result_json=CASE WHEN ?='downloading' THEN provider_result_json ELSE NULL END,
        cloud_cancel_requested_at=NULL,error_code=NULL,error_detail=NULL,settled_at=NULL,next_poll_at=NULL,deadline_at=?,updated_at=? WHERE id=? AND status=? AND status_version=?`,
      [target, target, options.approval ? JSON.stringify(options.approval) : null,
        target, target, target, target, deadlineAt, now, taskId, prior.status, integer(prior.status_version)])
      if (Number(update.changes) !== 1) throw new GenTaskError('HUA_TASK_STATE_CONFLICT')
      if (options.approval) {
        const { sessionId, callId } = options.approval.initiator
        db.run(`UPDATE gen_tasks SET retry_calls_json=json_insert(retry_calls_json,'$[#]',json_object('sessionId',?,'callId',?))
          WHERE id=?`, [sessionId, callId, taskId])
      }
      inputRefs(this.dependencies.mediaStore, db, taskId, draft, 'ref')
      if (retryDownload) db.run("UPDATE gen_task_attempts SET state='downloading',error_code=NULL,settled_at=NULL WHERE task_id=? AND attempt=?",
        [taskId, integer(prior.attempt)])
      return { previous: GenTaskStatusSchema.parse(prior.status) }
    })
    const task = this.requireTask(taskId)
    this.#notify(task, changed.previous)
    this.#schedule(task)
    return task
  }

  blockSubmission(db: SqliteSession, idempotencyKey: string): void {
    db.run(`UPDATE gen_tasks SET submission_blocked=1,updated_at=?
      WHERE idempotency_key=? AND submission_blocked=0`, [this.#now(), idempotencyKey])
  }

  // Only safe before sending or after the provider confirms it did not accept the request.
  #cancelIfBlocked(task: GenTask, unusedSelection?: ConnectionRecord): boolean {
    const blocked = this.dependencies.database.read(db => submissionBlocked(db, [task.id]))
    if (!blocked) return false
    if (unusedSelection) this.dependencies.releaseConnection(unusedSelection)
    this.#transition(task, 'cancelled', { errorCode: 'HUA_TASK_CANCELLED' })
    return true
  }

  async cancel(id: GenTaskId): Promise<void> {
    if (this.#disposed) throw new GenTaskError('HUA_TASK_STATE_CONFLICT')
    const task = this.requireTask(GenTaskIdSchema.parse(id))
    // 厂商可能已完成该任务。先记录停止意图，后继和换线不依赖取消回执。
    this.dependencies.database.transaction(db => { this.blockSubmission(db, task.idempotencyKey) })
    this.dependencies.emit?.('hua/task/cancel-requested', task)
    const attempt = this.#active.get(id)
    if (task.status === 'downloading') {
      if (task.source === 'cloud') throw new GenTaskError('HUA_TASK_STATE_CONFLICT')
      this.#transition(task, 'cancelled', { errorCode: 'HUA_TASK_CANCELLED', providerResultJson: null })
      return
    }
    if (task.status === 'queued' || (task.status === 'submitting' && attempt && attempt.submission === 'unsent')) {
      if (attempt?.selection) this.dependencies.releaseConnection(attempt.selection)
      this.#transition(task, 'cancelled', { errorCode: 'HUA_TASK_CANCELLED' })
      return
    }
    if (task.source === 'byok' && this.#waitingForVendor.has(id) && task.status === 'running') {
      this.#transition(task, 'cancelled', {
        errorCode: 'HUA_TASK_CANCELLED', errorDetail: '已停止本地轮询。厂商插件已停用，远端任务可能仍会计费。',
      })
      return
    }
    if (task.source === 'cloud' && (task.status === 'submitting' || task.status === 'running')) {
      if (!this.#matchingBinding(id)) throw new GenTaskError('HUA_TASK_OWNER_MISMATCH')
      if (task.cancelRequestedAt === undefined) {
        const now = this.#now()
        const result = this.dependencies.database.transaction(db => db.run(
          `UPDATE gen_tasks SET cloud_cancel_requested_at=?,updated_at=?
           WHERE id=? AND status=? AND status_version=? AND attempt=? AND cloud_cancel_requested_at IS NULL`,
          [now, now, id, task.status, task.statusVersion, task.attempt],
        ))
        if (!Number(result.changes)) throw new GenTaskError('HUA_TASK_STATE_CONFLICT')
        this.#displayRevision++
        this.#notify(this.requireTask(id), task.status)
      }
      if (!attempt || !task.providerTaskId || task.status === 'submitting') throw new GenTaskError('HUA_TASK_CANCEL_UNCONFIRMED')
    }
    if (task.status !== 'running' || !attempt || !task.providerTaskId) throw new GenTaskError('HUA_TASK_STATE_CONFLICT')
    return this.#cancelOnce(task, attempt, task.providerTaskId)
  }

  #cancelOnce(task: GenTask, attempt: Attempt, providerTaskId: string): Promise<void> {
    if (attempt.cancellation) return attempt.cancellation
    delete attempt.cancelAfterPollAt
    attempt.cancellation = this.#cancelRemote(task, attempt, providerTaskId).finally(() => {
      delete attempt.cancellation
    })
    return attempt.cancellation
  }

  async #waitCloudCancel(task: GenTask, attempt: Attempt, cancellation: Promise<void>): Promise<void> {
    try {
      await cancellation
    } catch (error) {
      if (attempt.controller.signal.aborted || this.#pauseIfUnbound(task)) return
      // Delivery can win the race. Only a terminal receipt may stop the regular poll.
      if (!(error instanceof GenTaskError && error.code === 'HUA_TASK_CANCEL_UNCONFIRMED')) throw error
    }
  }

  async #cancelRemote(task: GenTask, attempt: Attempt, providerTaskId: string): Promise<void> {
    const { signal } = attempt.controller
    const interrupted = Promise.withResolvers<never>()
    const abort = () => { interrupted.reject(new GenTaskError('HUA_TASK_STATE_CONFLICT')) }
    signal.addEventListener('abort', abort, { once: true })
    let cancellation: 'local' | 'remote' = 'local'
    try {
      const caller = this.dependencies.resolveCaller(attempt.connection.format, attempt.validated.model)
      if (task.source === 'cloud' && !caller.cancel) throw new GenTaskError('HUA_TASK_CANCEL_UNCONFIRMED')
      const cancel = caller.cancel ?? (attempt.connection.endpoints?.videoQuery ? caller.cancelRelay : undefined)
      if (cancel) {
        const route = await Promise.race([this.#route(task.id, attempt), interrupted.promise])
        signal.throwIfAborted()
        cancellation = 'remote'
        const startedAt = this.#now()
        try {
          await Promise.race([cancel.call(caller, providerTask(attempt), { ...route, providerTaskId }), interrupted.promise])
          this.#recordCall(task, 'cancel', startedAt, 'succeeded')
        } catch (error) {
          this.#recordCall(task, 'cancel', startedAt, signal.aborted ? 'cancelled' : 'failed')
          throw error
        }
        signal.throwIfAborted()
      }
    } catch (error) {
      if (signal.aborted) {
        if (task.source === 'cloud' && !this.#disposed && this.get(task.id)?.status === 'cancelled') return
        throw new GenTaskError('HUA_TASK_STATE_CONFLICT')
      }
      if (task.source === 'cloud' && error instanceof HarnessError
        && (error.code === 'HUA_GEN_PROVIDER_RETRYABLE' || error.code === 'HUA_ACCOUNT_UNAVAILABLE')) {
        attempt.cancelAfterPollAt = this.#nextPoll(task, 0, error instanceof ProviderCallerError ? error.retryAfterMs : undefined)
      }
      // Some providers only support cancellation while the remote task is queued.
      if (task.source === 'cloud' || cancellation !== 'remote' || !(error instanceof GenerationError && error.code === 'HUA_GEN_UNSUPPORTED')) {
        throw new GenTaskError('HUA_TASK_CANCEL_UNCONFIRMED', { cause: error })
      }
      cancellation = 'local'
    } finally {
      signal.removeEventListener('abort', abort)
    }
    this.#transition(task, 'cancelled', {
      errorCode: 'HUA_TASK_CANCELLED',
      ...(cancellation === 'local' && { errorDetail: '已停止本地轮询。厂商不支持取消此任务，可能仍会计费。' }),
    })
  }

  attachJob(id: GenTaskId, owner: SessionId): JobId {
    const taskId = GenTaskIdSchema.parse(id)
    const task = this.requireTask(taskId)
    const { initiator } = task.origin
    if (initiator.author !== 'agent' || initiator.sessionId !== owner) throw new GenTaskError('HUA_TASK_OWNER_MISMATCH')
    if (this.#disposed) throw new GenTaskError('HUA_TASK_STATE_CONFLICT')
    const existing = this.#jobs.get(taskId)
    if (existing) return existing.id
    const kind = this.dependencies.modelKind?.(task.model) ?? task.model.split('/')[0]
    const label = kind === 'image' ? '图片生成' : kind === 'video' ? '视频生成' : kind === 'audio' ? '音频生成' : '媒体生成'
    return this.dependencies.startJob({
      kind: 'hua-generation',
      label,
      owner,
      run: (handle: JobHandle): JobHooks => {
        const { promise: done, resolve } = Promise.withResolvers<JobOutcome>()
        let closed = false
        let cancelling = false
        const finish = (outcome: JobOutcome) => {
          closed = true
          unsubscribe()
          this.#jobs.delete(taskId)
          resolve(outcome)
        }
        const update = (current: GenTask) => {
          handle.updateProgress(current.status)
          if (!isSettled(current.status)) return
          finish({
            status: current.status === 'succeeded' ? 'completed' : current.status === 'cancelled' ? 'killed' : 'failed',
            detail: current.errorCode ?? current.status,
          })
        }
        const unsubscribe = this.subscribe(taskId, update)
        const release = () => {
          if (!closed) finish({ status: 'failed', detail: 'Generation task monitoring stopped' })
        }
        this.#jobs.set(taskId, { id: handle.id, release })
        update(task)
        return {
          done,
          cancel: reason => {
            // LocalJobRegistry awaits done on teardown, even during an outstanding explicit kill.
            if (reason === 'owner disposed' || reason === 'jobs service disposed') {
              release()
              return
            }
            if (closed || cancelling) return
            cancelling = true
            void this.cancel(taskId).catch(() => {
              cancelling = false
              if (!closed) handle.updateProgress('Cancellation unconfirmed')
            })
          },
        }
      },
    })
  }

  /** Stop listeners and release process-local subscriptions. */
  dispose(): void {
    this.#disposed = true
    for (const job of this.#jobs.values()) job.release()
    for (const controller of this.#downloads.values()) controller.abort()
    this.#downloads.clear()
    for (const id of this.#preparing.keys()) this.#stop(id)
    for (const id of this.#waitingForVendor.keys()) this.#stop(id)
    for (const [id, attempt] of this.#active) {
      const task = this.requireTask(id)
      if (task.status === 'submitting' && attempt.connection.pluginVendor && attempt.submission === 'unsent') {
        this.#requeueUnsent(task, attempt)
        this.#stop(id)
      } else if (task.source !== 'cloud' && task.status === 'submitting' && attempt.submission === 'sent') {
        this.#transition(task, 'unknown', { errorCode: 'HUA_TASK_SUBMISSION_UNKNOWN' })
      } else this.#stop(id)
    }
    this.#paused.clear()
    this.#modelDisplay.clear()
    this.#listeners.clear()
    this.#jobs.clear()
  }

  subscribe(id: GenTaskId, listener: (task: GenTask, previous?: GenTaskStatus) => void): () => void {
    const key = String(id)
    const listeners = this.#listeners.get(key) ?? new Set()
    listeners.add(listener)
    this.#listeners.set(key, listeners)
    return () => { listeners.delete(listener); if (!listeners.size) this.#listeners.delete(key) }
  }

  #schedule(task: GenTask): void {
    const { id } = task
    queueMicrotask(() => {
      const work = task.status === 'downloading' ? this.#download(id) : this.#submit(id)
      void work.catch((error: unknown) => { this.#backgroundFailure(id, error) })
    })
  }

  #backgroundFailure(id: GenTaskId, error: unknown): void {
    const attempt = this.#active.get(id)
    try {
      if (attempt && attempt.submission !== 'unsent' && this.get(id)?.status === 'submitting') {
        this.#transition(this.requireTask(id), 'unknown', { errorCode: 'HUA_TASK_SUBMISSION_UNKNOWN' })
      }
    } catch (failure) {
      process.emitWarning(safeError(failure), { code: 'HUA_TASK_SUBMISSION_UNKNOWN' })
    } finally {
      if (attempt === this.#active.get(id)) {
        this.#stop(id)
        this.#jobs.get(id)?.release()
      }
    }
    process.emitWarning(safeError(error), { code: 'HUA_TASK_PERSISTENCE_FAILED' })
  }

  #boundConnection(task: GenTask, validated: ValidatedGeneration): ConnectionRecord {
    const connection = this.dependencies.listConnections(validated.kind).find(entry => entry.id === task.connectionId)
    if (!connection?.enabled || !matchesService(task, connection) || connection.source !== task.source || connection.kind !== validated.kind) {
      throw new GenerationError('Bound connection unavailable', 'HUA_GEN_CONNECTION_MISSING')
    }
    if (connection.pluginVendor && this.dependencies.channelAvailable?.(connection, task.model) === false) {
      throw new GenerationError('Bound channel unavailable', 'HUA_GEN_MODEL_NOT_FOUND')
    }
    if (connection.source !== 'byok' || task.status === 'queued') return connection
    const row = this.dependencies.database.read(db => db.get(
      'SELECT video_route_json FROM gen_task_attempts WHERE task_id=? AND attempt=? AND connection_id=?',
      [task.id, task.attempt, connection.id],
    ))
    const saved = ByokRouteSchema.safeParse(JSON.parse(text(row?.video_route_json)))
    const operations = connection.kind === 'video' ? ['videoCreate', 'videoQuery'] as const : ['imageGeneration', 'imageEdit'] as const
    if (!saved.success || saved.data.format !== connection.format
      || !isDeepStrictEqual(saved.data.settings, connection.settings)
      || new URL(saved.data.baseUrl).origin !== new URL(connection.baseUrl).origin
      || (saved.data.endpoints && endpointIssue(operations, saved.data.endpoints))) {
      throw new GenerationError('Bound generation route unavailable', 'HUA_GEN_CONNECTION_MISSING')
    }
    const { modelAliases: _aliases, endpoints: _paths, ...live } = connection
    const { baseUrl, endpoints, modelAliases } = saved.data
    return { ...live, baseUrl, ...(endpoints && { endpoints }), ...(modelAliases && { modelAliases }) }
  }

  async #recover(id: GenTaskId, version: number, token: unknown): Promise<void> {
    const task = this.get(id)
    if (!task || task.statusVersion !== version) return
    const { status } = task
    this.dependencies.recovered?.(id, status)
    if (this.#disposed) return
    if (status === 'queued') return this.#submit(id, true)
    if (status === 'downloading') return this.#download(id)
    if (this.#pauseIfUnbound(task)) return
    // 先补记已确认的费用，即使重启时任务已过期或原连接不再可用。
    if ((status === 'running' || status === 'submitting') && task.errorCode === 'HUA_TASK_PERSISTENCE_FAILED') {
      const row = this.dependencies.database.read(db => db.get('SELECT usage_json FROM gen_tasks WHERE id=?', [id]))
      this.#recordCall(task, status === 'running' ? 'poll' : 'start', this.#now(), 'succeeded', readReceiptUsage(row?.usage_json), true)
      if (status === 'submitting') {
        this.#transition(task, 'downloading', { errorCode: null })
        return this.#download(id)
      }
    }
    if (status === 'running' && task.deadlineAt <= this.#now()) {
      this.#transition(task, 'failed', { errorCode: 'HUA_TASK_DEADLINE_EXCEEDED' })
      return
    }
    let validated: ValidatedGeneration
    let connection: ConnectionRecord
    try {
      if (typeof token !== 'string' || !token) throw new GenTaskError('HUA_TASK_INVALID_INPUT')
      validated = this.dependencies.validate(task.draft, 'recovery')
      connection = this.#boundConnection(task, validated)
    } catch (error) {
      if (task.deadlineAt > this.#now() && this.#waitForVendor(task, error)) return
      if (status === 'submitting') this.#transition(task, 'unknown', { errorCode: 'HUA_TASK_SUBMISSION_UNKNOWN' })
      else this.#transition(task, 'failed', {
        errorCode: error instanceof GenerationError || error instanceof GenTaskError ? error.code : 'HUA_TASK_ROUTE_UNAVAILABLE',
      })
      return
    }
    const attempt = this.#activate(task, token, connection, validated, 'recovering')
    if (status === 'running') {
      if (!task.providerTaskId) {
        this.#transition(task, 'failed', { errorCode: 'HUA_TASK_INVALID_INPUT' })
        return
      }
      if (task.cancelRequestedAt !== undefined) attempt.cancelAfterPollAt = this.#now()
      return this.#poll(task, attempt, task.providerTaskId, task.nextPollAt ?? this.#now())
    }

    // The prior process may already have paid for this submission, even without a local receipt.
    let receipt: ProviderStart | undefined
    try {
      const caller = this.dependencies.resolveCaller(connection.format, validated.model)
      if (caller.queryByToken) {
        const route = await this.#route(id, attempt)
        attempt.controller.signal.throwIfAborted()
        receipt = await caller.queryByToken(providerTask(attempt), { ...route, submissionToken: token })
      }
    } catch (error) {
      if (!attempt.controller.signal.aborted && !this.#pauseIfUnbound(task)) {
        this.#transition(task, 'unknown', { errorCode: 'HUA_TASK_SUBMISSION_UNKNOWN', errorDetail: safeError(error) })
      }
      return
    }
    if (attempt.controller.signal.aborted && receipt?.status !== 'succeeded') return
    if (!attempt.controller.signal.aborted && this.#pauseIfUnbound(task)) return
    if (!receipt) {
      this.#transition(task, 'unknown', { errorCode: 'HUA_TASK_SUBMISSION_UNKNOWN' })
      return
    }
    await this.#acceptReceipt(task, attempt, receipt)
  }

  async #checkApproval(task: GenTask, validated: ValidatedGeneration, route: ConnectionRoute, digest: unknown, signal: AbortSignal): Promise<{ quote?: CostEstimate } | undefined> {
    if (!task.retryInitiator && task.origin.initiator.author !== 'agent') return {}
    if (typeof digest !== 'string') return undefined
    const { cloud } = task.estimate
    if (route.source === 'cloud' && (!cloud
      || route.cloudAccountId !== cloud.accountId || route.cloudEnvironment !== cloud.environment)) return undefined
    try {
      const estimate = cloud || task.estimate.direct ? task.estimate : this.dependencies.estimate(validated)
      if (taskApprovalDigest(task.draft, validated, estimate, route.source, task.selectedServiceId) !== digest) return undefined
      if (!cloud || estimate.direct) return {}
    } catch (_error) {
      // An unavailable estimate cannot authorize a provider call or connection failover.
      return undefined
    }
    return this.#refreshCloudApproval(task, validated, signal)
  }

  async #refreshCloudApproval(task: GenTask, validated: ValidatedGeneration, signal: AbortSignal) {
    try {
      const quote = await this.dependencies.quoteCloud(validated, signal)
      if (!quoteStillValid(task.estimate, quote, this.#now())) return undefined
      return { quote }
    } catch (_error) {
      // A failed free quote requires fresh approval before any paid request.
      return undefined
    }
  }

  #rejectApproval(task: GenTask): void {
    this.#transition(task, 'failed', {
      errorCode: 'HUA_TASK_APPROVAL_REQUIRED', errorDetail: '无法确认获批的生成参数或费用，请重新估价并申请审批。',
    })
  }

  async #prepare<T>(task: GenTask, run: (signal: AbortSignal) => Promise<T>): Promise<T | undefined> {
    const { id } = task
    const controller = new AbortController()
    const deadline = this.#deadline(task)
    this.#preparing.set(id, { controller, deadline })
    let lifetime = this.dependencies.mediaReview?.lifetime
    try {
      if (!lifetime || lifetime.aborted) {
        await this.dependencies.waitForMediaReview?.(controller.signal)
        if (controller.signal.aborted) return
        lifetime = this.dependencies.mediaReview?.lifetime
      }
      const review = await run(controller.signal)
      if (controller.signal.aborted || this.#cancelIfBlocked(task)) return
      if (this.#now() >= task.deadlineAt) {
        this.#expire(id)
        return
      }
      return review
    } catch (error) {
      if (controller.signal.aborted) return
      if (lifetime?.aborted) {
        // Host 关闭时备案服务可先于任务服务卸载。保留排队任务和已上传的占用。
        if (this.dependencies.waitForMediaReview) {
          await this.dependencies.waitForMediaReview(controller.signal)
          if (this.#preparing.get(id)?.controller === controller && this.#stillQueued(task)) this.#schedule(task)
        }
        return
      }
      if (this.#cancelIfBlocked(task)) return
      const detail = error instanceof ReviewError && error.imageIndex ? error.code + ':' + String(error.imageIndex) : undefined
      if (error instanceof ReviewError && error.failure === 'upload_timeout') {
        this.#transition(task, 'failed', { errorCode: error.code, ...(detail && { errorDetail: detail }) })
        return
      }
      this.#transition(task, 'failed', {
        errorCode: 'HUA_TASK_MEDIA_REVIEW_FAILED',
        errorDetail: error instanceof ReviewError ? detail ?? error.code : '素材备案未完成，请检查设置和素材权限。',
      })
      return
    } finally {
      clearTimeout(deadline)
      if (this.#preparing.get(id)?.controller === controller) this.#preparing.delete(id)
    }
  }

  async #prepareReview(task: GenTask, validated: ValidatedGeneration, signal: AbortSignal, recovering: boolean): Promise<PreparedReview> {
    const { mediaReview, mediaStore } = this.dependencies
    if (task.source !== 'byok' || !mediaReview || task.draft.media?.some(item => item.kind === 'image' && !validated.media.some(input =>
      input.kind === 'image' && input.mediaObjectId === item.mediaObjectId))) throw new ReviewError('rejected')
    // 重启时媒体归属解析器可能仍在注册。只等待缺失的解析器，明确拒绝访问时立即停止。
    for (let step = 0; ; step++) {
      const canvas = this.dependencies.canvas?.()
      if (canvas) {
        try {
          if (validated.media.some(item => !canReadInput(canvas, mediaStore, task, validated.kind, item))) throw new ReviewError('rejected')
          break
        } catch (error) {
          if (!recovering || !(error instanceof MediaError) || error.code !== 'HUA_MEDIA_OWNER_SCOPE_MISSING') throw error
        }
      } else if (!recovering) throw new ReviewError('rejected')
      await delay(this.#delay(step), undefined, { signal })
    }
    return mediaReview.prepare({
      ...this.#reviewRequest(task, signal), media: validated.media,
      onProgress: (ready, total) => {
        if (signal.aborted || !this.#stillQueued(task)) return
        this.#modelDisplay.set(task.id, { revision: ++this.#displayRevision, unavailable: false, review: { ready, total } })
        this.#notify(this.requireTask(task.id), 'queued')
      },
    })
  }

  #reviewRequest(task: GenTask, signal: AbortSignal) {
    const { candidates, listConnections } = this.dependencies
    return {
      taskId: task.id, model: task.model, signal,
      onPause: () => {
        if (!signal.aborted && this.#stillQueued(task)) this.#showModel(task.id, true)
      },
      candidates: () => (candidates?.({ kind: 'video', model: task.model, source: task.source }) ?? listConnections('video'))
        .filter(item => matchesService(task, item)),
    }
  }

  async #waitForRelay(task: GenTask, signal: AbortSignal) {
    signal.throwIfAborted()
    await this.dependencies.mediaReview?.waitForVideoRelay(this.#reviewRequest(task, signal))
    return true
  }

  #stillQueued(task: GenTask): boolean {
    return !this.#disposed && this.get(task.id)?.statusVersion === task.statusVersion && !this.#cancelIfBlocked(task)
  }

  async #submit(id: GenTaskId, recovering = false): Promise<void> {
    if (this.#disposed || this.#preparing.has(id)) return
    const task = this.get(id)
    if (!task || task.status !== 'queued') return
    if (this.#cancelIfBlocked(task)) return
    if (task.source === 'cloud' && (task.retryInitiator || task.origin.initiator.author === 'agent') && !task.estimate.cloud) {
      this.#transition(task, 'failed', { errorCode: 'HUA_TASK_APPROVAL_REQUIRED' })
      return
    }
    if (this.#pauseIfUnbound(task)) return
    if (task.deadlineAt <= this.#now()) {
      this.#transition(task, 'failed', { errorCode: 'HUA_TASK_DEADLINE_EXCEEDED' })
      return
    }
    if (recovering && process.env.HUA_MODEL_MODE === 'real' && task.source === 'byok'
      && task.draft.media?.some(item => item.kind === 'video')) {
      if (!await this.#prepare(task, signal => this.#waitForRelay(task, signal)) || !this.#stillQueued(task)) return
    }
    let validated: ValidatedGeneration
    let connection: ConnectionRecord
    let review: PreparedReview | undefined
    const allows = (item: ConnectionRecord) => matchesService(task, item) && (!review || review.allows(item))
      && (!needsVideoRelay(task, validated) || !!this.dependencies.mediaReview?.videoRelay(item, validated.model))
    const permitted = () => review || needsVideoRelay(task, validated) ? {
      allowedConnectionIds: this.dependencies.listConnections(validated.kind).filter(allows).map(item => item.id),
    } : {}
    try {
      validated = this.dependencies.validate(task.draft)
      if (this.#needsReview(task.draft, validated)) {
        review = await this.#prepare(task, signal => this.#prepareReview(task, validated, signal, recovering))
        if (!review || !this.#stillQueued(task)) return
        if (review.signal.aborted) {
          this.#schedule(task)
          return
        }
      }
      connection = task.source === 'cloud' || (!task.selectedServiceId && !review && recovering && task.connectionId !== undefined)
        ? this.#boundConnection(task, validated)
        : this.dependencies.selectConnection({
          kind: validated.kind, model: validated.model, source: task.source, ...permitted(),
          ...(task.selectedServiceId && { selectedServiceId: task.selectedServiceId }),
        })
      if (connection.source !== task.source || !allows(connection)) {
        this.dependencies.releaseConnection(connection)
        throw new GenTaskError('HUA_TASK_ROUTE_UNAVAILABLE')
      }
    } catch (error) {
      if (this.#waitForVendor(task, error)) return
      this.#transition(task, 'failed', {
        errorCode: error instanceof GenerationError ? error.code : 'HUA_TASK_ROUTE_UNAVAILABLE',
        ...(error instanceof InputMediaError && { errorDetail: error.message }),
      })
      return
    }
    const submissionToken = this.#token(task.source)
    const claimed = this.dependencies.database.transaction(db => {
      const now = this.#now()
      const current = db.get(`SELECT status,attempt,
        CASE WHEN retry_approval_json IS NULL THEN approval_digest ELSE json_extract(retry_approval_json,'$.digest') END AS approval_digest
        FROM gen_tasks WHERE id=? AND status_version=?`, [id, task.statusVersion])
      if (current?.status !== 'queued') return false
      if (now >= task.deadlineAt) return 'expired'
      let deadlineAt = task.deadlineAt
      if (needsVideoRelay(task, validated)) deadlineAt = now + this.#config.preparationDeadlineMs
      else if (review) deadlineAt = now + this.#config.defaultDeadlineMs
      const attempt = Number(current.attempt) + 1
      const result = db.run(`UPDATE gen_tasks SET status='submitting',status_version=status_version+1,attempt=?,
        submission_token=?,connection_id=?,service_name=?,cloud_inputs_json=NULL,deadline_at=?,updated_at=? WHERE id=? AND status='queued' AND status_version=?`,
      [attempt, submissionToken, connection.id, task.source === 'cloud' ? '云端 AI' : connection.upstream, deadlineAt, now, id, task.statusVersion])
      if (Number(result.changes) !== 1) return false
      recordSubmission(db, id, now, connection)
      return { approvalDigest: current.approval_digest }
    })
    if (!claimed || claimed === 'expired') {
      if (task.source === 'byok') this.dependencies.releaseConnection(connection)
      if (claimed === 'expired') this.#transition(task, 'failed', { errorCode: 'HUA_TASK_DEADLINE_EXCEEDED' })
      return
    }
    if (review) this.#modelDisplay.delete(id)
    let submitting = this.requireTask(id)
    const preparationDeadlineAt = submitting.deadlineAt
    let attempt = this.#activate(submitting, submissionToken, connection, validated, task, task.source === 'byok' ? connection : undefined)
    this.#notify(submitting, 'queued')
    const excluded = new Set<string>()
    while (true) {
      const { signal } = attempt.controller
      if (signal.aborted) return
      let start: ProviderStart
      let startedAt: number
      try {
        const route = await this.#route(id, attempt)
        signal.throwIfAborted()
        if (this.#cancelIfBlocked(submitting, attempt.selection)) return
        if (this.#pauseIfUnbound(submitting)) return
        const approved = await this.#checkApproval(task, validated, route, claimed.approvalDigest, signal)
        signal.throwIfAborted()
        if (this.#cancelIfBlocked(submitting, attempt.selection)) return
        if (this.#pauseIfUnbound(submitting)) return
        if (!approved) {
          if (attempt.selection) this.dependencies.releaseConnection(attempt.selection)
          this.#rejectApproval(submitting)
          return
        }
        const resolveMedia = (review || process.env.HUA_MODEL_MODE === 'real') && route.source === 'byok' && validated.media.length
          ? await prepareMedia(this.dependencies.mediaStore, this.dependencies.canvas?.(), task, validated, signal, review?.references, attempt.videos)
          : undefined
        signal.throwIfAborted()
        if (this.#cancelIfBlocked(submitting, attempt.selection)) return
        const cloudInputs = route.source === 'cloud' && validated.media.length
          ? this.#cloudInputs(submitting, attempt, approved.quote) : undefined
        if (this.#now() >= submitting.deadlineAt) {
          this.#expire(id)
          return
        }
        const checkSubmission = () => {
          signal.throwIfAborted()
          if ((review && !review.allows(attempt.connection)) || (attempt.videos && !attempt.videos.current())) {
            attempt.submission = 'unsent'
            throw new InputMediaError('备案配置已变化，请检查连接后重新生成。')
          }
          if (this.#cancelIfBlocked(submitting, attempt.selection)) {
            attempt.submission = 'unsent'
            throw new GenTaskError('HUA_TASK_CANCELLED')
          }
        }
        const beforeStart = () => {
          checkSubmission()
          attempt.submission = 'sent'
        }
        if (review || attempt.videos) checkSubmission()
        if (attempt.videos) {
          const ready = this.#finishVideoUpload(submitting, attempt)
          if (!ready) return
          submitting = ready
        }
        if (route.source === 'cloud' && !cloudInputs) beforeStart()
        startedAt = this.#now()
        try {
          // 首次请求可能还要等待媒体解析和签名。发送后只等回执，不再退回未发送状态。
          let dispatched = false
          const firstSend = () => {
            if (dispatched) return
            beforeStart()
            dispatched = true
          }
          route.onBeforeSend?.(firstSend)
          const submission = this.dependencies.submit(validated, {
            ...route, ...(resolveMedia && { resolveMedia }), ...(cloudInputs && { cloudInputs }),
            transport: route.onBeforeSend ? route.transport : {
              request: (input, init) => {
                if (attempt.submission === 'sent') firstSend()
                return route.transport.request(input, init)
              },
            },
            ...(route.source === 'byok' && { beforeStart: route.onBeforeSend ? checkSubmission : beforeStart }),
          })
          if (route.source === 'byok' && !route.onBeforeSend) attempt.submission = 'sent'
          start = await submission
        } catch (error) {
          if (attempt.submission !== 'unsent') {
            this.#recordCall(submitting, 'start', startedAt, providerCallFailureOutcome(error, signal, attempt.submission))
          }
          throw error
        }
      } catch (error) {
        if (this.#active.get(id) !== attempt) return
        if (this.#pauseIfUnbound(submitting)) return
        const rejected = isSubmissionRejection(error)
        if (review?.signal.aborted && !(task.selectedServiceId && rejected)
          && (attempt.submission === 'unsent' || error instanceof RetryableSubmissionRejection)) {
          this.#requeueUnsent(submitting, attempt)
          this.#stop(id)
          const queued = this.requireTask(id)
          this.#notify(queued, 'submitting')
          this.#schedule(queued)
          return
        }
        if (attempt.submission === 'unsent' && (error instanceof InputMediaError || error instanceof ReviewError)) {
          if (attempt.selection) this.dependencies.releaseConnection(attempt.selection)
          this.#transition(submitting, 'failed', { errorCode: error.code, ...(error instanceof InputMediaError && { errorDetail: error.message }) })
          return
        }
        const rejection = rejected ? { providerFailureConfirmed: 1 as const } : {}
        if (attempt.submission === 'unsent' || error instanceof RetryableSubmissionRejection) {
          if (task.source === 'cloud') {
            this.#transition(submitting, 'failed', {
              ...rejection, errorCode: error instanceof GenerationError || error instanceof GenTaskError ? error.code : 'HUA_TASK_ROUTE_UNAVAILABLE',
            })
            return
          }
          this.dependencies.reportConnectionFailure(attempt.selection ?? attempt.connection, error instanceof GenerationError ? error.code : 'HUA_GEN_CONNECTION_MISSING')
          if (this.#cancelIfBlocked(submitting)) return
          if (task.selectedServiceId) {
            this.#transition(submitting, 'failed', {
              ...rejection, errorCode: error instanceof GenerationError ? error.code : 'HUA_TASK_ROUTE_UNAVAILABLE',
              errorDetail: safeError(error),
            })
            return
          }
          excluded.add(String(attempt.connection.id))
          let next: ConnectionRecord
          try {
            next = this.dependencies.selectConnection({ kind: validated.kind, model: validated.model, source: task.source,
              ...permitted(), excludedConnectionIds: [...excluded] as ConnectionRecord['id'][] })
            if (next.source !== task.source || next.kind !== validated.kind || excluded.has(String(next.id)) || !allows(next)) {
              this.dependencies.releaseConnection(next)
              this.#transition(submitting, 'failed', { ...rejection, errorCode: 'HUA_TASK_ROUTE_UNAVAILABLE' })
              return
            }
          } catch {
            const finalError = error
            this.#transition(submitting, 'failed', {
              ...rejection, errorCode: finalError instanceof GenerationError ? finalError.code : 'HUA_TASK_ROUTE_UNAVAILABLE',
              errorDetail: safeError(finalError),
            })
            return
          }
          if (this.#now() >= Math.min(submitting.deadlineAt, preparationDeadlineAt)) {
            this.dependencies.releaseConnection(next)
            this.#transition(submitting, 'failed', { errorCode: 'HUA_TASK_DEADLINE_EXCEEDED' })
            return
          }
          try {
            const switched = this.#recordSubmissionSwitch(submitting, next, error, preparationDeadlineAt)
            attempt.controller.abort()
            attempt.cleanupVideos?.()
            clearTimeout(attempt.deadline)
            submitting = switched.task
            attempt = this.#activate(switched.task, switched.token, next, validated, task, next)
            this.#notify(submitting, 'submitting')
            continue
          } catch (switchError) {
            this.dependencies.releaseConnection(next)
            this.#transition(submitting, 'failed', {
              errorCode: switchError instanceof GenerationError ? switchError.code : 'HUA_TASK_PERSISTENCE_FAILED',
              errorDetail: safeError(switchError),
            })
            return
          }
        }
        if (attempt.selection) {
          this.dependencies.reportConnectionFailure(attempt.selection,
            error instanceof GenerationError || error instanceof ProviderCallerError ? error.code : 'HUA_GEN_PROVIDER_RETRYABLE')
        }
        this.#transition(submitting, rejected ? 'failed' : 'unknown', {
          ...rejection, errorCode: rejected ? failureCode(error, task.source) : 'HUA_TASK_SUBMISSION_UNKNOWN',
          errorDetail: safeError(error),
        })
        return
      }
      if (attempt.selection) this.dependencies.reportConnectionSuccess(attempt.selection)
      await this.#acceptReceipt(submitting, attempt, start, startedAt)
      return
    }
  }

  #cloudInputs(task: GenTask, attempt: Attempt, quote?: CostEstimate): NonNullable<ConnectionRoute['cloudInputs']> {
    const { token, validated, controller } = attempt
    const checkSubmission = () => {
      controller.signal.throwIfAborted()
      if (this.#cancelIfBlocked(task)) throw new GenTaskError('HUA_TASK_CANCELLED')
      if (!this.#matchingBinding(task.id)) throw new GenTaskError('HUA_TASK_STATE_CONFLICT')
    }
    return {
      prepareInput: cloudInputPreparer(this.dependencies.mediaStore, this.dependencies.canvas?.(), task, validated),
      onInputsPrepared: async (key, ids) => {
        checkSubmission()
        if (key !== token || ids.length !== validated.media.length) {
          throw new GenTaskError('HUA_TASK_STATE_CONFLICT')
        }
        if (quote && quoteExpired(quote, this.#now())) {
          const renewed = await this.#refreshCloudApproval(task, validated, controller.signal)
          checkSubmission()
          if (!renewed) {
            this.#rejectApproval(task)
            throw new GenTaskError('HUA_TASK_APPROVAL_REQUIRED')
          }
        }
        try {
          this.dependencies.database.transaction(db => {
            const result = db.run(`UPDATE gen_tasks SET cloud_inputs_json=?
              WHERE id=? AND status='submitting' AND status_version=? AND submission_token=? AND cloud_inputs_json IS NULL`,
            [JSON.stringify(ids), task.id, task.statusVersion, token])
            if (Number(result.changes) !== 1) throw new GenTaskError('HUA_TASK_STATE_CONFLICT')
          })
        } catch (error) {
          if (error instanceof GenTaskError) throw error
          throw new GenTaskError('HUA_TASK_PERSISTENCE_FAILED', { cause: error })
        }
        // Uploads are free. Only the following create request can freeze credit.
        attempt.submission = 'sent'
      },
    }
  }

  // 换线重传共用认领时的中转期限。只有本次提交仍持有令牌时才开始生成计时。
  #finishVideoUpload(task: GenTask, attempt: Attempt): GenTask | undefined {
    let deadlineAt: number | 'superseded' | undefined
    try {
      deadlineAt = this.dependencies.database.transaction(db => {
        const now = this.#now()
        if (now >= task.deadlineAt) return
        const deadline = now + this.#config.defaultDeadlineMs
        const result = db.run(`UPDATE gen_tasks SET deadline_at=?,updated_at=?
          WHERE id=? AND status='submitting' AND status_version=? AND submission_token=?`,
        [deadline, now, task.id, task.statusVersion, attempt.token])
        if (Number(result.changes) !== 1) return 'superseded'
        return deadline
      })
    } catch (error) {
      if (attempt.selection) this.dependencies.releaseConnection(attempt.selection)
      this.#transition(task, 'failed', { errorCode: 'HUA_TASK_PERSISTENCE_FAILED', errorDetail: safeError(error) })
      return
    }
    if (deadlineAt === 'superseded') {
      if (attempt.selection) this.dependencies.releaseConnection(attempt.selection)
      this.#stop(task.id, true)
      return
    }
    if (deadlineAt === undefined) {
      this.#expire(task.id)
      return
    }
    const ready = { ...task, deadlineAt }
    clearTimeout(attempt.deadline)
    attempt.deadline = this.#deadline(ready)
    return ready
  }

  #recordSubmissionSwitch(task: GenTask, connection: ConnectionRecord, error: unknown, deadlineAt: number): { task: GenTask; token: string } {
    const token = this.#token(task.source)
    const now = this.#now()
    this.dependencies.database.transaction(db => {
      db.run(`UPDATE gen_task_attempts SET state='failed',settled_at=?,error_code=? WHERE task_id=? AND attempt=? AND state='submitting'`,
        [now, error instanceof GenerationError ? error.code : 'HUA_GEN_CONNECTION_MISSING', task.id, task.attempt])
      const changed = db.run(`UPDATE gen_tasks SET connection_id=?,service_name=?,submission_token=?,attempt=attempt+1,
        status_version=status_version+1,deadline_at=?,updated_at=? WHERE id=? AND status='submitting' AND attempt=? AND status_version=?`,
      [connection.id, task.source === 'cloud' ? '云端 AI' : connection.upstream, token, deadlineAt, now, task.id, task.attempt, task.statusVersion])
      if (Number(changed.changes) !== 1) throw new GenTaskError('HUA_TASK_STATE_CONFLICT')
      recordSubmission(db, task.id, now, connection)
    })
    return { task: this.requireTask(task.id), token }
  }

  #deadline(task: GenTask): ReturnType<typeof setTimeout> {
    return setTimeout(() => {
      try { this.#expire(task.id) } catch (error) { this.#backgroundFailure(task.id, error) }
    }, Math.max(0, task.deadlineAt - this.#now()))
  }

  #activate(task: GenTask, token: string, connection: ConnectionRecord, validated: ValidatedGeneration, queued: GenTask | 'recovering', selection?: ConnectionRecord): Attempt {
    const { id } = task
    const useRelay = needsVideoRelay(task, validated)
    const resolveRelay = () => this.dependencies.mediaReview?.videoRelay(connection, validated.model)
    const relay = useRelay && queued !== 'recovering' ? resolveRelay() : undefined
    // 同次尝试的重复输入共用一份原件，换连接时使用新 token，重启后可从原 token 清理。
    const key = (mediaId: MediaObjectId) => 'video-' + createHash('sha256').update(JSON.stringify([id, token, mediaId])).digest('hex')
    const keys = new Set<string>()
    if (useRelay && queued === 'recovering') {
      for (const item of validated.media) if (item.kind === 'video') keys.add(key(item.mediaObjectId))
    }
    const videos = relay && {
      current: () => relay.current(),
      async put(mediaId: MediaObjectId, signal: AbortSignal) {
        const objectKey = key(mediaId)
        keys.add(objectKey)
        return relay.put(objectKey, mediaId, signal)
      },
    }
    const cleanupVideos = () => {
      // 重启后只在清理时访问中转。插件缺失或配置不可读都不能阻断对账。
      const remove = async (objectKey: string) => this.dependencies.mediaReview?.removeVideoRelay(objectKey)
      for (const objectKey of keys) {
        void remove(objectKey).catch(() => {
          process.emitWarning('参考视频中转清理失败，请检查存储的自动清理规则。', { code: 'HUA_VIDEO_RELAY_CLEANUP' })
        })
      }
    }
    const attempt: Attempt = {
      ...(videos && { videos }),
      ...(useRelay && { cleanupVideos }),
      token, connection: { ...connection }, ...(selection && { selection }), validated,
      controller: new AbortController(), submission: queued === 'recovering' ? 'recovering' : 'unsent',
      queuedDeadlineAt: queued === 'recovering' ? task.deadlineAt : queued.deadlineAt,
      deadline: this.#deadline(task),
    }
    this.#active.set(id, attempt)
    return attempt
  }

  async #acceptReceipt(task: GenTask, attempt: Attempt, start: ProviderStart, startedAt?: number): Promise<void> {
    // 查询 token 只补记已确认的实收，不增加一次提交调用。
    if (start.status === 'succeeded') {
      try {
        this.#recordCall(task, 'start', startedAt ?? this.#now(), 'succeeded', start.usage, true)
      } catch (error) {
        if (this.#active.get(task.id) !== attempt) {
          this.#saveLateCharge(task, 'start', startedAt, start.usage)
          return
        }
        await this.#deferStartCharge(task, start)
        throw error
      }
    } else if (startedAt !== undefined) {
      const startOutcome = start.status === 'cancelled'
        ? 'cancelled'
        : start.status === 'failed'
          ? 'unknown'
          : 'succeeded'
      this.#recordCall(task, 'start', startedAt, startOutcome, start.usage)
    }
    const { signal } = attempt.controller
    if (signal.aborted) return
    if (start.status === 'cancelled') {
      this.#transition(task, 'cancelled', {
        ...(start.providerTaskId === undefined ? {} : { providerTaskId: start.providerTaskId }),
        errorCode: 'HUA_TASK_CANCELLED',
      })
      return
    }
    if (start.status === 'failed') {
      this.#transition(task, 'unknown', {
        ...(start.providerTaskId === undefined ? {} : { providerTaskId: start.providerTaskId }),
        errorCode: 'HUA_TASK_SUBMISSION_UNKNOWN',
      })
      return
    }
    if (this.#now() >= task.deadlineAt && start.status === 'running' && start.providerTaskId) {
      this.#transition(task, 'failed', { providerTaskId: start.providerTaskId, errorCode: 'HUA_TASK_DEADLINE_EXCEEDED' })
      return
    }
    if (start.status === 'succeeded') {
      await this.#saveProviderResult(task, start)
      return
    }
    if (!start.providerTaskId) {
      this.#transition(task, 'unknown', { errorCode: 'HUA_TASK_SUBMISSION_UNKNOWN' })
      return
    }
    const nextPollAt = this.#nextPoll(task, 0, start.retryAfterMs)
    if (task.source === 'cloud') attempt.reconciling = start.reconciling === true
    const running = this.#transition(task, 'running', {
      providerTaskId: start.providerTaskId, nextPollAt, ...(start.usage && { usageJson: JSON.stringify(start.usage) }),
    })
    if (running.cancelRequestedAt !== undefined) {
      await this.#waitCloudCancel(running, attempt, this.#cancelOnce(running, attempt, start.providerTaskId))
    }
    await this.#poll(running, attempt, start.providerTaskId, nextPollAt)
  }

  #recordCall(task: GenTask, operation: 'start' | 'poll' | 'cancel', startedAt: number, outcome: GenerationCallFinishedEvent['outcome'], usage?: Readonly<Record<string, number>>, billable = false): void {
    const measured = providerMeasurement(usage)
    const costRef = chargeAmount(task.estimate.amount, usage)
    const initiator = task.retryInitiator ?? task.origin.initiator
    const event: GenerationCallFinishedEvent = {
      // 进程可能在费用入账后、保存结果前退出。恢复同一回执只能结算一次。
      callRef: billable ? chargeRef(task.id, task.attempt) : `generation:${task.id}:${task.attempt}:${operation}:${randomUUID()}`,
      operation,
      ...(initiator.author === 'agent' ? { sessionId: initiator.sessionId } : {}),
      taskId: task.id, connectionId: ConnectionIdSchema.parse(task.connectionId), source: task.source, modelKey: task.model,
      ...(billable ? { currency: task.estimate.currency, costRef } : {}),
      metric: measured.metric, quantity: measured.quantity, latencyMs: Math.max(0, this.#now() - startedAt), outcome, createdAt: this.#now(),
    }
    // 先保存实收回执。下载、取消和显式重试都不能覆盖尚未入账的费用。
    if (billable) {
      this.dependencies.database.transaction(db => {
        db.run(`
          INSERT INTO gen_task_pending_charges
            (call_ref,task_id,attempt,operation,currency,cost_ref,metric,quantity,latency_ms,created_at)
          VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(call_ref) DO NOTHING`, [
          event.callRef, task.id, task.attempt, operation, task.estimate.currency, costRef,
          event.metric, event.quantity, event.latencyMs, event.createdAt,
        ])
        if (task.status === 'running' && task.errorCode === 'HUA_TASK_PERSISTENCE_FAILED') {
          db.run("UPDATE gen_tasks SET error_code=NULL WHERE id=? AND status='running' AND status_version=?", [task.id, task.statusVersion])
        }
      })
    }
    try { this.dependencies.callFinished?.(event) } catch (error) {
      process.emitWarning(safeError(error), { code: 'HUA_TASK_USAGE_RECORD_FAILED' })
    }
  }

  async #route(id: GenTaskId, attempt: Pick<Attempt, 'controller' | 'connection' | 'token' | 'submission'>): Promise<ResolvedRoute> {
    const { signal } = attempt.controller
    signal.throwIfAborted()
    const { connection, token } = attempt
    const pinned = connection.source === 'cloud' ? this.#matchingBinding(id) : undefined
    if (connection.source === 'cloud' && !pinned) throw new GenTaskError('HUA_TASK_ROUTE_UNAVAILABLE')
    const route = await this.dependencies.resolveRoute(connection, id, token, signal, pinned)
    signal.throwIfAborted()
    if (pinned && (route.cloudAccountId !== pinned.accountId || route.cloudEnvironment !== pinned.environment)) {
      throw new GenTaskError(attempt.submission === 'unsent' ? 'HUA_TASK_APPROVAL_REQUIRED' : 'HUA_TASK_ROUTE_UNAVAILABLE')
    }
    if (route.connectionId !== connection.id || route.source !== connection.source || route.format !== connection.format
      || (route.baseUrl !== undefined && route.baseUrl !== connection.baseUrl)) {
      throw new GenTaskError('HUA_TASK_ROUTE_UNAVAILABLE')
    }
    return route
  }

  #delay(step: number): number {
    const delays = this.#config.pollBackoffMs
    const delay = delays[Math.min(step, delays.length - 1)]
    if (delay === undefined) throw new GenTaskError('HUA_TASK_INVALID_INPUT')
    return delay
  }

  #nextPoll(task: GenTask, step: number, hint = 0): number {
    return Math.min(task.deadlineAt, this.#now() + Math.max(this.#delay(step), Number.isFinite(hint) ? Math.ceil(hint) : 0))
  }

  async #poll(task: GenTask, attempt: Attempt, providerTaskId: string, next: number): Promise<void> {
    const { id } = task
    if (this.#active.get(id) !== attempt) return
    if (((task.source === 'cloud' || attempt.connection.pluginVendor) && this.dependencies.modelKind && !this.dependencies.modelKind(task.model))
      || (attempt.connection.pluginVendor && this.dependencies.channelAvailable?.(attempt.connection, task.model) === false)) {
      this.#pauseForVendor(task)
      return
    }
    const { signal } = attempt.controller
    for (let step = 1; this.#active.get(id) === attempt; step++) {
      await wait(next - this.#now(), signal)
      const pollAt = Math.max(next, this.#now())
      // The gateway caller already polls a pending 202 cancellation.
      if (task.source === 'cloud' && attempt.cancellation) await this.#waitCloudCancel(task, attempt, attempt.cancellation)
      if (signal.aborted) return
      const release = await this.#pollSlots.acquire(attempt.connection.id, signal)
      if (!release) return
      let retryAfterMs: number | undefined
      let completed: { poll: ProviderPoll; startedAt: number } | undefined
      try {
        signal.throwIfAborted()
        if (this.#now() >= task.deadlineAt) {
          this.#expire(id)
          return
        }
        const route = await this.#route(id, attempt)
        signal.throwIfAborted()
        if (this.#now() >= task.deadlineAt) {
          this.#expire(id)
          return
        }
        const caller = this.dependencies.resolveCaller(route.format, attempt.validated.model)
        if (!caller.poll) throw new GenerationError('Polling unsupported', 'HUA_GEN_UNSUPPORTED')
        const startedAt = this.#now()
        try {
          const response = await caller.poll(providerTask(attempt), { ...route, providerTaskId })
          if (response.providerTaskId !== providerTaskId) {
            throw new GenerationError('Poll response returned a different provider task ID', 'HUA_GEN_PROVIDER_FAILED')
          }
          completed = { poll: response, startedAt }
        } catch (error) {
          this.#recordCall(task, 'poll', startedAt, providerCallFailureOutcome(error, signal))
          throw error
        }
      } catch (error) {
        if (this.#active.get(id) !== attempt) return
        if (this.#now() >= task.deadlineAt) {
          this.#expire(id)
          return
        }
        if (this.#pauseIfUnbound(task)) return
        if (error instanceof ProviderCallerError) retryAfterMs = error.retryAfterMs
        if (error instanceof GenTaskError || isPermanentGenerationError(error)) {
          this.#transition(task, 'failed', { errorCode: failureCode(error, task.source) })
          return
        }
      } finally {
        release()
      }
      if (this.#active.get(id) === attempt && this.#pauseIfUnbound(task)) return
      if (completed) {
        const { poll, startedAt } = completed
        try {
          const pollOutcome = poll.status === 'failed'
            ? 'failed'
            : poll.status === 'cancelled'
              ? 'cancelled'
              : 'succeeded'
          this.#recordCall(task, 'poll', startedAt, pollOutcome, poll.usage, poll.status === 'succeeded')
        } catch (error) {
          // 回执表不可写时保留原尝试，禁止下载或释放预留。整个数据库不可写时仍可按远端 ID 重新轮询。
          if (poll.status === 'succeeded') {
            if (this.#active.get(id) !== attempt) {
              this.#saveLateCharge(task, 'poll', startedAt, poll.usage)
              return
            }
            this.#transition(task, 'running', {
              errorCode: 'HUA_TASK_PERSISTENCE_FAILED', usageJson: JSON.stringify(validMetrics(poll.usage)),
            })
          }
          throw error
        }
      }
      if (this.#active.get(id) !== attempt) return
      if (this.#now() >= task.deadlineAt) {
        this.#expire(id)
        return
      }
      const poll = completed?.poll
      if (poll?.status === 'succeeded') {
        await this.#saveProviderResult(task, poll)
        return
      }
      if (poll?.status === 'cancelled') {
        this.#transition(task, 'cancelled', { errorCode: 'HUA_TASK_CANCELLED' })
        return
      }
      if (poll?.status === 'failed') {
        this.#transition(task, 'failed', {
          errorCode: HUA_GEN_ERROR_CODES.find(code => code === poll.errorCode) ?? 'HUA_GEN_PROVIDER_FAILED',
          ...(!poll.outputs?.length && { providerFailureConfirmed: 1 }),
        })
        return
      }
      next = this.#nextPoll(task, step, poll?.retryAfterMs ?? retryAfterMs)
      const updated = this.dependencies.database.transaction(db => db.run(
        "UPDATE gen_tasks SET next_poll_at=? WHERE id=? AND status='running' AND status_version=? AND submission_token=?",
        [next, id, task.statusVersion, attempt.token],
      ))
      if (!Number(updated.changes)) {
        this.#stop(id)
        return
      }
      if (poll && task.source === 'cloud') {
        if (Boolean(attempt.reconciling) !== Boolean(poll.reconciling)) {
          attempt.reconciling = Boolean(poll.reconciling)
          this.#displayRevision++
          this.#notify(this.requireTask(id), task.status)
        }
        if (attempt.cancelAfterPollAt !== undefined && pollAt >= attempt.cancelAfterPollAt) {
          await this.#waitCloudCancel(task, attempt, this.#cancelOnce(task, attempt, providerTaskId))
        }
      }
    }
  }

  #expire(id: GenTaskId): void {
    const attempt = this.#active.get(id)
    if (!attempt && !this.#waitingForVendor.has(id) && !this.#preparing.has(id)) return
    const task = this.requireTask(id)
    if (task.status !== 'running' && task.status !== 'submitting' && task.status !== 'queued') {
      this.#stop(id)
      return
    }
    if (this.#pauseIfUnbound(task)) return
    const unknown = task.status === 'submitting' && attempt?.submission !== 'unsent'
    if (attempt?.submission === 'unsent' && attempt.selection) this.dependencies.releaseConnection(attempt.selection)
    this.#transition(task, unknown ? 'unknown' : 'failed', {
      errorCode: unknown ? 'HUA_TASK_SUBMISSION_UNKNOWN' : 'HUA_TASK_DEADLINE_EXCEEDED',
    })
  }

  #stop(id: GenTaskId, retainVideos = false): void {
    const preparing = this.#preparing.get(id)
    if (preparing) {
      this.#preparing.delete(id)
      clearTimeout(preparing.deadline)
      preparing.controller.abort()
    }
    const waiting = this.#waitingForVendor.get(id)
    if (waiting) {
      clearTimeout(waiting.deadline)
      this.#waitingForVendor.delete(id)
    }
    this.#downloads.get(id)?.abort()
    this.#downloads.delete(id)
    const attempt = this.#active.get(id)
    if (!attempt) return
    this.#active.delete(id)
    clearTimeout(attempt.deadline)
    attempt.controller.abort()
    if (!retainVideos && !this.#disposed) attempt.cleanupVideos?.()
  }

  async #download(id: GenTaskId, liveOutputs?: readonly ProviderOutput[]): Promise<void> {
    if (this.#disposed) return
    const task = this.requireTask(id)
    if (task.status !== 'downloading' || this.#pauseIfUnbound(task)) return
    let outputs = liveOutputs ?? readOutputs(this.dependencies.database.read(db => db.get('SELECT provider_result_json FROM gen_tasks WHERE id=?', [id])?.provider_result_json))
    if (!outputs.length) {
      this.#transition(task, 'failed', { errorCode: 'HUA_TASK_DOWNLOAD_FAILED' })
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    this.#downloads.set(id, controller)
    const resources: GenTaskResource[] = []
    // 短期地址只在本次下载中使用。重启或签名失效后按网关 ID 重新取。
    const links = new Map(outputs.flatMap(({ slot = 'default', url }) => url === undefined ? [] : [[slot, url] as const]))
    try {
      for (let ordinal = 0; ordinal < outputs.length; ordinal += 1) {
        const output = outputs[ordinal]
        if (!output) continue
        const media = task.source === 'cloud'
          // 未交付的原件可能已被媒体库回收，此时重新下载。
          ? this.#importedMedia(output) ?? await this.#importCloudOutput(task, output, links, controller, ({ id: mediaObjectId }, db) => {
            const saved = outputs.with(ordinal, { ...output, mediaObjectId })
            this.#saveImported(db, task, saved)
            outputs = saved
          })
          : await this.#importOutput(output, signal)
        signal.throwIfAborted()
        if (!media || (output.bytes !== undefined && output.bytes !== media.bytes)
          || (output.mimeType !== undefined && output.mimeType !== media.mime)
          || (output.sha256 !== undefined && output.sha256 !== media.sha256)) throw new GenTaskError('HUA_TASK_DOWNLOAD_FAILED')
        resources.push({ role: 'output', slot: output.slot ?? 'default', mediaId: media.id, ordinal })
      }
      const now = this.#now()
      this.dependencies.database.transaction(db => {
        if (db.get("SELECT id FROM gen_tasks WHERE id=? AND status='downloading'", [id]) === undefined) throw new GenTaskError('HUA_TASK_STATE_CONFLICT')
        for (const resource of resources) {
          this.dependencies.mediaStore.ref(resource.mediaId, { kind: 'task', id: String(id), role: TASK_OWNER_ROLE }, db)
          db.run('INSERT INTO gen_task_resources(task_id,role,slot,media_id,ordinal) VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING',
            [id, resource.role, resource.slot, resource.mediaId, resource.ordinal])
        }
        updateTaskState(this.dependencies.mediaStore, db, task, 'succeeded', now, { settledAt: now, providerResultJson: null })
        if (task.draft.realPersonMode) this.dependencies.mediaReview?.release(db, id)
        db.run("UPDATE gen_task_attempts SET state='succeeded',settled_at=? WHERE task_id=? AND attempt=?", [now, id, task.attempt])
      })
    } catch (error) {
      if (signal.aborted || this.#pauseIfUnbound(task)) return
      if (task.source === 'cloud' && this.#waitForVendor(task, error)) return
      // 其他错误码会让重试重新生成，已付款的结果只能按下载失败保留。
      const code = error instanceof GenTaskError && error.code === 'HUA_TASK_RESULT_EXPIRED' ? error.code : 'HUA_TASK_DOWNLOAD_FAILED'
      this.#transition(task, 'failed', {
        errorCode: code, errorDetail: safeError(error),
        ...(code === 'HUA_TASK_RESULT_EXPIRED' && { providerResultJson: null }),
      })
      return
    } finally {
      if (this.#downloads.get(id) === controller) this.#downloads.delete(id)
    }
    this.#notify(this.requireTask(id), 'downloading')
  }

  /** 与原件在同一事务中记下媒体 ID，崩溃后该槽位不再依赖远端对象。 */
  #saveImported(db: SqliteSession, task: GenTask, outputs: readonly ProviderOutput[]): void {
    const result = db.run(`UPDATE gen_tasks SET provider_result_json=?
      WHERE id=? AND status='downloading' AND status_version=? AND attempt=?`,
    [persistOutputs(task, outputs), task.id, task.statusVersion, task.attempt])
    if (Number(result.changes) !== 1) throw new GenTaskError('HUA_TASK_STATE_CONFLICT')
  }

  /** 只有文件确实缺失才算没有原件。损坏或隔离的原件仍然报错。 */
  #importedMedia(output: ProviderOutput) {
    if (!output.mediaObjectId) return
    try {
      return this.dependencies.mediaStore.get(MediaObjectIdSchema.parse(output.mediaObjectId))
    } catch (error) {
      if (error instanceof MediaError && error.code === 'HUA_MEDIA_FILE_MISSING') return
      throw error
    }
  }

  async #importCloudOutput(
    task: GenTask, output: ProviderOutput, links: Map<string, string>, controller: AbortController,
    onCommit: NonNullable<ImportOptions['onCommit']>,
  ) {
    const { mediaStore } = this.dependencies
    const { signal } = controller
    const { slot = 'default', sha256, bytes, mimeType: mime } = output
    for (let retry = 0; ; retry++) {
      let retryAfterMs: number | undefined
      try {
        const validated = this.dependencies.validate(task.draft, 'recovery')
        const token = this.dependencies.database.read(db => db.get('SELECT submission_token FROM gen_tasks WHERE id=?', [task.id])?.submission_token)
        const attempt = { controller, validated, connection: this.#boundConnection(task, validated), token: text(token), submission: 'recovering' as const }
        const route = await this.#route(task.id, attempt)
        if (!links.has(slot)) await this.#renewLinks(task, attempt, route, links)
        const url = links.get(slot)
        // 对象是否到期以网关为准，避免本机时钟偏差误判已付款的结果。
        if (url === undefined) throw new GenTaskError('HUA_TASK_RESULT_EXPIRED')
        if (!route.acceptsDownload?.(url)) throw new GenTaskError('HUA_TASK_DOWNLOAD_FAILED')
        const target = new URL(url)
        const local = ['localhost', '127.0.0.1', '[::1]'].includes(target.hostname)
        return await mediaStore.importUrl(url, {
          purpose: 'generation_output', signal, maxRedirects: 0, onCommit,
          ...(local && { cloudLoopbackOrigin: target.origin }),
          expected: { ...(sha256 !== undefined && { sha256 }), ...(bytes !== undefined && { bytes }), ...(mime !== undefined && { mime }) },
        })
      } catch (error) {
        signal.throwIfAborted()
        if (retry >= this.#config.downloadRetryLimit || error instanceof GenTaskError || isPermanentGenerationError(error)
          || (error instanceof MediaError && error.code !== 'HUA_MEDIA_REMOTE_FETCH_FAILED')) throw error
        // 网络中断时保留原地址，媒体库可从断点继续。
        if (error instanceof MediaError && error.reason === 'LINK_REJECTED') links.clear()
        if (error instanceof ProviderCallerError) retryAfterMs = error.retryAfterMs
      }
      await wait(Math.max(this.#delay(retry), retryAfterMs ?? 0), signal)
      signal.throwIfAborted()
    }
  }

  /** 按网关 ID 免费重查快照，为全部槽位换取新的下载地址。 */
  async #renewLinks(
    task: GenTask, attempt: Pick<Attempt, 'controller' | 'connection' | 'validated'>, route: ConnectionRoute, links: Map<string, string>,
  ): Promise<void> {
    const { providerTaskId } = task
    const { signal } = attempt.controller
    const caller = this.dependencies.resolveCaller(route.format, attempt.validated.model)
    if (!providerTaskId || !caller.poll) throw new GenTaskError('HUA_TASK_DOWNLOAD_FAILED')
    const release = await this.#pollSlots.acquire(attempt.connection.id, signal)
    if (!release) return
    const startedAt = this.#now()
    let receipt: ProviderPoll
    try {
      receipt = await caller.poll(providerTask(attempt), { ...route, providerTaskId })
    } catch (error) {
      this.#recordCall(task, 'poll', startedAt, providerCallFailureOutcome(error, signal))
      throw error
    } finally {
      release()
    }
    this.#recordCall(task, 'poll', startedAt, 'succeeded')
    signal.throwIfAborted()
    if (receipt.status !== 'succeeded' || receipt.providerTaskId !== providerTaskId) throw new GenTaskError('HUA_TASK_DOWNLOAD_FAILED')
    links.clear()
    for (const { slot = 'default', url } of receipt.outputs ?? []) if (url !== undefined) links.set(slot, url)
  }

  async #importOutput(output: ProviderOutput, signal: AbortSignal) {
    const { mediaStore } = this.dependencies
    if (output.mediaObjectId) return mediaStore.get(MediaObjectIdSchema.parse(output.mediaObjectId))
    if (!output.url) throw new GenTaskError('HUA_TASK_DOWNLOAD_FAILED')
    const expiresAt = output.expiresAt ?? Infinity
    for (let retry = 0; ; retry++) {
      signal.throwIfAborted()
      const remaining = expiresAt - this.#now()
      if (remaining <= 0) throw new GenTaskError('HUA_TASK_RESULT_EXPIRED')
      // MED's own timeout is bounded by the maximum Node timer delay.
      const expiry = new AbortController()
      const timer = remaining <= 2147483647 ? setTimeout(() => { expiry.abort() }, remaining) : undefined
      try {
        const media = await mediaStore.importUrl(output.url, {
          purpose: 'generation_output', signal: AbortSignal.any([signal, expiry.signal]),
        })
        expiry.signal.throwIfAborted()
        return media
      } catch (error) {
        signal.throwIfAborted()
        if (expiry.signal.aborted || expiresAt <= this.#now()) throw new GenTaskError('HUA_TASK_RESULT_EXPIRED')
        if (retry >= this.#config.downloadRetryLimit || (error instanceof MediaError && error.code !== 'HUA_MEDIA_REMOTE_FETCH_FAILED')) throw error
      } finally {
        clearTimeout(timer)
      }
      await wait(Math.min(this.#delay(retry), expiresAt - this.#now()), signal)
    }
  }

  // 迟到回执只能更新原尝试。按任务 ID 处理后台错误会中止已经开始的重试。
  #saveLateCharge(task: GenTask, operation: 'start' | 'poll', startedAt?: number, usage?: Readonly<Record<string, number>>): void {
    const now = this.#now()
    const receipt = {
      operation, currency: task.estimate.currency, costRef: chargeAmount(task.estimate.amount, usage),
      ...providerMeasurement(usage), latencyMs: Math.max(0, now - (startedAt ?? now)), createdAt: now,
    }
    try {
      this.dependencies.database.transaction(db => {
        db.run('UPDATE gen_task_attempts SET late_charge=? WHERE task_id=? AND attempt=? AND late_charge IS NULL',
          [JSON.stringify(receipt), task.id, task.attempt])
      })
    } catch (error) {
      process.emitWarning(safeError(error), { code: 'HUA_TASK_PERSISTENCE_FAILED' })
    }
  }

  async #deferStartCharge(task: GenTask, start: ProviderStart): Promise<void> {
    const outputs = start.outputs ?? []
    const inline = outputs.some(isInlineOutput)
    // 先保存实收并停止提交计时器。内联输出暂存中断时，重启仍先补账再报告下载失败。
    const pending = this.#transition(task, 'submitting', {
      errorCode: 'HUA_TASK_PERSISTENCE_FAILED', usageJson: JSON.stringify(validMetrics(start.usage)),
      ...(start.providerTaskId && { providerTaskId: start.providerTaskId }),
      providerResultJson: persistOutputs(task, inline ? [] : outputs),
    })
    if (!inline) return
    const controller = new AbortController()
    this.#downloads.set(task.id, controller)
    try {
      const staged = await this.#stageOutputs(outputs, controller.signal)
      controller.signal.throwIfAborted()
      this.#transition(pending, 'submitting', {
        errorCode: 'HUA_TASK_PERSISTENCE_FAILED', providerResultJson: persistOutputs(task, staged),
      })
    } finally {
      this.#downloads.delete(task.id)
    }
  }

  async #stageOutputs(results: readonly ProviderOutput[], signal: AbortSignal): Promise<ProviderOutput[]> {
    const outputs: ProviderOutput[] = []
    // Inline output must pass through MED staging before the result can be persisted.
    for (const output of results) {
      if (!isInlineOutput(output)) {
        outputs.push(output)
        continue
      }
      const url = output.url.trimStart()
      const header = /^data:([\w.+-]+\/[\w.+-]+);base64,/i.exec(url)
      if (!header?.[1]) throw new GenTaskError('HUA_TASK_DOWNLOAD_FAILED')
      const bytes = Buffer.from(url.slice(header[0].length), 'base64')
      const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(bytes); controller.close() } })
      const media = await this.dependencies.mediaStore.importStream(stream, { purpose: 'generation_output', signal, mimeHint: header[1] })
      signal.throwIfAborted()
      outputs.push({ mediaObjectId: media.id, bytes: media.bytes, mimeType: media.mime })
    }
    return outputs
  }

  async #saveProviderResult(task: GenTask, result: ProviderStart | ProviderPoll): Promise<void> {
    const attempt = this.#active.get(task.id)
    if (!attempt) return
    const { signal } = attempt.controller
    let outputs: ProviderOutput[]
    try {
      outputs = await this.#stageOutputs(result.outputs ?? [], signal)
      signal.throwIfAborted()
    } catch (error) {
      if (!signal.aborted) this.#transition(task, 'failed', { errorCode: 'HUA_TASK_DOWNLOAD_FAILED', errorDetail: safeError(error) })
      return
    }
    this.#transition(task, 'downloading', {
      ...(result.providerTaskId && { providerTaskId: result.providerTaskId }),
      providerResultJson: persistOutputs(task, outputs),
      ...(result.usage && { usageJson: JSON.stringify(result.usage) }),
    })
    await this.#download(task.id, task.source === 'cloud' ? outputs : undefined)
  }

  #writeTransition(db: SqliteSession, task: GenTask, to: GenTaskStatus, fields: TransitionFields): void {
    const { id, status, attempt } = task
    const now = this.#now()
    const settledAt = isSettled(to) ? now : null
    const token = this.#active.get(id)?.token
    updateTaskState(this.dependencies.mediaStore, db, task, to, now, { nextPollAt: null, ...fields, settledAt }, token)
    if (settledAt !== null && task.draft.realPersonMode) this.dependencies.mediaReview?.release(db, id)
    if (status !== 'queued') db.run('UPDATE gen_task_attempts SET state=?,settled_at=?,error_code=? WHERE task_id=? AND attempt=?', [
      to, settledAt, fields.errorCode ?? null, id, attempt,
    ])
  }

  #transition(task: GenTask, to: GenTaskStatus, fields: TransitionFields): GenTask {
    const { id, status } = task
    this.dependencies.database.transaction(db => { this.#writeTransition(db, task, to, fields) })
    this.#paused.delete(id)
    if (to !== 'running') this.#stop(id, to === 'unknown')
    if (isSettled(to)) this.#modelDisplay.delete(id)
    const updated = this.requireTask(id)
    this.#notify(updated, status)
    return updated
  }

  requireTask(id: string): GenTask {
    const task = this.dependencies.database.read(db => readTask(db, GenTaskIdSchema.parse(id), this.#active, this.dependencies, this.#displayRevision, this.#offline, this.#modelDisplay))
    if (!task) throw new GenTaskError('HUA_TASK_NOT_FOUND')
    return task
  }

  #notify(task: GenTask, previous?: GenTaskStatus): void {
    const listeners = this.#listeners.get(String(task.id))
    if (listeners) for (const listener of [...listeners]) listener(task, previous)
    this.dependencies.emit?.('hua/task/updated', task, previous)
    if (isSettled(task.status)) this.dependencies.emit?.('hua/task/settled', task, previous)
  }
}

/** The TSK plugin name used by Hua's Host profile. */
export const name = 'hua-gen-tasks'
export const inject = ['huaDb', 'generation', 'generationRouteResolver', 'connections', 'mediaStore', 'jobs']

declare module '@deepseek-ai/dsh-jobs' {
  interface JobKindMap {
    'hua-generation': 'hua-generation'
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context { genTasks: GenTasks }
  interface Events {
    /**
     * 发起工具为本会话的终态通知补充关联结果。未认领的任务沿用通用通知。
     * @mode bail
     * @param task 已核对会话和状态版本的生成任务。
     */
    'hua/task/describe-result'(task: GenTask): {
      readonly summary: string
      readonly result: Readonly<Record<string, string>>
    } | undefined
    /**
     * An unsettled task rejoined scheduling at startup.
     * @mode emit
     * @param id Local task ID.
     * @param status Persisted state before reconciliation.
     */
    'hua/task/recovered'(id: GenTaskId, status: GenTaskStatus): void
    /**
     * 在请求厂商取消前停止派发后继。任务本身仍可能成功。
     * @mode emit
     * @param task - 收到取消请求时的任务。
     */
    'hua/task/cancel-requested'(task: GenTask): void
    /**
     * A task state transaction committed.
     * @mode emit
     * @param task Task projection after the transition.
     * @param previousStatus Prior state, if any.
     */
    'hua/task/updated'(task: GenTask, previousStatus?: GenTaskStatus): void
    /**
     * A task settled into success, failure, cancellation, or an unknown provider outcome.
     * @mode emit
     * @param task Settled task projection.
     * @param previousStatus Prior state, if any.
     */
    'hua/task/settled'(task: GenTask, previousStatus?: GenTaskStatus): void
    /**
     * A provider start, poll, or cancellation call completed.
     * @mode emit
     * @param event Safe operation usage attribution.
     */
    'hua/generation/call-finished'(event: GenerationCallFinishedEvent): void
  }
}

/** Install the persistent service and register TSK-owned local media references. */
export function apply(ctx: Context, config: Config): void {
  ctx.effect(() => ctx.huaDb.registerMigrations('gen_tasks', GEN_TASK_MIGRATIONS), 'gen_tasks migrations')
  ctx.effect(() => ctx.huaDb.registerMigrations('local_tasks', LOCAL_TASK_MIGRATIONS), 'local_tasks migrations')
  registerRestartProbe(ctx, 'compose', () => ctx.huaDb.read(db => ({
    count: integer(db.get("SELECT COUNT(*) AS count FROM local_tasks WHERE kind='compose' AND status IN ('queued','running')")?.count),
  })))
  registerRestartProbe(ctx, 'generation', () => {
    const account = ctx.get('huaAccount')
    const phase = account?.state().phase
    const binding = phase === 'signed-in' || phase === 'offline' ? account?.current() : null
    // Until the Host can identify the offline account, keep its pending work protected.
    const unresolved = !binding && (phase === 'offline' || phase === 'loading')
    const row = ctx.huaDb.read(db => db.get(`SELECT COUNT(*) AS count, MAX(deadline_at) AS until FROM gen_tasks
      WHERE status IN ('queued','submitting','running','downloading')
        AND (connection_source <> 'cloud' OR ? OR (cloud_account_id=? AND cloud_environment=?))`,
      [unresolved ? 1 : 0, binding?.accountId ?? null, binding?.environment ?? null]))
    return { count: integer(row?.count), ...(row?.until !== null && { until: integer(row?.until) }) }
  })
  ctx.effect(() => ctx.mediaStore.registerOwnerKind('task', 'local'), 'gen_tasks media owner')
  const localTasks = createPersistentLocalTasks({
    database: ctx.huaDb,
    events: ctx,
    dispatch: { onError(error) { ctx.logger.warn('本地任务调度中断', error) } },
    startJob: spec => ctx.jobs.start(spec),
  })
  ctx.effect(() => () => { localTasks.dispose() }, 'hua-local-tasks.lifecycle')
  ctx.provide('localTasks', localTasks)
  const reviewWaiters = new Set<() => void>()
  ctx.inject(['mediaReview'], () => {
    for (const resume of reviewWaiters) resume()
  })
  const service = new GenTasksService({
    database: ctx.huaDb, config,
    validate: (draft, phase) => ctx.generation.validate(draft, phase),
    modelKind: key => ctx.generation.listModels().find(model => model.key === key)?.kind,
    estimate: task => ctx.generation.estimate(task),
    quoteCloud: (task, signal) => ctx.generation.quote(task, 'cloud', signal),
    get mediaReview() { return ctx.get('mediaReview') },
    async waitForMediaReview(signal) {
      const review = ctx.get('mediaReview')
      if (review && !review.lifetime.aborted) return
      const ready = Promise.withResolvers<void>()
      const resume = () => { ready.resolve() }
      reviewWaiters.add(resume)
      signal.addEventListener('abort', resume, { once: true })
      try {
        signal.throwIfAborted()
        await ready.promise
      } finally {
        signal.removeEventListener('abort', resume)
        reviewWaiters.delete(resume)
      }
    },
    candidates: request => ctx.connections.selector.candidates(request),
    selectConnection: request => ctx.connections.select(request),
    reportConnectionSuccess: selection => { ctx.connections.selector.reportSuccess(selection) },
    reportConnectionFailure: (selection, errorCode) => { ctx.connections.selector.reportFailure(selection, errorCode) },
    releaseConnection: selection => { ctx.connections.selector.release(selection) },
    listConnections: kind => ctx.connections.list(kind),
    channelAvailable: (record, model) => ctx.connections.selector.vendors.serves(record, model),
    currentCloudBinding: () => {
      const account = ctx.get('huaAccount')
      return account?.state().phase === 'signed-in' ? account.current() : null
    },
    resolveRoute: (...args) => ctx.generationRouteResolver.resolve(...args),
    submit: (task, route) => ctx.generation.submit(task, route),
    resolveCaller: (format, model) => ctx.generation.callers.resolve(format, model),
    startJob: spec => ctx.jobs.start(spec),
    canvas: () => ctx.get('canvas'),
    mediaStore: ctx.mediaStore,
    recovered: (id, status) => { ctx.emit('hua/task/recovered', id, status) },
    emit: (event, task, previous) => { ctx.emit(event, task, previous) },
    callFinished: event => { ctx.emit('hua/generation/call-finished', event) },
  })
  ctx.effect(() => () => { service.dispose() }, 'hua-gen-tasks.lifecycle')
  ctx.provide('genTasks', service)
  ctx.on('hua/connections/vendor-changed', event => { service.vendorChanged(event) })
  ctx.inject(['huaAccount'], scope => {
    const watcher = new AbortController()
    scope.effect(() => () => { watcher.abort() }, 'hua-gen-tasks.account')
    void (async () => {
      for await (const state of scope.huaAccount.watch(watcher.signal)) {
        if (watcher.signal.aborted) return
        service.refreshCloudDisplay(state.phase === 'offline')
        service.pauseCloudDownloads()
        if (state.phase === 'signed-in') service.resumeCloudTasks()
      }
    })().catch((error: unknown) => {
      if (!watcher.signal.aborted) scope.logger.warn('云端任务账号监听中断', safeError(error))
    })
  })
  ctx.inject(['canvas'], scope => {
    scope.effect(() => scope.mediaStore.registerOwnerScope('task', taskProjectScope(scope.huaDb, scope.canvas)), 'gen_tasks media project scope')
  })
}

/**
 * Resolves `task` media owners through the canvas recorded in the task origin.
 * @param database - Host database holding `gen_tasks`.
 * @param canvas - Canvas service that maps the origin canvas to its project.
 * @returns MED owner scope; unknown tasks and deleted or unscoped canvases grant no project.
 */
export function taskProjectScope(database: HuaDb, canvas: Pick<CanvasService, 'get'>): MediaOwnerScope {
  return (id, role) => {
    // Input pins keep bytes alive during a task but cannot grant the task access to them.
    if (role !== undefined && role !== TASK_OWNER_ROLE) return undefined
    const row = database.read(db => db.get('SELECT origin_json FROM gen_tasks WHERE id=?', [id]))
    return row && canvasProject(canvas, parseOrigin(row.origin_json).canvasId)
  }
}

// 用量服务可能在任务表迁移前恢复旧回执。旧提交的发起人和估价始终来自原任务。
function billingFields(db: SqliteSession) {
  const migrated = db.get("SELECT 1 FROM pragma_table_info('gen_task_attempts') WHERE name='retry_approval_json'")
  function fields(alias: 't' | 'a') {
    const approval = migrated ? `${alias}.retry_approval_json` : 'NULL'
    return {
      payer: `coalesce(${approval}, t.origin_json)`,
      estimate: `CASE WHEN ${approval} IS NULL THEN t.cost_estimate_json ELSE json_extract(${approval},'$.estimate') END`,
    }
  }
  return { current: fields('t'), attempt: fields('a') }
}

/**
 * 按会话读取待结算的生成预留，不受任务列表分页限制。显式重试也不能抹掉旧的未决提交。
 * @param db - Host 本地只读连接。
 * @param sessionId - 发起调用的会话。
 * @returns 每次提交对应的工具调用、预留金额与用量去重键。
 */
export function readTaskReservations(db: SqliteSession, sessionId: SessionId) {
  // 只有文本工具的 Host 可以不安装 TSK。
  if (!db.get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='gen_tasks'")) return []
  const { current, attempt } = billingFields(db)
  const rows = db.all(`
    SELECT id, json_extract(${current.payer},'$.initiator') AS initiator, ${current.estimate} AS cost_estimate_json,
      attempt + (status='queued') AS attempt,
      CASE WHEN status IN ('running','submitting') AND error_code='HUA_TASK_PERSISTENCE_FAILED' THEN usage_json END AS receipt
    FROM gen_tasks t
    WHERE status IN ('queued','submitting','running','downloading','unknown')
      AND json_extract(${current.payer},'$.initiator.sessionId')=?
    UNION ALL
    SELECT t.id, json_extract(${attempt.payer},'$.initiator'), ${attempt.estimate}, a.attempt, NULL
    FROM gen_task_attempts a JOIN gen_tasks t ON a.task_id=t.id
    WHERE a.state='unknown' AND (a.attempt<t.attempt OR t.status<>'unknown')
      AND json_extract(${attempt.payer},'$.initiator.sessionId')=?`, [sessionId, sessionId])
  return rows.map(row => {
    const initiator = TaskInitiatorSchema.parse(parseJson(row.initiator))
    const estimate = parseJson(row.cost_estimate_json)
    if (initiator.author !== 'agent' || !estimate || typeof estimate !== 'object'
      || !('amount' in estimate) || typeof estimate.amount !== 'number' || !Number.isFinite(estimate.amount) || estimate.amount < 0
      || !('currency' in estimate) || typeof estimate.currency !== 'string' || !estimate.currency.trim()) {
      throw new GenTaskError('HUA_TASK_INVALID_INPUT')
    }
    const usage = row.receipt === null ? undefined : readReceiptUsage(row.receipt)
    return {
      callId: initiator.callId, currency: estimate.currency.trim(), amount: Math.max(estimate.amount, chargeAmount(estimate.amount, usage)),
      chargeRef: chargeRef(GenTaskIdSchema.parse(row.id), integer(row.attempt)),
    }
  })
}

/** 流程在任务提交后、绑定任务 ID 前也可按幂等键确认移交。 */
export function hasGenerationTask(db: SqliteSession, key: string): boolean {
  return !!db.get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='gen_tasks'")
    && !!db.get('SELECT 1 FROM gen_tasks WHERE idempotency_key=?', [key])
}

function hasPendingChargesTable(db: SqliteSession): boolean {
  return !!db.get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='gen_task_pending_charges'")
}

function hasLateCharges(db: SqliteSession): boolean {
  return !!db.get("SELECT 1 FROM pragma_table_info('gen_task_attempts') WHERE name='late_charge'")
}

/** 用量服务可先于 TSK 加载。按原提交尝试恢复回执，不读取当前重试的连接。 */
export function readPendingCharges(db: SqliteSession, sessionId?: SessionId) {
  if (!hasPendingChargesTable(db)) return []
  const { attempt } = billingFields(db)
  const filter = [sessionId ?? null, sessionId ?? null]
  const rows = db.all(`
    SELECT p.*, json_extract(${attempt.payer},'$.initiator') AS initiator, t.model_key, t.connection_source, a.connection_id
    FROM gen_task_pending_charges p JOIN gen_tasks t ON t.id=p.task_id
    JOIN gen_task_attempts a ON a.task_id=p.task_id AND a.attempt=p.attempt
    WHERE ? IS NULL OR json_extract(${attempt.payer},'$.initiator.sessionId')=?`,
  filter)
  if (hasLateCharges(db)) {
    rows.push(...db.all(`
      SELECT a.task_id, a.attempt, 'generation:' || a.task_id || ':' || a.attempt || ':charge' AS call_ref,
        json_extract(${attempt.payer},'$.initiator') AS initiator, t.model_key, t.connection_source, a.connection_id,
        json_extract(late_charge,'$.operation') AS operation, json_extract(late_charge,'$.currency') AS currency,
        json_extract(late_charge,'$.costRef') AS cost_ref, json_extract(late_charge,'$.metric') AS metric,
        json_extract(late_charge,'$.quantity') AS quantity, json_extract(late_charge,'$.latencyMs') AS latency_ms,
        json_extract(late_charge,'$.createdAt') AS created_at
      FROM gen_task_attempts a JOIN gen_tasks t ON t.id=a.task_id
      WHERE a.late_charge IS NOT NULL AND (? IS NULL OR json_extract(${attempt.payer},'$.initiator.sessionId')=?)`, filter))
  }
  return rows.map(row => {
    const taskId = GenTaskIdSchema.parse(row.task_id)
    const initiator = TaskInitiatorSchema.parse(parseJson(row.initiator))
    const { operation, connection_source: source, cost_ref: costRef, quantity } = row
    if (row.call_ref !== chargeRef(taskId, integer(row.attempt)) || (operation !== 'start' && operation !== 'poll')
      || (source !== 'byok' && source !== 'cloud') || typeof costRef !== 'number' || !Number.isFinite(costRef)
      || typeof quantity !== 'number' || !Number.isFinite(quantity)) throw new GenTaskError('HUA_TASK_INVALID_INPUT')
    return {
      taskId, callRef: text(row.call_ref), operation, source, outcome: 'succeeded',
      ...(initiator.author === 'agent' && { sessionId: initiator.sessionId, callId: initiator.callId }),
      connectionId: ConnectionIdSchema.parse(row.connection_id), modelKey: text(row.model_key),
      currency: text(row.currency), costRef, metric: text(row.metric), quantity,
      latencyMs: integer(row.latency_ms), createdAt: integer(row.created_at),
    } satisfies GenerationCallFinishedEvent
  })
}

/** 只在确认同一尝试已入账的用量写事务内清除待结算记录。 */
export function acknowledgeCharge(db: SqliteSession, callRef: string): void {
  if (hasLateCharges(db)) {
    db.run(`UPDATE gen_task_attempts SET late_charge=NULL WHERE late_charge IS NOT NULL
      AND 'generation:' || task_id || ':' || attempt || ':charge'=?`, [callRef])
  }
  if (hasPendingChargesTable(db)) db.run('DELETE FROM gen_task_pending_charges WHERE call_ref=?', [callRef])
}

function chargeRef(id: GenTaskId, attempt: number): string {
  return `generation:${id}:${attempt}:charge`
}

function chargeAmount(estimate: number, usage?: Readonly<Record<string, number>>): number {
  return reportedAmount(usage) ?? estimate
}

function readReceiptUsage(value: unknown): Record<string, number> {
  const usage = parseJson(value)
  if (!usage || typeof usage !== 'object' || Array.isArray(usage)) throw new GenTaskError('HUA_TASK_INVALID_INPUT')
  const metrics: Record<string, number> = {}
  for (const [key, amount] of Object.entries(usage)) {
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0) throw new GenTaskError('HUA_TASK_INVALID_INPUT')
    metrics[key] = amount
  }
  return metrics
}

function validMetrics(usage?: Readonly<Record<string, number>>) {
  return Object.fromEntries(Object.entries(usage ?? {}).filter((entry): entry is [string, number] => Number.isFinite(entry[1]) && entry[1] >= 0))
}

function providerMeasurement(usage?: Readonly<Record<string, number>>): { metric: string; quantity: number } {
  const safe = validMetrics(usage)
  const images = safe.images ?? safe.generated_images
  if (images !== undefined) return { metric: 'image', quantity: images }
  const duration = safe.durationSeconds ?? safe.duration_seconds
  if (duration !== undefined) return { metric: 'duration_second', quantity: duration }
  const tokens = safe.total_tokens ?? safe.token_count ?? (safe.input_tokens !== undefined || safe.output_tokens !== undefined ? (safe.input_tokens ?? 0) + (safe.output_tokens ?? 0) : undefined)
  if (tokens !== undefined) return { metric: 'token', quantity: tokens }
  return { metric: 'call', quantity: 1 }
}

// 厂商的原始用量可包含嵌套的 token 明细。只读实扣字段，待补账的回执仍按数值表严格校验。
function reportedAmount(usage: unknown): number | undefined {
  if (!usage || typeof usage !== 'object') return
  const amount = 'actualAmount' in usage ? usage.actualAmount : 'costRef' in usage ? usage.costRef : undefined
  return typeof amount === 'number' && Number.isFinite(amount) && amount >= 0 ? amount : undefined
}

// 异步图片也能按令牌找回，和视频共用尝试表中的 video_route_json。
const ByokRouteSchema = ConnectionRecordSchema.pick({ format: true, baseUrl: true, endpoints: true, modelAliases: true, settings: true })

function recordSubmission(db: SqliteSession, id: GenTaskId, now: number, connection: ConnectionRecord) {
  const { source, baseUrl, format, endpoints, modelAliases, settings } = connection
  const route = source === 'byok' ? JSON.stringify({ baseUrl, format, endpoints, modelAliases, settings }) : null
  db.run(`INSERT INTO gen_task_attempts(task_id,attempt,submission_token,connection_id,state,started_at,retry_approval_json,video_route_json)
    SELECT id,attempt,submission_token,connection_id,'submitting',?,retry_approval_json,? FROM gen_tasks WHERE id=?`, [now, route, id])
}

function readTask(db: SqliteSession, id: string, active: ReadonlyMap<GenTaskId, Attempt>, dependencies: GenTaskDependencies, revision: number, offline: boolean,
  modelDisplays: ReadonlyMap<GenTaskId, ModelTaskDisplay>): GenTask | undefined {
  const row = db.get(`SELECT *,json_extract(retry_approval_json,'$.initiator') AS retry_initiator,
    json_extract(retry_approval_json,'$.estimate') AS retry_estimate FROM gen_tasks WHERE id=?`, [id])
  if (!row) return undefined
  const origin = parseOrigin(row.origin_json)
  const retryInitiator = row.retry_approval_json === null ? undefined : TaskInitiatorSchema.parse(parseJson(row.retry_initiator))
  if (retryInitiator?.author === 'person') throw new GenTaskError('HUA_TASK_INVALID_INPUT')
  const taskId = GenTaskIdSchema.parse(row.id)
  const delivered = row.status === 'succeeded' || (row.connection_source === 'cloud'
    && (row.status === 'downloading' || row.error_code === 'HUA_TASK_DOWNLOAD_FAILED' || row.error_code === 'HUA_TASK_RESULT_EXPIRED'))
  const actualAmount = delivered && row.usage_json !== null
    ? reportedAmount(parseJson(row.usage_json)) : undefined
  const output = {
    ...(actualAmount !== undefined && { actualAmount }),
    id: taskId, origin, ...(retryInitiator && { retryInitiator }),
    ...(typeof row.cloud_cancel_requested_at === 'number' && { cancelRequestedAt: row.cloud_cancel_requested_at }),
    ...(active.get(taskId)?.reconciling && { reconciling: true }),
    idempotencyKey: text(row.idempotency_key), model: text(row.model_key),
    draft: parseJson(row.draft_json) as GenerationTaskDraft, config: parseJson(row.config_json) as Record<string, unknown>,
    source: row.connection_source === 'cloud' ? 'cloud' as const : 'byok' as const,
    ...(row.selected_service_id != null && { selectedServiceId: ConnectionIdSchema.parse(row.selected_service_id) }),
    ...(typeof row.service_name === 'string' && { serviceName: row.service_name }),
    ...(typeof row.connection_id === 'string' ? { connectionId: row.connection_id } : {}),
    ...(typeof row.provider_task_id === 'string' ? { providerTaskId: row.provider_task_id } : {}),
    ...(row.provider_failure_confirmed === 1 && { providerFailureConfirmed: true }),
    status: GenTaskStatusSchema.parse(row.status), statusVersion: integer(row.status_version), attempt: integer(row.attempt),
    ...(typeof row.error_code === 'string' ? { errorCode: row.error_code } : {}),
    ...(typeof row.error_detail === 'string' ? { errorDetail: row.error_detail } : {}),
    ...(row.next_poll_at === null ? {} : { nextPollAt: integer(row.next_poll_at) }),
    deadlineAt: integer(row.deadline_at), estimate: parseJson(retryInitiator ? row.retry_estimate : row.cost_estimate_json) as CostEstimate,
    createdAt: integer(row.created_at), updatedAt: integer(row.updated_at),
    ...(row.settled_at === null ? {} : { settledAt: integer(row.settled_at) }),
    resources: db.all('SELECT role,slot,media_id AS mediaId,ordinal FROM gen_task_resources WHERE task_id=? ORDER BY ordinal', [id]).map(resource => ({
      role: text(resource.role), slot: text(resource.slot), mediaId: MediaObjectIdSchema.parse(resource.mediaId), ordinal: integer(resource.ordinal),
    })),
  }
  const modelDisplay = isSettled(output.status) ? undefined : modelDisplays.get(taskId)
  const displayed = modelDisplay ? { ...output, modelDisplay } : output
  if (output.source !== 'cloud') return displayed
  const phase = output.errorCode === 'HUA_TASK_RESULT_EXPIRED' ? 'expired'
    : output.errorCode === 'HUA_TASK_DOWNLOAD_FAILED' ? 'download_failed' : deriveCloudTaskDisplayPhase(output)
  const pause = offline ? 'offline' : checkCloudTaskBinding(dependencies.currentCloudBinding?.() ?? null, true, {
    accountId: String(row.cloud_account_id), environment: String(row.cloud_environment),
  })
  const actionable = phase !== 'expired' && phase !== 'succeeded' && phase !== 'cancelled'
  return { ...displayed, cloudDisplay: { phase, revision, ...(actionable && pause && { pause }) } }
}

function inputRefs(store: MediaStoreHost, db: SqliteSession, id: GenTaskId, draft: { readonly media?: readonly { readonly mediaObjectId: MediaObjectId }[] }, action: 'ref' | 'unref'): void {
  const owner = { kind: 'task', id, role: 'input' }
  for (const mediaId of new Set(draft.media?.map(input => input.mediaObjectId))) {
    store[action](mediaId, owner, db)
  }
}

function updateTaskState(store: MediaStoreHost, db: SqliteSession, task: GenTask, to: GenTaskStatus, now: number, fields: Record<string, unknown>, token?: string): void {
  const { id, status, statusVersion } = task
  const set: string[] = ['status=?', 'status_version=status_version+1', 'updated_at=?']
  const values: (string | number | null)[] = [to, now]
  if (to === 'queued') set.push('service_name=NULL')
  for (const [key, value] of Object.entries(fields)) {
    const column = ({ submissionToken: 'submission_token', nextPollAt: 'next_poll_at', errorCode: 'error_code', errorDetail: 'error_detail', providerTaskId: 'provider_task_id',
      deadlineAt: 'deadline_at', providerFailureConfirmed: 'provider_failure_confirmed', providerResultJson: 'provider_result_json',
      usageJson: 'usage_json', settledAt: 'settled_at' } as Record<string, string>)[key]
    if (column) {
      set.push(`${column}=?`)
      values.push(value === undefined ? null : value as string | number | null)
    }
  }
  const result = db.run(`UPDATE gen_tasks SET ${set.join(',')} WHERE id=? AND status=? AND status_version=?
    AND (? IS NULL OR submission_token=?)`, [...values, id, status, statusVersion, token ?? null, token ?? null])
  if (Number(result.changes) !== 1) throw new GenTaskError('HUA_TASK_STATE_CONFLICT')
  if (isSettled(to)) {
    inputRefs(store, db, id, task.draft, 'unref')
    const taskVersion = db.get('SELECT status_version,origin_json FROM gen_tasks WHERE id=?', [id])
    const origin = parseOrigin(taskVersion?.origin_json)
    if (origin.initiator.author === 'agent') {
      db.run("INSERT INTO gen_task_deliveries(task_id,status_version,session_id,state) VALUES(?,?,?,'pending')",
        [id, integer(taskVersion?.status_version), origin.initiator.sessionId])
    }
  }
}

function parseOrigin(value: unknown): TaskOrigin {
  return TaskOriginSchema.parse(parseJson(value))
}
function parseJson(value: unknown): unknown {
  if (typeof value !== 'string') throw new GenTaskError('HUA_TASK_INVALID_INPUT')
  try { return JSON.parse(value) } catch (error) { throw new GenTaskError('HUA_TASK_INVALID_INPUT', { cause: error }) }
}
function isInlineOutput(output: ProviderOutput): output is ProviderOutput & { url: string } {
  return typeof output.url === 'string' && /^data:/i.test(output.url.trimStart())
}
function persistOutputs(task: GenTask, outputs: readonly ProviderOutput[]): string {
  return JSON.stringify(task.source === 'cloud' ? outputs.map(({ url: _url, ...metadata }) => metadata) : outputs)
}

function readOutputs(value: unknown): readonly ProviderOutput[] {
  const parsed = parseJson(value)
  if (!Array.isArray(parsed)) throw new GenTaskError('HUA_TASK_DOWNLOAD_FAILED')
  return parsed.map(item => {
    if (!item || typeof item !== 'object') throw new GenTaskError('HUA_TASK_DOWNLOAD_FAILED')
    const output = item as Record<string, unknown>
    return {
      ...(typeof output.url === 'string' ? { url: output.url } : {}),
      ...(typeof output.mediaObjectId === 'string' ? { mediaObjectId: output.mediaObjectId } : {}),
      ...(typeof output.slot === 'string' ? { slot: output.slot } : {}),
      ...(typeof output.sha256 === 'string' ? { sha256: output.sha256 } : {}),
      ...(typeof output.expiresAt === 'number' ? { expiresAt: output.expiresAt } : {}),
      ...(typeof output.bytes === 'number' ? { bytes: output.bytes } : {}),
      ...(typeof output.mimeType === 'string' ? { mimeType: output.mimeType } : {}),
    }
  })
}
function text(value: unknown): string { if (typeof value !== 'string') throw new GenTaskError('HUA_TASK_INVALID_INPUT'); return value }
function integer(value: unknown): number { if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw new GenTaskError('HUA_TASK_INVALID_INPUT'); return value }
function failureCode(error: HarnessError, source: ConnectionSource): string {
  if (error instanceof ProviderCallerError) {
    if (error.providerCode === 'HUA_GW_INSUFFICIENT_CREDITS' || error.statusCode === 402) return 'HUA_GEN_INSUFFICIENT_BALANCE'
    if (error.statusCode === 401) return source === 'cloud' ? 'HUA_GW_AUTH_REQUIRED' : 'HUA_GEN_INVALID_KEY'
  }
  return error.code
}

function safeError(error: unknown): string { return error instanceof HarnessError ? error.code : 'Provider operation failed' }
function isPermanentGenerationError(error: unknown): error is GenerationError | ProviderCallerError {
  return (error instanceof GenerationError || error instanceof ProviderCallerError)
    && error.code !== 'HUA_GEN_PROVIDER_RETRYABLE'
}
function isSubmissionRejection(error: unknown): error is (GenerationError | ProviderCallerError) & { submissionRejected: true } {
  return (error instanceof GenerationError || error instanceof ProviderCallerError) && error.submissionRejected === true
}
function providerCallFailureOutcome(error: unknown, signal: AbortSignal, submission?: Attempt['submission']): 'failed' | 'cancelled' | 'unknown' {
  if (isSubmissionRejection(error) || (submission !== 'sent' && isPermanentGenerationError(error))) return 'failed'
  return signal.aborted ? 'cancelled' : 'unknown'
}
function isSettled(status: GenTaskStatus): boolean { return status === 'succeeded' || status === 'failed' || status === 'cancelled' || status === 'unknown' }

function providerTask({ validated }: Pick<Attempt, 'validated'>) {
  const { model, parsedConfig, media, mode, pricingInput } = validated
  return { model, config: parsedConfig, media, mode, pricingInput }
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      resolve()
    }
    const timer = setTimeout(finish, Math.max(0, ms))
    signal.addEventListener('abort', finish, { once: true })
  })
}
