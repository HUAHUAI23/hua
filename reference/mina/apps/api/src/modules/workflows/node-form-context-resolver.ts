/** 从实时工作流和任务结果中解析节点表单助手所需的可信媒体上下文。 */
import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import type {
  NodeFormMediaItem,
  NodeFormOutputContext,
  NodeFormSnapshot,
} from '@mina/contracts/modules/canvas/node-form-revise'
import type { NodeOutputResource, Task } from '@mina/contracts/modules/tasks'

import type { NodeFormContextResolver } from '../chat/node-form-context'
import type { MediaObjectService } from '../media/media-object.service'
import type { TasksService } from '../tasks/tasks.service'
import { isMediaWorkflowNode } from './graph'
import {
  findCurrentOutput,
  findOutputByMediaView,
  findOutputBySelector,
} from './media/media-input-builder'
import type { WorkflowNodeTaskRepository } from './repositories/workflow-node-task.repository'

interface WorkflowSnapshotReader {
  snapshotNodes(accountId: string, workflowId: string): Promise<WorkflowCanvasNode[]>
}

/** Where a last frame was taken, when not the literal last one (docs/design/agent-plaza/37 §2). */
const tailOf = (metadata: Record<string, unknown> | undefined): { offsetSeconds: number; skipped?: string[]; endsFlat?: string } | undefined => {
  const offset = typeof metadata?.tailOffsetSeconds === 'number' ? metadata.tailOffsetSeconds : undefined
  const endsFlat = typeof metadata?.tailEndsFlat === 'string' ? metadata.tailEndsFlat : undefined
  if (!offset && !endsFlat) return undefined
  const skipped = Array.isArray(metadata?.tailSkipped) ? metadata.tailSkipped.filter((reason): reason is string => typeof reason === 'string') : []
  return { offsetSeconds: offset ?? 0, ...(skipped.length ? { skipped } : {}), ...(endsFlat ? { endsFlat } : {}) }
}

const generatedResource = (task: Task): NodeOutputResource | undefined =>
  task.output?.resources.find((resource) =>
    resource.role === (task.kind === 'video_generation' ? 'generated_video' : 'generated_image'))

const frameMatchesVideo = (
  frame: NodeOutputResource,
  video: NodeOutputResource,
  videoCount: number,
): boolean => {
  const metadata = frame.metadata ?? {}
  if (frame.role === 'first_frame') {
    return metadata.sourceFirstFrameVideoResourceId === video.id ||
      (videoCount === 1 && metadata.sourceFirstFrameVideoResourceId === undefined)
  }
  if (frame.role === 'last_frame') {
    return metadata.sourceLastFrameVideoResourceId === video.id ||
      (videoCount === 1 && metadata.sourceLastFrameVideoResourceId === undefined)
  }
  if (frame.role === 'video_cover') {
    return metadata.sourceVideoResourceId === video.id ||
      (videoCount === 1 && metadata.sourceVideoResourceId === undefined)
  }
  return false
}

const visualResourcesFor = (task: Task, selected: NodeOutputResource | undefined): NodeOutputResource[] => {
  if (!selected) return []
  if (selected.kind === 'image') return selected.mediaObjectId ? [selected] : []
  if (selected.kind !== 'video' || !task.output) return []
  const videoCount = task.output.resources.filter((resource) => resource.kind === 'video').length
  return task.output.resources
    .filter((resource) => resource.kind === 'image' && resource.mediaObjectId &&
      frameMatchesVideo(resource, selected, videoCount))
    .sort((left, right) => {
      const order = { first_frame: 0, video_cover: 1, last_frame: 2 } as const
      return (order[left.role as keyof typeof order] ?? 3) - (order[right.role as keyof typeof order] ?? 3)
    })
    .slice(0, 3)
}

const visualLabel = (resource: NodeOutputResource): string => {
  if (resource.role === 'first_frame') return 'first frame'
  if (resource.role === 'last_frame') return 'last frame'
  if (resource.role === 'video_cover') return 'video cover'
  return resource.role
}

export class WorkflowNodeFormContextResolver implements NodeFormContextResolver {
  constructor(
    private readonly snapshots: WorkflowSnapshotReader,
    private readonly nodeTasks: Pick<WorkflowNodeTaskRepository, 'findTaskRuntimeLink' | 'listNodeTaskLinks'>,
    private readonly tasksService: Pick<TasksService, 'getTaskForAccount'>,
    private readonly mediaObjects: Pick<MediaObjectService, 'getReadyMediaObject'>,
  ) {}

  async resolve(accountId: string, snapshot: NodeFormSnapshot): Promise<{
    mediaSlots: NodeFormSnapshot['mediaSlots']
    outputContext?: NodeFormOutputContext
  }> {
    const nodes = await this.snapshots.snapshotNodes(accountId, snapshot.workflowId)
    const nodeById = new Map(nodes.map((node) => [node.id, node]))
    const taskCache = new Map<string, Promise<Task | undefined>>()
    const taskForNode = (nodeId: string, preferPinned: boolean): Promise<Task | undefined> => {
      const cacheKey = `${nodeId}:${preferPinned ? 'current' : 'run'}`
      const existing = taskCache.get(cacheKey)
      if (existing) return existing
      const pending = this.taskForNode(accountId, snapshot.workflowId, nodeById.get(nodeId), preferPinned)
      taskCache.set(cacheKey, pending)
      return pending
    }

    const mediaSlots = await Promise.all(snapshot.mediaSlots.map(async (item) => {
      if (item.source.type !== 'node_output') return item
      const sourceNode = nodeById.get(item.source.nodeId)
      const task = await taskForNode(item.source.nodeId, item.source.resolve === 'current_media')
      if (!sourceNode || !task?.output) return item
      const resource = item.source.resolve === 'current_media'
        ? findCurrentOutput(
            task.output,
            {
              outputResourceId: isMediaWorkflowNode(sourceNode) ? sourceNode.data.mediaView?.outputResourceId : undefined,
              outputIndex: isMediaWorkflowNode(sourceNode) ? sourceNode.data.mediaView?.outputIndex : undefined,
            },
            item.source.selector,
          )
        : findOutputBySelector(
            task.output,
            item.source.selector.resourceKind,
            item.source.selector.role,
            item.source.selector.index,
          )
      return resource ? this.withResolvedResource(accountId, item, task, resource) : item
    }))

    const currentNode = snapshot.nodeId ? nodeById.get(snapshot.nodeId) : undefined
    const currentTask = snapshot.nodeId ? await taskForNode(snapshot.nodeId, true) : undefined
    const outputContext = currentTask?.output && currentNode
      ? await this.outputContext(accountId, currentNode, currentTask)
      : undefined
    return {
      mediaSlots,
      ...(outputContext ? { outputContext } : {}),
    }
  }

  private async taskForNode(
    accountId: string,
    workflowId: string,
    node: WorkflowCanvasNode | undefined,
    preferPinned: boolean,
  ): Promise<Task | undefined> {
    if (!node || !isMediaWorkflowNode(node)) return undefined
    const pinnedTaskId = node.data.mediaView?.taskId
    if (preferPinned && pinnedTaskId) {
      const link = await this.nodeTasks.findTaskRuntimeLink(pinnedTaskId)
      if (link?.accountId === accountId && link.workflowId === workflowId && link.nodeId === node.id) {
        const pinned = await this.tasksService.getTaskForAccount(accountId, pinnedTaskId).catch(() => undefined)
        if (pinned?.status === 'succeeded' && pinned.output) return pinned
      }
    }
    const history = await this.nodeTasks.listNodeTaskLinks({
      limit: 25,
      nodeId: node.id,
      workflowId,
    })
    return history.items.map((entry) => entry.task).find((task) => task.status === 'succeeded' && task.output)
  }

  private async withResolvedResource(
    accountId: string,
    item: NodeFormMediaItem,
    task: Task,
    resource: NodeOutputResource,
  ): Promise<NodeFormMediaItem> {
    const visualContext = await this.visualContext(accountId, task, resource)
    return {
      ...item,
      ...(resource.mediaObjectId ? { resolvedMediaObjectId: resource.mediaObjectId } : {}),
      ...(visualContext.length > 0 ? { visualContext } : {}),
    }
  }

  private async visualContext(accountId: string, task: Task, resource: NodeOutputResource) {
    return Promise.all(visualResourcesFor(task, resource).map(async (visual) => {
      const media = await this.mediaObjects.getReadyMediaObject(accountId, visual.mediaObjectId as string)
      return {
        byteSize: media.byteSize,
        label: visualLabel(visual),
        mediaObjectId: media.id,
        ...(media.mimeType ? { mimeType: media.mimeType } : {}),
        role: visual.role,
        ...(tailOf(visual.metadata) ? { tail: tailOf(visual.metadata)! } : {}),
      }
    }))
  }

  private async outputContext(
    accountId: string,
    node: WorkflowCanvasNode,
    task: Task,
  ): Promise<NodeFormOutputContext | undefined> {
    if (!task.output || !isMediaWorkflowNode(node)) return undefined
    const mediaView = node.data.mediaView
    const hasExplicitSelection = mediaView?.outputResourceId !== undefined || mediaView?.outputIndex !== undefined
    const selected = hasExplicitSelection
      ? findOutputByMediaView(task.output, mediaView?.outputResourceId, mediaView?.outputIndex)
      : generatedResource(task)
    return {
      ...(task.completedAt ? { completedAt: task.completedAt } : {}),
      config: {
        kind: task.kind,
        model: task.model,
        params: task.config.params,
        prompt: task.config.prompt,
        provider: task.provider,
      },
      createdAt: task.createdAt,
      resources: task.output.resources.slice(0, 32).map((resource) => ({
        index: resource.index,
        kind: resource.kind,
        ...(resource.mediaObjectId ? { mediaObjectId: resource.mediaObjectId } : {}),
        role: resource.role,
      })),
      ...(selected
        ? {
            selectedResource: {
              index: selected.index,
              kind: selected.kind,
              ...(selected.mediaObjectId ? { mediaObjectId: selected.mediaObjectId } : {}),
              role: selected.role,
            },
          }
        : {}),
      status: task.status,
      taskId: task.id,
      visualContext: selected ? await this.visualContext(accountId, task, selected) : [],
    }
  }
}
