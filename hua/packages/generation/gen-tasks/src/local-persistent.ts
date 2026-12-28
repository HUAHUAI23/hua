/** SQLite-backed local task queue with generation-guarded execution. */
import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import type { JobId, JobOutcome, JobSpec } from '@deepseek-ai/dsh-jobs'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { TaskInitiator } from '@hua/contracts'
import { MediaObjectIdSchema, TaskInitiatorSchema } from '@hua/contracts'
import { HuaDbError, type HuaDb, type SqliteSession } from '@hua/db'
import { isUuidV7, uuidv7 } from '@hua/ids'
import {
  parseLocalTaskScope, type LocalTaskScope, LocalTaskError,
  type LocalTask,
  type LocalTaskExecution,
  type LocalTaskExecutor,
  type LocalTaskId,
  type LocalTaskOutcome,
  type LocalTaskProgress,
  type LocalTaskRequest,
  type LocalTasks,
} from './local.ts'

/** Dependencies supplied by the Host composition. */
export interface PersistentLocalTaskOptions {
  readonly database: Pick<HuaDb, 'read' | 'transaction'>
  readonly events: Context
  readonly startJob: (spec: JobSpec) => JobId
  readonly now?: () => number
  /** Host 开启串行调度并负责报告存储异常。省略时由调用方手动认领。 */
  readonly dispatch?: { readonly onError: (error: unknown) => void }
}

/** Persistent local task service with test-visible claim and recovery controls. */
export interface PersistentLocalTasks extends LocalTasks {
  /** Claim one queued task and advance its execution generation. */
  claim(projectId: LocalTaskScope, taskId: LocalTaskId): LocalTask
  /** Run a claimed task until its terminal transaction commits. */
  run(projectId: LocalTaskScope, taskId: LocalTaskId): Promise<LocalTask>
  /** Reconcile a task whose previous execution may have been interrupted. */
  recover(projectId: LocalTaskScope, taskId: LocalTaskId): void
  /** Release process-local execution and Job handles. */
  dispose(): void
}

interface ActiveExecution {
  readonly generation: number
  readonly controller: AbortController
  readonly executor: LocalTaskExecutor
}

interface AttachedJob {
  readonly id: JobId
  readonly finish: (outcome: JobOutcome) => void
}

const initialProgress: LocalTaskProgress = { stage: 'check', completed: 0, total: 1 }
const stages = new Set<LocalTaskProgress['stage']>(['check', 'transcode', 'join', 'mix', 'subtitle', 'mux', 'import'])

function initiatorFields(initiator: TaskInitiator): TaskInitiator {
  return initiator.author === 'person'
    ? { author: 'person' }
    : { author: 'agent', sessionId: initiator.sessionId, callId: initiator.callId }
}

function eventFields(task: LocalTask) {
  return { kind: task.kind, projectId: task.projectId, taskId: task.taskId, statusVersion: task.statusVersion }
}

function outcomeFields(result: LocalTaskOutcome): LocalTaskOutcome {
  switch (result.status) {
    case 'succeeded': return { status: result.status, outputMediaId: result.outputMediaId }
    case 'cancelled': return { status: result.status }
    case 'failed': {
      const { code, stage, itemIndex } = result.error
      return { status: result.status, error: { code, stage, ...(itemIndex === undefined ? {} : { itemIndex }) } }
    }
  }
}

function integer(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw new LocalTaskError('HUA_TASK_INVALID_INPUT')
  return value
}

function text(value: unknown): string {
  if (typeof value !== 'string') throw new LocalTaskError('HUA_TASK_INVALID_INPUT')
  return value
}

function json(value: unknown): string {
  try { return JSON.stringify(value) } catch { throw new LocalTaskError('HUA_TASK_INVALID_INPUT') }
}

function parseJson(value: unknown): unknown {
  if (typeof value !== 'string') throw new LocalTaskError('HUA_TASK_INVALID_INPUT')
  try { return JSON.parse(value) } catch { throw new LocalTaskError('HUA_TASK_INVALID_INPUT') }
}

function parseProgress(value: unknown): LocalTaskProgress {
  if (!value || typeof value !== 'object') throw new LocalTaskError('HUA_TASK_INVALID_INPUT')
  const row = value as { stage?: unknown; completed?: unknown; total?: unknown }
  if (typeof row.stage !== 'string' || !stages.has(row.stage as LocalTaskProgress['stage'])) throw new LocalTaskError('HUA_TASK_INVALID_INPUT')
  const completed = integer(row.completed)
  const total = integer(row.total)
  if (total < 1 || completed < 0 || completed > total) throw new LocalTaskError('HUA_TASK_INVALID_INPUT')
  return { stage: row.stage as LocalTaskProgress['stage'], completed, total }
}

function taskFromRow(row: Record<string, unknown>): LocalTask {
  const taskIdValue = text(row.task_id)
  if (!isUuidV7(taskIdValue)) throw new LocalTaskError('HUA_TASK_INVALID_INPUT')
  const taskId = brandString<LocalTaskId>(taskIdValue)
  const projectId = parseLocalTaskScope(text(row.project_id))
  const initiator = TaskInitiatorSchema.parse(parseJson(row.initiator_json))
  const progress = parseProgress(parseJson(row.progress_json))
  const status = text(row.status)
  const base = {
    kind: 'compose' as const,
    projectId,
    initiator,
    idempotencyKey: text(row.idempotency_key),
    inputDigest: text(row.input_digest),
    taskId,
    statusVersion: integer(row.status_version),
    generation: integer(row.generation),
    cancelRequested: integer(row.cancel_requested) === 1,
    progress,
  }
  if (status === 'queued' || status === 'running') return { ...base, status }
  if (status === 'succeeded') {
    if (typeof row.output_media_id !== 'string') throw new LocalTaskError('HUA_TASK_INVALID_INPUT')
    return { ...base, status, outputMediaId: MediaObjectIdSchema.parse(row.output_media_id) }
  }
  if (status === 'cancelled') return { ...base, status }
  if (status === 'failed') {
    const value = parseJson(row.error_json)
    if (!value || typeof value !== 'object') throw new LocalTaskError('HUA_TASK_INVALID_INPUT')
    const error = value as { code?: unknown; stage?: unknown; itemIndex?: unknown }
    if (typeof error.code !== 'string' || typeof error.stage !== 'string' || !stages.has(error.stage as LocalTaskProgress['stage'])) {
      throw new LocalTaskError('HUA_TASK_INVALID_INPUT')
    }
    const itemIndex = error.itemIndex === undefined ? undefined : integer(error.itemIndex)
    return { ...base, status, error: { code: error.code as `HUA_COMPOSE_${string}`, stage: error.stage as LocalTaskProgress['stage'], ...(itemIndex === undefined ? {} : { itemIndex }) } }
  }
  throw new LocalTaskError('HUA_TASK_INVALID_INPUT')
}

// 业务回调声明为 void，但调用方仍可传入返回 Promise 的函数。
function runSync(callback: () => unknown): void {
  const result = callback()
  if (result !== null && (typeof result === 'object' || typeof result === 'function')
    && 'then' in result && typeof result.then === 'function') {
    void Promise.resolve(result).catch((callbackError: unknown) => { void callbackError })
    throw new HuaDbError('Local task transaction callbacks must be synchronous', 'HUA_DB_ASYNC_CALLBACK')
  }
}

function lookup(db: SqliteSession, projectId: LocalTaskScope, taskId: LocalTaskId): LocalTask {
  const row = db.get('SELECT * FROM local_tasks WHERE task_id=? AND project_id=?', [taskId, projectId])
  if (!row) throw new LocalTaskError('HUA_TASK_NOT_FOUND')
  return taskFromRow(row)
}

function finishJob(task: LocalTask, job: AttachedJob | undefined): void {
  if (!job) return
  switch (task.status) {
    case 'queued':
    case 'running': return
    case 'succeeded': job.finish({ status: 'completed' }); return
    case 'cancelled': job.finish({ status: 'killed' }); return
    case 'failed': job.finish({ status: 'failed', detail: task.error.code }); return
  }
}

function isActive(task: LocalTask): task is Extract<LocalTask, { status: 'queued' | 'running' }> {
  return task.status === 'queued' || task.status === 'running'
}

/**
 * @param options - Persistent database, event emitter and Job registration dependencies.
 * @returns A Host local task service.
 */
export function createPersistentLocalTasks(options: PersistentLocalTaskOptions): PersistentLocalTasks {
  const executors = new Map<LocalTaskRequest['kind'], LocalTaskExecutor>()
  const active = new Map<LocalTaskId, ActiveExecution>()
  const jobs = new Map<LocalTaskId, AttachedJob>()
  const now = options.now ?? Date.now
  let disposed = false

  function emitUpdated(task: LocalTask): void {
    if (!isActive(task)) return
    options.events.emit('hua/task/local-updated', { ...eventFields(task), status: task.status, progress: { ...task.progress } })
  }

  function emitSettled(task: LocalTask): void {
    if (isActive(task)) return
    const outcome = outcomeFields(task)
    finishJob(task, jobs.get(task.taskId))
    jobs.delete(task.taskId)
    options.events.emit('hua/task/local-settled', { ...eventFields(task), progress: { ...task.progress }, initiator: task.initiator, ...outcome })
  }

  function executorFor(task: LocalTask): LocalTaskExecutor {
    const executor = executors.get(task.kind)
    if (!executor) throw new LocalTaskError('HUA_TASK_STATE_CONFLICT')
    return executor
  }

  function findByKey(request: LocalTaskRequest): LocalTask | undefined {
    return options.database.read(db => {
      const row = db.get('SELECT * FROM local_tasks WHERE kind=? AND project_id=? AND idempotency_key=?', [request.kind, request.projectId, request.idempotencyKey])
      if (!row) return undefined
      const task = taskFromRow(row)
      if (task.inputDigest !== request.inputDigest || !isDeepStrictEqual(task.initiator, initiatorFields(request.initiator))) {
        throw new LocalTaskError('HUA_TASK_KEY_CONFLICT')
      }
      return structuredClone(task)
    })
  }

  function claim(projectId: LocalTaskScope, taskId: LocalTaskId): LocalTask {
    if (disposed) throw new LocalTaskError('HUA_TASK_STATE_CONFLICT')
    const { task, executor } = options.database.transaction(db => {
      const current = lookup(db, projectId, taskId)
      const executor = executorFor(current)
      if (current.status !== 'queued') throw new LocalTaskError('HUA_TASK_STATE_CONFLICT')
      const version = current.statusVersion + 1
      const generation = current.generation + 1
      const result = db.run(`UPDATE local_tasks SET status='running', generation=?, status_version=?, updated_at=?
        WHERE task_id=? AND project_id=? AND status='queued' AND status_version=?`, [generation, version, now(), taskId, projectId, current.statusVersion])
      if (Number(result.changes) !== 1) throw new LocalTaskError('HUA_TASK_STATE_CONFLICT')
      return { executor, task: { ...current, status: 'running' as const, generation, statusVersion: version } }
    })
    const controller = new AbortController()
    active.set(taskId, { generation: task.generation, controller, executor })
    emitUpdated(task)
    return structuredClone(task)
  }

  function progress(projectId: LocalTaskScope, taskId: LocalTaskId, generation: number, controller: AbortController, value: LocalTaskProgress): void {
    const current = active.get(taskId)
    if (!current || current.generation !== generation || current.controller !== controller || controller.signal.aborted) {
      throw new LocalTaskError('HUA_TASK_STATE_CONFLICT')
    }
    const next = options.database.transaction(db => {
      const task = lookup(db, projectId, taskId)
      if (task.status !== 'running' || task.generation !== generation || task.cancelRequested) throw new LocalTaskError('HUA_TASK_STATE_CONFLICT')
      if (!stages.has(value.stage) || !Number.isSafeInteger(value.completed) || !Number.isSafeInteger(value.total) || value.total < 1 || value.completed < 0 || value.completed > value.total) {
        throw new LocalTaskError('HUA_TASK_INVALID_INPUT')
      }
      const version = task.statusVersion + 1
      const result = db.run(`UPDATE local_tasks SET progress_json=?, status_version=?, updated_at=?
        WHERE task_id=? AND project_id=? AND status='running' AND generation=? AND status_version=?`, [json(value), version, now(), taskId, projectId, generation, task.statusVersion])
      if (Number(result.changes) !== 1) throw new LocalTaskError('HUA_TASK_STATE_CONFLICT')
      return { ...task, progress: value, statusVersion: version }
    })
    emitUpdated(next)
  }

  function commitOutcome(db: SqliteSession, task: LocalTask, executor: LocalTaskExecutor, result: LocalTaskOutcome): LocalTask {
    const outcome = task.cancelRequested ? { status: 'cancelled' as const } : outcomeFields(result)
    const progress = outcome.status === 'succeeded' ? { stage: 'import' as const, completed: 1, total: 1 } : task.progress
    const cancelRequested = task.cancelRequested || task.status === 'queued' && outcome.status === 'cancelled'
    const candidate = { ...task, ...outcome, progress, cancelRequested, statusVersion: task.statusVersion + 1 }
    runSync(() => executor.onSettled?.(db, structuredClone(candidate)))
    const update = db.run(`UPDATE local_tasks SET status=?, progress_json=?, cancel_requested=?, status_version=?, updated_at=?, output_media_id=?, error_json=?
      WHERE task_id=? AND project_id=? AND status=? AND generation=? AND status_version=? AND cancel_requested=?`,
    [candidate.status, json(progress), Number(cancelRequested), candidate.statusVersion, now(),
      candidate.status === 'succeeded' ? candidate.outputMediaId : null, candidate.status === 'failed' ? json(candidate.error) : null,
      task.taskId, task.projectId, task.status, task.generation, task.statusVersion, Number(task.cancelRequested)])
    if (Number(update.changes) !== 1) throw new LocalTaskError('HUA_TASK_STATE_CONFLICT')
    if (task.initiator.author === 'agent') {
      db.run("INSERT INTO local_task_deliveries(task_id,status_version,session_id,state) VALUES(?,?,?,'pending')",
        [task.taskId, candidate.statusVersion, task.initiator.sessionId])
    }
    return candidate
  }

  function settle(projectId: LocalTaskScope, taskId: LocalTaskId, generation: number, controller: AbortController, result: LocalTaskOutcome): LocalTask {
    const current = active.get(taskId)
    if (!current || current.generation !== generation || current.controller !== controller) throw new LocalTaskError('HUA_TASK_STATE_CONFLICT')
    active.delete(taskId)
    const executor = current.executor
    const final = options.database.transaction(db => {
      const task = lookup(db, projectId, taskId)
      if (task.status !== 'running' || task.generation !== generation) throw new LocalTaskError('HUA_TASK_STATE_CONFLICT')
      return commitOutcome(db, task, executor, result)
    })
    emitSettled(final)
    return structuredClone(final)
  }

  async function run(projectId: LocalTaskScope, taskId: LocalTaskId): Promise<LocalTask> {
    const claimed = claim(projectId, taskId)
    const current = active.get(taskId)
    if (!current) throw new LocalTaskError('HUA_TASK_STATE_CONFLICT')
    const execution: LocalTaskExecution = {
      projectId,
      taskId,
      generation: claimed.generation,
      signal: current.controller.signal,
      reportProgress(value) { progress(projectId, taskId, claimed.generation, current.controller, value) },
    }
    let outcome: LocalTaskOutcome
    try {
      outcome = await current.executor.run(execution)
    } catch {
      if (!active.has(taskId)) throw new LocalTaskError('HUA_TASK_STATE_CONFLICT')
      outcome = { status: 'failed', error: { code: 'HUA_COMPOSE_RENDER_FAILED', stage: (options.database.read(db => lookup(db, projectId, taskId))).progress.stage } }
    }
    return settle(projectId, taskId, claimed.generation, current.controller, outcome)
  }

  function requeue(db: SqliteSession, task: LocalTask): LocalTask {
    const version = task.statusVersion + 1
    const result = db.run(`UPDATE local_tasks SET status='queued', progress_json=?, status_version=?, updated_at=?
      WHERE task_id=? AND project_id=? AND status='running' AND cancel_requested=0 AND generation=? AND status_version=?`,
    [json(initialProgress), version, now(), task.taskId, task.projectId, task.generation, task.statusVersion])
    if (Number(result.changes) !== 1) throw new LocalTaskError('HUA_TASK_STATE_CONFLICT')
    return { ...task, status: 'queued', progress: initialProgress, statusVersion: version }
  }

  function emitRecovered(task: LocalTask): void {
    options.events.emit('hua/task/local-recovered', { ...eventFields(task), status: task.status, generation: task.generation })
  }

  function recover(projectId: LocalTaskScope, taskId: LocalTaskId): void {
    const previous = active.get(taskId)
    const { task, settled } = options.database.transaction(db => {
      const current = lookup(db, projectId, taskId)
      if (current.status !== 'running') return { task: current, settled: false }
      if (current.cancelRequested) return { task: commitOutcome(db, current, executorFor(current), { status: 'cancelled' }), settled: true }
      return { task: requeue(db, current), settled: false }
    })
    active.delete(taskId)
    previous?.controller.abort()
    if (settled) emitSettled(task)
    emitRecovered(task)
  }

  function cancel(projectId: LocalTaskScope, taskId: LocalTaskId): LocalTask {
    const { task: result, transitioned } = options.database.transaction(db => {
      const task = lookup(db, projectId, taskId)
      if (!isActive(task) || task.cancelRequested) return { task, transitioned: false }
      if (task.status === 'queued') return { task: commitOutcome(db, task, executorFor(task), { status: 'cancelled' }), transitioned: true }
      const update = db.run(`UPDATE local_tasks SET cancel_requested=1, status_version=?, updated_at=?
        WHERE task_id=? AND project_id=? AND status='running' AND status_version=?`, [task.statusVersion + 1, now(), taskId, projectId, task.statusVersion])
      if (Number(update.changes) !== 1) throw new LocalTaskError('HUA_TASK_STATE_CONFLICT')
      return { task: { ...task, cancelRequested: true, statusVersion: task.statusVersion + 1 }, transitioned: true }
    })
    if (!transitioned) return structuredClone(result)
    if (result.status === 'running') {
      active.get(taskId)?.controller.abort()
      emitUpdated(result)
    } else {
      emitSettled(result)
    }
    return structuredClone(result)
  }

  function attachJob(projectId: LocalTaskScope, taskId: LocalTaskId, owner: SessionId): JobId {
    if (disposed) throw new LocalTaskError('HUA_TASK_STATE_CONFLICT')
    const task = options.database.read(db => lookup(db, projectId, taskId))
    if (task.initiator.author !== 'agent' || task.initiator.sessionId !== owner) throw new LocalTaskError('HUA_TASK_OWNER_MISMATCH')
    const prior = jobs.get(taskId)
    if (prior) return prior.id
    const id = options.startJob({
      kind: 'hua-compose', owner, label: '成片合成',
      toolCall: { callId: task.initiator.callId, rootCallId: task.initiator.callId },
      run({ id: jobId }) {
        const { promise: done, resolve } = Promise.withResolvers<JobOutcome>()
        const finish = (outcome: JobOutcome) => { jobs.delete(taskId); resolve(outcome) }
        jobs.set(taskId, { id: jobId, finish })
        finishJob(task, jobs.get(taskId))
        return {
          done,
          cancel(reason: string) {
            if (jobs.get(taskId)?.id !== jobId) return
            if (reason === 'owner disposed' || reason === 'jobs service disposed') finish({ status: 'failed' })
            else cancel(projectId, taskId)
          },
        }
      },
    })
    return id
  }

  // 等待 CMP 注册终态回调。只处理启动时观察到的代次，注册前可能已有取消请求或终态提交。
  const interrupted = new Set<LocalTask>()
  const startup = options.database.read(db => db.all(
    "SELECT * FROM local_tasks WHERE status IN ('queued','running') ORDER BY created_at, task_id",
  ).map(taskFromRow))
  for (const task of startup) {
    if (task.status === 'running') interrupted.add(task)
    else emitRecovered(task)
  }

  function reconcile(previous: LocalTask, executor: LocalTaskExecutor): void {
    const final = options.database.transaction(db => {
      const task = lookup(db, previous.projectId, previous.taskId)
      if (task.status !== 'running' || task.generation !== previous.generation) return
      return commitOutcome(db, task, executor, {
        status: 'failed', error: { code: 'HUA_COMPOSE_INTERRUPTED', stage: task.progress.stage },
      })
    })
    if (final) {
      emitSettled(final)
      emitRecovered(final)
    }
  }

  let scheduled = false
  function schedule(): void {
    const { dispatch } = options
    if (!dispatch || disposed || scheduled || !executors.has('compose')) return
    scheduled = true
    queueMicrotask(() => { void drain(dispatch.onError) })
  }

  async function drain(onError: (error: unknown) => void): Promise<void> {
    try {
      while (!disposed && executors.has('compose')) {
        const next = options.database.read(db => db.get(
          "SELECT * FROM local_tasks WHERE status='queued' ORDER BY created_at, task_id LIMIT 1",
        ))
        if (!next) return
        const task = taskFromRow(next)
        await run(task.projectId, task.taskId)
      }
    } catch (error) {
      onError(error)
    } finally {
      scheduled = false
    }
  }

  const service: PersistentLocalTasks = {
    registerExecutor(kind, executor) {
      if (disposed || executors.has(kind)) throw new LocalTaskError('HUA_TASK_STATE_CONFLICT')
      executors.set(kind, executor)
      try {
        for (const task of interrupted) {
          reconcile(task, executor)
          interrupted.delete(task)
        }
      } catch (error) {
        executors.delete(kind)
        throw error
      }
      schedule()
      return () => { if (executors.get(kind) === executor) executors.delete(kind) }
    },
    findByKey,
    enqueue(input, write: (db: SqliteSession, taskId: LocalTaskId) => unknown) {
      if (disposed) throw new LocalTaskError('HUA_TASK_STATE_CONFLICT')
      if (!input.idempotencyKey.trim() || input.idempotencyKey.length > 500 || !input.inputDigest.trim()) {
        throw new LocalTaskError('HUA_TASK_INVALID_INPUT')
      }
      const initiator = initiatorFields(input.initiator)
      const { task, created } = options.database.transaction(db => {
        const priorRow = db.get('SELECT * FROM local_tasks WHERE kind=? AND project_id=? AND idempotency_key=?', [input.kind, input.projectId, input.idempotencyKey])
        if (priorRow) {
          const prior = taskFromRow(priorRow)
          if (prior.inputDigest !== input.inputDigest || !isDeepStrictEqual(prior.initiator, initiator)) throw new LocalTaskError('HUA_TASK_KEY_CONFLICT')
          return { task: prior, created: false }
        }
        const taskId = brandString<LocalTaskId>(uuidv7())
        const createdAt = now()
        const result = db.run(`INSERT INTO local_tasks(task_id,kind,project_id,initiator_json,idempotency_key,input_digest,status,status_version,generation,cancel_requested,progress_json,created_at,updated_at)
          VALUES(?,?,?,?,?,?,'queued',1,0,0,?,?,?)`, [taskId, input.kind, input.projectId, json(initiator), input.idempotencyKey, input.inputDigest, json(initialProgress), createdAt, createdAt])
        if (Number(result.changes) !== 1) throw new LocalTaskError('HUA_TASK_KEY_CONFLICT')
        runSync(() => write(db, taskId))
        return { task: lookup(db, input.projectId, taskId), created: true }
      })
      if (created) {
        emitUpdated(task)
        schedule()
      }
      return structuredClone(task)
    },
    projectForSession(taskId, sessionId) {
      return options.database.read(db => {
        const row = db.get('SELECT project_id, initiator_json FROM local_tasks WHERE task_id=?', [taskId])
        if (!row) return
        const initiator = TaskInitiatorSchema.parse(parseJson(row.initiator_json))
        if (initiator.author === 'agent' && initiator.sessionId === sessionId) return parseLocalTaskScope(row.project_id)
      })
    },
    get(projectId, taskId) { return options.database.read(db => structuredClone(lookup(db, projectId, taskId))) },
    list(projectId, limit) {
      const bounded = Math.min(20, Math.max(1, limit))
      return options.database.read(db => db.all('SELECT * FROM local_tasks WHERE project_id=? ORDER BY created_at DESC, task_id DESC LIMIT ?', [projectId, bounded]).map(row => structuredClone(taskFromRow(row))))
    },
    cancel(projectId, taskId) {
      return new Promise(resolve => { resolve(cancel(projectId, taskId)) })
    },
    attachJob,
    claim,
    run,
    recover,
    dispose() {
      disposed = true
      for (const execution of active.values()) execution.controller.abort()
      active.clear()
      for (const job of jobs.values()) job.finish({ status: 'failed' })
    },
  }
  return service
}

/** Alias kept short for Host composition code. */
export const createLocalTasks = createPersistentLocalTasks
