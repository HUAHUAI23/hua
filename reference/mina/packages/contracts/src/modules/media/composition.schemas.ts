import { z } from 'zod'

/**
 * A composition joins finished clips into one video on the platform itself: no provider, no
 * credits. Version 1 of the timeline is an ordered list of clips with optional trims; audio
 * tracks, subtitles and transitions are later additions to the same structure.
 */
const id = z.string().min(1).max(200)
const isoDateTime = z.string().datetime()

export const MAX_COMPOSITION_CLIPS = 1024

export const CompositionClipSchema = z.object({
  mediaObjectId: id,
  /** Stable source identity for edit freshness; presentation stays in `label`. */
  shotId: id.optional(),
  audio: z.enum(['keep', 'mute']).optional(),
  trimStartMs: z.number().int().nonnegative().max(3_600_000).optional(),
  trimEndMs: z.number().int().positive().max(3_600_000).optional(),
  /** Free text shown beside the clip (a shot number, a title). */
  label: z.string().max(200).optional(),
  /** Editing beyond the trim, as the edit protocol defines them (docs/design/agent-plaza/40 §3.3). */
  reframe: z.object({ zoom: z.number().min(1).max(4), x: z.number().min(0).max(1), y: z.number().min(0).max(1) }).optional(),
  speed: z.number().min(0.25).max(4).optional(),
  holdMs: z.number().int().min(0).max(10_000).optional(),
  audioShiftMs: z.number().int().min(-5_000).max(5_000).optional(),
  dissolveMs: z.number().int().min(0).max(3_000).optional(),
}).refine(clip => clip.trimStartMs === undefined || clip.trimEndMs === undefined || clip.trimEndMs > clip.trimStartMs, {
  message: 'The trim must end after it starts.', path: ['trimEndMs'] })

const ms = z.number().int().min(0).max(86_400_000)
export const AudioRegionSchema = z.object({
  id, mediaObjectId: id, trackId: id, linkedClipId: id.optional(),
  startMs: ms, sourceInMs: ms, sourceOutMs: ms,
  gainDb: z.number().min(-96).max(24).default(0),
  fadeInMs: ms.default(0), fadeOutMs: ms.default(0), mute: z.boolean().default(false),
}).refine(r => r.sourceOutMs > r.sourceInMs && r.fadeInMs + r.fadeOutMs <= r.sourceOutMs - r.sourceInMs,
  'The source range must be positive and contain both fades.')
export type AudioRegion = z.infer<typeof AudioRegionSchema>
export const AudioRegionsSchema = z.array(AudioRegionSchema).max(512)
  .refine(items => new Set(items.map(r => r.id)).size === items.length, 'Duplicate audio region ID.')

export const CompositionTimelineSchema = z.object({
  audioCrossfadeMs: z.number().int().min(0).max(100).optional(),
  sourceEdit: z.object({ documentId: id, version: z.number().int().positive(), hash: z.string().max(128) }).optional(),
  preview: z.object({ sourceMediaObjectId: id, spec: z.literal('edit-v1') }).optional(),
  audioRegions: AudioRegionsSchema.optional(),
  clips: z.array(CompositionClipSchema).min(1).max(MAX_COMPOSITION_CLIPS),
})

export const MediaCompositionStatusSchema = z.enum(['queued', 'running', 'succeeded', 'failed', 'cancelled'])

export const MediaCompositionSchema = z.object({
  id,
  /** What the composition belongs to, as its creator named it (an episode, a session). */
  ownerRef: z.string().min(1).max(200),
  status: MediaCompositionStatusSchema,
  timeline: CompositionTimelineSchema,
  /** How the clips were joined: stream copy when they share one encoding, otherwise re-encoded. */
  method: z.enum(['copy', 'encode']).optional(),
  outputMediaObjectId: id.optional(),
  durationMs: z.number().int().nonnegative().optional(),
  errorCode: z.string().max(120).optional(),
  createdAt: isoDateTime,
  finishedAt: isoDateTime.optional(),
})

export const CreateMediaCompositionSchema = z.object({
  ownerRef: z.string().min(1).max(200),
  /** The canvas whose access rules the result follows. */
  workflowId: id.optional(),
  timeline: CompositionTimelineSchema,
  clientRequestId: z.string().trim().min(1).max(120).optional(),
})

export const ListMediaCompositionsQuerySchema = z.object({
  ownerRef: z.string().min(1).max(200),
  limit: z.coerce.number().int().min(1).max(20).default(5),
})
export const MediaCompositionParamsSchema = z.object({ compositionId: id })
export const MediaCompositionResponseSchema = z.object({ item: MediaCompositionSchema })
export const MediaCompositionListResponseSchema = z.object({ items: z.array(MediaCompositionSchema) })

export type CompositionClip = z.infer<typeof CompositionClipSchema>
export type CompositionTimeline = z.infer<typeof CompositionTimelineSchema>
export type MediaCompositionStatus = z.infer<typeof MediaCompositionStatusSchema>
export type MediaComposition = z.infer<typeof MediaCompositionSchema>
export type CreateMediaComposition = z.infer<typeof CreateMediaCompositionSchema>
