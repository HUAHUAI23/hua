/** 自备密钥的生成厂商按 Host 注册。公开目录只含数据，模型和测试函数随插件释放。 */
import { GenerationError, type GenerationKind, type GenerationService, type ModelCaller, type ModelSpec } from '@hua/generation'
import { type ModelCatalog, CONNECTION_VENDORS, catalogEntryFromSpec, type ConnectionVendor } from '@hua/model-catalog'
import type { HttpTransport } from '@hua/provider-callers'
import { z } from 'zod'
import { authHeader } from './auth.ts'
import { PluginSettingsSchema, type PluginSetting } from './plugin-settings.ts'
import { allowedByokUrl } from './byok.ts'
import { endpointIssue, type EndpointRules } from './endpoints.ts'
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
const path = z.string().max(2000).regex(/^\/(?!\/)[^?#\s\\]+$/u)
const endpoints = z.strictObject({
  defaults: z.strictObject({
    imageGeneration: path.optional(), imageEdit: path.optional(), videoCreate: path.optional(), videoQuery: path.optional(),
  }),
  root: path.optional(), suffix: path.optional(), queryBefore: path.optional(),
  cancelSuffix: z.string().regex(/^:[\w.-]+$/u).optional(),
  imageByPrefix: z.record(name, path).optional(),
}).transform(({ defaults, root, suffix, queryBefore, cancelSuffix, imageByPrefix }): EndpointRules => ({
  defaults: Object.fromEntries(Object.entries(defaults).filter(([, value]) => value !== undefined)),
  ...(root && { root }), ...(suffix && { suffix }), ...(queryBefore && { queryBefore }),
  ...(cancelSuffix && { cancelSuffix }), ...(imageByPrefix && { imageByPrefix }),
}))
const offer = z.strictObject({
  format, relayFormat: format.optional(), families: name, formatName: name.optional(), endpoints: endpoints.optional(),
  baseUrl: z.url().refine(allowedByokUrl),
}).transform(({ format, families, baseUrl, relayFormat, formatName, endpoints }) => ({
  format, families, baseUrl, ...(relayFormat && { relayFormat }), ...(formatName && { formatName }), ...(endpoints && { endpoints }),
}))
const listing = z.strictObject({
  // 仅允许 Host 有只读实现的操作，插件不能指定任意请求体或操作名。
  review: z.literal('ListAssetGroups').optional(),
  field: z.enum(['data', 'models']), path, fallback: path.optional(), root: path.optional(),
  query: z.string().regex(/^\w+=\d+$/u).optional(),
})
const metadata = z.strictObject({
  qualifyModelNames: z.boolean().default(true),
  keyHeader: authHeader.optional(),
  settings: PluginSettingsSchema.optional(),
  authHeaders: z.record(authHeader, name).optional(),
  id: name.regex(/^[a-z0-9][a-z0-9_-]*$/), name,
  icon: z.string().max(96 * 1024).regex(/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]+=*$/).optional(),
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

/** Host 在校验地址后调用签名器。只返回请求头，不得记录请求或任何凭据。 */
export type GenerationSigner = (input: {
  readonly request: Request
  readonly settings: Readonly<Record<string, string>>
  readonly signal: AbortSignal
}) => Readonly<Record<string, string>> | Promise<Readonly<Record<string, string>>>

/** Host 插件的一次注册。省略价格表示未知，省略 probe 时不测试，保存连接不受影响。 */
export type GenerationVendor = z.input<typeof metadata> & {
  /** 插件编写时所用的接口版本。与 Host 不一致时拒绝整批注册。 */
  readonly apiVersion: typeof VENDOR_API_VERSION
  readonly models: readonly { readonly spec: PluginSpec; readonly callers: readonly ModelCaller[] }[]
  /** 复用已有模型的渠道。每种格式各提供一个调用器，key 为原模型键。 */
  readonly channels?: readonly ModelCaller[]
  readonly sign?: GenerationSigner
  readonly probe?: GenerationProbe | z.input<typeof listing>
}

interface Registration {
  readonly vendor: ConnectionVendor
  readonly offers: z.output<typeof metadata>['offers']
  readonly icon?: string
  readonly keyHeader?: string
  readonly settings?: readonly PluginSetting[]
  readonly authHeaders?: Readonly<Record<string, string>>
  readonly sign?: GenerationSigner
  readonly probe?: GenerationProbe | z.input<typeof listing>
  readonly keys: ReadonlySet<string>
  /** `keys` 中由本厂商注册模型的部分，其余是复用已有模型的渠道。 */
  readonly modelKeys: ReadonlySet<string>
  readonly active: (key: string) => boolean
}

function invalid(message: string): never {
  throw new GenerationError(message, 'HUA_GEN_INVALID_REGISTRATION')
}

function modelSpec(spec: PluginSpec, vendor: ConnectionVendor, callers: readonly ModelCaller[], qualify: boolean): ModelSpec {
  if (spec.kind === 'audio') invalid('当前版本尚不支持音频生成')
  const use = vendor.offers[spec.kind]
  const key = String(spec.key)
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
    displayName: qualify ? `${name.parse(spec.displayName)} · ${vendor.name}` : name.parse(spec.displayName),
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
    const vendors = new Map(CONNECTION_VENDORS.map(vendor => [vendor.id, vendor]))
    for (const { vendor } of this.#registered.values()) {
      const chat = vendors.get(vendor.id)
      vendors.set(vendor.id, chat ? { ...chat, offers: { ...chat.offers, ...vendor.offers } } : vendor)
    }
    return [...vendors.values()]
  }

  get(id: string | undefined): Registration | undefined {
    return id === undefined ? undefined : this.#registered.get(id)
  }

  /** 未指定厂商时仅匹配声明了唯一格式的用途。 */
  resolve(record: Pick<ConnectionRecord, 'kind' | 'format' | 'vendor'>): Registration | undefined {
    if (record.kind !== 'image' && record.kind !== 'video') return undefined
    const matches = [...this.#registered.values()].filter(item => {
      const offer = item.vendor.offers[record.kind]
      return (!record.vendor || item.vendor.id === record.vendor) && (offer?.format === record.format || offer?.relayFormat === record.format)
    })
    return matches.length === 1 ? matches[0] : undefined
  }

  /** 已注册用途的路径与显示名称。 */
  offer(record: Pick<ConnectionRecord, 'kind' | 'format' | 'vendor'>): Registration['offers']['image'] {
    if (record.kind === 'llm') return undefined
    return this.resolve(record)?.offers[record.kind]
  }

  serves(record: ConnectionRecord, key: string): boolean {
    const registration = this.get(record.vendor)
    if (!key.startsWith(`${record.kind}/`) || !registration?.active(key)) return false
    const use = registration.vendor.offers[record.kind]
    return !!use && (use.format === record.format || use.relayFormat === record.format)
      && (!record.models.length || record.models.includes(key))
  }

  register(input: GenerationVendor, generation: GenerationService, catalog?: ModelCatalog): () => void {
    const { apiVersion, models, channels = [], sign, probe: test, ...data } = input
    // 先核对版本，其他版本的字段含义可能不同。插件是未经类型检查的 JavaScript。
    const version: unknown = apiVersion
    if (version !== VENDOR_API_VERSION) {
      const found = version === undefined ? '没有写明 apiVersion' : `使用 ${JSON.stringify(version)}`
      invalid(`生成厂商接口版本不兼容：插件${found}，当前 Hua 支持 ${String(VENDOR_API_VERSION)}。请更新插件或 Hua`)
    }
    const parsed = metadata.safeParse(data)
    if (!parsed.success) invalid(`厂商配置无效：${parsed.error.issues[0]?.path.join('.')}`)
    const { offers, icon, keyHeader, settings, authHeaders, qualifyModelNames, ...fields } = parsed.data
    const secrets = settings?.filter(field => field.type === 'secret') ?? []
    if (settings) {
      if (keyHeader || !secrets.length || (sign !== undefined && typeof sign !== 'function')
        || !!authHeaders === !!sign) invalid('请为密钥声明认证请求头或签名函数')
      if (authHeaders) {
        const names = Object.keys(authHeaders)
        const keys = Object.values(authHeaders)
        if (new Set(names.map(header => header.toLowerCase())).size !== names.length
          || secrets.some(field => !keys.includes(field.key))
          || keys.some(key => !settings.some(field => field.key === key))) invalid('认证请求头与配置字段不匹配')
      }
    } else if (sign !== undefined || authHeaders) invalid('请声明认证字段')
    if (offers.audio) invalid('当前版本尚不支持音频生成')
    for (const kind of ['image', 'video'] as const) {
      const rules = offers[kind]?.endpoints
      if (!rules) continue
      const allowed = kind === 'image' ? ['imageGeneration', 'imageEdit'] as const : ['videoCreate', 'videoQuery'] as const
      if (!Object.keys(rules.defaults).length || endpointIssue(allowed, rules.defaults)
        || (kind === 'image' && (rules.queryBefore || rules.cancelSuffix))
        || (rules.imageByPrefix && (kind !== 'image' || Object.values(rules.imageByPrefix).some(imageGeneration =>
          endpointIssue(allowed, { imageGeneration }))))) invalid(`厂商接口路径无效：${kind}`)
    }
    const vendor = {
      ...fields, offers: {
        ...(offers.image && { image: offers.image }),
        ...(offers.video && { video: offers.video }),
      },
    }
    for (const existing of this.list()) {
      if (!this.get(vendor.id) && existing.offers.llm && existing.id === vendor.id
        && existing.name === vendor.name && existing.keyUrl === vendor.keyUrl) continue
      if (existing.id === vendor.id) invalid(`厂商 ID 已注册：${vendor.id}`)
      if (existing.name.trim().toLowerCase() === vendor.name.toLowerCase()) invalid(`厂商名已注册：${vendor.name}`)
    }
    const probe = typeof test === 'function' ? test : listing.optional().safeParse(test)
    if (typeof probe !== 'function' && !probe.success) invalid('无效的连接测试声明')
    const checkedProbe = typeof probe === 'function' ? probe : probe.data
    if (!Array.isArray(input.models) || (input.channels !== undefined && !Array.isArray(input.channels)) || (!models.length && !channels.length)) {
      invalid('请为厂商提供至少一个模型或已有模型的渠道')
    }
    const entries = models.map(({ spec, callers }) => ({ spec: modelSpec(spec, vendor, callers, qualifyModelNames), callers }))
    const modelKeys = new Set<string>(entries.map(({ spec }) => spec.key))
    const keys = new Set(modelKeys)
    const channelKeys = new Map<string, ModelSpec['key']>()
    for (const caller of channels) {
      if (!z.looseObject({ key: name, format }).safeParse(caller).success || caller.key === '*' || typeof caller.start !== 'function' || !generation.models.has(caller.key)) {
        invalid('中转渠道需要已注册的模型和调用器')
      }
      const spec = generation.models.get(caller.key)
      const use = spec.kind === 'audio' ? undefined : vendor.offers[spec.kind]
      if (!use || !caller.format || (caller.format !== use.format && caller.format !== use.relayFormat)) invalid('中转渠道的用途或格式不匹配')
      channelKeys.set(spec.key, spec.key)
      keys.add(spec.key)
    }
    for (const [key] of channelKeys) {
      const use = key.startsWith('image/') ? vendor.offers.image : vendor.offers.video
      for (const format of [use?.format, use?.relayFormat]) {
        if (format && !channels.some(caller => caller.key === key && caller.format === format)) invalid('中转渠道缺少调用器')
      }
    }
    for (const kind of Object.keys(vendor.offers)) {
      if (![...keys].some(key => key.startsWith(`${kind}/`))) invalid(`厂商缺少 ${kind} 模型`)
    }
    const active = (key: string) => {
      const channel = channelKeys.get(key)
      return channel ? generation.models.has(channel) : keys.has(key)
    }
    const dispose: Array<() => void> = []
    const remove = () => { for (const undo of dispose.splice(0).reverse()) undo() }
    try {
      for (const { spec, callers } of entries) {
        dispose.push(generation.models.register(spec))
        for (const caller of callers) dispose.push(generation.registerCaller(caller.format, spec.key, caller))
      }
      for (const caller of channels) {
        if (caller.key === '*') invalid('中转渠道必须指定模型')
        dispose.push(generation.models.registerFormat(caller.key, caller.format))
        dispose.push(generation.registerCaller(caller.format, caller.key, caller))
      }
      if (catalog && entries.length) dispose.push(catalog.merge(entries.map(({ spec }) => catalogEntryFromSpec(spec))))
      this.#registered.set(vendor.id, { vendor, offers, ...(icon && { icon }), ...(keyHeader && { keyHeader }),
        ...(settings && { settings }), ...(authHeaders && { authHeaders }), ...(sign && { sign }), ...(checkedProbe && { probe: checkedProbe }), keys, modelKeys, active })
      dispose.push(() => { this.#registered.delete(vendor.id) })
      return remove
    } catch (error) {
      remove()
      throw error
    }
  }
}
