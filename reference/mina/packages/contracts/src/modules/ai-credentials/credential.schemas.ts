/** Defines public BYOK credential, capability-setting, and billing contracts. */
import { z } from 'zod'
import { ChannelHealthViewSchema, RouteWeightSchema } from '../../schemas/ai-routing'
import { DetectedModelCapabilitySchema, ModelEndpointLimitsSchema } from '../../schemas/model-call'
import {
  AiUpstreamSchema,
  apiFormatOf,
  bundleShape,
  BundleUsesSchema,
  checkBundleSites,
  SiteUrlsSchema,
  unknownSiteIds,
  upstreamAddressIssue,
  upstreamAllowsCustomPaths,
  upstreamSchemaFor,
  type MediaModelProvider,
  type SiteUrls,
} from '../../schemas/ai-upstreams'
import { ProviderEndpointsSchema, providerEndpointsIssues } from '../../schemas/provider-endpoints'

export const AiCapabilitySchema = z.enum(['image', 'video', 'llm'])
export const ImageVideoAiCapabilitySchema = z.enum(['image', 'video'])
export const CredentialSourceSchema = z.enum(['system', 'user'])
export const BillingModeSchema = z.enum(['platform_credit', 'byok'])
export const AiCredentialProviderSchema = z.enum(['google', 'volcengine', 'openai', 'openai_compatible'])
export const AiCredentialStateSchema = z.enum(['active', 'retired', 'deleted'])
export const AiCredentialVerificationStatusSchema = z.enum(['unverified', 'verified', 'invalid'])

const id = z.string().trim().min(1)
const label = z.string().trim().min(1).max(80)
const modelId = z.string().trim().min(1).max(300)
const apiKey = z.string().min(8).max(512)
const allowedModels = z.array(modelId).max(32).default([])
const modelAliases = z.record(modelId, modelId).refine(
  (value) => Object.keys(value).length <= 32,
  { message: 'At most 32 model aliases are allowed.' },
)
/** A relay's address; the vendor's own upstream has none. See `ai-upstreams`. */
const mediaBaseUrl = z.url().max(2_000).optional()
/** Per-operation paths for a relay whose paths differ from its format's; see provider-endpoints. */
const mediaEndpoints = ProviderEndpointsSchema.optional()
/** A relay with known sites: only the addresses someone changed (site id → address). */
const mediaSiteUrls = SiteUrlsSchema.optional()
/** Where the key comes from (渠道); the vendor itself unless the connection says otherwise. */
const upstreamOf = (provider: MediaModelProvider) => upstreamSchemaFor(provider).default(provider)

type MediaConnectionShape = {
  provider: MediaModelProvider
  upstream: Parameters<typeof upstreamAddressIssue>[0]
  baseUrl?: string | undefined
  siteUrls?: SiteUrls | undefined
  endpoints?: z.infer<typeof ProviderEndpointsSchema> | undefined
}

/**
 * The address and paths a media connection may carry for its upstream: none on the vendor's own
 * API, a required address on a relay without a known one, and paths only on relays, checked
 * against the format that relay speaks.
 */
const checkMediaConnection = (value: MediaConnectionShape, ctx: z.core.$RefinementCtx<MediaConnectionShape>): void => {
  const addressIssue = upstreamAddressIssue(value.upstream, value.provider, value.baseUrl)
  if (addressIssue === 'required') ctx.addIssue({ code: 'custom', path: ['baseUrl'], message: 'This relay needs its address.' })
  if (addressIssue === 'not_allowed') ctx.addIssue({ code: 'custom', path: ['baseUrl'], message: 'This channel has fixed addresses; choose another relay to use your own.' })
  for (const id of unknownSiteIds(value.upstream, value.provider, value.siteUrls)) {
    ctx.addIssue({ code: 'custom', path: ['siteUrls', id], message: 'This channel has no such address.' })
  }
  const endpoints = value.endpoints ?? {}
  if (!Object.keys(endpoints).length) return
  const format = apiFormatOf(value.upstream, value.provider)
  if (!format || !upstreamAllowsCustomPaths(value.upstream, value.provider)) {
    ctx.addIssue({ code: 'custom', path: ['endpoints'], message: 'Only a relay can use custom request paths.' })
    return
  }
  for (const [operation, issue] of Object.entries(providerEndpointsIssues(format, endpoints))) {
    ctx.addIssue({ code: 'custom', path: ['endpoints', operation], message: `Invalid request path (${issue}).` })
  }
}

const GoogleCredentialVersionShape = z.object({
  apiKey,
  capability: ImageVideoAiCapabilitySchema,
  provider: z.literal('google'),
  upstream: upstreamOf('google'),
  allowedModels,
  modelAliases: modelAliases.optional(),
  baseUrl: mediaBaseUrl,
  siteUrls: mediaSiteUrls,
  endpoints: mediaEndpoints,
})

const VolcengineCredentialVersionShape = z.object({
  apiKey,
  capability: ImageVideoAiCapabilitySchema,
  provider: z.literal('volcengine'),
  upstream: upstreamOf('volcengine'),
  allowedModels,
  modelAliases,
  baseUrl: mediaBaseUrl,
  siteUrls: mediaSiteUrls,
  endpoints: mediaEndpoints,
})

/** GPT Image only: OpenAI's video and chat models are reached through other credential types. */
const OpenAiCredentialVersionShape = z.object({
  apiKey,
  capability: z.literal('image'),
  provider: z.literal('openai'),
  upstream: upstreamOf('openai'),
  allowedModels,
  modelAliases,
  baseUrl: mediaBaseUrl,
  siteUrls: mediaSiteUrls,
  endpoints: mediaEndpoints,
})

export const GoogleCredentialVersionInputSchema = GoogleCredentialVersionShape.superRefine(checkMediaConnection)
export const VolcengineCredentialVersionInputSchema = VolcengineCredentialVersionShape.superRefine(checkMediaConnection)
export const OpenAiCredentialVersionInputSchema = OpenAiCredentialVersionShape.superRefine(checkMediaConnection)

export const OpenAiCompatibleCredentialVersionInputSchema = z.object({
  apiKey,
  capability: z.literal('llm'),
  provider: z.literal('openai_compatible'),
  /** Set only when an all-in-one relay key (蘑菇云) opened this connection. */
  upstream: AiUpstreamSchema.optional(),
  baseUrl: z.url().max(2_000),
  /** Legacy connection defaults, retained for reading older clients; account preferences take precedence. */
  mainModel: modelId.optional(),
  fastModel: modelId.optional(),
  judgeModel: modelId.optional(),
  /** The canvas and production studio's assistant, which reads images; absent: `mainModel`. */
  chatModel: modelId.optional(),
  /** Supported canonical ids. Absent/empty: all models offered by this upstream. */
  allowedModels: z.array(modelId).max(500).optional(),
  supportsStructuredOutputs: z.boolean().default(true),
})

export const AiCredentialVersionInputSchema = z.discriminatedUnion('provider', [
  GoogleCredentialVersionInputSchema,
  VolcengineCredentialVersionInputSchema,
  OpenAiCredentialVersionInputSchema,
  OpenAiCompatibleCredentialVersionInputSchema,
])

/** `activate` switches the capability to the account's own connections; `weight` is the new one's share. */
const createExtras = { label, activate: z.boolean().default(false), weight: RouteWeightSchema.optional(), limits: ModelEndpointLimitsSchema.optional() }
export const CreateAiCredentialSchema = z.discriminatedUnion('provider', [
  GoogleCredentialVersionShape.extend(createExtras).superRefine(checkMediaConnection),
  VolcengineCredentialVersionShape.extend(createExtras).superRefine(checkMediaConnection),
  OpenAiCredentialVersionShape.extend(createExtras).superRefine(checkMediaConnection),
  OpenAiCompatibleCredentialVersionInputSchema.extend(createExtras),
])

/**
 * A new version of a saved connection. Its key may be left out while every address stays the same:
 * the saved key goes on to the place it already went. Sending it anywhere new needs it typed again,
 * so a stolen session cannot point a saved key at another server.
 */
const keptKey = { apiKey: apiKey.optional() }
export const AiCredentialVersionUpdateSchema = z.discriminatedUnion('provider', [
  GoogleCredentialVersionShape.extend(keptKey).superRefine(checkMediaConnection),
  VolcengineCredentialVersionShape.extend(keptKey).superRefine(checkMediaConnection),
  OpenAiCredentialVersionShape.extend(keptKey).superRefine(checkMediaConnection),
  OpenAiCompatibleCredentialVersionInputSchema.extend(keptKey),
])

/**
 * `limits` describes the connection's model and is not part of the secret, so changing it never
 * needs the key again; `null` clears it. `resetDetected` forgets what the upstream taught us.
 */
export const UpdateAiCredentialSchema = z.object({
  label: label.optional(),
  newVersion: AiCredentialVersionUpdateSchema.optional(),
  weight: RouteWeightSchema.optional(),
  limits: ModelEndpointLimitsSchema.nullable().optional(),
  resetDetected: z.literal(true).optional(),
}).refine((input) => input.label !== undefined || input.newVersion !== undefined || input.weight !== undefined
  || input.limits !== undefined || input.resetDetected !== undefined, {
  message: 'At least one credential field must be updated.',
})

/**
 * What a saved connection shows; shape only, so a stored version always reads back. A version saved
 * before upstreams existed has none: read it through `effectiveUpstream`.
 */
export const AiCredentialPublicProviderConfigSchema = z.discriminatedUnion('provider', [
  GoogleCredentialVersionShape.omit({ apiKey: true }).extend({ upstream: upstreamSchemaFor('google').optional() }),
  VolcengineCredentialVersionShape.omit({ apiKey: true }).extend({ upstream: upstreamSchemaFor('volcengine').optional() }),
  OpenAiCredentialVersionShape.omit({ apiKey: true }).extend({ upstream: upstreamSchemaFor('openai').optional() }),
  z.object({
    capability: z.literal('llm'),
    provider: z.literal('openai_compatible'),
    upstream: AiUpstreamSchema.optional(),
    baseUrl: z.url().max(2_000),
    mainModel: modelId.optional(),
    fastModel: modelId.optional(),
    judgeModel: modelId.optional(),
    chatModel: modelId.optional(),
    allowedModels: z.array(modelId).max(500).optional(),
    supportsStructuredOutputs: z.boolean(),
  }),
])

export const AiCredentialSchema = z.object({
  id,
  capability: AiCapabilitySchema,
  provider: AiCredentialProviderSchema,
  /** Set on the connections one all-in-one relay key opened together (蘑菇云); they are managed as one. */
  bundleId: id.optional(),
  label,
  state: AiCredentialStateSchema,
  keyPreview: z.string().min(1).max(32),
  verificationStatus: AiCredentialVerificationStatusSchema,
  lastVerifiedAt: z.string().datetime().optional(),
  lastErrorCode: z.string().min(1).max(160).optional(),
  lastUsedAt: z.string().datetime().optional(),
  /** The current key was revoked: void for good, until a new key is entered. */
  revoked: z.boolean().optional(),
  providerConfig: AiCredentialPublicProviderConfigSchema,
  /** Share of its capability's traffic among the account's connections; 0 is standby. */
  weight: RouteWeightSchema,
  /** Live router view: a connection that just failed is tried last until its cooldown ends. */
  health: ChannelHealthViewSchema,
  /** Language connections only: what the author said about the model. */
  limits: ModelEndpointLimitsSchema.default({}),
  /** Language connections only: what the upstream's own rejections established. */
  detected: z.array(DetectedModelCapabilitySchema).max(16).default([]),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
})

/**
 * Which pool serves a capability: the platform's, or every active connection of the account for
 * that capability. A request only goes to the connections that can serve its model.
 */
export const AiCapabilitySelectionSchema = z.object({ source: CredentialSourceSchema })

export const AiCapabilitySettingSchema = z.object({
  capability: AiCapabilitySchema,
  source: CredentialSourceSchema,
  revision: z.number().int().nonnegative(),
})

/** `weights` re-balances the account's connections of this capability in the same save. */
export const UpdateAiCapabilitySettingSchema = AiCapabilitySelectionSchema.extend({
  expectedRevision: z.number().int().nonnegative(),
  weights: z.record(id, RouteWeightSchema).refine(value => Object.keys(value).length <= 64).optional(),
})

export const RetireAiCredentialSchema = z.object({
  replacement: AiCapabilitySelectionSchema.optional(),
})

export const RevokeAiCredentialSchema = z.object({
  reason: z.string().trim().min(1).max(500).optional(),
})

export const AiCredentialParamsSchema = z.object({ credentialId: id })

/**
 * The language connection of a bundle: the relay's OpenAI-compatible address (its own unless
 * changed) and the models the person picked from the relay's list.
 */
export const AiCredentialBundleLlmSchema = z.object({
  allowedModels: z.array(modelId).max(500).optional(),
  baseUrl: z.url().max(2_000).optional(),
  /** Legacy input only; new connections do not set account model preferences. */
  mainModel: modelId.optional(),
  fastModel: modelId.optional(),
  judgeModel: modelId.optional(),
  /** The canvas and production studio's model, which reads images. Absent: the relay's default. */
  chatModel: modelId.optional(),
})

/**
 * One all-in-one relay key (蘑菇云) opening several connections at once: one per chosen use and
 * model family, all with this key.
 */
export const CreateAiCredentialBundleSchema = z.object({
  ...bundleShape(apiKey),
  label: label.optional(),
  llm: AiCredentialBundleLlmSchema.optional(),
  /** Switch every chosen use to the account's own connections. */
  activate: z.boolean().default(true),
}).superRefine(checkBundleSites)

/**
 * Changes to a bundle. Omitted fields stay. A saved key is reused for anything that keeps the
 * relay's own addresses; a typed address needs the key again, so a key never follows a new address
 * unasked. A use left out is archived.
 */
export const UpdateAiCredentialBundleSchema = z.object({
  label: label.optional(),
  apiKey: apiKey.optional(),
  uses: BundleUsesSchema.optional(),
  siteUrls: SiteUrlsSchema.optional(),
  llm: AiCredentialBundleLlmSchema.optional(),
})

export const AiCredentialBundleParamsSchema = z.object({ bundleId: id })
export const AiCredentialBundleResponseSchema = z.object({ items: z.array(AiCredentialSchema) })

/** The models a relay lists for a key, to pick the language model from. */
export const DiscoverUpstreamModelsSchema = z.object({
  upstream: AiUpstreamSchema,
  /** A key typed in the form, or none to use the bundle's saved one. */
  apiKey: apiKey.optional(),
  bundleId: id.optional(),
  baseUrl: z.url().max(2_000).optional(),
})
export const DiscoverUpstreamModelsResponseSchema = z.object({ models: z.array(modelId).max(500), errorCode: z.string().max(160).optional() })
export const AiCapabilityParamsSchema = z.object({ capability: AiCapabilitySchema })

export const VerifyAiCredentialResponseSchema = z.object({
  credential: AiCredentialSchema,
  discoveredModels: z.array(modelId).max(200).default([]),
})

export const AiCredentialResponseSchema = z.object({ item: AiCredentialSchema })
export const DeleteAiCredentialResponseSchema = z.object({ success: z.literal(true) })
export const AiCapabilitySettingResponseSchema = z.object({ item: AiCapabilitySettingSchema })

export type AiCapability = z.infer<typeof AiCapabilitySchema>
export type CredentialSource = z.infer<typeof CredentialSourceSchema>
export type BillingMode = z.infer<typeof BillingModeSchema>
export type AiCredentialProvider = z.infer<typeof AiCredentialProviderSchema>
export type AiCredentialState = z.infer<typeof AiCredentialStateSchema>
export type AiCredentialVerificationStatus = z.infer<typeof AiCredentialVerificationStatusSchema>
export type AiCredentialVersionInput = z.infer<typeof AiCredentialVersionInputSchema>
export type AiCredentialVersionUpdate = z.infer<typeof AiCredentialVersionUpdateSchema>
export type AiCredentialPublicProviderConfig = z.infer<typeof AiCredentialPublicProviderConfigSchema>
export type CreateAiCredential = z.infer<typeof CreateAiCredentialSchema>
export type UpdateAiCredential = z.infer<typeof UpdateAiCredentialSchema>
/** What a caller may send: defaults (the vendor's own upstream, an empty model list) filled in on parse. */
export type CreateAiCredentialInput = z.input<typeof CreateAiCredentialSchema>
export type UpdateAiCredentialInput = z.input<typeof UpdateAiCredentialSchema>
export type AiCredential = z.infer<typeof AiCredentialSchema>
export type AiCapabilitySelection = z.infer<typeof AiCapabilitySelectionSchema>
export type AiCapabilitySetting = z.infer<typeof AiCapabilitySettingSchema>
export type UpdateAiCapabilitySetting = z.infer<typeof UpdateAiCapabilitySettingSchema>
export type RetireAiCredential = z.infer<typeof RetireAiCredentialSchema>
export type RevokeAiCredential = z.infer<typeof RevokeAiCredentialSchema>
export type VerifyAiCredentialResponse = z.infer<typeof VerifyAiCredentialResponseSchema>
export type AiCredentialResponse = z.infer<typeof AiCredentialResponseSchema>
export type DeleteAiCredentialResponse = z.infer<typeof DeleteAiCredentialResponseSchema>
export type AiCapabilitySettingResponse = z.infer<typeof AiCapabilitySettingResponseSchema>
export type CreateAiCredentialBundle = z.infer<typeof CreateAiCredentialBundleSchema>
export type CreateAiCredentialBundleInput = z.input<typeof CreateAiCredentialBundleSchema>
export type UpdateAiCredentialBundle = z.infer<typeof UpdateAiCredentialBundleSchema>
export type AiCredentialBundleLlm = z.infer<typeof AiCredentialBundleLlmSchema>
export type DiscoverUpstreamModels = z.infer<typeof DiscoverUpstreamModelsSchema>
