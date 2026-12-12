import { z } from 'zod'

import { AssetScopeSchema } from '../story-assets/story-asset.schemas'

const isoDateTime = z.string().datetime()
const id = z.string().min(1)

/** One medium's style contribution: appended deterministically by the
 * compiler to generated prompts. */
export const StylePromptProfileSchema = z.object({
  prompt: z.string().trim().min(1).max(4_000),
  negativePrompt: z.string().trim().min(1).max(2_000).optional(),
})

/**
 * The creative style of an asset scope (project or standalone canvas).
 * Maintained by the style.bind chain or manually; consumed twice:
 * as a summary in chain system context (soft) and as prompt fragments
 * in the compiler (deterministic).
 */
export const StyleProfileSchema = z.object({
  version: z.number().int().positive().optional(),
  id,
  accountId: id,
  scope: AssetScopeSchema,
  summary: z.string().trim().min(1).max(2_000),
  image: StylePromptProfileSchema,
  video: StylePromptProfileSchema,
  referenceNotes: z.array(z.string().trim().min(1).max(500)).max(12).default([]),
  sourceText: z.string().max(20_000).optional(),
  createdAt: isoDateTime,
  updatedAt: isoDateTime,
})

export const UpsertStyleProfileRequestSchema = z.object({
  expectedVersion: z.number().int().nonnegative().optional(),
  summary: z.string().trim().min(1).max(2_000),
  image: StylePromptProfileSchema,
  video: StylePromptProfileSchema,
  referenceNotes: z.array(z.string().trim().min(1).max(500)).max(12).default([]),
  sourceText: z.string().max(20_000).optional(),
})

export const StyleProfileResponseSchema = z.object({
  item: StyleProfileSchema.optional(),
})

export const DeleteStyleProfileResponseSchema = z.object({
  success: z.literal(true),
})

export const StyleProfileScopeQuerySchema = z.object({
  scopeType: AssetScopeSchema.shape.type,
  scopeId: id,
})

export type DeleteStyleProfileResponse = z.infer<typeof DeleteStyleProfileResponseSchema>
export type StylePromptProfile = z.infer<typeof StylePromptProfileSchema>
export type StyleProfile = z.infer<typeof StyleProfileSchema>
export type StyleProfileResponse = z.infer<typeof StyleProfileResponseSchema>
export type StyleProfileScopeQuery = z.infer<typeof StyleProfileScopeQuerySchema>
export type UpsertStyleProfileRequest = z.infer<typeof UpsertStyleProfileRequestSchema>

export const StyleFieldSchema = z.enum(['summary', 'imagePrompt', 'imageNegative', 'videoPrompt', 'videoNegative', 'referenceNotes'])
export const StyleSnapshotSchema = StyleProfileSchema.pick({ summary: true, image: true, video: true, referenceNotes: true })
export const StyleRevisionSchema = z.object({
  id, profileId: id, version: z.number().int().positive(), actor: z.enum(['human', 'ai', 'system']),
  baseline: z.boolean().optional(),
  before: StyleSnapshotSchema.optional(), after: StyleSnapshotSchema,
  changed: z.array(StyleFieldSchema), instruction: z.string().max(20_000).optional(),
  sourceMessageId: id.optional(), createdAt: isoDateTime,
})
export const StyleHistoryResponseSchema = z.object({ items: z.array(StyleRevisionSchema) })
export const RestoreStyleProfileRequestSchema = z.object({
  sourceVersion: z.number().int().positive(),
  expectedVersion: z.number().int().nonnegative(),
})
export type StyleRevision = z.infer<typeof StyleRevisionSchema>
export type StyleSnapshot = z.infer<typeof StyleSnapshotSchema>
export type StyleField = z.infer<typeof StyleFieldSchema>
export type RestoreStyleProfileRequest = z.infer<typeof RestoreStyleProfileRequestSchema>
