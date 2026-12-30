/** Host generation service definitions, model validation, and caller routing. */

import { uploadInput } from '@hua/contracts'
import { Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { CanvasError } from '@hua/canvas'
import type { CanvasService } from '@hua/canvas'
import type { CanvasNode, MediaSlotSource, ModelKey, PriceSpec, VideoDurationLimit } from '@hua/contracts'
import { MediaObjectIdSchema, ModelKeySchema, PriceSpecSchema } from '@hua/contracts'
import type { CanvasId, MediaObjectId, NodeId } from '@hua/ids'
import { z } from 'zod'
import {
  ProviderCallerError,
  type ApiFormat,
  type ConnectionSource,
  type HttpTransport,
  type ModelCaller as ProviderModelCaller,
  type ProviderCallContext,
  type ProviderPoll,
  type ProviderStart,
  type ProviderTaskMedia,
} from '@hua/provider-callers'
import { modelParamsUi } from './canvas-defaults.ts'
import { submittedParams, type CloudQuoter, type CloudQuoteTerms } from './quote.ts'

export { durationHint } from './canvas-defaults.ts'
export { frameDetails, modelParamsUi, resolveCanvasGeneration, withCanvasDefaults, sourceFrameUi } from './canvas-defaults.ts'

export {
  CloudQuoteError, quoteExpired, quoteStillValid, quoteTerms, submittedParams, taskQuote,
  type CloudQuoter, type CloudQuoteRequest, type CloudQuoteTerms,
} from './quote.ts'

/** Stable errors raised before or during a generation call. */
export const HUA_GEN_ERROR_CODES = [
  'HUA_GEN_CANVAS_UNAVAILABLE',
  'HUA_GEN_MODEL_NOT_FOUND',
  'HUA_GEN_INVALID_CONFIG',
  'HUA_GEN_REFERENCE_VIDEO_REQUIRES_HTTPS',
  'HUA_GEN_CONNECTION_MISSING',
  'HUA_GEN_UNSUPPORTED',
  'HUA_GEN_CALLER_MISSING',
  'HUA_GEN_DUPLICATE_MODEL',
  'HUA_GEN_DUPLICATE_CALLER',
  'HUA_GEN_DUPLICATE_CONNECTION',
  'HUA_GEN_INVALID_REGISTRATION',
  'HUA_GEN_PROVIDER_RETRYABLE',
  'HUA_GEN_PROVIDER_FAILED',
  'HUA_GEN_CONTENT_REJECTED',
  'HUA_GEN_REAL_PERSON_REJECTED',
] as const

/** Stable generation error code. */
export type GenerationErrorCode = typeof HUA_GEN_ERROR_CODES[number]

/** A generation failure with a machine-readable code. */
export class GenerationError extends HarnessError {
  override readonly code: GenerationErrorCode
  /** Only a provider rejection of the entire request permits another submission. */
  readonly submissionRejected?: true

  /**
   * @param message - Safe diagnostic without secrets or request bodies.
   * @param code - Stable generation failure code.
   * @param options - Optional chained cause.
   */
  constructor(message: string, code: GenerationErrorCode, options?: ErrorOptions & { readonly submissionRejected?: true }) {
    super(message, code, options)
    this.name = 'GenerationError'
    this.code = code
    if (options?.submissionRejected) this.submissionRejected = true
  }
}

/**
 * Local media diagnostics reach the client over RPC and appear in task history.
 * Never include provider data or file paths.
 */
export class InputMediaError extends GenerationError {
  readonly isDSHRemoteError: true = true
  readonly details: Readonly<Record<string, never>> = {}

  constructor(message: string, code: 'HUA_GEN_INVALID_CONFIG' | 'HUA_GEN_REFERENCE_VIDEO_REQUIRES_HTTPS' = 'HUA_GEN_INVALID_CONFIG') {
    super(message, code)
  }
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    HUA_GEN_INVALID_CONFIG: {}
    HUA_GEN_REFERENCE_VIDEO_REQUIRES_HTTPS: {}
  }
}

/**
 * Reject unsupported local reference videos even when an upstream node has no result yet.
 * @param model - Target model of a video reference slot.
 * @param capabilities - Requirements for a video reference slot.
 * @param ctx - Host for checking whether a configured route can relay the original.
 */
export function validateLocalReferenceVideo(model: ModelKey, capabilities: ModelCapabilities, ctx?: Context): void {
  if (process.env.HUA_MODEL_MODE === 'real' && capabilities.referenceVideoRequiresHttps) {
    if (ctx && ctx.bail('hua/generation/can-relay-video', model)) return
    throw new InputMediaError('此模型的参考视频只接受公网 HTTPS 地址，无法内联本机视频。请移除参考视频或改用图片。', 'HUA_GEN_REFERENCE_VIDEO_REQUIRES_HTTPS')
  }
}

/** The provider explicitly declined this submission and another connection may safely retry it. */
export class RetryableSubmissionRejection extends GenerationError {
  constructor(message: string) {
    super(message, 'HUA_GEN_PROVIDER_RETRYABLE', { submissionRejected: true })
    this.name = 'RetryableSubmissionRejection'
  }
}

/** Generation output kind. */
export type GenerationKind = 'image' | 'video' | 'audio'

/** Media kind accepted as a model input. */
export type MediaInputKind = GenerationKind

/** Optional metadata about a media input used by model-specific capability checks. */
export interface MediaInputMetadata {
  readonly mimeType?: string
  readonly hasAlpha?: boolean
  readonly durationSeconds?: number
}

/** A media object reference supplied to a generation model. */
export interface MediaInput {
  readonly mediaObjectId: MediaObjectId
  readonly kind: MediaInputKind
  readonly role?: 'reference' | 'first_frame' | 'last_frame' | 'input'
  readonly metadata?: MediaInputMetadata
}

/** Input and output limits declared by one model. */
export interface ModelCapabilities {
  readonly inlineRequestMiB?: number
  readonly maxInlineBytesExclusive?: number
  readonly acceptsWebp?: boolean
  readonly referenceVideoRequiresHttps?: boolean
  readonly exclusiveFrameMode?: boolean
  readonly adaptiveFirstFrame?: boolean
  readonly audioNeedsVisualReference?: boolean
  readonly personGenerationByMedia?: boolean
  readonly referenceDurationSeconds?: number
  readonly maxInputImages?: number
  readonly maxInputVideos?: number
  readonly maxInputAudio?: number
  readonly maxReferenceImages?: number
  readonly maxReferenceVideos?: number
  readonly maxReferenceAudio?: number
  readonly minInputImageWidth?: number
  readonly minInputImageHeight?: number
  readonly supportsFirstFrame?: boolean
  readonly supportsLastFrame?: boolean
  readonly supportsReferenceImages?: boolean
  readonly supportsReferenceVideos?: boolean
  readonly supportsReferenceAudio?: boolean
  readonly supportsLastFrameOutput?: boolean
  readonly outputKind: GenerationKind
  readonly maxOutputs?: number
}

/** Selectable option used by parameter fields and frame selectors. */
export interface ModelParamOption {
  readonly label: string
  readonly value: string
}

/** Public UI description for one model parameter field. */
export interface ModelParamField {
  readonly key: string
  readonly label: string
  readonly kind: 'select' | 'number' | 'integer' | 'boolean' | 'slider' | 'text'
  readonly section: 'basic' | 'advanced'
  readonly defaultValue?: string | number | boolean
  readonly min?: number
  readonly max?: number
  readonly step?: number
  readonly options?: readonly ModelParamOption[]
  readonly durationLimits?: readonly VideoDurationLimit[]
}

/** Output frame picker metadata across resolution and aspect-ratio axes. */
export interface ModelFrameSelector {
  readonly ratioKey?: string
  readonly ratios: readonly ModelParamOption[]
  readonly resolutionKey: string
  readonly resolutions: readonly ModelParamOption[]
  readonly sizes?: Readonly<Record<string, Readonly<Record<string, string>>>>
}

/** Public parameter UI metadata exposed by a model without executable code. */
export interface ModelParamsUi {
  readonly defaults: Readonly<Record<string, string | number | boolean>>
  readonly fields: readonly ModelParamField[]
  readonly frame?: ModelFrameSelector
}

/** Pricing metric unit billed by a model. */
export type PricingBillingMetric = 'image' | 'duration_second' | 'token'

/** A model's pricing dimensions after config parsing. */
export type PricingInput = Readonly<Record<string, number | string | boolean>>

/** A cost estimate returned without provider credentials. */
export interface CostEstimate {
  /** Host-approved direct submission. No quote or price ceiling is required. */
  readonly direct?: true
  readonly currency: string
  readonly amount: number
  readonly metrics: Readonly<Record<string, number>>
  /** Parameters that decided a cloud unit price. Omitted when every specification costs the same. */
  readonly spec?: PriceSpec
  /** Present only on cloud quotes. */
  readonly cloud?: CloudQuoteTerms
}

/** Pricing implementation owned by a ModelSpec. */
export interface PricingProfile {
  readonly currency: string
  readonly billingMetric?: PricingBillingMetric
  readonly tiers?: readonly string[]
  readonly estimate: (input: PricingInput) => CostEstimate
}

/** Public pricing metadata with executable code removed. */
export interface PricingProfileView {
  readonly currency: string
  readonly billingMetric?: PricingBillingMetric
  readonly tiers?: readonly string[]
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
  /** Names of submitted parameters that affect the unit price, such as `resolution`. */
  readonly priceParams?: readonly string[]
  readonly ui?: ModelParamsUi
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
  readonly ui?: ModelParamsUi
}

/** Public view of a ModelSpec. Executable schemas and functions are omitted. */
export type ModelSpecView = ModelInfo

/** Input accepted by {@link GenerationService.validate}. */
export interface GenerationTaskDraft {
  /** 视频输入必须先备案。与原始草稿一起确认和持久化，不下发为模型参数。 */
  readonly realPersonMode?: boolean
  readonly model: ModelKey
  readonly params?: Readonly<Record<string, unknown>>
  readonly media?: readonly MediaInput[]
}

/** Runtime schema for untrusted task drafts. */
export const GenerationTaskDraftSchema = z.strictObject({
  realPersonMode: z.boolean().optional(),
  model: ModelKeySchema,
  params: z.record(z.string(), z.unknown()).default({}),
  media: z.array(z.strictObject({
    mediaObjectId: MediaObjectIdSchema,
    kind: z.enum(['image', 'video', 'audio']),
    role: z.enum(['reference', 'first_frame', 'last_frame', 'input']).optional(),
    metadata: z.strictObject({
      mimeType: z.string().trim().min(1).max(200).optional(),
      hasAlpha: z.boolean().optional(),
      durationSeconds: z.number().optional(),
    }).optional(),
  })).default([]),
})

/** A fully validated task passed to a provider caller. */
export interface ValidatedGeneration {
  readonly capabilities?: ModelCapabilities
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

/** 本地媒体库为单个输入槽位准备的预校验上传描述。 */
export interface PreparedCloudMediaInput {
  readonly slot: string
  readonly mime: string
  readonly bytes: string
  readonly sha256: string
  readonly body: Uint8Array | ReadableStream<Uint8Array>
}

/** 将任务的 `ProviderTaskMedia` 解析为预签名上传所需的摘要、大小与字节流。 */
export type CloudMediaInputPreparer = (
  media: ProviderTaskMedia,
  index: number,
  signal?: AbortSignal,
) => Promise<PreparedCloudMediaInput>

/**
 * One attempt can supply verified media and commit the upload IDs, or reuse IDs already saved for that key.
 * Restart recovery only queries the receipt and never invokes these callbacks.
 */
export type CloudMediaInputs = {
  readonly prepareInput: CloudMediaInputPreparer
  /** The caller must wait for approval and ID persistence. Rejection prevents the paid request. */
  readonly onInputsPrepared: (submissionToken: string, inputIds: readonly string[]) => void | Promise<void>
} | { readonly inputIds: readonly string[] }

/** Host-only route for one submission. Authentication stays inside the transport. */
export interface ConnectionRoute {
  /** Host 通知提交方模型和调用器均已就绪，即将进入 BYOK 调用器。 */
  readonly beforeStart?: () => void
  readonly cloudInputs?: CloudMediaInputs
  /** Host-only input lookup scoped to one approved attempt. */
  readonly resolveMedia?: NonNullable<ProviderCallContext['resolveMedia']>
  readonly submissionToken?: string
  readonly taskId?: import('@hua/ids').GenTaskId
  readonly baseUrl?: string
  readonly customEndpoint?: NonNullable<ProviderCallContext['customEndpoint']>
  /** The upstream's own model names by model key, from the connection. */
  readonly modelAliases?: Readonly<Record<string, string>>
  /** 连接的普通配置，不含签名器使用的密钥。 */
  readonly settings?: Readonly<Record<string, string>>
  readonly connectionId: import('@hua/ids').ConnectionId
  readonly source: ConnectionSource
  readonly format: ApiFormat
  readonly transport: HttpTransport
  /** Pinned cloud account identity when `source === 'cloud'`. */
  readonly cloudAccountId?: string
  /** Pinned cloud environment origin when `source === 'cloud'`. */
  readonly cloudEnvironment?: string
  /** Cancels this submission without changing the persisted task. */
  readonly signal?: AbortSignal
  /** Whether a signed output link points at a trusted object-storage host. Cloud downloads require it. */
  readonly acceptsDownload?: (url: string) => boolean
}

/** Caller contract re-exported from GEN for adapter authors. */
export type ModelCaller = ProviderModelCaller

/** Model registry owned by the Generation Service. */
export class ModelRegistry {
  readonly #models = new Map<string, ModelSpec>()
  readonly #channels = new Map<ModelKey, Set<ApiFormat>>()

  /**
   * 为现有模型增加独立渠道，不改写原插件的参数、价格或格式。
   * @param key 已注册的模型。
   * @param format 仅该渠道使用的报文格式。
   * @returns 移除该格式的清理函数。
   */
  registerFormat(key: ModelKey, format: ApiFormat): () => void {
    const spec = this.get(key)
    const formats = this.#channels.get(key) ?? new Set<ApiFormat>()
    if (!format || spec.apiFormats?.includes(format) || formats.has(format)) {
      throw new GenerationError('模型的渠道格式无效或重复', 'HUA_GEN_INVALID_REGISTRATION')
    }
    formats.add(format)
    this.#channels.set(key, formats)
    return () => {
      if (formats.delete(format) && !formats.size && this.#channels.get(key) === formats) this.#channels.delete(key)
    }
  }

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

  /** Check whether a model key is currently registered. */
  has(key: ModelKey): boolean { return this.#models.has(String(key)) }

  /** Return a registered spec or fail before a provider call. */
  get(key: ModelKey): ModelSpec {
    const spec = this.#models.get(String(key))
    if (spec === undefined) throw new GenerationError(`Unknown generation model: ${String(key)}`, 'HUA_GEN_MODEL_NOT_FOUND')
    const formats = this.#channels.get(key)
    return formats ? { ...spec, apiFormats: [...(spec.apiFormats ?? []), ...formats] } : spec
  }

  /** List registered specs, optionally restricted by output kind. */
  list(kind?: GenerationKind): readonly ModelSpec[] {
    const models = [...this.#models.values()].map(spec => this.get(spec.key))
    return kind === undefined ? models : models.filter(spec => spec.kind === kind)
  }

  /** Return the public view for one model. */
  view(key: ModelKey): ModelSpecView {
    return modelView(this.get(key))
  }

  /** Remove all registrations during plugin disposal. */
  clear(): void { this.#models.clear(); this.#channels.clear() }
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
  /**
   * Read and validate a single snapshot for estimation or task creation.
   * @param canvasId - Host-resolved canvas identity.
   * @param nodeId - Image generation node on that canvas.
   * @returns The draft accepted by validate, before model-specific transforms.
   */
  fromCanvasNode(canvasId: CanvasId, nodeId: NodeId): GenerationTaskDraft
  /**
   * @param draft 保存的草稿或待提交的输入。
   * @param phase 默认检查新提交的中转条件。核对已有回执和结果时只校验模型、参数与媒体规格。
   * @returns 解析后的模型配置与输入。
   */
  validate(draft: GenerationTaskDraft, phase?: 'submission' | 'recovery'): ValidatedGeneration
  /** Estimate cost from the same parsed config passed to the caller. */
  estimate(task: ValidatedGeneration): CostEstimate
  /**
   * @param task - Validated task to price.
   * @returns The price-relevant parameters read from the configuration that will be submitted, if the model declares any.
   */
  priceSpec(task: ValidatedGeneration): PriceSpec | undefined
  /**
   * Price a task for its billing source. Free, and never falls back to another source.
   * @param task - Validated task to price.
   * @param source - BYOK returns the local reference estimate. Cloud asks the account's price service.
   * @param signal - Cancels the cloud request.
   * @returns A quote that can be shown, approved and persisted.
   * @throws CloudQuoteError when no cloud price is available.
   */
  quote(task: ValidatedGeneration, source: ConnectionSource, signal: AbortSignal, direct?: boolean): Promise<CostEstimate>
  /**
   * @param quoter - Cloud price provider for image and video tasks.
   * @returns Disposer removing the provider.
   */
  registerCloudQuoter(quoter: CloudQuoter): () => void
  /** Submit one validated task through the explicitly selected route. */
  submit(task: ValidatedGeneration, route: ConnectionRoute): Promise<ProviderStart>
  /** Register an API-format/model caller. */
  registerCaller(format: ApiFormat, model: ModelKey | '*', caller: ModelCaller): () => void
}

/** Concrete Generation Service implementation. */
export class HuaGenerationService implements GenerationService {
  readonly models: ModelRegistry
  readonly callers: CallerRegistry
  #cloudQuoter: CloudQuoter | undefined

  /**
   * @param models - Optional registry, useful for composition and tests.
   * @param callers - Optional caller registry, useful for composition and tests.
   * @param canvas - Current canvas reader, optional for standalone model providers.
   * @param ctx - Host with a dynamically available video relay.
   */
  constructor(
    models = new ModelRegistry(),
    callers = new CallerRegistry(),
    private readonly canvas?: () => Pick<CanvasService, 'read'> | undefined,
    private readonly ctx?: Context,
  ) {
    this.models = models
    this.callers = callers
  }

  listModels(filter?: { readonly kind?: GenerationKind }): readonly ModelInfo[] {
    return this.models.list(filter?.kind).map(modelView)
  }

  spec(key: ModelKey): ModelSpecView { return this.models.view(key) }

  fromCanvasNode(canvasId: CanvasId, nodeId: NodeId): GenerationTaskDraft {
    const canvas = this.canvas?.()
    if (!canvas) throw new GenerationError('Canvas service unavailable', 'HUA_GEN_CANVAS_UNAVAILABLE')
    const nodes = new Map(canvas.read(canvasId).nodes.map(node => [node.id, node.data]))
    const data = nodes.get(nodeId)
    if (!data) throw new CanvasError('Generation node not found', 'HUA_CANVAS_NODE_NOT_FOUND')
    if (data.nodeType !== 'image_generation') {
      throw new GenerationError('Select an image generation node', 'HUA_GEN_UNSUPPORTED')
    }
    if (!data.model || !data.prompt.trim()) {
      throw new GenerationError('Select a model and enter a prompt', 'HUA_GEN_INVALID_CONFIG')
    }
    const spec = this.models.get(data.model)
    if (spec.kind !== 'image' || spec.capabilities.outputKind !== 'image') {
      throw new GenerationError('Select an image generation model', 'HUA_GEN_UNSUPPORTED')
    }
    const media: MediaInput[] = []
    for (const slot of (data.mediaSlots.inputImages ?? []).toSorted((a, b) => a.order - b.order)) {
      const mediaObjectId = referenceImage(slot.source, nodes)
      if (mediaObjectId !== undefined) {
        media.push({ mediaObjectId, kind: 'image', role: 'reference' })
      } else if (slot.required) {
        throw new GenerationError('A required reference image is unavailable', 'HUA_GEN_INVALID_CONFIG')
      }
    }
    const draft = { model: data.model, params: { ...data.params, prompt: data.prompt }, media }
    this.validate(draft)
    return draft
  }

  validate(draft: GenerationTaskDraft, phase: 'submission' | 'recovery' = 'submission'): ValidatedGeneration {
    const parsedDraft = parseDraft(draft)
    const spec = this.models.get(parsedDraft.model)
    let params: Readonly<Record<string, unknown>>
    try {
      // Parse defaults before checking media capabilities so the same resolved config is used by estimate and submit.
      params = spec.paramsSchema.parse(parsedDraft.params)
      if (phase === 'submission' && parsedDraft.media.some(item => item.kind === 'video')) validateLocalReferenceVideo(parsedDraft.model, spec.capabilities, this.ctx)
      validateMedia(spec.capabilities, parsedDraft.media)
      const config = spec.prepareConfig({ params, media: parsedDraft.media })
      const parsedConfig = spec.parseConfig(config)
      const mode = spec.getTaskMode(parsedConfig)
      const pricingInput = spec.getPricingInput(parsedConfig)
      const media = spec.collectInputResources(parsedConfig)
      validateMedia(spec.capabilities, media)
      return { model: parsedDraft.model, kind: spec.kind, capabilities: spec.capabilities, params, media, config, parsedConfig, mode, pricingInput }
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

  priceSpec(task: ValidatedGeneration): PriceSpec | undefined {
    const names = this.models.get(task.model).priceParams
    if (!names?.length) return undefined
    const params = submittedParams(task.parsedConfig)
    const spec = PriceSpecSchema.safeParse(Object.fromEntries(names.map((name) => {
      const value = params[name]
      return [name, typeof value === 'number' || typeof value === 'boolean' ? String(value) : value]
    })))
    if (!spec.success) {
      throw new GenerationError(`Missing price parameters for ${String(task.model)}`, 'HUA_GEN_INVALID_CONFIG', { cause: spec.error })
    }
    return spec.data
  }

  async quote(task: ValidatedGeneration, source: ConnectionSource, signal: AbortSignal, direct?: boolean): Promise<CostEstimate> {
    signal.throwIfAborted()
    if (direct) {
      if (source === 'byok') {
        try {
          return { ...this.estimate(task), direct: true }
        } catch (error) {
          if (!(error instanceof GenerationError)) throw error
          return { currency: 'UNPRICED', amount: 0, metrics: {}, direct: true }
        }
      }
      if (task.kind === 'audio' || !this.#cloudQuoter) throw new GenerationError('Cloud generation is unavailable', 'HUA_GEN_CONNECTION_MISSING')
      const binding = await this.#cloudQuoter({ model: task.model, kind: task.kind, metrics: {}, direct: true }, signal)
      return { ...binding, direct: true }
    }
    const reference = this.estimate(task)
    if (source === 'byok') return reference
    if (task.kind === 'audio') throw new GenerationError('Cloud audio generation is unavailable', 'HUA_GEN_UNSUPPORTED')
    if (!this.#cloudQuoter) throw new GenerationError('No cloud price service is available', 'HUA_GEN_CONNECTION_MISSING')
    const spec = this.priceSpec(task)
    return this.#cloudQuoter({ model: task.model, kind: task.kind, metrics: reference.metrics, ...(spec && { spec }) }, signal)
  }

  registerCloudQuoter(quoter: CloudQuoter): () => void {
    if (this.#cloudQuoter) throw new GenerationError('A cloud price service is already registered', 'HUA_GEN_INVALID_REGISTRATION')
    this.#cloudQuoter = quoter
    return () => {
      if (this.#cloudQuoter === quoter) this.#cloudQuoter = undefined
    }
  }

  submit(task: ValidatedGeneration, route: ConnectionRoute): Promise<ProviderStart> {
    const spec = this.models.get(task.model)
    // A pinned gateway uses its own wire format even for models with BYOK-specific callers.
    const gateway = route.source === 'cloud' && route.format === 'hua-cloud'
    if (!gateway && spec.apiFormats !== undefined && !spec.apiFormats.includes(route.format)) {
      throw new GenerationError(`Model ${String(task.model)} does not support ${route.format}`, 'HUA_GEN_UNSUPPORTED')
    }
    if (task.media.some(item => item.kind === 'video')) validateLocalReferenceVideo(task.model, spec.capabilities, route.source === 'byok' && route.resolveMedia ? this.ctx : undefined)
    if (process.env.HUA_MODEL_MODE === 'real' && route.source === 'byok' && task.media.length && !route.resolveMedia) {
      throw new InputMediaError('媒体解析服务不可用，请检查媒体库是否已启用。')
    }
    const caller = this.callers.resolve(route.format, task.model)
    const parsed: ParsedTask = {
      model: task.model,
      config: task.parsedConfig,
      media: task.media,
      mode: task.mode,
      pricingInput: task.pricingInput,
    }
    const context: ProviderCallContext & Pick<ConnectionRoute, 'cloudInputs'> = {
      ...(gateway && route.cloudInputs && { cloudInputs: route.cloudInputs }),
      connectionId: route.connectionId,
      source: route.source,
      transport: route.transport,
      ...(route.resolveMedia && { resolveMedia: route.resolveMedia }),
      ...(route.submissionToken === undefined ? {} : { submissionToken: route.submissionToken }),
      ...(route.signal === undefined ? {} : { signal: route.signal }),
      ...(route.taskId === undefined ? {} : { taskId: route.taskId }),
      ...(route.baseUrl === undefined ? {} : { baseUrl: route.baseUrl }),
      ...(route.customEndpoint && { customEndpoint: route.customEndpoint }),
      ...(route.settings && { settings: route.settings }),
      ...(route.modelAliases === undefined ? {} : { modelAliases: route.modelAliases }),
      ...(route.cloudAccountId === undefined ? {} : { cloudAccountId: route.cloudAccountId }),
      ...(route.cloudEnvironment === undefined ? {} : { cloudEnvironment: route.cloudEnvironment }),
    }
    if (route.source === 'byok') route.beforeStart?.()
    try {
      return Promise.resolve(caller.start(parsed, context)).catch(normalizeCallerError)
    } catch (error) {
      normalizeCallerError(error)
    }
  }

  registerCaller(format: ApiFormat, model: ModelKey | '*', caller: ModelCaller): () => void {
    return this.callers.register(format, model, caller)
  }

  /** Release all registered models and callers. */
  dispose(): void {
    this.callers.clear()
    this.models.clear()
    this.#cloudQuoter = undefined
  }
}

/** Plugin name used by the Host profile. */
export const name = 'hua-generation'

/** GEN has no mandatory provider dependency. */
export const inject: readonly [] = []

declare module '@deepseek-ai/cordis' {
  interface Context { generation: GenerationService }
  interface Events {
    /**
     * 是否有配置完成的参考视频中转，预检不会预留连接或上传文件。
     * @mode bail
     * @param model 当前视频模型。
     */
    'hua/generation/can-relay-video'(model: GenerationTaskDraft['model']): true | undefined
  }
}

/** Install the empty registries and expose the Generation Service. */
export function apply(ctx: Context): void {
  const service = new HuaGenerationService(undefined, undefined, () => ctx.get('canvas'), ctx)
  ctx.effect(() => {
    ctx.provide('generation', service)
    return () => { service.dispose() }
  }, 'hua-generation.lifecycle')
  new GenerationRemoteController(ctx)
}

/** Remote model metadata and validation queries for settings and creation UI. */
export class GenerationRemoteController extends TypertRemoteService {
  static inject = ['remoteAccess', 'typert', 'typertGateway', 'generation']

  constructor(ctx: Context) { super(ctx, 'generationRemote', { namespace: 'generation' }) }

  /** List safe model metadata, optionally filtered by output kind. */
  @Remote('models')
  models(filter?: { readonly kind?: GenerationKind }): readonly ModelInfo[] {
    return this.ctx.generation.listModels(filter)
  }

  /** Read one model's public capabilities and UI parameter metadata. */
  @Remote('spec')
  spec(key: string): ModelSpecView { return this.ctx.generation.spec(ModelKeySchema.parse(key)) }
}

function referenceImage(source: MediaSlotSource, nodes: ReadonlyMap<NodeId, CanvasNode['data']>): MediaObjectId | undefined {
  if (source.type === 'media_object') return source.mediaObjectId
  const upstream = nodes.get(source.nodeId)
  if (upstream?.nodeType === 'local_upload') {
    if (upstream.media && upstream.media.kind !== 'image') {
      throw new GenerationError('An image input requires an image', 'HUA_GEN_UNSUPPORTED')
    }
    return uploadInput(upstream)
  }
  if (upstream?.nodeType !== 'image_generation') return undefined
  const { selected, versions } = upstream.mediaView
  if (!selected) return versions.at(-1)?.annotation?.original
  return versions.find(version => version.taskId === selected.taskId)?.mediaIds[selected.index]
}

function parseModelKey(value: ModelKey): ModelKey {
  return ModelKeySchema.parse(String(value))
}

function normalizeCallerError(error: unknown): never {
  if ((error instanceof ProviderCallerError || error instanceof GenerationError) && error.submissionRejected &&
    error.code === 'HUA_GEN_PROVIDER_RETRYABLE' && 'statusCode' in error && error.statusCode === 429) {
    throw new RetryableSubmissionRejection(error.message)
  }
  if (error instanceof ProviderCallerError) {
    throw new GenerationError(error.message, error.code, {
      cause: error, ...(error.submissionRejected && { submissionRejected: true }),
    })
  }
  throw error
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
  const { role, metadata, ...base } = input
  const cleanMetadata = metadata === undefined ? undefined : {
    ...(metadata.mimeType === undefined ? {} : { mimeType: metadata.mimeType }),
    ...(metadata.hasAlpha === undefined ? {} : { hasAlpha: metadata.hasAlpha }),
    ...(metadata.durationSeconds === undefined ? {} : { durationSeconds: metadata.durationSeconds }),
  }
  return {
    ...base,
    ...(role === undefined ? {} : { role }),
    ...(cleanMetadata === undefined || Object.keys(cleanMetadata).length === 0 ? {} : { metadata: cleanMetadata }),
  }
}

function validateMedia(capabilities: ModelCapabilities, media: readonly MediaInput[]): void {
  const counts = { image: 0, video: 0, audio: 0 }
  const references = { image: 0, video: 0, audio: 0 }
  let firstFrames = 0
  let lastFrames = 0
  for (const input of media) {
    counts[input.kind] += 1
    if (input.role === 'first_frame') {
      if (capabilities.supportsFirstFrame !== true || input.kind !== 'image') {
        throw new GenerationError('The selected model does not support first-frame input', 'HUA_GEN_UNSUPPORTED')
      }
      firstFrames += 1
    }
    if (input.role === 'last_frame') {
      if (capabilities.supportsLastFrame !== true || input.kind !== 'image') {
        throw new GenerationError('The selected model does not support last-frame input', 'HUA_GEN_UNSUPPORTED')
      }
      lastFrames += 1
    }
    if (input.role === 'reference') {
      references[input.kind] += 1
      if (input.kind === 'image' && capabilities.supportsReferenceImages !== true) {
        throw new GenerationError('The selected model does not support reference images', 'HUA_GEN_UNSUPPORTED')
      }
      if (input.kind === 'video' && capabilities.supportsReferenceVideos !== true) {
        throw new GenerationError('The selected model does not support reference videos', 'HUA_GEN_UNSUPPORTED')
      }
      if (input.kind === 'audio' && capabilities.supportsReferenceAudio !== true) {
        throw new GenerationError('The selected model does not support reference audio', 'HUA_GEN_UNSUPPORTED')
      }
    }
  }
  if (firstFrames > 1) {
    throw new GenerationError('The selected model accepts at most 1 first-frame image', 'HUA_GEN_UNSUPPORTED')
  }
  if (lastFrames > 1) {
    throw new GenerationError('The selected model accepts at most 1 last-frame image', 'HUA_GEN_UNSUPPORTED')
  }
  ensureLimit(counts.image, capabilities.maxInputImages, 'images')
  ensureLimit(counts.video, capabilities.maxInputVideos, 'videos')
  ensureLimit(counts.audio, capabilities.maxInputAudio, 'audio')
  if (capabilities.maxReferenceImages !== undefined) ensureLimit(references.image, capabilities.maxReferenceImages, 'reference images')
  if (capabilities.maxReferenceVideos !== undefined) ensureLimit(references.video, capabilities.maxReferenceVideos, 'reference videos')
  if (capabilities.maxReferenceAudio !== undefined) ensureLimit(references.audio, capabilities.maxReferenceAudio, 'reference audio')
}

function ensureLimit(count: number, limit: number | undefined, label: string): void {
  if (count === 0) return
  if (limit === undefined || count > limit) {
    throw new GenerationError(`The selected model accepts at most ${limit ?? 0} ${label}`, 'HUA_GEN_UNSUPPORTED')
  }
}

function cloneParamsUi(ui: ModelParamsUi): ModelParamsUi {
  return {
    defaults: { ...ui.defaults },
    fields: ui.fields.map(field => ({
      ...field,
      ...(field.durationLimits && { durationLimits: structuredClone(field.durationLimits) }),
      ...(field.options === undefined ? {} : { options: field.options.map(option => ({ ...option })) }),
    })),
    ...(ui.frame === undefined ? {} : {
      frame: {
        ...(ui.frame.ratioKey === undefined ? {} : { ratioKey: ui.frame.ratioKey }),
        ratios: ui.frame.ratios.map(option => ({ ...option })),
        resolutionKey: ui.frame.resolutionKey,
        resolutions: ui.frame.resolutions.map(option => ({ ...option })),
        ...(ui.frame.sizes === undefined ? {} : {
          sizes: Object.fromEntries(
            Object.entries(ui.frame.sizes).map(([resolution, row]) => [resolution, { ...row }]),
          ),
        }),
      },
    }),
  }
}

function modelView(spec: ModelSpec): ModelInfo {
  return {
    key: spec.key,
    kind: spec.kind,
    displayName: spec.displayName,
    ...(spec.description === undefined ? {} : { description: spec.description }),
    apiFormats: [...(spec.apiFormats ?? [])],
    capabilities: { ...spec.capabilities },
    pricing: {
      currency: spec.pricingProfile.currency,
      ...(spec.pricingProfile.billingMetric === undefined ? {} : { billingMetric: spec.pricingProfile.billingMetric }),
      ...(spec.pricingProfile.tiers === undefined ? {} : { tiers: [...spec.pricingProfile.tiers] }),
    },
    ...(spec.ui || spec.kind === 'video' ? { ui: cloneParamsUi(modelParamsUi(spec)) } : {}),
  }
}

export type { ApiFormat, ConnectionSource, ProviderCallContext, ProviderPoll, ProviderStart }
