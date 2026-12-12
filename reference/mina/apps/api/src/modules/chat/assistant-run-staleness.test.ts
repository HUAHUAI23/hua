import { describe, expect, test } from 'bun:test'

import { FakeChatRepository } from '../../test/doubles/chat/fake-chat.repository'
import { SupersededAssistantRunError } from './superseded-assistant-run'

const iso = (offsetMs: number): string => new Date(Date.UTC(2026, 7, 30) + offsetMs).toISOString()

const seedRun = async (repository: FakeChatRepository) => {
  const thread = await repository.createThread({
    accountId: 'acct_1',
    id: 'thread_1',
    timestamp: iso(0),
  })
  const created = await repository.createMessageWithAssistantRun({
    accountId: 'acct_1',
    assistantMessageId: 'msg_assistant',
    parts: [{ text: 'Compile the storyboard.', type: 'text' }],
    assistantRunId: 'run_1',
    maxAttempts: 3,
    threadId: thread.id,
    timestamp: iso(0),
    userId: 'user_1',
    userMessageId: 'msg_user',
  })
  return created
}

describe('long assistant runs', () => {
  test('a run still recording steps is not requeued as stale', async () => {
    const repository = new FakeChatRepository()
    await seedRun(repository)
    const claimed = await repository.claimNextAssistantRun({ threadId: 'thread_1', timestamp: iso(0) })
    expect(claimed?.status).toBe('running')

    // Six minutes of a storyboard fan-out, reporting a step a minute.
    for (const minute of [1, 2, 3, 4, 5, 6]) {
      await repository.recordRunStep({
        eventSequence: minute,
        kind: 'llm',
        messageId: 'msg_assistant',
        runId: 'run_1',
        sequence: minute,
        startedAt: iso(0),
        state: 'complete',
        stepId: `item.${minute}.generate`,
        threadId: 'thread_1',
        timestamp: iso(minute * 60_000),
      })
    }

    // The five-minute sweep runs while the chain is still working.
    const requeued = await repository.requeueStaleAssistantRuns({
      staleBefore: iso(6 * 60_000 - 5 * 60_000),
      timestamp: iso(6 * 60_000),
    })
    expect(requeued).toEqual([])
  })

  test('a run whose process died without a saved result requires explicit retry', async () => {
    const repository = new FakeChatRepository()
    await seedRun(repository)
    await repository.claimNextAssistantRun({ threadId: 'thread_1', timestamp: iso(0) })

    const requeued = await repository.requeueStaleAssistantRuns({
      staleBefore: iso(6 * 60_000),
      timestamp: iso(6 * 60_000),
    })
    expect(requeued).toEqual(['thread_1'])
    expect(await repository.findAssistantRun({ accountId: 'acct_1', runId: 'run_1' })).toMatchObject({ status: 'failed', errorCode: 'CHAT_RUN_INTERRUPTED' })
    expect(await repository.claimNextAssistantRun({ threadId: 'thread_1', timestamp: iso(7 * 60_000) })).toBeUndefined()
  })

  test('an attempt that no longer owns its run is superseded, not failed', async () => {
    const repository = new FakeChatRepository()
    await seedRun(repository)
    await repository.claimNextAssistantRun({ threadId: 'thread_1', timestamp: iso(0) })
    // A stale sweep hands the run to a second attempt.
    await repository.requeueStaleAssistantRuns({
      staleBefore: iso(6 * 60_000),
      timestamp: iso(6 * 60_000),
    })

    // The first attempt finishes afterwards and tries to land its reply.
    const complete = repository.completeAssistantMessage({
      assistantRunId: 'run_1',
      id: 'msg_assistant',
      parts: [{ text: 'Twenty-four shots compiled.', type: 'text' }],
      status: 'sent',
      threadId: 'thread_1',
      timestamp: iso(7 * 60_000),
    })
    // Distinguishable, so the thread is not told a save failed.
    await expect(complete).rejects.toBeInstanceOf(SupersededAssistantRunError)
  })
})
