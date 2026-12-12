import { z } from 'zod'

import { StoryboardShotIdRegex } from './storyboard-protocol'

const id = z.string().min(1)
const isoDateTime = z.string().datetime()

export const EpisodeSchema = z.object({
  id,
  accountId: id,
  scriptBatchId: id.optional(),
  projectId: id,
  episodeNumber: z.number().int().min(1),
  title: z.string().trim().min(1).max(300),
  synopsis: z.string().max(5_000).optional(),
  durationTargetSeconds: z.number().int().positive().optional(),
  /** One canvas per episode; created empty on the server. */
  workflowId: id,
  createdAt: isoDateTime,
  updatedAt: isoDateTime,
})

/**
 * Existence facts the timeline derives episode stages from. One
 * overview query feeds the whole timeline; stage state is never
 * stored, only derived from these facts.
 */
export const EpisodeWithFactsSchema = EpisodeSchema.extend({
  hasScript: z.boolean(),
  hasStoryboard: z.boolean(),
  assetCount: z.number().int().nonnegative(),
})

export const CreateEpisodeRequestSchema = z.object({
  episodeNumber: z.number().int().min(1).optional(),
  title: z.string().trim().min(1).max(300),
  synopsis: z.string().max(5_000).optional(),
  durationTargetSeconds: z.number().int().positive().optional(),
})

export const UpdateEpisodeRequestSchema = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  synopsis: z.string().max(5_000).nullable().optional(),
  durationTargetSeconds: z.number().int().positive().nullable().optional(),
})

/**
 * One episode as produced by the breakdown chain (before apply).
 *
 * `scriptText` is filled by the deterministic split. A model asked to
 * break down a feature-length script returns `startsWith` instead —
 * the first line of the episode — and the code slices the source at
 * those anchors, so the model's output stays small no matter how long
 * the script is.
 */
export const EpisodeBreakdownEpisodeSchema = z.object({
  episodeNumber: z.number().int().min(1),
  title: z.string().trim().min(1).max(300),
  synopsis: z.string().max(5_000).optional(),
  durationTargetSeconds: z.number().int().positive().optional(),
  scriptText: z.string().min(1).max(200_000).refine(value => value.trim().length > 0).optional(),
  startsWith: z.string().trim().min(1).max(300).optional(),
}).refine((episode) => Boolean(episode.scriptText ?? episode.startsWith), {
  message: 'An episode needs either its script text or the line it starts with.',
  path: ['startsWith'],
})

export const EpisodeBreakdownResultSchema = z.object({
  created: z.array(z.object({ episodeNumber: z.number().int(), title: z.string() })),
  updated: z.array(z.object({ episodeNumber: z.number().int(), title: z.string() })),
  skipped: z.array(z.object({ episodeNumber: z.number().int(), reason: z.string() })),
})

export const EpisodeParamsSchema = z.object({
  id,
})

export const ProjectEpisodesParamsSchema = z.object({
  projectId: id,
})

export const WorkflowEpisodeParamsSchema = z.object({
  workflowId: id,
})

export const EpisodeResponseSchema = z.object({
  item: EpisodeWithFactsSchema,
})

/** The episode a canvas belongs to; a plain canvas belongs to none, which is an answer, not an error. */
export const WorkflowEpisodeResponseSchema = z.object({
  item: EpisodeWithFactsSchema.nullable(),
})

export const EpisodeListResponseSchema = z.object({
  items: z.array(EpisodeWithFactsSchema),
})

export const DeleteEpisodeResponseSchema = z.object({
  success: z.literal(true),
})

export const EpisodeExportRequestSchema = z.object({
  items: z.array(z.object({
    mediaObjectId: id,
    filename: z.string().trim().min(1).max(200),
  })).min(1),
})

/**
 * Binds a canvas video node (or its shot flow group) to one storyboard
 * shot by stable identity, so the shot table can join document rows to
 * canvas nodes across document re-edits.
 */
export const ShotRefSchema = z.object({
  documentId: id,
  shotId: z.string().regex(StoryboardShotIdRegex),
})

export type CreateEpisodeRequest = z.infer<typeof CreateEpisodeRequestSchema>
export type DeleteEpisodeResponse = z.infer<typeof DeleteEpisodeResponseSchema>
export type Episode = z.infer<typeof EpisodeSchema>
export type EpisodeBreakdownEpisode = z.infer<typeof EpisodeBreakdownEpisodeSchema>
export type EpisodeBreakdownResult = z.infer<typeof EpisodeBreakdownResultSchema>
export type EpisodeListResponse = z.infer<typeof EpisodeListResponseSchema>
export type EpisodeResponse = z.infer<typeof EpisodeResponseSchema>
export type WorkflowEpisodeResponse = z.infer<typeof WorkflowEpisodeResponseSchema>
export type EpisodeExportRequest = z.infer<typeof EpisodeExportRequestSchema>
export type EpisodeWithFacts = z.infer<typeof EpisodeWithFactsSchema>
export type ShotRef = z.infer<typeof ShotRefSchema>
export type UpdateEpisodeRequest = z.infer<typeof UpdateEpisodeRequestSchema>
