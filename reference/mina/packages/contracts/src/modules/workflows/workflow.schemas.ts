import { z } from 'zod'

import {
  WorkflowCanvasEdgeSchema,
  WorkflowCanvasNodeSchema,
} from '../canvas/canvas.schemas'
import { ShotBindingsSchema } from '../canvas/shot-bindings'
import { NodeExecutionOutputSchema, NodeOutputResourceSchema, TaskSchema, TaskStatusSchema } from '../tasks/task.schemas'
import { CollaborationRoleSchema } from '../collaboration/collaboration.schemas'
import { LocalizedErrorDetailsSchema } from '../../schemas/api-error.schemas'

export const WorkflowRunModeSchema = z.enum(['isolated_node', 'flow_group'])
export const WorkflowRunStatusSchema = z.enum(['queued', 'running', 'succeeded', 'failed', 'cancelled'])
export const WorkflowNodeRunStatusSchema = z.enum(['pending', 'running', 'succeeded', 'failed', 'skipped'])

export const WorkflowPreviewImageSchema = z.object({
  kind: z.literal('image'),
  url: z.string().min(1),
  mediaObjectId: z.string().min(1).optional(),
})

export const WorkflowSchema = z.object({
  id: z.string().min(1),
  accountId: z.string().min(1),
  name: z.string().min(1),
  version: z.number().int().min(1),
  nodes: z.array(WorkflowCanvasNodeSchema),
  edges: z.array(WorkflowCanvasEdgeSchema),
  /** Storyboard shot → video node bindings of this canvas (see `shot-bindings.ts`). */
  shotBindings: ShotBindingsSchema.optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
})

export const WorkflowSummarySchema = WorkflowSchema.omit({
  nodes: true,
  edges: true,
  shotBindings: true,
}).extend({
  previewImage: WorkflowPreviewImageSchema.optional(),
  /** True when this canvas is shared with the requester rather than owned by them. */
  shared: z.boolean().optional(),
  /** True when the requester owns this canvas and has shared it with other collaborators. */
  sharedByMe: z.boolean().optional(),
})

export const WorkflowRunNodeStateSchema = z.object({
  status: WorkflowNodeRunStatusSchema,
  taskId: z.string().min(1).optional(),
  /** Digest of the node inputs as authored when the run was created (`storyboardNodeInputDigest`). */
  inputDigest: z.string().min(1).optional(),
  output: NodeExecutionOutputSchema.optional(),
  error: LocalizedErrorDetailsSchema.optional(),
  startedAt: z.string().datetime().optional(),
  completedAt: z.string().datetime().optional(),
})

export const WorkflowRunSchema = z.object({
  id: z.string().min(1),
  workflowId: z.string().min(1),
  accountId: z.string().min(1),
  workflowVersion: z.number().int().min(1),
  runMode: WorkflowRunModeSchema,
  selectedNodeId: z.string().min(1),
  scopeGroupNodeId: z.string().min(1).optional(),
  snapshotNodes: z.array(WorkflowCanvasNodeSchema),
  snapshotEdges: z.array(WorkflowCanvasEdgeSchema),
  nodeStates: z.record(z.string(), WorkflowRunNodeStateSchema),
  status: WorkflowRunStatusSchema,
  error: LocalizedErrorDetailsSchema.optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  startedAt: z.string().datetime().optional(),
  completedAt: z.string().datetime().optional(),
})

/** A run as lists and status polls carry it: no canvas snapshot. The full run (with its snapshot) stays available by id. */
export const WorkflowRunSummarySchema = WorkflowRunSchema.omit({ snapshotNodes: true, snapshotEdges: true })

export const summarizeWorkflowRun = (run: WorkflowRun): WorkflowRunSummary => {
  const { snapshotNodes: _nodes, snapshotEdges: _edges, ...rest } = run
  return rest
}

export const CreateWorkflowSchema = z.object({
  /** This workspace's own assistant model; absent follows the account/project default. */
  assistantModel: z.string().trim().min(1).max(300).optional(),
  name: z.string().trim().min(1).max(120),
  nodes: z.array(WorkflowCanvasNodeSchema).default([]),
  edges: z.array(WorkflowCanvasEdgeSchema).default([]),
})

export const UpdateWorkflowSchema = z.object({
  name: z.string().trim().min(1).max(120),
})

export const WorkflowParamsSchema = z.object({
  id: z.string().min(1),
})

export const WorkflowRunParamsSchema = z.object({
  runId: z.string().min(1),
})

export const WorkflowRunListQuerySchema = z.object({
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
})

export const WorkflowNodeTaskHistoryQuerySchema = z.object({
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
})

export const CreateWorkflowRunSchema = z.object({
  selectedNodeId: z.string().min(1),
  /** Optional request identity for safe retries after a caller loses the response. */
  idempotencyKey: z.string().min(1).max(500).optional(),
  /**
   * With a group selected: run only these of its nodes, in dependency order. A node they read
   * that is not listed is read as it is now, never run again.
   */
  targetNodeIds: z.array(z.string().min(1)).min(1).max(200).optional(),
})

export const WorkflowNodeTaskHistoryItemSchema = z.object({
  workflowRunId: z.string().min(1),
  nodeId: z.string().min(1),
  /** Digest of the node inputs this task ran with (`storyboardNodeInputDigest`); absent on older tasks. */
  inputDigest: z.string().min(1).optional(),
  task: TaskSchema,
})

export const WorkflowNodeTaskHistoryResponseSchema = z.object({
  items: z.array(WorkflowNodeTaskHistoryItemSchema),
  nextCursor: z.string().min(1).optional(),
})

const WorkflowMediaGalleryMediaSchema = NodeOutputResourceSchema.extend({
  kind: z.enum(['image', 'video']),
})

export const WorkflowMediaGalleryResourceSchema = z.object({
  taskId: z.string().min(1).optional(),
  createdAt: z.string().datetime().optional(),
  resource: WorkflowMediaGalleryMediaSchema,
  poster: WorkflowMediaGalleryMediaSchema.optional(),
  isCurrent: z.boolean(),
})

export const WorkflowMediaGalleryNodeSchema = z.object({
  nodeId: z.string().min(1),
  nodeType: z.enum(['image_generation', 'video_generation', 'local_upload']),
  title: z.string().min(1),
  historyCount: z.number().int().nonnegative(),
  current: z.array(WorkflowMediaGalleryResourceSchema),
})

export const WorkflowMediaGalleryManifestSchema = z.object({
  nodes: z.array(WorkflowMediaGalleryNodeSchema),
})

export const WorkflowMediaGalleryExportItemSchema = z.object({
  nodeId: z.string().min(1),
  taskId: z.string().min(1).optional(),
  resourceId: z.string().min(1).optional(),
  mediaObjectId: z.string().min(1).optional(),
}).refine((item) => item.mediaObjectId || (item.taskId && item.resourceId), {
  message: 'An export item must identify a media object or task resource.',
})

export const WorkflowMediaGalleryExportRequestSchema = z.discriminatedUnion('scope', [
  z.object({ scope: z.literal('all') }),
  z.object({
    scope: z.literal('selected'),
    items: z.array(WorkflowMediaGalleryExportItemSchema).max(500).default([]),
    nodeIds: z.array(z.string().min(1)).max(100).optional(),
    excludedItems: z.array(WorkflowMediaGalleryExportItemSchema).max(500).optional(),
  }).refine((request) => (request.items?.length ?? 0) > 0 || (request.nodeIds?.length ?? 0) > 0, {
    message: 'Select at least one media item or node.',
  }),
])

export const WorkflowListResponseSchema = z.object({
  items: z.array(WorkflowSummarySchema),
})

/**
 * Per-node runtime facts that are not part of the collaborative definition: which task
 * a node ran most recently and its live status. Clients seed their ephemeral facts layer
 * from this so a freshly loaded canvas can show the latest output before any live event
 * arrives. The collaborative pin (node.data.mediaView) stays separate and authoritative.
 */
export const WorkflowNodeRuntimeSchema = z.object({
  nodeId: z.string().min(1),
  latestTaskId: z.string().min(1).optional(),
  /** The latest task that succeeded, when the latest one did not: what an unpinned node's output reads as. */
  latestSucceededTaskId: z.string().min(1).optional(),
  latestTaskCreatedAt: z.string().datetime().optional(),
  status: TaskStatusSchema.optional(),
  statusUpdatedAt: z.string().datetime().optional(),
  /**
   * Input digests by task id, for the latest task and a pinned one. A node whose displayed task
   * ran with other inputs than it has now shows that its output is out of date.
   */
  inputDigests: z.record(z.string(), z.string()).optional(),
})

export const WorkflowResponseSchema = z.object({
  item: WorkflowSchema,
  nodeRuntime: z.array(WorkflowNodeRuntimeSchema).default([]),
  /** The requesting user's effective role on this canvas (owner/editor/viewer). */
  viewerRole: CollaborationRoleSchema.optional(),
})

export const WorkflowRunListResponseSchema = z.object({
  items: z.array(WorkflowRunSummarySchema),
  nextCursor: z.string().min(1).optional(),
})

export const WorkflowRunResponseSchema = z.object({
  item: WorkflowRunSchema,
})

export const DeleteWorkflowResponseSchema = z.object({
  success: z.literal(true),
})

export const CancelWorkflowRunResponseSchema = z.object({
  success: z.literal(true),
})

export type CancelWorkflowRunResponse = z.infer<typeof CancelWorkflowRunResponseSchema>
export type CreateWorkflowInput = z.infer<typeof CreateWorkflowSchema>
export type CreateWorkflowRunInput = z.infer<typeof CreateWorkflowRunSchema>
export type DeleteWorkflowResponse = z.infer<typeof DeleteWorkflowResponseSchema>
export type UpdateWorkflowInput = z.infer<typeof UpdateWorkflowSchema>
export type Workflow = z.infer<typeof WorkflowSchema>
export type WorkflowListResponse = z.infer<typeof WorkflowListResponseSchema>
export type WorkflowNodeTaskHistoryItem = z.infer<typeof WorkflowNodeTaskHistoryItemSchema>
export type WorkflowNodeTaskHistoryQuery = z.infer<typeof WorkflowNodeTaskHistoryQuerySchema>
export type WorkflowNodeTaskHistoryResponse = z.infer<typeof WorkflowNodeTaskHistoryResponseSchema>
export type WorkflowMediaGalleryExportItem = z.infer<typeof WorkflowMediaGalleryExportItemSchema>
export type WorkflowMediaGalleryExportRequest = z.infer<typeof WorkflowMediaGalleryExportRequestSchema>
export type WorkflowMediaGalleryManifest = z.infer<typeof WorkflowMediaGalleryManifestSchema>
export type WorkflowMediaGalleryNode = z.infer<typeof WorkflowMediaGalleryNodeSchema>
export type WorkflowMediaGalleryResource = z.infer<typeof WorkflowMediaGalleryResourceSchema>
export type WorkflowNodeRunStatus = z.infer<typeof WorkflowNodeRunStatusSchema>
export type WorkflowNodeRuntime = z.infer<typeof WorkflowNodeRuntimeSchema>
export type WorkflowParams = z.infer<typeof WorkflowParamsSchema>
export type WorkflowPreviewImage = z.infer<typeof WorkflowPreviewImageSchema>
export type WorkflowResponse = z.infer<typeof WorkflowResponseSchema>
export type WorkflowRun = z.infer<typeof WorkflowRunSchema>
export type WorkflowRunSummary = z.infer<typeof WorkflowRunSummarySchema>
export type WorkflowRunListQuery = z.infer<typeof WorkflowRunListQuerySchema>
export type WorkflowRunListResponse = z.infer<typeof WorkflowRunListResponseSchema>
export type WorkflowRunMode = z.infer<typeof WorkflowRunModeSchema>
export type WorkflowRunParams = z.infer<typeof WorkflowRunParamsSchema>
export type WorkflowRunResponse = z.infer<typeof WorkflowRunResponseSchema>
export type WorkflowRunStatus = z.infer<typeof WorkflowRunStatusSchema>
export type WorkflowRunNodeState = z.infer<typeof WorkflowRunNodeStateSchema>
export type WorkflowSummary = z.infer<typeof WorkflowSummarySchema>
