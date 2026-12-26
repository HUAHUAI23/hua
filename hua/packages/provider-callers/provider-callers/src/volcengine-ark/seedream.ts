/** Runtime-neutral Volcengine Ark Seedream image callers (Seedream 5.0 Pro and Seedream 5.5). */

import { MediaObjectIdSchema, ModelKeySchema, type ModelKey } from '@hua/contracts'
import { z } from 'zod'
import type {
  ModelCaller,
  ProviderCallContext,
  ProviderMediaResolver,
  ProviderOutput,
  ProviderStart,
  ProviderTask,
} from '../index.ts'
import { ProviderCallerError, assertNotCancelled, sanitizeProviderCode } from '../errors.ts'
import {
  VOLCENGINE_ARK_FORMAT,
  VOLCENGINE_ARK_IMAGE_GENERATION_PATH,
  arkFailureCode,
  resolveArkEndpoint,
  sendArkJsonRequest,
} from './http.ts'

const PIXEL_SIZE_PATTERN = /^\d+x\d+$/
const PROMPT_MAX_LENGTH = 32_000
const SEEDREAM_MIN_PIXELS = 921_600
const SEEDREAM_MAX_PIXELS = 4_624_220
const SEEDREAM_MIN_ASPECT = 1 / 16
const SEEDREAM_MAX_ASPECT = 16
const SEEDREAM_SIZE_LABELS = ['1K', '1.5K', '2K'] as const
const IMAGE_DATA_URL_PREFIX = /^data:image\/[a-z0-9.+-]+;base64,$/i

/** Canonical upstream model identifier for Volcengine Seedream 5.0 Pro. */
export const VOLCENGINE_SEEDREAM_5_PRO_MODEL = 'doubao-seedream-5-0-pro-260628'
/** Canonical upstream model identifier for Volcengine Seedream 5.5. */
export const VOLCENGINE_SEEDREAM_5_5_MODEL = 'doubao-seedream-5-5-261028'

/** Canonical ModelKey for Volcengine Seedream 5.0 Pro. */
export const VOLCENGINE_SEEDREAM_5_PRO_KEY: ModelKey = ModelKeySchema.parse(
  `image/volcengine/${VOLCENGINE_SEEDREAM_5_PRO_MODEL}`,
)
/** Canonical ModelKey for Volcengine Seedream 5.5. */
export const VOLCENGINE_SEEDREAM_5_5_KEY: ModelKey = ModelKeySchema.parse(
  `image/volcengine/${VOLCENGINE_SEEDREAM_5_5_MODEL}`,
)

/** Configuration options for constructing a Volcengine Ark Seedream caller. */
export interface VolcengineArkSeedreamCallerOptions {
  /** Fallback HTTPS endpoint prefix used when `context.baseUrl` is omitted. */
  readonly baseUrl?: string
  /** Optional upstream model or Ark endpoint ID overriding the canonical model identifier. */
  readonly upstreamModel?: string
  /** Fallback runtime-neutral media resolver used when `context.resolveMedia` is omitted. */
  readonly resolveMedia?: ProviderMediaResolver
}

const seedreamMediaInputSchema = z.strictObject({
  mediaObjectId: MediaObjectIdSchema,
  kind: z.enum(['image', 'video', 'audio']),
  role: z.enum(['reference', 'first_frame', 'last_frame', 'input']).optional(),
  metadata: z.strictObject({
    mimeType: z.string().trim().min(1).max(200).optional(),
    hasAlpha: z.boolean().optional(),
    durationSeconds: z.number().optional(),
  }).optional(),
})

type SeedreamMediaInput = z.output<typeof seedreamMediaInputSchema>

const seedreamSizeSchema = z.enum([...SEEDREAM_SIZE_LABELS, 'auto']).or(z.string().regex(PIXEL_SIZE_PATTERN))

function validatePixelBounds(size: string, ctx: z.RefinementCtx): void {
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
      message: 'Seedream requires 921600-4624220 pixels and an aspect ratio between 1/16 and 16.',
    })
  }
}

const seedreamProParamsSchema = z.strictObject({
  prompt: z.string().max(PROMPT_MAX_LENGTH),
  count: z.literal(1),
  layerDecomposition: z.boolean(),
  background: z.enum(['opaque', 'transparent']),
  optimizePromptMode: z.enum(['standard', 'fast']),
  outputFormat: z.enum(['png', 'jpeg']).optional(),
  size: seedreamSizeSchema,
  watermark: z.boolean(),
}).superRefine((params, ctx) => {
  if (!params.layerDecomposition && params.prompt.trim().length === 0) {
    ctx.addIssue({ code: 'custom', path: ['prompt'], message: 'Prompt is required.' })
  }
  if (params.layerDecomposition) {
    if (PIXEL_SIZE_PATTERN.test(params.size)) {
      ctx.addIssue({ code: 'custom', path: ['size'], message: 'Layer decomposition requires a resolution label or auto.' })
    }
  } else if (params.size === 'auto') {
    ctx.addIssue({ code: 'custom', path: ['size'], message: 'Auto size is only supported for layer decomposition.' })
  }
  if (params.background === 'transparent' && params.outputFormat === 'jpeg') {
    ctx.addIssue({ code: 'custom', path: ['outputFormat'], message: 'Transparent editing requires PNG output.' })
  }
  validatePixelBounds(params.size, ctx)
})

const seedream55ParamsSchema = z.strictObject({
  prompt: z.string().max(PROMPT_MAX_LENGTH),
  count: z.literal(1),
  layerDecomposition: z.boolean(),
  maxImages: z.number().int().min(2).max(100),
  textRecognition: z.boolean(),
  background: z.enum(['auto', 'transparent', 'opaque']),
  optimizePromptMode: z.literal('standard'),
  outputFormat: z.enum(['png', 'jpeg']),
  size: seedreamSizeSchema,
  watermark: z.boolean(),
}).superRefine((params, ctx) => {
  if (!params.layerDecomposition && params.prompt.trim().length === 0) {
    ctx.addIssue({ code: 'custom', path: ['prompt'], message: 'Prompt is required.' })
  }
  if (params.layerDecomposition) {
    if (PIXEL_SIZE_PATTERN.test(params.size)) {
      ctx.addIssue({ code: 'custom', path: ['size'], message: 'Layer decomposition requires a resolution label or auto.' })
    }
    if (params.background !== 'auto') {
      ctx.addIssue({ code: 'custom', path: ['background'], message: 'Layer decomposition does not support background.' })
    }
  } else {
    if (params.size === 'auto') {
      ctx.addIssue({ code: 'custom', path: ['size'], message: 'Auto size is only supported for layer decomposition.' })
    }
    if (params.textRecognition) {
      ctx.addIssue({ code: 'custom', path: ['textRecognition'], message: 'Text recognition requires layer decomposition.' })
    }
  }
  if (params.background === 'transparent' && params.outputFormat === 'jpeg') {
    ctx.addIssue({ code: 'custom', path: ['outputFormat'], message: 'Transparent output requires PNG.' })
  }
  validatePixelBounds(params.size, ctx)
})

/** Validated Seedream 5.0 Pro task parameters consumed by the Ark caller. */
export type VolcengineSeedreamProRequestParams = z.output<typeof seedreamProParamsSchema>

/** Validated Seedream 5.5 task parameters consumed by the Ark caller. */
export type VolcengineSeedream55RequestParams = z.output<typeof seedream55ParamsSchema>

function createConfigSchema<TParams extends z.ZodType>(paramsSchema: TParams) {
  return z.strictObject({
    model: z.string().min(1),
    params: paramsSchema,
    media: z.strictObject({
      inputImages: z.array(seedreamMediaInputSchema),
    }),
  })
}

const seedreamProConfigSchema = createConfigSchema(seedreamProParamsSchema)
const seedream55ConfigSchema = createConfigSchema(seedream55ParamsSchema)

const boxTupleSchema = z.tuple([z.number(), z.number(), z.number(), z.number()])
const boundingBoxSchema = z.object({ absolute: boxTupleSchema, normalized: boxTupleSchema })

const arkUsageSchema = z.object({
  generated_images: z.number().int().nonnegative().optional(),
  prompt_tokens: z.number().int().nonnegative().optional(),
  completion_tokens: z.number().int().nonnegative().optional(),
  output_tokens: z.number().int().nonnegative().optional(),
  token_count: z.number().int().nonnegative().optional(),
  total_tokens: z.number().int().nonnegative().optional(),
})

function isSafeHttpsUrl(value: string): boolean {
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password
  } catch {
    // Non-URL strings are rejected as invalid image references.
    return false
  }
}

function isSafeInputImageReference(value: string): boolean {
  const trimmed = value.trim()
  if (trimmed.length === 0) return false
  if (isSafeHttpsUrl(trimmed)) return true
  const commaIndex = trimmed.indexOf(',')
  if (commaIndex === -1 || !IMAGE_DATA_URL_PREFIX.test(trimmed.slice(0, commaIndex + 1))) {
    return false
  }
  return isSafeBase64Payload(trimmed.slice(commaIndex + 1))
}

function isSafeBase64Payload(value: string): boolean {
  const compact = value.replace(/\s+/g, '')
  if (compact.length === 0 || compact.length % 4 !== 0) {
    return false
  }
  try {
    return atob(compact).length > 0
  } catch {
    // Reject base64 payloads that fail standard decoding.
    return false
  }
}

function createArkImageEntrySchema(maxLayerIndex: number) {
  return z.object({
    url: z.string().trim().min(1).optional(),
    b64_json: z.string().trim().min(1).optional(),
    error: z.unknown().optional(),
    size: z.string().optional(),
    output_format: z.enum(['png', 'jpeg']).optional(),
    z_index: z.number().int().min(0).max(maxLayerIndex).optional(),
    bounding_box: boundingBoxSchema.optional(),
    name: z.string().optional(),
    description: z.string().optional(),
    revised_prompt: z.string().optional(),
    text_recognition: z.unknown().optional(),
  }).refine(image => {
    if (image.error !== undefined && image.error !== null) return false
    if (image.url !== undefined) return isSafeHttpsUrl(image.url)
    if (image.b64_json !== undefined) return isSafeBase64Payload(image.b64_json)
    return false
  }, 'Image entry must carry a valid HTTPS URL or base64 payload without an error.')
}

const seedreamProImageSchema = createArkImageEntrySchema(16)
const seedream55ImageSchema = createArkImageEntrySchema(99)

type ValidatedArkImage = z.output<typeof seedream55ImageSchema>

function extractPerImageRefusalCode(data: unknown): string | undefined {
  if (!Array.isArray(data)) return undefined
  for (const entry of data) {
    if (typeof entry !== 'object' || entry === null) continue
    const errorField = (entry as { readonly error?: unknown }).error
    if (typeof errorField !== 'object' || errorField === null) continue
    const code = sanitizeProviderCode((errorField as { readonly code?: unknown }).code)
    if (code !== undefined) return code
  }
  return undefined
}

function validateLayerOrder(images: ValidatedArkImage[]): ValidatedArkImage[] {
  const indices = images.map(image => image.z_index)
  if (
    !indices.includes(0)
    || indices.some(index => index === undefined)
    || new Set(indices).size !== images.length
    || images.some(image => image.z_index !== 0 && image.bounding_box === undefined)
  ) {
    throw new Error('Layer output requires a base image, unique z_index values, and bounding boxes.')
  }
  return [...images].sort((left, right) => (left.z_index ?? 0) - (right.z_index ?? 0))
}

function inferMimeTypeFromUrl(url: string): string | undefined {
  let pathname: string
  try {
    pathname = new URL(url).pathname.toLowerCase()
  } catch {
    // Callers validate URLs before inference; unreachable malformed URLs leave mimeType unset.
    return undefined
  }
  if (pathname.endsWith('.png')) return 'image/png'
  if (pathname.endsWith('.jpg') || pathname.endsWith('.jpeg')) return 'image/jpeg'
  if (pathname.endsWith('.webp')) return 'image/webp'
  return undefined
}

function formatToMimeType(format: 'png' | 'jpeg'): string {
  return format === 'jpeg' ? 'image/jpeg' : 'image/png'
}

function mapImagesToOutputs(
  images: readonly ValidatedArkImage[],
  resolveFormat: (image: ValidatedArkImage) => 'png' | 'jpeg' | undefined,
): readonly ProviderOutput[] {
  return images.map(image => {
    const explicitFormat = resolveFormat(image)
    if (image.url !== undefined) {
      const mimeType = explicitFormat !== undefined ? formatToMimeType(explicitFormat) : inferMimeTypeFromUrl(image.url)
      return {
        url: image.url,
        ...(mimeType === undefined ? {} : { mimeType }),
      }
    }
    const format = explicitFormat ?? 'png'
    const mimeType = formatToMimeType(format)
    const compactBase64 = (image.b64_json ?? '').replace(/\s+/g, '')
    return {
      url: `data:${mimeType};base64,${compactBase64}`,
      mimeType,
    }
  })
}

function extractUsage(rawUsage: unknown, outputCount: number): Readonly<Record<string, number>> {
  const parsed = arkUsageSchema.safeParse(rawUsage)
  const base: Record<string, number> = { images: outputCount }
  if (!parsed.success) return base
  const usage = parsed.data
  if (usage.generated_images !== undefined) base.generated_images = usage.generated_images
  if (usage.prompt_tokens !== undefined) base.prompt_tokens = usage.prompt_tokens
  if (usage.completion_tokens !== undefined) base.completion_tokens = usage.completion_tokens
  if (usage.output_tokens !== undefined) base.output_tokens = usage.output_tokens
  if (usage.token_count !== undefined) base.token_count = usage.token_count
  if (usage.total_tokens !== undefined) base.total_tokens = usage.total_tokens
  return base
}

/**
 * Build the Volcengine Ark `/images/generations` JSON payload for Seedream 5.0 Pro.
 * @param upstreamModel - Upstream model or Ark endpoint identifier.
 * @param params - Validated Seedream 5.0 Pro parameters.
 * @param resolvedImages - Resolved HTTPS or data URLs for input images (empty for text-to-image).
 * @returns Wire JSON object ready for serialization.
 */
export function buildVolcengineSeedreamProRequest(
  upstreamModel: string,
  params: VolcengineSeedreamProRequestParams,
  resolvedImages: readonly string[],
): Readonly<Record<string, unknown>> {
  const singleImage = resolvedImages[0]
  return {
    model: upstreamModel,
    ...(params.prompt.trim().length > 0 ? { prompt: params.prompt } : {}),
    ...(resolvedImages.length === 1 && singleImage !== undefined
      ? { image: singleImage }
      : resolvedImages.length > 1
        ? { image: [...resolvedImages] }
        : {}),
    size: params.size,
    response_format: 'url',
    optimize_prompt_options: { mode: params.optimizePromptMode },
    ...(params.layerDecomposition ? { layer_decomposition: true } : {}),
    ...(params.background === 'transparent' ? { background: 'transparent', output_format: 'png' } : {}),
    ...(params.outputFormat === undefined ? {} : { output_format: params.outputFormat }),
    watermark: params.watermark,
  }
}

/**
 * Build the Volcengine Ark `/images/generations` JSON payload for Seedream 5.5.
 * @param upstreamModel - Upstream model or Ark endpoint identifier.
 * @param params - Validated Seedream 5.5 parameters.
 * @param resolvedImages - Resolved HTTPS or data URLs for input images (empty for text-to-image).
 * @returns Wire JSON object ready for serialization.
 */
export function buildVolcengineSeedream55Request(
  upstreamModel: string,
  params: VolcengineSeedream55RequestParams,
  resolvedImages: readonly string[],
): Readonly<Record<string, unknown>> {
  const singleImage = resolvedImages[0]
  return {
    model: upstreamModel,
    ...(params.prompt.trim().length > 0 ? { prompt: params.prompt } : {}),
    ...(resolvedImages.length === 1 && singleImage !== undefined
      ? { image: singleImage }
      : resolvedImages.length > 1
        ? { image: [...resolvedImages] }
        : {}),
    size: params.size,
    output_format: params.background === 'transparent' ? 'png' : params.outputFormat,
    response_format: 'url',
    watermark: params.watermark,
    ...(params.layerDecomposition
      ? {
          layer_decomposition: true,
          layer_decomposition_options: {
            max_images: params.maxImages,
            text_recognition: params.textRecognition,
          },
        }
      : {
          background: params.background,
          optimize_prompt_options: { mode: params.optimizePromptMode },
        }),
  }
}

/**
 * Parse and validate a Seedream 5.0 Pro HTTP 200 JSON payload into a {@link ProviderStart}.
 * @param payload - Parsed JSON response object returned by Ark.
 * @param params - Request parameters governing single-image vs layer-decomposition validation.
 * @param meta - Optional safe status and request ID for diagnostics.
 * @returns Completed synchronous {@link ProviderStart} with mapped outputs and usage.
 */
export function parseVolcengineSeedreamProResponse(
  payload: Readonly<Record<string, unknown>>,
  params: VolcengineSeedreamProRequestParams,
  meta: { readonly statusCode?: number; readonly requestId?: string } = {},
): ProviderStart {
  let images: ValidatedArkImage[]
  try {
    const parsed = z.array(seedreamProImageSchema).min(1).max(params.layerDecomposition ? 17 : 1).parse(payload.data)
    images = params.layerDecomposition ? validateLayerOrder(parsed) : parsed
  } catch {
    // Distinguish explicit per-image moderation refusals from malformed or empty outputs.
    const refusedCode = extractPerImageRefusalCode(payload.data)
    if (refusedCode !== undefined) {
      throw new ProviderCallerError(
        `Volcengine Ark Seedream Pro refused image output (${refusedCode})`,
        arkFailureCode(refusedCode),
        { ...meta, providerCode: refusedCode },
      )
    }
    throw new ProviderCallerError(
      'Volcengine Ark Seedream Pro returned invalid image output',
      'HUA_GEN_PROVIDER_FAILED',
      meta,
    )
  }
  const outputs = mapImagesToOutputs(images, image => (
    params.layerDecomposition && image.z_index !== 0
      ? 'png'
      : image.output_format ?? (params.background === 'transparent' ? 'png' : params.outputFormat)
  ))
  return {
    status: 'succeeded',
    outputs,
    usage: extractUsage(payload.usage, outputs.length),
  }
}

/**
 * Parse and validate a Seedream 5.5 HTTP 200 JSON payload into a {@link ProviderStart}.
 * @param payload - Parsed JSON response object returned by Ark.
 * @param params - Request parameters governing single-image vs layer-decomposition validation.
 * @param meta - Optional safe status and request ID for diagnostics.
 * @returns Completed synchronous {@link ProviderStart} with mapped outputs and usage.
 */
export function parseVolcengineSeedream55Response(
  payload: Readonly<Record<string, unknown>>,
  params: VolcengineSeedream55RequestParams,
  meta: { readonly statusCode?: number; readonly requestId?: string } = {},
): ProviderStart {
  let images: ValidatedArkImage[]
  try {
    const parsed = z.array(seedream55ImageSchema).min(1).max(params.layerDecomposition ? 100 : 1).parse(payload.data)
    images = params.layerDecomposition ? validateLayerOrder(parsed) : parsed
  } catch {
    // Distinguish explicit per-image moderation refusals from malformed or empty outputs.
    const refusedCode = extractPerImageRefusalCode(payload.data)
    if (refusedCode !== undefined) {
      throw new ProviderCallerError(
        `Volcengine Ark Seedream 5.5 refused image output (${refusedCode})`,
        arkFailureCode(refusedCode),
        { ...meta, providerCode: refusedCode },
      )
    }
    throw new ProviderCallerError(
      'Volcengine Ark Seedream 5.5 returned invalid image output',
      'HUA_GEN_PROVIDER_FAILED',
      meta,
    )
  }
  const outputs = mapImagesToOutputs(images, image => (
    params.layerDecomposition && image.z_index !== 0
      ? 'png'
      : image.output_format ?? (params.background === 'transparent' ? 'png' : params.outputFormat)
  ))
  return {
    status: 'succeeded',
    outputs,
    usage: extractUsage(payload.usage, outputs.length),
  }
}

function validateInputMediaConstraints(
  task: ProviderTask,
  inputImages: readonly SeedreamMediaInput[],
  bounds: { readonly min: number; readonly max: number },
): void {
  for (const media of task.media) {
    if (media.kind !== 'image' || media.role === 'first_frame' || media.role === 'last_frame') {
      throw new ProviderCallerError('Volcengine Ark Seedream only supports image inputs', 'HUA_GEN_UNSUPPORTED')
    }
  }
  for (const image of inputImages) {
    if (image.kind !== 'image' || image.role === 'first_frame' || image.role === 'last_frame') {
      throw new ProviderCallerError('Volcengine Ark Seedream only supports image inputs', 'HUA_GEN_UNSUPPORTED')
    }
  }
  if (
    task.media.length !== inputImages.length
    || task.media.some((item, index) => item.mediaObjectId !== String(inputImages[index]?.mediaObjectId))
  ) {
    throw new ProviderCallerError('Task media list does not match Seedream config inputImages', 'HUA_GEN_INVALID_CONFIG')
  }
  if (inputImages.length < bounds.min) {
    throw new ProviderCallerError(`Seedream requires at least ${bounds.min} input image(s)`, 'HUA_GEN_INVALID_CONFIG')
  }
  if (inputImages.length > bounds.max) {
    throw new ProviderCallerError(`Seedream supports at most ${bounds.max} input image(s)`, 'HUA_GEN_UNSUPPORTED')
  }
}

async function resolveInputImageReferences(
  inputImages: readonly SeedreamMediaInput[],
  context: ProviderCallContext,
  fallbackResolver?: ProviderMediaResolver,
): Promise<readonly string[]> {
  if (inputImages.length === 0) return []
  const resolver = context.resolveMedia ?? fallbackResolver
  if (resolver === undefined) {
    throw new ProviderCallerError(
      'An input media resolver is required for Volcengine Ark Seedream image-to-image requests',
      'HUA_GEN_INVALID_CONFIG',
    )
  }
  const resolved: string[] = []
  for (const image of inputImages) {
    assertNotCancelled(context.signal)
    let reference: string
    try {
      reference = await resolver(
        {
          mediaObjectId: String(image.mediaObjectId),
          kind: image.kind,
          ...(image.role === undefined ? {} : { role: image.role }),
        },
        context.signal,
      )
    } catch (error) {
      assertNotCancelled(context.signal, error)
      if (error instanceof ProviderCallerError) throw error
      throw new ProviderCallerError('Failed to resolve input media for Seedream', 'HUA_GEN_INVALID_CONFIG')
    }
    assertNotCancelled(context.signal)
    if (typeof reference !== 'string' || !isSafeInputImageReference(reference)) {
      throw new ProviderCallerError(
        'Resolved Seedream input image must be an HTTPS or base64 image data URL',
        'HUA_GEN_INVALID_CONFIG',
      )
    }
    resolved.push(reference.trim())
  }
  return resolved
}

function resolveUpstreamModel(defaultModel: string, override?: string): string {
  if (override === undefined) return defaultModel
  const trimmed = override.trim()
  if (trimmed.length === 0) {
    throw new ProviderCallerError('Volcengine Ark upstreamModel must be non-empty', 'HUA_GEN_INVALID_CONFIG')
  }
  return trimmed
}

function parseSeedreamProTask(task: ProviderTask) {
  if (task.mode !== 'sync' || task.model !== VOLCENGINE_SEEDREAM_5_PRO_KEY) {
    throw new ProviderCallerError('Expected a synchronous Seedream 5.0 Pro task', 'HUA_GEN_UNSUPPORTED')
  }
  const parsedConfig = seedreamProConfigSchema.safeParse(task.config)
  if (!parsedConfig.success || parsedConfig.data.model !== String(VOLCENGINE_SEEDREAM_5_PRO_KEY)) {
    throw new ProviderCallerError('Invalid Seedream 5.0 Pro task configuration', 'HUA_GEN_INVALID_CONFIG')
  }
  const { params, media: { inputImages } } = parsedConfig.data
  const singleInput = params.layerDecomposition || params.background === 'transparent'
  validateInputMediaConstraints(task, inputImages, singleInput ? { min: 1, max: 1 } : { min: 0, max: 10 })
  if (params.background === 'transparent') {
    const first = inputImages[0]
    if (first?.metadata?.mimeType === 'image/jpeg' || first?.metadata?.hasAlpha === false) {
      throw new ProviderCallerError(
        'Transparent image editing requires an input image with an alpha channel',
        'HUA_GEN_INVALID_CONFIG',
      )
    }
  }
  return parsedConfig.data
}

function parseSeedream55Task(task: ProviderTask) {
  if (task.mode !== 'sync' || task.model !== VOLCENGINE_SEEDREAM_5_5_KEY) {
    throw new ProviderCallerError('Expected a synchronous Seedream 5.5 task', 'HUA_GEN_UNSUPPORTED')
  }
  const parsedConfig = seedream55ConfigSchema.safeParse(task.config)
  if (!parsedConfig.success || parsedConfig.data.model !== String(VOLCENGINE_SEEDREAM_5_5_KEY)) {
    throw new ProviderCallerError('Invalid Seedream 5.5 task configuration', 'HUA_GEN_INVALID_CONFIG')
  }
  const { params, media: { inputImages } } = parsedConfig.data
  validateInputMediaConstraints(task, inputImages, params.layerDecomposition ? { min: 1, max: 1 } : { min: 0, max: 10 })
  return parsedConfig.data
}

/**
 * Create the runtime-neutral Volcengine Ark caller for Seedream 5.0 Pro.
 * @param options - Optional default endpoint prefix, upstream model override, and media resolver.
 * @returns Synchronous {@link ModelCaller} for `volcengine-ark` / Seedream 5.0 Pro.
 */
export function createVolcengineArkSeedreamProCaller(
  options: VolcengineArkSeedreamCallerOptions = {},
): ModelCaller {
  const upstreamModel = resolveUpstreamModel(VOLCENGINE_SEEDREAM_5_PRO_MODEL, options.upstreamModel)
  return {
    format: VOLCENGINE_ARK_FORMAT,
    key: VOLCENGINE_SEEDREAM_5_PRO_KEY,
    validate: parseSeedreamProTask,
    async start(task, context) {
      assertNotCancelled(context.signal)
      const { params, media: { inputImages } } = parseSeedreamProTask(task)
      const endpoint = resolveArkEndpoint(context.baseUrl ?? options.baseUrl, VOLCENGINE_ARK_IMAGE_GENERATION_PATH)
      const resolvedImages = await resolveInputImageReferences(inputImages, context, options.resolveMedia)
      const body = buildVolcengineSeedreamProRequest(context.modelAliases?.[task.model] ?? upstreamModel, params, resolvedImages)
      const response = await sendArkJsonRequest(endpoint, body, context)
      return parseVolcengineSeedreamProResponse(response.payload, params, {
        statusCode: response.status,
        ...(response.requestId === undefined ? {} : { requestId: response.requestId }),
      })
    },
  }
}

/**
 * Create the runtime-neutral Volcengine Ark caller for Seedream 5.5.
 * @param options - Optional default endpoint prefix, upstream model override, and media resolver.
 * @returns Synchronous {@link ModelCaller} for `volcengine-ark` / Seedream 5.5.
 */
export function createVolcengineArkSeedream55Caller(
  options: VolcengineArkSeedreamCallerOptions = {},
): ModelCaller {
  const upstreamModel = resolveUpstreamModel(VOLCENGINE_SEEDREAM_5_5_MODEL, options.upstreamModel)
  return {
    format: VOLCENGINE_ARK_FORMAT,
    key: VOLCENGINE_SEEDREAM_5_5_KEY,
    validate: parseSeedream55Task,
    async start(task, context) {
      assertNotCancelled(context.signal)
      const { params, media: { inputImages } } = parseSeedream55Task(task)
      const endpoint = resolveArkEndpoint(context.baseUrl ?? options.baseUrl, VOLCENGINE_ARK_IMAGE_GENERATION_PATH)
      const resolvedImages = await resolveInputImageReferences(inputImages, context, options.resolveMedia)
      const body = buildVolcengineSeedream55Request(context.modelAliases?.[task.model] ?? upstreamModel, params, resolvedImages)
      const response = await sendArkJsonRequest(endpoint, body, context)
      return parseVolcengineSeedream55Response(response.payload, params, {
        statusCode: response.status,
        ...(response.requestId === undefined ? {} : { requestId: response.requestId }),
      })
    },
  }
}

/**
 * Create all built-in Volcengine Ark Seedream image callers (Seedream 5.0 Pro and Seedream 5.5).
 * @param options - Shared default endpoint prefix and media resolver options.
 * @returns Ordered list of synchronous Seedream {@link ModelCaller} instances.
 */
export function createVolcengineArkSeedreamCallers(
  options: Omit<VolcengineArkSeedreamCallerOptions, 'upstreamModel'> = {},
): readonly ModelCaller[] {
  return [
    createVolcengineArkSeedreamProCaller(options),
    createVolcengineArkSeedream55Caller(options),
  ]
}
