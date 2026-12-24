/** Host 只读云端连接构造、来源变更事件载荷与内存态连接服务 fake（CLD-CLIENT §3.3、§5）。 */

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
import { GenerationError } from '@hua/generation'
import { newConnectionId, type ConnectionId } from '@hua/ids'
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
 * 构造仅由 Host 可信环境与已验签目录生成的只读 cloud 连接记录（无 `secretRef`）。
 * @param options - 能力类型、可信网关地址与可用模型列表。
 * @returns 通过校验的只读 cloud {@link ConnectionInput}。
 */
export function createCloudConnectionInput(options: TrustedCloudConnectionOptions): ConnectionInput {
  if (options.kind === 'audio') {
    throw new GenerationError('Cloud audio generation is unavailable in M4', 'HUA_GEN_UNSUPPORTED')
  }
  const baseUrl = validateTrustedGatewayUrl(options.gatewayBaseUrl)
  const models = [...new Set(options.models.map(item => item.trim()).filter(Boolean))]
  if (models.length === 0) {
    throw new GenerationError('Cloud connection requires at least one verified catalog model', 'HUA_GEN_INVALID_CONFIG')
  }
  return {
    id: options.id ?? newConnectionId(),
    kind: options.kind,
    source: 'cloud',
    upstream: HUA_CLOUD_CONNECTION_FORMAT,
    format: HUA_CLOUD_CONNECTION_FORMAT,
    baseUrl,
    models,
    weight: 1,
    enabled: options.enabled ?? true,
    health: 'healthy',
    healthScore: 1,
  }
}

/** `FakeConnectionsService` 的可选配置与事件钩子。 */
export interface FakeConnectionsOptions {
  readonly selectorConfig?: Config
  readonly onSourceChanged?: (event: ConnectionSourceChangedEvent) => void
  readonly testResult?: (record: ConnectionRecord | undefined) => Promise<ConnectionTestResult>
}

/** 无数据库与钥匙串依赖的内存连接服务 fake，严格保持四类来源独立与不跨源回退。 */
export class FakeConnectionsService implements ConnectionsService {
  readonly selector: ConnectionSelector
  private readonly sources = new Map<ConnectionKind, 'byok' | 'cloud'>([
    ['llm', 'byok'],
    ['image', 'byok'],
    ['video', 'byok'],
    ['audio', 'byok'],
  ])
  private readonly trustedCloudIds = new Set<string>()
  private readonly modelPrices = new Map<string, LlmModelPriceRecord>()
  private readonly onSourceChanged: FakeConnectionsOptions['onSourceChanged']
  private readonly testHandler: FakeConnectionsOptions['testResult']

  constructor(options: FakeConnectionsOptions = {}) {
    this.selector = new ConnectionSelector(options.selectorConfig)
    this.onSourceChanged = options.onSourceChanged
    this.testHandler = options.testResult
  }

  /** 注册由 Host 可信配置提供的只读 cloud 连接并返回释放函数。 */
  registerCloudConnection(options: TrustedCloudConnectionOptions): () => void {
    const input = createCloudConnectionInput(options)
    this.trustedCloudIds.add(input.id)
    const dispose = this.selector.register(input)
    return () => {
      this.trustedCloudIds.delete(input.id)
      dispose()
    }
  }

  async test(id: ConnectionId): Promise<ConnectionTestResult> {
    const record = this.selector.list().find(item => item.id === id)
    if (this.testHandler) return this.testHandler(record)
    if (!record) return { ok: false, latencyMs: 0, message: 'Connection not found' }
    if (record.source === 'cloud') return { ok: false, latencyMs: 0, message: 'Cloud connections do not use BYOK probes' }
    return { ok: true, latencyMs: 1, message: 'ok', status: 200 }
  }

  list(kind?: ConnectionKind): readonly ConnectionRecord[] {
    return this.selector.list(kind)
  }

  upsert(input: ConnectionInput): ConnectionRecord {
    if (input.source === 'cloud' || this.trustedCloudIds.has(input.id)) {
      throw new GenerationError('Cloud connections are read-only and cannot be edited by user settings', 'HUA_GEN_INVALID_CONFIG')
    }
    const exists = this.selector.list().some(item => item.id === input.id)
    if (exists) this.selector.replace(input)
    else this.selector.register(input)
    const saved = this.selector.list().find(item => item.id === input.id)
    if (!saved) throw new GenerationError('Connection could not be registered', 'HUA_GEN_CONNECTION_MISSING')
    return saved
  }

  remove(id: ConnectionId): void {
    if (this.trustedCloudIds.has(id)) {
      throw new GenerationError('Cloud connections are read-only and cannot be removed by user settings', 'HUA_GEN_INVALID_CONFIG')
    }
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
