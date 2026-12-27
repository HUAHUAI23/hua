/** Host `hua-cloud` LLM adapter definition, billing lookup and Cordis plugin entry (CLD-CLIENT §2、§3.4). */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-fs'
import { brandString } from '@deepseek-ai/dsh-brand'
import { requestImageDimensions, type AttachmentStore } from '@deepseek-ai/dsh-attachment'
import type { ImageAttachmentRef, ImageRequestTarget } from '@deepseek-ai/dsh-attachment/types'
import {
  attributionHeaders,
  contentHasImage,
  LlmAdapter,
  LlmError,
  offloadedImageText,
  projectOffloadedImages,
  resolveImageAttachmentAccess,
  resolveRetryPolicy,
  type AppIdentity,
  type GenerateOptions,
  type ImageAttachmentAccess,
  type LlmModelBadge,
  type LlmModelInfo,
  type LlmProviderInfo,
  type LlmResolvedModelInfo,
  type PreparedAdapterCall,
  type ProviderRequestId,
  type ResolvedRetryPolicy,
  type StreamChunk,
} from '@deepseek-ai/dsh-llm'
import { requestImageBudgetFailure, uniqueRequestImageRefs } from '@deepseek-ai/dsh-llm/message'
import {
  AccountError,
  CloudHttpError,
  createFakeCloudAccess,
  failedBeforeDelivery,
  readCloudHttpError,
  type AccountBinding,
  type CloudAccess,
  type CloudChatMessagePayload,
  type CloudChatRequestBody,
} from '@hua/account'
import { FakeConnectionsService, followCloudModels, type CloudCatalogSource, type ConnectionsService } from '@hua/connections'
import type { CloudBillingChangedEvent } from '@hua/entitlement'
import { uuidv7 } from '@hua/ids'
import { bindProductCatalog } from './product-catalog.ts'
import { readCloudLlmModels } from './catalog.ts'
import {
  createFakeCloudChatBundle,
  FakeCloudChatGateway,
  HUA_CLOUD_LLM_PROVIDER,
  parseCloudChatCallFromWire,
  parseCloudChatSse,
  serializeCloudChatMessages,
  type CloudChatCallSnapshot,
  type CloudImageLimits,
  type CloudLlmCatalogModel,
  type FakeChatStreamScenario,
} from './protocol.ts'
import { ChatReconciler, resolveChatLookupPolicy, type ChatLookupPolicy } from './reconcile.ts'

export { DEFAULT_CHAT_LOOKUP_POLICY, type ChatLookupPolicy } from './reconcile.ts'
export {
  createFakeCloudChatBundle,
  FakeCloudChatGateway,
  HUA_CLOUD_LLM_PROVIDER,
  parseCloudChatCallFromWire,
  parseCloudChatSse,
  serializeCloudChatMessages,
  type CloudChatCallSnapshot,
  type CloudImageLimits,
  type CloudLlmCatalogModel,
  type FakeChatStreamScenario,
}

/** Hua Desktop 归因标识，不含上游底座品牌字样。 */
export const HUA_CLOUD_APP_IDENTITY: AppIdentity = Object.freeze({
  product: 'hua-desktop',
  version: '0.2.3-alpha.4',
  url: 'https://github.com/HUAHUAI23/hua',
})

/** 禁用会重新发起整轮付费对话调用的外层自动重试策略。 */
export const NO_PAID_CALL_RETRY_POLICY: ResolvedRetryPolicy = resolveRetryPolicy({
  mode: 'normal',
  maxRetries: 0,
}, 'hua-llm-cloud.retry')

const DEFAULT_MAX_TOKENS = 4096

/** 选择器在纯文字模型旁显示的标签，Client 直接显示 adapter 提供的文案。 */
const TEXT_ONLY_BADGE: LlmModelBadge = {
  text: { en: 'No image input', zh: '不支持看图' },
  tone: 'neutral',
}

/** 记录在 Host 内存中的最近一次对话调用键，按账号隔离，供断流后按键查账。 */
export interface TrackedCloudChatCall {
  readonly idempotencyKey: string
  readonly model: string
  readonly callId?: string
}

/** `CloudLlmAdapter` 所需的 Host 依赖。 */
export interface CloudLlmAdapterOptions {
  readonly account: CloudAccess
  readonly connections: Pick<ConnectionsService, 'sourceFor' | 'select'>
  readonly listCatalogModels?: () => readonly CloudLlmCatalogModel[]
  readonly createIdempotencyKey?: () => string
  readonly onBillingChanged?: (event: CloudBillingChangedEvent) => void
  /** 结果未知时按键查账的次数与退避。 */
  readonly lookup?: Partial<ChatLookupPolicy>
  readonly appIdentity?: AppIdentity
  /** 发送时读取附件服务，缺少时含图请求报错。 */
  readonly resolveAttachments?: () => AttachmentStore | undefined
  /** 查询模型工具可读取的原图路径。 */
  readonly resolveImageAccess?: (attachments: AttachmentStore, ref: ImageAttachmentRef) => ImageAttachmentAccess | undefined
}

function inputModalities(model: CloudLlmCatalogModel | undefined): ('text' | 'image')[] {
  return model?.images ? ['text', 'image'] : ['text']
}

function imageTarget(ref: ImageAttachmentRef, { maxEdge, maxBytes }: CloudImageLimits): ImageRequestTarget {
  return {
    ...requestImageDimensions(ref.width, ref.height, Infinity, maxEdge, maxEdge),
    maxImageBytes: maxBytes,
    imageTargetBytes: maxBytes,
  }
}

/** 付费请求可能已被网关受理的失败。不带网关错误码的 5xx 来自中间代理，同样无法确定是否受理。 */
function outcomeUnknown(error: unknown): boolean {
  if (error instanceof CloudHttpError) return error.status >= 500 && error.codeInferred
  if (error instanceof AccountError) {
    return error.code === 'HUA_ACCOUNT_UNAVAILABLE' && error.cause !== undefined && !failedBeforeDelivery(error.cause)
  }
  return true
}

/** 只保留稳定错误码。结果未知时统一为 `HUA_GW_OUTCOME_UNKNOWN`，由调用方按原键查账。 */
function toLlmError(error: unknown, callId?: string): LlmError {
  if (error instanceof LlmError) return error
  const code = !outcomeUnknown(error) && (error instanceof CloudHttpError || error instanceof AccountError)
    ? error.code
    : 'HUA_GW_OUTCOME_UNKNOWN'
  return LlmError.fromFailure({
    code,
    message: code,
    ...(error instanceof CloudHttpError ? { status: error.status } : {}),
    ...(callId === undefined ? {} : { requestId: brandString<ProviderRequestId>(callId) }),
  }, { cause: error })
}

/** 网关已有该调用键的记录，或无法确定是否受理，需要按键查账。 */
const LOOKUP_CODES: ReadonlySet<string> = new Set([
  'HUA_GW_OUTCOME_UNKNOWN', 'HUA_GW_STREAM_NOT_REPLAYABLE', 'HUA_GW_KEY_CONFLICT',
])

/**
 * Hua 云端 LLM Adapter：固定 `hua-cloud` 路由，每次请求生成新的 UUIDv7 幂等键，
 * 结果未知或中途中断时在后台按原键免费查账，绝不重放正文。
 */
export class CloudLlmAdapter extends LlmAdapter {
  private readonly account: CloudAccess
  private readonly connections: Pick<ConnectionsService, 'sourceFor' | 'select'>
  private readonly readCatalog: () => readonly CloudLlmCatalogModel[]
  private readonly createKey: () => string
  private readonly onBillingChanged: CloudLlmAdapterOptions['onBillingChanged']
  private readonly appIdentity: AppIdentity
  private readonly resolveAttachments: NonNullable<CloudLlmAdapterOptions['resolveAttachments']>
  private readonly resolveImageAccess: NonNullable<CloudLlmAdapterOptions['resolveImageAccess']>
  private trackedOwner: string | null = null
  private readonly trackedByKey = new Map<string, TrackedCloudChatCall>()
  private lastIdempotencyKey: string | null = null
  private readonly reconciler: ChatReconciler

  constructor(options: CloudLlmAdapterOptions) {
    super()
    this.account = options.account
    this.connections = options.connections
    this.readCatalog = options.listCatalogModels ?? (() => [])
    this.createKey = options.createIdempotencyKey ?? (() => uuidv7())
    this.onBillingChanged = options.onBillingChanged
    this.appIdentity = options.appIdentity ?? HUA_CLOUD_APP_IDENTITY
    this.resolveAttachments = options.resolveAttachments ?? (() => undefined)
    this.resolveImageAccess = options.resolveImageAccess ?? (() => undefined)
    this.reconciler = new ChatReconciler({
      account: this.account,
      lookup: (idempotencyKey, signal) => this.inspectCall(idempotencyKey, signal),
      onBillingChanged: event => this.onBillingChanged?.(event),
      policy: resolveChatLookupPolicy(options.lookup),
    })
  }

  /** 停止在途查账。已交给调用方的流由各自的取消信号关闭。 */
  dispose(): Promise<void> {
    return this.reconciler.dispose()
  }

  override providerInfo(provider: string): LlmProviderInfo {
    return { id: provider, name: 'Hua Cloud' }
  }

  override providerRetryPolicy(_provider: string): ResolvedRetryPolicy {
    return NO_PAID_CALL_RETRY_POLICY
  }

  override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    if (provider !== HUA_CLOUD_LLM_PROVIDER) return Promise.resolve([])
    return Promise.resolve(this.readCatalog().map((entry): LlmModelInfo => ({
      provider: HUA_CLOUD_LLM_PROVIDER,
      id: entry.id,
      name: entry.name,
      ...(entry.description === undefined ? {} : { description: entry.description }),
      inputModalities: inputModalities(entry),
      ...(entry.images ? {} : { badge: TEXT_ONLY_BADGE }),
    })))
  }

  override imageRequestTarget(provider: string, model: string, image: ImageAttachmentRef): ImageRequestTarget {
    const limits = this.catalogModel(model)?.images
    return limits ? imageTarget(image, limits) : super.imageRequestTarget(provider, model, image)
  }

  override resolveModel(provider: string, model: string, signal?: AbortSignal): Promise<LlmResolvedModelInfo> {
    signal?.throwIfAborted()
    const found = this.catalogModel(model)
    return Promise.resolve({
      provider,
      id: model,
      name: found?.name ?? model,
      ...(found?.description === undefined ? {} : { description: found.description }),
      inputModalities: inputModalities(found),
      ...(found?.contextWindow === undefined ? {} : { context: { contextWindow: found.contextWindow } }),
      defaultMaxTokens: found?.defaultMaxTokens ?? DEFAULT_MAX_TOKENS,
    })
  }

  override async prepareCall(provider: string, model: string, signal?: AbortSignal): Promise<PreparedAdapterCall> {
    signal?.throwIfAborted()
    if (provider !== HUA_CLOUD_LLM_PROVIDER || this.connections.sourceFor('llm') !== 'cloud') {
      throw LlmError.fromFailure({ code: 'HUA_GEN_CONNECTION_MISSING', message: 'HUA_GEN_CONNECTION_MISSING' })
    }
    const selection = this.connections.select({ kind: 'llm', model, source: 'cloud' })
    const binding = this.requireOnlineBinding()
    const resolved = await this.resolveModel(provider, model, signal)
    return {
      model: resolved,
      stream: options => this.streamPinned(options, binding, selection.models),
    }
  }

  override stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    if (options.provider !== HUA_CLOUD_LLM_PROVIDER || this.connections.sourceFor('llm') !== 'cloud') {
      throw LlmError.fromFailure({ code: 'HUA_GEN_CONNECTION_MISSING', message: 'HUA_GEN_CONNECTION_MISSING' })
    }
    const selection = this.connections.select({ kind: 'llm', model: options.model, source: 'cloud' })
    const binding = this.requireOnlineBinding()
    return this.streamPinned(options, binding, selection.models)
  }

  /** 读取当前登录账号最近一次发起的对话幂等键（账号切换后自动清空）。 */
  latestCallKey(): string | null {
    this.syncTrackedAccount(this.account.current())
    return this.lastIdempotencyKey
  }

  /** 读取当前登录账号指定幂等键的内存跟踪元数据。 */
  trackedCall(idempotencyKey: string): TrackedCloudChatCall | undefined {
    this.syncTrackedAccount(this.account.current())
    return this.trackedByKey.get(idempotencyKey)
  }

  /**
   * 按原调用幂等键免费查询 `GET /v1/chat/calls/:key`，核对未收到首帧或中途断流的账务状态。
   * @param idempotencyKey - 发起 `stream` 时生成的 UUIDv7 键。
   * @param signal - 取消信号。
   * @returns 脱敏调用账务快照。
   */
  async inspectCall(idempotencyKey: string, signal: AbortSignal): Promise<CloudChatCallSnapshot> {
    signal.throwIfAborted()
    const binding = this.requireOnlineBinding()
    const response = await this.account.request(binding, { name: 'getChatCall', idempotencyKey }, signal)
    if (!response.ok) {
      throw await readCloudHttpError(response, { gateway: true })
    }
    const snapshot = parseCloudChatCallFromWire(await response.json())
    this.onBillingChanged?.({
      operation: 'chat',
      reference: snapshot.id,
      status: snapshot.billing.state,
    })
    return snapshot
  }

  private catalogModel(model: string): CloudLlmCatalogModel | undefined {
    return this.readCatalog().find(entry => entry.id === model)
  }

  /**
   * 生成请求消息，图片按目录上限缩放。张数超限时抛出 `IMAGE_OFFLOAD_REQUIRED`，
   * 由会话压缩插件记录移出哪些旧图后重试，此时尚未发出付费请求。
   */
  private async requestMessages(options: GenerateOptions): Promise<readonly CloudChatMessagePayload[]> {
    const { system, messages, model, signal } = options
    if (!messages.some(message => contentHasImage(message.content))) return serializeCloudChatMessages(system, messages)
    const limits = this.catalogModel(model)?.images
    if (!limits) throw new LlmError(`Hua Cloud model "${model}" does not support image input`, 'UNSUPPORTED_CONTENT')
    const attachments = this.resolveAttachments()
    if (!attachments) throw new LlmError('Hua Cloud image input requires the attachment service', 'UNSUPPORTED_CONTENT')
    const versions = new Map(await Promise.all(uniqueRequestImageRefs(messages).map(async ref =>
      [ref.attachmentId, await attachments.readImageRequest(ref, imageTarget(ref, limits), signal)] as const)))
    const failure = requestImageBudgetFailure(messages, versions,
      { representation: 'raw', maxImages: limits.maxImages }, 'Hua Cloud request images exceed the model limit')
    if (failure) throw LlmError.fromFailure(failure)
    const resolveAccess = (ref: ImageAttachmentRef): ImageAttachmentAccess | undefined => this.resolveImageAccess(attachments, ref)
    return serializeCloudChatMessages(
      system,
      projectOffloadedImages(messages, ref => offloadedImageText(ref, resolveAccess(ref))),
      { versions, resolveAccess },
    )
  }

  private requireOnlineBinding(): AccountBinding {
    const binding = this.account.current()
    if (!binding) {
      throw LlmError.fromFailure({ code: 'HUA_ACCOUNT_NOT_SIGNED_IN', message: 'HUA_ACCOUNT_NOT_SIGNED_IN' })
    }
    this.syncTrackedAccount(binding)
    return binding
  }

  private syncTrackedAccount(binding: AccountBinding | null): void {
    const owner = binding ? `${binding.environment}|${String(binding.accountId)}` : null
    if (owner !== this.trackedOwner) {
      this.trackedOwner = owner
      this.trackedByKey.clear()
      this.lastIdempotencyKey = null
    }
  }

  private async *streamPinned(
    options: GenerateOptions,
    pinnedBinding: AccountBinding,
    allowedModels: readonly string[],
  ): AsyncIterable<StreamChunk> {
    options.signal?.throwIfAborted()
    if (options.stop !== undefined) {
      throw new LlmError('Hua Cloud chat does not support stop sequences', 'UNSUPPORTED_OPTION')
    }
    // 先准备消息：内容不受支持时不生成调用键，也不发出付费请求。读取图片期间账号或来源可能变化，之后再校验。
    const messages = await this.requestMessages(options)
    options.signal?.throwIfAborted()
    if (this.account.current() !== pinnedBinding) {
      throw LlmError.fromFailure({ code: 'HUA_ACCOUNT_NOT_SIGNED_IN', message: 'HUA_ACCOUNT_NOT_SIGNED_IN' })
    }
    if (this.connections.sourceFor('llm') !== 'cloud' || !allowedModels.includes(options.model)) {
      throw LlmError.fromFailure({ code: 'HUA_GEN_CONNECTION_MISSING', message: 'HUA_GEN_CONNECTION_MISSING' })
    }
    const body: CloudChatRequestBody = {
      model: options.model,
      messages,
      stream: true,
      max_tokens: options.maxTokens ?? DEFAULT_MAX_TOKENS,
      ...(options.temperature === undefined ? {} : { temperature: options.temperature }),
      ...(options.tools === undefined || options.tools.length === 0
        ? {}
        : {
            tools: options.tools.map(tool => ({
              type: 'function',
              function: {
                name: tool.name,
                description: tool.description,
                parameters: tool.parameters,
              },
            })),
          }),
    }

    const idempotencyKey = this.createKey()
    this.syncTrackedAccount(pinnedBinding)
    this.lastIdempotencyKey = idempotencyKey
    this.trackedByKey.set(idempotencyKey, { idempotencyKey, model: options.model })

    // 请求发出后，除确定未受理和正常收尾外都要查账，调用方取消或不再读取也一样。
    let needsLookup = true
    try {
      let response: Response
      try {
        response = await this.account.request(
          pinnedBinding,
          {
            name: 'streamChat',
            idempotencyKey,
            attributionHeaders: attributionHeaders(this.appIdentity),
            body,
          },
          options.signal ?? new AbortController().signal,
        )
      } catch (error) {
        options.signal?.throwIfAborted()
        const failure = toLlmError(error)
        needsLookup = LOOKUP_CODES.has(failure.code)
        throw failure
      }

      const callId = response.headers.get('X-Hua-Call-Id') ?? undefined
      if (callId !== undefined) {
        this.trackedByKey.set(idempotencyKey, { idempotencyKey, model: options.model, callId })
      }
      if (!response.ok) {
        const cloudErr = await readCloudHttpError(response, { gateway: true })
        const failure = toLlmError(cloudErr, cloudErr.details?.id ?? callId)
        needsLookup = LOOKUP_CODES.has(failure.code)
        throw failure
      }
      if (!response.body) {
        throw toLlmError(new Error('Missing SSE stream body'), callId)
      }

      try {
        for await (const chunk of parseCloudChatSse(response.body, callId, options.signal)) {
          // 调用方收到结束原因后可能不再读取，因此先通知账务变化。
          if (chunk.type === 'finish') {
            needsLookup = false
            this.onBillingChanged?.({ operation: 'chat', reference: callId ?? idempotencyKey, status: 'settled' })
          }
          yield chunk
        }
      } catch (error) {
        options.signal?.throwIfAborted()
        throw toLlmError(error, callId)
      }
    } finally {
      if (needsLookup) this.reconciler.schedule(pinnedBinding, idempotencyKey)
    }
  }
}

/** 构造一套自包含的内存态 `CloudLlmAdapter`、账号会话、连接池与假网关，供契约测试与 mock 模式复用。 */
export function createFakeCloudLlmSetup(options: {
  readonly models?: readonly CloudLlmCatalogModel[]
  readonly gatewayBaseUrl?: string
  readonly now?: () => number
  readonly onBillingChanged?: (event: CloudBillingChangedEvent) => void
  readonly resolveAttachments?: CloudLlmAdapterOptions['resolveAttachments']
  readonly resolveImageAccess?: CloudLlmAdapterOptions['resolveImageAccess']
  readonly lookup?: CloudLlmAdapterOptions['lookup']
  readonly createIdempotencyKey?: CloudLlmAdapterOptions['createIdempotencyKey']
} = {}) {
  const models: readonly CloudLlmCatalogModel[] = options.models ?? [
    { id: 'hua-chat-v1', name: 'Hua Chat v1', contextWindow: 128_000, defaultMaxTokens: 4096 },
  ]
  const gatewayBaseUrl = options.gatewayBaseUrl ?? 'https://gw.hua.example.test'
  const bundle = createFakeCloudChatBundle(options.now)
  const holder: { account?: ReturnType<typeof createFakeCloudAccess> } = {}
  const account = createFakeCloudAccess((operation, signal) => {
    if (!holder.account) throw new Error('Account fake not initialized')
    return bundle.respondFor(holder.account)(operation, signal)
  })
  holder.account = account
  const connections = new FakeConnectionsService()
  connections.registerCloudConnection({
    kind: 'llm',
    gatewayBaseUrl,
    models: models.map(item => item.id),
  })
  connections.setSourceFor('llm', 'cloud')
  const adapter = new CloudLlmAdapter({
    account,
    connections,
    listCatalogModels: () => models,
    ...(options.onBillingChanged === undefined ? {} : { onBillingChanged: options.onBillingChanged }),
    ...(options.resolveAttachments === undefined ? {} : { resolveAttachments: options.resolveAttachments }),
    ...(options.resolveImageAccess === undefined ? {} : { resolveImageAccess: options.resolveImageAccess }),
    ...(options.lookup === undefined ? {} : { lookup: options.lookup }),
    ...(options.createIdempotencyKey === undefined ? {} : { createIdempotencyKey: options.createIdempotencyKey }),
  })
  return {
    account,
    connections,
    gateway: bundle.gateway,
    adapter,
  }
}

/** Cordis 插件名称。 */
export const name = 'hua-llm-cloud'
/** 依赖 `llm`、`huaAccount` 与 `connections` 服务。 */
export const inject = ['llm', 'huaAccount', 'connections']

/** 云端对话配置。 */
export interface Config {
  /** 产品 profile 由 Host 提供目录并注册三类连接。 */
  readonly useHostCatalog?: boolean
  /** 独立装配时由调用方提供已验签的模型目录。 */
  readonly catalog?: CloudCatalogSource
  /** 结果未知时按键查账的次数与退避，缺省见 {@link DEFAULT_CHAT_LOOKUP_POLICY}。 */
  readonly lookup?: Partial<ChatLookupPolicy>
}

/**
 * 在 Host 注册 `hua-cloud` 对话 adapter。真实模式的可选模型跟随目录更新；
 * mock 模式使用内存 fake，禁止访问真实网关。
 * @param ctx - Host 上下文。
 * @param config - 装配方传入的模型目录。
 */
export function apply(ctx: Context, config: Config = {}): void {
  const host: Required<Pick<CloudLlmAdapterOptions, 'onBillingChanged' | 'resolveAttachments' | 'resolveImageAccess'>> = {
    onBillingChanged: (event) => { ctx.emit('hua/cloud/billing-changed', event) },
    resolveAttachments: () => ctx.get('attachments'),
    resolveImageAccess: (attachments, ref) =>
      resolveImageAttachmentAccess(attachments, path => ctx.get('fs')?.processPathFromHostPath(path), ref),
  }
  const lookup = config.lookup === undefined ? {} : { lookup: config.lookup }
  const register = (adapter: CloudLlmAdapter, scope = ctx): void => {
    scope.effect(() => {
      const unregister = scope.llm.registerAdapter([HUA_CLOUD_LLM_PROVIDER], adapter)
      return async () => {
        unregister()
        await adapter.dispose()
      }
    }, 'hua-llm-cloud.adapter')
  }
  if (process.env.HUA_MODEL_MODE !== 'real') {
    register(createFakeCloudLlmSetup({ ...host, ...lookup }).adapter)
    return
  }
  if (config.useHostCatalog) {
    ctx.inject(['huaCatalog'], child => {
      const catalog = child.huaCatalog
      if (!catalog) throw new TypeError('hua-llm-cloud requires the verified model catalog in real mode')
      const listCatalogModels = bindProductCatalog(child, catalog)
      register(new CloudLlmAdapter({
        account: child.huaAccount, connections: child.connections, listCatalogModels, ...host, ...lookup,
      }), child)
    })
    return
  }
  const { catalog } = config
  if (!catalog) throw new TypeError('hua-llm-cloud requires the verified model catalog in real mode')
  let models: readonly CloudLlmCatalogModel[] = []
  register(new CloudLlmAdapter({
    account: ctx.huaAccount, connections: ctx.connections, listCatalogModels: () => models, ...host, ...lookup,
  }))
  ctx.effect(() => followCloudModels(ctx, catalog, (entries) => {
    const next = readCloudLlmModels(entries)
    if (!next) {
      ctx.logger(name).warn('Cloud chat models have invalid fields; keeping the previous models')
      return
    }
    models = next
    ctx.emit('llm/models-updated', HUA_CLOUD_LLM_PROVIDER)
  }), 'hua-llm-cloud.catalog')
}
