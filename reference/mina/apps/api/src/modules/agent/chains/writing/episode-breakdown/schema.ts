import { z } from 'zod'
import { EpisodeBreakdownEpisodeSchema } from '@mina/contracts/modules/series/episode'
import { ScriptBatchOutlineEntrySchema } from '@mina/contracts/modules/series/script-batch'

import { jsonProtocolParser } from '../../../core/runtime/json-protocol'

export const MAX_BREAKDOWN_EPISODES = 200

const AnalyzedEpisodeSchema = EpisodeBreakdownEpisodeSchema.and(z.object({
  synopsis: z.string().trim().min(1).max(5_000),
}))

/**
 * The breakdown output protocol: the whole episode allocation as one
 * JSON object. Numbers may arrive messy (gaps, duplicates); the
 * deterministic rules repair them before apply.
 */
export const EpisodeBreakdownSchema = z.object({
  continuityNotes: z.array(z.string().trim().min(1).max(500)).max(50).default([]),
  episodes: z.array(AnalyzedEpisodeSchema).min(1).max(MAX_BREAKDOWN_EPISODES),
  outline: z.array(ScriptBatchOutlineEntrySchema).min(1).max(2_000),
  storySummary: z.string().trim().min(1).max(10_000),
})

export type EpisodeBreakdown = z.infer<typeof EpisodeBreakdownSchema>

export const parseEpisodeBreakdown = jsonProtocolParser(EpisodeBreakdownSchema)
