/** Host 花费策略。每次按当前设置、已入账费用和本次估价重新决策。 */

import type { Context } from '@deepseek-ai/cordis'
import { isDeepStrictEqual } from 'node:util'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { Session } from '@deepseek-ai/dsh-session'
import { ToolArgsError } from '@deepseek-ai/dsh-tools'
import Schema from '@deepseek-ai/schemastery'
import type { ApprovalOutcome, ApprovalRequest } from '@deepseek-ai/dsh-user-approval'
import type { HuaSpendPolicy } from '@hua/agent-kit'
import type { CostEstimate } from '@hua/generation'
import type { UsageSummary } from '@hua/usage'
import { Big } from 'big.js'

/** Host 设置页可实时调整自主度与金额。金额以估价币种为单位，支持六位小数。 */
export const Config = Schema.object({
  autonomy: Schema.union(['ask_every_time', 'auto_within_budget', 'full_auto']).default('ask_every_time').volatile(),
  singleCallThreshold: Schema.number().min(0).max(Number.MAX_SAFE_INTEGER).step(0.000001).default(1).volatile(),
  sessionBudget: Schema.union([
    Schema.number().min(0).max(Number.MAX_SAFE_INTEGER).step(0.000001),
    Schema.object({
      USD: Schema.number().min(0).max(Number.MAX_SAFE_INTEGER).step(0.000001),
      CNY: Schema.number().min(0).max(Number.MAX_SAFE_INTEGER).step(0.000001),
    }),
  ]).default(10).volatile(),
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

/**
 * 评估一次 spend 调用，所有自主度和同类授权都受会话预算约束。
 * @param config - 当前自主度、单次阈值和会话预算。
 * @param estimate - 此次调用的最新估价。
 * @param usage - 仅当前会话的用量汇总。
 * @param granted - 用户是否已在本会话授权同类操作。
 * @returns 本次调用是否放行、需审批或超出预算。
 * @throws PolicyError 估价无效或已花费金额无法与估价比较。
 */
export function decideSpend(config: Config, estimate: CostEstimate, usage: UsageSummary, granted: boolean): SpendDecision {
  if (!Number.isFinite(estimate.amount) || estimate.amount < 0 || !estimate.currency.trim()) {
    throw new PolicyError('HUA_POLICY_ESTIMATE_UNAVAILABLE')
  }

  let spent = new Big(0)
  for (const { currency, costRef } of usage.groups) {
    // 无计价的 token 等用量也会产生汇总行。
    if (costRef === 0) continue
    if (!Number.isFinite(costRef) || costRef < 0 || currency !== estimate.currency) {
      throw new PolicyError('HUA_POLICY_USAGE_UNAVAILABLE')
    }
    spent = spent.plus(costRef)
  }

  let budget = config.sessionBudget.get()
  if (typeof budget !== 'number') {
    const { currency } = estimate
    if (currency !== 'USD' && currency !== 'CNY') throw new PolicyError('HUA_POLICY_USAGE_UNAVAILABLE')
    budget = budget[currency]
  }
  if (!Number.isFinite(budget)) throw new PolicyError('HUA_POLICY_USAGE_UNAVAILABLE')
  if (spent.gte(budget) || spent.plus(estimate.amount).gt(budget)) {
    return { kind: 'deny_budget', code: 'HUA_POLICY_BUDGET_EXCEEDED' }
  }
  const autonomy = config.autonomy.get()
  if (granted || autonomy === 'full_auto' || (autonomy === 'auto_within_budget' && estimate.amount < config.singleCallThreshold.get())) {
    return { kind: 'allow' }
  }
  return { kind: 'require_approval' }
}

/** 仅由 Host 审批流程调用。单次批准不写入同类授权。 */
export interface HuaPolicy {
  /**
   * @param session - 发起调用的会话。
   * @param tool - 本次调用的工具名。
   * @param estimate - agent-kit 已校验参数后取得的本次估价。
   * @returns 结合当前设置、会话授权与最新已入账用量的决策。
   * @throws PolicyError 估价或用量不可用时，调用方必须停止派发。
   */
  evaluate(session: Session, tool: string, estimate: CostEstimate): SpendDecision
  /**
   * @param session - 用户明确同意同类操作的会话实例。
   * @param tool - 此后在本会话内免于重复询问的工具名。
   */
  grant(session: Session, tool: string): void
  /**
   * Atomically settle an active spend approval request with session-scoped approval.
   * The session grant only takes effect after this settled request passes post-approval
   * validation and its `hua/approval` result event is appended; cancelled, delegated,
   * rejected, or failed requests leave no grant.
   * @param session - Session owning the active spend approval request.
   * @param callId - Tool call ID of the active spend approval request.
   * @param tool - Tool name expected to match the active spend approval request.
   * @returns True if this call settled the active matching spend request, otherwise false.
   */
  requestSessionGrant(session: Session, callId: string, tool: string): boolean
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
    /** Durable Hua spend decision and interaction audit, excluded from model history. */
    'hua/approval': {
      callId: string
      stage: 'request' | 'result'
      action: string
      target?: string
      model?: string
      estimate: CostEstimate
      quotaSource: 'byok' | 'cloud'
      budgetDecision: SpendDecision['kind']
      userConclusion?: HuaApprovalConclusion
    }
  }
  interface IgnorableSessionEventMap {
    'hua/approval': true
  }
}

/** Host 策略服务插件。 */
export const name = 'hua-policy'
/** 用量服务不可用时不提供决策。 */
export const inject = ['huaUsage', 'huaTools', 'approval']

interface PendingSpendApproval {
  readonly toolName: string
  readonly signal: AbortSignal
  settled: boolean
  acceptedScope: 'once' | 'session' | null
  resolveSession: (() => boolean) | null
}

/**
 * @param ctx - 提供会话用量的 Host 上下文。
 * @param config - Cordis 绑定的实时设置。
 */
export function apply(ctx: Context, config: Config): void {
  const grants = new WeakMap<Session, Set<string>>()
  const pendingRequests = new WeakMap<Session, Map<string, PendingSpendApproval>>()
  ctx.provide('huaPolicy', {
    evaluate(session, tool, estimate) {
      let usage: UsageSummary
      try {
        usage = ctx.huaUsage.summary({ sessionId: session.id })
      } catch (cause) {
        throw new PolicyError('HUA_POLICY_USAGE_UNAVAILABLE', { cause })
      }
      return decideSpend(config, estimate, usage, grants.get(session)?.has(tool) === true)
    },
    grant(session, tool) {
      const tools = grants.get(session) ?? new Set<string>()
      tools.add(tool)
      grants.set(session, tools)
    },
    requestSessionGrant(session, callId, tool) {
      const pending = pendingRequests.get(session)?.get(callId)
      if (!pending || pending.toolName !== tool || pending.signal.aborted || pending.settled || !pending.resolveSession) {
        return false
      }
      return pending.resolveSession()
    },
    revoke(session, tool) {
      grants.get(session)?.delete(tool)
    },
  })

  const spendPolicy: HuaSpendPolicy = {
    async approve(exec, estimate) {
      const agent = exec.agent
      if (!agent) return false
      const metadata = ctx.huaTools.get(exec.name, agent)
      if (!metadata || metadata.sideEffect !== 'spend') return false
      let details: Awaited<ReturnType<typeof metadata.approvalDetails>>
      try {
        exec.signal.throwIfAborted()
        details = await metadata.approvalDetails(exec.arguments, exec)
        exec.signal.throwIfAborted()
      } catch (error) {
        if (error instanceof ToolArgsError) throw error
        if (!exec.signal.aborted) ctx.logger(name).warn('Spend details failed', { tool: exec.name })
        return false
      }

      let decision: SpendDecision
      try {
        decision = ctx.huaPolicy.evaluate(agent.session, exec.name, estimate)
      } catch (_error) {
        ctx.logger(name).warn('Spend policy evaluation failed', { tool: exec.name })
        return false
      }

      const fields = {
        callId: exec.callId,
        action: exec.name,
        ...details.target ? { target: details.target } : {},
        ...details.model ? { model: details.model } : {},
        estimate,
        quotaSource: details.quotaSource,
        budgetDecision: decision.kind,
      }
      if (decision.kind === 'deny_budget') {
        agent.session.append('hua/approval', { ...fields, stage: 'request' }, { ignorable: true })
        agent.session.append('hua/approval', { ...fields, stage: 'result' }, { ignorable: true })
        return 'budget-exceeded'
      }
      if (decision.kind === 'allow') {
        agent.session.append('hua/approval', { ...fields, stage: 'request' }, { ignorable: true })
        agent.session.append('hua/approval', { ...fields, stage: 'result' }, { ignorable: true })
        return true
      }

      agent.session.append('hua/approval', { ...fields, stage: 'request' }, { ignorable: true })
      const target = fields.target ? `，目标 ${fields.target}` : ''
      const model = fields.model ? `，模型 ${fields.model}` : ''
      const reason = `${exec.name}${target}${model}，估算 ${estimate.amount} ${estimate.currency}，额度来源：${details.quotaSource}。`
      const approvalRequest: ApprovalRequest = {
        agent,
        toolName: exec.name,
        callId: exec.callId,
        reason,
        displayReason: { en: `Approve ${reason}`, zh: `批准${reason}` },
        signal: exec.signal,
      }
      const pending: PendingSpendApproval = {
        toolName: exec.name,
        signal: exec.signal,
        settled: false,
        acceptedScope: null,
        resolveSession: null,
      }
      const sessionPending = pendingRequests.get(agent.session) ?? new Map<string, PendingSpendApproval>()
      sessionPending.set(exec.callId, pending)
      pendingRequests.set(agent.session, sessionPending)
      const disposeListener = ctx.on('approval/request', (req, next) => {
        if (req !== approvalRequest) return next()
        if (pending.signal.aborted) {
          pending.settled = true
          return Promise.resolve<ApprovalOutcome>('cancelled')
        }
        return new Promise<ApprovalOutcome>((resolve, reject) => {
          const onAbort = () => {
            pending.settled = true
          }
          pending.signal.addEventListener('abort', onAbort, { once: true })
          const finish = (accepted: ApprovalOutcome, scope: 'once' | 'session'): boolean => {
            if (pending.settled) return false
            pending.settled = true
            pending.acceptedScope = scope
            pending.signal.removeEventListener('abort', onAbort)
            resolve(accepted)
            return true
          }
          pending.resolveSession = () => {
            if (pending.signal.aborted) return false
            return finish('allowed-once', 'session')
          }
          void Promise.resolve().then(next).then(
            (accepted) => {
              finish(accepted, 'once')
            },
            (error) => {
              if (pending.settled) return
              pending.settled = true
              pending.signal.removeEventListener('abort', onAbort)
              reject(error)
            },
          )
        })
      }, { prepend: true })
      let outcome: ApprovalOutcome
      try {
        outcome = await ctx.approval.request(approvalRequest)
      } catch (_error) {
        if (exec.signal.aborted) {
          agent.session.append('hua/approval', { ...fields, stage: 'result', userConclusion: 'cancelled' }, { ignorable: true })
          return false
        }
        ctx.logger(name).warn('Spend approval request failed', { tool: exec.name })
        agent.session.append('hua/approval', { ...fields, stage: 'result', userConclusion: 'unavailable' }, { ignorable: true })
        return false
      } finally {
        pending.settled = true
        pending.resolveSession = null
        disposeListener()
        if (sessionPending.get(exec.callId) === pending) {
          sessionPending.delete(exec.callId)
        }
      }
      if (outcome !== 'allowed-once') {
        agent.session.append('hua/approval', { ...fields, stage: 'result', userConclusion: outcome }, { ignorable: true })
        return false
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
      if (!isDeepStrictEqual(finalEstimate, estimate) || !isDeepStrictEqual(finalDetails, details)) {
        agent.session.append('hua/approval', { ...fields, stage: 'result', userConclusion: outcome }, { ignorable: true })
        return false
      }

      let finalDecision: SpendDecision
      try {
        finalDecision = ctx.huaPolicy.evaluate(agent.session, exec.name, finalEstimate)
      } catch (_error) {
        ctx.logger(name).warn('Spend budget recheck failed', { tool: exec.name })
        agent.session.append('hua/approval', { ...fields, stage: 'result', userConclusion: outcome }, { ignorable: true })
        return false
      }
      const sessionGranted = pending.acceptedScope === 'session' && finalDecision.kind !== 'deny_budget'
      agent.session.append('hua/approval', {
        ...fields,
        stage: 'result',
        budgetDecision: finalDecision.kind,
        userConclusion: sessionGranted ? 'allowed-session' : outcome,
      }, { ignorable: true })
      if (sessionGranted) {
        ctx.huaPolicy.grant(agent.session, exec.name)
      }
      return finalDecision.kind === 'deny_budget' ? 'budget-exceeded' : true
    },
  }
  ctx.provide('huaSpendPolicy', spendPolicy)
}
