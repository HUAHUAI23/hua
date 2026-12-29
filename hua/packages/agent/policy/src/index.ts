/** Host 花费策略。每次按当前设置、已入账费用、在途预留和本次估价重新决策。 */

import type { Context } from '@deepseek-ai/cordis'
import { isDeepStrictEqual } from 'node:util'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type {} from '@deepseek-ai/dsh-session-projection'
import { z } from 'zod'
import type { Session, SessionEventMap, SessionId as HuaSessionId } from '@deepseek-ai/dsh-session'
import { ToolArgsError, type ToolExecution } from '@deepseek-ai/dsh-tools'
import Schema from '@deepseek-ai/schemastery'
import type { ApprovalOutcome, ApprovalRequest } from '@deepseek-ai/dsh-user-approval'
import type { ApprovalTargets, HuaSpendPolicy } from '@hua/agent-kit'
import { readFlowReservations } from '@hua/flows'
import { quoteStillValid, taskQuote, type CostEstimate } from '@hua/generation'
import { pendingTaskCosts, type UsageSummary } from '@hua/usage'
import { Big } from 'big.js'

/** Host 设置页可实时调整自主度与金额。金额以估价币种为单位，支持六位小数。 */
export const Config = Schema.object({
  autonomy: Schema.union(['ask_every_time', 'auto_within_budget', 'full_auto']).default('ask_every_time').volatile(),
  singleCallThreshold: Schema.number().min(0).max(Number.MAX_SAFE_INTEGER).step(0.000001).default(1).volatile(),
  sessionBudget: Schema.union([
    'unlimited',
    Schema.number().min(0).max(Number.MAX_SAFE_INTEGER).step(0.000001),
    Schema.object({
      USD: Schema.number().min(0).max(Number.MAX_SAFE_INTEGER).step(0.000001),
      CNY: Schema.number().min(0).max(Number.MAX_SAFE_INTEGER).step(0.000001),
      HUA_CREDIT: Schema.number().min(0).max(Number.MAX_SAFE_INTEGER).step(1),
    }),
  ]).default('unlimited').volatile(),
})

/** Cordis 校验并绑定到用户设置的配置引用。 */
export type Config = ReturnType<typeof Config>

/** 仅 allow 可以继续执行。预算耗尽时，审批不能追加额度。 */
export type SpendDecision =
  | { readonly kind: 'allow' }
  | { readonly kind: 'require_approval' }
  | { readonly kind: 'deny_budget'; readonly code: 'HUA_POLICY_BUDGET_EXCEEDED' }

const messages = {
  HUA_POLICY_ESTIMATE_UNAVAILABLE: '无法确认本次费用，请检查模型估价。',
  HUA_POLICY_USAGE_UNAVAILABLE: '无法核对会话费用，请检查用量记录和币种。',
}

/** 无法确定花费时停止派发，保留内部原因供 Host 排查。 */
export class PolicyError extends HarnessError {
  constructor(override readonly code: keyof typeof messages, options?: ErrorOptions) {
    super(messages[code], code, options)
  }
}

/** 审批请求与审计事件记录的当前币种本会话已用金额。 */
export interface HuaApprovalSessionSpent {
  readonly amount: number
  readonly currency: string
}

/** 云端报价的价格条件。账号和环境只用于 Host 核对，不写入会话。 */
export interface HuaApprovalQuote {
  readonly priceVersion: string
  /** Unix 毫秒。报价到期后免费重新询价，原审批的金额上限不变。 */
  readonly expiresAt: number
}

interface SpendEvaluation {
  readonly decision: SpendDecision
  readonly sessionSpent: HuaApprovalSessionSpent
}

function resolveCurrencyBudget(config: Config, currency: string): number | undefined {
  const configured = config.sessionBudget.get()
  if (configured === 'unlimited') return undefined
  let budget: number | undefined
  if (typeof configured === 'number') {
    budget = configured
  } else if (currency === 'USD' || currency === 'CNY' || currency === 'HUA_CREDIT') {
    budget = configured[currency]
  }
  if (typeof budget !== 'number' || !Number.isFinite(budget) || budget < 0) {
    throw new PolicyError('HUA_POLICY_USAGE_UNAVAILABLE')
  }
  return budget
}

function defaultDirect(config: Config): boolean {
  return config.autonomy.get() === 'full_auto'
}

function evaluateSpend(config: Config, estimate: CostEstimate, usage: UsageSummary, granted: boolean, reserved = new Big(0), direct = defaultDirect(config)): SpendEvaluation {
  const currency = estimate.currency.trim()
  if (!Number.isFinite(estimate.amount) || estimate.amount < 0 || !currency) {
    throw new PolicyError('HUA_POLICY_ESTIMATE_UNAVAILABLE')
  }

  let spent = new Big(0)
  for (const { currency: groupCurrency, costRef } of usage.groups) {
    // 无计价的 token 等用量也会产生汇总行。
    if (costRef === 0) continue
    const normalizedCurrency = groupCurrency?.trim()
    if (!Number.isFinite(costRef) || costRef < 0 || !normalizedCurrency) {
      throw new PolicyError('HUA_POLICY_USAGE_UNAVAILABLE')
    }
    if (normalizedCurrency !== currency) continue
    spent = spent.plus(costRef)
  }

  const budget = resolveCurrencyBudget(config, currency)
  const sessionSpent: HuaApprovalSessionSpent = { amount: spent.toNumber(), currency }
  const committed = spent.plus(reserved)
  if (budget !== undefined && (committed.gte(budget) || committed.plus(estimate.amount).gt(budget))) {
    return {
      decision: { kind: 'deny_budget', code: 'HUA_POLICY_BUDGET_EXCEEDED' },
      sessionSpent,
    }
  }
  if (granted || direct) {
    return { decision: { kind: 'allow' }, sessionSpent }
  }
  return { decision: { kind: 'require_approval' }, sessionSpent }
}

/**
 * 评估一次 spend 调用，按估价币种独立累加本会话已用金额并与该币种上限比较。
 * 所有自主度和同类授权都受会话预算约束，其他币种花费不影响本次决策。
 * @param config - 当前默认权限和会话预算。
 * @param estimate - 此次调用的最新估价。
 * @param usage - 仅当前会话的用量汇总。
 * @param granted - 用户是否已在本会话授权同类操作。
 * @returns 本次调用是否放行、需审批或超出预算。
 * @throws PolicyError 估价无效、用量异常或该币种未配置预算上限。
 */
export function decideSpend(config: Config, estimate: CostEstimate, usage: UsageSummary, granted: boolean): SpendDecision {
  return evaluateSpend(config, estimate, usage, granted).decision
}

/** 仅由 Host 审批流程调用。单次批准不写入同类授权。 */
export interface HuaPolicy {
  /** 写作链只有在未设会话预算时才能按未计价用量派发。 */
  hasSessionBudget(): boolean
  /** 当前会话的生成权限，与文件及程序权限独立。 */
  direct(session: Session): boolean
  /** 仅供本机用户切换，切回询问时撤销已有同类授权。 */
  setDirect(session: Session, direct: boolean): void
  /**
   * @param session - 发起调用的会话。
   * @param tool - 本次调用的工具名。
   * @param estimate - agent-kit 已校验参数后取得的本次估价。
   * @param requestKey - 后台工具复核自身批次时传入已批准的请求键。省略时按新花费评估。
   * @returns 结合当前设置、会话授权、已入账用量和在途预留的决策。
   * @throws PolicyError 估价或用量不可用时，调用方必须停止派发。
   */
  evaluate(session: Session, tool: string, estimate: CostEstimate, requestKey?: string): SpendDecision
  /**
   * @param session - 用户明确同意同类操作的会话实例。
   * @param tool - 此后在本会话内免于重复询问的工具名。
   */
  grant(session: Session, tool: string): void
  /**
   * @param session - 撤销同类授权的会话实例。
   * @param tool - 恢复按自主度询问的工具名。
   */
  revoke(session: Session, tool: string): void
}

/** Durable user conclusion recorded on `hua/approval` result events. */
export type HuaApprovalConclusion = ApprovalOutcome | 'allowed-session'

declare module '@deepseek-ai/cordis' {
  interface Context { huaPolicy: HuaPolicy }
}

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /** Records the user's generation permission choice. sessionId limits it to the originating session. direct allows generation without prompting within budget when true and restores prompting when false. */
    'hua/generation-permission': { sessionId: HuaSessionId; direct: boolean }
    /** Durable Hua spend decision and interaction audit, excluded from model history. */
    'hua/approval': {
      callId: string
      stage: 'request' | 'result'
      action: string
      canvasId?: string
      target?: string
      targets?: ApprovalTargets
      model?: string
      /** Submitted parameters that decide the price, such as `resolution`. */
      spec?: Readonly<Record<string, string>>
      estimate: Pick<CostEstimate, 'currency' | 'amount' | 'metrics'>
      /** Present for cloud quotes. */
      quote?: HuaApprovalQuote
      sessionSpent?: HuaApprovalSessionSpent
      quotaSource: 'byok' | 'cloud'
      budgetDecision: SpendDecision['kind']
      userConclusion?: HuaApprovalConclusion
    }
  }
  interface IgnorableSessionEventMap {
    'hua/generation-permission': true
    'hua/approval': true
  }
}

/** Host 策略服务插件。 */
export const name = 'hua-policy'
/** 用量服务不可用时不提供决策。 */
export const inject = ['huaDb', 'huaUsage', 'huaTools', 'approval', 'sessionProjections']

/**
 * @param ctx - 提供会话用量的 Host 上下文。
 * @param config - Cordis 绑定的实时设置。
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  const permissions = await ctx.sessionProjections.register({
    key: 'huaGenerationPermission',
    stateVersion: 1,
    stateSchema: z.object({ sessionId: z.string(), direct: z.boolean().nullable() }),
    init: header => ({ sessionId: header.id, direct: null }),
    apply: (state, event) => event.type === 'hua/generation-permission' && event.data.sessionId === state.sessionId
      ? event.data : state,
  })
  ctx.fiber.assertActive()
  const direct = (session: Session) => permissions.stateOf(session).direct ?? defaultDirect(config)
  const grants = new WeakMap<Session, Set<string>>()
  // 审批到任务入库之间没有持久记录。由同一 Host 的同步检查和写入保护这段时间。
  const dispatching = new Map<Readonly<ToolExecution>, { currency: string; remaining: Big }>()
  ctx.on('tools/result', exec => { dispatching.delete(exec) })
  ctx.on('hua/canvas/run-state', ({ origin }) => {
    if (origin.author !== 'agent') return
    // flow_run 接受时已将每个成员的报价与运行一起提交，后续逐项交给 TSK。
    for (const exec of dispatching.keys()) {
      if (exec.name === 'flow_run' && exec.agent?.session.id === origin.sessionId && exec.callId === origin.callId) {
        dispatching.delete(exec)
      }
    }
  })
  ctx.on('hua/task/updated', (task, previous) => {
    const initiator = task.statusVersion === 1 ? task.origin.initiator : task.retryInitiator
    if (initiator?.author !== 'agent' || task.status !== 'queued' || (task.statusVersion !== 1 && previous !== 'failed')) return
    // TSK 已提交 queued 记录。批量工具每落库一个任务，只移交该任务的估价。
    for (const [exec, hold] of dispatching) {
      if (exec.agent?.session.id !== initiator.sessionId || exec.callId !== initiator.callId
        || hold.currency !== task.estimate.currency.trim()) continue
      hold.remaining = hold.remaining.minus(task.estimate.amount)
      if (hold.remaining.lte(0)) dispatching.delete(exec)
      break
    }
  })
  const evaluateWithUsage = (session: Session, tool: string, estimate: CostEstimate, requestKey?: string): SpendEvaluation => {
    let usage: UsageSummary
    let reserved = new Big(0)
    try {
      const currency = estimate.currency.trim()
      for (const hold of pendingTaskCosts(ctx, session.id)) {
        if (hold.currency === currency) reserved = reserved.plus(hold.amount)
      }
      for (const hold of ctx.huaDb.read(db => readFlowReservations(db, session.id))) {
        if (hold.currency === currency) reserved = reserved.plus(hold.amount)
      }
      for (const hold of ctx.huaUsage.runReservations(session.id)) {
        if (hold.currency !== currency) continue
        // 运行登记后即接管同一工具调用，不能等到工具返回才扣掉临时预留。
        for (const exec of dispatching.keys()) {
          if (exec.agent?.session.id === session.id && exec.name === hold.tool && hold.requestKey === `${session.id}:${exec.callId}`) {
            dispatching.delete(exec)
          }
        }
        let remaining = new Big(hold.amount)
        for (const cost of hold.recorded) remaining = remaining.minus(cost)
        if (requestKey && hold.tool === tool && hold.requestKey === requestKey) remaining = remaining.minus(estimate.amount)
        if (remaining.gt(0)) reserved = reserved.plus(remaining)
      }
      // 预留查询会尝试补账，必须在它之后读取最新汇总。
      usage = ctx.huaUsage.summary({ sessionId: session.id })
      for (const [exec, hold] of dispatching) {
        if (exec.agent?.session.id !== session.id || hold.currency !== currency) continue
        if (exec.name === tool && requestKey === `${session.id}:${exec.callId}`) continue
        reserved = reserved.plus(hold.remaining)
      }
    } catch (cause) {
      throw new PolicyError('HUA_POLICY_USAGE_UNAVAILABLE', { cause })
    }
    return evaluateSpend(config, estimate, usage, grants.get(session)?.has(tool) === true, reserved, direct(session))
  }
  function withReservation(exec: ToolExecution, estimate: CostEstimate, record: () => void): true {
    dispatching.set(exec, { currency: estimate.currency.trim(), remaining: new Big(estimate.amount) })
    try {
      record()
      return true
    } catch (error) {
      dispatching.delete(exec)
      throw error
    }
  }
  ctx.provide('huaPolicy', {
    hasSessionBudget: () => config.sessionBudget.get() !== 'unlimited',
    direct,
    setDirect(session, value) {
      session.append('hua/generation-permission', { sessionId: session.id, direct: value }, { ignorable: true })
      grants.delete(session)
    },
    evaluate(session, tool, estimate, requestKey) {
      if (estimate.currency === 'UNPRICED' && estimate.amount === 0 && tool === 'reference_analyze') return { kind: 'allow' }
      return evaluateWithUsage(session, tool, estimate, requestKey).decision
    },
    grant(session, tool) {
      const tools = grants.get(session) ?? new Set<string>()
      tools.add(tool)
      grants.set(session, tools)
    },
    revoke(session, tool) {
      grants.get(session)?.delete(tool)
    },
  })

  async function notifyBudget(exec: ToolExecution, fields: Omit<SessionEventMap['hua/approval'], 'stage'>) {
    const { agent } = exec
    if (!agent) return
    const { amount, currency } = fields.estimate
    agent.session.append('hua/approval', { ...fields, stage: 'request' }, { ignorable: true })
    const reason = `本次生成预计 ${amount} ${currency}，已达到或将超过会话预算（含在途任务）。是否先调整预算，再重新发起生成？本次不会提交。`
    try {
      await ctx.approval.request({ agent, toolName: exec.name, callId: exec.callId, reason, signal: exec.signal }, 'confirmation')
    } catch (_error) {
      if (!exec.signal.aborted) ctx.logger(name).warn('Budget notice unavailable', { tool: exec.name })
    } finally {
      agent.session.append('hua/approval', { ...fields, stage: 'result' }, { ignorable: true })
    }
  }
  const spendPolicy: HuaSpendPolicy = {
    generationMode(exec) {
      const session = exec.agent?.session
      if (!session || (!direct(session) && !grants.get(session)?.has(exec.name))) return 'confirm'
      return config.sessionBudget.get() === 'unlimited' ? 'direct' : 'budgeted'
    },
    async reprice(exec, estimate) {
      const session = exec.agent?.session
      const hold = dispatching.get(exec)
      if (!session || !hold || !estimate.direct || hold.currency !== estimate.currency.trim()) {
        throw new PolicyError('HUA_POLICY_ESTIMATE_UNAVAILABLE')
      }
      // 同步替换自己的预留。其他并发调用的预留仍计入预算。
      dispatching.delete(exec)
      const { decision, sessionSpent } = evaluateWithUsage(session, exec.name, estimate)
      if (decision.kind === 'deny_budget') {
        const { amount, currency, metrics } = estimate
        await notifyBudget(exec, {
          callId: exec.callId, action: exec.name, estimate: { amount, currency, metrics }, sessionSpent,
          quotaSource: estimate.cloud ? 'cloud' : 'byok', budgetDecision: decision.kind,
        })
        throw new HarnessError('最新预计费用已超过会话预算，请调整预算后重新发起。', decision.code)
      }
      dispatching.set(exec, { currency: hold.currency, remaining: new Big(estimate.amount) })
    },
    async approve(exec, quoted) {
      const estimate = structuredClone(quoted)
      const agent = exec.agent
      if (!agent) return false
      const metadata = ctx.huaTools.get(exec.name, agent)
      if (estimate.direct && spendPolicy.generationMode?.(exec) === 'confirm') return false
      if (metadata?.sideEffect === 'model') {
        if (estimate.currency !== 'UNPRICED' && evaluateWithUsage(agent.session, exec.name, estimate).decision.kind === 'deny_budget') {
          return 'budget-exceeded'
        }
        return withReservation(exec, estimate, () => {})
      }
      if (!metadata || metadata.sideEffect !== 'spend') return false
      let details: Awaited<ReturnType<typeof metadata.approvalDetails>>
      try {
        exec.signal.throwIfAborted()
        details = structuredClone(await metadata.approvalDetails(exec.arguments, exec))
        exec.signal.throwIfAborted()
      } catch (error) {
        if (error instanceof ToolArgsError) throw error
        if (!exec.signal.aborted) ctx.logger(name).warn('Spend details failed', { tool: exec.name })
        return false
      }

      let initialEvaluation: SpendEvaluation
      try {
        initialEvaluation = evaluateWithUsage(agent.session, exec.name, estimate)
      } catch (error) {
        ctx.logger(name).warn('Spend policy evaluation failed', {
          tool: exec.name,
          currency: estimate.currency,
          ...error instanceof PolicyError ? { code: error.code } : {},
        })
        return false
      }

      const { decision, sessionSpent } = initialEvaluation
      const { currency, amount, metrics, cloud } = estimate
      const fields = {
        callId: exec.callId,
        action: exec.name,
        ...details.canvasId ? { canvasId: details.canvasId } : {},
        ...details.targets ? { targets: details.targets } : {},
        ...details.target ? { target: details.target } : {},
        ...details.model ? { model: details.model } : {},
        ...details.spec ? { spec: details.spec } : {},
        estimate: { currency, amount, metrics },
        ...cloud && !estimate.direct ? { quote: { priceVersion: cloud.priceVersion, expiresAt: cloud.expiresAt } } : {},
        sessionSpent,
        quotaSource: details.quotaSource,
        budgetDecision: decision.kind,
      }
      if (decision.kind === 'deny_budget') {
        await notifyBudget(exec, fields)
        return 'budget-exceeded'
      }
      if (decision.kind === 'allow') {
        return withReservation(exec, estimate, () => {
          agent.session.append('hua/approval', { ...fields, stage: 'request' }, { ignorable: true })
          agent.session.append('hua/approval', { ...fields, stage: 'result' }, { ignorable: true })
        })
      }

      agent.session.append('hua/approval', { ...fields, stage: 'request' }, { ignorable: true })
      const quantity = metrics.nodes ?? metrics.images ?? metrics.count ?? 1
      const target = fields.target ? `，目标 ${fields.target}（数量 ${quantity}）` : ''
      const model = fields.model ? `，模型 ${fields.model}` : ''
      const spec = fields.spec ? `，规格 ${Object.entries(fields.spec).map(([key, value]) => `${key}=${value}`).join('、')}` : ''
      const estimateText = `${new Big(estimate.amount).toFixed()} ${sessionSpent.currency}`
      const spentText = `${new Big(sessionSpent.amount).toFixed()} ${sessionSpent.currency}`
      const reason = `${exec.name}${target}${model}${spec}，估算 ${estimateText}，本会话已用 ${spentText}，额度来源：${details.quotaSource}。`
      const approvalRequest: ApprovalRequest = {
        agent,
        toolName: exec.name,
        callId: exec.callId,
        reason,
        displayReason: { en: `Approve ${reason}`, zh: `批准${reason}` },
        signal: exec.signal,
      }
      const acceptedScope: { value: 'once' | 'session' } = { value: 'once' }
      const disposeListener = ctx.on('approval/request', async (req, next): Promise<ApprovalOutcome> => {
        if (req !== approvalRequest) return next()
        const raw = await next() as ApprovalOutcome | 'allowed-session'
        if (raw === 'allowed-session') {
          if (exec.signal.aborted) return 'cancelled'
          acceptedScope.value = 'session'
          return 'allowed-once'
        }
        acceptedScope.value = 'once'
        return raw
      }, { prepend: true })
      let outcome: ApprovalOutcome
      try {
        outcome = await ctx.approval.request(approvalRequest, 'confirmation')
      } catch (_error) {
        if (exec.signal.aborted) {
          agent.session.append('hua/approval', { ...fields, stage: 'result', userConclusion: 'cancelled' }, { ignorable: true })
          return false
        }
        ctx.logger(name).warn('Spend approval request failed', { tool: exec.name })
        agent.session.append('hua/approval', { ...fields, stage: 'result', userConclusion: 'unavailable' }, { ignorable: true })
        return false
      } finally {
        disposeListener()
      }
      if (outcome !== 'allowed-once') {
        agent.session.append('hua/approval', { ...fields, stage: 'result', userConclusion: outcome }, { ignorable: true })
        return outcome === 'rejected' ? 'approval-denied' : false
      }

      let finalEstimate: CostEstimate
      let finalDetails: typeof details
      try {
        exec.signal.throwIfAborted()
        finalEstimate = await metadata.estimate(exec.arguments, exec)
        finalDetails = await metadata.approvalDetails(exec.arguments, exec)
        exec.signal.throwIfAborted()
      } catch (error) {
        if (error instanceof ToolArgsError) {
          agent.session.append('hua/approval', { ...fields, stage: 'result', userConclusion: outcome }, { ignorable: true })
          throw error
        }
        if (!exec.signal.aborted) ctx.logger(name).warn('Spend details changed during approval', { tool: exec.name })
        agent.session.append('hua/approval', { ...fields, stage: 'result', userConclusion: outcome }, { ignorable: true })
        return false
      }
      if (!quoteStillValid(estimate, finalEstimate) || !isDeepStrictEqual(finalDetails, details)) {
        agent.session.append('hua/approval', { ...fields, stage: 'result', userConclusion: outcome }, { ignorable: true })
        return false
      }

      let finalEvaluation: SpendEvaluation
      try {
        finalEvaluation = evaluateWithUsage(agent.session, exec.name, taskQuote(estimate, finalEstimate))
      } catch (error) {
        ctx.logger(name).warn('Spend budget recheck failed', {
          tool: exec.name,
          currency: finalEstimate.currency,
          ...error instanceof PolicyError ? { code: error.code } : {},
        })
        agent.session.append('hua/approval', { ...fields, stage: 'result', userConclusion: outcome }, { ignorable: true })
        return false
      }
      const { decision: finalDecision, sessionSpent: finalSessionSpent } = finalEvaluation
      const sessionGranted = acceptedScope.value === 'session' && finalDecision.kind !== 'deny_budget'
      const finalConclusion: HuaApprovalConclusion = sessionGranted ? 'allowed-session' : outcome
      const record = () => {
        agent.session.append('hua/approval', {
          ...fields,
          stage: 'result',
          sessionSpent: finalSessionSpent,
          budgetDecision: finalDecision.kind,
          userConclusion: finalConclusion,
        }, { ignorable: true })
        if (sessionGranted) ctx.huaPolicy.grant(agent.session, exec.name)
      }
      if (finalDecision.kind === 'deny_budget') {
        record()
        return 'budget-exceeded'
      }
      return withReservation(exec, estimate, record)
    },
  }
  ctx.provide('huaSpendPolicy', spendPolicy)
}
