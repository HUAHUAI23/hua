/** 从当前 Agent 会话解析绑定作用域，并严格校验创作请求。 */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import { GenerationError, resolveCanvasGeneration, sourceFrameUi, durationHint } from '@hua/generation'
import { CanvasError } from '@hua/canvas'
import { parseStoryboardDocument, type ChainKey, type ChainRequest, type ChainRunId, type ChainScope } from '@hua/chains'
import {
  durationOptions, allowsDuration, CanvasIdSchema, DocumentIdSchema, MediaObjectIdSchema, ModelKeySchema, ModelParamsSchema, ShotIdSchema,
} from '@hua/contracts'
import { UUID_V7_PATTERN, type CanvasId } from '@hua/ids'
import type { StyleProfileId } from '@hua/style-profiles'
import { z } from 'zod'
import { ChainToolInputError, rejectExtraKeys, toChainToolError } from './errors.ts'

/** 当前会话双向核对后的画布与作用域绑定。 */
export interface BoundScope {
  readonly agent: Agent
  readonly sessionId: SessionId
  readonly canvasId: CanvasId
  readonly scope: ChainScope
}

const uuidSchema = z.string().regex(UUID_V7_PATTERN)
export const runIdSchema = uuidSchema.transform(value => brandString<ChainRunId>(value))
const styleIdSchema = uuidSchema.transform(value => brandString<StyleProfileId>(value))
const basisSchema = z.strictObject({ documentId: DocumentIdSchema, version: z.int().positive() })
const sourceSchema = basisSchema.extend({
  range: z.strictObject({ from: z.int().nonnegative(), to: z.int().nonnegative() })
    .refine(range => range.from <= range.to)
    .optional(),
})
const targetSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('create'), title: z.string().refine(value => value.trim().length > 0) }),
  z.strictObject({ kind: z.literal('save'), documentId: DocumentIdSchema, expectedVersion: z.int().positive() }),
])
const styleSourceSchema = z.strictObject({
  id: styleIdSchema,
  rev: z.int().positive(),
})
const segmentSchema = z.strictObject({
  mediaId: MediaObjectIdSchema,
  fromMs: z.int().nonnegative(),
  toMs: z.int().positive(),
}).refine(segment => segment.fromMs < segment.toMs)
const assetTypeSchema = z.enum(['character', 'scene', 'prop'])
const modelSchema = z.strictObject({ model: ModelKeySchema.optional(), params: ModelParamsSchema.optional() })
const assetContextFields = {
  assets: z.strictObject({
    type: assetTypeSchema.optional(),
    includeImages: z.boolean().optional(),
    maxTokens: z.int().positive().optional(),
  }),
  style: styleSourceSchema.optional(),
}
const shotSelectionFields = {
  storyboard: sourceSchema,
  shotIds: z.array(ShotIdSchema).min(1).refine(ids => new Set(ids).size === ids.length),
}

const intentSchemas = {
  screenplay: z.strictObject({
    instruction: z.string().refine(value => value.trim().length > 0),
    target: targetSchema,
    source: sourceSchema.optional(),
    draft: sourceSchema.optional(),
    continuity: z.array(sourceSchema).optional(),
  }),
  style: z.strictObject({
    description: z.string().optional(),
    script: sourceSchema.optional(),
    current: styleSourceSchema.optional(),
  }).refine(value => value.script !== undefined || (value.description !== undefined && value.description.trim().length > 0)),
  assets_extract: z.strictObject({
    ...assetContextFields,
    script: sourceSchema,
  }),
  storyboard: z.strictObject({
    video: modelSchema.optional(),
    userOverride: z.boolean().optional(),
    instruction: z.string().trim().min(1).optional(),
    ...assetContextFields,
    script: sourceSchema,
    draft: sourceSchema.optional(),
    target: targetSchema,
  }),
  shots_compile: z.strictObject({
    ...shotSelectionFields,
    ...assetContextFields,
    canvasId: CanvasIdSchema.optional(),
    video: modelSchema.optional(),
    userOverride: z.boolean().optional(),
    firstFrame: modelSchema.optional(),
    script: sourceSchema.optional(),
    uploads: z.array(MediaObjectIdSchema).optional(),
  }),
  review: z.strictObject({
    ...shotSelectionFields,
    subject: z.strictObject({ kind: z.enum(['plan', 'watch']), runId: runIdSchema }),
    requirements: z.string().optional(),
  }),
  watch: z.strictObject({
    segments: z.array(segmentSchema).min(1),
    referenceText: z.string().optional(),
  }),
} satisfies Record<ChainKey, z.ZodType>

const runHeaderSchema = z.strictObject({
  chain: z.enum(['screenplay', 'style', 'assets_extract', 'storyboard', 'shots_compile', 'review', 'watch']),
  locale: z.enum(['zh-Hans', 'en']),
  idempotencyKey: z.string().refine(value => value.trim().length > 0),
  intent: z.record(z.string(), z.unknown()),
})

/**
 * 比较两个作用域是否相同。
 * @param a - 作用域 A。
 * @param b - 作用域 B。
 * @returns 类型与 ID 均一致时为 true。
 */
export function sameScope(a: ChainScope, b: ChainScope): boolean {
  return a.kind === b.kind && a.id === b.id
}

/**
 * 从当前调用会话双向核对画布绑定，禁止调用方自报作用域或画布。
 * @param ctx - Host 上下文。
 * @param exec - 当前工具执行上下文。
 * @param passthroughInput - 为 true 时抛出可穿透审批门控的输入错误。
 * @returns 已核实的 Agent、会话、画布与作用域。
 */
export function resolveBinding(ctx: Context, exec: ToolExecution, passthroughInput = false): BoundScope {
  const agent = exec.agent
  if (!agent) {
    const message = '请在对话中调用链工具。'
    if (passthroughInput) throw new ChainToolInputError('HUA_CHAIN_FORBIDDEN', message)
    throw new HarnessError(message, 'HUA_CHAIN_FORBIDDEN')
  }
  const sessionId = agent.session.id
  try {
    const canvasId = ctx.canvasSelection.target(ctx.canvas, agent.session, exec)
    const meta = ctx.canvas.get(canvasId)
    if (meta.id !== canvasId) {
      const message = '当前会话未有效绑定到目标画布。'
      if (passthroughInput) throw new ChainToolInputError('HUA_CHAIN_FORBIDDEN', message)
      throw new HarnessError(message, 'HUA_CHAIN_FORBIDDEN')
    }
    const scope: ChainScope = meta.projectId
      ? { kind: 'project', id: meta.projectId }
      : { kind: 'canvas', id: canvasId }
    return { agent, sessionId, canvasId, scope }
  } catch (error) {
    if (error instanceof ChainToolInputError || error instanceof HarnessError) throw error
    if (error instanceof CanvasError) {
      const message = '无法确认当前会话绑定的画布，请检查画布状态。'
      if (passthroughInput) throw new ChainToolInputError('HUA_CHAIN_FORBIDDEN', message, { cause: error })
      throw new HarnessError(message, 'HUA_CHAIN_FORBIDDEN', { cause: error })
    }
    throw toChainToolError(error, passthroughInput)
  }
}

function stripUndefined<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

/**
 * 按链键严格校验并构造 Host 单链请求，强制绑定当前作用域并拒绝跨画布编译。
 * @param args - 由工具构造的业务请求。
 * @param bound - 当前会话的作用域与画布绑定。
 * @returns 可交给 ctx.chains 的完整 ChainRequest。
 */
export function parseChainRunRequest(args: object, bound: BoundScope, ctx: Context, notes: string[]): ChainRequest {
  rejectExtraKeys(args, ['chain', 'locale', 'idempotencyKey', 'intent'], true)
  const header = runHeaderSchema.safeParse(args)
  if (!header.success) {
    throw new ChainToolInputError('HUA_CHAIN_INVALID_INPUT', '请检查创作要求与输出语言。')
  }
  const { chain, locale, idempotencyKey, intent } = header.data
  const parsedIntent = intentSchemas[chain].safeParse(intent)
  if (!parsedIntent.success) {
    throw new ChainToolInputError('HUA_CHAIN_INVALID_INPUT', `请检查输入字段 ${parsedIntent.error.issues.map(issue => issue.path.join('.')).join('、')}。`)
  }
  if (chain === 'storyboard' || chain === 'shots_compile') {
    const parsed = parsedIntent.data as z.infer<typeof intentSchemas.storyboard | typeof intentSchemas.shots_compile>
    const { video, userOverride, ...fields } = parsed
    const defaults = ctx.canvas.read(bound.canvasId).generationDefaults
    function resolve(kind: 'image' | 'video', input: typeof video) {
      const choice = defaults?.[kind]
      const model = input?.model ?? (choice && ModelKeySchema.parse(choice.model))
      if (!model) throw new ChainToolInputError('HUA_CHAIN_INVALID_INPUT', `请先用 canvas_get_defaults 让用户选择 ${kind} 模型。`)
      const generation = ctx.get('generation')
      const connections = ctx.get('connections')
      if (connections && !connections.selector.candidates({ kind, model, source: connections.sourceFor(kind) }).length) {
        throw new ChainToolInputError('HUA_CHAIN_MODEL_UNAVAILABLE', `${kind} 模型 ${model} 没有可用连接，请用户重新选择。`)
      }
      let spec
      try {
        spec = generation?.spec(model)
      } catch (error) {
        if (!(error instanceof GenerationError)) throw error
        throw new ChainToolInputError('HUA_CHAIN_MODEL_UNAVAILABLE', `${kind} 模型 ${model} 不可用，请用户重新选择。`)
      }
      const { params, differences } = resolveCanvasGeneration(choice, model, input?.params ?? {}, spec?.ui, sourceFrameUi(generation?.models, choice, model))
      if (differences.length) {
        if (!userOverride) throw new ChainToolInputError('HUA_CHAIN_INVALID_INPUT', '与画布默认值不同，仅当用户明确要求时可传 userOverride。')
        notes.push(`${kind} 按用户要求调整 ${differences.join('，')}`)
      }
      const options = durationOptions(spec?.ui, params)
      if (kind === 'video' && options) {
        const hint = durationHint(options)
        if (!allowsDuration(options, params.durationSeconds)) throw new ChainToolInputError('HUA_CHAIN_INVALID_INPUT', hint)
        if (chain === 'storyboard' && !options.seconds.length) {
          throw new ChainToolInputError('HUA_CHAIN_INVALID_INPUT', '当前视频模型不支持指定秒数，请先选择支持分镜时长的模型。')
        }
        notes.push(hint)
        const reference = durationOptions(spec?.ui, params, true)
        if (reference && reference.seconds.join() !== options.seconds.join()) notes.push('使用参考图时' + durationHint(reference))
      }
      return { model, params }
    }
    if (!('shotIds' in fields)) {
      return stripUndefined({
        scope: bound.scope, chain: 'storyboard', locale, idempotencyKey,
        intent: { ...fields, ...((video || defaults?.video) && { video: resolve('video', video) }) },
      }) as ChainRequest<'storyboard'>
    }
    if (fields.canvasId !== undefined && fields.canvasId !== bound.canvasId) {
      throw new ChainToolInputError('HUA_CHAIN_FORBIDDEN', '编译计划只能针对当前会话绑定的画布运行，禁止跨画布提交。')
    }
    const { firstFrame, ...rest } = fields
    function needsFrame() {
      const documents = ctx.get('documents')
      if (!documents) return !!firstFrame
      const { documentId, version, range } = rest.storyboard
      const { document, content } = documents.read(documentId, { version, ...(range && { range }) })
      if (!sameScope(document.scope, bound.scope)) throw new ChainToolInputError('HUA_CHAIN_FORBIDDEN', '只能读取当前作用域的分镜。')
      const source = parseStoryboardDocument(content)
      return source.ok && source.shots.some(shot => shot.shotId && rest.shotIds.includes(shot.shotId) && shot.firstFrame)
    }
    return stripUndefined({
      scope: bound.scope,
      chain: 'shots_compile',
      locale,
      idempotencyKey,
      intent: {
        ...rest, canvasId: bound.canvasId, video: resolve('video', video),
        ...(needsFrame() && { firstFrame: resolve('image', firstFrame) }),
      },
    }) as ChainRequest<'shots_compile'>
  }
  return stripUndefined({
    scope: bound.scope,
    chain,
    locale,
    idempotencyKey,
    intent: parsedIntent.data,
  }) as ChainRequest
}
