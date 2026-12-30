/** Volcengine Ark Seedance video generation ModelSpecs (1.5 Pro, 2.0, 2.0 Fast, 2.0 mini, 2.5, 2.5 Flash). */

import type { ModelKey } from '@hua/contracts'
import {
  GenerationError,
  type MediaInput,
  type ModelCapabilities,
  type ModelFrameSelector,
  type ModelParamField,
  type ModelSpec,
  type ParsedTaskConfig,
  type PrepareConfigInput,
  type PricingInput,
  type TaskConfig,
} from '@hua/generation'
import { z } from 'zod'
import { filterFrameSelector, frameOptions, splitFrameSelector } from '@hua/model-catalog'
import {
  VOLCENGINE_ARK_FORMAT,
  VolcengineMediaInputSchema,
  assertMediaCount,
  createVolcenginePricingProfile,
  normalizeMediaInput,
  volcengineModelKey,
} from './shared.ts'

const PROMPT_MAX_LENGTH = 32_000
const promptSchema = z.string().trim().min(1).max(PROMPT_MAX_LENGTH)

/** Canonical model identifier for Seedance 2.0. */
export const VOLCENGINE_SEEDANCE_2_0_MODEL = 'doubao-seedance-2-0-260128'
/** Canonical model identifier for Seedance 2.0 Fast. */
export const VOLCENGINE_SEEDANCE_2_0_FAST_MODEL = 'doubao-seedance-2-0-fast-260128'
/** Canonical model identifier for Seedance 1.5 Pro. */
export const VOLCENGINE_SEEDANCE_1_5_PRO_MODEL = 'doubao-seedance-1-5-pro-251215'
/** Canonical model identifier for Seedance 2.0 mini. */
export const VOLCENGINE_SEEDANCE_2_0_MINI_MODEL = 'doubao-seedance-2-0-mini-260615'
/** Canonical model identifier for Seedance 2.5. */
export const VOLCENGINE_SEEDANCE_2_5_MODEL = 'doubao-seedance-2-5-260628'
/** Canonical model identifier for Seedance 2.5 Flash. */
export const VOLCENGINE_SEEDANCE_2_5_FLASH_MODEL = 'doubao-seedance-2-5-flash-261115'

/** Supported aspect ratio options for Volcengine Ark video models. */
export const VOLCENGINE_VIDEO_RATIOS = ['16:9', '4:3', '1:1', '3:4', '9:16', '21:9', 'adaptive'] as const
/** Supported video resolution tiers across Volcengine Ark video models. */
export const VOLCENGINE_VIDEO_RESOLUTIONS = ['480p', '720p', '1080p'] as const
/** Supported service tiers for Seedance models that expose tiered scheduling. */
export const VOLCENGINE_VIDEO_SERVICE_TIERS = ['default', 'flex'] as const
/** Supported omni-reference task modes for Seedance 2.5 / 2.5 Flash. */
export const VOLCENGINE_SEEDANCE_2_5_TASK_TYPES = ['auto', 'reference', 'edit', 'extend'] as const
/** Supported container output formats for Seedance 2.5 / 2.5 Flash. */
export const VOLCENGINE_SEEDANCE_2_5_OUTPUT_FORMATS = ['mp4', 'mov'] as const
/** Allowed discrete durations (including smart duration -1) for Seedance 2.0 mini. */
export const VOLCENGINE_SEEDANCE_2_0_MINI_DURATIONS: readonly number[] = [
  -1,
  ...Array.from({ length: 12 }, (_, index) => index + 4),
]
/** Allowed discrete durations (including smart duration -1) for Seedance 2.5 / 2.5 Flash. */
export const VOLCENGINE_SEEDANCE_2_5_DURATIONS: readonly number[] = [
  -1,
  ...Array.from({ length: 27 }, (_, index) => index + 4),
]

/** Base split frame selector for Volcengine Ark video models. */
export const VOLCENGINE_VIDEO_FRAME: ModelFrameSelector = splitFrameSelector({
  ratioKey: 'ratio',
  ratios: VOLCENGINE_VIDEO_RATIOS,
  resolutionKey: 'resolution',
  resolutions: VOLCENGINE_VIDEO_RESOLUTIONS,
})

const VOLCENGINE_VIDEO_720P_RESOLUTIONS = ['480p', '720p'] as const
const VOLCENGINE_VIDEO_720P_FRAME: ModelFrameSelector = filterFrameSelector(VOLCENGINE_VIDEO_FRAME, {
  resolutions: VOLCENGINE_VIDEO_720P_RESOLUTIONS,
})

/** Structured media slots persisted inside a Seedance task config. */
export interface VolcengineSeedanceMedia {
  readonly firstFrame?: MediaInput
  readonly lastFrame?: MediaInput
  readonly referenceImages: readonly MediaInput[]
  readonly referenceVideos: readonly MediaInput[]
  readonly referenceAudios: readonly MediaInput[]
}

/** Persisted and caller-ready task config shape for Seedance video models. */
export interface VolcengineSeedanceConfig<TParams extends Readonly<Record<string, unknown>>> {
  readonly model: ModelKey
  readonly params: TParams
  readonly media: VolcengineSeedanceMedia
}

const seedanceRawConfigSchema = z.strictObject({
  model: z.string().min(1),
  params: z.record(z.string(), z.unknown()),
  media: z.strictObject({
    firstFrame: VolcengineMediaInputSchema.optional(),
    lastFrame: VolcengineMediaInputSchema.optional(),
    referenceImages: z.array(VolcengineMediaInputSchema),
    referenceVideos: z.array(VolcengineMediaInputSchema),
    referenceAudios: z.array(VolcengineMediaInputSchema),
  }),
})

function partitionSeedanceMedia(label: string, media: readonly MediaInput[]): VolcengineSeedanceMedia {
  let firstFrame: MediaInput | undefined
  let lastFrame: MediaInput | undefined
  const referenceImages: MediaInput[] = []
  const referenceVideos: MediaInput[] = []
  const referenceAudios: MediaInput[] = []

  for (const raw of media) {
    const item = normalizeMediaInput(VolcengineMediaInputSchema.parse(raw))
    if (item.role === 'first_frame') {
      if (item.kind !== 'image') {
        throw new GenerationError(`${label} firstFrame must be an image.`, 'HUA_GEN_UNSUPPORTED')
      }
      if (firstFrame !== undefined) {
        throw new GenerationError(`${label} supports at most 1 firstFrame image.`, 'HUA_GEN_UNSUPPORTED')
      }
      firstFrame = item
      continue
    }
    if (item.role === 'last_frame') {
      if (item.kind !== 'image') {
        throw new GenerationError(`${label} lastFrame must be an image.`, 'HUA_GEN_UNSUPPORTED')
      }
      if (lastFrame !== undefined) {
        throw new GenerationError(`${label} supports at most 1 lastFrame image.`, 'HUA_GEN_UNSUPPORTED')
      }
      lastFrame = item
      continue
    }
    if (item.role === 'reference') {
      if (item.kind === 'image') referenceImages.push(item)
      else if (item.kind === 'video') referenceVideos.push(item)
      else referenceAudios.push(item)
      continue
    }
    throw new GenerationError(
      `${label} does not support generic input media; specify first_frame, last_frame, or reference role.`,
      'HUA_GEN_UNSUPPORTED',
    )
  }

  return {
    ...(firstFrame === undefined ? {} : { firstFrame }),
    ...(lastFrame === undefined ? {} : { lastFrame }),
    referenceImages,
    referenceVideos,
    referenceAudios,
  }
}

function collectSeedanceMedia(media: VolcengineSeedanceMedia): readonly MediaInput[] {
  return [
    ...(media.firstFrame === undefined ? [] : [media.firstFrame]),
    ...(media.lastFrame === undefined ? [] : [media.lastFrame]),
    ...media.referenceImages,
    ...media.referenceVideos,
    ...media.referenceAudios,
  ]
}

function validateKnownDurations(modelLabel: string, inputs: readonly MediaInput[], slotLabel: string, min = 2): number {
  let total = 0
  for (const input of inputs) {
    const duration = input.metadata?.durationSeconds
    if (duration === undefined) continue
    if (!Number.isFinite(duration) || duration < min || duration > 30) {
      throw new GenerationError(`${modelLabel} ${slotLabel} duration must be ${min}-30 seconds.`, 'HUA_GEN_INVALID_CONFIG')
    }
    total += duration
  }
  if (total > 30) {
    throw new GenerationError(`${modelLabel} ${slotLabel} total duration must not exceed 30 seconds.`, 'HUA_GEN_INVALID_CONFIG')
  }
  return total
}

function assertExclusiveFrameConstraints(
  modelLabel: string,
  media: VolcengineSeedanceMedia,
  ratio: string,
): void {
  const references = media.referenceImages.length + media.referenceVideos.length + media.referenceAudios.length
  if (media.lastFrame !== undefined && media.firstFrame === undefined) {
    throw new GenerationError(`${modelLabel} lastFrame requires firstFrame.`, 'HUA_GEN_INVALID_CONFIG')
  }
  if (media.firstFrame !== undefined) {
    if (references > 0) {
      throw new GenerationError(`${modelLabel} first/last frames cannot be mixed with reference media.`, 'HUA_GEN_UNSUPPORTED')
    }
    if (ratio !== 'adaptive') {
      throw new GenerationError(`${modelLabel} first/last frames require adaptive ratio.`, 'HUA_GEN_INVALID_CONFIG')
    }
  }
}

function assertPersistedSlotItem(
  label: string,
  slot: string,
  item: MediaInput,
  expectedKind: MediaInput['kind'],
  expectedRole: NonNullable<MediaInput['role']>,
): MediaInput {
  if (item.kind !== expectedKind || item.role !== expectedRole) {
    throw new GenerationError(
      `${label} persisted ${slot} entry must have kind "${expectedKind}" and role "${expectedRole}".`,
      'HUA_GEN_INVALID_CONFIG',
    )
  }
  return item
}

function parsePersistedSeedanceMedia(
  label: string,
  raw: z.output<typeof seedanceRawConfigSchema>['media'],
): VolcengineSeedanceMedia {
  const firstFrame = raw.firstFrame === undefined
    ? undefined
    : assertPersistedSlotItem(label, 'firstFrame', normalizeMediaInput(raw.firstFrame), 'image', 'first_frame')
  const lastFrame = raw.lastFrame === undefined
    ? undefined
    : assertPersistedSlotItem(label, 'lastFrame', normalizeMediaInput(raw.lastFrame), 'image', 'last_frame')
  const referenceImages = raw.referenceImages.map(item =>
    assertPersistedSlotItem(label, 'referenceImages', normalizeMediaInput(item), 'image', 'reference'),
  )
  const referenceVideos = raw.referenceVideos.map(item =>
    assertPersistedSlotItem(label, 'referenceVideos', normalizeMediaInput(item), 'video', 'reference'),
  )
  const referenceAudios = raw.referenceAudios.map(item =>
    assertPersistedSlotItem(label, 'referenceAudios', normalizeMediaInput(item), 'audio', 'reference'),
  )
  return {
    ...(firstFrame === undefined ? {} : { firstFrame }),
    ...(lastFrame === undefined ? {} : { lastFrame }),
    referenceImages,
    referenceVideos,
    referenceAudios,
  }
}

function buildSeedanceHandlers<TParams extends Readonly<Record<string, unknown>>>(
  expectedKey: ModelKey,
  label: string,
  paramsSchema: z.ZodType<TParams>,
  validateMediaForModel: (params: TParams, media: VolcengineSeedanceMedia) => void,
): {
  readonly prepareConfig: (input: PrepareConfigInput) => TaskConfig
  readonly parseConfig: (config: TaskConfig) => ParsedTaskConfig
  readonly parseTyped: (config: TaskConfig) => VolcengineSeedanceConfig<TParams>
} {
  const build = (rawParams: Readonly<Record<string, unknown>>, rawMedia: readonly MediaInput[]): VolcengineSeedanceConfig<TParams> => {
    const params = paramsSchema.parse(rawParams)
    const media = partitionSeedanceMedia(label, rawMedia)
    validateMediaForModel(params, media)
    return { model: expectedKey, params, media }
  }
  const parseTyped = (config: TaskConfig): VolcengineSeedanceConfig<TParams> => {
    const parsed = seedanceRawConfigSchema.parse(config)
    if (parsed.model !== String(expectedKey)) {
      throw new GenerationError(`Task config does not match ${String(expectedKey)}.`, 'HUA_GEN_INVALID_CONFIG')
    }
    const params = paramsSchema.parse(parsed.params)
    const media = parsePersistedSeedanceMedia(label, parsed.media)
    validateMediaForModel(params, media)
    return { model: expectedKey, params, media }
  }
  return {
    prepareConfig(input: PrepareConfigInput): TaskConfig {
      const built = build(input.params, input.media)
      return { model: built.model, params: built.params, media: built.media }
    },
    parseConfig(config: TaskConfig): ParsedTaskConfig {
      const built = parseTyped(config)
      return { model: built.model, params: built.params, media: built.media }
    },
    parseTyped,
  }
}

interface ClassicSeedanceProfile {
  readonly displayName: string
  readonly description: string
  readonly audios: number
  readonly cameraFixed: boolean
  readonly duration: { readonly min: number; readonly max: number }
  readonly images: number
  readonly referenceImages: number
  readonly serviceTier: boolean
  readonly supports1080p: boolean
  readonly videos: number
  readonly webSearch: boolean
  readonly unitFenByTier: Readonly<Record<string, number>>
}

const classicSeedanceProfiles = new Map<string, ClassicSeedanceProfile>([
  [VOLCENGINE_SEEDANCE_2_0_MODEL, {
    displayName: 'Seedance 2.0',
    description: 'Volcengine Ark Seedance 2.0 asynchronous video generation model.',
    audios: 3,
    cameraFixed: false,
    duration: { min: 4, max: 15 },
    images: 9,
    referenceImages: 9,
    serviceTier: false,
    supports1080p: true,
    videos: 3,
    webSearch: true,
    unitFenByTier: { 'resolution:480p': 50, 'resolution:720p': 50, 'resolution:1080p': 80 },
  }],
  [VOLCENGINE_SEEDANCE_2_0_FAST_MODEL, {
    displayName: 'Seedance 2.0 Fast',
    description: 'Volcengine Ark Seedance 2.0 Fast asynchronous video generation model.',
    audios: 3,
    cameraFixed: false,
    duration: { min: 4, max: 15 },
    images: 9,
    referenceImages: 9,
    serviceTier: false,
    supports1080p: false,
    videos: 3,
    webSearch: true,
    unitFenByTier: { 'resolution:480p': 40, 'resolution:720p': 40 },
  }],
  [VOLCENGINE_SEEDANCE_1_5_PRO_MODEL, {
    displayName: 'Seedance 1.5 Pro',
    description: 'Volcengine Ark Seedance 1.5 Pro first/last-frame video generation model.',
    audios: 0,
    cameraFixed: true,
    duration: { min: 4, max: 12 },
    images: 2,
    referenceImages: 0,
    serviceTier: true,
    supports1080p: true,
    videos: 0,
    webSearch: false,
    unitFenByTier: { 'resolution:480p': 70, 'resolution:720p': 70, 'resolution:1080p': 100 },
  }],
])

/** Base parameter schema shared by Seedance 1.5 Pro, 2.0, and 2.0 Fast. */
export const VolcengineSeedanceParamsSchema = z.strictObject({
  prompt: promptSchema,
  cameraFixed: z.boolean().optional(),
  durationSeconds: z.union([z.literal(-1), z.number().int().min(4).max(15)]).default(5),
  generateAudio: z.boolean().default(true),
  ratio: z.enum(VOLCENGINE_VIDEO_RATIOS).default('16:9'),
  resolution: z.enum(VOLCENGINE_VIDEO_RESOLUTIONS).default('720p'),
  returnLastFrame: z.boolean().default(false),
  serviceTier: z.enum(VOLCENGINE_VIDEO_SERVICE_TIERS).optional(),
  webSearch: z.boolean().default(false),
})

/** Resolved parameters for Seedance 1.5 Pro, 2.0, and 2.0 Fast. */
export type VolcengineSeedanceParams = z.output<typeof VolcengineSeedanceParamsSchema>

function createClassicSeedanceParamsSchema(model: string, profile: ClassicSeedanceProfile): z.ZodType<VolcengineSeedanceParams> {
  return VolcengineSeedanceParamsSchema.superRefine((params, ctx) => {
    const issue = (path: string, message: string) => { ctx.addIssue({ code: 'custom', path: [path], message }) }
    if (params.durationSeconds !== -1 && (params.durationSeconds < profile.duration.min || params.durationSeconds > profile.duration.max)) {
      issue('durationSeconds', `Volcengine Seedance model ${model} supports duration ${profile.duration.min}-${profile.duration.max} seconds.`)
    }
    if (params.resolution === '1080p' && !profile.supports1080p) {
      issue('resolution', `Volcengine Seedance model ${model} does not support 1080p.`)
    }
    if (params.serviceTier !== undefined && !profile.serviceTier) {
      issue('serviceTier', `Volcengine Seedance model ${model} does not support serviceTier.`)
    }
    if (params.webSearch && !profile.webSearch) {
      issue('webSearch', `Volcengine Seedance model ${model} does not support webSearch.`)
    }
    if (params.cameraFixed !== undefined && !profile.cameraFixed) {
      issue('cameraFixed', `Volcengine Seedance model ${model} does not support cameraFixed.`)
    }
  })
}

function durationChoices(values: readonly number[]) {
  return values.map(value => ({ label: value === -1 ? 'Auto' : `${value}s`, value: String(value) }))
}

function classicSeedanceFields(profile: ClassicSeedanceProfile): readonly ModelParamField[] {
  const resolutions = VOLCENGINE_VIDEO_RESOLUTIONS.filter(res => res !== '1080p' || profile.supports1080p)
  const fields: ModelParamField[] = [
    { key: 'durationSeconds', label: 'Duration', kind: 'select', section: 'basic', defaultValue: 5,
      options: durationChoices([-1, ...Array.from({ length: profile.duration.max - profile.duration.min + 1 }, (_, i) => profile.duration.min + i)]) },
    { key: 'ratio', label: 'Ratio', kind: 'select', section: 'basic', defaultValue: '16:9', options: frameOptions(VOLCENGINE_VIDEO_RATIOS) },
    { key: 'resolution', label: 'Resolution', kind: 'select', section: 'basic', defaultValue: '720p', options: frameOptions(resolutions) },
    { key: 'generateAudio', label: 'Generate audio', kind: 'boolean', section: 'advanced', defaultValue: true },
    { key: 'returnLastFrame', label: 'Return last frame', kind: 'boolean', section: 'advanced', defaultValue: false },
  ]
  if (profile.webSearch) {
    fields.push({ key: 'webSearch', label: 'Web search', kind: 'boolean', section: 'advanced', defaultValue: false })
  }
  if (profile.cameraFixed) {
    fields.push({ key: 'cameraFixed', label: 'Camera fixed', kind: 'boolean', section: 'advanced', defaultValue: false })
  }
  if (profile.serviceTier) {
    fields.push({ key: 'serviceTier', label: 'Service tier', kind: 'select', section: 'advanced', defaultValue: 'default', options: frameOptions(VOLCENGINE_VIDEO_SERVICE_TIERS) })
  }
  return fields
}

/**
 * Create a Volcengine Seedance 1.5 Pro / 2.0 / 2.0 Fast ModelSpec by canonical model id.
 * @param model - Canonical Seedance model id (`doubao-seedance-2-0-260128`, `doubao-seedance-2-0-fast-260128`, or `doubao-seedance-1-5-pro-251215`).
 * @returns Configured {@link ModelSpec} without performing network I/O.
 */
export function createVolcengineSeedanceSpec(model: string = VOLCENGINE_SEEDANCE_2_0_MODEL): ModelSpec {
  const profile = classicSeedanceProfiles.get(model)
  if (profile === undefined) {
    throw new GenerationError(`Unknown Volcengine Seedance model: ${model}`, 'HUA_GEN_MODEL_NOT_FOUND')
  }
  const key = volcengineModelKey('video', model)
  const paramsSchema = createClassicSeedanceParamsSchema(model, profile)
  const resolutions = VOLCENGINE_VIDEO_RESOLUTIONS.filter(res => res !== '1080p' || profile.supports1080p)
  const capabilities: ModelCapabilities = {
    outputKind: 'video', referenceVideoRequiresHttps: true,
    maxOutputs: 1,
    maxInputImages: profile.images,
    maxReferenceImages: profile.referenceImages,
    minInputImageWidth: 300,
    minInputImageHeight: 300,
    maxInputVideos: profile.videos,
    maxReferenceVideos: profile.videos,
    maxInputAudio: profile.audios,
    maxReferenceAudio: profile.audios,
    supportsFirstFrame: true,
    supportsLastFrame: true,
    supportsReferenceImages: profile.referenceImages > 0,
    supportsReferenceVideos: profile.videos > 0,
    supportsReferenceAudio: profile.audios > 0,
    supportsLastFrameOutput: true,
  }
  const handlers = buildSeedanceHandlers(key, `Volcengine ${profile.displayName}`, paramsSchema, (_params, media) => {
    const imageInputCount = media.referenceImages.length + (media.firstFrame === undefined ? 0 : 1) + (media.lastFrame === undefined ? 0 : 1)
    assertMediaCount(`${profile.displayName} image inputs`, imageInputCount, { max: profile.images })
    assertMediaCount(`${profile.displayName} referenceImages`, media.referenceImages.length, { max: profile.referenceImages })
    assertMediaCount(`${profile.displayName} referenceVideos`, media.referenceVideos.length, { max: profile.videos })
    assertMediaCount(`${profile.displayName} referenceAudios`, media.referenceAudios.length, { max: profile.audios })
  })

  return {
    key,
    kind: 'video',
    displayName: profile.displayName,
    description: profile.description,
    apiFormats: [VOLCENGINE_ARK_FORMAT],
    paramsSchema,
    capabilities,
    priceParams: ['resolution'],
    pricingProfile: createVolcenginePricingProfile({
      billingMetric: 'duration_second',
      metricKey: 'durationSeconds',
      unitFenByTier: profile.unitFenByTier,
    }),
    ui: {
      defaults: {
        durationSeconds: 5,
        generateAudio: true,
        ratio: '16:9',
        resolution: '720p',
        returnLastFrame: false,
        ...(profile.webSearch ? { webSearch: false } : {}),
      },
      frame: filterFrameSelector(VOLCENGINE_VIDEO_FRAME, { resolutions }),
      fields: classicSeedanceFields(profile),
    },
    prepareConfig: handlers.prepareConfig,
    parseConfig: handlers.parseConfig,
    getTaskMode: () => 'async',
    getPricingInput(config: ParsedTaskConfig): PricingInput {
      const parsed = handlers.parseTyped(config)
      return {
        pricingKey: `resolution:${parsed.params.resolution}`,
        billingMetric: 'duration_second',
        usageAmount: parsed.params.durationSeconds === -1 ? profile.duration.max : parsed.params.durationSeconds,
      }
    },
    collectInputResources(config: ParsedTaskConfig): readonly MediaInput[] {
      return collectSeedanceMedia(handlers.parseTyped(config).media)
    },
  }
}

/** ModelSpec for Seedance 2.0. */
export const volcengineSeedance20Spec: ModelSpec = createVolcengineSeedanceSpec(VOLCENGINE_SEEDANCE_2_0_MODEL)
/** ModelSpec for Seedance 2.0 Fast. */
export const volcengineSeedance20FastSpec: ModelSpec = createVolcengineSeedanceSpec(VOLCENGINE_SEEDANCE_2_0_FAST_MODEL)
/** ModelSpec for Seedance 1.5 Pro. */
export const volcengineSeedance15ProSpec: ModelSpec = createVolcengineSeedanceSpec(VOLCENGINE_SEEDANCE_1_5_PRO_MODEL)

/** Strict parameter schema for Seedance 2.0 mini. */
export const VolcengineSeedance20MiniParamsSchema = z.strictObject({
  prompt: promptSchema,
  durationSeconds: z.union([z.literal(-1), z.number().int().min(4).max(15)]).default(5),
  generateAudio: z.boolean().default(true),
  ratio: z.enum(VOLCENGINE_VIDEO_RATIOS).default('16:9'),
  resolution: z.enum(VOLCENGINE_VIDEO_720P_RESOLUTIONS).default('720p'),
  returnLastFrame: z.boolean().default(false),
  watermark: z.boolean().default(false),
  webSearch: z.boolean().default(false),
})

/** Resolved parameters for Seedance 2.0 mini. */
export type VolcengineSeedance20MiniParams = z.output<typeof VolcengineSeedance20MiniParamsSchema>

const seedance20MiniKey = volcengineModelKey('video', VOLCENGINE_SEEDANCE_2_0_MINI_MODEL)
const seedance20MiniHandlers = buildSeedanceHandlers(
  seedance20MiniKey,
  'Seedance 2.0 mini',
  VolcengineSeedance20MiniParamsSchema,
  (params, media) => {
    assertMediaCount('Seedance 2.0 mini referenceImages', media.referenceImages.length, { max: 9 })
    assertMediaCount('Seedance 2.0 mini referenceVideos', media.referenceVideos.length, { max: 3 })
    assertMediaCount('Seedance 2.0 mini referenceAudios', media.referenceAudios.length, { max: 3 })
    const imageCount = media.referenceImages.length + (media.firstFrame === undefined ? 0 : 1) + (media.lastFrame === undefined ? 0 : 1)
    assertMediaCount('Seedance 2.0 mini image inputs', imageCount, { max: 9 })
    const references = media.referenceImages.length + media.referenceVideos.length + media.referenceAudios.length
    assertMediaCount('Seedance 2.0 mini reference media', references, { max: 15 })
    assertExclusiveFrameConstraints('Seedance 2.0 mini', media, params.ratio)
    if (
      media.referenceAudios.length > 0
      && media.referenceImages.length + media.referenceVideos.length + (media.firstFrame === undefined ? 0 : 1) === 0
    ) {
      throw new GenerationError('Seedance 2.0 mini audio references require an image or video reference.', 'HUA_GEN_INVALID_CONFIG')
    }
  },
)

/** ModelSpec for Volcengine Ark Seedance 2.0 mini. */
export const volcengineSeedance20MiniSpec: ModelSpec = {
  key: seedance20MiniKey,
  kind: 'video',
  displayName: 'Seedance 2.0 mini',
  description: 'Volcengine Ark Seedance 2.0 mini asynchronous video generation model.',
  apiFormats: [VOLCENGINE_ARK_FORMAT],
  paramsSchema: VolcengineSeedance20MiniParamsSchema,
  capabilities: {
    outputKind: 'video', referenceVideoRequiresHttps: true, exclusiveFrameMode: true, adaptiveFirstFrame: true,
    maxOutputs: 1,
    audioNeedsVisualReference: true,
    maxInputImages: 9,
    maxReferenceImages: 9,
    minInputImageWidth: 300,
    minInputImageHeight: 300,
    maxInputVideos: 3,
    maxReferenceVideos: 3,
    maxInputAudio: 3,
    maxReferenceAudio: 3,
    supportsFirstFrame: true,
    supportsLastFrame: true,
    supportsReferenceImages: true,
    supportsReferenceVideos: true,
    supportsReferenceAudio: true,
    supportsLastFrameOutput: true,
  },
  priceParams: ['resolution'],
  pricingProfile: createVolcenginePricingProfile({
    billingMetric: 'duration_second',
    metricKey: 'durationSeconds',
    unitFenByTier: { 'resolution:480p': 40, 'resolution:720p': 40 },
  }),
  ui: {
    defaults: {
      durationSeconds: 5,
      generateAudio: true,
      ratio: '16:9',
      resolution: '720p',
      returnLastFrame: false,
      watermark: false,
      webSearch: false,
    },
    frame: VOLCENGINE_VIDEO_720P_FRAME,
    fields: [
      {
        key: 'durationSeconds',
        label: 'Duration',
        kind: 'select',
        section: 'basic',
        defaultValue: 5,
        options: durationChoices(VOLCENGINE_SEEDANCE_2_0_MINI_DURATIONS),
      },
      { key: 'ratio', label: 'Ratio', kind: 'select', section: 'basic', defaultValue: '16:9', options: frameOptions(VOLCENGINE_VIDEO_RATIOS) },
      { key: 'resolution', label: 'Resolution', kind: 'select', section: 'basic', defaultValue: '720p', options: frameOptions(VOLCENGINE_VIDEO_720P_RESOLUTIONS) },
      { key: 'generateAudio', label: 'Generate audio', kind: 'boolean', section: 'advanced', defaultValue: true },
      { key: 'returnLastFrame', label: 'Return last frame', kind: 'boolean', section: 'advanced', defaultValue: false },
      { key: 'watermark', label: 'Watermark', kind: 'boolean', section: 'advanced', defaultValue: false },
      { key: 'webSearch', label: 'Web search', kind: 'boolean', section: 'advanced', defaultValue: false },
    ],
  },
  prepareConfig: seedance20MiniHandlers.prepareConfig,
  parseConfig: seedance20MiniHandlers.parseConfig,
  getTaskMode: () => 'async',
  getPricingInput(config: ParsedTaskConfig): PricingInput {
    const parsed = seedance20MiniHandlers.parseTyped(config)
    return {
      pricingKey: `resolution:${parsed.params.resolution}`,
      billingMetric: 'duration_second',
      usageAmount: parsed.params.durationSeconds === -1 ? 15 : parsed.params.durationSeconds,
    }
  },
  collectInputResources(config: ParsedTaskConfig): readonly MediaInput[] {
    return collectSeedanceMedia(seedance20MiniHandlers.parseTyped(config).media)
  },
}

function createSeedance25ParamsSchema<TRes extends readonly [string, ...string[]]>(
  modelLabel: string,
  resolutions: TRes,
) {
  return z.strictObject({
    prompt: promptSchema,
    durationSeconds: z.union([z.literal(-1), z.number().int().min(4).max(30)]).default(-1),
    generateAudio: z.boolean().default(true),
    omniReferenceTaskType: z.enum(VOLCENGINE_SEEDANCE_2_5_TASK_TYPES).default('auto'),
    outputFormat: z.enum(VOLCENGINE_SEEDANCE_2_5_OUTPUT_FORMATS).default('mp4'),
    ratio: z.enum(VOLCENGINE_VIDEO_RATIOS).default('adaptive'),
    resolution: z.enum(resolutions).default('720p'),
    returnLastFrame: z.boolean().default(false),
    watermark: z.boolean().default(false),
    webSearch: z.boolean().default(false),
  }).superRefine((params, ctx) => {
    if ((params.omniReferenceTaskType === 'edit' || params.omniReferenceTaskType === 'extend') && params.ratio !== 'adaptive') {
      ctx.addIssue({ code: 'custom', path: ['ratio'], message: `${modelLabel} edit/extend requires adaptive ratio.` })
    }
    if (params.omniReferenceTaskType === 'edit' && params.durationSeconds !== -1) {
      ctx.addIssue({ code: 'custom', path: ['durationSeconds'], message: `${modelLabel} edit requires automatic duration (-1).` })
    }
  })
}

/** Strict parameter schema for Seedance 2.5. */
export const VolcengineSeedance25ParamsSchema = createSeedance25ParamsSchema('Seedance 2.5', VOLCENGINE_VIDEO_RESOLUTIONS)
/** Resolved parameters for Seedance 2.5. */
export type VolcengineSeedance25Params = z.output<typeof VolcengineSeedance25ParamsSchema>

/** Strict parameter schema for Seedance 2.5 Flash (480p and 720p only). */
export const VolcengineSeedance25FlashParamsSchema = createSeedance25ParamsSchema('Seedance 2.5 Flash', VOLCENGINE_VIDEO_720P_RESOLUTIONS)
/** Resolved parameters for Seedance 2.5 Flash. */
export type VolcengineSeedance25FlashParams = z.output<typeof VolcengineSeedance25FlashParamsSchema>

function validateSeedance25Media(
  modelLabel: string,
  limits: {
    readonly images: number
    readonly videos: number
    readonly audios: number
    readonly maxTotalReferences?: number
  },
  params: { readonly ratio: string; readonly omniReferenceTaskType: 'auto' | 'reference' | 'edit' | 'extend' },
  media: VolcengineSeedanceMedia,
): void {
  assertMediaCount(`${modelLabel} referenceImages`, media.referenceImages.length, { max: limits.images })
  assertMediaCount(`${modelLabel} referenceVideos`, media.referenceVideos.length, { max: limits.videos })
  assertMediaCount(`${modelLabel} referenceAudios`, media.referenceAudios.length, { max: limits.audios })
  const imageCount = media.referenceImages.length + (media.firstFrame === undefined ? 0 : 1) + (media.lastFrame === undefined ? 0 : 1)
  assertMediaCount(`${modelLabel} image inputs`, imageCount, { max: limits.images })
  const references = media.referenceImages.length + media.referenceVideos.length + media.referenceAudios.length
  if (limits.maxTotalReferences !== undefined) {
    assertMediaCount(`${modelLabel} reference media`, references, { max: limits.maxTotalReferences })
  }
  assertExclusiveFrameConstraints(modelLabel, media, params.ratio)
  if (params.omniReferenceTaskType !== 'auto' && references === 0) {
    throw new GenerationError(`${modelLabel} reference task type requires reference media.`, 'HUA_GEN_INVALID_CONFIG')
  }
  if (params.omniReferenceTaskType === 'edit' || params.omniReferenceTaskType === 'extend') {
    assertMediaCount(`${modelLabel} edit/extend referenceVideos`, media.referenceVideos.length, { min: 1, max: limits.videos })
  }
  const minVideoDuration = params.omniReferenceTaskType === 'edit' && media.referenceVideos.length === 1 ? 4 : 2
  const videoDuration = validateKnownDurations(modelLabel, media.referenceVideos, 'referenceVideos', minVideoDuration)
  const audioDuration = validateKnownDurations(modelLabel, media.referenceAudios, 'referenceAudios')
  if (videoDuration + audioDuration > 30) {
    throw new GenerationError(`${modelLabel} reference media total duration must not exceed 30 seconds.`, 'HUA_GEN_INVALID_CONFIG')
  }
}

function seedance25Fields(resolutions: readonly string[]): readonly ModelParamField[] {
  return [
    { key: 'omniReferenceTaskType', label: 'Reference task type', kind: 'select', section: 'basic', defaultValue: 'auto', options: frameOptions(VOLCENGINE_SEEDANCE_2_5_TASK_TYPES) },
    {
      key: 'durationSeconds',
      durationLimits: [{ taskType: 'edit', values: [-1] }],
      label: 'Duration',
      kind: 'select',
      section: 'basic',
      defaultValue: -1,
      options: durationChoices(VOLCENGINE_SEEDANCE_2_5_DURATIONS),
    },
    { key: 'ratio', label: 'Ratio', kind: 'select', section: 'basic', defaultValue: 'adaptive', options: frameOptions(VOLCENGINE_VIDEO_RATIOS) },
    { key: 'resolution', label: 'Resolution', kind: 'select', section: 'basic', defaultValue: '720p', options: frameOptions(resolutions) },
    { key: 'outputFormat', label: 'Output format', kind: 'select', section: 'advanced', defaultValue: 'mp4', options: frameOptions(VOLCENGINE_SEEDANCE_2_5_OUTPUT_FORMATS) },
    { key: 'generateAudio', label: 'Generate audio', kind: 'boolean', section: 'advanced', defaultValue: true },
    { key: 'returnLastFrame', label: 'Return last frame', kind: 'boolean', section: 'advanced', defaultValue: false },
    { key: 'watermark', label: 'Watermark', kind: 'boolean', section: 'advanced', defaultValue: false },
    { key: 'webSearch', label: 'Web search', kind: 'boolean', section: 'advanced', defaultValue: false },
  ]
}

const seedance25Key = volcengineModelKey('video', VOLCENGINE_SEEDANCE_2_5_MODEL)
const seedance25Handlers = buildSeedanceHandlers(
  seedance25Key,
  'Seedance 2.5',
  VolcengineSeedance25ParamsSchema,
  (params, media) => {
    validateSeedance25Media('Seedance 2.5', { images: 30, videos: 10, audios: 10 }, params, media)
  },
)

/** ModelSpec for Volcengine Ark Seedance 2.5. */
export const volcengineSeedance25Spec: ModelSpec = {
  key: seedance25Key,
  kind: 'video',
  displayName: 'Seedance 2.5',
  description: 'Volcengine Ark Seedance 2.5 omni-reference video generation, edit, and extend model.',
  apiFormats: [VOLCENGINE_ARK_FORMAT],
  paramsSchema: VolcengineSeedance25ParamsSchema,
  capabilities: {
    outputKind: 'video', referenceVideoRequiresHttps: true, exclusiveFrameMode: true, adaptiveFirstFrame: true,
    maxOutputs: 1,
    maxInputImages: 30,
    maxReferenceImages: 30,
    minInputImageWidth: 300,
    minInputImageHeight: 300,
    maxInputVideos: 10,
    maxReferenceVideos: 10,
    maxInputAudio: 10,
    maxReferenceAudio: 10,
    supportsFirstFrame: true,
    supportsLastFrame: true,
    supportsReferenceImages: true,
    supportsReferenceVideos: true,
    supportsReferenceAudio: true,
    supportsLastFrameOutput: true,
  },
  priceParams: ['resolution'],
  pricingProfile: createVolcenginePricingProfile({
    billingMetric: 'duration_second',
    metricKey: 'durationSeconds',
    unitFenByTier: { 'resolution:480p': 50, 'resolution:720p': 50, 'resolution:1080p': 80 },
  }),
  ui: {
    defaults: {
      durationSeconds: -1,
      generateAudio: true,
      omniReferenceTaskType: 'auto',
      outputFormat: 'mp4',
      ratio: 'adaptive',
      resolution: '720p',
      returnLastFrame: false,
      watermark: false,
      webSearch: false,
    },
    frame: VOLCENGINE_VIDEO_FRAME,
    fields: seedance25Fields(VOLCENGINE_VIDEO_RESOLUTIONS),
  },
  prepareConfig: seedance25Handlers.prepareConfig,
  parseConfig: seedance25Handlers.parseConfig,
  getTaskMode: () => 'async',
  getPricingInput(config: ParsedTaskConfig): PricingInput {
    const parsed = seedance25Handlers.parseTyped(config)
    return {
      pricingKey: `resolution:${parsed.params.resolution}`,
      billingMetric: 'duration_second',
      usageAmount: parsed.params.durationSeconds === -1 ? 30 : parsed.params.durationSeconds,
    }
  },
  collectInputResources(config: ParsedTaskConfig): readonly MediaInput[] {
    return collectSeedanceMedia(seedance25Handlers.parseTyped(config).media)
  },
}

const seedance25FlashKey = volcengineModelKey('video', VOLCENGINE_SEEDANCE_2_5_FLASH_MODEL)
const seedance25FlashHandlers = buildSeedanceHandlers(
  seedance25FlashKey,
  'Seedance 2.5 Flash',
  VolcengineSeedance25FlashParamsSchema,
  (params, media) => {
    validateSeedance25Media(
      'Seedance 2.5 Flash',
      { images: 10, videos: 5, audios: 5, maxTotalReferences: 20 },
      params,
      media,
    )
  },
)

/** ModelSpec for Volcengine Ark Seedance 2.5 Flash. */
export const volcengineSeedance25FlashSpec: ModelSpec = {
  key: seedance25FlashKey,
  kind: 'video',
  displayName: 'Seedance 2.5 Flash',
  description: 'Volcengine Ark Seedance 2.5 Flash fast omni-reference video generation model.',
  apiFormats: [VOLCENGINE_ARK_FORMAT],
  paramsSchema: VolcengineSeedance25FlashParamsSchema,
  capabilities: {
    outputKind: 'video', referenceVideoRequiresHttps: true, exclusiveFrameMode: true, adaptiveFirstFrame: true,
    maxOutputs: 1,
    maxInputImages: 10,
    maxReferenceImages: 10,
    minInputImageWidth: 300,
    minInputImageHeight: 300,
    maxInputVideos: 5,
    maxReferenceVideos: 5,
    maxInputAudio: 5,
    maxReferenceAudio: 5,
    supportsFirstFrame: true,
    supportsLastFrame: true,
    supportsReferenceImages: true,
    supportsReferenceVideos: true,
    supportsReferenceAudio: true,
    supportsLastFrameOutput: true,
  },
  priceParams: ['resolution'],
  pricingProfile: createVolcenginePricingProfile({
    billingMetric: 'duration_second',
    metricKey: 'durationSeconds',
    unitFenByTier: { 'resolution:480p': 50, 'resolution:720p': 50 },
  }),
  ui: {
    defaults: {
      durationSeconds: -1,
      generateAudio: true,
      omniReferenceTaskType: 'auto',
      outputFormat: 'mp4',
      ratio: 'adaptive',
      resolution: '720p',
      returnLastFrame: false,
      watermark: false,
      webSearch: false,
    },
    frame: VOLCENGINE_VIDEO_720P_FRAME,
    fields: seedance25Fields(VOLCENGINE_VIDEO_720P_RESOLUTIONS),
  },
  prepareConfig: seedance25FlashHandlers.prepareConfig,
  parseConfig: seedance25FlashHandlers.parseConfig,
  getTaskMode: () => 'async',
  getPricingInput(config: ParsedTaskConfig): PricingInput {
    const parsed = seedance25FlashHandlers.parseTyped(config)
    return {
      pricingKey: `resolution:${parsed.params.resolution}`,
      billingMetric: 'duration_second',
      usageAmount: parsed.params.durationSeconds === -1 ? 30 : parsed.params.durationSeconds,
    }
  },
  collectInputResources(config: ParsedTaskConfig): readonly MediaInput[] {
    return collectSeedanceMedia(seedance25FlashHandlers.parseTyped(config).media)
  },
}

/** All built-in Volcengine Ark Seedance video ModelSpecs. */
export const VOLCENGINE_SEEDANCE_SPECS: readonly ModelSpec[] = [
  volcengineSeedance20Spec,
  volcengineSeedance20FastSpec,
  volcengineSeedance15ProSpec,
  volcengineSeedance25Spec,
  volcengineSeedance20MiniSpec,
  volcengineSeedance25FlashSpec,
]
