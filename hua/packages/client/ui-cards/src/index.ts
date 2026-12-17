import type { Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { CanvasIdSchema, GenTaskIdSchema, NodeIdSchema } from '@hua/contracts'
import { GenTaskError, type GenTask } from '@hua/gen-tasks'
import type {} from '@hua/media-store'
import type { CardTaskRetryTarget, CardTaskSnapshot, CardTaskTarget } from './types.ts'

/** Read, watch and retry persisted generation tasks for conversation tool cards. */
export class CardTasksRemote extends TypertRemoteService {
  static inject = ['remoteAccess', 'typert', 'typertGateway', 'genTasks', 'mediaStore']

  constructor(ctx: Context) {
    super(ctx, 'cardTasksRemote', { namespace: 'cardTasks' })
  }

  /**
   * Read the latest persisted state for a generation task owned by the given canvas node.
   * @param target - canvas, node and task identifiers recorded in the Session card.
   * @returns Safe task snapshot with same-origin thumbnail URLs, or null if not found.
   */
  @Remote('get')
  get(target: CardTaskTarget): CardTaskSnapshot | null {
    const parsed = parseTarget(target)
    const task = this.ctx.genTasks.get(parsed.taskId)
    if (!task || !matchesTarget(task, parsed)) return null
    return this.project(task)
  }

  /**
   * Request a retry for a failed task or a user-confirmed unknown task.
   * @param target - task target plus explicit confirmation when status is unknown.
   * @returns Updated task snapshot after the task service accepts the retry.
   */
  @Remote('retry')
  retry(target: CardTaskRetryTarget): CardTaskSnapshot {
    const parsed = parseTarget(target)
    const current = this.ctx.genTasks.get(parsed.taskId)
    if (!current || !matchesTarget(current, parsed)) {
      throw new GenTaskError('HUA_TASK_NOT_FOUND')
    }
    const updated = this.ctx.genTasks.retry(
      parsed.taskId,
      target.confirmUnknown === true ? { confirmUnknown: true } : undefined,
    )
    return this.project(updated)
  }

  /**
   * Stream persistent task updates and settlement events for one generation task.
   * @param target - canvas, node and task identifiers to watch.
   * @param signal - abort signal closed when the client unsubscribes or disconnects.
   * @returns Async iterable of task snapshots ordered as received from Host events.
   */
  @Remote({ mode: 'stream' })
  async *watch(target: CardTaskTarget, signal: AbortSignal): AsyncIterable<CardTaskSnapshot> {
    const parsed = parseTarget(target)
    const queue: CardTaskSnapshot[] = []
    let wake: (() => void) | undefined
    const push = (task: GenTask): void => {
      if (!matchesTarget(task, parsed)) return
      queue.push(this.project(task))
      wake?.()
      wake = undefined
    }
    const initial = this.ctx.genTasks.get(parsed.taskId)
    if (initial && matchesTarget(initial, parsed)) {
      queue.push(this.project(initial))
    }
    const offUpdated = this.ctx.on('hua/task/updated', task => { push(task) })
    const offSettled = this.ctx.on('hua/task/settled', task => { push(task) })
    const abort = (): void => { wake?.(); wake = undefined }
    signal.addEventListener('abort', abort, { once: true })
    try {
      while (!signal.aborted) {
        const next = queue.shift()
        if (next) {
          yield next
          continue
        }
        await new Promise<void>(resolve => { wake = resolve })
      }
    } finally {
      signal.removeEventListener('abort', abort)
      offUpdated()
      offSettled()
    }
  }

  private project(task: GenTask): CardTaskSnapshot {
    const media = task.resources
      .filter(resource => resource.role === 'output')
      .toSorted((left, right) => left.ordinal - right.ordinal)
      .map(resource => ({
        id: resource.mediaId,
        thumbUrl: this.ctx.mediaStore.urlFor(resource.mediaId, 'thumb'),
        fullUrl: this.ctx.mediaStore.urlFor(resource.mediaId, 'original'),
      }))
    return {
      taskId: task.id,
      status: task.status,
      statusVersion: task.statusVersion,
      ...(task.errorCode ? { errorCode: task.errorCode } : {}),
      source: task.source,
      media,
    }
  }
}

function parseTarget(target: CardTaskTarget): CardTaskTarget {
  return {
    canvasId: CanvasIdSchema.parse(target.canvasId),
    nodeId: NodeIdSchema.parse(target.nodeId),
    taskId: GenTaskIdSchema.parse(target.taskId),
  }
}

function matchesTarget(task: GenTask, target: CardTaskTarget): boolean {
  return task.id === target.taskId
    && task.origin.canvasId === target.canvasId
    && task.origin.nodeId === target.nodeId
}

/**
 * Install the Host remote service backing generation task cards.
 * @param ctx - Cordis Host context.
 */
export function apply(ctx: Context): void {
  ctx.plugin(CardTasksRemote)
}
