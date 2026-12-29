/** 一次 job 共用一份调用预算。模型只交付待校验的原文，预览不进入候选。 */
import type { Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { BlockAssembler } from '@deepseek-ai/dsh-llm'
import type { TokenUsage } from '@deepseek-ai/dsh-llm/types'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import type { CostEstimate } from '@hua/generation'
import { ChainError } from './errors.ts'
import { classifyChainFailure, classifyLlmFailure } from './failure.ts'
import { prepareChainRepair, type ChainContext } from './input.ts'
import { routeWritingModules } from './writing/screenplay/modules.ts'
import { reviewSources } from './production/review/evidence.ts'
import { checkChainApproval, checkChainTokens, type ChainLimits, type ChainPricing, type ChainQuote, type ChainSpendPolicy } from './quote.ts'
import { callLoggedChainModel, type ChainInputSnapshot, type ChainModelRequest } from './replay.ts'
import type { PendingCall } from './stored-input.ts'
import type { ChainRunId } from './requests.ts'

/** 单次实际派发，供 Host 传给 @hua/usage 的 recordUsage。 */
export interface ChainCallUsage {
  readonly callRef: string
  readonly operation: 'llm'
  readonly sessionId: SessionId
  readonly source: 'cloud' | 'byok'
  readonly modelKey: string
  readonly currency?: string
  readonly metric: 'token'
  readonly quantity: number
  readonly costRef?: number
  readonly latencyMs: number
  readonly outcome: 'succeeded' | 'failed' | 'cancelled' | 'unknown'
}

/** 仅供 Host 注入，预览按工作项和尝试隔离。 */
export type ChainModelBinding = ({
  readonly quote: ChainQuote
  readonly policy: ChainSpendPolicy
  readonly conversation?: false
} | {
  readonly quote: Pick<ChainQuote, 'input' | 'units' | 'limits'> & { readonly price?: ChainQuote['price'] }
  readonly policy: ChainPricing & { checkRoute(): void }
  readonly conversation: true
}) & {
  readonly ctx: Pick<Context, 'llm' | 'sessions'>
  readonly session: Session
  readonly source?: ChainCallUsage['source']
  readonly recordUsage: (usage: ChainCallUsage) => void
  readonly preview?: (event: ChainPreviewEvent) => void
}

/** 单个工作项的模型调用过程，只在内存中转发。挑选写作模块的调用不通知，attempt 大于 1 表示正在修正。 */
export type ChainPreviewEvent = {
  readonly runId: ChainRunId
  readonly unit: number
  readonly attempt: number
} & (
  /** 请求已发出，或模型已正常结束、正文交给检查。 */
  | { readonly kind: 'request' | 'received' }
  | { readonly kind: 'text' | 'thinking'; readonly delta: string }
)

interface Response {
  readonly input: ChainInputSnapshot
  readonly text: string
}

function counters(usage: TokenUsage) {
  const { inputTokens, outputTokens, cacheReadTokens = 0, cacheWriteTokens = 0, reasoningTokens = 0 } = usage
  const metrics = { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens }
  if (Object.values(metrics).some(n => !Number.isSafeInteger(n) || n < 0)) {
    throw new ChainError('HUA_CHAIN_OUTCOME_UNKNOWN')
  }
  return metrics
}

function amount(quote: ChainModelBinding['quote'], usage: ReturnType<typeof counters>): number | undefined {
  const { price } = quote
  if (!price) return undefined
  return (usage.inputTokens * price.input + usage.outputTokens * price.output
    + usage.cacheReadTokens * price.cacheRead + usage.cacheWriteTokens * price.cacheWrite) / 1e6
}

/** 同一工作项只有上次正常结束后才能发起修复，失败或未知结果不自动重发。 */
export class ChainModelStream {
  readonly #responses = new Map<number, Response | undefined>()
  readonly #pending = new Map<number, PendingCall>()
  readonly #metrics = { calls: 0, unknownCalls: 0, ...counters({ inputTokens: 0, outputTokens: 0 }) }
  #attempt = 1
  #blocked?: ChainError

  constructor(
    private readonly binding: ChainModelBinding,
    private readonly runId: ChainRunId,
    private readonly signal: AbortSignal,
    private readonly progress: (usage: CostEstimate, attempt: number) => void,
  ) {}

  /** @returns 报价冻结的修复与 token 硬上限。 */
  get limits(): ChainLimits {
    return this.binding.quote.limits
  }

  /**
   * @param unit - 报价中从零开始的工作项序号。
   * @returns 报价时冻结的该工作项只读上下文。
   */
  context(unit: number): ChainContext {
    const item = this.binding.quote.units[unit]
    if (!item) throw new ChainError('HUA_CHAIN_INVALID_INPUT')
    return item.context
  }

  /** @returns 所有实际派发的累计用量，不把未知用量当成已确认的零费用。 */
  get usage(): CostEstimate {
    const { quote } = this.binding
    return {
      currency: quote.price?.currency ?? 'unknown', amount: amount(quote, this.#metrics) ?? 0,
      metrics: { ...this.#metrics, ...(!quote.price && { unpriced: 1 }) },
    }
  }

  /** @returns 已收到用量但还未确认写账的各工作项最新快照。 */
  get pending(): readonly PendingCall[] {
    return [...this.#pending.values()]
  }

  /** 成功结算前关闭调用入口，拒绝把尚未结束的流作为候选。 */
  complete(): void {
    if (this.#blocked) throw this.#blocked
    for (const [unit, { chain, context }] of this.binding.quote.units.entries()) {
      if (this.#responses.get(unit)) continue
      // 仅没有可对照材料且从未派发的审阅项允许由 Host 直接报告未知。
      if (chain === 'review' && context.review && !reviewSources(context.review).length && !this.#responses.has(unit)) continue
      throw new ChainError('HUA_CHAIN_OUTPUT_INVALID')
    }
    this.#blocked = new ChainError('HUA_CHAIN_INTERRUPTED')
  }

  /**
   * @param unit - 报价中从零开始的工作项序号。
   * @param diagnostic - 仅修复时提供的定位和修复要求。
   * @returns 正常结束的可见原文，仍须由链执行器校验。
   */
  async streamChainText(unit: number, diagnostic?: string): Promise<string> {
    const { quote, session, policy } = this.binding
    const initial = quote.units[unit]
    if (!initial) throw new ChainError('HUA_CHAIN_INVALID_INPUT')
    this.signal.throwIfAborted()
    const previous = this.#responses.get(unit)
    if (this.#responses.has(unit) && !previous) throw new ChainError('HUA_CHAIN_KEY_CONFLICT')
    let input: ChainInputSnapshot
    if (previous) {
      if (!diagnostic?.trim()) throw new ChainError('HUA_CHAIN_INVALID_INPUT')
      if (previous.input.attempt > quote.limits.maxRepairs) throw new ChainError('HUA_CHAIN_BUDGET_EXCEEDED')
      input = prepareChainRepair(previous.input, previous.text, diagnostic)
    } else {
      if (diagnostic !== undefined) throw new ChainError('HUA_CHAIN_INVALID_INPUT')
      input = { ...initial, runId: this.runId }
    }
    this.#responses.set(unit, undefined)
    const send = (snapshot: ChainInputSnapshot, routing = false) => {
      checkChainTokens(policy, snapshot.request, quote.limits)
      this.#check()
      // 路由独占正文工作项之后的用量编号，不消耗正文修复次数。
      return callLoggedChainModel(session, this.binding.ctx.sessions, snapshot, this.signal,
        (request, signal) => this.#consume(routing ? quote.units.length : unit, snapshot.attempt, request, signal))
    }
    const { request } = quote.input
    if (!previous && request.chain === 'screenplay' && request.intent.step?.mayActivate.length) {
      input = await routeWritingModules(input, request, snapshot => send(snapshot, true))
    }
    const text = await send(input)
    this.signal.throwIfAborted()
    this.#responses.set(unit, { input, text })
    return text
  }

  async #consume(unit: number, attempt: number, request: ChainModelRequest, signal: AbortSignal): Promise<string> {
    const { quote, session, ctx } = this.binding
    this.#check()
    const assembler = new BlockAssembler()
    const started = Date.now()
    const source = this.binding.source ?? (request.provider.startsWith('cloud/') ? 'cloud' : 'byok')
    const modelKey = `${request.provider}/${request.model}`
    this.#attempt = Math.max(this.#attempt, attempt)
    this.#metrics.calls++
    this.#metrics.unknownCalls++
    let known: ReturnType<typeof counters> | undefined
    const { preview } = this.binding
    const notify = (event: { kind: 'request' | 'received' } | { kind: 'text' | 'thinking'; delta: string }) => {
      if (unit < quote.units.length) preview?.({ runId: this.runId, unit, attempt, ...event })
    }
    let finished = false
    let outcome: ChainCallUsage['outcome'] = 'unknown'
    try {
      const stream = ctx.llm.stream({ ...request, signal })
      this.progress(this.usage, this.#attempt)
      signal.throwIfAborted()
      notify({ kind: 'request' })
      for await (const chunk of stream) {
        signal.throwIfAborted()
        assembler.push(chunk)
        if (chunk.type === 'text-delta') notify({ kind: 'text', delta: chunk.text })
        else if (chunk.type === 'reasoning-delta') notify({ kind: 'thinking', delta: chunk.text })
        if (chunk.type === 'usage') {
          // 同一流的用量是截至当前的快照，后一次替代前一次。
          const next = counters(chunk.usage)
          if (!known) this.#metrics.unknownCalls--
          for (const key of Object.keys(next) as (keyof typeof next)[]) {
            this.#metrics[key] += next[key] - (known?.[key] ?? 0)
          }
          known = next
          const createdAt = Date.now()
          this.#pending.set(unit, {
            unit, attempt, source, modelKey, createdAt, latencyMs: createdAt - started,
            quantity: next.inputTokens + next.outputTokens + next.cacheReadTokens + next.cacheWriteTokens,
            ...(quote.price && { costRef: amount(quote, next) }),
          })
          if (next.inputTokens + next.cacheReadTokens + next.cacheWriteTokens > quote.limits.maxInputTokens
            || next.outputTokens > quote.limits.maxTokens) this.#blocked = new ChainError('HUA_CHAIN_BUDGET_EXCEEDED')
          this.progress(this.usage, this.#attempt)
        }
        if (chunk.type === 'finish') {
          finished = true
          break
        }
      }
      signal.throwIfAborted()
      if (!finished || !known) {
        const diagnostics = finished && (assembler.finish.kind === 'error' || assembler.finish.kind === 'aborted')
          ? classifyLlmFailure(assembler.finish.failure).diagnostics
          : []
        throw new ChainError('HUA_CHAIN_OUTCOME_UNKNOWN', { diagnostics })
      }
      if (this.#blocked) throw this.#blocked
      switch (assembler.finish.kind) {
        case 'stop':
          outcome = 'succeeded'
          notify({ kind: 'received' })
          return assembler.blocks().map(block => block.type === 'text' ? block.text : '').join('')
        case 'aborted':
          outcome = 'cancelled'
          throw new ChainError('HUA_CHAIN_INTERRUPTED', {
            diagnostics: classifyLlmFailure(assembler.finish.failure).diagnostics,
          })
        case 'error': {
          const classified = classifyLlmFailure(assembler.finish.failure)
          outcome = classified.code === 'HUA_CHAIN_OUTCOME_UNKNOWN' ? 'unknown'
            : classified.code === 'HUA_CHAIN_INTERRUPTED' ? 'cancelled' : 'failed'
          throw new ChainError(classified.code, { diagnostics: classified.diagnostics })
        }
        case 'max-tokens':
          outcome = 'failed'
          throw new ChainError('HUA_CHAIN_OUTPUT_INVALID', {
            diagnostics: [{ code: 'STREAM_TRUNCATED', message: '模型输出达到上限被截断，无法作为完整结果。' }],
          })
        case 'tool-calls':
          outcome = 'failed'
          throw new ChainError('HUA_CHAIN_OUTPUT_INVALID', {
            diagnostics: [{ code: 'UNEXPECTED_TOOL_CALL', message: '单链输出不允许发起工具调用。' }],
          })
        default:
          // 未知结束类型均不能作为完整文本。
          outcome = 'failed'
          throw new ChainError('HUA_CHAIN_OUTPUT_INVALID')
      }
    } catch (error) {
      if (signal.aborted) {
        outcome = 'cancelled'
        throw error
      }
      if (error instanceof ChainError) throw error
      if (!known) {
        const diagnostics = error instanceof HarnessError
          ? classifyLlmFailure({ code: error.code }).diagnostics
          : []
        throw new ChainError('HUA_CHAIN_OUTCOME_UNKNOWN', { cause: error, diagnostics })
      }
      const classified = classifyChainFailure(error, signal)
      outcome = classified.status === 'unknown' ? 'unknown'
        : classified.status === 'interrupted' ? 'cancelled' : 'failed'
      throw new ChainError(classified.errorCode ?? 'HUA_CHAIN_OUTCOME_UNKNOWN', {
        cause: error, diagnostics: classified.diagnostics,
      })
    } finally {
      if (!known) this.#blocked = new ChainError('HUA_CHAIN_OUTCOME_UNKNOWN')
      const pending = this.#pending.get(unit)
      this.binding.recordUsage({
        callRef: `chain:${this.runId}:${unit}:${attempt}`, operation: 'llm', sessionId: session.id,
        source, modelKey, metric: 'token', ...(quote.price && { currency: quote.price.currency }),
        quantity: pending?.quantity ?? 0, ...(pending?.costRef !== undefined && { costRef: pending.costRef }),
        latencyMs: Date.now() - started, outcome: signal.aborted ? 'cancelled' : outcome,
      })
      this.#pending.delete(unit)
    }
  }

  #check(): void {
    if (this.#blocked) throw this.#blocked
    if (this.binding.conversation) this.binding.policy.checkRoute()
    else checkChainApproval(this.binding.quote, this.binding.policy)
    this.signal.throwIfAborted()
  }
}
