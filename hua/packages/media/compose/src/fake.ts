/** 不启动编码器的成片服务，任务状态由测试显式推进。 */
import { isDeepStrictEqual } from 'node:util'
import type { TaskInitiator } from '@hua/contracts'
import { uuidv7, type MediaObjectId, type ProjectId } from '@hua/ids'
import { ComposeError, ComposeTaskIdSchema, type Compose, type ComposeTaskId, type ComposeView } from './contract.ts'
import { EditListSchema, type EditList } from './edl.ts'

/** 每次预检从当前项目读取素材和资源夹具。 */
export interface FakeComposeOptions {
  /** 仅返回项目内可读、已就绪的原件。 */
  readonly media: (projectId: ProjectId, mediaId: MediaObjectId) => { kind: 'video' | 'audio'; durationMs: number } | undefined
  /** 返回所需字节数，能力或空间不足时抛出 ComposeError。 */
  readonly estimateBytes: (projectId: ProjectId, edl: EditList, durationMs: number) => number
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
  start(projectId: ProjectId, taskId: ComposeTaskId): void
  /**
   * 结算运行中的任务。取消请求优先于随后提交的结果。
   * @param projectId - 所属项目。
   * @param taskId - 运行中的任务。
   * @param outcome - 执行器结果。
   */
  settle(projectId: ProjectId, taskId: ComposeTaskId, outcome: FakeComposeOutcome): void
}

interface Task {
  readonly projectId: ProjectId
  readonly key: string
  readonly initiator: TaskInitiator
  readonly edl: EditList
  cancelRequested: boolean
  view: ComposeView
}

function preflight(options: FakeComposeOptions, projectId: ProjectId, edl: EditList) {
  const parsed = EditListSchema.safeParse(edl)
  if (!parsed.success) {
    const index = parsed.error.issues[0]?.path[1]
    throw new ComposeError('HUA_COMPOSE_INVALID_EDL', {
      stage: 'check', ...(typeof index === 'number' ? { itemIndex: index } : {}), cause: parsed.error,
    })
  }
  for (const [kind, items] of [['video', edl.clips], ['audio', edl.tracks]] as const) {
    for (const [itemIndex, item] of items.entries()) {
      const media = options.media(projectId, item.mediaId)
      if (media?.kind !== kind) throw new ComposeError('HUA_COMPOSE_MEDIA_UNAVAILABLE', { stage: 'check', itemIndex })
      if (item.outMs > media.durationMs) throw new ComposeError('HUA_COMPOSE_INVALID_EDL', { stage: 'check', itemIndex })
    }
  }
  const durationMs = edl.clips.reduce((sum, cut) => sum + (cut.outMs - cut.inMs) - cut.dissolveMs, 0)
  return { durationMs, requiredBytes: options.estimateBytes(projectId, edl, durationMs) }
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

  function projectTasks(projectId: ProjectId): Task[] {
    return Array.from(tasks.values()).filter(task => task.projectId === projectId)
  }

  function lookup(projectId: ProjectId, taskId: ComposeTaskId): Task {
    const task = tasks.get(taskId)
    if (task?.projectId !== projectId) throw new ComposeError('HUA_COMPOSE_NOT_FOUND')
    return task
  }

  return {
    validate(projectId, edl) {
      return Promise.resolve().then(() => preflight(options, projectId, edl))
    },
    create(projectId, edl, initiator, key) {
      const request = structuredClone({ edl, initiator })
      return Promise.resolve().then(() => {
        const prior = projectTasks(projectId).find(task => task.key === key)
        if (prior) {
          if (!isDeepStrictEqual(prior.edl, request.edl) || !isDeepStrictEqual(prior.initiator, request.initiator)) {
            throw new ComposeError('HUA_COMPOSE_KEY_CONFLICT')
          }
          return structuredClone(prior.view)
        }
        const { durationMs } = preflight(options, projectId, request.edl)
        const taskId = ComposeTaskIdSchema.parse(uuidv7())
        const view: ComposeView = {
          taskId, status: 'queued', statusVersion: 1, durationMs,
          progress: { stage: 'check', completed: 0, total: 1 },
        }
        tasks.set(taskId, { projectId, key, ...request, view, cancelRequested: false })
        return structuredClone(view)
      })
    },
    get(projectId, taskId) {
      return structuredClone(lookup(projectId, taskId).view)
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
    start(projectId, taskId) {
      const task = lookup(projectId, taskId)
      if (task.view.status !== 'queued') return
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
