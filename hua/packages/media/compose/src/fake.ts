/** 不启动编码器的成片服务，任务状态由测试显式推进。 */
import type { LocalTaskScope } from '@hua/gen-tasks'
import { isDeepStrictEqual } from 'node:util'
import type { TaskInitiator } from '@hua/contracts'
import { uuidv7, type MediaObjectId } from '@hua/ids'
import { ComposeError, ComposeTaskIdSchema, type Compose, type ComposeTaskId, type ComposeView } from './contract.ts'
import { preflightCompose, type ComposeMediaInfo, type ComposePreflightOptions } from './preflight.ts'
import type { EditList } from './edl.ts'

/** 每次预检从当前项目读取素材和资源夹具。 */
export interface FakeComposeOptions extends Omit<ComposePreflightOptions, 'media'> {
  /** 仅返回项目内可读、已就绪的原件。 */
  readonly media: (projectId: LocalTaskScope, mediaId: MediaObjectId) => ComposeMediaInfo | undefined
}

/** 模拟执行器释放资源时提交的结果。 */
export type FakeComposeOutcome =
  | { readonly status: 'succeeded'; readonly outputMediaId: MediaObjectId }
  | { readonly status: 'failed'; readonly error: NonNullable<ComposeView['error']> }
  | { readonly status: 'cancelled' }

/** 控制执行时机，消费方只依赖 Compose。 */
export interface FakeCompose extends Compose {
  /**
   * 开始处理排队任务。
   * @param projectId - 所属项目。
   * @param taskId - 待启动的任务。
   */
  start(projectId: LocalTaskScope, taskId: ComposeTaskId): Promise<void>
  /**
   * 结算运行中的任务。取消请求优先于随后提交的结果。
   * @param projectId - 所属项目。
   * @param taskId - 运行中的任务。
   * @param outcome - 执行器结果。
   */
  settle(projectId: LocalTaskScope, taskId: ComposeTaskId, outcome: FakeComposeOutcome): void
}

interface Task {
  readonly projectId: LocalTaskScope
  readonly key: string
  readonly initiator: TaskInitiator
  readonly edl: EditList
  cancelRequested: boolean
  view: ComposeView
}

function finish(task: Task, outcome: FakeComposeOutcome): void {
  const { view } = task
  let progress = view.progress
  if (outcome.status === 'succeeded') progress = { stage: 'import', completed: 1, total: 1 }
  if (outcome.status === 'failed') progress = { stage: outcome.error.stage, completed: 0, total: 1 }
  task.view = { ...view, ...structuredClone(outcome), progress, statusVersion: view.statusVersion + 1 }
}

/**
 * @param options - 本次测试的素材权限与资源预检。
 * @returns 可注入 ctx.compose 的独立内存服务。
 */
export function createFakeCompose(options: FakeComposeOptions): FakeCompose {
  const tasks = new Map<ComposeTaskId, Task>()
  const pending = new Map<string, { readonly edl: EditList; readonly initiator: TaskInitiator; readonly promise: Promise<ComposeView> }>()

  function projectTasks(projectId: LocalTaskScope): Task[] {
    return Array.from(tasks.values()).filter(task => task.projectId === projectId)
  }

  function lookup(projectId: LocalTaskScope, taskId: ComposeTaskId): Task {
    const task = tasks.get(taskId)
    if (task?.projectId !== projectId) throw new ComposeError('HUA_COMPOSE_NOT_FOUND')
    return task
  }

  return {
    validate(projectId, edl) {
      return preflightCompose(options, projectId, edl).then(({ durationMs, requiredBytes }) => ({ durationMs, requiredBytes }))
    },
    create(projectId, edl, initiator, key) {
      const request = structuredClone({ edl, initiator })
      const pendingKey = `${projectId}:${key}`
      const prior = projectTasks(projectId).find(task => task.key === key)
      if (prior) {
        if (!isDeepStrictEqual(prior.edl, request.edl) || !isDeepStrictEqual(prior.initiator, request.initiator)) {
          return Promise.reject(new ComposeError('HUA_COMPOSE_KEY_CONFLICT'))
        }
        return Promise.resolve(structuredClone(prior.view))
      }
      const inFlight = pending.get(pendingKey)
      if (inFlight) {
        if (!isDeepStrictEqual(inFlight.edl, request.edl) || !isDeepStrictEqual(inFlight.initiator, request.initiator)) {
          return Promise.reject(new ComposeError('HUA_COMPOSE_KEY_CONFLICT'))
        }
        return inFlight.promise.then(view => structuredClone(view))
      }
      const promise = Promise.resolve().then(async () => {
        const { durationMs } = await preflightCompose(options, projectId, request.edl)
        const taskId = ComposeTaskIdSchema.parse(uuidv7())
        const view: ComposeView = {
          taskId, status: 'queued', statusVersion: 1, durationMs,
          progress: { stage: 'check', completed: 0, total: 1 },
        }
        tasks.set(taskId, { projectId, key, ...request, view, cancelRequested: false })
        return view
      }).finally(() => { pending.delete(pendingKey) })
      pending.set(pendingKey, { edl: request.edl, initiator: request.initiator, promise })
      return promise.then(view => structuredClone(view))
    },
    get(projectId, taskId) {
      return structuredClone(lookup(projectId, taskId).view)
    },
    edl(projectId, taskId) {
      return structuredClone(lookup(projectId, taskId).edl)
    },
    list(projectId, limit) {
      // fake 的创建毫秒就是 UUIDv7 的时间前缀，同毫秒继续按完整 ID 倒序。
      const views = projectTasks(projectId).map(task => task.view)
      views.sort((a, b) => b.taskId.localeCompare(a.taskId))
      return structuredClone(views.slice(0, Math.min(20, Math.max(1, limit))))
    },
    cancel(projectId, taskId) {
      return Promise.resolve().then(() => {
        const task = lookup(projectId, taskId)
        if (task.view.status === 'queued') finish(task, { status: 'cancelled' })
        if (task.view.status === 'running') task.cancelRequested = true
        return structuredClone(task.view)
      })
    },
    async start(projectId, taskId) {
      const task = lookup(projectId, taskId)
      if (task.view.status !== 'queued') return
      try {
        await preflightCompose(options, projectId, task.edl)
      } catch (error) {
        if (!(error instanceof ComposeError)) throw error
        task.view = {
          ...task.view,
          status: 'failed',
          statusVersion: task.view.statusVersion + 1,
          progress: { stage: 'check', completed: 0, total: 1 },
          error: { code: error.code, stage: 'check', ...(error.itemIndex === undefined ? {} : { itemIndex: error.itemIndex }) },
        }
        return
      }
      task.view = {
        ...task.view, status: 'running', statusVersion: task.view.statusVersion + 1,
        progress: { stage: 'transcode', completed: 0, total: task.edl.clips.length },
      }
    },
    settle(projectId, taskId, outcome) {
      const task = lookup(projectId, taskId)
      if (task.view.status !== 'running') return
      finish(task, task.cancelRequested ? { status: 'cancelled' } : outcome)
    },
  }
}
