/** Enforce the Session's estimated spend cap before granting one invocation. */
import type { Context } from '@deepseek-ai/cordis'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import { scopeOf } from '@deepseek-ai/dsh-scope'
import type {} from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-user-approval'
import type { HuaSpendPolicy } from '@hua/agent-kit'
import { z } from 'zod'
import { copy } from './locale.ts'

export const name = 'hua-spend'
export const inject = ['approval', 'tools', 'sessionProjections']

type Currency = 'USD' | 'CNY'
interface Options {
  locale: keyof typeof copy
  sessionBudget: Record<Currency, number>
}

declare module '@deepseek-ai/dsh-session/types' {
  interface IgnorableSessionEventMap {
    'hua/spend-authorized': true
  }
  interface SessionEventMap {
    /** Estimated cost committed against the Session cap before dispatch. */
    'hua/spend-authorized': { callId: ToolCallId; currency: Currency; micros: number }
  }
}

const scale = 1_000_000
const count = z.int().nonnegative()

/** Charge approved estimates even when the eventual submission outcome is unknown.
 * @param ctx - Isolated preset context providing the policy to agent-kit.
 * @param config - Profile language and per-currency Session limits.
 */
export async function apply(ctx: Context, config: Options): Promise<void> {
  if (!scopeOf(ctx)) throw new Error('Hua spend approval requires an Agent scope')
  const limits = {
    USD: Math.floor(config.sessionBudget.USD * scale),
    CNY: Math.floor(config.sessionBudget.CNY * scale),
  }
  if (!Object.values(limits).every(Number.isSafeInteger)) throw new Error('Invalid Hua session budget')
  const authorized = await ctx.sessionProjections.register({
    key: 'huaSpendAuthorized',
    stateVersion: 1,
    stateSchema: z.object({ inherited: count, USD: count, CNY: count }),
    init: (_header, inherited) => ({ inherited, USD: 0, CNY: 0 }),
    apply(state, event) {
      if (event.type !== 'hua/spend-authorized' || event.seq < state.inherited) return state
      const { currency, micros } = event.data
      return { ...state, [currency]: state[currency] + micros }
    },
  })
  const policy: HuaSpendPolicy = {
    async approve(exec, { currency, amount }) {
      if (!exec.agent || !Number.isFinite(amount) || amount < 0) return false
      if (currency !== 'USD' && currency !== 'CNY') return 'budget-exceeded'
      const session = exec.agent.session
      const micros = Math.ceil(amount * scale)
      const fits = () => micros <= limits[currency] - authorized.stateOf(session)[currency]
      if (!fits()) return 'budget-exceeded'
      const outcome = await ctx.approval.request({
        agent: exec.agent, toolName: exec.name, callId: exec.callId, signal: exec.signal,
        reason: `${copy[config.locale].estimate} · ${currency} ${amount}`,
      })
      if (outcome !== 'allowed-once' || exec.signal.aborted) return false
      // Other calls can commit while the user is deciding. Recheck and append synchronously.
      if (!fits()) return 'budget-exceeded'
      session.append('hua/spend-authorized', { callId: exec.callId, currency, micros }, { ignorable: true })
      return true
    },
  }
  ctx.provide('huaSpendPolicy', policy)
}
