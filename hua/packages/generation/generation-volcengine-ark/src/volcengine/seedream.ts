/** Volcengine Ark Seedream image generation ModelSpecs (5.0 Pro and 5.5). */

import type { ModelKey } from '@hua/contracts'
import {
  GenerationError,
  type MediaInput,
  type ModelFrameSelector,
  type ModelParamOption,
  type ModelSpec,
  type ParsedTaskConfig,
  type PrepareConfigInput,
  type PricingInput,
  type TaskConfig,
} from '@hua/generation'
import { z } from 'zod'
import { foldedFrameSelector, frameOptions } from '@hua/model-catalog'
import {
  VOLCENGINE_ARK_FORMAT,
  VolcengineMediaInputSchema,
  assertMediaCount,
  createVolcenginePricingProfile,
  normalizeMediaInput,
  volcengineModelKey,
} from './shared.ts'

const PIXEL_SIZE_PATTERN = /^\d+x\d+$/
const PROMPT_MAX_LENGTH = 32_000
const SEEDREAM_MIN_PIXELS = 921_600
const SEEDREAM_MAX_PIXELS = 4_624_220
const SEEDREAM_MIN_ASPECT = 1 / 16
const SEEDREAM_MAX_ASPECT = 16

/** Canonical model identifier for Volcengine Seedream 5.0 Pro. */
export const VOLCENGINE_SEEDREAM_5_PRO_MODEL = 'doubao-seedream-5-0-pro-260628'
/** Canonical model identifier for Volcengine Seedream 5.5. */
export const VOLCENGINE_SEEDREAM_5_5_MODEL = 'doubao-seedream-5-5-261028'

/** Named resolution tiers supported by Seedream 5.0 Pro. */
export const VOLCENGINE_SEEDREAM_5_PRO_SIZE_LABELS = ['1K', '1.5K', '2K'] as const
/** Pixel presets per resolution tier for Seedream 5.0 Pro. */
export const VOLCENGINE_SEEDREAM_5_PRO_PIXEL_SIZES = {
  '1K': ['1024x1024', '1152x864', '864x1152', '1424x800', '800x1424', '1248x832', '832x1248', '1568x672'],
  '1.5K': ['1536x1536', '1792x1344', '1344x1792', '2048x1152', '1152x2048', '1872x1248', '1248x1872', '2352x1008'],
  '2K': ['2048x2048', '2368x1776', '1776x2368', '2816x1584', '1584x2816', '2496x1664', '1664x2496', '3136x1344'],
} as const
/** Aspect ratios corresponding to each entry in {@link VOLCENGINE_SEEDREAM_5_PRO_PIXEL_SIZES}. */
export const VOLCENGINE_SEEDREAM_5_PRO_RATIOS = ['1:1', '4:3', '3:4', '16:9', '9:16', '3:2', '2:3', '21:9'] as const

/** Named resolution tiers supported by Seedream 5.5. */
export const VOLCENGINE_SEEDREAM_5_5_SIZE_LABELS = ['1K', '1.5K', '2K'] as const
/** Pixel presets per resolution tier for Seedream 5.5. */
export const VOLCENGINE_SEEDREAM_5_5_PIXEL_SIZES = {
  '1K': ['1024x1024', '1152x864', '864x1152', '1424x800', '800x1424', '1248x832', '832x1248', '1568x672'],
  '1.5K': ['1536x1536', '1792x1344', '1344x1792', '2048x1152', '1152x2048', '1872x1248', '1248x1872', '2352x1008'],
  '2K': ['2048x2048', '2368x1776', '1776x2368', '2816x1584', '1584x2816', '2496x1664', '1664x2496', '3136x1344'],
} as const
/** Aspect ratios corresponding to each entry in {@link VOLCENGINE_SEEDREAM_5_5_PIXEL_SIZES}. */
export const VOLCENGINE_SEEDREAM_5_5_RATIOS = ['1:1', '4:3', '3:4', '16:9', '9:16', '3:2', '2:3', '21:9'] as const

function buildSizeOptions<TLabel extends string>(
  labels: readonly TLabel[],
  ratios: readonly string[],
  pixelSizes: Readonly<Record<TLabel, readonly string[]>>,
): readonly ModelParamOption[] {
  return [
    ...labels.map(size => ({ label: size, value: size })),
    ...labels.flatMap(resolution =>
      pixelSizes[resolution].map((size, index) => ({
        label: `${resolution} · ${ratios[index]} · ${size}`,
        value: size,
      })),
    ),
  ]
}

function buildSizeMatrix<TLabel extends string>(
  labels: readonly TLabel[],
  ratios: readonly string[],
  pixelSizes: Readonly<Record<TLabel, readonly string[]>>,
): Readonly<Record<string, Readonly<Record<string, string>>>> {
  return Object.fromEntries(labels.map(resolution => [
    resolution,
    Object.fromEntries(ratios.flatMap((ratio, index) => {
      const size = pixelSizes[resolution][index]
      return size === undefined ? [] : [[ratio, size]]
    })),
  ]))
}

function validatePixelBounds(size: string, modelLabel: string, ctx: z.RefinementCtx): void {
  if (!PIXEL_SIZE_PATTERN.test(size)) return
  const [width = 0, height = 0] = size.split('x').map(Number)
  const pixels = width * height
  if (
    height === 0
    || !Number.isSafeInteger(pixels)
    || pixels < SEEDREAM_MIN_PIXELS
    || pixels > SEEDREAM_MAX_PIXELS
    || width / height < SEEDREAM_MIN_ASPECT
    || width / height > SEEDREAM_MAX_ASPECT
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['size'],
      message: `${modelLabel} requires 921600-4624220 pixels and an aspect ratio between 1/16 and 16.`,
    })
  }
}

/** UI size options for Seedream 5.0 Pro. */
export const VOLCENGINE_SEEDREAM_5_PRO_SIZE_OPTIONS = buildSizeOptions(
  VOLCENGINE_SEEDREAM_5_PRO_SIZE_LABELS,
  VOLCENGINE_SEEDREAM_5_PRO_RATIOS,
  VOLCENGINE_SEEDREAM_5_PRO_PIXEL_SIZES,
)
/** Resolution-to-ratio size matrix for Seedream 5.0 Pro. */
export const VOLCENGINE_SEEDREAM_5_PRO_SIZE_MATRIX = buildSizeMatrix(
  VOLCENGINE_SEEDREAM_5_PRO_SIZE_LABELS,
  VOLCENGINE_SEEDREAM_5_PRO_RATIOS,
  VOLCENGINE_SEEDREAM_5_PRO_PIXEL_SIZES,
)
/** Folded frame selector for ordinary Seedream 5.0 Pro image generation. */
export const VOLCENGINE_SEEDREAM_5_PRO_FRAME: ModelFrameSelector = foldedFrameSelector({
  resolutionKey: 'size',
  sizes: VOLCENGINE_SEEDREAM_5_PRO_SIZE_MATRIX,
})
/** Resolution-only frame selector used when Seedream 5.0 Pro layer decomposition is enabled. */
export const VOLCENGINE_SEEDREAM_5_PRO_LAYER_FRAME: ModelFrameSelector = {
  ratios: [],
  resolutionKey: 'size',
  resolutions: frameOptions(['auto', ...VOLCENGINE_SEEDREAM_5_PRO_SIZE_LABELS]),
}

/** UI size options for Seedream 5.5. */
export const VOLCENGINE_SEEDREAM_5_5_SIZE_OPTIONS = buildSizeOptions(
  VOLCENGINE_SEEDREAM_5_5_SIZE_LABELS,
  VOLCENGINE_SEEDREAM_5_5_RATIOS,
  VOLCENGINE_SEEDREAM_5_5_PIXEL_SIZES,
)
/** Resolution-to-ratio size matrix for Seedream 5.5. */
export const VOLCENGINE_SEEDREAM_5_5_SIZE_MATRIX = buildSizeMatrix(
  VOLCENGINE_SEEDREAM_5_5_SIZE_LABELS,
  VOLCENGINE_SEEDREAM_5_5_RATIOS,
  VOLCENGINE_SEEDREAM_5_5_PIXEL_SIZES,
)
/** Folded frame selector for ordinary Seedream 5.5 image generation. */
export const VOLCENGINE_SEEDREAM_5_5_FRAME: ModelFrameSelector = foldedFrameSelector({
  resolutionKey: 'size',
  sizes: VOLCENGINE_SEEDREAM_5_5_SIZE_MATRIX,
})
/** Resolution-only frame selector used when Seedream 5.5 layer decomposition is enabled. */
export const VOLCENGINE_SEEDREAM_5_5_LAYER_FRAME: ModelFrameSelector = {
  ratios: [],
  resolutionKey: 'size',
  resolutions: frameOptions(['auto', ...VOLCENGINE_SEEDREAM_5_5_SIZE_LABELS]),
}

const seedreamProSizeSchema = z.enum([...VOLCENGINE_SEEDREAM_5_PRO_SIZE_LABELS, 'auto']).or(z.string().regex(PIXEL_SIZE_PATTERN))

/** Strict parameter schema for Seedream 5.0 Pro with conditional layer-decomposition size defaults. */
export const VolcengineSeedreamProParamsSchema = z.strictObject({
  prompt: z.string().max(PROMPT_MAX_LENGTH).default(''),
  count: z.literal(1).default(1),
  layerDecomposition: z.boolean().default(false),
  background: z.enum(['opaque', 'transparent']).default('opaque'),
  optimizePromptMode: z.enum(['standard', 'fast']).default('standard'),
  outputFormat: z.enum(['png', 'jpeg']).optional(),
  size: seedreamProSizeSchema.optional(),
  watermark: z.boolean().default(false),
}).transform(raw => ({
  prompt: raw.prompt,
  count: raw.count,
  layerDecomposition: raw.layerDecomposition,
  background: raw.background,
  optimizePromptMode: raw.optimizePromptMode,
  ...(raw.outputFormat === undefined ? {} : { outputFormat: raw.outputFormat }),
  size: raw.size ?? (raw.layerDecomposition ? 'auto' : '2K'),
  watermark: raw.watermark,
})).superRefine((params, ctx) => {
  const issue = (path: string, message: string) => { ctx.addIssue({ code: 'custom', path: [path], message }) }
  if (!params.layerDecomposition && params.prompt.trim().length === 0) {
    issue('prompt', 'Prompt is required.')
  }
  if (params.layerDecomposition) {
    if (PIXEL_SIZE_PATTERN.test(params.size)) issue('size', 'Layer decomposition requires a resolution label or auto.')
  } else if (params.size === 'auto') {
    issue('size', 'Auto size is only supported for layer decomposition.')
  }
  if (params.background === 'transparent' && params.outputFormat === 'jpeg') {
    issue('outputFormat', 'Transparent image editing requires PNG output.')
  }
  validatePixelBounds(params.size, 'Seedream 5.0 Pro', ctx)
})

/** Resolved parameters for Seedream 5.0 Pro. */
export type VolcengineSeedreamProParams = z.output<typeof VolcengineSeedreamProParamsSchema>

const seedream55SizeSchema = z.enum([...VOLCENGINE_SEEDREAM_5_5_SIZE_LABELS, 'auto']).or(z.string().regex(PIXEL_SIZE_PATTERN))

/** Strict parameter schema for Seedream 5.5 with conditional layer-decomposition size defaults. */
export const VolcengineSeedream55ParamsSchema = z.strictObject({
  prompt: z.string().max(PROMPT_MAX_LENGTH).default(''),
  count: z.literal(1).default(1),
  layerDecomposition: z.boolean().default(false),
  maxImages: z.number().int().min(2).max(100).default(30),
  textRecognition: z.boolean().default(false),
  background: z.enum(['auto', 'transparent', 'opaque']).default('auto'),
  optimizePromptMode: z.literal('standard').default('standard'),
  outputFormat: z.enum(['png', 'jpeg']).default('png'),
  size: seedream55SizeSchema.optional(),
  watermark: z.boolean().default(false),
}).transform(raw => ({
  prompt: raw.prompt,
  count: raw.count,
  layerDecomposition: raw.layerDecomposition,
  maxImages: raw.maxImages,
  textRecognition: raw.textRecognition,
  background: raw.background,
  optimizePromptMode: raw.optimizePromptMode,
  outputFormat: raw.outputFormat,
  size: raw.size ?? (raw.layerDecomposition ? 'auto' : '2K'),
  watermark: raw.watermark,
})).superRefine((params, ctx) => {
  const issue = (path: string, message: string) => { ctx.addIssue({ code: 'custom', path: [path], message }) }
  if (!params.layerDecomposition && params.prompt.trim().length === 0) {
    issue('prompt', 'Prompt is required.')
  }
  if (params.layerDecomposition) {
    if (PIXEL_SIZE_PATTERN.test(params.size)) issue('size', 'Layer decomposition requires a resolution label or auto.')
    if (params.background !== 'auto') issue('background', 'Layer decomposition does not support background.')
  } else {
    if (params.size === 'auto') issue('size', 'Auto size is only supported for layer decomposition.')
    if (params.textRecognition) issue('textRecognition', 'Text recognition is only supported for layer decomposition.')
  }
  if (params.background === 'transparent' && params.outputFormat === 'jpeg') {
    issue('outputFormat', 'Transparent output requires PNG.')
  }
  validatePixelBounds(params.size, 'Seedream 5.5', ctx)
})

/** Resolved parameters for Seedream 5.5. */
export type VolcengineSeedream55Params = z.output<typeof VolcengineSeedream55ParamsSchema>

/** Persisted and caller-ready task config shape for Seedream image models. */
export interface VolcengineSeedreamConfig<TParams extends Readonly<Record<string, unknown>>> {
  readonly model: ModelKey
  readonly params: TParams
  readonly media: {
    readonly inputImages: readonly MediaInput[]
  }
}

const seedreamRawConfigSchema = z.strictObject({
  model: z.string().min(1),
  params: z.record(z.string(), z.unknown()),
  media: z.strictObject({
    inputImages: z.array(VolcengineMediaInputSchema),
  }),
})

function extractSeedreamImages(label: string, media: readonly MediaInput[]): readonly MediaInput[] {
  const images: MediaInput[] = []
  for (const item of media) {
    if (item.kind !== 'image') {
      throw new GenerationError(`${label} only supports image inputs.`, 'HUA_GEN_UNSUPPORTED')
    }
    if (item.role === 'first_frame' || item.role === 'last_frame') {
      throw new GenerationError(`${label} does not support frame roles.`, 'HUA_GEN_UNSUPPORTED')
    }
    images.push(item)
  }
  return images
}

function buildSeedreamConfig<TParams extends Readonly<Record<string, unknown>>>(
  expectedKey: ModelKey,
  paramsSchema: z.ZodType<TParams>,
  validateImages: (params: TParams, images: readonly MediaInput[]) => void,
  normalizeParams?: (params: TParams) => TParams,
): {
  readonly prepareConfig: (input: PrepareConfigInput) => TaskConfig
  readonly parseConfig: (config: TaskConfig) => ParsedTaskConfig
  readonly parseTyped: (config: TaskConfig) => VolcengineSeedreamConfig<TParams>
} {
  const build = (rawParams: Readonly<Record<string, unknown>>, rawImages: readonly MediaInput[]): VolcengineSeedreamConfig<TParams> => {
    const parsedParams = paramsSchema.parse(rawParams)
    const images = extractSeedreamImages(String(expectedKey), rawImages)
    validateImages(parsedParams, images)
    const params = normalizeParams === undefined ? parsedParams : normalizeParams(parsedParams)
    return {
      model: expectedKey,
      params,
      media: { inputImages: images.map(item => normalizeMediaInput(VolcengineMediaInputSchema.parse(item))) },
    }
  }
  const parseTyped = (config: TaskConfig): VolcengineSeedreamConfig<TParams> => {
    const parsed = seedreamRawConfigSchema.parse(config)
    if (parsed.model !== String(expectedKey)) {
      throw new GenerationError(`Task config does not match ${String(expectedKey)}.`, 'HUA_GEN_INVALID_CONFIG')
    }
    return build(parsed.params, parsed.media.inputImages.map(normalizeMediaInput))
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

const seedreamPricingUnitFen: Readonly<Record<string, number>> = {
  'size:1K': 100,
  'size:1.5K': 100,
  'size:2K': 100,
  'size:auto': 100,
  'size:custom': 100,
}

const seedreamProKey = volcengineModelKey('image', VOLCENGINE_SEEDREAM_5_PRO_MODEL)
const seedreamProHandlers = buildSeedreamConfig(
  seedreamProKey,
  VolcengineSeedreamProParamsSchema,
  (params, images) => {
    const singleInput = params.layerDecomposition || params.background === 'transparent'
    assertMediaCount(
      'Seedream 5.0 Pro inputImages',
      images.length,
      singleInput ? { min: 1, max: 1 } : { max: 10 },
    )
    if (params.background === 'transparent') {
      const first = images[0]
      if (first?.metadata?.mimeType === 'image/jpeg' || first?.metadata?.hasAlpha === false) {
        throw new GenerationError(
          'Transparent image editing requires an input image with an alpha channel.',
          'HUA_GEN_INVALID_CONFIG',
        )
      }
    }
  },
)

/** ModelSpec for Volcengine Ark Seedream 5.0 Pro (single image, transparent edit, and layer decomposition). */
export const volcengineSeedreamProSpec: ModelSpec = {
  key: seedreamProKey,
  kind: 'image',
  displayName: 'Seedream 5.0 Pro',
  description: 'Volcengine Ark Seedream 5.0 Pro image generation, transparent editing, and layer decomposition.',
  apiFormats: [VOLCENGINE_ARK_FORMAT],
  paramsSchema: VolcengineSeedreamProParamsSchema,
  capabilities: {
    outputKind: 'image', inlineRequestMiB: 16,
    maxInputImages: 10,
    maxReferenceImages: 10,
    maxInputVideos: 0,
    maxInputAudio: 0,
    supportsFirstFrame: false,
    supportsLastFrame: false,
    supportsReferenceImages: true,
    supportsReferenceVideos: false,
    supportsReferenceAudio: false,
    maxOutputs: 17,
  },
  priceParams: ['size'],
  pricingProfile: createVolcenginePricingProfile({
    billingMetric: 'image',
    metricKey: 'images',
    unitFenByTier: seedreamPricingUnitFen,
  }),
  ui: {
    defaults: {
      count: 1,
      layerDecomposition: false,
      background: 'opaque',
      optimizePromptMode: 'standard',
      size: '2K',
      watermark: false,
    },
    frame: VOLCENGINE_SEEDREAM_5_PRO_FRAME,
    fields: [
      { key: 'size', label: 'Size', kind: 'select', section: 'basic', defaultValue: '2K', options: VOLCENGINE_SEEDREAM_5_PRO_SIZE_OPTIONS },
      { key: 'count', label: 'Count', kind: 'integer', section: 'basic', defaultValue: 1, min: 1, max: 1, step: 1 },
      { key: 'layerDecomposition', label: 'Layer decomposition', kind: 'boolean', section: 'advanced', defaultValue: false },
      { key: 'background', label: 'Background', kind: 'select', section: 'advanced', defaultValue: 'opaque', options: frameOptions(['opaque', 'transparent']) },
      { key: 'optimizePromptMode', label: 'Prompt optimization', kind: 'select', section: 'advanced', defaultValue: 'standard', options: frameOptions(['standard', 'fast']) },
      { key: 'outputFormat', label: 'Output format', kind: 'select', section: 'advanced', options: frameOptions(['png', 'jpeg']) },
      { key: 'watermark', label: 'Watermark', kind: 'boolean', section: 'advanced', defaultValue: false },
    ],
  },
  prepareConfig: seedreamProHandlers.prepareConfig,
  parseConfig: seedreamProHandlers.parseConfig,
  getTaskMode: () => 'sync',
  getPricingInput(config: ParsedTaskConfig): PricingInput {
    const parsed = seedreamProHandlers.parseTyped(config)
    const tier = PIXEL_SIZE_PATTERN.test(parsed.params.size) ? 'custom' : parsed.params.size
    return {
      pricingKey: `size:${tier}`,
      billingMetric: 'image',
      usageAmount: parsed.params.layerDecomposition ? 17 : 1,
    }
  },
  collectInputResources(config: ParsedTaskConfig): readonly MediaInput[] {
    return seedreamProHandlers.parseTyped(config).media.inputImages
  },
}

function resolveSeedream55PricingSize(size: string): string {
  const preset = VOLCENGINE_SEEDREAM_5_5_SIZE_LABELS.find(label =>
    (VOLCENGINE_SEEDREAM_5_5_PIXEL_SIZES[label] as readonly string[]).includes(size),
  )
  return preset ?? (PIXEL_SIZE_PATTERN.test(size) ? 'custom' : size)
}

const seedream55Key = volcengineModelKey('image', VOLCENGINE_SEEDREAM_5_5_MODEL)
const seedream55Handlers = buildSeedreamConfig(
  seedream55Key,
  VolcengineSeedream55ParamsSchema,
  (params, images) => {
    assertMediaCount(
      'Seedream 5.5 inputImages',
      images.length,
      params.layerDecomposition ? { min: 1, max: 1 } : { min: 0, max: 10 },
    )
  },
  params => (params.layerDecomposition ? params : { ...params, maxImages: 30 }),
)

/** ModelSpec for Volcengine Ark Seedream 5.5 (generation, editing, and up to 100-layer decomposition). */
export const volcengineSeedream55Spec: ModelSpec = {
  key: seedream55Key,
  kind: 'image',
  displayName: 'Seedream 5.5',
  description: 'Volcengine Ark Seedream 5.5 image generation, editing, and multi-layer decomposition.',
  apiFormats: [VOLCENGINE_ARK_FORMAT],
  paramsSchema: VolcengineSeedream55ParamsSchema,
  capabilities: {
    outputKind: 'image', inlineRequestMiB: 16,
    maxInputImages: 10,
    maxReferenceImages: 10,
    maxInputVideos: 0,
    maxInputAudio: 0,
    supportsFirstFrame: false,
    supportsLastFrame: false,
    supportsReferenceImages: true,
    supportsReferenceVideos: false,
    supportsReferenceAudio: false,
    maxOutputs: 100,
  },
  priceParams: ['size'],
  pricingProfile: createVolcenginePricingProfile({
    billingMetric: 'image',
    metricKey: 'images',
    unitFenByTier: seedreamPricingUnitFen,
  }),
  ui: {
    defaults: {
      count: 1,
      layerDecomposition: false,
      maxImages: 30,
      textRecognition: false,
      background: 'auto',
      optimizePromptMode: 'standard',
      outputFormat: 'png',
      size: '2K',
      watermark: false,
    },
    frame: VOLCENGINE_SEEDREAM_5_5_FRAME,
    fields: [
      { key: 'size', label: 'Size', kind: 'select', section: 'basic', defaultValue: '2K', options: VOLCENGINE_SEEDREAM_5_5_SIZE_OPTIONS },
      { key: 'count', label: 'Count', kind: 'integer', section: 'basic', defaultValue: 1, min: 1, max: 1, step: 1 },
      { key: 'layerDecomposition', label: 'Layer decomposition', kind: 'boolean', section: 'basic', defaultValue: false },
      { key: 'maxImages', label: 'Max images', kind: 'integer', section: 'advanced', defaultValue: 30, min: 2, max: 100, step: 1 },
      { key: 'textRecognition', label: 'Text recognition', kind: 'boolean', section: 'advanced', defaultValue: false },
      { key: 'background', label: 'Background', kind: 'select', section: 'advanced', defaultValue: 'auto', options: frameOptions(['auto', 'transparent', 'opaque']) },
      { key: 'optimizePromptMode', label: 'Prompt optimization', kind: 'select', section: 'advanced', defaultValue: 'standard', options: frameOptions(['standard']) },
      { key: 'outputFormat', label: 'Output format', kind: 'select', section: 'advanced', defaultValue: 'png', options: frameOptions(['png', 'jpeg']) },
      { key: 'watermark', label: 'Watermark', kind: 'boolean', section: 'advanced', defaultValue: false },
    ],
  },
  prepareConfig: seedream55Handlers.prepareConfig,
  parseConfig: seedream55Handlers.parseConfig,
  getTaskMode: () => 'sync',
  getPricingInput(config: ParsedTaskConfig): PricingInput {
    const parsed = seedream55Handlers.parseTyped(config)
    return {
      pricingKey: `size:${resolveSeedream55PricingSize(parsed.params.size)}`,
      billingMetric: 'image',
      usageAmount: parsed.params.layerDecomposition ? parsed.params.maxImages : 1,
    }
  },
  collectInputResources(config: ParsedTaskConfig): readonly MediaInput[] {
    return seedream55Handlers.parseTyped(config).media.inputImages
  },
}

/** All built-in Volcengine Ark Seedream image ModelSpecs. */
export const VOLCENGINE_SEEDREAM_SPECS: readonly ModelSpec[] = [
  volcengineSeedreamProSpec,
  volcengineSeedream55Spec,
]
