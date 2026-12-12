import { z } from 'zod'

import { StoryDocumentSchema, StoryDocumentContentSchema, StoryDocumentSummarySchema } from './story-document.schemas'

const id = z.string().min(1)
const isoDateTime = z.string().datetime()

const offset = z.number().int().nonnegative()
const hash = z.string().regex(/^[a-f0-9]{64}$/)
/** Offsets are UTF-16 string offsets into immutable source and delivered text. */
export const ScriptSplitPlanSchema = z.object({
  version: z.literal(1),
  sourceVersion: z.number().int().positive(),
  sourceHash: hash,
  sourceLength: offset,
  bodyStart: offset,
  bodyEnd: offset,
  contentHash: hash,
  contentLength: offset,
  segments: z.array(z.object({
    sourceStart: offset, sourceEnd: offset,
    start: offset, end: offset,
    /** Only this structural heading may be renumbered; internal headings are author text. */
    headingStart: offset.optional(),
  })).min(1).max(1_000),
  boundaryDecisions: z.array(z.object({
    line: z.number().int().positive(),
    kind: z.enum(['episode', 'repeated_heading', 'front_matter', 'reference', 'alternate_version']),
    reason: z.string().min(1).max(1_000),
    evidence: z.string().min(1).max(2_000),
  })).max(2_000).optional(),
}).superRefine((plan, ctx) => {
  if (plan.bodyStart > plan.bodyEnd || plan.bodyEnd > plan.sourceLength) ctx.addIssue({ code: 'custom', message: 'Invalid source body range.' })
  let sourceCursor = plan.bodyStart, cursor = 0
  for (const [index, segment] of plan.segments.entries()) {
    if (segment.sourceStart !== sourceCursor || segment.sourceEnd <= segment.sourceStart || segment.sourceEnd > plan.bodyEnd
      || segment.start !== cursor || segment.end <= segment.start || segment.end > plan.contentLength
      || (segment.headingStart !== undefined && (segment.headingStart < segment.start || segment.headingStart >= segment.end))) {
      ctx.addIssue({ code: 'custom', path: ['segments', index], message: 'Segments must partition source and delivered text without gaps or overlaps.' })
    }
    sourceCursor = segment.sourceEnd; cursor = segment.end
  }
  if (sourceCursor !== plan.bodyEnd || cursor !== plan.contentLength) ctx.addIssue({ code: 'custom', message: 'The split must cover the complete body.' })
})

/** Kept separately from mutable summaries so resplitting and manual edits cannot erase provenance. */
export const ScriptImportSnapshotSchema = z.object({
  scriptId: id,
  sourceVersion: z.literal(1),
  sourceHash: hash,
  sourceLength: offset,
  episodes: z.array(z.object({
    number: z.number().int().positive(), title: z.string(), start: offset, end: offset,
    episodeId: id.optional(), documentId: id.optional(), documentVersion: z.number().int().positive().optional(),
  })).min(1).max(1_000),
}).superRefine((snapshot, ctx) => {
  let cursor = 0
  for (const [index, episode] of snapshot.episodes.entries()) {
    if (episode.start !== cursor || episode.end <= episode.start || episode.end > snapshot.sourceLength) {
      ctx.addIssue({ code: 'custom', path: ['episodes', index], message: 'Imported episodes must partition the source snapshot.' })
    }
    cursor = episode.end
  }
  if (cursor !== snapshot.sourceLength) ctx.addIssue({ code: 'custom', message: 'Imported episodes must cover the source snapshot.' })
})
export type ScriptSplitPlan = z.infer<typeof ScriptSplitPlanSchema>
export type ScriptImportSnapshot = z.infer<typeof ScriptImportSnapshotSchema>

/**
 * `failed` is a normalization run that gave up after its retries. It is
 * a resting place, not a dead end: the batch keeps its source text and
 * can be retried on its own, so one bad run in a queue of many does not
 * cost the batches around it.
 */
export const ScriptBatchStatusSchema = z.enum(['draft', 'ready', 'locked', 'failed'])

export const ScriptBatchEpisodeSummarySchema = z.object({
  sourceStartLine: z.number().int().positive().optional(),
  episodeNumber: z.number().int().positive().max(10_000),
  synopsis: z.string().trim().min(1).max(5_000),
  title: z.string().trim().min(1).max(300),
})

export const ScriptBatchOutlineEntrySchema = z.object({
  anchor: z.string().trim().min(1).max(500),
  level: z.enum(['episode', 'scene']),
  title: z.string().trim().min(1).max(300),
})

/** Compact continuity context generated with one normalized batch. */
export const ScriptBatchSummarySchema = z.object({
  splitPlan: ScriptSplitPlanSchema.optional(),
  /** Offsets in the immutable imported document (version 1). Text outside the body remains available there. */
  sourceLayout: z.object({ sourceVersion: z.number().int().positive(), bodyStart: z.number().int().nonnegative(), bodyEnd: z.number().int().nonnegative(),
    sourceLength: z.number().int().nonnegative() }).refine(value => value.bodyStart <= value.bodyEnd && value.bodyEnd <= value.sourceLength).optional(),
  /** A generated split is a draft until the producer adopts this document version. */
  reviewRequired: z.boolean().optional(),
  splittingRules: z.string().max(8_000).optional(),
  /** The episode length chosen when this batch was imported; each episode it creates targets it. */
  episodeSeconds: z.number().int().positive().max(36_000).optional(),
  changeSummary: z.string().max(2_000).optional(),
  confirmedDraftVersion: z.number().int().positive().optional(),
  continuityNotes: z.array(z.string().trim().min(1).max(500)).max(50).default([]),
  episodes: z.array(ScriptBatchEpisodeSummarySchema).max(1_000).default([]),
  storySummary: z.string().trim().min(1).max(10_000),
})

const scriptBatchFields = {
  accountId: id,
  batchIndex: z.number().int().positive().max(10_000),
  createdAt: isoDateTime,
  analysisVersion: z.number().int().positive().optional(),
  endEpisodeNumber: z.number().int().positive().optional(),
  id,
  importNote: z.string().trim().min(1).max(2_000).optional(),
  importSource: z.literal('script_workbench').optional(),
  importSnapshot: ScriptImportSnapshotSchema.optional(),
  label: z.string().trim().min(1).max(200),
  lockedAt: isoDateTime.optional(),
  outline: z.array(ScriptBatchOutlineEntrySchema).max(2_000).default([]),
  projectId: id,
  startEpisodeNumber: z.number().int().positive(),
  status: ScriptBatchStatusSchema,
  summary: ScriptBatchSummarySchema.optional(),
  updatedAt: isoDateTime,
}

type ScriptBatchShape = { document: { docType: string; batchId?: string | undefined; scope: { type: string; id: string } }; id: string; projectId: string;
  endEpisodeNumber?: number | undefined; startEpisodeNumber: number; status: string; lockedAt?: string | undefined }

const refineScriptBatch = (batch: ScriptBatchShape, context: z.RefinementCtx) => {
  if (
    batch.document.docType !== 'script_batch' ||
    batch.document.batchId !== batch.id ||
    batch.document.scope.type !== 'project' ||
    batch.document.scope.id !== batch.projectId
  ) {
    context.addIssue({
      code: 'custom',
      message: 'The script batch document must belong to this batch and project.',
      path: ['document'],
    })
  }
  if (batch.endEpisodeNumber !== undefined && batch.endEpisodeNumber < batch.startEpisodeNumber) {
    context.addIssue({
      code: 'custom',
      message: 'The batch episode range cannot end before it starts.',
      path: ['endEpisodeNumber'],
    })
  }
  if (batch.status === 'locked' && (!batch.lockedAt || batch.endEpisodeNumber === undefined)) {
    context.addIssue({
      code: 'custom',
      message: 'A locked script batch requires its lock time and final episode number.',
      path: ['status'],
    })
  }
}

export const ScriptBatchSchema = z.object({ ...scriptBatchFields, document: StoryDocumentSchema }).superRefine(refineScriptBatch)

/** A batch as the list carries it: the document's metadata without its body. */
export const ScriptBatchListItemSchema = z.object({ ...scriptBatchFields, document: StoryDocumentSummarySchema }).superRefine(refineScriptBatch)

export const ProjectScriptBatchesParamsSchema = z.object({ projectId: id })
export const ScriptBatchParamsSchema = z.object({ id })

const label = z.string().trim().min(1).max(200).optional()
const nonEmptyContent = StoryDocumentContentSchema.refine((content) => content.trim().length > 0, {
  message: 'Script batch content is required.',
})
export const CreateScriptBatchRequestSchema = z.union([
  z.object({ content: nonEmptyContent, label }),
  z.object({ source: z.object({ kind: z.literal('manual'), content: nonEmptyContent }), label }),
  z.object({
    source: z.object({
      kind: z.literal('script'),
      scriptId: id,
      from: z.number().int().positive(),
      to: z.number().int().positive(),
      note: z.string().trim().min(1).max(2_000).optional(),
    }).refine((source) => source.to >= source.from, {
      message: 'The script import range cannot end before it starts.',
      path: ['to'],
    }),
    label,
  }),
])

export const ScriptBatchResponseSchema = z.object({ item: ScriptBatchSchema })
export const ScriptBatchListResponseSchema = z.object({ items: z.array(ScriptBatchListItemSchema) })
export const DeleteScriptBatchesResponseSchema = z.object({ success: z.literal(true) })

export type CreateScriptBatchRequest = z.infer<typeof CreateScriptBatchRequestSchema>
export type ScriptBatch = z.infer<typeof ScriptBatchSchema>
export type ScriptBatchListItem = z.infer<typeof ScriptBatchListItemSchema>
export type ScriptBatchEpisodeSummary = z.infer<typeof ScriptBatchEpisodeSummarySchema>
export type ScriptBatchOutlineEntry = z.infer<typeof ScriptBatchOutlineEntrySchema>
export type ScriptBatchStatus = z.infer<typeof ScriptBatchStatusSchema>
export type ScriptBatchSummary = z.infer<typeof ScriptBatchSummarySchema>
export type ScriptBatchResponse = z.infer<typeof ScriptBatchResponseSchema>
export type ScriptBatchListResponse = z.infer<typeof ScriptBatchListResponseSchema>
