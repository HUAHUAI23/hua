import { z } from 'zod'

import { FREE_CHAT_LIMITS as L } from './limits'

const isoDateTime = z.string().datetime()
const id = z.string().min(1)

/** Where a copy taken in from another conversation came from; `available` while that output still exists. */
export const FreeChatOutputOriginSchema = z.object({
  outputId: id,
  conversationId: id,
  conversationTitle: z.string().optional(),
  revision: z.number().int().positive(),
  available: z.boolean(),
})

export const FreeChatOutputSummarySchema = z.object({
  id,
  name: z.string(),
  revision: z.number().int().positive(),
  charCount: z.number().int().nonnegative(),
  preview: z.string(),
  sourceLaneId: id.optional(),
  sourceMessageId: id.optional(),
  origin: FreeChatOutputOriginSchema.optional(),
  createdAt: isoDateTime,
  updatedAt: isoDateTime,
})

export const FreeChatOutputSchema = FreeChatOutputSummarySchema.extend({ content: z.string() })

export const CollectFreeChatOutputSchema = z.object({
  name: z.string().trim().min(1).max(L.outputNameChars),
  sourceMessageId: id,
  /** The collected text when it differs from the whole reply (a selection, or a trimmed copy). */
  content: z.string().trim().min(1).max(L.outputChars).optional(),
  excerpt: z.object({ start: z.number().int().nonnegative(), end: z.number().int().positive() }).optional(),
})

export const UpdateFreeChatOutputSchema = z.object({
  name: z.string().trim().min(1).max(L.outputNameChars).optional(),
  content: z.string().trim().min(1).max(L.outputChars).optional(),
}).refine(value => value.name !== undefined || value.content !== undefined, { message: 'Nothing to update.' })

export const FreeChatOutputRevisionSchema = z.object({ revision: z.number().int().positive(), charCount: z.number().int(), createdAt: isoDateTime, content: z.string().optional() })

export const FreeChatOutputListResponseSchema = z.object({ items: z.array(FreeChatOutputSummarySchema) })
export const FreeChatOutputResponseSchema = z.object({ item: FreeChatOutputSchema })
export const FreeChatOutputRevisionListResponseSchema = z.object({ items: z.array(FreeChatOutputRevisionSchema) })
/** An output of any of the account's conversations, as the cross-conversation picker lists it. */
export const FreeChatAccountOutputSchema = FreeChatOutputSummarySchema.extend({ conversationId: id, conversationTitle: z.string().optional(), projectId: id.optional() })
export const FreeChatAccountOutputDetailSchema = FreeChatAccountOutputSchema.extend({ content: z.string() })
export const ListFreeChatAccountOutputsQuerySchema = z.object({
  q: z.string().trim().max(L.outputNameChars).optional(),
  /** Leave out this conversation's own outputs. */
  exclude: id.optional(),
  /** List this project's outputs first. */
  project: id.optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
})
export const FreeChatAccountOutputListResponseSchema = z.object({ items: z.array(FreeChatAccountOutputSchema) })
export const FreeChatAccountOutputResponseSchema = z.object({ item: FreeChatAccountOutputDetailSchema })
export const FreeChatAccountOutputParamsSchema = z.object({ outputId: id })

export const FreeChatOutputParamsSchema = z.object({ conversationId: id, outputId: id })
export const FreeChatOutputRevisionParamsSchema = FreeChatOutputParamsSchema.extend({ revision: z.coerce.number().int().positive() })

export type FreeChatOutputSummary = z.infer<typeof FreeChatOutputSummarySchema>
export type FreeChatOutput = z.infer<typeof FreeChatOutputSchema>
export type FreeChatOutputRevision = z.infer<typeof FreeChatOutputRevisionSchema>
export type FreeChatOutputOrigin = z.infer<typeof FreeChatOutputOriginSchema>
export type FreeChatAccountOutput = z.infer<typeof FreeChatAccountOutputSchema>
export type FreeChatAccountOutputDetail = z.infer<typeof FreeChatAccountOutputDetailSchema>
export type ListFreeChatAccountOutputsQuery = z.input<typeof ListFreeChatAccountOutputsQuerySchema>
export type CollectFreeChatOutputInput = z.input<typeof CollectFreeChatOutputSchema>
