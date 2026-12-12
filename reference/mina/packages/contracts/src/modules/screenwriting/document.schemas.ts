import { z } from 'zod'

import {
ScriptCursorSchema,
ScriptDocumentContentSchema,
ScriptDocumentTypeSchema,
ScriptIdSchema,
ScriptIsoDateTimeSchema,
ScriptPageLimitSchema,
ScriptSectionIdSchema,
} from './base.schemas'

export { ScriptDocumentContentSchema, ScriptDocumentTypeSchema }

export const ScriptDocumentActorTypeSchema = z.enum(['human', 'ai', 'system'])
export const ScriptDocumentChangeKindSchema = z.enum([
  'created',
  'manual',
  'ai',
  'selection',
  'restore',
  'merge',
  'projection',
  'undo',
  'redo',
])
export const ScriptDocumentProposalStatusSchema = z.enum(['pending', 'conflict', 'applied', 'rejected'])
export const ScriptDocumentProposalDecisionSchema = z.enum(['pending', 'accepted', 'rejected'])

export const ScriptDocumentSchema = z.object({
  ownerStage: z.number().int().positive().optional(),
  ownerStepId: ScriptIdSchema.optional(),
  contentFormat: z.literal('freeform').optional(),
  bodySectionId: ScriptSectionIdSchema.optional(),
  /** The upstream versions this body was written from: `{ documentId: version }`. */
  basisRefs: z.record(ScriptIdSchema, z.number().int().positive()).optional(),
  id: ScriptIdSchema,
  accountId: ScriptIdSchema,
  scriptId: ScriptIdSchema,
  docType: ScriptDocumentTypeSchema,
  episodeId: ScriptIdSchema.optional(),
  title: z.string().trim().min(1).max(300),
  content: ScriptDocumentContentSchema,
  version: z.number().int().min(1),
  contentHash: z.string().min(1).max(128).optional(),
  actorType: ScriptDocumentActorTypeSchema,
  changeKind: ScriptDocumentChangeKindSchema,
  baseVersion: z.number().int().min(1).optional(),
  finalizedVersion: z.number().int().min(1).optional(),
  /** Set when auto-write adopted this version; equal to `finalizedVersion` while it waits for the author's review. */
  autoAdoptedVersion: z.number().int().min(1).optional(),
  sourceStepRunId: ScriptIdSchema.optional(),
  lastEditedByUserId: ScriptIdSchema.optional(),
  createdAt: ScriptIsoDateTimeSchema,
  updatedAt: ScriptIsoDateTimeSchema,
})

/** The longest body prefix a list carries; enough for an episode preview line. */
export const SCRIPT_DOCUMENT_EXCERPT_CHARS = 160

/** The list excerpt of a body: its first characters, never ending inside a surrogate pair. */
export const scriptDocumentExcerpt = (content: string): string => {
  const cut = content.slice(0, SCRIPT_DOCUMENT_EXCERPT_CHARS)
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut
}

/**
 * A document as lists and overviews carry it: everything but the body and its basis.
 * Bodies run to megabytes and are read one at a time by id and version
 * (`GET /script-documents/:docId`), so a list refresh never re-sends them. The basis
 * (one entry per upstream document, hundreds of KB across a long script) is read with
 * the document; staleness reaches the browser already computed, through revisions.
 */
export const ScriptDocumentSummarySchema = ScriptDocumentSchema.omit({ content: true, basisRefs: true }).extend({
  /** Whether the body has any non-whitespace text. */
  hasContent: z.boolean(),
  /** The first characters of the body, for previews. */
  excerpt: z.string().max(SCRIPT_DOCUMENT_EXCERPT_CHARS),
})

export const ScriptDocumentVersionSchema = z.object({
  /** The basis this version was written from; restoring the version restores it. */
  basisRefs: z.record(ScriptIdSchema, z.number().int().positive()).optional(),
  id: ScriptIdSchema,
  documentId: ScriptIdSchema,
  version: z.number().int().min(1),
  content: ScriptDocumentContentSchema,
  contentHash: z.string().min(1).max(128).optional(),
  parentVersion: z.number().int().min(1).optional(),
  actorType: ScriptDocumentActorTypeSchema,
  changeKind: ScriptDocumentChangeKindSchema,
  sourceStepRunId: ScriptIdSchema.optional(),
  authoredByUserId: ScriptIdSchema.optional(),
  authoredAt: ScriptIsoDateTimeSchema,
})

export const ScriptDraftRevisionSchema = z.object({
  id: ScriptIdSchema,
  before: ScriptDocumentContentSchema,
  after: ScriptDocumentContentSchema,
  changeKind: z.enum(['ai', 'manual', 'selection', 'undo', 'redo']),
  authoredAt: ScriptIsoDateTimeSchema,
})
export type ScriptDraftRevision = z.infer<typeof ScriptDraftRevisionSchema>

export const ScriptDocumentProposalSchema = z.object({
  stepScope: z.object({
    stage: z.number().int().positive(), step: z.number().int().positive(),
    stageTitle: z.string(), stepTitle: z.string(),
    cursorFrom: z.number().int().nonnegative(), cursorTo: z.number().int().nonnegative(),
  }).optional(),
  revisions: z.array(ScriptDraftRevisionSchema).optional(),
  /** Absent for step drafts. `amend` revises an adopted manuscript; `sync` carries an upstream change in. */
  purpose: z.enum(['amend', 'sync']).optional(),
  id: ScriptIdSchema,
  accountId: ScriptIdSchema,
  documentId: ScriptIdSchema,
  baseVersion: z.number().int().min(1),
  baseContentHash: z.string().min(1).max(128).optional(),
  proposedContent: ScriptDocumentContentSchema,
  status: ScriptDocumentProposalStatusSchema,
  decisions: z.record(z.string(), ScriptDocumentProposalDecisionSchema),
  sectionId: ScriptSectionIdSchema.optional(),
  sourceStepRunId: ScriptIdSchema.optional(),
  appliedVersion: z.number().int().min(1).optional(),
  createdAt: ScriptIsoDateTimeSchema,
  updatedAt: ScriptIsoDateTimeSchema,
})

export const ScriptDocumentParamsSchema = z.object({ docId: ScriptIdSchema })
export const ScriptDocumentProposalParamsSchema = ScriptDocumentParamsSchema.extend({
  proposalId: ScriptIdSchema,
})
export const ScriptDocumentVersionParamsSchema = ScriptDocumentParamsSchema.extend({
  version: z.coerce.number().int().min(1),
})
export const ListScriptDocumentsQuerySchema = z.object({
  docType: ScriptDocumentTypeSchema.optional(),
  episodeId: ScriptIdSchema.optional(),
})
export const ScriptDocumentHistoryQuerySchema = z.object({
  cursor: ScriptCursorSchema.optional(),
  limit: ScriptPageLimitSchema,
})
export const SaveScriptDocumentSchema = z.object({
  content: ScriptDocumentContentSchema,
  title: z.string().trim().min(1).max(300).optional(),
  expectedVersion: z.number().int().min(1),
  changeKind: z.enum(['manual', 'selection']).optional(),
})
export const ScriptSelectionAssistantHistoryMessageSchema = z.object({
  role: z.enum(['user', 'assistant']),
  text: z.string().trim().min(1).max(20_000),
})
export const ScriptSelectionAssistantTargetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('document') }),
  z.object({
    kind: z.literal('proposal'),
    proposalId: ScriptIdSchema,
    expectedUpdatedAt: ScriptIsoDateTimeSchema,
  }),
])
export const ScriptSelectionAssistantSchema = z.object({
  mode: z.enum(['edit', 'ask']).optional(),
  scope: z.enum(['section', 'document']).optional(),
  conversationId: ScriptIdSchema,
  expectedDocumentVersion: z.number().int().min(1),
  history: z.array(ScriptSelectionAssistantHistoryMessageSchema).max(12).default([]),
  instruction: z.string().trim().min(1).max(20_000),
  /** The exact section body, or full document when scope is document. */
  sectionContent: ScriptDocumentContentSchema,
  sectionId: ScriptSectionIdSchema.optional(),
  selection: z.object({
    start: z.number().int().nonnegative(),
    end: z.number().int().positive(),
  }).refine((value) => value.end > value.start, {
    message: 'Selection end must be greater than start.',
    path: ['end'],
  }),
  target: ScriptSelectionAssistantTargetSchema,
}).superRefine((value, context) => {
  if (value.scope !== 'document' && !value.sectionId) {
    context.addIssue({ code: 'custom', message: 'Section selections require a section ID.', path: ['sectionId'] })
  }
  if (value.scope === 'document' && value.sectionId) {
    context.addIssue({ code: 'custom', message: 'Document selections use document coordinates, without a section ID.', path: ['sectionId'] })
  }
  if (value.selection.end > value.sectionContent.length) {
    context.addIssue({
      code: 'custom',
      message: 'Selection must be inside the section content.',
      path: ['selection', 'end'],
    })
  }
})
export const ScriptSelectionAssistantResponseSchema = z.object({
  reply: z.string().max(20_000),
  replacement: ScriptDocumentContentSchema.optional(),
})
export const RestoreScriptDocumentSchema = z.object({
  sourceVersion: z.number().int().min(1),
  expectedCurrentVersion: z.number().int().min(1),
})
export const UpdateScriptProposalDecisionsSchema = z.object({
  decisions: z.record(z.string(), ScriptDocumentProposalDecisionSchema),
}).refine((value) => Object.keys(value.decisions).length <= 5_000, {
  message: 'Too many proposal decisions.',
  path: ['decisions'],
})
export const SaveScriptDocumentProposalDraftSchema = z.object({
  changeKind: z.enum(['manual', 'selection']).optional(),
  content: ScriptDocumentContentSchema,
  expectedUpdatedAt: ScriptIsoDateTimeSchema,
})
export const ApplyScriptDocumentProposalSchema = z.object({
  expectedCurrentVersion: z.number().int().min(1),
  resolvedContent: ScriptDocumentContentSchema.optional(),
})
export const RejectScriptDocumentProposalSchema = z.object({
  expectedStatus: ScriptDocumentProposalStatusSchema.default('pending'),
})

export const ScriptDiffTokenSchema = z.object({
  type: z.enum(['equal', 'insert', 'delete']),
  value: z.string(),
})
export const ScriptDiffHunkSchema = z.object({
  id: z.string().min(1).max(128),
  kind: z.enum(['insert', 'delete', 'replace']),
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
  tokens: z.array(ScriptDiffTokenSchema),
  // Mirrors the neutral diff contract: each format names its own landmarks and
  // the shared viewer only renders the label.
  semantic: z.object({
    type: z.string().min(1).max(40),
    id: z.string().min(1),
    label: z.string().min(1).max(500).optional(),
  }).optional(),
})
export const ScriptDocumentDiffSchema = z.object({
  algorithmVersion: z.literal(1),
  fromVersion: z.number().int().nonnegative(),
  toVersion: z.number().int().min(1),
  hunks: z.array(ScriptDiffHunkSchema).max(5_000),
  stats: z.object({
    addedChars: z.number().int().nonnegative(),
    deletedChars: z.number().int().nonnegative(),
    addedLines: z.number().int().nonnegative(),
    deletedLines: z.number().int().nonnegative(),
    hunkCount: z.number().int().nonnegative(),
  }),
  limited: z.boolean().default(false),
})
export const ScriptDocumentDiffQuerySchema = z.object({
  fromVersion: z.coerce.number().int().nonnegative(),
  toVersion: z.coerce.number().int().min(1),
})

export const ScriptDocumentResponseSchema = z.object({ item: ScriptDocumentSchema })
export const ScriptDocumentListResponseSchema = z.object({ items: z.array(ScriptDocumentSummarySchema) })
export const ScriptDocumentVersionResponseSchema = z.object({ item: ScriptDocumentVersionSchema })
export const ScriptDocumentHistoryResponseSchema = z.object({
  items: z.array(ScriptDocumentVersionSchema.omit({ content: true })),
  nextCursor: ScriptCursorSchema.optional(),
})
export const ScriptDocumentProposalHistoryResponseSchema = z.object({
  items: z.array(ScriptDocumentProposalSchema.omit({ proposedContent: true, revisions: true }).extend({
    revisions: z.array(ScriptDraftRevisionSchema.omit({ before: true, after: true })),
  })),
  nextCursor: z.string().optional(),
})
export const ScriptDocumentProposalResponseSchema = z.object({ item: ScriptDocumentProposalSchema })
export const ScriptDocumentDiffResponseSchema = z.object({ item: ScriptDocumentDiffSchema })
export const ScriptDocumentMergeConflictSchema = z.object({
  id: z.string().min(1).max(128),
  baseStart: z.number().int().nonnegative(),
  baseEnd: z.number().int().nonnegative(),
  baseText: z.string(),
  currentText: z.string(),
  proposedText: z.string(),
})
export const ReverseScriptChangeSchema = z.strictObject({
  source: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('revision'), proposalId: ScriptIdSchema, revisionId: ScriptIdSchema, reverse: z.boolean().optional() }),
    z.object({ kind: z.literal('versions'), fromVersion: z.number().int().nonnegative(), toVersion: z.number().int().positive(), reverse: z.boolean().optional() }),
  ]),
  target: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('document'), expectedVersion: z.number().int().positive() }),
    z.object({ kind: z.literal('proposal'), proposalId: ScriptIdSchema, expectedUpdatedAt: ScriptIsoDateTimeSchema }),
  ]),
  hunkIds: z.array(z.string().min(1).max(128)).min(1).max(5000).optional(),
  direction: z.enum(['undo', 'redo']),
  resolutions: z.record(z.string().max(128), z.enum(['current', 'reversal'])).default({}),
})
export const ReverseScriptChangeResponseSchema = z.object({
  content: ScriptDocumentContentSchema,
  currentContent: ScriptDocumentContentSchema,
  conflicts: z.array(ScriptDocumentMergeConflictSchema),
  unresolved: z.boolean(),
  document: ScriptDocumentSchema.optional(),
  proposal: ScriptDocumentProposalSchema.optional(),
})
export type ReverseScriptChange = z.infer<typeof ReverseScriptChangeSchema>
export type ReverseScriptChangeResponse = z.infer<typeof ReverseScriptChangeResponseSchema>
export const ApplyScriptDocumentProposalResponseSchema = z.discriminatedUnion('outcome', [
  z.object({
    outcome: z.literal('applied'),
    document: ScriptDocumentSchema,
    proposal: ScriptDocumentProposalSchema,
  }),
  z.object({
    outcome: z.literal('conflict'),
    baseContent: ScriptDocumentContentSchema,
    currentContent: ScriptDocumentContentSchema,
    proposedContent: ScriptDocumentContentSchema,
    currentVersion: z.number().int().min(1),
    conflicts: z.array(ScriptDocumentMergeConflictSchema).min(1),
    proposal: ScriptDocumentProposalSchema,
  }),
])

export type ScriptDocument = z.infer<typeof ScriptDocumentSchema>
export type ScriptDocumentSummary = z.infer<typeof ScriptDocumentSummarySchema>
export type ScriptDocumentType = z.infer<typeof ScriptDocumentTypeSchema>
export type ScriptDocumentActorType = z.infer<typeof ScriptDocumentActorTypeSchema>
export type ScriptDocumentChangeKind = z.infer<typeof ScriptDocumentChangeKindSchema>
export type ScriptDocumentVersion = z.infer<typeof ScriptDocumentVersionSchema>
export type ScriptDocumentProposal = z.infer<typeof ScriptDocumentProposalSchema>
export type ScriptDocumentProposalDecision = z.infer<typeof ScriptDocumentProposalDecisionSchema>
export type ScriptDocumentProposalStatus = z.infer<typeof ScriptDocumentProposalStatusSchema>
export type ScriptDocumentDiff = z.infer<typeof ScriptDocumentDiffSchema>
export type ScriptDiffHunk = z.infer<typeof ScriptDiffHunkSchema>
export type SaveScriptDocumentInput = z.infer<typeof SaveScriptDocumentSchema>
export type ScriptSelectionAssistantHistoryMessage = z.infer<typeof ScriptSelectionAssistantHistoryMessageSchema>
export type ScriptSelectionAssistantInput = z.infer<typeof ScriptSelectionAssistantSchema>
export type ScriptSelectionAssistantResponse = z.infer<typeof ScriptSelectionAssistantResponseSchema>
export type SaveScriptDocumentProposalDraftInput = z.infer<typeof SaveScriptDocumentProposalDraftSchema>
export type ApplyScriptDocumentProposalResponse = z.infer<typeof ApplyScriptDocumentProposalResponseSchema>
