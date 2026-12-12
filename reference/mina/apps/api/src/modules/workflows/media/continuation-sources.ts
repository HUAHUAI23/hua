import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import type { NodeMediaSlotItem } from '@mina/contracts/modules/media'

import { HttpError } from '../../../lib/http/http-error'
import { activeMediaSlotItemsForNode } from './node-media-slots'

type ContinuationItem = NodeMediaSlotItem & { source: Extract<NodeMediaSlotItem['source'], { type: 'node_output' }> }

/** A slot that opens a continuation on the last frame of another node's current video (docs/design/agent-plaza/36, 38). */
export const isContinuationItem = (item: NodeMediaSlotItem): item is ContinuationItem =>
  item.source.type === 'node_output' && item.source.resolve === 'current_media' && item.source.selector?.role === 'last_frame'

export const continuationItemsOf = (node: WorkflowCanvasNode): ContinuationItem[] =>
  activeMediaSlotItemsForNode(node).filter(isContinuationItem)

/**
 * Nodes some continuation reads from. A run leaves them unpinned in its snapshot unless the person pinned
 * a version: the continuation then reads the version that is latest when it starts, after any render of
 * that node still under way (docs/design/agent-plaza/38).
 */
export const continuationSourceIds = (nodes: readonly WorkflowCanvasNode[]): Set<string> =>
  new Set(nodes.flatMap(node => continuationItemsOf(node).map(item => item.source.nodeId)))

/** A continuation names the shot it waits for, so the person can run that one first or both together. */
export const continuationSourceMissingError = (source: WorkflowCanvasNode): HttpError =>
  new HttpError(422, 'WORKFLOW_UPSTREAM_OUTPUT_MISSING', {
    fallbackMessage: `This shot continues from "${source.data.title}", which has no video yet. Generate it first, or run both together.`,
    messageKey: 'api_error_workflow_continuation_source_missing',
    params: { node: source.data.title, nodeId: source.id },
  })
