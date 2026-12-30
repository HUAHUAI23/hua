/** CMP 保存不可变的合成输入，通过 TSK 获取任务状态和进度。 */
import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { MediaObjectIdSchema } from '@hua/contracts'
import type { SqliteSession } from '@hua/db'
import { localTaskOwner, parseLocalTaskScope, type LocalTaskScope, LocalTaskError, type LocalTask, type LocalTaskExecution, type LocalTaskExecutor, type LocalTaskOutcome, type LocalTaskRequest } from '@hua/gen-tasks'
import { MediaError } from '@hua/media-store'
import { z } from 'zod'
import { ComposeError, ComposeTaskIdSchema, HUA_COMPOSE_ERROR_CODES, type Compose, type ComposeTaskId, type ComposeView } from './contract.ts'
import { EditListSchema, type EditList } from './edl.ts'
import { movieCanvasTitle } from './export.ts'
import { preflightCompose, type ComposePreflightOptions } from './preflight.ts'
import { COMPOSE_MIGRATIONS } from './schema.ts'

const ownerKind = 'compose_job'
const errorCode = z.enum(HUA_COMPOSE_ERROR_CODES)

/** 合成执行器接收从本地快照解析的清单。输出结算与输入释放共用 TSK 事务。 */
export interface ComposeExecutor extends Pick<LocalTaskExecutor, 'onSettled'> {
  /**
   * @param execution - TSK 分配的执行代次、取消信号和进度通道。
   * @param edl - 当前项目已提交的清单。
   * @returns 交给 TSK 裁决的执行结果。
   */
  run(execution: LocalTaskExecution, edl: EditList): Promise<LocalTaskOutcome>
}

function canonicalJson(edl: EditList): string {
  return JSON.stringify(edl, (_, value: unknown) => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return value
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
  })
}

function digest(json: string): string {
  return createHash('sha256').update(json).digest('hex')
}

function inputs(edl: EditList) {
  return new Set([...edl.clips, ...edl.tracks].map(item => item.mediaId))
}

function readEdl(db: SqliteSession, projectId: LocalTaskScope, taskId: ComposeTaskId): EditList {
  const row = db.get('SELECT edl_json, edl_hash FROM compose_jobs WHERE project_id=? AND task_id=?', [projectId, taskId])
  if (typeof row?.edl_json !== 'string' || digest(row.edl_json) !== row.edl_hash) {
    throw new ComposeError('HUA_COMPOSE_PERSISTENCE_FAILED')
  }
  return EditListSchema.parse(JSON.parse(row.edl_json))
}

function failure(cause: unknown): never {
  if (cause instanceof ComposeError) throw cause
  if (cause instanceof LocalTaskError) {
    if (cause.code === 'HUA_TASK_NOT_FOUND') throw new ComposeError('HUA_COMPOSE_NOT_FOUND', { cause })
    if (cause.code === 'HUA_TASK_KEY_CONFLICT') throw new ComposeError('HUA_COMPOSE_KEY_CONFLICT', { cause })
  }
  if (cause instanceof MediaError) throw new ComposeError('HUA_COMPOSE_MEDIA_UNAVAILABLE', { stage: 'check', cause })
  throw new ComposeError('HUA_COMPOSE_PERSISTENCE_FAILED', { cause })
}

function view(task: LocalTask, duration: unknown): ComposeView {
  if (typeof duration !== 'number' || !Number.isSafeInteger(duration) || duration <= 0) {
    throw new ComposeError('HUA_COMPOSE_PERSISTENCE_FAILED')
  }
  const { taskId, status, statusVersion, progress } = task
  const summary = { taskId, status, statusVersion, progress, durationMs: duration }
  if (task.status === 'succeeded') return { ...summary, outputMediaId: task.outputMediaId }
  if (task.status === 'failed') return { ...summary, error: { ...task.error, code: errorCode.parse(task.error.code) } }
  return summary
}

/**
 * 在 Host 插件作用域注册迁移、运行态媒体引用、执行器和 ctx.compose。
 * @param ctx - 已提供 huaDb、localTasks 和 mediaStore 的 Host。
 * @param options - 项目素材权限和预检资源。
 * @param executor - 负责执行清单与结算输出的 Host 实现。
 */
export function providePersistentCompose(ctx: Context, options: ComposePreflightOptions, executor: ComposeExecutor): void {
  preparePersistentCompose(ctx)(options, executor)
}

/** 先应用迁移，返回的启动函数须等旧工作目录恢复完毕后再调用。 */
export function preparePersistentCompose(ctx: Context) {
  const { huaDb } = ctx
  ctx.effect(() => huaDb.registerMigrations('compose', COMPOSE_MIGRATIONS), 'compose migrations')
  return (options: ComposePreflightOptions, executor: ComposeExecutor) => activateCompose(ctx, options, executor)
}

function activateCompose(ctx: Context, options: ComposePreflightOptions, executor: ComposeExecutor) {
  const { huaDb, localTasks, mediaStore } = ctx
  const stop = new AbortController()
  const pending = new Set<Promise<unknown>>()
  const signal = options.signal ? AbortSignal.any([stop.signal, options.signal]) : stop.signal

  function track<T>(work: Promise<T>): Promise<T> {
    pending.add(work)
    const done = () => { pending.delete(work) }
    void work.then(done, done)
    return work
  }

  function preflight(projectId: LocalTaskScope, edl: EditList) {
    stop.signal.throwIfAborted()
    return track(preflightCompose({ ...options, signal }, projectId, edl))
  }

  async function execute(execution: LocalTaskExecution): Promise<LocalTaskOutcome> {
    const { projectId, taskId } = execution
    let edl: EditList
    try {
      edl = huaDb.read(db => readEdl(db, projectId, taskId))
    } catch {
      return { status: 'failed', error: { code: 'HUA_COMPOSE_PERSISTENCE_FAILED', stage: 'check' } }
    }
    const signal = AbortSignal.any([stop.signal, execution.signal])
    const outcome = await executor.run({ ...execution, signal }, edl)
    if (!stop.signal.aborted) return outcome
    const { stage } = localTasks.get(projectId, taskId).progress
    return { status: 'failed', error: { code: 'HUA_COMPOSE_INTERRUPTED', stage } }
  }

  function jobScope(id: string) {
    const row = huaDb.read(db => db.get('SELECT project_id FROM compose_jobs WHERE task_id=?', [id]))
    return row && parseLocalTaskScope(row.project_id)
  }

  const dispose = ctx.effect(function* () {
    yield mediaStore.registerOwnerKind(ownerKind, 'local')
    yield mediaStore.registerOwnerScope(ownerKind, id => {
      const scope = jobScope(id)
      const owner = scope && localTaskOwner(scope)
      return owner?.kind === 'project' ? owner.id : undefined
    }, id => {
      const scope = jobScope(id)
      if (!scope) return undefined
      const owner = localTaskOwner(scope)
      const canvasId = owner.kind === 'canvas' ? owner.id
        : huaDb.read(db => readEdl(db, scope, ComposeTaskIdSchema.parse(id))).canvasId
      if (!canvasId) return undefined
      const title = movieCanvasTitle(ctx, scope, canvasId)
      if (title === undefined && owner.kind === 'project') return undefined
      return { canvasId, ...(title && { title }) }
    })
    // TSK 注册执行器时同步结算中断任务，随后调度排队任务。
    huaDb.transaction(db => {
      const jobs = db.all(`SELECT task_id, project_id FROM compose_jobs
        WHERE task_id IN (SELECT task_id FROM compose_job_inputs)`)
      for (const row of jobs) {
        const id = ComposeTaskIdSchema.parse(row.task_id)
        const task = localTasks.get(parseLocalTaskScope(row.project_id), id)
        if (task.status !== 'queued' && task.status !== 'running') continue
        const owner = { kind: ownerKind, id, role: 'input' }
        for (const input of db.all('SELECT media_id FROM compose_job_inputs WHERE task_id=?', [id])) {
          mediaStore.ref(MediaObjectIdSchema.parse(input.media_id), owner, db)
        }
      }
    })
    // 逆序卸载。TSK 等待同一个执行 Promise 后同步结算，期间仍需 MED 注册。
    yield async () => {
      stop.abort(new ComposeError('HUA_COMPOSE_INTERRUPTED'))
      await Promise.allSettled(pending)
    }
    yield localTasks.registerExecutor('compose', {
      run(execution) { return track(execute(execution)) },
      onSettled(db, task) {
        const owner = { kind: ownerKind, id: task.taskId, role: 'input' }
        // 独立记录输入，清单损坏时仍可释放引用。
        const refs = db.all('DELETE FROM compose_job_inputs WHERE task_id=? RETURNING media_id', [task.taskId])
        for (const ref of refs) mediaStore.unref(MediaObjectIdSchema.parse(ref.media_id), owner, db)
        return executor.onSettled?.(db, task)
      },
    })
  }, 'compose executor and media references')

  function summary(task: LocalTask): ComposeView {
    const row = huaDb.read(db => db.get('SELECT duration_ms FROM compose_jobs WHERE project_id=? AND task_id=?', [task.projectId, task.taskId]))
    return view(task, row?.duration_ms)
  }

  const service: Compose = {
    async validate(projectId, edl) {
      const { durationMs, requiredBytes } = await preflight(projectId, edl)
      return { durationMs, requiredBytes }
    },
    async create(projectId, edl, initiator, idempotencyKey) {
      stop.signal.throwIfAborted()
      const snapshot = structuredClone(edl)
      const json = canonicalJson(snapshot)
      const request: LocalTaskRequest = {
        kind: 'compose', projectId, initiator: structuredClone(initiator), idempotencyKey, inputDigest: digest(json),
      }
      try {
        const prior = localTasks.findByKey(request)
        if (prior) return summary(prior)
        const { durationMs } = await preflight(projectId, snapshot)
        stop.signal.throwIfAborted()
        const task = localTasks.enqueue(request, (db, taskId) => {
          const now = Date.now()
          db.run(`INSERT INTO compose_jobs(task_id,project_id,edl_json,edl_hash,duration_ms,created_at,updated_at)
            VALUES(?,?,?,?,?,?,?)`, [taskId, projectId, json, request.inputDigest, durationMs, now, now])
          const owner = { kind: ownerKind, id: taskId, role: 'input' }
          for (const id of inputs(snapshot)) {
            db.run('INSERT INTO compose_job_inputs(task_id,media_id,created_at,updated_at) VALUES(?,?,?,?)',
              [taskId, id, now, now])
            mediaStore.ref(id, owner, db)
          }
        })
        return view(task, durationMs)
      } catch (cause) { failure(cause) }
    },
    get(projectId, taskId) {
      try { return summary(localTasks.get(projectId, taskId)) } catch (cause) { failure(cause) }
    },
    edl(projectId, taskId) {
      try {
        localTasks.get(projectId, taskId)
        return huaDb.read(db => readEdl(db, projectId, taskId))
      } catch (cause) { failure(cause) }
    },
    list(projectId, limit) {
      try {
        const tasks = localTasks.list(projectId, limit)
        if (!tasks.length) return []
        const rows = huaDb.read(db => db.all(
          `SELECT task_id, duration_ms FROM compose_jobs WHERE project_id=? AND task_id IN (${tasks.map(() => '?').join(',')})`,
          [projectId, ...tasks.map(task => task.taskId)],
        ))
        const durations = new Map(rows.map(row => [row.task_id, row.duration_ms]))
        return tasks.map(task => view(task, durations.get(task.taskId)))
      } catch (cause) { failure(cause) }
    },
    async cancel(projectId, taskId) {
      try { return summary(await localTasks.cancel(projectId, taskId)) } catch (cause) { failure(cause) }
    },
  }
  ctx.provide('compose', service)
  return dispose
}
