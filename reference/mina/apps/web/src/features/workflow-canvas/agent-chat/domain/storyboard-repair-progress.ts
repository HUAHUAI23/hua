import type { AgentRunTimeline } from '../plan/run-timeline-store'

export function storyboardRepairProgress(timeline: AgentRunTimeline): { attempt: number; maximum: number } | undefined {
  const step = timeline.steps.findLast(step => step.stepId === 'storyboard.timing.repair')
  if (step?.state !== 'running') return undefined
  return {
    attempt: typeof step.data?.repairAttempt === 'number' ? step.data.repairAttempt : 1,
    maximum: typeof step.data?.repairMaximum === 'number' ? step.data.repairMaximum : 2,
  }
}
