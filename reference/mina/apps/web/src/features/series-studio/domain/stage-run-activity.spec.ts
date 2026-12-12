import { expect, test } from 'bun:test'
import type { ChatMessage } from '@mina/contracts/modules/chat'
import { stageRunIsWorking } from './stage-run-activity'
import { timelineFromChatMessage } from '../../workflow-canvas/agent-chat/plan/run-timeline-store'

const message = (chainKey?: string): ChatMessage => ({
  id: 'answer', threadId: 'thread', accountId: 'account', orderIndex: 1, role: 'assistant', status: 'streaming',
  parts: [{ type: 'text', text: 'Working' }], createdAt: '2026-09-09T00:00:00.000Z', updatedAt: '2026-09-09T00:00:00.000Z',
  ...(chainKey ? { runTimeline: { messageId: 'answer', runId: 'run', threadId: 'thread', updatedAt: '2026-09-09T00:00:00.000Z',
    steps: [{ kind: 'chain' as const, data: { chainKey }, state: 'running' as const, eventSequence: 1, sequence: 1,
      stepId: 'chain', startedAt: '2026-09-09T00:00:00.000Z' }] } } : {}),
})

test('an unidentified placeholder does not claim every stage is generating', () => {
  expect(stageRunIsWorking([message()])).toBe(true)
  expect(stageRunIsWorking([message()], 'writing.storyboard')).toBe(false)
  expect(stageRunIsWorking([message()], 'production.storyboard_to_video')).toBe(false)
})

test('video preparation is independent of completed storyboard authoring', () => {
  const completed = { ...message('writing.storyboard'), id: 'previous', status: 'sent' as const }
  const preparing = message('production.storyboard_to_video')
  expect(stageRunIsWorking([completed, preparing], 'writing.storyboard')).toBe(false)
  expect(stageRunIsWorking([completed, preparing], 'production.storyboard_to_video')).toBe(true)
})

test('live chain completion overrides a chat message that still says streaming', () => {
  const writing = message('writing.storyboard')
  expect(stageRunIsWorking([writing], 'writing.storyboard')).toBe(true)
  const timeline = timelineFromChatMessage(writing)!
  timeline.steps[0]!.state = 'complete'
  expect(stageRunIsWorking([writing], 'writing.storyboard', { answer: timeline })).toBe(false)
  timeline.steps[0]!.state = 'failed'
  expect(stageRunIsWorking([writing], 'writing.storyboard', { answer: timeline })).toBe(false)
})

test('document preparation does not finish a run that is still generating', () => {
  const writing = message('writing.screenplay')
  const timeline = timelineFromChatMessage(writing)!
  timeline.steps[0]!.stepId = 'document.prepare'
  timeline.steps[0]!.state = 'complete'
  expect(stageRunIsWorking([writing], undefined, { answer: timeline })).toBe(true)
  expect(stageRunIsWorking([writing], 'writing.screenplay', { answer: timeline })).toBe(true)
})
