/** Host 单链 job。SQLite 持有进度和终态，Session job 只负责执行与通知。 */
import { isDeepStrictEqual } from 'node:util'
import { writingProtocols } from './writing/screenplay/modules.ts'
import { checkChainApproval, estimateChainRun, verifyChainQuote } from './quote.ts'
import { ChainModelStream, type ChainModelBinding } from './stream.ts'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { JobHandle, JobOutcome, JobToolCall } from '@deepseek-ai/dsh-jobs'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { formatChatModelKey } from '@hua/connections'
import type { ChainDefinition } from './contract.ts'
import { ChainError, type ChainErrorCode } from './errors.ts'
import { writingReason, writingReasons } from './writing/reasons.ts'
import { classifyChainFailure } from './failure.ts'
import { chainDefinitions, type ChainExecution, type ChainRegistry } from './registry.ts'
import type { ChainRunId, ChainScope } from './requests.ts'
import type { ChainCompletion, ChainOutcome, ChainRun } from './results.ts'
import type { ChainStore, StoredChainRun } from './store.ts'
import { requestHash, type ChainInput } from './stored-input.ts'

declare module '@deepseek-ai/dsh-jobs' {
  interface JobKindMap { 'hua-chain': 'hua-chain' }
}

/** 由已完成授权、报价和审批的 Host provider 传入，不接受 Remote 提供的绑定。 */
export interface ChainJobBinding {
  readonly sessionId: SessionId
  readonly owner?: Agent
  readonly toolCall?: JobToolCall
  readonly registry: ChainRegistry
  readonly currency: string
  readonly compilerVersion?: string
  readonly model?: ChainModelBinding
}

/** 按域转发的刷新提示，阶段、计数与尝试次数均可用 get 补读。 */
export interface ChainProgressEvent {
  readonly runId: ChainRunId
  readonly scope: ChainScope
  readonly seq: number
  readonly stage: ChainRun['stage']
  readonly completed: number
  readonly total: number
  readonly attempt: number
}

/** 通知不携带模型输出或用户输入。 */
export interface ChainSettledEvent {
  readonly runId: ChainRunId
  readonly scope: ChainScope
  readonly seq: number
  readonly state: ChainCompletion['status']
  readonly resultKind?: ChainDefinition['resultKind']
  readonly errorCode?: ChainErrorCode
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 仅供已复核请求与资源权限的 Host provider 使用。 */
    chainJobs: ChainJobs
  }
  interface Events {
    /**
     * 运行已登记或进度已提交。
     * @mode emit
     * @param event - 已提交的进度。
     */
    'hua/chains/progress'(event: ChainProgressEvent): void
    /**
     * 运行已提交首个终态。
     * @mode emit
     * @param event - 终态和查询标识。
     */
    'hua/chains/settled'(event: ChainSettledEvent): void
  }
}

interface ActiveJob {
  readonly controller: AbortController
  readonly finish: (outcome: JobOutcome) => void
}

function jobOutcome({ id, status, application }: ChainRun, result?: ChainCompletion | 'cancelled' | 'interrupted'): JobOutcome {
  if (application === 'playbook' && typeof result === 'object' && 'errorCode' in result && status === result.status) {
    const reason = writingReason(result.errorCode, result.diagnostics.at(-1)?.code)
    return { status: 'failed', detail: reason + ' ' + writingReasons[reason] }
  }
  return {
    status: status === 'succeeded' ? 'completed' : status === 'cancelled' ? 'killed' : 'failed',
    detail: `${id} ${status}`,
  }
}

/** Host 独占的执行服务。调用方按请求和作用域复核访问权限。 */
export class ChainJobs {
  readonly #active = new Map<ChainRunId, ActiveJob>()
  readonly #store: ChainStore
  #disposed = false

  constructor(private readonly ctx: Context) {
    this.#store = ctx.chainStore
    for (const id of this.#store.unfinished()) this.#stop(id, 'interrupted')
  }

  /** @returns 指定运行当前的已提交进度。 */
  get(id: ChainRunId): ChainRun {
    return this.#store.get(id).run
  }

  /** @returns 按域和键补读的原运行。 */
  findByKey(scope: ChainScope, key: string): ChainRun | undefined {
    return this.#store.findByKey(scope, key)?.run
  }

  /** @returns 持久终态与回执，运行中为 undefined。 */
  outcome(id: ChainRunId): ChainOutcome | undefined {
    return this.#store.outcome(id)
  }

  /** 取消先提交终态，再中止流及等待中的工作项。 */
  cancel(id: ChainRunId): ChainRun {
    return this.#stop(id, 'cancelled')
  }

  /** 只在 Host 服务释放时停止执行，面板关闭不释放服务。 */
  dispose(): void {
    this.#disposed = true
    const failures = []
    for (const id of this.#active.keys()) {
      try {
        this.#stop(id, 'interrupted')
      } catch (error) {
        failures.push(error)
      }
    }
    if (failures.length) throw new AggregateError(failures, '部分链中断状态无法确认')
  }

  /**
   * @param input - 已获批准的冻结请求与发起人。
   * @param binding - 所属会话、报价币种与链注册表。
   * @returns 原运行或新登记的运行，派发中断时可凭原键查询。
   */
  run(input: ChainInput, binding: ChainJobBinding): ChainRun {
    const { request, initiator } = input
    const { owner, sessionId, toolCall, registry, currency } = binding
    if (this.#disposed) throw new ChainError('HUA_CHAIN_INTERRUPTED')
    if ((owner && owner.id !== sessionId) || (initiator.author === 'agent' && initiator.sessionId !== sessionId)
      || (toolCall && (initiator.author !== 'agent' || initiator.callId !== toolCall.callId))) {
      throw new ChainError('HUA_CHAIN_FORBIDDEN')
    }
    const prior = this.#store.findByKey(request.scope, request.idempotencyKey)
    if (prior) {
      if (requestHash(prior) !== requestHash(input)) throw new ChainError('HUA_CHAIN_KEY_CONFLICT')
      return prior.run
    }
    const module = registry.resolve(request.chain, request.locale)
    if (request.chain === 'shots_compile' && !binding.compilerVersion?.trim()) throw new ChainError('HUA_CHAIN_INVALID_INPUT')
    const approved = binding.model && { ...binding.model }
    if (approved) {
      const { session, quote } = approved
      if (approved.conversation) approved.policy.checkRoute()
      else {
        verifyChainQuote(approved.quote)
        checkChainApproval(approved.quote, approved.policy)
      }
      if (session.id !== sessionId || (owner && owner.session !== session)) throw new ChainError('HUA_CHAIN_FORBIDDEN')
      if (session.id !== quote.units[0].request.sessionId || currency !== (quote.price?.currency ?? 'unknown')
        || !isDeepStrictEqual(input, quote.input) || !isDeepStrictEqual(writingProtocols(request, module.protocols), quote.units[0].prompt.protocols)) {
        throw new ChainError('HUA_CHAIN_APPROVAL_REQUIRED')
      }
    }
    const dispatch = { ...binding, ...(approved && { model: approved }) }
    const amount = approved && this.#reservation(approved)
    const entry = this.#store.reserve(approved?.quote.input ?? input, sessionId, currency, amount)
    if (!entry.created) return entry.run
    this.#notifyProgress(entry.run)
    return this.#dispatch(entry.run.id, module, dispatch)
  }

  /** 与登记运行同步完成，后续调用才能看到尚未结算的预留。 */
  #reservation(binding: ChainModelBinding): number | undefined {
    if (!binding.conversation) return binding.quote.estimate.amount
    const policy = this.ctx.get('huaPolicy')
    if (!policy?.hasSessionBudget()) return

    const { quote, session } = binding
    if (!quote.price) {
      const { provider, model } = quote.units[0].request
      throw new ChainError('HUA_CHAIN_ESTIMATE_UNAVAILABLE', { model: formatChatModelKey(provider, model), priceMissing: true })
    }
    const ceiling = estimateChainRun(quote.input.request, quote.limits, quote.price)
    const decision = policy.evaluate(session, 'chain_run', ceiling)
    if (decision.kind === 'deny_budget') {
      throw new HarnessError('会话剩余预算不足，本次创作未启动。请询问用户是否调整会话预算，勿自动重试。', decision.code)
    }
    return ceiling.amount
  }

  #dispatch(id: ChainRunId, module: ReturnType<ChainRegistry['resolve']>, binding: ChainJobBinding): ChainRun {
    const { sessionId, toolCall } = binding
    // 登记通知的同步订阅者可能已取消。
    const registered = this.get(id)
    if (registered.status !== 'running') return registered
    if (this.#disposed) return this.#stop(id, 'interrupted')
    try {
      this.ctx.jobs.start({
        kind: 'hua-chain', owner: sessionId, label: `${registered.chain} ${id}`, ...(toolCall && { toolCall }),
        run: handle => {
          const attached = this.#store.attachJob(id, handle.id)
          const controller = new AbortController()
          const { promise: done, resolve } = Promise.withResolvers<JobOutcome>()
          this.#active.set(id, { controller, finish: resolve })
          // jobs.start 同步提交注册后才允许执行器调用模型。
          queueMicrotask(() => {
            if (!this.#active.has(id)) return
            void this.#execute(attached, handle, module, binding, controller.signal).catch(() => {
              this.#release(id, { status: 'failed', detail: 'HUA_CHAIN_OUTCOME_UNKNOWN' })
              this.ctx.logger('hua-chains').warn('链终态无法确认，请核对本机记录', { id })
            })
          })
          return {
            done,
            cancel: reason => {
              if (!this.#active.has(id)) return
              const teardown = reason === 'owner disposed' || reason === 'jobs service disposed'
              this.#stop(id, teardown ? 'interrupted' : 'cancelled')
            },
          }
        },
      })
    } catch (cause) {
      this.ctx.logger('hua-chains').warn('链 job 派发中断', { id, cause })
      return this.#stop(id, 'interrupted')
    }
    return this.get(id)
  }

  async #execute(
    entry: StoredChainRun, handle: JobHandle, module: ReturnType<ChainRegistry['resolve']>,
    binding: ChainJobBinding, signal: AbortSignal,
  ): Promise<void> {
    const id = entry.run.id
    let current = entry
    const model: ChainModelStream | undefined = binding.model && new ChainModelStream(
      binding.model, id, signal, (usage, attempt) => {
        progress(current.run.progress.completed, usage, attempt)
      },
    )
    const progress: ChainExecution['progress'] = (completed, usage, attempt = current.run.attempt) => {
      if (!this.#active.has(id) || completed < current.run.progress.completed || attempt < current.run.attempt) return
      const next = this.#store.progress(id, completed, model?.usage ?? usage, attempt, model?.pending)
      if (next.run.status !== 'running') {
        this.#release(id, jobOutcome(next.run))
        return
      }
      if (next.seq <= current.seq) return
      current = next
      this.#notifyProgress(next.run)
      if (!signal.aborted) handle.updateProgress(`${next.run.stage} ${completed}/${next.run.progress.total}`)
    }
    let result: ChainCompletion | undefined
    try {
      progress(0, entry.usage, 1)
      if (!this.#active.has(id)) return
      result = await module.execute(entry.request, {
        runId: id, signal, protocols: module.protocols, progress,
        ...(binding.compilerVersion && { compilerVersion: binding.compilerVersion }),
        ...(model && { model }), ...(binding.owner && { owner: binding.owner }),
      })
      if (!this.#active.has(id)) return
      if (result.status === 'succeeded') model?.complete()
      this.#settle(id, model ? { ...result, usage: model.usage } : result, binding.compilerVersion)
    } catch (error) {
      if (!this.#active.has(id)) return
      const classified = classifyChainFailure(error, signal)
      const usage = model?.usage ?? result?.usage ?? current.usage
      if (classified.status === 'cancelled') {
        this.#settle(id, { status: 'cancelled', usage, diagnostics: classified.diagnostics })
      } else {
        this.#settle(id, {
          status: classified.status, errorCode: classified.errorCode, usage, diagnostics: classified.diagnostics,
        })
      }
    }
  }

  #notifyProgress({ id, scope, seq, stage, progress, attempt }: ChainRun): void {
    this.ctx.emit('hua/chains/progress', { runId: id, scope, seq, stage, ...progress, attempt })
  }

  #release(id: ChainRunId, outcome: JobOutcome): void {
    const active = this.#active.get(id)
    if (!active) return
    this.#active.delete(id)
    if (outcome.status !== 'completed') active.controller.abort()
    active.finish(outcome)
  }

  #stop(id: ChainRunId, status: 'cancelled' | 'interrupted'): ChainRun {
    try {
      return this.#settle(id, status)
    } catch (error) {
      // 即使落库失败也必须停止后续模型调用，不能发布未经确认的终态。
      this.#release(id, { status: 'failed', detail: 'HUA_CHAIN_OUTCOME_UNKNOWN' })
      throw error
    }
  }

  #settle(id: ChainRunId, result: ChainCompletion | 'cancelled' | 'interrupted', version?: string): ChainRun {
    const { changed, entry: { run } } = this.#store.trySettle(id, result, version)
    this.#release(id, jobOutcome(run, changed ? result : undefined))
    if (changed && run.status !== 'running') {
      const resultKind = run.status === 'succeeded' && chainDefinitions.find(item => item.key === run.chain)?.resultKind
      const errorCode = result === 'interrupted' ? 'HUA_CHAIN_INTERRUPTED'
        : typeof result === 'object' && 'errorCode' in result ? result.errorCode : undefined
      this.ctx.emit('hua/chains/settled', {
        runId: id, scope: run.scope, seq: run.seq, state: run.status,
        ...(resultKind && { resultKind }), ...(errorCode && { errorCode }),
      })
    }
    return run
  }
}
