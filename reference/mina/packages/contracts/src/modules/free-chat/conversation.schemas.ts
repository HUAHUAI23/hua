import { z } from 'zod'

import { ChatMessageSchema, ChatMessageVersionSchema } from '../chat/chat.schemas'
import { AutoCompactionSchema } from './compaction.schemas'
import { FreeChatLaneSchema, SendFreeChatMessageSchema } from './lane.schemas'
import { FreeChatOutputSummarySchema } from './output.schemas'

const isoDateTime = z.string().datetime()
const id = z.string().min(1)
const cursor = z.string().trim().min(1).max(2_000)

export const FreeChatConversationSummarySchema = z.object({
  id,
  title: z.string().optional(),
  model: z.string().optional(),
  lastMessageAt: isoDateTime.optional(),
  pinnedAt: isoDateTime.optional(),
  /** The project it is filed in, if any. */
  projectId: id.optional(),
  /** Prompt set currently used to offer prompts for new lanes. */
  packId: id.nullable().optional(),
  /** A reply or compression is generating now. */
  running: z.boolean(),
  /** A reply finished after the conversation was last opened. */
  unread: z.boolean(),
  createdAt: isoDateTime,
  updatedAt: isoDateTime,
})

export const FreeChatConversationSchema = FreeChatConversationSummarySchema.extend({
  /** Prompt set currently used to offer prompts for new lanes. */
  packId: id.nullable(),
  activeLaneId: id,
  lanes: z.array(FreeChatLaneSchema),
  outputs: z.array(FreeChatOutputSummarySchema),
  /** The conversation's own setting; null follows the account default. */
  autoCompaction: AutoCompactionSchema.nullable(),
  accountAutoCompaction: AutoCompactionSchema,
})

export const CreateFreeChatConversationSchema = z.object({
  packId: id.nullable().optional(),
  presetId: id.nullable().optional(),
  model: z.string().trim().min(1).max(300).optional(),
  projectId: id.optional(),
  message: SendFreeChatMessageSchema.omit({ laneId: true }).optional(),
})

export const UpdateFreeChatConversationSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  pinned: z.boolean().optional(),
  model: z.string().trim().min(1).max(300).nullable().optional(),
  read: z.literal(true).optional(),
  autoCompaction: AutoCompactionSchema.nullable().optional(),
  /** Prompt set used to offer prompts for new lanes. */
  packId: id.nullable().optional(),
  /** File it in a project; null takes it out of one. */
  projectId: id.nullable().optional(),
}).refine(value => Object.values(value).some(field => field !== undefined), { message: 'Nothing to update.' })

export const ListFreeChatConversationsQuerySchema = z.object({
  cursor: cursor.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  q: z.string().trim().max(100).optional(),
  /** Only the conversations of this project. */
  projectId: id.optional(),
  /** Sidebar history excludes conversations already filed in a project. */
  unfiled: z.enum(['true', 'false']).optional().transform(value => value === 'true'),
})

export const FreeChatConversationListResponseSchema = z.object({
  pinned: z.array(FreeChatConversationSummarySchema),
  items: z.array(FreeChatConversationSummarySchema),
  nextCursor: cursor.optional(),
})

export const FreeChatConversationResponseSchema = z.object({ item: FreeChatConversationSchema })
export const FreeChatSendResponseSchema = z.object({ item: ChatMessageSchema })
export const FreeChatCreateResponseSchema = z.object({ item: FreeChatConversationSchema, message: ChatMessageSchema.optional() })
export const FreeChatConversationParamsSchema = z.object({ conversationId: id })
export const FreeChatMessageParamsSchema = z.object({ conversationId: id, messageId: id })

export const RegenerateFreeChatMessageSchema = z.object({ model: z.string().trim().min(1).max(300).optional() })
export const EditFreeChatMessageSchema = SendFreeChatMessageSchema.pick({ parts: true })
export const SelectFreeChatVersionSchema = z.object({ version: z.number().int().positive() })
export const FreeChatMessageVersionListResponseSchema = z.object({ items: z.array(ChatMessageVersionSchema.omit({ parts: true })) })

/** One user question in the outline; lane stats let collapsed lane rows render without messages. */
export const FreeChatOutlineSchema = z.object({
  items: z.array(z.object({ messageId: id, laneId: id, orderIndex: z.number().int().nonnegative(), preview: z.string() })),
  lanes: z.array(z.object({ laneId: id, messages: z.number().int().nonnegative(), firstOrder: z.number().int().nonnegative(), lastOrder: z.number().int().nonnegative() })),
  truncated: z.boolean(),
})
export const FreeChatOutlineQuerySchema = z.object({ laneId: id.optional() })

/** Account-level live events of the free chat workspace. */
export const FreeChatAccountEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('free_chat.connected'), id, createdAt: isoDateTime }),
  z.object({ type: z.literal('free_chat.conversation.upserted'), id, createdAt: isoDateTime, conversation: FreeChatConversationSummarySchema }),
  z.object({ type: z.literal('free_chat.conversation.removed'), id, createdAt: isoDateTime, conversationId: id }),
  z.object({ type: z.literal('free_chat.lane.upserted'), id, createdAt: isoDateTime, conversationId: id, lane: FreeChatLaneSchema }),
  z.object({ type: z.literal('free_chat.lane.activated'), id, createdAt: isoDateTime, conversationId: id, laneId: id }),
  z.object({ type: z.literal('free_chat.outputs.changed'), id, createdAt: isoDateTime, conversationId: id }),
  z.object({ type: z.literal('free_chat.projects.changed'), id, createdAt: isoDateTime }),
])

export type FreeChatConversationSummary = z.infer<typeof FreeChatConversationSummarySchema>
export type FreeChatConversation = z.infer<typeof FreeChatConversationSchema>
export type FreeChatConversationListResponse = z.infer<typeof FreeChatConversationListResponseSchema>
export type CreateFreeChatConversationInput = z.input<typeof CreateFreeChatConversationSchema>
export type UpdateFreeChatConversationInput = z.input<typeof UpdateFreeChatConversationSchema>
export type FreeChatOutline = z.infer<typeof FreeChatOutlineSchema>
export type FreeChatAccountEvent = z.infer<typeof FreeChatAccountEventSchema>
