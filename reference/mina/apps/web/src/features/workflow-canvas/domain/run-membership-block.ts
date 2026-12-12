import type { WorkflowRunSummary } from '@mina/contracts/modules/workflows'

import { membershipBlockOf, type MembershipBlock } from '../../growth/domain/membership-recovery'

/**
 * The membership refusal a run snapshot newly shows: a node that failed for want of a
 * membership (or of allowance) since the previous snapshot. Failures already seen are
 * skipped, so polling the same failed run never repeats the notice.
 */
export const newMembershipBlock = (
  runs: readonly WorkflowRunSummary[],
  previous: readonly WorkflowRunSummary[],
): { block: MembershipBlock; message: string } | undefined => {
  for (const run of runs) {
    const before = previous.find(entry => entry.id === run.id)
    for (const [nodeId, state] of Object.entries(run.nodeStates)) {
      const block = membershipBlockOf(state.error?.code)
      if (block && state.error && !before?.nodeStates[nodeId]?.error) return { block, message: state.error.message }
    }
  }
  return undefined
}
