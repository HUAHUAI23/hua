/** Host remote service bridging `ctx.genTasks` and `ctx.mediaStore` to `@hua/ui-tasks`. */

import type { Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { CanvasError } from '@hua/canvas'
import { CLOUD_CREDIT_CURRENCY, GenTaskIdSchema, GenTaskStatusSchema, ModelKeySchema, type GenTaskStatus } from '@hua/contracts'
import { GenTaskError, pausesWithoutVendor, type GenTask, type GenTaskFilter } from '@hua/gen-tasks'
import type {} from '@hua/connections'
import type {} from '@hua/generation'
import type {} from '@hua/media-store'
import type { CanvasId, MediaObjectId, NodeId } from '@hua/ids'
import type {
  TaskQueueActionTarget,
  TaskQueueCost,
  TaskQueueEvent,
  TaskQueueItem,
  TaskQueueListRequest,
  TaskQueueMedia,
  TaskQueuePage,
  TaskQueueRetryTarget,
} from './types.ts'

const DEFAULT_TASK_LIST_LIMIT = 100
const MAX_TASK_LIST_LIMIT = 200
/** The first page never omits these, so counts and pending decisions stay complete. */
const OPEN_TASKS = [
  { statuses: ['queued', 'submitting', 'running', 'downloading', 'unknown'] },
  { statuses: ['failed'], errorCode: 'HUA_TASK_DOWNLOAD_FAILED' },
] as const satisfies readonly GenTaskFilter[]
/** Largest page `genTasks.list` accepts. */
const OPEN_BATCH = 1000

interface Place {
  readonly title: string | null
  readonly canvasTitle: string | null
}
type PlaceReader = (canvasId: CanvasId, nodeId: NodeId) => Place

/** Only a successful receipt reports a charge; an estimate is meaningful until the task ends. */
function projectCost({ source, status, estimate, actualAmount }: GenTask): TaskQueueCost | undefined {
  const currency = source === 'cloud' ? CLOUD_CREDIT_CURRENCY : estimate.currency
  if (actualAmount !== undefined) return { currency, amount: actualAmount, actual: true }
  if (status === 'failed' || status === 'cancelled') return undefined
  if (source === 'cloud' && (!estimate.cloud || estimate.direct || status === 'succeeded')) return undefined
  return { currency, amount: estimate.amount, actual: false }
}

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
  static inject = ['remoteAccess', 'typert', 'typertGateway', 'genTasks', 'generation', 'mediaStore', 'connections']

  constructor(ctx: Context) {
    super(ctx, 'taskQueueRemote', { namespace: 'taskQueue' })
  }

  /**
   * List persistent generation tasks as safe UI projections ordered newest-first.
   * @param request - optional status filter, page size, cursor and tasks to refresh.
   * @returns One page of task snapshots with same-origin thumbnail URLs.
   */
  @Remote('list')
  list(request?: TaskQueueListRequest): TaskQueuePage {
    const { genTasks } = this.ctx
    const statuses = parseStatuses(request?.statuses)
    const limit = normalizeLimit(request?.limit)
    const before = request?.before === undefined ? undefined : genTasks.get(GenTaskIdSchema.parse(request.before))
    if (request?.before !== undefined && !before) throw new GenTaskError('HUA_TASK_NOT_FOUND')
    const page = genTasks.list({
      ...(statuses ? { statuses } : {}),
      ...(before ? { before: { id: before.id, createdAt: before.createdAt } } : {}),
      limit,
    })
    const tasks = new Map(page.map(task => [task.id, task]))
    if (!statuses && !before && page.length === limit) {
      for (const filter of OPEN_TASKS) {
        for (const task of this.listAll(filter)) tasks.set(task.id, task)
      }
    }
    for (const id of request?.known ?? []) {
      const task = genTasks.get(GenTaskIdSchema.parse(id))
      if (task) tasks.set(task.id, task)
    }
    const last = page.length === limit ? page.at(-1) : undefined
    const place = this.places()
    return {
      items: [...tasks.values()]
        .map(task => this.project(task, place))
        .toSorted((left, right) => right.updatedAt - left.updatedAt || right.createdAt - left.createdAt),
      ...(last ? { next: last.id } : {}),
    }
  }

  /**
   * 统计停用这些厂商会暂停多少个进行中的任务。
   * @param vendorIds - 同一插件注册的厂商 ID。
   * @returns 不重复的任务数。
   */
  @Remote('pausedByVendors')
  pausedByVendors(vendorIds: readonly string[]): number {
    const { selector } = this.ctx.connections
    const vendors = vendorIds.flatMap(id => {
      const registration = selector.vendors.get(id)
      if (!registration) return []
      const connectionIds = new Set<string>(selector.list().filter(record => record.vendor === id).map(record => record.id))
      return [{ modelKeys: registration.modelKeys, keys: registration.keys, connectionIds }]
    })
    if (!vendors.length) return 0
    return [...this.listAll({ statuses: ['queued', 'submitting', 'running', 'downloading'] })]
      .filter(task => vendors.some(vendor => pausesWithoutVendor(task, vendor))).length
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
   * Stream task update and settlement events from the Host to the task list.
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

  private *listAll(filter: GenTaskFilter): Generator<GenTask> {
    let before: GenTask | undefined
    do {
      const batch = this.ctx.genTasks.list({ ...filter, ...(before && { before }), limit: OPEN_BATCH })
      yield* batch
      before = batch.length === OPEN_BATCH ? batch.at(-1) : undefined
    } while (before)
  }

  private projectMedia(mediaId: MediaObjectId): TaskQueueMedia {
    return {
      id: mediaId,
      thumbUrl: this.ctx.mediaStore.urlFor(mediaId, 'thumb'),
      fullUrl: this.ctx.mediaStore.urlFor(mediaId, 'original'),
    }
  }

  /** Read each canvas once per request. Deleted canvases and nodes have no place to locate. */
  private places(): PlaceReader {
    const canvases = new Map<CanvasId, { title: string; nodes: ReadonlyMap<NodeId, string> } | undefined>()
    const read = (canvasId: CanvasId) => {
      const canvas = this.ctx.get('canvas')
      try {
        return canvas && {
          title: canvas.get(canvasId).title,
          nodes: new Map(canvas.read(canvasId).nodes.map(node => [node.id, node.data.title.trim()])),
        }
      } catch (error) {
        if (!(error instanceof CanvasError) || error.code !== 'HUA_CANVAS_NOT_FOUND') {
          this.ctx.logger('ui-tasks').warn('Canvas unavailable to the task list', { canvasId, error })
        }
        return undefined
      }
    }
    return (canvasId, nodeId) => {
      if (!canvases.has(canvasId)) canvases.set(canvasId, read(canvasId))
      const canvas = canvases.get(canvasId)
      const title = canvas?.nodes.get(nodeId)
      return { title: title || null, canvasTitle: canvas && title !== undefined ? canvas.title : null }
    }
  }

  private project(task: GenTask, place = this.places()): TaskQueueItem {
    const { models } = this.ctx.generation
    const key = ModelKeySchema.safeParse(task.model)
    const model = key.success && models.has(key.data) ? models.get(key.data) : undefined
    const name = model?.displayName.trim()
    const kind = model?.kind ?? (['image', 'video', 'audio'] as const).find(value => value === task.model.split('/')[0])
    const { canvasId, nodeId } = task.origin
    const initiator = task.retryInitiator ?? task.origin.initiator
    const cost = projectCost(task)
    const media = task.resources
      .filter(resource => resource.role === 'output')
      .toSorted((left, right) => left.ordinal - right.ordinal)
      .map(resource => this.projectMedia(resource.mediaId))
    return {
      taskId: task.id,
      modelName: name && name !== task.model && name !== task.model.split('/').at(-1) ? name : null,
      ...(kind ? { kind } : {}),
      ...place(canvasId, nodeId),
      ...(cost ? { cost } : {}),
      status: task.status,
      statusVersion: task.statusVersion,
      attempt: task.attempt,
      ...(task.errorCode ? { errorCode: task.errorCode } : {}),
      ...(task.source !== 'cloud' && task.errorDetail ? { errorDetail: task.errorDetail } : {}),
      source: task.source,
      ...(task.cloudDisplay && { cloudDisplay: task.cloudDisplay }),
      ...(task.modelDisplay && { modelDisplay: task.modelDisplay }),
      canvasId,
      nodeId,
      initiatorAuthor: initiator.author,
      ...(initiator.author === 'agent' ? { sessionId: initiator.sessionId } : {}),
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
