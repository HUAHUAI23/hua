import { z } from 'zod'

import {
  CHAT_MESSAGE_TEXT_MAX_CHARS,
  CreateChatFilePartSchema,
  CreateChatImagePartSchema,
  CreateChatTextPartSchema,
} from '../chat/chat.schemas'
import { AutoCompactionSchema, CarryCompressionSchema, LaneCompactionSchema } from './compaction.schemas'
import { FREE_CHAT_LIMITS as L } from './limits'

const isoDateTime = z.string().datetime()
const id = z.string().min(1)
const order = z.number().int().nonnegative()
const turns = z.number().int().min(1).max(L.recentTurnsMax)

/** A closed range of one lane's messages, by conversation-wide order index. */
export const SeedRangeSchema = z.object({ laneId: id, fromOrder: order, toOrder: order })

/** Which of a source lane's own turns to carry. */
export const CarryPickSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('all') }),
  z.object({ kind: z.literal('recent'), turns }),
  /** Turns picked one by one, named by the order index of their user message. */
  z.object({ kind: z.literal('turns'), userOrders: z.array(order).min(1).max(L.seedRanges) }),
])

/** `turns`: carried as real conversation turns; `reference`: rendered as a reference transcript. */
export const CarryFormSchema = z.enum(['turns', 'reference'])
export const ReferenceContentSchema = z.enum(['both', 'answers', 'questions'])

export const CarrySourceSchema = z.object({
  laneId: id,
  pick: CarryPickSchema,
  /** Absent: same preset as the new lane → turns, otherwise → reference. */
  form: CarryFormSchema.optional(),
  content: ReferenceContentSchema.default('both'),
})

export const LaneCarrySchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('none') }),
  /** Everything the source lane sees now. */
  z.object({ mode: z.literal('inherit'), sourceLaneId: id, untilOrder: order.optional() }),
  z.object({ mode: z.literal('recent'), sourceLaneId: id, untilOrder: order.optional(), turns }),
  z.object({ mode: z.literal('custom'), sources: z.array(CarrySourceSchema).min(1).max(L.lanesPerConversation) }),
])

export const LaneStatusSchema = z.enum(['ready', 'preparing', 'failed'])

export const LaneReferenceSummarySchema = z.object({
  position: z.number().int().nonnegative(),
  kind: z.enum(['transcript', 'summary']),
  sourceLaneId: id.optional(),
  sourceLabel: z.string(),
  turnCount: z.number().int().nonnegative(),
  omittedTurns: z.number().int().nonnegative(),
  tokenEstimate: z.number().int().nonnegative(),
  /** User-message order indexes this block stands for; drives context markers in the timeline. */
  sourceUserOrders: z.array(order),
})

export const LanePresetSchema = z.object({
  id,
  revision: z.number().int().positive(),
  name: z.string(),
  hidden: z.boolean(),
  /** The preset has a newer revision than the one this lane runs. */
  outdated: z.boolean(),
  /** The preset was deleted; the lane keeps running its revision. */
  deleted: z.boolean(),
})

export const FreeChatLaneSchema = z.object({
  id,
  ordinal: z.number().int().positive(),
  name: z.string(),
  preset: LanePresetSchema.nullable(),
  carry: LaneCarrySchema,
  compress: CarryCompressionSchema.optional(),
  status: LaneStatusSchema,
  seed: z.array(SeedRangeSchema),
  references: z.array(LaneReferenceSummarySchema),
  /** Order indexes waiting to be (or already) compressed into this lane's summary. */
  compressSource: z.array(SeedRangeSchema).optional(),
  createdFromMessageId: id.optional(),
  autoCompaction: AutoCompactionSchema.nullable(),
  compaction: LaneCompactionSchema.omit({ summary: true }).optional(),
  lastMessageAt: isoDateTime.optional(),
  createdAt: isoDateTime,
})

export const CreateFreeChatMessagePartSchema = z.discriminatedUnion('type', [
  CreateChatTextPartSchema.extend({ text: z.string().trim().min(1).max(CHAT_MESSAGE_TEXT_MAX_CHARS) }),
  CreateChatImagePartSchema,
  CreateChatFilePartSchema,
  z.object({ type: z.literal('output_ref'), outputId: id }),
])

export const SendFreeChatMessageSchema = z.object({
  laneId: id,
  clientMessageId: id.optional(),
  parts: z.array(CreateFreeChatMessagePartSchema).min(1).max(32),
})

export const CreateFreeChatLaneSchema = z.object({
  presetId: id.nullable(),
  name: z.string().trim().min(1).max(L.laneNameChars).optional(),
  carry: LaneCarrySchema,
  compress: CarryCompressionSchema.optional(),
  /** “Fork from here” / “edit in a new lane”: the message the new lane continues from. */
  fromMessageId: id.optional(),
  /** Sent right away in the new lane (edit in a new lane). */
  message: SendFreeChatMessageSchema.omit({ laneId: true }).optional(),
})

export const UpdateFreeChatLaneSchema = z.object({
  name: z.string().trim().min(1).max(L.laneNameChars).optional(),
  autoCompaction: AutoCompactionSchema.nullable().optional(),
}).refine(value => value.name !== undefined || value.autoCompaction !== undefined, { message: 'Nothing to update.' })

export const CarryPreviewRequestSchema = z.object({
  presetId: id.nullable(),
  carry: LaneCarrySchema,
  compress: CarryCompressionSchema.optional(),
})

export const CarryPreviewSourceSchema = z.object({
  laneId: id,
  label: z.string(),
  form: CarryFormSchema,
  defaultForm: CarryFormSchema,
  turns: z.number().int().nonnegative(),
  tokens: z.number().int().nonnegative(),
})

export const CarryPreviewSchema = z.object({
  sources: z.array(CarryPreviewSourceSchema),
  turnTurns: z.number().int().nonnegative(),
  turnTokens: z.number().int().nonnegative(),
  referenceTurns: z.number().int().nonnegative(),
  referenceTokens: z.number().int().nonnegative(),
  /** Present with `compress`: what goes into the summary and what stays verbatim. */
  compress: z.object({
    inputTurns: z.number().int().nonnegative(),
    inputTokens: z.number().int().nonnegative(),
    keptTurns: z.number().int().nonnegative(),
    summaryTokens: z.number().int().nonnegative(),
  }).optional(),
  totalTokens: z.number().int().nonnegative(),
  windowTokens: z.number().int().positive().optional(),
})

export const LaneSummaryEditSchema = z.object({ text: z.string().trim().min(1).max(100_000) })
export const LaneSummaryRegenerateSchema = z.object({
  detail: CarryCompressionSchema.shape.detail.optional(),
  focus: z.string().trim().max(L.compactionFocusChars).optional(),
  model: z.string().trim().min(1).max(300).optional(),
})

export const FreeChatLaneCarryDetailSchema = z.object({
  references: z.array(LaneReferenceSummarySchema.extend({ content: z.string().optional() })),
})

export const FreeChatLaneResponseSchema = z.object({ item: FreeChatLaneSchema })
export const CarryPreviewResponseSchema = z.object({ item: CarryPreviewSchema })
export const FreeChatLaneCarryDetailResponseSchema = z.object({ item: FreeChatLaneCarryDetailSchema })
export const FreeChatLaneParamsSchema = z.object({ conversationId: id, laneId: id })

export type SeedRange = z.infer<typeof SeedRangeSchema>
export type CarryPick = z.infer<typeof CarryPickSchema>
export type CarryForm = z.infer<typeof CarryFormSchema>
export type CarrySource = z.infer<typeof CarrySourceSchema>
export type CarrySourceInput = z.input<typeof CarrySourceSchema>
export type LaneCarry = z.infer<typeof LaneCarrySchema>
export type LaneCarryInput = z.input<typeof LaneCarrySchema>
export type LaneStatus = z.infer<typeof LaneStatusSchema>
export type LaneReferenceSummary = z.infer<typeof LaneReferenceSummarySchema>
export type ReferenceContent = z.infer<typeof ReferenceContentSchema>
export type FreeChatLane = z.infer<typeof FreeChatLaneSchema>
export type CreateFreeChatLaneInput = z.input<typeof CreateFreeChatLaneSchema>
export type SendFreeChatMessageInput = z.input<typeof SendFreeChatMessageSchema>
export type CarryPreview = z.infer<typeof CarryPreviewSchema>
export type CarryPreviewRequest = z.input<typeof CarryPreviewRequestSchema>
