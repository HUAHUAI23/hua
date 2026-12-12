import { z } from 'zod'
import { ViewingDetailSchema } from '../media/viewing-detail'

const modelParamsSchema = z.record(z.string(), z.unknown()).default({})

export const ImageGenerationDefaultsSchema = z.object({
  providerName: z.string().trim().min(1).max(120),
  model: z.string().trim().min(1).max(200),
  aspectRatio: z.string().trim().min(1).max(40).optional(),
  resolution: z.string().trim().min(1).max(80).optional(),
  size: z.string().trim().min(1).max(80).optional(),
  params: modelParamsSchema,
})

export const VideoGenerationDefaultsSchema = z.object({
  providerName: z.string().trim().min(1).max(120),
  model: z.string().trim().min(1).max(200),
  aspectRatio: z.string().trim().min(1).max(40).optional(),
  resolution: z.string().trim().min(1).max(80),
  defaultDurationSeconds: z.number().int().positive().max(120),
  /** Whether supported video models should generate synchronized audio by default. */
  generateAudio: z.boolean().optional(),
  characterImageFallback: z.boolean().default(false),
  params: modelParamsSchema,
}).transform((value) => {
  const params = { ...value.params }
  delete params.generateAudio
  return { ...value, params }
})

export const GenerationProfileSchema = z.object({
  id: z.string().min(1).optional(),
  accountId: z.string().min(1).optional(),
  projectId: z.string().min(1).optional(),
  imageDefaults: ImageGenerationDefaultsSchema,
  videoDefaults: VideoGenerationDefaultsSchema,
  /** Real-person mode as resolved for the scope asked about: canvas, then project, otherwise off (absent). */
  realPersonMode: z.boolean().optional(),
  /** Shot continuity as resolved for the scope asked about: canvas, then project, otherwise on. */
  shotContinuity: z.boolean().optional(),
  /** AI quality review as resolved for the scope asked about: canvas, then project, otherwise the platform's switch. */
  qualityReview: z.boolean().optional(),
  createdAt: z.string().datetime().optional(),
  updatedAt: z.string().datetime().optional(),
})

/** The account-wide defaults — the fallback every project and canvas inherits. */
export const UpsertGenerationProfileRequestSchema = z.object({
  imageDefaults: ImageGenerationDefaultsSchema.optional(),
  videoDefaults: VideoGenerationDefaultsSchema.optional(),
}).refine(value => value.imageDefaults !== undefined || value.videoDefaults !== undefined, { message: 'Choose at least one generation default to update.' })

/**
 * Which defaults to resolve. A canvas resolves through its own layer, then
 * its project's, then the account's; `workflowId` alone is enough because
 * the canvas's project is looked up from its membership.
 */
export const GenerationProfileQuerySchema = z.object({
  projectId: z.string().min(1).optional(),
  workflowId: z.string().min(1).optional(),
})

export const GenerationProfileResponseSchema = z.object({
  item: GenerationProfileSchema,
})

/** Where a resolved default came from, nearest first. */
export const GenerationDefaultsSourceSchema = z.enum(['workflow', 'project', 'account', 'platform'])

export const GenerationProfileScopeSchema = z.object({
  type: z.enum(['project', 'workflow']),
  id: z.string().min(1),
})

/**
 * A project's or canvas's own override. Each kind is independent: `null`
 * means "inherit", so a canvas can pin its video model and keep following
 * the project for images.
 */
export const GenerationProfileLayerSchema = z.object({
  scope: GenerationProfileScopeSchema,
  imageDefaults: ImageGenerationDefaultsSchema.nullable(),
  videoDefaults: VideoGenerationDefaultsSchema.nullable(),
  /**
   * 真人模式: video tasks in this scope must send media registered with their upstream
   * (docs/design/media-review). `null` follows the project; nothing set anywhere is off.
   */
  realPersonMode: z.boolean().nullable().default(null),
  /**
   * 镜头接续: a storyboard unit may continue an earlier one from its last frame
   * (docs/design/agent-plaza/36). `null` follows the project; nothing set anywhere is on.
   */
  shotContinuity: z.boolean().nullable().default(null),
  /**
   * AI 质检: results generated in this scope are reviewed automatically after they are written.
   * `null` follows the project; nothing set anywhere follows the platform's switch.
   */
  qualityReview: z.boolean().nullable().default(null),
  updatedAt: z.string().datetime().optional(),
})

/** What the layer would get if it set nothing — what "inherit" shows. */
export const InheritedGenerationDefaultsSchema = z.object({
  imageDefaults: ImageGenerationDefaultsSchema,
  imageSource: GenerationDefaultsSourceSchema,
  videoDefaults: VideoGenerationDefaultsSchema,
  videoSource: GenerationDefaultsSourceSchema,
  realPersonMode: z.boolean().default(false),
  /** `platform` when no layer above sets it, which means off. */
  realPersonSource: GenerationDefaultsSourceSchema.default('platform'),
  shotContinuity: z.boolean().default(true),
  /** `platform` when no layer above sets it, which means on. */
  shotContinuitySource: GenerationDefaultsSourceSchema.default('platform'),
  qualityReview: z.boolean().default(true),
  /** `platform` when no layer above sets it, which means the platform's switch. */
  qualityReviewSource: GenerationDefaultsSourceSchema.default('platform'),
  /** False while the platform has AI quality review switched off: no layer can turn it on. */
  qualityReviewAvailable: z.boolean().default(true),
})

export const GenerationProfileLayerQuerySchema = z.object({
  scopeType: GenerationProfileScopeSchema.shape.type,
  scopeId: z.string().min(1),
})

export const UpsertGenerationProfileLayerRequestSchema = z.object({
  scope: GenerationProfileScopeSchema,
  imageDefaults: ImageGenerationDefaultsSchema.nullable(),
  videoDefaults: VideoGenerationDefaultsSchema.nullable(),
  /** Absent keeps what the layer has, so a caller that only edits models cannot switch it off. */
  realPersonMode: z.boolean().nullable().optional(),
  /** Absent keeps what the layer has. */
  shotContinuity: z.boolean().nullable().optional(),
  /** Absent keeps what the layer has. */
  qualityReview: z.boolean().nullable().optional(),
})

/**
 * Generation settings chosen when an agent session starts, for the canvas it works on. Every part
 * is optional: what is left out follows the account's defaults, as a new canvas does.
 */
export const AgentGenerationSetupSchema = z.object({
  imageDefaults: ImageGenerationDefaultsSchema.nullable().optional(),
  videoDefaults: VideoGenerationDefaultsSchema.nullable().optional(),
  realPersonMode: z.boolean().nullable().optional(),
  shotContinuity: z.boolean().nullable().optional(),
  editing: z.enum(['simple', 'advanced']).optional(),
  reviewRounds: z.number().int().min(0).max(100).optional(),
  viewing: ViewingDetailSchema.optional(),
})
export type AgentGenerationSetup = z.infer<typeof AgentGenerationSetupSchema>

export const GenerationProfileLayerResponseSchema = z.object({
  item: GenerationProfileLayerSchema,
  inherited: InheritedGenerationDefaultsSchema,
})

export const getDefaultGenerationProfile = (): GenerationProfile => GenerationProfileSchema.parse({
  imageDefaults: {
    providerName: 'volcengine',
    model: 'doubao-seedream-5-0-pro-260628',
    size: '2K',
    params: {
      count: 1,
      size: '2K',
    },
  },
  videoDefaults: {
    providerName: 'volcengine',
    model: 'doubao-seedance-2-0-260128',
    aspectRatio: '16:9',
    resolution: '720p',
    defaultDurationSeconds: 5,
    generateAudio: true,
    characterImageFallback: false,
    params: {
      durationSeconds: 5,
      ratio: '16:9',
      resolution: '720p',
    },
  },
})

export type GenerationDefaultsSource = z.infer<typeof GenerationDefaultsSourceSchema>
export type GenerationProfile = z.infer<typeof GenerationProfileSchema>
export type GenerationProfileLayer = z.infer<typeof GenerationProfileLayerSchema>
export type GenerationProfileLayerQuery = z.infer<typeof GenerationProfileLayerQuerySchema>
export type GenerationProfileLayerResponse = z.infer<typeof GenerationProfileLayerResponseSchema>
export type GenerationProfileScope = z.infer<typeof GenerationProfileScopeSchema>
export type InheritedGenerationDefaults = z.infer<typeof InheritedGenerationDefaultsSchema>
export type UpsertGenerationProfileLayerRequest = z.infer<typeof UpsertGenerationProfileLayerRequestSchema>
export type GenerationProfileQuery = z.infer<typeof GenerationProfileQuerySchema>
export type GenerationProfileResponse = z.infer<typeof GenerationProfileResponseSchema>
export type ImageGenerationDefaults = z.infer<typeof ImageGenerationDefaultsSchema>
export type UpsertGenerationProfileRequest = z.infer<typeof UpsertGenerationProfileRequestSchema>
export type VideoGenerationDefaults = z.infer<typeof VideoGenerationDefaultsSchema>
