import { z } from 'zod'

import {
SCRIPT_TEXT_MAX_CHARS,
ScriptCursorSchema,
ScriptDocumentTypeSchema,
ScriptIdSchema,
ScriptIsoDateTimeSchema,
ScriptLocaleSchema,
ScriptPageLimitSchema,
ScriptStageSchema,
ScriptStagePresetSchema,
} from './base.schemas'
import { ScriptDocumentSummarySchema } from './document.schemas'
import { ScriptAutoWriteSchema, ScriptStageRunSchema } from './run.schemas'

export const ScriptStatusSchema = z.enum(['drafting', 'completed', 'archived'])
export const ScriptEpisodeSizeSchema = z.enum(['large', 'medium', 'small'])
export const SCRIPT_CREATIVE_NOTES_MAX = 4_000
export const ScriptSchema = z.object({
  id: ScriptIdSchema,
  accountId: ScriptIdSchema,
  title: z.string().trim().min(1).max(300),
  logline: z.string().max(2_000).optional(),
  initialInput: z.string().max(SCRIPT_TEXT_MAX_CHARS).optional(),
  playbookId: ScriptIdSchema.optional(),
  locale: ScriptLocaleSchema,
  totalEpisodes: z.number().int().positive().max(10_000).optional(),
  /** The language model this script's writing runs on, by official id; absent: the account's default. */
  llmModel: z.string().min(1).max(300).optional(),
  /** Standing requests from the author that every step of every stage reads. */
  creativeNotes: z.string().max(SCRIPT_CREATIVE_NOTES_MAX).optional(),
  status: ScriptStatusSchema,
  createdByUserId: ScriptIdSchema.optional(),
  /** A creative-market trial script: only the listing's trial stages run, and it is removed later. */
  marketTrialListingId: ScriptIdSchema.optional(),
  createdAt: ScriptIsoDateTimeSchema,
  updatedAt: ScriptIsoDateTimeSchema,
})
export const ScriptEpisodeSchema = z.object({
  id: ScriptIdSchema,
  accountId: ScriptIdSchema,
  scriptId: ScriptIdSchema,
  number: z.number().int().positive().max(10_000),
  title: z.string().trim().min(1).max(300),
  synopsis: z.string().max(10_000).optional(),
  durationTargetSeconds: z.number().int().positive().max(86_400).optional(),
  size: ScriptEpisodeSizeSchema.optional(),
  sequenceNo: z.number().int().positive().optional(),
  createdAt: ScriptIsoDateTimeSchema,
  updatedAt: ScriptIsoDateTimeSchema,
})
export const CreateScriptSchema = z.object({
  title: z.string().trim().min(1).max(300),
  locale: ScriptLocaleSchema,
  playbookId: ScriptIdSchema.optional(),
  initialInput: z.string().max(SCRIPT_TEXT_MAX_CHARS).optional(),
})
export const UpdateScriptSchema = z.object({
  initialInput: z.string().max(SCRIPT_TEXT_MAX_CHARS).optional(),
  expectedUpdatedAt: ScriptIsoDateTimeSchema.optional(),
  title: z.string().trim().min(1).max(300).optional(),
  logline: z.string().max(2_000).nullable().optional(),
  status: z.enum(['drafting', 'archived']).optional(),
  /** Another model for this script's writing; `null` returns to the account's default. */
  llmModel: z.string().trim().min(1).max(300).nullable().optional(),
  creativeNotes: z.string().max(SCRIPT_CREATIVE_NOTES_MAX).optional(),
}).strict().refine(value => Object.keys(value).some(key => key !== 'expectedUpdatedAt')).refine(value => value.initialInput === undefined || Boolean(value.expectedUpdatedAt), { message: 'Material updates require the loaded revision.', path: ['expectedUpdatedAt'] })
export const UpdateScriptEpisodeSchema = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  synopsis: z.string().max(10_000).nullable().optional(),
  durationTargetSeconds: z.number().int().positive().max(86_400).nullable().optional(),
}).refine((value) => Object.keys(value).length > 0)
export const ScriptParamsSchema = z.object({ id: ScriptIdSchema })
export const ScriptEpisodeParamsSchema = ScriptParamsSchema.extend({ episodeId: ScriptIdSchema })
export const ListScriptsQuerySchema = z.object({
  cursor: ScriptCursorSchema.optional(),
  limit: ScriptPageLimitSchema,
  status: ScriptStatusSchema.optional(),
  search: z.string().trim().max(200).optional(),
})
export const ExportScriptQuerySchema = z.object({
  from: z.coerce.number().int().positive().default(1),
  to: z.coerce.number().int().positive().optional(),
  format: z.enum(['text', 'json']).default('text'),
}).refine((value) => value.to === undefined || value.to >= value.from, {
  message: 'The export range cannot end before it starts.',
  path: ['to'],
})
export const ScriptStageSummarySchema = z.object({
  docTypes: z.array(z.string()).optional(),
  /** Present exactly when the stage advances episode by episode. */
  batchSize: z.number().int().positive().optional(),
  preset: ScriptStagePresetSchema.optional(),
  title: z.string().max(200),
  stage: ScriptStageSchema,
  status: ScriptStageRunSchema.shape.status,
  step: z.number().int().min(1).max(100),
  totalSteps: z.number().int().min(1).max(100),
  /** The bound method's step titles, so the rail names a step instead of numbering it. */
  steps: z.array(z.object({
    id: ScriptIdSchema.optional(),
    outputDocTypes: z.array(ScriptDocumentTypeSchema).optional(),
    outputDocumentIds: z.array(ScriptIdSchema).optional(),
    no: z.number().int().min(1).max(100),
    title: z.string().trim().min(1).max(300),
  })).min(1).max(100),
  cursorFrom: z.number().int().positive().optional(),
  cursorTo: z.number().int().positive().optional(),
  pendingStepRunId: ScriptIdSchema.optional(),
  /** The server is running this stage's auto-continuing steps one after another. */
  autoContinue: z.boolean().optional(),
  /** Auto-write of this stage, running or paused. */
  autoWrite: ScriptAutoWriteSchema.omit({ owner: true }).optional(),
  /** Episodes of a batched stage with no adopted manuscript yet, e.g. after episodes were added. */
  pendingEpisodes: z.number().int().nonnegative().optional(),
  /** The earlier episodic stage this one follows episode by episode (see `PlaybookEpisodicSchema.follows`). */
  follows: ScriptStageSchema.optional(),
  /** Episodes of the cursor the next run waits for, because the followed stage has not adopted them yet. */
  upstreamPending: z.array(z.number().int().positive()).optional(),
})
export const ScriptOverviewSchema = z.object({
  script: ScriptSchema,
  stages: z.array(ScriptStageSummarySchema).min(1).max(100),
  episodes: z.array(ScriptEpisodeSchema),
  documents: z.array(ScriptDocumentSummarySchema),
  activeRun: ScriptStageRunSchema.optional(),
})
export const ScriptExportEpisodeSchema = z.object({
  episodeId: ScriptIdSchema.optional(),
  documentId: ScriptIdSchema.optional(),
  documentVersion: z.number().int().positive().optional(),
  number: z.number().int().positive(),
  title: z.string(),
  synopsis: z.string().optional(),
  content: z.string(),
})
/** The work's delivery: the last stage's adopted result, per episode when
 * that stage is episodic, otherwise as one document. */
export const ScriptExportSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('episodes'),
    scriptId: ScriptIdSchema,
    title: z.string(),
    from: z.number().int().positive(),
    to: z.number().int().positive(),
    content: z.string(),
    episodes: z.array(ScriptExportEpisodeSchema),
  }),
  z.object({
    kind: z.literal('document'),
    scriptId: ScriptIdSchema,
    title: z.string(),
    content: z.string(),
    documents: z.array(z.object({ documentId: ScriptIdSchema, documentVersion: z.number().int().positive(), title: z.string(), content: z.string() })).min(1),
  }),
])

export const ScriptResponseSchema = z.object({ item: ScriptSchema })
export const ScriptListResponseSchema = z.object({
  items: z.array(ScriptSchema),
  nextCursor: ScriptCursorSchema.optional(),
})
export const ScriptOverviewResponseSchema = z.object({ item: ScriptOverviewSchema })
export const ScriptEpisodeResponseSchema = z.object({ item: ScriptEpisodeSchema })
export const ScriptEpisodeListResponseSchema = z.object({ items: z.array(ScriptEpisodeSchema) })
export const ScriptExportResponseSchema = z.object({ item: ScriptExportSchema })
export const DeleteScriptResponseSchema = z.object({ success: z.literal(true) })

export type Script = z.infer<typeof ScriptSchema>
export type ScriptStatus = z.infer<typeof ScriptStatusSchema>
export type ScriptEpisodeSize = z.infer<typeof ScriptEpisodeSizeSchema>
export type ScriptEpisode = z.infer<typeof ScriptEpisodeSchema>
export type ScriptOverview = z.infer<typeof ScriptOverviewSchema>
export type ScriptStageSummary = z.infer<typeof ScriptStageSummarySchema>
export type ScriptExport = z.infer<typeof ScriptExportSchema>
export type CreateScriptInput = z.infer<typeof CreateScriptSchema>
export type UpdateScriptInput = z.infer<typeof UpdateScriptSchema>
