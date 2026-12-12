import type { AgentRunStepSnapshot } from '../plan/run-timeline-store'

/**
 * How a finished or running step reads in the work log. A step whose answer was taken from this
 * conversation's call record instead of asked for again is `reused`, not a fresh `complete`.
 */
export const stepStatusLabel = (step: Pick<AgentRunStepSnapshot, 'state' | 'data'>): string =>
  step.state === 'running' ? 'running' : step.state === 'failed' ? 'failed'
    : step.data?.reused === true ? 'reused' : 'complete'
