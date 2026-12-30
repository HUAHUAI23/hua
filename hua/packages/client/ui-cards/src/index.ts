import { submittedGeneration } from '@hua/ui-kit'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { CanvasError } from '@hua/canvas'
import { CanvasIdSchema, GenTaskIdSchema, MediaObjectIdSchema, NodeIdSchema } from '@hua/contracts'
import { DocumentError, type DocumentId } from '@hua/documents'
import { FlowError, type FlowRunId, type FlowRunView } from '@hua/flows'
import { GenTaskError, type GenTask } from '@hua/gen-tasks'
import { isUuidV7, type MediaObjectId, type NodeId } from '@hua/ids'
import type {} from '@hua/media-store'
import { reserveMediaName } from '@hua/media-store/library-types'
import { AssetError, type AssetDetail, type AssetScope } from '@hua/story-assets'
import type {
  CardAssetSnapshot,
  CardAssetTarget,
  CardDocumentSnapshot,
  CardFlowNodeSnapshot,
  CardFlowRunSnapshot,
  CardFlowRunTarget,
  CardTaskMedia,
  CardTaskRetryTarget,
  CardTaskSnapshot,
  CardTaskTarget,
} from './types.ts'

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
    if (current.cloudDisplay?.phase === 'expired') throw new GenTaskError('HUA_TASK_RESULT_EXPIRED')
    const updated = this.ctx.genTasks.retry(
      parsed.taskId,
      target.downloadOnly === true ? { downloadOnly: true } : target.confirmUnknown === true ? { confirmUnknown: true } : undefined,
    )
    return this.project(updated)
  }

  /**
   * Request cancellation for an in-progress generation task owned by the given canvas node.
   * @param target - canvas, node and task identifiers recorded in the Session card.
   * @returns Updated task snapshot after the task service processes cancellation.
   */
  @Remote('cancel')
  async cancel(target: CardTaskTarget): Promise<CardTaskSnapshot> {
    const parsed = parseTarget(target)
    const current = this.ctx.genTasks.get(parsed.taskId)
    if (!current || !matchesTarget(current, parsed)) {
      throw new GenTaskError('HUA_TASK_NOT_FOUND')
    }
    try {
      await this.ctx.genTasks.cancel(parsed.taskId)
    } catch (error) {
      // The cloud attempt still has a durable cancellation intent while confirmation is pending.
      if (current.source !== 'cloud' || !(error instanceof GenTaskError) || error.code !== 'HUA_TASK_CANCEL_UNCONFIRMED') throw error
    }
    const updated = this.ctx.genTasks.get(parsed.taskId)
    if (!updated || !matchesTarget(updated, parsed)) {
      throw new GenTaskError('HUA_TASK_NOT_FOUND')
    }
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

  /**
   * Look up a live story asset by reference key and derive same-origin thumbnail URLs.
   * @param target - asset reference with optional scope, expected asset ID and attached media ID.
   * @returns Live asset summary, or null when the asset was deleted or unavailable.
   */
  @Remote('getAsset')
  getAsset(target: CardAssetTarget): CardAssetSnapshot | null {
    const ref = target.ref.trim()
    if (!ref) return null
    const requestedMediaId = target.mediaId === undefined ? undefined : MediaObjectIdSchema.parse(target.mediaId)
    const storyAssets = this.ctx.get('storyAssets')
    const canvas = this.ctx.get('canvas')
    if (!storyAssets || !canvas) return null
    const project = target.sessionId && canvas.projectForSession?.(target.sessionId)
    const scope: AssetScope | undefined = project ? { kind: 'project', id: project } : target.scope
    if (!scope || (target.scope && (scope.kind !== target.scope.kind || scope.id !== target.scope.id))) return null
    const resolved = storyAssets.resolveRef(scope, ref)
    if (!resolved || (target.assetId !== undefined && resolved.assetId !== target.assetId)) return null
    try {
      const detail = storyAssets.get(resolved.assetId)
      const mediaId = pickAssetMediaId(detail, requestedMediaId)
      const media = mediaId ? this.projectMedia(mediaId) : undefined
      return {
        assetId: detail.id,
        scope: detail.scope,
        ref: detail.refKey,
        name: detail.name,
        type: detail.type,
        ...(media ? { media } : {}),
      }
    } catch (error) {
      if (error instanceof AssetError && error.code === 'HUA_ASSET_NOT_FOUND') return null
      throw error
    }
  }

  /**
   * Look up live document metadata without transferring document body text.
   * @param documentId - document UUIDv7 recorded in the Session card.
   * @returns Live document summary, or null when the document was deleted or unavailable.
   */
  @Remote('getDocument')
  getDocument(documentId: DocumentId): CardDocumentSnapshot | null {
    if (!isUuidV7(documentId)) return null
    const documents = this.ctx.get('documents')
    if (!documents) return null
    try {
      const content = documents.read(brandString<DocumentId>(documentId), { range: { from: 0, to: 0 } })
      return {
        documentId: content.document.id,
        scope: content.document.scope,
        kind: content.document.kind,
        title: content.document.title,
        currentVersion: content.document.currentVersion,
      }
    } catch (error) {
      if (error instanceof DocumentError && error.code === 'HUA_DOC_NOT_FOUND') return null
      throw error
    }
  }

  /**
   * Read the latest persisted state for a canvas flow run.
   * @param target - canvas and flow run identifiers recorded in the Session card.
   * @returns Safe flow run snapshot with member statuses, or null when not found.
   */
  @Remote('getFlowRun')
  getFlowRun(target: CardFlowRunTarget): CardFlowRunSnapshot | null {
    const parsed = parseFlowRunTarget(target)
    const flows = this.ctx.get('flows')
    if (!flows) return null
    try {
      const view = flows.status(parsed.runId)
      if (view.canvasId !== parsed.canvasId) return null
      return this.projectFlowRun(view)
    } catch (error) {
      if (error instanceof FlowError && error.code === 'HUA_FLOW_RUN_NOT_FOUND') return null
      throw error
    }
  }

  /**
   * Request cancellation for unfinished members of a canvas flow run.
   * @param target - canvas and flow run identifiers recorded in the Session card.
   * @returns Updated flow run snapshot after cancellation is requested.
   */
  @Remote('cancelFlowRun')
  async cancelFlowRun(target: CardFlowRunTarget): Promise<CardFlowRunSnapshot> {
    const parsed = parseFlowRunTarget(target)
    const flows = this.ctx.get('flows')
    if (!flows) throw new FlowError('HUA_FLOW_RUN_NOT_FOUND')
    const current = flows.status(parsed.runId)
    if (current.canvasId !== parsed.canvasId) throw new FlowError('HUA_FLOW_RUN_NOT_FOUND')
    await flows.cancel(parsed.runId)
    const updated = flows.status(parsed.runId)
    if (updated.canvasId !== parsed.canvasId) throw new FlowError('HUA_FLOW_RUN_NOT_FOUND')
    return this.projectFlowRun(updated)
  }

  /**
   * Stream committed flow run state changes for one persisted canvas flow run.
   * @param target - canvas and flow run identifiers to watch.
   * @param signal - abort signal closed when the client unsubscribes or disconnects.
   * @returns Async iterable of flow run snapshots in commit order.
   */
  @Remote({ mode: 'stream' })
  async *watchFlowRun(target: CardFlowRunTarget, signal: AbortSignal): AsyncIterable<CardFlowRunSnapshot> {
    const parsed = parseFlowRunTarget(target)
    const flows = this.ctx.get('flows')
    if (!flows) return
    const queue: CardFlowRunSnapshot[] = []
    let wake: (() => void) | undefined
    const push = (view: FlowRunView): void => {
      if (view.id !== parsed.runId || view.canvasId !== parsed.canvasId) return
      queue.push(this.projectFlowRun(view))
      wake?.()
      wake = undefined
    }
    try {
      const initial = flows.status(parsed.runId)
      if (initial.canvasId === parsed.canvasId) {
        queue.push(this.projectFlowRun(initial))
      }
    } catch (error) {
      if (!(error instanceof FlowError && error.code === 'HUA_FLOW_RUN_NOT_FOUND')) throw error
    }
    const offRunState = this.ctx.on('hua/canvas/run-state', view => { push(view) })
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
      offRunState()
    }
  }

  private projectFlowRun(view: FlowRunView): CardFlowRunSnapshot {
    const titles = this.readNodeTitles(view.canvasId)
    const charges: (number | undefined)[] = []
    const nodes: CardFlowNodeSnapshot[] = view.nodes.map(node => {
      const title = titles.get(node.nodeId)
      const task = node.genTaskId ? this.ctx.genTasks.get(node.genTaskId) : undefined
      if (view.status === 'succeeded') charges.push(task?.actualAmount)
      const input = task ?? node.plannedInput
      const failure = node.status === 'failed' ? task?.errorCode : undefined
      const errorCode = failure === 'HUA_GEN_INSUFFICIENT_BALANCE' || failure === 'HUA_GEN_INVALID_KEY' || failure === 'HUA_GW_AUTH_REQUIRED'
        ? failure : node.errorCode
      return {
        nodeId: node.nodeId,
        ...(title ? { title } : {}),
        ...(input && { submission: submittedGeneration(input) }),
        status: node.status,
        ...(node.stale === undefined ? {} : { stale: node.stale }),
        ...(errorCode === undefined ? {} : { errorCode }),
        updatedAt: node.updatedAt,
      }
    })
    return {
      ...(charges.length && charges.every(amount => amount !== undefined)
        ? { actualAmount: charges.reduce((sum, value) => sum + value, 0) } : {}),
      runId: view.id,
      canvasId: view.canvasId,
      status: view.status,
      updatedAt: view.updatedAt,
      ...(view.settledAt === undefined ? {} : { settledAt: view.settledAt }),
      nodes,
    }
  }

  private readNodeTitles(canvasId: CardFlowRunTarget['canvasId']): Map<NodeId, string> {
    const titles = new Map<NodeId, string>()
    const canvas = this.ctx.get('canvas')
    if (!canvas) return titles
    try {
      const snapshot = canvas.read(canvasId)
      for (const node of snapshot.nodes) {
        const title = node.data.title.trim()
        if (title) titles.set(node.id, title)
      }
    } catch (error) {
      if (!(error instanceof CanvasError)) throw error
    }
    return titles
  }

  private projectMedia(mediaId: MediaObjectId): CardTaskMedia {
    return {
      id: mediaId,
      thumbUrl: this.ctx.mediaStore.urlFor(mediaId, 'thumb'),
      fullUrl: this.ctx.mediaStore.urlFor(mediaId, 'original'),
    }
  }

  private project(task: GenTask): CardTaskSnapshot {
    const outputs = task.resources.filter(resource => resource.role === 'output')
      .toSorted((left, right) => left.ordinal - right.ordinal)
    const { canvasId, nodeId } = task.origin
    const title = outputs.length && canvasId && nodeId && this.readNodeTitles(canvasId).get(nodeId)
    const names = new Set<string>()
    const media = outputs.map(({ mediaId }) => {
      const item = this.projectMedia(mediaId)
      if (!title) return item
      const source = this.ctx.mediaStore.get(mediaId)
      return source ? { ...item, fileName: reserveMediaName(names, title, source.mime) } : item
    })
    return {
      taskId: task.id,
      status: task.status,
      statusVersion: task.statusVersion,
      ...(task.origin.initiator.author === 'agent' && { ownerSessionId: task.origin.initiator.sessionId }),
      ...(task.actualAmount !== undefined && { actualAmount: task.actualAmount }),
      ...(task.errorCode ? { errorCode: task.errorCode } : {}),
      ...(task.source === 'byok' && task.status === 'cancelled' && task.errorCode === 'HUA_TASK_CANCELLED'
        && task.errorDetail && { localCancellation: true as const }),
      source: task.source,
      ...(task.cloudDisplay && { cloudDisplay: task.cloudDisplay }),
      ...(task.modelDisplay && { modelDisplay: task.modelDisplay }),
      submission: submittedGeneration(task),
      media,
    }
  }
}

function pickAssetMediaId(detail: AssetDetail, requestedMediaId?: MediaObjectId): MediaObjectId | undefined {
  if (requestedMediaId) return requestedMediaId
  const defaultPrimary = detail.images.find(image => image.variantId === detail.defaultVariantId && image.isPrimary)
  if (defaultPrimary) return defaultPrimary.mediaId
  const anyPrimary = detail.images.find(image => image.isPrimary)
  if (anyPrimary) return anyPrimary.mediaId
  return detail.images[0]?.mediaId
}

function parseTarget(target: CardTaskTarget): CardTaskTarget {
  return {
    canvasId: CanvasIdSchema.parse(target.canvasId),
    nodeId: NodeIdSchema.parse(target.nodeId),
    taskId: GenTaskIdSchema.parse(target.taskId),
  }
}

function parseFlowRunTarget(target: CardFlowRunTarget): CardFlowRunTarget {
  const canvasId = CanvasIdSchema.parse(target.canvasId)
  if (typeof target.runId !== 'string' || !isUuidV7(target.runId)) {
    throw new FlowError('HUA_FLOW_TARGET_INVALID')
  }
  return {
    canvasId,
    runId: brandString<FlowRunId>(target.runId),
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
