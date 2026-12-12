import { z } from 'zod'
import { KnowledgeHashSchema, KnowledgeIdSchema } from './entity.schemas'
import { KnowledgeModelPurposeSchema } from './release.schemas'

export const KnowledgeRetrievalModelSourceSchema = z.enum(['platform', 'user'])
const retrievalSources = {
  planning: KnowledgeRetrievalModelSourceSchema,
  reranking: KnowledgeRetrievalModelSourceSchema,
}
export const KnowledgeRetrievalModelSettingsSchema = z.strictObject({ ...retrievalSources, revision: z.number().int().positive() })
export const UpdateKnowledgeRetrievalModelSettingsSchema = z.strictObject({ ...retrievalSources, expectedRevision: z.number().int().positive() })
export type KnowledgeRetrievalModelSettings = z.infer<typeof KnowledgeRetrievalModelSettingsSchema>
export type UpdateKnowledgeRetrievalModelSettings = z.infer<typeof UpdateKnowledgeRetrievalModelSettingsSchema>

export const KnowledgeModelParametersSchema = z.strictObject({
  maxInputTokens: z.number().int().min(1000).max(200000).default(24000),
  maxOutputTokens: z.number().int().min(128).max(32000).default(8000),
  timeoutMs: z.number().int().min(1000).max(180000).default(60000),
  temperature: z.number().min(0).max(2).default(0),
  inputUsdPerMillion: z.number().finite().min(0).max(10000),
  outputUsdPerMillion: z.number().finite().min(0).max(10000),
  maxCallUsd: z.number().finite().positive().max(100).default(1),
})
export const KnowledgeModelConfigSchema = z.strictObject({
  provider: z.literal('openai-compatible'),
  model: z.string().trim().min(1).max(240),
  baseUrl: z.url().max(2000).refine(value => {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash && (!url.port || url.port === '443')
  }, 'Use an HTTPS endpoint without credentials, query parameters or a custom port.'),
  dimensions: z.number().int().min(1).max(16000).nullable().default(null),
  parameters: KnowledgeModelParametersSchema,
})
export const CreateKnowledgeModelProfileSchema = KnowledgeModelConfigSchema.extend({
  purpose: KnowledgeModelPurposeSchema,
  apiKey: z.string().min(1).max(16000),
}).superRefine((value, ctx) => {
  if ((value.purpose === 'embedding') !== (value.dimensions !== null)) ctx.addIssue({ code: 'custom', path: ['dimensions'], message: 'Only embedding profiles must specify dimensions.' })
})
export const UpdateKnowledgeModelProfileSchema = KnowledgeModelConfigSchema.extend({
  expectedRevision: z.number().int().positive(), apiKey: z.string().min(1).max(16000).optional(),
})
export const KnowledgeModelProfileVersionSchema = KnowledgeModelConfigSchema.extend({
  id: KnowledgeIdSchema, profileId: KnowledgeIdSchema, configHash: KnowledgeHashSchema,
  bindingVersionId: KnowledgeIdSchema, credentialRevoked: z.boolean(), createdAt: z.iso.datetime(),
})
export const KnowledgeModelProfileSchema = z.object({
  id: KnowledgeIdSchema, purpose: KnowledgeModelPurposeSchema, headVersionId: KnowledgeIdSchema,
  revision: z.number().int().positive(), retiredAt: z.iso.datetime().nullable(), version: KnowledgeModelProfileVersionSchema,
})
export const KnowledgeModelProfileDetailSchema = KnowledgeModelProfileSchema.extend({ versions: z.array(KnowledgeModelProfileVersionSchema) })
export const RevokeKnowledgeModelCredentialSchema = z.strictObject({ expectedRevision: z.number().int().positive(), bindingVersionId: KnowledgeIdSchema, reason: z.string().trim().min(1).max(2000) })
export type KnowledgeModelConfig = z.infer<typeof KnowledgeModelConfigSchema>
export type KnowledgeModelProfile = z.infer<typeof KnowledgeModelProfileSchema>
export type KnowledgeModelProfileDetail = z.infer<typeof KnowledgeModelProfileDetailSchema>
export type KnowledgeModelProfileVersion = z.infer<typeof KnowledgeModelProfileVersionSchema>
