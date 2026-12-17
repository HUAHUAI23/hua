/** Bridge the scoped agent-kit spend gate to audited, single-use Host approvals. */
import type { Context } from '@deepseek-ai/cordis'
import { scopeOf } from '@deepseek-ai/dsh-scope'
import type {} from '@deepseek-ai/dsh-user-approval'
import type { HuaSpendPolicy } from '@hua/agent-kit'
import { copy } from './locale.ts'

export const name = 'hua-spend'
export const inject = ['approval', 'tools']

/** Approval never authorizes a second invocation, even with the same arguments.
 * @param ctx - Isolated preset context providing the policy to agent-kit.
 * @param config - Profile language for the estimate.
 */
export function apply(ctx: Context, config: { locale: keyof typeof copy }): void {
  if (!scopeOf(ctx)) throw new Error('Hua spend approval requires an Agent scope')
  const policy: HuaSpendPolicy = {
    async approve(exec, { currency, amount }) {
      if (!exec.agent || !Number.isFinite(amount) || amount < 0 || !currency) return false
      const outcome = await ctx.approval.request({
        agent: exec.agent, toolName: exec.name, callId: exec.callId, signal: exec.signal,
        reason: `${copy[config.locale].estimate} · ${currency} ${amount}`,
      })
      return outcome === 'allowed-once'
    },
  }
  ctx.provide('huaSpendPolicy', policy)
}
