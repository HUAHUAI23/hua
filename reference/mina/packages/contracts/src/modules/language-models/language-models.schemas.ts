/**
 * The platform's catalogue of language models (docs/design/language-models). A model is named by
 * its official id everywhere in the platform — settings, pricing, traces. A connection to the
 * vendor, or to any relay that copies the vendor's protocol, sends that id as it is; a relay with
 * names of its own (蘑菇云) is given its name here, or told it does not offer the model at all.
 *
 * Administrators keep the catalogue: what each model is good for, a reference price, whether it
 * reads images, which ones to recommend, and which one a relay's new connection starts from.
 */
import { z } from 'zod'

import { AiUpstreamSchema, type AiUpstream } from '../../schemas/ai-upstreams'

const modelId = z.string().trim().min(1).max(300)

/** Why a model is recommended: the cheapest, the one for everything, the most capable. */
export const LANGUAGE_MODEL_PICKS = ['value', 'allround', 'strongest'] as const
export const LanguageModelPickSchema = z.enum(LANGUAGE_MODEL_PICKS)
export type LanguageModelPick = z.infer<typeof LanguageModelPickSchema>

export const LanguageModelCurrencySchema = z.enum(['CNY', 'USD'])
export type LanguageModelCurrency = z.infer<typeof LanguageModelCurrencySchema>

/** The relay's reference price for input / output, as a person compares them; never used for billing. */
export const LanguageModelPriceSchema = z.object({
  currency: LanguageModelCurrencySchema,
  input: z.number().nonnegative().max(100_000),
  output: z.number().nonnegative().max(100_000),
  /** When the price holds, such as off-peak hours or a tier. */
  note: z.string().trim().min(1).max(40).optional(),
})
export type LanguageModelPrice = z.infer<typeof LanguageModelPriceSchema>

/**
 * A relay's own name for the model, or `null` when it does not offer it. A relay left out uses
 * the official id.
 */
export const LanguageModelRelayNamesSchema = z.partialRecord(AiUpstreamSchema, modelId.nullable())
export type LanguageModelRelayNames = z.infer<typeof LanguageModelRelayNamesSchema>

const editable = {
  displayName: z.string().trim().min(1).max(80).optional(),
  vendor: z.string().trim().min(1).max(40).optional(),
  pick: LanguageModelPickSchema.optional(),
  /** Whether it reads images; absent when not known. The canvas assistant needs it. */
  vision: z.boolean().optional(),
  /** Whether it reads video as input; absent when not known. Reference-video analysis sends the video itself to such a model. */
  video: z.boolean().optional(),
  /**
   * Whether it reads audio and returns what was said; absent when not known. Reference-video
   * analysis sends the sound track to such a model for the spoken words (docs/design/agent-plaza/19).
   */
  audio: z.boolean().optional(),
  price: LanguageModelPriceSchema.optional(),
  /** One line on what it is good for. */
  note: z.string().trim().min(1).max(160).optional(),
  relayNames: LanguageModelRelayNamesSchema.default({}),
  /** The relays whose new connections start from this model; at most one model per relay. */
  defaultFor: z.array(AiUpstreamSchema).max(8).default([]),
  /**
   * Offered to people on the platform's AI, who may pick it in a conversation and pay its price
   * from the platform's pricing. Its traffic goes to the platform channels that serve it.
   */
  platform: z.boolean().default(false),
  enabled: z.boolean().default(true),
}

export const LanguageModelSchema = z.object({
  /** The official model id: the platform's name for it. */
  id: modelId,
  ...editable,
  origin: z.enum(['builtin', 'custom']),
  position: z.number().int(),
  updatedAt: z.string().datetime(),
})
export type LanguageModelEntry = z.infer<typeof LanguageModelSchema>

export const CreateLanguageModelSchema = z.object({ id: modelId, ...editable })
export type CreateLanguageModel = z.input<typeof CreateLanguageModelSchema>

/** A whole entry as the form shows it: fields left out are cleared, not kept. */
export const UpdateLanguageModelSchema = z.object(editable)
export type UpdateLanguageModel = z.input<typeof UpdateLanguageModelSchema>

export const ReorderLanguageModelsSchema = z.object({ ids: z.array(modelId).min(1).max(500) })
export type ReorderLanguageModels = z.infer<typeof ReorderLanguageModelsSchema>

export const LanguageModelParamsSchema = z.object({ modelId })

export const LanguageModelListResponseSchema = z.object({ items: z.array(LanguageModelSchema) })
export type LanguageModelListResponse = z.infer<typeof LanguageModelListResponseSchema>
export const LanguageModelResponseSchema = z.object({ item: LanguageModelSchema })
export const DeleteLanguageModelResponseSchema = z.object({ success: z.literal(true) })

/**
 * The name a connection of this upstream sends for a platform model: the relay's own name, the
 * official id when the relay keeps it (or the connection reaches the vendor), `null` when the
 * relay does not offer it. A model outside the catalogue is sent as it is.
 */
export const upstreamModelName = (models: readonly Pick<LanguageModelEntry, 'id' | 'relayNames'>[], upstream: AiUpstream | undefined, model: string): string | null => {
  if (!upstream) return model
  const entry = models.find(item => item.id === model)
  if (!entry || !(upstream in entry.relayNames)) return model
  return entry.relayNames[upstream] ?? null
}

/** Credits per 1,000 tokens, as the platform charges them; one price means input and output cost the same. */
export const PlatformLanguageModelPriceSchema = z.object({
  input: z.number().nonnegative(),
  output: z.number().nonnegative(),
})
export type PlatformLanguageModelPrice = z.infer<typeof PlatformLanguageModelPriceSchema>

/**
 * A model people on the platform's AI may choose, with what it costs them. Absent a price, the
 * platform has not priced it yet and choosing it is refused.
 */
export const PlatformLanguageModelSchema = LanguageModelSchema.pick({ id: true, displayName: true, vendor: true, pick: true, vision: true, video: true, audio: true, note: true })
  .extend({ price: PlatformLanguageModelPriceSchema.optional() })
export type PlatformLanguageModel = z.infer<typeof PlatformLanguageModelSchema>

/** What the platform's AI offers: its default per workspace, and the models a conversation may switch to. */
export const PlatformLanguageModelsResponseSchema = z.object({
  defaults: z.object({ canvas: modelId.optional(), script: modelId.optional() }),
  items: z.array(PlatformLanguageModelSchema),
})
export type PlatformLanguageModelsResponse = z.infer<typeof PlatformLanguageModelsResponseSchema>

/** Defaults belong to the account/workspace, never to a connection. All ids are canonical. */
/**
 * `video` is the model that watches reference videos; one that reads only images analyses them from stills.
 * `audio` transcribes a reference video's sound; without one the spoken words come from on-screen subtitles.
 */
export const LANGUAGE_MODEL_ROLES = ['assistant', 'script', 'fast', 'review', 'video', 'audio'] as const
export const LanguageModelRoleSchema = z.enum(LANGUAGE_MODEL_ROLES)
export type LanguageModelRole = z.infer<typeof LanguageModelRoleSchema>
export const LanguageModelPreferencesSchema = z.object({
  assistant: modelId.nullable().default(null),
  script: modelId.nullable().default(null),
  fast: modelId.nullable().default(null),
  review: modelId.nullable().default(null),
  video: modelId.nullable().default(null),
  audio: modelId.nullable().default(null),
})
export type LanguageModelPreferences = z.infer<typeof LanguageModelPreferencesSchema>
export const LanguageModelPreferenceScopeSchema = z.object({ type: z.enum(['project', 'workflow']), id: modelId })
export type LanguageModelPreferenceScope = z.infer<typeof LanguageModelPreferenceScopeSchema>
export const LanguageModelPreferencesQuerySchema = z.object({ projectId: modelId.optional(), workflowId: modelId.optional() })
export type LanguageModelPreferencesQuery = z.infer<typeof LanguageModelPreferencesQuerySchema>
export const UpdateLanguageModelPreferencesSchema = z.object({
  scope: LanguageModelPreferenceScopeSchema.optional(),
  // Keep PATCH semantics: Zod defaults inside .partial() would reset omitted roles to null.
  values: z.object({
    assistant: modelId.nullable().optional(),
    script: modelId.nullable().optional(),
    fast: modelId.nullable().optional(),
    review: modelId.nullable().optional(),
    video: modelId.nullable().optional(),
    audio: modelId.nullable().optional(),
  }),
})
export type UpdateLanguageModelPreferences = z.infer<typeof UpdateLanguageModelPreferencesSchema>
export const EffectiveLanguageModelSchema = z.object({
  model: modelId.optional(),
  source: z.enum(['workflow', 'project', 'account', 'platform']),
  available: z.boolean(),
})
const availableLanguageModel = PlatformLanguageModelSchema.extend({
  connections: z.array(z.object({ id: z.string(), label: z.string() })).default([]),
})
export const AccountLanguageModelsResponseSchema = z.object({
  source: z.enum(['system', 'user']),
  items: z.array(availableLanguageModel),
  item: LanguageModelPreferencesSchema,
  inherited: z.object({
    assistant: EffectiveLanguageModelSchema,
    script: EffectiveLanguageModelSchema,
    fast: EffectiveLanguageModelSchema,
    review: EffectiveLanguageModelSchema,
    video: EffectiveLanguageModelSchema,
    audio: EffectiveLanguageModelSchema,
  }),
  effective: z.object({
    assistant: EffectiveLanguageModelSchema,
    script: EffectiveLanguageModelSchema,
    fast: EffectiveLanguageModelSchema,
    review: EffectiveLanguageModelSchema,
    video: EffectiveLanguageModelSchema,
    audio: EffectiveLanguageModelSchema,
  }),
})
export type AccountLanguageModelsResponse = z.infer<typeof AccountLanguageModelsResponseSchema>

/**
 * What a model's routes did with a short known clip (docs/design/agent-plaza/19 §B): read it,
 * accepted the request but never saw the media (`dropped`), refused it, or could not be asked.
 */
export const MediaProbeResultSchema = z.enum(['supported', 'dropped', 'refused', 'unknown'])
export type MediaProbeResult = z.infer<typeof MediaProbeResultSchema>
export const MediaProbeRequestSchema = z.object({ model: modelId, kind: z.enum(['video', 'audio']) })
export type MediaProbeRequest = z.infer<typeof MediaProbeRequestSchema>
export const MediaProbeResponseSchema = z.object({
  /** The best any route did: one route that reads the media is enough for the analysis to use it. */
  result: MediaProbeResultSchema,
  routes: z.array(z.object({ result: MediaProbeResultSchema })).max(64),
})
export type MediaProbeResponse = z.infer<typeof MediaProbeResponseSchema>

/** The model a relay's new connection starts from, when the catalogue names one. */
export const relayDefaultModel = (models: readonly Pick<LanguageModelEntry, 'id' | 'defaultFor' | 'enabled'>[], upstream: AiUpstream): string | undefined =>
  models.find(item => item.enabled && item.defaultFor.includes(upstream))?.id
