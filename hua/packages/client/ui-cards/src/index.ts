import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@hua/canvas'
import { CanvasIdSchema, GenTaskIdSchema, MediaObjectIdSchema, NodeIdSchema } from '@hua/contracts'
import { DocumentError, type DocumentId } from '@hua/documents'
import { GenTaskError, type GenTask } from '@hua/gen-tasks'
import { isUuidV7, type MediaObjectId } from '@hua/ids'
import type {} from '@hua/media-store'
import type {} from '@hua/policy'
import { AssetError, type AssetDetail, type AssetScope } from '@hua/story-assets'
import type {
  CardApprovalGrantTarget,
  CardApprovalStatusTarget,
  CardApprovalTarget,
  CardAssetSnapshot,
  CardAssetTarget,
  CardDocumentSnapshot,
  CardSpendApprovalStatus,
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

  /**
   * Look up a live story asset by reference key and derive same-origin thumbnail URLs.
   * @param target - asset reference key and optional attached media ID.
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
    const seen = new Set<string>()
    for (const item of canvas.list()) {
      const scope: AssetScope = item.projectId
        ? { kind: 'project', id: item.projectId }
        : { kind: 'canvas', id: item.id }
      const key = `${scope.kind}:${scope.id}`
      if (seen.has(key)) continue
      seen.add(key)
      const resolved = storyAssets.resolveRef(scope, ref)
      if (!resolved) continue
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
    return null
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
   * Claim the active responder lease for a pending spend approval request on the Host.
   * @param target - Session identifier, active tool call ID, and spend tool name.
   * @returns Opaque responder lease token, or null when no matching pending spend request is active.
   */
  @Remote('claimSessionApproval')
  claimSessionApproval(target: CardApprovalTarget): string | null {
    const resolved = this.resolveApprovalPolicy(target)
    if (!resolved) return null
    return resolved.policy.claimSessionGrantResponder(resolved.session, resolved.callId, resolved.toolName)
  }

  /**
   * Release a previously claimed responder lease when the responder unmounts or delegates.
   * @param target - Session identifier, active tool call ID, spend tool name, and responder token.
   * @returns True when the Host cleared the matching active lease, otherwise false.
   */
  @Remote('releaseSessionApproval')
  releaseSessionApproval(target: CardApprovalGrantTarget): boolean {
    const responderToken = target.responderToken.trim()
    if (!responderToken) return false
    const resolved = this.resolveApprovalPolicy(target)
    if (!resolved) return false
    return resolved.policy.releaseSessionGrantResponder(
      resolved.session,
      resolved.callId,
      resolved.toolName,
      responderToken,
    )
  }

  /**
   * Atomically settle an active pending spend approval request on the Host with session scope.
   * @param target - Session identifier, active tool call ID, spend tool name, and current responder token.
   * @returns True when the Host policy settled the active pending spend request, otherwise false.
   */
  @Remote('grantSessionApproval')
  grantSessionApproval(target: CardApprovalGrantTarget): boolean {
    const responderToken = target.responderToken.trim()
    if (!responderToken) return false
    const resolved = this.resolveApprovalPolicy(target)
    if (!resolved) return false
    return resolved.policy.requestSessionGrant(
      resolved.session,
      resolved.callId,
      resolved.toolName,
      responderToken,
    )
  }

  /**
   * Query the Host-side status of one spend approval call to reconcile lost grant responses.
   * When `invalidateResponderToken` is provided and the request is still pending under that token,
   * the Host atomically invalidates it before returning `'pending'`.
   * @param target - Session identifier, tool call ID, spend tool name, and optional token to invalidate.
   * @returns `'pending'`, the durable conclusion, or `'unknown'`.
   */
  @Remote('getSpendApprovalStatus')
  getSpendApprovalStatus(target: CardApprovalStatusTarget): CardSpendApprovalStatus {
    const resolved = this.resolveApprovalPolicy(target)
    if (!resolved) return 'unknown'
    const invalidateToken = target.invalidateResponderToken?.trim() || undefined
    return resolved.policy.getSpendApprovalStatus(
      resolved.session,
      resolved.callId,
      resolved.toolName,
      invalidateToken,
    )
  }

  private resolveApprovalPolicy(target: CardApprovalTarget) {
    const sessionId = target.sessionId.trim()
    const callId = target.callId.trim()
    const toolName = target.toolName.trim()
    if (!sessionId || !callId || !toolName) return null
    const policy = this.ctx.get('huaPolicy')
    const agents = this.ctx.get('agents')
    if (!policy || !agents) return null
    const agent = agents.get(brandString<SessionId>(sessionId))
    if (!agent) return null
    return { policy, session: agent.session, callId, toolName }
  }

  private projectMedia(mediaId: MediaObjectId): CardTaskMedia {
    return {
      id: mediaId,
      thumbUrl: this.ctx.mediaStore.urlFor(mediaId, 'thumb'),
      fullUrl: this.ctx.mediaStore.urlFor(mediaId, 'original'),
    }
  }

  private project(task: GenTask): CardTaskSnapshot {
    const media = task.resources
      .filter(resource => resource.role === 'output')
      .toSorted((left, right) => left.ordinal - right.ordinal)
      .map(resource => this.projectMedia(resource.mediaId))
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
