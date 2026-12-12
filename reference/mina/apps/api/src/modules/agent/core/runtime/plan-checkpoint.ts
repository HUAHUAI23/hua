import type { PlanGraph } from '@mina/contracts/modules/agent/plan-graph'

/**
 * The issue a checkpoint gives to units the run has not reached yet. A plan carrying it is the
 * record of a run still in progress (or one that ended before finishing): what it holds is kept so
 * the run can pick up from it, but it is not a result, and not the "previous round" of anything.
 */
export const PLAN_ITEM_PENDING = 'plan_item_pending'

export const isPlanCheckpoint = (plan: { planGraph?: PlanGraph | undefined } | undefined): boolean =>
  Boolean(plan?.planGraph?.items.some(item => item.report.issues.some(issue => issue.code === PLAN_ITEM_PENDING)))
