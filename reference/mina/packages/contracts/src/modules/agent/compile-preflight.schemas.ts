import { z } from 'zod'

import { StoryAssetTypeSchema } from '../story-assets/story-asset.schemas'

const id = z.string().min(1)

export const CompilePreflightRequestSchema = z.object({
  workflowId: id,
  targetIds: z.array(id).min(1).max(200).optional(),
})

export const CompilePreflightResponseSchema = z.object({
  estimatedModelCalls: z.number().int().nonnegative(),
  imagelessAssets: z.array(z.object({
    assetType: StoryAssetTypeSchema,
    name: z.string().trim().min(1).max(160),
    refKey: z.string().min(1),
  })),
  shotCount: z.number().int().nonnegative(),
  staleAfterRun: z.number().int().nonnegative(),
})

export type CompilePreflightRequest = z.infer<typeof CompilePreflightRequestSchema>
export type CompilePreflightResponse = z.infer<typeof CompilePreflightResponseSchema>
