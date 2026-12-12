import { z } from 'zod'
import { ScriptIdSchema } from './base.schemas'

export const ScriptCastFieldsSchema = z.object({
  name: z.string().trim().min(1).max(300),
  aliases: z.array(z.string().trim().min(1).max(300)).max(100).default([]),
  description: z.string().max(30_000).default(''),
  attributes: z.record(z.string(), z.unknown()).default({}),
})
export const ScriptCastEntrySchema = ScriptCastFieldsSchema.extend({
  aliases: z.array(z.string()),
  id: ScriptIdSchema, scriptId: ScriptIdSchema, revision: z.number().int().positive(),
  status: z.enum(['candidate', 'accepted', 'dismissed']),
  sources: z.array(z.object({ documentId: ScriptIdSchema, version: z.number().int().positive(), quote: z.string(), verified: z.boolean(), proposalId: ScriptIdSchema.optional(), stepRunId: ScriptIdSchema.optional(), contentHash: z.string().optional() })),
  uncertainty: z.string().optional(),
  sourceChanged: z.boolean().optional(),
})
/** `autoSync`: whether finished stages update the cast on their own; off, only Refresh does. */
export const ScriptCastListSchema = z.object({ items: z.array(ScriptCastEntrySchema), sync: z.object({ stepRunId: ScriptIdSchema, status: z.enum(['running', 'complete', 'failed', 'obsolete', 'skipped']), count: z.number().optional() }).optional(),
  autoSync: z.boolean().default(true) })
export const SaveScriptCastSettingsSchema = z.object({ autoSync: z.boolean() })
export type SaveScriptCastSettings = z.infer<typeof SaveScriptCastSettingsSchema>
export const RefreshScriptCastSchema = z.object({ requestId: ScriptIdSchema })
export const ExtractScriptCastSchema = z.object({ requestId: ScriptIdSchema, documentIds: z.array(ScriptIdSchema).min(1).max(100), instruction: z.string().max(20_000).default('') })
export const SaveScriptCastSchema = ScriptCastFieldsSchema.extend({
  id: ScriptIdSchema.optional(), expectedRevision: z.number().int().nonnegative(), status: z.enum(['candidate', 'accepted', 'dismissed']),
  mergeIntoId: ScriptIdSchema.optional(), mergeIntoRevision: z.number().int().positive().optional(),
})
export type ScriptCastEntry = z.infer<typeof ScriptCastEntrySchema>
export type ExtractScriptCast = z.infer<typeof ExtractScriptCastSchema>
export type SaveScriptCast = z.infer<typeof SaveScriptCastSchema>
