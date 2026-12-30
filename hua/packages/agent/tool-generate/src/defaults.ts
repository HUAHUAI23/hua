/** Current-canvas choices and connected alternatives. Never select a model on the user's behalf. */
import type { Context } from '@deepseek-ai/cordis'
import { ToolArgsError } from '@deepseek-ai/dsh-tools'
import { defineHuaTool, huaToolText } from '@hua/agent-kit'
import { durationOptions, allowsDuration, ModelKeySchema } from '@hua/contracts'
import { frameDetails, modelParamsUi, durationHint, type ModelSpec } from '@hua/generation'
import type { CanvasGenerationChoice } from '@hua/canvas'

const media = { type: 'string', enum: ['image', 'video'], required: true } as const
const output = {
  schema: { type: 'string' } as const,
  render: (_: object, value: string) => huaToolText(value),
}

function option(spec: ModelSpec, choice?: CanvasGenerationChoice) {
  const ui = modelParamsUi(spec)
  const values = (keys: string[]) => ui.fields.find(field => keys.includes(field.key))?.options?.map(item => item.value)
  const selected = choice?.model === spec.key ? choice.params : {}
  const timing = durationOptions(ui, selected)
  const reference = durationOptions(ui, selected, true)
  return {
    model: spec.key, name: spec.displayName, recommendedParams: ui.defaults, ...frameDetails(ui, {}),
    resolutions: ui.frame?.resolutions.map(item => item.value) ?? values(['size', 'resolution', 'imageSize']),
    ratios: ui.frame?.ratios.map(item => item.value) ?? values(['ratio', 'aspectRatio']),
    sizes: ui.frame?.sizes, ...timing,
    ...(reference && reference.seconds.length !== timing?.seconds.length && { referenceSeconds: reference.seconds }),
  }
}

/** @returns Models available through the current billing source, in catalog order. */
export function alternatives(ctx: Context, kind: 'image' | 'video') {
  const source = ctx.connections.sourceFor(kind)
  return ctx.generation.models.list(kind).filter(({ key }) =>
    ctx.connections.selector.candidates({ kind, source, model: key }).length > 0)
}

function choiceFor(spec: ModelSpec, input: unknown): CanvasGenerationChoice {
  const ui = modelParamsUi(spec)
  const params: Record<string, string | number | boolean> = { ...ui.defaults }
  if (input !== undefined) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ToolArgsError(['请提供模型参数对象。'])
    for (const [key, value] of Object.entries(input)) {
      if (!key.trim() || ['prompt', '__proto__', 'constructor', 'prototype'].includes(key)
        || (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean')) {
        throw new ToolArgsError(['只保存模型参数，不含提示词或素材。'])
      }
      params[key] = value
    }
  }
  const options = durationOptions(ui, params)
  if (options && !allowsDuration(options, params.durationSeconds)) throw new ToolArgsError([durationHint(options)])
  const result = spec.paramsSchema.safeParse({ ...params, prompt: 'validation' })
  if (!result.success) throw new ToolArgsError(['参数不支持，请按 list_models 的可选值填写。'])
  return { model: spec.key, params }
}

/** Register a read and an independent per-kind write. */
export function registerDefaults(ctx: Context) {
  ctx.huaTools.register(defineHuaTool({
    name: 'canvas_get_defaults', description: '读画布默认值、可用选项、推荐与时长。',
    parameters: { kind: media }, output,
    hua: { sideEffect: 'read', kind: 'instant', produces: [] },
    execute({ kind }, exec) {
      if (!exec.agent) throw new ToolArgsError(['请在对话中调用。'])
      const id = ctx.canvasSelection.current(ctx.canvas, exec.agent.session)
      const choice = id && ctx.canvas.read(id).generationDefaults?.[kind]
      const options = alternatives(ctx, kind).map(spec => option(spec, choice))
      const available = options.some(item => item.model === choice?.model)
      return Promise.resolve(JSON.stringify({ choice: choice ?? null, available, options, recommended: options[0]?.model,
        ...(!available && { action: options.length ? '请用户选择模型、分辨率和画幅，再保存。' : '请用户先连接模型。' }) }))
    },
  }))
  ctx.huaTools.register(defineHuaTool({
    name: 'canvas_set_default', description: '保存用户选定的画布默认值，清除传 clear。',
    parameters: { kind: media, model: { type: 'string' }, params: { type: 'object', additionalProperties: true }, clear: { type: 'boolean' } },
    output, hua: { sideEffect: 'draft', kind: 'instant', produces: ['canvas-change'] },
    execute({ kind, model, params, clear }, exec) {
      if (!exec.agent) throw new ToolArgsError(['请在对话中调用。'])
      let choice: CanvasGenerationChoice | null = null
      if (clear) {
        if (model !== undefined || params !== undefined) throw new ToolArgsError(['清除时请只传 kind 和 clear。'])
      } else {
        const parsed = ModelKeySchema.safeParse(model)
        const spec = parsed.success && alternatives(ctx, kind).find(item => item.key === parsed.data)
        if (!spec) throw new ToolArgsError(['模型不可用，请用 canvas_get_defaults 列出选项，请用户选择。'])
        choice = choiceFor(spec, params)
      }
      const id = ctx.canvasSelection.target(ctx.canvas, exec.agent.session, exec)
      ctx.canvas.apply(id, [{ op: 'set_generation_default', kind, choice }], {
        author: 'agent', sessionId: exec.agent.session.id, callId: exec.rootCallId,
      })
      return Promise.resolve(JSON.stringify({ kind, choice }))
    },
  }))
}
