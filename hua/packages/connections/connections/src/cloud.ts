/** Host 只读云端连接构造与注册、来源变更事件载荷与内存态连接服务 fake（CLD-CLIENT §3.3、§5）。 */

import { createHash } from 'node:crypto'
import {
  extractBuiltInCatalogPrice,
  findBuiltInChatModel,
  formatChatModelKey,
  LlmModelPriceInputSchema,
  type LlmModelPriceInput,
  type LlmModelPriceRecord,
  type LlmModelPriceView,
} from './llm-pricing.ts'
import type { ConnectionTestResult } from './probe.ts'
import { GenerationError, HuaGenerationService } from '@hua/generation'
import { ConnectionIdSchema } from '@hua/contracts'
import type { ConnectionId } from '@hua/ids'
import {
  ConnectionSelector,
  type Config,
  type ConnectionInput,
  type ConnectionKind,
  type ConnectionRecord,
  type ConnectionsService,
  type SelectionRequest,
} from './index.ts'

/** 云端网关连接固定使用的 API 格式标识。 */
export const HUA_CLOUD_CONNECTION_FORMAT = 'hua-cloud'

/** 云端对话在 `ctx.llm` 中的唯一路由键。 */
export const HUA_CLOUD_LLM_PROVIDER = 'hua-cloud'

/** M4 云端网关支持的三类能力；音频暂不提供云端连接。 */
export const CLOUD_SUPPORTED_KINDS = ['llm', 'image', 'video'] as const

/** M4 支持云端连接的能力子集。 */
export type CloudSupportedKind = typeof CLOUD_SUPPORTED_KINDS[number]

/** `hua/connections/source-changed` 事件载荷。 */
export interface ConnectionSourceChangedEvent {
  readonly kind: ConnectionKind
  readonly source: 'byok' | 'cloud'
}

/** 构造只读云端连接所需的参数。 */
export interface TrustedCloudConnectionOptions {
  readonly id?: ConnectionId
  readonly kind: ConnectionKind
  readonly gatewayBaseUrl: string
  readonly models: readonly string[]
  readonly enabled?: boolean
}

/** 已注册的只读云端连接。直接调用即注销。 */
export interface CloudConnectionRegistration {
  (): void
  /**
   * 按新目录替换可选模型，保留连接 ID 与健康状态。列表未变或连接已注销时无副作用。
   * @param models - 新目录中该能力的全部模型。
   */
  updateModels(models: readonly string[]): void
}

function validateTrustedGatewayUrl(raw: string): string {
  let url: URL
  try {
    url = new URL(raw)
  } catch (error) {
    throw new GenerationError('Invalid cloud gateway URL', 'HUA_GEN_INVALID_CONFIG', { cause: error })
  }
  const loopback = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if ((url.protocol !== 'https:' && !loopback) || url.username || url.password || url.search || url.hash) {
    throw new GenerationError(
      'Cloud gateway URL must use HTTPS (or loopback HTTP) without credentials, query or fragment',
      'HUA_GEN_INVALID_CONFIG',
    )
  }
  return url.toString().replace(/\/+$/, '')
}

/**
 * 由网关地址和能力推导固定的连接 ID。任务只保存连接 ID，重启后须能找回同一条连接。
 * 结果符合 UUIDv7 格式，时间戳部分取自摘要，不表示创建时间。
 */
function stableConnectionId(baseUrl: string, kind: ConnectionKind): ConnectionId {
  const bytes = createHash('sha256').update(JSON.stringify([HUA_CLOUD_CONNECTION_FORMAT, baseUrl, kind])).digest().subarray(0, 16)
  bytes[6] = 0x70 | (bytes.readUInt8(6) & 0x0f)
  bytes[8] = 0x80 | (bytes.readUInt8(8) & 0x3f)
  return ConnectionIdSchema.parse(bytes.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5'))
}

function uniqueModels(models: readonly string[]): string[] {
  return [...new Set(models.map(item => item.trim()).filter(Boolean))]
}

/**
 * 构造仅由 Host 可信环境与已验签目录生成的只读 cloud 连接记录（无 `secretRef`）。
 * 模型列表可以为空：此时不能新建调用，已有任务仍可按连接 ID 轮询和取消。
 * @param options - 能力类型、可信网关地址与可用模型列表。省略 `id` 时按地址与能力推导固定 ID。
 * @returns 通过校验的只读 cloud {@link ConnectionInput}。
 */
export function createCloudConnectionInput(options: TrustedCloudConnectionOptions): ConnectionInput {
  if (options.kind === 'audio') {
    throw new GenerationError('Cloud audio generation is unavailable in M4', 'HUA_GEN_UNSUPPORTED')
  }
  const baseUrl = validateTrustedGatewayUrl(options.gatewayBaseUrl)
  return {
    id: options.id ?? stableConnectionId(baseUrl, options.kind),
    kind: options.kind,
    source: 'cloud',
    upstream: HUA_CLOUD_CONNECTION_FORMAT,
    format: HUA_CLOUD_CONNECTION_FORMAT,
    baseUrl,
    models: uniqueModels(options.models),
    weight: 1,
    enabled: options.enabled ?? true,
    health: 'healthy',
    healthScore: 1,
  }
}

/** 登记 Host 提供的只读云端连接，并拒绝经连接服务改写或删除它们。 */
export class CloudConnectionRegistry {
  readonly #ids = new Set<ConnectionId>()

  constructor(private readonly selector: ConnectionSelector) {}

  /** 注册一条只读云端连接，返回注销函数与模型更新入口。 */
  register(options: TrustedCloudConnectionOptions): CloudConnectionRegistration {
    const input = createCloudConnectionInput(options)
    const id = ConnectionIdSchema.parse(input.id)
    const remove = this.selector.register(input)
    this.#ids.add(id)
    let active = true
    return Object.assign(() => {
      if (!active) return
      active = false
      this.#ids.delete(id)
      remove()
    }, {
      updateModels: (next: readonly string[]) => {
        const current = this.selector.list().find(item => item.id === id)
        if (!active || !current) return
        const models = uniqueModels(next)
        // 替换会重置熔断计数，列表未变时不替换。
        if (models.length === current.models.length && models.every(model => current.models.includes(model))) return
        this.selector.replace({ ...current, models, visionModels: undefined })
      },
    })
  }

  /** 拒绝新建云端连接，或借已登记的 ID 改写它。 */
  assertEditable(connection: Pick<ConnectionInput, 'id'> & { readonly source?: ConnectionRecord['source'] }): void {
    if (connection.source === 'cloud' || [...this.#ids].some(id => id === connection.id)) {
      throw new GenerationError('Cloud connections are read-only and managed by the Host', 'HUA_GEN_INVALID_CONFIG')
    }
  }
}

/** `FakeConnectionsService` 的可选配置与事件钩子。 */
export interface FakeConnectionsOptions {
  readonly selectorConfig?: Config
  readonly generation?: HuaGenerationService
  readonly onSourceChanged?: (event: ConnectionSourceChangedEvent) => void
  readonly testResult?: (record: ConnectionRecord | undefined) => Promise<ConnectionTestResult>
}

/** 无数据库与钥匙串依赖的内存连接服务 fake，严格保持四类来源独立与不跨源回退。 */
export class FakeConnectionsService implements ConnectionsService {
  readonly selector: ConnectionSelector
  readonly generation: HuaGenerationService
  private readonly sources = new Map<ConnectionKind, 'byok' | 'cloud'>([
    ['llm', 'byok'],
    ['image', 'byok'],
    ['video', 'byok'],
    ['audio', 'byok'],
  ])
  private readonly cloud: CloudConnectionRegistry
  private readonly modelPrices = new Map<string, LlmModelPriceRecord>()
  private readonly onSourceChanged: FakeConnectionsOptions['onSourceChanged']
  private readonly testHandler: FakeConnectionsOptions['testResult']

  constructor(options: FakeConnectionsOptions = {}) {
    this.generation = options.generation ?? new HuaGenerationService()
    this.selector = new ConnectionSelector(options.selectorConfig)
    this.cloud = new CloudConnectionRegistry(this.selector)
    this.onSourceChanged = options.onSourceChanged
    this.testHandler = options.testResult
  }

  registerGenerationVendor(input: Parameters<ConnectionsService['registerGenerationVendor']>[0]): () => void {
    return this.selector.vendors.register(input, this.generation)
  }

  /** @returns 替身不持久化插件声明。 */
  vendorPlugins(): [] {
    return []
  }

  registerCloudConnection(options: TrustedCloudConnectionOptions): CloudConnectionRegistration {
    return this.cloud.register(options)
  }

  async test(id: ConnectionId): Promise<ConnectionTestResult> {
    const record = this.selector.list().find(item => item.id === id)
    if (this.testHandler) return this.testHandler(record)
    if (!record) return { ok: false, outcome: 'cancelled', latencyMs: 0, message: 'Connection not found' }
    if (record.source === 'cloud') return { ok: false, outcome: 'unsupported', latencyMs: 0, message: 'Cloud connections do not use BYOK probes' }
    return { ok: true, outcome: 'ok', latencyMs: 1, message: 'ok', status: 200 }
  }

  list(kind?: ConnectionKind): readonly ConnectionRecord[] {
    return this.selector.list(kind)
  }

  upsert(input: ConnectionInput, companion?: Parameters<ConnectionsService['upsert']>[1]): ConnectionRecord {
    this.cloud.assertEditable(input)
    const current = this.selector.list().find(item => item.id === input.id)
    const vendor = input.vendor ?? input.models[0]?.split('/')[1]
    const generation = input.source === 'byok' && (input.kind === 'image' || input.kind === 'video')
    if (companion || current?.serviceId || (generation && this.selector.vendors.get(vendor))) {
      return this.selector.upsertGeneration(input, companion)
    }
    if (current) this.selector.replace(input)
    else this.selector.register(input)
    const saved = this.selector.list().find(item => item.id === input.id)
    if (!saved) throw new GenerationError('Connection could not be registered', 'HUA_GEN_CONNECTION_MISSING')
    return saved
  }

  remove(id: ConnectionId): void {
    this.cloud.assertEditable({ id })
    this.selector.remove(id)
  }

  sourceFor(kind: ConnectionKind): 'byok' | 'cloud' {
    return this.sources.get(kind) ?? 'byok'
  }

  resolveSource(kind: ConnectionKind, model: string): 'byok' | 'cloud' {
    const source = this.sourceFor(kind)
    if (!this.selector.candidates({ kind, model, source }).length) {
      throw new GenerationError(`No enabled ${source} connection supports ${kind}/${model}`, 'HUA_GEN_CONNECTION_MISSING')
    }
    return source
  }

  setSourceFor(kind: ConnectionKind, source: 'byok' | 'cloud'): void {
    const previous = this.sourceFor(kind)
    if (previous === source) return
    this.sources.set(kind, source)
    this.onSourceChanged?.({ kind, source })
  }

  preview(request: SelectionRequest) {
    return this.selector.preview(request)
  }

  select(request: SelectionRequest): ConnectionRecord {
    return this.selector.select(request)
  }

  listModelPrices(): readonly LlmModelPriceRecord[] {
    return [...this.modelPrices.values()].sort((a, b) => a.modelKey.localeCompare(b.modelKey))
  }

  getModelPrice(providerInput: string, modelInput: string): LlmModelPriceView {
    const provider = LlmModelPriceInputSchema.shape.provider.parse(providerInput)
    const model = LlmModelPriceInputSchema.shape.model.parse(modelInput)
    const modelKey = formatChatModelKey(provider, model)
    const user = this.modelPrices.get(modelKey)
    const builtin = extractBuiltInCatalogPrice(findBuiltInChatModel(provider, model, this.selector.list('llm')))
    const effective = user
      ? {
        currency: user.currency,
        input: user.input,
        output: user.output,
        cacheRead: user.cacheRead,
        cacheWrite: user.cacheWrite,
        source: 'user' as const,
      }
      : builtin
        ? { ...builtin, source: 'builtin' as const }
        : undefined
    return {
      provider,
      model,
      modelKey,
      ...(effective === undefined ? {} : { effective }),
      ...(user === undefined ? {} : { user }),
      ...(builtin === undefined ? {} : { builtin }),
    }
  }

  saveModelPrice(input: LlmModelPriceInput): LlmModelPriceView {
    const parsed = LlmModelPriceInputSchema.parse(input)
    const modelKey = formatChatModelKey(parsed.provider, parsed.model)
    this.modelPrices.set(modelKey, {
      provider: parsed.provider,
      model: parsed.model,
      modelKey,
      currency: parsed.currency,
      input: parsed.input,
      output: parsed.output,
      cacheRead: parsed.cacheRead ?? parsed.input,
      cacheWrite: parsed.cacheWrite ?? parsed.input,
      updatedAt: Date.now(),
    })
    return this.getModelPrice(parsed.provider, parsed.model)
  }

  removeModelPrice(provider: string, model: string): LlmModelPriceView {
    const { modelKey } = this.getModelPrice(provider, model)
    this.modelPrices.delete(modelKey)
    return this.getModelPrice(provider, model)
  }
}
