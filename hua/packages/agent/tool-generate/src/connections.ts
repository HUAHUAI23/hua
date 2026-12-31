/** 助手与设置页共用连接控制器，密钥只由设置页提交。 */
import type { Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { ToolArgsError, type InferArgs, type InferValue, type ParameterSchemaSpec } from '@deepseek-ai/dsh-tools'
import { defineHuaTool, huaToolText } from '@hua/agent-kit'
import {
  ConnectionsRemoteController, ConnectionSettingsInputSchema, type ConnectionSettingsView, type LlmModelPriceView,
} from '@hua/connections'

const text = { type: 'string' } as const
const required = { ...text, required: true } as const
const kind = { ...text, enum: ['llm', 'image', 'video', 'audio'] } as const
const models = { type: 'array', items: text } as const
const connectionOptions = '勿传密钥。models=[] 全选，weight 仅对话/音频。'
const fields = {
  kind, upstream: text, format: text, vendor: text, baseUrl: text,
  settings: { type: 'object', additionalProperties: true },
  endpoints: {
    type: 'object', additionalProperties: false, properties: { imageGeneration: text, imageEdit: text, videoCreate: text, videoQuery: text },
  },
  includeCatalog: { type: 'boolean' },
  chatModelNames: { type: 'object', additionalProperties: true },
  models, visionModels: { type: 'array', items: text },
  modelAliases: { type: 'object', additionalProperties: true },
  weight: { type: 'integer' }, enabled: { type: 'boolean' },
  // 两个工具都随每轮请求发送，复用外层字段说明，保存前由 ConnectionSettingsInputSchema 严格校验。
  companion: { type: 'object', additionalProperties: true },
} as const
const key = { provider: required, model: required }
const rate = { type: 'number', required: true } as const
const schema = { type: 'json' } as const
function settings(kind: unknown): string {
  if (kind === 'llm') return '设置 → 助手模型 → 我的连接'
  if (kind === 'image' || kind === 'video' || kind === 'audio') return '设置 → 生成模型 → 我的连接'
  return '设置 → 助手模型或生成模型 → 我的连接'
}

function connection({ maskedSecret: _mask, ...view }: ConnectionSettingsView) {
  if (view.source === 'cloud') {
    const { id, kind, source, models, enabled } = view
    return { id, kind, source, models, enabled, upstream: '云端 AI' }
  }
  return { ...view, baseUrl: `${new URL(view.baseUrl).protocol}//••••` }
}

function saved(view: ConnectionSettingsView) {
  return {
    ...connection(view),
    ...(!view.credentialConfigured && { next: `请用户在「${settings(view.kind)}」填写密钥，不要在对话中提供。` }),
  }
}

function price(view: LlmModelPriceView) {
  return { ...view, unit: '每百万 token', source: view.effective?.source ?? 'missing' }
}

/** @param ctx - 当前助手的 Host 服务。 */
export function registerConnectionTools(ctx: Context): void {
  function instant<const S extends ParameterSchemaSpec>(
    name: string, description: string, sideEffect: 'read' | 'draft', parameters: S,
    run: (remote: ConnectionsRemoteController, args: InferArgs<S>) => object | Promise<object>,
  ) {
    ctx.huaTools.register(defineHuaTool({
      name, description, parameters, hua: { kind: 'instant', sideEffect, produces: [] },
      output: { schema, render: (_, value) => huaToolText(JSON.stringify(value)) },
      async execute(args, exec) {
        if (Object.keys(args).some(field => !Object.hasOwn(parameters, field))) {
          throw new ToolArgsError(['请只提供声明的参数，密钥仅由用户在设置页填写。'])
        }
        const remote: unknown = ctx.get('connectionsRemote')
        if (!(remote instanceof ConnectionsRemoteController)) {
          throw new HarnessError('模型设置服务不可用。', 'HUA_CONNECTIONS_UNAVAILABLE')
        }
        try {
          const result = await run(remote, args)
          return JSON.parse(JSON.stringify(result)) as InferValue<typeof schema>
        } catch (error) {
          exec.signal.throwIfAborted()
          const code = error instanceof HarnessError ? error.code : 'HUA_CONNECTIONS_FAILED'
          if ('modelShare' in args) {
            throw new HarnessError('请用 list_connections 核对生成连接与模型。单独设置 0 到 100 的整数比例，先调高备用项再调低最后一项。', code)
          }
          if (name.includes('model_price')) {
            throw new HarnessError('请核对提供方与模型 ID，单价须为非负数，币种须为 CNY 或 USD。', code)
          }
          if (code === 'HUA_CONNECTION_KEY_IN_PATH') {
            throw new HarnessError('请勿将密钥写入连接地址或接口路径，请用户在设置页填写密钥。', code)
          }
          if (code === 'HUA_GEN_CONNECTION_MISSING') {
            throw new HarnessError('连接不存在，请用 list_connections 刷新列表。', code)
          }
          const current = 'id' in args ? ctx.connections.list().find(item => item.id === args.id) : undefined
          const path = settings('kind' in args ? args.kind : current?.kind)
          throw new HarnessError(`请在「${path}」核对配置。云端连接只读，更换服务来源须由用户在此重新填写密钥。`, code)
        }
      },
    }))
  }

  instant('list_connections', '查连接、模型和状态。', 'read', { kind },
    async (remote, args) => (await remote.list(args.kind)).map(connection))
  instant('list_vendors', '查厂商和接入参数。', 'read', {},
    remote => remote.vendors())
  instant('test_connection', '免费测连接或列对话模型。', 'read',
    { id: required, listModels: { type: 'boolean' } },
    async (remote, { id, listModels }) => {
      if (listModels) {
        const saved = ctx.connections.list('llm').find(item => item.source === 'byok' && item.id === id)
        if (!saved) throw new HarnessError('找不到自带密钥的对话连接。', 'HUA_GEN_CONNECTION_MISSING')
        return remote.probeChat({ id, format: saved.format })
      }
      const { ok, outcome, latencyMs, status, path } = await remote.test(id)
      return { id, ok, outcome, latencyMs, status, path }
    })
  instant('create_connection', '新建连接。' + connectionOptions
    + 'companion 共用地址和密钥，必填 kind(image/video)、format、models，可选 endpoints、modelAliases、enabled。', 'draft', {
    ...fields, kind: { ...kind, required: true }, upstream: required, format: required,
    baseUrl: required, models: { ...models, required: true },
  }, async (remote, args) => saved(await remote.upsert(ConnectionSettingsInputSchema.parse({ ...args, source: 'byok' }))))
  instant('update_connection', '局部更新连接。' + connectionOptions
    + 'companion 同 create_connection。图像/视频分流只传 id 和 modelShare，0 备用。', 'draft',
    { id: required, ...fields, modelShare: {
      type: 'object',
      additionalProperties: false, properties: { model: required, percent: { type: 'integer', required: true } },
    } }, async (remote, args) => {
      if (args.modelShare !== undefined) {
        if (Object.keys(args).some(key => key !== 'id' && key !== 'modelShare')) throw new ToolArgsError(['请单独设置分流比例。'])
        const { model, percent } = args.modelShare
        remote.setModelShare(args.id, model, percent)
        return { id: args.id, model, percent }
      }
      const current = ctx.connections.list().find(item => item.id === args.id)
      if (!current) throw new HarnessError('连接不存在。', 'HUA_GEN_CONNECTION_MISSING')
      const { kind, source, upstream, format, vendor, models, includeCatalog, chatModelNames, visionModels, modelAliases, weight, enabled } = current
      return saved(await remote.upsert(ConnectionSettingsInputSchema.parse({
        kind, source, upstream, format, vendor, models, includeCatalog, chatModelNames, visionModels, modelAliases, weight, enabled, ...args,
      })))
    })
  instant('remove_connection', '删连接，最后一项同时删服务密钥。', 'draft', { id: required },
    async (remote, { id }) => {
      await remote.removeConnection(id)
      return { id }
    })

  instant('list_model_prices', '列出对话模型每百万 token 的单价和币种，missing 表示缺价。', 'read', {},
    async remote => (await remote.listChatModelPrices()).map(price))
  instant('read_model_price', '按提供方与模型 ID 查对话单价、币种和来源，missing 表示缺价。', 'read', key,
    (remote, { provider, model }) => price(remote.getModelPrice(provider, model)))
  instant('save_model_price', '保存本地对话模型每百万 token 单价，缓存读写默认按输入价。返回生效价格，不影响云端计费。', 'draft', {
    ...key, currency: { ...required, enum: ['CNY', 'USD'] }, input: rate, output: rate,
    cacheRead: { type: 'number' }, cacheWrite: { type: 'number' },
  }, (remote, args) => price(remote.saveModelPrice(args)))
  instant('remove_model_price', '移除本地对话模型单价，返回内置价格或缺价状态，不影响云端计费。', 'draft', key,
    (remote, { provider, model }) => price(remote.removeModelPrice(provider, model)))
}
