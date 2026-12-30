import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import type { TaskDraftConfig } from '@mina/contracts/modules/tasks'
import { digest } from '../../lib/content-digest'
import { generationAuthorization } from '../../lib/generation-authorization'
import { HttpError } from '../../lib/http/http-error'
import type { TasksService } from '../tasks/tasks.service'
import { isContinuationItem } from './media/continuation-sources'
import { activeMediaSlotItemsForNode } from './media/node-media-slots'
import type { CreateRunWithSnapshotInput } from './repositories/workflow-run.repository'
import type { WorkflowExecutionConstraints } from './repositories/workflow-types'

const slotCounts = (node: WorkflowCanvasNode) => {
  const counts = { inputImages: 0, firstFrame: 0, lastFrame: 0, referenceAudios: 0, referenceImages: 0, referenceVideos: 0 }
  for (const { slot } of activeMediaSlotItemsForNode(node)) counts[slot] += 1
  return counts
}

/** Include execution semantics, excluding coordinates, titles, generated run ids and unrelated nodes. */
export const executionIdentity = (prepared: CreateRunWithSnapshotInput, realPersonMode: boolean,
  deferredSources: readonly string[] = []) => {
  const nodes = new Map(prepared.snapshotNodes.map(node => [node.id, node]))
  const terms = [...prepared.executableNodeIds].sort().map(id => {
    const node = nodes.get(id)!
    const inputs = activeMediaSlotItemsForNode(node).map(item => {
      const source = item.source.type === 'node_output' && item.source.resolve === 'current_media'
        ? nodes.get(item.source.nodeId) : undefined
      return { slot: item.slot, order: item.order, required: item.required, source: item.source,
        ...(source && isContinuationItem(item) && deferredSources.includes(source.id)
          ? { policy: 'latest_success_after_predecessor' }
          : source && 'mediaView' in source.data ? { view: source.data.mediaView } : {}),
        ...(source?.data.nodeType === 'local_upload' ? { upload: source.data.config } : {}) }
    })
    return { id, parent: node.parentId, kind: node.data.nodeType, config: node.data.config, inputs }
  })
  const edges = prepared.dependencies.map(dep => [dep.nodeId, dep.dependsOnNodeId]).sort()
  const { workflowId, selectedNodeId, scopeGroupNodeId, runMode } = prepared.run
  return digest({ version: 1, workflowId, selectedNodeId, scopeGroupNodeId, runMode, realPersonMode, terms, edges })
}

/** The executor uses these same prepared nodes. No group member can disappear from the quote. */
export const quotePreparedRun = async (prepared: CreateRunWithSnapshotInput, tasks: Pick<TasksService, 'estimateTaskCost'>,
  realPersonMode: boolean, deferredSources: string[] = []): Promise<WorkflowExecutionConstraints> => {
  const prices: WorkflowExecutionConstraints['nodes'] = {}
  for (const id of prepared.executableNodeIds) {
    const node = prepared.snapshotNodes.find(item => item.id === id)
    if (!node || (node.data.nodeType !== 'image_generation' && node.data.nodeType !== 'video_generation') || !node.data.config.task) {
      throw new HttpError(422, 'GENERATION_PRICE_UNAVAILABLE', 'No task price is available for a required workflow node.')
    }
    const estimate = await tasks.estimateTaskCost({
      draft: node.data.config.task as TaskDraftConfig, mediaCounts: slotCounts(node),
    }, prepared.run.accountId)
    prices[id] = generationAuthorization(estimate, realPersonMode)
  }
  if (!Object.keys(prices).length) throw new HttpError(422, 'GENERATION_PRICE_UNAVAILABLE', 'No executable nodes were found.')
  return { version: 1, semanticHash: executionIdentity(prepared, realPersonMode, deferredSources), nodes: prices, deferredSources }
}
