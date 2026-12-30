import { DetectedModelCapabilitySchema, ModelEndpointLimitsSchema, ModelExecutionLimitsSchema, ModelRequestLimitsSchema, QualityReviewSettingsSchema } from '../../schemas/model-call'
export { defaultModelExecutionLimits, ModelExecutionLimitsSchema } from '../../schemas/model-call'
export { defaultModelRequestLimits, defaultQualityReviewSettings, QualityReviewSettingsSchema, type QualityReviewSettings } from '../../schemas/model-call'
import { z } from 'zod'
import { ChannelHealthViewSchema, ChannelTrafficSchema, DEFAULT_ROUTE_WEIGHT, RouteWeightSchema } from '../../schemas/ai-routing'
import {
  AiUpstreamSchema,
  bundleShape,
  BundleUsesSchema,
  checkBundleSites,
  SiteUrlsSchema,
} from '../../schemas/ai-upstreams'
import { ProviderEndpointsSchema } from '../../schemas/provider-endpoints'
import { LanguageModelPreferencesSchema } from '../language-models/language-models.schemas'

export const SystemProviderSchema = z.enum(['google', 'volcengine', 'openai', 'llm'])
/** The media capabilities each system provider serves; `llm` serves only itself. */
export const systemProviderCapabilities = {
  google: ['image', 'video'],
  volcengine: ['image', 'video'],
  openai: ['image'],
  llm: ['llm'],
} as const satisfies Record<z.infer<typeof SystemProviderSchema>, readonly ('image' | 'video' | 'llm')[]>
export const MediaSystemProviderSchema = SystemProviderSchema.exclude(['llm'])
export const isMediaSystemProvider = (provider: string): provider is z.infer<typeof MediaSystemProviderSchema> =>
  MediaSystemProviderSchema.safeParse(provider).success
const modelId = z.string().trim().min(1).max(300)
const modelMap = z.record(modelId, modelId).refine(value => Object.keys(value).length <= 64)
const secret = z.string().trim().min(8).max(2048)
/** Parsed defensively: zod still runs a refinement after `z.url()` rejects, so a bare `new URL` here throws on ''. */
const isPlainHttpEndpoint = (value: string): boolean => {
  let url: URL
  try { url = new URL(value) } catch { return false }
  return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash
}
const endpoint = z.url().max(2000).refine(isPlainHttpEndpoint).or(z.literal(''))
/**
 * How the platform offers one provider, independent of how it reaches it: which models are on,
 * the request timeout and, for the language service, the model tiers and limits. Endpoints and
 * keys live on the provider's channels.
 */
export const SystemProviderConfigSchema = z.object({
  chatModel: z.string().trim().max(300).default(''),
  mainModel: z.string().trim().max(300).default(''),
  fastModel: z.string().trim().max(300).default(''),
  judgeModel: z.string().trim().max(300).default(''),
  /** Defaults inherited by accounts without a preference; unset roles follow the platform tiers. */
  accountModelDefaults: LanguageModelPreferencesSchema.optional(),
  providerName: z.string().trim().min(1).max(80).default('platform'),
  structuredOutputMode: z.enum(['schema', 'json', 'text']).default('schema'),
  /** Up to 30 minutes: a relay that queues image work can take over ten minutes to answer. */
  timeoutMs: z.number().int().min(1000).max(1_800_000).default(120000),
  llmExecutionLimits: ModelExecutionLimitsSchema.optional(),
  llmRequestLimits: ModelRequestLimitsSchema.optional(),
  /** Language service only: the advisory review before the task finishes; defaults when unset. */
  qualityReview: QualityReviewSettingsSchema.optional(),
  imageModels: z.array(modelId).max(64).default([]),
  videoModels: z.array(modelId).max(64).default([]),
})
export const SystemProviderParamsSchema = z.object({ provider: SystemProviderSchema })
export const SaveSystemProviderSchema = z.object({
  expectedRevision: z.number().int().nonnegative(),
  config: SystemProviderConfigSchema,
})
export const ResetSystemProviderSchema = z.object({ expectedRevision: z.number().int().nonnegative() })

/**
 * One connection of a provider (平台连接): where its key comes from (the upstream / 渠道), an
 * address, a key, the models it serves and its share of traffic.
 */
export const PlatformChannelSchema = z.object({
  id: z.string().min(1).max(120),
  provider: SystemProviderSchema,
  /** Media connections only: the vendor or relay the key belongs to. Fixed once created. */
  upstream: AiUpstreamSchema.optional(),
  /** Set on the connections one all-in-one relay key opened together (蘑菇云); they are managed as one. */
  bundleId: z.string().min(1).max(120).optional(),
  name: z.string().min(1).max(80),
  /** The connection's own address; empty on the vendor's own API and on a relay at its known address. */
  baseUrl: z.string().max(2000),
  /** A relay with known sites: the addresses this connection changed, by site id. */
  siteUrls: SiteUrlsSchema.default({}),
  keyPreview: z.string(),
  /** Platform model ids it serves; empty serves every model of the provider. */
  models: z.array(modelId).max(64),
  modelAliases: modelMap,
  /** Per-operation addresses that replace the provider's paths; checked per provider on save. */
  endpoints: ProviderEndpointsSchema.default({}),
  weight: RouteWeightSchema,
  enabled: z.boolean(),
  position: z.number().int().nonnegative(),
  /** `env` channels are read-only stand-ins until the first channel is saved. */
  origin: z.enum(['database', 'env']),
  revision: z.number().int().nonnegative(),
  health: ChannelHealthViewSchema,
  traffic: ChannelTrafficSchema,
  lastErrorCode: z.string().max(160).optional(),
  lastErrorAt: z.string().datetime().optional(),
  lastSuccessAt: z.string().datetime().optional(),
  updatedAt: z.string().datetime().optional(),
  /** Language channels: the model's capacity as configured; empty learns it from the upstream. */
  limits: ModelEndpointLimitsSchema.default({}),
  detected: z.array(DetectedModelCapabilitySchema).max(64).default([]),
})
const channelName = z.string().trim().min(1).max(80)
export const CreatePlatformChannelSchema = z.object({
  /** Media only; the vendor's own API when omitted. */
  upstream: AiUpstreamSchema.optional(),
  name: channelName,
  apiKey: secret,
  baseUrl: endpoint.default(''),
  siteUrls: SiteUrlsSchema.default({}),
  models: z.array(modelId).max(64).default([]),
  modelAliases: modelMap.default({}),
  endpoints: ProviderEndpointsSchema.default({}),
  weight: RouteWeightSchema.default(DEFAULT_ROUTE_WEIGHT),
  enabled: z.boolean().default(true),
  limits: ModelEndpointLimitsSchema.default({}),
})
/** Omitted fields keep their value; an omitted key keeps the stored secret. The upstream never changes. */
export const UpdatePlatformChannelSchema = z.object({
  expectedRevision: z.number().int().nonnegative(),
  name: channelName.optional(),
  apiKey: secret.optional(),
  baseUrl: endpoint.optional(),
  siteUrls: SiteUrlsSchema.optional(),
  models: z.array(modelId).max(64).optional(),
  modelAliases: modelMap.optional(),
  endpoints: ProviderEndpointsSchema.optional(),
  weight: RouteWeightSchema.optional(),
  enabled: z.boolean().optional(),
  position: z.number().int().nonnegative().max(10_000).optional(),
  limits: ModelEndpointLimitsSchema.optional(),
  resetDetected: z.literal(true).optional(),
})
export const PlatformChannelParamsSchema = z.object({ channelId: z.string().min(1).max(120) })

/**
 * The language connection of a platform bundle: its address only. Model names come from the catalogue.
 */
export const PlatformBundleLlmSchema = z.object({
  baseUrl: endpoint.optional(),
})

/**
 * One all-in-one relay key (蘑菇云) opening a platform connection per chosen use and model family,
 * all with this key.
 */
export const CreatePlatformBundleSchema = z.object({
  ...bundleShape(secret),
  name: channelName.optional(),
  llm: PlatformBundleLlmSchema.optional(),
  weight: RouteWeightSchema.default(DEFAULT_ROUTE_WEIGHT),
}).superRefine(checkBundleSites)

/** Changes to a platform bundle; omitted fields stay and an omitted key keeps the saved one. A use left out is removed. */
export const UpdatePlatformBundleSchema = z.object({
  name: channelName.optional(),
  apiKey: secret.optional(),
  uses: BundleUsesSchema.optional(),
  siteUrls: SiteUrlsSchema.optional(),
  llm: PlatformBundleLlmSchema.optional(),
  enabled: z.boolean().optional(),
})
export const PlatformBundleParamsSchema = z.object({ bundleId: z.string().min(1).max(120) })

/** The models a relay lists for a key, to map the platform's language models onto. */
export const DiscoverPlatformUpstreamModelsSchema = z.object({
  upstream: AiUpstreamSchema,
  /** A key typed in the form, or none to use the bundle's saved one. */
  apiKey: secret.optional(),
  bundleId: z.string().min(1).max(120).optional(),
  baseUrl: endpoint.optional(),
})
export const DiscoverPlatformUpstreamModelsResponseSchema = z.object({ models: z.array(modelId).max(500), errorCode: z.string().max(160).optional() })
export const DeletePlatformChannelSchema = z.object({ expectedRevision: z.number().int().nonnegative() })
export const TestPlatformChannelResponseSchema = z.object({
  ok: z.boolean(),
  /** A stable diagnostic code when the test failed; see the account connection test. */
  errorCode: z.string().max(160).optional(),
  discoveredModels: z.array(modelId).max(200).default([]),
  latencyMs: z.number().int().nonnegative().optional(),
})

/**
 * One model's split across the channels that serve it. `custom` is false while the model follows
 * the channels' own weights; `weights` is always the effective split.
 */
export const PlatformModelRouteSchema = z.object({
  model: modelId,
  capability: z.enum(['image', 'video', 'llm']),
  custom: z.boolean(),
  weights: z.record(z.string(), RouteWeightSchema),
})
export const SavePlatformModelRouteSchema = z.object({
  model: modelId,
  /** `null` returns the model to the channels' default weights. */
  weights: z.record(z.string().min(1).max(120), RouteWeightSchema).nullable(),
})

export const SystemProviderViewSchema = z.object({
  provider: SystemProviderSchema,
  source: z.enum(['env', 'database']),
  revision: z.number().int().nonnegative(),
  config: SystemProviderConfigSchema,
  updatedAt: z.string().datetime().optional(),
  channels: z.array(PlatformChannelSchema),
  routes: z.array(PlatformModelRouteSchema),
})
export const SystemSettingsOverviewSchema = z.object({
  encryptionAvailable: z.boolean(),
  items: z.array(SystemProviderViewSchema),
  /** How far the traffic numbers reach: every replica (Redis) or only the one that answered. */
  traffic: z.object({ scope: z.enum(['cluster', 'replica']), windowMinutes: z.number().int().positive() }),
})
export type SystemProvider = z.infer<typeof SystemProviderSchema>
export type SystemProviderConfig = z.infer<typeof SystemProviderConfigSchema>
export type SaveSystemProvider = z.infer<typeof SaveSystemProviderSchema>
export type SystemProviderView = z.infer<typeof SystemProviderViewSchema>
export type SystemSettingsOverview = z.infer<typeof SystemSettingsOverviewSchema>
export type PlatformChannel = z.infer<typeof PlatformChannelSchema>
export type CreatePlatformChannel = z.input<typeof CreatePlatformChannelSchema>
export type UpdatePlatformChannel = z.input<typeof UpdatePlatformChannelSchema>
export type PlatformModelRoute = z.infer<typeof PlatformModelRouteSchema>
export type SavePlatformModelRoute = z.input<typeof SavePlatformModelRouteSchema>
export type TestPlatformChannelResponse = z.infer<typeof TestPlatformChannelResponseSchema>
export type CreatePlatformBundle = z.input<typeof CreatePlatformBundleSchema>
export type UpdatePlatformBundle = z.input<typeof UpdatePlatformBundleSchema>
export type DiscoverPlatformUpstreamModels = z.input<typeof DiscoverPlatformUpstreamModelsSchema>

export const SystemModelOptionSchema = z.object({
  provider: SystemProviderSchema,
  capability: z.enum(['image', 'video', 'llm']),
  modelId,
  label: z.string().trim().min(1).max(120),
  origin: z.enum(['builtin', 'custom']),
})
export const AddSystemModelSchema = SystemModelOptionSchema.omit({ origin: true }).refine(
  value => (systemProviderCapabilities[value.provider] as readonly string[]).includes(value.capability),
  { path: ['capability'], message: 'The capability does not match this provider.' },
)
export const SystemModelOptionsSchema = z.object({ items: z.array(SystemModelOptionSchema) })
export type SystemModelOption = z.infer<typeof SystemModelOptionSchema>
export type AddSystemModel = z.infer<typeof AddSystemModelSchema>
export type SystemModelOptions = z.infer<typeof SystemModelOptionsSchema>
