/** 从当前 Agent 会话解析绑定作用域，并校验与报价单链请求。 */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import { CanvasError } from '@hua/canvas'
import type { ChainKey, ChainRequest, ChainRun, ChainRunId, ChainScope, WatchSegment } from '@hua/chains'
import type {} from '@hua/connections'
import {
  CanvasIdSchema, DocumentIdSchema, MediaObjectIdSchema, ModelKeySchema, ModelParamsSchema, ShotIdSchema,
} from '@hua/contracts'
import type { CostEstimate } from '@hua/generation'
import { isUuidV7, UUID_V7_PATTERN, type CanvasId } from '@hua/ids'
import type { StyleProfileId } from '@hua/style-profiles'
import { z } from 'zod'
import { assertNever, ChainToolInputError, rejectExtraKeys, toChainToolError } from './errors.ts'

/** 当前会话双向核对后的画布与作用域绑定。 */
export interface BoundScope {
  readonly agent: Agent
  readonly sessionId: SessionId
  readonly canvasId: CanvasId
  readonly scope: ChainScope
}

/** 经 Host 估价后冻结的链运行报价快照。 */
export interface ChainRunQuote {
  readonly sessionId: SessionId
  readonly canvasId: CanvasId
  readonly scope: ChainScope
  readonly request: ChainRequest
  readonly digest?: string
  readonly estimate: CostEstimate
  readonly quotaSource: 'byok' | 'cloud'
  readonly model?: string
  readonly target: string
  readonly watchSegments?: readonly WatchSegment[]
}

const uuidSchema = z.string().regex(UUID_V7_PATTERN)
const runIdSchema = uuidSchema.transform(value => brandString<ChainRunId>(value))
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
const modelSchema = z.strictObject({ model: ModelKeySchema, params: ModelParamsSchema })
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
    ...assetContextFields,
    script: sourceSchema,
    draft: sourceSchema.optional(),
    target: targetSchema,
  }),
  shots_compile: z.strictObject({
    ...shotSelectionFields,
    ...assetContextFields,
    canvasId: CanvasIdSchema.optional(),
    video: modelSchema,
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
    const message = '请在绑定画布的会话中调用链工具。'
    if (passthroughInput) throw new ChainToolInputError('HUA_CHAIN_FORBIDDEN', message)
    throw new HarnessError(message, 'HUA_CHAIN_FORBIDDEN')
  }
  const sessionId = agent.session.id
  try {
    const canvasId = ctx.canvas.canvasForSession(sessionId)
    if (!canvasId) {
      const message = '请先打开已绑定画布的会话。'
      if (passthroughInput) throw new ChainToolInputError('HUA_CHAIN_FORBIDDEN', message)
      throw new HarnessError(message, 'HUA_CHAIN_FORBIDDEN')
    }
    const meta = ctx.canvas.get(canvasId)
    if (meta.id !== canvasId || meta.sessionId !== sessionId) {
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

/**
 * 校验并品牌化链运行 ID。
 * @param rawRunId - 模型传入的 runId 字符串。
 * @returns 品牌化的 ChainRunId。
 */
export function parseRunId(rawRunId: string): ChainRunId {
  if (!isUuidV7(rawRunId)) {
    throw new HarnessError('请传入 chain_run 返回的有效 runId（UUIDv7）。', 'HUA_CHAIN_INVALID_INPUT')
  }
  return brandString<ChainRunId>(rawRunId)
}

/**
 * 查询并校验运行是否属于当前会话绑定的作用域，防止跨项目/跨画布访问。
 * @param ctx - Host 上下文。
 * @param exec - 当前工具执行上下文。
 * @param rawRunId - 模型传入的 runId。
 * @returns 已核实的作用域绑定和运行快照。
 */
export function requireScopedRun(
  ctx: Context,
  exec: ToolExecution,
  rawRunId: string,
): { readonly bound: BoundScope; readonly run: ChainRun } {
  const bound = resolveBinding(ctx, exec)
  const id = parseRunId(rawRunId)
  let run: ChainRun
  try {
    run = ctx.chains.get(id)
  } catch (error) {
    throw toChainToolError(error)
  }
  if (!sameScope(bound.scope, run.scope)) {
    throw new HarnessError('无权访问其他项目或画布的链运行，请检查当前会话绑定。', 'HUA_CHAIN_FORBIDDEN')
  }
  return { bound, run }
}

function stripUndefined<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

/**
 * 按链键严格校验并构造 Host 单链请求，强制绑定当前作用域并拒绝跨画布编译。
 * @param args - 模型传入的 chain_run 参数。
 * @param bound - 当前会话的作用域与画布绑定。
 * @returns 可交给 ctx.chains 的完整 ChainRequest。
 */
export function parseChainRunRequest(args: object, bound: BoundScope): ChainRequest {
  rejectExtraKeys(args, ['chain', 'locale', 'idempotencyKey', 'intent'], true)
  const header = runHeaderSchema.safeParse(args)
  if (!header.success) {
    throw new ChainToolInputError('HUA_CHAIN_INVALID_INPUT', '请提供有效的 chain、locale、非空 idempotencyKey 和 intent 对象。')
  }
  const { chain, locale, idempotencyKey, intent } = header.data
  const parsedIntent = intentSchemas[chain].safeParse(intent)
  if (!parsedIntent.success) {
    throw new ChainToolInputError('HUA_CHAIN_INVALID_INPUT', `链 ${chain} 的 intent 字段不完整或格式无效，请先用 chain_list 核对所需输入。`)
  }
  if (chain === 'shots_compile') {
    const compileIntent = parsedIntent.data as z.infer<typeof intentSchemas.shots_compile>
    if (compileIntent.canvasId !== undefined && compileIntent.canvasId !== bound.canvasId) {
      throw new ChainToolInputError('HUA_CHAIN_FORBIDDEN', '编译计划只能针对当前会话绑定的画布运行，禁止跨画布提交。')
    }
    return stripUndefined({
      scope: bound.scope,
      chain: 'shots_compile',
      locale,
      idempotencyKey,
      intent: { ...compileIntent, canvasId: bound.canvasId },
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

/**
 * 构造审批卡片与审计事件的目标描述；看片链必须明确列出待发送媒体与区间。
 * @param request - 已校验的单链请求。
 * @returns 面向审批展示的目标摘要。
 */
export function approvalTarget(request: ChainRequest): string {
  switch (request.chain) {
    case 'screenplay':
    case 'storyboard': {
      const target = request.intent.target
      const destination = target.kind === 'create'
        ? `新建「${target.title.trim().slice(0, 32)}」`
        : `${target.documentId}@v${target.expectedVersion}`
      return `${request.chain}（${destination}）`
    }
    case 'style':
      return request.intent.current
        ? `style（更新 ${request.intent.current.id}@r${request.intent.current.rev}）`
        : `style（${request.scope.kind}:${request.scope.id}）`
    case 'assets_extract':
      return `assets_extract（剧本 ${request.intent.script.documentId}@v${request.intent.script.version}）`
    case 'shots_compile':
      return `shots_compile（画布 ${request.intent.canvasId}，${request.intent.shotIds.join(', ')}）`
    case 'review':
      return `review（${request.intent.subject.kind}:${request.intent.subject.runId}，${request.intent.shotIds.join(', ')}）`
    case 'watch': {
      const segments = request.intent.segments
        .map(segment => `${segment.mediaId}[${segment.fromMs}-${segment.toMs}ms]`)
        .join(', ')
      return `watch（媒体区间：${segments}）`
    }
    default:
      return assertNever(request)
  }
}

function resolveModelLabel(request: ChainRequest, exec: ToolExecution): string | undefined {
  if (request.chain === 'shots_compile') {
    const models = [request.intent.video.model, request.intent.firstFrame?.model].filter((value): value is NonNullable<typeof value> => Boolean(value))
    return [...new Set(models)].join('、')
  }
  const route = exec.agent?.session.requestHeader()?.config ?? exec.agent?.model.current()
  return route ? `${route.provider}/${route.model}` : undefined
}

function resolveQuotaSource(ctx: Context): 'byok' | 'cloud' {
  const connections = ctx.get('connections')
  if (connections && typeof connections.sourceFor === 'function') {
    return connections.sourceFor('llm')
  }
  return 'byok'
}

/**
 * 校验输入并核对 Host 的模型报价，返回可供审批比较的快照。
 * @param ctx - Host 上下文。
 * @param args - 模型传入的 chain_run 参数。
 * @param exec - 当前工具执行上下文。
 * @returns 包含请求、费用估算、目标描述与额度来源的报价快照。
 */
export async function quoteChainRun(ctx: Context, args: object, exec: ToolExecution): Promise<ChainRunQuote> {
  return (await prepareChainRun(ctx, args, exec)).snapshot
}

/** 只有可序列化的报价摘要进入审批，派发函数留在 Host。 */
export async function prepareChainRun(ctx: Context, args: object, exec: ToolExecution) {
  const bound = resolveBinding(ctx, exec, true)
  const request = parseChainRunRequest(args, bound)
  let prepared
  let estimate: CostEstimate
  try {
    prepared = await ctx.chains.prepareSpend?.(request, bound.agent, {
      callId: exec.callId, rootCallId: exec.rootCallId,
    }, exec.signal)
    estimate = prepared?.estimate ?? ctx.chains.estimate(request, bound.sessionId)
  } catch (error) {
    throw toChainToolError(error, true)
  }
  if (!Number.isFinite(estimate.amount) || estimate.amount < 0 || !estimate.currency.trim()) {
    throw new ChainToolInputError('HUA_CHAIN_ESTIMATE_UNAVAILABLE', '无法确认本次运行费用，请检查模型计价配置，禁止按零元放行。')
  }
  const model = prepared?.model ?? resolveModelLabel(request, exec)
  const snapshot: ChainRunQuote = structuredClone({
    sessionId: bound.sessionId,
    canvasId: bound.canvasId,
    scope: bound.scope,
    request,
    estimate,
    quotaSource: prepared?.source ?? resolveQuotaSource(ctx),
    ...(prepared && { digest: prepared.digest }),
    ...(model ? { model } : {}),
    target: approvalTarget(request),
    ...(request.chain === 'watch' ? { watchSegments: request.intent.segments } : {}),
  })
  return { snapshot, dispatch: prepared?.dispatch }
}
