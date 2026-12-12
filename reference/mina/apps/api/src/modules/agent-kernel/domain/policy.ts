import type { AgentAutonomy, AgentToolSideEffect } from '@mina/contracts/modules/agent-kernel'

/**
 * Autonomy is the person's policy, enforced here from what each tool declares
 * (docs/design/agent-plaza/01 §3). It never judges the model's choice of what to do.
 */
export interface CallPolicyInput {
  autonomy: AgentAutonomy
  sideEffect: AgentToolSideEffect
  /** The person said to stop asking about this tool in this session. */
  granted: boolean
  budget: { limit?: number | undefined; spent: number; reserved: number }
  /** Estimated credits of this call. */
  estimate: number
}

export type CallDecision = { action: 'run' } | { action: 'approve'; overBudgetBy?: number }

export const decideCall = (input: CallPolicyInput): CallDecision => {
  if (input.sideEffect !== 'spend') return { action: 'run' }
  const { limit, spent, reserved } = input.budget
  const over = limit === undefined || input.estimate <= 0 ? 0 : Math.max(0, spent + reserved + input.estimate - limit)
  // Past the budget every mode asks, and approving is what adds the difference.
  if (over > 0) return { action: 'approve', overBudgetBy: over }
  if (input.autonomy === 'auto') return { action: 'run' }
  return input.granted ? { action: 'run' } : { action: 'approve' }
}

/** After a draft is written: only a person who asked to confirm every step reviews it. */
/** Every draft in "confirm each step"; in "confirm at key points" only the pack's key decisions. */
export const reviewsCheckpoint = (autonomy: AgentAutonomy, checkpoint: string | undefined, key = false): boolean =>
  Boolean(checkpoint) && (autonomy === 'step' || (autonomy === 'checkpoint' && key))
