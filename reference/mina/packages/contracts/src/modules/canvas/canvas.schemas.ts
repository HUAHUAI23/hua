import { ShotCompileInputsSchema } from '../series/shot-compile-inputs'
import { z } from 'zod'

import {
  MediaSlotNameSchema,
  NodeMediaSlotsSchema,
  WorkflowMediaLinkConnectionSchema,
  VideoInputSchema,
} from '../media/media.schemas'
import { StoryAssetBindingSchema } from '../story-assets/story-asset.schemas'
import { ShotRefSchema } from '../series/episode.schemas'
import { StoryDocumentTypeSchema } from '../series/story-document.schemas'
import { TaskDraftConfigSchema } from '../tasks/task.schemas'

export const WorkflowNodeTypeSchema = z.enum([
  'image_generation',
  'video_generation',
  'local_upload',
  'flow_group',
  'node_group',
  'text',
  'document_ref',
])

export const CanvasSectionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('episode_assets'), episodeId: z.string().min(1) }),
  z.object({ kind: z.literal('episode_shots'), episodeId: z.string().min(1) }),
])

export const NodeMediaViewStateSchema = z.object({
  taskId: z.string().min(1).optional(),
  outputResourceId: z.string().min(1).optional(),
  outputIndex: z.number().int().min(0).optional(),
})

export const PlanItemRefSchema = z.object({
  /** Provenance of the plan that created this node. */
  storyAssetId: z.string().min(1).optional(),
  documentVersion: z.number().int().positive().optional(),
  identityKey: z.string().min(1),
  planId: z.string().min(1),
  /** What a compiled shot was compiled from (see shot-compile-inputs). */
  compileInputs: ShotCompileInputsSchema.optional(),
  /**
   * Where the last frame of the shot it continues goes among the node's images, while that shot has no
   * video node to read it from. Written once that shot has one, then removed (docs/design/agent-plaza/39).
   */
  pendingContinuation: z.object({ shotId: z.string().min(1), slot: MediaSlotNameSchema, order: z.number().int().nonnegative(), required: z.boolean() }).optional(),
})

export const ImageGenerationNodeConfigSchema = z.object({
  task: TaskDraftConfigSchema.optional(),
  /** Persistent output destination, retained across every execution. */
  assetBinding: StoryAssetBindingSchema.optional(),
  /** Present while the node is still managed by an agent plan. */
  planItemRef: PlanItemRefSchema.optional(),
})

/**
 * Provenance: the storyboard shot a node or group was created for. Written
 * once at creation and never edited. Many nodes may share one origin (a
 * concurrent creation leaves a candidate behind); which node *is* the shot's
 * video lives only in the canvas shot bindings (`shot-bindings.ts`).
 */
export const ShotOriginSchema = ShotRefSchema.extend({ kind: z.literal('shot') })

export const VideoGenerationNodeConfigSchema = z.object({
  task: TaskDraftConfigSchema.optional(),
  videoInput: VideoInputSchema.optional(),
  origin: ShotOriginSchema.optional(),
  /** Present while the node is still managed by an agent plan. */
  planItemRef: PlanItemRefSchema.optional(),
})

export const FlowGroupNodeConfigSchema = z.object({
  note: z.string().optional(),
  /** Asset execution scope, shared across states, views and plan items. */
  assetIds: z.array(z.string().min(1)).min(1).optional(),
  /** Set on per-shot groups; see `ShotOriginSchema`. */
  origin: ShotOriginSchema.optional(),
})

export const NodeGroupNodeConfigSchema = z.object({
  note: z.string().optional(),
  section: CanvasSectionSchema.optional(),
})

export const DocumentRefNodeConfigSchema = z.object({
  documentId: z.string().min(1),
  docType: StoryDocumentTypeSchema,
  version: z.number().int().positive(),
})

export const TextNodeConfigSchema = z.object({
  text: z.string().default(''),
})

export const LocalUploadNodeConfigSchema = z.object({
  mediaObjectId: z.string().min(1).optional(),
  kind: z.enum(['image', 'video']).optional(),
  mimeType: z.string().min(1).optional(),
  name: z.string().trim().min(1).max(500).optional(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  durationSeconds: z.number().nonnegative().optional(),
}).superRefine((config, ctx) => {
  if (Boolean(config.mediaObjectId) !== Boolean(config.kind)) {
    ctx.addIssue({
      code: 'custom',
      message: 'Local upload mediaObjectId and kind must be provided together.',
      path: config.mediaObjectId ? ['kind'] : ['mediaObjectId'],
    })
  }
})

export const WorkflowNodeDataSchema = z.discriminatedUnion('nodeType', [
  z.object({
    nodeType: z.literal('image_generation'),
    title: z.string().min(1),
    config: ImageGenerationNodeConfigSchema,
    mediaView: NodeMediaViewStateSchema.optional(),
    mediaSlots: NodeMediaSlotsSchema.optional(),
  }),
  z.object({
    nodeType: z.literal('video_generation'),
    title: z.string().min(1),
    config: VideoGenerationNodeConfigSchema,
    mediaView: NodeMediaViewStateSchema.optional(),
    mediaSlots: NodeMediaSlotsSchema.optional(),
  }),
  z.object({
    nodeType: z.literal('local_upload'),
    title: z.string().min(1),
    config: LocalUploadNodeConfigSchema,
  }),
  z.object({
    nodeType: z.literal('flow_group'),
    title: z.string().min(1),
    config: FlowGroupNodeConfigSchema,
  }),
  z.object({
    nodeType: z.literal('node_group'),
    title: z.string().min(1),
    config: NodeGroupNodeConfigSchema,
  }),
  z.object({
    nodeType: z.literal('text'),
    title: z.string().min(1),
    config: TextNodeConfigSchema,
  }),
  z.object({
    nodeType: z.literal('document_ref'),
    title: z.string().min(1),
    config: DocumentRefNodeConfigSchema,
  }),
])

export const WorkflowCanvasNodeSchema = z.object({
  id: z.string().min(1),
  type: WorkflowNodeTypeSchema,
  position: z.object({
    x: z.number(),
    y: z.number(),
  }),
  parentId: z.string().min(1).optional(),
  extent: z.literal('parent').optional(),
  width: z.number().positive().optional(),
  height: z.number().positive().optional(),
  data: WorkflowNodeDataSchema,
}).superRefine((node, ctx) => {
  if (node.parentId && node.extent !== 'parent') {
    ctx.addIssue({
      code: 'custom',
      message: 'Canvas nodes with parentId must use parent extent.',
      path: ['extent'],
    })
  }
  if (!node.parentId && node.extent !== undefined) {
    ctx.addIssue({
      code: 'custom',
      message: 'Top-level canvas nodes must not use parent extent.',
      path: ['extent'],
    })
  }
})

export const WorkflowEdgeDataSchema = z.object({
  connection: WorkflowMediaLinkConnectionSchema.optional(),
})

export const WorkflowCanvasEdgeSchema = z.object({
  id: z.string().min(1),
  type: z.literal('media').default('media'),
  source: z.string().min(1),
  target: z.string().min(1),
  sourceHandle: z.string().min(1).optional(),
  targetHandle: z.string().min(1).optional(),
  data: WorkflowEdgeDataSchema,
})

export type FlowGroupNodeConfig = z.infer<typeof FlowGroupNodeConfigSchema>
export type CanvasSection = z.infer<typeof CanvasSectionSchema>
export type DocumentRefNodeConfig = z.infer<typeof DocumentRefNodeConfigSchema>
export type ImageGenerationNodeConfig = z.infer<typeof ImageGenerationNodeConfigSchema>
export type LocalUploadNodeConfig = z.infer<typeof LocalUploadNodeConfigSchema>
export type NodeGroupNodeConfig = z.infer<typeof NodeGroupNodeConfigSchema>
export type NodeMediaViewState = z.infer<typeof NodeMediaViewStateSchema>
export type PlanItemRef = z.infer<typeof PlanItemRefSchema>
export type ShotOrigin = z.infer<typeof ShotOriginSchema>
export type TextNodeConfig = z.infer<typeof TextNodeConfigSchema>
export type VideoGenerationNodeConfig = z.infer<typeof VideoGenerationNodeConfigSchema>
export type WorkflowCanvasEdge = z.infer<typeof WorkflowCanvasEdgeSchema>
export type WorkflowCanvasNode = z.infer<typeof WorkflowCanvasNodeSchema>
export type WorkflowEdgeData = z.infer<typeof WorkflowEdgeDataSchema>
export type WorkflowNodeData = z.infer<typeof WorkflowNodeDataSchema>
export type WorkflowNodeType = z.infer<typeof WorkflowNodeTypeSchema>
