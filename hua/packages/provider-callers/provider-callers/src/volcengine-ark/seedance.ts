/** Ark video generation over the connection selected for one submission. */

import { ModelKeySchema, type ModelKey } from '@hua/contracts'
import { z } from 'zod'
import {
  ProviderCallerError,
  parseRetryAfterMs,
  sanitizeProviderCode,
  type ProviderCallerErrorOptions,
} from '../errors.ts'
import type {
  ModelCaller,
  ProviderCallContext,
  ProviderMediaResolver,
  ProviderOutput,
  ProviderPoll,
  ProviderStart,
  ProviderTask,
  ProviderTaskMedia,
} from '../index.ts'
import { VOLCENGINE_ARK_FORMAT, arkFailureCode, isArkRequestRejection, readArkFailure } from './http.ts'

type FailureCode = ReturnType<typeof arkFailureCode> | 'HUA_GEN_PROVIDER_RETRYABLE' | 'HUA_GEN_INVALID_CONFIG' | 'HUA_GEN_UNSUPPORTED'

/** Canonical upstream model identifier for Seedance 1.5 Pro. */
export const VOLCENGINE_SEEDANCE_1_5_PRO_MODEL = 'doubao-seedance-1-5-pro-251215'
/** Canonical upstream model identifier for Seedance 2.0. */
export const VOLCENGINE_SEEDANCE_2_0_MODEL = 'doubao-seedance-2-0-260128'
/** Canonical upstream model identifier for Seedance 2.0 Fast. */
export const VOLCENGINE_SEEDANCE_2_0_FAST_MODEL = 'doubao-seedance-2-0-fast-260128'
/** Canonical upstream model identifier for Seedance 2.0 mini. */
export const VOLCENGINE_SEEDANCE_2_0_MINI_MODEL = 'doubao-seedance-2-0-mini-260615'
/** Canonical upstream model identifier for Seedance 2.5. */
export const VOLCENGINE_SEEDANCE_2_5_MODEL = 'doubao-seedance-2-5-260628'
/** Canonical upstream model identifier for Seedance 2.5 Flash. */
export const VOLCENGINE_SEEDANCE_2_5_FLASH_MODEL = 'doubao-seedance-2-5-flash-261115'

/** Canonical ModelKey for Seedance 1.5 Pro. */
export const VOLCENGINE_SEEDANCE_1_5_PRO_KEY: ModelKey = ModelKeySchema.parse(`video/volcengine/${VOLCENGINE_SEEDANCE_1_5_PRO_MODEL}`)
/** Canonical ModelKey for Seedance 2.0. */
export const VOLCENGINE_SEEDANCE_2_0_KEY: ModelKey = ModelKeySchema.parse(`video/volcengine/${VOLCENGINE_SEEDANCE_2_0_MODEL}`)
/** Canonical ModelKey for Seedance 2.0 Fast. */
export const VOLCENGINE_SEEDANCE_2_0_FAST_KEY: ModelKey = ModelKeySchema.parse(`video/volcengine/${VOLCENGINE_SEEDANCE_2_0_FAST_MODEL}`)
/** Canonical ModelKey for Seedance 2.0 mini. */
export const VOLCENGINE_SEEDANCE_2_0_MINI_KEY: ModelKey = ModelKeySchema.parse(`video/volcengine/${VOLCENGINE_SEEDANCE_2_0_MINI_MODEL}`)
/** Canonical ModelKey for Seedance 2.5. */
export const VOLCENGINE_SEEDANCE_2_5_KEY: ModelKey = ModelKeySchema.parse(`video/volcengine/${VOLCENGINE_SEEDANCE_2_5_MODEL}`)
/** Canonical ModelKey for Seedance 2.5 Flash. */
export const VOLCENGINE_SEEDANCE_2_5_FLASH_KEY: ModelKey = ModelKeySchema.parse(`video/volcengine/${VOLCENGINE_SEEDANCE_2_5_FLASH_MODEL}`)

/** Ordered catalog ModelKeys supported by {@link VolcengineArkSeedanceCaller}. */
export const VOLCENGINE_SEEDANCE_KEYS: readonly ModelKey[] = [
  VOLCENGINE_SEEDANCE_2_0_KEY,
  VOLCENGINE_SEEDANCE_2_0_FAST_KEY,
  VOLCENGINE_SEEDANCE_1_5_PRO_KEY,
  VOLCENGINE_SEEDANCE_2_5_KEY,
  VOLCENGINE_SEEDANCE_2_0_MINI_KEY,
  VOLCENGINE_SEEDANCE_2_5_FLASH_KEY,
]

/** Host or gateway options shared across calls. Credentials belong to the per-request transport. */
export interface SeedanceCallerOptions {
  /** Optional custom error constructor for desktop TSK classification; defaults to {@link ProviderCallerError}. */
  readonly GenerationError?: new (message: string, code: FailureCode) => Error & { readonly code: string }
  /** Optional upstream model or Ark endpoint ID overriding the canonical model identifier. */
  readonly upstreamModel?: string
  /** Resolve a local object to an Ark-readable URL without sending its internal ID. */
  readonly resolveMedia?: ProviderMediaResolver
}

const taskPath = '/contents/generations/tasks'
const downloadLifetimeSeconds = 24 * 60 * 60
const PROMPT_MAX_LENGTH = 32_000
const VIDEO_RATIOS = ['16:9', '4:3', '1:1', '3:4', '9:16', '21:9', 'adaptive'] as const
const FULL_RESOLUTIONS = ['480p', '720p', '1080p'] as const
const HD_RESOLUTIONS = ['480p', '720p'] as const
const SERVICE_TIERS = ['default', 'flex'] as const
const TASK_TYPES = ['auto', 'reference', 'edit', 'extend'] as const
const OUTPUT_FORMATS = ['mp4', 'mov'] as const

interface SeedanceModelProfile {
  readonly maxDuration: number
  readonly resolutions: readonly [string, ...string[]]
  readonly defaultRatio: (typeof VIDEO_RATIOS)[number]
  readonly cameraFixed: boolean
  readonly serviceTier: boolean
  readonly watermark: boolean
  readonly webSearch: boolean
  readonly omni25: boolean
  readonly exclusiveFrames: boolean
  readonly audioNeedsVisual: boolean
  readonly maxImages: number
  readonly maxReferenceImages: number
  readonly maxVideos: number
  readonly maxAudios: number
  readonly maxTotalReferences?: number
  readonly paramsSchema: z.ZodType<ValidatedSeedanceParams>
}

const baseSeedanceParamsSchema = z.strictObject({
  prompt: z.string().trim().min(1).max(PROMPT_MAX_LENGTH),
  durationSeconds: z.union([z.literal(-1), z.number().int().min(4).max(30)]).optional(),
  ratio: z.enum(VIDEO_RATIOS).optional(),
  resolution: z.enum(FULL_RESOLUTIONS).optional(),
  returnLastFrame: z.boolean().optional(),
  generateAudio: z.boolean().optional(),
  cameraFixed: z.boolean().optional(),
  serviceTier: z.enum(SERVICE_TIERS).optional(),
  watermark: z.boolean().optional(),
  webSearch: z.boolean().optional(),
  omniReferenceTaskType: z.enum(TASK_TYPES).optional(),
  outputFormat: z.enum(OUTPUT_FORMATS).optional(),
})

type ValidatedSeedanceParams = z.output<typeof baseSeedanceParamsSchema>

function buildSeedanceParamsSchema(config: {
  readonly maxDuration: number
  readonly resolutions: readonly string[]
  readonly cameraFixed: boolean
  readonly serviceTier: boolean
  readonly watermark: boolean
  readonly webSearch: boolean
  readonly omni25: boolean
}): z.ZodType<ValidatedSeedanceParams> {
  return baseSeedanceParamsSchema.superRefine((params, ctx) => {
    const reject = (field: string) => { ctx.addIssue({ code: 'custom', path: [field], message: `Unsupported ${field}` }) }
    if (params.durationSeconds !== undefined && params.durationSeconds !== -1 && params.durationSeconds > config.maxDuration) {
      reject('durationSeconds')
    }
    if (params.resolution !== undefined && !config.resolutions.includes(params.resolution)) reject('resolution')
    if (!config.webSearch && params.webSearch === true) reject('webSearch')
    if (!config.cameraFixed && params.cameraFixed !== undefined) reject('cameraFixed')
    if (!config.serviceTier && params.serviceTier !== undefined) reject('serviceTier')
    if (!config.watermark && params.watermark !== undefined) reject('watermark')
    if (!config.omni25) {
      if (params.omniReferenceTaskType !== undefined) reject('omniReferenceTaskType')
      if (params.outputFormat !== undefined) reject('outputFormat')
    }
  })
}

function createProfile(spec: Omit<SeedanceModelProfile, 'paramsSchema'>): SeedanceModelProfile {
  return { ...spec, paramsSchema: buildSeedanceParamsSchema(spec) }
}

const seedanceProfiles = new Map<string, SeedanceModelProfile>([
  [VOLCENGINE_SEEDANCE_2_0_MODEL, createProfile({
    maxDuration: 15, resolutions: FULL_RESOLUTIONS, defaultRatio: '16:9',
    cameraFixed: false, serviceTier: false, watermark: false, webSearch: true, omni25: false,
    exclusiveFrames: false, audioNeedsVisual: false,
    maxImages: 9, maxReferenceImages: 9, maxVideos: 3, maxAudios: 3,
  })],
  [VOLCENGINE_SEEDANCE_2_0_FAST_MODEL, createProfile({
    maxDuration: 15, resolutions: HD_RESOLUTIONS, defaultRatio: '16:9',
    cameraFixed: false, serviceTier: false, watermark: false, webSearch: true, omni25: false,
    exclusiveFrames: false, audioNeedsVisual: false,
    maxImages: 9, maxReferenceImages: 9, maxVideos: 3, maxAudios: 3,
  })],
  [VOLCENGINE_SEEDANCE_1_5_PRO_MODEL, createProfile({
    maxDuration: 12, resolutions: FULL_RESOLUTIONS, defaultRatio: '16:9',
    cameraFixed: true, serviceTier: true, watermark: false, webSearch: false, omni25: false,
    exclusiveFrames: false, audioNeedsVisual: false,
    maxImages: 2, maxReferenceImages: 0, maxVideos: 0, maxAudios: 0,
  })],
  [VOLCENGINE_SEEDANCE_2_0_MINI_MODEL, createProfile({
    maxDuration: 15, resolutions: HD_RESOLUTIONS, defaultRatio: '16:9',
    cameraFixed: false, serviceTier: false, watermark: true, webSearch: true, omni25: false,
    exclusiveFrames: true, audioNeedsVisual: true,
    maxImages: 9, maxReferenceImages: 9, maxVideos: 3, maxAudios: 3, maxTotalReferences: 15,
  })],
  [VOLCENGINE_SEEDANCE_2_5_MODEL, createProfile({
    maxDuration: 30, resolutions: FULL_RESOLUTIONS, defaultRatio: 'adaptive',
    cameraFixed: false, serviceTier: false, watermark: true, webSearch: true, omni25: true,
    exclusiveFrames: true, audioNeedsVisual: false,
    maxImages: 30, maxReferenceImages: 30, maxVideos: 10, maxAudios: 10,
  })],
  [VOLCENGINE_SEEDANCE_2_5_FLASH_MODEL, createProfile({
    maxDuration: 30, resolutions: HD_RESOLUTIONS, defaultRatio: 'adaptive',
    cameraFixed: false, serviceTier: false, watermark: true, webSearch: true, omni25: true,
    exclusiveFrames: true, audioNeedsVisual: false,
    maxImages: 10, maxReferenceImages: 10, maxVideos: 5, maxAudios: 5, maxTotalReferences: 20,
  })],
])

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function httpsUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const url = URL.parse(value)
  return url?.protocol === 'https:' && !url.username && !url.password
}

function taskId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]+$/.test(value)
}

function terminalFailure(status: unknown): status is 'failed' | 'expired' {
  return status === 'failed' || status === 'expired'
}

function validMediaEntry(input: ProviderTaskMedia): boolean {
  const { kind, role } = input
  return (kind === 'image' && (role === 'first_frame' || role === 'last_frame'))
    || (role === 'reference' && (kind === 'image' || kind === 'video' || kind === 'audio'))
}

function sumKnownDuration(items: readonly ProviderTaskMedia[], minSeconds: number): number | null {
  let total = 0
  for (const item of items) {
    const duration = item.metadata?.durationSeconds
    if (duration === undefined) continue
    if (!Number.isFinite(duration) || duration < minSeconds || duration > 30) return null
    total += duration
  }
  return total > 30 ? null : total
}

function output(url: string, updatedAt: unknown): ProviderOutput {
  // Ark's execution_expires_after limits task execution, not the download window.
  const signedExpiry = new URL(url).searchParams.get('x-expires')
  const seconds = signedExpiry && /^\d+$/.test(signedExpiry)
    ? Number(signedExpiry)
    : typeof updatedAt === 'number' ? updatedAt + downloadLifetimeSeconds : undefined
  if (seconds === undefined || !Number.isSafeInteger(seconds * 1000)) return { url }
  return { url, expiresAt: seconds * 1000 }
}

function usageOf(response: Record<string, unknown>): Record<string, number> {
  const usage: Record<string, number> = {}
  if (record(response.usage)) {
    for (const field of ['completion_tokens', 'total_tokens']) {
      const value = response.usage[field]
      if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) usage[field] = value
    }
  }
  const duration = response.duration
  if (typeof duration === 'number' && Number.isFinite(duration) && duration > 0) usage.durationSeconds = duration
  return usage
}

/** One catalog Seedance model. Ark queries require the provider task ID and have no submission-token lookup window. */
export class VolcengineArkSeedanceCaller implements ModelCaller {
  readonly format = VOLCENGINE_ARK_FORMAT
  readonly supportsSubmissionTokenLookup = false
  readonly #canonicalModel: string
  readonly #model: string

  constructor(readonly key: ModelKey, private readonly options: SeedanceCallerOptions = {}) {
    const canonical = /^video\/volcengine\/(doubao-seedance-[a-z0-9-]+)$/.exec(key)?.[1]
    if (!canonical) throw this.#error('Expected an Ark Seedance model', 'HUA_GEN_UNSUPPORTED')
    this.#canonicalModel = canonical
    if (options.upstreamModel === undefined) {
      this.#model = canonical
      return
    }
    const trimmed = options.upstreamModel.trim()
    if (!trimmed || /\s/.test(trimmed)) {
      throw this.#error('Invalid Volcengine Ark upstream model identifier', 'HUA_GEN_INVALID_CONFIG')
    }
    this.#model = trimmed
  }

  #error(message: string, code: FailureCode, metadata?: ProviderCallerErrorOptions): Error & { readonly code: string } {
    const CustomError = this.options.GenerationError
    if (!CustomError) return new ProviderCallerError(message, code, metadata)
    return metadata ? Object.assign(new CustomError(message, code), metadata) : new CustomError(message, code)
  }

  #checkTask(task: ProviderTask, context?: ProviderCallContext): void {
    context?.signal?.throwIfAborted()
    if (task.mode !== 'async' || task.model !== this.key) {
      throw this.#error('Expected a matching asynchronous video task', 'HUA_GEN_UNSUPPORTED')
    }
  }

  #parseTask(task: ProviderTask, context?: ProviderCallContext): ValidatedSeedanceParams {
    this.#checkTask(task, context)
    if (!record(task.config) || (task.config.model !== undefined && task.config.model !== String(this.key))) {
      throw this.#error('Invalid Seedance task configuration', 'HUA_GEN_INVALID_CONFIG')
    }
    const rawParams = task.config.params
    if (!record(rawParams) || typeof rawParams.prompt !== 'string' || !rawParams.prompt.trim()) {
      throw this.#error('Missing Seedance prompt', 'HUA_GEN_INVALID_CONFIG')
    }
    if (rawParams.prompt.length > PROMPT_MAX_LENGTH) {
      throw this.#error('Seedance prompt exceeds maximum length', 'HUA_GEN_INVALID_CONFIG')
    }
    for (const item of task.media) {
      if (!validMediaEntry(item)) throw this.#error('Unsupported Seedance media input', 'HUA_GEN_UNSUPPORTED')
    }

    const profile = seedanceProfiles.get(this.#canonicalModel)
    const schema = profile ? profile.paramsSchema : baseSeedanceParamsSchema
    const parsed = schema.safeParse(rawParams)
    if (!parsed.success) throw this.#error('Invalid Seedance parameters', 'HUA_GEN_INVALID_CONFIG')
    const params = parsed.data
    if (!profile) return params

    let firstFrames = 0
    let lastFrames = 0
    const referenceImages: ProviderTaskMedia[] = []
    const referenceVideos: ProviderTaskMedia[] = []
    const referenceAudios: ProviderTaskMedia[] = []
    for (const item of task.media) {
      if (item.role === 'first_frame') firstFrames += 1
      else if (item.role === 'last_frame') lastFrames += 1
      else if (item.kind === 'image') referenceImages.push(item)
      else if (item.kind === 'video') referenceVideos.push(item)
      else referenceAudios.push(item)
    }
    const totalImages = firstFrames + lastFrames + referenceImages.length
    const totalReferences = referenceImages.length + referenceVideos.length + referenceAudios.length
    if (
      firstFrames > 1
      || lastFrames > 1
      || totalImages > profile.maxImages
      || referenceImages.length > profile.maxReferenceImages
      || referenceVideos.length > profile.maxVideos
      || referenceAudios.length > profile.maxAudios
      || (profile.maxTotalReferences !== undefined && totalReferences > profile.maxTotalReferences)
    ) {
      throw this.#error('Seedance media inputs exceed model capability limits', 'HUA_GEN_UNSUPPORTED')
    }

    const ratio = params.ratio ?? profile.defaultRatio
    if (profile.exclusiveFrames) {
      if (lastFrames > 0 && firstFrames === 0) {
        throw this.#error('Seedance last_frame requires first_frame', 'HUA_GEN_INVALID_CONFIG')
      }
      if (firstFrames > 0) {
        if (totalReferences > 0) {
          throw this.#error('Seedance frame inputs cannot be mixed with reference media', 'HUA_GEN_UNSUPPORTED')
        }
        if (ratio !== 'adaptive') {
          throw this.#error('Seedance frame inputs require adaptive ratio', 'HUA_GEN_INVALID_CONFIG')
        }
      }
    }
    if (profile.audioNeedsVisual && referenceAudios.length > 0 && totalImages + referenceVideos.length === 0) {
      throw this.#error('Seedance 2.0 mini audio references require an image or video input', 'HUA_GEN_INVALID_CONFIG')
    }
    if (profile.omni25) {
      const taskType = params.omniReferenceTaskType ?? 'auto'
      if ((taskType === 'edit' || taskType === 'extend') && ratio !== 'adaptive') {
        throw this.#error('Seedance edit and extend modes require adaptive ratio', 'HUA_GEN_INVALID_CONFIG')
      }
      if (taskType === 'edit' && params.durationSeconds !== undefined && params.durationSeconds !== -1) {
        throw this.#error('Seedance edit mode requires automatic duration', 'HUA_GEN_INVALID_CONFIG')
      }
      if (taskType !== 'auto' && totalReferences === 0) {
        throw this.#error('Seedance reference task type requires reference media', 'HUA_GEN_INVALID_CONFIG')
      }
      if ((taskType === 'edit' || taskType === 'extend') && referenceVideos.length === 0) {
        throw this.#error('Seedance edit and extend modes require reference video', 'HUA_GEN_UNSUPPORTED')
      }
      const minVideoSeconds = taskType === 'edit' && referenceVideos.length === 1 ? 4 : 2
      const videoSeconds = sumKnownDuration(referenceVideos, minVideoSeconds)
      const audioSeconds = sumKnownDuration(referenceAudios, 2)
      if (videoSeconds === null || audioSeconds === null || videoSeconds + audioSeconds > 30) {
        throw this.#error('Seedance reference media duration is out of bounds', 'HUA_GEN_INVALID_CONFIG')
      }
    }
    return params
  }

  /**
   * Validate a Seedance task synchronously without resolving media or sending a network request.
   * @param task - Candidate task configuration and media attachments.
   */
  validate(task: ProviderTask): void {
    this.#parseTask(task)
  }

  async #media(input: ProviderTaskMedia, context: ProviderCallContext) {
    const { kind, role } = input
    const { signal } = context
    const resolveMedia = context.resolveMedia ?? this.options.resolveMedia
    if (!resolveMedia || !validMediaEntry(input)) {
      throw this.#error('Unsupported Seedance media input', 'HUA_GEN_UNSUPPORTED')
    }
    let url: string
    try {
      url = await resolveMedia(input, signal)
    } catch {
      signal?.throwIfAborted()
      throw this.#error('Seedance input resolution failed', 'HUA_GEN_INVALID_CONFIG')
    }
    const inline = kind !== 'video' && url.startsWith(`data:${kind}/`)
    const reviewed = kind === 'image' && /^asset:\/\/[\w.-]+$/u.test(url)
    if (!reviewed && !inline && !httpsUrl(url)) {
      throw this.#error('Invalid Seedance media URL', 'HUA_GEN_INVALID_CONFIG')
    }
    const type = `${kind}_url`
    return { type, [type]: { url }, role: role === 'reference' ? `reference_${kind}` : role }
  }

  async #request(context: ProviderCallContext, method: 'POST' | 'GET' | 'DELETE', body?: string): Promise<Record<string, unknown>> {
    const { baseUrl, providerTaskId, signal } = context
    signal?.throwIfAborted()
    if (method !== 'POST' && !taskId(providerTaskId)) {
      throw this.#error('Missing or invalid Ark task ID', 'HUA_GEN_INVALID_CONFIG')
    }
    const operation = method === 'POST' ? 'videoCreate' : method === 'DELETE' ? 'videoCancel' : 'videoQuery'
    let parsedUrl = context.customEndpoint?.(operation, context.modelAliases?.[this.key] ?? this.#model, providerTaskId)
    if (!parsedUrl) {
      if (!httpsUrl(baseUrl) || /[?#]/.test(baseUrl)) {
        throw this.#error('Missing or invalid Ark endpoint', 'HUA_GEN_INVALID_CONFIG')
      }
      parsedUrl = new URL(baseUrl)
      const prefix = parsedUrl.pathname.replace(/\/+$/, '') || '/api/v3'
      parsedUrl.pathname = prefix + taskPath + (method === 'POST' ? '' : `/${providerTaskId}`)
    }
    const headers = new Headers(context.headers)
    headers.set('Content-Type', 'application/json')
    let response: Response
    try {
      response = await context.transport.request(parsedUrl.href, {
        method, headers, redirect: 'error', ...(signal && { signal }), ...(body && { body }),
      })
    } catch (error) {
      signal?.throwIfAborted()
      if (
        (this.options.GenerationError && error instanceof this.options.GenerationError && error.code === 'HUA_GEN_CONNECTION_MISSING')
        || (error instanceof ProviderCallerError && error.code === 'HUA_GEN_CONNECTION_MISSING')
      ) {
        throw error
      }
      throw this.#error('Ark request interrupted', 'HUA_GEN_PROVIDER_RETRYABLE')
    }
    signal?.throwIfAborted()
    if (!response.ok) {
      const { status } = response
      const { code: failure, providerCode, rejected } = await readArkFailure(response, signal)
      const submissionRejected = method === 'POST' && rejected
      const retryable = (method === 'POST' && !rejected) || status === 408 || status === 429 || status >= 500
      const retryAfterMs = retryable ? parseRetryAfterMs(response.headers) : undefined
      throw this.#error(`Ark returned HTTP ${status}`, retryable ? 'HUA_GEN_PROVIDER_RETRYABLE' : failure, {
        ...(submissionRejected && { submissionRejected: true }),
        ...(method !== 'POST' || status !== 429 || rejected ? { statusCode: status } : {}),
        ...(providerCode === undefined ? {} : { providerCode }),
        ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
      })
    }
    if (method === 'DELETE' && response.status === 204) return {}
    let data: unknown
    try {
      data = await response.json()
    } catch {
      signal?.throwIfAborted()
      throw this.#error('Unreadable Ark response', 'HUA_GEN_PROVIDER_RETRYABLE')
    }
    signal?.throwIfAborted()
    if (!record(data)) throw this.#error('Missing Ark response', 'HUA_GEN_PROVIDER_RETRYABLE')
    if (method === 'POST' && ('error' in data || 'code' in data)) {
      if (!isArkRequestRejection(response, data, 'video')) {
        throw this.#error('Unconfirmed Ark submission', 'HUA_GEN_PROVIDER_RETRYABLE')
      }
      const providerCode = sanitizeProviderCode(record(data.error) ? data.error.code : data.code)
      throw this.#error('Ark rejected the submission', arkFailureCode(providerCode), {
        submissionRejected: true, statusCode: response.status, ...(providerCode && { providerCode }),
      })
    }
    // Terminal tasks may carry error details in a successful GET.
    if (data.error && !(method === 'GET' && (data.status === 'cancelled' || terminalFailure(data.status)))) {
      const rawCode = record(data.error) ? (data.error.code ?? data.error.type) : undefined
      const providerCode = sanitizeProviderCode(rawCode)
      throw this.#error('Ark rejected the request', arkFailureCode(providerCode), {
        statusCode: response.status,
        ...(providerCode === undefined ? {} : { providerCode }),
      })
    }
    return data
  }

  async start(task: ProviderTask, context: ProviderCallContext): Promise<ProviderStart> {
    const params = this.#parseTask(task, context)
    const media = await Promise.all(task.media.map(input => this.#media(input, context)))
    const body = JSON.stringify({
      model: context.modelAliases?.[this.key] ?? this.#model,
      content: [{ type: 'text', text: params.prompt }, ...media],
      duration: params.durationSeconds,
      ratio: params.ratio,
      resolution: params.resolution,
      return_last_frame: params.returnLastFrame,
      generate_audio: params.generateAudio,
      camera_fixed: params.cameraFixed,
      service_tier: params.serviceTier,
      watermark: params.watermark,
      output_format: params.outputFormat,
      omni_reference_task_type: task.media.some(input => input.role === 'reference') ? params.omniReferenceTaskType : undefined,
      tools: params.webSearch && media.length === 0 ? [{ type: 'web_search' }] : undefined,
    })
    const { id } = await this.#request(context, 'POST', body)
    // Without a receipt the paid submission may have succeeded. Let TSK settle it as unknown.
    if (!taskId(id)) throw this.#error('Missing Ark submission receipt', 'HUA_GEN_PROVIDER_RETRYABLE')
    return { status: 'running', providerTaskId: id }
  }

  async #query(context: ProviderCallContext) {
    const data = await this.#request(context, 'GET')
    if (!taskId(data.id) || data.id !== context.providerTaskId) {
      throw this.#error('Mismatched Ark task ID', 'HUA_GEN_PROVIDER_FAILED')
    }
    return { providerTaskId: data.id, data }
  }

  async cancel(task: ProviderTask, context: ProviderCallContext): Promise<void> {
    this.#checkTask(task, context)
    const { data } = await this.#query(context)
    if (data.status === 'cancelled') return
    // DELETE removes finished records and returns the same empty object as a queued cancellation.
    if (data.status !== 'queued') {
      throw this.#error('Only queued Ark tasks can be cancelled', 'HUA_GEN_UNSUPPORTED')
    }
    await this.#request(context, 'DELETE')
    const confirmation = await this.#query(context)
    if (confirmation.data.status !== 'cancelled') {
      throw this.#error('Ark cancellation unconfirmed', 'HUA_GEN_PROVIDER_RETRYABLE')
    }
  }

  async poll(task: ProviderTask, context: ProviderCallContext): Promise<ProviderPoll> {
    this.#checkTask(task, context)
    const { providerTaskId, data } = await this.#query(context)
    const { status, content } = data
    if (status === 'queued' || status === 'running' || status === 'cancelled') return { status, providerTaskId }
    if (terminalFailure(status)) {
      if (content != null && (!record(content) || Object.keys(content).length > 0)) {
        throw this.#error('Conflicting Ark task result', 'HUA_GEN_PROVIDER_FAILED')
      }
      const errorCode = arkFailureCode(record(data.error) ? data.error.code : undefined)
      return { providerTaskId, status: 'failed', errorCode, errorMessage: `Ark task ${status}` }
    }
    if (status !== 'succeeded' || !record(content) || !httpsUrl(content.video_url)) {
      throw this.#error('Invalid Ark video result', 'HUA_GEN_PROVIDER_FAILED')
    }
    const outputs = [output(content.video_url, data.updated_at)]
    if (httpsUrl(content.last_frame_url)) outputs.push(output(content.last_frame_url, data.updated_at))
    const usage = usageOf(data)
    return { providerTaskId, status, outputs, ...(Object.keys(usage).length && { usage }) }
  }
}
