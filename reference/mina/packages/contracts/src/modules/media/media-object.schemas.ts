import { z } from 'zod'

export const MediaObjectKindSchema = z.enum(['image', 'video', 'audio', 'file'])
export const MediaObjectStatusSchema = z.enum(['uploading', 'ready', 'failed', 'deleted'])
export const MediaObjectOriginSchema = z.enum(['user_upload', 'task_output', 'external_import', 'system_generated'])
export const MediaObjectPurposeSchema = z.enum([
  'workflow_slot',
  'task_input',
  'temporary',
  'task_output',
  'preview',
  'chat_attachment',
  'public_library',
  'asset_library',
  'story_asset',
  'market_cover',
])
export const MediaObjectRetentionSchema = z.enum(['temporary', 'task_scoped', 'project_scoped', 'library'])

/** Who moved an object out of the live set: its owner, an administrator, or the platform. */
/** `overage`: moved into the recycle bin by the storage-overage sweep, newest first. */
export const MediaObjectDeleteOriginSchema = z.enum(['user', 'admin', 'system', 'overage'])

export const MediaObjectSchema = z.object({
  id: z.string().min(1),
  accountId: z.string().min(1),
  /** The user who created/uploaded the object (the account is the owner workspace). */
  createdByUserId: z.string().min(1).optional(),
  kind: MediaObjectKindSchema,
  status: MediaObjectStatusSchema,
  bucket: z.string().min(1),
  storageKey: z.string().min(1),
  url: z.string().min(1),
  mimeType: z.string().min(1).optional(),
  byteSize: z.number().int().nonnegative(),
  checksum: z.string().min(1).optional(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  durationSeconds: z.number().nonnegative().optional(),
  origin: MediaObjectOriginSchema,
  purpose: MediaObjectPurposeSchema,
  retention: MediaObjectRetentionSchema,
  parentMediaObjectId: z.string().min(1).optional(),
  workflowId: z.string().min(1).optional(),
  sourceTaskId: z.string().min(1).optional(),
  sourceTaskResourceId: z.string().min(1).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  expiresAt: z.string().datetime().optional(),
  deletedAt: z.string().datetime().optional(),
  /**
   * Frozen when the object is trashed: `deletedAt` plus the grace period in
   * force at that moment. Recomputing it from the current policy would let a
   * later edit shorten a window the owner was already promised, or reopen one
   * they were already told had closed.
   */
  restorableUntil: z.string().datetime().optional(),
  /** Set once the bytes have left object storage; the row stays as a tombstone. */
  purgedAt: z.string().datetime().optional(),
  deletedByUserId: z.string().min(1).optional(),
  deleteOrigin: MediaObjectDeleteOriginSchema.optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
})

const fileKindPurposeIssue = {
  code: 'custom' as const,
  message: 'File media objects are only supported for chat attachments.',
  path: ['purpose'],
}

export const CreateMediaObjectPurposeSchema = z.enum([
  'workflow_slot',
  'task_input',
  'temporary',
  'chat_attachment',
  'public_library',
  'story_asset',
  'market_cover',
]).default('workflow_slot')
export const CreateMediaObjectRetentionInputSchema = MediaObjectRetentionSchema.default('project_scoped')

export const CreateMediaObjectSchema = z.object({
  kind: MediaObjectKindSchema.optional(),
  purpose: CreateMediaObjectPurposeSchema,
  retention: CreateMediaObjectRetentionInputSchema,
}).superRefine((value, context) => {
  if (value.kind === 'file' && value.purpose !== 'chat_attachment') {
    context.addIssue(fileKindPurposeIssue)
  }
})

export const MediaObjectResponseSchema = z.object({
  item: MediaObjectSchema,
})

export const CreateMediaObjectResponseSchema = MediaObjectResponseSchema
export const GetMediaObjectResponseSchema = MediaObjectResponseSchema

export const CreatePresignedMediaUploadSchema = z.object({
  kind: MediaObjectKindSchema,
  mimeType: z.string().min(1),
  byteSize: z.number().int().positive(),
  checksumSha256: z.string().trim().min(1).optional(),
  purpose: CreateMediaObjectPurposeSchema,
  retention: CreateMediaObjectRetentionInputSchema,
}).superRefine((value, context) => {
  if (value.kind === 'file' && value.purpose !== 'chat_attachment') {
    context.addIssue(fileKindPurposeIssue)
  }
})

export const CreatePresignedMediaUploadResponseSchema = z.object({
  item: MediaObjectSchema,
  uploadUrl: z.string().min(1),
  storageKey: z.string().min(1),
  expiresAt: z.string().datetime(),
})

export const CompletePresignedMediaUploadSchema = z.object({
  storageKey: z.string().min(1),
})

export const MediaUploadPolicySchema = z.object({ maxBytes: z.number().int().positive(), videoMaxBytes: z.number().int().positive().optional() })

export type CompletePresignedMediaUploadInput = z.infer<typeof CompletePresignedMediaUploadSchema>
export type CreateMediaObjectInput = z.infer<typeof CreateMediaObjectSchema>
export type CreateMediaObjectResponse = z.infer<typeof CreateMediaObjectResponseSchema>
export type CreatePresignedMediaUploadInput = z.infer<typeof CreatePresignedMediaUploadSchema>
export type CreatePresignedMediaUploadResponse = z.infer<typeof CreatePresignedMediaUploadResponseSchema>
export type GetMediaObjectResponse = z.infer<typeof GetMediaObjectResponseSchema>
export type MediaObject = z.infer<typeof MediaObjectSchema>
export type MediaObjectKind = z.infer<typeof MediaObjectKindSchema>
export type MediaObjectOrigin = z.infer<typeof MediaObjectOriginSchema>
export type MediaObjectPurpose = z.infer<typeof MediaObjectPurposeSchema>
export type MediaObjectResponse = z.infer<typeof MediaObjectResponseSchema>
export type MediaObjectRetention = z.infer<typeof MediaObjectRetentionSchema>
export type MediaObjectDeleteOrigin = z.infer<typeof MediaObjectDeleteOriginSchema>
export type MediaObjectStatus = z.infer<typeof MediaObjectStatusSchema>
