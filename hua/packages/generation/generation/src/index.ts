/** Host generation service definitions, model validation, and caller routing. */

import { Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { ModelKey } from '@hua/contracts'
import { MediaObjectIdSchema, ModelKeySchema } from '@hua/contracts'
import type { MediaObjectId } from '@hua/ids'
import { z } from 'zod'
import type {
  ApiFormat,
  ConnectionSource,
  HttpTransport,
  ModelCaller as ProviderModelCaller,
  ProviderCallContext,
  ProviderPoll,
  ProviderStart,
} from '@hua/provider-callers'

/** Stable errors raised before or during a generation call. */
export const HUA_GEN_ERROR_CODES = [
  'HUA_GEN_MODEL_NOT_FOUND',
  'HUA_GEN_INVALID_CONFIG',
  'HUA_GEN_CONNECTION_MISSING',
  'HUA_GEN_UNSUPPORTED',
  'HUA_GEN_CALLER_MISSING',
  'HUA_GEN_DUPLICATE_MODEL',
  'HUA_GEN_DUPLICATE_CALLER',
  'HUA_GEN_DUPLICATE_CONNECTION',
  'HUA_GEN_INVALID_REGISTRATION',
  'HUA_GEN_PROVIDER_RETRYABLE',
  'HUA_GEN_PROVIDER_FAILED',
] as const

/** Stable generation error code. */
export type GenerationErrorCode = typeof HUA_GEN_ERROR_CODES[number]

/** A generation failure with a machine-readable code. */
export class GenerationError extends HarnessError {
  override readonly code: GenerationErrorCode

  /**
   * @param message - Safe diagnostic without secrets or request bodies.
   * @param code - Stable generation failure code.
   * @param options - Optional chained cause.
   */
  constructor(message: string, code: GenerationErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'GenerationError'
    this.code = code
  }
}

/** Generation output kind. */
export type GenerationKind = 'image' | 'video' | 'audio'

/** Media kind accepted as a model input. */
export type MediaInputKind = GenerationKind

/** A media object reference supplied to a generation model. */
export interface MediaInput {
  readonly mediaObjectId: MediaObjectId
  readonly kind: MediaInputKind
  readonly role?: 'reference' | 'first_frame' | 'last_frame' | 'input'
}

/** Input and output limits declared by one model. */
export interface ModelCapabilities {
  readonly maxInputImages?: number
  readonly maxInputVideos?: number
  readonly maxInputAudio?: number
  readonly supportsFirstFrame?: boolean
  readonly supportsLastFrame?: boolean
  readonly supportsReferenceImages?: boolean
  readonly supportsReferenceVideos?: boolean
  readonly supportsReferenceAudio?: boolean
  readonly outputKind: GenerationKind
  readonly maxOutputs?: number
}

/** A model's pricing dimensions after config parsing. */
export type PricingInput = Readonly<Record<string, number | string | boolean>>

/** A cost estimate returned without provider credentials. */
export interface CostEstimate {
  readonly currency: string
  readonly amount: number
  readonly metrics: Readonly<Record<string, number>>
}

/** Pricing implementation owned by a ModelSpec. */
export interface PricingProfile {
  readonly currency: string
  readonly estimate: (input: PricingInput) => CostEstimate
}

/** Public pricing metadata with executable code removed. */
export interface PricingProfileView {
  readonly currency: string
}

/** Input used when a ModelSpec prepares its provider configuration. */
export interface PrepareConfigInput {
  readonly params: Readonly<Record<string, unknown>>
  readonly media: readonly MediaInput[]
}

/** JSON-like provider configuration after model-specific preparation. */
export type TaskConfig = Readonly<Record<string, unknown>>

/** Parsed provider configuration accepted by a caller. */
export type ParsedTaskConfig = Readonly<Record<string, unknown>>

/** The task mode selected by a ModelSpec. */
export type TaskMode = 'sync' | 'async'

/** Model-specific semantic definition. It never performs network I/O. */
export interface ModelSpec {
  readonly key: ModelKey
  readonly kind: GenerationKind
  readonly displayName: string
  readonly description?: string
  readonly apiFormats?: readonly ApiFormat[]
  readonly paramsSchema: z.ZodType<Readonly<Record<string, unknown>>>
  readonly capabilities: ModelCapabilities
  readonly pricingProfile: PricingProfile
  /**
   * @param input - Defaults-resolved parameters and validated media references.
   * @returns Provider configuration that can be persisted by TSK.
   */
  readonly prepareConfig: (input: PrepareConfigInput) => TaskConfig
  /**
   * @param config - Provider configuration previously produced by this spec.
   * @returns Caller-ready parsed configuration.
   */
  readonly parseConfig: (config: TaskConfig) => ParsedTaskConfig
  /**
   * @param config - Caller-ready configuration.
   * @returns Whether the provider operation completes synchronously.
   */
  readonly getTaskMode: (config: ParsedTaskConfig) => TaskMode
  /**
   * @param config - Caller-ready configuration.
   * @returns Provider-independent pricing dimensions.
   */
  readonly getPricingInput: (config: ParsedTaskConfig) => PricingInput
  /**
   * @param config - Caller-ready configuration.
   * @returns Media references used by the provider request.
   */
  readonly collectInputResources: (config: ParsedTaskConfig) => readonly MediaInput[]
}

/** Public model information safe for Client and settings views. */
export interface ModelInfo {
  readonly key: ModelKey
  readonly kind: GenerationKind
  readonly displayName: string
  readonly description?: string
  readonly apiFormats: readonly ApiFormat[]
  readonly capabilities: ModelCapabilities
  readonly pricing: PricingProfileView
}

/** Public view of a ModelSpec. Executable schemas and functions are omitted. */
export type ModelSpecView = ModelInfo

/** Input accepted by {@link GenerationService.validate}. */
export interface GenerationTaskDraft {
  readonly model: ModelKey
  readonly params?: Readonly<Record<string, unknown>>
  readonly media?: readonly MediaInput[]
}

/** Runtime schema for untrusted task drafts. */
export const GenerationTaskDraftSchema = z.strictObject({
  model: ModelKeySchema,
  params: z.record(z.string(), z.unknown()).default({}),
  media: z.array(z.strictObject({
    mediaObjectId: MediaObjectIdSchema,
    kind: z.enum(['image', 'video', 'audio']),
    role: z.enum(['reference', 'first_frame', 'last_frame', 'input']).optional(),
  })).default([]),
})

/** A fully validated task passed to a provider caller. */
export interface ValidatedGeneration {
  readonly model: ModelKey
  readonly kind: GenerationKind
  readonly params: Readonly<Record<string, unknown>>
  readonly media: readonly MediaInput[]
  readonly config: TaskConfig
  readonly parsedConfig: ParsedTaskConfig
  readonly mode: TaskMode
  readonly pricingInput: PricingInput
}

/** Caller-ready task data. */
export interface ParsedTask {
  readonly model: ModelKey
  readonly config: ParsedTaskConfig
  readonly media: readonly MediaInput[]
  readonly mode: TaskMode
  readonly pricingInput: PricingInput
}

/** Host-only route for one submission. Authentication stays inside the transport. */
export interface ConnectionRoute {
  readonly submissionToken?: string
  readonly taskId?: import('@hua/ids').GenTaskId
  readonly baseUrl?: string
  readonly connectionId: import('@hua/ids').ConnectionId
  readonly source: ConnectionSource
  readonly format: ApiFormat
  readonly transport: HttpTransport
  /** Cancels this submission without changing the persisted task. */
  readonly signal?: AbortSignal
}

/** Caller contract re-exported from GEN for adapter authors. */
export type ModelCaller = ProviderModelCaller

/** Model registry owned by the Generation Service. */
export class ModelRegistry {
  readonly #models = new Map<string, ModelSpec>()

  /** Register one ModelSpec and return its disposer. */
  register(spec: ModelSpec): () => void {
    const key = parseModelKey(spec.key)
    if (this.#models.has(key)) {
      throw new GenerationError(`Model is already registered: ${key}`, 'HUA_GEN_DUPLICATE_MODEL')
    }
    this.#models.set(key, spec)
    return () => {
      if (this.#models.get(key) === spec) this.#models.delete(key)
    }
  }

  /** Return a registered spec or fail before a provider call. */
  get(key: ModelKey): ModelSpec {
    const spec = this.#models.get(String(key))
    if (spec === undefined) throw new GenerationError(`Unknown generation model: ${String(key)}`, 'HUA_GEN_MODEL_NOT_FOUND')
    return spec
  }

  /** List registered specs, optionally restricted by output kind. */
  list(kind?: GenerationKind): readonly ModelSpec[] {
    const models = [...this.#models.values()]
    return kind === undefined ? models : models.filter(spec => spec.kind === kind)
  }

  /** Return the public view for one model. */
  view(key: ModelKey): ModelSpecView {
    return modelView(this.get(key))
  }

  /** Remove all registrations during plugin disposal. */
  clear(): void { this.#models.clear() }
}

/** Caller registry keyed by API format and model, with explicit wildcard fallback. */
export class CallerRegistry {
  readonly #callers = new Map<string, Map<string, ModelCaller>>()

  /** Register a caller and return a disposer. */
  register(format: ApiFormat, model: ModelKey | '*', caller: ModelCaller): () => void {
    if (format.length === 0 || caller.format !== format || caller.key !== model) {
      throw new GenerationError('Caller registration does not match its format or model', 'HUA_GEN_INVALID_REGISTRATION')
    }
    const entries = this.#callers.get(format) ?? new Map<string, ModelCaller>()
    const key = String(model)
    if (entries.has(key)) throw new GenerationError(`Caller is already registered: ${format}/${key}`, 'HUA_GEN_DUPLICATE_CALLER')
    entries.set(key, caller)
    this.#callers.set(format, entries)
    return () => {
      if (entries.get(key) === caller) entries.delete(key)
      if (entries.size === 0) this.#callers.delete(format)
    }
  }

  /** Resolve an exact caller, then the format's wildcard caller. */
  resolve(format: ApiFormat, model: ModelKey): ModelCaller {
    const entries = this.#callers.get(format)
    const caller = entries?.get(String(model)) ?? entries?.get('*')
    if (caller === undefined) {
      throw new GenerationError(`No caller is registered for ${format}/${String(model)}`, 'HUA_GEN_CALLER_MISSING')
    }
    return caller
  }

  /** Remove all caller registrations during plugin disposal. */
  clear(): void { this.#callers.clear() }
}

/** Host-facing Generation Service. */
export interface GenerationService {
  readonly models: ModelRegistry
  readonly callers: CallerRegistry
  /** List public model information. */
  listModels(filter?: { readonly kind?: GenerationKind }): readonly ModelInfo[]
  /** Return a public model view. */
  spec(key: ModelKey): ModelSpecView
  /** Resolve defaults, validate parameters and validate media capabilities. */
  validate(draft: GenerationTaskDraft): ValidatedGeneration
  /** Estimate cost from the same parsed config passed to the caller. */
  estimate(task: ValidatedGeneration): CostEstimate
  /** Submit one validated task through the explicitly selected route. */
  submit(task: ValidatedGeneration, route: ConnectionRoute): Promise<ProviderStart>
  /** Register an API-format/model caller. */
  registerCaller(format: ApiFormat, model: ModelKey | '*', caller: ModelCaller): () => void
}

/** Concrete Generation Service implementation. */
export class HuaGenerationService implements GenerationService {
  readonly models: ModelRegistry
  readonly callers: CallerRegistry

  /**
   * @param models - Optional registry, useful for composition and tests.
   * @param callers - Optional caller registry, useful for composition and tests.
   */
  constructor(models = new ModelRegistry(), callers = new CallerRegistry()) {
    this.models = models
    this.callers = callers
  }

  listModels(filter?: { readonly kind?: GenerationKind }): readonly ModelInfo[] {
    return this.models.list(filter?.kind).map(modelView)
  }

  spec(key: ModelKey): ModelSpecView { return this.models.view(key) }

  validate(draft: GenerationTaskDraft): ValidatedGeneration {
    const parsedDraft = parseDraft(draft)
    const spec = this.models.get(parsedDraft.model)
    let params: Readonly<Record<string, unknown>>
    try {
      // Parse defaults before checking media capabilities so the same resolved config is used by estimate and submit.
      params = spec.paramsSchema.parse(parsedDraft.params)
      validateMedia(spec.capabilities, parsedDraft.media)
      const config = spec.prepareConfig({ params, media: parsedDraft.media })
      const parsedConfig = spec.parseConfig(config)
      const mode = spec.getTaskMode(parsedConfig)
      const pricingInput = spec.getPricingInput(parsedConfig)
      const media = spec.collectInputResources(parsedConfig)
      validateMedia(spec.capabilities, media)
      return { model: parsedDraft.model, kind: spec.kind, params, media, config, parsedConfig, mode, pricingInput }
    } catch (error) {
      if (error instanceof GenerationError) throw error
      throw new GenerationError(`Invalid generation config for ${String(parsedDraft.model)}`, 'HUA_GEN_INVALID_CONFIG', { cause: error })
    }
  }

  estimate(task: ValidatedGeneration): CostEstimate {
    const spec = this.models.get(task.model)
    try { return spec.pricingProfile.estimate(task.pricingInput) } catch (error) {
      throw new GenerationError(`Could not estimate generation cost for ${String(task.model)}`, 'HUA_GEN_INVALID_CONFIG', { cause: error })
    }
  }

  submit(task: ValidatedGeneration, route: ConnectionRoute): Promise<ProviderStart> {
    const spec = this.models.get(task.model)
    if (spec.apiFormats !== undefined && !spec.apiFormats.includes(route.format)) {
      throw new GenerationError(`Model ${String(task.model)} does not support ${route.format}`, 'HUA_GEN_UNSUPPORTED')
    }
    const caller = this.callers.resolve(route.format, task.model)
    const parsed: ParsedTask = {
      model: task.model,
      config: task.parsedConfig,
      media: task.media,
      mode: task.mode,
      pricingInput: task.pricingInput,
    }
    const context: ProviderCallContext = {
      connectionId: route.connectionId,
      source: route.source,
      transport: route.transport,
      ...(route.submissionToken === undefined ? {} : { submissionToken: route.submissionToken }),
      ...(route.signal === undefined ? {} : { signal: route.signal }),
      ...(route.taskId === undefined ? {} : { taskId: route.taskId }),
      ...(route.baseUrl === undefined ? {} : { baseUrl: route.baseUrl }),
    }
    return caller.start(parsed, context)
  }

  registerCaller(format: ApiFormat, model: ModelKey | '*', caller: ModelCaller): () => void {
    return this.callers.register(format, model, caller)
  }

  /** Release all registered models and callers. */
  dispose(): void {
    this.callers.clear()
    this.models.clear()
  }
}

/** Plugin name used by the Host profile. */
export const name = 'hua-generation'

/** GEN has no mandatory provider dependency. */
export const inject: readonly [] = []

declare module '@deepseek-ai/cordis' {
  interface Context { generation: GenerationService }
}

/** Install the empty registries and expose the Generation Service. */
export function apply(ctx: Context): void {
  const service = new HuaGenerationService()
  ctx.effect(() => {
    ctx.provide('generation', service)
    return () => { service.dispose() }
  }, 'hua-generation.lifecycle')
}

function parseModelKey(value: ModelKey): ModelKey {
  return ModelKeySchema.parse(String(value))
}

function parseDraft(value: GenerationTaskDraft): {
  readonly model: ModelKey
  readonly params: Readonly<Record<string, unknown>>
  readonly media: readonly MediaInput[]
} {
  const result = GenerationTaskDraftSchema.safeParse(value)
  if (!result.success) throw new GenerationError('Generation task draft is invalid', 'HUA_GEN_INVALID_CONFIG', { cause: result.error })
  return {
    model: result.data.model,
    params: result.data.params,
    media: result.data.media.map(normalizeMediaInput),
  }
}

function normalizeMediaInput(input: z.output<typeof GenerationTaskDraftSchema>['media'][number]): MediaInput {
  const { role, ...base } = input
  return role === undefined ? base : { ...base, role }
}

function validateMedia(capabilities: ModelCapabilities, media: readonly MediaInput[]): void {
  const counts = { image: 0, video: 0, audio: 0 }
  for (const input of media) {
    counts[input.kind] += 1
    if (input.role === 'first_frame' && capabilities.supportsFirstFrame !== true) {
      throw new GenerationError('The selected model does not support first-frame input', 'HUA_GEN_UNSUPPORTED')
    }
    if (input.role === 'last_frame' && capabilities.supportsLastFrame !== true) {
      throw new GenerationError('The selected model does not support last-frame input', 'HUA_GEN_UNSUPPORTED')
    }
    if (input.role === 'reference' && input.kind === 'image' && capabilities.supportsReferenceImages !== true) {
      throw new GenerationError('The selected model does not support reference images', 'HUA_GEN_UNSUPPORTED')
    }
    if (input.role === 'reference' && input.kind === 'video' && capabilities.supportsReferenceVideos !== true) {
      throw new GenerationError('The selected model does not support reference videos', 'HUA_GEN_UNSUPPORTED')
    }
    if (input.role === 'reference' && input.kind === 'audio' && capabilities.supportsReferenceAudio !== true) {
      throw new GenerationError('The selected model does not support reference audio', 'HUA_GEN_UNSUPPORTED')
    }
  }
  ensureLimit(counts.image, capabilities.maxInputImages, 'images')
  ensureLimit(counts.video, capabilities.maxInputVideos, 'videos')
  ensureLimit(counts.audio, capabilities.maxInputAudio, 'audio')
}

function ensureLimit(count: number, limit: number | undefined, label: string): void {
  if (count === 0) return
  if (limit === undefined || count > limit) {
    throw new GenerationError(`The selected model accepts at most ${limit ?? 0} ${label}`, 'HUA_GEN_UNSUPPORTED')
  }
}

function modelView(spec: ModelSpec): ModelInfo {
  return {
    key: spec.key,
    kind: spec.kind,
    displayName: spec.displayName,
    ...(spec.description === undefined ? {} : { description: spec.description }),
    apiFormats: spec.apiFormats ?? [],
    capabilities: spec.capabilities,
    pricing: { currency: spec.pricingProfile.currency },
  }
}

export type { ApiFormat, ConnectionSource, ProviderCallContext, ProviderPoll, ProviderStart }
