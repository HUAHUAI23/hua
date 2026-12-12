import { describe, expect, test } from 'bun:test'
import type { ChatMessage } from '@mina/contracts/modules/chat'

import { historyForChain, historyForDocumentBatch, messageChainKey } from './chain-history'

const base = {
  accountId: 'acct_1',
  createdAt: '2026-08-29T00:00:00.000Z',
  status: 'sent' as const,
  threadId: 'thread_1',
  updatedAt: '2026-08-29T00:00:00.000Z',
}

const user = (id: string, text: string, orderIndex: number): ChatMessage => ({
  ...base,
  id,
  orderIndex,
  parts: [{ text, type: 'text' }],
  role: 'user',
})

const runTimelineFor = (id: string, chainKey: string): NonNullable<ChatMessage['runTimeline']> => ({
  messageId: id,
  runId: `run_${id}`,
  steps: [{
    data: { chainKey },
    eventSequence: 1,
    kind: 'llm',
    sequence: 1,
    startedAt: base.createdAt,
    state: 'complete',
    stepId: 'chain.generate',
  }],
  threadId: 'thread_1',
  updatedAt: base.updatedAt,
})

const assistant = (id: string, text: string, orderIndex: number, chainKey?: string): ChatMessage => {
  const message: ChatMessage = {
    ...base,
    id,
    orderIndex,
    parts: [{ text, type: 'text' }],
    role: 'assistant',
  }
  return chainKey ? { ...message, runTimeline: runTimelineFor(id, chainKey) } : message
}

// One episode thread carrying two stages, then a fresh instruction.
const thread: ChatMessage[] = [
  user('u1', 'Extract this episode\'s assets.', 0),
  assistant('a1', 'Ten assets created.', 1, 'assets.extract'),
  user('u2', 'Write the storyboard.', 2),
  assistant('a2', '#shot 1 ...', 3, 'writing.storyboard'),
  user('u3', 'The castle came out generic; extract it again with more detail.', 4),
]

describe('messageChainKey', () => {
  test('reads the chain off the run timeline, then off a plan part', () => {
    expect(messageChainKey(assistant('a', 'text', 0, 'assets.extract'))).toBe('assets.extract')
    expect(messageChainKey({
      ...assistant('b', 'text', 0),
      parts: [{
        blockedCount: 0,
        chainKey: 'production.storyboard_to_video',
        failedCount: 0,
        itemCount: 3,
        planId: 'plan_1',
        status: 'planned',
        type: 'plan',
      }],
    })).toBe('production.storyboard_to_video')
    expect(messageChainKey(assistant('c', 'text', 0))).toBeUndefined()
  })
})

describe('historyForChain', () => {
  test('keeps this chain\'s turns and the instruction still being answered', () => {
    expect(historyForChain(thread, 'assets.extract').map((message) => message.id))
      .toEqual(['u1', 'a1', 'u3'])
  })

  test('another stage sees its own turn, never the neighbour\'s', () => {
    expect(historyForChain(thread, 'writing.storyboard').map((message) => message.id))
      .toEqual(['u2', 'a2', 'u3'])
  })

  test('a chain with no turns yet still sees the pending instruction', () => {
    expect(historyForChain(thread, 'production.storyboard_to_video').map((message) => message.id))
      .toEqual(['u3'])
  })
})

describe('historyForDocumentBatch', () => {
  const batchReply = (id: string, batchId: string, orderIndex: number): ChatMessage => ({
    ...base,
    id,
    orderIndex,
    parts: [{
      batch: { id: batchId, index: batchId === 'batch_1' ? 1 : 2, label: batchId },
      protocol: 'markdown',
      text: `${batchId} screenplay`,
      type: 'document',
    }],
    role: 'assistant',
  })

  test('keeps only the selected batch turns and the pending instruction', () => {
    const messages = [
      user('u1', 'Revise batch one.', 0),
      batchReply('a1', 'batch_1', 1),
      user('u2', 'Revise batch two.', 2),
      batchReply('a2', 'batch_2', 3),
      user('u3', 'Make this ending quieter.', 4),
    ]
    expect(historyForDocumentBatch(messages, 'batch_2').map((message) => message.id))
      .toEqual(['u2', 'a2', 'u3'])
  })
})
