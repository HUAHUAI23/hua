/** Host remote service bridging `ctx.genTasks` and `ctx.mediaStore` to `@hua/ui-tasks`. */

import type { Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { GenTaskIdSchema, GenTaskStatusSchema, ModelKeySchema, type GenTaskStatus } from '@hua/contracts'
import { GenTaskError, type GenTask } from '@hua/gen-tasks'
import type {} from '@hua/generation'
import type {} from '@hua/media-store'
import type { MediaObjectId } from '@hua/ids'
import type {
  TaskQueueActionTarget,
  TaskQueueEvent,
  TaskQueueItem,
  TaskQueueListRequest,
  TaskQueueMedia,
  TaskQueueRetryTarget,
} from './types.ts'

const DEFAULT_TASK_LIST_LIMIT = 100
const MAX_TASK_LIST_LIMIT = 200

function normalizeLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return DEFAULT_TASK_LIST_LIMIT
  const floored = Math.floor(limit)
  if (floored < 1) return 1
  if (floored > MAX_TASK_LIST_LIMIT) return MAX_TASK_LIST_LIMIT
  return floored
}

function parseStatuses(statuses: readonly GenTaskStatus[] | undefined): readonly GenTaskStatus[] | undefined {
  if (!statuses || statuses.length === 0) return undefined
  return statuses.map(status => GenTaskStatusSchema.parse(status))
}

/** Host remote controller for listing, cancelling, retrying, and watching generation tasks. */
export class TaskQueueRemote extends TypertRemoteService {
  static inject = ['remoteAccess', 'typert', 'typertGateway', 'genTasks', 'generation', 'mediaStore']

  constructor(ctx: Context) {
    super(ctx, 'taskQueueRemote', { namespace: 'taskQueue' })
  }

  /**
   * List recent persistent generation tasks as safe UI projections ordered newest-first.
   * @param request - optional status filter and result limit.
   * @returns Safe task snapshots with same-origin thumbnail URLs.
   */
  @Remote('list')
  list(request?: TaskQueueListRequest): readonly TaskQueueItem[] {
    const statuses = parseStatuses(request?.statuses)
    const limit = normalizeLimit(request?.limit)
    const tasks = this.ctx.genTasks.list({
      ...(statuses ? { statuses } : {}),
      limit,
    })
    return tasks
      .map(task => this.project(task))
      .toSorted((left, right) => right.updatedAt - left.updatedAt || right.createdAt - left.createdAt)
  }

  /**
   * Cancel an active generation task by identifier.
   * @param target - task identifier to cancel.
   * @returns Latest safe task snapshot after cancellation, or null when missing.
   */
  @Remote('cancel')
  async cancel(target: TaskQueueActionTarget): Promise<TaskQueueItem | null> {
    const taskId = GenTaskIdSchema.parse(target.taskId)
    const existing = this.ctx.genTasks.get(taskId)
    if (!existing) throw new GenTaskError('HUA_TASK_NOT_FOUND')
    try {
      await this.ctx.genTasks.cancel(taskId)
    } catch (error) {
      // The cloud attempt still has a durable cancellation intent while confirmation is pending.
      if (existing.source !== 'cloud' || !(error instanceof GenTaskError) || error.code !== 'HUA_TASK_CANCEL_UNCONFIRMED') throw error
    }
    const latest = this.ctx.genTasks.get(taskId)
    return latest ? this.project(latest) : null
  }

  /**
   * Retry a failed task or a user-confirmed unknown task without switching connection sources.
   * @param target - task identifier and explicit `confirmUnknown` flag for unknown tasks.
   * @returns Updated safe task snapshot after retry acceptance.
   */
  @Remote('retry')
  retry(target: TaskQueueRetryTarget): TaskQueueItem {
    const taskId = GenTaskIdSchema.parse(target.taskId)
    const existing = this.ctx.genTasks.get(taskId)
    if (!existing) throw new GenTaskError('HUA_TASK_NOT_FOUND')
    if (existing.cloudDisplay?.phase === 'expired') throw new GenTaskError('HUA_TASK_RESULT_EXPIRED')
    const updated = this.ctx.genTasks.retry(
      taskId,
      target.downloadOnly === true ? { downloadOnly: true } : target.confirmUnknown === true ? { confirmUnknown: true } : undefined,
    )
    return this.project(updated)
  }

  /**
   * Stream task update and settlement events from the Host to the bottom task bar.
   * @param signal - abort signal closed when the client unsubscribes or disconnects.
   * @returns Async iterable of task lifecycle events in emission order.
   */
  @Remote({ mode: 'stream' })
  async *watch(signal: AbortSignal): AsyncIterable<TaskQueueEvent> {
    const queue: TaskQueueEvent[] = []
    let wake: (() => void) | undefined
    const push = (event: TaskQueueEvent): void => {
      queue.push(event)
      wake?.()
      wake = undefined
    }
    const offUpdated = this.ctx.on('hua/task/updated', (task: GenTask, previousStatus?: GenTaskStatus) => {
      push({
        kind: 'updated',
        task: this.project(task),
        ...(previousStatus ? { previousStatus } : {}),
      })
    })
    const offSettled = this.ctx.on('hua/task/settled', (task: GenTask) => {
      push({
        kind: 'settled',
        task: this.project(task),
      })
    })
    const abort = (): void => {
      wake?.()
      wake = undefined
    }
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

  private projectMedia(mediaId: MediaObjectId): TaskQueueMedia {
    return {
      id: mediaId,
      thumbUrl: this.ctx.mediaStore.urlFor(mediaId, 'thumb'),
      fullUrl: this.ctx.mediaStore.urlFor(mediaId, 'original'),
    }
  }

  private project(task: GenTask): TaskQueueItem {
    const { models } = this.ctx.generation
    const key = ModelKeySchema.safeParse(task.model)
    const name = key.success && models.has(key.data) ? models.get(key.data).displayName.trim() : undefined
    const media = task.resources
      .filter(resource => resource.role === 'output')
      .toSorted((left, right) => left.ordinal - right.ordinal)
      .map(resource => this.projectMedia(resource.mediaId))
    return {
      taskId: task.id,
      modelName: name && name !== task.model && name !== task.model.split('/').at(-1) ? name : null,
      status: task.status,
      statusVersion: task.statusVersion,
      attempt: task.attempt,
      ...(task.errorCode ? { errorCode: task.errorCode } : {}),
      ...(task.source !== 'cloud' && task.errorDetail ? { errorDetail: task.errorDetail } : {}),
      source: task.source,
      ...(task.cloudDisplay && { cloudDisplay: task.cloudDisplay }),
      ...(task.modelDisplay && { modelDisplay: task.modelDisplay }),
      canvasId: task.origin.canvasId,
      nodeId: task.origin.nodeId,
      initiatorAuthor: task.origin.initiator.author,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
      ...(task.settledAt !== undefined ? { settledAt: task.settledAt } : {}),
      media,
    }
  }
}

/**
 * Install the Host remote service backing `@hua/ui-tasks`.
 * @param ctx - Cordis Host context.
 */
export function apply(ctx: Context): void {
  ctx.plugin(TaskQueueRemote)
}
