import { z } from 'zod'

import { CompactionDetailSchema } from '../chat/chat.schemas'
import { AUTO_COMPACTION_BOUNDS, FREE_CHAT_LIMITS } from './limits'

const isoDateTime = z.string().datetime()
const id = z.string().min(1)
const model = z.string().trim().min(1).max(300)

/** "When a lane has more than N uncompacted turns, fold all but the last K into a rolling summary." */
export const AutoCompactionSchema = z.object({
  enabled: z.boolean(),
  afterTurns: z.number().int().min(AUTO_COMPACTION_BOUNDS.minAfterTurns).max(AUTO_COMPACTION_BOUNDS.maxAfterTurns),
  keepRecentTurns: z.number().int().min(0).max(AUTO_COMPACTION_BOUNDS.maxAfterTurns - 1),
  detail: CompactionDetailSchema,
  model: model.optional(),
}).refine(value => value.keepRecentTurns < value.afterTurns, {
  path: ['keepRecentTurns'], message: 'Keep fewer recent turns than the threshold.',
})

export const DEFAULT_AUTO_COMPACTION: z.infer<typeof AutoCompactionSchema> = {
  enabled: false, afterTurns: 20, keepRecentTurns: 6, detail: 'standard',
}

export const CompactionTriggerSchema = z.enum(['auto', 'overflow', 'manual', 'edit'])

export const LaneCompactionSchema = z.object({
  seq: z.number().int().positive(),
  upToOrder: z.number().int().nonnegative(),
  foldedTurns: z.number().int().nonnegative(),
  tokenEstimate: z.number().int().nonnegative(),
  trigger: CompactionTriggerSchema,
  status: z.enum(['active', 'reverted']),
  model: z.string().optional(),
  createdAt: isoDateTime,
  summary: z.string().optional(),
})

export const LaneCompactionListResponseSchema = z.object({ items: z.array(LaneCompactionSchema) })
export const LaneCompactionResponseSchema = z.object({ item: LaneCompactionSchema })
export const EditLaneCompactionSchema = z.object({ summary: z.string().trim().min(1).max(100_000) })
export const LaneCompactionParamsSchema = z.object({ conversationId: id, laneId: id, seq: z.coerce.number().int().positive() })

export const FreeChatSettingsSchema = z.object({ autoCompaction: AutoCompactionSchema })
export const UpdateFreeChatSettingsSchema = FreeChatSettingsSchema
export const FreeChatSettingsResponseSchema = z.object({ item: FreeChatSettingsSchema })

/** Compression requested when a lane is created (docs/design/free-chat/01 §3.6). */
export const CarryCompressionSchema = z.object({
  keepRecentTurns: z.number().int().min(0).max(50).default(2),
  detail: CompactionDetailSchema.default('standard'),
  focus: z.string().trim().max(FREE_CHAT_LIMITS.compactionFocusChars).optional(),
  model: model.optional(),
})

export type AutoCompaction = z.infer<typeof AutoCompactionSchema>
export type CarryCompression = z.infer<typeof CarryCompressionSchema>
export type CompactionTrigger = z.infer<typeof CompactionTriggerSchema>
export type LaneCompaction = z.infer<typeof LaneCompactionSchema>
export type FreeChatSettings = z.infer<typeof FreeChatSettingsSchema>
