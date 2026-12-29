/** 自备密钥的生成厂商按 Host 注册。公开目录只含数据，模型和测试函数随插件释放。 */
import { GenerationError, type GenerationKind, type GenerationService, type ModelCaller, type ModelSpec } from '@hua/generation'
import { BUILT_IN_CATALOG, CONNECTION_VENDORS, catalogEntryFromSpec, type ConnectionVendor } from '@hua/model-catalog'
import type { HttpTransport } from '@hua/provider-callers'
import { z } from 'zod'
import { allowedByokUrl } from './byok.ts'
import type { ConnectionRecord } from './index.ts'
import type { ConnectionTestOutcome } from './probe.ts'

/** 插件只能通过当前连接的 transport 发送免费请求。上游正文和凭据不进入测试结果。 */
export type GenerationProbe = (input: {
  readonly kind: GenerationKind
  readonly format: string
  readonly baseUrl: string
  readonly signal: AbortSignal
  readonly transport: HttpTransport
}) => Promise<{ readonly outcome: ConnectionTestOutcome; readonly status?: number }>

const name = z.string().trim().min(1).max(100)
const format = name.regex(/^[\w.-]+$/).refine(value => value !== 'hua-cloud')
const offer = z.strictObject({
  format, relayFormat: format.optional(), families: name,
  baseUrl: z.url().refine(allowedByokUrl),
}).transform(({ format, families, baseUrl, relayFormat }) => ({
  format, families, baseUrl, ...(relayFormat && { relayFormat }),
}))
const metadata = z.strictObject({
  id: name.regex(/^[a-z0-9][a-z0-9_-]*$/), name,
  icon: z.string().max(96 * 1024).regex(/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]+=*$/),
  keyUrl: z.url({ protocol: /^https$/ }).refine(value => {
    const url = URL.parse(value)
    return url !== null && !url.username && !url.password
  }),
  offers: z.strictObject({ image: offer.optional(), video: offer.optional(), audio: offer.optional() }),
})

type PluginSpec = Omit<ModelSpec, 'paramsSchema' | 'pricingProfile'> & {
  readonly paramsSchema: ModelSpec['paramsSchema'] | ((schema: typeof z) => ModelSpec['paramsSchema'])
  readonly pricingProfile?: ModelSpec['pricingProfile']
}

/** 当前 Host 支持的厂商插件接口版本。已有插件无法继续工作的改动才递增。 */
const VENDOR_API_VERSION = 1

/** Host 插件的一次注册。省略价格表示未知，省略 probe 时不测试，保存连接不受影响。 */
export type GenerationVendor = z.input<typeof metadata> & {
  /** 插件编写时所用的接口版本。与 Host 不一致时拒绝整批注册。 */
  readonly apiVersion: typeof VENDOR_API_VERSION
  readonly models: readonly { readonly spec: PluginSpec; readonly callers: readonly ModelCaller[] }[]
  readonly probe?: GenerationProbe
}

interface Registration {
  readonly vendor: ConnectionVendor & { readonly icon: string }
  readonly probe?: GenerationProbe
  readonly keys: ReadonlySet<string>
}

function invalid(message: string): never {
  throw new GenerationError(message, 'HUA_GEN_INVALID_REGISTRATION')
}

function modelSpec(spec: PluginSpec, vendor: ConnectionVendor, callers: readonly ModelCaller[]): ModelSpec {
  if (spec.kind === 'audio') invalid('当前版本尚不支持音频生成')
  const use = vendor.offers[spec.kind]
  const key = String(spec.key)
  if (BUILT_IN_CATALOG.some(entry => entry.key === key)) throw new GenerationError(`模型键已注册：${key}`, 'HUA_GEN_DUPLICATE_MODEL')
  if (!use || !key.startsWith(`${spec.kind}/${vendor.id}/`) || !/^[^/\s]+\/[^/\s]+\/[^/\s]+$/u.test(key)
    || spec.capabilities.outputKind !== spec.kind) invalid(`模型键或用途与厂商不符：${key}`)
  const formats = new Set(spec.apiFormats)
  if (!formats.has(use.format) || (use.relayFormat && !formats.has(use.relayFormat))
    || formats.has('hua-cloud') || callers.length !== formats.size
    || callers.some(caller => caller.key !== key || !formats.delete(caller.format) || typeof caller.start !== 'function')) {
    invalid(`模型的格式与调用器不匹配：${key}`)
  }
  const paramsSchema = typeof spec.paramsSchema === 'function' ? spec.paramsSchema(z) : spec.paramsSchema
  const model = {
    ...spec, paramsSchema,
    displayName: `${name.parse(spec.displayName)} · ${vendor.name}`,
    pricingProfile: spec.pricingProfile ?? {
      currency: 'UNPRICED', estimate: () => ({ currency: 'UNPRICED', amount: 0, metrics: {} }),
    },
  }
  if ([model.prepareConfig, model.parseConfig, model.getTaskMode, model.getPricingInput,
    model.collectInputResources, model.pricingProfile.estimate].some(fn => typeof fn !== 'function')) invalid(`模型缺少参数或计价方法：${key}`)
  paramsSchema.toJSONSchema({ io: 'input' })
  catalogEntryFromSpec(model)
  return model
}

/** 同一个选择器的注册表同时用于保存校验、路由和探测。 */
export class GenerationVendors {
  readonly #registered = new Map<string, Registration>()

  list(): readonly ConnectionVendor[] {
    return [...CONNECTION_VENDORS, ...Array.from(this.#registered.values(), item => item.vendor)]
  }

  get(id: string | undefined): Registration | undefined {
    return id === undefined ? undefined : this.#registered.get(id)
  }

  serves(record: ConnectionRecord, key: string): boolean {
    const registration = this.get(record.vendor)
    if (!key.startsWith(`${record.kind}/`) || !registration?.keys.has(key)) return false
    const use = registration.vendor.offers[record.kind]
    return !!use && (use.format === record.format || use.relayFormat === record.format)
      && (!record.models.length || record.models.includes(key))
  }

  register(input: GenerationVendor, generation: GenerationService): () => void {
    const { apiVersion, models, probe, ...data } = input
    // 先核对版本，其他版本的字段含义可能不同。插件是未经类型检查的 JavaScript。
    const version: unknown = apiVersion
    if (version !== VENDOR_API_VERSION) {
      const found = version === undefined ? '没有写明 apiVersion' : `使用 ${JSON.stringify(version)}`
      invalid(`生成厂商接口版本不兼容：插件${found}，当前 Hua 支持 ${String(VENDOR_API_VERSION)}。请更新插件或 Hua`)
    }
    if (data.offers.audio) invalid('当前版本尚不支持音频生成')
    const parsed = metadata.safeParse(data)
    if (!parsed.success) invalid(`厂商配置无效：${parsed.error.issues[0]?.path.join('.')}`)
    const { offers, ...fields } = parsed.data
    const vendor = {
      ...fields, offers: {
        ...(offers.image && { image: offers.image }),
        ...(offers.video && { video: offers.video }),
      },
    }
    for (const existing of this.list()) {
      if (existing.id === vendor.id) invalid(`厂商 ID 已注册：${vendor.id}`)
      if (existing.name.trim().toLowerCase() === vendor.name.toLowerCase()) invalid(`厂商名已注册：${vendor.name}`)
    }
    if (probe !== undefined && typeof probe !== 'function') invalid('连接测试必须是函数')
    if (!models.length) invalid('请为厂商提供至少一个模型')
    for (const kind of Object.keys(vendor.offers)) {
      if (!models.some(model => model.spec.kind === kind)) invalid(`厂商缺少 ${kind} 模型`)
    }
    const entries = models.map(({ spec, callers }) => ({ spec: modelSpec(spec, vendor, callers), callers }))
    const dispose: Array<() => void> = []
    const remove = () => { for (const undo of dispose.splice(0).reverse()) undo() }
    try {
      for (const { spec, callers } of entries) {
        dispose.push(generation.models.register(spec))
        for (const caller of callers) dispose.push(generation.registerCaller(caller.format, spec.key, caller))
      }
      this.#registered.set(vendor.id, { vendor, ...(probe && { probe }), keys: new Set(entries.map(entry => entry.spec.key)) })
      dispose.push(() => { this.#registered.delete(vendor.id) })
      return remove
    } catch (error) {
      remove()
      throw error
    }
  }
}
