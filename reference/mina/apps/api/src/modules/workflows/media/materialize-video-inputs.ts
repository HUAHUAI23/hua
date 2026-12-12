import type { WorkflowCanvasEdge, WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import type { TaskDraftConfig } from '@mina/contracts/modules/tasks'
import type { MediaSlotName } from '@mina/contracts/modules/media'
import { effectiveNodeMediaSlots, type VideoMediaCapabilities } from '@mina/contracts/modules/media/video-input'

/** Freeze only the active inputs and edges into the run; the collaborative document stays intact. */
export const materializeVideoInputs = (
  nodes: WorkflowCanvasNode[],
  edges: WorkflowCanvasEdge[],
  capabilitiesForTask: (task: TaskDraftConfig) => VideoMediaCapabilities | undefined,
): { nodes: WorkflowCanvasNode[]; edges: WorkflowCanvasEdge[] } => {
  const activeSlots = new Map<string, Map<string, MediaSlotName>>()
  const projected = nodes.map(node => {
    if (node.data.nodeType !== 'video_generation' || !node.data.config.videoInput) return node
    const mediaSlots = effectiveNodeMediaSlots(node.data, node.data.config.task ? capabilitiesForTask(node.data.config.task) : undefined)
    activeSlots.set(node.id, new Map(Object.values(mediaSlots).flat().map(item => [item.id, item.slot])))
    return { ...node, data: { ...node.data, mediaSlots } }
  })
  return { nodes: projected, edges: edges.flatMap(edge => {
    const slots = activeSlots.get(edge.target)
    if (!slots || !edge.data.connection) return [edge]
    const slot = slots.get(edge.data.connection.targetSlotItemId)
    if (!slot) return []
    return [{ ...edge, data: { ...edge.data, connection: { ...edge.data.connection, targetSlot: slot } } }]
  }) }
}
