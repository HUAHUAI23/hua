/** 从界面使用的模型目录和连接选择器读取公开参数。 */
import type { Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { InferValue } from '@deepseek-ai/dsh-tools'
import { defineHuaTool, huaToolText } from '@hua/agent-kit'
import { HUA_CLOUD_LLM_PROVIDER } from '@hua/connections'

const kind = { type: 'string', required: true, enum: ['llm', 'image', 'video', 'audio'] } as const
const source = { type: 'string', required: true, enum: ['byok', 'cloud'] } as const
const render = (_: object, value: object) => huaToolText(JSON.stringify(value))
const catalog = { type: 'array', items: { type: 'json' } } as const
const sourceOutput = {
  schema: { type: 'object', additionalProperties: false, properties: { kind, source } } as const, render,
}
const read = { sideEffect: 'read', kind: 'instant', produces: [] } as const

async function chatModels(ctx: Context, signal: AbortSignal) {
  const llm = ctx.get('llm')
  if (!llm) return []
  const groups = await Promise.all(llm.listProviders().map(async ({ id: provider }) => {
    const source = provider === HUA_CLOUD_LLM_PROVIDER ? 'cloud' : 'byok'
    const models = await llm.listModels(provider).catch((error: unknown) => {
      signal.throwIfAborted()
      ctx.logger('hua-tool-generate').warn('对话模型目录不可用', { provider, cause: error })
      return []
    })
    return Promise.all(models.map(async model => {
      const entry = {
        kind: 'llm', key: model.id, provider, displayName: model.name, source,
        capabilities: { inputModalities: model.inputModalities },
      }
      try {
        const info = await llm.resolveModelInfo(provider, model.id, signal)
        return {
          ...entry, available: source === ctx.connections.sourceFor('llm'),
          params: { contextWindow: info.context?.contextWindow, defaultMaxTokens: info.defaultMaxTokens, reasoning: info.reasoning },
        }
      } catch (error) {
        signal.throwIfAborted()
        ctx.logger('hua-tool-generate').warn('对话模型参数不可用', { provider, model: model.id, cause: error })
        return { ...entry, available: false }
      }
    }))
  }))
  return groups.flat()
}

/** @param ctx - 当前助手可访问的模型与连接服务。 */
export function registerModelTools(ctx: Context): void {
  ctx.huaTools.register(defineHuaTool({
    name: 'list_models',
    description: '查询对话、图片、视频模型的 ID、当前可用性、能力和参数。可按用途筛选，不发起生成。',
    parameters: { kind: { type: 'string', enum: ['llm', 'image', 'video'] } },
    hua: read,
    output: {
      schema: catalog,
      render,
    },
    async execute(args, exec) {
      try {
        const chat = !args.kind || args.kind === 'llm' ? await chatModels(ctx, exec.signal) : []
        const generation = ctx.generation.listModels().flatMap(({ key, kind, displayName, capabilities, ui }) => {
          if (kind === 'audio' || (args.kind && args.kind !== kind)) return []
          const source = ctx.connections.sourceFor(kind)
          const available = ctx.connections.selector.candidates({ kind, source, model: key }).length > 0
          const params = ui ?? ctx.generation.models.get(key).paramsSchema.toJSONSchema({ io: 'input' })
          return [{ key, kind, displayName, source, available, capabilities, params }]
        })
        // 模型规格含只读字段与可选值，工具结果只传递 JSON 数据。
        return JSON.parse(JSON.stringify([...chat, ...generation])) as InferValue<typeof catalog>
      } catch (error) {
        exec.signal.throwIfAborted()
        throw new HarnessError('模型目录暂不可用，请按用途查询或检查模型设置。', 'HUA_MODEL_LIST_FAILED', { cause: error })
      }
    },
  }))
  ctx.huaTools.register(defineHuaTool({
    name: 'read_model_source',
    description: '查询指定用途当前使用云端（cloud）还是自带密钥（byok）。',
    parameters: { kind }, hua: read, output: sourceOutput,
    execute({ kind }) {
      return Promise.resolve({ kind, source: ctx.connections.sourceFor(kind) })
    },
  }))
  ctx.huaTools.register(defineHuaTool({
    name: 'select_model_source',
    description: '仅在用户要求时，切换指定用途的全局模型来源并返回当前设置。切换不授权生成或花费。',
    parameters: { kind, source }, hua: { sideEffect: 'draft', kind: 'instant', produces: [] }, output: sourceOutput,
    execute({ kind, source }) {
      try {
        ctx.connections.setSourceFor(kind, source)
        return Promise.resolve({ kind, source: ctx.connections.sourceFor(kind) })
      } catch (error) {
        throw new HarnessError('无法确认来源切换结果，请重新查询当前来源。', 'HUA_MODEL_SOURCE_FAILED', { cause: error })
      }
    },
  }))
}
