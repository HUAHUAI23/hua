/** BYOK/cloud connection records and strict same-source selection. */

import { isDeepStrictEqual } from 'node:util'
import { CONNECTION_MIGRATIONS } from './migrations.ts'
import { GenerationError, type GenerationErrorCode } from '@hua/generation'
import type { ApiFormat } from '@hua/provider-callers'
import { newConnectionId, type ConnectionId } from '@hua/ids'
import { ConnectionIdSchema } from '@hua/contracts'
import { Service, type Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { LlmError, type StreamChunk } from '@deepseek-ai/dsh-llm'
import type {} from '@hua/db'
import { z } from 'zod'
import { distribute, resolveShares } from './shares.ts'
import { LlmRoutes } from './llm.ts'
import {
  bindLlmModelInfoCache,
  warmChatModelInfo,
  extractBuiltInCatalogPrice,
  findBuiltInChatModel,
  findBuiltInChatModelForConnection,
  formatChatModelKey,
  listChatModelPrices,
  listVisionChatModels,
  LlmModelPriceInputSchema,
  LlmModelPriceStore,
  LlmModelPricingError,
  parseChatModelKey,
  resolveChatModelRoute,
  resolveChatModelRouteSync,
  resolveChatModelRuntime,
  resolveChatModelRuntimeSync,
  resolveLiveChatModelPrice,
  type ChatModelLimitDefaults,
  type ChatModelPriceEntry,
  type LlmCurrency,
  type LlmModelPriceInput,
  type LlmModelPriceRates,
  type LlmModelPriceRecord,
  type LlmModelPriceView,
  type LlmModelPricingErrorCode,
  type ResolvedChatModelLimits,
  type ResolvedChatModelRoute,
} from './llm-pricing.ts'
import { GenerationVendors, ReservedIdentity, type GenerationVendor, type GenerationRelay } from './generation-vendors.ts'
import { listVendorPlugins, rememberVendorPlugin, type VendorPluginView } from './vendor-plugins.ts'
export type { VendorPluginView } from './vendor-plugins.ts'
import { allowedByokUrl, pathContainsKey, savedKey } from './byok.ts'
export { byokTransport, savedKey } from './byok.ts'
import { connectionValues, decodeKeys } from './auth.ts'
export { ReservedIdentity, pluginNameKey } from './generation-vendors.ts'

/** @param ctx Cordis 调用方。@returns 配置加载器登记的插件模块名。 */
export function registrationModule(ctx: Context): string | undefined {
  return ctx.fiber.entry?.options.name
}

export { pluginSettings, PluginSettingsSchema } from './plugin-settings.ts'
export type { GenerationVendor, GenerationRelay, GenerationProbe, GenerationSigner } from './generation-vendors.ts'
import { endpointIssue, endpointOperations, type ProviderEndpoints } from './endpoints.ts'
import { validChatId } from './types.ts'
import { probeChat, testConnection, type ChatProbeInput, type ChatProbeResult, type ConnectionTestResult } from './probe.ts'
import { probeRelay, type RelayProbeInput, type RelayProbeResult } from './relay-probe.ts'
export { relayReviewUrl, type RelayMatch, type RelayProbeInput, type RelayProbeResult } from './relay-probe.ts'
import {
  connectionChannel,
  connectionServes,
  connectionVendorId,
  connectionVendorViews,
  vendorHasModels,
  type ConnectionChannel,
  type ConnectionVendorView,
} from './vendors.ts'
import {
  CloudConnectionRegistry,
  HUA_CLOUD_LLM_PROVIDER,
  type CloudConnectionRegistration,
  type ConnectionSourceChangedEvent,
  type TrustedCloudConnectionOptions,
} from './cloud.ts'

export {
  CLOUD_SUPPORTED_KINDS,
  createCloudConnectionInput,
  FakeConnectionsService,
  HUA_CLOUD_CONNECTION_FORMAT,
  HUA_CLOUD_LLM_PROVIDER,
  type CloudConnectionRegistration,
  type CloudSupportedKind,
  type ConnectionSourceChangedEvent,
  type FakeConnectionsOptions,
  type TrustedCloudConnectionOptions,
} from './cloud.ts'
export {
  CloudCatalogModelsSchema,
  followCloudModels,
  provideCloudConnections,
  type CloudCatalogModel,
  type CloudCatalogSource,
  type CloudConnectionsOptions,
} from './cloud-catalog.ts'
export { endpointIssue } from './endpoints.ts'
export {
  bindLlmModelInfoCache,
  extractBuiltInCatalogPrice,
  findBuiltInChatModel,
  findBuiltInChatModelForConnection,
  formatChatModelKey,
  listChatModelPrices,
  listVisionChatModels,
  LlmModelPriceInputSchema,
  LlmModelPriceStore,
  LlmModelPricingError,
  parseChatModelKey,
  resolveChatModelRoute,
  resolveChatModelRouteSync,
  resolveChatModelRuntime,
  resolveChatModelRuntimeSync,
  resolveLiveChatModelPrice,
  type ChatModelLimitDefaults,
  type ChatModelPriceEntry,
  type LlmCurrency,
  type LlmModelPriceInput,
  type LlmModelPriceRates,
  type LlmModelPriceRecord,
  type LlmModelPriceView,
  type LlmModelPricingErrorCode,
  type ResolvedChatModelLimits,
  type ResolvedChatModelRoute,
}
export type { ChatProbeInput, ChatProbeResult, ConnectionTestOutcome, ConnectionTestResult } from './probe.ts'
export {
  connectionServes,
  type ConnectionChannel,
  type ConnectionVendorView,
  type VendorModelView,
  type VendorOfferView,
} from './vendors.ts'

/** Circuit breaker settings and deadline for a manual connection test. */
export const Config = z.strictObject({
  reservedVendors: z.array(ReservedIdentity).optional(),
  testTimeoutMs: z.number().int().positive().max(2_147_483_647).default(10_000),
  failureThreshold: z.number().int().positive().default(3),
  cooldownMs: z.number().int().positive().max(2_147_483_647).default(30_000),
}).prefault({})

/** Settings accepted from the Host profile or a standalone selector. */
export type Config = z.input<typeof Config>

/** Connection capability. */
export type ConnectionKind = 'llm' | 'image' | 'video' | 'audio'

/** Health state used to order candidates without making a network request. */
export type ConnectionHealth = 'healthy' | 'degraded' | 'open' | 'half_open'

/** Safe for settings and task listeners. No endpoint, credentials or upstream messages. */
export interface ConnectionHealthEvent {
  readonly connectionId: ConnectionId
  readonly state: ConnectionHealth
  /** Updated public model IDs when a cloud connection changes availability. */
  readonly cloudModels?: readonly string[]
  readonly errorCode?: GenerationErrorCode
}

/** Remote-safe connection health update with plain string id matching {@link ConnectionSettingsView}. */
export interface ConnectionHealthUpdate {
  readonly connectionId: string
  readonly state: ConnectionHealth
  /** Updated public model IDs when a cloud connection changes availability. */
  readonly cloudModels?: readonly string[]
  readonly errorCode?: GenerationErrorCode
}

/** A connection record contains a reference to a secret, never the secret itself. */
export interface ConnectionRecord {
  readonly id: ConnectionId
  /** 图片和视频按能力分配连接 ID，同一服务共享此 ID。 */
  readonly serviceId?: ConnectionId
  readonly kind: ConnectionKind
  readonly source: 'byok' | 'cloud'
  readonly upstream: string
  readonly format: ApiFormat
  readonly baseUrl: string
  /** 图片或视频中转连接按操作指定的根路径。 */
  readonly endpoints?: ProviderEndpoints
  /** 插件声明的普通配置。密钥只通过 secretRef 读取。 */
  readonly settings?: Readonly<Record<string, string>>
  readonly secretRef?: string
  /** Registered vendor whose models this connection serves. Absent on records saved without one. */
  readonly vendor?: string
  /** True only for saved connections bound to a generation plugin. */
  readonly pluginVendor?: true
  /** Models it may serve. Empty means every model of {@link vendor}. */
  readonly models: readonly string[]
  /** Keep following the vendor catalog alongside explicitly selected chat models. */
  readonly includeCatalog?: boolean
  /** Display labels keyed by wire id. */
  readonly chatModelNames?: Readonly<Record<string, string>>
  /** Custom chat models explicitly enabled for image input on this connection. */
  readonly visionModels?: readonly string[]
  /** The upstream's own names for image and video models, by model key. */
  readonly modelAliases?: Readonly<Record<string, string>>
  /** 生成服务按模型保存的分流比例，0 表示备用。 */
  readonly modelShares?: Readonly<Record<string, number>>
  readonly weight: number
  readonly enabled: boolean
  readonly health: ConnectionHealth
  readonly healthScore: number
}

const ConnectionBaseUrlSchema = z.url({ protocol: /^https?$/ }).refine(value => {
  const url = URL.parse(value)
  return url !== null && !/[?#]/.test(value) && !url.username && !url.password
}, 'Connection URLs cannot contain credentials, query parameters or fragments')

const EndpointsSchema = z.partialRecord(z.enum(['imageGeneration', 'imageEdit', 'videoCreate', 'videoQuery']), z.string().trim().min(1).max(2000))

const VendorSchema = z.string().trim().min(1).max(100)
const ModelAliasesSchema = z.record(z.string().trim().min(1).max(200), z.string().trim().regex(/^\S+$/).max(200))
  .refine(value => Object.keys(value).length <= 100, 'A connection can rename at most 100 models')

const ModelIdsSchema = z.array(z.string().trim().min(1).max(200)).max(1_000)

/** Boundary schema for connection records loaded from durable storage. */
export const ConnectionRecordSchema = z.strictObject({
  id: ConnectionIdSchema,
  serviceId: ConnectionIdSchema.optional(),
  kind: z.enum(['llm', 'image', 'video', 'audio']),
  source: z.enum(['byok', 'cloud']),
  upstream: z.string().trim().min(1).max(200),
  format: z.string().trim().min(1).max(100),
  baseUrl: ConnectionBaseUrlSchema,
  secretRef: z.string().trim().min(1).max(200).optional(),
  vendor: VendorSchema.optional(),
  settings: z.record(z.string(), z.string()).optional(),
  pluginVendor: z.literal(true).optional(),
  models: ModelIdsSchema,
  includeCatalog: z.boolean().optional(),
  chatModelNames: z.record(z.string().min(1).max(200), z.string().trim().min(1).max(200)).optional(),
  visionModels: ModelIdsSchema.optional(),
  modelAliases: ModelAliasesSchema.optional(),
  endpoints: EndpointsSchema.optional(),
  modelShares: z.record(z.string().min(1), z.number().int().min(0).max(100)).optional(),
  weight: z.number().int().positive().max(1_000),
  enabled: z.boolean(),
  health: z.enum(['healthy', 'degraded', 'open', 'half_open', 'unhealthy'])
    .transform(health => health === 'unhealthy' ? 'open' : health),
  healthScore: z.number().min(0).max(1),
})

const shared = { serviceId: true, upstream: true, vendor: true, settings: true, baseUrl: true, secretRef: true } as const
const StoredService = ConnectionRecordSchema.pick(shared).extend({
  serviceId: ConnectionIdSchema,
  vendor: VendorSchema,
  capabilities: z.array(ConnectionRecordSchema.omit(shared).extend({
    kind: z.enum(['image', 'video']), source: z.literal('byok'), pluginVendor: z.literal(true),
  })).min(1).max(2),
}).refine(({ capabilities }) => new Set(capabilities.map(item => item.kind)).size === capabilities.length)

function storedService(records: readonly ConnectionRecord[]) {
  const [first] = records
  if (!first) throw new GenerationError('生成服务至少需要一项能力', 'HUA_GEN_INVALID_CONFIG')
  const { serviceId, upstream, vendor, settings, baseUrl, secretRef } = first
  const capabilities = records.map(({ serviceId: _id, upstream: _name, vendor: _vendor, settings: _settings,
    baseUrl: _url, secretRef: _ref, ...capability }) => capability)
  return StoredService.parse({ serviceId, upstream, vendor, settings, baseUrl, secretRef, capabilities })
}

export { CONNECTION_MIGRATIONS }

/** New or updated connection input. */
export type ConnectionInput = z.input<typeof ConnectionRecordSchema>

/**
 * Remote settings input; secrets are accepted only for the credential provider. Without `baseUrl`, a saved
 * connection keeps its address. `models` may be empty only for a vendor whose models are known.
 */
export const ConnectionSettingsInputSchema = z.strictObject({
  id: ConnectionIdSchema.optional(),
  kind: z.enum(['llm', 'image', 'video', 'audio']),
  source: z.enum(['byok', 'cloud']),
  upstream: z.string().trim().min(1).max(200),
  format: z.string().trim().min(1).max(100),
  baseUrl: ConnectionBaseUrlSchema.optional(),
  vendor: VendorSchema.optional(),
  settings: z.record(z.string(), z.string()).optional(),
  models: ModelIdsSchema,
  includeCatalog: z.boolean().optional(),
  chatModelNames: z.record(z.string().min(1).max(200), z.string().trim().min(1).max(200)).optional(),
  visionModels: ModelIdsSchema.optional(),
  modelAliases: ModelAliasesSchema.optional(),
  endpoints: EndpointsSchema.optional(),
  weight: z.number().int().positive().max(1_000).default(1),
  enabled: z.boolean().default(true),
  /** 同时保存另一项生成能力。省略时保留已配置的能力。 */
  companion: z.strictObject({
    kind: z.enum(['image', 'video']),
    format: z.string().trim().min(1).max(100),
    models: ModelIdsSchema,
    endpoints: EndpointsSchema.optional(),
    modelAliases: ModelAliasesSchema.optional(),
    weight: z.number().int().positive().max(1_000).default(1),
    enabled: z.boolean().default(true),
  }).optional(),
  secret: z.string().min(1).refine(value => !!value.trim()).optional(),
  secrets: z.record(z.string(), z.string()).optional(),
}).refine(value => !value.companion || ((value.kind === 'image' || value.kind === 'video') && value.companion.kind !== value.kind), {
  message: '请选择另一项生成能力', path: ['companion'],
}).refine(value => value.kind !== 'llm' || value.models.every(validChatId), {
  message: 'Invalid chat model ID', path: ['models'],
}).refine(value => value.models.length > 0 || vendorHasModels(value.kind, value.vendor)
  || ((value.kind === 'image' || value.kind === 'video') && !!value.vendor), {
  message: 'List at least one model for this vendor', path: ['models'],
}).refine(value => value.kind !== 'llm' || value.modelAliases === undefined, {
  message: 'Model names can only be mapped for image, video and audio connections', path: ['modelAliases'],
})

/** Public connection view with a provider-generated credential mask. Its `vendor` is inferred for records saved without one. */
export interface ConnectionSettingsView extends Omit<ConnectionRecord, 'secretRef' | 'id' | 'serviceId'> {
  readonly id: string
  readonly serviceId?: string
  /** Absent on cloud connections. */
  readonly channel?: ConnectionChannel
  readonly credentialConfigured: boolean
  readonly maskedSecret?: string
}

/** Route selection input. Once chosen, `source` is immutable for the task. */
export interface SelectionRequest {
  readonly kind: ConnectionKind
  readonly model: string
  readonly source: 'byok' | 'cloud'
  /** 已确认的服务。失效时禁止回退到其他服务。 */
  readonly selectedServiceId?: ConnectionId
  /** 素材备案限定的连接。空列表禁止选线，未传时不限制。 */
  readonly allowedConnectionIds?: readonly ConnectionId[]
  /** Connections already attempted for this task submission. */
  readonly excludedConnectionIds?: readonly ConnectionId[]
}

/** 提交前可展示的服务信息，不包含地址或凭据。 */
export interface ServicePreview {
  readonly serviceId: ConnectionId
  readonly connectionId: ConnectionId
  readonly upstream: string
  readonly source: 'byok' | 'cloud'
}

/** Host-facing connection service. */
export interface ConnectionsService {
  readonly selector: ConnectionSelector
  /** 注册生成厂商或复用已加载协议的中转站。停用时仅移除本次注册，保留服务和密钥。 */
  readonly registerGenerationVendor: (vendor: GenerationVendor | GenerationRelay) => () => void
  /** 生成厂商插件声明过的厂商与指向它们的连接，停用的插件也在内。 */
  readonly vendorPlugins: () => readonly VendorPluginView[]
  /** Test a single saved connection without selecting a route or creating a task. */
  readonly test: (id: ConnectionId) => Promise<ConnectionTestResult>
  /** Return a safe snapshot of registered connections. */
  readonly list: (kind?: ConnectionKind) => readonly ConnectionRecord[]
  /** Register a Host-owned cloud connection. It stays in memory and cannot be edited through this service. */
  readonly registerCloudConnection: (options: TrustedCloudConnectionOptions) => CloudConnectionRegistration
  /** 同一次写入保存主能力及可选的另一项生成能力。 */
  readonly upsert: (input: ConnectionInput, companion?: Companion) => ConnectionRecord
  /** Remove a BYOK connection and unregister its LLM provider route. */
  readonly remove: (id: ConnectionId) => void
  /** Current source selected for one capability. */
  readonly sourceFor: (kind: ConnectionKind) => 'byok' | 'cloud'
  /** Resolve the selected source for one model and fail when it has no usable connection. */
  readonly resolveSource: (kind: ConnectionKind, model: string) => 'byok' | 'cloud'
  /** Select BYOK or cloud for one capability and update the saved LLM routes when LLM changes. */
  readonly setSourceFor: (kind: ConnectionKind, source: 'byok' | 'cloud') => void
  /** 只读预览，不消耗轮询权重或占用探测。确认后把 serviceId 传给任务的 selectedServiceId。 */
  readonly preview: (request: SelectionRequest) => ServicePreview
  /** Choose an enabled connection without crossing the requested source. */
  readonly select: (request: SelectionRequest) => ConnectionRecord
  /** List all user-saved chat model price overrides. */
  readonly listModelPrices: () => readonly LlmModelPriceRecord[]
  /** Read user override, built-in catalog price, and effective price for one chat model. */
  readonly getModelPrice: (provider: string, model: string) => LlmModelPriceView
  /** Create or update a user-configured chat model price override. */
  readonly saveModelPrice: (input: LlmModelPriceInput) => LlmModelPriceView
  /** Remove a user-configured chat model price override. */
  readonly removeModelPrice: (provider: string, model: string) => LlmModelPriceView
}

interface Entry {
  record: ConnectionRecord
  readonly serviceOrder: number
  failures: number
  retryAt: number
  pending: WeakSet<ConnectionRecord>
}

interface Candidate {
  readonly entry: Entry
  readonly record: ConnectionRecord
}

/** Selects only enabled candidates from the requested source. */
export class ConnectionSelector {
  readonly vendors: GenerationVendors
  readonly #connections = new Map<ConnectionId, Entry>()
  #nextServiceOrder = 0
  readonly #rotations = new Map<string, Map<ConnectionId, number>>()

  readonly #config: z.output<typeof Config>
  readonly #notify: ((event: ConnectionHealthEvent) => void) | undefined

  readonly #update: ((id: ConnectionId, record?: ConnectionRecord) => void) | undefined

  constructor(config?: Config, notify?: (event: ConnectionHealthEvent) => void, update?: (id: ConnectionId, record?: ConnectionRecord) => void,
    private readonly onClear?: () => void,
    private readonly persistServices?: (groups: ReadonlyMap<ConnectionId, readonly ConnectionRecord[]>) => void) {
    this.#update = update
    this.#config = Config.parse(config)
    this.vendors = new GenerationVendors(this.#config.reservedVendors)
    this.#notify = notify
  }

  #entry(input: ConnectionInput | ConnectionRecord, serviceOrder = Number.MAX_SAFE_INTEGER): Entry {
    const record = normalizeConnection(ConnectionRecordSchema.parse(input))
    validateEndpoints(record, this.vendors, true)
    // A restored probe has no live request that can report its outcome.
    const cooling = record.health === 'open' || record.health === 'half_open'
    return {
      record: cooling ? { ...record, health: 'open' } : record,
      serviceOrder,
      failures: 0,
      retryAt: cooling ? Date.now() + this.#config.cooldownMs : 0,
      pending: new WeakSet(),
    }
  }

  #resetRotation(connection: ConnectionRecord): void {
    if (connection.models.length === 0 || connection.includeCatalog) {
      // Every model of the vendor may have a pool.
      const prefix = JSON.stringify([connection.source, connection.kind]).slice(0, -1)
      for (const key of this.#rotations.keys()) {
        if (key.startsWith(`${prefix},`)) this.#rotations.delete(key)
      }
      return
    }
    for (const model of connection.models) {
      this.#rotations.delete(poolKey({ kind: connection.kind, source: connection.source, model }))
    }
  }

  /** 为同一生成服务更新所有能力，返回主能力的快照。 */
  upsertGeneration(input: ConnectionInput, companion?: Companion): ConnectionRecord {
    const candidate = bindVendor(input, this.vendors)
    if (!pluginConnection(candidate)) throw new GenerationError('请指定生成服务', 'HUA_GEN_INVALID_CONFIG')
    validateEndpoints(candidate, this.vendors)
    const records = generationRecords(this, candidate, companion)
    return cloneConnection(this.#saveService(records))
  }

  /** 从数据库恢复一个生成服务，插件可在稍后注册。 */
  restoreService(key: string, data: unknown): void {
    const { capabilities, ...common } = StoredService.parse(data)
    if (key !== 'service:' + common.serviceId) throw new GenerationError('服务标识与保存记录不符', 'HUA_GEN_INVALID_CONFIG')
    this.#saveService(capabilities.map(item => normalizeConnection({ ...item, ...common })), true)
  }

  /** 一次提交服务下的所有能力。未改的能力保留冷却期限、失败计数与在途请求。 */
  #saveService(records: readonly ConnectionRecord[], restoring = false): ConnectionRecord {
    const serviceId = records[0]?.serviceId
    const update = serviceId && !restoring ? this.#serviceShares(serviceId, records) : undefined
    if (update) records = update.records
    const primary = records[0]
    if (!primary || !serviceId || new Set(records.map(item => item.id)).size !== records.length
      || records.some(item => item.serviceId !== serviceId || (this.#connections.has(item.id)
        && this.#connections.get(item.id)?.record.serviceId !== serviceId))) {
      throw new GenerationError('生成服务与连接不匹配', 'HUA_GEN_INVALID_CONFIG')
    }
    // 同毫秒生成的 UUIDv7 没有先后保证。新增的另一项能力沿用服务首次保存的位置。
    const order = this.#connections.get(primary.id)?.serviceOrder ?? this.#nextServiceOrder
    const changes = records.filter(item => !isDeepStrictEqual(this.#connections.get(item.id)?.record, item))
      .map(item => this.#entry(item, order))
    const healthChanges = changes.filter(({ record }) => {
      const previous = this.#connections.get(record.id)
      return previous && previous.record.health !== record.health
    })
    if (update) this.#commitShares(update.peers, update)
    if (order === this.#nextServiceOrder) this.#nextServiceOrder++
    for (const entry of changes) {
      const previous = this.#connections.get(entry.record.id)
      if (previous) this.#resetRotation(previous.record)
      this.#connections.set(entry.record.id, entry)
      this.#resetRotation(entry.record)
    }
    for (const { record } of healthChanges) this.#notify?.({ connectionId: record.id, state: record.health })
    return primary
  }

  /** Register a connection and return its disposer. */
  register(input: ConnectionInput): () => void {
    const entry = this.#entry(input)
    const key = entry.record.id
    if (entry.record.serviceId) throw new GenerationError('请通过服务保存生成能力', 'HUA_GEN_INVALID_CONFIG')
    if (this.#connections.has(key)) throw new GenerationError(`Connection is already registered: ${key}`, 'HUA_GEN_DUPLICATE_CONNECTION')
    this.#update?.(key, entry.record)
    this.#connections.set(key, entry)
    this.#resetRotation(entry.record)
    return () => {
      if (this.#connections.get(key) !== entry) return
      this.#update?.(key)
      this.#connections.delete(key)
      this.#resetRotation(entry.record)
    }
  }

  /** Replace an existing record while retaining the same connection identity. */
  replace(input: ConnectionInput): void {
    const entry = this.#entry(input)
    const key = entry.record.id
    const previous = this.#connections.get(key)
    if (!previous) throw new GenerationError(`Connection is not registered: ${key}`, 'HUA_GEN_CONNECTION_MISSING')
    if (previous.record.serviceId || entry.record.serviceId) throw new GenerationError('请通过服务保存生成能力', 'HUA_GEN_INVALID_CONFIG')
    this.#update?.(key, entry.record)
    const changed = previous.record.health !== entry.record.health
    this.#resetRotation(previous.record)
    this.#resetRotation(entry.record)
    Object.assign(previous, entry)
    if (entry.record.source === 'cloud') {
      this.#notify?.({ connectionId: key, state: entry.record.health, cloudModels: entry.record.models })
    } else if (changed) this.#notify?.({ connectionId: key, state: entry.record.health })
  }

  /** Remove one connection and notify provider-route consumers. */
  remove(id: ConnectionId): void {
    const entry = this.#connections.get(id)
    if (!entry) return
    const { serviceId } = entry.record
    if (serviceId) {
      const remaining = this.list().filter(item => item.serviceId === serviceId && item.id !== id)
      const update = this.#serviceShares(serviceId, remaining)
      this.#commitShares(update.peers, update)
    } else this.#update?.(id)
    this.#connections.delete(id)
    this.#resetRotation(entry.record)
  }

  /** 修改一个模型的分流，写入成功后才更新内存，不中断在途探测。 */
  setModelShare(id: ConnectionId, model: string, percent: number): void {
    const target = this.#connections.get(id)?.record
    if (!target?.serviceId || !this.vendors.serves(target, model) || !Number.isInteger(percent) || percent < 0 || percent > 100) {
      throw new GenerationError('请指定支持该模型的自备密钥服务和 0 到 100 的整数比例', 'HUA_GEN_INVALID_CONFIG')
    }
    const members = this.list(target.kind).filter(item => item.serviceId
      && (this.vendors.serves(item, model) || (item.modelShares?.[model] !== undefined && (!item.models.length || item.models.includes(model)))))
    const shares = distribute(members, model, { id, percent })
    const changes = new Map<Entry, ConnectionRecord>()
    for (const entry of this.#connections.values()) {
      const { id: connectionId, serviceId, modelShares } = entry.record
      const share = shares.get(connectionId)
      if (!serviceId || share === undefined || modelShares?.[model] === share) continue
      const record = { ...entry.record, modelShares: { ...modelShares, [model]: share } }
      changes.set(entry, record)
    }
    if (!changes.size) return
    this.#commitShares(changes)
    this.#rotations.delete(poolKey({ source: target.source, kind: target.kind, model }))
  }

  // 先保留已有服务的比例，再为本次新增的模型分配默认值。移除模型和删除连接共用这一步。
  #serviceShares(serviceId: ConnectionId, records: readonly ConnectionRecord[]) {
    const peers = new Map<Entry, ConnectionRecord>()
    const others = this.#ordered().filter(({ record }) => record.serviceId && record.serviceId !== serviceId)
    const shares = resolveShares([...others.map(entry => entry.record), ...records], this.vendors)
    for (const entry of others) {
      const modelShares = shares.get(entry.record.id)
      if (modelShares) peers.set(entry, { ...entry.record, modelShares })
    }
    return { serviceId, records: records.map(record => withShares(record, shares)), peers }
  }

  #commitShares(changes: Map<Entry, ConnectionRecord>, update?: { serviceId: ConnectionId; records: ConnectionRecord[] }) {
    const groups = new Map<ConnectionId, ConnectionRecord[]>()
    for (const { serviceId } of changes.values()) {
      if (serviceId) groups.set(serviceId, [])
    }
    for (const entry of this.#connections.values()) {
      const { serviceId } = entry.record
      if (serviceId) groups.get(serviceId)?.push(changes.get(entry) ?? entry.record)
    }
    if (update) groups.set(update.serviceId, update.records)
    this.persistServices?.(groups)
    for (const [entry, record] of changes) entry.record = record
  }

  #eligible(request: SelectionRequest): Candidate[] {
    const now = Date.now()
    const excluded = new Set(request.excludedConnectionIds ?? [])
    const pluginModel = request.source === 'byok' && request.kind !== 'llm'
      && this.vendors.get(request.model.split('/')[1])?.keys.has(request.model)
    return this.#resolved(request.kind)
      .filter(({ record, entry }) => record.enabled && record.source === request.source
        && validGenerationAddress(record)
        && (record.pluginVendor || pluginModel
          ? this.vendors.serves(record, request.model)
          : connectionServes(record, request.model))
        && !excluded.has(record.id)
        && record.health !== 'half_open' && (record.health !== 'open' || now >= entry.retryAt))
      .sort(({ record: left }, { record: right }) => {
        if (left.serviceId && right.serviceId) {
          const a = left.modelShares?.[request.model] ?? 0
          const b = right.modelShares?.[request.model] ?? 0
          if (!a || !b) return b - a
        }
        return compareConnections(left, right)
      })
  }

  #allowed(pool: Candidate[], { allowedConnectionIds }: SelectionRequest): Candidate[] {
    return allowedConnectionIds ? pool.filter(entry => allowedConnectionIds.includes(entry.record.id)) : pool
  }

  /** Preview eligible routes without reserving a probe or advancing the rotation. */
  candidates(request: SelectionRequest): readonly ConnectionRecord[] {
    const pool = this.#eligible(request)
    const entries = this.#allowed(pool, request).filter(({ record }) => request.selectedServiceId === undefined
      || (record.serviceId ?? record.id) === request.selectedServiceId)
    if (entries.length > 1 && entries[0]?.record.serviceId) {
      // 备案先从列表首项选择账号空间，再把允许的连接交给 select。
      const next = this.#pick(request, false, pool)
      entries.sort((a, b) => Number(b === next) - Number(a === next))
    }
    return entries.map(({ record }) =>
      cloneConnection(record.health === 'open' ? { ...record, health: 'half_open' } : record))
  }

  /** 使用与提交相同的选择规则，不改变轮询进度或熔断状态。 */
  preview(request: SelectionRequest): ServicePreview {
    const { id, serviceId, upstream, source } = this.#pick(request, false).record
    return { connectionId: id, serviceId: serviceId ?? id, upstream, source }
  }

  /** Reserve one due probe before normal traffic. Report the outcome with this exact snapshot. */
  select(request: SelectionRequest): ConnectionRecord {
    const { entry, record } = this.#pick(request, true)
    if (entry.record.health === 'open') this.#transition(entry, 'half_open')
    const selection = cloneConnection(record.health === 'open' ? { ...record, health: entry.record.health } : record)
    entry.pending.add(selection)
    return selection
  }

  #pick(request: SelectionRequest, advance: boolean, pool = this.#eligible(request)): Candidate {
    const candidates = this.#allowed(pool, request)
    const { selectedServiceId } = request
    const pinned = selectedServiceId === undefined ? undefined
      : candidates.find(({ record }) => (record.serviceId ?? record.id) === selectedServiceId)
    if (!candidates.length || (selectedServiceId !== undefined && !pinned)) {
      throw new GenerationError(
        `No enabled ${request.source} connection supports ${request.kind}/${request.model}`,
        'HUA_GEN_CONNECTION_MISSING',
      )
    }
    const key = poolKey(request)
    // 备案限制了账号空间时，同一次筛选中的默认服务若仍允许，提交计入整个模型的轮询。
    const full = pool.length !== candidates.length && candidates[0]?.record.serviceId
      ? this.#rotation(request, pool, key) : undefined
    const { winner, credits } = full && candidates.includes(full.winner) ? full : this.#rotation(request, candidates, key)
    if (advance && credits && (!pinned || pinned === winner)) this.#rotations.set(key, credits)
    return pinned ?? winner
  }

  /** 图片和视频先用所有可用的非零项。其他连接仍按健康等级和评分分组。 */
  #rotation(request: SelectionRequest, candidates: Candidate[], key: string): { winner: Candidate; credits?: Map<ConnectionId, number> } {
    const first = candidates[0]
    if (!first) throw new GenerationError('没有可用的服务', 'HUA_GEN_CONNECTION_MISSING')
    const generation = !!first.record.serviceId
    if (first.record.health === 'open' || candidates.length === 1 || (generation && !first.record.modelShares?.[request.model])) {
      return { winner: first }
    }
    const credits = new Map(this.#rotations.get(key))
    let winner = first
    let highest = Number.NEGATIVE_INFINITY
    let total = 0
    for (const entry of candidates) {
      const candidate = entry.record
      if (!generation && (candidate.health !== first.record.health || candidate.healthScore !== first.record.healthScore)) break
      const weight = generation ? candidate.modelShares?.[request.model] : candidate.weight
      if (!weight) continue
      const credit = (credits.get(candidate.id) ?? 0) + weight
      credits.set(candidate.id, credit)
      total += weight
      if (credit > highest) {
        winner = entry
        highest = credit
      }
    }
    credits.set(winner.record.id, highest - total)
    return { winner, credits }
  }

  /** Reset the failure streak. Duplicate, retired and pre-trip selections have no effect. */
  reportSuccess(selection: ConnectionRecord): void {
    const entry = this.#connections.get(selection.id)
    if (!entry?.pending.delete(selection)) return
    entry.failures = 0
    this.#transition(entry, 'healthy')
  }

  /** Count one connection failure. A failed probe immediately starts a fresh cooldown. */
  reportFailure(selection: ConnectionRecord, errorCode: GenerationErrorCode): void {
    const entry = this.#connections.get(selection.id)
    if (!entry?.pending.delete(selection)) return
    entry.failures++
    if (entry.record.health === 'half_open' || entry.failures >= this.#config.failureThreshold) {
      entry.retryAt = Date.now() + this.#config.cooldownMs
      entry.pending = new WeakSet()
      this.#transition(entry, 'open', errorCode)
    } else {
      this.#transition(entry, 'degraded', errorCode)
    }
  }

  /** Release a selection when no request was sent, preserving its failure streak. */
  release(selection: ConnectionRecord): void {
    const entry = this.#connections.get(selection.id)
    if (!entry?.pending.delete(selection)) return
    if (entry.record.health !== 'half_open') return
    entry.retryAt = Date.now()
    this.#transition(entry, 'open')
  }

  #transition(entry: Entry, state: ConnectionHealth, errorCode?: GenerationErrorCode): void {
    if (entry.record.health === state) return
    entry.record = { ...entry.record, health: state }
    this.#resetRotation(entry.record)
    this.#notify?.({ connectionId: entry.record.id, state, ...(errorCode === undefined ? {} : { errorCode }) })
  }

  /** Return a snapshot of all records without secret material. */
  list(kind?: ConnectionKind): readonly ConnectionRecord[] {
    return this.#resolved(kind).map(({ record }) => cloneConnection(record))
  }

  #resolved(kind?: ConnectionKind): Candidate[] {
    const entries = this.#ordered(kind)
    const shares = resolveShares(entries.map(entry => entry.record), this.vendors)
    return entries.map(entry => ({ entry, record: withShares(entry.record, shares) }))
  }

  #ordered(kind?: ConnectionKind): Entry[] {
    return [...this.#connections.values()]
      .filter(({ record }) => kind === undefined || record.kind === kind)
      .sort((left, right) => left.serviceOrder - right.serviceOrder || left.record.id.localeCompare(right.record.id))
  }

  /** Clear registered connections from memory without deleting saved records. */
  clear(): void {
    this.onClear?.()
    this.#connections.clear()
    this.#nextServiceOrder = 0
    this.#rotations.clear()
  }
}

function poolKey({ source, kind, model }: SelectionRequest): string {
  return JSON.stringify([source, kind, model])
}

function compareConnections(left: ConnectionRecord, right: ConnectionRecord): number {
  const healthDelta = healthRank(right.health) - healthRank(left.health)
  if (healthDelta !== 0) return healthDelta
  const scoreDelta = right.healthScore - left.healthScore
  if (scoreDelta !== 0) return scoreDelta
  const weightDelta = right.weight - left.weight
  if (weightDelta !== 0) return weightDelta
  return left.serviceId && right.serviceId ? 0 : String(left.id).localeCompare(String(right.id))
}

function healthRank(value: ConnectionHealth): number {
  // Only open circuits whose cooldown has elapsed reach the candidate list.
  return value === 'open' ? 3 : value === 'healthy' ? 2 : 1
}

function withShares(record: ConnectionRecord, shares: ReadonlyMap<ConnectionId, Record<string, number>>): ConnectionRecord {
  const modelShares = shares.get(record.id)
  return modelShares ? { ...record, modelShares } : record
}

function cloneConnection(connection: ConnectionRecord): ConnectionRecord {
  return {
    id: connection.id,
    ...(connection.serviceId && { serviceId: connection.serviceId }),
    kind: connection.kind,
    source: connection.source,
    upstream: connection.upstream,
    format: connection.format,
    baseUrl: connection.baseUrl,
    ...(connection.settings && { settings: { ...connection.settings } }),
    ...(connection.endpoints && { endpoints: { ...connection.endpoints } }),
    ...(connection.secretRef === undefined ? {} : { secretRef: connection.secretRef }),
    ...(connection.vendor === undefined ? {} : { vendor: connection.vendor }),
    ...(connection.pluginVendor && { pluginVendor: true }),
    models: [...connection.models],
    ...(connection.includeCatalog && { includeCatalog: true }),
    ...(connection.chatModelNames && { chatModelNames: { ...connection.chatModelNames } }),
    ...(connection.visionModels && { visionModels: [...connection.visionModels] }),
    ...(connection.modelAliases === undefined ? {} : { modelAliases: { ...connection.modelAliases } }),
    ...(connection.modelShares && { modelShares: { ...connection.modelShares } }),
    weight: connection.weight,
    enabled: connection.enabled,
    health: connection.health,
    healthScore: connection.healthScore,
  }
}

function validGenerationAddress(record: Pick<ConnectionRecord, 'kind' | 'baseUrl' | 'source'>): boolean {
  return record.source !== 'byok' || (record.kind !== 'image' && record.kind !== 'video') || allowedByokUrl(record.baseUrl)
}

function pluginConnection(record: Pick<ConnectionRecord, 'kind' | 'source'> & { vendor?: string | undefined }): boolean {
  return record.source === 'byok' && (record.kind === 'image' || record.kind === 'video')
    && !!record.vendor
}

/** 模型键由注册时校验的用途、厂商 ID 和型号组成。格式可由多个厂商共用。 */
function bindVendor(input: ConnectionInput, vendors: GenerationVendors) {
  const record = normalizeConnection(ConnectionRecordSchema.parse(input))
  if (record.source !== 'byok' || (record.kind !== 'image' && record.kind !== 'video')) return record
  const vendor = record.vendor ?? record.models[0]?.split('/')[1]
  if (!vendor) throw new GenerationError('请选择厂商或指定该厂商的模型', 'HUA_GEN_INVALID_CONFIG')
  const bound = { ...record, vendor, pluginVendor: true as const }
  if (!vendors.resolve(bound) || bound.models.some(key => !vendors.serves(bound, key))) {
    throw new GenerationError('厂商、模型或格式不可用，请检查插件和连接设置', 'HUA_GEN_INVALID_CONFIG')
  }
  const config = connectionValues(vendors.resolve(bound), record.settings)
  return config.settings ? { ...bound, settings: config.settings } : bound
}

function serviceMembers(selector: ConnectionSelector, id: ConnectionId) {
  const records = selector.list()
  const primary = records.find(item => item.id === id)
  const sibling = primary?.serviceId && records.find(item => item.serviceId === primary.serviceId && item.id !== id)
  return { primary, sibling }
}

type Companion = z.output<typeof ConnectionSettingsInputSchema>['companion']

function generationRecords(selector: ConnectionSelector, candidate: ConnectionRecord, companion?: Companion) {
  const { primary, sibling } = serviceMembers(selector, candidate.id)
  if (primary && (primary.kind !== candidate.kind || primary.source !== candidate.source)
    || (sibling && sibling.vendor !== candidate.vendor)) {
    throw new GenerationError('生成能力或厂商与原服务不符', 'HUA_GEN_INVALID_CONFIG')
  }
  const serviceId = primary?.serviceId ?? newConnectionId()
  const rotated = primary && primary.secretRef !== candidate.secretRef
  const records: [ConnectionRecord, ...ConnectionRecord[]] = [{ ...candidate, serviceId, health: rotated ? 'healthy' : candidate.health }]
  const other = companion ?? sibling
  if (other) {
    if (other.kind !== (candidate.kind === 'image' ? 'video' : 'image')) {
      throw new GenerationError('生成能力与服务不匹配', 'HUA_GEN_INVALID_CONFIG')
    }
    const id = sibling?.id ?? newConnectionId()
    const { kind, format, models, weight, enabled, endpoints, modelAliases } = other
    const { upstream, baseUrl, vendor, settings, secretRef } = candidate
    const input: ConnectionInput = {
      id, kind, source: 'byok', serviceId, upstream, baseUrl, vendor, settings, secretRef,
      format, models: [...models], weight, enabled, endpoints, modelAliases,
      health: rotated ? 'healthy' : sibling?.health ?? 'healthy', healthScore: sibling?.healthScore ?? 1,
    }
    // 插件更新可能暂时移除另一项能力，保留其配置，选线时仍由当前插件判断是否支持。
    const bound = companion ? bindVendor(input, selector.vendors) : normalizeConnection(ConnectionRecordSchema.parse(input))
    validateEndpoints(bound, selector.vendors, !companion)
    records.push({ ...bound, serviceId })
  }
  for (const [index, record] of records.entries()) {
    const prior = index === 0 ? primary : sibling
    const modelShares = Object.fromEntries(Object.entries(prior?.modelShares ?? {})
      .filter(([key]) => prior?.vendor === record.vendor
        ? !record.models.length || record.models.includes(key)
        : selector.vendors.serves(record, key)))
    records[index] = { ...record, modelShares }
  }
  return records
}

function normalizeConnection(input: z.output<typeof ConnectionRecordSchema>) {
  const { serviceId, secretRef, settings, vendor, pluginVendor, endpoints, modelAliases, modelShares, visionModels, includeCatalog, chatModelNames, ...base } = input
  const route = { ...base, ...(vendor === undefined ? {} : { vendor }) }
  const selected = new Set(visionModels)
  const names = Object.entries(chatModelNames ?? {}).filter(([id]) => base.models.includes(id))
  const chat = base.kind === 'llm' && base.source === 'byok'
  const custom = chat && selected.size > 0
    ? base.models.filter(model => selected.has(model) && !findBuiltInChatModelForConnection(route, model))
    : []
  return {
    ...route,
    ...(serviceId && { serviceId }),
    ...(modelShares && { modelShares }),
    ...(settings && { settings }),
    ...(endpoints && Object.keys(endpoints).length > 0 && { endpoints }),
    ...((pluginVendor || pluginConnection(route)) && { pluginVendor: true as const }),
    ...(chat && includeCatalog && vendorHasModels('llm', vendor) && { includeCatalog: true }),
    ...(chat && names.length > 0 && { chatModelNames: Object.fromEntries(names) }),
    ...(custom.length > 0 && { visionModels: custom }),
    ...(secretRef === undefined ? {} : { secretRef }),
    ...(modelAliases === undefined ? {} : { modelAliases }),
  } satisfies ConnectionRecord
}

/** Vendor fields of a settings view. */
function vendorView(record: ConnectionRecord, plugins: GenerationVendors): Pick<ConnectionSettingsView, 'vendor' | 'channel'> {
  if (record.source !== 'byok') return {}
  const vendor = connectionVendorId(record) ?? plugins.resolve(record)?.vendor.id
  return { ...(vendor === undefined ? {} : { vendor }), channel: connectionChannel(record, plugins) }
}

function validateEndpoints(record: ConnectionRecord, vendors: GenerationVendors, restoring = false): void {
  const offer = vendors.offer(record)
  const allowed = restoring && !offer
    ? record.kind === 'video' ? ['videoCreate', 'videoQuery'] as const : ['imageGeneration', 'imageEdit'] as const
    : endpointOperations(offer?.endpoints)
  if (record.endpoints && (record.source !== 'byok' || (record.kind !== 'image' && record.kind !== 'video') || connectionChannel(record, vendors) !== 'relay'
    || endpointIssue(allowed, record.endpoints))) {
    throw new GenerationError('请检查中转接口格式、路径和视频提交与查询路径配对', 'HUA_GEN_INVALID_CONFIG')
  }
}

function rejectPathSecret(paths: readonly string[], key: string): void {
  if (paths.some(path => pathContainsKey(path, key))) {
    throw new RemoteError('HUA_CONNECTION_KEY_IN_PATH', '请勿将密钥写入连接地址或接口路径', {})
  }
}

function settingsAddress(record: ConnectionRecord, vendors: GenerationVendors): string {
  if (record.source === 'byok' && endpointOperations(vendors.offer(record)?.endpoints).length
    && connectionChannel(record, vendors) === 'relay') return record.baseUrl
  const url = new URL(record.baseUrl)
  return `${url.protocol}//••••`
}

/** End a chat call on a route outside the selected source before any adapter reads a key or sends a request. */
// oxlint-disable-next-line typescript/require-await -- the waterfall expects an async stream; this one ends at once.
async function* rejectOtherSource(): AsyncIterable<StreamChunk> {
  const { failure } = LlmError.fromFailure({ code: 'HUA_GEN_CONNECTION_MISSING', message: 'HUA_GEN_CONNECTION_MISSING' })
  yield { type: 'finish', reason: { kind: 'error', failure } }
}

const CONNECTION_KINDS = ['llm', 'image', 'video', 'audio'] as const

/** Package name used by the Host profile. */
export const name = 'hua-connections'
/** The connection plugin owns local persistence and requires the database. */
export const inject = ['huaDb']

declare module '@deepseek-ai/cordis' {
  interface Context { connections: ConnectionsService }
  interface Events {
    /**
     * A generation plugin registered or removed all its models.
     * @mode emit
     * @param event Changed model keys and availability. A channel change only affects that vendor’s connections.
     */
    'hua/connections/vendor-changed'(event: { keys: readonly string[]; available: boolean; channel?: string }): void
    /**
     * The connection changed health state or cloud model availability.
     * @mode emit
     * @param event Connection identity, new state and optional generation error code.
     */
    'hua/generation/connection-health'(event: ConnectionHealthEvent): void
    /**
     * One capability's selected billing source changed after durable persistence.
     * @mode emit
     * @param event Capability kind and newly persisted source (`byok` or `cloud`).
     */
    'hua/connections/source-changed'(event: ConnectionSourceChangedEvent): void
    /**
     * Video registration availability changed after configuration, adapter changes or loss of access.
     * @mode emit
     */
    'hua/connections/review-changed'(): void
    /**
     * 共享服务密钥替换后，使用连接凭据的备案适配器重新确认所属空间。
     * @mode parallel
     * @param previous 换密钥前的 Host 视频连接快照。
     */
    'hua/connections/key-replaced'(previous: ConnectionRecord): Promise<void>
  }
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** 连接地址前缀或接口路径含有连接密钥。 */
    HUA_CONNECTION_KEY_IN_PATH: {}
  }
}

/** Typert methods used by the model and connection settings page. */
export class ConnectionsRemoteController extends TypertRemoteService {
  static inject = ['remoteAccess', 'typert', 'typertGateway', 'connections', 'credentials', 'modelCatalog']

  private readonly lifetime = new AbortController()

  constructor(ctx: Context, private readonly timeoutMs = Config.parse({}).testTimeoutMs) {
    super(ctx, 'connectionsRemote', { namespace: 'connections' })
    ctx.effect(() => () => { this.lifetime.abort() }, 'connections health subscriptions')
  }

  /** List connections without returning credential references or values. */
  @Remote('list')
  async list(kind?: ConnectionKind): Promise<readonly ConnectionSettingsView[]> {
    return Promise.all(this.ctx.connections.list(kind).map(async record => {
      const { secretRef, ...safe } = record
      const view = { ...safe, ...vendorView(record, this.ctx.connections.selector.vendors), baseUrl: settingsAddress(record, this.ctx.connections.selector.vendors) }
      if (record.source !== 'byok' || secretRef === undefined) return { ...view, credentialConfigured: false }
      const info = await this.ctx.credentials.describe(credentialRef(secretRef))
      return {
        ...view,
        credentialConfigured: info.configured,
        ...(record.settings || info.masked === undefined ? {} : { maskedSecret: info.masked }),
      }
    }))
  }

  /** List the vendors a connection can be added for, with their official addresses and models. */
  @Remote('vendors')
  vendors(): readonly ConnectionVendorView[] {
    return connectionVendorViews(this.ctx.get('generation')?.listModels() ?? [], this.ctx.connections.selector.vendors)
  }

  /** 列出生成厂商插件声明过的厂商与指向它们的连接，停用的插件也在内。 */
  @Remote('vendorPlugins')
  vendorPlugins(): readonly VendorPluginView[] {
    return this.ctx.connections.vendorPlugins()
  }

  /** Resolve catalog matches using the saved address when the editor only has its mask. */
  @Remote('customChatModels')
  customChatModels(input: {
    id?: string
    upstream: string
    vendor?: string
    baseUrl?: string
    models: readonly string[]
  }): readonly string[] {
    const baseUrl = input.baseUrl ?? this.ctx.connections.list('llm').find(item => item.id === input.id)?.baseUrl ?? ''
    const record = { ...input, baseUrl }
    return ModelIdsSchema.parse(input.models).filter(model => !findBuiltInChatModelForConnection(record, model))
  }

  /**
   * Discover chat models or make one explicit, potentially billable test on a draft connection.
   * @param input - Draft address and key, or a stored BYOK chat connection id. Omit model for a free listing.
   * @returns Model IDs or a diagnostic code, never provider text.
   */
  @Remote('probeChat')
  async probeChat(input: ChatProbeInput): Promise<ChatProbeResult> {
    const saved = this.ctx.connections.list('llm').find(item => item.source === 'byok' && item.id === input.id)
    if (input.id && !saved) return { outcome: 'cancelled' }
    const controller = new AbortController()
    const timer = setTimeout(() => { controller.abort() }, this.timeoutMs)
    const signal = AbortSignal.any([controller.signal, this.lifetime.signal])
    const aborted = Promise.withResolvers<ChatProbeResult>()
    const stop = (): void => { aborted.resolve({ outcome: this.lifetime.signal.aborted ? 'cancelled' : 'unreachable' }) }
    signal.addEventListener('abort', stop, { once: true })
    try {
      return await Promise.race([aborted.promise, probeChat(input, saved, this.ctx.credentials, signal)])
    } catch {
      return { outcome: 'unreachable' }
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', stop)
    }
  }

  /**
   * 免费识别本人填写的中转站。
   * @param input 未保存的地址和密钥，以及可选的备案设置。
   * @returns 兼容格式与各能力状态，或不含上游原文的诊断。
   */
  @Remote('probeRelay')
  async probeRelay(input: RelayProbeInput): Promise<RelayProbeResult> {
    return probeRelay(input, this.ctx.connections.selector.vendors, this.lifetime.signal, this.timeoutMs)
  }

  /** Create or update a connection. Moving a saved BYOK key to another origin requires a new secret. */
  @Remote('upsert')
  async upsert(input: z.input<typeof ConnectionSettingsInputSchema>): Promise<ConnectionSettingsView> {
    const parsed = ConnectionSettingsInputSchema.parse(input)
    if (parsed.source === 'cloud') {
      throw new GenerationError('Cloud connections are read-only and managed by the Host', 'HUA_GEN_INVALID_CONFIG')
    }
    const id = parsed.id ?? newConnectionId()
    const members = () => serviceMembers(this.ctx.connections.selector, id)
    const before = members()
    const { primary: existing, sibling } = before
    if (existing?.source === 'cloud') {
      throw new GenerationError('Cloud connections are read-only and managed by the Host', 'HUA_GEN_INVALID_CONFIG')
    }
    const baseUrl = parsed.baseUrl ?? existing?.baseUrl
    if (baseUrl === undefined) {
      throw new GenerationError('Enter the address of the new connection', 'HUA_GEN_INVALID_CONFIG')
    }
    if (!validGenerationAddress({ ...parsed, baseUrl })) {
      throw new GenerationError('请使用 HTTPS 或本机回环 HTTP 地址', 'HUA_GEN_INVALID_CONFIG')
    }
    const vendors = this.ctx.connections.selector.vendors
    const vendor = parsed.vendor ?? parsed.models[0]?.split('/')[1]
    const plugin = vendors.resolve({ kind: parsed.kind, format: parsed.format, ...(vendor && { vendor }) })
    const config = connectionValues(plugin, parsed.settings ?? existing?.settings, parsed.secrets)
    if (config.settings && parsed.secret !== undefined) throw new GenerationError('请按插件要求填写密钥', 'HUA_GEN_INVALID_CONFIG')
    const secret = config.secret ?? parsed.secret
    let secretRef: string | undefined
    if (secret !== undefined) {
      secretRef = `HUA_CONNECTION_${String(id).replaceAll('-', '_').toUpperCase()}_${String(newConnectionId()).replaceAll('-', '_').toUpperCase()}`
    } else if (existing?.secretRef !== undefined) {
      if (new URL(existing.baseUrl).origin !== new URL(baseUrl).origin
        || (!!config.settings !== !!existing.settings) || (existing.pluginVendor && existing.vendor !== plugin?.vendor.id)) {
        throw new GenerationError('Enter a new API key when changing the connection origin', 'HUA_GEN_INVALID_CONFIG')
      }
      secretRef = existing.secretRef
    }
    const endpoints = parsed.endpoints ?? existing?.endpoints
    const candidate = bindVendor({
      id,
      kind: parsed.kind,
      source: parsed.source,
      upstream: parsed.upstream,
      format: parsed.format,
      baseUrl,
      ...(config.settings && { settings: config.settings }),
      ...(secretRef === undefined ? {} : { secretRef }),
      ...(parsed.vendor === undefined ? {} : { vendor: parsed.vendor }),
      models: parsed.models,
      ...(parsed.includeCatalog && { includeCatalog: true }),
      ...(parsed.chatModelNames && { chatModelNames: parsed.chatModelNames }),
      ...(parsed.visionModels && { visionModels: parsed.visionModels }),
      ...(endpoints && Object.keys(endpoints).length > 0 && { endpoints }),
      ...(parsed.modelAliases === undefined ? {} : { modelAliases: parsed.modelAliases }),
      weight: parsed.weight,
      enabled: parsed.enabled,
      health: existing?.health ?? 'healthy',
      healthScore: existing?.healthScore ?? 1,
    }, vendors)
    if (existing?.pluginVendor && !candidate.pluginVendor) {
      throw new GenerationError('厂商不可用，请检查插件和连接设置', 'HUA_GEN_INVALID_CONFIG')
    }
    validateEndpoints(candidate, vendors)
    LlmRoutes.validate(candidate)
    const { companion } = parsed
    if (candidate.kind === 'image' || candidate.kind === 'video') {
      const records = generationRecords(this.ctx.connections.selector, candidate, companion)
      const paths = [new URL(candidate.baseUrl).pathname, ...records.flatMap(record => Object.values(record.endpoints ?? {}))]
      if (candidate.settings) paths.push(...Object.values(candidate.settings))
      if (secret) for (const key of Object.values(decodeKeys(candidate, secret))) rejectPathSecret(paths, key)
      const pathsChanged = existing && (baseUrl !== existing.baseUrl || !isDeepStrictEqual(candidate.endpoints, existing.endpoints)
        || !isDeepStrictEqual(candidate.settings, existing.settings) || !isDeepStrictEqual(records[1]?.endpoints, sibling?.endpoints))
      if (existing?.secretRef && (secret || pathsChanged)) {
        const key = savedKey(await this.ctx.credentials.resolve(credentialRef(existing.secretRef)))
        if (!key && !secret) throw new GenerationError('请重新填写连接密钥', 'HUA_GEN_INVALID_CONFIG')
        if (key) for (const saved of Object.values(decodeKeys(existing, key))) rejectPathSecret(paths, saved)
        if (!isDeepStrictEqual(before, members())) {
          throw new GenerationError('检查路径期间连接已变更，请重新打开连接设置', 'HUA_GEN_INVALID_CONFIG')
        }
        bindVendor(candidate, vendors)
      }
    }
    if (secret !== undefined && secretRef !== undefined) {
      try {
        await this.ctx.credentials.set(credentialRef(secretRef), secret)
      } catch (error) {
        if (!candidate.settings) throw error
        throw new GenerationError('无法保存连接密钥，请检查凭据保护设置', 'HUA_GEN_INVALID_CONFIG')
      }
    }
    let record: ConnectionRecord
    try {
      if (vendors.resolve(candidate) !== plugin || !isDeepStrictEqual(before, members())) {
        throw new GenerationError('连接或插件已变更，请重新打开连接设置', 'HUA_GEN_INVALID_CONFIG')
      }
      record = this.ctx.connections.upsert(candidate, companion)
    } catch (error) {
      if (secret !== undefined && secretRef !== undefined) {
        await this.ctx.credentials.unset(credentialRef(secretRef))
      }
      throw error
    }
    if (existing?.secretRef && secret !== undefined && secretRef !== existing.secretRef) {
      const video = existing.kind === 'video' ? existing : sibling?.kind === 'video' ? sibling : undefined
      try {
        if (video && video.baseUrl === record.baseUrl && video.vendor === record.vendor
          && isDeepStrictEqual(video.settings, record.settings)) {
          await this.ctx.parallel('hua/connections/key-replaced', video)
        }
      } finally {
        await this.ctx.credentials.unset(credentialRef(existing.secretRef))
      }
    }
    const { secretRef: _secretRef, ...safe } = record
    const info = record.source === 'byok' && record.secretRef
      ? await this.ctx.credentials.describe(credentialRef(record.secretRef))
      : undefined
    return {
      ...safe,
      ...vendorView(record, this.ctx.connections.selector.vendors),
      baseUrl: settingsAddress(record, this.ctx.connections.selector.vendors),
      credentialConfigured: info?.configured ?? false,
      ...(record.settings || info?.masked === undefined ? {} : { maskedSecret: info.masked }),
    }
  }

  /** 调整指定生成连接在一个模型中的百分比，其他服务按原比例分担。 */
  @Remote('setModelShare')
  setModelShare(id: string, model: string, percent: number): void {
    this.ctx.connections.selector.setModelShare(ConnectionIdSchema.parse(id), z.string().trim().min(1).parse(model), percent)
  }

  /** 删除最后一项能力时一并删除服务密钥。 */
  @Remote('removeConnection')
  async removeConnection(id: string): Promise<void> {
    const connectionId = ConnectionIdSchema.parse(id)
    const record = this.ctx.connections.list().find(item => item.id === connectionId)
    if (record?.source === 'cloud') {
      throw new GenerationError('Cloud connections are read-only and managed by the Host', 'HUA_GEN_INVALID_CONFIG')
    }
    this.ctx.connections.remove(connectionId)
    if (record?.secretRef && !this.ctx.connections.list().some(item => item.secretRef === record.secretRef)) {
      await this.ctx.credentials.unset(credentialRef(record.secretRef))
    }
  }

  /** Test a connection without including upstream response data. */
  @Remote('test')
  test(id: string): Promise<ConnectionTestResult> { return this.ctx.connections.test(ConnectionIdSchema.parse(id)) }

  /** Return the selected source for a generation capability. */
  @Remote('sourceFor')
  sourceFor(kind: ConnectionKind): 'byok' | 'cloud' { return this.ctx.connections.sourceFor(z.enum(['llm', 'image', 'video', 'audio']).parse(kind)) }

  /** Select BYOK or cloud for a generation capability. */
  @Remote('setSourceFor')
  setSourceFor(kind: ConnectionKind, source: 'byok' | 'cloud'): void {
    this.ctx.connections.setSourceFor(z.enum(['llm', 'image', 'video', 'audio']).parse(kind), z.enum(['byok', 'cloud']).parse(source))
  }

  /**
   * Subscribe to billing sources and changes to generation vendors and media registration.
   * @param signal - Remote subscriber lifetime.
   * @returns The current sources, then saved source changes and vendor or registration invalidations in order.
   */
  @Remote({ mode: 'stream' })
  async *followSources(signal: AbortSignal): AsyncIterable<ConnectionSourceChangedEvent | { kind: 'vendors' | 'review' }> {
    const lifetime = AbortSignal.any([signal, this.lifetime.signal])
    if (lifetime.aborted) return
    const pending: (ConnectionSourceChangedEvent | { kind: 'vendors' | 'review' })[] = []
    let ready = Promise.withResolvers<void>()
    const stop = this.ctx.on('hua/connections/source-changed', event => {
      pending.push(event)
      ready.resolve()
    })
    const stopReview = this.ctx.on('hua/connections/review-changed', () => {
      pending.push({ kind: 'review' })
      ready.resolve()
    })
    const stopVendors = this.ctx.on('hua/connections/vendor-changed', () => {
      pending.push({ kind: 'vendors' })
      ready.resolve()
    })
    const wake = (): void => { ready.resolve() }
    lifetime.addEventListener('abort', wake, { once: true })
    pending.push(...CONNECTION_KINDS.map(kind => ({ kind, source: this.ctx.connections.sourceFor(kind) })))
    try {
      while (!lifetime.aborted) {
        const next = pending.shift()
        if (next) yield next
        else {
          await ready.promise
          ready = Promise.withResolvers<void>()
        }
      }
    } finally {
      lifetime.removeEventListener('abort', wake)
      stopReview()
      stopVendors()
      stop()
    }
  }

  /** List all user-configured chat model price overrides. */
  @Remote('listModelPrices')
  listModelPrices(): readonly LlmModelPriceRecord[] {
    return this.ctx.connections.listModelPrices()
  }

  /** List every editable chat model with its price source for the settings page. */
  @Remote('listChatModelPrices')
  listChatModelPrices(): Promise<readonly ChatModelPriceEntry[]> {
    return listChatModelPrices(this.ctx, this.ctx.connections, this.ctx.connections.selector.list('llm'))
  }

  /** Read user override, built-in catalog price, and effective price for one chat model. */
  @Remote('getModelPrice')
  getModelPrice(provider: string, model: string): LlmModelPriceView {
    return this.ctx.connections.getModelPrice(provider, model)
  }

  /** Save or update a user-configured chat model price override. */
  @Remote('saveModelPrice')
  saveModelPrice(input: LlmModelPriceInput): LlmModelPriceView {
    return this.ctx.connections.saveModelPrice(input)
  }

  /** Remove a user-configured chat model price override. */
  @Remote('removeModelPrice')
  removeModelPrice(provider: string, model: string): LlmModelPriceView {
    return this.ctx.connections.removeModelPrice(provider, model)
  }

  /**
   * Subscribe to live connection health and cloud model availability.
   * @param signal - Remote subscriber lifetime.
   * @returns Future connection health updates in emit order until disconnect or plugin disposal.
   */
  @Remote({ mode: 'stream' })
  async *followHealth(signal: AbortSignal): AsyncIterable<ConnectionHealthUpdate> {
    const lifetime = AbortSignal.any([signal, this.lifetime.signal])
    if (lifetime.aborted) return
    const pending: ConnectionHealthUpdate[] = []
    let ready = Promise.withResolvers<void>()
    const stop = this.ctx.on('hua/generation/connection-health', event => {
      pending.push({
        connectionId: String(event.connectionId),
        state: event.state,
        ...(event.cloudModels && { cloudModels: event.cloudModels }),
        ...(event.errorCode === undefined ? {} : { errorCode: event.errorCode }),
      })
      ready.resolve()
    })
    let closed = false
    const close = () => {
      if (closed) return
      closed = true
      stop()
      ready.resolve()
    }
    lifetime.addEventListener('abort', close, { once: true })
    try {
      while (!lifetime.aborted) {
        const next = pending.shift()
        if (next) yield next
        else {
          await ready.promise
          ready = Promise.withResolvers<void>()
        }
      }
    } finally {
      lifetime.removeEventListener('abort', close)
      close()
    }
  }
}

/** Install the connection selector and settings Remote API. */
export function apply(ctx: Context, config?: Config): void {
  ctx.effect(() => ctx.huaDb.registerMigrations('connections', CONNECTION_MIGRATIONS), 'connections migrations')
  const { testTimeoutMs } = Config.parse(config)
  const probes = new Map<ConnectionId, AbortController>()
  const routes = new LlmRoutes()
  const sourceSelection = new Map<ConnectionKind, 'byok' | 'cloud'>()
  const sourceFor: ConnectionsService['sourceFor'] = kind => sourceSelection.get(kind) ?? 'byok'
  for (const row of ctx.huaDb.read(db => db.all('SELECT kind, source FROM hua_connection_sources'))) {
    sourceSelection.set(z.enum(['llm', 'image', 'video', 'audio']).parse(row.kind), z.enum(['byok', 'cloud']).parse(row.source))
  }
  const selector = new ConnectionSelector(
    config,
    event => { ctx.emit('hua/generation/connection-health', event) },
    (id, record) => {
      ctx.huaDb.transaction(db => {
        if (record && record.source === 'byok') {
          db.run('INSERT INTO hua_connections (id, record_json) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET record_json=excluded.record_json', [id, JSON.stringify(record)])
        } else {
          db.run('DELETE FROM hua_connections WHERE id = ?', [id])
        }
        routes.update(sourceFor('llm'), id, record)
      })
      probes.get(id)?.abort()
    },
    () => {
      for (const probe of probes.values()) probe.abort()
      probes.clear()
      routes.clear()
    },
    groups => {
      const before = selector.list()
      ctx.huaDb.transaction(db => {
        for (const [id, records] of groups) {
          const key = 'service:' + id
          if (records.length) {
            db.run('INSERT INTO hua_connections (id, record_json) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET record_json=excluded.record_json',
              [key, JSON.stringify(storedService(records))])
          } else db.run('DELETE FROM hua_connections WHERE id = ?', [key])
        }
      })
      for (const item of before) {
        const records = item.serviceId && groups.get(item.serviceId)
        if (records && !records.some(record => isDeepStrictEqual(record, item))) probes.get(item.id)?.abort()
      }
    },
  )
  // 服务首次插入后只原位更新，按行号恢复保存顺序。
  for (const row of ctx.huaDb.read(db => db.all('SELECT id, record_json FROM hua_connections ORDER BY rowid'))) {
    const data: unknown = JSON.parse(String(row.record_json))
    if (String(row.id).startsWith('service:')) {
      selector.restoreService(String(row.id), data)
    } else {
      const saved = ConnectionRecordSchema.parse(data)
      if (saved.source === 'byok') selector.register(saved)
    }
  }
  ctx.inject(['piAiProviders', 'credentials'], child => {
    child.effect(() => routes.bind(child.piAiProviders, selector.list('llm'), sourceFor('llm')), 'hua-connections.llm')
  })
  const modelPrices = new LlmModelPriceStore(ctx.huaDb, () => selector.list('llm'))
  ctx.inject(['llm'], child => {
    child.effect(() => bindLlmModelInfoCache(child, () => modelPrices.list()), 'hua-connections.llm-model-cache')
  })
  ctx.on('llm/stream', (options, next) => (
    sourceFor('llm') === 'cloud' && options.provider !== HUA_CLOUD_LLM_PROVIDER ? rejectOtherSource() : next()
  ), { global: true, prepend: true })
  const cloud = new CloudConnectionRegistry(selector)
  const vendorOwners = new Map<string, string>()
  const service: ConnectionsService & { readonly ctx: Context } = {
    ctx,
    selector,
    registerGenerationVendor(this: { readonly ctx: Context }, input) {
      const generation = ctx.get('generation')
      if (!generation) throw new GenerationError('注册厂商前请加载生成服务', 'HUA_GEN_INVALID_REGISTRATION')
      // 调用方上下文给出注册厂商的插件模块。
      const module = registrationModule(this.ctx)
      const remove = selector.vendors.register(input, generation, ctx.get('modelCatalog'), module, this.ctx.fiber.entry?.options.id)
      if (module !== undefined) {
        vendorOwners.set(input.id, module)
        try {
          rememberVendorPlugin(ctx.huaDb, module, input.id, selector.vendors)
        } catch (error) {
          vendorOwners.delete(input.id)
          remove()
          throw error
        }
      }
      const keys = 'protocol' in input ? [] : input.models.map(model => String(model.spec.key))
      const channels = 'protocol' in input
        ? [...selector.vendors.get(input.id)?.keys ?? []]
        : [...new Set(input.channels?.map(caller => String(caller.key)))]
      const notify = (available: boolean) => {
        if (keys.length) ctx.emit('hua/connections/vendor-changed', { keys, available })
        if (channels.length) ctx.emit('hua/connections/vendor-changed', { keys: channels, available, channel: input.id })
      }
      notify(true)
      let active = true
      return () => {
        if (!active) return
        active = false
        vendorOwners.delete(input.id)
        remove()
        for (const record of selector.list()) {
          if (record.kind !== 'llm' && record.vendor === input.id) probes.get(record.id)?.abort()
        }
        notify(false)
      }
    },
    vendorPlugins: () => listVendorPlugins(ctx.huaDb, selector.list(), selector.vendors, vendorOwners),
    registerCloudConnection: options => cloud.register(options),
    async test(id) {
      probes.get(id)?.abort()
      const controller = new AbortController()
      probes.set(id, controller)
      try {
        const record = selector.list().find(item => item.id === id)
        const model = record?.endpoints && (record.models[0] ?? [...(selector.vendors.resolve(record)?.keys ?? [])]
          .find(key => key.startsWith(`${record.kind}/`)))
        return await testConnection(record, ctx.get('credentials'), controller, testTimeoutMs, selector.vendors, model)
      } finally {
        if (probes.get(id) === controller) probes.delete(id)
      }
    },
    list: kind => selector.list(kind),
    upsert(input, companion) {
      cloud.assertEditable(input)
      if (!validGenerationAddress(input)) throw new GenerationError('请使用 HTTPS 或本机回环 HTTP 地址', 'HUA_GEN_INVALID_CONFIG')
      if (input.kind === 'image' || input.kind === 'video') {
        const saved = selector.upsertGeneration(input, companion)
        if (selector.list('video').some(item => item.serviceId === saved.serviceId)) ctx.emit('hua/connections/review-changed')
        return saved
      }
      const candidate = bindVendor(input, selector.vendors)
      validateEndpoints(candidate, selector.vendors)
      const current = selector.list().find(record => record.id === input.id)
      if (companion || current?.serviceId || candidate.serviceId) throw new GenerationError('请保留原服务的生成能力', 'HUA_GEN_INVALID_CONFIG')
      if (current) selector.replace(candidate)
      else selector.register(candidate)
      const saved = selector.list().find(record => record.id === input.id)
      if (!saved) throw new GenerationError('Connection could not be registered', 'HUA_GEN_CONNECTION_MISSING')
      return saved
    },
    remove(id) {
      cloud.assertEditable({ id })
      const video = selector.list('video').some(record => record.id === id)
      selector.remove(id)
      if (video) ctx.emit('hua/connections/review-changed')
    },
    sourceFor,
    resolveSource(kind, model) {
      const source = service.sourceFor(kind)
      if (!selector.candidates({ kind, model, source }).length) {
        throw new GenerationError(`No enabled ${source} connection supports ${kind}/${model}`, 'HUA_GEN_CONNECTION_MISSING')
      }
      return source
    },
    setSourceFor(kind, source) {
      const previous = sourceFor(kind)
      if (previous === source) return
      const restoreByok = kind === 'llm' && source === 'byok' && previous === 'cloud'
      try {
        ctx.huaDb.transaction(db => {
          db.run('INSERT INTO hua_connection_sources (kind, source) VALUES (?, ?) ON CONFLICT(kind) DO UPDATE SET source=excluded.source', [kind, source])
          if (restoreByok) routes.publish(selector.list('llm'), source)
        })
      } catch (error) {
        if (restoreByok) routes.clear()
        throw error
      }
      sourceSelection.set(kind, source)
      if (kind === 'llm' && source === 'cloud') routes.clear()
      ctx.emit('hua/connections/source-changed', { kind, source })
    },
    preview: request => selector.preview(request),
    select: request => selector.select(request),
    listModelPrices: () => modelPrices.list(),
    getModelPrice: (provider, model) => modelPrices.get(provider, model),
    saveModelPrice(input) {
      const view = modelPrices.save(input)
      warmChatModelInfo(ctx, view.provider, view.model)
      return view
    },
    removeModelPrice: (provider, model) => modelPrices.remove(provider, model),
  }
  // 让方法里的 `this.ctx` 指向使用服务的插件。
  Object.defineProperty(service, Service.tracker, { value: { property: 'ctx' } })
  ctx.effect(() => {
    ctx.provide('connections', service)
    return () => {
      selector.clear()
      sourceSelection.clear()
    }
  }, 'hua-connections.lifecycle')
  ctx.inject(['credentials'], child => { new ConnectionsRemoteController(child, testTimeoutMs) })
}
