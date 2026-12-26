/** 按当前资产和风格生成参考图。整批共用一次授权，每个状态由独立的生成任务执行。 */
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { ToolArgsError, type ToolExecution } from '@deepseek-ai/dsh-tools'
import { defineHuaTool, huaToolText } from '@hua/agent-kit'
import type {} from '@hua/connections'
import { isSettledGenTaskStatus, type TaskOrigin } from '@hua/contracts'
import type {} from '@hua/flows'
import { taskApprovalDigest, type GenTask } from '@hua/gen-tasks'
import { quoteStillValid, taskQuote, type CostEstimate } from '@hua/generation'
import type { AssetScope } from '@hua/story-assets'
import type {} from '@hua/style-profiles'
import { Big } from 'big.js'
import { bindImage, installBindings, priorImage, reserveImage } from './bindings.ts'

interface Args {
  readonly refs: readonly string[]
  readonly request?: string
  readonly model?: string
  readonly regenerate?: boolean
}

function plan(ctx: Context, args: Args, exec: ToolExecution) {
  const sessionId = exec.agent?.session.id
  const canvasId = sessionId && ctx.canvas.canvasForSession(sessionId)
  if (!sessionId || !canvasId) throw new ToolArgsError(['请先打开已绑定画布的会话。'])
  const { projectId } = ctx.canvas.get(canvasId)
  const scope: AssetScope = projectId ? { kind: 'project', id: projectId } : { kind: 'canvas', id: canvasId }
  const style = ctx.styleProfiles.read(scope)?.image
  const source = ctx.connections.sourceFor('image')
  const model = ctx.generation.listModels({ kind: 'image' }).find(item =>
    (args.model === undefined || item.key === args.model)
    && ctx.connections.selector.candidates({ kind: 'image', source, model: item.key }).length)
  if (!model) throw new ToolArgsError(['请先配置可用的生图模型和连接。'])
  const seen = new Set<string>()
  const skipped: string[] = []
  const items = args.refs.flatMap(ref => {
    const target = ctx.storyAssets.resolveRef(scope, ref)
    if (!target || target.kind === 'image') throw new ToolArgsError([`请核对资产或状态引用 ${ref}，抽取的候选需要先在卡片中选用。`])
    const asset = ctx.storyAssets.get(target.assetId)
    const id = target.kind === 'variant' ? target.variantId : asset.defaultVariantId
    const variant = asset.variants.find(item => item.id === id)
    if (!variant) throw new ToolArgsError([`${ref} 的状态已不存在。`])
    if (seen.has(id)) return []
    seen.add(id)
    const prior = !args.regenerate && asset.images.some(image => image.variantId === id)
      ? '已有图片' : priorImage(ctx, variant, sessionId, exec.callId)
    if (prior) {
      skipped.push(`${ref}：${prior}`)
      return []
    }
    const kind = { character: '角色定妆照', scene: '场景参考图', prop: '道具参考图' }[asset.type]
    const title = `${kind} · ${asset.name}${id === asset.defaultVariantId ? '' : ' · ' + variant.title}`
    const prompt = [title, asset.description, style?.prompt, style?.negativePrompt && '避免：' + style.negativePrompt, args.request?.trim()]
      .filter(Boolean).join('\n')
    const draft = { model: model.key, params: { prompt }, media: [] }
    const validated = ctx.generation.validate(draft)
    return [{ ref, variant, title, draft, validated }]
  })
  if (!items.length) throw new ToolArgsError([skipped.join('；') || '请至少提供一个资产或状态引用。'])
  return { sessionId, callId: exec.callId, canvasId, source, model: model.displayName, items, skipped }
}

function changed() {
  return new HarnessError('资产、风格、模型或报价已变化，请核对后重新生成。', 'HUA_SPEND_NOT_APPROVED')
}

async function quote(ctx: Context, args: Args, exec: ToolExecution) {
  const input = plan(ctx, args, exec)
  const prices = await Promise.all(input.items.map(item => ctx.generation.quote(item.validated, input.source, exec.signal)))
  exec.signal.throwIfAborted()
  const first = prices[0]
  if (!first) throw changed()
  let total = new Big(0)
  for (const price of prices) {
    if (price.currency !== first.currency || !Number.isFinite(price.amount) || price.amount < 0
      || price.cloud?.accountId !== first.cloud?.accountId || price.cloud?.environment !== first.cloud?.environment
      || price.cloud?.priceVersion !== first.cloud?.priceVersion) throw changed()
    total = total.plus(price.amount)
  }
  const estimate: CostEstimate = {
    ...first, amount: total.toNumber(), metrics: { images: input.items.length },
    ...(first.cloud && { cloud: { ...first.cloud, expiresAt: Math.min(...prices.map(price => price.cloud?.expiresAt ?? 0)) } }),
  }
  return { input, prices, estimate }
}

type Quote = Awaited<ReturnType<typeof quote>>
type Item = Quote['input']['items'][number]

function submit(ctx: Context, approved: Quote, item: Item, index: number, nodeId: TaskOrigin['nodeId']) {
  const { canvasId, sessionId, callId, source } = approved.input
  const initiator = { author: 'agent', sessionId, callId } as const
  reserveImage(ctx, { kind: 'canvas_node', canvasId, nodeId, initiator }, item.variant)
  const run = ctx.flows.run(canvasId, { nodeId }, initiator, request => {
    const validated = ctx.generation.validate(request.draft)
    if (request.source !== source || !isDeepStrictEqual(item.draft, request.draft)
      || !isDeepStrictEqual(item.validated, validated)) return undefined
    const price = approved.prices[index]
    if (!price) return undefined
    const latest = price.cloud ? price : ctx.generation.estimate(validated)
    if (!quoteStillValid(price, latest)) return undefined
    const estimate = taskQuote(price, latest)
    return { approvalDigest: taskApprovalDigest(request.draft, validated, estimate, source), ...(estimate.cloud && { quote: estimate }) }
  })
  const taskId = ctx.flows.status(run.id).nodes.find(node => node.nodeId === nodeId)?.genTaskId
  const task = taskId && ctx.genTasks.get(taskId)
  if (!task) throw new HarnessError('请在任务面板核实提交结果。', 'HUA_TASK_SUBMISSION_UNKNOWN')
  return task
}

function describe(ctx: Context, task: GenTask) {
  if (task.status === 'succeeded') {
    try {
      if (bindImage(ctx, task)) return '生成成功，已关联资产'
    } catch (error) {
      ctx.logger('hua-tool-assets').warn('资产关联未完成', { taskId: task.id, error })
    }
    return '已生成，关联失败，请核对资产和任务输出，勿重新生成'
  }
  if (task.status === 'unknown') return '结果待确认，勿重试'
  if (task.status === 'cancelled') return '已取消'
  if (task.status === 'failed') return `失败（${task.errorCode ?? '请查看任务详情'}）`
  return '后台生成中'
}

async function waitForBatch(ctx: Context, tasks: GenTask[], signal: AbortSignal) {
  const pending = new Set(tasks.map(task => task.id))
  const done = Promise.withResolvers<void>()
  const stop = ctx.on('hua/task/settled', task => {
    if (pending.delete(task.id) && !pending.size) done.resolve()
  })
  const abort = () => { done.resolve() }
  try {
    signal.addEventListener('abort', abort, { once: true })
    for (const task of tasks) {
      if (isSettledGenTaskStatus(ctx.genTasks.get(task.id)?.status ?? task.status)) pending.delete(task.id)
    }
    if (pending.size && !signal.aborted) await done.promise
  } finally {
    signal.removeEventListener('abort', abort)
    stop()
  }
}

const text = { type: 'string', required: true } as const

/** 生成权限沿用 agent-kit，任务归属由当前会话和调用决定。 */
export function registerGeneration(ctx: Context) {
  installBindings(ctx)
  const quotes = new WeakMap<ToolExecution, Quote>()
  const tool = defineHuaTool({
    name: 'generate_asset_images',
    description: '为一个或多个已选用的角色、场景或道具生成参考图，自动结合描述、画面风格和补充要求。每项自动放到画布并关联资产，返回逐项结果和任务 ID。只在用户要求生成时调用，部分失败时只重试失败项，默认跳过已有图片或进行中的状态。',
    parameters: {
      refs: { type: 'array', required: true, items: { type: 'string' }, description: '已选用的资产名称、资产引用或状态引用，每项一张。' },
      request: { type: 'string', description: '用户对这批图片的补充要求。' },
      model: { type: 'string', description: '可选生图模型，默认使用画布首个有连接的生图模型。' },
      regenerate: { type: 'boolean', description: '仅当用户明确要求另画一张时开启，生成后保留原主图。' },
    },
    hua: {
      sideEffect: 'spend', kind: 'job', requires: ['canvas', 'story-assets'], produces: ['gen-task', 'story-asset-image'],
      async estimate(args, exec) {
        const current = await quote(ctx, args, exec)
        const prior = quotes.get(exec)
        if (prior && (!isDeepStrictEqual(prior.input, current.input) || prior.prices.some((price, i) => {
          const next = current.prices[i]
          return !next || !quoteStillValid(price, next)
        }))) throw changed()
        quotes.set(exec, current)
        return current.estimate
      },
      approvalDetails(_args, exec) {
        const approved = quotes.get(exec)
        if (!approved) throw changed()
        const { items, source, model } = approved.input
        return Promise.resolve({
          target: `生成 ${items.length} 张资产图：${items.map(item => item.title).join('、')}`, quotaSource: source, model,
          snapshot: createHash('sha256').update(JSON.stringify(approved.input)).digest('hex'),
        })
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: {
        summary: text, results: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
          ref: text, nodeId: text, taskId: { type: 'string' }, status: text, detail: text,
        } } },
      } },
      render: (_args, value) => huaToolText(value.summary),
    },
    async execute(args, exec) {
      const approved = quotes.get(exec)
      quotes.delete(exec)
      if (!approved || !isDeepStrictEqual(approved.input, plan(ctx, args, exec))) throw changed()
      exec.signal.throwIfAborted()
      const { items, canvasId, sessionId, callId, skipped } = approved.input
      const { created } = ctx.canvas.apply(canvasId, items.map(({ title, draft }, index) => ({
        op: 'add_node', tempId: `image-${index}`,
        node: { nodeType: 'image_generation', model: draft.model, title: title.slice(0, 200), prompt: draft.params.prompt },
      })), { author: 'agent', sessionId, callId })
      const submitted = items.map((item, index) => {
        const nodeId = created[`image-${index}`]
        if (!nodeId) throw changed()
        try {
          const task = submit(ctx, approved, item, index, nodeId)
          try {
            ctx.genTasks.attachJob(task.id, sessionId)
          } catch (error) {
            ctx.logger('hua-tool-assets').warn('任务已提交，未能关联后台作业', { taskId: task.id, error })
          }
          return { ref: item.ref, nodeId, task }
        } catch (error) {
          ctx.logger('hua-tool-assets').warn('请核对资产图生成任务', { nodeId, error })
          return { ref: item.ref, nodeId }
        }
      })
      await waitForBatch(ctx, submitted.flatMap(row => row.task ? [row.task] : []), exec.signal)
      const results = submitted.map(({ ref, nodeId, task }) => {
        if (!task) return { ref, nodeId, status: 'unknown', detail: '提交结果待核实，勿自动重试' }
        const current = ctx.genTasks.get(task.id) ?? task
        return { ref, nodeId, taskId: task.id, status: current.status, detail: describe(ctx, current) }
      })
      const failed = results.filter(row => row.status === 'failed').map(row => row.ref)
      const summary = [...skipped, ...results.map(row =>
        `${row.ref}：${row.detail}，节点 ${row.nodeId}${row.taskId ? '，任务 ' + row.taskId : ''}`),
      ...(failed.length ? [`如需重试，只处理失败项：${failed.join('、')}。`] : [])].join('\n')
      return { summary, results }
    },
  })
  ctx.effect(() => ctx.huaTools.register(tool), tool.name)
}
