import { z } from 'zod'

import { CollaborationRoleSchema } from '../collaboration/collaboration.schemas'
import { AssetScopeSchema } from '../story-assets/story-asset.schemas'
import { TaskStatusSchema } from '../tasks/task.schemas'
import { WorkflowRunStatusSchema } from './workflow.schemas'

const WorkflowEventBaseSchema = z.object({
  id: z.string().min(1),
  workflowId: z.string().min(1),
  accountId: z.string().min(1),
  version: z.number().int().min(1).optional(),
  sourceClientId: z.string().min(1).optional(),
  createdAt: z.string().datetime(),
})

export const WorkflowRunUpdatedEventSchema = WorkflowEventBaseSchema.extend({
  type: z.literal('workflow.run.updated'),
  payload: z.object({
    runId: z.string().min(1),
    status: WorkflowRunStatusSchema,
  }),
})

export const WorkflowNodeTaskUpdatedEventSchema = WorkflowEventBaseSchema.extend({
  type: z.literal('workflow.node.task.updated'),
  payload: z.object({
    nodeId: z.string().min(1),
    taskId: z.string().min(1),
    status: TaskStatusSchema,
    taskCreatedAt: z.string().datetime().optional(),
    taskUpdatedAt: z.string().datetime().optional(),
    /** Digest of the node inputs the task ran with; absent on older tasks. */
    inputDigest: z.string().min(1).optional(),
  }),
})

export const WorkflowStoryAssetsChangedEventSchema = WorkflowEventBaseSchema.extend({
  type: z.literal('workflow.story-assets.changed'),
  payload: z.object({
    assetId: z.string().min(1).optional(),
    mediaObjectId: z.string().min(1).optional(),
    scope: AssetScopeSchema,
  }),
})

/**
 * The project's style profile changed. It is not an asset -- it is the prompt document that feeds
 * every generation in the scope -- so it carries its own event rather than riding the story-asset
 * one, which would make consumers refetch assets that did not change.
 */
export const WorkflowStyleProfileChangedEventSchema = WorkflowEventBaseSchema.extend({
  type: z.literal('workflow.style-profile.changed'),
  payload: z.object({
    scope: AssetScopeSchema,
    // Absent when the profile was deleted.
    styleProfileId: z.string().min(1).optional(),
  }),
})

export const WorkflowCollaborationAccessChangedEventSchema = WorkflowEventBaseSchema.extend({
  type: z.literal('workflow.collaboration.access.changed'),
  payload: z.object({
    // The affected collaborator and their new effective role, or null when removed.
    userId: z.string().min(1),
    role: CollaborationRoleSchema.nullable(),
  }),
})

export const WorkflowEventSchema = z.discriminatedUnion('type', [
  WorkflowRunUpdatedEventSchema,
  WorkflowNodeTaskUpdatedEventSchema,
  WorkflowStoryAssetsChangedEventSchema,
  WorkflowStyleProfileChangedEventSchema,
  WorkflowCollaborationAccessChangedEventSchema,
])

export type WorkflowEvent = z.infer<typeof WorkflowEventSchema>
export type WorkflowNodeTaskUpdatedEvent = z.infer<typeof WorkflowNodeTaskUpdatedEventSchema>
export type WorkflowRunUpdatedEvent = z.infer<typeof WorkflowRunUpdatedEventSchema>
export type WorkflowStoryAssetsChangedEvent = z.infer<typeof WorkflowStoryAssetsChangedEventSchema>
export type WorkflowStyleProfileChangedEvent = z.infer<typeof WorkflowStyleProfileChangedEventSchema>
export type WorkflowCollaborationAccessChangedEvent = z.infer<typeof WorkflowCollaborationAccessChangedEventSchema>
