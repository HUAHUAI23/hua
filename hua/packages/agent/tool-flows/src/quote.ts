/** 在同一画布版本上汇总每个可执行节点的报价，审批前不派生媒体。 */
import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import { ToolArgsError, type ToolExecution } from '@deepseek-ai/dsh-tools'
import { assistantGeneration, generationDetails, approvalTargets, budgetedGeneration, generationQuote } from '@hua/agent-kit'
import { CanvasError, missingRunInputs, type CanvasSnapshot } from '@hua/canvas'
import type {} from '@hua/connections'
import type { CanvasNode } from '@hua/contracts'
import { FlowError, resolveNodeQuoteInput } from '@hua/flows'
import { CloudQuoteError, GenerationError, InputMediaError, quoteStillValid, quoteTerms, type CloudQuoteTerms, type CostEstimate } from '@hua/generation'
import { Big } from 'big.js'
import { planRun, type RunArgs } from './plan.ts'

class InputError extends ToolArgsError {
  constructor(override readonly code: string, guidance: string) {
    super([guidance])
  }
}

/** 从调用会话确定画布，不允许模型指定其他画布。 */
export function binding(ctx: Context, exec: ToolExecution) {
  if (!exec.agent) throw new InputError('HUA_CANVAS_AGENT_REQUIRED', '请在对话中调用。')
  const sessionId = exec.agent.session.id
  const canvasId = ctx.canvasSelection.current(ctx.canvas, exec.agent.session)
  if (!canvasId) throw new InputError('HUA_CANVAS_NOT_FOUND', '请先选择有生成目标的画布。')
  return { sessionId, canvasId }
}

function resolveInput(ctx: Context, snapshot: CanvasSnapshot, id: CanvasNode['id'], inputs: readonly CanvasNode['id'][], kind: 'image' | 'video') {
  try {
    return resolveNodeQuoteInput(ctx, snapshot, id, inputs)
  } catch (error) {
    if (error instanceof GenerationError && error.code === 'HUA_GEN_CONNECTION_MISSING') {
      throw new InputError(error.code, `${kind} 模型连接不可用，请用户检查连接或重新选择模型。`)
    }
    throw error
  }
}

async function price(ctx: Context, snapshot: CanvasSnapshot, { id, data }: CanvasNode, inputs: readonly CanvasNode['id'][], exec: ToolExecution) {
  if (!('mediaView' in data) || !data.model || !data.prompt.trim()) {
    throw new InputError('HUA_FLOW_TARGET_INVALID', '请选择已设置模型和提示词的生图或视频节点。')
  }
  const kind = data.nodeType === 'image_generation' ? 'image' : 'video'
  const { source, draft, continuation } = resolveInput(ctx, snapshot, id, inputs, kind)
  const task = ctx.generation.validate(draft)
  if (task.kind !== kind) throw new FlowError('HUA_FLOW_INPUT_UNSUPPORTED')
  const estimate = await generationQuote(exec, ctx.generation, task, source)
  const displaySpec = estimate.direct ? undefined : estimate.spec ?? ctx.generation.priceSpec(task)
  if (!Number.isFinite(estimate.amount) || estimate.amount < 0 || !estimate.currency.trim()) {
    throw new InputError('HUA_FLOW_ESTIMATE_INVALID', '无法确认节点费用，请检查模型报价。')
  }
  return {
    id, settings: generationDetails(ctx.generation, task), model: ctx.generation.spec(data.model).displayName, draft, ...(continuation && { continuation }), params: task.params,
    config: task.config, source, estimate, ...(displaySpec && { displaySpec }),
  }
}

// 整组报价以最早过期的一项为准。询价途中换号或换环境时，不能把两种条件合成一次审批；不同规格成员按各自规则绑定价格版本。
function cloudTerms(estimates: readonly CostEstimate[]): CloudQuoteTerms | undefined {
  const terms = estimates.flatMap(({ cloud }) => cloud ? [cloud] : [])
  const [first] = terms
  if (!first) return undefined
  const { accountId, environment } = first
  if (terms.length !== estimates.length || terms.some(item => item.accountId !== accountId || item.environment !== environment)) {
    throw new InputError('HUA_FLOW_ESTIMATE_MIXED', '询价期间账号或环境已变化，请重新估价。')
  }
  const priceVersion = [...new Set(terms.map(item => item.priceVersion))].join('、')
  return { accountId, environment, priceVersion, expiresAt: Math.min(...terms.map(item => item.expiresAt)) }
}

/** 整组包含各级子组的生成节点，单节点运行只计这一个。缺上游结果时在审批前指出节点。 */
export async function quote(ctx: Context, args: RunArgs, exec: ToolExecution) {
  try {
    const scope = binding(ctx, exec)
    const saved = ctx.canvas.read(scope.canvasId)
    const downstream = exec.name === 'run_downstream' || (exec.name === 'estimate_generation' && args.downstream === true)
    const { target, plan } = planRun(saved, args, downstream)
    const { snapshot, differences } = assistantGeneration(ctx.generation, saved, new Set(plan.map(item => item.node.id)), args.userOverride)
    const resolved = new Map(snapshot.nodes.map(node => [node.id, node]))
    const id = 'nodeId' in target ? target.nodeId : target.groupId
    const missing = missingRunInputs(snapshot.nodes, snapshot.edges, plan.map(({ node }) => node.id))
    if (missing.length) {
      const names = missing.map(({ id, data }) => `「${data.title}」（${id}）`).join('、')
      throw new InputError('HUA_FLOW_NO_OUTPUT', `请先完成本次运行之外的上游节点：${names}。`)
    }
    const items = await Promise.all(plan.map(async ({ node, inputs }) => ({
      ...await price(ctx, snapshot, resolved.get(node.id) ?? node, inputs, exec), inputs,
    })))
    exec.signal.throwIfAborted()
    const first = items[0]
    if (!first) throw new FlowError('HUA_FLOW_TARGET_INVALID')
    const { source, estimate: { direct, currency } } = first
    const mixed = items.some(item => item.estimate.currency !== currency)
    let total = new Big(0)
    for (const item of items) {
      if (item.source !== source || (mixed && (!direct || budgetedGeneration(exec)))) {
        throw new InputError('HUA_FLOW_ESTIMATE_MIXED', '一次审批只支持一种币种和额度来源，请按币种和来源分组运行。')
      }
      total = total.plus(item.estimate.amount)
    }
    const cloud = cloudTerms(items.map(item => item.estimate))
    const estimate: CostEstimate = items.length === 1 ? first.estimate
      : {
        ...(direct && { direct: true }),
        amount: mixed ? 0 : total.toNumber(), currency: mixed ? 'UNPRICED' : currency,
        metrics: { nodes: items.length }, ...(cloud && { cloud }),
      }
    const targets = approvalTargets(ctx.canvas, snapshot, items)
    return { ...scope, seq: snapshot.seq, target, id, targets, source, items, estimate, differences }
  } catch (error) {
    if (error instanceof CloudQuoteError || error instanceof InputMediaError) throw new InputError(error.code, error.message)
    if (error instanceof GenerationError && error.code === 'HUA_GEN_CONNECTION_MISSING') {
      throw new InputError(error.code, '模型连接不可用，请用户恢复连接或选择其他模型。')
    }
    if (error instanceof CanvasError || error instanceof FlowError || error instanceof GenerationError) {
      throw new InputError(error.code, '请用 canvas_read 检查目标、组内生成节点、模型、参数和上游输出。')
    }
    throw error
  }
}

/** 一次调用获批时的输入和逐项估价。 */
export type Quote = Awaited<ReturnType<typeof quote>>

/**
 * 审批绑定的完整输入。云端金额上限由 {@link sameQuote} 逐项核对。
 * @param quoted - 一次报价。
 * @returns 不随云端报价刷新或降价而变化的输入快照。
 */
export function quoteSnapshot(quoted: Quote) {
  return {
    ...quoted, estimate: quoteTerms(quoted.estimate),
    items: quoted.items.map(item => ({ ...item, estimate: quoteTerms(item.estimate) })),
  }
}

/**
 * @param approved - 用户批准的报价。
 * @param current - 提交前重新取得的报价。
 * @returns 输入和计价条件一致，每个成员的新报价均在获批金额内。
 */
export function sameQuote(approved: Quote, current: Quote): boolean {
  return quoteStillValid(approved.estimate, current.estimate)
    && isDeepStrictEqual(quoteSnapshot(approved), quoteSnapshot(current))
    && approved.items.every((item, index) => {
      const currentItem = current.items[index]
      return currentItem !== undefined && quoteStillValid(item.estimate, currentItem.estimate)
    })
}

/**
 * 按参数合并各节点影响价格的规格，供审批摘要显示。
 * @param quoted - 一次报价。
 * @returns 每个参数的全部取值，没有声明规格的模型时为空。
 */
export function quoteSpec(quoted: Quote): Readonly<Record<string, string>> | undefined {
  const values = new Map<string, Set<string>>()
  for (const { displaySpec } of quoted.items) {
    for (const [name, value] of Object.entries(displaySpec ?? {})) values.set(name, (values.get(name) ?? new Set()).add(value))
  }
  return values.size ? Object.fromEntries([...values].map(([name, options]) => [name, [...options].join('、')])) : undefined
}
