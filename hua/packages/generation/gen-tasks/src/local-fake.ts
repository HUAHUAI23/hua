/** 显式认领和恢复的内存任务队列。业务回调使用夹具的真实同步事务。 */
import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { JobId, JobOutcome, JobSpec } from '@deepseek-ai/dsh-jobs'
import type { HuaDb, SqliteSession } from '@hua/db'
import { uuidv7 } from '@hua/ids'
import {
  type LocalTaskScope, LocalTaskError, type LocalTask, type LocalTaskExecutor, type LocalTaskId, type LocalTaskOutcome,
  type LocalTaskProgress, type LocalTaskRequest, type LocalTasks,
} from './local.ts'

/** Host 提供的事务、事件和 Job 注册入口。 */
export interface FakeLocalTaskOptions {
  readonly database: Pick<HuaDb, 'transaction'>
  readonly events: Context
  readonly startJob: (spec: JobSpec) => JobId
}

/** 消费方只依赖 LocalTasks。测试可控制开工、失去执行权和重新认领。 */
export interface FakeLocalTasks extends LocalTasks {
  /**
   * @param projectId - 所属项目或独立画布。
   * @param taskId - 要认领的排队任务。
   * @returns 本代次提交的终态。代次失效时拒绝提交。
   */
  run(projectId: LocalTaskScope, taskId: LocalTaskId): Promise<LocalTask>
  /**
   * 模拟启动对账，撤销旧代次的执行权。未取消的运行中任务重新排队。
   * @param projectId - 所属项目或独立画布。
   * @param taskId - 待恢复的任务。
   */
  recover(projectId: LocalTaskScope, taskId: LocalTaskId): void
}

interface Entry {
  task: LocalTask
  controller?: AbortController
  job?: { id: JobId; finish: (outcome: JobOutcome) => void }
}

const initialProgress: LocalTaskProgress = { stage: 'check', completed: 0, total: 1 }

function initiatorFields(initiator: LocalTaskRequest['initiator']): LocalTaskRequest['initiator'] {
  if (initiator.author === 'person') return { author: 'person' }
  return { author: 'agent', sessionId: initiator.sessionId, callId: initiator.callId }
}

function eventFields({ kind, projectId, taskId, statusVersion }: LocalTask) {
  return { kind, projectId, taskId, statusVersion }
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

function finishJob({ task, job }: Entry) {
  if (!job) return
  switch (task.status) {
    case 'queued':
    case 'running':
      return
    case 'succeeded':
      job.finish({ status: 'completed' })
      break
    case 'cancelled':
      job.finish({ status: 'killed' })
      break
    case 'failed':
      job.finish({ status: 'failed', detail: task.error.code })
      break
  }
}

/**
 * @param options - 每个夹具独立的 Host 依赖。
 * @returns 可通过 ctx.provide('localTasks', service) 注入的测试服务。
 */
export function createFakeLocalTasks({ database, events, startJob }: FakeLocalTaskOptions): FakeLocalTasks {
  const entries = new Map<LocalTaskId, Entry>()
  const executors = new Map<LocalTaskRequest['kind'], LocalTaskExecutor>()

  function lookup(projectId: LocalTaskScope, taskId: LocalTaskId): Entry {
    const entry = entries.get(taskId)
    if (entry?.task.projectId !== projectId) throw new LocalTaskError('HUA_TASK_NOT_FOUND')
    return entry
  }

  function executorFor(task: LocalTask): LocalTaskExecutor {
    const executor = executors.get(task.kind)
    if (!executor) throw new LocalTaskError('HUA_TASK_STATE_CONFLICT')
    return executor
  }

  function findByKey(request: LocalTaskRequest): LocalTask | undefined {
    for (const { task } of entries.values()) {
      if (task.projectId !== request.projectId || task.idempotencyKey !== request.idempotencyKey) continue
      if (task.inputDigest !== request.inputDigest || !isDeepStrictEqual(task.initiator, initiatorFields(request.initiator))) {
        throw new LocalTaskError('HUA_TASK_KEY_CONFLICT')
      }
      return structuredClone(task)
    }
  }

  function updated(task: LocalTask) {
    const { status, progress } = task
    if (status === 'queued' || status === 'running') {
      events.emit('hua/task/local-updated', { ...eventFields(task), status, progress: { ...progress } })
    }
  }

  function settle(entry: Entry, executor: LocalTaskExecutor, result: LocalTaskOutcome): LocalTask {
    const { task } = entry
    const outcome = outcomeFields(result)
    const progress: LocalTaskProgress = outcome.status === 'succeeded' ? { stage: 'import', completed: 1, total: 1 } : task.progress
    const cancelRequested = task.cancelRequested || (task.status === 'queued' && outcome.status === 'cancelled')
    const final = { ...task, ...outcome, progress, cancelRequested, statusVersion: task.statusVersion + 1 }
    // 执行器已经交还执行权。即使事务回滚，也只能由对账重新调度。
    delete entry.controller
    database.transaction(db => executor.onSettled?.(db, structuredClone(final)))
    entry.task = final
    finishJob(entry)
    events.emit('hua/task/local-settled', structuredClone({ ...eventFields(final), progress, initiator: task.initiator, ...outcome }))
    return structuredClone(final)
  }

  function cancel(entry: Entry): LocalTask {
    const { task } = entry
    if (task.status === 'queued') return settle(entry, executorFor(task), { status: 'cancelled' })
    if (task.status === 'running' && !task.cancelRequested) {
      entry.task = { ...task, cancelRequested: true, statusVersion: task.statusVersion + 1 }
      entry.controller?.abort()
    }
    return structuredClone(entry.task)
  }

  return {
    registerExecutor(kind, executor) {
      if (executors.has(kind)) throw new LocalTaskError('HUA_TASK_STATE_CONFLICT')
      executors.set(kind, executor)
      return () => { if (executors.get(kind) === executor) executors.delete(kind) }
    },
    findByKey,
    // 将回调的实际返回值交给 HuaDb，便于它拒绝异步回调并回滚。
    enqueue(input, write: (db: SqliteSession, taskId: LocalTaskId) => unknown) {
      const prior = findByKey(input)
      if (prior) return prior
      const taskId = brandString<LocalTaskId>(uuidv7())
      const { kind, projectId, initiator, idempotencyKey, inputDigest } = input
      const task: LocalTask = {
        kind, projectId, initiator: initiatorFields(initiator), idempotencyKey, inputDigest, taskId, status: 'queued', statusVersion: 1,
        generation: 0, cancelRequested: false, progress: initialProgress,
      }
      database.transaction(db => write(db, taskId))
      entries.set(taskId, { task })
      updated(task)
      return structuredClone(task)
    },
    projectForSession(taskId, sessionId) {
      const task = entries.get(taskId)?.task
      if (task?.initiator.author === 'agent' && task.initiator.sessionId === sessionId) return task.projectId
    },
    get(projectId, taskId) {
      return structuredClone(lookup(projectId, taskId).task)
    },
    list(projectId, limit) {
      const tasks = Array.from(entries.values(), entry => entry.task).filter(task => task.projectId === projectId)
      tasks.sort((a, b) => b.taskId.localeCompare(a.taskId))
      return structuredClone(tasks.slice(0, Math.min(20, Math.max(1, limit))))
    },
    cancel(projectId, taskId) {
      return new Promise(resolve => { resolve(cancel(lookup(projectId, taskId))) })
    },
    async run(projectId, taskId) {
      const entry = lookup(projectId, taskId)
      const { task } = entry
      if (task.status !== 'queued') throw new LocalTaskError('HUA_TASK_STATE_CONFLICT')
      const executor = executorFor(task)
      const generation = task.generation + 1
      const controller = new AbortController()
      entry.controller = controller
      entry.task = { ...task, status: 'running', generation, statusVersion: task.statusVersion + 1 }
      updated(entry.task)

      function current() {
        const snapshot = entry.task
        if (snapshot.status !== 'running' || snapshot.generation !== generation || entry.controller !== controller) {
          throw new LocalTaskError('HUA_TASK_STATE_CONFLICT')
        }
        return snapshot
      }

      let result: LocalTaskOutcome
      try {
        result = await executor.run({
          projectId, taskId, generation, signal: controller.signal,
          reportProgress({ stage, completed, total }) {
            const snapshot = current()
            if (snapshot.cancelRequested) throw new LocalTaskError('HUA_TASK_STATE_CONFLICT')
            if (!Number.isSafeInteger(completed) || !Number.isSafeInteger(total) || total < 1 || completed < 0 || completed > total) {
              throw new LocalTaskError('HUA_TASK_INVALID_INPUT')
            }
            entry.task = { ...snapshot, progress: { stage, completed, total }, statusVersion: snapshot.statusVersion + 1 }
            updated(entry.task)
          },
        })
      } catch {
        // 执行器异常可能含文件路径，只有显式返回的业务错误可进入任务摘要。
        result = { status: 'failed', error: { code: 'HUA_COMPOSE_RENDER_FAILED', stage: current().progress.stage } }
      }
      return settle(entry, executor, current().cancelRequested ? { status: 'cancelled' } : result)
    },
    recover(projectId, taskId) {
      const entry = lookup(projectId, taskId)
      const { task, controller } = entry
      if (task.status === 'running') {
        if (task.cancelRequested) settle(entry, executorFor(task), { status: 'cancelled' })
        else {
          entry.task = { ...task, status: 'queued', progress: initialProgress, statusVersion: task.statusVersion + 1 }
          delete entry.controller
          controller?.abort()
        }
      }
      events.emit('hua/task/local-recovered', { ...eventFields(entry.task), status: entry.task.status, generation: entry.task.generation })
    },
    attachJob(projectId, taskId, owner) {
      const entry = lookup(projectId, taskId)
      const { initiator } = entry.task
      if (initiator.author !== 'agent' || initiator.sessionId !== owner) throw new LocalTaskError('HUA_TASK_OWNER_MISMATCH')
      if (entry.job) return entry.job.id
      return startJob({
        kind: 'hua-compose', owner, label: '成片合成',
        toolCall: { callId: initiator.callId, rootCallId: initiator.callId },
        run({ id }) {
          const { promise: done, resolve } = Promise.withResolvers<JobOutcome>()
          function finish(outcome: JobOutcome) {
            delete entry.job
            resolve(outcome)
          }
          entry.job = { id, finish }
          finishJob(entry)
          return {
            done,
            cancel(reason) {
              if (entry.job?.id !== id) return
              if (reason === 'owner disposed' || reason === 'jobs service disposed') finish({ status: 'failed' })
              else cancel(entry)
            },
          }
        },
      })
    },
  }
}
