import {
  CanvasIdSchema, GenTaskIdSchema, GenTaskStatusSchema, MediaObjectIdSchema, NodeIdSchema,
  type GenTaskStatus,
} from '@hua/contracts'
import type { CanvasId, GenTaskId, MediaObjectId, NodeId } from '@hua/ids'
import {
  readCanvasNodesAddedPresentation, readCanvasReadPresentation, readCanvasUpdateNodePresentation,
} from '@hua/tool-canvas/types'
import type { CardTaskSource } from '../types.ts'

/** Approved cost estimate recorded in a generate_image presentation payload. */
export interface GenerateImageEstimate {
  readonly amount: number
  readonly currency: string
}

/** Versioned display projection for a generate_image tool result. */
export interface GenerateImagePresentation {
  readonly schema: 'hua.generate-image.v1'
  readonly version: 1
  readonly taskId: GenTaskId
  readonly jobId: string
  readonly canvasId: CanvasId
  readonly nodeId: NodeId
  readonly status: GenTaskStatus
  readonly modelName: string
  readonly estimate: GenerateImageEstimate
  readonly mediaIds: readonly MediaObjectId[]
  readonly statusVersion?: number
  readonly source?: CardTaskSource
  readonly errorCode?: string
}

/**
 * Read a versioned generate_image result from direct metadata or a tool event envelope.
 * @param value - raw tool result metadata recorded in the Session.
 * @returns Parsed v1 presentation payload, or null when missing or invalid.
 */
export function readGenerateImagePresentation(value: unknown): GenerateImagePresentation | null {
  if (!isRecord(value)) return null
  const raw = 'presentationMeta' in value ? value.presentationMeta : value
  if (!isRecord(raw) || raw.schema !== 'hua.generate-image.v1' || raw.version !== 1) return null
  const taskId = GenTaskIdSchema.safeParse(raw.taskId)
  const canvasId = CanvasIdSchema.safeParse(raw.canvasId)
  const nodeId = NodeIdSchema.safeParse(raw.nodeId)
  const status = GenTaskStatusSchema.safeParse(raw.status)
  if (!taskId.success || !canvasId.success || !nodeId.success || !status.success) return null
  if (typeof raw.jobId !== 'string' || raw.jobId.trim().length === 0) return null
  if (typeof raw.modelName !== 'string' || raw.modelName.trim().length === 0) return null
  if (!isRecord(raw.estimate)
    || typeof raw.estimate.amount !== 'number'
    || !Number.isFinite(raw.estimate.amount)
    || raw.estimate.amount < 0
    || typeof raw.estimate.currency !== 'string'
    || raw.estimate.currency.trim().length === 0) {
    return null
  }
  if (!Array.isArray(raw.mediaIds)) return null
  const mediaIds: MediaObjectId[] = []
  for (const entry of raw.mediaIds) {
    const parsed = MediaObjectIdSchema.safeParse(entry)
    if (!parsed.success) return null
    mediaIds.push(parsed.data)
  }
  if (raw.statusVersion !== undefined && !isNonnegativeInteger(raw.statusVersion)) return null
  if (raw.source !== undefined && raw.source !== 'byok' && raw.source !== 'cloud') return null
  if (raw.errorCode !== undefined && (typeof raw.errorCode !== 'string' || raw.errorCode.trim().length === 0)) {
    return null
  }
  return {
    schema: 'hua.generate-image.v1',
    version: 1,
    taskId: taskId.data,
    jobId: raw.jobId,
    canvasId: canvasId.data,
    nodeId: nodeId.data,
    status: status.data,
    modelName: raw.modelName,
    estimate: { amount: raw.estimate.amount, currency: raw.estimate.currency },
    mediaIds,
    ...(raw.statusVersion === undefined ? {} : { statusVersion: raw.statusVersion }),
    ...(raw.source === undefined ? {} : { source: raw.source }),
    ...(raw.errorCode === undefined ? {} : { errorCode: raw.errorCode }),
  }
}

/**
 * Only the producing tool may claim a versioned result. Invalid JSON values fall through.
 * @param tool - recorded tool name.
 * @param value - raw tool result metadata or envelope.
 * @returns Parsed card metadata or null when unsupported/invalid.
 */
export function routeCanvasCard(tool: string, value: unknown) {
  switch (tool) {
    case 'canvas_add_nodes': return readCanvasNodesAddedPresentation(value)
    case 'canvas_update_node': return readCanvasUpdateNodePresentation(value)
    case 'canvas_read': return readCanvasReadPresentation(value)
    case 'generate_image': return readGenerateImagePresentation(value)
    default: return null
  }
}

export type CanvasCardMeta = NonNullable<ReturnType<typeof routeCanvasCard>>

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonnegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}
