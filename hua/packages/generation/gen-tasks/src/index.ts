import { randomUUID } from 'node:crypto'
import { Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { JobHandle, JobHooks, JobId, JobOutcome, JobSpec } from '@deepseek-ai/dsh-jobs'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { CostEstimate, GenerationTaskDraft, ValidatedGeneration, ConnectionRoute } from '@hua/generation'
import { GenerationError } from '@hua/generation'
import type { ConnectionRecord } from '@hua/connections'
import { type GenTaskId, newGenTaskId } from '@hua/ids'
import { GenTaskIdSchema, MediaObjectIdSchema, TaskOriginSchema, GenTaskStatusSchema, type TaskOrigin, type GenTaskStatus } from '@hua/contracts'
import type { MediaObjectId } from '@hua/ids'
import type { ConnectionSource, ProviderOutput, ProviderStart } from '@hua/provider-callers'
import type { HuaDb, SqliteSession } from '@hua/db'
import type { MediaStoreHost } from '@hua/media-store'
import { GEN_TASK_MIGRATIONS } from './schema.ts'

/** Stable errors exposed by the generation-task service. */
export const HUA_TASK_ERROR_CODES = [
  'HUA_TASK_INVALID_INPUT', 'HUA_TASK_NOT_FOUND', 'HUA_TASK_STATE_CONFLICT',
  'HUA_TASK_SUBMISSION_UNKNOWN', 'HUA_TASK_DOWNLOAD_FAILED', 'HUA_TASK_RESULT_EXPIRED',
  'HUA_TASK_DEADLINE_EXCEEDED', 'HUA_TASK_ROUTE_UNAVAILABLE', 'HUA_TASK_OWNER_MISMATCH', 'HUA_TASK_CANCELLED',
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

/** Safe task projection. Credentials, submission tokens and provider response bodies are omitted. */
export interface GenTask {
  readonly id: GenTaskId
  readonly origin: TaskOrigin
  readonly idempotencyKey: string
  readonly model: string
  readonly draft: GenerationTaskDraft
  readonly config: Readonly<Record<string, unknown>>
  readonly source: ConnectionSource
  readonly connectionId?: string
  readonly providerTaskId?: string
  readonly status: GenTaskStatus
  readonly statusVersion: number
  readonly attempt: number
  readonly errorCode?: string
  readonly errorDetail?: string
  readonly deadlineAt: number
  readonly estimate: CostEstimate
  readonly createdAt: number
  readonly updatedAt: number
  readonly settledAt?: number
  readonly resources: readonly GenTaskResource[]
}

/** Criteria for the local task list. */
export interface GenTaskFilter {
  readonly origin?: TaskOrigin
  readonly statuses?: readonly GenTaskStatus[]
  readonly limit?: number
}

/** Build a transport from a selected connection without exposing credentials to TSK. */
export type GenTaskRouteResolver = (
  connection: ConnectionRecord,
  task: ValidatedGeneration,
  submissionToken: string,
  signal: AbortSignal,
) => ConnectionRoute | Promise<ConnectionRoute>

/** Services owned by the Host composition that TSK consumes. */
export interface GenTaskDependencies {
  readonly database: HuaDb
  readonly validate: (draft: GenerationTaskDraft) => ValidatedGeneration
  readonly estimate: (task: ValidatedGeneration) => CostEstimate
  readonly selectConnection: (request: { kind: ValidatedGeneration['kind']; model: string; source: ConnectionSource }) => ConnectionRecord
  readonly resolveRoute: GenTaskRouteResolver
  readonly submit: (task: ValidatedGeneration, route: ConnectionRoute) => Promise<ProviderStart>
  readonly startJob: (spec: JobSpec) => JobId
  readonly mediaStore: MediaStoreHost
  readonly emit?: (event: 'hua/task/updated' | 'hua/task/settled', task: GenTask, previousStatus?: GenTaskStatus) => void
  readonly now?: () => number
  readonly createToken?: () => string
  readonly defaultDeadlineMs?: number
}

/** Persistent generation task operations implemented by the Host. */
export interface GenTasks {
  create(input: { readonly draft: GenerationTaskDraft; readonly origin: TaskOrigin; readonly source: ConnectionSource; readonly idempotencyKey: string }): GenTask
  get(id: GenTaskId): GenTask | undefined
  list(filter?: GenTaskFilter): readonly GenTask[]
  retry(id: GenTaskId, options?: { readonly confirmUnknown?: boolean }): GenTask
  cancel(id: GenTaskId): Promise<void>
  attachJob(id: GenTaskId, owner: SessionId): JobId
}

const DEFAULT_DEADLINE_MS = 15 * 60 * 1_000
const TASK_OWNER_ROLE = 'result'

/** Owns task persistence, submission, result import and transient jobs. */
export class GenTasksService implements GenTasks {
  readonly #listeners = new Map<string, Set<(task: GenTask, previous?: GenTaskStatus) => void>>()
  readonly #jobs = new Map<GenTaskId, { id: JobId; release: () => void }>()
  #disposed = false
  readonly #now: () => number
  readonly #token: () => string
  readonly #controllers = new Set<AbortController>()

  constructor(readonly dependencies: GenTaskDependencies) {
    this.#now = dependencies.now ?? Date.now
    this.#token = dependencies.createToken ?? randomUUID
  }

  create(input: Parameters<GenTasks['create']>[0]): GenTask {
    const idempotencyKey = input.idempotencyKey.trim()
    if (!idempotencyKey || idempotencyKey.length > 500) throw new GenTaskError('HUA_TASK_INVALID_INPUT')
    const origin = TaskOriginSchema.parse(input.origin)
    const validated = this.dependencies.validate(input.draft)
    const estimate = this.dependencies.estimate(validated)
    const now = this.#now()
    const id = newGenTaskId()
    const deadlineAt = now + (this.dependencies.defaultDeadlineMs ?? DEFAULT_DEADLINE_MS)
    try {
      this.dependencies.database.transaction(db => {
        db.run(`INSERT INTO gen_tasks(id,origin_json,idempotency_key,model_key,draft_json,config_json,
          connection_source,status,status_version,attempt,deadline_at,cost_estimate_json,created_at,updated_at)
          VALUES(?,?,?,?,?,?,?,'queued',1,0,?,?,?,?)`, [
          id, JSON.stringify(origin), idempotencyKey, String(validated.model), JSON.stringify(input.draft),
          JSON.stringify(validated.config), input.source, deadlineAt, JSON.stringify(estimate), now, now,
        ])
      })
    } catch (error) {
      const existing = this.dependencies.database.read(db => db.get('SELECT id FROM gen_tasks WHERE idempotency_key=?', [idempotencyKey]))
      if (typeof existing?.id === 'string') {
        const prior = this.requireTask(existing.id)
        if (JSON.stringify(prior.origin) !== JSON.stringify(origin)) throw new GenTaskError('HUA_TASK_OWNER_MISMATCH')
        return prior
      }
      throw error
    }
    const task = this.requireTask(id)
    this.#notify(task)
    queueMicrotask(() => { void this.#submit(id) })
    return task
  }

  get(id: GenTaskId): GenTask | undefined {
    const parsedId = GenTaskIdSchema.parse(id)
    return this.dependencies.database.read(db => readTask(db, parsedId))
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
    if (filter.origin) {
      clauses.push('origin_json=?')
      params.push(JSON.stringify(TaskOriginSchema.parse(filter.origin)))
    }
    params.push(limit)
    return this.dependencies.database.read(db => db.all(
      `SELECT id FROM gen_tasks ${clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''} ORDER BY created_at DESC LIMIT ?`, params,
    ).flatMap(row => typeof row.id === 'string' ? [readTask(db, row.id)].filter((task): task is GenTask => task !== undefined) : []))
  }

  retry(id: GenTaskId, options: { readonly confirmUnknown?: boolean } = {}): GenTask {
    const now = this.#now()
    const taskId = GenTaskIdSchema.parse(id)
    const changed = this.dependencies.database.transaction(db => {
      const prior = db.get('SELECT status,status_version,attempt,provider_result_json,error_code FROM gen_tasks WHERE id=?', [taskId])
      if (!prior || typeof prior.status !== 'string') throw new GenTaskError('HUA_TASK_NOT_FOUND')
      const retryDownload = prior.status === 'failed' && typeof prior.provider_result_json === 'string'
        && prior.error_code === 'HUA_TASK_DOWNLOAD_FAILED'
      if (!retryDownload && prior.status !== 'failed' && !(prior.status === 'unknown' && options.confirmUnknown === true)) {
        throw new GenTaskError('HUA_TASK_STATE_CONFLICT')
      }
      const target = retryDownload ? 'downloading' : 'queued'
      const update = db.run(`UPDATE gen_tasks SET status=?,status_version=status_version+1,
        submission_token=CASE WHEN ?='downloading' THEN submission_token ELSE NULL END,
        provider_task_id=CASE WHEN ?='downloading' THEN provider_task_id ELSE NULL END,
        provider_result_json=CASE WHEN ?='downloading' THEN provider_result_json ELSE NULL END,
        error_code=NULL,error_detail=NULL,settled_at=NULL,updated_at=? WHERE id=? AND status=?`,
      [target, target, target, target, now, taskId, prior.status])
      if (Number(update.changes) !== 1) throw new GenTaskError('HUA_TASK_STATE_CONFLICT')
      return { previous: prior.status as GenTaskStatus, retryDownload }
    })
    const task = this.requireTask(taskId)
    this.#jobs.delete(taskId)
    this.#notify(task, changed.previous)
    if (changed.retryDownload) queueMicrotask(() => { void this.#download(taskId) })
    else queueMicrotask(() => { void this.#submit(taskId) })
    return task
  }

  cancel(id: GenTaskId): Promise<void> {
    const taskId = GenTaskIdSchema.parse(id)
    const task = this.requireTask(taskId)
    if (task.status === 'queued') {
      this.#transition(taskId, ['queued'], 'cancelled', { errorCode: 'HUA_TASK_CANCELLED' })
      return Promise.resolve()
    }
    // Remote cancellation needs confirmation from the original provider.
    throw new GenTaskError('HUA_TASK_STATE_CONFLICT')
  }

  attachJob(id: GenTaskId, owner: SessionId): JobId {
    const taskId = GenTaskIdSchema.parse(id)
    const task = this.requireTask(taskId)
    const { initiator } = task.origin
    if (initiator.author !== 'agent' || initiator.sessionId !== owner) throw new GenTaskError('HUA_TASK_OWNER_MISMATCH')
    if (this.#disposed) throw new GenTaskError('HUA_TASK_STATE_CONFLICT')
    const existing = this.#jobs.get(taskId)
    if (existing) return existing.id
    return this.dependencies.startJob({
      kind: 'hua-generation',
      label: `Generation task ${taskId}`,
      owner,
      run: (handle: JobHandle): JobHooks => {
        const { promise: done, resolve } = Promise.withResolvers<JobOutcome>()
        let closed = false
        let cancelling = false
        const finish = (outcome: JobOutcome) => {
          closed = true
          unsubscribe()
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
        this.#jobs.set(taskId, {
          id: handle.id,
          release: () => { if (!closed) finish({ status: 'failed', detail: 'Generation task monitoring stopped' }) },
        })
        update(task)
        return {
          done,
          cancel: () => {
            if (closed || cancelling) return
            cancelling = true
            void Promise.resolve().then(() => {
              if (!closed) return this.cancel(taskId)
            }).catch(() => {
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
    for (const controller of this.#controllers) controller.abort()
    this.#controllers.clear()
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

  async #submit(id: GenTaskId): Promise<void> {
    if (this.#disposed) return
    const task = this.get(id)
    if (!task || task.status !== 'queued') return
    const draft = task.draft
    const validated = this.dependencies.validate(draft)
    let connection: ConnectionRecord
    try {
      connection = this.dependencies.selectConnection({ kind: validated.kind, model: validated.model, source: task.source })
    } catch (error) {
      if (error instanceof GenerationError) this.#transition(id, ['queued'], 'failed', { errorCode: error.code })
      else this.#transition(id, ['queued'], 'failed', { errorCode: 'HUA_TASK_ROUTE_UNAVAILABLE' })
      return
    }
    const submissionToken = this.#token()
    const claimed = this.dependencies.database.transaction(db => {
      const now = this.#now()
      const current = db.get('SELECT status,attempt FROM gen_tasks WHERE id=?', [id])
      if (current?.status !== 'queued') return false
      const attempt = Number(current.attempt) + 1
      const result = db.run(`UPDATE gen_tasks SET status='submitting',status_version=status_version+1,attempt=?,
        submission_token=?,connection_id=?,updated_at=? WHERE id=? AND status='queued'`,
      [attempt, submissionToken, connection.id, now, id])
      if (Number(result.changes) !== 1) return false
      db.run(`INSERT INTO gen_task_attempts(task_id,attempt,submission_token,connection_id,state,started_at)
        VALUES(?,?,?,?,'submitting',?)`, [id, attempt, submissionToken, connection.id, now])
      return true
    })
    if (!claimed) return
    this.#notify(this.requireTask(id), 'queued')
    const controller = new AbortController()
    this.#controllers.add(controller)
    let start: ProviderStart
    let requestStarted = false
    try {
      const route = await this.dependencies.resolveRoute(connection, validated, submissionToken, controller.signal)
      requestStarted = true
      start = await this.dependencies.submit(validated, { ...route, submissionToken, signal: controller.signal })
    } catch (error) {
      const current = this.get(id)
      if (current?.status === 'submitting') this.#transition(id, ['submitting'], requestStarted ? 'unknown' : 'failed', {
        errorCode: requestStarted ? 'HUA_TASK_SUBMISSION_UNKNOWN' : 'HUA_TASK_ROUTE_UNAVAILABLE', errorDetail: safeError(error),
      })
      this.#controllers.delete(controller)
      return
    }
    this.#controllers.delete(controller)
    if (start.status === 'running' && start.providerTaskId) {
      this.#transition(id, ['submitting'], 'running', { providerTaskId: start.providerTaskId, ...(start.usage && { usage: start.usage }) })
      return
    }
    if (start.status === 'running') {
      this.#transition(id, ['submitting'], 'unknown', { errorCode: 'HUA_TASK_SUBMISSION_UNKNOWN' })
      return
    }
    this.#saveProviderResult(id, ['submitting'], start.outputs ?? [], start.usage)
    await this.#download(id)
  }

  async #download(id: GenTaskId): Promise<void> {
    const task = this.requireTask(id)
    if (task.status !== 'downloading') return
    const outputs = readOutputs(this.dependencies.database.read(db => db.get('SELECT provider_result_json FROM gen_tasks WHERE id=?', [id])?.provider_result_json))
    if (!outputs.length) {
      this.#transition(id, ['downloading'], 'failed', { errorCode: 'HUA_TASK_DOWNLOAD_FAILED' })
      return
    }
    const resources: GenTaskResource[] = []
    try {
      for (let ordinal = 0; ordinal < outputs.length; ordinal += 1) {
        const output = outputs[ordinal]
        if (!output) continue
        if (output.expiresAt !== undefined && output.expiresAt <= this.#now()) throw new GenTaskError('HUA_TASK_RESULT_EXPIRED')
        const media = output.mediaObjectId
          ? this.dependencies.mediaStore.get(MediaObjectIdSchema.parse(output.mediaObjectId))
          : output.url ? await this.dependencies.mediaStore.importUrl(output.url, { purpose: 'generation_output', signal: new AbortController().signal }) : undefined
        if (!media) throw new GenTaskError('HUA_TASK_DOWNLOAD_FAILED')
        resources.push({ role: 'output', slot: 'default', mediaId: media.id, ordinal })
      }
      const before = this.requireTask(id)
      const now = this.#now()
      this.dependencies.database.transaction(db => {
        if (db.get("SELECT id FROM gen_tasks WHERE id=? AND status='downloading'", [id]) === undefined) throw new GenTaskError('HUA_TASK_STATE_CONFLICT')
        for (const resource of resources) {
          this.dependencies.mediaStore.ref(resource.mediaId, { kind: 'task', id: String(id), role: TASK_OWNER_ROLE }, db)
          db.run('INSERT INTO gen_task_resources(task_id,role,slot,media_id,ordinal) VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING',
            [id, resource.role, resource.slot, resource.mediaId, resource.ordinal])
        }
        updateTaskState(db, id, 'downloading', 'succeeded', now, { settledAt: now, providerResultJson: null })
        db.run("UPDATE gen_task_attempts SET state='succeeded',settled_at=? WHERE task_id=? AND attempt=?", [now, id, before.attempt])
      })
      this.#notify(this.requireTask(id), 'downloading')
    } catch (error) {
      const code = error instanceof GenTaskError ? error.code : 'HUA_TASK_DOWNLOAD_FAILED'
      this.#transition(id, ['downloading'], 'failed', { errorCode: code, errorDetail: safeError(error) })
    }
  }

  #saveProviderResult(id: GenTaskId, from: readonly GenTaskStatus[], outputs: readonly ProviderOutput[], usage?: Readonly<Record<string, number>>): void {
    const row = this.dependencies.database.read(db => db.get('SELECT status,attempt FROM gen_tasks WHERE id=?', [id]))
    if (typeof row?.status !== 'string' || !from.includes(GenTaskStatusSchema.parse(row.status))) return
    const status = 'downloading'
    const now = this.#now()
    this.dependencies.database.transaction(db => {
      updateTaskState(db, id, row.status as GenTaskStatus, status, now, { providerResultJson: JSON.stringify(outputs), usageJson: usage ? JSON.stringify(usage) : null })
      db.run("UPDATE gen_task_attempts SET state='downloading' WHERE task_id=? AND attempt=?", [id, integer(row.attempt)])
    })
    this.#notify(this.requireTask(id), row.status as GenTaskStatus)
  }

  #transition(id: GenTaskId, from: readonly GenTaskStatus[], to: GenTaskStatus, fields: {
    readonly errorCode?: string; readonly errorDetail?: string; readonly providerTaskId?: string;
    readonly usage?: Readonly<Record<string, number>>; readonly settledAt?: number;
  }): void {
    const now = this.#now()
    const prior = this.dependencies.database.read(db => db.get('SELECT status,attempt FROM gen_tasks WHERE id=?', [id]))
    if (typeof prior?.status !== 'string') throw new GenTaskError('HUA_TASK_NOT_FOUND')
    const previous = GenTaskStatusSchema.parse(prior.status)
    if (!from.includes(previous)) throw new GenTaskError('HUA_TASK_STATE_CONFLICT')
    this.dependencies.database.transaction(db => {
      updateTaskState(db, id, previous, to, now, {
        errorCode: fields.errorCode ?? null,
        errorDetail: fields.errorDetail ?? null,
        providerTaskId: fields.providerTaskId ?? null,
        usageJson: fields.usage ? JSON.stringify(fields.usage) : null,
        settledAt: fields.settledAt ?? (isSettled(to) ? now : null),
      })
      db.run('UPDATE gen_task_attempts SET state=?,settled_at=?,error_code=? WHERE task_id=? AND attempt=?', [
        to, isSettled(to) ? now : null, fields.errorCode ?? null, id, integer(prior.attempt),
      ])
    })
    this.#notify(this.requireTask(id), previous)
  }

  requireTask(id: string): GenTask {
    const task = this.dependencies.database.read(db => readTask(db, GenTaskIdSchema.parse(id)))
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
export const inject = ['huaDb', 'generation', 'connections', 'mediaStore', 'jobs']

declare module '@deepseek-ai/dsh-jobs' {
  interface JobKindMap {
    'hua-generation': 'hua-generation'
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context { genTasks: GenTasks }
  interface Events {
    /** A task state transaction committed. @mode emit @param task Task projection after the transition. @param previousStatus Prior state, if any. */
    'hua/task/updated'(task: GenTask, previousStatus?: GenTaskStatus): void
    /** A task settled into success, failure, cancellation, or an unknown provider outcome. @mode emit @param task Settled task projection. @param previousStatus Prior state. */
    'hua/task/settled'(task: GenTask, previousStatus?: GenTaskStatus): void
  }
}

/** Install the persistent service and register TSK-owned local media references. */
export function apply(ctx: Context): void {
  const migrations = ctx.huaDb.registerMigrations('gen_tasks', GEN_TASK_MIGRATIONS)
  const ownerKind = ctx.mediaStore.registerOwnerKind('task', 'local')
  const service = new GenTasksService({
    database: ctx.huaDb,
    validate: draft => ctx.generation.validate(draft),
    estimate: task => ctx.generation.estimate(task),
    selectConnection: request => ctx.connections.select(request),
    resolveRoute: (connection, _task, _token, signal) => ({
      connectionId: connection.id, source: connection.source, format: connection.format,
      transport: { request: (input, init) => fetch(input, { ...init, signal }) }, signal,
    }),
    submit: (task, route) => ctx.generation.submit(task, route),
    startJob: spec => ctx.jobs.start(spec),
    mediaStore: ctx.mediaStore,
    emit: (event, task, previous) => { ctx.emit(event, task, previous) },
  })
  ctx.effect(() => {
    ctx.provide('genTasks', service)
    return () => { service.dispose(); ownerKind(); migrations() }
  }, 'hua-gen-tasks.lifecycle')
}

function readTask(db: SqliteSession, id: string): GenTask | undefined {
  const row = db.get('SELECT * FROM gen_tasks WHERE id=?', [id])
  if (!row) return undefined
  const origin = parseOrigin(row.origin_json)
  const output = {
    id: GenTaskIdSchema.parse(row.id), origin,
    idempotencyKey: text(row.idempotency_key), model: text(row.model_key),
    draft: parseJson(row.draft_json) as GenerationTaskDraft, config: parseJson(row.config_json) as Record<string, unknown>,
    source: row.connection_source === 'cloud' ? 'cloud' as const : 'byok' as const,
    ...(typeof row.connection_id === 'string' ? { connectionId: row.connection_id } : {}),
    ...(typeof row.provider_task_id === 'string' ? { providerTaskId: row.provider_task_id } : {}),
    status: GenTaskStatusSchema.parse(row.status), statusVersion: integer(row.status_version), attempt: integer(row.attempt),
    ...(typeof row.error_code === 'string' ? { errorCode: row.error_code } : {}),
    ...(typeof row.error_detail === 'string' ? { errorDetail: row.error_detail } : {}),
    deadlineAt: integer(row.deadline_at), estimate: parseJson(row.cost_estimate_json) as CostEstimate,
    createdAt: integer(row.created_at), updatedAt: integer(row.updated_at),
    ...(row.settled_at === null ? {} : { settledAt: integer(row.settled_at) }),
    resources: db.all('SELECT role,slot,media_id AS mediaId,ordinal FROM gen_task_resources WHERE task_id=? ORDER BY ordinal', [id]).map(resource => ({
      role: text(resource.role), slot: text(resource.slot), mediaId: MediaObjectIdSchema.parse(resource.mediaId), ordinal: integer(resource.ordinal),
    })),
  }
  return output
}

function updateTaskState(db: SqliteSession, id: string, from: GenTaskStatus, to: GenTaskStatus, now: number, fields: Record<string, unknown> = {}): void {
  const set: string[] = ['status=?', 'status_version=status_version+1', 'updated_at=?']
  const values: (string | number | null)[] = [to, now]
  for (const [key, value] of Object.entries(fields)) {
    const column = ({ errorCode: 'error_code', errorDetail: 'error_detail', providerTaskId: 'provider_task_id',
      providerResultJson: 'provider_result_json', usageJson: 'usage_json', settledAt: 'settled_at' } as Record<string, string>)[key]
    if (column) {
      set.push(`${column}=?`)
      values.push(value === undefined ? null : value as string | number | null)
    }
  }
  const result = db.run(`UPDATE gen_tasks SET ${set.join(',')} WHERE id=? AND status=?`, [...values, id, from])
  if (Number(result.changes) !== 1) throw new GenTaskError('HUA_TASK_STATE_CONFLICT')
  if (isSettled(to)) {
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
function readOutputs(value: unknown): readonly ProviderOutput[] {
  const parsed = parseJson(value)
  if (!Array.isArray(parsed)) throw new GenTaskError('HUA_TASK_DOWNLOAD_FAILED')
  return parsed.map(item => {
    if (!item || typeof item !== 'object') throw new GenTaskError('HUA_TASK_DOWNLOAD_FAILED')
    const output = item as Record<string, unknown>
    return {
      ...(typeof output.url === 'string' ? { url: output.url } : {}),
      ...(typeof output.mediaObjectId === 'string' ? { mediaObjectId: output.mediaObjectId } : {}),
      ...(typeof output.expiresAt === 'number' ? { expiresAt: output.expiresAt } : {}),
      ...(typeof output.bytes === 'number' ? { bytes: output.bytes } : {}),
      ...(typeof output.mimeType === 'string' ? { mimeType: output.mimeType } : {}),
    }
  })
}
function text(value: unknown): string { if (typeof value !== 'string') throw new GenTaskError('HUA_TASK_INVALID_INPUT'); return value }
function integer(value: unknown): number { if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw new GenTaskError('HUA_TASK_INVALID_INPUT'); return value }
function safeError(error: unknown): string { return error instanceof HarnessError ? error.code : 'Provider operation failed' }
function isSettled(status: GenTaskStatus): boolean { return status === 'succeeded' || status === 'failed' || status === 'cancelled' || status === 'unknown' }
