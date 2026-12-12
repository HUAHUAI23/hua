import { z } from 'zod'
import { ScriptAttachmentSchema } from './attachment.schemas'

import {
SCRIPT_TEXT_MAX_CHARS,
ScriptDocumentTypeSchema,
ScriptCursorSchema,
ScriptIdSchema,
ScriptIsoDateTimeSchema,
ScriptPageLimitSchema,
ScriptSectionIdSchema,
ScriptStageSchema,
} from './base.schemas'
import { ScriptViolationSchema } from './run.schemas'

export const ScriptSessionMessageKindSchema = z.enum([
  'user_input',
  'user_note',
  'step_report',
  'violation',
  'proposal',
  'gate',
  'system',
  'revision',
])
export const ScriptSessionMessageRoleSchema = z.enum(['user', 'agent', 'system'])
export const ScriptSessionArtifactSchema = z.object({
  documentId: ScriptIdSchema,
  proposalId: ScriptIdSchema,
  docType: ScriptDocumentTypeSchema,
  sectionIds: z.array(ScriptSectionIdSchema).min(1).max(8),
  episodeNumber: z.number().int().positive().optional(),
})
export const ScriptSessionMessageBodySchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string().max(SCRIPT_TEXT_MAX_CHARS),
    attachments: z.array(ScriptAttachmentSchema).max(6).optional(),
    inputScope: z.object({ stage: ScriptStageSchema, step: z.number().int().positive(),
      cursorFrom: z.number().int().nonnegative().optional(), cursorTo: z.number().int().nonnegative().optional(),
      requestId: ScriptIdSchema.optional(),
      checkpointId: ScriptIdSchema.optional(),
      /** The request was sent with a step run, so later runs of the step read it as an earlier request. */
      generated: z.boolean().optional(),
    }).optional(),
  }),
  z.object({
    type: z.literal('step_report'),
    title: z.string().max(300),
    sections: z.array(z.object({ id: z.string(), title: z.string(), content: z.string() })).max(12),
    moduleKeys: z.array(z.string()).max(50),
    status: z.string().max(100),
  }),
  z.object({ type: z.literal('violations'), items: z.array(ScriptViolationSchema).max(100) }),
  z.object({
    type: z.literal('proposal'),
    stepRunId: ScriptIdSchema,
    proposalIds: z.array(ScriptIdSchema).min(1).max(160),
    artifacts: z.array(ScriptSessionArtifactSchema).min(1).max(160).optional(),
  }),
  z.object({
    type: z.literal('gate'),
    state: z.enum(['required', 'answered']),
    totalEpisodes: z.number().int().positive().optional(),
  }),
  /** `text` is a fallback; known codes render from the catalog with `params`. */
  z.object({ type: z.literal('system'), code: z.string().max(160), text: z.string().max(20_000),
    params: z.record(z.string(), z.union([z.string().max(300), z.number()])).optional() }),
  /** An amend or sync draft on an adopted manuscript, outside the step flow. */
  z.object({
    type: z.literal('revision'),
    purpose: z.enum(['amend', 'sync']),
    documentId: ScriptIdSchema,
    proposalId: ScriptIdSchema,
    /** Changed passages in the draft; zero means the model found nothing to change. */
    changes: z.number().int().nonnegative(),
    upstream: z.array(z.object({ documentId: ScriptIdSchema, title: z.string().max(300),
      fromVersion: z.number().int().positive(), toVersion: z.number().int().positive() })).max(50).optional(),
  }),
])
export const ScriptSessionSchema = z.object({
  id: ScriptIdSchema,
  accountId: ScriptIdSchema,
  scriptId: ScriptIdSchema,
  stage: ScriptStageSchema,
  createdAt: ScriptIsoDateTimeSchema,
  updatedAt: ScriptIsoDateTimeSchema,
})
export const ScriptSessionMessageSchema = z.object({
  id: ScriptIdSchema,
  accountId: ScriptIdSchema,
  sessionId: ScriptIdSchema,
  sequence: z.number().int().positive(),
  kind: ScriptSessionMessageKindSchema,
  role: ScriptSessionMessageRoleSchema,
  body: ScriptSessionMessageBodySchema,
  stepRunId: ScriptIdSchema.optional(),
  authoredByUserId: ScriptIdSchema.optional(),
  createdAt: ScriptIsoDateTimeSchema,
})
export const ScriptSessionMessagesQuerySchema = z.object({
  cursor: ScriptCursorSchema.optional(),
  limit: ScriptPageLimitSchema,
})
export const ScriptSessionMessageListResponseSchema = z.object({
  items: z.array(ScriptSessionMessageSchema),
  nextCursor: ScriptCursorSchema.optional(),
})

export type ScriptSession = z.infer<typeof ScriptSessionSchema>
export type ScriptSessionMessage = z.infer<typeof ScriptSessionMessageSchema>
export type ScriptSessionArtifact = z.infer<typeof ScriptSessionArtifactSchema>
export type ScriptSessionMessageBody = z.infer<typeof ScriptSessionMessageBodySchema>
export type ScriptSessionMessageKind = z.infer<typeof ScriptSessionMessageKindSchema>
export type ScriptSessionMessageRole = z.infer<typeof ScriptSessionMessageRoleSchema>
