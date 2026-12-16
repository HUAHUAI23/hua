import type { GenTaskStatus, ModelKey } from '@hua/contracts'
import type { CanvasId, GenTaskId, MediaObjectId, NodeId } from '@hua/ids'

/** Text-to-image options exposed by the M1 inspector. */
export interface ImageField {
  key: 'size' | 'quality'
  options: string[]
  initial: string
}

export interface ImageModel {
  key: ModelKey
  displayName: string
  fields: ImageField[]
}

export interface RunImage {
  canvasId: CanvasId
  nodeId: NodeId
  key: string
  model: ModelKey
  prompt: string
  size?: string
  quality?: string
}

/** Only task outputs belonging to this person's node may reach the renderer. */
export interface ImageTask {
  id: GenTaskId
  status: GenTaskStatus
  mediaIds: MediaObjectId[]
}

export interface ImageTarget {
  canvasId: CanvasId
  nodeId: NodeId
  taskId: GenTaskId
}
