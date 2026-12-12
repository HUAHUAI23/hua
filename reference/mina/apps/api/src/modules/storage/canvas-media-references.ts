import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'

export interface CanvasMediaReference {
  mediaObjectId: string
  nodeId: string
}

/**
 * Every stored file a canvas points at: the upload a `local_upload` node holds,
 * and the media pinned into a generation node's reference slots. Outputs are
 * not included — those are reached through the task that produced them, and the
 * task already carries the lineage.
 */
export const canvasMediaReferencesFrom = (
  nodes: readonly WorkflowCanvasNode[],
): CanvasMediaReference[] => {
  const references = new Map<string, CanvasMediaReference>()

  const add = (nodeId: string, mediaObjectId: string | undefined): void => {
    if (!mediaObjectId) return
    references.set(`${nodeId}:${mediaObjectId}`, { mediaObjectId, nodeId })
  }

  for (const node of nodes) {
    if (node.data.nodeType === 'local_upload') {
      add(node.id, node.data.config.mediaObjectId)
      continue
    }
    if (node.data.nodeType !== 'image_generation' && node.data.nodeType !== 'video_generation') {
      continue
    }
    for (const item of Object.values(node.data.mediaSlots ?? {}).flat()) {
      if (item.source.type === 'media_object') {
        add(node.id, item.source.mediaObjectId)
      }
    }
  }

  return [...references.values()]
}

/**
 * Written by the collaboration room after a snapshot commits, so the projection
 * is refreshed exactly when the document it describes becomes durable.
 */
export interface CanvasMediaReferenceProjector {
  project(input: { references: CanvasMediaReference[]; workflowId: string }): Promise<void>
}
