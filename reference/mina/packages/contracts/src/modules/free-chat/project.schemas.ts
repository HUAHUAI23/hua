import { z } from 'zod'

import { FREE_CHAT_LIMITS as L } from './limits'

const isoDateTime = z.string().datetime()
const id = z.string().min(1)

/** A named folder of conversations; it holds nothing but the conversations filed in it. */
export const FreeChatProjectSchema = z.object({
  id,
  name: z.string(),
  conversationCount: z.number().int().nonnegative(),
  /** The latest message in any of its conversations. */
  lastMessageAt: isoDateTime.optional(),
  createdAt: isoDateTime,
  updatedAt: isoDateTime,
})

export const CreateFreeChatProjectSchema = z.object({ name: z.string().trim().min(1).max(L.projectNameChars) })
export const UpdateFreeChatProjectSchema = CreateFreeChatProjectSchema
export const FreeChatProjectParamsSchema = z.object({ projectId: id })
export const FreeChatProjectListResponseSchema = z.object({ items: z.array(FreeChatProjectSchema) })
export const FreeChatProjectResponseSchema = z.object({ item: FreeChatProjectSchema })

export type FreeChatProject = z.infer<typeof FreeChatProjectSchema>
