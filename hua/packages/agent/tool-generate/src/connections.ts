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
const models = { type: 'array', items: text, description: '模型 ID 列表，空数组表示厂商全部已知模型。' } as const
const fields = {
  kind, upstream: { ...text, description: '连接显示名' }, format: text, vendor: text,
  baseUrl: { ...text, description: '不含凭据的服务地址，修改时省略即保留原地址。' },
  endpoints: {
    type: 'object', additionalProperties: false, properties: { imageGeneration: text, imageEdit: text, videoCreate: text, videoQuery: text },
    description: '替换图片或视频中转接口路径，{} 清空。以 / 开头，可含 {model}。仅 OpenAI Images 单设改图。视频提交与查询须成对，查询必含 {id}。',
  },
  includeCatalog: { type: 'boolean', description: '对话模型列表之外是否同时启用厂商全部模型。向原来为空的列表追加模型时设为 true。' },
  chatModelNames: { type: 'object', additionalProperties: true, properties: {}, description: '自定义对话模型 ID 到显示名称的映射。' },
  models, visionModels: { type: 'array', items: text },
  modelAliases: { type: 'object', additionalProperties: true, properties: {}, description: '生成模型 ID 到上游模型名的映射。' },
  weight: { type: 'integer' }, enabled: { type: 'boolean' },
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
  return { ...view, baseUrl: view.baseUrl.replace(/\/\/.*/u, '//••••') }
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
          if (name.includes('model_price')) {
            throw new HarnessError('请核对提供方与模型 ID，单价须为非负数，币种须为 CNY 或 USD。', code)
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

  instant('list_connections', '按用途或全部列出连接、模型、健康状态和密钥配置状态，地址已隐藏。', 'read', { kind },
    async (remote, args) => (await remote.list(args.kind)).map(connection))
  instant('list_vendors', '列出可添加的厂商、支持的用途、协议、官方地址和模型。', 'read', {},
    remote => remote.vendors())
  instant('test_connection', '按连接 ID 免费测试连通性。对话连接可传 listModels 获取可用模型名。单模型付费测试须用户本人点击。', 'read',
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
  instant('create_connection', '新建自带密钥连接，返回连接 ID 和填写密钥的位置。不要索取或传入密钥。', 'draft', {
    ...fields, kind: { ...kind, required: true }, upstream: required, format: required,
    baseUrl: { ...fields.baseUrl, required: true }, models: { ...models, required: true },
  }, async (remote, args) => saved(await remote.upsert(ConnectionSettingsInputSchema.parse({ ...args, source: 'byok' }))))
  instant('update_connection', '按 ID 修改自带密钥连接，省略的配置保持不变。跨源换址须用户在设置页重新授权。', 'draft',
    { id: required, ...fields }, async (remote, args) => {
      const current = ctx.connections.list().find(item => item.id === args.id)
      if (!current) throw new HarnessError('连接不存在。', 'HUA_GEN_CONNECTION_MISSING')
      const { kind, source, upstream, format, vendor, models, includeCatalog, chatModelNames, visionModels, modelAliases, weight, enabled } = current
      return saved(await remote.upsert(ConnectionSettingsInputSchema.parse({
        kind, source, upstream, format, vendor, models, includeCatalog, chatModelNames, visionModels, modelAliases, weight, enabled, ...args,
      })))
    })
  instant('remove_connection', '按 ID 移除自带密钥连接及其保存的密钥，返回移除的 ID。', 'draft', { id: required },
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
