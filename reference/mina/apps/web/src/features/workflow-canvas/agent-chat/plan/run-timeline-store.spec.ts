import { describe, expect, test } from 'bun:test'
import type { ChatMessage, ChatRunStepEvent } from '@mina/contracts/modules/chat'

import { isRunFailureStep, settleTimeline, timelineFromChatMessage, useAgentRunTimelineStore, type AgentRunStepSnapshot } from './run-timeline-store'

const stepEvent = (overrides: Partial<ChatRunStepEvent>): ChatRunStepEvent => ({
  createdAt: '2026-01-01T00:00:00.000Z',
  id: `chat_event_${overrides.sequence ?? 1}`,
  kind: 'llm',
  messageId: 'assistant_message_1',
  runId: 'run_1',
  sequence: 1,
  status: 'start',
  stepId: 'item.1.generate',
  threadId: 'thread_1',
  type: 'chat.run.step',
  ...overrides,
})

const completedMessage = (): ChatMessage => ({
  accountId: 'account_1', createdAt: '2026-01-01T00:00:00.000Z', id: 'assistant_message_1',
  orderIndex: 1, parts: [{ type: 'text', text: 'Normalized.' }], role: 'assistant', status: 'sent',
  threadId: 'thread_1', updatedAt: '2026-01-01T00:00:02.000Z',
  runTimeline: {
    messageId: 'assistant_message_1', runId: 'run_1', threadId: 'thread_1', updatedAt: '2026-01-01T00:00:02.000Z',
    steps: [{
      data: { batchId: 'batch_1', documentOperation: 'normalize' }, eventSequence: 3,
      finishedAt: '2026-01-01T00:00:02.000Z', kind: 'llm', preview: 'Normalized screenplay.', sequence: 1,
      startedAt: '2026-01-01T00:00:01.000Z', state: 'complete', stepId: 'chain.generate',
    }],
  },
})

describe('run timeline store', () => {
  test('text-only updates reuse parsed history without mutating it during live merging or thread cleanup', () => {
    const store = useAgentRunTimelineStore.getState()
    store.clearThread('thread_1')
    const message = completedMessage()
    const cached = timelineFromChatMessage(message)
    expect(timelineFromChatMessage({ ...message, parts: [{ type: 'text', text: 'next preview' }] })).toBe(cached)
    store.hydrateMessages([message])
    store.applyStepEvent('thread_1', stepEvent({ sequence: 5, status: 'complete', stepId: 'chain.generate' }))
    store.hydrateMessages([message])
    expect(cached?.steps[0]?.lastEventSequence).toBe(3)
    expect(useAgentRunTimelineStore.getState().timelineByMessageId.assistant_message_1?.steps[0]?.lastEventSequence).toBe(5)
    store.clearThread('thread_1'); store.hydrateMessages([message])
    expect(useAgentRunTimelineStore.getState().timelineByMessageId.assistant_message_1).toBe(cached)
  })

  test('a batch notifies once and keeps unrelated timelines unchanged', () => {
    const store = useAgentRunTimelineStore.getState()
    store.clearThread('thread_1')
    store.applyStepEvent('thread_1', stepEvent({ messageId: 'other', runId: 'other-run' }))
    const unrelated = useAgentRunTimelineStore.getState().timelineByMessageId.other
    let notifications = 0
    const unsubscribe = useAgentRunTimelineStore.subscribe(() => { notifications++ })
    try {
      store.applyStepEvents('thread_1', Array.from({ length: 1000 }, (_, index) => stepEvent({ sequence: index + 1,
        status: index === 999 ? 'complete' : 'delta', preview: `preview-${index}`, stepId: `step-${index % 10}` })))
      const state = useAgentRunTimelineStore.getState()
      expect(notifications).toBe(1)
      expect(state.timelineByMessageId.other).toBe(unrelated)
      expect(state.timelineByMessageId.assistant_message_1?.steps).toHaveLength(10)
      expect(state.timelineByMessageId.assistant_message_1?.steps[9]?.lastEventSequence).toBe(1000)
    } finally { unsubscribe(); store.clearThread('thread_1') }
  })

  test('a new attempt clears previous steps, and late old steps or history cannot reactivate it', () => {
    const store = useAgentRunTimelineStore.getState()
    store.clearThread('thread_1')
    store.hydrateMessages([completedMessage()])
    store.applyStepEvents('thread_1', [
      stepEvent({ attempt: 2, sequence: 1_000_001, stepId: 'new-step' }),
      stepEvent({ attempt: 1, sequence: 900, stepId: 'old-step' }),
    ])
    const current = useAgentRunTimelineStore.getState()
    expect(current.timelineByMessageId.assistant_message_1?.steps.map(step => step.stepId)).toEqual(['new-step'])
    expect(current.timelineByMessageId.assistant_message_1?.attempt).toBe(2)
    store.hydrateMessages([completedMessage()])
    expect(useAgentRunTimelineStore.getState()).toBe(current)
  })

  test('a final history snapshot repairs a missed terminal step despite browser clock skew', () => {
    const store = useAgentRunTimelineStore.getState()
    store.clearThread('thread_1')
    store.applyStepEvent('thread_1', stepEvent({ sequence: 2, stepId: 'chain.generate', status: 'delta', createdAt: '2099-01-01T00:00:00.000Z' }))
    store.hydrateMessages([completedMessage()])
    expect(useAgentRunTimelineStore.getState().timelineByMessageId.assistant_message_1?.steps[0]?.state).toBe('complete')
    expect(useAgentRunTimelineStore.getState().timelineByMessageId.assistant_message_1?.steps[0]?.lastEventSequence).toBe(3)
    expect(useAgentRunTimelineStore.getState().activeTimelineByThread.thread_1).toBeUndefined()
  })

  test('a retry with no steps clears the old timeline while an older failure cannot clear the new activity', () => {
    const store = useAgentRunTimelineStore.getState()
    store.clearThread('thread_1')
    store.hydrateMessages([completedMessage()])
    const retry: ChatMessage = { ...completedMessage(), status: 'retrying', runTimeline: undefined, generation: { runId: 'run_1', attempt: 2 } }
    store.hydrateMessages([retry])
    expect(useAgentRunTimelineStore.getState().timelineByMessageId.assistant_message_1).toBeUndefined()
    store.applyStepEvent('thread_1', stepEvent({ attempt: 2, sequence: 1000001 }))
    store.hydrateMessages([{ ...completedMessage(), generation: { runId: 'run_1', attempt: 1 } }])
    expect(useAgentRunTimelineStore.getState().activeTimelineByThread.thread_1).toBe('assistant_message_1')
  })

  test('hydrating equivalent history does not notify subscribers or replace references', () => {
    const store = useAgentRunTimelineStore.getState()
    store.clearThread('thread_1')
    const message = completedMessage()
    store.hydrateMessages([message])
    const before = useAgentRunTimelineStore.getState()
    let notifications = 0
    const unsubscribe = useAgentRunTimelineStore.subscribe(() => { notifications += 1 })
    try {
      store.hydrateMessages([message])
      store.hydrateMessages(structuredClone([message]))
      const reordered = completedMessage()
      reordered.runTimeline!.steps[0]!.data = { documentOperation: 'normalize', batchId: 'batch_1' }
      store.hydrateMessages([reordered])
      expect(notifications).toBe(0)
      expect(useAgentRunTimelineStore.getState()).toBe(before)
    } finally {
      unsubscribe()
    }
  })

  test('equal timestamps can still carry a newer step or corrected batch metadata', () => {
    const store = useAgentRunTimelineStore.getState()
    store.clearThread('thread_1')
    store.hydrateMessages([completedMessage()])
    const updated = completedMessage()
    updated.runTimeline!.steps[0]!.eventSequence = 4
    updated.runTimeline!.steps[0]!.preview = 'Updated screenplay.'
    store.hydrateMessages([updated])
    expect(useAgentRunTimelineStore.getState().timelineByMessageId[updated.id]?.steps[0]?.lastEventSequence).toBe(4)
    expect(useAgentRunTimelineStore.getState().timelineByMessageId[updated.id]?.steps[0]?.preview).toBe('Updated screenplay.')
    // A subsequent REST response is a fresh immutable query snapshot.
    const corrected = structuredClone(updated)
    corrected.runTimeline!.steps[0]!.data = { batchId: 'batch_2', documentOperation: 'normalize' }
    store.hydrateMessages([corrected])
    expect(useAgentRunTimelineStore.getState().timelineByMessageId[updated.id]?.steps[0]?.data?.batchId).toBe('batch_2')
  })

  test('older history cannot overwrite a newer websocket timeline', () => {
    const store = useAgentRunTimelineStore.getState()
    store.clearThread('thread_1')
    store.hydrateMessages([completedMessage()])
    store.applyStepEvent('thread_1', stepEvent({ sequence: 5, status: 'complete', stepId: 'chain.generate', preview: 'Live result.' }))
    const before = useAgentRunTimelineStore.getState()
    store.hydrateMessages([completedMessage()])
    expect(useAgentRunTimelineStore.getState()).toBe(before)
    expect(before.timelineByMessageId['assistant_message_1']?.steps[0]?.preview).toBe('Live result.')
  })

  test('hydration accepts a replacement run with a restarted event sequence', () => {
    const store = useAgentRunTimelineStore.getState()
    store.clearThread('thread_1')
    store.hydrateMessages([completedMessage()])
    const updated = completedMessage()
    updated.runTimeline!.runId = 'run_2'
    updated.runTimeline!.steps[0]!.eventSequence = 1
    store.hydrateMessages([updated])
    expect(useAgentRunTimelineStore.getState().timelineByMessageId[updated.id]?.runId).toBe('run_2')
  })

  test('builds an ordered timeline with live previews and final states', () => {
    const store = useAgentRunTimelineStore.getState()
    store.clearThread('thread_1')

    store.applyStepEvent('thread_1', stepEvent({ sequence: 1, status: 'start' }))
    store.applyStepEvent('thread_1', stepEvent({ preview: 'duration: 5s', sequence: 2, status: 'delta' }))
    store.applyStepEvent('thread_1', stepEvent({ data: { totalTokens: 42 }, sequence: 3, status: 'complete' }))
    store.applyStepEvent('thread_1', stepEvent({ kind: 'compile', sequence: 4, status: 'start', stepId: 'item.1.compile' }))

    const timeline = useAgentRunTimelineStore.getState().timelineByMessageId['assistant_message_1']
    expect(timeline?.runId).toBe('run_1')
    expect(timeline?.threadId).toBe('thread_1')
    expect(timeline?.steps.map((step) => [step.stepId, step.state])).toEqual([
      ['item.1.generate', 'complete'],
      ['item.1.compile', 'running'],
    ])
    expect(timeline?.steps[0]?.preview).toBe('duration: 5s')
    expect(timeline?.steps[0]?.data).toEqual({ totalTokens: 42 })
    expect(timeline?.steps[0]?.sequence).toBe(1)
    expect(typeof timeline?.steps[0]?.finishedAt).toBe('number')
    expect(timeline?.steps[1]?.finishedAt).toBeUndefined()
  })

  test('ignores stale out-of-order events and resets on a new run', () => {
    const store = useAgentRunTimelineStore.getState()
    store.clearThread('thread_1')

    store.applyStepEvent('thread_1', stepEvent({ sequence: 5, status: 'complete' }))
    store.applyStepEvent('thread_1', stepEvent({ sequence: 2, status: 'start' }))
    expect(useAgentRunTimelineStore.getState().timelineByMessageId['assistant_message_1']?.steps[0]?.state).toBe('complete')

    store.applyStepEvent('thread_1', stepEvent({ runId: 'run_2', sequence: 1, status: 'start' }))
    const timeline = useAgentRunTimelineStore.getState().timelineByMessageId['assistant_message_1']
    expect(timeline?.runId).toBe('run_2')
    expect(timeline?.steps).toHaveLength(1)
    expect(timeline?.steps[0]?.state).toBe('running')
  })

  test('keeps completed message timelines after the active thread run settles', () => {
    const store = useAgentRunTimelineStore.getState()
    store.clearThread('thread_1')

    store.applyStepEvent('thread_1', stepEvent({ sequence: 1, status: 'start' }))
    store.applyStepEvent('thread_1', stepEvent({ sequence: 2, status: 'complete' }))
    expect(useAgentRunTimelineStore.getState().activeTimelineByThread['thread_1']).toBe('assistant_message_1')

    store.completeThread('thread_1')

    const state = useAgentRunTimelineStore.getState()
    expect(state.activeTimelineByThread['thread_1']).toBeUndefined()
    expect(state.timelineByMessageId['assistant_message_1']?.steps[0]?.state).toBe('complete')
  })

  test('hydrates completed timelines from REST message history', () => {
    const store = useAgentRunTimelineStore.getState()
    store.clearThread('thread_1')
    const message: ChatMessage = {
      accountId: 'account_1',
      createdAt: '2026-01-01T00:00:00.000Z',
      id: 'assistant_message_1',
      orderIndex: 1,
      parts: [{ type: 'text', text: 'Done.' }],
      role: 'assistant',
      runTimeline: {
        messageId: 'assistant_message_1',
        runId: 'run_1',
        steps: [
          {
            data: { concurrency: 4, total: 8 },
            eventSequence: 3,
            finishedAt: '2026-01-01T00:00:02.000Z',
            kind: 'llm',
            preview: 'full enough preview',
            sequence: 1,
            startedAt: '2026-01-01T00:00:01.000Z',
            state: 'complete',
            stepId: 'asset.1.prompt.generate',
          },
        ],
        threadId: 'thread_1',
        updatedAt: '2026-01-01T00:00:02.000Z',
      },
      status: 'sent',
      threadId: 'thread_1',
      updatedAt: '2026-01-01T00:00:02.000Z',
    }

    store.hydrateMessages([message])

    const timeline = useAgentRunTimelineStore.getState().timelineByMessageId['assistant_message_1']
    expect(timeline?.runId).toBe('run_1')
    expect(timeline?.steps[0]?.data).toEqual({ concurrency: 4, total: 8 })
    expect(timeline?.steps[0]?.kind).toBe('llm')
    expect(timeline?.steps[0]?.preview).toBe('full enough preview')
    expect(timeline?.steps[0]?.lastEventSequence).toBe(3)
    expect(timeline?.steps[0]?.state).toBe('complete')
    expect(timeline?.steps[0]?.stepId).toBe('asset.1.prompt.generate')
    expect(timeline?.updatedAt).toBe(new Date('2026-01-01T00:00:02.000Z').getTime())
    expect(timeline?.steps[0]?.startedAt).toBe(new Date('2026-01-01T00:00:01.000Z').getTime())
    expect(timeline?.steps[0]?.finishedAt).toBe(new Date('2026-01-01T00:00:02.000Z').getTime())
  })
})

describe('settled timeline', () => {
  const step = (stepId: string, state: AgentRunStepSnapshot['state'], data?: AgentRunStepSnapshot['data']): AgentRunStepSnapshot => ({
    kind: 'llm', lastEventSequence: 1, sequence: 1, startedAt: 1, state, stepId, ...(data ? { data } : {}),
  })

  test('a committed reply shows a step that never reported as unfinished, not still running', () => {
    const timeline = { runId: 'run_1', threadId: 'thread_1', updatedAt: 9,
      steps: [step('plan.persist', 'complete'), step('quality.review', 'running', { advisory: true })] }
    const settled = settleTimeline(timeline)
    expect(settled.steps.map(item => item.state)).toEqual(['complete', 'failed'])
    expect(settled.steps[1]?.finishedAt).toBe(9)
    expect(settleTimeline(settled)).toBe(settled)
  })

  test('an advisory failure does not mark the run itself failed', () => {
    expect(isRunFailureStep(step('quality.review', 'failed', { advisory: true }))).toBe(false)
    expect(isRunFailureStep(step('extract.generate', 'failed'))).toBe(true)
    expect(isRunFailureStep(step('extract.generate', 'complete'))).toBe(false)
  })
})
