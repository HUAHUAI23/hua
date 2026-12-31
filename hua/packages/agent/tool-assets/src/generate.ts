/** 按当前资产和风格生成参考图。整批共用一次授权，每个状态由独立的生成任务执行。 */
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { ToolArgsError, type ToolExecution } from '@deepseek-ai/dsh-tools'
import { chooseGenerationDefault, generationDetails, approvalTargets, defineHuaTool, huaToolText } from '@hua/agent-kit'
import type {} from '@hua/connections'
import type { TaskOrigin } from '@hua/contracts'
import type {} from '@hua/flows'
import { newSlotItemId } from '@hua/ids'
import { taskApprovalDigest, type GenTask } from '@hua/gen-tasks'
import { modelParamsUi, resolveCanvasGeneration, sourceFrameUi, quoteStillValid, taskQuote, type CostEstimate } from '@hua/generation'
import type { AssetScope, ImageResultPolicy } from '@hua/story-assets'
import type {} from '@hua/style-profiles'
import { Big } from 'big.js'
import { acceptedBatch, bindImage, imageRequest, priorImage, requestedVariant, reserveImage } from '@hua/story-assets'

export const resultPolicy = {
  type: 'string', enum: ['primary', 'additional', 'candidate'],
  description: '结果用途。修改（如改成短发）、重做默认 primary 替换主图并保留旧图。补充视角用 additional 附加图。“多来几张看看”等待选要求用 candidate 候选图。',
} as const
const purposes = { primary: '设为主图', additional: '附加图', candidate: '候选图' }

interface Args {
  readonly refs: readonly string[]
  readonly request?: string
  readonly model?: string
  readonly userOverride?: boolean
  readonly regenerate?: boolean
  readonly operation?: 'create' | 'edit' | 'regenerate'
  readonly resultPolicy?: ImageResultPolicy
}

function plan(ctx: Context, args: Args, exec: ToolExecution) {
  if (!exec.agent) throw new ToolArgsError(['请在对话中调用。'])
  const sessionId = exec.agent.session.id
  const canvasId = ctx.canvasSelection.current(ctx.canvas, exec.agent.session)
  if (!canvasId) throw chooseGenerationDefault('image')
  const { projectId } = ctx.canvas.get(canvasId)
  const scope: AssetScope = projectId ? { kind: 'project', id: projectId } : { kind: 'canvas', id: canvasId }
  const style = ctx.styleProfiles.read(scope)?.image
  const source = ctx.connections.sourceFor('image')
  const edit = args.operation === 'edit'
  const choice = ctx.canvas.read(canvasId).generationDefaults?.image
  const requested = args.model ?? choice?.model
  if (!requested) throw chooseGenerationDefault('image')
  if (choice && requested !== choice.model && !args.userOverride) throw new ToolArgsError(['仅用户明确要求更换模型时传 userOverride。'])
  const model = ctx.generation.listModels({ kind: 'image' }).find(item =>
    item.key === requested
    && (!edit || (item.capabilities.supportsReferenceImages && (item.capabilities.maxInputImages ?? 0) >= 1
      && item.capabilities.maxReferenceImages !== 0))
    && ctx.connections.selector.candidates({ kind: 'image', source, model: item.key }).length)
  if (!model && edit) throw new ToolArgsError(['修改原图需要支持参考图的生图模型和可用连接，请更换模型或检查连接。'])
  if (!model) throw new ToolArgsError(['默认生图模型不可用，请用户重新选择模型或恢复连接。'])
  const { params, differences } = resolveCanvasGeneration(choice, model.key, {}, model.ui ?? modelParamsUi(ctx.generation.models.get(model.key)), sourceFrameUi(ctx.generation.models, choice, model.key))
  const policy = args.resultPolicy ?? 'primary'
  const redraw = edit || args.operation === 'regenerate' || (args.operation === undefined && args.regenerate) || policy !== 'primary'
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
    const original = asset.images.find(image => image.variantId === id && image.isPrimary)
    if (edit && !original) throw new ToolArgsError([`${ref} 没有主图，请先选择要修改的主图。`])
    if (edit && original) {
      const file = ctx.mediaStore.get(original.mediaId)
      if (file?.status !== 'ready' || !file.mime.startsWith('image/')) {
        throw new ToolArgsError([`${ref} 的原图不可用，请重新选择或导入主图。`])
      }
    }
    const prior = !redraw && asset.images.some(image => image.variantId === id)
      ? '已有图片' : priorImage(ctx, variant)
    if (prior) {
      skipped.push(`${ref}：${prior}`)
      return []
    }
    const kind = { character: '角色定妆照', scene: '场景参考图', prop: '道具参考图' }[asset.type]
    const title = `${kind} · ${asset.name}${id === asset.defaultVariantId ? '' : ' · ' + variant.title}`
    const prompt = [title, asset.description, style?.prompt, style?.negativePrompt && '避免：' + style.negativePrompt, args.request?.trim()]
      .filter(Boolean).join('\n')
    const media = edit && original ? [{ kind: 'image' as const, role: 'reference' as const, mediaObjectId: original.mediaId }] : []
    const draft = { model: model.key, params: { ...params, prompt }, media }
    const validated = ctx.generation.validate(draft)
    if (edit && !isDeepStrictEqual(validated.media, media)) {
      throw new ToolArgsError(['所选模型无法使用原图修改，请更换支持参考图的模型。'])
    }
    const label = edit && original ? `修改 @${original.refKey} · ${title}` : title
    return [{ ref, variant, title, label, params, draft, validated, request: imageRequest(asset, variant, style, policy) }]
  })
  if (!items.length && !skipped.length) throw new ToolArgsError(['请至少提供一个资产或状态引用。'])
  return { sessionId, callId: exec.callId, canvasId, source, model: model.displayName, items, skipped, differences }
}

function changed() {
  return new HarnessError('资产、风格、模型或报价已变化，请核对后重新生成。', 'HUA_SPEND_NOT_APPROVED')
}

async function quote(ctx: Context, args: Args, exec: ToolExecution) {
  if (exec.agent && acceptedBatch(ctx, exec.agent.session.id, exec.callId)) {
    throw new ToolArgsError(['此调用已提交，请核对原任务。'])
  }
  const input = plan(ctx, args, exec)
  if (!input.items.length) {
    if (exec.name !== 'estimate_asset_images') throw new ToolArgsError([input.skipped.join('；')])
    const estimate: CostEstimate = { amount: 0, currency: 'UNPRICED', metrics: { images: 0 } }
    return { input, prices: [], estimate }
  }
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

// 放置节点和提交前一项都会同步通知其他插件，下一项的输入可能已经变化。
function stillPlanned(ctx: Context, args: Args, exec: ToolExecution, approved: Quote, item: Item) {
  try {
    const current = plan(ctx, { ...args, refs: [item.ref] }, exec)
    return isDeepStrictEqual(current, { ...approved.input, items: [item], skipped: [] })
  } catch (error) {
    if (!(error instanceof ToolArgsError)) throw error
    return false
  }
}

function submit(ctx: Context, approved: Quote, item: Item, index: number, nodeId: TaskOrigin['nodeId']) {
  const { canvasId, sessionId, callId, source } = approved.input
  const initiator = { author: 'agent', sessionId, callId } as const
  ctx.storyAssets.setImageNode(item.variant.id, nodeId, item.request.resultPolicy)
  reserveImage(ctx, { kind: 'canvas_node', canvasId, nodeId, initiator }, item.variant, item.request)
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

function describe(ctx: Context, task: GenTask, ref: string) {
  const item = { ref, nodeId: task.origin.nodeId, status: task.status, ...(task.serviceName && { serviceName: task.serviceName }) }
  if (task.status === 'succeeded') {
    try {
      const image = bindImage(ctx, task)
      if (image) {
        const use = image.candidateReason === 'selection_changed' ? '提交后主图已变，已保留为候选图'
          : image.candidateReason ? '候选图' : image.isPrimary ? '主图' : '附加图'
        return { ...item, imageRef: image.refKey, detail: `生成成功，${use} ${image.refKey}` }
      }
    } catch (error) {
      ctx.logger('hua-tool-assets').warn('资产关联未完成', { taskId: task.id, error })
    }
    return { ...item, detail: '已生成，未找到关联图片，请核对资产和任务输出，勿重新生成' }
  }
  if (task.status === 'unknown') return { ...item, detail: '结果待确认，勿重试' }
  if (task.status === 'cancelled') return { ...item, detail: '已取消' }
  if (task.status === 'failed') {
    if (task.errorCode === 'HUA_TASK_DOWNLOAD_FAILED') return { ...item, detail: '下载失败，只重试原任务下载，勿重新生成' }
    return { ...item, detail: `失败（${task.errorCode ?? '请查看任务详情'}），如需重试只提交失败项 ${ref}` }
  }
  return { ...item, detail: '后台生成中' }
}

const text = { type: 'string', required: true } as const

/** 生成权限沿用 agent-kit，任务归属由当前会话和调用决定。 */
export function registerGeneration(ctx: Context) {
  ctx.on('hua/task/describe-result', task => {
    const ref = requestedVariant(ctx, task)
    if (!ref) return undefined
    const result = describe(ctx, task, ref)
    return { result, summary: `${ref}：${result.detail}，节点 ${result.nodeId}` }
  })
  const quotes = new WeakMap<ToolExecution, Quote>()
  const parameters = {
    refs: { type: 'array', required: true, items: { type: 'string' }, description: '已选用的资产名称、资产引用或状态引用，每项一张。' },
    request: { type: 'string', description: '用户对这批图片的补充要求。' },
    model: { type: 'string' }, userOverride: { type: 'boolean' },
    operation: { type: 'string', enum: ['create', 'edit', 'regenerate'], description: '首次生成用 create，修改当前主图用 edit（需要支持参考图的模型），重做用 regenerate。' },
    resultPolicy,
    regenerate: { type: 'boolean', description: '明确重做时开启，默认替换主图并保留旧图。' },
  } as const
  ctx.huaTools.register(defineHuaTool({
    name: 'estimate_asset_images', description: '用 generate_asset_images 的相同参数只读核价，去重并列出跳过项。',
    parameters,
    hua: { sideEffect: 'read', kind: 'instant', requires: ['canvas', 'story-assets'], produces: [] },
    output: { schema: { type: 'string' }, render: (_args, value) => huaToolText(value) },
    async execute(args, exec) {
      const { input, estimate } = await quote(ctx, args, exec)
      const items = input.items.map(item => ({ ref: item.ref, ...generationDetails(ctx.generation, item.validated) }))
      return JSON.stringify({
        items, count: items.reduce((total, item) => total + item.count, 0), skipped: input.skipped,
        source: input.source, differences: input.differences, estimate: { amount: estimate.amount, currency: estimate.currency },
      })
    },
  }))
  const tool = defineHuaTool({
    name: 'generate_asset_images',
    description: '为一个或多个已选用的角色、场景或道具生成参考图，自动结合描述、画面风格和补充要求。每项自动放到画布并关联资产，立即返回逐项节点和任务 ID，后台通知报告关联的图片引用。只在用户要求生成时调用，部分失败时只重试失败项，默认跳过已有图片或进行中的状态。',
    parameters,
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
        const targets = approvalTargets(ctx.canvas, ctx.canvas.read(approved.input.canvasId), [], items.map(item =>
          `${purposes[item.request.resultPolicy]} · ${item.label}`.slice(0, 200)))
        const nodes = targets.nodes.map((node, index) => {
          const item = items[index]
          if (!item) throw changed()
          const original = item.draft.media[0]
          return { ...node, settings: generationDetails(ctx.generation, item.validated),
            ...(original && { thumbnail: { mediaId: original.mediaObjectId, video: false } }) }
        })
        return Promise.resolve({
          targets: { ...targets, nodes },
          canvasId: approved.input.canvasId, target: `生成 ${items.length} 张资产图（${purposes[items[0]?.request.resultPolicy ?? 'primary']}）：${items.map(item => item.label).join('、')}`, quotaSource: source, model,
          snapshot: createHash('sha256').update(JSON.stringify(approved.input)).digest('hex'),
        })
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: {
        summary: text, results: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
          ref: text, nodeId: text, taskId: { type: 'string' }, jobId: { type: 'string' }, imageRef: { type: 'string' }, status: text, detail: text,
        } } },
      } },
      render: (_args, value) => huaToolText(value.summary),
    },
    execute(args, exec) {
      const approved = quotes.get(exec)
      quotes.delete(exec)
      if (!approved || !isDeepStrictEqual(approved.input, plan(ctx, args, exec))) throw changed()
      exec.signal.throwIfAborted()
      const { items, canvasId, sessionId, callId, skipped } = approved.input
      const { created } = ctx.canvas.apply(canvasId, items.map(({ title, draft, params, variant }, index) => ({
        op: 'add_node', tempId: `image-${index}`,
        node: {
          nodeType: 'image_generation', assetVariantId: variant.id, model: draft.model, params,
          title: title.slice(0, 200), prompt: draft.params.prompt,
          ...(draft.media.length && { mediaSlots: { inputImages: draft.media.map(({ mediaObjectId }, order) => ({
            id: newSlotItemId(), order, required: true, source: { type: 'media_object' as const, mediaObjectId },
          })) } }),
        },
      })), { author: 'agent', sessionId, callId })
      const results = items.map((item, index) => {
        exec.signal.throwIfAborted()
        const nodeId = created[`image-${index}`]
        if (!nodeId) throw changed()
        if (!stillPlanned(ctx, args, exec, approved, item)) {
          return { ref: item.ref, nodeId, status: 'failed', detail: '未提交，请核对资产和生成参数后重新报价' }
        }
        exec.signal.throwIfAborted()
        let task: GenTask
        try {
          task = submit(ctx, approved, item, index, nodeId)
        } catch (error) {
          ctx.logger('hua-tool-assets').warn('请核对资产图生成任务', { nodeId, error })
          return { ref: item.ref, nodeId, status: 'unknown', detail: '提交结果待核实，勿自动重试' }
        }
        let jobId
        try {
          jobId = ctx.genTasks.attachJob(task.id, sessionId)
        } catch (error) {
          ctx.logger('hua-tool-assets').warn('任务已提交，未能关联后台作业', { taskId: task.id, error })
        }
        const current = ctx.genTasks.get(task.id) ?? task
        return { ...describe(ctx, current, item.ref), taskId: task.id, ...(jobId && { jobId }) }
      })
      const summary = [...approved.input.differences, ...skipped, ...results.map(row =>
        `${row.ref}：${row.detail}，节点 ${row.nodeId}${'taskId' in row ? '，任务 ' + row.taskId : ''}`)].join('\n')
      return Promise.resolve({ summary, results })
    },
  })
  ctx.effect(() => ctx.huaTools.register(tool), tool.name)
}
