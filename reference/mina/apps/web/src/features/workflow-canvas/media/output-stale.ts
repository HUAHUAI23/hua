import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import { effectiveNodeMediaSlots } from '@mina/contracts/modules/media/video-input'
import { storyboardNodeInputDigest } from '@mina/contracts/modules/series/storyboard-video-sync'

import type { NodeRuntimeFacts } from '../store/node-runtime-store'

const digestByData = new WeakMap<WorkflowCanvasNode['data'], string>()

/** The canvas store keeps an unchanged node's data object, so each digest is computed once per edit. */
export const nodeInputDigest = (node: WorkflowCanvasNode): string => {
  const cached = digestByData.get(node.data)
  if (cached) return cached
  const digest = storyboardNodeInputDigest(node)
  digestByData.set(node.data, digest)
  return digest
}

/**
 * Whether a media node's displayed output came from other inputs than the node has now: its own
 * prompt, settings or media changed since that run, or a node it takes output from is out of date
 * itself. A task from before runs recorded their inputs is never reported as stale.
 */
export const isOutputStale = (
  node: WorkflowCanvasNode,
  nodeById: (nodeId: string) => WorkflowCanvasNode | undefined,
  runtimeByNodeId: Readonly<Record<string, Pick<NodeRuntimeFacts, 'inputDigests' | 'latestTaskId'> | undefined>>,
  visited: Set<string> = new Set(),
): boolean => {
  if ((node.data.nodeType !== 'image_generation' && node.data.nodeType !== 'video_generation') || visited.has(node.id)) return false
  visited.add(node.id)
  const runtime = runtimeByNodeId[node.id]
  // The displayed task, by the same rule as resolveNodeTaskView: the pin, else the latest.
  const taskId = node.data.mediaView?.taskId ?? runtime?.latestTaskId
  if (!taskId) return false
  const ranWith = runtime?.inputDigests?.[taskId]
  if (ranWith && ranWith !== nodeInputDigest(node)) return true
  return Object.values(effectiveNodeMediaSlots(node.data)).flat().some((item) => {
    if (item.source.type !== 'node_output') return false
    const upstream = nodeById(item.source.nodeId)
    return upstream ? isOutputStale(upstream, nodeById, runtimeByNodeId, visited) : false
  })
}
