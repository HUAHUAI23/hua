import { z } from 'zod'
import { ScriptIdSchema } from './base.schemas'
import { AttachmentTextRefSchema } from '../media/document-text'

export const ScriptAttachmentRefSchema = z.object({
  mediaObjectId: ScriptIdSchema,
  name: z.string().trim().min(1).max(255),
  contentHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  textRef: AttachmentTextRefSchema.optional(),
})
export const ScriptAttachmentSchema = ScriptAttachmentRefSchema.extend({
  contentHash: z.string().regex(/^[a-f0-9]{64}$/),
  kind: z.enum(['image', 'text']),
  mimeType: z.string().max(160),
  byteSize: z.number().int().nonnegative(),
  text: z.string().max(120_000).optional(),
  pages: z.number().int().positive().optional(),
})
export const PrepareScriptAttachmentsSchema = z.object({ attachments: z.array(ScriptAttachmentRefSchema).min(1).max(6) })
export const ScriptAttachmentsResponseSchema = z.object({ items: z.array(ScriptAttachmentSchema.extend({ previewUrl: z.string().optional() })).max(6) })
export type ScriptAttachmentRef = z.infer<typeof ScriptAttachmentRefSchema>
export type ScriptAttachment = z.infer<typeof ScriptAttachmentSchema>
