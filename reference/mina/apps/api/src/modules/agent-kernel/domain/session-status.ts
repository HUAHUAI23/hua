import type { AgentSessionStatus } from '@mina/contracts/modules/agent-kernel'

/** Status is read off facts, so it cannot drift from them. A decision outranks background work. */
export const deriveSessionStatus = (facts: {
  running: boolean
  paused: boolean
  openGates: number
  activeJobs: number
  lastRunFailed: boolean
  /** A passing provider fault: the task tries again by itself shortly, so it is still going on. */
  retrying?: boolean
}): AgentSessionStatus => {
  if (facts.running || (facts.retrying && !facts.paused)) return 'running'
  if (facts.openGates > 0) return 'waiting_user'
  if (facts.paused) return 'paused'
  if (facts.activeJobs > 0) return 'waiting_jobs'
  return facts.lastRunFailed ? 'failed' : 'idle'
}
