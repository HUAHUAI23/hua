import { z } from 'zod'
import { StoryboardPromptRevisionSchema } from '../canvas/node-form-revise.schemas'

import { AssetScopeSchema } from '../story-assets/story-asset.schemas'
import { ChainKeySchema } from '../agent/chain.schemas'

const id = z.string().min(1)
const isoDateTime = z.string().datetime()

export const StoryDocumentTypeSchema = z.enum(['master_script', 'script_batch', 'episode_script', 'storyboard', 'edit'])
export const StoryDocumentFormatSchema = z.enum(['markdown', 'screenplay', 'storyboard', 'json'])
export const StoryDocumentActorTypeSchema = z.enum(['human', 'ai', 'system'])
export const StoryDocumentChangeKindSchema = z.enum([
  'created',
  'manual',
  'ai',
  'selection',
  'restore',
  'merge',
  'projection',
])
export const StoryDocumentProposalStatusSchema = z.enum(['pending', 'conflict', 'applied', 'rejected'])
export const StoryDocumentProposalDecisionSchema = z.enum(['pending', 'accepted', 'rejected'])

const MAX_DOCUMENT_CONTENT_CHARS = 500_000

export const StoryDocumentContentSchema = z.string().max(MAX_DOCUMENT_CONTENT_CHARS)

export const StoryDocumentSchema = z.object({
  id,
  accountId: id,
  scope: AssetScopeSchema,
  docType: StoryDocumentTypeSchema,
  batchId: id.optional(),
  episodeId: id.optional(),
  title: z.string().trim().min(1).max(300),
  format: StoryDocumentFormatSchema,
  content: StoryDocumentContentSchema,
  version: z.number().int().min(1),
  actorType: StoryDocumentActorTypeSchema.optional(),
  changeKind: StoryDocumentChangeKindSchema.optional(),
  contentHash: z.string().min(1).max(128).optional(),
  baseVersion: z.number().int().min(1).optional(),
  sourceRunId: id.optional(),
  authoredAt: isoDateTime.optional(),
  selection: z.object({
    start: z.number().int().nonnegative(),
    end: z.number().int().nonnegative(),
    textHash: z.string().min(1).max(128).optional(),
  }).optional(),
  cause: z.object({
    documentId: id,
    version: z.number().int().min(1),
  }).optional(),
  /**
   * The version the user accepted as final. Set by the finalize
   * action; a later edit leaves it behind, which is how the workbench
   * knows the draft has drifted past what was signed off.
   */
  finalizedVersion: z.number().int().min(1).optional(),
  sourceThreadId: id.optional(),
  sourceMessageId: id.optional(),
  sourceChainKey: ChainKeySchema.optional(),
  createdAt: isoDateTime,
  updatedAt: isoDateTime,
})

/**
 * A story document without its body, as batch lists carry it. Bodies are read
 * by id (`GET /story-documents/:id`) and cached per version.
 */
export const StoryDocumentSummarySchema = StoryDocumentSchema.omit({ content: true })

export const StoryDocumentRevisionSchema = z.object({
  id,
  documentId: id,
  version: z.number().int().min(1),
  content: StoryDocumentContentSchema,
  actorType: StoryDocumentActorTypeSchema.optional(),
  changeKind: StoryDocumentChangeKindSchema.optional(),
  contentHash: z.string().min(1).max(128).optional(),
  parentVersion: z.number().int().min(1).optional(),
  baseVersion: z.number().int().min(1).optional(),
  sourceRunId: id.optional(),
  authoredAt: isoDateTime.optional(),
  selection: z.object({
    start: z.number().int().nonnegative(),
    end: z.number().int().nonnegative(),
    textHash: z.string().min(1).max(128).optional(),
  }).optional(),
  cause: z.object({
    documentId: id,
    version: z.number().int().min(1),
  }).optional(),
  sourceThreadId: id.optional(),
  sourceMessageId: id.optional(),
  sourceChainKey: ChainKeySchema.optional(),
  createdAt: isoDateTime,
})

export const FinalizeStoryDocumentResponseSchema = z.object({
  item: StoryDocumentSchema,
})

export const CreateStoryDocumentSchema = z.object({
  scope: AssetScopeSchema,
  docType: StoryDocumentTypeSchema,
  batchId: id.optional(),
  episodeId: id.optional(),
  title: z.string().trim().min(1).max(300),
  format: StoryDocumentFormatSchema,
  content: StoryDocumentContentSchema,
})

export const SaveStoryDocumentSchema = z.object({
  storyboardRevision: StoryboardPromptRevisionSchema.optional(),
  content: StoryDocumentContentSchema,
  title: z.string().trim().min(1).max(300).optional(),
  /** Optimistic concurrency; omitted for force writes (chain saves). */
  expectedVersion: z.number().int().min(1).optional(),
})

export const ListStoryDocumentsQuerySchema = z.object({
  scopeType: AssetScopeSchema.shape.type,
  scopeId: id,
  docType: StoryDocumentTypeSchema.optional(),
  batchId: id.optional(),
  episodeId: id.optional(),
})

export const ListStoryDocumentRevisionsQuerySchema = z.object({
  cursor: z.string().trim().min(1).max(2_000).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
})

export const StoryDocumentParamsSchema = z.object({
  id,
})

export const StoryDocumentResponseSchema = z.object({
  item: StoryDocumentSchema,
})

export const PinWorkflowStoryboardParamsSchema = z.object({ id })
export const PinWorkflowStoryboardRequestSchema = z.object({
  content: StoryDocumentContentSchema.refine((value) => value.trim().length > 0),
  title: z.string().trim().min(1).max(300).optional(),
})

export const StoryDocumentListResponseSchema = z.object({
  items: z.array(StoryDocumentSchema),
})

export const StoryDocumentRevisionListResponseSchema = z.object({
  items: z.array(StoryDocumentRevisionSchema),
  nextCursor: z.string().min(1).optional(),
})

/**
 * A selected range of the document, in characters of the version it
 * was taken from. The version is carried so a splice can refuse to
 * apply against a document that moved underneath the selection rather
 * than corrupting it.
 */
export const DocumentSelectionSchema = z.object({
  start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative(),
  version: z.number().int().min(1),
}).refine((selection) => selection.end > selection.start, {
  message: 'A document selection must cover at least one character.',
  path: ['end'],
})

/**
 * Where a chain-produced document lands. Sent with a chat message and
 * recorded durably on the assistant run, so retries keep the target.
 *
 * With a `selection`, the target document contributes only that
 * excerpt (auxiliary summaries may still be present), and the reply
 * replaces only that range. Without one, the whole target document is
 * context and the reply replaces all of it.
 */
export const DocumentTargetSchema = z.object({
  docType: StoryDocumentTypeSchema,
  batchId: id.optional(),
  episodeId: id.optional(),
  /** The immutable document version the AI run read. Filled by the server when omitted. */
  baseVersion: z.number().int().min(1).optional(),
  selection: DocumentSelectionSchema.optional(),
})

export const StoryDocumentCommitSchema = z.object({
  id,
  documentId: id,
  version: z.number().int().min(1),
  parentVersion: z.number().int().min(1).optional(),
  isCurrent: z.boolean(),
  actorType: StoryDocumentActorTypeSchema,
  changeKind: StoryDocumentChangeKindSchema,
  contentHash: z.string().min(1).max(128).optional(),
  baseVersion: z.number().int().min(1).optional(),
  sourceThreadId: id.optional(),
  sourceMessageId: id.optional(),
  sourceRunId: id.optional(),
  sourceChainKey: ChainKeySchema.optional(),
  authoredAt: isoDateTime,
  selection: z.object({
    start: z.number().int().nonnegative(),
    end: z.number().int().nonnegative(),
    textHash: z.string().min(1).max(128).optional(),
  }).optional(),
  cause: z.object({ documentId: id, version: z.number().int().min(1) }).optional(),
})

export const StoryDocumentVersionSchema = StoryDocumentCommitSchema.extend({
  content: StoryDocumentContentSchema,
})

export const StoryDocumentHistoryQuerySchema = z.object({
  cursor: z.string().trim().min(1).max(2_000).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
})

export const StoryDocumentHistoryResponseSchema = z.object({
  items: z.array(StoryDocumentCommitSchema),
  nextCursor: z.string().min(1).optional(),
})

export const StoryDocumentVersionParamsSchema = StoryDocumentParamsSchema.extend({
  version: z.coerce.number().int().min(1),
})

export const StoryDocumentVersionResponseSchema = z.object({ item: StoryDocumentVersionSchema })

export const StoryDocumentDiffKindSchema = z.enum(['insert', 'delete', 'replace'])
export const StoryDocumentDiffTokenSchema = z.object({
  type: z.enum(['equal', 'insert', 'delete']),
  value: z.string(),
})
export const StoryDocumentDiffHunkSchema = z.object({
  id: z.string().min(1).max(128),
  kind: StoryDocumentDiffKindSchema,
  beforeStart: z.number().int().nonnegative(),
  beforeEnd: z.number().int().nonnegative(),
  afterStart: z.number().int().nonnegative(),
  afterEnd: z.number().int().nonnegative(),
  beforeStartLine: z.number().int().min(1),
  afterStartLine: z.number().int().min(1),
  beforeText: z.string(),
  afterText: z.string(),
  contextBefore: z.string(),
  contextAfter: z.string(),
  tokens: z.array(StoryDocumentDiffTokenSchema),
  semantic: z.object({
    type: z.enum(['heading', 'shot', 'batch']),
    id: z.string().min(1),
    label: z.string().min(1).max(500).optional(),
  }).optional(),
})
export const StoryDocumentDiffStatsSchema = z.object({
  addedChars: z.number().int().nonnegative(),
  deletedChars: z.number().int().nonnegative(),
  addedLines: z.number().int().nonnegative(),
  deletedLines: z.number().int().nonnegative(),
  hunkCount: z.number().int().nonnegative(),
})
export const StoryDocumentDiffSchema = z.object({
  algorithmVersion: z.literal(1),
  fromVersion: z.number().int().nonnegative(),
  toVersion: z.number().int().min(1),
  format: StoryDocumentFormatSchema,
  hunks: z.array(StoryDocumentDiffHunkSchema).max(5_000),
  stats: StoryDocumentDiffStatsSchema,
  limited: z.boolean().default(false),
})
export const StoryDocumentDiffQuerySchema = z.object({
  fromVersion: z.coerce.number().int().nonnegative(),
  toVersion: z.coerce.number().int().min(1),
})
export const StoryDocumentDiffResponseSchema = z.object({ item: StoryDocumentDiffSchema })

export const RestoreStoryDocumentSchema = z.object({
  sourceVersion: z.number().int().min(1),
  expectedCurrentVersion: z.number().int().min(1),
})

export const StoryDocumentProposalSchema = z.object({
  id,
  accountId: id,
  documentId: id,
  baseVersion: z.number().int().min(1),
  baseContentHash: z.string().min(1).max(128).optional(),
  proposedContent: StoryDocumentContentSchema,
  status: StoryDocumentProposalStatusSchema,
  decisions: z.record(z.string(), StoryDocumentProposalDecisionSchema),
  sourceThreadId: id.optional(),
  sourceMessageId: id.optional(),
  sourceRunId: id.optional(),
  sourceChainKey: ChainKeySchema.optional(),
  selection: DocumentSelectionSchema.optional(),
  appliedVersion: z.number().int().min(1).optional(),
  createdAt: isoDateTime,
  updatedAt: isoDateTime,
})
export const StoryDocumentProposalResponseSchema = z.object({ item: StoryDocumentProposalSchema })
export const StoryDocumentProposalParamsSchema = StoryDocumentParamsSchema.extend({ proposalId: id })
export const StoryDocumentProposalDecisionRequestSchema = z.object({
  decisions: z.record(z.string(), StoryDocumentProposalDecisionSchema),
}).refine((value) => Object.keys(value.decisions).length <= 5_000, {
  message: 'Too many proposal decisions.',
  path: ['decisions'],
})
export const ApplyStoryDocumentProposalRequestSchema = z.object({
  expectedCurrentVersion: z.number().int().min(1),
  /** Explicit user-authored resolution after the server reported a merge conflict. */
  resolvedContent: StoryDocumentContentSchema.optional(),
})
export const RejectStoryDocumentProposalRequestSchema = z.object({
  expectedStatus: StoryDocumentProposalStatusSchema.default('pending'),
})
export const StoryDocumentMergeConflictSchema = z.object({
  id: z.string().min(1),
  baseStart: z.number().int().nonnegative(),
  baseEnd: z.number().int().nonnegative(),
  baseText: z.string(),
  currentText: z.string(),
  proposedText: z.string(),
})
export const ApplyStoryDocumentProposalResponseSchema = z.discriminatedUnion('outcome', [
  z.object({ outcome: z.literal('applied'), item: StoryDocumentSchema }),
  z.object({
    outcome: z.literal('conflict'),
    proposal: StoryDocumentProposalSchema,
    currentVersion: z.number().int().min(1),
    baseContent: StoryDocumentContentSchema,
    currentContent: StoryDocumentContentSchema,
    proposedContent: StoryDocumentContentSchema,
    conflicts: z.array(StoryDocumentMergeConflictSchema).min(1).max(5_000),
  }),
])

export type CreateStoryDocumentInput = z.infer<typeof CreateStoryDocumentSchema>
export type FinalizeStoryDocumentResponse = z.infer<typeof FinalizeStoryDocumentResponseSchema>
export type DocumentSelection = z.infer<typeof DocumentSelectionSchema>
export type DocumentTarget = z.infer<typeof DocumentTargetSchema>
export type StoryDocumentActorType = z.infer<typeof StoryDocumentActorTypeSchema>
export type StoryDocumentChangeKind = z.infer<typeof StoryDocumentChangeKindSchema>
export type StoryDocumentCommit = z.infer<typeof StoryDocumentCommitSchema>
export type StoryDocumentVersion = z.infer<typeof StoryDocumentVersionSchema>
export type StoryDocumentHistoryQuery = z.infer<typeof StoryDocumentHistoryQuerySchema>
export type StoryDocumentHistoryResponse = z.infer<typeof StoryDocumentHistoryResponseSchema>
export type StoryDocumentDiff = z.infer<typeof StoryDocumentDiffSchema>
export type StoryDocumentDiffHunk = z.infer<typeof StoryDocumentDiffHunkSchema>
export type StoryDocumentDiffStats = z.infer<typeof StoryDocumentDiffStatsSchema>
export type StoryDocumentProposal = z.infer<typeof StoryDocumentProposalSchema>
export type StoryDocumentProposalDecision = z.infer<typeof StoryDocumentProposalDecisionSchema>
export type StoryDocumentProposalStatus = z.infer<typeof StoryDocumentProposalStatusSchema>
export type StoryDocumentMergeConflict = z.infer<typeof StoryDocumentMergeConflictSchema>
export type ApplyStoryDocumentProposalResponse = z.infer<typeof ApplyStoryDocumentProposalResponseSchema>
export type ListStoryDocumentRevisionsQuery = z.infer<typeof ListStoryDocumentRevisionsQuerySchema>
export type ListStoryDocumentsQuery = z.infer<typeof ListStoryDocumentsQuerySchema>
export type SaveStoryDocumentInput = z.infer<typeof SaveStoryDocumentSchema>
export type StoryDocument = z.infer<typeof StoryDocumentSchema>
export type StoryDocumentSummary = z.infer<typeof StoryDocumentSummarySchema>
export type StoryDocumentFormat = z.infer<typeof StoryDocumentFormatSchema>
export type StoryDocumentListResponse = z.infer<typeof StoryDocumentListResponseSchema>
export type StoryDocumentResponse = z.infer<typeof StoryDocumentResponseSchema>
export type PinWorkflowStoryboardRequest = z.infer<typeof PinWorkflowStoryboardRequestSchema>
export type StoryDocumentRevision = z.infer<typeof StoryDocumentRevisionSchema>
export type StoryDocumentRevisionListResponse = z.infer<typeof StoryDocumentRevisionListResponseSchema>
export type StoryDocumentType = z.infer<typeof StoryDocumentTypeSchema>
