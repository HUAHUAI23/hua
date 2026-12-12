import { expect, test } from 'bun:test'
import { storyboardRepairProgress } from './storyboard-repair-progress'
import type { AgentRunTimeline } from '../plan/run-timeline-store'

test('shows each active repair attempt and stops after it settles', () => {
  const timeline: AgentRunTimeline = { runId: 'run', threadId: 'thread', updatedAt: 0, steps: [
    { stepId: 'storyboard.timing.repair', kind: 'llm', state: 'running', startedAt: 0, sequence: 1, lastEventSequence: 1 },
  ] }
  expect(storyboardRepairProgress(timeline)).toEqual({ attempt: 1, maximum: 2 })
  timeline.steps[0]!.data = { repairAttempt: 2, repairMaximum: 2 }
  expect(storyboardRepairProgress(timeline)).toEqual({ attempt: 2, maximum: 2 })
  timeline.steps[0]!.state = 'complete'
  expect(storyboardRepairProgress(timeline)).toBeUndefined()
  timeline.steps[0]!.state = 'failed'
  expect(storyboardRepairProgress(timeline)).toBeUndefined()
})
