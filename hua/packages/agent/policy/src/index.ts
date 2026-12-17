/** Host 花费策略。每次按当前设置、已入账费用和本次估价重新决策。 */

import type { Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { Session } from '@deepseek-ai/dsh-session'
import { ToolArgsError, type PreToolDecision, type ToolExecution } from '@deepseek-ai/dsh-tools'
import Schema from '@deepseek-ai/schemastery'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import type { HuaToolMetadata } from '@hua/agent-kit'
import type { CostEstimate } from '@hua/generation'
import type { UsageSummary } from '@hua/usage'
import { Big } from 'big.js'

/** Host 设置页可实时调整自主度与金额。金额以估价币种为单位，支持六位小数。 */
export const Config = Schema.object({
  autonomy: Schema.union(['ask_every_time', 'auto_within_budget', 'full_auto']).default('ask_every_time').volatile(),
  singleCallThreshold: Schema.number().min(0).max(Number.MAX_SAFE_INTEGER).step(0.000001).default(1).volatile(),
  sessionBudget: Schema.number().min(0).max(Number.MAX_SAFE_INTEGER).step(0.000001).default(10).volatile(),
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

  const budget = config.sessionBudget.get()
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
   * @param session - 撤销同类授权的会话实例。
   * @param tool - 恢复按自主度询问的工具名。
   */
  revoke(session: Session, tool: string): void
}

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
      userConclusion?: ApprovalOutcome
    }
  }
  interface IgnorableSessionEventMap {
    'hua/approval': true
  }
}

/** Host 策略服务插件。 */
export const name = 'hua-policy'
/** 用量服务不可用时不提供决策。 */
export const inject = ['huaUsage', 'huaTools', 'approval', 'tools']

/**
 * @param ctx - 提供会话用量的 Host 上下文。
 * @param config - Cordis 绑定的实时设置。
 */
export function apply(ctx: Context, config: Config): void {
  const grants = new WeakMap<Session, Set<string>>()
  const decisions = new WeakMap<ToolExecution, PreToolDecision | true>()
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
    revoke(session, tool) {
      grants.get(session)?.delete(tool)
    },
  })

  const denied = (code: string, reason: string): PreToolDecision => ({
    kind: 'deny', reason,
    info: { name: 'HuaPolicyError', code },
  })
  ctx.on('tools/pre-execute', async (exec, next): Promise<PreToolDecision> => {
    const downstream = await next()
    if (downstream.kind === 'deny' || downstream.kind === 'cancel') {
      decisions.set(exec, downstream)
      return downstream
    }
    const metadata = ctx.huaTools.get(exec.name, exec.agent)
    if (!metadata || metadata.sideEffect === 'read' || metadata.sideEffect === 'draft') return downstream

    const agent = exec.agent
    if (!agent) {
      const result = denied('HUA_POLICY_AGENT_UNAVAILABLE', '无法确认当前会话，已阻止花费操作。')
      decisions.set(exec, result)
      return result
    }
    const spendMetadata = metadata as Extract<HuaToolMetadata, { sideEffect: 'spend' }>
    let estimate: CostEstimate
    let details: Awaited<ReturnType<typeof spendMetadata.approvalDetails>>
    try {
      exec.signal.throwIfAborted()
      estimate = await spendMetadata.estimate(exec.arguments, exec)
      details = await spendMetadata.approvalDetails(exec.arguments, exec)
      exec.signal.throwIfAborted()
    } catch (error) {
      if (exec.signal.aborted) return { kind: 'cancel' }
      if (error instanceof ToolArgsError) throw error
      ctx.logger(name).warn('Spend estimate failed', { tool: exec.name })
      const result = denied('HUA_SPEND_NOT_APPROVED', '无法确认本次花费，操作已停止。')
      decisions.set(exec, result)
      return result
    }

    let decision: SpendDecision
    try {
      decision = ctx.huaPolicy.evaluate(agent.session, exec.name, estimate)
    } catch (error) {
      ctx.logger(name).warn('Spend policy evaluation failed', { tool: exec.name })
      const result = denied(error instanceof PolicyError ? error.code : 'HUA_POLICY_UNAVAILABLE', '无法确认会话预算，操作已停止。')
      decisions.set(exec, result)
      return result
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
      const result = denied(decision.code, '会话预算已达到上限，操作已停止。')
      decisions.set(exec, result)
      return result
    }
    if (decision.kind === 'allow') {
      agent.session.append('hua/approval', { ...fields, stage: 'request' }, { ignorable: true })
      agent.session.append('hua/approval', { ...fields, stage: 'result' }, { ignorable: true })
      decisions.set(exec, true)
      return downstream
    }

    agent.session.append('hua/approval', { ...fields, stage: 'request' }, { ignorable: true })
    const target = fields.target ? `，目标 ${fields.target}` : ''
    const model = fields.model ? `，模型 ${fields.model}` : ''
    const reason = `${exec.name}${target}${model}，估算 ${estimate.amount} ${estimate.currency}，额度来源：${details.quotaSource}。`
    let outcome: ApprovalOutcome
    try {
      outcome = await ctx.approval.request({
        agent,
        toolName: exec.name,
        callId: exec.callId,
        reason,
        displayReason: { en: `Approve ${reason}`, zh: `批准${reason}` },
        signal: exec.signal,
      })
    } catch (_error) {
      if (exec.signal.aborted) {
        agent.session.append('hua/approval', { ...fields, stage: 'result', userConclusion: 'cancelled' }, { ignorable: true })
        const result = { kind: 'cancel' } as const
        decisions.set(exec, result)
        return result
      }
      ctx.logger(name).warn('Spend approval request failed', { tool: exec.name })
      agent.session.append('hua/approval', { ...fields, stage: 'result', userConclusion: 'unavailable' }, { ignorable: true })
      const result = denied('HUA_SPEND_NOT_APPROVED', '审批服务不可用，操作已停止。')
      decisions.set(exec, result)
      return result
    }
    agent.session.append('hua/approval', { ...fields, stage: 'result', userConclusion: outcome }, { ignorable: true })
    if (outcome === 'allowed-once') {
      decisions.set(exec, true)
      return downstream
    }
    if (outcome === 'cancelled') {
      const result = { kind: 'cancel' } as const
      decisions.set(exec, result)
      return result
    }
    const result = denied('HUA_SPEND_NOT_APPROVED', '用户未批准本次花费，操作已停止。')
    decisions.set(exec, result)
    return result
  }, { prepend: true })

  ctx.tools.guard(exec => {
    const metadata = ctx.huaTools.get(exec.name, exec.agent)
    if (!metadata || metadata.sideEffect !== 'spend') return undefined
    const decision = decisions.get(exec)
    if (decision === true) return undefined
    if (decision?.kind === 'deny') return {
      reason: decision.reason,
      ...decision.info ? { info: decision.info } : {},
    }
    if (decision?.kind === 'cancel') return { reason: '花费操作已取消。', info: { name: 'HuaPolicyError', code: 'HUA_SPEND_NOT_APPROVED' } }
    return { reason: '花费操作未通过策略审批，操作已停止。', info: { name: 'HuaPolicyError', code: 'HUA_SPEND_NOT_APPROVED' } }
  })
}
