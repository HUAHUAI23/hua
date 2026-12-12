import { z } from 'zod'
import { ScriptIdSchema } from './base.schemas'
import { ScriptDocumentProposalSchema, ScriptDocumentSchema } from './document.schemas'
import { ScriptStageRunSchema } from './run.schemas'
import { ScriptSchema } from './script.schemas'

/** Revising adopted manuscripts in place (docs/design/script-revision-sync). */

export const ScriptStaleReferenceSchema = z.object({
  documentId: ScriptIdSchema,
  title: z.string(),
  fromVersion: z.number().int().positive(),
  toVersion: z.number().int().positive(),
})
export type ScriptStaleReference = z.infer<typeof ScriptStaleReferenceSchema>

export const ScriptRevisionDocumentStateSchema = z.object({
  id: ScriptIdSchema,
  adoptedVersion: z.number().int().positive().nullable(),
  version: z.number().int().positive(),
  /** The working text differs from the adopted text. */
  workingChanges: z.boolean(),
  /** Upstream versions this manuscript was written from. */
  basis: z.record(ScriptIdSchema, z.number().int().positive()),
  /** Basis entries whose upstream has since adopted different text. */
  stale: z.array(ScriptStaleReferenceSchema),
  /** An amend or sync draft waiting for the author. */
  pendingRevision: z.object({ proposalId: ScriptIdSchema, purpose: z.enum(['amend', 'sync']) }).optional(),
})
export type ScriptRevisionDocumentState = z.infer<typeof ScriptRevisionDocumentStateSchema>
export const ScriptRevisionStateResponseSchema = z.object({ items: z.array(ScriptRevisionDocumentStateSchema) })
export type ScriptRevisionStateResponse = z.infer<typeof ScriptRevisionStateResponseSchema>

export const AdoptScriptDocumentSchema = z.object({ expectedVersion: z.number().int().positive() })
export type AdoptScriptDocumentInput = z.infer<typeof AdoptScriptDocumentSchema>
export const DiscardScriptDocumentChangesSchema = z.object({ expectedVersion: z.number().int().positive() })
export type DiscardScriptDocumentChangesInput = z.infer<typeof DiscardScriptDocumentChangesSchema>

export const ReviseScriptDocumentSchema = z.object({
  purpose: z.enum(['amend', 'sync']),
  /** The author's request; required to amend, an optional extra note to sync. */
  instruction: z.string().trim().max(4000).default(''),
}).refine(value => value.purpose === 'sync' || value.instruction.length > 0, { message: 'Describe the change.', path: ['instruction'] })
export type ReviseScriptDocumentInput = z.input<typeof ReviseScriptDocumentSchema>
export const ReviseScriptDocumentResponseSchema = z.object({
  /** Absent when a sync found nothing to change: the manuscript then follows the new upstream as it is. */
  proposal: ScriptDocumentProposalSchema.optional(),
  /** Changed passages; zero means nothing needed to change. */
  changes: z.number().int().nonnegative(),
})
export type ReviseScriptDocumentResponse = z.infer<typeof ReviseScriptDocumentResponseSchema>

/** Keep the manuscript as written and follow the upstream's current adopted text from now on. */
export const AcknowledgeScriptBasisSchema = z.object({ upstreamIds: z.array(ScriptIdSchema).max(100).optional() })
export type AcknowledgeScriptBasisInput = z.infer<typeof AcknowledgeScriptBasisSchema>
export const ScriptRevisionDocumentResponseSchema = z.object({ item: ScriptDocumentSchema })

/** Adds episodes after the last one; written episodes stay untouched. */
export const AppendScriptEpisodesSchema = z.object({ count: z.number().int().min(1).max(500) })
export type AppendScriptEpisodesInput = z.infer<typeof AppendScriptEpisodesSchema>
export const AppendScriptEpisodesResponseSchema = z.object({ script: ScriptSchema, extended: ScriptStageRunSchema.optional() })
/** Episode list changes (insert, remove, restore, move, split, merge). */
export const ScriptEpisodePositionSchema = z.object({ position: z.number().int().min(1).max(10_000) })
export const ScriptEpisodeStructureResponseSchema = z.object({
  episodes: z.array(z.object({ id: ScriptIdSchema, number: z.number().int().positive(), title: z.string() })),
  inserted: ScriptIdSchema.optional(),
  /** Split and merge also draft the outline; the draft waits on this manuscript. */
  documentId: ScriptIdSchema.optional(),
  proposalId: ScriptIdSchema.optional(),
})
export type ScriptEpisodeStructureResponse = z.infer<typeof ScriptEpisodeStructureResponseSchema>
export const ScriptRemovedEpisodesResponseSchema = z.object({ items: z.array(z.object({
  id: ScriptIdSchema, number: z.number().int(), title: z.string(), deletedAt: z.string(),
})) })
/** An episode list change on the writing timeline; `undoneAt` once its inverse was applied. */
export const ScriptEpisodeChangeSchema = z.object({
  id: ScriptIdSchema, kind: z.enum(['insert', 'remove', 'restore', 'move', 'split', 'merge']), summary: z.string(),
  createdAt: z.string(), undoneAt: z.string().optional(),
})
export type ScriptEpisodeChange = z.infer<typeof ScriptEpisodeChangeSchema>
export const ScriptEpisodeChangesResponseSchema = z.object({ items: z.array(ScriptEpisodeChangeSchema) })
/** Resumes a completed episode stage at its first episode without an adopted manuscript. */
export const ExtendScriptStageSchema = z.object({ expectedStateRevision: z.number().int().positive() })
